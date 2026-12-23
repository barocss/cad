// Structural Stability — Eccentric Column Secant Formula,
// P-Delta Beam-Column Magnification & AISC 360 / Timoshenko Lateral-Torsional Buckling (LTB).
//
// Reference formulation: AISC 360-22 Ch. F2 & Timoshenko & Gere, Theory of Elastic Stability.

import { assertAllFiniteFields } from '../internal/validation.js';

export interface EccentricColumnSecantSpec {
  /** Cross-sectional area A in mm^2. */
  readonly areaMM2: number;
  /** Bending moment of inertia I about the buckling axis in mm^4. */
  readonly inertiaMM4: number;
  /** Distance c from neutral axis to extreme compressed fiber in mm. */
  readonly extremeFiberDistanceMM: number;
  /** Unbraced column length L in mm. */
  readonly lengthMM: number;
  /** Effective length factor K (default: 1.0 pinned-pinned; 2.0 fixed-free, 0.7 fixed-pinned, 0.5 fixed-fixed). */
  readonly endConditionK?: number;
  /** Axial load eccentricity e from centroidal axis in mm (>= 0). */
  readonly eccentricityMM: number;
  /** Applied compressive axial load P in Newtons (> 0). */
  readonly axialLoadN: number;
  readonly elasticModulusMPa: number;
  readonly yieldStrengthMPa: number;
}

export interface EccentricColumnSecantResult {
  readonly effectiveLengthMM: number;
  readonly radiusOfGyrationMM: number;
  readonly slendernessRatio: number;
  /** Dimensionless eccentricity ratio e*c / r_g^2. */
  readonly eccentricityRatio: number;
  /** Concentric Euler critical buckling load P_cr in Newtons. */
  readonly eulerBucklingLoadN: number;
  /** P-Delta second-order moment magnification factor 1 / (1 - P / P_cr). */
  readonly momentMagnificationB1: number;
  /** Peak Secant compressive stress sigma_max in MPa (Infinity if P >= P_cr). */
  readonly maxCompressiveStressMPa: number;
  /** Midpoint lateral bowing deflection delta_max = e * (sec(phi) - 1) in mm. */
  readonly maxLateralDeflectionMM: number;
  /** Exact nonlinear eccentric load P_yield (N) causing first fiber yield sigma_max === Sy. */
  readonly maxAllowableEccentricLoadN: number;
  /** Nonlinear load safety factor P_yield / P (preferred over stress ratio for eccentric columns). */
  readonly loadSafetyFactor: number;
  readonly stressRatioSyOverSigmaMax: number;
  readonly isElasticallyBuckled: boolean;
}

/**
 * Evaluates an eccentrically loaded column via the exact Secant formula, solving both
 * peak fiber stress / lateral bowing deflection and the exact nonlinear yield load P_yield.
 */
export function analyzeEccentricColumnSecant(
  spec: EccentricColumnSecantSpec,
): EccentricColumnSecantResult {
  assertAllFiniteFields(spec, 'analyzeEccentricColumnSecant');
  const A = spec.areaMM2;
  const I = spec.inertiaMM4;
  const c = spec.extremeFiberDistanceMM;
  const L = spec.lengthMM;
  const K = spec.endConditionK ?? 1.0;
  const e = spec.eccentricityMM;
  const P = spec.axialLoadN;
  const E = spec.elasticModulusMPa;
  const Sy = spec.yieldStrengthMPa;

  if (!(A > 0) || !(I > 0) || !(c > 0) || !(L > 0) || !(K > 0) || !(e >= 0) || !(P > 0) || !(E > 0) || !(Sy > 0)) {
    throw new RangeError('EccentricColumnSecantSpec requires strictly positive section/material/load parameters and eccentricityMM >= 0.');
  }

  const Le = K * L;
  const rg = Math.sqrt(I / A);
  const sr = Le / rg;
  const eccRatio = (e * c) / (rg * rg);
  const pCr = (Math.PI * Math.PI * E * I) / (Le * Le);

  const secantStress = (loadN: number): number => {
    if (loadN >= pCr) return Infinity;
    const phi = 0.5 * sr * Math.sqrt(loadN / (E * A));
    const cosPhi = Math.cos(phi);
    if (cosPhi <= 1e-12) return Infinity;
    return (loadN / A) * (1 + eccRatio / cosPhi);
  };

  const isElasticallyBuckled = P >= pCr;
  let maxStress: number;
  let maxDefl: number;
  let b1: number;

  if (isElasticallyBuckled) {
    maxStress = Infinity;
    maxDefl = Infinity;
    b1 = Infinity;
  } else {
    const phi = 0.5 * sr * Math.sqrt(P / (E * A));
    const secPhi = 1 / Math.cos(phi);
    maxStress = (P / A) * (1 + eccRatio * secPhi);
    maxDefl = e * (secPhi - 1);
    b1 = 1 / (1 - P / pCr);
  }

  // Exact bisection for nonlinear load P_yield where secantStress(P_yield) === Sy
  let lo = 0;
  let hi = Math.min(Sy * A, pCr * (1 - 1e-9));
  if (e <= 1e-12) {
    lo = hi;
  } else {
    for (let iter = 0; iter < 60; iter++) {
      const mid = 0.5 * (lo + hi);
      if (secantStress(mid) <= Sy) lo = mid;
      else hi = mid;
    }
  }
  const maxAllowableEccentricLoadN = 0.5 * (lo + hi);

  return {
    effectiveLengthMM: Le,
    radiusOfGyrationMM: rg,
    slendernessRatio: sr,
    eccentricityRatio: eccRatio,
    eulerBucklingLoadN: pCr,
    momentMagnificationB1: b1,
    maxCompressiveStressMPa: maxStress,
    maxLateralDeflectionMM: maxDefl,
    maxAllowableEccentricLoadN,
    loadSafetyFactor: maxAllowableEccentricLoadN / P,
    stressRatioSyOverSigmaMax: Number.isFinite(maxStress) && maxStress > 1e-12 ? Sy / maxStress : 0,
    isElasticallyBuckled,
  };
}

// ---------------------------------------------------------------------------
// AISC 360-22 Ch. F2 / Timoshenko I-Beam Lateral-Torsional Buckling (LTB)
// ---------------------------------------------------------------------------

export interface LateralTorsionalBucklingSpec {
  /** Overall doubly-symmetric I-beam section depth d in mm. */
  readonly sectionDepthMM: number;
  /** Flange width bf in mm. */
  readonly flangeWidthMM: number;
  /** Flange thickness tf in mm. */
  readonly flangeThicknessMM: number;
  /** Web thickness tw in mm. */
  readonly webThicknessMM: number;
  /** Laterally unbraced compression-flange length Lb in mm. */
  readonly unbracedLengthMM: number;
  readonly elasticModulusMPa: number;
  /** Shear modulus G in MPa (default: E / (2 * 1.3)). */
  readonly shearModulusMPa?: number;
  readonly yieldStrengthMPa: number;
  /** Moment-gradient modification factor Cb >= 1.0 (default: 1.0 uniform moment). */
  readonly momentGradientFactorCb?: number;
  /** Optional factored applied bending moment Mu in N*mm for capacity safety factor. */
  readonly appliedMomentNmm?: number;
}

export interface LateralTorsionalBucklingResult {
  readonly areaMM2: number;
  readonly strongInertiaIxMM4: number;
  readonly weakInertiaIyMM4: number;
  readonly sectionModulusSxMM3: number;
  readonly plasticModulusZxMM3: number;
  readonly torsionalConstantJMM4: number;
  readonly warpingConstantCwMM6: number;
  /** Plastic moment capacity Mp = Sy * Zx in N*mm. */
  readonly plasticMomentMpNmm: number;
  /** AISC 360-22 limiting unbraced lengths Lp (plastic) and Lr (inelastic/elastic transition) in mm. */
  readonly limitingLengthLpMM: number;
  readonly limitingLengthLrMM: number;
  /** Exact Timoshenko elastic LTB critical moment Mcr in N*mm. */
  readonly elasticCriticalMomentMcrNmm: number;
  /** AISC 360-22 nominal flexural strength Mn in N*mm (capped at Mp). */
  readonly nominalFlexuralStrengthMnNmm: number;
  readonly ltbZone: 'plastic-yielding' | 'inelastic-ltb' | 'elastic-ltb';
  readonly safetyFactor: number;
}

/**
 * Evaluates doubly-symmetric I-beam Lateral-Torsional Buckling (LTB) per Timoshenko & AISC 360-22 Ch. F2,
 * computing St. Venant J, warping constant Cw, Lp/Lr limits, elastic Mcr, and nominal capacity Mn.
 */
export function analyzeLateralTorsionalBuckling(
  spec: LateralTorsionalBucklingSpec,
): LateralTorsionalBucklingResult {
  assertAllFiniteFields(spec, 'analyzeLateralTorsionalBuckling');
  const d = spec.sectionDepthMM;
  const bf = spec.flangeWidthMM;
  const tf = spec.flangeThicknessMM;
  const tw = spec.webThicknessMM;
  const Lb = spec.unbracedLengthMM;
  const E = spec.elasticModulusMPa;
  const G = spec.shearModulusMPa ?? E / 2.6;
  const Sy = spec.yieldStrengthMPa;
  const Cb = spec.momentGradientFactorCb ?? 1.0;

  if (!(d > 2 * tf) || !(bf > tw) || !(tf > 0) || !(tw > 0) || !(Lb > 0) || !(E > 0) || !(G > 0) || !(Sy > 0) || !(Cb >= 1.0)) {
    throw new RangeError('LateralTorsionalBucklingSpec has invalid I-beam geometry, material constants, or Cb < 1.');
  }

  const hw = d - 2 * tf;
  const ho = d - tf;
  const A = 2 * bf * tf + hw * tw;
  const Ix = (bf * Math.pow(d, 3) - (bf - tw) * Math.pow(hw, 3)) / 12;
  const Sx = (2 * Ix) / d;
  const Zx = bf * tf * ho + 0.25 * tw * hw * hw;
  const Iy = (2 * tf * Math.pow(bf, 3) + hw * Math.pow(tw, 3)) / 12;
  const ry = Math.sqrt(Iy / A);
  const J = (2 * bf * Math.pow(tf, 3) + ho * Math.pow(tw, 3)) / 3;
  const Cw = (Iy * ho * ho) / 4;

  const Mp = Sy * Zx;
  const Lp = 1.76 * ry * Math.sqrt(E / Sy);

  const elasticMcrAt = (L: number, cbVal: number): number => {
    const term1 = E * Iy * G * J;
    const term2 = Math.pow((Math.PI * E) / L, 2) * Iy * Cw;
    return cbVal * (Math.PI / L) * Math.sqrt(term1 + term2);
  };

  // Solve Lr where elasticMcr(Lr, Cb = 1.0) === 0.7 * Sy * Sx (AISC 360 F2-6)
  const targetMr = 0.7 * Sy * Sx;
  let loL = Lp;
  let hiL = Math.max(Lp * 2, 1000);
  while (elasticMcrAt(hiL, 1.0) > targetMr && hiL < 1e7) hiL *= 2;
  for (let i = 0; i < 60; i++) {
    const mid = 0.5 * (loL + hiL);
    if (elasticMcrAt(mid, 1.0) > targetMr) loL = mid;
    else hiL = mid;
  }
  const Lr = 0.5 * (loL + hiL);

  const Mcr = elasticMcrAt(Lb, Cb);

  let ltbZone: LateralTorsionalBucklingResult['ltbZone'];
  let Mn: number;
  if (Lb <= Lp) {
    ltbZone = 'plastic-yielding';
    Mn = Mp;
  } else if (Lb <= Lr) {
    ltbZone = 'inelastic-ltb';
    Mn = Math.min(Mp, Cb * (Mp - (Mp - targetMr) * ((Lb - Lp) / Math.max(1e-9, Lr - Lp))));
  } else {
    ltbZone = 'elastic-ltb';
    Mn = Math.min(Mp, Mcr);
  }

  const safetyFactor = spec.appliedMomentNmm !== undefined && Math.abs(spec.appliedMomentNmm) > 1e-12
    ? Mn / Math.abs(spec.appliedMomentNmm)
    : Infinity;

  return {
    areaMM2: A,
    strongInertiaIxMM4: Ix,
    weakInertiaIyMM4: Iy,
    sectionModulusSxMM3: Sx,
    plasticModulusZxMM3: Zx,
    torsionalConstantJMM4: J,
    warpingConstantCwMM6: Cw,
    plasticMomentMpNmm: Mp,
    limitingLengthLpMM: Lp,
    limitingLengthLrMM: Lr,
    elasticCriticalMomentMcrNmm: Mcr,
    nominalFlexuralStrengthMnNmm: Mn,
    ltbZone,
    safetyFactor,
  };
}
