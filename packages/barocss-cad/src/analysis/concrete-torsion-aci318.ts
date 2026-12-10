/**
 * ACI 318-19 Reinforced Concrete Beam Combined Torsion & Shear Solver (Section 22.7)
 *
 * Benchmarks spBeam, ETABS & SAFE thin-walled space-truss torsion design:
 * - Threshold torsion phi*T_th and cracking torsion phi*T_cr (equilibrium vs compatibility)
 * - Enclosed stirrup centerline tube geometry A_oh, p_h, A_o = 0.85 * A_oh
 * - Solid cross-section web crushing interaction check (ACI 318-19 §22.7.7.1)
 * - Combined closed transverse stirrups (A_v + 2*A_t)/s & maximum spacing s_max
 * - Longitudinal torsional reinforcement A_l and minimum A_l,min (ACI 318-19 §9.6.4.3)
 */

export type ConcreteTorsionType = 'equilibrium' | 'compatibility';

export interface ConcreteTorsionInput {
  /** Beam web width b_w (mm) */
  widthMm: number;
  /** Beam overall depth h (mm) */
  depthMm: number;
  /** Effective flexural depth d (mm) */
  effectiveDepthMm: number;
  /** Cover from outer concrete face to closed stirrup centerline c_0 (mm, e.g. 45) */
  stirrupCenterlineCoverMm: number;
  /** Specified concrete compressive strength f'_c (MPa) */
  fcMpa: number;
  /** Transverse closed stirrup yield strength f_yt (MPa, <= 420 per ACI 318-19) */
  fytMpa: number;
  /** Longitudinal torsional reinforcement yield strength f_y (MPa, <= 420 per ACI 318-19) */
  fyMpa: number;
  /** Factored shear demand V_u (kN) */
  factoredShearKn: number;
  /** Factored torsional moment demand T_u (kN*m) */
  factoredTorsionKnM: number;
  /** Equilibrium (non-redistributable) vs compatibility (capped at phi*T_cr) torsion */
  torsionType?: ConcreteTorsionType;
  /** Lightweight concrete modification factor lambda (default 1.0 for normalweight) */
  lambdaFactor?: number;
  /** Space-truss compression strut angle theta (degrees, 30..60, default 45) */
  strutAngleDeg?: number;
}

export interface ConcreteTorsionResult {
  /** Gross area A_cp (mm^2) and perimeter p_cp (mm) */
  acpMm2: number;
  pcpMm: number;
  /** Area enclosed by centerline of outermost closed stirrup A_oh (mm^2) & perimeter p_h (mm) */
  aohMm2: number;
  phMm: number;
  /** Gross area enclosed by shear flow path A_o = 0.85 * A_oh (mm^2) */
  aoMm2: number;
  /** Factored threshold torsion phi * T_th (kN*m) */
  phiThresholdTorsionKnM: number;
  /** Factored cracking torsion phi * T_cr (kN*m) */
  phiCrackingTorsionKnM: number;
  /** Governing design torsion T_u,design (kN*m, capped at phi*T_cr for compatibility torsion) */
  designTorsionKnM: number;
  /** True when T_u > phi * T_th and torsional reinforcement is mandatory */
  torsionRequired: boolean;
  /** Concrete nominal shear capacity V_c (kN) */
  concreteShearCapacityKn: number;
  /** Combined shear + torsion web stress demand LHS (MPa) */
  combinedWebStressMpa: number;
  /** ACI 318-19 §22.7.7.1 factored web crushing stress limit RHS (MPa) */
  webCrushingLimitMpa: number;
  /** Utilization ratio for web crushing (LHS / RHS) */
  webCrushingUtilization: number;
  /** True when cross-section dimensions prevent diagonal concrete web crushing */
  sectionAdequateAgainstCrushing: boolean;
  /** Required single-leg torsional closed stirrup area per mm A_t/s (mm^2/mm) */
  atOverSMm2PerMm: number;
  /** Required two-leg shear stirrup area per mm A_v/s (mm^2/mm) */
  avOverSMm2PerMm: number;
  /** Governing combined two-leg closed stirrup requirement (A_v + 2*A_t)/s (mm^2/mm) */
  combinedStirrupAreaPerMm: number;
  /** Maximum permitted closed stirrup spacing min(p_h/8, 300) (mm) */
  maxStirrupSpacingMm: number;
  /** Required longitudinal torsional reinforcement A_l (mm^2) */
  requiredLongitudinalSteelMm2: number;
  /** ACI 318-19 §9.6.4.3 minimum longitudinal torsional steel A_l,min (mm^2) */
  minLongitudinalSteelMm2: number;
  /** Governing longitudinal torsional steel to distribute around perimeter (mm^2) */
  governingLongitudinalSteelMm2: number;
}

const PHI_SHEAR_TORSION = 0.75;

/**
 * Designs and checks a solid rectangular reinforced concrete beam under combined
 * factored shear V_u and torsion T_u per ACI 318-19 Section 22.7.
 */
export function analyzeConcreteTorsionAci318(
  input: ConcreteTorsionInput
): ConcreteTorsionResult {
  const {
    widthMm: bw,
    depthMm: h,
    effectiveDepthMm: d,
    stirrupCenterlineCoverMm: c0,
    fcMpa: fc,
    fytMpa: fyt,
    fyMpa: fy,
    factoredShearKn: vuKn,
    factoredTorsionKnM: tuKnM,
    torsionType = 'equilibrium',
    lambdaFactor: lam = 1.0,
    strutAngleDeg = 45,
  } = input;

  if (bw <= 0 || h <= 0 || d <= 0 || d >= h || c0 <= 0) {
    throw new Error('Beam section geometry must be positive with d < h');
  }
  if (2 * c0 >= bw || 2 * c0 >= h) {
    throw new Error('Stirrup centerline cover 2*c0 must be smaller than beam width and depth');
  }
  if (fc <= 0 || fyt <= 0 || fy <= 0 || vuKn < 0 || tuKnM < 0) {
    throw new Error('Material strengths must be > 0 and factored loads must be >= 0');
  }
  if (strutAngleDeg < 30 || strutAngleDeg > 60) {
    throw new Error('ACI 318-19 §22.7.6.1.2 requires strut angle theta between 30 and 60 degrees');
  }

  const sqrtFc = Math.sqrt(fc);
  const acpMm2 = bw * h;
  const pcpMm = 2 * (bw + h);

  const x1 = bw - 2 * c0;
  const y1 = h - 2 * c0;
  const aohMm2 = x1 * y1;
  const phMm = 2 * (x1 + y1);
  const aoMm2 = 0.85 * aohMm2;

  const sectionFactor = (acpMm2 * acpMm2) / pcpMm; // mm^3
  const tThNmm = 0.083 * lam * sqrtFc * sectionFactor;
  const tCrNmm = 0.33 * lam * sqrtFc * sectionFactor;

  const phiThresholdTorsionKnM = (PHI_SHEAR_TORSION * tThNmm) / 1e6;
  const phiCrackingTorsionKnM = (PHI_SHEAR_TORSION * tCrNmm) / 1e6;

  const torsionRequired = tuKnM > phiThresholdTorsionKnM;
  const designTorsionKnM =
    torsionType === 'compatibility' && tuKnM > phiCrackingTorsionKnM
      ? phiCrackingTorsionKnM
      : tuKnM;

  // Concrete shear strength V_c (ACI 318-19 simplified 0.17 * lambda * sqrt(f'c) * bw * d)
  const vcN = 0.17 * lam * sqrtFc * bw * d;
  const concreteShearCapacityKn = vcN / 1e3;

  // Solid section web crushing check (ACI 318-19 Eq. 22.7.7.1a)
  const vuN = vuKn * 1e3;
  const tuDesignNmm = designTorsionKnM * 1e6;
  const shearStressMpa = vuN / (bw * d);
  const torsionStressMpa = (tuDesignNmm * phMm) / (1.7 * aohMm2 * aohMm2);
  const combinedWebStressMpa = Math.hypot(shearStressMpa, torsionStressMpa);
  const webCrushingLimitMpa = PHI_SHEAR_TORSION * (vcN / (bw * d) + 0.66 * sqrtFc);
  const webCrushingUtilization = combinedWebStressMpa / webCrushingLimitMpa;
  const sectionAdequateAgainstCrushing = combinedWebStressMpa <= webCrushingLimitMpa;

  // Transverse closed stirrups
  const cotTheta = 1 / Math.tan((strutAngleDeg * Math.PI) / 180);
  const fytDesign = Math.min(fyt, 420); // ACI 318-19 §20.2.2.4 cap for torsion/shear stirrups
  const fyDesign = Math.min(fy, 420);

  const atOverSMm2PerMm = torsionRequired
    ? tuDesignNmm / (PHI_SHEAR_TORSION * 2 * aoMm2 * fytDesign * cotTheta)
    : 0;

  const vsRequiredN = Math.max(0, vuN / PHI_SHEAR_TORSION - vcN);
  const avOverSMm2PerMm = vsRequiredN / (fytDesign * d);

  const minStirrupA = (0.062 * sqrtFc * bw) / fytDesign;
  const minStirrupB = (0.35 * bw) / fytDesign;
  const combinedStirrupAreaPerMm = Math.max(
    avOverSMm2PerMm + 2 * atOverSMm2PerMm,
    minStirrupA,
    minStirrupB
  );
  const maxStirrupSpacingMm = Math.min(phMm / 8, 300);

  // Longitudinal torsional reinforcement (ACI 318-19 §22.7.6.1(b) & §9.6.4.3)
  const requiredLongitudinalSteelMm2 = torsionRequired
    ? atOverSMm2PerMm * phMm * (fytDesign / fyDesign) * cotTheta * cotTheta
    : 0;

  const atOverSForMin = Math.max(atOverSMm2PerMm, (0.175 * bw) / fytDesign);
  const minLongitudinalSteelMm2 = torsionRequired
    ? Math.max(0, (0.42 * sqrtFc * acpMm2) / fyDesign - atOverSForMin * phMm * (fytDesign / fyDesign))
    : 0;
  const governingLongitudinalSteelMm2 = torsionRequired
    ? Math.max(requiredLongitudinalSteelMm2, minLongitudinalSteelMm2)
    : 0;

  return {
    acpMm2,
    pcpMm,
    aohMm2,
    phMm,
    aoMm2,
    phiThresholdTorsionKnM,
    phiCrackingTorsionKnM,
    designTorsionKnM,
    torsionRequired,
    concreteShearCapacityKn,
    combinedWebStressMpa,
    webCrushingLimitMpa,
    webCrushingUtilization,
    sectionAdequateAgainstCrushing,
    atOverSMm2PerMm,
    avOverSMm2PerMm,
    combinedStirrupAreaPerMm,
    maxStirrupSpacingMm,
    requiredLongitudinalSteelMm2,
    minLongitudinalSteelMm2,
    governingLongitudinalSteelMm2,
  };
}
