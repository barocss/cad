// Curve-driven body pattern: exact arc-length parameterization, Wang et al. double-reflection RMF,
// B-rep edge chain resolution, host face-normal alignment, and rigid placement planning.
import { validateCurve } from '../core/math.js';
import { add, cross, dist, dot, len, lerp, scale, sub, unit } from '../core/vec3.js';
import { nurbsNormal, nurbsParam, readFaceGeometry, surfaceOf } from '../brep/analytic-surface.js';
import type { Brep, BrepEdge, BrepFace } from '../brep/brep-core.js';
import type { BrepAffine } from '../brep/brep-transform.js';
import type { Curve, Point } from '../types.js';
import type { RawNurbsPath } from './curve-cut-pattern.js';

export type CurveBodyPatternSpacingMode = 'count' | 'spacing' | 'ratios';
export type CurveBodyPatternOrientation = 'follow-tangent' | 'keep-orientation' | 'surface-normal';
export type CurveBodyPatternAnchor = 'center' | 'origin' | 'relative';
export type CurveBodyPatternResultMode = 'one' | 'separate';

export interface CurveBodyPatternEdgeRef {
  readonly target: string;
  readonly edges: readonly string[];
  readonly face?: string;
}

export interface CurveBodyPatternStation {
  readonly index: number;
  readonly arcLength: number;
  readonly ratio: number;
  readonly point: Point;
  readonly tangent: Point;
  readonly normal: Point;
  readonly binormal: Point;
  readonly matrix: BrepAffine['matrix'];
  readonly offset: Point;
}

export interface CurveBodyPatternPlan {
  readonly totalLength: number;
  readonly closed: boolean;
  readonly stations: readonly CurveBodyPatternStation[];
}

export interface CurveBodyPatternPlanOptions {
  readonly curves?: readonly RawNurbsPath[];
  readonly brepEdge?: { readonly brep: Brep; readonly edges: readonly string[]; readonly face?: string };
  readonly spacingMode: CurveBodyPatternSpacingMode;
  readonly count?: number;
  readonly spacing?: number;
  readonly ratios?: readonly number[];
  readonly startOffset?: number;
  readonly endOffset?: number;
  readonly orientation: CurveBodyPatternOrientation;
  readonly bankDeg?: number;
  readonly referenceNormal?: Point;
  readonly anchor?: CurveBodyPatternAnchor;
  readonly seedCenter?: Point;
  readonly maxCopies?: number;
  readonly lengthLimit?: number;
}

type Refuse = (code: 'INPUT' | 'CAPABILITY' | 'PARAMETER' | 'GEOMETRY' | 'REFERENCE', message: string) => never;

// 5-point Gauss-Legendre quadrature nodes and weights on [-1, 1].
const GL5_X = [-0.906179845938664, -0.5384693101056831, 0, 0.5384693101056831, 0.906179845938664] as const;
const GL5_W = [0.2369268850561891, 0.4786286704993665, 0.5688888888888889, 0.4786286704993665, 0.2369268850561891] as const;
const IDENTITY_MAT: BrepAffine['matrix'] = [1, 0, 0, 0, 1, 0, 0, 0, 1];

interface OrientedPiece {
  readonly curve: Curve;
  readonly reversed: boolean;
  readonly hostFace?: BrepFace;
  readonly hostBrepScale?: number;
}

interface SmoothSpan {
  readonly pieceIdx: number;
  readonly knotSpan: number;
  readonly u0: number;
  readonly u1: number;
  readonly linear: boolean;
}

interface ArcSegment {
  readonly span: SmoothSpan;
  readonly uStart: number;
  readonly uEnd: number;
  readonly sStart: number;
  readonly sEnd: number;
  readonly pStart: Point;
  readonly pEnd: Point;
  readonly tStart: Point;
  readonly tEnd: Point;
}

function mulMatVec(m: BrepAffine['matrix'], v: readonly number[]): Point {
  return [
    m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
    m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
    m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
  ];
}

function mulMatT(a: BrepAffine['matrix'], b: BrepAffine['matrix']): BrepAffine['matrix'] {
  // Computes a * b^T for 3x3 row-major matrices.
  const out = new Array<number>(9);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      out[3 * r + c] = a[3 * r] * b[3 * c] + a[3 * r + 1] * b[3 * c + 1] + a[3 * r + 2] * b[3 * c + 2];
    }
  }
  return out as unknown as BrepAffine['matrix'];
}

function frameMatrix(x: Point, y: Point, z: Point): BrepAffine['matrix'] {
  return [x[0], y[0], z[0], x[1], y[1], z[1], x[2], y[2], z[2]];
}

/**
 * Evaluate point and first derivative of a NURBS curve on an explicit knot span index `span`.
 * Works safely at both endpoints of any C0 interior knot without throwing.
 */
function evalCurveOnSpanD1(curve: Curve, span: number, u: number): { point: Point; derivative: Point } {
  const p = curve.degree;
  const knots = curve.knots;
  const poles = curve.controlPoints;
  const weights = curve.weights;

  if (p === 1) {
    const k0 = knots[span], k1 = knots[span + 1], dt = k1 - k0;
    const t = dt > 0 ? (u - k0) / dt : 0;
    const i0 = span - 1, i1 = span;
    const w0 = weights[i0], w1 = weights[i1];
    const p0 = poles[i0], p1 = poles[i1];
    if (w0 === w1) {
      const point: Point = lerp(p0, p1, t);
      const invDt = dt > 0 ? 1 / dt : 0;
      const derivative: Point = [(p1[0] - p0[0]) * invDt, (p1[1] - p0[1]) * invDt, (p1[2] - p0[2]) * invDt];
      return { point, derivative };
    }
    const f0 = (1 - t) * w0, f1 = t * w1, w = f0 + f1;
    const df0 = -w0 / dt, df1 = w1 / dt, dw = df0 + df1;
    const point: Point = [(f0 * p0[0] + f1 * p1[0]) / w, (f0 * p0[1] + f1 * p1[1]) / w, (f0 * p0[2] + f1 * p1[2]) / w];
    const derivative: Point = [
      (df0 * p0[0] + df1 * p1[0] - dw * point[0]) / w,
      (df0 * p0[1] + df1 * p1[1] - dw * point[1]) / w,
      (df0 * p0[2] + df1 * p1[2] - dw * point[2]) / w,
    ];
    return { point, derivative };
  }

  // General Cox-de Boor basis values N_{j,p}(u) and derivatives N'_{j,p}(u) on explicit `span`.
  const values = new Float64Array(p + 1);
  const lower = new Float64Array(p);
  const dl = new Float64Array(p + 1);
  const dr = new Float64Array(p + 1);
  values[0] = 1;
  for (let level = 1; level <= p; level++) {
    if (level === p) {
      for (let i = 0; i < p; i++) lower[i] = values[i];
    }
    dl[level] = u - knots[span + 1 - level];
    dr[level] = knots[span + level] - u;
    let saved = 0;
    for (let i = 0; i < level; i++) {
      const denom = dr[i + 1] + dl[level - i];
      const prev = values[i];
      const rf = denom === 0 ? 0 : dr[i + 1] / denom;
      const lf = denom === 0 ? 0 : dl[level - i] / denom;
      values[i] = saved + rf * prev;
      saved = lf * prev;
    }
    values[level] = saved;
  }

  const start = span - p;
  let wx = 0, wy = 0, wz = 0, w = 0;
  let dwx = 0, dwy = 0, dwz = 0, dw = 0;
  let prevTerm = 0;
  for (let i = 0; i <= p; i++) {
    let term = 0;
    if (i < p) {
      const val = lower[i];
      const ka = knots[start + i + 1], kb = knots[start + i + 1 + p];
      if (val !== 0 && kb > ka) term = (p * val) / (kb - ka);
    }
    const deriv = prevTerm - term;
    prevTerm = term;

    const poleIdx = start + i;
    const wi = weights[poleIdx];
    const pt = poles[poleIdx];
    const f = values[i] * wi;
    const df = deriv * wi;
    w += f; dw += df;
    wx += f * pt[0]; wy += f * pt[1]; wz += f * pt[2];
    dwx += df * pt[0]; dwy += df * pt[1]; dwz += df * pt[2];
  }
  const point: Point = [wx / w, wy / w, wz / w];
  const derivative: Point = [
    (dwx - dw * point[0]) / w,
    (dwy - dw * point[1]) / w,
    (dwz - dw * point[2]) / w,
  ];
  return { point, derivative };
}

function evalOrientedSpan(piece: OrientedPiece, span: SmoothSpan, u: number): { point: Point; velocity: Point; speed: number; tangent: Point } {
  const raw = evalCurveOnSpanD1(piece.curve, span.knotSpan, u);
  let vel: Point = piece.reversed ? [-raw.derivative[0], -raw.derivative[1], -raw.derivative[2]] : raw.derivative;
  let speed = len(vel);
  if (!(speed > 1e-12)) {
    // Fallback near a degenerate clamped pole: step slightly toward span interior.
    const du = (span.u1 - span.u0) * 1e-5;
    const uAlt = Math.abs(u - span.u0) < Math.abs(span.u1 - u) ? span.u0 + du : span.u1 - du;
    const alt = evalCurveOnSpanD1(piece.curve, span.knotSpan, uAlt);
    vel = piece.reversed ? [-alt.derivative[0], -alt.derivative[1], -alt.derivative[2]] : alt.derivative;
    speed = len(vel);
  }
  const tangent: Point = speed > 1e-15 ? [vel[0] / speed, vel[1] / speed, vel[2] / speed] : [1, 0, 0];
  return { point: raw.point, velocity: vel, speed, tangent };
}

function gaussArcLength(piece: OrientedPiece, span: SmoothSpan, uStart: number, uEnd: number): number {
  if (span.linear) {
    const a = evalCurveOnSpanD1(piece.curve, span.knotSpan, uStart).point;
    const b = evalCurveOnSpanD1(piece.curve, span.knotSpan, uEnd).point;
    return dist(a, b);
  }
  const mid = 0.5 * (uStart + uEnd);
  const half = 0.5 * (uEnd - uStart);
  const absHalf = Math.abs(half);
  let sum = 0;
  for (let i = 0; i < 5; i++) {
    const u = mid + half * GL5_X[i];
    const d1 = evalCurveOnSpanD1(piece.curve, span.knotSpan, u);
    sum += GL5_W[i] * len(d1.derivative);
  }
  return sum * absHalf;
}

function defaultInitialNormal(t0: Point): Point {
  const ref: Point = Math.abs(t0[2]) < 0.99 ? [0, 0, 1] : [0, 1, 0];
  const proj = sub(ref, scale(t0, dot(ref, t0)));
  return len(proj) > 1e-12 ? unit(proj) : [0, 0, 1];
}

function rotateAroundAxis(v: Point, axis: Point, rad: number): Point {
  const c = Math.cos(rad), s = Math.sin(rad);
  return add(add(scale(v, c), scale(cross(axis, v), s)), scale(axis, dot(axis, v) * (1 - c)));
}

/**
 * Transport frame normal `uPrev` from `(pPrev, tPrev)` to `(pNext, tNext)` using Wang et al. (2008)
 * double-reflection RMF, falling back to minimal-angle tangent rotation at C0 corner joints.
 */
function transportNormal(pPrev: Point, tPrev: Point, uPrev: Point, pNext: Point, tNext: Point): Point {
  const v1 = sub(pNext, pPrev);
  const c1 = dot(v1, v1);
  if (c1 > 1e-24) {
    const rL = sub(uPrev, scale(v1, (2 * dot(v1, uPrev)) / c1));
    const tL = sub(tPrev, scale(v1, (2 * dot(v1, tPrev)) / c1));
    const v2 = sub(tNext, tL);
    const c2 = dot(v2, v2);
    const uRaw = c2 > 1e-24 ? sub(rL, scale(v2, (2 * dot(v2, rL)) / c2)) : rL;
    const ortho = sub(uRaw, scale(tNext, dot(uRaw, tNext)));
    return len(ortho) > 1e-12 ? unit(ortho) : defaultInitialNormal(tNext);
  }
  // Coincident points (C0 corner): minimal-angle rotation from tPrev to tNext.
  const cosA = Math.max(-1, Math.min(1, dot(tPrev, tNext)));
  if (cosA > 1 - 1e-12) {
    const ortho = sub(uPrev, scale(tNext, dot(uPrev, tNext)));
    return len(ortho) > 1e-12 ? unit(ortho) : defaultInitialNormal(tNext);
  }
  const rotAxis = cross(tPrev, tNext);
  const axisLen = len(rotAxis);
  if (axisLen > 1e-12) {
    const rotated = rotateAroundAxis(uPrev, scale(rotAxis, 1 / axisLen), Math.acos(cosA));
    const ortho = sub(rotated, scale(tNext, dot(rotated, tNext)));
    return len(ortho) > 1e-12 ? unit(ortho) : defaultInitialNormal(tNext);
  }
  // Anti-parallel 180° reversal: keep uPrev orthogonal to tNext.
  const ortho = sub(uPrev, scale(tNext, dot(uPrev, tNext)));
  return len(ortho) > 1e-12 ? unit(ortho) : defaultInitialNormal(tNext);
}

/** Outward unit normal on a B-rep face at a 3D point on (or near) the face. */
function brepFaceOutwardNormal(face: BrepFace, point: Point, scaleMM: number): Point | null {
  const geom = readFaceGeometry(face, scaleMM);
  if (geom.kind === 'plane') return unit(geom.n);
  if (geom.kind === 'cylinder') {
    const off = sub(point, geom.c);
    const radial = sub(off, scale(geom.a, dot(off, geom.a)));
    if (len(radial) > 1e-12) return scale(unit(radial), geom.out);
    return null;
  }
  if (face.surface.kind === 'facets') {
    const pos = face.surface.positions, idx = face.surface.indices;
    const sign = face.sense === 'forward' ? 1 : -1;
    let bestD2 = Infinity;
    let bestN: Point | null = null;
    for (let i = 0; i + 2 < idx.length; i += 3) {
      const a = idx[i] * 3, b = idx[i + 1] * 3, c = idx[i + 2] * 3;
      const pa: Point = [pos[a], pos[a + 1], pos[a + 2]];
      const pb: Point = [pos[b], pos[b + 1], pos[b + 2]];
      const pc: Point = [pos[c], pos[c + 1], pos[c + 2]];
      const mid: Point = [(pa[0] + pb[0] + pc[0]) / 3, (pa[1] + pb[1] + pc[1]) / 3, (pa[2] + pb[2] + pc[2]) / 3];
      const d = sub(point, mid);
      const d2 = dot(d, d);
      if (d2 < bestD2) {
        const cr = cross(sub(pb, pa), sub(pc, pa));
        if (len(cr) > 1e-15) { bestD2 = d2; bestN = scale(unit(cr), sign); }
      }
    }
    return bestN;
  }
  try {
    const surf = surfaceOf(face, Math.max(1e-6, scaleMM * 1e-6));
    if (surf.kind === 'plane') return unit(surf.n);
    if (surf.kind === 'cylinder') {
      const off = sub(point, surf.c);
      const radial = sub(off, scale(surf.a, dot(off, surf.a)));
      return len(radial) > 1e-12 ? scale(unit(radial), surf.s) : null;
    }
    const uv = nurbsParam(surf, point);
    const n = nurbsNormal(surf, uv);
    return len(n) > 1e-12 ? unit(n) : null;
  } catch {
    return null;
  }
}

function brepScaleMM(brep: Brep): number {
  let m = 1;
  for (const v of brep.vertices) {
    for (let k = 0; k < 3; k++) m = Math.max(m, Math.abs(v.point[k]));
  }
  return m;
}

function edgeMatchesName(edge: BrepEdge, targetName: string): boolean {
  if (edge.id === targetName || edge.name === targetName) return true;
  if (edge.name && edge.name.split('#')[0] === targetName) return true;
  return false;
}

function faceMatchesName(face: BrepFace, targetName: string): boolean {
  if (face.id === targetName || face.name === targetName) return true;
  const baseTarget = targetName.split('#')[0];
  if (face.name && face.name.split('#')[0] === baseTarget) return true;
  return false;
}

function adjacentFacesOfEdge(brep: Brep, edgeId: string): BrepFace[] {
  const loopIds = new Set(brep.coedges.filter(c => c.edge === edgeId).map(c => c.loop));
  const faceIds = new Set(brep.loops.filter(l => loopIds.has(l.id)).map(l => l.face));
  return brep.faces.filter(f => faceIds.has(f.id));
}

function pickHostFace(faces: readonly BrepFace[], requestedFace: string | undefined, scaleMM: number, fail: Refuse): BrepFace | undefined {
  if (!faces.length) return undefined;
  if (requestedFace !== undefined) {
    const match = faces.find(f => faceMatchesName(f, requestedFace));
    if (!match) return fail('REFERENCE', `curve-body-pattern: host face "${requestedFace}" is not adjacent to the selected edge`);
    return match;
  }
  // Deterministic default: prefer planar faces with strongest +Z / |Z| alignment, else first adjacent face.
  let best = faces[0];
  let bestScore = -Infinity;
  for (const f of faces) {
    const g = readFaceGeometry(f, scaleMM);
    const score = g.kind === 'plane' ? 2 + g.n[2] * 0.5 + Math.abs(g.n[2]) * 0.25 : g.kind === 'cylinder' ? 1 : 0;
    if (score > bestScore) { bestScore = score; best = f; }
  }
  return best;
}

/** Resolve one or more B-rep edges into an end-to-end oriented chain of NURBS curves + host faces. */
export function resolveBrepEdgeChain(
  brep: Brep,
  edgeNames: readonly string[],
  faceName: string | undefined,
  fail: Refuse,
): OrientedPiece[] {
  if (!edgeNames.length) return fail('INPUT', 'curve-body-pattern: at least one B-rep edge name is required');
  const scaleMM = brepScaleMM(brep);
  const matched: { edge: BrepEdge; hostFace?: BrepFace }[] = [];
  const seen = new Set<string>();
  for (const rawName of edgeNames) {
    const hits = brep.edges.filter(e => edgeMatchesName(e, rawName) && !seen.has(e.id));
    if (!hits.length) return fail('REFERENCE', `curve-body-pattern: edge "${rawName}" not found on target body`);
    for (const edge of hits) {
      seen.add(edge.id);
      const faces = adjacentFacesOfEdge(brep, edge.id);
      const hostFace = pickHostFace(faces, faceName, scaleMM, fail);
      matched.push({ edge, hostFace });
    }
  }

  const endPoints = (c: Curve): [Point, Point] => {
    const p = c.degree, u0 = c.knots[p], u1 = c.knots[c.controlPoints.length];
    return [
      evalCurveOnSpanD1(c, p, u0).point,
      evalCurveOnSpanD1(c, c.controlPoints.length - 1, u1).point,
    ];
  };

  if (matched.length === 1) {
    return [{ curve: matched[0].edge.curve, reversed: false, hostFace: matched[0].hostFace, hostBrepScale: scaleMM }];
  }

  // Order and orient edges into a continuous end-to-end chain when edges share vertices.
  const tol = Math.max(1e-3, scaleMM * 1e-4);
  const remaining = matched.map(item => ({ ...item, ends: endPoints(item.edge.curve) }));
  const first = remaining.shift()!;
  // Flip first edge if its start (rather than its end) meets the nearest other edge.
  let minStart = Infinity, minEnd = Infinity;
  for (const item of remaining) {
    minStart = Math.min(minStart, dist(first.ends[0], item.ends[0]), dist(first.ends[0], item.ends[1]));
    minEnd = Math.min(minEnd, dist(first.ends[1], item.ends[0]), dist(first.ends[1], item.ends[1]));
  }
  const flipFirst = minStart + tol < minEnd;
  const pieces: OrientedPiece[] = [{ curve: first.edge.curve, reversed: flipFirst, hostFace: first.hostFace, hostBrepScale: scaleMM }];
  let prevEnd = flipFirst ? first.ends[0] : first.ends[1];

  while (remaining.length > 0) {
    let bestIdx = 0, bestRev = false, bestDist = Infinity;
    for (let i = 0; i < remaining.length; i++) {
      const [a, b] = remaining[i].ends;
      const dStart = dist(prevEnd, a), dEnd = dist(prevEnd, b);
      if (dStart < bestDist) { bestDist = dStart; bestIdx = i; bestRev = false; }
      if (dEnd < bestDist) { bestDist = dEnd; bestIdx = i; bestRev = true; }
    }
    const next = remaining.splice(bestIdx, 1)[0];
    pieces.push({ curve: next.edge.curve, reversed: bestRev, hostFace: next.hostFace, hostBrepScale: scaleMM });
    prevEnd = bestRev ? next.ends[0] : next.ends[1];
  }
  return pieces;
}

function validateRawCurve(raw: RawNurbsPath, index: number, lengthLimit: number, fail: Refuse): Curve {
  if (!raw || typeof raw !== 'object') return fail('INPUT', `curve-body-pattern: curve ${index} must be a NURBS curve object`);
  const curve: Curve = {
    kind: 'curve',
    id: `cbp_${index}`,
    degree: raw.degree,
    knots: [...raw.knots],
    controlPoints: raw.controlPoints.map(p => [p[0], p[1], p[2]] as Point),
    weights: [...raw.weights],
  };
  try { validateCurve(curve); }
  catch (err) { return fail('INPUT', `curve-body-pattern: ${err instanceof Error ? err.message : String(err)}`); }
  for (const pt of curve.controlPoints) {
    for (let k = 0; k < 3; k++) {
      if (!Number.isFinite(pt[k]) || Math.abs(pt[k]) > lengthLimit) {
        return fail('PARAMETER', `curve-body-pattern: curve coordinates must be within ±${lengthLimit} mm`);
      }
    }
  }
  return curve;
}

/** Build piecewise arc-length + double-reflection RMF sampler over oriented NURBS curves. */
function buildSampler(pieces: readonly OrientedPiece[], fail: Refuse) {
  const spans: SmoothSpan[] = [];
  for (let pieceIdx = 0; pieceIdx < pieces.length; pieceIdx++) {
    const piece = pieces[pieceIdx];
    const c = piece.curve;
    const p = c.degree;
    const n = c.controlPoints.length;
    const pieceSpans: SmoothSpan[] = [];
    for (let k = p; k < n; k++) {
      const u0 = c.knots[k], u1 = c.knots[k + 1];
      if (!(u1 > u0)) continue;
      const linear = p === 1 && c.weights[k - 1] === c.weights[k];
      pieceSpans.push({ pieceIdx, knotSpan: k, u0, u1, linear });
    }
    if (piece.reversed) pieceSpans.reverse();
    spans.push(...pieceSpans);
  }
  if (!spans.length) return fail('GEOMETRY', 'curve-body-pattern: guide curve has no positive knot span');

  const curvedSpanCount = spans.reduce((acc, sp) => acc + (sp.linear ? 0 : 1), 0);
  const subPerCurvedSpan = curvedSpanCount > 0 ? Math.max(8, Math.min(48, Math.ceil(384 / curvedSpanCount))) : 1;

  const segments: ArcSegment[] = [];
  let totalLength = 0;
  for (const span of spans) {
    const piece = pieces[span.pieceIdx];
    const subs = span.linear ? 1 : subPerCurvedSpan;
    const uFrom = piece.reversed ? span.u1 : span.u0;
    const uTo = piece.reversed ? span.u0 : span.u1;
    for (let i = 0; i < subs; i++) {
      const a = i / subs, b = (i + 1) / subs;
      const uStart = uFrom + (uTo - uFrom) * a;
      const uEnd = uFrom + (uTo - uFrom) * b;
      const segLen = gaussArcLength(piece, span, uStart, uEnd);
      if (!(segLen > 1e-12)) continue;
      const evStart = evalOrientedSpan(piece, span, uStart);
      const evEnd = evalOrientedSpan(piece, span, uEnd);
      segments.push({
        span, uStart, uEnd,
        sStart: totalLength, sEnd: totalLength + segLen,
        pStart: evStart.point, pEnd: evEnd.point,
        tStart: evStart.tangent, tEnd: evEnd.tangent,
      });
      totalLength += segLen;
    }
  }
  if (!(totalLength > 1e-9) || !segments.length) {
    return fail('GEOMETRY', 'curve-body-pattern: guide curve must have positive arc length');
  }

  const startPt = segments[0].pStart;
  const endPt = segments[segments.length - 1].pEnd;
  const closedTol = Math.max(1e-4, totalLength * 1e-5);
  const closed = dist(startPt, endPt) <= closedTol;

  // Precompute dense RMF normals along segment boundaries.
  const rmfStartNormals: Point[] = new Array(segments.length);
  let curNormal = defaultInitialNormal(segments[0].tStart);
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (i > 0) {
      const prev = segments[i - 1];
      // Transport from previous segment's end to current segment's start (handles C0 tangent corners).
      curNormal = transportNormal(prev.pEnd, prev.tEnd, curNormal, seg.pStart, seg.tStart);
    }
    rmfStartNormals[i] = curNormal;
    curNormal = transportNormal(seg.pStart, seg.tStart, curNormal, seg.pEnd, seg.tEnd);
  }
  const rmfEndNormal = curNormal;

  // On smooth closed 3D loops, distribute minimal holonomy twist so seam closure is C1-continuous.
  // For planar closed loops, holonomyAngle is 0.
  let closureTwistRad = 0;
  if (closed && dot(segments[0].tStart, segments[segments.length - 1].tEnd) > 0.999) {
    const t0 = segments[0].tStart;
    const u0 = rmfStartNormals[0];
    const uEndOrtho = sub(rmfEndNormal, scale(t0, dot(rmfEndNormal, t0)));
    if (len(uEndOrtho) > 1e-12) {
      const ue = unit(uEndOrtho);
      const sinA = dot(cross(ue, u0), t0);
      const cosA = Math.max(-1, Math.min(1, dot(ue, u0)));
      const phi = Math.atan2(sinA, cosA);
      if (Math.abs(phi) > 1e-9) closureTwistRad = phi;
    }
  }

  const sampleAt = (sInput: number) => {
    const s = Math.max(0, Math.min(totalLength, sInput));
    // Binary search segments for sStart <= s <= sEnd.
    let lo = 0, hi = segments.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (segments[mid].sEnd < s) lo = mid + 1;
      else hi = mid;
    }
    const segIdx = lo;
    const seg = segments[segIdx];
    const piece = pieces[seg.span.pieceIdx];
    const segLen = seg.sEnd - seg.sStart;
    const targetLocal = Math.max(0, Math.min(segLen, s - seg.sStart));

    let u: number;
    if (targetLocal <= 1e-13) {
      u = seg.uStart;
    } else if (targetLocal >= segLen - 1e-13) {
      u = seg.uEnd;
    } else if (seg.span.linear) {
      u = seg.uStart + (seg.uEnd - seg.uStart) * (targetLocal / segLen);
    } else {
      // Bracketed Newton-Raphson inversion using 5-point Gauss-Legendre sub-integral.
      let a = seg.uStart, b = seg.uEnd;
      const dir = b >= a ? 1 : -1;
      u = a + (b - a) * (targetLocal / segLen);
      const tolLen = 1e-11 * Math.max(1, totalLength);
      for (let iter = 0; iter < 12; iter++) {
        const curLen = gaussArcLength(piece, seg.span, seg.uStart, u);
        const err = curLen - targetLocal;
        if (Math.abs(err) <= tolLen) break;
        if (err < 0) a = u; else b = u;
        const ev = evalOrientedSpan(piece, seg.span, u);
        const step = ev.speed > 1e-12 ? (err / ev.speed) * dir : 0;
        const candidate = u - step;
        const minB = Math.min(a, b), maxB = Math.max(a, b);
        u = candidate > minB && candidate < maxB ? candidate : 0.5 * (a + b);
      }
    }

    const ev = evalOrientedSpan(piece, seg.span, u);
    let rmfNormal = targetLocal <= 1e-13
      ? rmfStartNormals[segIdx]
      : transportNormal(seg.pStart, seg.tStart, rmfStartNormals[segIdx], ev.point, ev.tangent);
    if (closureTwistRad !== 0) {
      rmfNormal = rotateAroundAxis(rmfNormal, ev.tangent, closureTwistRad * (s / totalLength));
      const ortho = sub(rmfNormal, scale(ev.tangent, dot(rmfNormal, ev.tangent)));
      if (len(ortho) > 1e-12) rmfNormal = unit(ortho);
    }
    return { point: ev.point, tangent: ev.tangent, rmfNormal, piece };
  };

  return { totalLength, closed, sampleAt };
}

/** Compute ordered station arc-lengths for count, fixed spacing, or explicit ratios mode. */
export function computeCurvePatternArcLengths(
  totalLength: number,
  closed: boolean,
  opts: {
    readonly spacingMode: CurveBodyPatternSpacingMode;
    readonly count?: number;
    readonly spacing?: number;
    readonly ratios?: readonly number[];
    readonly startOffset?: number;
    readonly endOffset?: number;
    readonly maxCopies: number;
  },
  fail: Refuse,
): number[] {
  const startOffset = opts.startOffset ?? 0;
  const endOffset = opts.endOffset ?? 0;
  if (!Number.isFinite(startOffset) || startOffset < 0) {
    return fail('PARAMETER', 'curve-body-pattern: startOffset must be a finite non-negative length');
  }
  if (!Number.isFinite(endOffset) || endOffset < 0) {
    return fail('PARAMETER', 'curve-body-pattern: endOffset must be a finite non-negative length');
  }
  const usable = totalLength - startOffset - endOffset;
  const tol = 1e-7 * Math.max(1, totalLength);
  if (usable < -tol) {
    return fail('PARAMETER', 'curve-body-pattern: startOffset + endOffset exceeds curve arc length');
  }
  const safeUsable = Math.max(0, usable);

  if (opts.spacingMode === 'count') {
    const count = opts.count;
    if (typeof count !== 'number' || !Number.isInteger(count) || count < 1 || count > opts.maxCopies) {
      return fail('PARAMETER', `curve-body-pattern: count must be an integer from 1 to ${opts.maxCopies}`);
    }
    if (count === 1) return [startOffset];
    if (!(safeUsable > tol)) {
      return fail('PARAMETER', 'curve-body-pattern: usable curve span must be positive for count > 1');
    }
    // On a closed loop with zero offsets, avoid placing overlapping copies at s = 0 and s = L.
    const fullClosedLoop = closed && startOffset <= tol && endOffset <= tol;
    const denom = fullClosedLoop ? count : count - 1;
    return Array.from({ length: count }, (_, k) => startOffset + (safeUsable * k) / denom);
  }

  if (opts.spacingMode === 'spacing') {
    const spacing = opts.spacing;
    if (typeof spacing !== 'number' || !Number.isFinite(spacing) || !(spacing > 0)) {
      return fail('PARAMETER', 'curve-body-pattern: spacing must be a positive finite length');
    }
    const fullClosedLoop = closed && startOffset <= tol && endOffset <= tol;
    if (opts.count !== undefined) {
      if (!Number.isInteger(opts.count) || opts.count < 1 || opts.count > opts.maxCopies) {
        return fail('PARAMETER', `curve-body-pattern: count must be an integer from 1 to ${opts.maxCopies}`);
      }
      const needed = (opts.count - 1) * spacing;
      if (needed > safeUsable + tol) {
        return fail('PARAMETER', 'curve-body-pattern: requested count and spacing exceed usable curve length');
      }
      if (fullClosedLoop && opts.count > 1 && Math.abs(needed - totalLength) <= tol) {
        return fail('PARAMETER', 'curve-body-pattern: last copy overlaps the closed loop start');
      }
      return Array.from({ length: opts.count }, (_, k) => startOffset + k * spacing);
    }
    let count = Math.floor((safeUsable + tol) / spacing) + 1;
    if (fullClosedLoop && count > 1 && Math.abs((count - 1) * spacing - totalLength) <= tol) {
      count -= 1;
    }
    if (count > opts.maxCopies) {
      return fail('PARAMETER', `curve-body-pattern: spacing produces ${count} copies, exceeding maximum ${opts.maxCopies}`);
    }
    return Array.from({ length: count }, (_, k) => startOffset + k * spacing);
  }

  if (opts.spacingMode === 'ratios') {
    const ratios = opts.ratios;
    if (!Array.isArray(ratios) || ratios.length < 1 || ratios.length > opts.maxCopies) {
      return fail('PARAMETER', `curve-body-pattern: ratios must contain 1 to ${opts.maxCopies} values in [0, 1]`);
    }
    const out: number[] = [];
    for (const r of ratios) {
      if (typeof r !== 'number' || !Number.isFinite(r) || r < 0 || r > 1) {
        return fail('PARAMETER', 'curve-body-pattern: every ratio must be a finite number in [0, 1]');
      }
      out.push(startOffset + r * safeUsable);
    }
    return out;
  }

  return fail('INPUT', `curve-body-pattern: unknown spacingMode "${String(opts.spacingMode)}"`);
}

/** Plan exact curve stations and rigid transforms for a curve-driven body pattern. */
export function planCurveBodyPattern(options: CurveBodyPatternPlanOptions, fail: Refuse): CurveBodyPatternPlan {
  const maxCopies = options.maxCopies ?? 64;
  const lengthLimit = options.lengthLimit ?? 10000;
  const orientation = options.orientation;
  if (orientation !== 'follow-tangent' && orientation !== 'keep-orientation' && orientation !== 'surface-normal') {
    return fail('INPUT', `curve-body-pattern: unknown orientation "${String(orientation)}"`);
  }
  const bankDeg = options.bankDeg ?? 0;
  if (typeof bankDeg !== 'number' || !Number.isFinite(bankDeg) || Math.abs(bankDeg) > 3600) {
    return fail('PARAMETER', 'curve-body-pattern: bankDeg must be a finite angle within ±3600°');
  }
  const anchor = options.anchor ?? 'center';
  if (anchor !== 'center' && anchor !== 'origin' && anchor !== 'relative') {
    return fail('INPUT', `curve-body-pattern: unknown anchor "${String(anchor)}"`);
  }

  let pieces: OrientedPiece[];
  if (options.brepEdge) {
    pieces = resolveBrepEdgeChain(options.brepEdge.brep, options.brepEdge.edges, options.brepEdge.face, fail);
  } else if (options.curves && options.curves.length > 0) {
    pieces = options.curves.map((raw, i) => ({ curve: validateRawCurve(raw, i, lengthLimit, fail), reversed: false }));
  } else {
    return fail('INPUT', 'curve-body-pattern: either path curves or brepEdge must be provided');
  }

  const sampler = buildSampler(pieces, fail);
  const arcLengths = computeCurvePatternArcLengths(sampler.totalLength, sampler.closed, {
    spacingMode: options.spacingMode,
    count: options.count,
    spacing: options.spacing,
    ratios: options.ratios,
    startOffset: options.startOffset,
    endOffset: options.endOffset,
    maxCopies,
  }, fail);

  const bankRad = (bankDeg * Math.PI) / 180;
  const cosB = Math.cos(bankRad), sinB = Math.sin(bankRad);
  const seedCenter: Point = options.seedCenter ?? [0, 0, 0];

  const resolveStationFrame = (s: number) => {
    const sample = sampler.sampleAt(s);
    const tangent = sample.tangent;
    let normal: Point;
    if (orientation === 'surface-normal') {
      let rawNormal: Point | null = null;
      if (sample.piece.hostFace) {
        rawNormal = brepFaceOutwardNormal(sample.piece.hostFace, sample.point, sample.piece.hostBrepScale ?? 1);
      } else if (options.referenceNormal && len(options.referenceNormal) > 1e-12) {
        rawNormal = unit(options.referenceNormal);
      }
      if (!rawNormal) {
        return fail('REFERENCE', 'curve-body-pattern: surface-normal orientation requires a B-rep edge on a host face or a planar reference normal');
      }
      const perp = sub(rawNormal, scale(tangent, dot(rawNormal, tangent)));
      if (!(len(perp) > 1e-9)) {
        return fail('GEOMETRY', 'curve-body-pattern: host face normal is parallel to the curve tangent');
      }
      normal = unit(perp);
    } else {
      normal = sample.rmfNormal;
    }

    // Base right-handed orthonormal frame: X = tangent, Z = normal, Y = Z × X.
    const binormal0 = unit(cross(normal, tangent));
    const normal0 = unit(cross(tangent, binormal0));
    if (orientation === 'keep-orientation' || bankRad === 0) {
      return { point: sample.point, tangent, binormal: binormal0, normal: normal0, unbankedBinormal: binormal0, unbankedNormal: normal0 };
    }
    const binormal = unit(add(scale(binormal0, cosB), scale(normal0, sinB)));
    const bankedNormal = unit(add(scale(binormal0, -sinB), scale(normal0, cosB)));
    return { point: sample.point, tangent, binormal, normal: bankedNormal, unbankedBinormal: binormal0, unbankedNormal: normal0 };
  };

  const frames = arcLengths.map(s => resolveStationFrame(s));
  const p0 = frames[0].point;
  // Unbanked reference frame at station 0 for 'relative' anchor mode so bankDeg still applies cleanly.
  const r0 = orientation === 'keep-orientation'
    ? IDENTITY_MAT
    : frameMatrix(frames[0].tangent, frames[0].unbankedBinormal, frames[0].unbankedNormal);

  const stations: CurveBodyPatternStation[] = frames.map((fr, index) => {
    const s = arcLengths[index];
    const ratio = sampler.totalLength > 0 ? s / sampler.totalLength : 0;
    let matrix: BrepAffine['matrix'];
    let offset: Point;

    if (orientation === 'keep-orientation') {
      matrix = IDENTITY_MAT;
      const refPt = anchor === 'relative' ? p0 : anchor === 'origin' ? ([0, 0, 0] as Point) : seedCenter;
      offset = sub(fr.point, refPt);
    } else {
      const rk = frameMatrix(fr.tangent, fr.binormal, fr.normal);
      if (anchor === 'relative') {
        matrix = mulMatT(rk, r0);
        offset = sub(fr.point, mulMatVec(matrix, p0));
      } else {
        const refPt = anchor === 'origin' ? ([0, 0, 0] as Point) : seedCenter;
        matrix = rk;
        offset = sub(fr.point, mulMatVec(matrix, refPt));
      }
    }

    return {
      index,
      arcLength: s,
      ratio,
      point: fr.point,
      tangent: fr.tangent,
      normal: fr.normal,
      binormal: fr.binormal,
      matrix,
      offset,
    };
  });

  return { totalLength: sampler.totalLength, closed: sampler.closed, stations };
}

/** Bounding-box center of a B-rep solid (used as default seed anchor). */
export function brepBoundingCenter(brep: Brep): Point {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const v of brep.vertices) {
    const p = v.point;
    if (p[0] < minX) minX = p[0]; if (p[0] > maxX) maxX = p[0];
    if (p[1] < minY) minY = p[1]; if (p[1] > maxY) maxY = p[1];
    if (p[2] < minZ) minZ = p[2]; if (p[2] > maxZ) maxZ = p[2];
  }
  for (const e of brep.edges) {
    for (const p of e.curve.controlPoints) {
      if (p[0] < minX) minX = p[0]; if (p[0] > maxX) maxX = p[0];
      if (p[1] < minY) minY = p[1]; if (p[1] > maxY) maxY = p[1];
      if (p[2] < minZ) minZ = p[2]; if (p[2] > maxZ) maxZ = p[2];
    }
  }
  if (!Number.isFinite(minX)) return [0, 0, 0];
  return [0.5 * (minX + maxX), 0.5 * (minY + maxY), 0.5 * (minZ + maxZ)];
}
