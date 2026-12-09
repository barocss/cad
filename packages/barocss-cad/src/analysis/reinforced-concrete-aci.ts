/**
 * Wave 33 Item 1 (#2455): ACI 318-19 Reinforced Concrete Flexural & Shear Beam Design.
 *
 * Implements ACI 318-19 SI metric ultimate strength design:
 *   - Whitney rectangular stress block depth a, neutral axis c = a / beta_1
 *   - Net tensile steel strain eps_t, section classification & ACI Table 21.2.2 phi_f
 *   - Nominal & design flexural capacity (M_n, phi*M_n) and minimum steel ratio check
 *   - One-way concrete + stirrup shear capacity phi*(V_c + V_s), V_s_max cap & max stirrup spacing
 */

export type RcSectionBehavior = 'tension-controlled' | 'transition' | 'compression-controlled';

export interface RcBeamAciInput {
  /** Beam web width b (mm). */
  readonly widthMM: number;
  /** Effective depth d from extreme compression fiber to tension steel centroid (mm). */
  readonly effectiveDepthMM: number;
  /** Concrete 28-day specified compressive strength f'_c (MPa, e.g. 28). */
  readonly concreteFcMPa: number;
  /** Longitudinal tension reinforcement yield strength f_y (MPa, e.g. 420). */
  readonly steelFyMPa: number;
  /** Area of longitudinal tension steel A_s (mm^2). */
  readonly tensionSteelAreaMM2: number;
  /** Applied factored bending moment M_u (kN·m, >= 0). */
  readonly factoredMomentKNm: number;
  /** Applied factored shear force V_u (kN, >= 0). */
  readonly factoredShearKN: number;
  /** Area of shear stirrup legs within spacing s, A_v (mm^2, default 0). */
  readonly stirrupAreaMM2?: number;
  /** Stirrup center-to-center spacing s (mm, required when stirrupAreaMM2 > 0). */
  readonly stirrupSpacingMM?: number;
  /** Stirrup steel yield strength f_yt (MPa, default steelFyMPa). */
  readonly stirrupFyMPa?: number;
  /** Concrete lightweight modification factor lambda (default 1.0 normalweight). */
  readonly lightweightLambda?: number;
}

export interface RcBeamAciResult {
  readonly beta1: number;
  readonly steelRatioRho: number;
  readonly minSteelAreaMM2: number;
  readonly meetsMinSteel: boolean;
  readonly stressBlockDepthMM: number;
  readonly neutralAxisDepthMM: number;
  readonly netTensileStrain: number;
  readonly behavior: RcSectionBehavior;
  readonly phiFlexure: number;
  readonly nominalMomentKNm: number;
  readonly designMomentCapacityKNm: number;
  readonly flexuralUtilization: number;
  readonly flexurePass: boolean;
  readonly concreteShearVcKN: number;
  readonly stirrupShearVsKN: number;
  readonly maxStirrupShearVsMaxKN: number;
  readonly designShearCapacityKN: number;
  readonly shearUtilization: number;
  readonly maxAllowedStirrupSpacingMM: number;
  readonly stirrupSpacingPass: boolean;
  readonly shearPass: boolean;
  readonly overallPass: boolean;
}

const ES_MPA = 200000;
const EPS_CU = 0.003;
const PHI_SHEAR = 0.75;

export function evaluateRcBeamAci318(input: RcBeamAciInput): RcBeamAciResult {
  const b = input.widthMM;
  const d = input.effectiveDepthMM;
  const fc = input.concreteFcMPa;
  const fy = input.steelFyMPa;
  const as = input.tensionSteelAreaMM2;
  const mu = input.factoredMomentKNm;
  const vu = input.factoredShearKN;
  const av = input.stirrupAreaMM2 ?? 0;
  const fyt = input.stirrupFyMPa ?? fy;
  const lambda = input.lightweightLambda ?? 1.0;

  if (b <= 0 || d <= 0) throw new Error('widthMM and effectiveDepthMM must be positive');
  if (fc <= 0 || fy <= 0 || fyt <= 0) throw new Error('concreteFcMPa and steel yield strengths must be positive');
  if (as <= 0) throw new Error('tensionSteelAreaMM2 must be positive');
  if (mu < 0 || vu < 0) throw new Error('factoredMomentKNm and factoredShearKN must be >= 0');
  if (av < 0) throw new Error('stirrupAreaMM2 must be >= 0');
  if (lambda <= 0 || lambda > 1) throw new Error('lightweightLambda must be in (0, 1]');

  // ACI 318-19 Table 22.2.2.4.3 beta_1 (SI)
  const beta1 = fc <= 28 ? 0.85 : Math.max(0.65, 0.85 - (0.05 * (fc - 28)) / 7);

  // Whitney rectangular stress block equilibrium: 0.85 * f'_c * b * a = A_s * f_y
  const a = (as * fy) / (0.85 * fc * b);
  const c = a / beta1;
  const epsT = EPS_CU * ((d - c) / c);
  const epsTy = fy / ES_MPA;

  let behavior: RcSectionBehavior;
  let phiFlexure: number;
  if (epsT >= epsTy + 0.003) {
    behavior = 'tension-controlled';
    phiFlexure = 0.9;
  } else if (epsT <= epsTy) {
    behavior = 'compression-controlled';
    phiFlexure = 0.65;
  } else {
    behavior = 'transition';
    phiFlexure = 0.65 + 0.25 * ((epsT - epsTy) / 0.003);
  }

  const steelRatioRho = as / (b * d);
  // ACI 318-19 §9.6.1.2 (SI)
  const minSteelAreaMM2 = Math.max((0.25 * Math.sqrt(fc)) / fy, 1.4 / fy) * b * d;
  const meetsMinSteel = as >= minSteelAreaMM2;

  const nominalMomentKNm = as * fy * (d - a / 2) * 1e-6;
  const designMomentCapacityKNm = phiFlexure * nominalMomentKNm;
  const flexuralUtilization = designMomentCapacityKNm > 0 ? mu / designMomentCapacityKNm : Infinity;
  const flexurePass = mu <= designMomentCapacityKNm && meetsMinSteel && epsT >= 0.004;

  // One-way shear capacity (ACI 318-19 §22.5, SI)
  const sqrtFc = Math.sqrt(fc);
  const concreteShearVcKN = 0.17 * lambda * sqrtFc * b * d * 1e-3;
  const maxStirrupShearVsMaxKN = 0.66 * sqrtFc * b * d * 1e-3;

  let stirrupShearVsKN = 0;
  let maxAllowedStirrupSpacingMM = Math.min(d / 2, 600);
  let stirrupSpacingPass = true;

  if (av > 0) {
    const s = input.stirrupSpacingMM;
    if (s === undefined || s <= 0) {
      throw new Error('stirrupSpacingMM must be positive when stirrupAreaMM2 > 0');
    }
    const rawVs = ((av * fyt * d) / s) * 1e-3;
    stirrupShearVsKN = Math.min(rawVs, maxStirrupShearVsMaxKN);
    const highShearThreshold = 0.33 * sqrtFc * b * d * 1e-3;
    maxAllowedStirrupSpacingMM = rawVs <= highShearThreshold ? Math.min(d / 2, 600) : Math.min(d / 4, 300);
    stirrupSpacingPass = s <= maxAllowedStirrupSpacingMM && rawVs <= maxStirrupShearVsMaxKN;
  }

  const designShearCapacityKN = PHI_SHEAR * (concreteShearVcKN + stirrupShearVsKN);
  const shearUtilization = designShearCapacityKN > 0 ? vu / designShearCapacityKN : Infinity;
  const shearPass = vu <= designShearCapacityKN && stirrupSpacingPass;

  return {
    beta1,
    steelRatioRho,
    minSteelAreaMM2,
    meetsMinSteel,
    stressBlockDepthMM: a,
    neutralAxisDepthMM: c,
    netTensileStrain: epsT,
    behavior,
    phiFlexure,
    nominalMomentKNm,
    designMomentCapacityKNm,
    flexuralUtilization,
    flexurePass,
    concreteShearVcKN,
    stirrupShearVsKN,
    maxStirrupShearVsMaxKN,
    designShearCapacityKN,
    shearUtilization,
    maxAllowedStirrupSpacingMM,
    stirrupSpacingPass,
    shearPass,
    overallPass: flexurePass && shearPass,
  };
}
