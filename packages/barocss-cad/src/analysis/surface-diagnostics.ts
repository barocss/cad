// Class-A B-Rep Surface Curvature, Zebra Reflection & Edge G0/G1/G2 Continuity Diagnostics (Track C2 / v0.5.0).
// Deterministic, zero-WASM surface & edge quality inspection over any manifold B-Rep face or edge.
import { BrepError, type Brep, type BrepCoedge, type BrepEdge, type BrepFace, type BrepLoop } from '../brep/brep-core.js';
import { planar } from '../brep/brep-tessellate.js';
import { measureBrepEdgeContinuity } from '../brep/edge-continuity.js';
import { curveD1Evaluator, nudgeOffSingularInteriorKnot, surfaceD1Evaluator, type SurfaceD1Result } from '../core/derivatives.js';
import { curveD1Into, curveDomain, curveEvaluator, surfaceD1Into, surfaceDomain, surfaceEvaluatorInto } from '../core/math.js';
import { surfaceD2Evaluator, trustedSurfaceD2Evaluator, type SurfaceD2Result } from '../core/second-derivatives.js';
import { add, cross, dist, dot, len, scale, unit, addScaled, clamp, dir3, neg } from '../core/vec3.js';
import { evaluateSurfaceCurvature } from '../nurbs/surfaces/local-curvature.js';
import type { Point, Surface } from '../types.js';

const DEFAULT_VIEW_DIR: Point = Object.freeze([0, 0, 1]) as Point;
const DEFAULT_STRIPE_AXIS: Point = Object.freeze([0, 1, 0]) as Point;
const RAD_TO_DEG = 180 / Math.PI;
const DEFAULT_G0_TOL_MM = 1e-3;
const DEFAULT_G1_TOL_DEG = 0.5;
const DEFAULT_G2_TOL_PER_MM = 1e-2;

export type SurfaceDiagnosticsKind = 'plane' | 'cylinder' | 'cone' | 'sphere' | 'torus' | 'nurbs';

export interface SurfaceCurvatureAnalysisOptions {
  /** Number of U grid samples for curvature & zebra sampling (default: 12, range: 4..128). */
  readonly samplesU?: number;
  /** Number of V grid samples for curvature & zebra sampling (default: 12, range: 4..128). */
  readonly samplesV?: number;
  /** Number of samples along the U and V midline curvature combs (default: 21, range: 5..256). */
  readonly combSamples?: number;
  /** Visual scale multiplier for comb tips along surface normal (default: 10 mm). */
  readonly combScaleMM?: number;
  /** View direction for zebra reflection stripes (default: [0, 0, 1]). */
  readonly viewDirection?: Point;
  /** Stripe orientation axis for zebra stripes (default: [0, 1, 0]). */
  readonly stripeAxis?: Point;
  /** Number of zebra stripe cycles across 180° (default: 12). */
  readonly stripeCount?: number;
}

export interface SurfaceCurvatureSample {
  readonly u: number;
  readonly v: number;
  readonly point: Point;
  readonly normal: Point;
  /** Outward-oriented minimum principal curvature (1/mm). */
  readonly minCurvaturePerMM: number;
  /** Outward-oriented maximum principal curvature (1/mm). */
  readonly maxCurvaturePerMM: number;
  /** Outward-oriented mean curvature H = (k1 + k2) / 2 (1/mm). */
  readonly meanCurvaturePerMM: number;
  /** Gaussian curvature K = k1 * k2 (1/mm^2). */
  readonly gaussianCurvaturePerMM2: number;
  /** Continuous zebra reflection phase in [0, 1). */
  readonly stripePhase: number;
  /** Discrete zebra light/dark stripe band indicator. */
  readonly isLightBand: boolean;
}

export interface SurfaceCurvatureCombSample {
  readonly parameter: number;
  readonly point: Point;
  readonly normal: Point;
  /** Signed outward normal curvature along the isoparametric tangent (1/mm). */
  readonly curvaturePerMM: number;
  /** Absolute radius of curvature (mm), or null when flat. */
  readonly radiusMM: number | null;
  /** 3D comb tip point: `point + normal * curvaturePerMM * combScaleMM`. */
  readonly combTip: Point;
}

export interface SurfaceCurvatureAnalysisResult {
  readonly faceId: string;
  readonly faceName?: string;
  readonly surfaceKind: SurfaceDiagnosticsKind;
  readonly samplesU: number;
  readonly samplesV: number;
  readonly sampleCount: number;
  readonly minPrincipalCurvaturePerMM: number;
  readonly maxPrincipalCurvaturePerMM: number;
  readonly minMeanCurvaturePerMM: number;
  readonly maxMeanCurvaturePerMM: number;
  readonly minGaussianCurvaturePerMM2: number;
  readonly maxGaussianCurvaturePerMM2: number;
  /** Minimum absolute radius of curvature across all sampled points (mm), or `Infinity` for flat faces. */
  readonly minRadiusOfCurvatureMM: number;
  /** Discrete Willmore / thin-plate bending energy ∫∫(k1^2 + k2^2) dA. */
  readonly bendingEnergy: number;
  readonly samples: readonly SurfaceCurvatureSample[];
  readonly curvatureCombU: readonly SurfaceCurvatureCombSample[];
  readonly curvatureCombV: readonly SurfaceCurvatureCombSample[];
}

export type EdgeContinuityLevel = 'none' | 'G0' | 'G1' | 'G2';

export interface EdgeContinuityCheckOptions {
  /** Number of interior samples along the edge (default: 9, range: 3..128). */
  readonly samples?: number;
  /** Position gap threshold for G0 continuity (mm, default: 1e-3). */
  readonly g0ToleranceMM?: number;
  /** Tangent normal angle jump threshold for G1 continuity (degrees, default: 0.5). */
  readonly g1ToleranceDeg?: number;
  /** Transverse normal curvature jump threshold for G2 continuity (1/mm, default: 1e-2). */
  readonly g2TolerancePerMM?: number;
}

export interface EdgeContinuityFaceRef {
  readonly id: string;
  readonly name?: string;
}

export interface EdgeContinuitySample {
  readonly parameter: number;
  readonly point: Point;
  readonly positionGapMM: number;
  readonly tangentAngleRad: number;
  readonly tangentAngleDeg: number;
  readonly curvatureFirstPerMM: number | null;
  readonly curvatureSecondPerMM: number | null;
  readonly curvatureJumpPerMM: number | null;
}

export interface EdgeContinuityCheckResult {
  readonly edgeId: string;
  readonly edgeName?: string;
  readonly adjacentFaces: readonly EdgeContinuityFaceRef[];
  readonly achievedLevel: EdgeContinuityLevel;
  readonly isG0: boolean;
  readonly isG1: boolean;
  readonly isG2: boolean;
  readonly sampleCount: number;
  readonly maxPositionGapMM: number;
  readonly maxTangentAngleRad: number;
  readonly maxTangentAngleDeg: number;
  readonly maxCurvatureJumpPerMM: number | null;
  readonly samples: readonly EdgeContinuitySample[];
  readonly reason?: string;
  readonly diagnosticSummary: string;
}

function clampInt(value: number, lo: number, hi: number, label: string): number {
  if (!Number.isInteger(value) || value < lo || value > hi) {
    throw new BrepError('INPUT', `${label} must be an integer between ${lo} and ${hi} (got ${value})`);
  }
  return value;
}

function resolveFace(brep: Brep, faceIdOrName: string): BrepFace {
  const byId = brep.faces.find(f => f.id === faceIdOrName);
  if (byId) return byId;
  const byName = brep.faces.find(f => f.name === faceIdOrName);
  if (byName) return byName;
  throw new BrepError('INPUT', `analyzeSurfaceCurvature: no face matching "${faceIdOrName}"`);
}

function inferSurfaceKind(face: BrepFace): SurfaceDiagnosticsKind {
  const a = face.analytic;
  if (a) return a.kind;
  if (face.surface.kind === 'surface' && face.surface.degreeU === 1 && face.surface.degreeV === 1 && planar(face.surface) !== null) {
    return 'plane';
  }
  return 'nurbs';
}

function signedOutwardNormalCurvature(
  surface: Surface,
  senseSign: 1 | -1,
  u: number,
  v: number,
  direction3D: Point,
  d2Eval?: (u: number, v: number) => SurfaceD2Result,
): { readonly point: Point; readonly normal: Point; readonly kappa: number } | null {
  try {
    const su = nudgeOffSingularInteriorKnot(surface.knotsU, surface.degreeU, u, Math.max(1, surface.degreeU - 1));
    const sv = nudgeOffSingularInteriorKnot(surface.knotsV, surface.degreeV, v, Math.max(1, surface.degreeV - 1));
    const d2 = (d2Eval ?? surfaceD2Evaluator(surface))(su, sv);
    const rawN = cross(d2.du, d2.dv);
    const nLen = len(rawN);
    if (!(nLen > 1e-12)) return null;
    const normal = scale(rawN, senseSign / nLen);
    // Project direction3D onto tangent plane spanned by (du, dv) via least-squares metric [E F; F G].
    const E = dot(d2.du, d2.du);
    const F = dot(d2.du, d2.dv);
    const G = dot(d2.dv, d2.dv);
    const det = E * G - F * F;
    if (!(det > 1e-24)) return null;
    const r0 = dot(direction3D, d2.du);
    const r1 = dot(direction3D, d2.dv);
    const a = (G * r0 - F * r1) / det;
    const b = (-F * r0 + E * r1) / det;
    const firstForm = E * a * a + 2 * F * a * b + G * b * b;
    if (!(firstForm > 1e-24)) return null;
    const L = dot(d2.duu, normal);
    const M = dot(d2.duv, normal);
    const N = dot(d2.dvv, normal);
    const secondForm = L * a * a + 2 * M * a * b + N * b * b;
    const kappa = secondForm / firstForm;
    if (!Number.isFinite(kappa)) return null;
    return { point: d2.point, normal, kappa };
  } catch {
    return null;
  }
}

/**
 * Analyze Class-A surface curvature, Gaussian/mean extrema, thin-plate bending energy,
 * zebra reflection stripes, and isoparametric curvature combs for a smooth B-Rep face.
 */
export function analyzeSurfaceCurvature(
  brep: Brep,
  faceId: string,
  options: SurfaceCurvatureAnalysisOptions = {},
): SurfaceCurvatureAnalysisResult {
  const face = resolveFace(brep, faceId);
  if (face.surface.kind !== 'surface') {
    throw new BrepError('INPUT', `analyzeSurfaceCurvature: face "${faceId}" is faceted and has no smooth NURBS curvature`);
  }
  const surface = face.surface;
  const senseSign: 1 | -1 = face.sense === 'reversed' ? -1 : 1;
  const samplesU = clampInt(options.samplesU ?? 12, 4, 128, 'samplesU');
  const samplesV = clampInt(options.samplesV ?? 12, 4, 128, 'samplesV');
  const combSamples = clampInt(options.combSamples ?? 21, 5, 256, 'combSamples');
  const combScaleMM = options.combScaleMM ?? 10;
  const viewDirection = options.viewDirection ?? DEFAULT_VIEW_DIR;
  const stripeAxis = options.stripeAxis ?? DEFAULT_STRIPE_AXIS;
  const stripeCount = options.stripeCount ?? 12;

  const dom = surfaceDomain(surface);
  const u0 = dom.u[0], u1 = dom.u[1], v0 = dom.v[0], v1 = dom.v[1];
  const duStep = (u1 - u0) / (samplesU - 1);
  const dvStep = (v1 - v0) / (samplesV - 1);
  const uInset = 1e-4 * (u1 - u0);
  const vInset = 1e-4 * (v1 - v0);
  const viewUnit = unit(viewDirection);
  const axisUnit = unit(stripeAxis);
  const safeStripeCount = Math.max(1, stripeCount);

  const samples: SurfaceCurvatureSample[] = [];
  let minK = Infinity;
  let maxK = -Infinity;
  let minMean = Infinity;
  let maxMean = -Infinity;
  let minGauss = Infinity;
  let maxGauss = -Infinity;
  let maxAbsK = 0;
  let bendingEnergy = 0;

  for (let i = 0; i < samplesU; i++) {
    const rawU = u0 + duStep * i;
    const safeU = i === 0 ? u0 + uInset : i === samplesU - 1 ? u1 - uInset : rawU;
    for (let j = 0; j < samplesV; j++) {
      const rawV = v0 + dvStep * j;
      const safeV = j === 0 ? v0 + vInset : j === samplesV - 1 ? v1 - vInset : rawV;
      let c: ReturnType<typeof evaluateSurfaceCurvature> | null = null;
      let evalU = rawU;
      let evalV = rawV;
      const isRegular = (res: ReturnType<typeof evaluateSurfaceCurvature> | null): boolean => {
        if (!res) return false;
        const duLen = len(res.derivatives.du);
        const dvLen = len(res.derivatives.dv);
        const areaNorm = len(cross(res.derivatives.du, res.derivatives.dv));
        if (!(duLen > 1e-8 && dvLen > 1e-8 && areaNorm > 1e-8 * Math.max(duLen, dvLen, 1))) return false;
        return Number.isFinite(res.principalCurvaturesPer[0]) && Number.isFinite(res.principalCurvaturesPer[1]);
      };
      try {
        c = evaluateSurfaceCurvature(surface, rawU, rawV);
        if (!isRegular(c)) c = null;
      } catch {
        c = null;
      }
      if (!c) {
        evalU = safeU;
        evalV = safeV;
        try {
          c = evaluateSurfaceCurvature(surface, safeU, safeV);
          if (!isRegular(c)) c = null;
        } catch {
          c = null;
        }
      }
      if (!c) continue;

      const a = c.principalCurvaturesPer[0] * senseSign;
      const b = c.principalCurvaturesPer[1] * senseSign;
      const kLo = a <= b ? a : b;
      const kHi = a <= b ? b : a;
      const mean = c.meanCurvaturePer * senseSign;
      const gauss = c.gaussianCurvaturePer;
      const normal = senseSign === 1 ? c.unitNormal : neg(c.unitNormal);

      // Zebra reflection vector R = 2(N·V)N - V and normalized stripe phase in [0, 1)
      const ndv = dot(normal, viewUnit);
      const reflected = dir3(scale(normal, 2 * ndv), viewUnit);
      const cosStripe = clamp(dot(reflected, axisUnit), -1, 1);
      const rawCycles = (Math.acos(cosStripe) / Math.PI) * safeStripeCount;
      const stripePhase = ((rawCycles % 1) + 1) % 1;
      const isLightBand = Math.floor(rawCycles) % 2 === 0;

      // Discrete Willmore / thin-plate bending energy ∫∫(k1^2 + k2^2) dA
      const dArea = len(cross(c.derivatives.du, c.derivatives.dv)) * duStep * dvStep;
      bendingEnergy += (kLo * kLo + kHi * kHi) * dArea;

      if (kLo < minK) minK = kLo;
      if (kHi > maxK) maxK = kHi;
      if (mean < minMean) minMean = mean;
      if (mean > maxMean) maxMean = mean;
      if (gauss < minGauss) minGauss = gauss;
      if (gauss > maxGauss) maxGauss = gauss;
      const absK = Math.max(Math.abs(kLo), Math.abs(kHi));
      if (absK > maxAbsK) maxAbsK = absK;

      samples.push({
        u: evalU,
        v: evalV,
        point: c.derivatives.point,
        normal,
        minCurvaturePerMM: kLo,
        maxCurvaturePerMM: kHi,
        meanCurvaturePerMM: mean,
        gaussianCurvaturePerMM2: gauss,
        stripePhase,
        isLightBand,
      });
    }
  }

  const uMid = 0.5 * (u0 + u1);
  const vMid = 0.5 * (v0 + v1);

  const combD2Eval = surfaceD2Evaluator(surface);
  const sampleIsoComb = (alongU: boolean): SurfaceCurvatureCombSample[] => {
    const out: SurfaceCurvatureCombSample[] = [];
    const [p0, p1] = alongU ? dom.u : dom.v;
    for (let i = 0; i < combSamples; i++) {
      const frac = i / (combSamples - 1);
      const param = p0 + (p1 - p0) * frac;
      const u = alongU ? param : uMid;
      const v = alongU ? vMid : param;
      try {
        const d2 = combD2Eval(u, v);
        const dir = alongU ? d2.du : d2.dv;
        const measured = signedOutwardNormalCurvature(surface, senseSign, u, v, dir, combD2Eval);
        if (measured) {
          const absCurv = Math.abs(measured.kappa);
          out.push({
            parameter: param,
            point: measured.point,
            normal: measured.normal,
            curvaturePerMM: measured.kappa,
            radiusMM: absCurv > 1e-12 ? 1 / absCurv : null,
            combTip: addScaled(measured.point, measured.normal, measured.kappa * combScaleMM),
          });
        }
      } catch {
        // Skip degenerate pole boundary stations cleanly.
      }
    }
    return out;
  };

  return {
    faceId: face.id,
    ...(face.name ? { faceName: face.name } : {}),
    surfaceKind: inferSurfaceKind(face),
    samplesU,
    samplesV,
    sampleCount: samples.length,
    minPrincipalCurvaturePerMM: Number.isFinite(minK) ? minK : 0,
    maxPrincipalCurvaturePerMM: Number.isFinite(maxK) ? maxK : 0,
    minMeanCurvaturePerMM: Number.isFinite(minMean) ? minMean : 0,
    maxMeanCurvaturePerMM: Number.isFinite(maxMean) ? maxMean : 0,
    minGaussianCurvaturePerMM2: Number.isFinite(minGauss) ? minGauss : 0,
    maxGaussianCurvaturePerMM2: Number.isFinite(maxGauss) ? maxGauss : 0,
    minRadiusOfCurvatureMM: maxAbsK > 1e-12 ? 1 / maxAbsK : Infinity,
    bendingEnergy,
    samples,
    curvatureCombU: sampleIsoComb(true),
    curvatureCombV: sampleIsoComb(false),
  };
}

interface PreparedSurfaceEval {
  readonly surface: Surface;
  readonly u0: number;
  readonly u1: number;
  readonly v0: number;
  readonly v1: number;
  readonly evalInto: (u: number, v: number, out: Float64Array | number[]) => void;
  readonly d1Into: (u: number, v: number, out: Float64Array | number[]) => boolean;
  d1Fallback?: (u: number, v: number) => SurfaceD1Result;
  d2Eval?: (u: number, v: number) => SurfaceD2Result;
}

function createPreparedSurfaceEval(surface: Surface): PreparedSurfaceEval {
  const evalInto = surfaceEvaluatorInto(surface);
  const d1Into = surfaceD1Into(surface);
  return {
    surface,
    u0: surface.knotsU[surface.degreeU],
    u1: surface.knotsU[surface.controlPoints.length],
    v0: surface.knotsV[surface.degreeV],
    v1: surface.knotsV[surface.controlPoints[0].length],
    evalInto,
    d1Into,
  };
}

function evalPreparedD1Into(prep: PreparedSurfaceEval, u: number, v: number, out: Float64Array): void {
  if (prep.d1Into(u, v, out)) return;
  prep.d1Fallback ??= surfaceD1Evaluator(prep.surface);
  const ev = prep.d1Fallback(u, v);
  out[0] = ev.point[0]; out[1] = ev.point[1]; out[2] = ev.point[2];
  out[3] = ev.du[0]; out[4] = ev.du[1]; out[5] = ev.du[2];
  out[6] = ev.dv[0]; out[7] = ev.dv[1]; out[8] = ev.dv[2];
}

function getPreparedD2(prep: PreparedSurfaceEval): (u: number, v: number) => SurfaceD2Result {
  prep.d2Eval ??= trustedSurfaceD2Evaluator(prep.surface);
  return prep.d2Eval;
}

const PROJ_TMP_PT = new Float64Array(3);
const PROJ_TMP_D1 = new Float64Array(9);

/** Fast deterministic closest-point UV inversion on a NURBS surface (boundary probe + coarse grid + damped Gauss-Newton). */
function projectPointOnSurface(
  prep: PreparedSurfaceEval,
  target: Point,
  seed?: readonly [number, number],
  edgeFrac?: number,
): readonly [number, number] {
  const { surface, u0, u1, v0, v1, evalInto } = prep;
  const tx = target[0], ty = target[1], tz = target[2];
  const spanU = u1 - u0;
  const spanV = v1 - v0;

  let bestU = u0;
  let bestV = v0;
  let bestDist2 = Infinity;

  const probe = (pu: number, pv: number): void => {
    evalInto(pu, pv, PROJ_TMP_PT);
    const rx = PROJ_TMP_PT[0] - tx, ry = PROJ_TMP_PT[1] - ty, rz = PROJ_TMP_PT[2] - tz;
    const d2 = rx * rx + ry * ry + rz * rz;
    if (d2 < bestDist2) {
      bestDist2 = d2;
      bestU = pu;
      bestV = pv;
    }
  };

  if (seed) {
    probe(seed[0], seed[1]);
  } else if (edgeFrac !== undefined) {
    // Natural patch edges (e.g. SubD / sewSolid / untrimmed NURBS faces) lie along u=u0|u1 or v=v0|v1.
    const uf0 = u0 + spanU * edgeFrac, uf1 = u0 + spanU * (1 - edgeFrac);
    const vf0 = v0 + spanV * edgeFrac, vf1 = v0 + spanV * (1 - edgeFrac);
    probe(uf0, v0);
    if (bestDist2 > 1e-16) probe(uf1, v0);
    if (bestDist2 > 1e-16) probe(u1, vf0);
    if (bestDist2 > 1e-16) probe(u1, vf1);
    if (bestDist2 > 1e-16) probe(uf0, v1);
    if (bestDist2 > 1e-16) probe(uf1, v1);
    if (bestDist2 > 1e-16) probe(u0, vf0);
    if (bestDist2 > 1e-16) probe(u0, vf1);
  }

  // Always do a small grid probe if no tight seed is available
  if (bestDist2 > 1e-4) {
    const N = 8;
    for (let i = 0; i <= N; i++) {
      const u = u0 + (spanU * i) / N;
      for (let j = 0; j <= N; j++) {
        probe(u, v0 + (spanV * j) / N);
      }
    }
  }

  let u = bestU;
  let v = bestV;
  for (let iter = 0; iter < 16; iter++) {
    const su = nudgeOffSingularInteriorKnot(surface.knotsU, surface.degreeU, u, surface.degreeU);
    const sv = nudgeOffSingularInteriorKnot(surface.knotsV, surface.degreeV, v, surface.degreeV);
    evalPreparedD1Into(prep, su, sv, PROJ_TMP_D1);
    const rx = PROJ_TMP_D1[0] - tx, ry = PROJ_TMP_D1[1] - ty, rz = PROJ_TMP_D1[2] - tz;
    const curD2 = rx * rx + ry * ry + rz * rz;
    if (curD2 <= 1e-24) break;
    const dux = PROJ_TMP_D1[3], duy = PROJ_TMP_D1[4], duz = PROJ_TMP_D1[5];
    const dvx = PROJ_TMP_D1[6], dvy = PROJ_TMP_D1[7], dvz = PROJ_TMP_D1[8];
    const j00 = dux * dux + duy * duy + duz * duz;
    const j01 = dux * dvx + duy * dvy + duz * dvz;
    const j11 = dvx * dvx + dvy * dvy + dvz * dvz;
    const g0 = dux * rx + duy * ry + duz * rz;
    const g1 = dvx * rx + dvy * ry + dvz * rz;
    const det = j00 * j11 - j01 * j01;
    if (!(det > 1e-24)) break;
    const du = -(j11 * g0 - j01 * g1) / det;
    const dv = -(-j01 * g0 + j00 * g1) / det;
    let step = 1;
    let accepted = false;
    for (let ls = 0; ls < 6; ls++) {
      const nu = clamp(u + step * du, u0, u1);
      const nv = clamp(v + step * dv, v0, v1);
      evalInto(nu, nv, PROJ_TMP_PT);
      const nrx = PROJ_TMP_PT[0] - tx, nry = PROJ_TMP_PT[1] - ty, nrz = PROJ_TMP_PT[2] - tz;
      if (nrx * nrx + nry * nry + nrz * nrz < curD2) {
        u = nu;
        v = nv;
        accepted = true;
        break;
      }
      step *= 0.5;
    }
    if (!accepted || (Math.abs(step * du) < 1e-12 && Math.abs(step * dv) < 1e-12)) break;
  }

  return [u, v] as const;
}

interface BrepDiagnosticsIndex {
  readonly edgeById: Map<string, BrepEdge>;
  readonly edgeByName: Map<string, BrepEdge>;
  readonly coedgesByEdge: Map<string, BrepCoedge[]>;
  readonly loopById: Map<string, BrepLoop>;
  readonly faceById: Map<string, BrepFace>;
}

function buildBrepDiagnosticsIndex(brep: Brep): BrepDiagnosticsIndex {
  const edgeById = new Map<string, BrepEdge>();
  const edgeByName = new Map<string, BrepEdge>();
  for (const e of brep.edges) {
    edgeById.set(e.id, e);
    if (e.name !== undefined && !edgeByName.has(e.name)) edgeByName.set(e.name, e);
  }
  const coedgesByEdge = new Map<string, BrepCoedge[]>();
  for (const c of brep.coedges) {
    let arr = coedgesByEdge.get(c.edge);
    if (!arr) {
      arr = [];
      coedgesByEdge.set(c.edge, arr);
    }
    arr.push(c);
  }
  const loopById = new Map<string, BrepLoop>();
  for (const l of brep.loops) loopById.set(l.id, l);
  const faceById = new Map<string, BrepFace>();
  for (const f of brep.faces) faceById.set(f.id, f);
  return { edgeById, edgeByName, coedgesByEdge, loopById, faceById };
}

function faceOfCoedge(brep: Brep, coedge: BrepCoedge, index?: BrepDiagnosticsIndex): BrepFace | undefined {
  const loop = index ? index.loopById.get(coedge.loop) : brep.loops.find(l => l.id === coedge.loop);
  if (!loop) return undefined;
  return index ? index.faceById.get(loop.face) : brep.faces.find(f => f.id === loop.face);
}

const EDGE_TMP_D1 = new Float64Array(6);
const FACE_A_TMP_D1 = new Float64Array(9);
const FACE_B_TMP_D1 = new Float64Array(9);

function checkEdgeContinuityInternal(
  brep: Brep,
  edgeId: string,
  options: EdgeContinuityCheckOptions,
  index?: BrepDiagnosticsIndex,
  surfaceCache?: Map<Surface, PreparedSurfaceEval>,
): EdgeContinuityCheckResult {
  const edge = index
    ? (index.edgeById.get(edgeId) ?? index.edgeByName.get(edgeId))
    : (brep.edges.find(e => e.id === edgeId) ?? brep.edges.find(e => e.name === edgeId));
  if (!edge) {
    throw new BrepError('INPUT', `checkEdgeContinuity: no edge matching "${edgeId}"`);
  }

  const sampleCount = clampInt(options.samples ?? 9, 3, 128, 'samples');
  const g0TolMM = options.g0ToleranceMM ?? DEFAULT_G0_TOL_MM;
  const g1TolDeg = options.g1ToleranceDeg ?? DEFAULT_G1_TOL_DEG;
  const g2TolPerMM = options.g2TolerancePerMM ?? DEFAULT_G2_TOL_PER_MM;

  const coedges = index ? (index.coedgesByEdge.get(edge.id) ?? []) : brep.coedges.filter(c => c.edge === edge.id);
  const faces = coedges
    .map(c => faceOfCoedge(brep, c, index))
    .filter((f): f is BrepFace => f !== undefined);
  const adjacentFaces: EdgeContinuityFaceRef[] = faces.map(f => ({
    id: f.id,
    ...(f.name ? { name: f.name } : {}),
  }));

  const makeUnsupported = (reason: string): EdgeContinuityCheckResult => ({
    edgeId: edge.id,
    ...(edge.name ? { edgeName: edge.name } : {}),
    adjacentFaces,
    achievedLevel: 'none',
    isG0: false,
    isG1: false,
    isG2: false,
    sampleCount: 0,
    maxPositionGapMM: Infinity,
    maxTangentAngleRad: Infinity,
    maxTangentAngleDeg: Infinity,
    maxCurvatureJumpPerMM: null,
    samples: [],
    reason,
    diagnosticSummary: `Continuity unavailable (${reason})`,
  });

  if (coedges.length !== 2 || faces.length !== 2) {
    return makeUnsupported(coedges.length === 1 ? 'boundary-edge' : 'non-manifold-incidence');
  }
  const [faceA, faceB] = faces;
  if (faceA.id === faceB.id) {
    return makeUnsupported('same-face-seam');
  }
  if (faceA.surface.kind !== 'surface' || faceB.surface.kind !== 'surface') {
    return makeUnsupported('faceted-geometry');
  }

  const surfA = faceA.surface;
  const surfB = faceB.surface;
  const senseA: 1 | -1 = faceA.sense === 'reversed' ? -1 : 1;
  const senseB: 1 | -1 = faceB.sense === 'reversed' ? -1 : 1;
  const pcurveA = coedges[0].pcurve;
  const pcurveB = coedges[1].pcurve;

  const getPrep = (surf: Surface): PreparedSurfaceEval => {
    if (surfaceCache) {
      let cached = surfaceCache.get(surf);
      if (!cached) {
        cached = createPreparedSurfaceEval(surf);
        surfaceCache.set(surf, cached);
      }
      return cached;
    }
    return createPreparedSurfaceEval(surf);
  };

  const prepA = getPrep(surfA);
  const prepB = getPrep(surfB);
  const edgeD1Into = curveD1Into(edge.curve);
  let edgeD1Fallback: ((t: number) => { point: Point; derivative: Point }) | undefined;
  const t0 = edge.curve.knots[edge.curve.degree];
  const t1 = edge.curve.knots[edge.curve.controlPoints.length];

  const prepPcurveA = pcurveA ? { domain: curveDomain(pcurveA), evalAt: curveEvaluator(pcurveA) } : null;
  const prepPcurveB = pcurveB ? { domain: curveDomain(pcurveB), evalAt: curveEvaluator(pcurveB) } : null;

  const samples: EdgeContinuitySample[] = [];
  let maxGap = 0;
  let maxAngleRad = 0;
  let maxCurvJump: number | null = null;
  let seedA: readonly [number, number] | undefined;
  let seedB: readonly [number, number] | undefined;

  for (let i = 0; i < sampleCount; i++) {
    const frac = (i + 1) / (sampleCount + 1);
    const rawParam = t0 + (t1 - t0) * frac;
    const param = nudgeOffSingularInteriorKnot(edge.curve.knots, edge.curve.degree, rawParam, edge.curve.degree);
    const evalFrac = t1 > t0 ? (param - t0) / (t1 - t0) : frac;
    let pt: Point;
    let edgeDeriv: Point;
    if (edgeD1Into(param, EDGE_TMP_D1)) {
      pt = [EDGE_TMP_D1[0], EDGE_TMP_D1[1], EDGE_TMP_D1[2]];
      edgeDeriv = [EDGE_TMP_D1[3], EDGE_TMP_D1[4], EDGE_TMP_D1[5]];
    } else {
      edgeD1Fallback ??= curveD1Evaluator(edge.curve);
      const ed = edgeD1Fallback(param);
      pt = ed.point;
      edgeDeriv = ed.derivative;
    }

    const resolveUv = (
      prep: PreparedSurfaceEval,
      prepPcurve: { domain: [number, number]; evalAt: (t: number) => Point } | null,
      sense: BrepCoedge['sense'],
      seed: readonly [number, number] | undefined,
    ): readonly [number, number] => {
      if (prepPcurve) {
        const [p0, p1] = prepPcurve.domain;
        const q = prepPcurve.evalAt(p0 + (p1 - p0) * (sense === 'forward' ? evalFrac : 1 - evalFrac));
        const cand: readonly [number, number] = [q[0], q[1]];
        try {
          prep.evalInto(cand[0], cand[1], PROJ_TMP_PT);
          const dx = pt[0] - PROJ_TMP_PT[0], dy = pt[1] - PROJ_TMP_PT[1], dz = pt[2] - PROJ_TMP_PT[2];
          if (dx * dx + dy * dy + dz * dz <= g0TolMM * g0TolMM) return cand;
        } catch {
          // Fall back to direct closest-point surface projection when pcurve parameterization differs from edge.
        }
      }
      return projectPointOnSurface(prep, pt, seed, evalFrac);
    };
    const uvA = resolveUv(prepA, prepPcurveA, coedges[0].sense, seedA);
    const uvB = resolveUv(prepB, prepPcurveB, coedges[1].sense, seedB);
    seedA = uvA;
    seedB = uvB;

    const uA = nudgeOffSingularInteriorKnot(surfA.knotsU, surfA.degreeU, uvA[0], surfA.degreeU);
    const vA = nudgeOffSingularInteriorKnot(surfA.knotsV, surfA.degreeV, uvA[1], surfA.degreeV);
    const uB = nudgeOffSingularInteriorKnot(surfB.knotsU, surfB.degreeU, uvB[0], surfB.degreeU);
    const vB = nudgeOffSingularInteriorKnot(surfB.knotsV, surfB.degreeV, uvB[1], surfB.degreeV);
    evalPreparedD1Into(prepA, uA, vA, FACE_A_TMP_D1);
    evalPreparedD1Into(prepB, uB, vB, FACE_B_TMP_D1);
    const ptA: Point = [FACE_A_TMP_D1[0], FACE_A_TMP_D1[1], FACE_A_TMP_D1[2]];
    const ptB: Point = [FACE_B_TMP_D1[0], FACE_B_TMP_D1[1], FACE_B_TMP_D1[2]];
    const duA: Point = [FACE_A_TMP_D1[3], FACE_A_TMP_D1[4], FACE_A_TMP_D1[5]];
    const dvA: Point = [FACE_A_TMP_D1[6], FACE_A_TMP_D1[7], FACE_A_TMP_D1[8]];
    const duB: Point = [FACE_B_TMP_D1[3], FACE_B_TMP_D1[4], FACE_B_TMP_D1[5]];
    const dvB: Point = [FACE_B_TMP_D1[6], FACE_B_TMP_D1[7], FACE_B_TMP_D1[8]];

    const gap = Math.max(dist(pt, ptA), dist(pt, ptB), dist(ptA, ptB));
    const nARaw = cross(duA, dvA);
    const nBRaw = cross(duB, dvB);
    const nALen = len(nARaw);
    const nBLen = len(nBRaw);
    if (!(nALen > 1e-12 && nBLen > 1e-12)) continue;

    const nA = scale(nARaw, senseA / nALen);
    const nB = scale(nBRaw, senseB / nBLen);
    const cosAng = clamp(dot(nA, nB), -1, 1);
    const angleRad = Math.acos(cosAng);
    const angleDeg = angleRad * RAD_TO_DEG;

    let curvFirst: number | null = null;
    let curvSecond: number | null = null;
    let curvJump: number | null = null;

    if (angleDeg <= g1TolDeg && len(edgeDeriv) > 1e-12) {
      const edgeTan = unit(edgeDeriv);
      const nAvg = unit(add(nA, nB));
      const transverse = cross(nAvg, edgeTan);
      if (len(transverse) > 1e-12) {
        const dirPerp = unit(transverse);
        const kA = signedOutwardNormalCurvature(surfA, senseA, uvA[0], uvA[1], dirPerp, getPreparedD2(prepA));
        const kB = signedOutwardNormalCurvature(surfB, senseB, uvB[0], uvB[1], dirPerp, getPreparedD2(prepB));
        if (kA && kB) {
          curvFirst = kA.kappa;
          curvSecond = kB.kappa;
          curvJump = Math.abs(kA.kappa - kB.kappa);
          maxCurvJump = maxCurvJump === null ? curvJump : Math.max(maxCurvJump, curvJump);
        }
      }
    }

    if (gap > maxGap) maxGap = gap;
    if (angleRad > maxAngleRad) maxAngleRad = angleRad;

    samples.push({
      parameter: param,
      point: pt,
      positionGapMM: gap,
      tangentAngleRad: angleRad,
      tangentAngleDeg: angleDeg,
      curvatureFirstPerMM: curvFirst,
      curvatureSecondPerMM: curvSecond,
      curvatureJumpPerMM: curvJump,
    });
  }

  if (samples.length === 0) {
    return makeUnsupported('derivative-unavailable');
  }

  const maxAngleDeg = maxAngleRad * RAD_TO_DEG;

  // Consult exact native pcurve continuity lazily only when sampled curvature was unavailable on a tangent-candidate edge.
  if (maxCurvJump === null && maxAngleDeg <= g1TolDeg) {
    const nativeMeasured = measureBrepEdgeContinuity(brep, edge.id, { curvature: true });
    if (
      nativeMeasured.status === 'measured'
      && nativeMeasured.curvature?.status === 'measured'
    ) {
      maxCurvJump = nativeMeasured.curvature.maximumDifference;
    }
  }

  const isG0 = maxGap <= g0TolMM;
  const isG1 = isG0 && maxAngleDeg <= g1TolDeg;
  const isG2 = isG1 && maxCurvJump !== null && maxCurvJump <= g2TolPerMM;
  const achievedLevel: EdgeContinuityLevel = isG2 ? 'G2' : isG1 ? 'G1' : isG0 ? 'G0' : 'none';

  const curvText = maxCurvJump !== null ? `, max Δκ ${maxCurvJump.toFixed(4)} /mm` : '';
  const summaryPrefix = achievedLevel === 'G2'
    ? 'G2 curvature-continuous'
    : achievedLevel === 'G1'
      ? 'G1 tangent-continuous'
      : achievedLevel === 'G0'
        ? 'G0 positional (sharp edge)'
        : 'Discontinuous (> G0 gap)';

  return {
    edgeId: edge.id,
    ...(edge.name ? { edgeName: edge.name } : {}),
    adjacentFaces,
    achievedLevel,
    isG0,
    isG1,
    isG2,
    sampleCount: samples.length,
    maxPositionGapMM: maxGap,
    maxTangentAngleRad: maxAngleRad,
    maxTangentAngleDeg: maxAngleDeg,
    maxCurvatureJumpPerMM: maxCurvJump,
    samples,
    diagnosticSummary: `${summaryPrefix} (max gap ${maxGap.toFixed(4)} mm, max tangent ${maxAngleDeg.toFixed(3)}°${curvText})`,
  };
}

/**
 * Inspect geometric continuity (`G0` position, `G1` tangent normal angle, and `G2` transverse
 * normal curvature jump) across a B-Rep edge between its two adjacent smooth faces.
 */
export function checkEdgeContinuity(
  brep: Brep,
  edgeId: string,
  options: EdgeContinuityCheckOptions = {},
): EdgeContinuityCheckResult {
  return checkEdgeContinuityInternal(brep, edgeId, options);
}

/**
 * Batch-inspect edge continuity across multiple edges of the same B-Rep, sharing pre-validated
 * surface evaluators across adjacent edges to avoid redundant `validateSurface`/`validateKnots`.
 */
export function checkBrepEdgesContinuityBatch(
  brep: Brep,
  edgeIds: readonly string[],
  options: EdgeContinuityCheckOptions = {},
): EdgeContinuityCheckResult[] {
  const index = buildBrepDiagnosticsIndex(brep);
  const surfaceCache = new Map<Surface, PreparedSurfaceEval>();
  const results: EdgeContinuityCheckResult[] = new Array(edgeIds.length);
  for (let i = 0; i < edgeIds.length; i++) {
    results[i] = checkEdgeContinuityInternal(brep, edgeIds[i], options, index, surfaceCache);
  }
  return results;
}
