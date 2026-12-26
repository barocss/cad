// #1576: Class-A Surfacing — G2/G3 Curve & Surface Continuity Analysis, Beta-Constraint G1/G2/G3
// Curve & Surface Matching, Curvature Comb, Zebra Highlight Diagnostics, and Energy-Minimizing Fairing.
import { KernelError } from '../../core/barocss-error.js';
import { curveDomain, surfaceDomain, validateCurve, validateSurface } from '../../core/math.js';
import { evaluateCurveD2, evaluateSurfaceD2 } from '../../core/second-derivatives.js';
import { add, cross, dot, len, scale, sub, unit, dist, addScaled, subScaled, clamp, dir3, neg, unitCross } from '../../core/vec3.js';
import type { Curve, Point, Surface } from '../../types.js';
import { evaluateCurveCurvature, evaluateSurfaceCurvature } from './local-curvature.js';

export type ClassAContinuityOrder = 'discontinuous' | 'G0' | 'G1' | 'G2' | 'G3';
export type TargetContinuityOrder = 'G0' | 'G1' | 'G2' | 'G3';
export type CurveEnd = 'start' | 'end';
export type SurfaceBoundaryEdge = 'u0' | 'u1' | 'v0' | 'v1';

export interface ClassAContinuityTolerances {
  /** Max G0 position gap in mm (default: 1e-3). */
  readonly positionTolMM?: number;
  /** Max G1 tangent/normal angular deviation in degrees (default: 0.1°). */
  readonly angleTolDeg?: number;
  /** Max G2 curvature vector / normal curvature difference in 1/mm (default: 1e-3). */
  readonly curvatureTolPerMM?: number;
  /** Max G3 curvature arc-length derivative difference in 1/mm^2 (default: 5e-3). */
  readonly curvatureDerivativeTolPerMM2?: number;
}

export interface CurveContinuityReport {
  readonly achievedOrder: ClassAContinuityOrder;
  readonly positionGapMM: number;
  readonly tangentAngleDeg: number;
  readonly curvatureA: number;
  readonly curvatureB: number;
  readonly curvatureDiffPerMM: number;
  readonly curvatureVectorDiffPerMM: number;
  readonly curvatureDerivativeDiffPerMM2: number;
}

export interface CurveMatchOptions {
  readonly refEnd?: CurveEnd;
  readonly targetEnd?: CurveEnd;
  readonly continuity: TargetContinuityOrder;
  /** Optional explicit tangent leg scale factor relative to reference tangent magnitude (default: preserves target's original first-leg length). */
  readonly tangentScale?: number;
  readonly tolerances?: ClassAContinuityTolerances;
}

export interface CurveMatchResult {
  readonly curve: Curve;
  readonly continuityBefore: CurveContinuityReport;
  readonly continuityAfter: CurveContinuityReport;
}

export interface SurfaceBoundaryStation {
  readonly fraction: number;
  /** Whether the two inward directions point to opposite sides of the seam at this station. */
  readonly opposedPatchSides: boolean;
  readonly pointA: Point;
  readonly pointB: Point;
  readonly positionGapMM: number;
  readonly normalAngleDeg: number;
  readonly normalCurvatureA: number;
  readonly normalCurvatureB: number;
  readonly normalCurvatureDiffPerMM: number;
  readonly curvatureDerivativeDiffPerMM2: number;
}

export interface SurfaceContinuityReport {
  readonly achievedOrder: ClassAContinuityOrder;
  readonly opposedPatchSides: boolean;
  readonly maxPositionGapMM: number;
  readonly maxNormalAngleDeg: number;
  readonly maxNormalCurvatureDiffPerMM: number;
  readonly maxCurvatureDerivativeDiffPerMM2: number;
  readonly stations: readonly SurfaceBoundaryStation[];
}

export interface SurfaceMatchOptions {
  readonly refEdge: SurfaceBoundaryEdge;
  readonly targetEdge: SurfaceBoundaryEdge;
  readonly continuity: TargetContinuityOrder;
  /** Reverse parameter order along target boundary to align with reference boundary (default: false). */
  readonly reverseTarget?: boolean;
  readonly tangentScale?: number;
  readonly tolerances?: ClassAContinuityTolerances;
}

export interface SurfaceMatchResult {
  readonly surface: Surface;
  readonly continuityBefore: SurfaceContinuityReport;
  readonly continuityAfter: SurfaceContinuityReport;
}

export interface CurvatureCombSample {
  readonly t: number;
  readonly point: Point;
  readonly tangent: Point;
  readonly curvatureVector: Point;
  readonly curvaturePerMM: number;
  readonly radiusMM: number | null;
  readonly combTip: Point;
}

export interface CurvatureCombResult {
  readonly samples: readonly CurvatureCombSample[];
  readonly maxCurvaturePerMM: number;
  readonly minCurvaturePerMM: number;
  readonly inflectionCount: number;
  readonly bendingEnergy: number;
}

export interface ZebraFieldOptions {
  readonly samplesU?: number;
  readonly samplesV?: number;
  /** Viewing direction unit vector (default: [0, 0, 1]). */
  readonly viewDirection?: Point;
  /** Stripe orientation axis (default: [0, 1, 0]). */
  readonly stripeAxis?: Point;
  /** Number of zebra stripe cycles across 180° (default: 12). */
  readonly stripeCount?: number;
}

export interface ZebraSample {
  readonly u: number;
  readonly v: number;
  readonly point: Point;
  readonly normal: Point;
  readonly reflected: Point;
  readonly stripePhase: number;
  readonly isLightBand: boolean;
  readonly meanCurvaturePerMM: number;
  readonly gaussianCurvaturePerMM2: number;
}

export interface ZebraFieldResult {
  readonly samplesU: number;
  readonly samplesV: number;
  readonly samples: readonly ZebraSample[];
  readonly maxMeanCurvaturePerMM: number;
  readonly maxAbsGaussianCurvaturePerMM2: number;
  readonly bendingEnergy: number;
}

export interface SurfaceFairingOptions {
  /** Number of fairing iterations (default: 20). */
  readonly iterations?: number;
  /** Step relaxation factor in (0, 0.5] (default: 0.25). */
  readonly stepFactor?: number;
  /** Fidelity weight pulling poles back toward original positions (default: 0.05; 0 = pure thin-plate fairing). */
  readonly fidelityWeight?: number;
  /** Boundary continuity to strictly preserve by locking outer control-point rings ('G0' locks 1, 'G1' locks 2, 'G2' locks 3; default: 'G1'). */
  readonly preserveContinuity?: 'G0' | 'G1' | 'G2';
}

export interface SurfaceFairingResult {
  readonly surface: Surface;
  readonly energyBefore: number;
  readonly energyAfter: number;
  readonly energyReductionPct: number;
  readonly maxDisplacementMM: number;
}

// ---- Curve Derivative & Reversal Helpers ----

function reverseCurveParam(curve: Curve): Curve {
  const [a, b] = curveDomain(curve);
  const knots = curve.knots.map(k => a + b - k).reverse();
  const controlPoints = [...curve.controlPoints].reverse().map(p => [p[0], p[1], p[2]] as Point);
  const weights = [...curve.weights].reverse();
  return { ...curve, knots, controlPoints, weights };
}

function isNonRationalClamped(curve: Curve): boolean {
  const p = curve.degree;
  const n = curve.controlPoints.length;
  if (!curve.weights.every(w => Math.abs(w - 1) <= 1e-12)) return false;
  const a = curve.knots[p];
  const b = curve.knots[n];
  for (let i = 0; i <= p; i++) {
    if (Math.abs(curve.knots[i] - a) > 1e-12) return false;
    if (Math.abs(curve.knots[n + i] - b) > 1e-12) return false;
  }
  return true;
}

/**
 * Evaluates exact 0th, 1st, 2nd, and 3rd parametric derivatives at the start (t = a) of a curve.
 * Uses exact B-spline difference recurrence for non-rational clamped curves and interior finite
 * differences on evaluateCurveD2 otherwise.
 */
function curveEndpointDerivativesAtStart(curve: Curve): {
  readonly p: Point;
  readonly d1: Point;
  readonly d2: Point;
  readonly d3: Point;
} {
  const [a, b] = curveDomain(curve);
  const d2Res = evaluateCurveD2(curve, a);
  if (isNonRationalClamped(curve)) {
    const deg = curve.degree;
    const pts = curve.controlPoints;
    const U = curve.knots;
    const d1Span = U[deg + 1] - a;
    const p0_1: Point = deg >= 1 && d1Span > 0 ? scale(sub(pts[1], pts[0]), deg / d1Span) : [0, 0, 0];
    if (deg < 2) return { p: d2Res.point, d1: p0_1, d2: [0, 0, 0], d3: [0, 0, 0] };
    const d2Span = U[deg + 2] - a;
    const p1_1: Point = d2Span > 0 ? scale(sub(pts[2], pts[1]), deg / d2Span) : [0, 0, 0];
    const p0_2: Point = scale(sub(p1_1, p0_1), (deg - 1) / d1Span);
    if (deg < 3) return { p: d2Res.point, d1: p0_1, d2: p0_2, d3: [0, 0, 0] };
    const d3Span = U[deg + 3] - a;
    const p2_1: Point = d3Span > 0 ? scale(sub(pts[3], pts[2]), deg / d3Span) : [0, 0, 0];
    const p1_2: Point = scale(sub(p2_1, p1_1), (deg - 1) / d2Span);
    const p0_3: Point = scale(sub(p1_2, p0_2), (deg - 2) / d1Span);
    return { p: d2Res.point, d1: p0_1, d2: p0_2, d3: p0_3 };
  }

  // General rational fallback: 2nd-order forward difference on exact D2
  const h = Math.min(1e-4, (b - a) * 1e-3);
  const c0 = d2Res.secondDerivative;
  const c1 = evaluateCurveD2(curve, a + h).secondDerivative;
  const c2 = evaluateCurveD2(curve, a + 2 * h).secondDerivative;
  const d3: Point = [
    (-3 * c0[0] + 4 * c1[0] - c2[0]) / (2 * h),
    (-3 * c0[1] + 4 * c1[1] - c2[1]) / (2 * h),
    (-3 * c0[2] + 4 * c1[2] - c2[2]) / (2 * h),
  ];
  return { p: d2Res.point, d1: d2Res.derivative, d2: d2Res.secondDerivative, d3 };
}

/**
 * Computes exact geometric differential invariants (unit tangent T, curvature vector kappa,
 * and arc-length derivative of curvature vector d(kappa)/ds) from (d1, d2, d3).
 */
function geometricInvariantsFromD3(d1: Point, d2: Point, d3: Point): {
  readonly speed: number;
  readonly tangent: Point;
  readonly curvatureVec: Point;
  readonly curvatureMag: number;
  readonly dKappaDs: Point;
} {
  const v = len(d1);
  if (!(v > 1e-12)) {
    return { speed: 0, tangent: [1, 0, 0], curvatureVec: [0, 0, 0], curvatureMag: 0, dKappaDs: [0, 0, 0] };
  }
  const T = scale(d1, 1 / v);
  const vPrime = dot(d2, T);
  const v2 = v * v;
  const kappa = scale(subScaled(d2, T, vPrime), 1 / v2);
  const k2 = dot(kappa, kappa);
  const kMag = Math.sqrt(k2);

  const rem = subScaled(d3, kappa, 3 * v * vPrime);
  const remPerp = subScaled(rem, T, dot(rem, T));
  const dKappaDsPerp = scale(remPerp, 1 / (v2 * v));
  const dKappaDs = subScaled(dKappaDsPerp, T, k2);

  return { speed: v, tangent: T, curvatureVec: kappa, curvatureMag: kMag, dKappaDs };
}

function resolveTolerances(t?: ClassAContinuityTolerances): Required<ClassAContinuityTolerances> {
  const result = {
    positionTolMM: t?.positionTolMM ?? 1e-3,
    angleTolDeg: t?.angleTolDeg ?? 0.1,
    curvatureTolPerMM: t?.curvatureTolPerMM ?? 1e-3,
    curvatureDerivativeTolPerMM2: t?.curvatureDerivativeTolPerMM2 ?? 5e-3,
  };
  if (Object.values(result).some(v => !Number.isFinite(v) || v < 0)) {
    throw new KernelError('Class-A continuity tolerances must be finite and nonnegative');
  }
  return result;
}

function countInRange(value: number, minimum: number, maximum: number, label: string): number {
  if (!Number.isFinite(value) || value > maximum) {
    throw new KernelError(`Class-A ${label} must be finite and no greater than ${maximum}`);
  }
  return Math.max(minimum, Math.floor(value));
}

function classifyOrder(
  posGap: number,
  angleDeg: number,
  curvDiff: number,
  dCurvDiff: number,
  tol: Required<ClassAContinuityTolerances>,
): ClassAContinuityOrder {
  if (posGap > tol.positionTolMM) return 'discontinuous';
  if (angleDeg > tol.angleTolDeg) return 'G0';
  if (curvDiff > tol.curvatureTolPerMM) return 'G1';
  if (dCurvDiff > tol.curvatureDerivativeTolPerMM2) return 'G2';
  return 'G3';
}

// ---- 1. Curve G0/G1/G2/G3 Continuity Analysis & Matching ----

/**
 * Analyzes geometric continuity (G0, G1, G2, G3) at the junction of two NURBS/Bézier curves.
 * Aligns both curves into a common continuous traversal direction (A flowing into B) before
 * comparing tangent, curvature vector, and arc-length curvature derivative.
 */
export function analyzeCurveContinuity(
  curveA: Curve,
  curveB: Curve,
  options: { readonly endA?: CurveEnd; readonly endB?: CurveEnd; readonly tolerances?: ClassAContinuityTolerances } = {},
): CurveContinuityReport {
  validateCurve(curveA);
  validateCurve(curveB);
  const endA = options.endA ?? 'end';
  const endB = options.endB ?? 'start';
  const tol = resolveTolerances(options.tolerances);

  const aWork = endA === 'end' ? reverseCurveParam(curveA) : curveA;
  const bWork = endB === 'end' ? reverseCurveParam(curveB) : curveB;

  const daRaw = curveEndpointDerivativesAtStart(aWork);
  const da = {
    p: daRaw.p,
    d1: neg(daRaw.d1),
    d2: daRaw.d2,
    d3: neg(daRaw.d3),
  };
  const db = curveEndpointDerivativesAtStart(bWork);

  const invA = geometricInvariantsFromD3(da.d1, da.d2, da.d3);
  const invB = geometricInvariantsFromD3(db.d1, db.d2, db.d3);

  const positionGapMM = dist(da.p, db.p);
  const cosAng = clamp(dot(invA.tangent, invB.tangent), -1, 1);
  const tangentAngleDeg = invA.speed === 0 || invB.speed === 0
    ? Infinity : Math.acos(cosAng) * (180 / Math.PI);
  const curvatureDiffPerMM = Math.abs(invA.curvatureMag - invB.curvatureMag);
  const curvatureVectorDiffPerMM = dist(invA.curvatureVec, invB.curvatureVec);
  const curvatureDerivativeDiffPerMM2 = dist(invA.dKappaDs, invB.dKappaDs);

  const achievedOrder = classifyOrder(
    positionGapMM,
    tangentAngleDeg,
    curvatureVectorDiffPerMM,
    curvatureDerivativeDiffPerMM2,
    tol,
  );

  return {
    achievedOrder,
    positionGapMM,
    tangentAngleDeg,
    curvatureA: invA.curvatureMag,
    curvatureB: invB.curvatureMag,
    curvatureDiffPerMM,
    curvatureVectorDiffPerMM,
    curvatureDerivativeDiffPerMM2,
  };
}

/**
 * Modifies the boundary control points of `targetCurve` (degree >= 2 for G2, >= 3 for G3,
 * non-rational clamped B-spline/Bézier) to match `refCurve` with exact G0, G1, G2, or G3
 * geometric continuity.
 */
export function matchCurveContinuity(
  refCurve: Curve,
  targetCurve: Curve,
  options: CurveMatchOptions,
): CurveMatchResult {
  validateCurve(refCurve);
  validateCurve(targetCurve);
  const refEnd = options.refEnd ?? 'end';
  const targetEnd = options.targetEnd ?? 'start';
  const order = options.continuity;

  if (!isNonRationalClamped(targetCurve)) {
    throw new KernelError('Class-A matchCurveContinuity requires a clamped non-rational B-spline or Bézier target curve');
  }
  const minDeg = order === 'G3' ? 3 : order === 'G2' ? 2 : 1;
  if (targetCurve.degree < minDeg || targetCurve.controlPoints.length < minDeg + 1) {
    throw new KernelError(`Class-A ${order} curve matching requires degree >= ${minDeg} and at least ${minDeg + 1} control points`);
  }

  const continuityBefore = analyzeCurveContinuity(refCurve, targetCurve, {
    endA: refEnd,
    endB: targetEnd,
    tolerances: options.tolerances,
  });

  const refWork = refEnd === 'end' ? reverseCurveParam(refCurve) : refCurve;
  const tgtWork = targetEnd === 'end' ? reverseCurveParam(targetCurve) : targetCurve;

  const rRaw = curveEndpointDerivativesAtStart(refWork);
  const rD1 = neg(rRaw.d1);
  const rD2 = rRaw.d2;
  const rD3 = neg(rRaw.d3);
  const refInv = geometricInvariantsFromD3(rD1, rD2, rD3);

  const origD = curveEndpointDerivativesAtStart(tgtWork);
  const pts: Point[] = tgtWork.controlPoints.map(p => [p[0], p[1], p[2]] as Point);
  const deg = tgtWork.degree;
  const U = tgtWork.knots;
  const a = U[deg];
  const d1Span = U[deg + 1] - a;
  const d2Span = deg >= 2 ? U[deg + 2] - a : 1;
  const d3Span = deg >= 3 ? U[deg + 3] - a : 1;

  // G0: Q0 = P_ref
  pts[0] = [rRaw.p[0], rRaw.p[1], rRaw.p[2]];

  if (order !== 'G0') {
    const origSpeed = len(origD.d1);
    const beta1 = options.tangentScale !== undefined
      ? Math.max(1e-4, options.tangentScale * refInv.speed)
      : Math.max(1e-4, origSpeed > 1e-6 ? origSpeed : refInv.speed);
    const qD1 = scale(refInv.tangent, beta1);
    pts[1] = addScaled(pts[0], qD1, d1Span / deg);

    if (order === 'G2' || order === 'G3') {
      const beta2 = dot(origD.d2, refInv.tangent);
      const qD2 = addScaled(scale(refInv.curvatureVec, beta1 * beta1), refInv.tangent, beta2);
      const p1_1 = addScaled(qD1, qD2, d1Span / (deg - 1));
      pts[2] = addScaled(pts[1], p1_1, d2Span / deg);

      if (order === 'G3') {
        const k2 = dot(refInv.curvatureVec, refInv.curvatureVec);
        const dKappaPerp = addScaled(refInv.dKappaDs, refInv.tangent, k2);
        const beta3 = dot(origD.d3, refInv.tangent);
        const qD3 = addScaled(addScaled(scale(dKappaPerp, beta1 * beta1 * beta1), refInv.curvatureVec, 3 * beta1 * beta2), refInv.tangent, beta3);
        const p1_2 = addScaled(qD2, qD3, d1Span / (deg - 2));
        const p2_1 = addScaled(p1_1, p1_2, d2Span / (deg - 1));
        pts[3] = addScaled(pts[2], p2_1, d3Span / deg);
      }
    }
  }

  let matched: Curve = { ...tgtWork, controlPoints: pts };
  if (targetEnd === 'end') matched = reverseCurveParam(matched);
  validateCurve(matched);

  const continuityAfter = analyzeCurveContinuity(refCurve, matched, {
    endA: refEnd,
    endB: targetEnd,
    tolerances: options.tolerances,
  });

  return { curve: matched, continuityBefore, continuityAfter };
}

// ---- 2. Surface Boundary G0/G1/G2/G3 Continuity Analysis & Matching ----

function surfaceIsoCurveAcrossBoundary(surface: Surface, edge: SurfaceBoundaryEdge, lineIdx: number): Curve {
  const nU = surface.controlPoints.length;
  const nV = surface.controlPoints[0].length;
  if (edge === 'u0' || edge === 'u1') {
    const j = clamp(lineIdx, 0, nV - 1);
    const curve: Curve = {
      kind: 'curve',
      id: `${surface.id}_isoU_${j}`,
      degree: surface.degreeU,
      knots: [...surface.knotsU],
      controlPoints: Array.from({ length: nU }, (_, i) => [...surface.controlPoints[i][j]] as Point),
      weights: Array.from({ length: nU }, (_, i) => surface.weights[i][j]),
    };
    return edge === 'u1' ? reverseCurveParam(curve) : curve;
  }
  const i = clamp(lineIdx, 0, nU - 1);
  const curve: Curve = {
    kind: 'curve',
    id: `${surface.id}_isoV_${i}`,
    degree: surface.degreeV,
    knots: [...surface.knotsV],
    controlPoints: Array.from({ length: nV }, (_, j) => [...surface.controlPoints[i][j]] as Point),
    weights: Array.from({ length: nV }, (_, j) => surface.weights[i][j]),
  };
  return edge === 'v1' ? reverseCurveParam(curve) : curve;
}

function boundaryUV(surface: Surface, edge: SurfaceBoundaryEdge, frac: number): [number, number] {
  const { u: [u0, u1], v: [v0, v1] } = surfaceDomain(surface);
  const f = clamp(frac, 0, 1);
  switch (edge) {
    case 'u0': return [u0, v0 + (v1 - v0) * f];
    case 'u1': return [u1, v0 + (v1 - v0) * f];
    case 'v0': return [u0 + (u1 - u0) * f, v0];
    case 'v1': return [u0 + (u1 - u0) * f, v1];
  }
}

/** Evaluates surface normal and cross-boundary normal curvature + its arc-length derivative at boundary station. */
function surfaceBoundaryJet(surface: Surface, edge: SurfaceBoundaryEdge, frac: number): {
  readonly point: Point;
  readonly normal: Point;
  readonly normalCurvature: number;
  readonly inwardConormal: Point;
  readonly dNormalCurvatureDs: number;
} {
  const { u: [u0, u1], v: [v0, v1] } = surfaceDomain(surface);
  const [u, v] = boundaryUV(surface, edge, frac);
  const d2 = evaluateSurfaceD2(surface, u, v);
  const n = unitCross(d2.du, d2.dv);

  const alongU = edge === 'u0' || edge === 'u1';
  const dirSign = (edge === 'u0' || edge === 'v0') ? 1 : -1;
  const dCross = alongU ? scale(d2.du, dirSign) : scale(d2.dv, dirSign);
  const seamVec = alongU ? d2.dv : d2.du;
  const seamTangent = unit(seamVec);
  const inwardConormal = subScaled(dCross, seamTangent, dot(dCross, seamTangent));

  // Evaluate true geometric normal curvature along the inward conormal direction w = alpha*r_u + beta*r_v
  // via the Second Fundamental Form, invariant to sheared/non-orthogonal NURBS parameterization (#4346).
  const evalConormalKn = (d: ReturnType<typeof evaluateSurfaceD2>): { kn: number; alpha: number; beta: number } => {
    const nLocal = unitCross(d.du, d.dv);
    const du2 = dot(d.du, d.du);
    const dv2 = dot(d.dv, d.dv);
    const duv = dot(d.du, d.dv);
    let alpha: number;
    let beta: number;
    if (alongU) {
      alpha = dirSign;
      beta = dv2 > 1e-24 ? -alpha * (duv / dv2) : 0;
    } else {
      beta = dirSign;
      alpha = du2 > 1e-24 ? -beta * (duv / du2) : 0;
    }
    const w = addScaled(scale(d.du, alpha), d.dv, beta);
    const w2 = Math.max(1e-24, dot(w, w));
    const d2w = addScaled(addScaled(scale(d.duu, alpha * alpha), d.duv, 2 * alpha * beta), d.dvv, beta * beta);
    return { kn: dot(nLocal, d2w) / w2, alpha, beta };
  };

  const { kn: kn0, alpha: a0, beta: b0 } = evalConormalKn(d2);

  const uSpan = u1 - u0;
  const vSpan = v1 - v0;
  const baseSpan = alongU ? uSpan : vSpan;
  const stepScale = Math.max(1, Math.hypot(a0, b0));
  const h = Math.min(1e-4, baseSpan * 1e-3) / stepScale;
  let uStep = u + a0 * h;
  let vStep = v + b0 * h;
  if (uStep < u0 || uStep > u1 || vStep < v0 || vStep > v1) {
    // At boundary corners where the sheared conormal steps outside the parametric box,
    // clamp gently inside the domain while preserving finite inward displacement.
    uStep = clamp(uStep, u0, u1);
    vStep = clamp(vStep, v0, v1);
    if (alongU && Math.abs(uStep - u) < 1e-12) uStep = clamp(u + dirSign * Math.min(1e-4, uSpan * 1e-3), u0, u1);
    if (!alongU && Math.abs(vStep - v) < 1e-12) vStep = clamp(v + dirSign * Math.min(1e-4, vSpan * 1e-3), v0, v1);
  }
  const d2Next = evaluateSurfaceD2(surface, uStep, vStep);
  const { kn: kn1 } = evalConormalKn(d2Next);
  const ds = Math.max(1e-12, dist(d2Next.point, d2.point));
  const dKnDs = (kn1 - kn0) / ds;

  return { point: d2.point, normal: n, normalCurvature: kn0, dNormalCurvatureDs: dKnDs, inwardConormal };
}

/**
 * Analyzes geometric continuity (G0, G1, G2, G3) along a shared boundary between two NURBS surfaces.
 */
export function analyzeSurfaceContinuity(
  surfaceA: Surface,
  surfaceB: Surface,
  options: {
    readonly edgeA: SurfaceBoundaryEdge;
    readonly edgeB: SurfaceBoundaryEdge;
    readonly reverseB?: boolean;
    readonly samples?: number;
    readonly tolerances?: ClassAContinuityTolerances;
  },
): SurfaceContinuityReport {
  validateSurface(surfaceA);
  validateSurface(surfaceB);
  const tol = resolveTolerances(options.tolerances);
  const count = countInRange(options.samples ?? 17, 3, 16_384, 'seam sample count');
  const revB = Boolean(options.reverseB);

  const stations: SurfaceBoundaryStation[] = [];
  let opposedPatchSides = true;
  let maxPositionGapMM = 0;
  let maxNormalAngleDeg = 0;
  let maxNormalCurvatureDiffPerMM = 0;
  let maxCurvatureDerivativeDiffPerMM2 = 0;

  for (let i = 0; i < count; i++) {
    const fracA = i / (count - 1);
    const fracB = revB ? 1 - fracA : fracA;
    const jA = surfaceBoundaryJet(surfaceA, options.edgeA, fracA);
    const jB = surfaceBoundaryJet(surfaceB, options.edgeB, fracB);

    const positionGapMM = dist(jA.point, jB.point);
    // Coplanar faces with parallel normals can still double back over the same patch.
    const opposed = dot(jA.inwardConormal, jB.inwardConormal) < -1e-9 * len(jA.inwardConormal) * len(jB.inwardConormal);
    opposedPatchSides &&= opposed;
    const nSign = dot(jA.normal, jB.normal) >= 0 ? 1 : -1;
    const cosAng = clamp(Math.abs(dot(jA.normal, jB.normal)), -1, 1);
    const normalAngleDeg = Math.acos(cosAng) * (180 / Math.PI);
    const knB = jB.normalCurvature * nSign;
    const normalCurvatureDiffPerMM = Math.abs(jA.normalCurvature - knB);
    const dKnB = -jB.dNormalCurvatureDs * nSign;
    const curvatureDerivativeDiffPerMM2 = Math.abs(jA.dNormalCurvatureDs - dKnB);

    if (positionGapMM > maxPositionGapMM) maxPositionGapMM = positionGapMM;
    if (normalAngleDeg > maxNormalAngleDeg) maxNormalAngleDeg = normalAngleDeg;
    if (normalCurvatureDiffPerMM > maxNormalCurvatureDiffPerMM) maxNormalCurvatureDiffPerMM = normalCurvatureDiffPerMM;
    if (curvatureDerivativeDiffPerMM2 > maxCurvatureDerivativeDiffPerMM2) maxCurvatureDerivativeDiffPerMM2 = curvatureDerivativeDiffPerMM2;

    stations.push({
      fraction: fracA,
      opposedPatchSides: opposed,
      pointA: jA.point,
      pointB: jB.point,
      positionGapMM,
      normalAngleDeg,
      normalCurvatureA: jA.normalCurvature,
      normalCurvatureB: knB,
      normalCurvatureDiffPerMM,
      curvatureDerivativeDiffPerMM2,
    });
  }

  const measuredOrder = classifyOrder(
    maxPositionGapMM,
    maxNormalAngleDeg,
    maxNormalCurvatureDiffPerMM,
    maxCurvatureDerivativeDiffPerMM2,
    tol,
  );

  return {
    achievedOrder: opposedPatchSides || measuredOrder === 'discontinuous' ? measuredOrder : 'G0',
    opposedPatchSides,
    maxPositionGapMM,
    maxNormalAngleDeg,
    maxNormalCurvatureDiffPerMM,
    maxCurvatureDerivativeDiffPerMM2,
    stations,
  };
}

/**
 * Matches cross-boundary control rows on compatible non-rational B-spline patches.
 * The aligned boundary must have the same degree and normalized knot basis.
 * The requested order is checked at boundary stations; this is not a global G2/G3 certificate.
 */
export function matchSurfaceBoundary(
  refSurface: Surface,
  targetSurface: Surface,
  options: SurfaceMatchOptions,
): SurfaceMatchResult {
  validateSurface(refSurface);
  validateSurface(targetSurface);

  const boundaryBasis = (surface: Surface, edge: SurfaceBoundaryEdge) => {
    const alongV = edge === 'u0' || edge === 'u1';
    const knots = alongV ? surface.knotsV : surface.knotsU;
    const degree = alongV ? surface.degreeV : surface.degreeU;
    const lo = knots[degree], hi = knots[knots.length - degree - 1];
    return { degree, knots: knots.map(k => (k - lo) / (hi - lo)) };
  };
  const refBasis = boundaryBasis(refSurface, options.refEdge);
  const targetBasis = boundaryBasis(targetSurface, options.targetEdge);
  const targetKnots = options.reverseTarget ? [...targetBasis.knots].reverse().map(k => 1 - k) : targetBasis.knots;
  if (refBasis.degree !== targetBasis.degree || refBasis.knots.length !== targetKnots.length
    || refBasis.knots.some((k, i) => !Number.isFinite(k) || !Number.isFinite(targetKnots[i]) || Math.abs(k - targetKnots[i]) > 1e-12)) {
    throw new KernelError('Class-A matchSurfaceBoundary requires a compatible along-seam boundary knot basis');
  }
  if ([refSurface, targetSurface].some(s => s.weights.some(row => row.some(w => Math.abs(w - 1) > 1e-12)))) {
    throw new KernelError('Class-A matchSurfaceBoundary currently requires non-rational reference and target surfaces');
  }
  const continuityBefore = analyzeSurfaceContinuity(refSurface, targetSurface, {
    edgeA: options.refEdge,
    edgeB: options.targetEdge,
    reverseB: options.reverseTarget,
    tolerances: options.tolerances,
  });

  const refCount = (options.refEdge === 'u0' || options.refEdge === 'u1')
    ? refSurface.controlPoints[0].length
    : refSurface.controlPoints.length;
  const tgtCount = (options.targetEdge === 'u0' || options.targetEdge === 'u1')
    ? targetSurface.controlPoints[0].length
    : targetSurface.controlPoints.length;

  if (refCount !== tgtCount) {
    throw new KernelError(
      `Class-A matchSurfaceBoundary requires matching boundary pole counts (ref=${refCount}, target=${tgtCount})`,
    );
  }
  if (options.tangentScale !== undefined && (!Number.isFinite(options.tangentScale) || !(options.tangentScale > 0))) {
    throw new KernelError('Class-A tangentScale must be a finite positive number');
  }

  const order = options.continuity;
  const minDeg = order === 'G3' ? 3 : order === 'G2' ? 2 : 1;
  const probeTgtIso = surfaceIsoCurveAcrossBoundary(targetSurface, options.targetEdge, 0);
  if (!isNonRationalClamped(probeTgtIso)) {
    throw new KernelError('Class-A matchSurfaceBoundary requires a clamped non-rational B-spline or Bézier target surface');
  }
  if (probeTgtIso.degree < minDeg || probeTgtIso.controlPoints.length < minDeg + 1) {
    throw new KernelError(
      `Class-A ${order} surface boundary matching requires cross-boundary degree >= ${minDeg} and at least ${minDeg + 1} control points`,
    );
  }

  const nU = targetSurface.controlPoints.length;
  const nV = targetSurface.controlPoints[0].length;
  const newCP: Point[][] = Array.from({ length: nU }, (_, i) =>
    Array.from({ length: nV }, (_, j) => [...targetSurface.controlPoints[i][j]] as Point),
  );

  // Couple cross-seam rows via a uniform along-seam Jacobian scale λ so S_tgt(u~, v) matches the
  // 3-jet of S_ref(u_ref + σ_ref * λ * u~, v) across all (u~, v) — preserving mixed twist S_uv and
  // variable Jacobian orientation on fan/trapezoidal/sheared non-orthogonal patches (#5210).
  const rowData = Array.from({ length: refCount }, (_, k) => {
    const tgtIdx = options.reverseTarget ? (tgtCount - 1 - k) : k;
    const refIso = surfaceIsoCurveAcrossBoundary(refSurface, options.refEdge, k);
    const tgtIso = surfaceIsoCurveAcrossBoundary(targetSurface, options.targetEdge, tgtIdx);
    const rRaw = curveEndpointDerivativesAtStart(refIso);
    const origD = curveEndpointDerivativesAtStart(tgtIso);
    return {
      tgtIdx,
      tgtIso,
      p: rRaw.p,
      d1: neg(rRaw.d1),
      d2: rRaw.d2,
      d3: neg(rRaw.d3),
      origSpeed: len(origD.d1),
    };
  });

  let sumRefSpeed = 0;
  let sumOrigSpeed = 0;
  for (let k = 0; k < refCount; k++) {
    sumRefSpeed += len(rowData[k].d1);
    sumOrigSpeed += rowData[k].origSpeed;
  }
  const lambda = options.tangentScale !== undefined
    ? options.tangentScale
    : (sumRefSpeed > 1e-12 && sumOrigSpeed > 1e-6 ? Math.max(1e-4, sumOrigSpeed / sumRefSpeed) : 1);

  const deg = probeTgtIso.degree;
  const U = probeTgtIso.knots;
  const a = U[deg];
  const d1Span = U[deg + 1] - a;
  const d2Span = deg >= 2 ? U[deg + 2] - a : 1;
  const d3Span = deg >= 3 ? U[deg + 3] - a : 1;

  for (let k = 0; k < refCount; k++) {
    const { tgtIdx, tgtIso, p, d1, d2, d3 } = rowData[k];
    const pts: Point[] = tgtIso.controlPoints.map(pt => [pt[0], pt[1], pt[2]] as Point);
    pts[0] = [p[0], p[1], p[2]];

    if (order !== 'G0') {
      const qD1 = scale(d1, lambda);
      pts[1] = addScaled(pts[0], qD1, d1Span / deg);
      if (order === 'G2' || order === 'G3') {
        const qD2 = scale(d2, lambda * lambda);
        const p1_1 = addScaled(qD1, qD2, d1Span / (deg - 1));
        pts[2] = addScaled(pts[1], p1_1, d2Span / deg);
        if (order === 'G3') {
          const qD3 = scale(d3, lambda * lambda * lambda);
          const p1_2 = addScaled(qD2, qD3, d1Span / (deg - 2));
          const p2_1 = addScaled(p1_1, p1_2, d2Span / (deg - 1));
          pts[3] = addScaled(pts[2], p2_1, d3Span / deg);
        }
      }
    }

    const restoredPts = (options.targetEdge === 'u1' || options.targetEdge === 'v1')
      ? [...pts].reverse()
      : pts;

    if (options.targetEdge === 'u0' || options.targetEdge === 'u1') {
      for (let i = 0; i < nU; i++) newCP[i][tgtIdx] = restoredPts[i];
    } else {
      for (let j = 0; j < nV; j++) newCP[tgtIdx][j] = restoredPts[j];
    }
  }

  const matchedSurface: Surface = { ...targetSurface, controlPoints: newCP };
  validateSurface(matchedSurface);

  const continuityAfter = analyzeSurfaceContinuity(refSurface, matchedSurface, {
    edgeA: options.refEdge,
    edgeB: options.targetEdge,
    reverseB: options.reverseTarget,
    tolerances: options.tolerances,
  });

  const rank: readonly ClassAContinuityOrder[] = ['discontinuous', 'G0', 'G1', 'G2', 'G3'];
  if (rank.indexOf(continuityAfter.achievedOrder) < rank.indexOf(options.continuity)) {
    throw new KernelError(`Class-A surface match did not reach ${options.continuity} at the checked stations (got ${continuityAfter.achievedOrder})`);
  }
  return { surface: matchedSurface, continuityBefore, continuityAfter };
}

// ---- 3. Curvature Comb & Zebra Highlight Diagnostics ----

/**
 * Nudges an exact C0/C1 interior knot parameter (`degree - multiplicity < 2`) into the wider adjacent
 * open elementary knot span so second-derivative evaluation computes a well-defined span-interior limit (#5210).
 */
function safeKnotParam(knots: readonly number[], degree: number, count: number, param: number): number {
  const left = knots[degree], right = knots[count];
  if (!(param > left && param < right)) return param;
  let mult = 0, prev = left, next = right;
  for (let i = 0; i < knots.length; i++) {
    const k = knots[i];
    if (k === param) mult++;
    else if (k < param && k > prev) prev = k;
    else if (k > param && k < next) next = k;
  }
  if (mult === 0 || degree - mult >= 2) return param;
  const spanR = next - param, spanL = param - prev;
  if (spanR >= spanL && spanR > 0) {
    const d = Math.max(1e-9 * spanR, 64 * Number.EPSILON * Math.max(1, Math.abs(param), Math.abs(next)));
    return d < 0.5 * spanR ? param + d : 0.5 * (param + next);
  }
  const d = Math.max(1e-9 * spanL, 64 * Number.EPSILON * Math.max(1, Math.abs(param), Math.abs(prev)));
  return d < 0.5 * spanL ? param - d : 0.5 * (prev + param);
}

/**
 * Evaluates a Class-A curvature comb along a curve, reporting curvature extrema,
 * inflection point count, discrete bending energy, and 3D comb tip coordinates.
 */
export function sampleCurvatureComb(
  curve: Curve,
  options: { readonly samples?: number; readonly combScale?: number } = {},
): CurvatureCombResult {
  validateCurve(curve);
  const [t0, t1] = curveDomain(curve);
  const count = countInRange(options.samples ?? 41, 5, 16_384, 'comb sample count');
  const combScale = options.combScale ?? 10.0;
  if (!Number.isFinite(combScale) || !(combScale > 0)) {
    throw new KernelError('Class-A combScale must be a finite positive number');
  }

  const samples: CurvatureCombSample[] = [];
  let maxCurv = 0;
  let minCurv = Infinity;
  let bendingEnergy = 0;
  let inflectionCount = 0;
  let prevKVec: Point | null = null;
  let prevPt: Point | null = null;
  const nPoles = curve.controlPoints.length;

  for (let i = 0; i < count; i++) {
    const t = t0 + ((t1 - t0) * i) / (count - 1);
    const tEval = safeKnotParam(curve.knots, curve.degree, nPoles, t);
    const c = evaluateCurveCurvature(curve, tEval);
    const pt = c.derivatives.point;
    const k = c.curvaturePer;
    const kVec = c.curvatureVectorPer;
    const tip = addScaled(pt, kVec, combScale);

    if (k > maxCurv) maxCurv = k;
    if (k < minCurv) minCurv = k;
    if (prevPt) {
      const ds = dist(pt, prevPt);
      bendingEnergy += k * k * ds;
    }
    if (prevKVec && len(prevKVec) > 1e-6 && k > 1e-6 && dot(prevKVec, kVec) < 0) {
      inflectionCount++;
    }
    if (k > 1e-6) prevKVec = kVec;
    prevPt = pt;

    samples.push({
      t,
      point: pt,
      tangent: c.unitTangent,
      curvatureVector: kVec,
      curvaturePerMM: k,
      radiusMM: c.radius,
      combTip: tip,
    });
  }

  return {
    samples,
    maxCurvaturePerMM: maxCurv,
    minCurvaturePerMM: Number.isFinite(minCurv) ? minCurv : 0,
    inflectionCount,
    bendingEnergy,
  };
}

/**
 * Evaluates Class-A Zebra reflection stripe bands and principal/mean/Gaussian curvature maps
 * across a NURBS surface grid, plus total thin-plate bending energy ∫∫(k1^2 + k2^2) dA.
 */
export function evaluateZebraField(surface: Surface, options: ZebraFieldOptions = {}): ZebraFieldResult {
  validateSurface(surface);
  const { u: [u0, u1], v: [v0, v1] } = surfaceDomain(surface);
  const nu = countInRange(options.samplesU ?? 16, 4, 512, 'zebra U count');
  const nv = countInRange(options.samplesV ?? 16, 4, 512, 'zebra V count');
  const rawView = options.viewDirection ?? [0, 0, 1];
  const rawAxis = options.stripeAxis ?? [0, 1, 0];
  if (!rawView.every(Number.isFinite) || !(len(rawView) > 0)) {
    throw new KernelError('Class-A zebra viewDirection must be a finite nonzero vector');
  }
  if (!rawAxis.every(Number.isFinite) || !(len(rawAxis) > 0)) {
    throw new KernelError('Class-A zebra stripeAxis must be a finite nonzero vector');
  }
  const V = unit(rawView);
  const axis = unit(rawAxis);
  const stripeCount = options.stripeCount ?? 12;
  if (!Number.isFinite(stripeCount) || !(stripeCount > 0)) {
    throw new KernelError('Class-A stripeCount must be a finite positive number');
  }

  const duStep = (u1 - u0) / (nu - 1);
  const dvStep = (v1 - v0) / (nv - 1);
  const nPolesU = surface.controlPoints.length;
  const nPolesV = surface.controlPoints[0].length;
  const samples: ZebraSample[] = [];
  let maxMean = 0;
  let maxGauss = 0;
  let bendingEnergy = 0;

  for (let i = 0; i < nu; i++) {
    const u = u0 + duStep * i;
    const uEval = safeKnotParam(surface.knotsU, surface.degreeU, nPolesU, u);
    for (let j = 0; j < nv; j++) {
      const v = v0 + dvStep * j;
      const vEval = safeKnotParam(surface.knotsV, surface.degreeV, nPolesV, v);
      const c = evaluateSurfaceCurvature(surface, uEval, vEval);
      const N = c.unitNormal;
      const vn = dot(V, N);
      const R = dir3(scale(N, 2 * vn), V);
      const cosR = clamp(dot(R, axis), -1, 1);
      const angle = Math.acos(cosR);
      const stripePhase = (angle / Math.PI) * stripeCount;
      const isLightBand = Math.floor(stripePhase * 2) % 2 === 0;

      const mean = Math.abs(c.meanCurvaturePer);
      const gauss = Math.abs(c.gaussianCurvaturePer);
      if (mean > maxMean) maxMean = mean;
      if (gauss > maxGauss) maxGauss = gauss;

      const areaElem = len(cross(c.derivatives.du, c.derivatives.dv)) * duStep * dvStep;
      const [k1, k2] = c.principalCurvaturesPer;
      bendingEnergy += (k1 * k1 + k2 * k2) * areaElem;

      samples.push({
        u,
        v,
        point: c.derivatives.point,
        normal: N,
        reflected: R,
        stripePhase,
        isLightBand,
        meanCurvaturePerMM: c.meanCurvaturePer,
        gaussianCurvaturePerMM2: c.gaussianCurvaturePer,
      });
    }
  }

  return {
    samplesU: nu,
    samplesV: nv,
    samples,
    maxMeanCurvaturePerMM: maxMean,
    maxAbsGaussianCurvaturePerMM2: maxGauss,
    bendingEnergy,
  };
}

// ---- 4. Energy-Minimizing Class-A Surface Fairing ----

function discreteBendingEnergy(cp: readonly (readonly Point[])[]): number {
  const nU = cp.length;
  const nV = cp[0].length;
  let energy = 0;
  for (let i = 0; i < nU; i++) {
    for (let j = 0; j < nV; j++) {
      if (i > 0 && i + 1 < nU) {
        const d = subScaled(add(cp[i - 1][j], cp[i + 1][j]), cp[i][j], 2);
        energy += dot(d, d);
      }
      if (j > 0 && j + 1 < nV) {
        const d = subScaled(add(cp[i][j - 1], cp[i][j + 1]), cp[i][j], 2);
        energy += dot(d, d);
      }
      if (i > 0 && i + 1 < nU && j > 0 && j + 1 < nV) {
        const tw = sub(add(cp[i + 1][j + 1], cp[i - 1][j - 1]), add(cp[i + 1][j - 1], cp[i - 1][j + 1]));
        energy += 0.25 * dot(tw, tw);
      }
    }
  }
  return energy;
}

/**
 * Smooths interior control points of a NURBS surface by minimizing discrete 4th-order thin-plate
 * bending and mixed-twist energy while strictly locking boundary rings to preserve G0, G1, or G2 continuity.
 */
export function fairSurface(surface: Surface, options: SurfaceFairingOptions = {}): SurfaceFairingResult {
  validateSurface(surface);
  const iters = countInRange(options.iterations ?? 20, 1, 10_000, 'fairing iteration count');
  const rawStep = options.stepFactor ?? 0.22;
  if (!Number.isFinite(rawStep) || !(rawStep > 0)) {
    throw new KernelError('Class-A fairing stepFactor must be a finite positive number');
  }
  const alpha = clamp(rawStep, 0.01, 0.45);
  const fidelity = options.fidelityWeight ?? 0.05;
  if (!Number.isFinite(fidelity) || fidelity < 0) {
    throw new KernelError('Class-A fairing fidelityWeight must be a finite nonnegative number');
  }
  const lockRings = options.preserveContinuity === 'G2' ? 3 : options.preserveContinuity === 'G0' ? 1 : 2;

  const nU = surface.controlPoints.length;
  const nV = surface.controlPoints[0].length;
  const worldOrig = surface.controlPoints;
  // Centroid-shift before fairing iterations so thin-plate smoothing is exact far from the world origin.
  let cx = 0, cy = 0, cz = 0;
  const totalPts = nU * nV;
  for (let i = 0; i < nU; i++) {
    for (let j = 0; j < nV; j++) {
      const p = worldOrig[i][j];
      cx += p[0];
      cy += p[1];
      cz += p[2];
    }
  }
  const centroid: Point = [cx / totalPts, cy / totalPts, cz / totalPts];
  const orig: Point[][] = Array.from({ length: nU }, (_, i) =>
    Array.from({ length: nV }, (_, j) => sub(worldOrig[i][j], centroid)),
  );
  let cur: Point[][] = Array.from({ length: nU }, (_, i) =>
    Array.from({ length: nV }, (_, j) => [orig[i][j][0], orig[i][j][1], orig[i][j][2]] as Point),
  );

  const wFid = 13 * fidelity;
  const fidelityEnergy = (cp: readonly (readonly Point[])[]): number => {
    if (wFid === 0) return 0;
    let sum = 0;
    for (let i = lockRings; i < nU - lockRings; i++) {
      for (let j = lockRings; j < nV - lockRings; j++) {
        const d = sub(cp[i][j], orig[i][j]);
        sum += dot(d, d);
      }
    }
    return wFid * sum;
  };

  const energyBefore = discreteBendingEnergy(cur);
  let curObj = energyBefore;

  const uDiff = (cp: readonly (readonly Point[])[], a: number, b: number): Point =>
    subScaled(add(cp[a - 1][b], cp[a + 1][b]), cp[a][b], 2);
  const vDiff = (cp: readonly (readonly Point[])[], a: number, b: number): Point =>
    subScaled(add(cp[a][b - 1], cp[a][b + 1]), cp[a][b], 2);
  const twistDiff = (cp: readonly (readonly Point[])[], a: number, b: number): Point =>
    sub(add(cp[a + 1][b + 1], cp[a - 1][b - 1]), add(cp[a + 1][b - 1], cp[a - 1][b + 1]));

  for (let it = 0; it < iters; it++) {
    const grad: Point[][] = Array.from({ length: nU }, () =>
      Array.from({ length: nV }, () => [0, 0, 0] as Point),
    );
    const diag: number[][] = Array.from({ length: nU }, () => new Array<number>(nV).fill(1));
    let maxGrad2 = 0;

    for (let i = lockRings; i < nU - lockRings; i++) {
      for (let j = lockRings; j < nV - lockRings; j++) {
        let gx = 0, gy = 0, gz = 0, d = wFid;
        // Exact ∂(1/2 E_bend)/∂P_{i,j} across U-bending, V-bending, and mixed-twist stencils (#5210).
        if (i - 1 >= 1) {
          const u = uDiff(cur, i - 1, j);
          gx += u[0]; gy += u[1]; gz += u[2]; d += 1;
        }
        if (i >= 1 && i + 1 < nU) {
          const u = uDiff(cur, i, j);
          gx -= 2 * u[0]; gy -= 2 * u[1]; gz -= 2 * u[2]; d += 4;
        }
        if (i + 1 <= nU - 2) {
          const u = uDiff(cur, i + 1, j);
          gx += u[0]; gy += u[1]; gz += u[2]; d += 1;
        }
        if (j - 1 >= 1) {
          const v = vDiff(cur, i, j - 1);
          gx += v[0]; gy += v[1]; gz += v[2]; d += 1;
        }
        if (j >= 1 && j + 1 < nV) {
          const v = vDiff(cur, i, j);
          gx -= 2 * v[0]; gy -= 2 * v[1]; gz -= 2 * v[2]; d += 4;
        }
        if (j + 1 <= nV - 2) {
          const v = vDiff(cur, i, j + 1);
          gx += v[0]; gy += v[1]; gz += v[2]; d += 1;
        }
        for (const [di, dj, sgn] of [[-1, -1, 0.25], [1, 1, 0.25], [-1, 1, -0.25], [1, -1, -0.25]] as const) {
          const a = i + di, b = j + dj;
          if (a >= 1 && a + 1 < nU && b >= 1 && b + 1 < nV) {
            const tw = twistDiff(cur, a, b);
            gx += sgn * tw[0]; gy += sgn * tw[1]; gz += sgn * tw[2]; d += 0.25;
          }
        }
        if (wFid > 0) {
          gx += wFid * (cur[i][j][0] - orig[i][j][0]);
          gy += wFid * (cur[i][j][1] - orig[i][j][1]);
          gz += wFid * (cur[i][j][2] - orig[i][j][2]);
        }
        grad[i][j] = [gx, gy, gz];
        diag[i][j] = d;
        const g2 = gx * gx + gy * gy + gz * gz;
        if (g2 > maxGrad2) maxGrad2 = g2;
      }
    }
    if (!(maxGrad2 > 1e-24)) break;

    let step = 2 * alpha;
    let accepted = false;
    while (step > 1e-9) {
      const next: Point[][] = Array.from({ length: nU }, (_, i) =>
        Array.from({ length: nV }, (_, j) => [cur[i][j][0], cur[i][j][1], cur[i][j][2]] as Point),
      );
      for (let i = lockRings; i < nU - lockRings; i++) {
        for (let j = lockRings; j < nV - lockRings; j++) {
          const s = step / diag[i][j];
          const g = grad[i][j];
          next[i][j] = [
            cur[i][j][0] - s * g[0],
            cur[i][j][1] - s * g[1],
            cur[i][j][2] - s * g[2],
          ];
        }
      }
      const nextObj = discreteBendingEnergy(next) + fidelityEnergy(next);
      if (nextObj <= curObj) {
        cur = next;
        curObj = nextObj;
        accepted = true;
        break;
      }
      step *= 0.5;
    }
    if (!accepted) break;
  }

  let maxDisplacementMM = 0;
  for (let i = 0; i < nU; i++) {
    for (let j = 0; j < nV; j++) {
      const d = dist(cur[i][j], orig[i][j]);
      if (d > maxDisplacementMM) maxDisplacementMM = d;
    }
  }

  const worldCur: Point[][] = Array.from({ length: nU }, (_, i) =>
    Array.from({ length: nV }, (_, j) => {
      const locked = i < lockRings || i >= nU - lockRings || j < lockRings || j >= nV - lockRings;
      if (locked) {
        const p = worldOrig[i][j];
        return [p[0], p[1], p[2]] as Point;
      }
      return add(cur[i][j], centroid);
    }),
  );
  const faired: Surface = { ...surface, controlPoints: worldCur };
  validateSurface(faired);
  const energyAfter = discreteBendingEnergy(cur);
  const energyReductionPct = energyBefore > 1e-12 ? ((energyBefore - energyAfter) / energyBefore) * 100 : 0;

  return {
    surface: faired,
    energyBefore,
    energyAfter,
    energyReductionPct,
    maxDisplacementMM,
  };
}
