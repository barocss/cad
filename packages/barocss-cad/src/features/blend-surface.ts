// Blend Surface (layer 3 feature):
// Builds a smooth G0 (Position), G1 (Tangent / cubic Bézier), or G2 (Curvature / quintic Bézier)
// NURBS transition surface bridging two open edge chains or two closed edge loops on one or two
// bodies, matching adjacent face outward tangents and normal curvatures with adjustable Bulge 1/2.
import { KernelError } from '../core/barocss-error.js';
import {
  curveDomain, evaluateCurve, evaluateSurface, surfaceDomain, validateCurve, validateSurface,
} from '../core/math.js';
import { add, cross, dot, len, scale, sub, unit } from '../core/vec3.js';
import { geometryScaleMM, linearToleranceMM } from '../numeric-policy.js';
import {
  buildBrep, checkBrep, nurbsOf as surfaceOfFace,
  type Brep, type BrepFace, type BrepFaceInput,
} from '../brep/brep-core.js';
import { curveReversed } from '../nurbs/curves/curve-segment.js';
import {
  closestSurfacePointUV, curveTangentAt, normalizeBrepEdgeNames, surfaceFrameAt,
  type BrepBodyInput, type BrepEdgeInput, type BrepVertexInput,
} from '../brep/freeform-surface-utils.js';
import type { Curve, Point, Surface } from '../types.js';

export type BlendContinuity = 'g0' | 'g1' | 'g2';

export interface BlendSideInput {
  readonly body?: string;
  readonly brep: Brep;
  readonly edges: readonly string[];
  readonly referenceFace?: string;
}

export interface BlendSurfaceOptions {
  readonly id?: string;
  readonly sideA: BlendSideInput;
  readonly sideB: BlendSideInput;
  readonly continuity?: BlendContinuity;
  readonly bulge1?: number;
  readonly bulge2?: number;
  readonly flipA?: boolean;
  readonly flipB?: boolean;
  readonly reverse?: boolean;
  readonly tolerance?: number;
}

export interface BlendSurfaceReport {
  readonly faceCount: number;
  readonly edgeCount: number;
  readonly closedLoop: boolean;
  readonly continuity: BlendContinuity;
  readonly bulge1: number;
  readonly bulge2: number;
  readonly maxG1AngleDeg: number;
}

export interface BlendSurfaceResult {
  readonly brep: Brep;
  readonly report: BlendSurfaceReport;
}

export class BlendSurfaceError extends KernelError {
  constructor(readonly refusal: 'INPUT' | 'PARAMETER' | 'REFERENCE' | 'GEOMETRY', detail: string) {
    super(`blend surface: ${detail}`, { code: refusal });
    this.name = 'BlendSurfaceError';
  }
}

const KNOTS_G0: readonly number[] = [0, 0, 1, 1];
const KNOTS_G1: readonly number[] = [0, 0, 0, 0, 1, 1, 1, 1];
const KNOTS_G2: readonly number[] = [0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1];
const REV_CHOICES: readonly boolean[] = [false, true];

interface ChainSeg {
  readonly curve: Curve;
  readonly pStart: Point;
  readonly pEnd: Point;
  readonly adjFace?: {
    readonly face: BrepFace;
    readonly surface: Surface;
    /** True when the oriented chain segment runs in the same direction as this face's coedge. */
    readonly sameAsCoedge: boolean;
  };
}

interface SideSample {
  readonly point: Point;
  readonly edgeTangent: Point;
  readonly normal: Point;
  readonly outward: Point;
  readonly curvature: number;
  readonly hasFace: boolean;
}

function buildOrderedSideChain(side: BlendSideInput, label: string, tol: number): { segs: ChainSeg[]; closed: boolean } {
  const { brep, edges: requested, referenceFace } = side;
  if (!requested.length) throw new BlendSurfaceError('INPUT', `select at least one edge for ${label}`);

  const loopById = new Map(brep.loops.map(l => [l.id, l]));
  const ceById = new Map(brep.coedges.map(c => [c.id, c]));
  const faceUsesByEdge = new Map<string, { face: BrepFace; surface: Surface; edgeForward: boolean }[]>();
  for (const face of brep.faces) {
    const surf = surfaceOfFace(face, 'blend surface');
    for (const lid of face.loops) {
      const loop = loopById.get(lid);
      if (!loop) continue;
      for (const cid of loop.coedges) {
        const ce = ceById.get(cid);
        if (!ce) continue;
        const entry = { face, surface: surf, edgeForward: ce.sense === 'forward' };
        const list = faceUsesByEdge.get(ce.edge);
        if (list) list.push(entry);
        else faceUsesByEdge.set(ce.edge, [entry]);
      }
    }
  }

  const seenIds = new Set<string>();
  const rawSegs: {
    curve: Curve;
    p0: Point;
    p1: Point;
    faceOpts: { face: BrepFace; surface: Surface; edgeForward: boolean }[];
  }[] = [];

  for (const req of requested) {
    const matched = brep.edges.filter(e => e.name === req || e.id === req);
    if (!matched.length) throw new BlendSurfaceError('REFERENCE', `edge ${req} does not exist on ${label}`);
    for (const e of matched) {
      if (seenIds.has(e.id)) throw new BlendSurfaceError('INPUT', `duplicate edge ${req} in ${label}`);
      seenIds.add(e.id);
      const [t0, t1] = curveDomain(e.curve);
      let faceOpts = faceUsesByEdge.get(e.id) ?? [];
      if (referenceFace) {
        const exact = faceOpts.filter(f => f.face.name === referenceFace || f.face.id === referenceFace);
        if (exact.length) faceOpts = exact;
      }
      rawSegs.push({
        curve: e.curve,
        p0: evaluateCurve(e.curve, t0),
        p1: evaluateCurve(e.curve, t1),
        faceOpts,
      });
    }
  }

  const snapTol = Math.max(tol * 25, 1e-3);
  const used = new Array<boolean>(rawSegs.length).fill(false);
  const ordered: {
    curve: Curve;
    pStart: Point;
    pEnd: Point;
    reversed: boolean;
    faceOpts: { face: BrepFace; surface: Surface; edgeForward: boolean }[];
  }[] = [];

  // Start at a free endpoint if open, else segment 0.
  let startIdx = 0;
  for (let i = 0; i < rawSegs.length; i++) {
    let deg0 = 0;
    for (let j = 0; j < rawSegs.length; j++) {
      if (i === j) continue;
      if (len(sub(rawSegs[i].p0, rawSegs[j].p0)) <= snapTol || len(sub(rawSegs[i].p0, rawSegs[j].p1)) <= snapTol) deg0++;
    }
    if (deg0 === 0) { startIdx = i; break; }
  }

  used[startIdx] = true;
  ordered.push({
    curve: rawSegs[startIdx].curve,
    pStart: rawSegs[startIdx].p0,
    pEnd: rawSegs[startIdx].p1,
    reversed: false,
    faceOpts: rawSegs[startIdx].faceOpts,
  });

  while (ordered.length < rawSegs.length) {
    const tail = ordered[ordered.length - 1].pEnd;
    let found = false;
    for (let i = 0; i < rawSegs.length; i++) {
      if (used[i]) continue;
      if (len(sub(rawSegs[i].p0, tail)) <= snapTol) {
        used[i] = true;
        ordered.push({ curve: rawSegs[i].curve, pStart: rawSegs[i].p0, pEnd: rawSegs[i].p1, reversed: false, faceOpts: rawSegs[i].faceOpts });
        found = true;
        break;
      }
      if (len(sub(rawSegs[i].p1, tail)) <= snapTol) {
        used[i] = true;
        ordered.push({ curve: curveReversed(rawSegs[i].curve), pStart: rawSegs[i].p1, pEnd: rawSegs[i].p0, reversed: true, faceOpts: rawSegs[i].faceOpts });
        found = true;
        break;
      }
    }
    if (found) continue;
    const head = ordered[0].pStart;
    for (let i = 0; i < rawSegs.length; i++) {
      if (used[i]) continue;
      if (len(sub(rawSegs[i].p1, head)) <= snapTol) {
        used[i] = true;
        ordered.unshift({ curve: rawSegs[i].curve, pStart: rawSegs[i].p0, pEnd: rawSegs[i].p1, reversed: false, faceOpts: rawSegs[i].faceOpts });
        found = true;
        break;
      }
      if (len(sub(rawSegs[i].p0, head)) <= snapTol) {
        used[i] = true;
        ordered.unshift({ curve: curveReversed(rawSegs[i].curve), pStart: rawSegs[i].p1, pEnd: rawSegs[i].p0, reversed: true, faceOpts: rawSegs[i].faceOpts });
        found = true;
        break;
      }
    }
    if (!found) {
      throw new BlendSurfaceError('GEOMETRY', `selected edges on ${label} do not form a single connected chain`);
    }
  }

  const closed = len(sub(ordered[0].pStart, ordered[ordered.length - 1].pEnd)) <= snapTol;
  const segs: ChainSeg[] = ordered.map(o => {
    const f0 = o.faceOpts[0];
    return {
      curve: o.curve,
      pStart: o.pStart,
      pEnd: o.pEnd,
      ...(f0 ? {
        adjFace: {
          face: f0.face,
          surface: f0.surface,
          sameAsCoedge: o.reversed ? !f0.edgeForward : f0.edgeForward,
        },
      } : {}),
    };
  });
  return { segs, closed };
}

function sampleSideAtArcLength(segs: readonly ChainSeg[], closed: boolean): {
  totalLength: number;
  evalPointAt(sNorm: number): Point;
  evalAt(sNorm: number, flipOutward: boolean): SideSample;
} {
  const perSeg = 32;
  const pts: Point[] = [];
  const segIdx: number[] = [];
  const segU: number[] = [];
  const cumLen: number[] = [0];
  let total = 0;

  for (let si = 0; si < segs.length; si++) {
    const c = segs[si].curve;
    const [t0, t1] = curveDomain(c);
    const kStart = si === 0 ? 0 : 1;
    for (let k = kStart; k <= perSeg; k++) {
      const u = t0 + ((t1 - t0) * k) / perSeg;
      const p = evaluateCurve(c, u);
      if (pts.length > 0) {
        total += len(sub(p, pts[pts.length - 1]));
        cumLen.push(total);
      }
      pts.push(p);
      segIdx.push(si);
      segU.push(u);
    }
  }
  if (!(total > 1e-6)) {
    throw new BlendSurfaceError('GEOMETRY', 'blend edge chain has zero arc length');
  }

  const evalPointAt = (sNorm: number): Point => {
    const clamped = closed ? (((sNorm % 1) + 1) % 1) : Math.max(0, Math.min(1, sNorm));
    const target = clamped * total;
    let lo = 0;
    let hi = cumLen.length - 1;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (cumLen[mid] <= target) lo = mid;
      else hi = mid;
    }
    const segLen = cumLen[hi] - cumLen[lo];
    const frac = segLen > 1e-12 ? (target - cumLen[lo]) / segLen : 0;
    return add(scale(pts[lo], 1 - frac), scale(pts[hi], frac));
  };

  const evalAt = (sNorm: number, flipOutward: boolean): SideSample => {
    const clamped = closed ? (((sNorm % 1) + 1) % 1) : Math.max(0, Math.min(1, sNorm));
    const target = clamped * total;
    let lo = 0;
    let hi = cumLen.length - 1;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (cumLen[mid] <= target) lo = mid;
      else hi = mid;
    }
    const segLen = cumLen[hi] - cumLen[lo];
    const frac = segLen > 1e-12 ? (target - cumLen[lo]) / segLen : 0;
    const si = segIdx[hi];
    const seg = segs[si];
    const u0 = segIdx[lo] === si ? segU[lo] : curveDomain(seg.curve)[0];
    const u1 = segU[hi];
    const u = u0 + (u1 - u0) * frac;
    const point = evaluateCurve(seg.curve, u);
    const rawTan = curveTangentAt(seg.curve, u);
    const edgeTangent: Point = len(rawTan) > 1e-12 ? unit(rawTan) : [1, 0, 0];

    if (!seg.adjFace) {
      return { point, edgeTangent, normal: [0, 0, 1], outward: [0, 0, 0], curvature: 0, hasFace: false };
    }

    const { face, surface, sameAsCoedge } = seg.adjFace;
    const uv = closestSurfacePointUV(surface, point);
    const frame = surfaceFrameAt(surface, uv.u, uv.v);
    const faceSign = face.sense === 'reversed' ? -1 : 1;
    const normal: Point = scale(frame.normal, faceSign);

    // Outward tangent perpendicular to edgeTangent & normal, pointing AWAY from face interior.
    // For a CCW outer loop around `normal`, inward = normal × coedgeDir, outward = coedgeDir × normal.
    const coedgeDir = sameAsCoedge ? edgeTangent : scale(edgeTangent, -1);
    let outVec = cross(coedgeDir, normal);
    if (len(outVec) <= 1e-9) {
      return { point, edgeTangent, normal, outward: [0, 0, 0], curvature: 0, hasFace: false };
    }
    outVec = unit(outVec);

    // Verify orientation against the surface parameter domain: moving slightly inward (-outVec)
    // should stay closer to the surface interior than moving outward (+outVec).
    const dom = surfaceDomain(surface);
    const uMin = dom.u[0], uMax = dom.u[1], vMin = dom.v[0], vMax = dom.v[1];
    const probeStep = Math.max(total * 0.01, 0.05);
    const probePlus = add(point, scale(outVec, probeStep));
    const probeMinus = add(point, scale(outVec, -probeStep));
    const uvPlus = closestSurfacePointUV(surface, probePlus);
    const uvMinus = closestSurfacePointUV(surface, probeMinus);
    const dPlus = len(sub(evaluateSurface(surface, uvPlus.u, uvPlus.v), probePlus));
    const dMinus = len(sub(evaluateSurface(surface, uvMinus.u, uvMinus.v), probeMinus));
    // If +outVec lies much closer to the face interior than -outVec, flip it so outVec leaves the face.
    if (dPlus + 1e-4 < dMinus) {
      outVec = scale(outVec, -1);
    }
    if (flipOutward) outVec = scale(outVec, -1);

    // Estimate normal curvature along `outVec` via Weingarten finite difference inward into the face.
    let curvature = 0;
    const inDir = scale(outVec, -1);
    const eps = Math.max(total * 0.015, 0.05);
    const pIn = add(point, scale(inDir, eps));
    const uvIn = closestSurfacePointUV(surface, pIn);
    const inClampedU = Math.max(uMin, Math.min(uMax, uvIn.u));
    const inClampedV = Math.max(vMin, Math.min(vMax, uvIn.v));
    const pSurfIn = evaluateSurface(surface, inClampedU, inClampedV);
    const stepActual = len(sub(pSurfIn, point));
    if (stepActual > 1e-5) {
      const fIn = surfaceFrameAt(surface, inClampedU, inClampedV);
      const nIn = scale(fIn.normal, faceSign);
      const stepUnit = unit(sub(pSurfIn, point));
      // κ = -dN/ds · t = -(nIn - normal)/stepActual · stepUnit
      curvature = -dot(sub(nIn, normal), stepUnit) / stepActual;
      if (!Number.isFinite(curvature)) curvature = 0;
    }

    return { point, edgeTangent, normal, outward: outVec, curvature, hasFace: true };
  };

  return { totalLength: total, evalPointAt, evalAt };
}

// ---- Piegl & Tiller global clamped B-spline interpolation -----------------------------------------------

function averagedKnots(params: readonly number[], degree: number): number[] {
  const n = params.length;
  const p = Math.min(degree, n - 1);
  const knots: number[] = [];
  for (let i = 0; i <= p; i++) knots.push(0);
  for (let j = 1; j <= n - p - 1; j++) {
    let sum = 0;
    for (let i = j; i < j + p; i++) sum += params[i];
    knots.push(sum / p);
  }
  for (let i = 0; i <= p; i++) knots.push(1);
  return knots;
}

function evalBasisRow(u: number, degree: number, knots: readonly number[], n: number): number[] {
  const N = new Array<number>(n).fill(0);
  if (u <= knots[0]) { N[0] = 1; return N; }
  if (u >= knots[knots.length - 1]) { N[n - 1] = 1; return N; }
  let span = degree;
  for (let i = degree; i < n; i++) {
    if (u >= knots[i] && u < knots[i + 1]) { span = i; break; }
  }
  const left = new Array<number>(degree + 1).fill(0);
  const right = new Array<number>(degree + 1).fill(0);
  const b = new Array<number>(degree + 1).fill(0);
  b[0] = 1;
  for (let j = 1; j <= degree; j++) {
    left[j] = u - knots[span + 1 - j];
    right[j] = knots[span + j] - u;
    let saved = 0;
    for (let r = 0; r < j; r++) {
      const denom = right[r + 1] + left[j - r];
      const temp = denom > 1e-15 ? b[r] / denom : 0;
      b[r] = saved + right[r + 1] * temp;
      saved = left[j - r] * temp;
    }
    b[j] = saved;
  }
  for (let j = 0; j <= degree; j++) N[span - degree + j] = b[j];
  return N;
}

function solveLinear3D(A: number[][], rhs: readonly Point[]): Point[] {
  const n = rhs.length;
  const M = A.map((row, i) => [...row, rhs[i][0], rhs[i][1], rhs[i][2]]);
  for (let col = 0; col < n; col++) {
    let piv = col;
    let best = Math.abs(M[col][col]);
    for (let r = col + 1; r < n; r++) {
      const v = Math.abs(M[r][col]);
      if (v > best) { best = v; piv = r; }
    }
    if (best < 1e-14) {
      throw new BlendSurfaceError('GEOMETRY', 'singular interpolation matrix along blend edges');
    }
    if (piv !== col) {
      const tmp = M[col]; M[col] = M[piv]; M[piv] = tmp;
    }
    const diag = M[col][col];
    for (let c = col; c < n + 3; c++) M[col][c] /= diag;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = M[r][col];
      if (Math.abs(f) < 1e-16) continue;
      for (let c = col; c < n + 3; c++) M[r][c] -= f * M[col][c];
    }
  }
  return M.map(row => [row[n], row[n + 1], row[n + 2]] as Point);
}

function fitSplinePoles(pts: readonly Point[], params: readonly number[], degree: number): { degree: number; knots: number[]; poles: Point[] } {
  const n = pts.length;
  const p = Math.min(degree, n - 1);
  if (p <= 1) {
    return { degree: 1, knots: [0, ...params, 1], poles: pts.map(q => [q[0], q[1], q[2]] as Point) };
  }
  const knots = averagedKnots(params, p);
  const A = params.map(u => evalBasisRow(u, p, knots, n));
  const poles = solveLinear3D(A, pts);
  poles[0] = [pts[0][0], pts[0][1], pts[0][2]];
  poles[n - 1] = [pts[n - 1][0], pts[n - 1][1], pts[n - 1][2]];
  return { degree: p, knots, poles };
}

function isoCurveFromGrid(id: string, degree: number, knots: readonly number[], poles: readonly Point[]): Curve {
  const c: Curve = {
    kind: 'curve',
    id,
    degree,
    knots: [...knots],
    controlPoints: poles.map(p => [p[0], p[1], p[2]] as Point),
    weights: poles.map(() => 1),
  };
  validateCurve(c);
  return c;
}

/**
 * Builds a G0 (Position), G1 (Tangent), or G2 (Curvature) NURBS blend surface bridging two
 * open chains or two closed loops of B-rep edges.
 */
export function blendSurfaceSheet(options: BlendSurfaceOptions): BlendSurfaceResult {
  const id = options.id ?? 'blend_surface';
  const continuity: BlendContinuity = options.continuity ?? 'g1';
  if (continuity !== 'g0' && continuity !== 'g1' && continuity !== 'g2') {
    throw new BlendSurfaceError('PARAMETER', 'continuity must be g0, g1, or g2');
  }
  const bulge1 = options.bulge1 ?? 1;
  const bulge2 = options.bulge2 ?? 1;
  if (!Number.isFinite(bulge1) || bulge1 < 0.05 || bulge1 > 4) {
    throw new BlendSurfaceError('PARAMETER', 'bulge1 must be between 0.05 and 4.0');
  }
  if (!Number.isFinite(bulge2) || bulge2 < 0.05 || bulge2 > 4) {
    throw new BlendSurfaceError('PARAMETER', 'bulge2 must be between 0.05 and 4.0');
  }

  const allPts = [
    ...options.sideA.brep.vertices.map(v => v.point),
    ...options.sideB.brep.vertices.map(v => v.point),
  ];
  const tol = options.tolerance ?? linearToleranceMM(geometryScaleMM(allPts));

  const chainA = buildOrderedSideChain(options.sideA, 'side A', tol);
  const chainB = buildOrderedSideChain(options.sideB, 'side B', tol);
  if (chainA.closed !== chainB.closed) {
    throw new BlendSurfaceError('INPUT', 'both blend chains must be open or both closed');
  }
  const closed = chainA.closed;

  const samplerA = sampleSideAtArcLength(chainA.segs, closed);
  const samplerB = sampleSideAtArcLength(chainB.segs, closed);

  const uStripCount = closed ? 4 : 1;
  const ptsPerStrip = closed ? 7 : 13;
  const totalU = uStripCount * (ptsPerStrip - 1) + 1;

  const flipA = options.flipA === true;
  const flipB = options.flipB === true;

  const samplesA: SideSample[] = [];
  for (let i = 0; i < totalU; i++) {
    samplesA.push(samplerA.evalAt(i / (totalU - 1), flipA));
  }

  // Find zero-twist alignment of side B relative to side A, then optionally reverse it.
  let bestShift = 0;
  let bestRev = false;
  let bestCost = Infinity;
  const shifts = closed ? 64 : 1;
  for (const rev of REV_CHOICES) {
    for (let si = 0; si < shifts; si++) {
      const shift = si / shifts;
      let cost = 0;
      for (let i = 0; i < totalU; i++) {
        const f = i / (totalU - 1);
        const t = closed ? (rev ? shift - f : shift + f) : (rev ? 1 - f : f);
        const pb = samplerB.evalPointAt(t);
        const d = sub(pb, samplesA[i].point);
        cost += d[0] * d[0] + d[1] * d[1] + d[2] * d[2];
      }
      if (cost < bestCost) {
        bestCost = cost;
        bestShift = shift;
        bestRev = rev;
      }
    }
  }
  const useRev = options.reverse === true ? !bestRev : bestRev;

  const samplesB: SideSample[] = [];
  let maxChord = 0;
  for (let i = 0; i < totalU; i++) {
    const f = i / (totalU - 1);
    const t = closed ? (useRev ? bestShift - f : bestShift + f) : (useRev ? 1 - f : f);
    const sb = samplerB.evalAt(t, flipB);
    samplesB.push(sb);
    const d = len(sub(sb.point, samplesA[i].point));
    if (d > maxChord) maxChord = d;
  }
  if (!(maxChord > tol * 10)) {
    throw new BlendSurfaceError('GEOMETRY', 'blend edges are coincident; select two separated edges');
  }

  // Construct V-direction Bézier control rows for every U sample.
  const degV = continuity === 'g0' ? 1 : continuity === 'g1' ? 3 : 5;
  const knotsV = continuity === 'g0' ? KNOTS_G0 : continuity === 'g1' ? KNOTS_G1 : KNOTS_G2;
  const vRowCount = degV + 1;
  const vRows: Point[][] = Array.from({ length: vRowCount }, () => new Array<Point>(totalU));

  let maxG1AngleDeg = 0;
  for (let i = 0; i < totalU; i++) {
    const a = samplesA[i];
    const b = samplesB[i];
    const chordVec = sub(b.point, a.point);
    const chord = Math.max(len(chordVec), tol * 10);
    const chordDir = len(chordVec) > 1e-12 ? unit(chordVec) : ([0, 0, 1] as Point);

    const tA: Point = a.hasFace && len(a.outward) > 1e-9 ? a.outward : chordDir;
    const tB: Point = b.hasFace && len(b.outward) > 1e-9 ? b.outward : scale(chordDir, -1);

    if (continuity === 'g0') {
      vRows[0][i] = a.point;
      vRows[1][i] = b.point;
    } else if (continuity === 'g1') {
      const m1 = bulge1 * chord;
      const m2 = bulge2 * chord;
      vRows[0][i] = a.point;
      vRows[1][i] = add(a.point, scale(tA, m1 / 3));
      vRows[2][i] = add(b.point, scale(tB, m2 / 3));
      vRows[3][i] = b.point;
    } else {
      const m1 = bulge1 * chord;
      const m2 = bulge2 * chord;
      const maxNormalLift = 0.35 * chord;
      const liftA = Math.max(-maxNormalLift, Math.min(maxNormalLift, (m1 * m1 * a.curvature) / 20));
      const liftB = Math.max(-maxNormalLift, Math.min(maxNormalLift, (m2 * m2 * b.curvature) / 20));
      vRows[0][i] = a.point;
      vRows[1][i] = add(a.point, scale(tA, m1 / 5));
      vRows[2][i] = add(add(a.point, scale(tA, (2 * m1) / 5)), scale(a.normal, liftA));
      vRows[3][i] = add(add(b.point, scale(tB, (2 * m2) / 5)), scale(b.normal, liftB));
      vRows[4][i] = add(b.point, scale(tB, m2 / 5));
      vRows[5][i] = b.point;
    }
  }

  // Fit U-direction B-splines for each strip and pack tensor-product NURBS surfaces.
  const paramsU = Array.from({ length: ptsPerStrip }, (_, i) => i / (ptsPerStrip - 1));
  const degU = Math.min(3, ptsPerStrip - 1);

  interface StripPatch {
    surface: Surface;
    uCurveStart: Curve;
    uCurveEnd: Curve;
    vCurveStart: Curve;
    vCurveEnd: Curve;
  }

  const patches: StripPatch[] = [];
  for (let us = 0; us < uStripCount; us++) {
    const uOffset = us * (ptsPerStrip - 1);
    let knotsU: number[] = [];
    let actualDegU = degU;
    const polesByV: Point[][] = [];
    for (let vr = 0; vr < vRowCount; vr++) {
      const stripPts = vRows[vr].slice(uOffset, uOffset + ptsPerStrip);
      const fitted = fitSplinePoles(stripPts, paramsU, degU);
      knotsU = fitted.knots;
      actualDegU = fitted.degree;
      polesByV.push(fitted.poles);
    }

    // Transpose to controlPoints[uIndex][vIndex]
    const controlPoints: Point[][] = [];
    for (let ui = 0; ui < ptsPerStrip; ui++) {
      const col: Point[] = [];
      for (let vr = 0; vr < vRowCount; vr++) col.push(polesByV[vr][ui]);
      controlPoints.push(col);
    }
    const weights = controlPoints.map(row => row.map(() => 1));
    const surface: Surface = {
      kind: 'surface',
      id: `${id}_f_${us}`,
      degreeU: actualDegU,
      degreeV: degV,
      knotsU,
      knotsV: [...knotsV],
      controlPoints,
      weights,
    };
    validateSurface(surface);

    // Measure G1 boundary tangency agreement on the resulting surface
    if (continuity !== 'g0') {
      const midIdx = uOffset + Math.floor((ptsPerStrip - 1) / 2);
      const sampleA = samplesA[midIdx];
      if (sampleA.hasFace) {
        const sFrame = surfaceFrameAt(surface, 0.5, 1e-4);
        const cDot = Math.min(1, Math.abs(dot(sFrame.normal, sampleA.normal)));
        const angleDeg = (Math.acos(cDot) * 180) / Math.PI;
        if (angleDeg > maxG1AngleDeg) maxG1AngleDeg = angleDeg;
      }
    }

    const uStartPoles = controlPoints.map(row => row[0]);
    const uEndPoles = controlPoints.map(row => row[vRowCount - 1]);
    const vStartPoles = controlPoints[0];
    const vEndPoles = controlPoints[ptsPerStrip - 1];

    patches.push({
      surface,
      uCurveStart: isoCurveFromGrid(`${id}_eu0_${us}`, actualDegU, knotsU, uStartPoles),
      uCurveEnd: isoCurveFromGrid(`${id}_eu1_${us}`, actualDegU, knotsU, uEndPoles),
      vCurveStart: isoCurveFromGrid(`${id}_ev_${us}_0`, degV, knotsV, vStartPoles),
      vCurveEnd: isoCurveFromGrid(`${id}_ev_${us}_1`, degV, knotsV, vEndPoles),
    });
  }

  // Assemble exact shared vertices, edges, and faces into a strict sheet B-rep.
  const uStationCount = closed ? uStripCount : uStripCount + 1;
  const vertices: BrepVertexInput[] = [];
  const vertId = (vk: number, uk: number) => `${id}_v${vk}_${uk}`;
  for (let uk = 0; uk < uStationCount; uk++) {
    const idx = uk * (ptsPerStrip - 1);
    const pA = vRows[0][idx];
    const pB = vRows[vRowCount - 1][idx];
    vertices.push({ id: vertId(0, uk), point: [pA[0], pA[1], pA[2]], tolerance: tol });
    vertices.push({ id: vertId(1, uk), point: [pB[0], pB[1], pB[2]], tolerance: tol });
  }

  const edges: BrepEdgeInput[] = [];
  const uEdgeId = (vk: number, us: number) => `${id}_eu${vk}_${us}`;
  const vEdgeId = (uk: number) => `${id}_ev_${uk}`;
  const nextU = (us: number) => (closed ? (us + 1) % uStripCount : us + 1);

  for (let us = 0; us < uStripCount; us++) {
    edges.push({
      id: uEdgeId(0, us),
      curve: { ...patches[us].uCurveStart, id: uEdgeId(0, us) },
      vertices: [vertId(0, us), vertId(0, nextU(us))],
      tolerance: tol,
    });
    edges.push({
      id: uEdgeId(1, us),
      curve: { ...patches[us].uCurveEnd, id: uEdgeId(1, us) },
      vertices: [vertId(1, us), vertId(1, nextU(us))],
      tolerance: tol,
    });
  }
  for (let uk = 0; uk < uStationCount; uk++) {
    const eId = vEdgeId(uk);
    const curve = uk < uStripCount
      ? { ...patches[uk].vCurveStart, id: eId }
      : { ...patches[uStripCount - 1].vCurveEnd, id: eId };
    edges.push({
      id: eId,
      curve,
      vertices: [vertId(0, uk), vertId(1, uk)],
      tolerance: tol,
    });
  }

  const faces: BrepFaceInput[] = [];
  for (let us = 0; us < uStripCount; us++) {
    const uNext = nextU(us);
    faces.push({
      id: `${id}_f${us}`,
      name: `${id}.blend${us}`,
      surface: patches[us].surface,
      sense: 'forward',
      loops: [{
        kind: 'outer',
        uses: [
          { edge: uEdgeId(0, us), sense: 'forward' },
          { edge: vEdgeId(uNext), sense: 'forward' },
          { edge: uEdgeId(1, us), sense: 'reversed' },
          { edge: vEdgeId(us), sense: 'reversed' },
        ],
      }],
    });
  }

  const body: BrepBodyInput = {
    id: `${id}_sheet`,
    kind: 'sheet',
    shells: [{ id: `${id}_shell`, closed: false, faces }],
  };

  const brep = buildBrep({
    source: { family: 'blend-surface', id },
    vertices,
    edges,
    bodies: [body],
    tolerance: tol,
  });
  normalizeBrepEdgeNames(brep);
  const check = checkBrep(brep, { strict: true });
  if (!check.valid) {
    throw new BlendSurfaceError(
      'GEOMETRY',
      `blend surface produced invalid B-rep (${check.issues.slice(0, 3).join('; ')})`,
    );
  }

  return {
    brep,
    report: {
      faceCount: brep.faces.length,
      edgeCount: brep.edges.length,
      closedLoop: closed,
      continuity,
      bulge1,
      bulge2,
      maxG1AngleDeg: Number(maxG1AngleDeg.toFixed(3)),
    },
  };
}
