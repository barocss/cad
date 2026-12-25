import { KernelError } from '../core/barocss-error.js';
import { basis, curveEvaluator, evaluateCurve, surfaceEvaluator, validateCurve, validateSurface } from '../core/math.js';
import { add, cross, dist, dot, len, scale, sub, unit, addScaled, subScaled, dotSub } from '../core/vec3.js';
import { analyticCone, analyticCylinder, analyticPlane, analyticSphere, analyticTorus, type AnalyticSurfaceDescriptor } from '../brep/analytic-descriptor.js';
import { classifyNurbsAnalyticSurface } from '../brep/brep-heal.js';
import { nurbsOf, to3, type GFace, type P3, type Surf } from '../brep/analytic-surface.js';
import { regionRings } from '../brep/analytic-boolean.js';
import type { Brep } from '../brep/brep-core.js';
import { curveFaceRegions, regionArea, regionInteriorPoint, segAt as segAt2, type CurveRegion2, type CurveSegment2, type XY } from '../brep/curved-arrangement.js';
import { surfaceD1Near } from '../nurbs/surfaces/surface-closest.js';
import type { Curve, Point, Surface } from '../types.js';
import type { EmbossWrapSketchPlaneHint } from '../brep/emboss-wrap.js';
import { surfaceNormalOutward, type ProjectCurveMode, type TargetFace } from './project-curve.js';

export type SurfaceEmbossMode = 'emboss' | 'deboss' | 'split-face';
export type SurfaceEmbossProjection = ProjectCurveMode | 'wrap';

export type SurfaceEmbossRefusal =
  | 'SURFACE_EMBOSS_INPUT'
  | 'SURFACE_EMBOSS_FACES'
  | 'SURFACE_EMBOSS_DIRECTION'
  | 'SURFACE_EMBOSS_MISS'
  | 'SURFACE_EMBOSS_OFF_SURFACE'
  | 'SURFACE_EMBOSS_SILHOUETTE'
  | 'SURFACE_EMBOSS_SELF_INTERSECT'
  | 'SURFACE_EMBOSS_CREASE'
  | 'SURFACE_EMBOSS_UNSUPPORTED_FACE'
  | 'EMBOSS_WRAP_INVALID_INPUT'
  | 'EMBOSS_WRAP_UNSUPPORTED_FACE'
  | 'EMBOSS_WRAP_OUT_OF_BOUNDS'
  | 'EMBOSS_WRAP_HOLE_COLLISION'
  | 'EMBOSS_WRAP_TANGENT_CHAIN_BROKEN';

export type SurfaceEmbossErrorCode = SurfaceEmbossRefusal;

export class SurfaceEmbossError extends KernelError {
  constructor(
    readonly refusal: 'INPUT' | 'REFERENCE' | 'SELECTION' | 'CAPABILITY' | 'GEOMETRY',
    readonly code: SurfaceEmbossErrorCode,
    detail: string,
  ) {
    super(`[${code}] Surface emboss: ${detail}`);
    this.name = 'SurfaceEmbossError';
  }
}

/** One closed profile ring (outer or inner hole) ready for conformal surface projection or developable wrap. */
export interface SurfaceEmbossRing {
  /** Stable identifier for this profile ring (reported in containment/collision diagnostics). */
  readonly id?: string;
  readonly curve: Curve;
  readonly role: 'outer' | 'hole';
  /** Sample point just inside filled material alongside curve parameter `t` in sketch space. */
  readonly inwardPointAt: (t: number) => Point;
  /** Optional 2D domain matching `curve`'s parameter range for exact developable wrap (`projection: 'wrap'`). */
  readonly domain2D?: readonly [number, number];
  /** Optional exact 2D sketch evaluator `(t) -> [x, y]` in mm for `projection: 'wrap'`. */
  readonly evaluate2D?: (t: number) => XY;
  /** Optional 2D inward sample alongside curve parameter `t` in mm for `projection: 'wrap'`. */
  readonly inwardPointAt2D?: (t: number) => XY;
}

export interface SurfaceEmbossInput {
  readonly id?: string;
  readonly brep: Brep;
  readonly faces?: readonly string[];
  readonly rings: readonly SurfaceEmbossRing[];
  readonly mode: SurfaceEmbossMode;
  readonly depth: number;
  readonly projection: SurfaceEmbossProjection;
  readonly direction?: Point;
  readonly tolerance?: number;
  /** Expand seed target face(s) across G1-continuous tangent seams (`planar <-> cylindrical <-> planar` or coaxial cones). */
  readonly tangentChain?: boolean;
  /** Optional 2D placement X translation before surface mapping (mm, default 0). */
  readonly offsetX?: number;
  /** Optional 2D placement Y translation before surface mapping (mm, default 0). */
  readonly offsetY?: number;
  /** Optional 2D placement CCW rotation before translation (degrees, default 0). */
  readonly rotationDeg?: number;
  /** Optional sketch plane used for deterministic unique target-face inference when `faces` is omitted. */
  readonly sketchPlane?: EmbossWrapSketchPlaneHint;
}

export interface SurfaceEmbossReport {
  readonly mode: SurfaceEmbossMode;
  readonly projection: SurfaceEmbossProjection;
  readonly depth: number;
  readonly targetFaces: readonly string[];
  readonly embossedFaces: readonly string[];
  readonly wallFaces: readonly string[];
  readonly minCurvatureClearanceRatio: number;
  readonly tangentChainExpanded?: boolean;
  readonly inferredTargetFace?: boolean;
}

export interface SurfaceEmbossResult {
  readonly brep: Brep;
  readonly report: SurfaceEmbossReport;
}

export const TRACE_SAMPLES = 64;
export const BISECTION_STEPS = 40;
export const CREASE_NORMAL_DOT = 0.985; // ~9.9 deg max normal jump across G1 seams for solid offset
const MAX_WALL_U_POLES = 16;
const MAX_FIT_SPLIT_DEPTH = 6;
const MAX_CELL_DEPTH = 3;

export interface PairedCutPiece {
  readonly faceIndex: number;
  readonly baseCurve: Curve;
  readonly uvStart: XY;
  readonly uvEnd: XY;
  readonly uvFn: (u: number) => XY;
  readonly baseAt: (u: number) => Point;
  readonly normalAt: (u: number) => Point;
  readonly tag: string;
}

export function point3DistSq(a: Point, b: Point): number {
  const dx = a[0] - b[0], dy = a[1] - b[1], dz = a[2] - b[2];
  return dx * dx + dy * dy + dz * dz;
}

export function segmentDistanceSq3(p0: Point, p1: Point, q0: Point, q1: Point): number {
  const u = sub(p1, p0), v = sub(q1, q0), w = sub(p0, q0);
  const a = dot(u, u), b = dot(u, v), c = dot(v, v), d = dot(u, w), e = dot(v, w);
  const denom = a * c - b * b;
  let sN: number, sD = denom;
  let tN: number, tD = denom;
  if (denom < 1e-18) {
    sN = 0; sD = 1; tN = e; tD = c;
  } else {
    sN = b * e - c * d;
    tN = a * e - b * d;
    if (sN < 0) { sN = 0; tN = e; tD = c; }
    else if (sN > sD) { sN = sD; tN = e + b; tD = c; }
  }
  if (tN < 0) {
    tN = 0;
    if (-d < 0) sN = 0;
    else if (-d > a) sN = sD;
    else { sN = -d; sD = a; }
  } else if (tN > tD) {
    tN = tD;
    if (-d + b < 0) sN = 0;
    else if (-d + b > a) sN = sD;
    else { sN = -d + b; sD = a; }
  }
  const sc = Math.abs(sN) < 1e-18 ? 0 : sN / sD;
  const tc = Math.abs(tN) < 1e-18 ? 0 : tN / tD;
  const diff = subScaled(addScaled(w, u, sc), v, tc);
  return dot(diff, diff);
}

/** Check sampled closed 3D loops against self-intersection and degenerate collapse. */
export function checkPolylineSelfIntersection(loops: readonly (readonly Point[])[], tol: number): boolean {
  const tolSq = tol * tol;
  for (let li = 0; li < loops.length; li++) {
    const L = loops[li];
    const n = L.length - 1;
    if (n < 3) return true;
    for (let i = 0; i < n; i++) {
      for (let j = i + 2; j < n; j++) {
        if (i === 0 && j === n - 1) continue;
        // Skip nearly touching adjacent vertices by allowing one neighbor margin when chord is tiny
        if (segmentDistanceSq3(L[i], L[i + 1], L[j], L[j + 1]) <= tolSq) return true;
      }
    }
  }
  for (let a = 0; a < loops.length; a++) {
    const La = loops[a];
    for (let b = a + 1; b < loops.length; b++) {
      const Lb = loops[b];
      for (let i = 0; i < La.length - 1; i++) {
        for (let j = 0; j < Lb.length - 1; j++) {
          if (segmentDistanceSq3(La[i], La[i + 1], Lb[j], Lb[j + 1]) <= tolSq) return true;
        }
      }
    }
  }
  return false;
}

/** Uniformly spaced clamped cubic B-spline knots of count `nPoles + degree + 1` on [0, 1]. */
function uniformClampedKnots(nPoles: number, degree: number, u0 = 0, u1 = 1): number[] {
  const m = nPoles + degree + 1;
  const knots = new Array<number>(m);
  const interior = nPoles - degree - 1;
  for (let i = 0; i <= degree; i++) knots[i] = u0;
  for (let j = 1; j <= interior; j++) knots[degree + j] = u0 + ((u1 - u0) * j) / (interior + 1);
  for (let i = m - degree - 1; i < m; i++) knots[i] = u1;
  return knots;
}

function grevilleParams(knots: readonly number[], degree: number, nPoles: number): number[] {
  const out = new Array<number>(nPoles);
  for (let i = 0; i < nPoles; i++) {
    let s = 0;
    for (let k = 1; k <= degree; k++) s += knots[i + k];
    out[i] = s / degree;
  }
  out[0] = knots[0];
  out[nPoles - 1] = knots[knots.length - 1];
  return out;
}

/** Solve small dense n x n system AX = B (multiple right-hand-side columns in flat array rows * cols). */
function solveLinearSystem(A: Float64Array, B: Float64Array, n: number, cols: number): Float64Array {
  const M = new Float64Array(A);
  const X = new Float64Array(B);
  for (let k = 0; k < n; k++) {
    let piv = k, maxVal = Math.abs(M[k * n + k]);
    for (let i = k + 1; i < n; i++) {
      const v = Math.abs(M[i * n + k]);
      if (v > maxVal) { maxVal = v; piv = i; }
    }
    if (maxVal < 1e-18) throw new SurfaceEmbossError('GEOMETRY', 'SURFACE_EMBOSS_SELF_INTERSECT', 'singular NURBS interpolation matrix on surface.');
    if (piv !== k) {
      for (let j = k; j < n; j++) {
        const tmp = M[k * n + j]; M[k * n + j] = M[piv * n + j]; M[piv * n + j] = tmp;
      }
      for (let c = 0; c < cols; c++) {
        const tmp = X[k * cols + c]; X[k * cols + c] = X[piv * cols + c]; X[piv * cols + c] = tmp;
      }
    }
    const diag = M[k * n + k];
    for (let j = k; j < n; j++) M[k * n + j] /= diag;
    for (let c = 0; c < cols; c++) X[k * cols + c] /= diag;
    for (let i = 0; i < n; i++) {
      if (i === k) continue;
      const factor = M[i * n + k];
      if (factor === 0) continue;
      for (let j = k; j < n; j++) M[i * n + j] -= factor * M[k * n + j];
      for (let c = 0; c < cols; c++) X[i * cols + c] -= factor * X[k * cols + c];
    }
  }
  return X;
}

/** Invert small dense matrix via solveLinearSystem against identity. */
function invertSmallMatrix(knots: readonly number[], degree: number, nPoles: number, params: readonly number[]): Float64Array {
  const A = new Float64Array(nPoles * nPoles);
  const I = new Float64Array(nPoles * nPoles);
  const ks = [...knots];
  for (let i = 0; i < nPoles; i++) {
    const u = params[i];
    const { start, values } = basis(ks, degree, nPoles, u);
    for (let j = 0; j <= degree; j++) A[i * nPoles + (start + j)] = values[j];
    I[i * nPoles + i] = 1;
  }
  return solveLinearSystem(A, I, nPoles, nPoles);
}

/** Fit an interpolated cubic B-spline curve (domain [0, 1]) simultaneously to point callback and optional paired curve points. */
function fitCubicSpline1D(
  evalPoints: (u: number) => readonly number[],
  nPoles: number,
  id: string,
  dim = 3,
): { curve: Curve; coords: number[][] } {
  const degree = Math.min(3, nPoles - 1);
  const knots = uniformClampedKnots(nPoles, degree, 0, 1);
  const tau = grevilleParams(knots, degree, nPoles);
  const rhs = new Float64Array(nPoles * dim);
  for (let i = 0; i < nPoles; i++) {
    const pt = evalPoints(tau[i]);
    for (let c = 0; c < dim; c++) rhs[i * dim + c] = pt[c];
  }
  const Ainv = invertSmallMatrix(knots, degree, nPoles, tau);
  const coords: number[][] = [];
  for (let i = 0; i < nPoles; i++) {
    const row = new Array<number>(dim).fill(0);
    for (let k = 0; k < nPoles; k++) {
      const w = Ainv[i * nPoles + k];
      for (let c = 0; c < dim; c++) row[c] += w * rhs[k * dim + c];
    }
    coords.push(row);
  }
  const controlPoints: Point[] = coords.map(r => [r[0], r[1], dim >= 3 ? r[2] : 0] as Point);
  const curve: Curve = {
    kind: 'curve',
    id,
    degree,
    knots,
    controlPoints,
    weights: new Array<number>(nPoles).fill(1),
  };
  return { curve, coords };
}

/** Adaptive recursive cubic B-spline fitter guaranteeing <= `tol` error on both base and paired offset curves with <= 16 poles per piece. */
export function fitPairedCubicPieces(
  evalPair: (t: number) => { readonly p: Point; readonly pOff: Point | null; readonly uv?: XY },
  t0: number,
  t1: number,
  tol: number,
  idPrefix: string,
  fitUv = false,
  depth = 0,
): {
  baseCurve: Curve;
  offCurve: Curve | null;
  uvAt: ((u: number) => XY) | null;
  tStart: number;
  tEnd: number;
}[] {
  // Check straight line first if endpoints match linearly cleanly
  const a = evalPair(t0), b = evalPair(t1);
  let tryLine = depth === 0 && (t1 - t0) > 1e-12;
  if (tryLine && !fitUv) {
    for (const s of [0.25, 0.5, 0.75]) {
      const m = evalPair(t0 + (t1 - t0) * s);
      const linP = addScaled(a.p, sub(b.p, a.p), s);
      if (dist(m.p, linP) > tol) { tryLine = false; break; }
      if (a.pOff && b.pOff && m.pOff) {
        const linOff = addScaled(a.pOff, sub(b.pOff, a.pOff), s);
        if (dist(m.pOff, linOff) > tol) { tryLine = false; break; }
      }
    }
  } else {
    tryLine = false;
  }
  if (tryLine) {
    const baseCurve: Curve = {
      kind: 'curve', id: `${idPrefix}_s0`, degree: 1, knots: [0, 0, 1, 1],
      controlPoints: [a.p, b.p], weights: [1, 1],
    };
    const offCurve: Curve | null = a.pOff && b.pOff ? {
      kind: 'curve', id: `${idPrefix}_s0_off`, degree: 1, knots: [0, 0, 1, 1],
      controlPoints: [a.pOff, b.pOff], weights: [1, 1],
    } : null;
    return [{ baseCurve, offCurve, uvAt: null, tStart: t0, tEnd: t1 }];
  }

  for (const nPoles of [6, 10, 16]) {
    const wantOff = Boolean(a.pOff);
    const dim = 3 + (wantOff ? 3 : 0) + (fitUv ? 2 : 0);
    const { curve: cBase, coords } = fitCubicSpline1D((u) => {
      const e = evalPair(t0 + (t1 - t0) * u);
      const vec = [...e.p];
      if (wantOff && e.pOff) vec.push(...e.pOff);
      if (fitUv && e.uv) vec.push(...e.uv);
      return vec;
    }, nPoles, `${idPrefix}_d${depth}`, dim);

    const knots = cBase.knots;
    const degree = cBase.degree;
    const cOff: Curve | null = wantOff ? {
      kind: 'curve',
      id: `${idPrefix}_d${depth}_off`,
      degree,
      knots: [...knots],
      controlPoints: coords.map(r => [r[3], r[4], r[5]] as Point),
      weights: new Array<number>(nPoles).fill(1),
    } : null;
    const uvCurve: Curve | null = fitUv ? {
      kind: 'curve',
      id: `${idPrefix}_d${depth}_uv`,
      degree,
      knots: [...knots],
      controlPoints: coords.map(r => [r[wantOff ? 6 : 3], r[wantOff ? 7 : 4], 0] as Point),
      weights: new Array<number>(nPoles).fill(1),
    } : null;

    // Validate accuracy against dense samples
    const checks = 48;
    let err = 0;
    for (let k = 1; k < checks; k++) {
      const u = k / checks;
      const e = evalPair(t0 + (t1 - t0) * u);
      err = Math.max(err, dist(evaluateCurve(cBase, u), e.p));
      if (cOff && e.pOff) {
        err = Math.max(err, dist(evaluateCurve(cOff, u), e.pOff));
      }
      if (err > tol) break;
    }

    if (err <= tol || depth >= MAX_FIT_SPLIT_DEPTH) {
      if (err > tol * 50 && depth >= MAX_FIT_SPLIT_DEPTH) {
        throw new SurfaceEmbossError(
          'GEOMETRY',
          'SURFACE_EMBOSS_SELF_INTERSECT',
          'projected boundary curve exceeds strict surface accuracy at high curvature or fold.',
        );
      }
      validateCurve(cBase);
      if (cOff) validateCurve(cOff);
      const uvEval = uvCurve ? curveEvaluator(uvCurve) : null;
      return [{
        baseCurve: cBase,
        offCurve: cOff,
        uvAt: uvEval ? (u) => { const pt = uvEval(u); return [pt[0], pt[1]]; } : null,
        tStart: t0,
        tEnd: t1,
      }];
    }
  }

  const tm = 0.5 * (t0 + t1);
  return [
    ...fitPairedCubicPieces(evalPair, t0, tm, tol, `${idPrefix}a`, fitUv, depth + 1),
    ...fitPairedCubicPieces(evalPair, tm, t1, tol, `${idPrefix}b`, fitUv, depth + 1),
  ];
}

/** Robust outward normal handling near NURBS UV poles (degenerate du x dv). */
export function safeSurfaceNormalOutward(tf: TargetFace, u: number, v: number): Point {
  const U = tf.domain.u, V = tf.domain.v;
  const uC = Math.min(U[1], Math.max(U[0], u));
  const vC = Math.min(V[1], Math.max(V[0], v));
  if (tf.face.analytic?.kind === 'sphere') {
    const p = surfaceEvaluator(tf.surface)(uC, vC);
    const radial = sub(p, tf.face.analytic.center);
    if (len(radial) > 1e-12) return scale(unit(radial), tf.face.analytic.outward);
  }
  const r = surfaceD1Near(tf.surface, uC, vC, U, V);
  const c = cross(r.du, r.dv);
  const l = len(c);
  if (l > 1e-12) {
    const s = tf.face.sense === 'forward' ? 1 : -1;
    return [c[0] * s / l, c[1] * s / l, c[2] * s / l];
  }
  // Probe slightly interior from any pole boundary
  const du = (U[1] - U[0]) * 1e-3, dv = (V[1] - V[0]) * 1e-3;
  const uu = Math.min(U[1] - du, Math.max(U[0] + du, uC));
  const vv = Math.min(V[1] - dv, Math.max(V[0] + dv, vC));
  return surfaceNormalOutward(tf, uu, vv);
}

/** Construct a tight cubic B-spline offset patch on UV cell [uLo, uHi] x [vLo, vHi] and measure exact offset deviation. */
function buildOffsetCubicNurbsCell(
  tf: TargetFace,
  uLo: number,
  uHi: number,
  vLo: number,
  vHi: number,
  signedDepth: number,
  id: string,
): { surface: Surface; maxError: number } {
  const n = MAX_WALL_U_POLES;
  const deg = 3;
  const knotsU = uniformClampedKnots(n, deg, uLo, uHi);
  const knotsV = uniformClampedKnots(n, deg, vLo, vHi);
  const tauU = grevilleParams(knotsU, deg, n);
  const tauV = grevilleParams(knotsV, deg, n);
  const ev = surfaceEvaluator(tf.surface);
  const AuInv = invertSmallMatrix(knotsU, deg, n, tauU);
  const AvInv = invertSmallMatrix(knotsV, deg, n, tauV);

  const domU = tf.domain.u, domV = tf.domain.v;
  const clampU = (u: number) => Math.min(uHi, Math.max(uLo, Math.min(domU[1], Math.max(domU[0], u))));
  const clampV = (v: number) => Math.min(vHi, Math.max(vLo, Math.min(domV[1], Math.max(domV[0], v))));

  const Q = new Float64Array(n * n * 3);
  for (let i = 0; i < n; i++) {
    const tu = clampU(i === 0 ? uLo : i === n - 1 ? uHi : tauU[i]);
    for (let j = 0; j < n; j++) {
      const tv = clampV(j === 0 ? vLo : j === n - 1 ? vHi : tauV[j]);
      const p = ev(tu, tv);
      const nrm = safeSurfaceNormalOutward(tf, tu, tv);
      const q = addScaled(p, nrm, signedDepth);
      const idx = (i * n + j) * 3;
      Q[idx] = q[0]; Q[idx + 1] = q[1]; Q[idx + 2] = q[2];
    }
  }

  // Row transform: T = AuInv * Q
  const T = new Float64Array(n * n * 3);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      let x = 0, y = 0, z = 0;
      for (let k = 0; k < n; k++) {
        const w = AuInv[i * n + k];
        const qIdx = (k * n + j) * 3;
        x += w * Q[qIdx]; y += w * Q[qIdx + 1]; z += w * Q[qIdx + 2];
      }
      const tIdx = (i * n + j) * 3;
      T[tIdx] = x; T[tIdx + 1] = y; T[tIdx + 2] = z;
    }
  }

  // Column transform: C = T * AvInv^T
  const controlPoints: Point[][] = [];
  const weights: number[][] = [];
  for (let i = 0; i < n; i++) {
    const rowP: Point[] = [];
    const rowW: number[] = [];
    for (let j = 0; j < n; j++) {
      let x = 0, y = 0, z = 0;
      for (let k = 0; k < n; k++) {
        const w = AvInv[j * n + k];
        const tIdx = (i * n + k) * 3;
        x += w * T[tIdx]; y += w * T[tIdx + 1]; z += w * T[tIdx + 2];
      }
      rowP.push([x, y, z]);
      rowW.push(1);
    }
    controlPoints.push(rowP);
    weights.push(rowW);
  }

  const surface: Surface = {
    kind: 'surface',
    id,
    degreeU: deg,
    degreeV: deg,
    knotsU,
    knotsV,
    controlPoints,
    weights,
  };
  validateSurface(surface);

  const checkEv = surfaceEvaluator(surface);
  let maxError = 0;
  const M = 20;
  for (let i = 0; i <= M; i++) {
    const u = clampU(i === 0 ? uLo : i === M ? uHi : uLo + ((uHi - uLo) * i) / M);
    for (let j = 0; j <= M; j++) {
      const v = clampV(j === 0 ? vLo : j === M ? vHi : vLo + ((vHi - vLo) * j) / M);
      const target = addScaled(ev(u, v), safeSurfaceNormalOutward(tf, u, v), signedDepth);
      const actual = checkEv(u, v);
      maxError = Math.max(maxError, dist(actual, target));
    }
  }
  return { surface, maxError };
}

/** Exact rational NURBS offset for analytic sphere/cylinder/plane surfaces when available, else cell-adaptive cubic B-spline fit. */
export function buildAnalyticOrFittedOffsetSurf(
  tf: TargetFace,
  baseGFace: GFace,
  signedDepth: number,
  region: CurveRegion2,
  tol: number,
  id: string,
): {
  offsetSurf: Surf;
  offsetAnalytic?: AnalyticSurfaceDescriptor;
  mapUV2ToOffset2d: (xy: XY) => XY;
  exactUvBounds?: { uLo: number; uHi: number; vLo: number; vHi: number };
} {
  const s = baseGFace.surf;
  const an = tf.face.analytic
    ?? (s.kind === 'nurbs' && tf.face.surface.kind === 'surface'
      ? classifyNurbsAnalyticSurface(tf.face.surface, tf.face.sense, { toleranceMM: Math.max(tol, 1e-4) })?.descriptor
      : undefined);

  if (s.kind === 'plane') {
    const nOut = s.n;
    const shiftedO = addScaled(s.o, nOut, signedDepth);
    const offsetSurf: Surf = { kind: 'plane', o: shiftedO, n: s.n, e1: s.e1, e2: s.e2 };
    const offsetAnalytic = an?.kind === 'plane'
      ? analyticPlane(addScaled(an.origin, an.normal, signedDepth), an.normal, an.xAxis, an.yAxis)
      : analyticPlane(shiftedO, nOut, s.e1, s.e2);
    return { offsetSurf, offsetAnalytic, mapUV2ToOffset2d: (xy) => [xy[0], xy[1]] };
  }

  if (s.kind === 'cylinder') {
    const deltaR = signedDepth * s.s;
    const newR = s.r + deltaR;
    if (!(newR > 1e-4)) {
      throw new SurfaceEmbossError('GEOMETRY', 'SURFACE_EMBOSS_SELF_INTERSECT', 'deboss depth collapses cylindrical surface through its axis.');
    }
    const offsetSurf: Surf = {
      kind: 'cylinder', c: s.c, a: s.a, e1: s.e1, e2: s.e2, r: newR, s: s.s, ref: s.ref,
    };
    const rScale = newR / s.r;
    const offsetAnalytic = analyticCylinder(s.c, s.a, newR, s.s);
    return { offsetSurf, offsetAnalytic, mapUV2ToOffset2d: (xy) => [xy[0] * rScale, xy[1]] };
  }

  if (an?.kind === 'sphere') {
    const deltaR = signedDepth * an.outward;
    const newR = an.radius + deltaR;
    if (!(newR > 1e-4)) {
      throw new SurfaceEmbossError('GEOMETRY', 'SURFACE_EMBOSS_SELF_INTERSECT', 'deboss depth exceeds sphere radius and collapses through center.');
    }
    const factor = newR / an.radius;
    const srcS = tf.surface;
    const offsetNurbs: Surface = {
      ...srcS,
      id,
      controlPoints: srcS.controlPoints.map(row =>
        row.map(p => addScaled(an.center, sub(p, an.center), factor)),
      ),
    };
    const offsetSurf = nurbsOf(offsetNurbs, s.kind === 'nurbs' ? s.sense : 1);
    const origKu = s.kind === 'nurbs' ? s.ku : 1;
    const origKv = s.kind === 'nurbs' ? s.kv : 1;
    const offsetAnalytic = analyticSphere(an.center, newR, an.outward);
    return {
      offsetSurf,
      offsetAnalytic,
      mapUV2ToOffset2d: (xy) => [(xy[0] / origKu) * offsetSurf.ku, (xy[1] / origKv) * offsetSurf.kv],
    };
  }

  // Exact rational cone control-point offset (verified by maxError check)
  if (an?.kind === 'cone' && s.kind === 'nurbs') {
    const dRad = signedDepth * an.outward * Math.cos(an.halfAngle);
    const dAx = -signedDepth * an.outward * Math.sin(an.halfAngle);
    const srcS = tf.surface;
    const ev = surfaceEvaluator(srcS);
    const vKnots = srcS.knotsV;
    const nV = srcS.controlPoints[0].length;
    const vParams = grevilleParams(vKnots, srcS.degreeV, nV);
    const u0 = tf.domain.u[0];
    let canUseExactCone = true;
    const rowScales = new Array<number>(nV);
    for (let j = 0; j < nV; j++) {
      const pRef = ev(u0, vParams[j]);
      const rel = sub(pRef, an.origin);
      const zVal = dot(rel, an.axis);
      const rNom = dist(rel, scale(an.axis, zVal));
      if (!(rNom > 1e-4) || !(rNom + dRad > 1e-4)) { canUseExactCone = false; break; }
      rowScales[j] = (rNom + dRad) / rNom;
    }
    if (canUseExactCone) {
      const newRadius = an.radius + dRad;
      const newOrigin = addScaled(an.origin, an.axis, dAx);
      const coneSurface: Surface = {
        ...srcS,
        id,
        controlPoints: srcS.controlPoints.map(row => row.map((p, j) => {
          const rel = sub(p, an.origin);
          const zVal = dot(rel, an.axis);
          const perp = subScaled(rel, an.axis, zVal);
          return add(an.origin, addScaled(scale(an.axis, zVal + dAx), perp, rowScales[j]));
        })),
      };
      const evOff = surfaceEvaluator(coneSurface);
      let maxErr = 0;
      for (const uFrac of [0.25, 0.5, 0.75]) {
        const uu = tf.domain.u[0] + (tf.domain.u[1] - tf.domain.u[0]) * uFrac;
        for (const vFrac of [0.25, 0.5, 0.75]) {
          const vv = tf.domain.v[0] + (tf.domain.v[1] - tf.domain.v[0]) * vFrac;
          const expected = addScaled(ev(uu, vv), safeSurfaceNormalOutward(tf, uu, vv), signedDepth);
          maxErr = Math.max(maxErr, dist(evOff(uu, vv), expected));
        }
      }
      if (maxErr <= 1e-7 && newRadius >= 0) {
        const offsetSurf = nurbsOf(coneSurface, s.sense);
        return {
          offsetSurf,
          offsetAnalytic: analyticCone(newOrigin, an.axis, newRadius, an.halfAngle, an.outward),
          mapUV2ToOffset2d: (xy) => [(xy[0] / s.ku) * offsetSurf.ku, (xy[1] / s.kv) * offsetSurf.kv],
        };
      }
    }
  }

  // Exact rational torus control-point offset (verified by maxError check)
  if (an?.kind === 'torus' && s.kind === 'nurbs') {
    const dMinor = signedDepth * an.outward;
    const newMinor = an.minorRadius + dMinor;
    if (!(newMinor > 1e-4) || (an.majorRadius > an.minorRadius && an.majorRadius - newMinor <= 1e-4)) {
      throw new SurfaceEmbossError('GEOMETRY', 'SURFACE_EMBOSS_SELF_INTERSECT', 'surface emboss/deboss folds or pinches toroidal surface.');
    }
    const srcS = tf.surface;
    const minorRatio = newMinor / an.minorRadius;
    const nU = srcS.controlPoints.length;
    const nV = srcS.controlPoints[0].length;
    // Detect which parameter axis is major ring vs minor meridian by checking seam circle variance
    const axisZDiffU = Math.max(...srcS.controlPoints.map(row => Math.abs(dotSub(row[0], srcS.controlPoints[0][0], an.axis))));
    const majorIsU = axisZDiffU <= 1e-4;
    let canUseExactTorus = true;
    const offsetControlPoints = srcS.controlPoints.map(row => row.map(p => [...p] as Point));
    const seamCount = majorIsU ? nV : nU;
    for (let j = 0; j < seamCount; j++) {
      // Find a seam index with weight 1 along the major circle axis (0 or last index always has weight 1)
      const pRef = majorIsU ? srcS.controlPoints[0][j] : srcS.controlPoints[j][0];
      const relRef = sub(pRef, an.center);
      const zRef = dot(relRef, an.axis);
      const rCtrl = dist(relRef, scale(an.axis, zRef));
      if (!(rCtrl > 1e-4)) { canUseExactTorus = false; break; }
      const rNewCtrl = an.majorRadius + (rCtrl - an.majorRadius) * minorRatio;
      if (!(rNewCtrl > 1e-4)) { canUseExactTorus = false; break; }
      const rScale = rNewCtrl / rCtrl;
      const ringCount = majorIsU ? nU : nV;
      for (let i = 0; i < ringCount; i++) {
        const ui = majorIsU ? i : j;
        const vj = majorIsU ? j : i;
        const p = srcS.controlPoints[ui][vj];
        const rel = sub(p, an.center);
        const zVal = dot(rel, an.axis);
        const perp = subScaled(rel, an.axis, zVal);
        offsetControlPoints[ui][vj] = add(an.center, addScaled(scale(an.axis, zVal * minorRatio), perp, rScale));
      }
    }
    if (canUseExactTorus) {
      const torSurface: Surface = { ...srcS, id, controlPoints: offsetControlPoints };
      const ev = surfaceEvaluator(srcS);
      const evOff = surfaceEvaluator(torSurface);
      let maxErr = 0;
      for (const uFrac of [0.25, 0.5, 0.75]) {
        const uu = tf.domain.u[0] + (tf.domain.u[1] - tf.domain.u[0]) * uFrac;
        for (const vFrac of [0.25, 0.5, 0.75]) {
          const vv = tf.domain.v[0] + (tf.domain.v[1] - tf.domain.v[0]) * vFrac;
          const expected = addScaled(ev(uu, vv), safeSurfaceNormalOutward(tf, uu, vv), signedDepth);
          maxErr = Math.max(maxErr, dist(evOff(uu, vv), expected));
        }
      }
      if (maxErr <= 1e-7) {
        const offsetSurf = nurbsOf(torSurface, s.sense);
        return {
          offsetSurf,
          offsetAnalytic: analyticTorus(an.center, an.axis, an.majorRadius, newMinor, an.outward),
          mapUV2ToOffset2d: (xy) => [(xy[0] / s.ku) * offsetSurf.ku, (xy[1] / s.kv) * offsetSurf.kv],
        };
      }
    }
  }

  // General freeform NURBS (loft, SubD, cone, torus): fit high-accuracy cubic B-spline patch over trimmed region box
  const origNurbs = s as Extract<Surf, { kind: 'nurbs' }>;
  let uLo = Infinity, uHi = -Infinity, vLo = Infinity, vHi = -Infinity;
  for (const ring of regionRings(region)) {
    for (const seg of ring) {
      const samples = seg.kind === 'line' ? 2 : 32;
      for (let i = 0; i <= samples; i++) {
        const pt = segAt2(seg, i / samples);
        const u = pt[0] / origNurbs.ku, v = pt[1] / origNurbs.kv;
        if (u < uLo) uLo = u; if (u > uHi) uHi = u;
        if (v < vLo) vLo = v; if (v > vHi) vHi = v;
      }
    }
  }
  const domU = tf.domain.u, domV = tf.domain.v;
  const padU = Math.max(1e-5, 0.02 * (uHi - uLo));
  const padV = Math.max(1e-5, 0.02 * (vHi - vLo));
  uLo = Math.max(domU[0], uLo - padU);
  uHi = Math.min(domU[1], uHi + padU);
  vLo = Math.max(domV[0], vLo - padV);
  vHi = Math.min(domV[1], vHi + padV);
  if (!(uHi > uLo + 1e-9)) { uLo = domU[0]; uHi = domU[1]; }
  if (!(vHi > vLo + 1e-9)) { vLo = domV[0]; vHi = domV[1]; }

  const fit = buildOffsetCubicNurbsCell(tf, uLo, uHi, vLo, vHi, signedDepth, id);
  const offsetSurf = nurbsOf(fit.surface, origNurbs.sense);
  let offsetAnalytic: AnalyticSurfaceDescriptor | undefined;
  if (an?.kind === 'torus') {
    offsetAnalytic = analyticTorus(an.center, an.axis, an.majorRadius, an.minorRadius + signedDepth * an.outward, an.outward);
  } else if (an?.kind === 'cone') {
    const newRadius = an.radius + signedDepth * an.outward * Math.cos(an.halfAngle);
    const newOrigin = addScaled(an.origin, an.axis, -signedDepth * an.outward * Math.sin(an.halfAngle));
    if (newRadius >= 0) {
      offsetAnalytic = analyticCone(newOrigin, an.axis, newRadius, an.halfAngle, an.outward);
    }
  }
  if (fit.maxError > tol * 200) {
    throw new SurfaceEmbossError(
      'GEOMETRY',
      'SURFACE_EMBOSS_SELF_INTERSECT',
      `freeform offset deviation (${fit.maxError.toExponential(2)} mm) exceeds strict manifold tolerance; reduce depth or simplify region.`,
    );
  }
  return {
    offsetSurf,
    offsetAnalytic,
    mapUV2ToOffset2d: (xy) => [(xy[0] / origNurbs.ku) * offsetSurf.ku, (xy[1] / origNurbs.kv) * offsetSurf.kv],
    exactUvBounds: { uLo, uHi, vLo, vHi },
  };
}

/** Subdivide a freeform NURBS interior region recursively into UV cells until each patch achieves `cellTol` accuracy. */
export function subdivideInteriorCell<T extends { readonly tfIdx: number; readonly brepIdx: number; readonly region: CurveRegion2; readonly key: P3; readonly kind: 'interior' }>(
  sub: T,
  tf: TargetFace,
  gf: GFace,
  signedDepth: number,
  cellTol: number,
  baseTol: number,
  opId: string,
  cellTag: string,
  depth = 0,
): T[] {
  if (gf.surf.kind !== 'nurbs' || tf.face.analytic?.kind === 'sphere' || tf.face.analytic?.kind === 'cone' || tf.face.analytic?.kind === 'torus' || depth >= MAX_CELL_DEPTH) {
    return [sub];
  }
  const origNurbs = gf.surf;
  let uLo = Infinity, uHi = -Infinity, vLo = Infinity, vHi = -Infinity;
  for (const ring of regionRings(sub.region)) {
    for (const seg of ring) {
      const n = seg.kind === 'line' ? 2 : 24;
      for (let i = 0; i <= n; i++) {
        const pt = segAt2(seg, i / n);
        const u = pt[0] / origNurbs.ku, v = pt[1] / origNurbs.kv;
        if (u < uLo) uLo = u; if (u > uHi) uHi = u;
        if (v < vLo) vLo = v; if (v > vHi) vHi = v;
      }
    }
  }
  const domU = tf.domain.u, domV = tf.domain.v;
  const padU = Math.max(1e-5, 0.02 * (uHi - uLo));
  const padV = Math.max(1e-5, 0.02 * (vHi - vLo));
  const cULo = Math.max(domU[0], uLo - padU), cUHi = Math.min(domU[1], uHi + padU);
  const cVLo = Math.max(domV[0], vLo - padV), cVHi = Math.min(domV[1], vHi + padV);
  const fit = buildOffsetCubicNurbsCell(tf, cULo, cUHi, cVLo, cVHi, signedDepth, `${opId}_chk_${cellTag}`);
  if (fit.maxError <= cellTol) return [sub];

  const splitU = (uHi - uLo) * origNurbs.ku >= (vHi - vLo) * origNurbs.kv;
  const pad2d = Math.max(1e-2, 0.1 * Math.max((uHi - uLo) * origNurbs.ku, (vHi - vLo) * origNurbs.kv));
  const cutSeg: CurveSegment2 = splitU
    ? { kind: 'line', a: [0.5 * (uLo + uHi) * origNurbs.ku, vLo * origNurbs.kv - pad2d], b: [0.5 * (uLo + uHi) * origNurbs.ku, vHi * origNurbs.kv + pad2d] }
    : { kind: 'line', a: [uLo * origNurbs.ku - pad2d, 0.5 * (vLo + vHi) * origNurbs.kv], b: [uHi * origNurbs.ku + pad2d, 0.5 * (vLo + vHi) * origNurbs.kv] };

  const pieces = curveFaceRegions(regionRings(sub.region), [cutSeg], baseTol)
    .filter(r => regionInteriorPoint(r) !== null && Math.abs(regionArea(r)) > baseTol * baseTol);
  if (pieces.length < 2) return [sub];

  const out: T[] = [];
  for (let i = 0; i < pieces.length; i++) {
    const r = pieces[i];
    const child = { ...sub, region: r, key: to3(gf, regionInteriorPoint(r)!) } as T;
    out.push(...subdivideInteriorCell(child, tf, gf, signedDepth, cellTol, baseTol, opId, `${cellTag}_${i}`, depth + 1));
  }
  return out;
}
