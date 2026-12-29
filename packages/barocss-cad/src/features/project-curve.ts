// Project 2D/3D sketch curves onto one or more B-rep faces (planar, cylindrical, conical, spherical,
// lofted/NURBS) to produce associative 3D NURBS curves lying strictly on the target surfaces.
import { KernelError } from '../core/barocss-error.js';
import { curveDomain, curveEvaluator, evaluateSurface, surfaceDomain, surfaceEvaluator, validateCurve, makeCurve } from '../core/math.js';
import { evaluateCurveD1, surfaceD1Evaluator, type SurfaceD1Result } from '../core/derivatives.js';
import { add, cross, dist, dot, len, orthonormalBasis3, scale, sub, unit, addScaled, subScaled, dotSub, midpoint3, div3, neg, lenSq, reject3, clone3 } from '../core/vec3.js';
import { linearToleranceMM } from '../numeric-policy.js';
import { closestPointOnSurface, surfaceD1Near, surfaceSeedGrid, type SurfaceSeedGrid } from '../nurbs/surfaces/surface-closest.js';
import { isFacetFace, type Brep, type BrepFace, isLineCurve, senseSign } from '../brep/brep-core.js';
import { normalOut, to2, type GFace } from '../brep/analytic-surface.js';
import { buildAnalyticFaces } from '../brep/analytic-boolean.js';
import { locateInRegion } from '../brep/curved-arrangement.js';
import { interpolateCurvePlain, type PlainPoint } from './fit-plain.js';
import type { Curve, Point, Surface } from '../types.js';

import { isFiniteNum } from '../core/kernel-ssot-utils.js';

export type ProjectCurveMode = 'along-direction' | 'closest-point';

export type ProjectCurveRefusal =
  | 'PROJECT_CURVE_CURVE'
  | 'PROJECT_CURVE_FACES'
  | 'PROJECT_CURVE_DIRECTION'
  | 'PROJECT_CURVE_UNSUPPORTED_FACE'
  | 'PROJECT_CURVE_MISS'
  | 'PROJECT_CURVE_OFF_FACE';

export type ProjectCurveErrorCode = ProjectCurveRefusal;

export class ProjectCurveError extends KernelError {
  constructor(
    readonly refusal: 'INPUT' | 'REFERENCE' | 'SELECTION' | 'CAPABILITY' | 'GEOMETRY',
    readonly code: ProjectCurveErrorCode,
    detail: string,
  ) {
    super(`[${code}] Project curve: ${detail}`);
    this.name = 'ProjectCurveError';
  }
}

export interface ProjectCurveInput {
  readonly id?: string;
  readonly brep: Brep;
  readonly faces: readonly string[];
  readonly curves: readonly Curve[];
  readonly mode: ProjectCurveMode;
  /** Direction vector for `along-direction` projection. Must be non-zero and finite. */
  readonly direction?: readonly [number, number, number];
  /**
   * When true (default), portions of a curve extending beyond the target face(s) are trimmed cleanly
   * at face boundaries. When false, any portion leaving the target face(s) is refused with
   * `PROJECT_CURVE_OFF_FACE`.
   */
  readonly trimToFace?: boolean;
  /** Target point-on-surface tolerance in mm (default 1e-4 mm). */
  readonly tolerance?: number;
}

export interface ProjectedCurvePiece {
  readonly curve: Curve;
  readonly faces: readonly string[];
  readonly closed: boolean;
  readonly trimmed: boolean;
  readonly chainedFaces: number;
  readonly lengthMM: number;
  readonly maxSurfaceErrorMM: number;
}

export interface ProjectCurveReportPiece {
  readonly id: string;
  readonly faces: readonly string[];
  readonly closed: boolean;
  readonly trimmed: boolean;
  readonly lengthMM: number;
  readonly maxSurfaceErrorMM: number;
}

export interface ProjectCurveReport {
  readonly mode: ProjectCurveMode;
  readonly direction?: readonly [number, number, number];
  readonly targetFaces: readonly string[];
  readonly inputCurveCount: number;
  readonly outputCurveCount: number;
  readonly trimmed: boolean;
  readonly chainedFaceTransitions: number;
  readonly maxSurfaceErrorMM: number;
  readonly pieces: readonly ProjectCurveReportPiece[];
}

export interface ProjectCurveResult {
  readonly curves: readonly Curve[];
  readonly pieces: readonly ProjectedCurvePiece[];
  readonly report: ProjectCurveReport;
}

interface RayGrid {
  readonly n: number;
  readonly u: readonly [number, number];
  readonly v: readonly [number, number];
  readonly pts: Float64Array;
}

export interface TargetFace {
  readonly index: number;
  readonly name: string;
  readonly face: BrepFace;
  readonly gface: GFace;
  readonly surface: Surface;
  readonly domain: { readonly u: readonly [number, number]; readonly v: readonly [number, number] };
  readonly closedU: boolean;
  readonly closedV: boolean;
  readonly scaleMM: number;
  readonly regionTol: number;
  readonly boundaryCurves: readonly Curve[];
  d1?: (u: number, v: number) => SurfaceD1Result;
  seedGrid?: SurfaceSeedGrid;
  rayGrid?: RayGrid;
}

export interface SurfaceHit {
  readonly faceIndex: number;
  readonly point: Point;
  readonly uv: readonly [number, number];
  readonly paramS: number;
  readonly dist: number;
  readonly normal: Point;
}

interface TraceRun {
  readonly tStart: number;
  readonly tEnd: number;
  readonly startHit: SurfaceHit;
  readonly endHit: SurfaceHit;
  readonly faceSet: Set<number>;
  readonly chainedTransitions: number;
  readonly trimmed: boolean;
  readonly branchSign?: -1 | 1;
  readonly reversed?: boolean;
  readonly silhouetteGroupId?: number;
}

interface FittedRun {
  readonly curve: Curve;
  readonly faces: readonly string[];
  readonly trimmed: boolean;
  readonly chainedTransitions: number;
  readonly inputClosed: boolean;
}

const DEFAULT_TOLERANCE_MM = 1e-4;
const RAY_GRID_N = 28;
const INITIAL_TRACE_SAMPLES = 64;
const BISECTION_STEPS = 52;
const TANGENT_NORMAL_DOT = 0.995; // ~5.7 degrees for tangent-adjacent faces (fillets, split seams)
const MAX_ADAPTIVE_POINTS = 64;
const MAX_CURVE_POLES = 64;

const baseName = (name: string): string => name.replace(/#\d+$/, '');

export function orthonormalBasis(d: Point): { readonly e1: Point; readonly e2: Point } {
  const { u, v } = orthonormalBasis3(d);
  return { e1: clone3(u), e2: clone3(v) };
}

function closesAlongAxis(surface: Surface, U: readonly [number, number], V: readonly [number, number], along: 0 | 1, tol: number): boolean {
  const ev = surfaceEvaluator(surface);
  for (let k = 0; k <= 2; k++) {
    const t = along === 0 ? V[0] + (V[1] - V[0]) * k / 2 : U[0] + (U[1] - U[0]) * k / 2;
    const a = along === 0 ? ev(U[0], t) : ev(t, V[0]);
    const b = along === 0 ? ev(U[1], t) : ev(t, V[1]);
    if (dist(a, b) > tol) return false;
  }
  return true;
}

export function brepScaleMM(brep: Brep): number {
  let s = 1;
  for (const v of brep.vertices) {
    for (let k = 0; k < 3; k++) {
      const a = Math.abs(v.point[k]);
      if (a > s) s = a;
    }
  }
  return s;
}

export function resolveTargetFaces(brep: Brep, refs: readonly string[]): TargetFace[] {
  if (!Array.isArray(refs) || refs.length === 0) {
    throw new ProjectCurveError('INPUT', 'PROJECT_CURVE_FACES', 'select at least one target face.');
  }
  const scaleMM = brepScaleMM(brep);
  const tol = Math.max(1e-5, 10 * linearToleranceMM(scaleMM));
  const matchedIndices: number[] = [];
  const seen = new Set<number>();

  for (const rawRef of refs) {
    if (typeof rawRef !== 'string' || !rawRef.trim()) {
      throw new ProjectCurveError('INPUT', 'PROJECT_CURVE_FACES', 'each target face name must be a non-empty string.');
    }
    const ref = rawRef.trim();
    const exact = brep.faces.findIndex(f => f.id === ref || f.name === ref);
    if (exact >= 0) {
      if (!seen.has(exact)) { seen.add(exact); matchedIndices.push(exact); }
      continue;
    }
    const byBase: number[] = [];
    for (let i = 0; i < brep.faces.length; i++) {
      const n = brep.faces[i].name;
      if (n !== undefined && baseName(n) === ref) byBase.push(i);
    }
    if (!byBase.length) {
      throw new ProjectCurveError('REFERENCE', 'PROJECT_CURVE_FACES', `target face "${ref}" was not found on the body.`);
    }
    for (const idx of byBase) {
      if (!seen.has(idx)) { seen.add(idx); matchedIndices.push(idx); }
    }
  }

  for (const idx of matchedIndices) {
    const face = brep.faces[idx];
    if (isFacetFace(face)) {
      throw new ProjectCurveError(
        'CAPABILITY',
        'PROJECT_CURVE_UNSUPPORTED_FACE',
        `face "${face.name ?? face.id}" is a faceted mesh face; project onto analytic or NURBS faces.`,
      );
    }
  }

  const gfaces = buildAnalyticFaces(brep, tol);
  const loopMap = new Map(brep.loops.map(l => [l.id, l]));
  const coedgeMap = new Map(brep.coedges.map(c => [c.id, c]));
  const edgeMap = new Map(brep.edges.map(e => [e.id, e]));
  return matchedIndices.map((faceIdx, localIdx) => {
    const face = brep.faces[faceIdx];
    const surface = face.surface as Surface;
    const dom = surfaceDomain(surface);
    const seenEdges = new Set<string>();
    const boundaryCurves: Curve[] = [];
    for (const lid of face.loops) {
      const lp = loopMap.get(lid);
      if (!lp) continue;
      for (const cid of lp.coedges) {
        const ce = coedgeMap.get(cid);
        if (!ce || seenEdges.has(ce.edge)) continue;
        seenEdges.add(ce.edge);
        const edge = edgeMap.get(ce.edge);
        if (edge) boundaryCurves.push(edge.curve);
      }
    }
    return {
      index: localIdx,
      name: face.name ?? face.id,
      face,
      gface: gfaces[faceIdx],
      surface,
      domain: dom,
      closedU: closesAlongAxis(surface, dom.u, dom.v, 0, tol * 2),
      closedV: closesAlongAxis(surface, dom.u, dom.v, 1, tol * 2),
      scaleMM,
      regionTol: tol,
      boundaryCurves,
    };
  });
}

function getD1(tf: TargetFace): (u: number, v: number) => SurfaceD1Result {
  if (!tf.d1) tf.d1 = surfaceD1Evaluator(tf.surface);
  return tf.d1;
}

export function getSeedGrid(tf: TargetFace): SurfaceSeedGrid {
  if (!tf.seedGrid) tf.seedGrid = surfaceSeedGrid(tf.surface, RAY_GRID_N);
  return tf.seedGrid;
}

function getRayGrid(tf: TargetFace): RayGrid {
  if (!tf.rayGrid) {
    const n = RAY_GRID_N;
    const { u, v } = tf.domain;
    const ev = surfaceEvaluator(tf.surface);
    const pts = new Float64Array(3 * (n + 1) * (n + 1));
    for (let i = 0; i <= n; i++) {
      const ui = i === n ? u[1] : u[0] + (u[1] - u[0]) * i / n;
      for (let j = 0; j <= n; j++) {
        const vj = j === n ? v[1] : v[0] + (v[1] - v[0]) * j / n;
        const p = ev(ui, vj);
        const k = 3 * (i * (n + 1) + j);
        pts[k] = p[0]; pts[k + 1] = p[1]; pts[k + 2] = p[2];
      }
    }
    tf.rayGrid = { n, u, v, pts };
  }
  return tf.rayGrid;
}

export function surfaceNormalOutward(tf: TargetFace, u: number, v: number): Point {
  const r = surfaceD1Near(tf.surface, u, v, tf.domain.u, tf.domain.v);
  const c = cross(r.du, r.dv);
  const l = len(c);
  if (!(l > 1e-18)) return [0, 0, 1];
  const sign = senseSign(tf.face.sense);
  return [c[0] * sign / l, c[1] * sign / l, c[2] * sign / l];
}

export function isInsideFace(tf: TargetFace, p: Point, uv?: readonly [number, number]): boolean {
  const s = tf.gface.surf;
  if (s.kind === 'nurbs' && uv) {
    const p2: [number, number] = [uv[0] * s.ku, uv[1] * s.kv];
    return locateInRegion(p2, tf.gface.region, tf.regionTol) !== 'out';
  }
  const p2 = to2(tf.gface, p);
  return locateInRegion(p2, tf.gface.region, tf.regionTol) !== 'out';
}

function solveRayNurbs(
  tf: TargetFace,
  Q: Point,
  D: Point,
  uInit: number,
  vInit: number,
  sInit: number,
): SurfaceHit | null {
  const U = tf.domain.u, V = tf.domain.v;
  const uSpan = U[1] - U[0], vSpan = V[1] - V[0];
  const d1 = getD1(tf);
  const safeD1 = (uu: number, vv: number): SurfaceD1Result | null => {
    const cu = Math.min(U[1], Math.max(U[0], uu));
    const cv = Math.min(V[1], Math.max(V[0], vv));
    try { return d1(cu, cv); } catch {
      try { return surfaceD1Near(tf.surface, cu, cv, U, V); } catch { return null; }
    }
  };

  let u = Math.min(U[1], Math.max(U[0], uInit));
  let v = Math.min(V[1], Math.max(V[0], vInit));
  let s = sInit;
  const epsPos = Math.max(1e-9, 1e-10 * tf.scaleMM);
  const padU = 1e-3 * uSpan, padV = 1e-3 * vSpan;

  let cur = safeD1(u, v);
  if (!cur) return null;
  let fx = cur.point[0] - Q[0] - s * D[0];
  let fy = cur.point[1] - Q[1] - s * D[1];
  let fz = cur.point[2] - Q[2] - s * D[2];
  let err2 = fx * fx + fy * fy + fz * fz;

  for (let it = 0; it < 28; it++) {
    if (err2 <= epsPos * epsPos) break;
    const su = cur.du, sv = cur.dv;
    // Jacobian columns: [su, sv, -D]. Solve J * [du, dv, ds]^T = -F via Cramer's rule.
    const c1 = cross(sv, neg(D));
    const det = dot(su, c1);
    if (!(Math.abs(det) > 1e-24)) break;
    const c2 = cross(neg(D), su);
    const c3 = cross(su, sv);
    const rF: Point = [-fx, -fy, -fz];
    const du = dot(rF, c1) / det;
    const dv = dot(rF, c2) / det;
    const ds = dot(rF, c3) / det;
    if (!Number.isFinite(du) || !Number.isFinite(dv) || !Number.isFinite(ds)) break;

    let alpha = 1;
    let accepted = false;
    for (let ls = 0; ls < 10; ls++, alpha *= 0.5) {
      let nu = u + alpha * du;
      let nv = v + alpha * dv;
      const ns = s + alpha * ds;
      if (tf.closedU) {
        while (nu < U[0]) nu += uSpan;
        while (nu > U[1]) nu -= uSpan;
      } else {
        nu = Math.min(U[1] + padU, Math.max(U[0] - padU, nu));
      }
      if (tf.closedV) {
        while (nv < V[0]) nv += vSpan;
        while (nv > V[1]) nv -= vSpan;
      } else {
        nv = Math.min(V[1] + padV, Math.max(V[0] - padV, nv));
      }
      const next = safeD1(nu, nv);
      if (!next) continue;
      // If slightly outside open domain, linearize outward so boundary exit is detected cleanly.
      const cu = Math.min(U[1], Math.max(U[0], nu));
      const cv = Math.min(V[1], Math.max(V[0], nv));
      const px = next.point[0] + (nu - cu) * next.du[0] + (nv - cv) * next.dv[0];
      const py = next.point[1] + (nu - cu) * next.du[1] + (nv - cv) * next.dv[1];
      const pz = next.point[2] + (nu - cu) * next.du[2] + (nv - cv) * next.dv[2];
      const nfx = px - Q[0] - ns * D[0];
      const nfy = py - Q[1] - ns * D[1];
      const nfz = pz - Q[2] - ns * D[2];
      const nerr2 = nfx * nfx + nfy * nfy + nfz * nfz;
      if (nerr2 < err2 || nerr2 <= epsPos * epsPos) {
        u = nu; v = nv; s = ns; cur = next;
        fx = nfx; fy = nfy; fz = nfz; err2 = nerr2;
        accepted = true;
        break;
      }
    }
    if (!accepted) break;
  }

  // Must land strictly inside the open parameter domain.
  const domEpsU = 1e-6 * uSpan, domEpsV = 1e-6 * vSpan;
  if (!tf.closedU && (u < U[0] - domEpsU || u > U[1] + domEpsU)) return null;
  if (!tf.closedV && (v < V[0] - domEpsV || v > V[1] + domEpsV)) return null;
  const cu = Math.min(U[1], Math.max(U[0], u));
  const cv = Math.min(V[1], Math.max(V[0], v));
  const p = evaluateSurface(tf.surface, cu, cv);
  const rayPt = addScaled(Q, D, s);
  const residual = dist(p, rayPt);
  if (!(residual <= Math.max(1e-6, 1e-7 * tf.scaleMM))) return null;
  if (!isInsideFace(tf, p, [cu, cv])) return null;
  return {
    faceIndex: tf.index,
    point: p,
    uv: [cu, cv],
    paramS: s,
    dist: Math.abs(s),
    normal: surfaceNormalOutward(tf, cu, cv),
  };
}

function rayHitsFace(
  tf: TargetFace,
  Q: Point,
  D: Point,
  e1: Point,
  e2: Point,
  prevHit: SurfaceHit | null,
): SurfaceHit[] {
  const s = tf.gface.surf;
  // 1. Exact planar fast path
  if (s.kind === 'plane') {
    const denom = dot(D, s.n);
    if (Math.abs(denom) <= 1e-10) return [];
    const t = dotSub(s.o, Q, s.n) / denom;
    const P = addScaled(Q, D, t);
    if (!isInsideFace(tf, P)) return [];
    return [{ faceIndex: tf.index, point: P, uv: [0, 0], paramS: t, dist: Math.abs(t), normal: normalOut(tf.gface, P) }];
  }

  // 2. Exact cylindrical fast path
  if (s.kind === 'cylinder') {
    const oc = sub(Q, s.c);
    const dPerp = subScaled(D, s.a, dot(D, s.a));
    const oPerp = subScaled(oc, s.a, dot(oc, s.a));
    const A = lenSq(dPerp);
    if (A <= 1e-14) return [];
    const B = dot(oPerp, dPerp);
    const C = lenSq(oPerp) - s.r * s.r;
    const disc = B * B - A * C;
    if (disc < -1e-9 * s.r * s.r * A) return [];
    const sd = Math.sqrt(Math.max(0, disc));
    const roots = sd <= 1e-12 * s.r * Math.sqrt(A) ? [-B / A] : [(-B - sd) / A, (-B + sd) / A];
    const hits: SurfaceHit[] = [];
    for (const t of roots) {
      const rawP = addScaled(Q, D, t);
      const rel = sub(rawP, s.c);
      const h = dot(rel, s.a);
      const rad = subScaled(rel, s.a, h);
      const rl = len(rad);
      const P: Point = rl > 1e-12 ? addScaled(addScaled(s.c, s.a, h), rad, s.r / rl) : rawP;
      if (!isInsideFace(tf, P)) continue;
      hits.push({ faceIndex: tf.index, point: P, uv: [0, 0], paramS: t, dist: Math.abs(t), normal: normalOut(tf.gface, P) });
    }
    return hits;
  }

  // 3. Exact conical analytic fast path (when descriptor is present)
  if (tf.face.analytic?.kind === 'cone') {
    const { origin, axis, radius: r0, halfAngle, outward } = tf.face.analytic;
    const k = Math.tan(halfAngle);
    const cosA = Math.cos(halfAngle);
    const sinA = Math.sin(halfAngle);
    const oc = sub(Q, origin);
    const h0 = dot(oc, axis);
    const dh = dot(D, axis);
    const ocPerp = subScaled(oc, axis, h0);
    const dPerp = subScaled(D, axis, dh);
    const rStart = r0 + k * h0;
    const dr = k * dh;
    const A = lenSq(dPerp) - dr * dr;
    const B = dot(ocPerp, dPerp) - rStart * dr;
    const C = lenSq(ocPerp) - rStart * rStart;
    const roots: number[] = [];
    if (Math.abs(A) <= 1e-12) {
      if (Math.abs(B) > 1e-12) roots.push(-C / (2 * B));
    } else {
      const disc = B * B - A * C;
      const scaleR = Math.max(1, Math.abs(rStart));
      if (disc >= -1e-9 * scaleR * scaleR * Math.abs(A)) {
        const sd = Math.sqrt(Math.max(0, disc));
        if (sd <= 1e-12 * scaleR * Math.sqrt(Math.abs(A))) {
          roots.push(-B / A);
        } else {
          roots.push((-B - sd) / A, (-B + sd) / A);
        }
      }
    }
    const hits: SurfaceHit[] = [];
    for (const t of roots) {
      const rawP = addScaled(Q, D, t);
      const w = sub(rawP, origin);
      const h = dot(w, axis);
      const R = r0 + k * h;
      if (R < -1e-9) continue;
      const rad = subScaled(w, axis, h);
      const rl = len(rad);
      const radDir: Point = rl > 1e-12 ? div3(rad, rl) : [1, 0, 0];
      const P: Point = rl > 1e-12 ? addScaled(addScaled(origin, axis, h), radDir, Math.max(0, R)) : addScaled(origin, axis, h);
      const cp = closestPointOnSurface(tf.surface, P, { grid: getSeedGrid(tf) });
      if (cp.distance > Math.max(1e-4, 10 * tf.regionTol)) continue;
      if (!isInsideFace(tf, cp.point, [cp.u, cp.v])) continue;
      const nrm = scale(unit(subScaled(scale(radDir, cosA), axis, sinA)), outward);
      hits.push({
        faceIndex: tf.index,
        point: cp.point,
        uv: [cp.u, cp.v],
        paramS: t,
        dist: Math.abs(t),
        normal: nrm,
      });
    }
    return hits;
  }

  // 4. Exact spherical analytic fast path (when descriptor is present)
  if (tf.face.analytic?.kind === 'sphere') {
    const { center, radius } = tf.face.analytic;
    const oc = sub(Q, center);
    const B = dot(oc, D);
    const C = lenSq(oc) - radius * radius;
    const disc = B * B - C;
    if (disc < -1e-9 * radius * radius) return [];
    const sd = Math.sqrt(Math.max(0, disc));
    const roots = sd <= 1e-12 * radius ? [-B] : [-B - sd, -B + sd];
    const hits: SurfaceHit[] = [];
    for (const t of roots) {
      const rawP = addScaled(Q, D, t);
      const rad = sub(rawP, center);
      const rl = len(rad);
      const P: Point = rl > 1e-12 ? addScaled(center, rad, radius / rl) : rawP;
      const cp = closestPointOnSurface(tf.surface, P, { grid: getSeedGrid(tf) });
      if (cp.distance > Math.max(1e-4, 10 * tf.regionTol)) continue;
      if (!isInsideFace(tf, cp.point, [cp.u, cp.v])) continue;
      hits.push({
        faceIndex: tf.index,
        point: cp.point,
        uv: [cp.u, cp.v],
        paramS: t,
        dist: Math.abs(t),
        normal: scale(unit(rad), tf.face.analytic.outward),
      });
    }
    return hits;
  }

  // 4. General NURBS / cone / sphere (revolved) / lofted / freeform surface ray intersection
  const hits: SurfaceHit[] = [];
  const pushUnique = (hit: SurfaceHit | null) => {
    if (!hit) return;
    for (const existing of hits) {
      if (Math.abs(existing.paramS - hit.paramS) <= 1e-4 && dist(existing.point, hit.point) <= 1e-4) return;
    }
    hits.push(hit);
  };

  if (prevHit && prevHit.faceIndex === tf.index) {
    pushUnique(solveRayNurbs(tf, Q, D, prevHit.uv[0], prevHit.uv[1], prevHit.paramS));
  }

  const grid = getRayGrid(tf);
  const n = grid.n, stride = n + 1, pts = grid.pts;
  const u0 = grid.u[0], uSpan = grid.u[1] - u0, v0 = grid.v[0], vSpan = grid.v[1] - v0;
  // Project grid vertices into 2D ray coordinates (x, y) and axial coordinate s.
  const gx = new Float64Array(stride * stride);
  const gy = new Float64Array(stride * stride);
  const gs = new Float64Array(stride * stride);
  for (let idx = 0; idx < stride * stride; idx++) {
    const k = idx * 3;
    const dx = pts[k] - Q[0], dy = pts[k + 1] - Q[1], dz = pts[k + 2] - Q[2];
    gx[idx] = dx * e1[0] + dy * e1[1] + dz * e1[2];
    gy[idx] = dx * e2[0] + dy * e2[1] + dz * e2[2];
    gs[idx] = dx * D[0] + dy * D[1] + dz * D[2];
  }

  const cellSeeds: { u: number; v: number; s: number; score: number }[] = [];
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      const i00 = i * stride + j, i10 = (i + 1) * stride + j, i01 = i * stride + (j + 1), i11 = (i + 1) * stride + (j + 1);
      const minX = Math.min(gx[i00], gx[i10], gx[i01], gx[i11]);
      const maxX = Math.max(gx[i00], gx[i10], gx[i01], gx[i11]);
      const minY = Math.min(gy[i00], gy[i10], gy[i01], gy[i11]);
      const maxY = Math.max(gy[i00], gy[i10], gy[i01], gy[i11]);
      const pad = 0.25 * Math.hypot(maxX - minX, maxY - minY) + 1e-4;
      if (minX <= pad && maxX >= -pad && minY <= pad && maxY >= -pad) {
        const cx = 0.25 * (gx[i00] + gx[i10] + gx[i01] + gx[i11]);
        const cy = 0.25 * (gy[i00] + gy[i10] + gy[i01] + gy[i11]);
        const cs = 0.25 * (gs[i00] + gs[i10] + gs[i01] + gs[i11]);
        cellSeeds.push({
          u: u0 + uSpan * (i + 0.5) / n,
          v: v0 + vSpan * (j + 0.5) / n,
          s: cs,
          score: cx * cx + cy * cy,
        });
      }
    }
  }
  cellSeeds.sort((a, b) => a.score - b.score);
  const maxSeeds = Math.min(cellSeeds.length, 16);
  for (let k = 0; k < maxSeeds; k++) {
    const seed = cellSeeds[k];
    pushUnique(solveRayNurbs(tf, Q, D, seed.u, seed.v, seed.s));
  }
  return hits;
}

function closestHitFace(tf: TargetFace, Q: Point, prevHit: SurfaceHit | null): SurfaceHit | null {
  const s = tf.gface.surf;
  // 1. Planar exact normal projection
  if (s.kind === 'plane') {
    const d = dotSub(Q, s.o, s.n);
    const P = subScaled(Q, s.n, d);
    if (!isInsideFace(tf, P)) return null;
    return { faceIndex: tf.index, point: P, uv: [0, 0], paramS: d, dist: Math.abs(d), normal: normalOut(tf.gface, P) };
  }

  // 2. Cylindrical exact radial projection
  if (s.kind === 'cylinder') {
    const oc = sub(Q, s.c);
    const h = dot(oc, s.a);
    const radial = subScaled(oc, s.a, h);
    const rl = len(radial);
    let dir: Point;
    if (rl > 1e-10) {
      dir = div3(radial, rl);
    } else if (prevHit && prevHit.faceIndex === tf.index) {
      const prevRel = sub(prevHit.point, s.c);
      const prevRad = subScaled(prevRel, s.a, dot(prevRel, s.a));
      const pl = len(prevRad);
      if (!(pl > 1e-10)) return null;
      dir = div3(prevRad, pl);
    } else {
      return null;
    }
    const P = addScaled(addScaled(s.c, s.a, h), dir, s.r);
    if (!isInsideFace(tf, P)) return null;
    return {
      faceIndex: tf.index,
      point: P,
      uv: [0, 0],
      paramS: rl - s.r,
      dist: dist(P, Q),
      normal: normalOut(tf.gface, P),
    };
  }

  // 3. Spherical exact radial projection (when descriptor is present)
  if (tf.face.analytic?.kind === 'sphere') {
    const { center, radius } = tf.face.analytic;
    const v = sub(Q, center);
    const vl = len(v);
    if (!(vl > 1e-10)) return null;
    const dir = div3(v, vl);
    const P = addScaled(center, dir, radius);
    const cp = closestPointOnSurface(tf.surface, P, { grid: getSeedGrid(tf) });
    if (cp.distance > Math.max(1e-4, 10 * tf.regionTol)) return null;
    if (!isInsideFace(tf, cp.point, [cp.u, cp.v])) return null;
    return {
      faceIndex: tf.index,
      point: cp.point,
      uv: [cp.u, cp.v],
      paramS: vl - radius,
      dist: Math.abs(vl - radius),
      normal: scale(dir, tf.face.analytic.outward),
    };
  }

  // 3b. Toroidal exact closest-point projection (when descriptor is present)
  if (tf.face.analytic?.kind === 'torus') {
    const { center, axis, majorRadius, minorRadius, outward } = tf.face.analytic;
    const v = sub(Q, center);
    const vPlanar = reject3(v, axis);
    const rp = len(vPlanar);
    let eR: Point;
    if (rp > 1e-10) {
      eR = div3(vPlanar, rp);
    } else if (prevHit && prevHit.faceIndex === tf.index) {
      const pv = sub(prevHit.point, center);
      const pvPlanar = reject3(pv, axis);
      const pl = len(pvPlanar);
      if (!(pl > 1e-10)) return null;
      eR = div3(pvPlanar, pl);
    } else {
      return null;
    }
    const ringPt = addScaled(center, eR, majorRadius);
    const tubeVec = sub(Q, ringPt);
    const tl = len(tubeVec);
    if (!(tl > 1e-10)) return null;
    const tubeDir = div3(tubeVec, tl);
    const P = addScaled(ringPt, tubeDir, minorRadius);
    const cp = prevHit && prevHit.faceIndex === tf.index
      ? closestPointOnSurface(tf.surface, P, { seed: prevHit.uv })
      : closestPointOnSurface(tf.surface, P, { grid: getSeedGrid(tf) });
    const bestCp = prevHit && prevHit.faceIndex === tf.index && cp.distance > Math.max(1e-4, 10 * tf.regionTol)
      ? closestPointOnSurface(tf.surface, P, { grid: getSeedGrid(tf) })
      : cp;
    if (bestCp.distance > Math.max(1e-4, 10 * tf.regionTol)) return null;
    if (!isInsideFace(tf, bestCp.point, [bestCp.u, bestCp.v])) return null;
    return {
      faceIndex: tf.index,
      point: bestCp.point,
      uv: [bestCp.u, bestCp.v],
      paramS: tl - minorRadius,
      dist: dist(bestCp.point, Q),
      normal: scale(tubeDir, outward),
    };
  }

  // 4. General NURBS / cone / sphere (revolved) / lofted normal projection
  const grid = getSeedGrid(tf);
  let cp = prevHit && prevHit.faceIndex === tf.index
    ? closestPointOnSurface(tf.surface, Q, { seed: prevHit.uv })
    : closestPointOnSurface(tf.surface, Q, { grid });
  // Cross-check against global grid when warm-started to prevent getting trapped in a local minimum.
  if (prevHit && prevHit.faceIndex === tf.index && cp.distance > tf.regionTol) {
    const globalCp = closestPointOnSurface(tf.surface, Q, { grid });
    if (globalCp.distance + 1e-7 < cp.distance) cp = globalCp;
  }

  // Reject clamped domain-boundary points whose true normal foot lies outside the open patch.
  const U = tf.domain.u, V = tf.domain.v;
  const epsU = 1e-6 * (U[1] - U[0]), epsV = 1e-6 * (V[1] - V[0]);
  if (cp.distance > tf.regionTol) {
    const d1 = surfaceD1Near(tf.surface, cp.u, cp.v, U, V);
    const r = sub(cp.point, Q);
    const duLen = len(d1.du), dvLen = len(d1.dv);
    const edgeTol = Math.max(1e-7, 0.25 * tf.regionTol);
    const angTol = 1e-6;
    if (!tf.closedU && duLen > 1e-12) {
      const offU = dot(r, d1.du) / duLen;
      const gu = offU / cp.distance;
      if (cp.u <= U[0] + epsU && (offU > edgeTol || gu > angTol)) return null;
      if (cp.u >= U[1] - epsU && (offU < -edgeTol || gu < -angTol)) return null;
    }
    if (!tf.closedV && dvLen > 1e-12) {
      const offV = dot(r, d1.dv) / dvLen;
      const gv = offV / cp.distance;
      if (cp.v <= V[0] + epsV && (offV > edgeTol || gv > angTol)) return null;
      if (cp.v >= V[1] - epsV && (offV < -edgeTol || gv < -angTol)) return null;
    }
  }

  if (!isInsideFace(tf, cp.point, [cp.u, cp.v])) return null;
  return {
    faceIndex: tf.index,
    point: cp.point,
    uv: [cp.u, cp.v],
    paramS: cp.distance,
    dist: cp.distance,
    normal: surfaceNormalOutward(tf, cp.u, cp.v),
  };
}

function selectBestHit(hits: readonly SurfaceHit[], prevHit: SurfaceHit | null, mode: ProjectCurveMode): SurfaceHit | null {
  if (!hits.length) return null;
  if (hits.length === 1) return hits[0];

  if (prevHit) {
    // Prefer spatial & branch continuity with the previous sample.
    let best = hits[0];
    let bestScore = Infinity;
    for (const h of hits) {
      const spatial = dist(h.point, prevHit.point);
      const facePenalty = h.faceIndex === prevHit.faceIndex ? 0 : 1e-5;
      const distPenalty = mode === 'closest-point' ? h.dist * 0.25 : 0;
      const score = spatial + facePenalty + distPenalty;
      if (score < bestScore) { bestScore = score; best = h; }
    }
    return best;
  }

  if (mode === 'along-direction') {
    let best = hits[0];
    for (let i = 1; i < hits.length; i++) {
      const h = hits[i];
      const diff = Math.abs(h.paramS) - Math.abs(best.paramS);
      if (diff < -1e-6 || (Math.abs(diff) <= 1e-6 && h.paramS > best.paramS)) {
        best = h;
      }
    }
    return best;
  }

  let best = hits[0];
  for (let i = 1; i < hits.length; i++) {
    if (hits[i].dist < best.dist - 1e-7) best = hits[i];
  }
  return best;
}

export function projectPointOntoFaces(
  faces: readonly TargetFace[],
  Q: Point,
  mode: ProjectCurveMode,
  dir: Point | null,
  basis: { readonly e1: Point; readonly e2: Point } | null,
  prevHit: SurfaceHit | null,
  branchSign?: -1 | 1,
): SurfaceHit | null {
  const hits: SurfaceHit[] = [];
  if (mode === 'along-direction') {
    for (const tf of faces) {
      const faceHits = rayHitsFace(tf, Q, dir!, basis!.e1, basis!.e2, prevHit);
      if (branchSign === undefined) {
        for (const h of faceHits) hits.push(h);
      } else if (faceHits.length === 2) {
        // Strictly partition double-root rays on a single curved face by dot(normal, dir):
        // branchSign < 0 keeps the front-facing root (smaller dot), branchSign > 0 keeps the back-facing root.
        const d0 = dot(faceHits[0].normal, dir!);
        const d1 = dot(faceHits[1].normal, dir!);
        if (branchSign < 0) {
          if (d0 <= d1 && d0 <= 1e-6) hits.push(faceHits[0]);
          else if (d1 < d0 && d1 <= 1e-6) hits.push(faceHits[1]);
        } else {
          if (d0 >= d1 && d0 >= -1e-6) hits.push(faceHits[0]);
          else if (d1 > d0 && d1 >= -1e-6) hits.push(faceHits[1]);
        }
      } else {
        for (const h of faceHits) {
          const nd = dot(h.normal, dir!);
          if (branchSign < 0 ? nd <= 1e-6 : nd >= -1e-6) hits.push(h);
        }
      }
    }
  } else {
    for (const tf of faces) {
      const h = closestHitFace(tf, Q, prevHit);
      if (h) hits.push(h);
    }
  }
  return selectBestHit(hits, prevHit, mode);
}

/**
 * Collect all intersections along ray `Q + s * dir` with `minS <= s <= maxS` across `faces`,
 * ordered by increasing `paramS`.
 */
export function rayIntersectionsInRange(
  faces: readonly TargetFace[],
  Q: Point,
  dir: Point,
  basis: { readonly e1: Point; readonly e2: Point },
  minS: number,
  maxS: number,
): SurfaceHit[] {
  const out: SurfaceHit[] = [];
  for (let i = 0; i < faces.length; i++) {
    const faceHits = rayHitsFace(faces[i], Q, dir, basis.e1, basis.e2, null);
    for (let j = 0; j < faceHits.length; j++) {
      const h = faceHits[j];
      if (h.paramS >= minS && h.paramS <= maxS) out.push(h);
    }
  }
  out.sort((a, b) => a.paramS - b.paramS);
  return out;
}

/** Split a NURBS curve into smooth spans at C0 corner knots (multiplicity >= degree with tangent jump). */
export function smoothSpansOf(curve: Curve): { readonly t0: number; readonly t1: number }[] {
  const [dom0, dom1] = curveDomain(curve);
  const p = curve.degree;
  const U = curve.knots;
  const splits = [dom0];

  if (p === 1) {
    // Degree-1 polyline: split at every distinct interior knot with a corner turn.
    for (let i = 2; i < U.length - 2; i++) {
      if (U[i] > splits[splits.length - 1] + 1e-12 && U[i] < dom1 - 1e-12) {
        splits.push(U[i]);
      }
    }
  } else {
    let i = p + 1;
    const end = U.length - p - 1;
    while (i < end) {
      const k = U[i];
      let mult = 1;
      while (i + mult < end && U[i + mult] === k) mult++;
      if (mult >= p && k > splits[splits.length - 1] + 1e-12 && k < dom1 - 1e-12) {
        // Check if tangents actually jump at this C0 knot.
        const eps = 1e-6 * (dom1 - dom0);
        try {
          const left = evaluateCurveD1(curve, Math.max(dom0, k - eps)).derivative;
          const right = evaluateCurveD1(curve, Math.min(dom1, k + eps)).derivative;
          const ll = len(left), rl = len(right);
          const normDot = ll > 1e-12 && rl > 1e-12 ? dot(left, right) / (ll * rl) : 0;
          const speedJump = ll > 1e-12 && rl > 1e-12 && Math.abs(ll - rl) > 1e-4 * Math.max(ll, rl);
          if (normDot < 0.9999 || speedJump) {
            splits.push(k);
          }
        } catch {
          splits.push(k);
        }
      }
      i += mult;
    }
  }

  splits.push(dom1);
  const spans: { t0: number; t1: number }[] = [];
  for (let k = 0; k + 1 < splits.length; k++) {
    if (splits[k + 1] - splits[k] > 1e-12) spans.push({ t0: splits[k], t1: splits[k + 1] });
  }
  return spans;
}

function closestPointOnFaceBoundary(tf: TargetFace, p: Point): { readonly point: Point; readonly dist: number } | null {
  if (!tf.boundaryCurves.length) return null;
  let bestDist = Infinity;
  let bestPt: Point | null = null;
  for (const bc of tf.boundaryCurves) {
    const [c0, c1] = curveDomain(bc);
    const ev = curveEvaluator(bc);
    let bestU = c0;
    let bestD = Infinity;
    const steps = 16;
    for (let i = 0; i <= steps; i++) {
      const u = i === steps ? c1 : c0 + ((c1 - c0) * i) / steps;
      const d = dist(ev(u), p);
      if (d < bestD) { bestD = d; bestU = u; }
    }
    let lo = Math.max(c0, bestU - (c1 - c0) / steps);
    let hi = Math.min(c1, bestU + (c1 - c0) / steps);
    for (let k = 0; k < 36; k++) {
      const m1 = hi - (hi - lo) * 0.6180339887498949;
      const m2 = lo + (hi - lo) * 0.6180339887498949;
      if (dist(ev(m1), p) < dist(ev(m2), p)) hi = m2;
      else lo = m1;
    }
    const pOpt = ev(0.5 * (lo + hi));
    const dOpt = dist(pOpt, p);
    if (dOpt < bestDist) {
      bestDist = dOpt;
      bestPt = pOpt;
    }
  }
  return bestPt ? { point: bestPt, dist: bestDist } : null;
}

function snapPointOntoTargetFace(tf: TargetFace, p: Point): Point {
  const s = tf.gface.surf;
  if (s.kind === 'plane') {
    const d = dotSub(p, s.o, s.n);
    return subScaled(p, s.n, d);
  }
  if (s.kind === 'cylinder') {
    const oc = sub(p, s.c);
    const h = dot(oc, s.a);
    const rad = subScaled(oc, s.a, h);
    const rl = len(rad);
    return rl > 1e-12 ? addScaled(addScaled(s.c, s.a, h), rad, s.r / rl) : p;
  }
  if (tf.face.analytic?.kind === 'sphere') {
    const { center, radius } = tf.face.analytic;
    const rad = sub(p, center);
    const rl = len(rad);
    return rl > 1e-12 ? addScaled(center, rad, radius / rl) : p;
  }
  return closestPointOnSurface(tf.surface, p, { grid: getSeedGrid(tf) }).point;
}

function reverseNurbsCurve(curve: Curve): Curve {
  const [u0, u1] = curveDomain(curve);
  const revKnots = [...curve.knots].reverse().map(k => u0 + u1 - k);
  const revPoles = [...curve.controlPoints].reverse().map(p => [...p] as Point);
  const revWeights = [...curve.weights].reverse();
  return makeCurve(curve.id, curve.degree, revKnots, revPoles, revWeights);
}

function snapHitToFaceBoundary(faces: readonly TargetFace[], hit: SurfaceHit, tol: number): SurfaceHit {
  const tf = faces[hit.faceIndex];
  if (!tf) return hit;
  const closest = closestPointOnFaceBoundary(tf, hit.point);
  const snapLimit = Math.max(0.05, 50 * tol);
  if (!closest || closest.dist > snapLimit || closest.dist <= 1e-12) return hit;
  if (minDistanceToTargetFaces(closest.point, [tf]) > Math.max(1e-6, 10 * linearToleranceMM(tf.scaleMM))) return hit;
  return { ...hit, point: closest.point };
}

function traceSmoothSpan(
  at: (t: number) => Point,
  t0: number,
  t1: number,
  faces: readonly TargetFace[],
  mode: ProjectCurveMode,
  dir: Point | null,
  basis: { readonly e1: Point; readonly e2: Point } | null,
  tol: number,
  branchSign?: -1 | 1,
): { readonly runs: TraceRun[]; readonly hadMiss: boolean } {
  const N = INITIAL_TRACE_SAMPLES;
  const ts = new Array<number>(N + 1);
  const hits = new Array<SurfaceHit | null>(N + 1);
  let prev: SurfaceHit | null = null;
  let hadMiss = false;

  for (let i = 0; i <= N; i++) {
    const t = i === N ? t1 : t0 + (t1 - t0) * i / N;
    ts[i] = t;
    const h = projectPointOntoFaces(faces, at(t), mode, dir, basis, prev, branchSign);
    hits[i] = h;
    if (h) prev = h;
    else { hadMiss = true; prev = null; }
  }

  const gapLimit = Math.max(0.05, 50 * tol);

  const bisectBoundary = (tIn: number, hitIn: SurfaceHit, tOut: number): { t: number; hit: SurfaceHit } => {
    let loT = tIn, loH = hitIn, hiT = tOut;
    for (let k = 0; k < BISECTION_STEPS; k++) {
      const midT = 0.5 * (loT + hiT);
      const midH = projectPointOntoFaces(faces, at(midT), mode, dir, basis, loH, branchSign);
      // When locked onto a single silhouette branch (branchSign !== undefined), a same-face hit cannot
      // jump to the opposite root even when dy/dt is huge near a steep silhouette (e.g. tilted/large cylinders).
      const continuous = midH !== null && (
        (branchSign !== undefined && midH.faceIndex === loH.faceIndex) ||
        dist(midH.point, loH.point) <= Math.max(gapLimit * 10, 5)
      );
      if (continuous) {
        loT = midT; loH = midH!;
      } else {
        hiT = midT;
      }
    }
    return { t: loT, hit: snapHitToFaceBoundary(faces, loH, tol) };
  };

  const bisectFaceTransition = (tA: number, hitA: SurfaceHit, tB: number, hitB: SurfaceHit): {
    tA: number; hitA: SurfaceHit; tB: number; hitB: SurfaceHit;
  } => {
    let aT = tA, aH = hitA, bT = tB, bH = hitB;
    for (let k = 0; k < BISECTION_STEPS; k++) {
      const midT = 0.5 * (aT + bT);
      const midH = projectPointOntoFaces(faces, at(midT), mode, dir, basis, aH, branchSign);
      if (!midH) {
        bT = midT;
        continue;
      }
      if (midH.faceIndex === aH.faceIndex) {
        aT = midT; aH = midH;
      } else if (midH.faceIndex === bH.faceIndex) {
        bT = midT; bH = midH;
      } else {
        // Intermediate third face; converge toward aH side.
        bT = midT; bH = midH;
      }
    }
    return { tA: aT, hitA: aH, tB: bT, hitB: bH };
  };

  const runs: TraceRun[] = [];
  let curStartT: number | null = null;
  let curStartHit: SurfaceHit | null = null;
  let curFaces = new Set<number>();
  let curChained = 0;
  let curTrimmed = false;

  const startRun = (t: number, h: SurfaceHit, trimmed: boolean) => {
    curStartT = t;
    curStartHit = h;
    curFaces = new Set([h.faceIndex]);
    curChained = 0;
    curTrimmed = trimmed;
  };
  const finishRun = (t: number, h: SurfaceHit, trimmedEnd: boolean) => {
    if (curStartT !== null && curStartHit !== null && t > curStartT + 1e-11) {
      curFaces.add(h.faceIndex);
      runs.push({
        tStart: curStartT,
        tEnd: t,
        startHit: curStartHit,
        endHit: h,
        faceSet: new Set(curFaces),
        chainedTransitions: curChained,
        trimmed: curTrimmed || trimmedEnd,
        branchSign,
      });
    }
    curStartT = null;
    curStartHit = null;
    curFaces = new Set();
    curChained = 0;
    curTrimmed = false;
  };

  if (hits[0]) {
    startRun(ts[0], hits[0], false);
  }

  for (let i = 0; i < N; i++) {
    const h0 = hits[i], h1 = hits[i + 1];
    if (!h0 && !h1) continue;

    if (h0 && !h1) {
      const b = bisectBoundary(ts[i], h0, ts[i + 1]);
      finishRun(b.t, b.hit, true);
      continue;
    }

    if (!h0 && h1) {
      const b = bisectBoundary(ts[i + 1], h1, ts[i]);
      startRun(b.t, b.hit, true);
      continue;
    }

    // Both h0 and h1 are valid hits.
    const a = h0!, b = h1!;
    if (a.faceIndex !== b.faceIndex) {
      const tr = bisectFaceTransition(ts[i], a, ts[i + 1], b);
      const jump = dist(tr.hitA.point, tr.hitB.point);
      const normalDot = dot(tr.hitA.normal, tr.hitB.normal);
      const sameSurfaceKind = faces[a.faceIndex].gface.surf.kind === faces[b.faceIndex].gface.surf.kind
        && faces[a.faceIndex].gface.surf.kind !== 'plane';
      if (jump <= gapLimit && normalDot >= TANGENT_NORMAL_DOT && sameSurfaceKind) {
        // Smooth same-family tangent seam transition (e.g. cylinder/sphere halves): stay in the same smooth run.
        curFaces.add(b.faceIndex);
        curChained++;
      } else if (jump <= gapLimit) {
        // Continuous face boundary (tangent plane->fillet G1 curvature jump, or C0 crease):
        // split cleanly at the exact shared boundary point so each face fits without curvature ringing,
        // then chain back into one continuous composite NURBS curve.
        const sharedPt: Point = [
          0.5 * (tr.hitA.point[0] + tr.hitB.point[0]),
          0.5 * (tr.hitA.point[1] + tr.hitB.point[1]),
          0.5 * (tr.hitA.point[2] + tr.hitB.point[2]),
        ];
        if (normalDot >= TANGENT_NORMAL_DOT) curChained++;
        finishRun(tr.tA, { ...tr.hitA, point: sharedPt }, false);
        startRun(tr.tB, { ...tr.hitB, point: sharedPt }, false);
      } else {
        // Disconnected jump across a gap or hole.
        finishRun(tr.tA, tr.hitA, true);
        startRun(tr.tB, tr.hitB, true);
      }
    } else {
      // Same face: check for an unexpected spatial jump across a fold/hole.
      const chord3D = dist(at(ts[i]), at(ts[i + 1]));
      const projStep = dist(a.point, b.point);
      if (projStep > Math.max(20 * chord3D, 5 * gapLimit) && projStep > 1) {
        const midT = 0.5 * (ts[i] + ts[i + 1]);
        const midH = projectPointOntoFaces(faces, at(midT), mode, dir, basis, a, branchSign);
        if (!midH || (dist(midH.point, a.point) > 0.75 * projStep && dist(midH.point, b.point) > 0.1 * projStep)) {
          hadMiss = true;
          const b0 = bisectBoundary(ts[i], a, midT);
          finishRun(b0.t, b0.hit, true);
          const b1 = bisectBoundary(ts[i + 1], b, midT);
          startRun(b1.t, b1.hit, true);
        }
      }
    }
  }

  if (hits[N] && curStartT !== null) {
    finishRun(ts[N], hits[N], false);
  }

  return { runs, hadMiss };
}

/**
 * Trace a smooth source span across both silhouette branches (`dot(N, dir) <= 0` and `>= 0`) in
 * along-direction mode. Faces straddling a silhouette (e.g. rotated/tilted cylinders, cones, spheres)
 * are traced cleanly on each monotonic branch without jumping across roots, then stitched smoothly
 * across their shared silhouette point so every projected curve spans boundary-to-boundary.
 */
function traceSpanWithBranches(
  at: (t: number) => Point,
  t0: number,
  t1: number,
  faces: readonly TargetFace[],
  mode: ProjectCurveMode,
  dir: Point | null,
  basis: { readonly e1: Point; readonly e2: Point } | null,
  tol: number,
): { readonly runs: TraceRun[]; readonly hadMiss: boolean } {
  if (mode !== 'along-direction' || !dir || !basis) {
    return traceSmoothSpan(at, t0, t1, faces, mode, dir, basis, tol);
  }
  const neg = traceSmoothSpan(at, t0, t1, faces, mode, dir, basis, tol, -1);
  const pos = traceSmoothSpan(at, t0, t1, faces, mode, dir, basis, tol, 1);

  const silJoinTol = Math.max(2e-2, 100 * tol);
  const gapLimit = Math.max(0.05, 50 * tol);
  const negRuns: TraceRun[] = [...neg.runs];
  const posRuns: TraceRun[] = [...pos.runs];

  const isInteriorSilhouetteHit = (hit: SurfaceHit): boolean => {
    if (Math.abs(dot(hit.normal, dir)) > 0.25) return false;
    const tf = faces[hit.faceIndex];
    if (!tf) return false;
    const b = closestPointOnFaceBoundary(tf, hit.point);
    return !b || b.dist > Math.max(1e-4, 5 * tol);
  };

  const hasEndpointNear = (list: readonly TraceRun[], p: Point): boolean =>
    list.some(r => dist(r.startHit.point, p) <= silJoinTol || dist(r.endHit.point, p) <= silJoinTol);

  const probeOppositeBranchFromSilhouette = (
    srcRun: TraceRun,
    whichEnd: 'start' | 'end',
    oppBranch: -1 | 1,
  ): TraceRun | null => {
    const tSil = whichEnd === 'start' ? srcRun.tStart : srcRun.tEnd;
    const tIn = whichEnd === 'start' ? srcRun.tEnd : srcRun.tStart;
    const silHit = whichEnd === 'start' ? srcRun.startHit : srcRun.endHit;
    const tf = faces[silHit.faceIndex];
    if (!tf) return null;
    const dtSpan = tIn - tSil;
    if (Math.abs(dtSpan) <= 1e-12) return null;
    const seedReach = Math.max(2, 0.25 * tf.scaleMM);
    const fracs = [1e-7, 1e-6, 1e-5, 1e-4, 3e-4, 1e-3, 3e-3, 1e-2, 3e-2, 0.08];
    let probeT: number | null = null;
    let probeHit: SurfaceHit | null = null;
    for (const frac of fracs) {
      const tc = tSil + dtSpan * frac;
      const hc = projectPointOntoFaces([tf], at(tc), mode, dir, basis, null, oppBranch);
      if (hc && dist(hc.point, silHit.point) <= seedReach) {
        probeT = tc;
        probeHit = { ...hc, faceIndex: silHit.faceIndex };
        break;
      }
    }
    if (probeT === null || !probeHit) return null;

    // March from probeT toward tIn until the opposite branch exits the face (e.g. hits the seam).
    const sign = Math.sign(dtSpan);
    let lastT = probeT;
    let lastHit = probeHit;
    let missT: number | null = null;
    let step = Math.max(Math.abs(probeT - tSil), Math.abs(t1 - t0) / 1024);
    const maxStep = Math.abs(t1 - t0) / 32;
    for (let iter = 0; iter < 128; iter++) {
      let nextT = lastT + sign * step;
      const reachedLimit = sign > 0 ? nextT >= tIn : nextT <= tIn;
      if (reachedLimit) nextT = tIn;
      const h = projectPointOntoFaces(faces, at(nextT), mode, dir, basis, lastHit, oppBranch);
      if (h && h.faceIndex === silHit.faceIndex && dist(h.point, lastHit.point) <= Math.max(gapLimit * 20, 10)) {
        lastT = nextT;
        lastHit = h;
        if (reachedLimit) break;
        step = Math.min(maxStep, step * 1.8);
      } else {
        missT = nextT;
        break;
      }
    }

    let farT = lastT;
    let farHit = lastHit;
    if (missT !== null) {
      let loT = lastT, loH = lastHit, hiT = missT;
      for (let k = 0; k < BISECTION_STEPS; k++) {
        const midT = 0.5 * (loT + hiT);
        const midH = projectPointOntoFaces(faces, at(midT), mode, dir, basis, loH, oppBranch);
        if (midH && midH.faceIndex === silHit.faceIndex) {
          loT = midT; loH = midH;
        } else {
          hiT = midT;
        }
      }
      farT = loT;
      farHit = snapHitToFaceBoundary(faces, loH, tol);
    }

    // Refine the silhouette end back toward tSil.
    let silEndT = probeT;
    let silEndHit = probeHit;
    const tBeyondSil = Math.min(t1, Math.max(t0, tSil - sign * Math.max(Math.abs(probeT - tSil), 1e-6 * Math.abs(t1 - t0))));
    if (Math.abs(probeT - tBeyondSil) > 1e-13) {
      let loT = probeT, loH = probeHit, hiT = tBeyondSil;
      for (let k = 0; k < BISECTION_STEPS; k++) {
        const midT = 0.5 * (loT + hiT);
        const midH = projectPointOntoFaces(faces, at(midT), mode, dir, basis, loH, oppBranch);
        if (midH && midH.faceIndex === silHit.faceIndex) {
          loT = midT; loH = midH;
        } else {
          hiT = midT;
        }
      }
      silEndT = loT;
      silEndHit = loH;
    }

    if (Math.abs(farT - silEndT) <= 1e-11) return null;
    const startIsSil = silEndT < farT;
    return {
      tStart: startIsSil ? silEndT : farT,
      tEnd: startIsSil ? farT : silEndT,
      startHit: startIsSil ? silEndHit : farHit,
      endHit: startIsSil ? farHit : silEndHit,
      faceSet: new Set([silHit.faceIndex]),
      chainedTransitions: 0,
      trimmed: true,
      branchSign: oppBranch,
    };
  };

  for (const r of [...negRuns]) {
    if (isInteriorSilhouetteHit(r.startHit) && !hasEndpointNear(posRuns, r.startHit.point)) {
      const recovered = probeOppositeBranchFromSilhouette(r, 'start', 1);
      if (recovered) posRuns.push(recovered);
    }
    if (isInteriorSilhouetteHit(r.endHit) && !hasEndpointNear(posRuns, r.endHit.point)) {
      const recovered = probeOppositeBranchFromSilhouette(r, 'end', 1);
      if (recovered) posRuns.push(recovered);
    }
  }
  for (const r of [...posRuns]) {
    if (isInteriorSilhouetteHit(r.startHit) && !hasEndpointNear(negRuns, r.startHit.point)) {
      const recovered = probeOppositeBranchFromSilhouette(r, 'start', -1);
      if (recovered) negRuns.push(recovered);
    }
    if (isInteriorSilhouetteHit(r.endHit) && !hasEndpointNear(negRuns, r.endHit.point)) {
      const recovered = probeOppositeBranchFromSilhouette(r, 'end', -1);
      if (recovered) negRuns.push(recovered);
    }
  }

  if (negRuns.length === 0) return { runs: posRuns, hadMiss: pos.hadMiss };
  if (posRuns.length === 0) return { runs: negRuns, hadMiss: neg.hadMiss };

  // Build silhouette junction graph between front (-1) and back (+1) runs sharing a silhouette on the same face.
  const allRuns: TraceRun[] = [...negRuns, ...posRuns];
  const nNeg = negRuns.length;
  interface SilLink { readonly otherIdx: number; readonly otherEnd: 'start' | 'end' }
  const links: { start: SilLink | null; end: SilLink | null }[] = allRuns.map(() => ({ start: null, end: null }));

  for (let i = 0; i < nNeg; i++) {
    for (let j = nNeg; j < allRuns.length; j++) {
      const endsA: readonly ('start' | 'end')[] = ['start', 'end'];
      const endsB: readonly ('start' | 'end')[] = ['start', 'end'];
      for (const eA of endsA) {
        if (links[i][eA]) continue;
        const hA = eA === 'start' ? allRuns[i].startHit : allRuns[i].endHit;
        if (Math.abs(dot(hA.normal, dir)) > 0.25) continue;
        for (const eB of endsB) {
          if (links[j][eB]) continue;
          const hB = eB === 'start' ? allRuns[j].startHit : allRuns[j].endHit;
          if (hA.faceIndex !== hB.faceIndex) continue;
          if (Math.abs(dot(hB.normal, dir)) > 0.25) continue;
          if (dist(hA.point, hB.point) <= silJoinTol) {
            const silPt = snapPointOntoTargetFace(faces[hA.faceIndex], midpoint3(hA.point, hB.point));
            allRuns[i] = eA === 'start'
              ? { ...allRuns[i], startHit: { ...hA, point: silPt } }
              : { ...allRuns[i], endHit: { ...hA, point: silPt } };
            allRuns[j] = eB === 'start'
              ? { ...allRuns[j], startHit: { ...hB, point: silPt } }
              : { ...allRuns[j], endHit: { ...hB, point: silPt } };
            links[i][eA] = { otherIdx: j, otherEnd: eB };
            links[j][eB] = { otherIdx: i, otherEnd: eA };
            break;
          }
        }
      }
    }
  }

  const visited = new Array<boolean>(allRuns.length).fill(false);
  const connectedOut: TraceRun[] = [];
  let nextSilGroupId = 1;
  const walkComponent = (startIdx: number, entryEnd: 'start' | 'end') => {
    const groupId = nextSilGroupId++;
    let cur = startIdx;
    let enter = entryEnd;
    while (!visited[cur]) {
      visited[cur] = true;
      const reversed = enter === 'end';
      const exitEnd: 'start' | 'end' = reversed ? 'start' : 'end';
      connectedOut.push(reversed
        ? { ...allRuns[cur], reversed: true, silhouetteGroupId: groupId }
        : { ...allRuns[cur], silhouetteGroupId: groupId });
      const next = links[cur][exitEnd];
      if (!next) break;
      cur = next.otherIdx;
      enter = next.otherEnd;
    }
  };

  // First walk open silhouette-joined chains starting from an unlinked boundary end.
  for (let i = 0; i < allRuns.length; i++) {
    if (visited[i]) continue;
    const hasStart = links[i].start !== null;
    const hasEnd = links[i].end !== null;
    if (hasStart !== hasEnd) {
      walkComponent(i, hasStart ? 'end' : 'start');
    }
  }
  // Then walk any closed silhouette-joined loops (both ends linked).
  for (let i = 0; i < allRuns.length; i++) {
    if (visited[i]) continue;
    if (links[i].start !== null && links[i].end !== null) {
      walkComponent(i, 'start');
    }
  }

  // For unconnected runs (never reaching a silhouette), resolve front-vs-back overlap in t by picking
  // the branch closer to the source curve (smallest average |paramS|, tie-break larger paramS).
  const unconnectedNeg = negRuns.map((_, i) => i).filter(i => !visited[i]);
  const unconnectedPos = posRuns.map((_, k) => nNeg + k).filter(j => !visited[j]);
  const avgAbsS = (r: TraceRun) => 0.5 * (Math.abs(r.startHit.paramS) + Math.abs(r.endHit.paramS));
  const avgS = (r: TraceRun) => 0.5 * (r.startHit.paramS + r.endHit.paramS);
  const overlapFrac = (a: TraceRun, b: TraceRun): number => {
    const ov = Math.min(a.tEnd, b.tEnd) - Math.max(a.tStart, b.tStart);
    const span = Math.max(1e-12, a.tEnd - a.tStart);
    return ov > 0 ? ov / span : 0;
  };
  const prefersAOverB = (a: TraceRun, b: TraceRun): boolean => {
    const diff = avgAbsS(a) - avgAbsS(b);
    if (Math.abs(diff) > 1e-6) return diff < 0;
    return avgS(a) > avgS(b);
  };

  const keptUnconnected: TraceRun[] = [];
  for (const i of unconnectedNeg) {
    const rA = allRuns[i];
    const shadowedByConnected = connectedOut.some(rc => overlapFrac(rA, rc) > 0.5);
    if (shadowedByConnected) continue;
    const shadowedByPos = unconnectedPos.some(j => {
      const rB = allRuns[j];
      return overlapFrac(rA, rB) > 0.5 && !prefersAOverB(rA, rB);
    });
    if (!shadowedByPos) keptUnconnected.push(rA);
  }
  for (const j of unconnectedPos) {
    const rB = allRuns[j];
    const shadowedByConnected = connectedOut.some(rc => overlapFrac(rB, rc) > 0.5);
    if (shadowedByConnected) continue;
    const shadowedByNeg = unconnectedNeg.some(i => {
      const rA = allRuns[i];
      return overlapFrac(rB, rA) > 0.5 && prefersAOverB(rA, rB);
    });
    if (!shadowedByNeg) keptUnconnected.push(rB);
  }

  const finalRuns = [...connectedOut, ...keptUnconnected];
  // Compute accurate span coverage for trimToFace:false detection.
  const intervals = finalRuns.map(r => [r.tStart, r.tEnd] as const).sort((a, b) => a[0] - b[0]);
  const spanTol = Math.max(1e-6, 1e-5 * Math.abs(t1 - t0));
  let coveredTo = t0;
  let hadMiss = intervals.length === 0;
  for (const [a, b] of intervals) {
    if (a > coveredTo + spanTol) {
      hadMiss = true;
      break;
    }
    if (b > coveredTo) coveredTo = b;
  }
  if (coveredTo < t1 - spanTol) hadMiss = true;
  return { runs: finalRuns, hadMiss };
}

function minDistanceToTargetFaces(p: Point, faces: readonly TargetFace[]): number {
  let best = Infinity;
  for (const tf of faces) {
    const s = tf.gface.surf;
    let d: number;
    if (s.kind === 'plane') {
      d = Math.abs(dotSub(p, s.o, s.n));
    } else if (s.kind === 'cylinder') {
      const oc = sub(p, s.c);
      const rad = subScaled(oc, s.a, dot(oc, s.a));
      d = Math.abs(len(rad) - s.r);
    } else if (tf.face.analytic?.kind === 'sphere') {
      d = Math.abs(dist(p, tf.face.analytic.center) - tf.face.analytic.radius);
    } else {
      d = closestPointOnSurface(tf.surface, p, { grid: getSeedGrid(tf) }).distance;
    }
    if (d < best) best = d;
  }
  return best;
}

function measureCurveLength(curve: Curve, samples = 96): number {
  const [t0, t1] = curveDomain(curve);
  const at = curveEvaluator(curve);
  let prev = at(t0), total = 0;
  for (let i = 1; i <= samples; i++) {
    const cur = at(i === samples ? t1 : t0 + (t1 - t0) * i / samples);
    total += dist(prev, cur);
    prev = cur;
  }
  return total;
}

function measureMaxSurfaceError(curve: Curve, faces: readonly TargetFace[], samples = 128): number {
  const [t0, t1] = curveDomain(curve);
  const at = curveEvaluator(curve);
  let worst = 0;
  for (let i = 0; i <= samples; i++) {
    const p = at(i === samples ? t1 : t0 + (t1 - t0) * i / samples);
    const d = minDistanceToTargetFaces(p, faces);
    if (d > worst) worst = d;
  }
  return worst;
}

function isCollinearPoints(points: readonly Point[], tol: number): boolean {
  if (points.length <= 2) return true;
  const a = points[0], b = points[points.length - 1];
  const ab = sub(b, a);
  const abLen = len(ab);
  if (!(abLen > 1e-12)) return false;
  const u = div3(ab, abLen);
  for (let i = 1; i < points.length - 1; i++) {
    const ap = sub(points[i], a);
    const proj = dot(ap, u);
    const perp = subScaled(ap, u, proj);
    if (len(perp) > tol) return false;
  }
  return true;
}

function dedupeSamples(samples: { t: number; hit: SurfaceHit }[]): { t: number; hit: SurfaceHit }[] {
  if (samples.length <= 2) return samples;
  const out = [samples[0]];
  for (let i = 1; i < samples.length - 1; i++) {
    if (dist(samples[i].hit.point, out[out.length - 1].hit.point) > 1e-8) {
      out.push(samples[i]);
    }
  }
  const last = samples[samples.length - 1];
  if (dist(last.hit.point, out[out.length - 1].hit.point) <= 1e-8 && out.length > 1) {
    out[out.length - 1] = last;
  } else {
    out.push(last);
  }
  return out;
}

/**
 * Detect when all projected samples lie on an exact 3D circular arc (e.g. horizontal line projected
 * onto a cylinder/cone/sphere, or circle projected onto a plane) and return a machine-precision
 * rational quadratic NURBS arc (<= 90 deg per span).
 */
function tryFitExactCircularArc(
  points: readonly Point[],
  runFaces: readonly TargetFace[],
  curveId: string,
  verifyTol: number,
): Curve | null {
  if (points.length < 5) return null;
  const p0 = points[0];
  const pLast = points[points.length - 1];
  const b = sub(pLast, p0);
  // Pick the interior sample maximizing triangle area |(p - p0) x (pLast - p0)| so circumcenter
  // conditioning stays optimal even when samples cluster near a silhouette or seam.
  let bestMid = points[Math.floor(points.length / 2)];
  let bestArea = -1;
  for (let i = 1; i < points.length - 1; i++) {
    const area = len(cross(sub(points[i], p0), b));
    if (area > bestArea) {
      bestArea = area;
      bestMid = points[i];
    }
  }
  const a = sub(bestMid, p0);
  const nRaw = cross(a, b);
  const nLen = len(nRaw);
  if (!(nLen > 1e-9)) return null;
  const normal = div3(nRaw, nLen);

  // Exact 3D circumcenter of triangle (p0, pMid, pLast) in the arc plane.
  const a2 = lenSq(a);
  const b2 = lenSq(b);
  const num = sub(scale(cross(nRaw, a), b2), scale(cross(nRaw, b), a2));
  const denom = 2 * nLen * nLen;
  if (!(denom > 1e-18)) return null;
  const center: Point = add(p0, div3(num, denom));
  const radius = dist(p0, center);
  if (!Number.isFinite(radius) || !(radius > 1e-4)) return null;

  const planeTol = Math.max(1e-7, 1e-8 * radius);
  const radTol = Math.max(1e-7, 1e-8 * radius);
  const e1 = unit(sub(p0, center));
  const e2 = unit(cross(normal, e1));

  let prevAng = 0;
  let totalSweep = 0;
  for (let i = 0; i < points.length; i++) {
    const v = sub(points[i], center);
    if (Math.abs(dot(v, normal)) > planeTol) return null;
    const r = len(v);
    if (Math.abs(r - radius) > radTol) return null;
    const ang = Math.atan2(dot(v, e2), dot(v, e1));
    if (i > 0) {
      let step = ang - prevAng;
      while (step > Math.PI) step -= 2 * Math.PI;
      while (step < -Math.PI) step += 2 * Math.PI;
      if (step < -1e-6) return null;
      totalSweep += step;
    }
    prevAng = ang;
  }
  if (!(totalSweep > 1e-6 && totalSweep <= 2 * Math.PI + 1e-6)) return null;

  const spans = Math.max(1, Math.ceil(totalSweep / (Math.PI / 2) - 1e-9));
  const dTheta = totalSweep / spans;
  const wMid = Math.cos(dTheta / 2);
  const rMid = radius / wMid;
  const cps: Point[] = [];
  const weights: number[] = [];
  const knots: number[] = [0, 0, 0];
  const atAngle = (ang: number, r: number): Point =>
    addScaled(addScaled(center, e1, r * Math.cos(ang)), e2, r * Math.sin(ang));

  cps.push([...p0]);
  weights.push(1);
  for (let s = 0; s < spans; s++) {
    const aMid = (s + 0.5) * dTheta;
    const aEnd = (s + 1) * dTheta;
    cps.push(atAngle(aMid, rMid));
    weights.push(wMid);
    cps.push(s === spans - 1 ? [...pLast] : atAngle(aEnd, radius));
    weights.push(1);
    const uEnd = (s + 1) / spans;
    if (s < spans - 1) knots.push(uEnd, uEnd);
    else knots.push(1, 1, 1);
  }
  const arc = makeCurve(curveId, 2, knots, cps, weights);
  if (measureMaxSurfaceError(arc, runFaces, 64) > verifyTol) return null;
  return arc;
}

function fitRunToNurbs(
  at: (t: number) => Point,
  run: TraceRun,
  faces: readonly TargetFace[],
  mode: ProjectCurveMode,
  dir: Point | null,
  basis: { readonly e1: Point; readonly e2: Point } | null,
  targetTol: number,
  curveId: string,
  maxPoles = MAX_ADAPTIVE_POINTS,
): Curve[] {
  const runFaces = [...run.faceSet].map(idx => faces[idx]);
  const scaleTol = linearToleranceMM(runFaces[0].scaleMM);
  const fitTol = Math.min(targetTol * 0.1, scaleTol);
  const surfTol = Math.min(targetTol, 5e-5);
  const poleCap = Math.max(8, Math.min(MAX_ADAPTIVE_POINTS, maxPoles));
  const useChebyshev = run.trimmed && runFaces.some(f => f.gface.surf.kind !== 'plane');
  const fullSpan = run.tEnd - run.tStart;

  const fitSegment = (
    tStart: number,
    tEnd: number,
    startHit: SurfaceHit,
    endHit: SurfaceHit,
    segId: string,
    depth: number,
  ): Curve[] => {
    const segSpan = tEnd - tStart;
    if (!(segSpan > 0)) return [];
    const toCheb = (t: number): number => {
      const u = Math.min(1, Math.max(0, (t - tStart) / segSpan));
      return Math.acos(Math.min(1, Math.max(-1, 1 - 2 * u))) / Math.PI;
    };
    const fromCheb = (s: number): number => tStart + segSpan * 0.5 * (1 - Math.cos(Math.PI * s));
    const initCount = Math.min(useChebyshev ? 36 : 16, poleCap - 1);
    let samples: { t: number; hit: SurfaceHit }[] = [{ t: tStart, hit: startHit }];
    let prev = startHit;

    for (let i = 1; i < initCount; i++) {
      const t = useChebyshev ? fromCheb(i / initCount) : tStart + (segSpan * i) / initCount;
      const h = projectPointOntoFaces(runFaces, at(t), mode, dir, basis, prev, run.branchSign)
        ?? projectPointOntoFaces(faces, at(t), mode, dir, basis, prev, run.branchSign);
      if (h) {
        samples.push({ t, hit: h });
        prev = h;
      }
    }
    samples.push({ t: tEnd, hit: endHit });
    samples = dedupeSamples(samples);
    if (samples.length < 2) return [];

    const totalChord = samples.reduce((acc, s, i) => i === 0 ? 0 : acc + dist(samples[i - 1].hit.point, s.hit.point), 0);
    if (!(totalChord > 1e-7)) return [];

    // 1. Exact straight-line fast path (e.g., line onto plane or cylinder ruling).
    const initPts = samples.map(s => s.hit.point);
    if (isCollinearPoints(initPts, Math.min(1e-7, targetTol * 0.05))) {
      const p0 = samples[0].hit.point, p1 = samples[samples.length - 1].hit.point;
      const mid: Point = midpoint3(p0, p1);
      if (minDistanceToTargetFaces(mid, runFaces) <= Math.min(fitTol, targetTol * 0.1)) {
        return [makeCurve(segId, 1, [0, 0, 1, 1], [[...p0], [...p1]], [1, 1])];
      }
    }

    // 2. Exact rational quadratic circular-arc fast path (e.g. horizontal line onto cylinder/cone/sphere).
    const exactArc = tryFitExactCircularArc(initPts, runFaces, segId, Math.max(1e-8, fitTol));
    if (exactArc) return [exactArc];

    // 3. Adaptive cubic B-spline interpolation with guaranteed point-on-surface refinement.
    let fitted: Curve | null = null;
    const checkFracs = [0.25, 0.5, 0.75] as const;

    for (let pass = 0; pass < 12; pass++) {
      const pts: PlainPoint[] = samples.map(s => [s.hit.point[0], s.hit.point[1], s.hit.point[2]]);
      const deg = Math.min(3, pts.length - 1);
      const plain = interpolateCurvePlain(pts, deg);
      fitted = makeCurve(segId, plain.degree, plain.knots, plain.points, plain.weights);

      if (samples.length >= poleCap) break;

      const evalFit = curveEvaluator(fitted);
      const [u0, u1] = curveDomain(fitted);
      // Chord parameters matching interpolateCurvePlain
      const ch = [0];
      for (let i = 1; i < pts.length; i++) ch.push(ch[i - 1] + dist(pts[i - 1], pts[i]));
      const chTotal = ch[ch.length - 1] || 1;
      const params = ch.map(v => u0 + (u1 - u0) * (v / chTotal));

      const insertions: { t: number; hit: SurfaceHit; err: number }[] = [];
      for (let i = 0; i + 1 < samples.length; i++) {
        let worstErr = 0;
        let worstFrac = 0.5;
        for (const frac of checkFracs) {
          const uTest = params[i] + frac * (params[i + 1] - params[i]);
          const err = minDistanceToTargetFaces(evalFit(uTest), runFaces);
          if (err > worstErr) {
            worstErr = err;
            worstFrac = frac;
          }
        }
        if (worstErr > fitTol) {
          const tIns = useChebyshev
            ? fromCheb(toCheb(samples[i].t) + worstFrac * (toCheb(samples[i + 1].t) - toCheb(samples[i].t)))
            : samples[i].t + worstFrac * (samples[i + 1].t - samples[i].t);
          const hIns = projectPointOntoFaces(runFaces, at(tIns), mode, dir, basis, samples[i].hit, run.branchSign)
            ?? projectPointOntoFaces(faces, at(tIns), mode, dir, basis, samples[i].hit, run.branchSign);
          if (hIns) insertions.push({ t: tIns, hit: hIns, err: worstErr });
        }
      }

      if (!insertions.length) break;
      const room = poleCap - samples.length;
      if (room <= 0) break;
      insertions.sort((a, b) => b.err - a.err);
      const chosen = insertions.slice(0, room).map(({ t, hit }) => ({ t, hit }));
      samples = dedupeSamples([...samples, ...chosen].sort((a, b) => a.t - b.t));
    }

    let bestErr = fitted ? measureMaxSurfaceError(fitted, runFaces, 128) : Infinity;
    if (fitted && poleCap >= 12 && bestErr > fitTol) {
      // Cubic B-splines with <= 64 poles cannot always achieve <= 1e-7 mm across wide curved arcs
      // (e.g. a 180 deg S-curve on an R=30 cylinder floors at ~5.6e-6 mm in degree 3).
      // Promote to a degree-5 (quintic) uniform Chebyshev B-spline (O(h^6) -> ~3e-8 mm at 64 poles).
      const qN = Math.min(poleCap - 1, 63);
      const qPts: PlainPoint[] = [[...startHit.point]];
      let qPrev = startHit;
      for (let i = 1; i < qN; i++) {
        const t = useChebyshev ? fromCheb(i / qN) : tStart + (segSpan * i) / qN;
        const h = projectPointOntoFaces(runFaces, at(t), mode, dir, basis, qPrev, run.branchSign)
          ?? projectPointOntoFaces(faces, at(t), mode, dir, basis, qPrev, run.branchSign);
        if (h && dist(h.point, qPts[qPts.length - 1]) > 1e-8) {
          qPts.push([h.point[0], h.point[1], h.point[2]]);
          qPrev = h;
        }
      }
      if (dist(endHit.point, qPts[qPts.length - 1]) <= 1e-8 && qPts.length > 1) {
        qPts[qPts.length - 1] = [...endHit.point];
      } else {
        qPts.push([...endHit.point]);
      }
      if (qPts.length >= 6) {
        try {
          const plain5 = interpolateCurvePlain(qPts, 5);
          const quintic = makeCurve(segId, plain5.degree, plain5.knots, plain5.points, plain5.weights);
          const qErr = measureMaxSurfaceError(quintic, runFaces, 128);
          if (qErr < bestErr) {
            fitted = quintic;
            bestErr = qErr;
          }
        } catch {
          // Keep cubic fit if quintic collocation is ill-conditioned on degenerate point spacing.
        }
      }
    }

    // Adaptive knot/piece subdivision (#5995): if a single <= 64-pole curve still exceeds surfTol
    // (e.g., multi-station smooth NURBS loft with internal curvature jumps), split at the worst-error
    // station into exact-endpoint contiguous <= 64-pole pieces until every piece converges within surfTol.
    if (fitted && bestErr > surfTol && depth < 6 && segSpan > 1e-4 * fullSpan) {
      const ev = curveEvaluator(fitted);
      const [u0, u1] = curveDomain(fitted);
      let worstIdx = 32;
      let worstD = -1;
      for (let i = 1; i < 64; i++) {
        const d = minDistanceToTargetFaces(ev(u0 + ((u1 - u0) * i) / 64), runFaces);
        if (d > worstD) { worstD = d; worstIdx = i; }
      }
      const frac = Math.min(0.8, Math.max(0.2, worstIdx / 64));
      const tMid = tStart + segSpan * frac;
      let seedHit = startHit;
      for (const s of samples) {
        if (s.t <= tMid) seedHit = s.hit;
        else break;
      }
      const midHit = projectPointOntoFaces(runFaces, at(tMid), mode, dir, basis, seedHit, run.branchSign)
        ?? projectPointOntoFaces(faces, at(tMid), mode, dir, basis, seedHit, run.branchSign);
      if (midHit && dist(midHit.point, startHit.point) > 1e-6 && dist(midHit.point, endHit.point) > 1e-6) {
        const left = fitSegment(tStart, tMid, startHit, midHit, `${segId}_a`, depth + 1);
        const right = fitSegment(tMid, tEnd, midHit, endHit, `${segId}_b`, depth + 1);
        if (left.length > 0 && right.length > 0) return [...left, ...right];
      }
    }

    return fitted ? [fitted] : [];
  };

  const pieces = fitSegment(run.tStart, run.tEnd, run.startHit, run.endHit, curveId, 0);
  if (!pieces.length) return [];
  return run.reversed ? pieces.reverse().map(c => reverseNurbsCurve(c)) : pieces;
}

/**
 * Fit a silhouette-joined chain of runs on the same smooth curved face directly as a single
 * C4-smooth curve (exact rational quadratic arc when circular, else arc-length-uniform quintic
 * B-spline up to 64 poles) so there is zero artificial C0 knot or Runge error at the silhouette.
 * When the source curve has an internal C1 curvature jump (e.g. multi-span Catmull-Rom spline)
 * that prevents a single 64-pole curve from reaching `fitTol`, adaptively splits at the worst-error
 * surface station into contiguous exact-endpoint pieces (each <= 64 poles) until within `fitTol`.
 */
function fitSilhouetteChainToNurbs(
  at: (t: number) => Point,
  chain: readonly TraceRun[],
  faces: readonly TargetFace[],
  mode: ProjectCurveMode,
  dir: Point | null,
  basis: { readonly e1: Point; readonly e2: Point } | null,
  targetTol: number,
  curveId: string,
): Curve[] | null {
  const faceIdxSet = new Set<number>();
  for (const r of chain) for (const idx of r.faceSet) faceIdxSet.add(idx);
  if (faceIdxSet.size !== 1) return null;
  const runFaces = [...faceIdxSet].map(idx => faces[idx]);
  const scaleTol = linearToleranceMM(runFaces[0].scaleMM);
  const fitTol = Math.min(targetTol * 0.1, scaleTol);

  // Sample each run densely with Chebyshev spacing (clustering smoothly right into the silhouette)
  // while tracking exact (runIdx, t, point) triples so we can re-evaluate exact hits at arc-length nodes.
  interface ChainSample { readonly runIdx: number; readonly t: number; readonly pt: Point }
  const dense: ChainSample[] = [];
  const samplesPerRun = 192;
  for (let ri = 0; ri < chain.length; ri++) {
    const run = chain[ri];
    const span = run.tEnd - run.tStart;
    const fromCheb = (s: number): number => run.tStart + span * 0.5 * (1 - Math.cos(Math.PI * s));
    const local: ChainSample[] = [{ runIdx: ri, t: run.tStart, pt: run.startHit.point }];
    let prev = run.startHit;
    for (let i = 1; i < samplesPerRun; i++) {
      const t = fromCheb(i / samplesPerRun);
      const h = projectPointOntoFaces(runFaces, at(t), mode, dir, basis, prev, run.branchSign);
      if (h) {
        local.push({ runIdx: ri, t, pt: h.point });
        prev = h;
      }
    }
    local.push({ runIdx: ri, t: run.tEnd, pt: run.endHit.point });
    if (run.reversed) local.reverse();
    for (const s of local) {
      if (!dense.length || dist(s.pt, dense[dense.length - 1].pt) > 1e-8) {
        dense.push(s);
      }
    }
  }
  if (dense.length < 4) return null;

  // 1. Exact rational quadratic circular-arc fast path (e.g. rotated upright cylinder/cone/sphere).
  const densePts = dense.map(s => s.pt);
  const exactArc = tryFitExactCircularArc(densePts, runFaces, curveId, Math.max(1e-8, fitTol));
  if (exactArc) return [exactArc];

  // 2. Fit a sub-slice [iStart..iEnd] of `dense`, adaptively subdividing at worst surface error if needed.
  const fitSlice = (iStart: number, iEnd: number, pieceId: string, depth: number): Curve[] | null => {
    const sub = dense.slice(iStart, iEnd + 1);
    if (sub.length < 2) return null;
    const cum: number[] = [0];
    for (let i = 1; i < sub.length; i++) {
      cum.push(cum[i - 1] + dist(sub[i - 1].pt, sub[i].pt));
    }
    const totalLen = cum[cum.length - 1];
    if (!(totalLen > 1e-7)) return null;

    const sampleAtArcLen = (sTarget: number): Point => {
      if (sTarget <= 0) return sub[0].pt;
      if (sTarget >= totalLen) return sub[sub.length - 1].pt;
      let lo = 0, hi = sub.length - 1;
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (cum[mid] <= sTarget) lo = mid;
        else hi = mid;
      }
      const segLen = cum[hi] - cum[lo];
      const frac = segLen > 1e-12 ? (sTarget - cum[lo]) / segLen : 0;
      if (sub[lo].runIdx === sub[hi].runIdx) {
        const run = chain[sub[lo].runIdx];
        const tMid = sub[lo].t + frac * (sub[hi].t - sub[lo].t);
        const h = projectPointOntoFaces(runFaces, at(tMid), mode, dir, basis, null, run.branchSign);
        if (h) return h.point;
      }
      return snapPointOntoTargetFace(runFaces[0], [
        sub[lo].pt[0] + frac * (sub[hi].pt[0] - sub[lo].pt[0]),
        sub[lo].pt[1] + frac * (sub[hi].pt[1] - sub[lo].pt[1]),
        sub[lo].pt[2] + frac * (sub[hi].pt[2] - sub[lo].pt[2]),
      ]);
    };

    let bestCurve: Curve | null = null;
    let bestErr = Infinity;
    const nPts = Math.min(MAX_CURVE_POLES, Math.max(12, sub.length));
    for (const useChebArc of [false, true]) {
      const pts: PlainPoint[] = [];
      for (let i = 0; i < nPts; i++) {
        const frac = i === 0 ? 0 : i === nPts - 1 ? 1
          : useChebArc ? 0.5 * (1 - Math.cos((Math.PI * i) / (nPts - 1))) : i / (nPts - 1);
        const p = i === 0 ? sub[0].pt : i === nPts - 1 ? sub[sub.length - 1].pt : sampleAtArcLen(totalLen * frac);
        if (!pts.length || i === nPts - 1 || dist(p, pts[pts.length - 1]) > 1e-8) {
          pts.push([p[0], p[1], p[2]]);
        }
      }
      if (pts.length < 6) continue;
      try {
        const plain5 = interpolateCurvePlain(pts, 5);
        const cand = makeCurve(pieceId, plain5.degree, plain5.knots, plain5.points, plain5.weights);
        const err = measureMaxSurfaceError(cand, runFaces, 128);
        if (err < bestErr) {
          bestErr = err;
          bestCurve = cand;
        }
        if (bestErr <= fitTol) break;
      } catch {
        // Try alternate spacing.
      }
    }

    if (bestCurve && (bestErr <= Math.max(fitTol, 5e-7) || depth >= 2 || iEnd - iStart < 12)) {
      return [bestCurve];
    }

    // Subdivide at the surface station closest to the worst error (or arc-length midpoint) to isolate C1 kinks.
    let splitIdx = Math.floor((iStart + iEnd) / 2);
    if (bestCurve) {
      const [u0, u1] = curveDomain(bestCurve);
      const ev = curveEvaluator(bestCurve);
      let worstD = -1;
      let worstPt: Point | null = null;
      for (let i = 1; i < 128; i++) {
        const p = ev(u0 + ((u1 - u0) * i) / 128);
        const d = minDistanceToTargetFaces(p, runFaces);
        if (d > worstD) { worstD = d; worstPt = p; }
      }
      if (worstPt) {
        const margin = Math.max(4, Math.floor((iEnd - iStart) * 0.15));
        let nearest = splitIdx;
        let nearestD = Infinity;
        for (let idx = iStart + margin; idx <= iEnd - margin; idx++) {
          const d = dist(dense[idx].pt, worstPt);
          if (d < nearestD) { nearestD = d; nearest = idx; }
        }
        splitIdx = nearest;
      }
    }
    const left = fitSlice(iStart, splitIdx, `${pieceId}_a`, depth + 1);
    const right = fitSlice(splitIdx, iEnd, `${pieceId}_b`, depth + 1);
    if (left && right) return [...left, ...right];
    return bestCurve ? [bestCurve] : null;
  };

  return fitSlice(0, dense.length - 1, curveId, 0);
}

/** Elevate a degree 1..4 (including rational circular arc) Bezier/NURBS curve to degree `targetDeg` (<= 5). */
function elevatePolynomialCurve(curve: Curve, targetDeg: number, maxPoles = MAX_CURVE_POLES): Curve {
  if (curve.degree === targetDeg) return curve;
  if (isLineCurve(curve)) {
    const a = curve.controlPoints[0], b = curve.controlPoints[1];
    const knots = [...new Array<number>(targetDeg + 1).fill(0), ...new Array<number>(targetDeg + 1).fill(1)];
    const cps: Point[] = [];
    const wts: number[] = [];
    for (let k = 0; k <= targetDeg; k++) {
      const f = k / targetDeg;
      cps.push([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f]);
      wts.push(1);
    }
    return makeCurve(curve.id, targetDeg, knots, cps, wts);
  }
  // Exact homogeneous degree elevation for single-span or C0 multi-span piecewise quadratic Bezier arcs -> cubic.
  // Explicitly verify clamped ends and multiplicity-2 interior knots so C1 smooth B-splines are never mis-elevated.
  if (curve.degree === 2 && targetDeg === 3 && curve.controlPoints.length >= 3 && (curve.controlPoints.length - 1) % 2 === 0) {
    const spanCount = (curve.controlPoints.length - 1) / 2;
    const U = curve.knots;
    let isPiecewiseBezier =
      U.length === curve.controlPoints.length + 3 &&
      Math.abs(U[0] - U[2]) <= 1e-12 &&
      Math.abs(U[U.length - 3] - U[U.length - 1]) <= 1e-12 &&
      U[U.length - 3] > U[U.length - 4] + 1e-12;
    if (isPiecewiseBezier) {
      for (let s = 1; s < spanCount; s++) {
        const ki = 2 * s + 1;
        if (Math.abs(U[ki] - U[ki + 1]) > 1e-12 || U[ki] <= U[ki - 1] + 1e-12) {
          isPiecewiseBezier = false;
          break;
        }
      }
    }
    if (isPiecewiseBezier) {
      const k0 = U[0];
      const kSpan = U[U.length - 1] - k0;
      const cps: Point[] = [[...curve.controlPoints[0]]];
      const wts: number[] = [curve.weights[0]];
      const knots: number[] = [0, 0, 0, 0];
      for (let s = 0; s < spanCount; s++) {
        const i0 = 2 * s;
        const p0 = curve.controlPoints[i0], p1 = curve.controlPoints[i0 + 1], p2 = curve.controlPoints[i0 + 2];
        const w0 = curve.weights[i0], w1 = curve.weights[i0 + 1], w2 = curve.weights[i0 + 2];
        const wq1 = (w0 + 2 * w1) / 3;
        const wq2 = (2 * w1 + w2) / 3;
        const q1: Point = [
          (w0 * p0[0] + 2 * w1 * p1[0]) / (3 * wq1),
          (w0 * p0[1] + 2 * w1 * p1[1]) / (3 * wq1),
          (w0 * p0[2] + 2 * w1 * p1[2]) / (3 * wq1),
        ];
        const q2: Point = [
          (2 * w1 * p1[0] + w2 * p2[0]) / (3 * wq2),
          (2 * w1 * p1[1] + w2 * p2[1]) / (3 * wq2),
          (2 * w1 * p1[2] + w2 * p2[2]) / (3 * wq2),
        ];
        cps.push(q1, q2, [...p2]);
        wts.push(wq1, wq2, w2);
        if (s < spanCount - 1) {
          const uEnd = (U[2 * (s + 1) + 1] - k0) / kSpan;
          knots.push(uEnd, uEnd, uEnd);
        } else {
          knots.push(1, 1, 1, 1);
        }
      }
      if (cps.length <= maxPoles) {
        return makeCurve(curve.id, 3, knots, cps, wts);
      }
    }
  }
  // General smooth B-spline elevation: refit densely to targetDeg within the pole cap.
  const [t0, t1] = curveDomain(curve);
  const at = curveEvaluator(curve);
  const n = Math.max(targetDeg, Math.min(maxPoles - 1, Math.max(8, curve.controlPoints.length * 2)));
  const pts: PlainPoint[] = Array.from({ length: n + 1 }, (_, i) => {
    const p = at(i === n ? t1 : t0 + (t1 - t0) * i / n);
    return clone3(p);
  });
  const fit = interpolateCurvePlain(pts, targetDeg);
  return makeCurve(curve.id, fit.degree, fit.knots, fit.points, fit.weights);
}

/** Join contiguous NURBS curves C0-clamped into one valid composite NURBS curve. */
function joinNurbsCurvesC0(curves: readonly Curve[], id: string): Curve {
  if (curves.length === 1) {
    const c = curves[0];
    return { ...c, id };
  }
  const targetDeg = Math.max(...curves.map(c => c.degree));
  const fixedPoles = curves.reduce((sum, c) => sum + (c.degree === targetDeg ? c.controlPoints.length - 1 : 0), 1);
  const needElevateCount = curves.filter(c => c.degree !== targetDeg).length;
  const elevatedBudget = needElevateCount > 0
    ? Math.max(targetDeg + 1, Math.floor((MAX_CURVE_POLES - fixedPoles) / needElevateCount) + 1)
    : MAX_CURVE_POLES;
  const elevated = curves.map(c => elevatePolynomialCurve(c, targetDeg, elevatedBudget));
  const lengths = elevated.map(c => Math.max(1e-4, measureCurveLength(c, 32)));
  const totalLen = lengths.reduce((a, b) => a + b, 0);

  const controlPoints: Point[] = [];
  const weights: number[] = [];
  const knots: number[] = [];
  let cursor = 0;

  for (let idx = 0; idx < elevated.length; idx++) {
    const c = elevated[idx];
    const span = lengths[idx] / totalLen;
    const [k0, k1] = curveDomain(c);
    const kSpan = k1 - k0 || 1;
    const mapKnot = (k: number) => idx === elevated.length - 1 && k === k1 ? 1 : cursor + span * ((k - k0) / kSpan);

    if (idx === 0) {
      for (let i = 0; i < c.controlPoints.length; i++) {
        controlPoints.push([...c.controlPoints[i]]);
        weights.push(c.weights[i]);
      }
      // All knots except the trailing (targetDeg + 1) clamped end knots
      for (let i = 0; i < c.knots.length - (targetDeg + 1); i++) {
        knots.push(mapKnot(c.knots[i]));
      }
    } else {
      // Junction knot with multiplicity targetDeg for C0 continuity
      for (let m = 0; m < targetDeg; m++) knots.push(cursor);
      // Skip first pole (shared with previous curve's last pole)
      for (let i = 1; i < c.controlPoints.length; i++) {
        controlPoints.push([...c.controlPoints[i]]);
        weights.push(c.weights[i]);
      }
      // Interior knots of this piece
      for (let i = targetDeg + 1; i < c.knots.length - (targetDeg + 1); i++) {
        knots.push(mapKnot(c.knots[i]));
      }
    }
    cursor += span;
  }

  for (let m = 0; m < targetDeg + 1; m++) knots.push(1);
  return makeCurve(id, targetDeg, knots, controlPoints, weights);
}

/**
 * Project one or more 2D/3D NURBS curves onto one or more target faces of a B-rep body.
 * Returns exact-to-tolerance 3D NURBS curves riding on the target surfaces plus a diagnostic report.
 */
export function projectCurvesOntoFaces(input: ProjectCurveInput): ProjectCurveResult {
  if (input.mode !== 'along-direction' && input.mode !== 'closest-point') {
    throw new ProjectCurveError('INPUT', 'PROJECT_CURVE_DIRECTION', `projection mode must be "along-direction" or "closest-point", got ${String(input.mode)}.`);
  }
  if (!Array.isArray(input.curves) || input.curves.length === 0) {
    throw new ProjectCurveError('INPUT', 'PROJECT_CURVE_CURVE', 'provide at least one source curve to project.');
  }
  const tolerance = input.tolerance ?? DEFAULT_TOLERANCE_MM;
  if (!Number.isFinite(tolerance) || !(tolerance > 0)) {
    throw new ProjectCurveError('INPUT', 'PROJECT_CURVE_CURVE', 'tolerance must be a positive finite number.');
  }
  const trimToFace = input.trimToFace ?? true;

  let dir: Point | null = null;
  let basis: { readonly e1: Point; readonly e2: Point } | null = null;
  if (input.mode === 'along-direction') {
    const rawDir = input.direction;
    if (!rawDir || rawDir.length !== 3 || !rawDir.every(v => isFiniteNum(v))) {
      throw new ProjectCurveError('INPUT', 'PROJECT_CURVE_DIRECTION', 'along-direction mode requires a finite direction vector [x, y, z].');
    }
    const dLen = len(rawDir);
    if (!(dLen > 1e-12)) {
      throw new ProjectCurveError('INPUT', 'PROJECT_CURVE_DIRECTION', 'projection direction vector must be non-zero.');
    }
    dir = div3(rawDir, dLen);
    basis = orthonormalBasis(dir);
  }

  const targetFaces = resolveTargetFaces(input.brep, input.faces);
  const scaleMM = targetFaces[0].scaleMM;
  const tol = Math.max(1e-5, 10 * linearToleranceMM(scaleMM));
  const idPrefix = input.id ?? 'project';

  const validatedCurves: Curve[] = input.curves.map((c, idx) => {
    try {
      validateCurve(c);
    } catch (cause) {
      throw new ProjectCurveError(
        'INPUT',
        'PROJECT_CURVE_CURVE',
        `source curve ${idx}: ${cause instanceof Error ? cause.message : String(cause)}`,
      );
    }
    if (!(measureCurveLength(c, 32) > 1e-7)) {
      throw new ProjectCurveError('INPUT', 'PROJECT_CURVE_CURVE', `source curve ${idx} has zero length.`);
    }
    return c;
  });

  const allFitted: FittedRun[] = [];
  let anyMissed = false;

  for (let ci = 0; ci < validatedCurves.length; ci++) {
    const src = validatedCurves[ci];
    const [d0, d1] = curveDomain(src);
    const at = curveEvaluator(src);
    const inputClosed = dist(at(d0), at(d1)) <= Math.max(1e-5, tol);
    const spans = smoothSpansOf(src);

    const spanTraces = spans.map(span => traceSpanWithBranches(at, span.t0, span.t1, targetFaces, input.mode, dir, basis, tol));
    const totalRunsForSrc = spanTraces.reduce((sum, st) => sum + st.runs.length, 0);
    const perRunPoleCap = totalRunsForSrc <= 1
      ? MAX_ADAPTIVE_POINTS
      : Math.max(12, Math.floor((MAX_CURVE_POLES - 1) / totalRunsForSrc) + 1);

    for (let si = 0; si < spanTraces.length; si++) {
      const { runs, hadMiss } = spanTraces[si];
      if (hadMiss) anyMissed = true;

      for (let ri = 0; ri < runs.length; ri++) {
        const run = runs[ri];
        // When >= 2 consecutive runs share a silhouetteGroupId on a single curved face, fit the
        // entire chain as one smooth curve across the silhouette without an artificial C0 break.
        if (run.silhouetteGroupId !== undefined) {
          let rEnd = ri + 1;
          while (rEnd < runs.length && runs[rEnd].silhouetteGroupId === run.silhouetteGroupId) rEnd++;
          const chain = runs.slice(ri, rEnd);
          if (chain.length >= 2) {
            const unified = fitSilhouetteChainToNurbs(
              at,
              chain,
              targetFaces,
              input.mode,
              dir,
              basis,
              tolerance,
              `${idPrefix}_r${ci}_${si}_${ri}`,
            );
            if (unified && unified.length > 0) {
              const faceSet = new Set<number>();
              for (const cr of chain) for (const idx of cr.faceSet) faceSet.add(idx);
              const faceNames = [...faceSet].map(idx => targetFaces[idx].name);
              const trimmed = chain.some(cr => cr.trimmed);
              const chainedTransitions = chain.reduce((s, cr) => s + cr.chainedTransitions, 0);
              for (const uc of unified) {
                allFitted.push({
                  curve: uc,
                  faces: faceNames,
                  trimmed,
                  chainedTransitions,
                  inputClosed,
                });
              }
              ri = rEnd - 1;
              continue;
            }
          }
        }
        const curves = fitRunToNurbs(at, run, targetFaces, input.mode, dir, basis, tolerance, `${idPrefix}_r${ci}_${si}_${ri}`, perRunPoleCap);
        if (!curves.length) continue;
        const faceNames = [...run.faceSet].map(idx => targetFaces[idx].name);
        for (const curve of curves) {
          allFitted.push({
            curve,
            faces: faceNames,
            trimmed: run.trimmed,
            chainedTransitions: run.chainedTransitions,
            inputClosed,
          });
        }
      }
    }
  }

  if (allFitted.length === 0) {
    throw new ProjectCurveError(
      'GEOMETRY',
      'PROJECT_CURVE_MISS',
      input.mode === 'along-direction'
        ? 'the curve projection along the chosen direction misses all selected target faces.'
        : 'no point of the source curve projects onto the selected target faces.',
    );
  }

  if (!trimToFace && anyMissed) {
    throw new ProjectCurveError(
      'GEOMETRY',
      'PROJECT_CURVE_OFF_FACE',
      'the projected curve extends beyond the selected target face boundaries.',
    );
  }

  // Chain contiguous fitted runs into composite 3D NURBS curves (respecting kernel max 64 poles/curve).
  const joinTol = Math.max(1e-3, 20 * tol);
  const estimateJoinedPoles = (list: readonly FittedRun[]): number => {
    if (list.length === 1) return list[0].curve.controlPoints.length;
    const deg = Math.max(...list.map(item => item.curve.degree));
    let total = 1;
    for (const item of list) {
      const c = item.curve;
      const count = c.degree === deg ? c.controlPoints.length : Math.max(deg + 1, c.controlPoints.length);
      total += count - 1;
    }
    return total;
  };
  const groups: FittedRun[][] = [];
  for (const item of allFitted) {
    const prevGroup = groups.length ? groups[groups.length - 1] : null;
    if (prevGroup) {
      const prevCurve = prevGroup[prevGroup.length - 1].curve;
      const prevEnd = prevCurve.controlPoints[prevCurve.controlPoints.length - 1];
      const nextStart = item.curve.controlPoints[0];
      if (dist(prevEnd, nextStart) <= joinTol && estimateJoinedPoles([...prevGroup, item]) <= MAX_CURVE_POLES) {
        prevGroup.push(item);
        continue;
      }
    }
    groups.push([item]);
  }

  const pieces: ProjectedCurvePiece[] = [];
  for (let gi = 0; gi < groups.length; gi++) {
    const group = groups[gi];
    const pieceId = groups.length === 1 ? `${idPrefix}_c1` : `${idPrefix}_c${gi + 1}`;
    let joined = joinNurbsCurvesC0(group.map(g => g.curve), pieceId);

    const startPt = joined.controlPoints[0];
    const endPt = joined.controlPoints[joined.controlPoints.length - 1];
    const closed = dist(startPt, endPt) <= joinTol && group.every(g => !g.trimmed) && group.some(g => g.inputClosed);
    if (closed) {
      const snapped = joined.controlPoints.map((pt, idx) =>
        idx === joined.controlPoints.length - 1 ? ([...startPt] as Point) : pt,
      );
      joined = { ...joined, controlPoints: snapped };
    }

    validateCurve(joined);
    const faceNames = [...new Set(group.flatMap(g => g.faces))];
    const trimmed = group.some(g => g.trimmed);
    const chainedFaces = group.reduce((sum, g) => sum + g.chainedTransitions, 0) + Math.max(0, faceNames.length - 1 - group.reduce((sum, g) => sum + g.chainedTransitions, 0));
    const maxSurfaceErrorMM = measureMaxSurfaceError(joined, targetFaces, 128);
    const lengthMM = measureCurveLength(joined, 96);

    pieces.push({
      curve: joined,
      faces: faceNames,
      closed,
      trimmed,
      chainedFaces,
      lengthMM,
      maxSurfaceErrorMM,
    });
  }

  const maxSurfaceErrorMM = pieces.reduce((m, p) => Math.max(m, p.maxSurfaceErrorMM), 0);
  const chainedFaceTransitions = pieces.reduce((sum, p) => sum + p.chainedFaces, 0);
  const trimmed = anyMissed || pieces.some(p => p.trimmed);

  const report: ProjectCurveReport = {
    mode: input.mode,
    ...(dir ? { direction: dir } : {}),
    targetFaces: targetFaces.map(f => f.name),
    inputCurveCount: validatedCurves.length,
    outputCurveCount: pieces.length,
    trimmed,
    chainedFaceTransitions,
    maxSurfaceErrorMM,
    pieces: pieces.map(p => ({
      id: p.curve.id,
      faces: p.faces,
      closed: p.closed,
      trimmed: p.trimmed,
      lengthMM: p.lengthMM,
      maxSurfaceErrorMM: p.maxSurfaceErrorMM,
    })),
  };

  return {
    curves: pieces.map(p => p.curve),
    pieces,
    report,
  };
}
