// Class-A Freeform Surface Construction:
// 1. Gordon Transfinite Interpolation Surface (exact Boolean sum S_U + S_V - T_UV over an M x N curve grid)
// 2. G0 / G1 / G2 Hermite/Quintic Blend Surface (controllable bulge, exact boundary tangent & curvature continuity)
import type { Curve, Point, Surface } from '@barocss/cad';
import { curveDomain, curveEvaluator, surfaceDomain, surfaceEvaluator } from '@barocss/cad';
import { basis } from '@barocss/cad/plugin';
import { add, cross, dot, len, scale, sub } from '@barocss/cad/plugin';
import type { SurfaceBoundaryEdge } from '@barocss/cad';

export type BlendContinuity = 'G0' | 'G1' | 'G2';

export interface GordonSurfaceOptions {
  readonly surfaceId?: string;
  /** Optional explicit u-parameters of each V-curve (defaults to uniform/chord-length detection). */
  readonly uParams?: readonly number[];
  /** Optional explicit v-parameters of each U-curve (defaults to uniform/chord-length detection). */
  readonly vParams?: readonly number[];
  /** Maximum allowed 3D gap at curve-network intersections (mm, default 0.5). */
  readonly compatibilityTolMM?: number;
  /** Collocation samples along U (default auto >= 3 * N). */
  readonly samplesU?: number;
  /** Collocation samples along V (default auto >= 3 * M). */
  readonly samplesV?: number;
}

export interface GordonSurfaceResult {
  readonly surface: Surface;
  readonly uParams: readonly number[];
  readonly vParams: readonly number[];
  readonly intersectionGrid: readonly (readonly Point[])[];
  readonly maxIntersectionGapMM: number;
  readonly maxUCurveErrorMM: number;
  readonly maxVCurveErrorMM: number;
}

export interface BlendSurfaceOptions {
  readonly surfaceId?: string;
  readonly continuityA?: BlendContinuity;
  readonly continuityB?: BlendContinuity;
  /** Tangent-length bulge scale factor at boundary A (default 1.0). */
  readonly bulgeA?: number;
  /** Tangent-length bulge scale factor at boundary B (default 1.0). */
  readonly bulgeB?: number;
  /** Reverse edge A traversal direction if needed to avoid a twisted blend. */
  readonly flipA?: boolean;
  /** Reverse edge B traversal direction if needed to avoid a twisted blend. */
  readonly flipB?: boolean;
  /** Number of interpolation stations along the shared edge direction (default 13). */
  readonly samplesAlongEdge?: number;
}

export interface BlendSurfaceResult {
  readonly surface: Surface;
  readonly continuityA: BlendContinuity;
  readonly continuityB: BlendContinuity;
  readonly degreeU: number;
  readonly degreeV: number;
  readonly maxGapAMM: number;
  readonly maxGapBMM: number;
  readonly maxAngleADeg: number;
  readonly maxAngleBDeg: number;
  readonly maxKappaJumpA: number;
  readonly maxKappaJumpB: number;
}

// =====================================================================================================================
// SHARED B-SPLINE LINEAR SOLVER & INTERPOLATION HELPERS
// =====================================================================================================================

/** Solve dense linear system A * X = B (multiple RHS columns) via Gaussian elimination with partial pivoting. */
function solveDenseMultiRhs(A: readonly (readonly number[])[], B: readonly (readonly number[])[]): number[][] {
  const n = A.length;
  const cols = B[0]?.length ?? 0;
  const M: number[][] = A.map((row) => [...row]);
  const R: number[][] = B.map((row) => [...row]);

  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    let pivotAbs = Math.abs(M[col][col]);
    for (let r = col + 1; r < n; r++) {
      const v = Math.abs(M[r][col]);
      if (v > pivotAbs) {
        pivotAbs = v;
        pivotRow = r;
      }
    }
    if (pivotAbs < 1e-14) {
      throw new Error(`singular B-spline interpolation matrix at column ${col}`);
    }
    if (pivotRow !== col) {
      [M[col], M[pivotRow]] = [M[pivotRow], M[col]];
      [R[col], R[pivotRow]] = [R[pivotRow], R[col]];
    }
    const diag = M[col][col];
    for (let j = col; j < n; j++) M[col][j] /= diag;
    for (let c = 0; c < cols; c++) R[col][c] /= diag;

    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = M[r][col];
      if (Math.abs(f) < 1e-16) continue;
      for (let j = col; j < n; j++) M[r][j] -= f * M[col][j];
      for (let c = 0; c < cols; c++) R[r][c] -= f * R[col][c];
    }
  }
  return R;
}

/** Build clamped averaging knot vector (Piegl & Tiller eq. 9.8) for parameters in [0, 1]. */
function clampedAveragingKnots(params: readonly number[], degree: number): number[] {
  const n = params.length;
  const p = Math.min(degree, n - 1);
  const knots: number[] = [];
  for (let i = 0; i <= p; i++) knots.push(0);
  for (let j = 1; j <= n - p - 1; j++) {
    let sum = 0;
    for (let i = j; i <= j + p - 1; i++) sum += params[i];
    knots.push(sum / p);
  }
  for (let i = 0; i <= p; i++) knots.push(1);
  return knots;
}

/** Build collocation matrix N_{j,p}(params[i]) of size n x n. */
function buildCollocationMatrix(params: readonly number[], knots: number[], degree: number): number[][] {
  const n = params.length;
  const mat: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  for (let i = 0; i < n; i++) {
    const t = Math.max(0, Math.min(1, params[i]));
    const { start, values } = basis(knots, degree, n, t);
    for (let k = 0; k < values.length; k++) {
      const col = start + k;
      if (col >= 0 && col < n) mat[i][col] = values[k];
    }
  }
  return mat;
}

/** Evaluate a scalar B-spline function given control coefficients on clamped knots. */
function evalScalarBspline(coeffs: readonly number[], knots: number[], degree: number, t: number): number {
  const n = coeffs.length;
  const tc = Math.max(0, Math.min(1, t));
  const { start, values } = basis(knots, degree, n, tc);
  let sum = 0;
  for (let k = 0; k < values.length; k++) {
    const idx = start + k;
    if (idx >= 0 && idx < n) sum += values[k] * coeffs[idx];
  }
  return sum;
}

/** Build cardinal B-spline blending functions phi_j(t) satisfying phi_j(params[k]) = delta_{jk}. */
function buildCardinalBlenders(params: readonly number[]): {
  readonly degree: number;
  readonly knots: number[];
  readonly evalWeights: (t: number) => number[];
} {
  const m = params.length;
  const degree = Math.min(3, m - 1);
  const knots = clampedAveragingKnots(params, degree);
  const A = buildCollocationMatrix(params, knots, degree);
  const I = Array.from({ length: m }, (_, i) => Array.from({ length: m }, (__, j) => (i === j ? 1 : 0)));
  // Columns of invA are the control-point vectors for each cardinal basis function
  const invA = solveDenseMultiRhs(A, I);
  const cols: number[][] = Array.from({ length: m }, (_, j) => invA.map((row) => row[j]));

  return {
    degree,
    knots,
    evalWeights: (t: number) => cols.map((c) => evalScalarBspline(c, knots, degree, t)),
  };
}

/** Build sorted collocation grid strictly containing `mustInclude` and subdividing each span smoothly. */
function buildAugmentedGrid(mustInclude: readonly number[], targetCount: number): number[] {
  const sorted = [...mustInclude].sort((a, b) => a - b);
  const out = new Set<number>(sorted);
  const spans = Math.max(1, sorted.length - 1);
  const perSpan = Math.max(2, Math.ceil((targetCount - 1) / spans));
  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i];
    const b = sorted[i + 1];
    for (let s = 1; s < perSpan; s++) {
      out.add(a + ((b - a) * s) / perSpan);
    }
  }
  return [...out].sort((a, b) => a - b);
}

/** Global 3D B-spline curve interpolation through points at given normalized parameters in [0, 1]. */
function interpolatePointsToControlPoints(
  points: readonly Point[],
  params: readonly number[],
  degree: number,
): { readonly knots: number[]; readonly degree: number; readonly controlPoints: Point[] } {
  const p = Math.min(degree, points.length - 1);
  const knots = clampedAveragingKnots(params, p);
  const A = buildCollocationMatrix(params, p === 0 ? [0, 1] : knots, p);
  const rhs = points.map((pt) => [pt[0], pt[1], pt[2]]);
  const sol = solveDenseMultiRhs(A, rhs);
  return {
    knots,
    degree: p,
    controlPoints: sol.map((r) => [r[0], r[1], r[2]] as Point),
  };
}

// =====================================================================================================================
// 1. GORDON TRANSFINITE INTERPOLATION SURFACE
// =====================================================================================================================

function evalNormalizedCurve(curve: Curve, uNorm: number): Point {
  const [t0, t1] = curveDomain(curve);
  const t = t0 + (t1 - t0) * Math.max(0, Math.min(1, uNorm));
  return curveEvaluator(curve)(t);
}

/**
 * Strictly monotone Fritsch-Carlson C1 piecewise cubic Hermite parameter remap [0, 1] -> [0, 1]
 * satisfying map(xs[k]) === ys[k] (reduces to exact identity map(t) === t when ys[k] === xs[k]).
 */
function buildMonotoneParameterMap(xsIn: readonly number[], ysIn: readonly number[]): (t: number) => number {
  const xs: number[] = [];
  const ys: number[] = [];
  if (xsIn[0] > 1e-6 && ysIn[0] > 1e-6) {
    xs.push(0);
    ys.push(0);
  }
  for (let i = 0; i < xsIn.length; i++) {
    xs.push(xsIn[i]);
    ys.push(ysIn[i]);
  }
  const last = xsIn.length - 1;
  if (xsIn[last] < 1 - 1e-6 && ysIn[last] < 1 - 1e-6) {
    xs.push(1);
    ys.push(1);
  }

  const k = xs.length;
  if (k < 2) return (t) => Math.max(0, Math.min(1, t));

  const delta = new Array<number>(k - 1);
  for (let i = 0; i < k - 1; i++) {
    delta[i] = (ys[i + 1] - ys[i]) / Math.max(1e-12, xs[i + 1] - xs[i]);
  }

  const m = new Array<number>(k);
  m[0] = delta[0];
  m[k - 1] = delta[k - 2];
  for (let i = 1; i < k - 1; i++) {
    m[i] = delta[i - 1] * delta[i] <= 0 ? 0 : 0.5 * (delta[i - 1] + delta[i]);
  }

  for (let i = 0; i < k - 1; i++) {
    if (Math.abs(delta[i]) < 1e-15) {
      m[i] = 0;
      m[i + 1] = 0;
    } else {
      const a = m[i] / delta[i];
      const b = m[i + 1] / delta[i];
      const hyp = Math.hypot(a, b);
      if (hyp > 3) {
        const tau = 3 / hyp;
        m[i] = tau * a * delta[i];
        m[i + 1] = tau * b * delta[i];
      }
    }
  }

  return (tRaw: number): number => {
    const t = Math.max(0, Math.min(1, tRaw));
    if (t <= xs[0]) {
      if (xs[0] <= 1e-12) return ys[0];
      return Math.max(0, ys[0] * (t / xs[0]));
    }
    if (t >= xs[k - 1]) {
      if (xs[k - 1] >= 1 - 1e-12) return ys[k - 1];
      return Math.min(1, ys[k - 1] + (1 - ys[k - 1]) * ((t - xs[k - 1]) / (1 - xs[k - 1])));
    }
    let lo = 0;
    let hi = k - 2;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (xs[mid] <= t) lo = mid;
      else hi = mid - 1;
    }
    const h = xs[lo + 1] - xs[lo];
    if (h <= 1e-15) return ys[lo];
    const s = (t - xs[lo]) / h;
    const s2 = s * s;
    const s3 = s2 * s;
    const val =
      (2 * s3 - 3 * s2 + 1) * ys[lo] +
      (s3 - 2 * s2 + s) * h * m[lo] +
      (-2 * s3 + 3 * s2) * ys[lo + 1] +
      (s3 - s2) * h * m[lo + 1];
    return Math.max(0, Math.min(1, val));
  };
}

/** Find closest parameter pair (uNorm, vNorm) in [0,1]^2 between two curves via coarse grid + Gauss-Newton refinement. */
function findCurveIntersectionNormalized(cU: Curve, cV: Curve): { readonly u: number; readonly v: number; readonly gapMM: number } {
  const evalU = curveEvaluator(cU);
  const evalV = curveEvaluator(cV);
  const [u0, u1] = curveDomain(cU);
  const [v0, v1] = curveDomain(cV);
  const atU = (t: number): Point => evalU(u0 + (u1 - u0) * Math.max(0, Math.min(1, t)));
  const atV = (t: number): Point => evalV(v0 + (v1 - v0) * Math.max(0, Math.min(1, t)));

  let bestU = 0;
  let bestV = 0;
  let bestD2 = Number.POSITIVE_INFINITY;
  const grid = 24;
  for (let i = 0; i <= grid; i++) {
    const u = i / grid;
    const pu = atU(u);
    for (let j = 0; j <= grid; j++) {
      const v = j / grid;
      const pv = atV(v);
      const d = sub(pu, pv);
      const d2 = dot(d, d);
      if (d2 < bestD2) {
        bestD2 = d2;
        bestU = u;
        bestV = v;
      }
    }
  }

  // Gauss-Newton refinement
  let u = bestU;
  let v = bestV;
  const h = 1e-5;
  for (let iter = 0; iter < 14; iter++) {
    const pu = atU(u);
    const pv = atV(v);
    const r = sub(pu, pv);
    if (len(r) < 1e-10) break;
    const du = scale(sub(atU(Math.min(1, u + h)), atU(Math.max(0, u - h))), 1 / (Math.min(1, u + h) - Math.max(0, u - h)));
    const dv = scale(sub(atV(Math.min(1, v + h)), atV(Math.max(0, v - h))), 1 / (Math.min(1, v + h) - Math.max(0, v - h)));
    // Minimize ||pu - pv||^2 wrt (u, v): J = [du, -dv]
    const a11 = dot(du, du) + 1e-12;
    const a12 = -dot(du, dv);
    const a22 = dot(dv, dv) + 1e-12;
    const b1 = -dot(du, r);
    const b2 = dot(dv, r);
    const det = a11 * a22 - a12 * a12;
    if (Math.abs(det) < 1e-20) break;
    const stepU = (a22 * b1 - a12 * b2) / det;
    const stepV = (-a12 * b1 + a11 * b2) / det;
    const nu = Math.max(0, Math.min(1, u + stepU));
    const nv = Math.max(0, Math.min(1, v + stepV));
    if (len(sub(atU(nu), atV(nv))) < len(r)) {
      u = nu;
      v = nv;
    } else {
      u = Math.max(0, Math.min(1, u + 0.5 * stepU));
      v = Math.max(0, Math.min(1, v + 0.5 * stepV));
    }
    if (Math.abs(stepU) + Math.abs(stepV) < 1e-9) break;
  }

  return { u, v, gapMM: len(sub(atU(u), atV(v))) };
}

/**
 * Construct a Class-A Gordon Transfinite Interpolation Surface passing through an M x N
 * intersecting grid of U-curves and V-curves via the exact Boolean sum
 * S(u,v) = S_U(u,v) + S_V(u,v) - T_UV(u,v), including monotone curve reparameterization
 * for slanted / non-isoparametric curve networks.
 */
export function buildGordonSurface(
  uCurves: readonly Curve[],
  vCurves: readonly Curve[],
  options: GordonSurfaceOptions = {},
): GordonSurfaceResult {
  const M = uCurves.length;
  const N = vCurves.length;
  if (M < 2 || N < 2) {
    throw new Error(`buildGordonSurface requires at least 2 U-curves and 2 V-curves (got ${M} x ${N})`);
  }
  const compatTol = options.compatibilityTolMM ?? 0.5;

  // 1. Determine normalized intersection parameters uParams[0..N-1], vParams[0..M-1], and per-curve hit matrices
  let uParams: number[];
  let vParams: number[];
  let maxIntersectionGapMM = 0;
  const intersectionGrid: Point[][] = Array.from({ length: N }, () => new Array<Point>(M));
  const hitU: number[][] = Array.from({ length: N }, () => new Array<number>(M));
  const hitV: number[][] = Array.from({ length: N }, () => new Array<number>(M));

  if (options.uParams && options.vParams) {
    if (options.uParams.length !== N || options.vParams.length !== M) {
      throw new Error('uParams length must match vCurves.length and vParams length must match uCurves.length');
    }
    uParams = [...options.uParams];
    vParams = [...options.vParams];
    for (let i = 0; i < N; i++) {
      for (let j = 0; j < M; j++) {
        hitU[i][j] = uParams[i];
        hitV[i][j] = vParams[j];
        const pu = evalNormalizedCurve(uCurves[j], uParams[i]);
        const pv = evalNormalizedCurve(vCurves[i], vParams[j]);
        const gap = len(sub(pu, pv));
        if (gap > maxIntersectionGapMM) maxIntersectionGapMM = gap;
        intersectionGrid[i][j] = scale(add(pu, pv), 0.5);
      }
    }
  } else {
    const uAccum = new Array<number>(N).fill(0);
    const vAccum = new Array<number>(M).fill(0);
    for (let i = 0; i < N; i++) {
      for (let j = 0; j < M; j++) {
        const hit = findCurveIntersectionNormalized(uCurves[j], vCurves[i]);
        hitU[i][j] = hit.u;
        hitV[i][j] = hit.v;
        uAccum[i] += hit.u / M;
        vAccum[j] += hit.v / N;
        if (hit.gapMM > maxIntersectionGapMM) maxIntersectionGapMM = hit.gapMM;
        const pu = evalNormalizedCurve(uCurves[j], hit.u);
        const pv = evalNormalizedCurve(vCurves[i], hit.v);
        intersectionGrid[i][j] = scale(add(pu, pv), 0.5);
      }
    }
    // Pin exact endpoints 0 and 1 if close
    uParams = uAccum.map((val, idx) => (idx === 0 && val < 1e-3 ? 0 : idx === N - 1 && val > 1 - 1e-3 ? 1 : val));
    vParams = vAccum.map((val, idx) => (idx === 0 && val < 1e-3 ? 0 : idx === M - 1 && val > 1 - 1e-3 ? 1 : val));
  }

  for (let i = 1; i < N; i++) {
    if (!(uParams[i] > uParams[i - 1] + 1e-6)) {
      throw new Error(`V-curves must intersect U-curves in strictly increasing u order (got uParams=${uParams.join(',')})`);
    }
    for (let j = 0; j < M; j++) {
      if (!(hitU[i][j] > hitU[i - 1][j] + 1e-6)) {
        throw new Error(
          `V-curves must intersect U-curve[${j}] in strictly increasing parameter order (got ${hitU[i - 1][j].toFixed(4)} >= ${hitU[i][j].toFixed(4)})`,
        );
      }
    }
  }
  for (let j = 1; j < M; j++) {
    if (!(vParams[j] > vParams[j - 1] + 1e-6)) {
      throw new Error(`U-curves must intersect V-curves in strictly increasing v order (got vParams=${vParams.join(',')})`);
    }
    for (let i = 0; i < N; i++) {
      if (!(hitV[i][j] > hitV[i][j - 1] + 1e-6)) {
        throw new Error(
          `U-curves must intersect V-curve[${i}] in strictly increasing parameter order (got ${hitV[i][j - 1].toFixed(4)} >= ${hitV[i][j].toFixed(4)})`,
        );
      }
    }
  }
  if (maxIntersectionGapMM > compatTol) {
    throw new Error(
      `curve network intersection gap ${maxIntersectionGapMM.toFixed(4)} mm exceeds compatibility tolerance ${compatTol} mm`,
    );
  }

  // Detect parameter skew on slanted non-isoparametric networks to size collocation density accurately
  let maxParamSkew = 0;
  for (let i = 0; i < N; i++) {
    for (let j = 0; j < M; j++) {
      maxParamSkew = Math.max(maxParamSkew, Math.abs(hitU[i][j] - uParams[i]), Math.abs(hitV[i][j] - vParams[j]));
    }
  }

  // Build monotone C1 curve-parameter remaps alpha_j(u) and beta_i(v) so C_j^U(alpha_j(u_i)) == Q_{i,j} == C_i^V(beta_i(v_j))
  const uCurveParamMaps = Array.from({ length: M }, (_, j) =>
    buildMonotoneParameterMap(
      uParams,
      Array.from({ length: N }, (__, i) => hitU[i][j]),
    ),
  );
  const vCurveParamMaps = Array.from({ length: N }, (_, i) =>
    buildMonotoneParameterMap(
      vParams,
      Array.from({ length: M }, (__, j) => hitV[i][j]),
    ),
  );

  // 2. Build cardinal B-spline blending functions psi_i(u) and phi_j(v)
  const psi = buildCardinalBlenders(uParams);
  const phi = buildCardinalBlenders(vParams);

  // 3. Evaluate exact Gordon Boolean sum G(u_a, v_b) on augmented collocation grid
  const defaultDensity = maxParamSkew > 1e-4 ? 10 : 4;
  const uGrid = buildAugmentedGrid(uParams, Math.max(options.samplesU ?? N * defaultDensity, N + 2));
  const vGrid = buildAugmentedGrid(vParams, Math.max(options.samplesV ?? M * defaultDensity, M + 2));
  const Ku = uGrid.length;
  const Kv = vGrid.length;

  const uCurveSamples: Point[][] = uCurves.map((c, j) => uGrid.map((u) => evalNormalizedCurve(c, uCurveParamMaps[j](u))));
  const vCurveSamples: Point[][] = vCurves.map((c, i) => vGrid.map((v) => evalNormalizedCurve(c, vCurveParamMaps[i](v))));
  const psiAtU: number[][] = uGrid.map((u) => psi.evalWeights(u));
  const phiAtV: number[][] = vGrid.map((v) => phi.evalWeights(v));

  const gridPts: Point[][] = Array.from({ length: Ku }, (_, a) => {
    const wU = psiAtU[a];
    return Array.from({ length: Kv }, (__, b) => {
      const wV = phiAtV[b];
      // S_U(u_a, v_b) = sum_j phi_j(v_b) * C_j^U(alpha_j(u_a))
      let sx = 0;
      let sy = 0;
      let sz = 0;
      for (let j = 0; j < M; j++) {
        const w = wV[j];
        const pt = uCurveSamples[j][a];
        sx += w * pt[0];
        sy += w * pt[1];
        sz += w * pt[2];
      }
      // + S_V(u_a, v_b) = sum_i psi_i(u_a) * C_i^V(beta_i(v_b))
      for (let i = 0; i < N; i++) {
        const w = wU[i];
        const pt = vCurveSamples[i][b];
        sx += w * pt[0];
        sy += w * pt[1];
        sz += w * pt[2];
      }
      // - T_UV(u_a, v_b) = sum_{i,j} psi_i(u_a) * phi_j(v_b) * Q_{i,j}
      for (let i = 0; i < N; i++) {
        const wi = wU[i];
        for (let j = 0; j < M; j++) {
          const wij = wi * wV[j];
          const q = intersectionGrid[i][j];
          sx -= wij * q[0];
          sy -= wij * q[1];
          sz -= wij * q[2];
        }
      }
      return [sx, sy, sz] as Point;
    });
  });

  // 4. Separable tensor-product cubic B-spline interpolation B_u * P * B_v^T = gridPts
  const degU = Math.min(3, Ku - 1);
  const degV = Math.min(3, Kv - 1);
  const knotsU = clampedAveragingKnots(uGrid, degU);
  const knotsV = clampedAveragingKnots(vGrid, degV);
  const matU = buildCollocationMatrix(uGrid, knotsU, degU);
  const matV = buildCollocationMatrix(vGrid, knotsV, degV);

  // Solve along U for each V column (3*Kv RHS columns)
  const rhsU: number[][] = Array.from({ length: Ku }, (_, a) => {
    const row: number[] = [];
    for (let b = 0; b < Kv; b++) {
      row.push(gridPts[a][b][0], gridPts[a][b][1], gridPts[a][b][2]);
    }
    return row;
  });
  const midU = solveDenseMultiRhs(matU, rhsU);

  // Solve along V for each U control-point row (3*Ku RHS columns)
  const rhsV: number[][] = Array.from({ length: Kv }, (_, b) => {
    const row: number[] = [];
    for (let a = 0; a < Ku; a++) {
      row.push(midU[a][b * 3], midU[a][b * 3 + 1], midU[a][b * 3 + 2]);
    }
    return row;
  });
  const solV = solveDenseMultiRhs(matV, rhsV);

  const controlPoints: Point[][] = Array.from({ length: Ku }, (_, a) =>
    Array.from({ length: Kv }, (__, b) => [solV[b][a * 3], solV[b][a * 3 + 1], solV[b][a * 3 + 2]] as Point),
  );
  const weights: number[][] = Array.from({ length: Ku }, () => new Array<number>(Kv).fill(1));

  const surface: Surface = {
    kind: 'surface',
    id: options.surfaceId ?? 'gordon_surface',
    degreeU: degU,
    degreeV: degV,
    knotsU,
    knotsV,
    controlPoints,
    weights,
  };

  // 5. Measure exact curve interpolation fidelity across all U and V curves
  const evalS = surfaceEvaluator(surface);
  let maxUCurveErrorMM = 0;
  let maxVCurveErrorMM = 0;
  const checkN = 25;
  for (let j = 0; j < M; j++) {
    const vj = vParams[j];
    for (let k = 0; k < checkN; k++) {
      const u = k / (checkN - 1);
      const err = len(sub(evalS(u, vj), evalNormalizedCurve(uCurves[j], uCurveParamMaps[j](u))));
      if (err > maxUCurveErrorMM) maxUCurveErrorMM = err;
    }
  }
  for (let i = 0; i < N; i++) {
    const ui = uParams[i];
    for (let k = 0; k < checkN; k++) {
      const v = k / (checkN - 1);
      const err = len(sub(evalS(ui, v), evalNormalizedCurve(vCurves[i], vCurveParamMaps[i](v))));
      if (err > maxVCurveErrorMM) maxVCurveErrorMM = err;
    }
  }

  return {
    surface,
    uParams,
    vParams,
    intersectionGrid,
    maxIntersectionGapMM,
    maxUCurveErrorMM,
    maxVCurveErrorMM,
  };
}

// =====================================================================================================================
// 2. G0 / G1 / G2 HERMITE / QUINTIC BLEND SURFACE
// =====================================================================================================================

interface BoundaryJet {
  readonly p: Point;
  /** Cross-boundary 1st derivative pointing OUTWARD from the surface into the blend gap. */
  readonly d1Out: Point;
  /** Cross-boundary 2nd derivative in the outward direction (exact d^2S/dw^2). */
  readonly d2Out: Point;
  /** Along-edge tangent dS/ds (for normal computation). */
  readonly tangentAlong: Point;
  /** Unit surface normal oriented consistently with (tangentAlong x d1Out). */
  readonly normal: Point;
  /** Normal curvature of the cross-boundary curve kappa_n = (d2Out . normal) / ||d1Out||^2. */
  readonly kappaCross: number;
}

/** Sample position, outward cross-boundary 1st & 2nd derivatives, and normal curvature along a surface boundary edge. */
function sampleBoundaryJet(
  surface: Surface,
  edge: SurfaceBoundaryEdge,
  sNorm: number,
  flip: boolean,
): BoundaryJet {
  const dom = surfaceDomain(surface);
  const evalS = surfaceEvaluator(surface);
  const s = flip ? 1 - sNorm : sNorm;
  const uSpan = dom.u[1] - dom.u[0];
  const vSpan = dom.v[1] - dom.v[0];
  const hs = 1e-4;
  const hw = 1e-4;

  // Map (s in [0,1], w >= 0 inward into host surface) -> (u, v)
  const evalHost = (sVal: number, wInward: number): Point => {
    const sc = Math.max(0, Math.min(1, sVal));
    const wc = Math.max(0, Math.min(1, wInward));
    switch (edge) {
      case 'v0':
        return evalS(dom.u[0] + uSpan * sc, dom.v[0] + vSpan * wc);
      case 'v1':
        return evalS(dom.u[0] + uSpan * sc, dom.v[1] - vSpan * wc);
      case 'u0':
        return evalS(dom.u[0] + uSpan * wc, dom.v[0] + vSpan * sc);
      case 'u1':
        return evalS(dom.u[1] - uSpan * wc, dom.v[0] + vSpan * sc);
    }
  };

  const p0 = evalHost(s, 0);
  const p1 = evalHost(s, hw);
  const p2 = evalHost(s, 2 * hw);
  // Inward derivatives wrt wInward >= 0:
  // d1In = (-3*p0 + 4*p1 - p2) / (2*hw)
  // d2In = (p0 - 2*p1 + p2) / (hw^2)
  const d1In = scale(sub(add(scale(p1, 4), scale(p0, -3)), p2), 1 / (2 * hw));
  const d2In = scale(add(sub(p2, scale(p1, 2)), p0), 1 / (hw * hw));
  // Outward parameter wOut = -wInward: d1Out = -d1In, d2Out = +d2In
  const d1Out = scale(d1In, -1);
  const d2Out = d2In;

  // Along-edge tangent wrt sNorm
  const sP = Math.min(1, s + hs);
  const sM = Math.max(0, s - hs);
  const rawAlong = scale(sub(evalHost(sP, 0), evalHost(sM, 0)), 1 / Math.max(1e-12, sP - sM));
  const tangentAlong = flip ? scale(rawAlong, -1) : rawAlong;

  const rawN = cross(tangentAlong, d1Out);
  const nLen = len(rawN);
  const normal: Point = nLen > 1e-14 ? scale(rawN, 1 / nLen) : [0, 0, 1];
  const speed2 = dot(d1Out, d1Out);
  const kappaCross = speed2 > 1e-18 ? dot(d2Out, normal) / speed2 : 0;

  return { p: p0, d1Out, d2Out, tangentAlong, normal, kappaCross };
}

function angleDegBetweenNormals(n1: Point, n2: Point): number {
  const c = Math.max(-1, Math.min(1, Math.abs(dot(n1, n2))));
  return (Math.acos(c) * 180) / Math.PI;
}

/**
 * Construct a Class-A Hermite/Quintic Blend surface bridging `edgeA` of `surfaceA`
 * to `edgeB` of `surfaceB` with selectable G0 / G1 / G2 continuity at each boundary
 * and controllable tangent bulge weights.
 */
export function buildBlendSurface(
  surfaceA: Surface,
  edgeA: SurfaceBoundaryEdge,
  surfaceB: Surface,
  edgeB: SurfaceBoundaryEdge,
  options: BlendSurfaceOptions = {},
): BlendSurfaceResult {
  const continuityA: BlendContinuity = options.continuityA ?? 'G2';
  const continuityB: BlendContinuity = options.continuityB ?? 'G2';
  const bulgeA = options.bulgeA ?? 1.0;
  const bulgeB = options.bulgeB ?? 1.0;
  const flipA = options.flipA ?? false;
  const flipB = options.flipB ?? false;
  if (!(bulgeA > 0) || !(bulgeB > 0)) {
    throw new Error('bulgeA and bulgeB must be positive');
  }

  const K = Math.max(5, Math.floor(options.samplesAlongEdge ?? 13));
  const sParams = Array.from({ length: K }, (_, i) => i / (K - 1));

  // Choose cross-blend degree V: 5 for any G2, 3 for G1, 1 for G0
  const maxOrder = Math.max(
    continuityA === 'G2' ? 2 : continuityA === 'G1' ? 1 : 0,
    continuityB === 'G2' ? 2 : continuityB === 'G1' ? 1 : 0,
  );
  const degreeV = maxOrder === 2 ? 5 : maxOrder === 1 ? 3 : 1;
  const numV = degreeV + 1;

  // Build cross-section Bezier control points Q[i][j] for each station i in 0..K-1 and cross-row j in 0..degreeV
  const crossRows: Point[][] = Array.from({ length: numV }, () => new Array<Point>(K));
  const jetsA: BoundaryJet[] = [];
  const jetsB: BoundaryJet[] = [];

  for (let i = 0; i < K; i++) {
    const jetA = sampleBoundaryJet(surfaceA, edgeA, sParams[i], flipA);
    const jetB = sampleBoundaryJet(surfaceB, edgeB, sParams[i], flipB);
    jetsA.push(jetA);
    jetsB.push(jetB);

    const p0 = jetA.p;
    const pEnd = jetB.p;
    const chord = Math.max(1e-6, len(sub(pEnd, p0)));

    // Reparameterization speed lambda > 0: scales host derivative so |c'(0)| = bulge * chord
    // (preserving exact tangent direction and exact normal curvature kappa_n under w = lambda * v!)
    const speedA = len(jetA.d1Out);
    const speedB = len(jetB.d1Out);
    const lambdaA = speedA > 1e-12 ? (bulgeA * chord) / speedA : 0;
    const lambdaB = speedB > 1e-12 ? (bulgeB * chord) / speedB : 0;

    // At v = 0: c'(0) = lambdaA * d1OutA, c''(0) = lambdaA^2 * d2OutA
    const c1A = scale(jetA.d1Out, lambdaA);
    const c2A = scale(jetA.d2Out, lambdaA * lambdaA);

    // At v = 1: moving along increasing v approaches edgeB from outside -> inward into surfaceB.
    // Since jetB.d1Out points OUTWARD from surfaceB (into the blend gap), the blend's arrival velocity is:
    // c'(1) = -lambdaB * jetB.d1Out, and c''(1) = +lambdaB^2 * jetB.d2Out!
    const c1B = scale(jetB.d1Out, -lambdaB);
    const c2B = scale(jetB.d2Out, lambdaB * lambdaB);

    if (degreeV === 1) {
      crossRows[0][i] = p0;
      crossRows[1][i] = pEnd;
    } else if (degreeV === 3) {
      const q0 = p0;
      const q3 = pEnd;
      const q1 = continuityA === 'G0' ? add(q0, scale(sub(q3, q0), 1 / 3)) : add(q0, scale(c1A, 1 / 3));
      const q2 = continuityB === 'G0' ? add(q3, scale(sub(q0, q3), 1 / 3)) : sub(q3, scale(c1B, 1 / 3));
      crossRows[0][i] = q0;
      crossRows[1][i] = q1;
      crossRows[2][i] = q2;
      crossRows[3][i] = q3;
    } else {
      // Degree-5 quintic Hermite Bezier:
      // c'(0) = 5(Q1 - Q0), c''(0) = 20(Q2 - 2Q1 + Q0)
      // c'(1) = 5(Q5 - Q4), c''(1) = 20(Q5 - 2Q4 + Q3)
      const q0 = p0;
      const q5 = pEnd;
      const q1 = continuityA === 'G0' ? add(q0, scale(sub(q5, q0), 0.2)) : add(q0, scale(c1A, 0.2));
      const q4 = continuityB === 'G0' ? add(q5, scale(sub(q0, q5), 0.2)) : sub(q5, scale(c1B, 0.2));

      let q2: Point;
      if (continuityA === 'G2') {
        q2 = add(sub(scale(q1, 2), q0), scale(c2A, 1 / 20));
      } else {
        // Smooth linear progression when side A is G0 or G1
        q2 = add(scale(q1, 0.7), scale(q4, 0.3));
      }

      let q3: Point;
      if (continuityB === 'G2') {
        q3 = add(sub(scale(q4, 2), q5), scale(c2B, 1 / 20));
      } else {
        q3 = add(scale(q4, 0.7), scale(q1, 0.3));
      }

      crossRows[0][i] = q0;
      crossRows[1][i] = q1;
      crossRows[2][i] = q2;
      crossRows[3][i] = q3;
      crossRows[4][i] = q4;
      crossRows[5][i] = q5;
    }
  }

  // Interpolate each cross-row j along u using shared cubic B-spline basis
  const degreeU = Math.min(3, K - 1);
  let knotsU: number[] = [];
  const rowCPs: Point[][] = [];
  for (let j = 0; j < numV; j++) {
    const fit = interpolatePointsToControlPoints(crossRows[j], sParams, degreeU);
    knotsU = fit.knots;
    rowCPs.push(fit.controlPoints);
  }

  const knotsV: number[] = [
    ...new Array<number>(degreeV + 1).fill(0),
    ...new Array<number>(degreeV + 1).fill(1),
  ];
  // Transpose rowCPs[j][i] -> controlPoints[i][j]
  const controlPoints: Point[][] = Array.from({ length: K }, (_, i) =>
    Array.from({ length: numV }, (__, j) => rowCPs[j][i]),
  );
  const weights: number[][] = Array.from({ length: K }, () => new Array<number>(numV).fill(1));

  const surface: Surface = {
    kind: 'surface',
    id: options.surfaceId ?? 'blend_surface',
    degreeU,
    degreeV,
    knotsU,
    knotsV,
    controlPoints,
    weights,
  };

  // Verify G0, G1, G2 continuity metrics at both boundaries across stations
  let maxGapAMM = 0;
  let maxGapBMM = 0;
  let maxAngleADeg = 0;
  let maxAngleBDeg = 0;
  let maxKappaJumpA = 0;
  let maxKappaJumpB = 0;

  for (let i = 0; i < K; i++) {
    const s = sParams[i];
    const bJetA = sampleBoundaryJet(surface, 'v0', s, false);
    const bJetB = sampleBoundaryJet(surface, 'v1', s, false);
    const gapA = len(sub(bJetA.p, jetsA[i].p));
    const gapB = len(sub(bJetB.p, jetsB[i].p));
    const angA = angleDegBetweenNormals(bJetA.normal, jetsA[i].normal);
    const angB = angleDegBetweenNormals(bJetB.normal, jetsB[i].normal);

    const signA = dot(bJetA.normal, jetsA[i].normal) >= 0 ? 1 : -1;
    const signB = dot(bJetB.normal, jetsB[i].normal) >= 0 ? 1 : -1;
    const dkA = Math.abs(bJetA.kappaCross * signA - jetsA[i].kappaCross);
    const dkB = Math.abs(bJetB.kappaCross * signB - jetsB[i].kappaCross);

    if (gapA > maxGapAMM) maxGapAMM = gapA;
    if (gapB > maxGapBMM) maxGapBMM = gapB;
    if (angA > maxAngleADeg) maxAngleADeg = angA;
    if (angB > maxAngleBDeg) maxAngleBDeg = angB;
    if (dkA > maxKappaJumpA) maxKappaJumpA = dkA;
    if (dkB > maxKappaJumpB) maxKappaJumpB = dkB;
  }

  return {
    surface,
    continuityA,
    continuityB,
    degreeU,
    degreeV,
    maxGapAMM,
    maxGapBMM,
    maxAngleADeg,
    maxAngleBDeg,
    maxKappaJumpA,
    maxKappaJumpB,
  };
}
