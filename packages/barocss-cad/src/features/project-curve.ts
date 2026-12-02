// Project 2D/3D sketch curves onto one or more B-rep faces (planar, cylindrical, conical, spherical,
// lofted/NURBS) to produce associative 3D NURBS curves lying strictly on the target surfaces.
import { KernelError } from '../core/barocss-error.js';
import {
  curveDomain,
  curveEvaluator,
  evaluateCurve,
  evaluateSurface,
  surfaceDomain,
  surfaceEvaluator,
  validateCurve,
} from '../core/math.js';
import { evaluateCurveD1, surfaceD1Evaluator, type SurfaceD1Result } from '../core/derivatives.js';
import { add, cross, dist, dot, len, scale, sub, unit } from '../core/vec3.js';
import { linearToleranceMM } from '../numeric-policy.js';
import { closestPointOnSurface, surfaceD1Near, surfaceSeedGrid, type SurfaceSeedGrid } from '../nurbs/surfaces/surface-closest.js';
import { isFacetFace, type Brep, type BrepFace } from '../brep/brep-core.js';
import { normalOut, to2, type GFace, type P3 } from '../brep/analytic-surface.js';
import { buildAnalyticFaces } from '../brep/analytic-boolean.js';
import { locateInRegion } from '../brep/curved-arrangement.js';
import { interpolateCurvePlain, type PlainPoint } from './fit-plain.js';
import type { Curve, Point, Surface } from '../types.js';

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
const BISECTION_STEPS = 40;
const TANGENT_NORMAL_DOT = 0.995; // ~5.7 degrees for tangent-adjacent faces (fillets, split seams)
const MAX_ADAPTIVE_POINTS = 56;
const MAX_CURVE_POLES = 64;

const baseName = (name: string): string => name.replace(/#\d+$/, '');

export function orthonormalBasis(d: Point): { readonly e1: Point; readonly e2: Point } {
  const ax = Math.abs(d[0]), ay = Math.abs(d[1]), az = Math.abs(d[2]);
  const ref: Point = ax <= ay && ax <= az ? [1, 0, 0] : ay <= az ? [0, 1, 0] : [0, 0, 1];
  const e1 = unit(cross(d, ref));
  const e2 = unit(cross(d, e1));
  return { e1, e2 };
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
  return matchedIndices.map((faceIdx, localIdx) => {
    const face = brep.faces[faceIdx];
    const surface = face.surface as Surface;
    const dom = surfaceDomain(surface);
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
  const sign = tf.face.sense === 'forward' ? 1 : -1;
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
    const c1 = cross(sv, [-D[0], -D[1], -D[2]]);
    const det = dot(su, c1);
    if (!(Math.abs(det) > 1e-24)) break;
    const c2 = cross([-D[0], -D[1], -D[2]], su);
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
  const rayPt = add(Q, scale(D, s));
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
    const t = dot(sub(s.o, Q), s.n) / denom;
    const P = add(Q, scale(D, t));
    if (!isInsideFace(tf, P)) return [];
    return [{ faceIndex: tf.index, point: P, uv: [0, 0], paramS: t, dist: Math.abs(t), normal: normalOut(tf.gface, P) }];
  }

  // 2. Exact cylindrical fast path
  if (s.kind === 'cylinder') {
    const oc = sub(Q, s.c);
    const dPerp = sub(D, scale(s.a, dot(D, s.a)));
    const oPerp = sub(oc, scale(s.a, dot(oc, s.a)));
    const A = dot(dPerp, dPerp);
    if (A <= 1e-14) return [];
    const B = dot(oPerp, dPerp);
    const C = dot(oPerp, oPerp) - s.r * s.r;
    const disc = B * B - A * C;
    if (disc < -1e-9 * s.r * s.r * A) return [];
    const sd = Math.sqrt(Math.max(0, disc));
    const roots = sd <= 1e-12 * s.r * Math.sqrt(A) ? [-B / A] : [(-B - sd) / A, (-B + sd) / A];
    const hits: SurfaceHit[] = [];
    for (const t of roots) {
      const rawP = add(Q, scale(D, t));
      const rel = sub(rawP, s.c);
      const h = dot(rel, s.a);
      const rad = sub(rel, scale(s.a, h));
      const rl = len(rad);
      const P: Point = rl > 1e-12 ? add(add(s.c, scale(s.a, h)), scale(rad, s.r / rl)) : rawP;
      if (!isInsideFace(tf, P)) continue;
      hits.push({ faceIndex: tf.index, point: P, uv: [0, 0], paramS: t, dist: Math.abs(t), normal: normalOut(tf.gface, P) });
    }
    return hits;
  }

  // 3. Exact spherical analytic fast path (when descriptor is present)
  if (tf.face.analytic?.kind === 'sphere') {
    const { center, radius } = tf.face.analytic;
    const oc = sub(Q, center);
    const B = dot(oc, D);
    const C = dot(oc, oc) - radius * radius;
    const disc = B * B - C;
    if (disc < -1e-9 * radius * radius) return [];
    const sd = Math.sqrt(Math.max(0, disc));
    const roots = sd <= 1e-12 * radius ? [-B] : [-B - sd, -B + sd];
    const hits: SurfaceHit[] = [];
    for (const t of roots) {
      const rawP = add(Q, scale(D, t));
      const rad = sub(rawP, center);
      const rl = len(rad);
      const P: Point = rl > 1e-12 ? add(center, scale(rad, radius / rl)) : rawP;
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
    const d = dot(sub(Q, s.o), s.n);
    const P = sub(Q, scale(s.n, d));
    if (!isInsideFace(tf, P)) return null;
    return { faceIndex: tf.index, point: P, uv: [0, 0], paramS: d, dist: Math.abs(d), normal: normalOut(tf.gface, P) };
  }

  // 2. Cylindrical exact radial projection
  if (s.kind === 'cylinder') {
    const oc = sub(Q, s.c);
    const h = dot(oc, s.a);
    const radial = sub(oc, scale(s.a, h));
    const rl = len(radial);
    let dir: Point;
    if (rl > 1e-10) {
      dir = scale(radial, 1 / rl);
    } else if (prevHit && prevHit.faceIndex === tf.index) {
      const prevRel = sub(prevHit.point, s.c);
      const prevRad = sub(prevRel, scale(s.a, dot(prevRel, s.a)));
      const pl = len(prevRad);
      if (!(pl > 1e-10)) return null;
      dir = scale(prevRad, 1 / pl);
    } else {
      return null;
    }
    const P = add(add(s.c, scale(s.a, h)), scale(dir, s.r));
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
    const dir = scale(v, 1 / vl);
    const P = add(center, scale(dir, radius));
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
    const vPlanar = sub(v, scale(axis, dot(v, axis)));
    const rp = len(vPlanar);
    let eR: Point;
    if (rp > 1e-10) {
      eR = scale(vPlanar, 1 / rp);
    } else if (prevHit && prevHit.faceIndex === tf.index) {
      const pv = sub(prevHit.point, center);
      const pvPlanar = sub(pv, scale(axis, dot(pv, axis)));
      const pl = len(pvPlanar);
      if (!(pl > 1e-10)) return null;
      eR = scale(pvPlanar, 1 / pl);
    } else {
      return null;
    }
    const ringPt = add(center, scale(eR, majorRadius));
    const tubeVec = sub(Q, ringPt);
    const tl = len(tubeVec);
    if (!(tl > 1e-10)) return null;
    const tubeDir = scale(tubeVec, 1 / tl);
    const P = add(ringPt, scale(tubeDir, minorRadius));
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
): SurfaceHit | null {
  const hits: SurfaceHit[] = [];
  if (mode === 'along-direction') {
    for (const tf of faces) {
      const faceHits = rayHitsFace(tf, Q, dir!, basis!.e1, basis!.e2, prevHit);
      for (const h of faceHits) hits.push(h);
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

function traceSmoothSpan(
  at: (t: number) => Point,
  t0: number,
  t1: number,
  faces: readonly TargetFace[],
  mode: ProjectCurveMode,
  dir: Point | null,
  basis: { readonly e1: Point; readonly e2: Point } | null,
  tol: number,
): { readonly runs: TraceRun[]; readonly hadMiss: boolean } {
  const N = INITIAL_TRACE_SAMPLES;
  const ts = new Array<number>(N + 1);
  const hits = new Array<SurfaceHit | null>(N + 1);
  let prev: SurfaceHit | null = null;
  let hadMiss = false;

  for (let i = 0; i <= N; i++) {
    const t = i === N ? t1 : t0 + (t1 - t0) * i / N;
    ts[i] = t;
    const h = projectPointOntoFaces(faces, at(t), mode, dir, basis, prev);
    hits[i] = h;
    if (h) prev = h;
    else { hadMiss = true; prev = null; }
  }

  const gapLimit = Math.max(0.05, 50 * tol);

  const bisectBoundary = (tIn: number, hitIn: SurfaceHit, tOut: number): { t: number; hit: SurfaceHit } => {
    let loT = tIn, loH = hitIn, hiT = tOut;
    for (let k = 0; k < BISECTION_STEPS; k++) {
      const midT = 0.5 * (loT + hiT);
      const midH = projectPointOntoFaces(faces, at(midT), mode, dir, basis, loH);
      if (midH && dist(midH.point, loH.point) <= Math.max(gapLimit * 10, 5)) {
        loT = midT; loH = midH;
      } else {
        hiT = midT;
      }
    }
    return { t: loT, hit: loH };
  };

  const bisectFaceTransition = (tA: number, hitA: SurfaceHit, tB: number, hitB: SurfaceHit): {
    tA: number; hitA: SurfaceHit; tB: number; hitB: SurfaceHit;
  } => {
    let aT = tA, aH = hitA, bT = tB, bH = hitB;
    for (let k = 0; k < BISECTION_STEPS; k++) {
      const midT = 0.5 * (aT + bT);
      const midH = projectPointOntoFaces(faces, at(midT), mode, dir, basis, aH);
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
        const midH = projectPointOntoFaces(faces, at(midT), mode, dir, basis, a);
        if (!midH) {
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

function minDistanceToTargetFaces(p: Point, faces: readonly TargetFace[]): number {
  let best = Infinity;
  for (const tf of faces) {
    const s = tf.gface.surf;
    let d: number;
    if (s.kind === 'plane') {
      d = Math.abs(dot(sub(p, s.o), s.n));
    } else if (s.kind === 'cylinder') {
      const oc = sub(p, s.c);
      const rad = sub(oc, scale(s.a, dot(oc, s.a)));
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
  const u = scale(ab, 1 / abLen);
  for (let i = 1; i < points.length - 1; i++) {
    const ap = sub(points[i], a);
    const proj = dot(ap, u);
    const perp = sub(ap, scale(u, proj));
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

function fitRunToNurbs(
  at: (t: number) => Point,
  run: TraceRun,
  faces: readonly TargetFace[],
  mode: ProjectCurveMode,
  dir: Point | null,
  basis: { readonly e1: Point; readonly e2: Point } | null,
  targetTol: number,
  curveId: string,
): Curve | null {
  const runFaces = [...run.faceSet].map(idx => faces[idx]);
  const initCount = 16;
  let samples: { t: number; hit: SurfaceHit }[] = [{ t: run.tStart, hit: run.startHit }];
  let prev = run.startHit;

  for (let i = 1; i < initCount; i++) {
    const t = run.tStart + (run.tEnd - run.tStart) * i / initCount;
    const h = projectPointOntoFaces(runFaces, at(t), mode, dir, basis, prev)
      ?? projectPointOntoFaces(faces, at(t), mode, dir, basis, prev);
    if (h) {
      samples.push({ t, hit: h });
      prev = h;
    }
  }
  samples.push({ t: run.tEnd, hit: run.endHit });
  samples = dedupeSamples(samples);
  if (samples.length < 2) return null;

  const totalChord = samples.reduce((acc, s, i) => i === 0 ? 0 : acc + dist(samples[i - 1].hit.point, s.hit.point), 0);
  if (!(totalChord > 1e-7)) return null;

  // Exact straight-line fast path (e.g., line onto plane or cylinder ruling).
  const initPts = samples.map(s => s.hit.point);
  if (isCollinearPoints(initPts, Math.min(1e-7, targetTol * 0.05))) {
    const p0 = samples[0].hit.point, p1 = samples[samples.length - 1].hit.point;
    const mid: Point = [0.5 * (p0[0] + p1[0]), 0.5 * (p0[1] + p1[1]), 0.5 * (p0[2] + p1[2])];
    if (minDistanceToTargetFaces(mid, runFaces) <= targetTol * 0.1) {
      return {
        kind: 'curve',
        id: curveId,
        degree: 1,
        knots: [0, 0, 1, 1],
        controlPoints: [[...p0], [...p1]],
        weights: [1, 1],
      };
    }
  }

  // Adaptive cubic B-spline interpolation with guaranteed point-on-surface refinement.
  const fitTol = Math.min(targetTol * 0.2, 1e-5);
  let fitted: Curve | null = null;

  for (let pass = 0; pass < 7; pass++) {
    const pts: PlainPoint[] = samples.map(s => [s.hit.point[0], s.hit.point[1], s.hit.point[2]]);
    const deg = Math.min(3, pts.length - 1);
    const plain = interpolateCurvePlain(pts, deg);
    fitted = {
      kind: 'curve',
      id: curveId,
      degree: plain.degree,
      knots: plain.knots,
      controlPoints: plain.points,
      weights: plain.weights,
    };

    if (samples.length >= MAX_ADAPTIVE_POINTS) break;

    const evalFit = curveEvaluator(fitted);
    const [u0, u1] = curveDomain(fitted);
    // Chord parameters matching interpolateCurvePlain
    const ch = [0];
    for (let i = 1; i < pts.length; i++) ch.push(ch[i - 1] + dist(pts[i - 1], pts[i]));
    const chTotal = ch[ch.length - 1] || 1;
    const params = ch.map(v => u0 + (u1 - u0) * (v / chTotal));

    const insertions: { t: number; hit: SurfaceHit; err: number }[] = [];
    for (let i = 0; i + 1 < samples.length; i++) {
      const uMid = 0.5 * (params[i] + params[i + 1]);
      const pFit = evalFit(uMid);
      const err = minDistanceToTargetFaces(pFit, runFaces);
      if (err > fitTol) {
        const tMid = 0.5 * (samples[i].t + samples[i + 1].t);
        const hMid = projectPointOntoFaces(runFaces, at(tMid), mode, dir, basis, samples[i].hit)
          ?? projectPointOntoFaces(faces, at(tMid), mode, dir, basis, samples[i].hit);
        if (hMid) insertions.push({ t: tMid, hit: hMid, err });
      }
    }

    if (!insertions.length) break;
    const room = MAX_ADAPTIVE_POINTS - samples.length;
    if (room <= 0) break;
    insertions.sort((a, b) => b.err - a.err);
    const chosen = insertions.slice(0, room).map(({ t, hit }) => ({ t, hit }));
    samples = dedupeSamples([...samples, ...chosen].sort((a, b) => a.t - b.t));
  }

  return fitted;
}

/** Elevate a single-span polynomial Bezier curve of degree 1 or 2 to degree `targetDeg` (<= 3). */
function elevatePolynomialCurve(curve: Curve, targetDeg: number): Curve {
  if (curve.degree === targetDeg) return curve;
  if (curve.degree === 1 && curve.controlPoints.length === 2) {
    const a = curve.controlPoints[0], b = curve.controlPoints[1];
    if (targetDeg === 2) {
      const m: Point = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
      return { kind: 'curve', id: curve.id, degree: 2, knots: [0, 0, 0, 1, 1, 1], controlPoints: [[...a], m, [...b]], weights: [1, 1, 1] };
    }
    if (targetDeg === 3) {
      const p1: Point = [(2 * a[0] + b[0]) / 3, (2 * a[1] + b[1]) / 3, (2 * a[2] + b[2]) / 3];
      const p2: Point = [(a[0] + 2 * b[0]) / 3, (a[1] + 2 * b[1]) / 3, (a[2] + 2 * b[2]) / 3];
      return { kind: 'curve', id: curve.id, degree: 3, knots: [0, 0, 0, 0, 1, 1, 1, 1], controlPoints: [[...a], p1, p2, [...b]], weights: [1, 1, 1, 1] };
    }
  }
  if (curve.degree === 2 && curve.controlPoints.length === 3 && targetDeg === 3) {
    const [p0, p1, p2] = curve.controlPoints;
    const q1: Point = [(p0[0] + 2 * p1[0]) / 3, (p0[1] + 2 * p1[1]) / 3, (p0[2] + 2 * p1[2]) / 3];
    const q2: Point = [(2 * p1[0] + p2[0]) / 3, (2 * p1[1] + p2[1]) / 3, (2 * p1[2] + p2[2]) / 3];
    return { kind: 'curve', id: curve.id, degree: 3, knots: [0, 0, 0, 0, 1, 1, 1, 1], controlPoints: [[...p0], q1, q2, [...p2]], weights: [1, 1, 1, 1] };
  }
  // Multi-span degree 2 -> refit densely as degree 3
  const [t0, t1] = curveDomain(curve);
  const at = curveEvaluator(curve);
  const n = Math.max(8, curve.controlPoints.length * 2);
  const pts: PlainPoint[] = Array.from({ length: n + 1 }, (_, i) => {
    const p = at(i === n ? t1 : t0 + (t1 - t0) * i / n);
    return [p[0], p[1], p[2]];
  });
  const fit = interpolateCurvePlain(pts, targetDeg);
  return { kind: 'curve', id: curve.id, degree: fit.degree, knots: fit.knots, controlPoints: fit.points, weights: fit.weights };
}

/** Join contiguous NURBS curves C0-clamped into one valid composite NURBS curve. */
function joinNurbsCurvesC0(curves: readonly Curve[], id: string): Curve {
  if (curves.length === 1) {
    const c = curves[0];
    return { ...c, id };
  }
  const targetDeg = Math.max(...curves.map(c => c.degree));
  const elevated = curves.map(c => elevatePolynomialCurve(c, targetDeg));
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
  return { kind: 'curve', id, degree: targetDeg, knots, controlPoints, weights };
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
    if (!rawDir || rawDir.length !== 3 || !rawDir.every(v => typeof v === 'number' && Number.isFinite(v))) {
      throw new ProjectCurveError('INPUT', 'PROJECT_CURVE_DIRECTION', 'along-direction mode requires a finite direction vector [x, y, z].');
    }
    const dLen = Math.hypot(rawDir[0], rawDir[1], rawDir[2]);
    if (!(dLen > 1e-12)) {
      throw new ProjectCurveError('INPUT', 'PROJECT_CURVE_DIRECTION', 'projection direction vector must be non-zero.');
    }
    dir = [rawDir[0] / dLen, rawDir[1] / dLen, rawDir[2] / dLen];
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

    for (let si = 0; si < spans.length; si++) {
      const span = spans[si];
      const { runs, hadMiss } = traceSmoothSpan(at, span.t0, span.t1, targetFaces, input.mode, dir, basis, tol);
      if (hadMiss) anyMissed = true;

      for (let ri = 0; ri < runs.length; ri++) {
        const run = runs[ri];
        const curve = fitRunToNurbs(at, run, targetFaces, input.mode, dir, basis, tolerance, `${idPrefix}_r${ci}_${si}_${ri}`);
        if (!curve) continue;
        const faceNames = [...run.faceSet].map(idx => targetFaces[idx].name);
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
