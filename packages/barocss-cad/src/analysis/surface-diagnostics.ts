// Class-A B-Rep Surface Curvature, Zebra Reflection & Edge G0/G1/G2 Continuity Diagnostics (Track C2 / v0.5.0).
// Deterministic, zero-WASM surface & edge quality inspection over any manifold B-Rep face or edge.
import { BrepError, type Brep, type BrepCoedge, type BrepFace } from '../brep/brep-core.js';
import { planar } from '../brep/brep-tessellate.js';
import { measureBrepEdgeContinuity } from '../brep/edge-continuity.js';
import { curveD1Evaluator, surfaceD1Evaluator } from '../core/derivatives.js';
import { curveDomain, evaluateCurve, evaluateSurface, surfaceDomain } from '../core/math.js';
import { evaluateSurfaceD2 } from '../core/second-derivatives.js';
import { add, cross, dist, dot, len, scale, sub, unit } from '../core/vec3.js';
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
): { readonly point: Point; readonly normal: Point; readonly kappa: number } | null {
  try {
    const su = nudgeOffSingularInteriorKnot(surface.knotsU, surface.degreeU, u, Math.max(1, surface.degreeU - 1));
    const sv = nudgeOffSingularInteriorKnot(surface.knotsV, surface.degreeV, v, Math.max(1, surface.degreeV - 1));
    const d2 = evaluateSurfaceD2(surface, su, sv);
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
      const normal = senseSign === 1 ? c.unitNormal : scale(c.unitNormal, -1);

      // Zebra reflection vector R = 2(N·V)N - V and normalized stripe phase in [0, 1)
      const ndv = dot(normal, viewUnit);
      const reflected = unit(sub(scale(normal, 2 * ndv), viewUnit));
      const cosStripe = Math.max(-1, Math.min(1, dot(reflected, axisUnit)));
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

  const sampleIsoComb = (alongU: boolean): SurfaceCurvatureCombSample[] => {
    const out: SurfaceCurvatureCombSample[] = [];
    const [p0, p1] = alongU ? dom.u : dom.v;
    for (let i = 0; i < combSamples; i++) {
      const frac = i / (combSamples - 1);
      const param = p0 + (p1 - p0) * frac;
      const u = alongU ? param : uMid;
      const v = alongU ? vMid : param;
      try {
        const d2 = evaluateSurfaceD2(surface, u, v);
        const dir = alongU ? d2.du : d2.dv;
        const measured = signedOutwardNormalCurvature(surface, senseSign, u, v, dir);
        if (measured) {
          const absCurv = Math.abs(measured.kappa);
          out.push({
            parameter: param,
            point: measured.point,
            normal: measured.normal,
            curvaturePerMM: measured.kappa,
            radiusMM: absCurv > 1e-12 ? 1 / absCurv : null,
            combTip: add(measured.point, scale(measured.normal, measured.kappa * combScaleMM)),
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

/**
 * Nudge parameter `t` away from an exact interior knot of multiplicity >= `minMult`
 * (e.g. C0 interior knots for D1 where `minMult = degree`, or C1/C0 knots for D2 where `minMult = degree - 1`)
 * so one-sided derivatives evaluate cleanly without throwing in `basisD1`/`basisD2` (#4569).
 */
function nudgeOffSingularInteriorKnot(
  knots: readonly number[],
  degree: number,
  t: number,
  minMult: number,
): number {
  if (degree < 1 || minMult < 1 || knots.length <= 2 * (degree + 1)) return t;
  const lo = knots[degree];
  const hi = knots[knots.length - 1 - degree];
  const span = hi - lo;
  if (!(span > 0)) return t;
  const tol = Math.max(1e-11, span * 1e-9);
  const start = degree + 1;
  const end = knots.length - 1 - degree;
  let i = start;
  while (i < end) {
    const val = knots[i];
    let j = i + 1;
    while (j < end && Math.abs(knots[j] - val) <= tol) j++;
    const mult = j - i;
    if (mult >= minMult && val > lo + tol && val < hi - tol && Math.abs(t - val) <= tol) {
      const prev = knots[i - 1];
      const next = knots[j];
      const leftW = val - prev;
      const rightW = next - val;
      const epsLeft = Math.min(span * 1e-6, leftW * 0.25);
      const epsRight = Math.min(span * 1e-6, rightW * 0.25);
      if (epsLeft > tol) return val - epsLeft;
      if (epsRight > tol) return val + epsRight;
    }
    i = j;
  }
  return t;
}

/** Fast deterministic closest-point UV inversion on a NURBS surface (coarse grid + damped Gauss-Newton). */
function projectPointOnSurface(surface: Surface, target: Point, seed?: readonly [number, number]): readonly [number, number] {
  const dom = surfaceDomain(surface);
  const u0 = dom.u[0], u1 = dom.u[1], v0 = dom.v[0], v1 = dom.v[1];
  const d1 = surfaceD1Evaluator(surface);

  let bestU = u0;
  let bestV = v0;
  let bestDist2 = Infinity;

  if (seed) {
    const p = evaluateSurface(surface, seed[0], seed[1]);
    const r = sub(p, target);
    bestDist2 = dot(r, r);
    bestU = seed[0];
    bestV = seed[1];
  }

  // Always do a small grid probe if no tight seed is available
  if (bestDist2 > 1e-4) {
    const N = 8;
    for (let i = 0; i <= N; i++) {
      const u = u0 + ((u1 - u0) * i) / N;
      for (let j = 0; j <= N; j++) {
        const v = v0 + ((v1 - v0) * j) / N;
        const p = evaluateSurface(surface, u, v);
        const r = sub(p, target);
        const d2 = dot(r, r);
        if (d2 < bestDist2) {
          bestDist2 = d2;
          bestU = u;
          bestV = v;
        }
      }
    }
  }

  let u = bestU;
  let v = bestV;
  for (let iter = 0; iter < 16; iter++) {
    const su = nudgeOffSingularInteriorKnot(surface.knotsU, surface.degreeU, u, surface.degreeU);
    const sv = nudgeOffSingularInteriorKnot(surface.knotsV, surface.degreeV, v, surface.degreeV);
    const ev = d1(su, sv);
    const r = sub(ev.point, target);
    const curD2 = dot(r, r);
    if (curD2 <= 1e-24) break;
    const j00 = dot(ev.du, ev.du);
    const j01 = dot(ev.du, ev.dv);
    const j11 = dot(ev.dv, ev.dv);
    const g0 = dot(ev.du, r);
    const g1 = dot(ev.dv, r);
    const det = j00 * j11 - j01 * j01;
    if (!(det > 1e-24)) break;
    const du = -(j11 * g0 - j01 * g1) / det;
    const dv = -(-j01 * g0 + j00 * g1) / det;
    let step = 1;
    let accepted = false;
    for (let ls = 0; ls < 6; ls++) {
      const nu = Math.max(u0, Math.min(u1, u + step * du));
      const nv = Math.max(v0, Math.min(v1, v + step * dv));
      const np = evaluateSurface(surface, nu, nv);
      const nr = sub(np, target);
      if (dot(nr, nr) < curD2) {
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

function faceOfCoedge(brep: Brep, coedge: BrepCoedge): BrepFace | undefined {
  const loop = brep.loops.find(l => l.id === coedge.loop);
  if (!loop) return undefined;
  return brep.faces.find(f => f.id === loop.face);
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
  const edge = brep.edges.find(e => e.id === edgeId) ?? brep.edges.find(e => e.name === edgeId);
  if (!edge) {
    throw new BrepError('INPUT', `checkEdgeContinuity: no edge matching "${edgeId}"`);
  }

  const sampleCount = clampInt(options.samples ?? 9, 3, 128, 'samples');
  const g0TolMM = options.g0ToleranceMM ?? DEFAULT_G0_TOL_MM;
  const g1TolDeg = options.g1ToleranceDeg ?? DEFAULT_G1_TOL_DEG;
  const g2TolPerMM = options.g2TolerancePerMM ?? DEFAULT_G2_TOL_PER_MM;

  const coedges = brep.coedges.filter(c => c.edge === edge.id);
  const faces = coedges
    .map(c => faceOfCoedge(brep, c))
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

  // Consult exact native pcurve continuity when available for cross-checking high-precision G2 fillets.
  const nativeMeasured = measureBrepEdgeContinuity(brep, edge.id, { curvature: true });
  const surfA = faceA.surface;
  const surfB = faceB.surface;
  const senseA: 1 | -1 = faceA.sense === 'reversed' ? -1 : 1;
  const senseB: 1 | -1 = faceB.sense === 'reversed' ? -1 : 1;
  const pcurveA = coedges[0].pcurve;
  const pcurveB = coedges[1].pcurve;
  const [t0, t1] = curveDomain(edge.curve);
  const edgeD1 = curveD1Evaluator(edge.curve);
  const d1A = surfaceD1Evaluator(surfA);
  const d1B = surfaceD1Evaluator(surfB);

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
    const ed = edgeD1(param);
    const pt = ed.point;

    const resolveUv = (surf: Surface, pcurve: typeof pcurveA, sense: BrepCoedge['sense'], seed: readonly [number, number] | undefined): readonly [number, number] => {
      if (pcurve) {
        const [p0, p1] = curveDomain(pcurve);
        const q = evaluateCurve(pcurve, p0 + (p1 - p0) * (sense === 'forward' ? evalFrac : 1 - evalFrac));
        const cand: readonly [number, number] = [q[0], q[1]];
        try {
          if (dist(pt, evaluateSurface(surf, cand[0], cand[1])) <= g0TolMM) return cand;
        } catch {
          // Fall back to direct closest-point surface projection when pcurve parameterization differs from edge.
        }
      }
      return projectPointOnSurface(surf, pt, seed);
    };
    const uvA = resolveUv(surfA, pcurveA, coedges[0].sense, seedA);
    const uvB = resolveUv(surfB, pcurveB, coedges[1].sense, seedB);
    seedA = uvA;
    seedB = uvB;

    const uA = nudgeOffSingularInteriorKnot(surfA.knotsU, surfA.degreeU, uvA[0], surfA.degreeU);
    const vA = nudgeOffSingularInteriorKnot(surfA.knotsV, surfA.degreeV, uvA[1], surfA.degreeV);
    const uB = nudgeOffSingularInteriorKnot(surfB.knotsU, surfB.degreeU, uvB[0], surfB.degreeU);
    const vB = nudgeOffSingularInteriorKnot(surfB.knotsV, surfB.degreeV, uvB[1], surfB.degreeV);
    const evA = d1A(uA, vA);
    const evB = d1B(uB, vB);
    const gap = Math.max(dist(pt, evA.point), dist(pt, evB.point), dist(evA.point, evB.point));
    const nARaw = cross(evA.du, evA.dv);
    const nBRaw = cross(evB.du, evB.dv);
    const nALen = len(nARaw);
    const nBLen = len(nBRaw);
    if (!(nALen > 1e-12 && nBLen > 1e-12)) continue;

    const nA = scale(nARaw, senseA / nALen);
    const nB = scale(nBRaw, senseB / nBLen);
    const cosAng = Math.max(-1, Math.min(1, dot(nA, nB)));
    const angleRad = Math.acos(cosAng);
    const angleDeg = angleRad * RAD_TO_DEG;

    let curvFirst: number | null = null;
    let curvSecond: number | null = null;
    let curvJump: number | null = null;

    if (angleDeg <= g1TolDeg && len(ed.derivative) > 1e-12) {
      const edgeTan = unit(ed.derivative);
      const nAvg = unit(add(nA, nB));
      const transverse = cross(nAvg, edgeTan);
      if (len(transverse) > 1e-12) {
        const dirPerp = unit(transverse);
        const kA = signedOutwardNormalCurvature(surfA, senseA, uvA[0], uvA[1], dirPerp);
        const kB = signedOutwardNormalCurvature(surfB, senseB, uvB[0], uvB[1], dirPerp);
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

  // Prefer native exact pcurve curvature difference when it measured cleanly at even tighter tolerance.
  if (
    nativeMeasured.status === 'measured'
    && nativeMeasured.curvature?.status === 'measured'
    && maxCurvJump === null
  ) {
    maxCurvJump = nativeMeasured.curvature.maximumDifference;
  }

  const maxAngleDeg = maxAngleRad * RAD_TO_DEG;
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
