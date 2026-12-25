// Network Surface / Gordon Transfinite Interpolation Surface (layer 3 feature, #2786):
// Builds an exact NURBS sheet B-rep interpolating an intersecting grid of U-curves (>= 2)
// and V-curves (>= 2) via Gordon's Boolean sum S(u,v) = S_u(u,v) + S_v(u,v) - S_uv(u,v),
// or from parametric freeform dome/saddle/twist curve-network controls.
import { KernelError } from '../core/barocss-error.js';
import {
  curveDomain, evaluateCurve, evaluateSurface, validateCurve, validateSurface,
} from '../core/math.js';
import { add, cross, dot, len, scale, sub, unit, dist, addScaled, subScaled } from '../core/vec3.js';
import { linearToleranceMM } from '../numeric-policy.js';
import { buildBrep, checkBrep, type Brep, type BrepFaceInput } from '../brep/brep-core.js';
import { curveReversed } from '../nurbs/curves/curve-segment.js';
import {
  bsplineBasisDers, normalizeBrepEdgeNames,
  type BrepBodyInput, type BrepEdgeInput, type BrepVertexInput,
} from '../brep/freeform-surface-utils.js';
import type { Curve, Point, Surface } from '../types.js';

export type NetworkSurfaceMode = 'smooth' | 'ruled';

export interface NetworkSurfaceOptions {
  readonly id?: string;
  /** Explicit U-direction curves (at least 2, ordered or auto-ordered along V). */
  readonly uCurves?: readonly Curve[];
  /** Explicit V-direction curves (at least 2, ordered or auto-ordered along U). */
  readonly vCurves?: readonly Curve[];
  /** Maximum allowed gap between intersecting U and V curves in mm (default 1.0). */
  readonly intersectionTolerance?: number;
  /** Parametric mode footprint width along X in mm (default 80). */
  readonly width?: number;
  /** Parametric mode footprint depth along Y in mm (default 60). */
  readonly depth?: number;
  /** Parametric mode U-rail crown rise along normal in mm (default 12). */
  readonly uCrown?: number;
  /** Parametric mode V-rail crown rise along normal in mm (default 8). */
  readonly vCrown?: number;
  /** Parametric mode interior intersection peak height along normal in mm (default 16). */
  readonly centerHeight?: number;
  /** Parametric mode corner twist angle in degrees (-45..45, default 0). */
  readonly twist?: number;
  /** Parametric mode frame origin (default [0, 0, 0]). */
  readonly origin?: Point;
  /** Parametric mode frame X axis (default [1, 0, 0]). */
  readonly xAxis?: Point;
  /** Parametric mode frame normal (default [0, 0, 1]). */
  readonly normal?: Point;
  /** Blending mode: 'smooth' (bicubic Gordon) or 'ruled' (bilinear Gordon). */
  readonly mode?: NetworkSurfaceMode;
  /** Sampling density along U for tensor-product NURBS fitting (default 13, range 5..25). */
  readonly uSamples?: number;
  /** Sampling density along V for tensor-product NURBS fitting (default 13, range 5..25). */
  readonly vSamples?: number;
  /** Flip resulting sheet face normal sense. */
  readonly flip?: boolean;
  /** Geometric tolerance in mm. */
  readonly tolerance?: number;
}

export interface NetworkSurfaceReport {
  readonly uCurveCount: number;
  readonly vCurveCount: number;
  readonly degreeU: number;
  readonly degreeV: number;
  readonly mode: NetworkSurfaceMode;
  readonly maxIntersectionGap: number;
  readonly maxCurveError: number;
  readonly faceCount: number;
  readonly edgeCount: number;
  readonly parametric: boolean;
}

export interface NetworkSurfaceResult {
  readonly brep: Brep;
  readonly surface: Surface;
  readonly report: NetworkSurfaceReport;
}

export class NetworkSurfaceError extends KernelError {
  constructor(readonly refusal: 'INPUT' | 'PARAMETER' | 'REFERENCE' | 'GEOMETRY', detail: string) {
    super(`network surface: ${detail}`, { code: refusal });
    this.name = 'NetworkSurfaceError';
  }
}

const DEFAULT_ORIGIN: Point = [0, 0, 0];
const DEFAULT_X: Point = [1, 0, 0];
const DEFAULT_NORMAL: Point = [0, 0, 1];
const DEG2RAD = Math.PI / 180;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Solve A * X = B (square dense n x n, multiple RHS columns) via Gaussian elimination with partial pivoting. */
function solveDenseMultiRhs(A: readonly (readonly number[])[], B: readonly (readonly number[])[]): number[][] {
  const n = A.length;
  const cols = B[0]?.length ?? 0;
  const m = A.map(row => [...row]);
  const rhs = B.map(row => [...row]);

  for (let k = 0; k < n; k++) {
    let pivotRow = k;
    let pivotAbs = Math.abs(m[k][k]);
    for (let i = k + 1; i < n; i++) {
      const a = Math.abs(m[i][k]);
      if (a > pivotAbs) {
        pivotAbs = a;
        pivotRow = i;
      }
    }
    if (pivotAbs < 1e-13) {
      throw new NetworkSurfaceError('GEOMETRY', 'singular interpolation matrix in Gordon network solve');
    }
    if (pivotRow !== k) {
      const tmpM = m[k]; m[k] = m[pivotRow]; m[pivotRow] = tmpM;
      const tmpB = rhs[k]; rhs[k] = rhs[pivotRow]; rhs[pivotRow] = tmpB;
    }
    const piv = m[k][k];
    for (let i = k + 1; i < n; i++) {
      const f = m[i][k] / piv;
      if (f === 0) continue;
      for (let j = k + 1; j < n; j++) m[i][j] -= f * m[k][j];
      for (let c = 0; c < cols; c++) rhs[i][c] -= f * rhs[k][c];
    }
  }

  const x: number[][] = Array.from({ length: n }, () => new Array<number>(cols).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    const piv = m[i][i];
    for (let c = 0; c < cols; c++) {
      let s = rhs[i][c];
      for (let j = i + 1; j < n; j++) s -= m[i][j] * x[j][c];
      x[i][c] = s / piv;
    }
  }
  return x;
}

/** Piegl & Tiller Eq. 9.8 averaging knot vector for interpolating parameters `params` at degree `p`. */
function averagingKnots(params: readonly number[], degree: number): number[] {
  const n = params.length;
  const knots = new Array<number>(n + degree + 1);
  for (let i = 0; i <= degree; i++) knots[i] = params[0];
  for (let j = 1; j <= n - degree - 1; j++) {
    let sum = 0;
    for (let i = j; i < j + degree; i++) sum += params[i];
    knots[j + degree] = sum / degree;
  }
  for (let i = n; i < n + degree + 1; i++) knots[i] = params[n - 1];
  return knots;
}

/** Build B-spline collocation matrix N_{i,j} = N_{j,p}(params[i]). */
function collocationMatrix(params: readonly number[], knots: readonly number[], degree: number): number[][] {
  const n = params.length;
  const mat: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  for (let i = 0; i < n; i++) {
    const { span, ders } = bsplineBasisDers(knots, degree, n, params[i], 0);
    for (let k = 0; k <= degree; k++) {
      const col = span - degree + k;
      if (col >= 0 && col < n) mat[i][col] = ders[0][k];
    }
  }
  return mat;
}

/**
 * Precompute cardinal 1D B-spline blending functions L_k(t) such that L_k(nodes[i]) = delta_{i,k}.
 * Evaluating weights(t) returns an array w[0..n-1] summing to 1 with exact Kronecker-delta interpolation.
 */
function buildCardinalBlender(nodes: readonly number[], maxDegree: number): (t: number) => number[] {
  const n = nodes.length;
  const degree = Math.max(1, Math.min(maxDegree, n - 1));
  const knots = averagingKnots(nodes, degree);
  const A = collocationMatrix(nodes, knots, degree);
  // Solve A * C = I  => column k of C gives B-spline control coefficients for cardinal function L_k(t).
  const eye: number[][] = Array.from({ length: n }, (_, i) =>
    Array.from({ length: n }, (_, j) => (i === j ? 1 : 0)),
  );
  const C = solveDenseMultiRhs(A, eye);

  return (t: number): number[] => {
    const tc = clamp(t, nodes[0], nodes[n - 1]);
    const { span, ders } = bsplineBasisDers(knots, degree, n, tc, 0);
    const out = new Array<number>(n).fill(0);
    for (let j = 0; j <= degree; j++) {
      const bIdx = span - degree + j;
      const bVal = ders[0][j];
      if (bIdx < 0 || bIdx >= n || bVal === 0) continue;
      const row = C[bIdx];
      for (let k = 0; k < n; k++) out[k] += bVal * row[k];
    }
    return out;
  };
}

/** Evaluate a normalized-domain [0, 1] curve at s in [0, 1]. */
function evalNorm(curve: Curve, s: number): Point {
  const [t0, t1] = curveDomain(curve);
  return evaluateCurve(curve, t0 + clamp(s, 0, 1) * (t1 - t0));
}

/**
 * Evaluate a normalized-domain [0, 1] NURBS curve position and exact 1st derivative dC/ds
 * using rational B-spline basis derivatives (falling back to finite differences only on
 * degenerate zero-span knot configurations).
 */
function evalNormWithDeriv(curve: Curve, s: number): { point: Point; deriv: Point } {
  const sc = clamp(s, 0, 1);
  const [t0, t1] = curveDomain(curve);
  const dt = t1 - t0;
  const t = t0 + sc * dt;
  const n = curve.controlPoints.length;
  const p = curve.degree;
  const weights = curve.weights;

  if (dt > 0 && n > 0 && p >= 1) {
    const { span, ders } = bsplineBasisDers(curve.knots, p, n, t, 1);
    let ax = 0; let ay = 0; let az = 0; let wSum = 0;
    let dax = 0; let day = 0; let daz = 0; let dwSum = 0;
    for (let k = 0; k <= p; k++) {
      const idx = span - p + k;
      if (idx < 0 || idx >= n) continue;
      const w = weights?.[idx] ?? 1;
      const b0 = ders[0][k] * w;
      const b1 = ders[1][k] * w;
      const cp = curve.controlPoints[idx];
      ax += b0 * cp[0]; ay += b0 * cp[1]; az += b0 * cp[2]; wSum += b0;
      dax += b1 * cp[0]; day += b1 * cp[1]; daz += b1 * cp[2]; dwSum += b1;
    }
    if (Number.isFinite(wSum) && Math.abs(wSum) > 1e-15) {
      const px = ax / wSum;
      const py = ay / wSum;
      const pz = az / wSum;
      const dx = (dt * (dax - dwSum * px)) / wSum;
      const dy = (dt * (day - dwSum * py)) / wSum;
      const dz = (dt * (daz - dwSum * pz)) / wSum;
      if (
        Number.isFinite(px) && Number.isFinite(py) && Number.isFinite(pz)
        && Number.isFinite(dx) && Number.isFinite(dy) && Number.isFinite(dz)
      ) {
        return { point: [px, py, pz], deriv: [dx, dy, dz] };
      }
    }
  }

  // Safe finite-difference fallback for degenerate knot spans or degree-0 curves.
  const point = evalNorm(curve, sc);
  const h = 1e-6;
  const sLo = Math.max(0, sc - h);
  const sHi = Math.min(1, sc + h);
  const span = Math.max(1e-12, sHi - sLo);
  const pLo = evalNorm(curve, sLo);
  const pHi = evalNorm(curve, sHi);
  return {
    point,
    deriv: [
      (pHi[0] - pLo[0]) / span,
      (pHi[1] - pLo[1]) / span,
      (pHi[2] - pLo[2]) / span,
    ],
  };
}

const PATTERN_DIRS: readonly (readonly [number, number])[] = Object.freeze([
  [-1, 0], [1, 0], [0, -1], [0, 1],
  [-1, -1], [-1, 1], [1, -1], [1, 1],
]);

/** Refine a candidate closest-approach seed (s1, s2) using damped 2x2 Gauss-Newton + decoupled pattern polish. */
function refineClosestApproachSeed(
  c1: Curve,
  c2: Curve,
  startS1: number,
  startS2: number,
  initialStep: number,
): { s1: number; s2: number; d2: number } {
  let s1 = clamp(startS1, 0, 1);
  let s2 = clamp(startS2, 0, 1);
  const r0 = sub(evalNorm(c1, s1), evalNorm(c2, s2));
  let bestD2 = dot(r0, r0);
  if (bestD2 < 1e-24) return { s1, s2, d2: bestD2 };

  // Stage 1: Damped 2x2 Gauss-Newton (Levenberg-Marquardt) with box-constrained backtracking line search.
  let lambda = 0;
  for (let iter = 0; iter < 16; iter++) {
    if (bestD2 < 1e-24) break;
    const e1 = evalNormWithDeriv(c1, s1);
    const e2 = evalNormWithDeriv(c2, s2);
    const r = sub(e1.point, e2.point);
    const curD2 = dot(r, r);
    if (curD2 < bestD2) bestD2 = curD2;
    if (bestD2 < 1e-24) break;

    const t1 = e1.deriv;
    const t2 = e2.deriv;
    const h11 = dot(t1, t1);
    const h22 = dot(t2, t2);
    const h12 = -dot(t1, t2);
    const g1 = dot(r, t1);
    const g2 = -dot(r, t2);
    const scaleDiag = Math.max(h11, h22, 1e-18);

    // Determine active box constraints (coordinate pinned at 0 or 1 with outward negative gradient).
    const pin1 = (s1 <= 0 && g1 >= 0) || (s1 >= 1 && g1 <= 0);
    const pin2 = (s2 <= 0 && g2 >= 0) || (s2 >= 1 && g2 <= 0);
    if (pin1 && pin2) break;

    let ds1 = 0;
    let ds2 = 0;
    if (pin1) {
      const denom = h22 + lambda * scaleDiag;
      if (denom <= 1e-24) break;
      ds2 = -g2 / denom;
    } else if (pin2) {
      const denom = h11 + lambda * scaleDiag;
      if (denom <= 1e-24) break;
      ds1 = -g1 / denom;
    } else {
      const damp = lambda > 0 ? lambda * scaleDiag : 0;
      let a11 = h11 + damp;
      let a22 = h22 + damp;
      let det = a11 * a22 - h12 * h12;
      if (!Number.isFinite(det) || det <= 1e-18 * scaleDiag * scaleDiag) {
        const reg = Math.max(damp, 1e-12 * scaleDiag);
        a11 = h11 + reg;
        a22 = h22 + reg;
        det = a11 * a22 - h12 * h12;
      }
      if (!Number.isFinite(det) || det <= 1e-30) break;
      ds1 = (-a22 * g1 + h12 * g2) / det;
      ds2 = (h12 * g1 - a11 * g2) / det;
    }

    if (!Number.isFinite(ds1) || !Number.isFinite(ds2)) break;
    const stepMag = Math.hypot(ds1, ds2);
    if (stepMag < 1e-13) break;

    // Cap overly aggressive single-step jump to prevent leaping across distant curve branches.
    const maxStep = 0.5;
    if (stepMag > maxStep) {
      const k = maxStep / stepMag;
      ds1 *= k;
      ds2 *= k;
    }

    let accepted = false;
    let alpha = 1.0;
    for (let ls = 0; ls < 12; ls++) {
      const ns1 = clamp(s1 + alpha * ds1, 0, 1);
      const ns2 = clamp(s2 + alpha * ds2, 0, 1);
      if (ns1 === s1 && ns2 === s2) break;
      const nr = sub(evalNorm(c1, ns1), evalNorm(c2, ns2));
      const nd2 = dot(nr, nr);
      if (nd2 < bestD2) {
        const moved = Math.hypot(ns1 - s1, ns2 - s2);
        s1 = ns1;
        s2 = ns2;
        bestD2 = nd2;
        accepted = true;
        lambda = lambda > 0 ? Math.max(0, lambda * 0.25) : 0;
        if (moved < 1e-13) iter = 16;
        break;
      }
      alpha *= 0.5;
    }

    if (!accepted) {
      lambda = lambda === 0 ? 1e-6 : lambda * 10;
      if (lambda > 1e6) break;
    }
  }

  // Stage 2: Decoupled pattern-search polish for C0 kinked curves or non-zero-residual skew valleys.
  if (bestD2 > 1e-24) {
    let step = initialStep;
    let halvings = 0;
    let totalSteps = 0;
    const maxHalvings = 36;
    const maxSteps = 256;
    while (halvings < maxHalvings && totalSteps < maxSteps && step >= 1e-12 && bestD2 > 1e-24) {
      totalSteps++;
      let improved = false;
      for (const [d1, d2Dir] of PATTERN_DIRS) {
        const ns1 = clamp(s1 + d1 * step, 0, 1);
        const ns2 = clamp(s2 + d2Dir * step, 0, 1);
        const d = sub(evalNorm(c1, ns1), evalNorm(c2, ns2));
        const d2 = dot(d, d);
        if (d2 < bestD2) {
          bestD2 = d2;
          s1 = ns1;
          s2 = ns2;
          improved = true;
        }
      }
      if (!improved) {
        step *= 0.5;
        halvings++;
      }
    }
  }

  return { s1, s2, d2: bestD2 };
}

/** Find closest approach between two curves on normalized domains s1, s2 in [0, 1]. */
function closestApproach(c1: Curve, c2: Curve): { s1: number; s2: number; point: Point; dist: number } {
  const N = 24;
  const pts1: Point[] = new Array(N + 1);
  const pts2: Point[] = new Array(N + 1);
  for (let i = 0; i <= N; i++) {
    const s = i / N;
    pts1[i] = evalNorm(c1, s);
    pts2[i] = evalNorm(c2, s);
  }

  const dist2Grid: number[][] = Array.from({ length: N + 1 }, () => new Array<number>(N + 1));
  let globalI = 0;
  let globalJ = 0;
  let globalD2 = Infinity;
  for (let i = 0; i <= N; i++) {
    for (let j = 0; j <= N; j++) {
      const d = sub(pts1[i], pts2[j]);
      const d2 = dot(d, d);
      dist2Grid[i][j] = d2;
      if (d2 < globalD2) {
        globalD2 = d2;
        globalI = i;
        globalJ = j;
      }
    }
  }

  // Collect global grid minimum plus up to 2 distinct local minima to avoid false valleys on curved/S-shaped pairs.
  const seeds: Array<{ s1: number; s2: number; d2: number }> = [
    { s1: globalI / N, s2: globalJ / N, d2: globalD2 },
  ];
  const localMins: Array<{ s1: number; s2: number; d2: number }> = [];
  for (let i = 0; i <= N; i++) {
    for (let j = 0; j <= N; j++) {
      if (i === globalI && j === globalJ) continue;
      const cur = dist2Grid[i][j];
      let isLocalMin = true;
      for (let di = -1; di <= 1 && isLocalMin; di++) {
        const ni = i + di;
        if (ni < 0 || ni > N) continue;
        for (let dj = -1; dj <= 1; dj++) {
          const nj = j + dj;
          if ((di === 0 && dj === 0) || nj < 0 || nj > N) continue;
          if (dist2Grid[ni][nj] < cur) {
            isLocalMin = false;
            break;
          }
        }
      }
      if (isLocalMin) {
        localMins.push({ s1: i / N, s2: j / N, d2: cur });
      }
    }
  }
  localMins.sort((a, b) => a.d2 - b.d2);
  for (const cand of localMins) {
    if (seeds.length >= 3) break;
    if (seeds.every(s => Math.hypot(s.s1 - cand.s1, s.s2 - cand.s2) > 1.5 / N)) {
      seeds.push(cand);
    }
  }

  let best = refineClosestApproachSeed(c1, c2, seeds[0].s1, seeds[0].s2, 1 / N);
  for (let k = 1; k < seeds.length; k++) {
    if (best.d2 < 1e-24) break;
    const refined = refineClosestApproachSeed(c1, c2, seeds[k].s1, seeds[k].s2, 1 / N);
    if (refined.d2 < best.d2) best = refined;
  }

  const p1 = evalNorm(c1, best.s1);
  const p2 = evalNorm(c2, best.s2);
  return {
    s1: best.s1,
    s2: best.s2,
    point: scale(add(p1, p2), 0.5),
    dist: Math.sqrt(best.d2),
  };
}

/** Piecewise-linear monotone reparameterization mapping global parameters `globalParams` to curve parameters `localParams`. */
function mapGlobalToLocal(s: number, globalParams: readonly number[], localParams: readonly number[]): number {
  const k = globalParams.length;
  if (s <= globalParams[0]) return localParams[0];
  if (s >= globalParams[k - 1]) return localParams[k - 1];
  for (let i = 0; i < k - 1; i++) {
    if (s <= globalParams[i + 1]) {
      const span = globalParams[i + 1] - globalParams[i];
      const f = span > 1e-12 ? (s - globalParams[i]) / span : 0;
      return localParams[i] + f * (localParams[i + 1] - localParams[i]);
    }
  }
  return localParams[k - 1];
}

/** Fit an exact interpolating NURBS curve of degree <= 3 through an ordered list of 3D points. */
function interpolateCurveThroughPoints(id: string, pts: readonly Point[], maxDegree = 3): Curve {
  const n = pts.length;
  const degree = Math.max(1, Math.min(maxDegree, n - 1));
  const params: number[] = new Array(n);
  params[0] = 0;
  for (let i = 1; i < n; i++) {
    params[i] = params[i - 1] + Math.max(1e-6, dist(pts[i], pts[i - 1]));
  }
  const total = params[n - 1] || 1;
  for (let i = 0; i < n; i++) params[i] /= total;
  params[n - 1] = 1;

  const knots = averagingKnots(params, degree);
  const A = collocationMatrix(params, knots, degree);
  const rhs = pts.map(p => [p[0], p[1], p[2]]);
  const sol = solveDenseMultiRhs(A, rhs);
  const controlPoints: Point[] = sol.map(r => [r[0], r[1], r[2]]);
  return {
    kind: 'curve',
    id,
    degree,
    knots,
    controlPoints,
    weights: new Array<number>(n).fill(1),
  };
}

/** Build an orthonormal frame from user-specified origin, xAxis, normal. */
function resolveFrame(opts: NetworkSurfaceOptions): { origin: Point; ex: Point; ey: Point; ez: Point } {
  const origin = opts.origin ?? DEFAULT_ORIGIN;
  const ez = unit(opts.normal ?? DEFAULT_NORMAL);
  if (len(ez) < 1e-9) {
    throw new NetworkSurfaceError('PARAMETER', 'normal vector cannot be zero');
  }
  const rawX = opts.xAxis ?? DEFAULT_X;
  const projX = subScaled(rawX, ez, dot(rawX, ez));
  const ex = len(projX) > 1e-9
    ? unit(projX)
    : unit(cross(Math.abs(ez[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0], ez));
  const ey = unit(cross(ez, ex));
  return { origin, ex, ey, ez };
}

/**
 * Build a guaranteed-compatible 3x3 Gordon curve network from parametric controls
 * (width, depth, uCrown, vCrown, centerHeight, twist). All 9 curve intersections match to < 1e-12 mm.
 */
export function buildParametricGordonCurves(opts: NetworkSurfaceOptions): { uCurves: Curve[]; vCurves: Curve[] } {
  const width = opts.width ?? 80;
  const depth = opts.depth ?? 60;
  const uCrown = opts.uCrown ?? 12;
  const vCrown = opts.vCrown ?? 8;
  const centerHeight = opts.centerHeight ?? 16;
  const twistDeg = opts.twist ?? 0;

  if (!Number.isFinite(width) || width <= 0 || width > 10000) {
    throw new NetworkSurfaceError('PARAMETER', 'width must be between 0 and 10000 mm');
  }
  if (!Number.isFinite(depth) || depth <= 0 || depth > 10000) {
    throw new NetworkSurfaceError('PARAMETER', 'depth must be between 0 and 10000 mm');
  }
  if (!Number.isFinite(uCrown) || Math.abs(uCrown) > 5000) {
    throw new NetworkSurfaceError('PARAMETER', 'uCrown must be finite and within [-5000, 5000] mm');
  }
  if (!Number.isFinite(vCrown) || Math.abs(vCrown) > 5000) {
    throw new NetworkSurfaceError('PARAMETER', 'vCrown must be finite and within [-5000, 5000] mm');
  }
  if (!Number.isFinite(centerHeight) || Math.abs(centerHeight) > 5000) {
    throw new NetworkSurfaceError('PARAMETER', 'centerHeight must be finite and within [-5000, 5000] mm');
  }
  if (!Number.isFinite(twistDeg) || Math.abs(twistDeg) > 45) {
    throw new NetworkSurfaceError('PARAMETER', 'twist must be between -45 and 45 degrees');
  }

  const { origin, ex, ey, ez } = resolveFrame(opts);
  const twistRise = 2 * width * Math.tan(twistDeg * DEG2RAD);
  const id = opts.id ?? 'net';

  const toWorld = (u: number, v: number, z: number): Point => {
    const x = (u - 0.5) * width;
    const y = (v - 0.5) * depth;
    return add(origin, add(scale(ex, x), addScaled(scale(ey, y), ez, z)));
  };

  // Exact symmetric height field on the 3x3 curve network ensuring exact compatibility at all 9 intersections:
  // - Boundary rails v=0,1: arch by uCrown + corner twist
  // - Boundary rails u=0,1: arch by vCrown + corner twist
  // - Interior rib v=0.5: rises smoothly from vCrown at u=0,1 to centerHeight at u=0.5
  // - Interior rib u=0.5: rises smoothly from uCrown at v=0,1 to centerHeight at v=0.5
  const zAtU = (u: number, v: number): number => {
    const twistZ = (u - 0.5) * (v - 0.5) * twistRise;
    const uArch = 4 * u * (1 - u);
    if (Math.abs(v - 0.5) < 1e-9) {
      return vCrown + uArch * (centerHeight - vCrown);
    }
    return uArch * uCrown + twistZ;
  };
  const zAtV = (u: number, v: number): number => {
    const twistZ = (u - 0.5) * (v - 0.5) * twistRise;
    const vArch = 4 * v * (1 - v);
    if (Math.abs(u - 0.5) < 1e-9) {
      return uCrown + vArch * (centerHeight - uCrown);
    }
    return vArch * vCrown + twistZ;
  };

  const sampleParams = [0, 0.25, 0.5, 0.75, 1];
  const uCurves: Curve[] = [0, 0.5, 1].map((v, i) =>
    interpolateCurveThroughPoints(
      `${id}_u${i}`,
      sampleParams.map(u => toWorld(u, v, zAtU(u, v))),
      3,
    ),
  );
  const vCurves: Curve[] = [0, 0.5, 1].map((u, j) =>
    interpolateCurveThroughPoints(
      `${id}_v${j}`,
      sampleParams.map(v => toWorld(u, v, zAtV(u, v))),
      3,
    ),
  );
  return { uCurves, vCurves };
}

/** Build a merged sorted sample grid on [0, 1] that strictly locks all exact curve-intersection stations first. */
function buildSampleGrid(stations: readonly number[], targetCount: number): number[] {
  const STATION_DEDUP_EPS = 1e-12;
  const AUX_CLEARANCE = 1e-4;

  // 1. Lock endpoints [0, 1] and every exact intersection station first (deduplicating only true numerical duplicates).
  const rawLocked: number[] = [0, 1];
  for (const s of stations) {
    if (Number.isFinite(s)) rawLocked.push(clamp(s, 0, 1));
  }
  rawLocked.sort((a, b) => a - b);
  const locked: number[] = [0];
  for (let i = 1; i < rawLocked.length; i++) {
    const val = rawLocked[i];
    if (val - locked[locked.length - 1] > STATION_DEDUP_EPS) {
      locked.push(val);
    }
  }
  if (locked[locked.length - 1] < 1 - STATION_DEDUP_EPS) {
    locked.push(1);
  } else {
    locked[locked.length - 1] = 1;
  }

  // 2. Insert auxiliary uniform samples only when strictly > 1e-4 away from every locked station.
  const merged: number[] = [...locked];
  const uniformCount = Math.max(2, targetCount);
  for (let i = 1; i < uniformCount - 1; i++) {
    const u = i / (uniformCount - 1);
    let tooClose = false;
    for (let j = 0; j < locked.length; j++) {
      if (Math.abs(u - locked[j]) <= AUX_CLEARANCE) {
        tooClose = true;
        break;
      }
    }
    if (!tooClose) merged.push(u);
  }
  merged.sort((a, b) => a - b);
  return merged;
}

/** Fit an exact interpolating tensor-product B-spline surface to grid `P[iu][iv]` at parameters `uParams`, `vParams`. */
function interpolateTensorSurface(
  id: string,
  grid: readonly (readonly Point[])[],
  uParams: readonly number[],
  vParams: readonly number[],
  maxDegree: number,
): Surface {
  const nu = uParams.length;
  const nv = vParams.length;
  const degU = Math.max(1, Math.min(maxDegree, nu - 1));
  const degV = Math.max(1, Math.min(maxDegree, nv - 1));
  const knotsU = averagingKnots(uParams, degU);
  const knotsV = averagingKnots(vParams, degV);

  const Au = collocationMatrix(uParams, knotsU, degU);
  const Av = collocationMatrix(vParams, knotsV, degV);

  // Pass 1: solve along U for every V column.
  const mid: Point[][] = Array.from({ length: nu }, () => new Array<Point>(nv));
  const rhsU: number[][] = Array.from({ length: nu }, (_, iu) => {
    const row = new Array<number>(nv * 3);
    for (let iv = 0; iv < nv; iv++) {
      row[iv * 3] = grid[iu][iv][0];
      row[iv * 3 + 1] = grid[iu][iv][1];
      row[iv * 3 + 2] = grid[iu][iv][2];
    }
    return row;
  });
  const solU = solveDenseMultiRhs(Au, rhsU);
  for (let iu = 0; iu < nu; iu++) {
    for (let iv = 0; iv < nv; iv++) {
      mid[iu][iv] = [solU[iu][iv * 3], solU[iu][iv * 3 + 1], solU[iu][iv * 3 + 2]];
    }
  }

  // Pass 2: solve along V for every U row.
  const rhsV: number[][] = Array.from({ length: nv }, (_, iv) => {
    const row = new Array<number>(nu * 3);
    for (let iu = 0; iu < nu; iu++) {
      row[iu * 3] = mid[iu][iv][0];
      row[iu * 3 + 1] = mid[iu][iv][1];
      row[iu * 3 + 2] = mid[iu][iv][2];
    }
    return row;
  });
  const solV = solveDenseMultiRhs(Av, rhsV);

  const controlPoints: Point[][] = Array.from({ length: nu }, (_, iu) =>
    Array.from({ length: nv }, (_, iv) => [
      solV[iv][iu * 3],
      solV[iv][iu * 3 + 1],
      solV[iv][iu * 3 + 2],
    ]),
  );
  const weights: number[][] = Array.from({ length: nu }, () => new Array<number>(nv).fill(1));

  const surface: Surface = {
    kind: 'surface',
    id,
    degreeU: degU,
    degreeV: degV,
    knotsU,
    knotsV,
    controlPoints,
    weights,
  };
  validateSurface(surface);
  return surface;
}

/** Build an iso-parameter boundary NURBS curve directly from surface control points. */
function boundaryCurveFromSurface(
  id: string,
  degree: number,
  knots: readonly number[],
  poles: readonly Point[],
): Curve {
  const c: Curve = {
    kind: 'curve',
    id,
    degree,
    knots: [...knots],
    controlPoints: poles.map(p => [p[0], p[1], p[2]]),
    weights: new Array<number>(poles.length).fill(1),
  };
  validateCurve(c);
  return c;
}

/**
 * Build a strict open NURBS sheet B-rep using Gordon transfinite interpolation
 * S(u, v) = S_u(u, v) + S_v(u, v) - S_uv(u, v).
 */
export function networkSurfaceSheet(opts: NetworkSurfaceOptions): NetworkSurfaceResult {
  const id = opts.id ?? 'network_surface';
  const mode: NetworkSurfaceMode = opts.mode ?? 'smooth';
  if (mode !== 'smooth' && mode !== 'ruled') {
    throw new NetworkSurfaceError('PARAMETER', 'mode must be "smooth" or "ruled"');
  }
  const tol = opts.tolerance ?? linearToleranceMM(Math.max(opts.width ?? 100, opts.depth ?? 100, 100));
  const maxGapAllowed = opts.intersectionTolerance ?? 1.0;
  if (!Number.isFinite(maxGapAllowed) || maxGapAllowed < 0) {
    throw new NetworkSurfaceError('PARAMETER', 'intersectionTolerance must be a non-negative finite number');
  }

  const parametric = !(opts.uCurves?.length || opts.vCurves?.length);
  let rawU: Curve[];
  let rawV: Curve[];

  if (parametric) {
    const built = buildParametricGordonCurves(opts);
    rawU = built.uCurves;
    rawV = built.vCurves;
  } else {
    if (!opts.uCurves || opts.uCurves.length < 2) {
      throw new NetworkSurfaceError('INPUT', 'network surface requires at least 2 U-curves');
    }
    if (!opts.vCurves || opts.vCurves.length < 2) {
      throw new NetworkSurfaceError('INPUT', 'network surface requires at least 2 V-curves');
    }
    rawU = opts.uCurves.map(c => { validateCurve(c); return c; });
    rawV = opts.vCurves.map(c => { validateCurve(c); return c; });
  }

  const M = rawU.length;
  const N = rawV.length;

  // Step 1: Pairwise closest-approach matrix on raw curves.
  const rawInter = Array.from({ length: M }, (_, i) =>
    Array.from({ length: N }, (_, j) => closestApproach(rawU[i], rawV[j])),
  );

  // Step 2: Order V-curves along U[0], and U-curves along V[vOrder[0]].
  const vOrder = Array.from({ length: N }, (_, j) => j)
    .sort((a, b) => rawInter[0][a].s1 - rawInter[0][b].s1);
  const v0Idx = vOrder[0];
  const uOrder = Array.from({ length: M }, (_, i) => i)
    .sort((a, b) => rawInter[a][v0Idx].s2 - rawInter[b][v0Idx].s2);

  // Orient every U-curve to advance from vOrder[0] to vOrder[N-1], and every V-curve from uOrder[0] to uOrder[M-1].
  const uCurves: Curve[] = uOrder.map(ui => {
    const sStart = rawInter[ui][vOrder[0]].s1;
    const sEnd = rawInter[ui][vOrder[N - 1]].s1;
    return sStart > sEnd ? curveReversed(rawU[ui]) : rawU[ui];
  });
  const vCurves: Curve[] = vOrder.map(vj => {
    const sStart = rawInter[uOrder[0]][vj].s2;
    const sEnd = rawInter[uOrder[M - 1]][vj].s2;
    return sStart > sEnd ? curveReversed(rawV[vj]) : rawV[vj];
  });

  // Re-evaluate intersection parameters on oriented, ordered curves.
  const inter = Array.from({ length: M }, (_, i) =>
    Array.from({ length: N }, (_, j) => closestApproach(uCurves[i], vCurves[j])),
  );

  let maxIntersectionGap = 0;
  for (let i = 0; i < M; i++) {
    for (let j = 0; j < N; j++) {
      if (inter[i][j].dist > maxIntersectionGap) maxIntersectionGap = inter[i][j].dist;
    }
  }
  if (maxIntersectionGap > maxGapAllowed) {
    throw new NetworkSurfaceError(
      'GEOMETRY',
      `U/V curves do not intersect within tolerance (max gap ${maxIntersectionGap.toFixed(3)} mm > ${maxGapAllowed.toFixed(3)} mm)`,
    );
  }

  // Verify strict monotonicity of intersections along each curve to guard against tangled grids.
  for (let i = 0; i < M; i++) {
    for (let j = 0; j < N - 1; j++) {
      if (inter[i][j + 1].s1 <= inter[i][j].s1 + 1e-5) {
        throw new NetworkSurfaceError('GEOMETRY', `U-curve ${i} has non-monotonic or coincident V-intersections`);
      }
    }
  }
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < M - 1; i++) {
      if (inter[i + 1][j].s2 <= inter[i][j].s2 + 1e-5) {
        throw new NetworkSurfaceError('GEOMETRY', `V-curve ${j} has non-monotonic or coincident U-intersections`);
      }
    }
  }

  // Step 3: Compute global normalized station parameters uBar[0..N-1], vBar[0..M-1].
  const rawUBar = Array.from({ length: N }, (_, j) => {
    let s = 0;
    for (let i = 0; i < M; i++) s += inter[i][j].s1;
    return s / M;
  });
  const rawVBar = Array.from({ length: M }, (_, i) => {
    let s = 0;
    for (let j = 0; j < N; j++) s += inter[i][j].s2;
    return s / N;
  });
  const uSpan = Math.max(1e-9, rawUBar[N - 1] - rawUBar[0]);
  const vSpan = Math.max(1e-9, rawVBar[M - 1] - rawVBar[0]);
  const uBar = rawUBar.map((val, j) => (j === 0 ? 0 : j === N - 1 ? 1 : (val - rawUBar[0]) / uSpan));
  const vBar = rawVBar.map((val, i) => (i === 0 ? 0 : i === M - 1 ? 1 : (val - rawVBar[0]) / vSpan));

  const uLocal = Array.from({ length: M }, (_, i) => Array.from({ length: N }, (_, j) => inter[i][j].s1));
  const vLocal = Array.from({ length: N }, (_, j) => Array.from({ length: M }, (_, i) => inter[i][j].s2));
  const P: Point[][] = Array.from({ length: M }, (_, i) => Array.from({ length: N }, (_, j) => inter[i][j].point));

  // Step 4: Build exact cardinal Gordon blending functions.
  const blendDegree = mode === 'ruled' ? 1 : 3;
  const blendV = buildCardinalBlender(vBar, blendDegree);
  const blendU = buildCardinalBlender(uBar, blendDegree);

  const evalReparamU = (i: number, u: number): Point =>
    evalNorm(uCurves[i], mapGlobalToLocal(u, uBar, uLocal[i]));
  const evalReparamV = (j: number, v: number): Point =>
    evalNorm(vCurves[j], mapGlobalToLocal(v, vBar, vLocal[j]));

  const evalGordon = (u: number, v: number): Point => {
    const lv = blendV(v);
    const lu = blendU(u);
    let sx = 0; let sy = 0; let sz = 0;
    // + S_u(u, v)
    for (let i = 0; i < M; i++) {
      const w = lv[i];
      if (w === 0) continue;
      const p = evalReparamU(i, u);
      sx += w * p[0]; sy += w * p[1]; sz += w * p[2];
    }
    // + S_v(u, v)
    for (let j = 0; j < N; j++) {
      const w = lu[j];
      if (w === 0) continue;
      const p = evalReparamV(j, v);
      sx += w * p[0]; sy += w * p[1]; sz += w * p[2];
    }
    // - S_uv(u, v)
    for (let i = 0; i < M; i++) {
      const wi = lv[i];
      if (wi === 0) continue;
      for (let j = 0; j < N; j++) {
        const w = wi * lu[j];
        if (w === 0) continue;
        const p = P[i][j];
        sx -= w * p[0]; sy -= w * p[1]; sz -= w * p[2];
      }
    }
    return [sx, sy, sz];
  };

  // Step 5: Sample Gordon surface on a station-preserving grid & fit exact interpolating NURBS surface.
  const uTarget = clamp(Math.round(opts.uSamples ?? 13), 5, 25);
  const vTarget = clamp(Math.round(opts.vSamples ?? 13), 5, 25);
  const uParams = buildSampleGrid(uBar, uTarget);
  const vParams = buildSampleGrid(vBar, vTarget);
  const grid: Point[][] = uParams.map(u => vParams.map(v => evalGordon(u, v)));

  const surfDegree = mode === 'ruled' ? 1 : 3;
  const surface = interpolateTensorSurface(`${id}_surf`, grid, uParams, vParams, surfDegree);

  // Measure curve interpolation accuracy across all input U and V curves.
  let maxCurveError = 0;
  for (let i = 0; i < M; i++) {
    const v = vBar[i];
    for (let k = 0; k <= 16; k++) {
      const u = k / 16;
      const err = dist(evaluateSurface(surface, u, v), evalReparamU(i, u));
      if (err > maxCurveError) maxCurveError = err;
    }
  }
  for (let j = 0; j < N; j++) {
    const u = uBar[j];
    for (let k = 0; k <= 16; k++) {
      const v = k / 16;
      const err = dist(evaluateSurface(surface, u, v), evalReparamV(j, v));
      if (err > maxCurveError) maxCurveError = err;
    }
  }

  // Step 6: Extract exact boundary iso-curves and assemble a strict open sheet B-rep.
  const nu = surface.controlPoints.length;
  const nv = surface.controlPoints[0].length;
  const polesV0: Point[] = surface.controlPoints.map(row => row[0]);
  const polesV1: Point[] = surface.controlPoints.map(row => row[nv - 1]);
  const polesU0: Point[] = surface.controlPoints[0];
  const polesU1: Point[] = surface.controlPoints[nu - 1];

  const cV0 = boundaryCurveFromSurface(`${id}_ev0`, surface.degreeU, surface.knotsU, polesV0);
  const cV1 = boundaryCurveFromSurface(`${id}_ev1`, surface.degreeU, surface.knotsU, polesV1);
  const cU0 = boundaryCurveFromSurface(`${id}_eu0`, surface.degreeV, surface.knotsV, polesU0);
  const cU1 = boundaryCurveFromSurface(`${id}_eu1`, surface.degreeV, surface.knotsV, polesU1);

  const p00 = surface.controlPoints[0][0];
  const p10 = surface.controlPoints[nu - 1][0];
  const p11 = surface.controlPoints[nu - 1][nv - 1];
  const p01 = surface.controlPoints[0][nv - 1];

  const vertices: BrepVertexInput[] = [
    { id: `${id}_v00`, point: [p00[0], p00[1], p00[2]], tolerance: tol },
    { id: `${id}_v10`, point: [p10[0], p10[1], p10[2]], tolerance: tol },
    { id: `${id}_v11`, point: [p11[0], p11[1], p11[2]], tolerance: tol },
    { id: `${id}_v01`, point: [p01[0], p01[1], p01[2]], tolerance: tol },
  ];

  const edges: BrepEdgeInput[] = [
    { id: `${id}_ev0`, curve: cV0, vertices: [`${id}_v00`, `${id}_v10`], tolerance: tol },
    { id: `${id}_eu1`, curve: cU1, vertices: [`${id}_v10`, `${id}_v11`], tolerance: tol },
    { id: `${id}_ev1`, curve: cV1, vertices: [`${id}_v01`, `${id}_v11`], tolerance: tol },
    { id: `${id}_eu0`, curve: cU0, vertices: [`${id}_v00`, `${id}_v01`], tolerance: tol },
  ];

  const flipped = opts.flip === true;
  const face: BrepFaceInput = {
    id: `${id}_f0`,
    name: `${id}.network`,
    surface,
    sense: flipped ? 'reversed' : 'forward',
    loops: [{
      kind: 'outer',
      uses: flipped
        ? [
          { edge: `${id}_eu0`, sense: 'forward' },
          { edge: `${id}_ev1`, sense: 'forward' },
          { edge: `${id}_eu1`, sense: 'reversed' },
          { edge: `${id}_ev0`, sense: 'reversed' },
        ]
        : [
          { edge: `${id}_ev0`, sense: 'forward' },
          { edge: `${id}_eu1`, sense: 'forward' },
          { edge: `${id}_ev1`, sense: 'reversed' },
          { edge: `${id}_eu0`, sense: 'reversed' },
        ],
    }],
  };

  const body: BrepBodyInput = {
    id: `${id}_sheet`,
    kind: 'sheet',
    shells: [{ id: `${id}_shell`, closed: false, faces: [face] }],
  };

  const brep = buildBrep({
    source: { family: 'network-surface', id },
    vertices,
    edges,
    bodies: [body],
    tolerance: tol,
  });
  normalizeBrepEdgeNames(brep);
  const check = checkBrep(brep, { strict: true });
  if (!check.valid) {
    throw new NetworkSurfaceError(
      'GEOMETRY',
      `network surface produced invalid B-rep (${check.issues.slice(0, 3).join('; ')})`,
    );
  }

  return {
    brep,
    surface,
    report: {
      uCurveCount: M,
      vCurveCount: N,
      degreeU: surface.degreeU,
      degreeV: surface.degreeV,
      mode,
      maxIntersectionGap: Number(maxIntersectionGap.toFixed(6)),
      maxCurveError: Number(maxCurveError.toFixed(6)),
      faceCount: brep.faces.length,
      edgeCount: brep.edges.length,
      parametric,
    },
  };
}
