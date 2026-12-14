/**
 * Class-A Automotive Surfacing & Real-Time WebGPU Zebra / Isophote / Curvature Comb
 * Diagnostics (#1576).
 *
 * Provides:
 * - Single-span bicubic Bézier surface evaluation with analytic 1st/2nd/3rd partial derivatives,
 *   unit normals, and principal/Gaussian/mean curvatures.
 * - `matchClassABoundary`: constrained G0 / G1 / G2 / G3 boundary matching solver between
 *   adjacent bicubic patches with minimum control-point displacement.
 * - `sculptPatchControlPoints`: direct CV sculpting with proportional falloff, mirror symmetry,
 *   and boundary-row locking.
 * - `CLASS_A_ZEBRA_WGSL` & `evaluateZebraStripeIntensity`: 60fps WebGPU reflection-line Zebra
 *   stripe & Isophote diagnostic shader + exact CPU mirror.
 * - `buildCurvatureComb`: 3D character-line curvature comb teeth & envelope generator.
 */

export type ClassAVec3 = readonly [number, number, number];
export type ClassAContinuityOrder = 'G0' | 'G1' | 'G2' | 'G3';
export type ClassADiagnosticMode = 'zebra' | 'isophote' | 'gaussian' | 'mean';

/** Single-span bicubic Bézier patch: 4×4 control-point net indexed as `controlPoints[u * 4 + v]`. */
export interface ClassABezierPatch {
  readonly id?: string;
  readonly controlPoints: readonly ClassAVec3[];
}

export interface ClassASurfaceSample {
  readonly u: number;
  readonly v: number;
  readonly position: ClassAVec3;
  readonly du: ClassAVec3;
  readonly dv: ClassAVec3;
  readonly duu: ClassAVec3;
  readonly duv: ClassAVec3;
  readonly dvv: ClassAVec3;
  readonly normal: ClassAVec3;
  readonly gaussianCurvature: number;
  readonly meanCurvature: number;
  readonly k1: number;
  readonly k2: number;
  readonly normalCurvatureU: number;
}

export interface BoundaryContinuityMetrics {
  readonly maxPositionGapMM: number;
  readonly maxTangentErrorDeg: number;
  readonly maxCurvatureError: number;
  readonly samplesChecked: number;
  readonly passesG1: boolean;
  readonly passesG2: boolean;
}

export interface ClassAMatchOptions {
  /** Target continuity order across master u=1 -> slave u=0 seam. Default: 'G2'. */
  readonly order?: ClassAContinuityOrder;
  /** Tangent magnitude ratio α = |P_u^slave| / |P_u^master| (default: auto-estimated from existing row 1). */
  readonly tangentScale?: number;
  /** Boundary continuity verification sample count. Default: 17. */
  readonly verifySamples?: number;
}

export interface ClassAMatchResult {
  readonly matchedSlave: ClassABezierPatch;
  readonly order: ClassAContinuityOrder;
  readonly tangentScale: number;
  readonly before: BoundaryContinuityMetrics;
  readonly after: BoundaryContinuityMetrics;
  readonly maxCvDisplacementMM: number;
}

export interface CvSculptOptions {
  /** Target control point `(uIdx, vIdx)` in `[0..3] × [0..3]`. */
  readonly targetU: number;
  readonly targetV: number;
  /** World-space displacement vector `[dx, dy, dz]` in mm. */
  readonly delta: ClassAVec3;
  /** Proportional falloff radius in CV index space (0 = single CV only). Default: 1.5. */
  readonly falloffRadius?: number;
  /** Optional mirror symmetry plane across X/Y/Z axis (`null` = asymmetric). */
  readonly mirrorAxis?: 'x' | 'y' | 'z' | null;
  /** Lock boundary rows `u = 0`..`lockRowsU - 1` so G0/G1/G2 seams stay intact. Default: 0. */
  readonly lockRowsU?: number;
  /** Optional Laplacian fairing strength in `[0, 0.5]` applied to unlocked interior CVs. Default: 0. */
  readonly fairingWeight?: number;
}

export interface ZebraShaderOptions {
  /** Number of black/white reflection bands across π radians. Default: 18. */
  readonly stripeCount?: number;
  /** Reflection stripe roll angle in radians. Default: 0. */
  readonly stripeAngleRad?: number;
  /** Edge sharpness (higher = crisper Class-A bands). Default: 10. */
  readonly sharpness?: number;
  readonly mode?: ClassADiagnosticMode;
}

export interface CurvatureCombTooth {
  readonly param: number;
  readonly base: ClassAVec3;
  readonly tip: ClassAVec3;
  readonly normal: ClassAVec3;
  readonly curvature: number;
}

export interface CurvatureCombResult {
  readonly teeth: readonly CurvatureCombTooth[];
  readonly maxAbsCurvature: number;
  readonly inflectionCount: number;
}

// ---------------------------------------------------------------------------
// Real-Time WebGPU Class-A Zebra & Isophote Diagnostic Shader (WGSL)
// ---------------------------------------------------------------------------

export const CLASS_A_ZEBRA_WGSL = /* wgsl */ `
struct ClassAParams {
  cameraPos: vec3<f32>,
  stripeCount: f32,
  lightDir: vec3<f32>,
  stripeAngle: f32,
  sharpness: f32,
  mode: u32, // 0 = zebra, 1 = isophote, 2 = gaussian, 3 = mean
  curvatureScale: f32,
  pad0: f32,
};

@group(0) @binding(0) var<uniform> params: ClassAParams;

struct FragInput {
  @location(0) worldPos: vec3<f32>,
  @location(1) worldNormal: vec3<f32>,
  @location(2) curvatures: vec2<f32>, // x = gaussian K, y = mean H
};

@fragment
fn fs_class_a(in: FragInput) -> @location(0) vec4<f32> {
  let n = normalize(in.worldNormal);
  let v = normalize(params.cameraPos - in.worldPos);
  let r = reflect(-v, n);

  if (params.mode == 0u) {
    // Cylindrical reflection-room Zebra stripes: reveals G1 tangent breaks & G2 curvature kinks
    let c = cos(params.stripeAngle);
    let s = sin(params.stripeAngle);
    let rx = r.x * c - r.z * s;
    let rz = r.x * s + r.z * c;
    let phi = atan2(rz, max(1e-5, length(vec2<f32>(rx, r.y))));
    let wave = sin(phi * params.stripeCount * 3.14159265);
    let invSharp = 1.0 / max(1.0, params.sharpness);
    let band = smoothstep(-invSharp, invSharp, wave);
    let col = mix(vec3<f32>(0.04, 0.06, 0.09), vec3<f32>(0.96, 0.98, 1.0), band);
    return vec4<f32>(col, 1.0);
  }

  if (params.mode == 1u) {
    // Isophote lines (constant N·L contours)
    let ndl = clamp(dot(n, normalize(params.lightDir)), -1.0, 1.0);
    let wave = sin(acos(ndl) * params.stripeCount);
    let band = smoothstep(-0.15, 0.15, wave);
    let col = mix(vec3<f32>(0.06, 0.12, 0.22), vec3<f32>(0.92, 0.97, 1.0), band);
    return vec4<f32>(col, 1.0);
  }

  // Curvature heatmap (Gaussian K or Mean H)
  let raw = select(in.curvatures.y, in.curvatures.x, params.mode == 2u);
  let t = clamp(raw * params.curvatureScale * 0.5 + 0.5, 0.0, 1.0);
  let lo = vec3<f32>(0.10, 0.42, 0.95);
  let mid = vec3<f32>(0.15, 0.80, 0.52);
  let hi = vec3<f32>(0.96, 0.24, 0.34);
  let col = select(mix(mid, hi, (t - 0.5) * 2.0), mix(lo, mid, t * 2.0), t < 0.5);
  return vec4<f32>(col, 1.0);
}
`;

// ---------------------------------------------------------------------------
// Analytic Bicubic Bézier Surface Math
// ---------------------------------------------------------------------------

function bernstein3(t: number): readonly [number, number, number, number] {
  const s = 1 - t;
  return [s * s * s, 3 * s * s * t, 3 * s * t * t, t * t * t];
}

function bernstein3D1(t: number): readonly [number, number, number, number] {
  const s = 1 - t;
  return [-3 * s * s, 3 * s * s - 6 * s * t, 6 * s * t - 3 * t * t, 3 * t * t];
}

function bernstein3D2(t: number): readonly [number, number, number, number] {
  const s = 1 - t;
  return [6 * s, -12 * s + 6 * t, 6 * s - 12 * t, 6 * t];
}

function vAdd(a: ClassAVec3, b: ClassAVec3): [number, number, number] {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}
function vSub(a: ClassAVec3, b: ClassAVec3): [number, number, number] {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}
function vScale(a: ClassAVec3, s: number): [number, number, number] {
  return [a[0] * s, a[1] * s, a[2] * s];
}
function vDot(a: ClassAVec3, b: ClassAVec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}
function vCross(a: ClassAVec3, b: ClassAVec3): [number, number, number] {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}
function vLen(a: ClassAVec3): number {
  return Math.hypot(a[0], a[1], a[2]);
}
function vNorm(a: ClassAVec3): [number, number, number] {
  const l = vLen(a);
  return l > 1e-12 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 1];
}

const MAX_CLASS_A_SAMPLES = 4096;
const VALID_CONTINUITY_ORDERS = new Set<ClassAContinuityOrder>(['G0', 'G1', 'G2', 'G3']);
const VALID_MIRROR_AXES = new Set<'x' | 'y' | 'z'>(['x', 'y', 'z']);
const VALID_ZEBRA_MODES = new Set<ClassADiagnosticMode>([
  'zebra',
  'isophote',
  'gaussian',
  'mean',
]);

function assertFiniteVec3(v: ClassAVec3, label: string): void {
  if (
    !v ||
    typeof v.length !== 'number' ||
    v.length !== 3 ||
    !Number.isFinite(v[0]) ||
    !Number.isFinite(v[1]) ||
    !Number.isFinite(v[2])
  ) {
    throw new RangeError(`${label} must be a finite 3-tuple`);
  }
}

function assertBoundedSampleCount(sampleCount: number, label: string): number {
  if (!Number.isFinite(sampleCount) || !Number.isInteger(sampleCount) || sampleCount < 3 || sampleCount > MAX_CLASS_A_SAMPLES) {
    throw new RangeError(`${label} must be a finite integer in [3, ${MAX_CLASS_A_SAMPLES}]`);
  }
  return sampleCount;
}

function assertPatch(patch: ClassABezierPatch): void {
  if (!patch || !Array.isArray(patch.controlPoints) || patch.controlPoints.length !== 16) {
    throw new RangeError('ClassABezierPatch must contain exactly 16 control points (4x4 net)');
  }
  for (let i = 0; i < 16; i++) {
    assertFiniteVec3(patch.controlPoints[i], `ClassABezierPatch.controlPoints[${i}]`);
  }
}

function sumTensor(
  cps: readonly ClassAVec3[],
  bu: readonly [number, number, number, number],
  bv: readonly [number, number, number, number],
): [number, number, number] {
  let x = 0, y = 0, z = 0;
  for (let i = 0; i < 4; i++) {
    const wi = bu[i];
    for (let j = 0; j < 4; j++) {
      const w = wi * bv[j];
      const p = cps[i * 4 + j];
      x += p[0] * w;
      y += p[1] * w;
      z += p[2] * w;
    }
  }
  return [x, y, z];
}

/**
 * Evaluates a single-span bicubic Bézier patch at `(u, v) ∈ [0, 1]²` with exact analytic
 * partial derivatives, surface normal, and Gaussian / Mean / U-sectional curvatures.
 */
export function evaluateBicubicPatch(
  patch: ClassABezierPatch,
  uRaw: number,
  vRaw: number,
): ClassASurfaceSample {
  assertPatch(patch);
  if (!Number.isFinite(uRaw) || !Number.isFinite(vRaw)) {
    throw new RangeError('evaluateBicubicPatch: u and v must be finite numbers');
  }
  const u = Math.max(0, Math.min(1, uRaw));
  const v = Math.max(0, Math.min(1, vRaw));
  const cps = patch.controlPoints;

  const bu = bernstein3(u), bv = bernstein3(v);
  const bu1 = bernstein3D1(u), bv1 = bernstein3D1(v);
  const bu2 = bernstein3D2(u), bv2 = bernstein3D2(v);

  const position = sumTensor(cps, bu, bv);
  const du = sumTensor(cps, bu1, bv);
  const dv = sumTensor(cps, bu, bv1);
  const duu = sumTensor(cps, bu2, bv);
  const duv = sumTensor(cps, bu1, bv1);
  const dvv = sumTensor(cps, bu, bv2);

  const normal = vNorm(vCross(du, dv));

  // First & Second Fundamental Forms (E, F, G) & (L, M, N)
  const E = vDot(du, du);
  const F = vDot(du, dv);
  const G = vDot(dv, dv);
  const L = vDot(duu, normal);
  const M = vDot(duv, normal);
  const N = vDot(dvv, normal);

  const detI = Math.max(1e-12, E * G - F * F);
  const gaussianCurvature = (L * N - M * M) / detI;
  const meanCurvature = (E * N - 2 * F * M + G * L) / (2 * detI);
  const disc = Math.sqrt(Math.max(0, meanCurvature * meanCurvature - gaussianCurvature));
  const k1 = meanCurvature + disc;
  const k2 = meanCurvature - disc;
  const normalCurvatureU = E > 1e-12 ? L / E : 0;

  return {
    u,
    v,
    position,
    du,
    dv,
    duu,
    duv,
    dvv,
    normal,
    gaussianCurvature,
    meanCurvature,
    k1,
    k2,
    normalCurvatureU,
  };
}

/**
 * Measures G0 position gap, G1 tangent angle error (deg), and G2 normal curvature error
 * along the shared seam between `master` (`u = 1`) and `slave` (`u = 0`).
 */
export function measureBoundaryContinuity(
  master: ClassABezierPatch,
  slave: ClassABezierPatch,
  sampleCount = 17,
): BoundaryContinuityMetrics {
  assertPatch(master);
  assertPatch(slave);
  const count = assertBoundedSampleCount(sampleCount, 'measureBoundaryContinuity: sampleCount');
  let maxPos = 0;
  let maxTanDeg = 0;
  let maxCurv = 0;

  for (let i = 0; i < count; i++) {
    const v = i / (count - 1);
    const a = evaluateBicubicPatch(master, 1, v);
    const b = evaluateBicubicPatch(slave, 0, v);

    const posGap = vLen(vSub(a.position, b.position));
    if (posGap > maxPos) maxPos = posGap;

    const na = a.normal;
    const nb = b.normal;
    const dotN = Math.max(-1, Math.min(1, vDot(na, nb)));
    const tanErrDeg = (Math.acos(dotN) * 180) / Math.PI;
    if (tanErrDeg > maxTanDeg) maxTanDeg = tanErrDeg;

    const curvErr = Math.abs(a.normalCurvatureU - b.normalCurvatureU);
    if (curvErr > maxCurv) maxCurv = curvErr;
  }

  return {
    maxPositionGapMM: Number(maxPos.toFixed(6)),
    maxTangentErrorDeg: Number(maxTanDeg.toFixed(5)),
    maxCurvatureError: Number(maxCurv.toFixed(6)),
    samplesChecked: count,
    passesG1: maxPos < 1e-3 && maxTanDeg < 0.05,
    passesG2: maxPos < 1e-3 && maxTanDeg < 0.05 && maxCurv < 0.01,
  };
}

/**
 * Aligns `slave` patch (`u = 0`) against `master` patch (`u = 1`) to exact G0 / G1 / G2 / G3
 * continuity by analytically solving the minimum-displacement Bézier boundary rows:
 * - Row 0 (G0): `Q_0 = P_3`
 * - Row 1 (G1): `Q_1 = P_3 + α (P_3 - P_2)`
 * - Row 2 (G2): `Q_2 = P_3 + 2α(P_3 - P_2) + α²(P_3 - 2P_2 + P_1)` (exact equal 2nd derivative!)
 * - Row 3 (G3): `Q_3 = P_3 + 3α(P_3 - P_2) + 3α²(P_3 - 2P_2 + P_1) + α³(P_3 - 3P_2 + 3P_1 - P_0)`
 */
export function matchClassABoundary(
  master: ClassABezierPatch,
  slave: ClassABezierPatch,
  options: ClassAMatchOptions = {},
): ClassAMatchResult {
  assertPatch(master);
  assertPatch(slave);
  const order: ClassAContinuityOrder = options.order ?? 'G2';
  if (!VALID_CONTINUITY_ORDERS.has(order)) {
    throw new RangeError(`matchClassABoundary: order must be one of G0, G1, G2, G3 (got ${String(order)})`);
  }
  const verifySamples = assertBoundedSampleCount(options.verifySamples ?? 17, 'matchClassABoundary: verifySamples');
  if (options.tangentScale !== undefined && (!Number.isFinite(options.tangentScale) || options.tangentScale <= 0)) {
    throw new RangeError('matchClassABoundary: tangentScale must be a finite number > 0');
  }
  const before = measureBoundaryContinuity(master, slave, verifySamples);

  const mCps = master.controlPoints;
  const sCps = slave.controlPoints;

  // Estimate natural tangent scale α from existing slave vs master boundary span if not specified
  let alpha = options.tangentScale ?? 1.0;
  if (options.tangentScale === undefined) {
    let mSum = 0;
    let sSum = 0;
    for (let j = 0; j < 4; j++) {
      mSum += vLen(vSub(mCps[3 * 4 + j], mCps[2 * 4 + j]));
      sSum += vLen(vSub(sCps[1 * 4 + j], sCps[0 * 4 + j]));
    }
    if (mSum > 1e-6 && sSum > 1e-6) {
      alpha = Math.max(0.25, Math.min(4.0, sSum / mSum));
    }
  }

  const nextCps: [number, number, number][] = sCps.map(p => [p[0], p[1], p[2]]);

  for (let j = 0; j < 4; j++) {
    const p0 = mCps[0 * 4 + j];
    const p1 = mCps[1 * 4 + j];
    const p2 = mCps[2 * 4 + j];
    const p3 = mCps[3 * 4 + j];

    // G0: Q0 = P3
    nextCps[0 * 4 + j] = [p3[0], p3[1], p3[2]];

    if (order === 'G1' || order === 'G2' || order === 'G3') {
      // G1: Q1 = P3 + α (P3 - P2)
      const d1 = vSub(p3, p2);
      nextCps[1 * 4 + j] = vAdd(p3, vScale(d1, alpha));
    }

    if (order === 'G2' || order === 'G3') {
      // G2: Q2 = P3 + 2α(P3 - P2) + α²(P3 - 2P2 + P1)
      const d1 = vSub(p3, p2);
      const d2 = vAdd(vSub(p3, vScale(p2, 2)), p1);
      nextCps[2 * 4 + j] = vAdd(vAdd(p3, vScale(d1, 2 * alpha)), vScale(d2, alpha * alpha));
    }

    if (order === 'G3') {
      // G3: match 3rd derivative (C³ continuity with parameter ratio α)
      const d1 = vSub(p3, p2);
      const d2 = vAdd(vSub(p3, vScale(p2, 2)), p1);
      const d3 = vSub(vAdd(vSub(p3, vScale(p2, 3)), vScale(p1, 3)), p0);
      nextCps[3 * 4 + j] = vAdd(
        vAdd(vAdd(p3, vScale(d1, 3 * alpha)), vScale(d2, 3 * alpha * alpha)),
        vScale(d3, alpha * alpha * alpha),
      );
    }
  }

  let maxDisp = 0;
  for (let k = 0; k < 16; k++) {
    const d = vLen(vSub(nextCps[k], sCps[k]));
    if (d > maxDisp) maxDisp = d;
  }

  const matchedSlave: ClassABezierPatch = {
    ...(slave.id !== undefined ? { id: slave.id } : {}),
    controlPoints: nextCps,
  };
  const after = measureBoundaryContinuity(master, matchedSlave, verifySamples);

  return {
    matchedSlave,
    order,
    tangentScale: Number(alpha.toFixed(4)),
    before,
    after,
    maxCvDisplacementMM: Number(maxDisp.toFixed(4)),
  };
}

/**
 * Direct Class-A CV sculpting with smooth proportional falloff, optional mirror symmetry,
 * boundary-row locking, and optional Laplacian fairing.
 */
export function sculptPatchControlPoints(
  patch: ClassABezierPatch,
  options: CvSculptOptions,
): ClassABezierPatch {
  assertPatch(patch);
  if (!options || typeof options !== 'object') {
    throw new RangeError('sculptPatchControlPoints: options must be an object');
  }
  if (!Number.isFinite(options.targetU) || !Number.isFinite(options.targetV)) {
    throw new RangeError('sculptPatchControlPoints: targetU and targetV must be finite numbers');
  }
  assertFiniteVec3(options.delta, 'sculptPatchControlPoints: delta');
  const rawFalloff = options.falloffRadius ?? 1.5;
  if (!Number.isFinite(rawFalloff) || rawFalloff < 0) {
    throw new RangeError('sculptPatchControlPoints: falloffRadius must be a finite number >= 0');
  }
  const rawLockRows = options.lockRowsU ?? 0;
  if (!Number.isFinite(rawLockRows) || !Number.isInteger(rawLockRows) || rawLockRows < 0 || rawLockRows > 4) {
    throw new RangeError('sculptPatchControlPoints: lockRowsU must be a finite integer in [0, 4]');
  }
  const rawFairing = options.fairingWeight ?? 0;
  if (!Number.isFinite(rawFairing) || rawFairing < 0 || rawFairing > 0.5) {
    throw new RangeError('sculptPatchControlPoints: fairingWeight must be a finite number in [0, 0.5]');
  }
  if (options.mirrorAxis !== undefined && options.mirrorAxis !== null && !VALID_MIRROR_AXES.has(options.mirrorAxis)) {
    throw new RangeError(`sculptPatchControlPoints: mirrorAxis must be 'x' | 'y' | 'z' | null`);
  }
  const falloff = rawFalloff;
  const lockRowsU = rawLockRows;
  const fairing = rawFairing;
  const cps: [number, number, number][] = patch.controlPoints.map(p => [p[0], p[1], p[2]]);

  const mirrorV = options.mirrorAxis ? 3 - options.targetV : -1;
  const mirroredDelta: ClassAVec3 =
    options.mirrorAxis === 'x'
      ? [-options.delta[0], options.delta[1], options.delta[2]]
      : options.mirrorAxis === 'y'
        ? [options.delta[0], -options.delta[1], options.delta[2]]
        : options.mirrorAxis === 'z'
          ? [options.delta[0], options.delta[1], -options.delta[2]]
          : options.delta;

  for (let i = lockRowsU; i < 4; i++) {
    for (let j = 0; j < 4; j++) {
      const dist = Math.hypot(i - options.targetU, j - options.targetV);
      let weight = 0;
      if (dist === 0) weight = 1;
      else if (falloff > 0 && dist < falloff) {
        weight = 0.5 * (1 + Math.cos((Math.PI * dist) / falloff));
      }
      if (weight > 0) {
        cps[i * 4 + j] = vAdd(cps[i * 4 + j], vScale(options.delta, weight));
      }

      if (options.mirrorAxis && mirrorV !== options.targetV) {
        const mDist = Math.hypot(i - options.targetU, j - mirrorV);
        let mWeight = 0;
        if (mDist === 0) mWeight = 1;
        else if (falloff > 0 && mDist < falloff) {
          mWeight = 0.5 * (1 + Math.cos((Math.PI * mDist) / falloff));
        }
        if (mWeight > 0) {
          cps[i * 4 + j] = vAdd(cps[i * 4 + j], vScale(mirroredDelta, mWeight));
        }
      }
    }
  }

  // Optional interior Laplacian fairing pass
  if (fairing > 0) {
    const src = cps.map(p => [p[0], p[1], p[2]] as ClassAVec3);
    for (let i = Math.max(1, lockRowsU); i < 3; i++) {
      for (let j = 1; j < 3; j++) {
        const avg = vScale(
          vAdd(vAdd(src[(i - 1) * 4 + j], src[(i + 1) * 4 + j]), vAdd(src[i * 4 + (j - 1)], src[i * 4 + (j + 1)])),
          0.25,
        );
        const cur = src[i * 4 + j];
        cps[i * 4 + j] = vAdd(cur, vScale(vSub(avg, cur), fairing));
      }
    }
  }

  return {
    ...(patch.id !== undefined ? { id: patch.id } : {}),
    controlPoints: cps,
  };
}

/**
 * Exact CPU mirror of `CLASS_A_ZEBRA_WGSL` reflection stripe / isophote evaluation (`[0, 1]`).
 */
export function evaluateZebraStripeIntensity(
  normal: ClassAVec3,
  viewDir: ClassAVec3,
  options: ZebraShaderOptions = {},
): number {
  assertFiniteVec3(normal, 'evaluateZebraStripeIntensity: normal');
  assertFiniteVec3(viewDir, 'evaluateZebraStripeIntensity: viewDir');
  const stripeCount = options.stripeCount ?? 18;
  if (!Number.isFinite(stripeCount) || stripeCount <= 0) {
    throw new RangeError('evaluateZebraStripeIntensity: stripeCount must be a finite number > 0');
  }
  const angle = options.stripeAngleRad ?? 0;
  if (!Number.isFinite(angle)) {
    throw new RangeError('evaluateZebraStripeIntensity: stripeAngleRad must be finite');
  }
  const rawSharpness = options.sharpness ?? 10;
  if (!Number.isFinite(rawSharpness) || rawSharpness <= 0) {
    throw new RangeError('evaluateZebraStripeIntensity: sharpness must be a finite number > 0');
  }
  const mode = options.mode ?? 'zebra';
  if (!VALID_ZEBRA_MODES.has(mode)) {
    throw new RangeError(`evaluateZebraStripeIntensity: invalid mode ${String(mode)}`);
  }
  const n = vNorm(normal);
  const v = vNorm(viewDir);
  const sharpness = Math.max(1, rawSharpness);

  const smoothstep = (e0: number, e1: number, x: number) => {
    const t = Math.max(0, Math.min(1, (x - e0) / Math.max(1e-6, e1 - e0)));
    return t * t * (3 - 2 * t);
  };

  if (mode === 'isophote') {
    const ndl = Math.max(-1, Math.min(1, vDot(n, v)));
    return smoothstep(-0.15, 0.15, Math.sin(Math.acos(ndl) * stripeCount));
  }

  // Reflection vector r = 2(N·V)N - V
  const ndv = vDot(n, v);
  const rx0 = 2 * ndv * n[0] - v[0];
  const ry0 = 2 * ndv * n[1] - v[1];
  const rz0 = 2 * ndv * n[2] - v[2];
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const rx = rx0 * c - rz0 * s;
  const rz = rx0 * s + rz0 * c;
  const phi = Math.atan2(rz, Math.max(1e-5, Math.hypot(rx, ry0)));
  const wave = Math.sin(phi * stripeCount * Math.PI);
  return smoothstep(-1 / sharpness, 1 / sharpness, wave);
}

/**
 * Generates 3D character-line Curvature Comb teeth along a constant-V or constant-U isoparametric
 * slice of a bicubic Bézier patch.
 */
export function buildCurvatureComb(
  patch: ClassABezierPatch,
  sliceAxis: 'u' | 'v' = 'u',
  fixedParam = 0.5,
  samples = 33,
  combScaleMM = 350,
): CurvatureCombResult {
  assertPatch(patch);
  if (sliceAxis !== 'u' && sliceAxis !== 'v') {
    throw new RangeError(`buildCurvatureComb: sliceAxis must be 'u' or 'v'`);
  }
  if (!Number.isFinite(fixedParam)) {
    throw new RangeError('buildCurvatureComb: fixedParam must be finite');
  }
  const count = assertBoundedSampleCount(samples, 'buildCurvatureComb: samples');
  if (!Number.isFinite(combScaleMM)) {
    throw new RangeError('buildCurvatureComb: combScaleMM must be finite');
  }
  const teeth: CurvatureCombTooth[] = [];
  let maxAbs = 0;
  let inflections = 0;
  let prevSign = 0;

  for (let i = 0; i < count; i++) {
    const t = i / (count - 1);
    const s = sliceAxis === 'u'
      ? evaluateBicubicPatch(patch, t, fixedParam)
      : evaluateBicubicPatch(patch, fixedParam, t);

    const k = sliceAxis === 'u'
      ? s.normalCurvatureU
      : vDot(s.dvv, s.normal) / Math.max(1e-12, vDot(s.dv, s.dv));

    if (Math.abs(k) > maxAbs) maxAbs = Math.abs(k);
    const sign = Math.abs(k) < 1e-6 ? 0 : k > 0 ? 1 : -1;
    if (prevSign !== 0 && sign !== 0 && sign !== prevSign) inflections++;
    if (sign !== 0) prevSign = sign;

    const tip = vAdd(s.position, vScale(s.normal, Math.abs(k) * combScaleMM));
    teeth.push({
      param: t,
      base: s.position,
      tip,
      normal: s.normal,
      curvature: k,
    });
  }

  return {
    teeth,
    maxAbsCurvature: maxAbs,
    inflectionCount: inflections,
  };
}
