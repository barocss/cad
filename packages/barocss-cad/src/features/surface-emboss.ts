// Conformal surface emboss, deboss, and split-face operations onto analytic curved faces
// (plane, cylinder, cone, sphere, torus) and freeform NURBS / loft / SubD surfaces.
// Reuses the surface projection solvers from `./project-curve.js` and B-rep arrangement/stitching
// from `../brep/analytic-boolean.js` to produce watertight `strict: true` B-rep solids.
import { KernelError } from '../core/barocss-error.js';
import {
  basis, curveDomain, curveEvaluator, evaluateCurve,
  surfaceEvaluator, validateCurve, validateSurface,
} from '../core/math.js';
import { SpatialVertexIndex27 } from '../core/spatial-vertex-welder.js';
import { add, cross, dist, dot, len, scale, sub, unit } from '../core/vec3.js';
import {
  analyticCone, analyticCylinder, analyticPlane, analyticSphere, analyticTorus,
  type AnalyticSurfaceDescriptor,
} from '../brep/analytic-descriptor.js';
import { nurbsOf, normalOut, to2, to3, type GFace, type P3, type Surf } from '../brep/analytic-surface.js';
import {
  curve2, curve3, facesOf, maxInputTolerance, regionRings, stitch,
  type FrozenFace, type Piece,
} from '../brep/analytic-boolean.js';
import { checkBrep, isFacetFace, type Brep } from '../brep/brep-core.js';
import { attachOperationLineage } from '../brep/brep-lineage.js';
import { tessellateBrep } from '../brep/brep-tessellate.js';
import {
  curveFaceRegions, locateInRegion, regionArea, regionBox, regionInteriorPoint,
  segAt as segAt2, type CurveRegion2, type CurveSegment2, type XY,
} from '../brep/curved-arrangement.js';
import { triangleBvh } from '../mesh/triangle-bvh.js';
import { curveReversed } from '../nurbs/curves/curve-segment.js';
import { surfaceD1Near } from '../nurbs/surfaces/surface-closest.js';
import { booleanTolerancesMM, linearToleranceMM } from '../numeric-policy.js';
import type { Curve, Point, Surface } from '../types.js';
import {
  buildEmbossWrapChart,
  resolveEmbossWrapFaces,
  transformWrapPoint2D,
  validateEmbossWrapPlacement,
  validateWrappedProfilesInTrimmedFaces,
  type EmbossWrapProfileRing2D,
  type EmbossWrapSketchPlaneHint,
  type NormalizedEmbossWrapPlacement,
} from '../brep/emboss-wrap.js';
import {
  orthonormalBasis, projectPointOntoFaces, ProjectCurveError, rayIntersectionsInRange,
  resolveTargetFaces, smoothSpansOf, surfaceNormalOutward,
  type ProjectCurveMode, type SurfaceHit, type TargetFace,
} from './project-curve.js';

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

const TRACE_SAMPLES = 64;
const BISECTION_STEPS = 40;
const CREASE_NORMAL_DOT = 0.985; // ~9.9 deg max normal jump across G1 seams for solid offset
const MAX_WALL_U_POLES = 16;
const MAX_FIT_SPLIT_DEPTH = 6;
const MAX_CELL_DEPTH = 3;

interface PairedCutPiece {
  readonly faceIndex: number;
  readonly baseCurve: Curve;
  readonly uvStart: XY;
  readonly uvEnd: XY;
  readonly uvFn: (u: number) => XY;
  readonly baseAt: (u: number) => Point;
  readonly normalAt: (u: number) => Point;
  readonly tag: string;
}

function point3DistSq(a: Point, b: Point): number {
  const dx = a[0] - b[0], dy = a[1] - b[1], dz = a[2] - b[2];
  return dx * dx + dy * dy + dz * dz;
}

function segmentDistanceSq3(p0: Point, p1: Point, q0: Point, q1: Point): number {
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
  const diff = sub(add(w, scale(u, sc)), scale(v, tc));
  return dot(diff, diff);
}

/** Check sampled closed 3D loops against self-intersection and degenerate collapse. */
function checkPolylineSelfIntersection(loops: readonly (readonly Point[])[], tol: number): boolean {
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
function fitPairedCubicPieces(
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
      const linP = add(a.p, scale(sub(b.p, a.p), s));
      if (dist(m.p, linP) > tol) { tryLine = false; break; }
      if (a.pOff && b.pOff && m.pOff) {
        const linOff = add(a.pOff, scale(sub(b.pOff, a.pOff), s));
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
function safeSurfaceNormalOutward(tf: TargetFace, u: number, v: number): Point {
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
      const q = add(p, scale(nrm, signedDepth));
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
      const target = add(ev(u, v), scale(safeSurfaceNormalOutward(tf, u, v), signedDepth));
      const actual = checkEv(u, v);
      maxError = Math.max(maxError, dist(actual, target));
    }
  }
  return { surface, maxError };
}

/** Exact rational NURBS offset for analytic sphere/cylinder/plane surfaces when available, else cell-adaptive cubic B-spline fit. */
function buildAnalyticOrFittedOffsetSurf(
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
  const an = tf.face.analytic;

  if (s.kind === 'plane') {
    const nOut = tf.face.sense === 'forward' ? s.n : scale(s.n, -1);
    const shiftedO = add(s.o, scale(nOut, signedDepth));
    const offsetSurf: Surf = { kind: 'plane', o: shiftedO, n: s.n, e1: s.e1, e2: s.e2 };
    const offsetAnalytic = an?.kind === 'plane'
      ? analyticPlane(add(an.origin, scale(an.normal, signedDepth)), an.normal, an.xAxis, an.yAxis)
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
        row.map(p => add(an.center, scale(sub(p, an.center), factor))),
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
      const rNom = len(sub(rel, scale(an.axis, zVal)));
      if (!(rNom > 1e-4) || !(rNom + dRad > 1e-4)) { canUseExactCone = false; break; }
      rowScales[j] = (rNom + dRad) / rNom;
    }
    if (canUseExactCone) {
      const newRadius = an.radius + dRad;
      const newOrigin = add(an.origin, scale(an.axis, dAx));
      const coneSurface: Surface = {
        ...srcS,
        id,
        controlPoints: srcS.controlPoints.map(row => row.map((p, j) => {
          const rel = sub(p, an.origin);
          const zVal = dot(rel, an.axis);
          const perp = sub(rel, scale(an.axis, zVal));
          return add(an.origin, add(scale(an.axis, zVal + dAx), scale(perp, rowScales[j])));
        })),
      };
      const evOff = surfaceEvaluator(coneSurface);
      let maxErr = 0;
      for (const uFrac of [0.25, 0.5, 0.75]) {
        const uu = tf.domain.u[0] + (tf.domain.u[1] - tf.domain.u[0]) * uFrac;
        for (const vFrac of [0.25, 0.5, 0.75]) {
          const vv = tf.domain.v[0] + (tf.domain.v[1] - tf.domain.v[0]) * vFrac;
          const expected = add(ev(uu, vv), scale(safeSurfaceNormalOutward(tf, uu, vv), signedDepth));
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
    const axisZDiffU = Math.max(...srcS.controlPoints.map(row => Math.abs(dot(sub(row[0], srcS.controlPoints[0][0]), an.axis))));
    const majorIsU = axisZDiffU <= 1e-4;
    let canUseExactTorus = true;
    const offsetControlPoints = srcS.controlPoints.map(row => row.map(p => [...p] as Point));
    const seamCount = majorIsU ? nV : nU;
    for (let j = 0; j < seamCount; j++) {
      // Find a seam index with weight 1 along the major circle axis (0 or last index always has weight 1)
      const pRef = majorIsU ? srcS.controlPoints[0][j] : srcS.controlPoints[j][0];
      const relRef = sub(pRef, an.center);
      const zRef = dot(relRef, an.axis);
      const rCtrl = len(sub(relRef, scale(an.axis, zRef)));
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
        const perp = sub(rel, scale(an.axis, zVal));
        offsetControlPoints[ui][vj] = add(an.center, add(scale(an.axis, zVal * minorRatio), scale(perp, rScale)));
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
          const expected = add(ev(uu, vv), scale(safeSurfaceNormalOutward(tf, uu, vv), signedDepth));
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
    const newOrigin = add(an.origin, scale(an.axis, -signedDepth * an.outward * Math.sin(an.halfAngle)));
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
function subdivideInteriorCell<T extends { readonly tfIdx: number; readonly brepIdx: number; readonly region: CurveRegion2; readonly key: P3; readonly kind: 'interior' }>(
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

function aabbOverlaps3(
  aMin: readonly [number, number, number],
  aMax: readonly [number, number, number],
  bMinX: number, bMinY: number, bMinZ: number,
  bMaxX: number, bMaxY: number, bMaxZ: number,
  pad: number,
): boolean {
  return aMin[0] - pad <= bMaxX && aMax[0] + pad >= bMinX
    && aMin[1] - pad <= bMaxY && aMax[1] + pad >= bMinY
    && aMin[2] - pad <= bMaxZ && aMax[2] + pad >= bMinZ;
}

/** Collect dense boundary + interior 2D sample coordinates covering the entire trimmed footprint. */
function collectClearanceSamples2D(region: CurveRegion2, baseTol: number): XY[] {
  const samples: XY[] = [];
  for (const ring of regionRings(region)) {
    for (const seg of ring) {
      const steps = seg.kind === 'line' ? 8 : 16;
      for (let k = 0; k <= steps; k++) {
        const pt = segAt2(seg, k / steps);
        const prev = samples.length ? samples[samples.length - 1] : null;
        if (prev && Math.hypot(pt[0] - prev[0], pt[1] - prev[1]) <= 1e-9) continue;
        samples.push(pt);
      }
    }
  }
  const [x0, y0, x1, y1] = regionBox(region);
  const gridM = 12;
  for (let i = 1; i < gridM; i++) {
    const x = x0 + ((x1 - x0) * i) / gridM;
    for (let j = 1; j < gridM; j++) {
      const y = y0 + ((y1 - y0) * j) / gridM;
      if (locateInRegion([x, y], region, baseTol) === 'in') samples.push([x, y]);
    }
  }
  const pin = regionInteriorPoint(region);
  if (pin) samples.push(pin);
  return samples;
}

/** Minimum eigenvalue of surface offset Jacobian (I + sigma * depth * dN) at interior UV samples + full-footprint solid clearance screen. */
function checkOffsetCurvatureAndClearance(
  tf: TargetFace,
  gf: GFace,
  region: CurveRegion2,
  origSurf: Surf,
  signedDepth: number,
  allSolidTargets: readonly TargetFace[],
  targetFaceIdSet: ReadonlySet<string>,
  brepVertices: Brep['vertices'],
  targetVertexIdSet: ReadonlySet<string>,
  scaleMM: number,
  baseTol: number,
): number {
  const nrm = (u: number, v: number) => safeSurfaceNormalOutward(tf, u, v);
  const ev = surfaceEvaluator(tf.surface);
  const domU = tf.domain.u, domV = tf.domain.v;
  const ku = origSurf.kind === 'nurbs' ? origSurf.ku : 1;
  const kv = origSurf.kind === 'nurbs' ? origSurf.kv : 1;

  // Sample interior region grid in UV for NURBS offset curvature check
  const sampleUVs: [number, number][] = [];
  if (origSurf.kind === 'nurbs') {
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (const ring of regionRings(region)) for (const s of ring) for (let k = 0; k <= 8; k++) {
      const q = segAt2(s, k / 8);
      const u = q[0] / ku, v = q[1] / kv;
      if (u < u0) u0 = u; if (u > u1) u1 = u; if (v < v0) v0 = v; if (v > v1) v1 = v;
    }
    const M = 6;
    for (let i = 1; i < M; i++) {
      const u = u0 + ((u1 - u0) * i) / M;
      for (let j = 1; j < M; j++) {
        const v = v0 + ((v1 - v0) * j) / M;
        if (locateInRegion([u * ku, v * kv], region, baseTol) === 'in') sampleUVs.push([u, v]);
      }
    }
    const pin = regionInteriorPoint(region);
    if (pin) sampleUVs.push([pin[0] / ku, pin[1] / kv]);
  }

  let minRatio = Infinity;
  const hU = Math.max(1e-5, 1e-4 * (domU[1] - domU[0]));
  const hV = Math.max(1e-5, 1e-4 * (domV[1] - domV[0]));

  for (const [uRaw, vRaw] of sampleUVs) {
    const u = Math.min(domU[1] - 2 * hU, Math.max(domU[0] + 2 * hU, uRaw));
    const v = Math.min(domV[1] - 2 * hV, Math.max(domV[0] + 2 * hV, vRaw));
    const n0 = nrm(u, v);
    const pPu = ev(u + hU, v), pMu = ev(u - hU, v);
    const pPv = ev(u, v + hV), pMv = ev(u, v - hV);
    const Su = scale(sub(pPu, pMu), 0.5 / hU);
    const Sv = scale(sub(pPv, pMv), 0.5 / hV);
    if (len(cross(Su, Sv)) <= 1e-12) continue;

    const oPu = add(pPu, scale(nrm(u + hU, v), signedDepth));
    const oMu = add(pMu, scale(nrm(u - hU, v), signedDepth));
    const oPv = add(pPv, scale(nrm(u, v + hV), signedDepth));
    const oMv = add(pMv, scale(nrm(u, v - hV), signedDepth));
    const Ou = scale(sub(oPu, oMu), 0.5 / hU);
    const Ov = scale(sub(oPv, oMv), 0.5 / hV);

    // Express in orthonormal tangent frame (E1, E2) and compute 2x2 operator A: T -> O_T
    const E1 = unit(Su);
    const E2 = unit(cross(n0, E1));
    const t11 = dot(Su, E1), t12 = dot(Sv, E1);
    const t21 = dot(Su, E2), t22 = dot(Sv, E2);
    const detT = t11 * t22 - t12 * t21;
    if (Math.abs(detT) <= 1e-14) continue;

    const o11 = dot(Ou, E1), o12 = dot(Ov, E1);
    const o21 = dot(Ou, E2), o22 = dot(Ov, E2);
    // W = O * T^{-1}
    const w11 = (o11 * t22 - o12 * t21) / detT;
    const w12 = (-o11 * t12 + o12 * t11) / detT;
    const w21 = (o21 * t22 - o22 * t21) / detT;
    const w22 = (-o21 * t12 + o22 * t11) / detT;
    const sym12 = 0.5 * (w12 + w21);
    const tr = w11 + w22;
    const disc = Math.sqrt(Math.max(0, (w11 - w22) * (w11 - w22) + 4 * sym12 * sym12));
    const l1 = 0.5 * (tr - disc), l2 = 0.5 * (tr + disc);
    minRatio = Math.min(minRatio, l1, l2);
    if (l1 <= 1e-3 || l2 <= 1e-3) {
      throw new SurfaceEmbossError(
        'GEOMETRY',
        'SURFACE_EMBOSS_SELF_INTERSECT',
        'offset surface folds or self-intersects at extreme curvature (depth exceeds minimum principal curvature radius).',
      );
    }
  }

  // Check 3D solid clearance along signed normal across the entire footprint (boundary + interior)
  const clearance2Ds = collectClearanceSamples2D(region, baseTol);
  if (clearance2Ds.length && allSolidTargets.length) {
    const absDepth = Math.abs(signedDepth);
    const aabbPad = Math.max(1e-2, 10 * baseTol);
    const minS = Math.max(1e-4, 4 * baseTol);
    const maxS = absDepth + baseTol;
    const seamTol = Math.max(5e-4, 15 * baseTol);
    const rays: { readonly p3: Point; readonly nVec: Point; readonly rayDir: Point; readonly pEnd: Point }[] = [];
    let rMinX = Infinity, rMinY = Infinity, rMinZ = Infinity;
    let rMaxX = -Infinity, rMaxY = -Infinity, rMaxZ = -Infinity;

    for (const xy of clearance2Ds) {
      const p3 = to3({ surf: origSurf }, xy);
      const nVec = origSurf.kind === 'nurbs'
        ? safeSurfaceNormalOutward(tf, xy[0] / ku, xy[1] / kv)
        : normalOut(gf, p3);
      const rayDir = signedDepth >= 0 ? nVec : scale(nVec, -1);
      const pEnd = add(p3, scale(rayDir, absDepth));
      rays.push({ p3, nVec, rayDir, pEnd });
      rMinX = Math.min(rMinX, p3[0], pEnd[0]); rMinY = Math.min(rMinY, p3[1], pEnd[1]); rMinZ = Math.min(rMinZ, p3[2], pEnd[2]);
      rMaxX = Math.max(rMaxX, p3[0], pEnd[0]); rMaxY = Math.max(rMaxY, p3[1], pEnd[1]); rMaxZ = Math.max(rMaxZ, p3[2], pEnd[2]);
    }

    const regionTargets: TargetFace[] = [];
    for (const o of allSolidTargets) {
      if (aabbOverlaps3(o.gface.min, o.gface.max, rMinX, rMinY, rMinZ, rMaxX, rMaxY, rMaxZ, aabbPad)) {
        regionTargets.push(o);
      }
    }

    if (regionTargets.length) {
      const throwCollision = (): never => {
        throw new SurfaceEmbossError(
          'GEOMETRY',
          'SURFACE_EMBOSS_SELF_INTERSECT',
          signedDepth < 0
            ? 'deboss depth penetrates through or collides with another face of the solid.'
            : 'emboss height collides with another face of the solid.',
        );
      };

      for (const ray of rays) {
        const { p3, nVec, rayDir, pEnd } = ray;
        const sMinX = Math.min(p3[0], pEnd[0]), sMinY = Math.min(p3[1], pEnd[1]), sMinZ = Math.min(p3[2], pEnd[2]);
        const sMaxX = Math.max(p3[0], pEnd[0]), sMaxY = Math.max(p3[1], pEnd[1]), sMaxZ = Math.max(p3[2], pEnd[2]);
        const rayTargets: TargetFace[] = [];
        for (const o of regionTargets) {
          if (aabbOverlaps3(o.gface.min, o.gface.max, sMinX, sMinY, sMinZ, sMaxX, sMaxY, sMaxZ, aabbPad)) {
            rayTargets.push(o);
          }
        }
        if (!rayTargets.length) continue;
        const clearBasis = orthonormalBasis(rayDir);
        const hits = rayIntersectionsInRange(rayTargets, p3, rayDir, clearBasis, minS, maxS);
        for (const hit of hits) {
          const hitTarget = allSolidTargets[hit.faceIndex];
          const isSameSurfaceSeam = (hitTarget.face.id === tf.face.id || targetFaceIdSet.has(hitTarget.face.id))
            && hit.paramS <= seamTol && dist(hit.point, p3) <= seamTol && dot(hit.normal, nVec) > 0.9;
          if (!isSameSurfaceSeam) throwCollision();
        }
      }

      // Check for pre-existing non-target vertices engulfed strictly inside the swept offset volume
      for (const v of brepVertices) {
        if (targetVertexIdSet.has(v.id)) continue;
        const [vx, vy, vz] = v.point;
        if (vx < rMinX - aabbPad || vx > rMaxX + aabbPad
          || vy < rMinY - aabbPad || vy > rMaxY + aabbPad
          || vz < rMinZ - aabbPad || vz > rMaxZ + aabbPad) continue;
        const h = projectPointOntoFaces([tf], v.point, 'closest-point', null, null, null);
        if (!h) continue;
        const diff = sub(v.point, h.point);
        const d = len(diff);
        if (d < minS || d > maxS) continue;
        const expectedDir = signedDepth >= 0 ? h.normal : scale(h.normal, -1);
        if (dot(diff, expectedDir) / d <= 0.999) continue;
        if (locateInRegion(to2(gf, h.point), region, baseTol) === 'out') continue;
        throwCollision();
      }
    }
  }

  return Number.isFinite(minRatio) ? minRatio : 1;
}

function segMinDistSq2(seg: CurveSegment2, pt: XY): number {
  let best = Infinity;
  const N = seg.kind === 'line' ? 1 : 8;
  let prev = segAt2(seg, 0);
  for (let i = 1; i <= N; i++) {
    const cur = segAt2(seg, i / N);
    const vx = cur[0] - prev[0], vy = cur[1] - prev[1];
    const vv = vx * vx + vy * vy;
    const t = vv > 1e-24 ? Math.max(0, Math.min(1, ((pt[0] - prev[0]) * vx + (pt[1] - prev[1]) * vy) / vv)) : 0;
    const dx = pt[0] - (prev[0] + vx * t), dy = pt[1] - (prev[1] + vy * t);
    const d2 = dx * dx + dy * dy;
    if (d2 < best) best = d2;
    prev = cur;
  }
  return best;
}

/** Tolerance-free signed 2D region clearance (+ inside, 0 on boundary, - outside). */
function signed2dClearance(region: CurveRegion2, pt: XY): number {
  let bestSq = Infinity;
  for (const ring of regionRings(region)) {
    for (const seg of ring) {
      const d2 = segMinDistSq2(seg, pt);
      if (d2 < bestSq) bestSq = d2;
    }
  }
  const d = Math.sqrt(bestSq);
  const loc = locateInRegion(pt, region, 1e-12);
  if (loc === 'boundary') return 0;
  return loc === 'in' ? d : -d;
}

function rayMissDist(q: Point, pHit: Point, projection: SurfaceEmbossProjection, dir: Point | null): number {
  if (projection === 'along-direction' && dir) {
    const v = sub(pHit, q);
    const perp = sub(v, scale(dir, dot(v, dir)));
    return len(perp);
  }
  return dist(q, pHit);
}

/** Snap a face-transition seam point onto the exact shared B-rep edge curve between two adjacent faces. */
function findSeamEdgePoint(
  brep: Brep,
  faceIdA: string,
  faceIdB: string,
  targetPt: Point,
  maxDist: number,
): Point | null {
  const edgeIdsA = new Set<string>();
  const edgeById = new Map<string, (typeof brep.edges)[number]>();
  for (const e of brep.edges) edgeById.set(e.id, e);
  const loopFace = new Map<string, string>();
  for (const l of brep.loops) loopFace.set(l.id, l.face);
  for (const ce of brep.coedges) {
    const fid = loopFace.get(ce.loop);
    if (fid === faceIdA) edgeIdsA.add(ce.edge);
  }
  const shared: (typeof brep.edges)[number][] = [];
  const seen = new Set<string>();
  for (const ce of brep.coedges) {
    const fid = loopFace.get(ce.loop);
    if (fid === faceIdB && edgeIdsA.has(ce.edge) && !seen.has(ce.edge)) {
      seen.add(ce.edge);
      const e = edgeById.get(ce.edge);
      if (e) shared.push(e);
    }
  }
  let bestPt: Point | null = null;
  let bestD = maxDist;
  for (const e of shared) {
    const evC = curveEvaluator(e.curve);
    const [d0, d1] = curveDomain(e.curve);
    const N = 48;
    let bestU = d0, bestSq = Infinity;
    for (let i = 0; i <= N; i++) {
      const u = d0 + ((d1 - d0) * i) / N;
      const d2 = point3DistSq(evC(u), targetPt);
      if (d2 < bestSq) { bestSq = d2; bestU = u; }
    }
    let step = (d1 - d0) / N;
    for (let it = 0; it < 20; it++) {
      const uL = Math.max(d0, bestU - step);
      const uR = Math.min(d1, bestU + step);
      const dL = point3DistSq(evC(uL), targetPt);
      const dR = point3DistSq(evC(uR), targetPt);
      if (dL < bestSq) { bestSq = dL; bestU = uL; }
      else if (dR < bestSq) { bestSq = dR; bestU = uR; }
      step *= 0.5;
    }
    const d = Math.sqrt(bestSq);
    if (d <= bestD) { bestD = d; bestPt = evC(bestU); }
  }
  return bestPt;
}

function sliceSeg2(seg: CurveSegment2, u0: number, u1: number): CurveSegment2 {
  const tag = seg.tag;
  if (seg.kind === 'line') {
    return { kind: 'line', a: segAt2(seg, u0), b: segAt2(seg, u1), ...(tag ? { tag } : {}) };
  }
  if (seg.kind === 'arc') {
    return { ...seg, t0: seg.t0 + seg.sweep * u0, sweep: seg.sweep * (u1 - u0) };
  }
  const dt = seg.t1 - seg.t0;
  return { kind: 'curve', f: seg.f, t0: seg.t0 + dt * u0, t1: seg.t0 + dt * u1, ...(tag ? { tag } : {}) };
}

/** Eliminate T-junctions on shared non-cut internal seams between adjacent subdivided/multi-patch cap regions. */
function splitInteriorTJunctions<T extends { readonly brepIdx: number; readonly region: CurveRegion2; readonly key: P3 }>(
  subs: readonly T[],
  allBaseFaces: readonly GFace[],
  snapTol: number,
): T[] {
  if (subs.length <= 1) return [...subs];
  const verts: Point[] = [];
  const snapSq = snapTol * snapTol;
  for (const sub of subs) {
    const gf = allBaseFaces[sub.brepIdx];
    for (const ring of regionRings(sub.region)) {
      for (const seg of ring) {
        for (const p of [to3(gf, segAt2(seg, 0)), to3(gf, segAt2(seg, 1))]) {
          if (!verts.some(v => point3DistSq(v, p) <= snapSq * 0.25)) verts.push(p);
        }
      }
    }
  }
  const splitRing = (gf: GFace, ring: readonly CurveSegment2[]): CurveSegment2[] => {
    const out: CurveSegment2[] = [];
    for (const seg of ring) {
      if (seg.tag?.startsWith('embcut:')) { out.push(seg); continue; }
      const p0 = to3(gf, segAt2(seg, 0)), p1 = to3(gf, segAt2(seg, 1));
      if (dist(p0, p1) <= snapTol) { out.push(seg); continue; }
      const splits: number[] = [];
      for (const v of verts) {
        if (point3DistSq(v, p0) <= snapSq || point3DistSq(v, p1) <= snapSq) continue;
        let bestSegK = -1, bestChordSq = Infinity;
        const pts32 = Array.from({ length: 33 }, (_, k) => to3(gf, segAt2(seg, k / 32)));
        for (let k = 0; k < 32; k++) {
          const a = pts32[k], b = pts32[k + 1];
          const abx = b[0] - a[0], aby = b[1] - a[1], abz = b[2] - a[2];
          const vv = abx * abx + aby * aby + abz * abz;
          const s = vv > 1e-24 ? Math.max(0, Math.min(1, ((v[0] - a[0]) * abx + (v[1] - a[1]) * aby + (v[2] - a[2]) * abz) / vv)) : 0;
          const dx = v[0] - (a[0] + abx * s), dy = v[1] - (a[1] + aby * s), dz = v[2] - (a[2] + abz * s);
          const d2 = dx * dx + dy * dy + dz * dz;
          if (d2 < bestChordSq) { bestChordSq = d2; bestSegK = k; }
        }
        const segSpan = dist(p0, p1) / 32;
        if (bestSegK >= 0 && bestChordSq <= Math.max(snapSq * 64, segSpan * segSpan + snapSq * 16)) {
          let lo = Math.max(1e-6, (bestSegK - 0.5) / 32);
          let hi = Math.min(1 - 1e-6, (bestSegK + 1.5) / 32);
          for (let it = 0; it < 20; it++) {
            const m1 = (2 * lo + hi) / 3, m2 = (lo + 2 * hi) / 3;
            const d1 = point3DistSq(to3(gf, segAt2(seg, m1)), v);
            const d2 = point3DistSq(to3(gf, segAt2(seg, m2)), v);
            if (d1 < d2) hi = m2; else lo = m1;
          }
          const uFinal = 0.5 * (lo + hi);
          const pMin = to3(gf, segAt2(seg, uFinal));
          if (point3DistSq(pMin, v) <= snapSq && point3DistSq(pMin, p0) > snapSq && point3DistSq(pMin, p1) > snapSq) {
            splits.push(uFinal);
          }
        }
      }
      if (!splits.length) { out.push(seg); continue; }
      splits.sort((a, b) => a - b);
      const unique: number[] = [];
      for (const u of splits) {
        if (!unique.length || u - unique[unique.length - 1] > 1e-4) unique.push(u);
      }
      let prevU = 0;
      for (const u of unique) {
        out.push(sliceSeg2(seg, prevU, u));
        prevU = u;
      }
      out.push(sliceSeg2(seg, prevU, 1));
    }
    return out;
  };
  return subs.map(sub => {
    const gf = allBaseFaces[sub.brepIdx];
    const outer = splitRing(gf, sub.region.outer);
    const holes = sub.region.holes.map(h => splitRing(gf, h));
    return { ...sub, region: { outer, holes } };
  });
}

/** Check if 3D segments on non-adjacent offset edges come too close or intersect. */
function checkOffsetBoundarySelfIntersection(curves: readonly Curve[], tol: number): void {
  const chains = curves.map((c) => {
    const [d0, d1] = curveDomain(c);
    const ev = curveEvaluator(c);
    return Array.from({ length: 17 }, (_, k) => ev(d0 + ((d1 - d0) * k) / 16));
  });
  const tolSq = tol * tol;
  for (let a = 0; a < chains.length; a++) {
    const ca = chains[a];
    for (let i = 0; i < ca.length - 1; i++) {
      for (let j = i + 2; j < ca.length - 1; j++) {
        if (segmentDistanceSq3(ca[i], ca[i + 1], ca[j], ca[j + 1]) <= tolSq) {
          throw new SurfaceEmbossError('GEOMETRY', 'SURFACE_EMBOSS_SELF_INTERSECT', 'offset boundary curve self-intersects on the curved surface.');
        }
      }
    }
    for (let b = a + 1; b < chains.length; b++) {
      const cb = chains[b];
      for (let i = 0; i < ca.length - 1; i++) {
        for (let j = 0; j < cb.length - 1; j++) {
          // Allow shared corner endpoints between adjacent chains
          const sharedStart = point3DistSq(ca[i], cb[j]) <= tolSq * 100 || point3DistSq(ca[i], cb[j + 1]) <= tolSq * 100;
          const sharedEnd = point3DistSq(ca[i + 1], cb[j]) <= tolSq * 100 || point3DistSq(ca[i + 1], cb[j + 1]) <= tolSq * 100;
          if (sharedStart || sharedEnd) continue;
          const d2 = segmentDistanceSq3(ca[i], ca[i + 1], cb[j], cb[j + 1]);
          if (d2 <= tolSq) {
            const fP = (p: Point) => `[${p.map(v => v.toFixed(3)).join(',')}]`;
            throw new SurfaceEmbossError(
              'GEOMETRY',
              'SURFACE_EMBOSS_SELF_INTERSECT',
              `offset boundary curves cross or collide at high curvature (a=${a},b=${b},i=${i},j=${j},d=${Math.sqrt(d2).toExponential(2)},ca=[${fP(ca[0])}->${fP(ca[16])}],cb=[${fP(cb[0])}->${fP(cb[16])}]).`,
            );
          }
        }
      }
    }
  }
}

function buildFaceAdjacency(brep: Brep): Map<string, Set<string>> {
  const adj = new Map<string, Set<string>>();
  const loopMap = new Map(brep.loops.map(l => [l.id, l]));
  const coedgeMap = new Map(brep.coedges.map(c => [c.id, c]));
  const edgeMap = new Map(brep.edges.map(e => [e.id, e]));
  const facesByEdge = new Map<string, Set<string>>();
  const facesByVertex = new Map<string, Set<string>>();

  const addIncident = (map: Map<string, Set<string>>, key: string, faceId: string) => {
    let set = map.get(key);
    if (!set) { set = new Set(); map.set(key, set); }
    set.add(faceId);
  };

  for (const f of brep.faces) {
    adj.set(f.id, new Set());
    for (const lid of f.loops) {
      const lp = loopMap.get(lid);
      if (!lp) continue;
      for (const cid of lp.coedges) {
        const ce = coedgeMap.get(cid);
        if (!ce) continue;
        addIncident(facesByEdge, ce.edge, f.id);
        const ed = edgeMap.get(ce.edge);
        if (ed) {
          addIncident(facesByVertex, ed.vertices[0], f.id);
          addIncident(facesByVertex, ed.vertices[1], f.id);
        }
      }
    }
  }

  const linkGroup = (group: Set<string>) => {
    if (group.size < 2) return;
    const arr = [...group];
    for (let i = 0; i < arr.length; i++) {
      const aSet = adj.get(arr[i])!;
      for (let j = i + 1; j < arr.length; j++) {
        aSet.add(arr[j]);
        adj.get(arr[j])!.add(arr[i]);
      }
    }
  };
  for (const g of facesByEdge.values()) linkGroup(g);
  for (const g of facesByVertex.values()) linkGroup(g);
  return adj;
}

function pointInTri2D(
  px: number, py: number,
  ax: number, ay: number, bx: number, by: number, cx: number, cy: number,
  signedMargin: number,
): boolean {
  const area2 = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  if (Math.abs(area2) <= 1e-24) return false;
  const s = area2 > 0 ? 1 : -1;
  const c0 = s * ((bx - ax) * (py - ay) - (by - ay) * (px - ax));
  const c1 = s * ((cx - bx) * (py - by) - (cy - by) * (px - bx));
  const c2 = s * ((ax - cx) * (py - cy) - (ay - cy) * (px - cx));
  const l0 = Math.hypot(bx - ax, by - ay);
  const l1 = Math.hypot(cx - bx, cy - by);
  const l2 = Math.hypot(ax - cx, ay - cy);
  if (signedMargin > 0) {
    return c0 > signedMargin * l0 && c1 > signedMargin * l1 && c2 > signedMargin * l2;
  }
  return c0 >= signedMargin * l0 && c1 >= signedMargin * l1 && c2 >= signedMargin * l2;
}

function pointOnSeg2D(px: number, py: number, ax: number, ay: number, bx: number, by: number, eps: number): boolean {
  const minX = Math.min(ax, bx) - eps, maxX = Math.max(ax, bx) + eps;
  const minY = Math.min(ay, by) - eps, maxY = Math.max(ay, by) + eps;
  if (px < minX || px > maxX || py < minY || py > maxY) return false;
  const dx = bx - ax, dy = by - ay;
  const l = Math.hypot(dx, dy);
  if (l <= 1e-18) return Math.hypot(px - ax, py - ay) <= eps;
  return Math.abs(dx * (py - ay) - dy * (px - ax)) <= eps * l;
}

function seg2DIntersect(
  ax0: number, ay0: number, ax1: number, ay1: number,
  bx0: number, by0: number, bx1: number, by1: number,
  eps: number,
): boolean {
  if (Math.max(ax0, ax1) + eps < Math.min(bx0, bx1) || Math.max(bx0, bx1) + eps < Math.min(ax0, ax1)) return false;
  if (Math.max(ay0, ay1) + eps < Math.min(by0, by1) || Math.max(by0, by1) + eps < Math.min(ay0, ay1)) return false;
  const adx = ax1 - ax0, ady = ay1 - ay0, bdx = bx1 - bx0, bdy = by1 - by0;
  const la = Math.hypot(adx, ady), lb = Math.hypot(bdx, bdy);
  const o1 = adx * (by0 - ay0) - ady * (bx0 - ax0);
  const o2 = adx * (by1 - ay0) - ady * (bx1 - ax0);
  const o3 = bdx * (ay0 - by0) - bdy * (ax0 - bx0);
  const o4 = bdx * (ay1 - by0) - bdy * (ax1 - bx0);
  const e1 = eps * la, e2 = eps * lb;
  if (((o1 > e1 && o2 < -e1) || (o1 < -e1 && o2 > e1)) && ((o3 > e2 && o4 < -e2) || (o3 < -e2 && o4 > e2))) return true;
  if (Math.abs(o1) <= e1 && pointOnSeg2D(bx0, by0, ax0, ay0, ax1, ay1, eps)) return true;
  if (Math.abs(o2) <= e1 && pointOnSeg2D(bx1, by1, ax0, ay0, ax1, ay1, eps)) return true;
  if (Math.abs(o3) <= e2 && pointOnSeg2D(ax0, ay0, bx0, by0, bx1, by1, eps)) return true;
  if (Math.abs(o4) <= e2 && pointOnSeg2D(ax1, ay1, bx0, by0, bx1, by1, eps)) return true;
  return false;
}

function projectDropAxis(
  p0: number, p1: number, p2: number, dropAxis: 0 | 1 | 2,
): readonly [number, number] {
  return dropAxis === 0 ? [p1, p2] : dropAxis === 1 ? [p0, p2] : [p0, p1];
}

function seg2DIntersectsTri2D(
  px: number, py: number, qx: number, qy: number,
  b0x: number, b0y: number, b1x: number, b1y: number, b2x: number, b2y: number,
  eps: number,
): boolean {
  if (seg2DIntersect(px, py, qx, qy, b0x, b0y, b1x, b1y, eps)) return true;
  if (seg2DIntersect(px, py, qx, qy, b1x, b1y, b2x, b2y, eps)) return true;
  if (seg2DIntersect(px, py, qx, qy, b2x, b2y, b0x, b0y, eps)) return true;
  if (pointInTri2D(px, py, b0x, b0y, b1x, b1y, b2x, b2y, -eps)) return true;
  if (pointInTri2D(qx, qy, b0x, b0y, b1x, b1y, b2x, b2y, -eps)) return true;
  return false;
}

function edgeCrossesTri3(
  px: number, py: number, pz: number,
  qx: number, qy: number, qz: number,
  dp: number, dq: number,
  b0x: number, b0y: number, b0z: number,
  b1x: number, b1y: number, b1z: number,
  b2x: number, b2y: number, b2z: number,
  ux: number, uy: number, uz: number,
  dropAxis: 0 | 1 | 2,
  planeEps: number,
  minT: number,
  sharedBIdx: number,
): boolean {
  if ((dp > planeEps && dq > planeEps) || (dp < -planeEps && dq < -planeEps)) return false;
  if (Math.abs(dp) <= planeEps && Math.abs(dq) <= planeEps) {
    const [p2x, p2y] = projectDropAxis(px, py, pz, dropAxis);
    const [q2x, q2y] = projectDropAxis(qx, qy, qz, dropAxis);
    const [t0x, t0y] = projectDropAxis(b0x, b0y, b0z, dropAxis);
    const [t1x, t1y] = projectDropAxis(b1x, b1y, b1z, dropAxis);
    const [t2x, t2y] = projectDropAxis(b2x, b2y, b2z, dropAxis);
    if (minT <= 0) return seg2DIntersectsTri2D(p2x, p2y, q2x, q2y, t0x, t0y, t1x, t1y, t2x, t2y, planeEps);
    const sx = p2x + minT * (q2x - p2x), sy = p2y + minT * (q2y - p2y);
    const mx = 0.5 * (sx + q2x), my = 0.5 * (sy + q2y);
    if (pointInTri2D(mx, my, t0x, t0y, t1x, t1y, t2x, t2y, planeEps)) return true;
    const oA = sharedBIdx === 0 ? 1 : 0;
    const oB = sharedBIdx === 2 ? 1 : 2;
    const ox0 = oA === 0 ? t0x : t1x;
    const oy0 = oA === 0 ? t0y : t1y;
    const ox1 = oB === 1 ? t1x : t2x;
    const oy1 = oB === 1 ? t1y : t2y;
    return seg2DIntersect(sx, sy, q2x, q2y, ox0, oy0, ox1, oy1, planeEps);
  }
  const denom = dp - dq;
  if (Math.abs(denom) <= 1e-24) return false;
  const t = Math.min(1, Math.max(0, dp / denom));
  if (t < minT) return false;
  const x = px + t * (qx - px), y = py + t * (qy - py), z = pz + t * (qz - pz);
  const bx = [b0x, b1x, b2x], by = [b0y, b1y, b2y], bz = [b0z, b1z, b2z];
  for (let k = 0; k < 3; k++) {
    const k1 = (k + 1) % 3;
    const ex = bx[k1] - bx[k], ey = by[k1] - by[k], ez = bz[k1] - bz[k];
    const wx = x - bx[k], wy = y - by[k], wz = z - bz[k];
    const side = (ey * wz - ez * wy) * ux + (ez * wx - ex * wz) * uy + (ex * wy - ey * wx) * uz;
    if (side < -planeEps * Math.hypot(ex, ey, ez)) return false;
  }
  return true;
}

function shareOneCoplanarOverlap2D(
  apx: readonly number[], apy: readonly number[], sa: number,
  bpx: readonly number[], bpy: readonly number[], eps: number,
): boolean {
  const sa1 = (sa + 1) % 3, sa2 = (sa + 2) % 3;
  const q0x = bpx[0], q0y = bpy[0], q1x = bpx[1], q1y = bpy[1], q2x = bpx[2], q2y = bpy[2];
  return seg2DIntersectsTri2D(apx[sa1], apy[sa1], apx[sa2], apy[sa2], q0x, q0y, q1x, q1y, q2x, q2y, eps)
    || pointInTri2D(0.5 * (apx[sa] + apx[sa1]), 0.5 * (apy[sa] + apy[sa1]), q0x, q0y, q1x, q1y, q2x, q2y, eps)
    || pointInTri2D(0.5 * (apx[sa] + apx[sa2]), 0.5 * (apy[sa] + apy[sa2]), q0x, q0y, q1x, q1y, q2x, q2y, eps)
    || pointInTri2D((apx[0] + apx[1] + apx[2]) / 3, (apy[0] + apy[1] + apy[2]) / 3, q0x, q0y, q1x, q1y, q2x, q2y, eps);
}

function trianglesImproperlyIntersect(
  P: Float64Array,
  I: Uint32Array,
  ta: number,
  tb: number,
  isAdj: boolean,
  scaleMM: number,
): boolean {
  const ia0 = 3 * I[3 * ta], ia1 = 3 * I[3 * ta + 1], ia2 = 3 * I[3 * ta + 2];
  const ib0 = 3 * I[3 * tb], ib1 = 3 * I[3 * tb + 1], ib2 = 3 * I[3 * tb + 2];
  const a0x = P[ia0], a0y = P[ia0 + 1], a0z = P[ia0 + 2];
  const a1x = P[ia1], a1y = P[ia1 + 1], a1z = P[ia1 + 2];
  const a2x = P[ia2], a2y = P[ia2 + 1], a2z = P[ia2 + 2];
  const b0x = P[ib0], b0y = P[ib0 + 1], b0z = P[ib0 + 2];
  const b1x = P[ib1], b1y = P[ib1 + 1], b1z = P[ib1 + 2];
  const b2x = P[ib2], b2y = P[ib2 + 1], b2z = P[ib2 + 2];

  const ae1x = a1x - a0x, ae1y = a1y - a0y, ae1z = a1z - a0z;
  const ae2x = a2x - a0x, ae2y = a2y - a0y, ae2z = a2z - a0z;
  const nAx = ae1y * ae2z - ae1z * ae2y, nAy = ae1z * ae2x - ae1x * ae2z, nAz = ae1x * ae2y - ae1y * ae2x;
  const nALen = Math.hypot(nAx, nAy, nAz);

  const be1x = b1x - b0x, be1y = b1y - b0y, be1z = b1z - b0z;
  const be2x = b2x - b0x, be2y = b2y - b0y, be2z = b2z - b0z;
  const nBx = be1y * be2z - be1z * be2y, nBy = be1z * be2x - be1x * be2z, nBz = be1x * be2y - be1y * be2x;
  const nBLen = Math.hypot(nBx, nBy, nBz);

  const minArea = 1e-11 * scaleMM * scaleMM;
  if (nALen <= minArea || nBLen <= minArea) return false;

  const uAx = nAx / nALen, uAy = nAy / nALen, uAz = nAz / nALen;
  const uBx = nBx / nBLen, uBy = nBy / nBLen, uBz = nBz / nBLen;

  let sharedCount = 0;
  let matchA0 = -1, matchA1 = -1, matchA2 = -1;
  let matchB0 = -1, matchB1 = -1, matchB2 = -1;
  if (isAdj) {
    const matchTolSq = Math.max(1e-22, 1e-18 * scaleMM * scaleMM);
    const ax = [a0x, a1x, a2x], ay = [a0y, a1y, a2y], az = [a0z, a1z, a2z];
    const bx = [b0x, b1x, b2x], by = [b0y, b1y, b2y], bz = [b0z, b1z, b2z];
    const mA = [-1, -1, -1], mB = [-1, -1, -1];
    for (let i = 0; i < 3; i++) {
      for (let j = 0; j < 3; j++) {
        if (mB[j] >= 0) continue;
        const dx = ax[i] - bx[j], dy = ay[i] - by[j], dz = az[i] - bz[j];
        if (dx * dx + dy * dy + dz * dz <= matchTolSq) {
          mA[i] = j; mB[j] = i; sharedCount++;
          break;
        }
      }
    }
    if (sharedCount === 3) return true;
    matchA0 = mA[0]; matchA1 = mA[1]; matchA2 = mA[2];
    matchB0 = mB[0]; matchB1 = mB[1]; matchB2 = mB[2];
  }

  const planeEps = Math.max(1e-8, 1e-8 * scaleMM);
  const da0 = (a0x - b0x) * uBx + (a0y - b0y) * uBy + (a0z - b0z) * uBz;
  const da1 = (a1x - b0x) * uBx + (a1y - b0y) * uBy + (a1z - b0z) * uBz;
  const da2 = (a2x - b0x) * uBx + (a2y - b0y) * uBy + (a2z - b0z) * uBz;
  if ((da0 > planeEps && da1 > planeEps && da2 > planeEps) || (da0 < -planeEps && da1 < -planeEps && da2 < -planeEps)) {
    return false;
  }

  const db0 = (b0x - a0x) * uAx + (b0y - a0y) * uAy + (b0z - a0z) * uAz;
  const db1 = (b1x - a0x) * uAx + (b1y - a0y) * uAy + (b1z - a0z) * uAz;
  const db2 = (b2x - a0x) * uAx + (b2y - a0y) * uAy + (b2z - a0z) * uAz;
  if ((db0 > planeEps && db1 > planeEps && db2 > planeEps) || (db0 < -planeEps && db1 < -planeEps && db2 < -planeEps)) {
    return false;
  }

  const absUx = Math.abs(uBx), absUy = Math.abs(uBy), absUz = Math.abs(uBz);
  const dropB: 0 | 1 | 2 = absUx >= absUy && absUx >= absUz ? 0 : absUy >= absUz ? 1 : 2;
  const absAx = Math.abs(uAx), absAy = Math.abs(uAy), absAz = Math.abs(uAz);
  const dropA: 0 | 1 | 2 = absAx >= absAy && absAx >= absAz ? 0 : absAy >= absAz ? 1 : 2;

  const isCoplanar = Math.abs(da0) <= planeEps && Math.abs(da1) <= planeEps && Math.abs(da2) <= planeEps;
  if (isCoplanar) {
    const [p0x, p0y] = projectDropAxis(a0x, a0y, a0z, dropB);
    const [p1x, p1y] = projectDropAxis(a1x, a1y, a1z, dropB);
    const [p2x, p2y] = projectDropAxis(a2x, a2y, a2z, dropB);
    const [q0x, q0y] = projectDropAxis(b0x, b0y, b0z, dropB);
    const [q1x, q1y] = projectDropAxis(b1x, b1y, b1z, dropB);
    const [q2x, q2y] = projectDropAxis(b2x, b2y, b2z, dropB);
    if (sharedCount === 0) {
      return seg2DIntersectsTri2D(p0x, p0y, p1x, p1y, q0x, q0y, q1x, q1y, q2x, q2y, planeEps)
        || seg2DIntersectsTri2D(p1x, p1y, p2x, p2y, q0x, q0y, q1x, q1y, q2x, q2y, planeEps)
        || seg2DIntersectsTri2D(p2x, p2y, p0x, p0y, q0x, q0y, q1x, q1y, q2x, q2y, planeEps)
        || pointInTri2D(q0x, q0y, p0x, p0y, p1x, p1y, p2x, p2y, -planeEps);
    }
    const apx = [p0x, p1x, p2x], apy = [p0y, p1y, p2y];
    const bpx = [q0x, q1x, q2x], bpy = [q0y, q1y, q2y];
    const mA = [matchA0, matchA1, matchA2];
    const mB = [matchB0, matchB1, matchB2];
    if (sharedCount === 2) {
      const aOpp = mA.indexOf(-1), bOpp = mB.indexOf(-1);
      const s0 = aOpp === 0 ? 1 : 0, s1 = aOpp === 2 ? 1 : 2;
      const vx = apx[s1] - apx[s0], vy = apy[s1] - apy[s0];
      const eLen = Math.hypot(vx, vy);
      const ca = vx * (apy[aOpp] - apy[s0]) - vy * (apx[aOpp] - apx[s0]);
      const cb = vx * (bpy[bOpp] - apy[s0]) - vy * (bpx[bOpp] - apx[s0]);
      return ca * cb > planeEps * planeEps * eLen * eLen;
    }
    const sa = mA[0] >= 0 ? 0 : mA[1] >= 0 ? 1 : 2;
    const sb = mB[0] >= 0 ? 0 : mB[1] >= 0 ? 1 : 2;
    return shareOneCoplanarOverlap2D(apx, apy, sa, bpx, bpy, planeEps)
      || shareOneCoplanarOverlap2D(bpx, bpy, sb, apx, apy, planeEps);
  }

  if (sharedCount === 2) return false;

  const ax = [a0x, a1x, a2x], ay = [a0y, a1y, a2y], az = [a0z, a1z, a2z], da = [da0, da1, da2];
  const bx = [b0x, b1x, b2x], by = [b0y, b1y, b2y], bz = [b0z, b1z, b2z], db = [db0, db1, db2];

  if (sharedCount === 0) {
    for (let e = 0; e < 3; e++) {
      const e1 = (e + 1) % 3;
      if (edgeCrossesTri3(ax[e], ay[e], az[e], ax[e1], ay[e1], az[e1], da[e], da[e1], b0x, b0y, b0z, b1x, b1y, b1z, b2x, b2y, b2z, uBx, uBy, uBz, dropB, planeEps, 0, -1)) return true;
      if (edgeCrossesTri3(bx[e], by[e], bz[e], bx[e1], by[e1], bz[e1], db[e], db[e1], a0x, a0y, a0z, a1x, a1y, a1z, a2x, a2y, a2z, uAx, uAy, uAz, dropA, planeEps, 0, -1)) return true;
    }
    return false;
  }

  const mA = [matchA0, matchA1, matchA2];
  const mB = [matchB0, matchB1, matchB2];
  const sa = mA[0] >= 0 ? 0 : mA[1] >= 0 ? 1 : 2;
  const sb = mB[0] >= 0 ? 0 : mB[1] >= 0 ? 1 : 2;
  const sa1 = (sa + 1) % 3, sa2 = (sa + 2) % 3;
  const sb1 = (sb + 1) % 3, sb2 = (sb + 2) % 3;

  if (edgeCrossesTri3(ax[sa1], ay[sa1], az[sa1], ax[sa2], ay[sa2], az[sa2], da[sa1], da[sa2], b0x, b0y, b0z, b1x, b1y, b1z, b2x, b2y, b2z, uBx, uBy, uBz, dropB, planeEps, 0, sb)) return true;
  if (edgeCrossesTri3(bx[sb1], by[sb1], bz[sb1], bx[sb2], by[sb2], bz[sb2], db[sb1], db[sb2], a0x, a0y, a0z, a1x, a1y, a1z, a2x, a2y, a2z, uAx, uAy, uAz, dropA, planeEps, 0, sa)) return true;

  const minIncT = 1e-5;
  if (edgeCrossesTri3(ax[sa], ay[sa], az[sa], ax[sa1], ay[sa1], az[sa1], da[sa], da[sa1], b0x, b0y, b0z, b1x, b1y, b1z, b2x, b2y, b2z, uBx, uBy, uBz, dropB, planeEps, minIncT, sb)) return true;
  if (edgeCrossesTri3(ax[sa], ay[sa], az[sa], ax[sa2], ay[sa2], az[sa2], da[sa], da[sa2], b0x, b0y, b0z, b1x, b1y, b1z, b2x, b2y, b2z, uBx, uBy, uBz, dropB, planeEps, minIncT, sb)) return true;
  if (edgeCrossesTri3(bx[sb], by[sb], bz[sb], bx[sb1], by[sb1], bz[sb1], db[sb], db[sb1], a0x, a0y, a0z, a1x, a1y, a1z, a2x, a2y, a2z, uAx, uAy, uAz, dropA, planeEps, minIncT, sa)) return true;
  if (edgeCrossesTri3(bx[sb], by[sb], bz[sb], bx[sb2], by[sb2], bz[sb2], db[sb], db[sb2], a0x, a0y, a0z, a1x, a1y, a1z, a2x, a2y, a2z, uAx, uAy, uAz, dropA, planeEps, minIncT, sa)) return true;
  return false;
}

/** Verify no newly embossed cap or wall face improperly intersects any other face of the stitched solid. */
function checkEmbossMeshSelfIntersection(
  brep: Brep,
  newFaceNames: ReadonlySet<string>,
  scaleMM: number,
): void {
  const newFaceIds = new Set<string>();
  for (const f of brep.faces) {
    if (f.name !== undefined && newFaceNames.has(f.name)) newFaceIds.add(f.id);
  }
  if (!newFaceIds.size) return;

  const adj = buildFaceAdjacency(brep);
  const mesh = tessellateBrep(brep);
  const nt = mesh.indices.length / 3;
  if (!nt) return;

  const triFaceIdx = new Int32Array(nt);
  const newTriIndices: number[] = [];
  for (let fi = 0; fi < mesh.faces.length; fi++) {
    const mf = mesh.faces[fi];
    const tStart = mf.indexOffset / 3;
    const tEnd = (mf.indexOffset + mf.indexCount) / 3;
    const isNew = newFaceIds.has(mf.faceId);
    for (let t = tStart; t < tEnd; t++) {
      triFaceIdx[t] = fi;
      if (isNew) newTriIndices.push(t);
    }
  }
  if (!newTriIndices.length) return;

  const bvh = triangleBvh(mesh.positions, mesh.indices);
  const P = bvh.positions, I = bvh.indices, B = bvh.box;
  const pad = Math.max(1e-7, 1e-7 * scaleMM);
  let stack = new Int32Array(256);

  for (let idx = 0; idx < newTriIndices.length; idx++) {
    const ta = newTriIndices[idx];
    const faIdx = triFaceIdx[ta];
    const faId = mesh.faces[faIdx].faceId;
    const adjA = adj.get(faId);

    const t3 = 3 * ta;
    const p0 = 3 * I[t3], p1 = 3 * I[t3 + 1], p2 = 3 * I[t3 + 2];
    const minX = Math.min(P[p0], P[p1], P[p2]) - pad;
    const minY = Math.min(P[p0 + 1], P[p1 + 1], P[p2 + 1]) - pad;
    const minZ = Math.min(P[p0 + 2], P[p1 + 2], P[p2 + 2]) - pad;
    const maxX = Math.max(P[p0], P[p1], P[p2]) + pad;
    const maxY = Math.max(P[p0 + 1], P[p1 + 1], P[p2 + 1]) + pad;
    const maxZ = Math.max(P[p0 + 2], P[p1 + 2], P[p2 + 2]) + pad;

    let top = 0;
    stack[top++] = 0;
    while (top > 0) {
      const node = stack[--top];
      const nb = 6 * node;
      if (B[nb] > maxX || B[nb + 3] < minX || B[nb + 1] > maxY || B[nb + 4] < minY || B[nb + 2] > maxZ || B[nb + 5] < minZ) {
        continue;
      }
      const left = bvh.left[node];
      if (left >= 0) {
        if (top + 2 > stack.length) {
          const grown = new Int32Array(stack.length * 2);
          grown.set(stack);
          stack = grown;
        }
        stack[top++] = left;
        stack[top++] = left + 1;
        continue;
      }
      for (let i = bvh.start[node], e = i + bvh.count[node]; i < e; i++) {
        const tb = bvh.order[i];
        if (tb === ta) continue;
        const fbIdx = triFaceIdx[tb];
        if (fbIdx === faIdx) continue;
        const fbId = mesh.faces[fbIdx].faceId;
        if (newFaceIds.has(fbId) && tb < ta) continue;
        const isAdj = adjA ? adjA.has(fbId) : false;
        if (trianglesImproperlyIntersect(P, I, ta, tb, isAdj, scaleMM)) {
          throw new SurfaceEmbossError(
            'GEOMETRY',
            'SURFACE_EMBOSS_SELF_INTERSECT',
            'emboss/deboss cap or wall surface intersects existing solid geometry.',
          );
        }
      }
    }
  }
}

/** Extract clean boundary UV curves and fit exact base + offset edge curves for a face cut. */
function projectAndFitRings(
  brep: Brep,
  rings: readonly SurfaceEmbossRing[],
  targets: readonly TargetFace[],
  projection: ProjectCurveMode,
  dir: Point | null,
  basisFrame: { readonly e1: Point; readonly e2: Point } | null,
  signedDepth: number,
  wantsOffset: boolean,
  opId: string,
  fitTol: number,
  traceTol: number,
  allBaseFaces: readonly GFace[],
  brepFaceIndexOfTarget: readonly number[],
): {
  perFaceCuts: Map<number, { seg: CurveSegment2; piece: PairedCutPiece; inward: boolean }[]>;
} {
  const gapLimit = Math.max(0.05, 50 * traceTol);
  const perFaceCuts = new Map<number, { seg: CurveSegment2; piece: PairedCutPiece; inward: boolean }[]>();
  const sampledPolylines: Point[][] = [];

  for (let ri = 0; ri < rings.length; ri++) {
    const ring = rings[ri];
    try {
      validateCurve(ring.curve);
    } catch (e) {
      throw new SurfaceEmbossError('INPUT', 'SURFACE_EMBOSS_INPUT', e instanceof Error ? e.message : String(e));
    }
    const smoothSpans = smoothSpansOf(ring.curve);
    if (!smoothSpans.length) {
      throw new SurfaceEmbossError('INPUT', 'SURFACE_EMBOSS_INPUT', 'profile ring has zero length.');
    }

    const ringPoly: Point[] = [];
    const ev = curveEvaluator(ring.curve);
    let ringPrevHit: SurfaceHit | null = null;
    let firstRingHit: SurfaceHit | null = null;
    const spanRecords: {
      tfIndex: number;
      tStart: number;
      tEnd: number;
      startPt: Point;
      endPt: Point;
      prevCos: number;
    }[] = [];

    for (let si = 0; si < smoothSpans.length; si++) {
      const sp = smoothSpans[si];
      const N = TRACE_SAMPLES;
      const ts = new Array<number>(N + 1);
      const hits = new Array<SurfaceHit | null>(N + 1);
      let prev: SurfaceHit | null = ringPrevHit;
      let anyHit = false;
      let anyMiss = false;

      for (let i = 0; i <= N; i++) {
        const t = i === N ? sp.t1 : sp.t0 + ((sp.t1 - sp.t0) * i) / N;
        ts[i] = t;
        const h = projectPointOntoFaces(targets, ev(t), projection, dir, basisFrame, prev);
        hits[i] = h;
        if (h) {
          anyHit = true;
          if (!firstRingHit) firstRingHit = h;
          if (projection === 'along-direction' && dir) {
            const c = dot(dir, h.normal);
            if (Math.abs(c) <= 1e-3) {
              throw new SurfaceEmbossError('GEOMETRY', 'SURFACE_EMBOSS_SILHOUETTE', 'projection ray becomes tangent (silhouette) to curved target face.');
            }
          }
          prev = h;
        } else {
          anyMiss = true;
          prev = null;
        }
      }

      if (!anyHit) {
        throw new SurfaceEmbossError('GEOMETRY', 'SURFACE_EMBOSS_MISS', 'profile misses all target faces.');
      }
      if (anyMiss) {
        throw new SurfaceEmbossError('GEOMETRY', 'SURFACE_EMBOSS_OFF_SURFACE', 'profile falls outside target face boundary.');
      }
      ringPrevHit = prev;

      // Split span cleanly at face transitions and check G1 continuity / horizon fold
      let runStartT = ts[0];
      let runStartHit = hits[0]!;
      let prevCos = projection === 'along-direction' && dir ? dot(dir, runStartHit.normal) : 1;

      for (let i = 0; i < N; i++) {
        const a = hits[i]!, b = hits[i + 1]!;
        if (projection === 'along-direction' && dir) {
          const curCos = dot(dir, b.normal);
          if (curCos * prevCos < 0) {
            throw new SurfaceEmbossError('GEOMETRY', 'SURFACE_EMBOSS_SILHOUETTE', 'projection flips across surface horizon/silhouette.');
          }
          prevCos = curCos;
        }

        if (a.faceIndex !== b.faceIndex) {
          let loT = ts[i], loH = a, hiT = ts[i + 1], hiH = b;
          const singleA = [targets[loH.faceIndex]] as const;
          const singleB = [targets[hiH.faceIndex]] as const;
          const gfA = allBaseFaces[brepFaceIndexOfTarget[loH.faceIndex]];
          const gfB = allBaseFaces[brepFaceIndexOfTarget[hiH.faceIndex]];
          for (let step = 0; step < BISECTION_STEPS; step++) {
            const midT = 0.5 * (loT + hiT);
            const qMid = ev(midT);
            const hA = projectPointOntoFaces(singleA, qMid, projection, dir, basisFrame, null);
            const hB = projectPointOntoFaces(singleB, qMid, projection, dir, basisFrame, null);
            let onA: boolean;
            if (hA && !hB) {
              onA = true;
            } else if (!hA && hB) {
              onA = false;
            } else if (hA && hB) {
              const sA = signed2dClearance(gfA.region, to2(gfA, hA.point)) - rayMissDist(qMid, hA.point, projection, dir);
              const sB = signed2dClearance(gfB.region, to2(gfB, hB.point)) - rayMissDist(qMid, hB.point, projection, dir);
              onA = sA >= sB;
            } else {
              const midH = projectPointOntoFaces(targets, qMid, projection, dir, basisFrame, loH);
              if (!midH) {
                throw new SurfaceEmbossError('GEOMETRY', 'SURFACE_EMBOSS_OFF_SURFACE', 'profile crosses off target faces at seam transition.');
              }
              onA = midH.faceIndex === loH.faceIndex;
            }
            if (onA && hA) { loT = midT; loH = hA; }
            else if (!onA && hB) { hiT = midT; hiH = hB; }
            else {
              const midH = projectPointOntoFaces(targets, qMid, projection, dir, basisFrame, loH);
              if (!midH) throw new SurfaceEmbossError('GEOMETRY', 'SURFACE_EMBOSS_OFF_SURFACE', 'profile crosses off target faces at seam transition.');
              if (midH.faceIndex === loH.faceIndex) { loT = midT; loH = midH; }
              else { hiT = midT; hiH = midH; }
            }
          }
          const jump = dist(loH.point, hiH.point);
          if (jump > gapLimit) {
            throw new SurfaceEmbossError('GEOMETRY', 'SURFACE_EMBOSS_OFF_SURFACE', 'profile crosses an open gap between target faces.');
          }
          const ndot = dot(loH.normal, hiH.normal);
          if (wantsOffset && ndot < CREASE_NORMAL_DOT) {
            throw new SurfaceEmbossError(
              'GEOMETRY',
              'SURFACE_EMBOSS_CREASE',
              'emboss/deboss cannot bridge a sharp crease between target faces; split into separate planar/tangent regions.',
            );
          }
          const avgPt: Point = [
            0.5 * (loH.point[0] + hiH.point[0]),
            0.5 * (loH.point[1] + hiH.point[1]),
            0.5 * (loH.point[2] + hiH.point[2]),
          ];
          const seamPt = findSeamEdgePoint(brep, targets[loH.faceIndex].face.id, targets[hiH.faceIndex].face.id, avgPt, gapLimit);
          const sharedPt = seamPt ?? avgPt;
          spanRecords.push({
            tfIndex: runStartHit.faceIndex,
            tStart: runStartT,
            tEnd: loT,
            startPt: runStartHit.point,
            endPt: sharedPt,
            prevCos,
          });
          runStartT = hiT;
          runStartHit = { ...hiH, point: sharedPt };
        }
      }
      spanRecords.push({
        tfIndex: runStartHit.faceIndex,
        tStart: runStartT,
        tEnd: ts[N],
        startPt: runStartHit.point,
        endPt: hits[N]!.point,
        prevCos,
      });
    }

    if (firstRingHit && ringPrevHit && dist(firstRingHit.point, ringPrevHit.point) > gapLimit) {
      throw new SurfaceEmbossError('GEOMETRY', 'SURFACE_EMBOSS_SELF_INTERSECT', 'projected closed profile does not close smoothly onto target surface.');
    }
    if (firstRingHit && ringPrevHit && spanRecords.length > 0) {
      const avgClosed: Point = [
        0.5 * (spanRecords[0].startPt[0] + spanRecords[spanRecords.length - 1].endPt[0]),
        0.5 * (spanRecords[0].startPt[1] + spanRecords[spanRecords.length - 1].endPt[1]),
        0.5 * (spanRecords[0].startPt[2] + spanRecords[spanRecords.length - 1].endPt[2]),
      ];
      const f0 = targets[spanRecords[0].tfIndex].face.id;
      const fLast = targets[spanRecords[spanRecords.length - 1].tfIndex].face.id;
      const closedPt = f0 !== fLast
        ? (findSeamEdgePoint(brep, f0, fLast, avgClosed, gapLimit) ?? avgClosed)
        : avgClosed;
      spanRecords[0] = { ...spanRecords[0], startPt: closedPt };
      spanRecords[spanRecords.length - 1] = { ...spanRecords[spanRecords.length - 1], endPt: closedPt };
    }

    // Collapse micro-slivers shorter than 1e-5 in curve param while preserving shared junction points
    const [rDom0, rDom1] = curveDomain(ring.curve);
    const minSpanLen = Math.max(1e-5, 1e-5 * (rDom1 - rDom0));
    const filteredSpans: typeof spanRecords = [];
    for (let k = 0; k < spanRecords.length; k++) {
      const rec = spanRecords[k];
      if (rec.tEnd - rec.tStart > minSpanLen) {
        if (filteredSpans.length && dist(filteredSpans[filteredSpans.length - 1].endPt, rec.startPt) <= gapLimit) {
          // Ensure shared seam vertex matches across filtered gaps
          const junction: Point = [
            0.5 * (filteredSpans[filteredSpans.length - 1].endPt[0] + rec.startPt[0]),
            0.5 * (filteredSpans[filteredSpans.length - 1].endPt[1] + rec.startPt[1]),
            0.5 * (filteredSpans[filteredSpans.length - 1].endPt[2] + rec.startPt[2]),
          ];
          filteredSpans[filteredSpans.length - 1] = { ...filteredSpans[filteredSpans.length - 1], endPt: junction };
          filteredSpans.push({ ...rec, startPt: junction });
        } else {
          filteredSpans.push(rec);
        }
      } else if (filteredSpans.length > 0) {
        filteredSpans[filteredSpans.length - 1] = { ...filteredSpans[filteredSpans.length - 1], endPt: rec.endPt };
      } else if (k + 1 < spanRecords.length) {
        spanRecords[k + 1] = { ...spanRecords[k + 1], startPt: rec.startPt };
      }
    }

    // Now fit exact cubic pieces on each single-face span and orient inward left side
    for (let k = 0; k < filteredSpans.length; k++) {
      const rec = filteredSpans[k];
      const tf = targets[rec.tfIndex];
      const gf = allBaseFaces[brepFaceIndexOfTarget[rec.tfIndex]];
      const isNurbs = gf.surf.kind === 'nurbs';
      const singleFace = [tf] as const;

      const tLen = rec.tEnd - rec.tStart;
      const epsT = Math.min(1e-6, 1e-3 * tLen);
      const hRawStart = projectPointOntoFaces(singleFace, ev(rec.tStart), projection, dir, basisFrame, null)
        ?? projectPointOntoFaces(singleFace, ev(rec.tStart + epsT), projection, dir, basisFrame, null);
      const hRawEnd = projectPointOntoFaces(singleFace, ev(rec.tEnd), projection, dir, basisFrame, hRawStart)
        ?? projectPointOntoFaces(singleFace, ev(rec.tEnd - epsT), projection, dir, basisFrame, hRawStart);
      const deltaStart: Point = hRawStart ? sub(rec.startPt, hRawStart.point) : [0, 0, 0];
      const deltaEnd: Point = hRawEnd ? sub(rec.endPt, hRawEnd.point) : [0, 0, 0];

      const evalAt = (t: number): { readonly p: Point; readonly pOff: Point | null; readonly uv?: XY; readonly nrm: Point } => {
        const s = Math.min(1, Math.max(0, (t - rec.tStart) / tLen));
        if (s <= 1e-12 && hRawStart) {
          const p = rec.startPt;
          return { p, pOff: wantsOffset ? add(p, scale(hRawStart.normal, signedDepth)) : null, uv: isNurbs ? [hRawStart.uv[0], hRawStart.uv[1]] : undefined, nrm: hRawStart.normal };
        }
        if (s >= 1 - 1e-12 && hRawEnd) {
          const p = rec.endPt;
          return { p, pOff: wantsOffset ? add(p, scale(hRawEnd.normal, signedDepth)) : null, uv: isNurbs ? [hRawEnd.uv[0], hRawEnd.uv[1]] : undefined, nrm: hRawEnd.normal };
        }
        const h = projectPointOntoFaces(singleFace, ev(t), projection, dir, basisFrame, hRawStart);
        let p: Point;
        let nrm: Point;
        let uvVal: readonly [number, number] | undefined;
        if (h) {
          const blend: Point = [
            deltaStart[0] * (1 - s) + deltaEnd[0] * s,
            deltaStart[1] * (1 - s) + deltaEnd[1] * s,
            deltaStart[2] * (1 - s) + deltaEnd[2] * s,
          ];
          p = add(h.point, blend);
          nrm = h.normal;
          uvVal = h.uv;
        } else if (s < 0.1 && hRawStart) {
          p = rec.startPt;
          nrm = hRawStart.normal;
          uvVal = hRawStart.uv;
        } else if (s > 0.9 && hRawEnd) {
          p = rec.endPt;
          nrm = hRawEnd.normal;
          uvVal = hRawEnd.uv;
        } else {
          throw new SurfaceEmbossError('GEOMETRY', 'SURFACE_EMBOSS_OFF_SURFACE', 'curve point leaves target face during high-precision fitting.');
        }
        const pOff = wantsOffset ? add(p, scale(nrm, signedDepth)) : null;
        return { p, pOff, uv: isNurbs && uvVal ? [uvVal[0], uvVal[1]] : undefined, nrm };
      };

      const pieces = fitPairedCubicPieces(
        (t) => evalAt(t),
        rec.tStart,
        rec.tEnd,
        fitTol,
        `${opId}_r${ri}_k${k}`,
        false,
      );

      for (let pi = 0; pi < pieces.length; pi++) {
        const piece = pieces[pi];
        const forwardCurve = piece.baseCurve;
        let baseCurve = forwardCurve;
        // Skip tiny degenerate sliver segments
        if (dist(evaluateCurve(baseCurve, 0), evaluateCurve(baseCurve, 1)) <= traceTol &&
            dist(evaluateCurve(baseCurve, 0), evaluateCurve(baseCurve, 0.5)) <= traceTol) {
          continue;
        }
        // Sample contiguous forward polyline for ring self-intersection check
        const fwdEv = curveEvaluator(forwardCurve);
        for (let s = 0; s < 12; s++) ringPoly.push(fwdEv(s / 12));
        if (k === spanRecords.length - 1 && pi === pieces.length - 1) ringPoly.push(fwdEv(1));

        // Check 3D orientation relative to sketch inwardSample so material is always on the LEFT of forward curve
        const tMid = 0.5 * (piece.tStart + piece.tEnd);
        const hMid = projectPointOntoFaces(singleFace, ev(tMid), projection, dir, basisFrame, null);
        const hIn = projectPointOntoFaces(targets, ring.inwardPointAt(tMid), projection, dir, basisFrame, hMid);
        let flipOrientation = false;
        if (hMid && hIn) {
          const p0 = evaluateCurve(baseCurve, 0.45);
          const p1 = evaluateCurve(baseCurve, 0.55);
          const tang = sub(p1, p0);
          if (len(tang) > 1e-12) {
            const leftDir = cross(hMid.normal, unit(tang));
            if (dot(sub(hIn.point, hMid.point), leftDir) < 0) flipOrientation = true;
          }
        }
        if (flipOrientation) {
          baseCurve = curveReversed(baseCurve);
        }

        const tag = `embcut:${ri}:${k}:${pi}`;
        const seg = curve2(gf, curve3(baseCurve, true), fitTol, tag);

        // Strip srcCurve when split inside curveFaceRegions later — attach clean metadata here
        const s0 = segAt2(seg, 0), s1 = segAt2(seg, 1);
        const list = perFaceCuts.get(rec.tfIndex) ?? [];
        const baseAt = curveEvaluator(baseCurve);
        const normalAt = (u: number) => {
          const pt = baseAt(u);
          if (gf.surf.kind === 'plane') return tf.face.sense === 'forward' ? gf.surf.n : scale(gf.surf.n, -1);
          if (gf.surf.kind === 'cylinder') {
            const rel = sub(pt, gf.surf.c);
            const rad = sub(rel, scale(gf.surf.a, dot(rel, gf.surf.a)));
            return scale(unit(rad), gf.surf.s);
          }
          const uv2 = to2(gf, pt);
          const nS = gf.surf;
          return safeSurfaceNormalOutward(tf, uv2[0] / nS.ku, uv2[1] / nS.kv);
        };

        list.push({
          seg,
          inward: true,
          piece: {
            faceIndex: rec.tfIndex,
            baseCurve,
            uvStart: s0,
            uvEnd: s1,
            uvFn: (u: number) => seg.kind === 'curve' ? seg.f(seg.t0 + (seg.t1 - seg.t0) * u) : segAt2(seg, u),
            baseAt,
            normalAt,
            tag,
          },
        });
        perFaceCuts.set(rec.tfIndex, list);
      }
    }
    if (ringPoly.length >= 4) sampledPolylines.push(ringPoly);
  }

  if (checkPolylineSelfIntersection(sampledPolylines, Math.max(1e-5, fitTol * 10))) {
    throw new SurfaceEmbossError('GEOMETRY', 'SURFACE_EMBOSS_SELF_INTERSECT', 'projected profile crosses or pinches itself on target surface.');
  }

  return { perFaceCuts };
}

function buildRing2DAdapter(
  ring: SurfaceEmbossRing,
  ringIndex: number,
  sketchPlane?: EmbossWrapSketchPlaneHint,
): EmbossWrapProfileRing2D {
  const id = ring.id ?? ring.curve.id ?? `profile_${ringIndex}`;
  if (ring.evaluate2D && ring.domain2D) {
    return {
      id,
      role: ring.role,
      domain: ring.domain2D,
      evaluate2D: ring.evaluate2D,
      ...(ring.inwardPointAt2D ? { inwardPointAt2D: ring.inwardPointAt2D } : {}),
    };
  }
  const ev = curveEvaluator(ring.curve);
  const dom = curveDomain(ring.curve);
  const origin: Point = sketchPlane ? [...sketchPlane.origin] : [0, 0, 0];
  const nRaw = sketchPlane ? unit(sketchPlane.normal) : ([0, 0, 1] as Point);
  let xAx: Point;
  if (sketchPlane?.xAxis && len(sketchPlane.xAxis) > 1e-9) {
    const proj = sub(sketchPlane.xAxis, scale(nRaw, dot(sketchPlane.xAxis, nRaw)));
    xAx = len(proj) > 1e-9 ? unit(proj) : orthonormalBasis(nRaw).e1;
  } else {
    xAx = Math.abs(nRaw[2]) > 0.99 ? [1, 0, 0] : orthonormalBasis(nRaw).e1;
  }
  const yAx = unit(cross(nRaw, xAx));
  const proj2 = (p: Point): XY => {
    const rel = sub(p, origin);
    return [dot(rel, xAx), dot(rel, yAx)];
  };
  return {
    id,
    role: ring.role,
    domain: dom,
    evaluate2D: (t: number) => proj2(ev(t)),
    inwardPointAt2D: (t: number) => proj2(ring.inwardPointAt(t)),
  };
}

/**
 * Isometric developable unroll wrapping (`projection: 'wrap'`) onto single planes, partial/full
 * cylinders, cones, or G1-continuous `planar <-> cylindrical <-> planar` tangent chains (#3909).
 */
function wrapAndFitRings(
  brep: Brep,
  rings: readonly SurfaceEmbossRing[],
  targets: readonly TargetFace[],
  placement: NormalizedEmbossWrapPlacement,
  sketchPlane: EmbossWrapSketchPlaneHint | undefined,
  signedDepth: number,
  wantsOffset: boolean,
  opId: string,
  fitTol: number,
  traceTol: number,
  allBaseFaces: readonly GFace[],
  brepFaceIndexOfTarget: readonly number[],
): { readonly perFaceCuts: Map<number, { readonly seg: CurveSegment2; readonly inward: boolean; readonly piece: PairedCutPiece }[]> } {
  const chartRes = buildEmbossWrapChart(brep, brepFaceIndexOfTarget, allBaseFaces, {
    tolerance: traceTol,
    sketchPlane,
  });
  if (!chartRes.ok) {
    const refusal = chartRes.code === 'EMBOSS_WRAP_UNSUPPORTED_FACE' ? 'CAPABILITY' : 'GEOMETRY';
    throw new SurfaceEmbossError(refusal, chartRes.code, chartRes.message);
  }
  const chart = chartRes.chart;
  const effectivePlacement: NormalizedEmbossWrapPlacement =
    chart.periodicS !== null && chart.periodicS > 1e-9 && Math.abs(placement.offsetX) >= chart.periodicS
      ? {
          ...placement,
          offsetX: placement.offsetX - Math.round(placement.offsetX / chart.periodicS) * chart.periodicS,
          isIdentity: false,
        }
      : placement;
  const rings2D = rings.map((r, ri) => buildRing2DAdapter(r, ri, sketchPlane));

  // Upfront exact trimmed-outer + inner-hole containment validation BEFORE any fitting/mutation
  const valid = validateWrappedProfilesInTrimmedFaces(brep, chart, rings2D, allBaseFaces, effectivePlacement, {
    tolerance: traceTol,
  });
  if (!valid.ok) {
    const f = valid.failure;
    const refusal = f.code === 'EMBOSS_WRAP_INVALID_INPUT' ? 'INPUT' : 'GEOMETRY';
    throw new SurfaceEmbossError(refusal, f.code, `${f.detail} ${f.hint}`);
  }

  const targetIdxByBrepFace = new Map<number, number>();
  brepFaceIndexOfTarget.forEach((bi, tIdx) => targetIdxByBrepFace.set(bi, tIdx));

  const perFaceCuts = new Map<number, { readonly seg: CurveSegment2; readonly inward: boolean; readonly piece: PairedCutPiece }[]>();
  const sampledPolylines: Point[][] = [];
  const gapLimit = Math.max(0.05, traceTol * 50);

  for (let ri = 0; ri < rings.length; ri++) {
    const ring = rings[ri];
    const r2 = rings2D[ri];
    const smoothSpans = smoothSpansOf(ring.curve);
    const ringPoly: Point[] = [];
    const eval2 = (t: number): XY => transformWrapPoint2D(r2.evaluate2D(t), effectivePlacement);

    const spanRecords: {
      stripIndex: number;
      tfIndex: number;
      tStart: number;
      tEnd: number;
      startPt: Point;
      endPt: Point;
    }[] = [];

    let prevStrip = -1;
    for (let si = 0; si < smoothSpans.length; si++) {
      const sp = smoothSpans[si];
      const N = TRACE_SAMPLES;
      const ts = new Array<number>(N + 1);
      const evals = new Array<ReturnType<typeof chart.evaluate>>(N + 1);
      for (let i = 0; i <= N; i++) {
        const t = i === N ? sp.t1 : sp.t0 + ((sp.t1 - sp.t0) * i) / N;
        ts[i] = t;
        const sv = eval2(t);
        const h = chart.evaluate(sv[0], sv[1], prevStrip);
        if (!h) {
          throw new SurfaceEmbossError(
            'GEOMETRY',
            'EMBOSS_WRAP_OUT_OF_BOUNDS',
            `Profile "${r2.id}" leaves the wrap chart boundary during curve tracing.`,
          );
        }
        evals[i] = h;
        prevStrip = h.stripIndex;
      }

      let runStartT = ts[0];
      let runStartEval = evals[0]!;
      for (let i = 0; i < N; i++) {
        const a = evals[i]!;
        const b = evals[i + 1]!;
        if (a.stripIndex !== b.stripIndex) {
          let loT = ts[i], loE = a;
          let hiT = ts[i + 1], hiE = b;
          for (let step = 0; step < BISECTION_STEPS; step++) {
            const midT = 0.5 * (loT + hiT);
            const svMid = eval2(midT);
            const hMid = chart.evaluate(svMid[0], svMid[1], -1);
            if (!hMid) {
              throw new SurfaceEmbossError(
                'GEOMETRY',
                'EMBOSS_WRAP_OUT_OF_BOUNDS',
                `Profile "${r2.id}" exits target chain at seam transition.`,
              );
            }
            if (hMid.stripIndex === loE.stripIndex) { loT = midT; loE = hMid; }
            else { hiT = midT; hiE = hMid; }
          }
          const avgPt: Point = [
            0.5 * (loE.point[0] + hiE.point[0]),
            0.5 * (loE.point[1] + hiE.point[1]),
            0.5 * (loE.point[2] + hiE.point[2]),
          ];
          const seamPt = findSeamEdgePoint(
            brep,
            brep.faces[loE.brepFaceIndex].id,
            brep.faces[hiE.brepFaceIndex].id,
            avgPt,
            gapLimit,
          );
          const sharedPt = seamPt ?? avgPt;
          const tfIdxA = targetIdxByBrepFace.get(runStartEval.brepFaceIndex);
          if (tfIdxA === undefined) {
            throw new SurfaceEmbossError('GEOMETRY', 'EMBOSS_WRAP_TANGENT_CHAIN_BROKEN', 'Internal strip target face lookup failed.');
          }
          spanRecords.push({
            stripIndex: runStartEval.stripIndex,
            tfIndex: tfIdxA,
            tStart: runStartT,
            tEnd: loT,
            startPt: runStartEval.point,
            endPt: sharedPt,
          });
          runStartT = hiT;
          runStartEval = { ...hiE, point: sharedPt };
        }
      }
      const tfIdxEnd = targetIdxByBrepFace.get(runStartEval.brepFaceIndex);
      if (tfIdxEnd === undefined) {
        throw new SurfaceEmbossError('GEOMETRY', 'EMBOSS_WRAP_TANGENT_CHAIN_BROKEN', 'Internal strip target face lookup failed.');
      }
      spanRecords.push({
        stripIndex: runStartEval.stripIndex,
        tfIndex: tfIdxEnd,
        tStart: runStartT,
        tEnd: ts[N],
        startPt: runStartEval.point,
        endPt: evals[N]!.point,
      });
    }

    if (spanRecords.length > 0) {
      const avgClosed: Point = [
        0.5 * (spanRecords[0].startPt[0] + spanRecords[spanRecords.length - 1].endPt[0]),
        0.5 * (spanRecords[0].startPt[1] + spanRecords[spanRecords.length - 1].endPt[1]),
        0.5 * (spanRecords[0].startPt[2] + spanRecords[spanRecords.length - 1].endPt[2]),
      ];
      const f0 = targets[spanRecords[0].tfIndex].face.id;
      const fLast = targets[spanRecords[spanRecords.length - 1].tfIndex].face.id;
      const closedPt = f0 !== fLast
        ? (findSeamEdgePoint(brep, f0, fLast, avgClosed, gapLimit) ?? avgClosed)
        : avgClosed;
      spanRecords[0] = { ...spanRecords[0], startPt: closedPt };
      spanRecords[spanRecords.length - 1] = { ...spanRecords[spanRecords.length - 1], endPt: closedPt };
    }

    const [rDom0, rDom1] = r2.domain;
    const minSpanLen = Math.max(1e-6, 1e-5 * (rDom1 - rDom0));
    const filteredSpans: typeof spanRecords = [];
    for (let k = 0; k < spanRecords.length; k++) {
      const rec = spanRecords[k];
      if (rec.tEnd - rec.tStart > minSpanLen) {
        if (filteredSpans.length && dist(filteredSpans[filteredSpans.length - 1].endPt, rec.startPt) <= gapLimit) {
          const junction: Point = [
            0.5 * (filteredSpans[filteredSpans.length - 1].endPt[0] + rec.startPt[0]),
            0.5 * (filteredSpans[filteredSpans.length - 1].endPt[1] + rec.startPt[1]),
            0.5 * (filteredSpans[filteredSpans.length - 1].endPt[2] + rec.startPt[2]),
          ];
          filteredSpans[filteredSpans.length - 1] = { ...filteredSpans[filteredSpans.length - 1], endPt: junction };
          filteredSpans.push({ ...rec, startPt: junction });
        } else {
          filteredSpans.push(rec);
        }
      } else if (filteredSpans.length > 0) {
        filteredSpans[filteredSpans.length - 1] = { ...filteredSpans[filteredSpans.length - 1], endPt: rec.endPt };
      } else if (k + 1 < spanRecords.length) {
        spanRecords[k + 1] = { ...spanRecords[k + 1], startPt: rec.startPt };
      }
    }

    for (let k = 0; k < filteredSpans.length; k++) {
      const rec = filteredSpans[k];
      const strip = chart.strips[rec.stripIndex];
      const tf = targets[rec.tfIndex];
      const gf = allBaseFaces[brepFaceIndexOfTarget[rec.tfIndex]];
      const tLen = rec.tEnd - rec.tStart;

      const spanPeriodShift = chart.periodicS !== null && chart.periodicS > 1e-9
        ? Math.round((eval2(0.5 * (rec.tStart + rec.tEnd))[0] - 0.5 * (strip.sMin + strip.sMax)) / chart.periodicS) * chart.periodicS
        : 0;

      const evalStripDirect = (t: number) => {
        const sv = eval2(t);
        return strip.to3D(sv[0] - spanPeriodShift, sv[1]);
      };

      const rawStart = evalStripDirect(rec.tStart);
      const rawEnd = evalStripDirect(rec.tEnd);
      const deltaStart = sub(rec.startPt, rawStart.point);
      const deltaEnd = sub(rec.endPt, rawEnd.point);

      const evalAt = (t: number) => {
        const u = Math.min(1, Math.max(0, (t - rec.tStart) / tLen));
        const res = evalStripDirect(t);
        const blend: Point = [
          deltaStart[0] * (1 - u) + deltaEnd[0] * u,
          deltaStart[1] * (1 - u) + deltaEnd[1] * u,
          deltaStart[2] * (1 - u) + deltaEnd[2] * u,
        ];
        const p = u <= 1e-12 ? rec.startPt : u >= 1 - 1e-12 ? rec.endPt : add(res.point, blend);
        const pOff = wantsOffset ? add(p, scale(res.normal, signedDepth)) : null;
        return { p, pOff };
      };

      const pieces = fitPairedCubicPieces(evalAt, rec.tStart, rec.tEnd, fitTol, `${opId}_wrap_r${ri}_k${k}`, false);

      for (let pi = 0; pi < pieces.length; pi++) {
        const piece = pieces[pi];
        const forwardCurve = piece.baseCurve;
        let baseCurve = forwardCurve;
        if (dist(evaluateCurve(baseCurve, 0), evaluateCurve(baseCurve, 1)) <= traceTol
          && dist(evaluateCurve(baseCurve, 0), evaluateCurve(baseCurve, 0.5)) <= traceTol) {
          continue;
        }
        const fwdEv = curveEvaluator(forwardCurve);
        for (let s = 0; s < 12; s++) ringPoly.push(fwdEv(s / 12));
        if (k === filteredSpans.length - 1 && pi === pieces.length - 1) ringPoly.push(fwdEv(1));

        // Orient cut curve so material is always on the LEFT relative to outward normal (M_in = N_out x T)
        const tMid = 0.5 * (piece.tStart + piece.tEnd);
        const midRes = evalStripDirect(tMid);
        let flipOrientation = false;
        if (r2.inwardPointAt2D) {
          const inSV = transformWrapPoint2D(r2.inwardPointAt2D(tMid), effectivePlacement);
          const inPt3 = strip.to3D(inSV[0] - spanPeriodShift, inSV[1]).point;
          const p0 = evaluateCurve(baseCurve, 0.45);
          const p1 = evaluateCurve(baseCurve, 0.55);
          const tang = sub(p1, p0);
          if (len(tang) > 1e-12) {
            const leftDir = cross(midRes.normal, unit(tang));
            if (dot(sub(inPt3, midRes.point), leftDir) < 0) flipOrientation = true;
          }
        }
        if (flipOrientation) {
          baseCurve = curveReversed(baseCurve);
        }

        const tag = `embcut:${ri}:${k}:${pi}`;
        const seg = curve2(gf, curve3(baseCurve, true), fitTol, tag);
        const s0 = segAt2(seg, 0), s1 = segAt2(seg, 1);
        const list = perFaceCuts.get(rec.tfIndex) ?? [];
        const baseAt = curveEvaluator(baseCurve);
        const normalAt = (u: number) => {
          const pt = baseAt(u);
          if (gf.surf.kind === 'plane') return tf.face.sense === 'forward' ? gf.surf.n : scale(gf.surf.n, -1);
          if (gf.surf.kind === 'cylinder') {
            const rel = sub(pt, gf.surf.c);
            const rad = sub(rel, scale(gf.surf.a, dot(rel, gf.surf.a)));
            return scale(unit(rad), gf.surf.s);
          }
          const uv2 = to2(gf, pt);
          const nS = gf.surf;
          return safeSurfaceNormalOutward(tf, uv2[0] / nS.ku, uv2[1] / nS.kv);
        };

        list.push({
          seg,
          inward: true,
          piece: {
            faceIndex: rec.tfIndex,
            baseCurve,
            uvStart: s0,
            uvEnd: s1,
            uvFn: (u: number) => seg.kind === 'curve' ? seg.f(seg.t0 + (seg.t1 - seg.t0) * u) : segAt2(seg, u),
            baseAt,
            normalAt,
            tag,
          },
        });
        perFaceCuts.set(rec.tfIndex, list);
      }
    }
    if (ringPoly.length >= 4) sampledPolylines.push(ringPoly);
  }

  if (checkPolylineSelfIntersection(sampledPolylines, Math.max(1e-5, fitTol * 10))) {
    throw new SurfaceEmbossError('GEOMETRY', 'SURFACE_EMBOSS_SELF_INTERSECT', 'wrapped profile crosses or pinches itself on target surface.');
  }

  return { perFaceCuts };
}

/** Build a ruled side wall NURBS piece W(u,v) = (1-v) cBase(u) + v cOff(u) with exact boundary curves. */
function buildRuledWallPiece(
  cBase: Curve,
  cOff: Curve,
  wallFaceName: string,
  wallSurfaceId: string,
  tol: number,
): Piece {
  // Both cBase and cOff must share identical knots/degree/pole-count over [0, 1]
  const degU = cBase.degree;
  const knotsU = [...cBase.knots];
  const cpU = cBase.controlPoints;
  const cpOff = cOff.controlPoints;
  const wallSurf: Surface = {
    kind: 'surface',
    id: `${wallSurfaceId}_s`,
    degreeU: degU,
    degreeV: 1,
    knotsU,
    knotsV: [0, 0, 1, 1],
    controlPoints: cpU.map((p, idx) => [p, cpOff[idx]]),
    weights: cpU.map((_, idx) => [cBase.weights[idx] ?? 1, cOff.weights[idx] ?? 1]),
  };
  validateSurface(wallSurf);

  const wNurbs = nurbsOf(wallSurf, 1);
  const ku = wNurbs.ku, kv = wNurbs.kv;
  const evBase = curveEvaluator(cBase);
  const cOffRev = curveReversed(cOff);
  const evOffRev = curveEvaluator(cOffRev);
  const [b0, b1] = curveDomain(cBase);
  const [or0, or1] = curveDomain(cOffRev);

  const w00: XY = [0, 0], w10: XY = [ku, 0], w11: XY = [ku, kv], w01: XY = [0, kv];
  const segBottom = {
    kind: 'curve' as const,
    f: (t: number): XY => [t * ku, 0],
    t0: 0, t1: 1,
    src: (t: number) => evBase(b0 + (b1 - b0) * t),
    srcCurve: cBase,
  } as CurveSegment2;
  const segRight: CurveSegment2 = { kind: 'line', a: w10, b: w11 };
  const segTop = {
    kind: 'curve' as const,
    f: (t: number): XY => [(1 - t) * ku, kv],
    t0: 0, t1: 1,
    src: (t: number) => evOffRev(or0 + (or1 - or0) * t),
    srcCurve: cOffRev,
  } as CurveSegment2;
  const segLeft: CurveSegment2 = { kind: 'line', a: w01, b: w00 };

  const region: CurveRegion2 = { outer: [segBottom, segRight, segTop, segLeft], holes: [] };
  const pts = [evBase(b0), evBase(b1), evOffRev(or0), evOffRev(or1)];
  const minP: P3 = [Infinity, Infinity, Infinity], maxP: P3 = [-Infinity, -Infinity, -Infinity];
  for (const p of pts) for (let d = 0; d < 3; d++) {
    if (p[d] < minP[d]) minP[d] = p[d];
    if (p[d] > maxP[d]) maxP[d] = p[d];
  }
  const pad = tol * 10;
  const gface: GFace = {
    solid: 0,
    surf: wNurbs,
    region,
    out: 1,
    min: [minP[0] - pad, minP[1] - pad, minP[2] - pad],
    max: [maxP[0] + pad, maxP[1] + pad, maxP[2] + pad],
    name: wallFaceName,
    cuts: [],
    id: wallSurfaceId,
  };
  return { face: gface, region, out: 1, key: to3(gface, [0.5 * ku, 0.5 * kv]) };
}

interface FittedEdgeSegmentSplit {
  readonly tStart: number;
  readonly tEnd: number;
  readonly offCurve: Curve;
}

/** Transform a base region on `origSurf` to its lifted offset `GFace`, rewriting cut/seam edges cleanly to exact fitted offset curves. */
function liftRegionToOffsetFace(
  region: CurveRegion2,
  origFace: GFace,
  offGFace: GFace,
  map2d: (xy: XY) => XY,
  segSplitMap: ReadonlyMap<CurveSegment2, readonly FittedEdgeSegmentSplit[]>,
  signedDepth: number,
  tf: TargetFace,
  fitTol: number,
  opId: string,
  cellPrefix: string,
): CurveRegion2 {
  const segToOffList = (seg: CurveSegment2, idx: number): CurveSegment2[] => {
    const tag = seg.tag ?? '';
    const preSplit = segSplitMap.get(seg);
    if (preSplit && preSplit.length) {
      return preSplit.map((sp) => {
        const offC = sp.offCurve;
        const evOff = curveEvaluator(offC);
        const [d0, d1] = curveDomain(offC);
        const span = d1 - d0;
        return {
          kind: 'curve',
          f: (t: number) => map2d(segAt2(seg, sp.tStart + (sp.tEnd - sp.tStart) * ((t - d0) / span))),
          t0: d0, t1: d1,
          tag,
          src: evOff,
          srcCurve: offC,
        } as CurveSegment2;
      });
    }

    if (seg.kind === 'line') {
      if (offGFace.surf.kind === 'plane' || offGFace.surf.kind === 'cylinder') {
        return [{ kind: 'line', a: map2d(seg.a), b: map2d(seg.b), ...(tag ? { tag } : {}) }];
      }
      // Collapsed 0-length NURBS pole edge stays degenerate line
      const p0 = to3({ surf: origFace.surf }, seg.a), p1 = to3({ surf: origFace.surf }, seg.b);
      if (dist(p0, p1) <= fitTol) {
        return [{ kind: 'line', a: map2d(seg.a), b: map2d(seg.b), ...(tag ? { tag } : {}) }];
      }
    }

    if (seg.kind === 'arc' && offGFace.surf.kind === 'plane') {
      return [{ ...seg, c: map2d(seg.c) }];
    }

    const fits = fitPairedCubicPieces((t) => {
      const xy = segAt2(seg, t);
      let n: Point;
      if (origFace.surf.kind === 'plane') {
        n = tf.face.sense === 'forward' ? origFace.surf.n : scale(origFace.surf.n, -1);
      } else if (origFace.surf.kind === 'cylinder') {
        const pt = to3({ surf: origFace.surf }, xy);
        const rel = sub(pt, origFace.surf.c);
        n = scale(unit(sub(rel, scale(origFace.surf.a, dot(rel, origFace.surf.a)))), origFace.surf.s);
      } else {
        const origN = origFace.surf as Extract<Surf, { kind: 'nurbs' }>;
        n = safeSurfaceNormalOutward(tf, xy[0] / origN.ku, xy[1] / origN.kv);
      }
      const p = to3({ surf: origFace.surf }, xy);
      return { p: add(p, scale(n, signedDepth)), pOff: null };
    }, 0, 1, fitTol, `${opId}_${cellPrefix}_seg_${idx}`);

    return fits.map((sp) => ({
      kind: 'curve',
      f: (t: number) => map2d(segAt2(seg, sp.tStart + (sp.tEnd - sp.tStart) * t)),
      t0: 0, t1: 1,
      tag,
      src: curveEvaluator(sp.baseCurve),
      srcCurve: sp.baseCurve,
    } as CurveSegment2));
  };

  return {
    outer: region.outer.flatMap((s, i) => segToOffList(s, i)),
    holes: region.holes.map((h, hi) => h.flatMap((s, si) => segToOffList(s, 1000 + hi * 100 + si))),
  };
}

/**
 * Conformal projection + Emboss / Deboss / Split-Face onto curved analytic and freeform B-rep faces.
 */
export function surfaceEmbossOperation(input: SurfaceEmbossInput): SurfaceEmbossResult {
  const opId = input.id ?? 'surface_emboss';
  const { brep, faces: rawFaceRefs, rings, mode, depth, projection } = input;

  if (mode !== 'emboss' && mode !== 'deboss' && mode !== 'split-face') {
    throw new SurfaceEmbossError('INPUT', 'SURFACE_EMBOSS_INPUT', 'mode must be "emboss", "deboss", or "split-face".');
  }
  if (projection !== 'along-direction' && projection !== 'closest-point' && projection !== 'wrap') {
    throw new SurfaceEmbossError('INPUT', 'SURFACE_EMBOSS_DIRECTION', 'projection must be "along-direction", "closest-point", or "wrap".');
  }
  const placementRes = validateEmbossWrapPlacement({
    offsetX: input.offsetX,
    offsetY: input.offsetY,
    rotationDeg: input.rotationDeg,
  });
  if (!placementRes.ok) {
    throw new SurfaceEmbossError('INPUT', placementRes.code, placementRes.message);
  }
  const placement = placementRes.value;
  if (projection !== 'wrap' && !placement.isIdentity) {
    throw new SurfaceEmbossError(
      'INPUT',
      'EMBOSS_WRAP_INVALID_INPUT',
      'offsetX/offsetY/rotationDeg on surfaceEmbossOperation requires projection: "wrap" (pre-transform rings in sketch space for other projection modes).',
    );
  }
  if (mode !== 'split-face' && (typeof depth !== 'number' || !Number.isFinite(depth) || depth <= 1e-4)) {
    throw new SurfaceEmbossError('INPUT', 'SURFACE_EMBOSS_INPUT', 'depth must be a positive finite distance (> 1e-4 mm).');
  }
  if (brep.bodies.some(b => b.kind !== 'solid') || brep.shells.some(s => !s.closed) || !brep.faces.length) {
    throw new SurfaceEmbossError('INPUT', 'SURFACE_EMBOSS_INPUT', 'target body must be a non-empty closed solid.');
  }
  if (brep.faces.some(isFacetFace)) {
    throw new SurfaceEmbossError('CAPABILITY', 'SURFACE_EMBOSS_UNSUPPORTED_FACE', 'faceted mesh faces are not supported.');
  }
  if (!Array.isArray(rings) || !rings.length) {
    throw new SurfaceEmbossError('INPUT', 'SURFACE_EMBOSS_INPUT', 'provide at least one closed profile ring.');
  }

  let scaleMM = 1;
  for (const v of brep.vertices) for (const x of v.point) scaleMM = Math.max(scaleMM, Math.abs(x));
  const tols = booleanTolerancesMM(scaleMM);
  const baseTol = tols.baseTol;
  const edgeFitTol = input.tolerance ? Math.min(tols.edgeFitTol, input.tolerance) : tols.edgeFitTol;
  const traceTol = Math.max(1e-4, linearToleranceMM(scaleMM) * 10);
  const allBaseFaces = facesOf(brep, 0, baseTol);

  let faceRefs: readonly string[] = rawFaceRefs ?? [];
  let tangentChainExpanded = false;
  let inferredTargetFace = false;

  if (projection === 'wrap' || input.tangentChain || faceRefs.length === 0) {
    const resolvedRes = resolveEmbossWrapFaces(
      brep,
      faceRefs.length > 0 ? faceRefs : undefined,
      {
        tangentChain: Boolean(input.tangentChain),
        sketchPlane: input.sketchPlane,
        tolerance: traceTol,
      },
      allBaseFaces,
    );
    if (!resolvedRes.ok) {
      const refusal = resolvedRes.code === 'EMBOSS_WRAP_UNSUPPORTED_FACE' ? 'CAPABILITY' : 'INPUT';
      throw new SurfaceEmbossError(refusal, resolvedRes.code, resolvedRes.message);
    }
    faceRefs = resolvedRes.resolved.faceNames;
    tangentChainExpanded = resolvedRes.resolved.tangentChainExpanded;
    inferredTargetFace = resolvedRes.resolved.inferred;
  }

  let targets: TargetFace[];
  try {
    targets = resolveTargetFaces(brep, faceRefs);
  } catch (e) {
    if (e instanceof ProjectCurveError) {
      if (e.code === 'PROJECT_CURVE_UNSUPPORTED_FACE') {
        throw new SurfaceEmbossError('CAPABILITY', 'SURFACE_EMBOSS_UNSUPPORTED_FACE', e.message);
      }
      throw new SurfaceEmbossError(e.refusal, 'SURFACE_EMBOSS_FACES', e.message);
    }
    throw e;
  }

  let dir: Point | null = null;
  let basisFrame: { readonly e1: Point; readonly e2: Point } | null = null;
  if (projection === 'along-direction') {
    if (!input.direction || input.direction.length !== 3 || input.direction.some(v => typeof v !== 'number' || !Number.isFinite(v))) {
      throw new SurfaceEmbossError('INPUT', 'SURFACE_EMBOSS_DIRECTION', 'direction must be a finite 3D vector.');
    }
    const dl = len(input.direction);
    if (!(dl > 1e-9)) {
      throw new SurfaceEmbossError('INPUT', 'SURFACE_EMBOSS_DIRECTION', 'direction vector cannot be zero length.');
    }
    dir = scale(input.direction, 1 / dl);
    basisFrame = orthonormalBasis(dir);
  }

  const wantsOffset = mode !== 'split-face';
  const sigma = mode === 'emboss' ? 1 : -1;
  const signedDepth = wantsOffset ? sigma * depth : 0;

  const targetFaceIndices = targets.map(tf => brep.faces.indexOf(tf.face));
  const targetFaceIndexSet = new Set(targetFaceIndices);
  const allSolidTargets = resolveTargetFaces(brep, brep.faces.map(f => f.id));
  const targetFaceIdSet = new Set(targets.map(t => t.face.id));
  const targetVertexIdSet = new Set<string>();
  {
    const loopMap = new Map(brep.loops.map(l => [l.id, l]));
    const coedgeMap = new Map(brep.coedges.map(c => [c.id, c]));
    const edgeMap = new Map(brep.edges.map(e => [e.id, e]));
    for (const tf of targets) {
      for (const lid of tf.face.loops) {
        const lp = loopMap.get(lid);
        if (!lp) continue;
        for (const cid of lp.coedges) {
          const ce = coedgeMap.get(cid);
          const ed = ce ? edgeMap.get(ce.edge) : undefined;
          if (ed) {
            targetVertexIdSet.add(ed.vertices[0]);
            targetVertexIdSet.add(ed.vertices[1]);
          }
        }
      }
    }
  }

  const { perFaceCuts } = projection === 'wrap'
    ? wrapAndFitRings(
        brep, rings, targets, placement, input.sketchPlane, signedDepth, wantsOffset,
        opId, edgeFitTol, traceTol, allBaseFaces, targetFaceIndices,
      )
    : projectAndFitRings(
        brep, rings, targets, projection, dir, basisFrame, signedDepth, wantsOffset,
        opId, edgeFitTol, traceTol, allBaseFaces, targetFaceIndexSet.size ? targetFaceIndices : [],
      );

  // Split every target face in its 2D parameter domain and classify interior vs exterior sub-regions
  interface ClassifiedSubRegion {
    readonly tfIdx: number;
    readonly brepIdx: number;
    readonly region: CurveRegion2;
    readonly key: P3;
    kind: 'interior' | 'exterior' | 'unknown';
  }

  const allTargetSubRegions: ClassifiedSubRegion[] = [];
  const cutEdgeByTag = new Map<string, PairedCutPiece>();

  for (let tIdx = 0; tIdx < targets.length; tIdx++) {
    const bIdx = targetFaceIndices[tIdx];
    const gf = allBaseFaces[bIdx];
    const cuts = perFaceCuts.get(tIdx);
    if (!cuts || !cuts.length) {
      const pin = regionInteriorPoint(gf.region);
      allTargetSubRegions.push({
        tfIdx: tIdx,
        brepIdx: bIdx,
        region: gf.region,
        key: pin ? to3(gf, pin) : [0, 0, 0],
        kind: 'exterior', // refined by seam flooding below if wholly surrounded
      });
      continue;
    }

    for (const c of cuts) cutEdgeByTag.set(c.piece.tag, c.piece);
    const regions = curveFaceRegions(regionRings(gf.region), cuts.map(c => c.seg), baseTol)
      .filter(r => regionInteriorPoint(r) !== null && Math.abs(regionArea(r)) > baseTol * baseTol);

    if (regions.length < 2 && targets.length === 1) {
      throw new SurfaceEmbossError('GEOMETRY', 'SURFACE_EMBOSS_SELF_INTERSECT', 'projected closed profile fails to partition target face into interior and exterior regions.');
    }

    const subRegs: ClassifiedSubRegion[] = regions.map(r => ({
      tfIdx: tIdx,
      brepIdx: bIdx,
      region: r,
      key: to3(gf, regionInteriorPoint(r)!),
      kind: 'unknown',
    }));

    // Classify each region in 3D world space using the oriented cutPiece inward normal M_in = N_out x T,
    // which is completely invariant to UV parameterization handedness or face sense.
    const stepScale = Math.max(baseTol * 50, Math.min(1e-2, 1e-3 * scaleMM));

    for (const r of subRegs) {
      for (const ring of regionRings(r.region)) {
        for (const seg of ring) {
          if (!seg.tag || !seg.tag.startsWith('embcut:')) continue;
          const mid2 = segAt2(seg, 0.5);
          const a = segAt2(seg, 0.45), b = segAt2(seg, 0.55);
          const dx = b[0] - a[0], dy = b[1] - a[1];
          const dl = Math.hypot(dx, dy);
          if (!(dl > 1e-12)) continue;
          const cutPiece = cutEdgeByTag.get(seg.tag);
          if (!cutPiece) continue;

          // Step strictly into region `r` in 2D using CCW 2D ring left-hand rule
          const left2: XY = [-dy / dl, dx / dl];
          let insidePt2: XY | null = null;
          for (const mult of [1, 0.1, 0.01]) {
            const testPt: XY = [mid2[0] + left2[0] * stepScale * mult, mid2[1] + left2[1] * stepScale * mult];
            if (locateInRegion(testPt, r.region, baseTol * 0.1) === 'in') {
              insidePt2 = testPt;
              break;
            }
          }
          if (!insidePt2) continue;

          const pSegMid3 = to3(gf, mid2);
          const insidePt3 = to3(gf, insidePt2);
          const vec3 = sub(insidePt3, pSegMid3);
          // Match parameter along cutPiece nearest pSegMid3
          let bestU = 0.5, bestD2 = point3DistSq(pSegMid3, cutPiece.baseAt(0.5));
          for (const u of [0.1, 0.25, 0.4, 0.5, 0.6, 0.75, 0.9]) {
            const d2 = point3DistSq(pSegMid3, cutPiece.baseAt(u));
            if (d2 < bestD2) { bestD2 = d2; bestU = u; }
          }
          const uLoT = Math.max(0, bestU - 0.04), uHiT = Math.min(1, bestU + 0.04);
          const tang3 = sub(cutPiece.baseAt(uHiT), cutPiece.baseAt(uLoT));
          if (!(len(tang3) > 1e-12) || !(len(vec3) > 1e-12)) continue;
          const mIn3 = cross(cutPiece.normalAt(bestU), tang3);
          const label: 'interior' | 'exterior' = dot(vec3, mIn3) >= 0 ? 'interior' : 'exterior';
          if (r.kind !== 'unknown' && r.kind !== label) {
            const tags = regionRings(r.region).flat().map(x => x.tag ?? 'edge').join(',');
            throw new SurfaceEmbossError(
              'GEOMETRY',
              'SURFACE_EMBOSS_SELF_INTERSECT',
              `profile cut edges produce inconsistent inside/outside orientation on surface (face=${targets[tIdx].name}, seg=${seg.tag}, existing=${r.kind}, new=${label}, dot=${dot(vec3, mIn3).toExponential(2)}, tags=[${tags}], cutsOnFace=${cuts.map(c => c.piece.tag).join(',')}).`,
            );
          }
          r.kind = label;
        }
      }
    }

    // Flood unknown islands on this same face using shared edge midpoints
    let changed = true;
    while (changed) {
      changed = false;
      for (const r of subRegs) {
        if (r.kind !== 'unknown') continue;
        // An uncut island inside a single face not touching a cut directly must touch outer boundary -> exterior
        // unless separated ONLY by a non-cut seam edge handled globally below.
        const pin2 = regionInteriorPoint(r.region);
        if (!pin2) continue;
        // Single-face fallback: count crossings or check other classified siblings sharing non-cut edges
        for (const other of subRegs) {
          if (other.kind === 'unknown') continue;
          const rMids = new Set(regionRings(r.region).flat().map(s => segAt2(s, 0.5).map(v => Math.round(v / (baseTol * 5))).join(',')));
          const sharesNonCut = regionRings(other.region).flat().some(s => {
            if (s.tag?.startsWith('embcut:')) return false;
            const k = segAt2(s, 0.5).map(v => Math.round(v / (baseTol * 5))).join(',');
            return rMids.has(k);
          });
          if (sharesNonCut) { r.kind = other.kind; changed = true; break; }
        }
      }
    }
    allTargetSubRegions.push(...subRegs);
  }

  // Global cross-face seam propagation for multi-face regions (e.g., whole interior patch between split neighbors)
  // using a 27-neighbor spatial welder so seam midpoints straddling quantization boundaries never miss.
  const seamSnap = Math.max(baseTol * 20, traceTol * 0.2);
  const seamMidWelder = new SpatialVertexIndex27(seamSnap);
  const subMidIds = new Map<ClassifiedSubRegion, number[]>();
  for (const sub of allTargetSubRegions) {
    const gf = allBaseFaces[sub.brepIdx];
    const ids: number[] = [];
    for (const ring of regionRings(sub.region)) {
      for (const seg of ring) {
        if (seg.tag?.startsWith('embcut:')) continue;
        ids.push(seamMidWelder.getOrInsertPoint(to3(gf, segAt2(seg, 0.5))));
      }
    }
    subMidIds.set(sub, ids);
  }
  let globalChanged = true;
  while (globalChanged) {
    globalChanged = false;
    const labeledEdges = new Map<number, 'interior' | 'exterior'>();
    for (const sub of allTargetSubRegions) {
      if (sub.kind === 'unknown') continue;
      for (const id of subMidIds.get(sub) ?? []) labeledEdges.set(id, sub.kind);
    }
    for (const sub of allTargetSubRegions) {
      if (sub.kind !== 'unknown') continue;
      for (const id of subMidIds.get(sub) ?? []) {
        const hit = labeledEdges.get(id);
        if (hit) { sub.kind = hit; globalChanged = true; break; }
      }
    }
  }
  for (const sub of allTargetSubRegions) {
    if (sub.kind === 'unknown') sub.kind = 'exterior';
  }

  const interiorSubs = allTargetSubRegions.filter(s => s.kind === 'interior');
  const exteriorSubs = allTargetSubRegions.filter(s => s.kind === 'exterior');
  if (!interiorSubs.length) {
    throw new SurfaceEmbossError('GEOMETRY', 'SURFACE_EMBOSS_MISS', 'profile encloses zero valid area on the target faces.');
  }

  // Build final Piece list + names + frozen untouched faces
  const untouchedPieces: Piece[] = [];
  const untouchedNames: string[] = [];
  const frozen = new Map<Piece, FrozenFace>();

  for (let i = 0; i < brep.faces.length; i++) {
    if (targetFaceIndexSet.has(i)) continue;
    const gf = allBaseFaces[i];
    const pin = regionInteriorPoint(gf.region);
    const p: Piece = { face: gf, region: gf.region, out: 1, key: pin ? to3(gf, pin) : [0, 0, 0] };
    untouchedPieces.push(p);
    untouchedNames.push(brep.faces[i].name ?? brep.faces[i].id);
    frozen.set(p, { face: brep.faces[i], brep });
  }

  const takenNames = new Set(untouchedNames);
  const allocUniqueName = (preferred: string): string => {
    if (!takenNames.has(preferred)) { takenNames.add(preferred); return preferred; }
    let idx = 1;
    while (takenNames.has(`${preferred}_r${idx}`)) idx++;
    const name = `${preferred}_r${idx}`;
    takenNames.add(name);
    return name;
  };

  const resultPieces: Piece[] = [...untouchedPieces];
  const resultNames: string[] = [...untouchedNames];
  const embossedFaceNames: string[] = [];
  const wallFaceNames: string[] = [];

  if (mode === 'split-face') {
    for (let i = 0; i < exteriorSubs.length; i++) {
      const sub = exteriorSubs[i];
      const gf = allBaseFaces[sub.brepIdx];
      resultPieces.push({ face: gf, region: sub.region, out: 1, key: sub.key });
      resultNames.push(allocUniqueName(brep.faces[sub.brepIdx].name ?? brep.faces[sub.brepIdx].id));
    }
    for (let i = 0; i < interiorSubs.length; i++) {
      const sub = interiorSubs[i];
      const gf = allBaseFaces[sub.brepIdx];
      resultPieces.push({ face: gf, region: sub.region, out: 1, key: sub.key });
      const nm = allocUniqueName(`${opId}.split${i}`);
      resultNames.push(nm);
      embossedFaceNames.push(nm);
    }

    const stitched = attachOperationLineage(
      stitch(resultPieces, opId, tols, true, maxInputTolerance(brep), resultNames, edgeFitTol, frozen),
      [brep], opId, 'surface-emboss',
    );
    const chk = checkBrep(stitched, { strict: true });
    if (!chk.valid) {
      throw new SurfaceEmbossError('GEOMETRY', 'SURFACE_EMBOSS_SELF_INTERSECT', chk.issues[0] ?? 'split-face B-rep check failed.');
    }
    return {
      brep: stitched,
      report: {
        mode,
        projection,
        depth: 0,
        targetFaces: targets.map(t => t.name),
        embossedFaces: embossedFaceNames,
        wallFaces: [],
        minCurvatureClearanceRatio: 1,
        ...(tangentChainExpanded ? { tangentChainExpanded: true } : {}),
        ...(inferredTargetFace ? { inferredTargetFace: true } : {}),
      },
    };
  }

  // Emboss / Deboss: curvature/clearance check, adaptive freeform cell subdivision, ruled walls, and offset cap patches
  const cellTargetTol = Math.max(baseTol * 5, 5e-7 * scaleMM);
  const refinedInteriorSubs: ClassifiedSubRegion[] = [];
  for (let i = 0; i < interiorSubs.length; i++) {
    const sub = interiorSubs[i];
    const tf = targets[sub.tfIdx];
    const gf = allBaseFaces[sub.brepIdx];
    refinedInteriorSubs.push(
      ...subdivideInteriorCell(
        { ...sub, kind: 'interior' as const },
        tf, gf, signedDepth, cellTargetTol, baseTol, opId, `c${i}`,
      ),
    );
  }

  let minCurvatureRatio = 1;
  const allOffsetEdgeCurves: Curve[] = [];
  const wallBaseCurvesByTag = new Map<string, Curve[]>();
  const interiorEdgeSnapTol = Math.max(baseTol * 20, traceTol * 0.25);
  const alignedInteriorSubs = splitInteriorTJunctions(refinedInteriorSubs, allBaseFaces, interiorEdgeSnapTol);
  const interiorKeyWelder = new SpatialVertexIndex27(interiorEdgeSnapTol);
  const key3Of = (p: Point): number => interiorKeyWelder.getOrInsertPoint(p);

  const interiorEdgeCounts = new Map<number, number>();
  for (const sub of alignedInteriorSubs) {
    const gf = allBaseFaces[sub.brepIdx];
    for (const ring of regionRings(sub.region)) {
      for (const seg of ring) {
        if (seg.tag?.startsWith('embcut:')) continue;
        const mid = to3(gf, segAt2(seg, 0.5));
        const k = key3Of(mid);
        interiorEdgeCounts.set(k, (interiorEdgeCounts.get(k) ?? 0) + 1);
      }
    }
  }

  const unorderedSeamKey = (gf: GFace, seg: CurveSegment2) => {
    const k0 = key3Of(to3(gf, segAt2(seg, 0)));
    const k1 = key3Of(to3(gf, segAt2(seg, 1)));
    const km = key3Of(to3(gf, segAt2(seg, 0.5)));
    return k0 <= k1 ? `${k0}|${k1}|${km}` : `${k1}|${k0}|${km}`;
  };
  const seamFitCache = new Map<string, { readonly startPt: Point; readonly pieces: readonly FittedEdgeSegmentSplit[] }>();

  for (let i = 0; i < alignedInteriorSubs.length; i++) {
    const item = alignedInteriorSubs[i];
    const tf = targets[item.tfIdx];
    const gf = allBaseFaces[item.brepIdx];

    const ratio = checkOffsetCurvatureAndClearance(
      tf, gf, item.region, gf.surf, signedDepth, allSolidTargets, targetFaceIdSet, brep.vertices, targetVertexIdSet, scaleMM, baseTol,
    );
    minCurvatureRatio = Math.min(minCurvatureRatio, ratio);

    const { offsetSurf, offsetAnalytic, mapUV2ToOffset2d } = buildAnalyticOrFittedOffsetSurf(
      tf, gf, signedDepth, item.region, edgeFitTol, `${opId}_offSurf_${i}`,
    );

    const segSplitMap = new Map<CurveSegment2, readonly FittedEdgeSegmentSplit[]>();
    const rings = regionRings(item.region);
    for (let rIdx = 0; rIdx < rings.length; rIdx++) {
      const ring = rings[rIdx];
      for (let sIdx = 0; sIdx < ring.length; sIdx++) {
        const seg = ring[sIdx];
        const tag = seg.tag ?? '';
        const isCut = tag.startsWith('embcut:');
        const pStart3 = to3(gf, segAt2(seg, 0));
        const pEnd3 = to3(gf, segAt2(seg, 1));
        if (dist(pStart3, pEnd3) <= baseTol && dist(pStart3, to3(gf, segAt2(seg, 0.5))) <= baseTol) {
          continue; // Collapsed NURBS pole edge has zero 3D length
        }

        const evalPairAt = (u: number) => {
          const xy = segAt2(seg, u);
          const p = to3(gf, xy);
          let nVec: Point;
          if (gf.surf.kind === 'plane') {
            nVec = tf.face.sense === 'forward' ? gf.surf.n : scale(gf.surf.n, -1);
          } else if (gf.surf.kind === 'cylinder') {
            const rel = sub(p, gf.surf.c);
            nVec = scale(unit(sub(rel, scale(gf.surf.a, dot(rel, gf.surf.a)))), gf.surf.s);
          } else {
            const ns = gf.surf as Extract<Surf, { kind: 'nurbs' }>;
            nVec = safeSurfaceNormalOutward(tf, xy[0] / ns.ku, xy[1] / ns.kv);
          }
          return { p, pOff: add(p, scale(nVec, signedDepth)) };
        };

        if (!isCut) {
          const mid = to3(gf, segAt2(seg, 0.5));
          const sharedCount = interiorEdgeCounts.get(key3Of(mid)) ?? 0;
          if (sharedCount >= 2) {
            // Shared seam between adjacent interior cap cells/faces: share identical fitted curves on both sides
            const sKey = unorderedSeamKey(gf, seg);
            const cached = seamFitCache.get(sKey);
            if (cached) {
              const reversed = dist(cached.startPt, pStart3) > dist(cached.startPt, pEnd3);
              const matched: FittedEdgeSegmentSplit[] = reversed
                ? [...cached.pieces].reverse().map(sp => ({
                    tStart: 1 - sp.tEnd,
                    tEnd: 1 - sp.tStart,
                    offCurve: curveReversed(sp.offCurve),
                  }))
                : [...cached.pieces];
              segSplitMap.set(seg, matched);
            } else {
              const seamFits = fitPairedCubicPieces((u) => {
                const pr = evalPairAt(u);
                return { p: pr.pOff!, pOff: null };
              }, 0, 1, edgeFitTol, `${opId}_sm${i}_${rIdx}_${sIdx}`);
              const mapped: FittedEdgeSegmentSplit[] = seamFits.map(f => ({
                tStart: f.tStart,
                tEnd: f.tEnd,
                offCurve: f.baseCurve,
              }));
              seamFitCache.set(sKey, { startPt: pStart3, pieces: mapped });
              segSplitMap.set(seg, mapped);
            }
            continue;
          }
        }

        const subFits = fitPairedCubicPieces(evalPairAt, 0, 1, edgeFitTol, `${opId}_w${i}_${rIdx}_${sIdx}`);
        const splitRecords: FittedEdgeSegmentSplit[] = [];
        for (let wi = 0; wi < subFits.length; wi++) {
          const wf = subFits[wi];
          const wName = allocUniqueName(`${opId}.wall${wallFaceNames.length}`);
          const wSurfId = `${opId}_wall${wallFaceNames.length}`.replace(/[^A-Za-z0-9_-]/g, '_');
          const wallPiece = buildRuledWallPiece(wf.baseCurve, wf.offCurve!, wName, wSurfId, baseTol);
          resultPieces.push(wallPiece);
          resultNames.push(wName);
          wallFaceNames.push(wName);
          if (wf.offCurve) allOffsetEdgeCurves.push(wf.offCurve);
          splitRecords.push({ tStart: wf.tStart, tEnd: wf.tEnd, offCurve: wf.offCurve! });
          if (isCut) {
            const list = wallBaseCurvesByTag.get(tag) ?? [];
            list.push(wf.baseCurve);
            wallBaseCurvesByTag.set(tag, list);
          }
        }
        segSplitMap.set(seg, splitRecords);
      }
    }

    const liftedRegion = liftRegionToOffsetFace(
      item.region, gf, { ...gf, surf: offsetSurf } as GFace,
      mapUV2ToOffset2d, segSplitMap, signedDepth, tf, edgeFitTol, opId, `cap${i}`,
    );

    const capKey2 = regionInteriorPoint(liftedRegion);
    const dummyOffFace: GFace = {
      solid: 0,
      surf: offsetSurf,
      region: liftedRegion,
      out: 1,
      min: [gf.min[0] - Math.abs(depth), gf.min[1] - Math.abs(depth), gf.min[2] - Math.abs(depth)],
      max: [gf.max[0] + Math.abs(depth), gf.max[1] + Math.abs(depth), gf.max[2] + Math.abs(depth)],
      cuts: [],
      id: `${opId}_cap${i}`,
      ...(offsetAnalytic ? { analytic: offsetAnalytic } : {}),
    };
    const capKey3 = capKey2 ? to3(dummyOffFace, capKey2) : add(item.key, scale([0, 0, 1], signedDepth));
    resultPieces.push({ face: dummyOffFace, region: liftedRegion, out: 1, key: capKey3 });
    const capName = allocUniqueName(`${opId}.${mode}${i}`);
    resultNames.push(capName);
    embossedFaceNames.push(capName);
  }

  // Push exterior regions AFTER syncing cut edges to exact matching wall base curves
  const closestParamOnSeg = (gf: GFace, seg: CurveSegment2, pt: Point): number => {
    let bestT = 0.5, bestD2 = Infinity;
    for (let k = 0; k <= 32; k++) {
      const t = k / 32;
      const d2 = point3DistSq(to3(gf, segAt2(seg, t)), pt);
      if (d2 < bestD2) { bestD2 = d2; bestT = t; }
    }
    return bestT;
  };
  for (let i = 0; i < exteriorSubs.length; i++) {
    const ext = exteriorSubs[i];
    const gf = allBaseFaces[ext.brepIdx];
    const syncSeg = (seg: CurveSegment2): CurveSegment2[] => {
      const tag = seg.tag ?? '';
      const wallCurves = tag ? wallBaseCurvesByTag.get(tag) : undefined;
      if (!wallCurves || !wallCurves.length) return [seg];
      const segS0 = to3(gf, segAt2(seg, 0)), segS1 = to3(gf, segAt2(seg, 1));
      const matched: { param: number; curve: Curve }[] = [];
      for (const wc of wallCurves) {
        const [d0, d1] = curveDomain(wc);
        const wMid = evaluateCurve(wc, 0.5 * (d0 + d1));
        const tMid = closestParamOnSeg(gf, seg, wMid);
        if (dist(wMid, to3(gf, segAt2(seg, tMid))) > Math.max(traceTol, 0.05)) continue;
        const w0 = evaluateCurve(wc, d0), w1 = evaluateCurve(wc, d1);
        const forward = dot(sub(w1, w0), sub(segS1, segS0)) >= 0;
        matched.push({ param: tMid, curve: forward ? wc : curveReversed(wc) });
      }
      if (!matched.length) return [seg];
      matched.sort((a, b) => a.param - b.param);
      return matched.map((m) => {
        const evC = curveEvaluator(m.curve);
        const [d0, d1] = curveDomain(m.curve);
        return {
          kind: 'curve',
          f: (t: number) => to2(gf, evC(t)),
          t0: d0, t1: d1,
          tag,
          src: evC,
          srcCurve: m.curve,
        } as CurveSegment2;
      });
    };
    const syncedRegion: CurveRegion2 = {
      outer: ext.region.outer.flatMap(syncSeg),
      holes: ext.region.holes.map(h => h.flatMap(syncSeg)),
    };
    resultPieces.push({ face: gf, region: syncedRegion, out: 1, key: ext.key });
    resultNames.push(allocUniqueName(brep.faces[ext.brepIdx].name ?? brep.faces[ext.brepIdx].id));
  }

  checkOffsetBoundarySelfIntersection(allOffsetEdgeCurves, Math.max(1e-5, edgeFitTol * 20));

  const outBrep = attachOperationLineage(
    stitch(resultPieces, opId, tols, true, maxInputTolerance(brep), resultNames, edgeFitTol, frozen),
    [brep], opId, 'surface-emboss',
  );
  const check = checkBrep(outBrep, { strict: true });
  if (!check.valid) {
    throw new SurfaceEmbossError(
      'GEOMETRY',
      'SURFACE_EMBOSS_SELF_INTERSECT',
      check.issues[0] ?? 'stitched emboss/deboss solid failed strict B-rep validation.',
    );
  }
  checkEmbossMeshSelfIntersection(outBrep, new Set([...embossedFaceNames, ...wallFaceNames]), scaleMM);

  return {
    brep: outBrep,
    report: {
      mode,
      projection,
      depth,
      targetFaces: targets.map(t => t.name),
      embossedFaces: embossedFaceNames,
      wallFaces: wallFaceNames,
      minCurvatureClearanceRatio: minCurvatureRatio,
      ...(tangentChainExpanded ? { tangentChainExpanded: true } : {}),
      ...(inferredTargetFace ? { inferredTargetFace: true } : {}),
    },
  };
}
