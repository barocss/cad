/**
 * ACI 318-19 Two-Way Flat-Plate Concrete Slab Punching Shear & Stud Rail Sizing
 *
 * Benchmarks commercial reinforced-concrete floor CAE suites (CSI SAFE,
 * Bentley RAM Concept, ADAPT-Builder, ACI 318-19 Section 22.6):
 *  - Interior, edge, and corner rectangular column critical shear perimeter b_0
 *    located at d/2 from column face
 *  - Eccentric unbalanced moment transfer fraction gamma_v = 1 - 1 / (1 + (2/3)*sqrt(b1/b2))
 *    and polar moment of inertia J_c of the critical shear perimeter
 *  - Combined maximum factored punching shear stress v_u = V_u/(b_0*d) + gamma_v*M_u*c_AB/J_c
 *  - ACI 318-19 size-effect modification factor lambda_s = min(1.0, sqrt(2 / (1 + 0.004*d)))
 *  - Three-equation concrete punching capacity v_c (aspect ratio beta, alpha_s, base)
 *  - Headed shear stud rail reinforcement sizing when v_u > phi * v_c
 */

export type SlabColumnLocation = 'interior' | 'edge' | 'corner';

export interface SlabPunchingShearInput {
  /** Column position relative to slab boundary */
  columnLocation: SlabColumnLocation;
  /** Column dimension c1 parallel to unbalanced moment M_u (mm) */
  columnC1Mm: number;
  /** Column dimension c2 perpendicular to M_u (mm) */
  columnC2Mm: number;
  /** Slab average effective flexural depth d (mm) */
  effectiveDepthDMm: number;
  /** Concrete 28-day compressive strength f'_c (MPa) */
  concreteStrengthMpa: number;
  /** Lightweight concrete modification factor lambda (1.0 normalweight; defaults to 1.0) */
  concreteLambda?: number;
  /** Factored direct punching shear force V_u (kN) */
  factoredShearVuKn: number;
  /** Factored unbalanced transfer moment M_u about c2 axis (kN*m; defaults to 0) */
  unbalancedMomentMuKnM?: number;
  /** LRFD shear strength reduction factor phi (ACI 318 = 0.75; defaults to 0.75) */
  phiShear?: number;
  /** Headed shear stud steel yield strength f_yt (MPa; defaults to 350 MPa / 51 ksi) */
  studYieldStrengthMpa?: number;
  /** Stud rail radial spacing s (mm; max 0.5*d to 0.75*d; defaults to 0.5*d) */
  studSpacingMm?: number;
}

export interface SlabPunchingShearResult {
  columnLocation: SlabColumnLocation;
  criticalPerimeterB0Mm: number;
  criticalSectionAreaMm2: number;
  polarMomentJcMm4: number;
  momentTransferFractionGammaV: number;
  directShearStressMpa: number;
  momentShearStressMpa: number;
  maxFactoredShearStressVuMpa: number;
  sizeEffectFactorLambdaS: number;
  concretePunchingCapacityVcMpa: number;
  designConcreteCapacityPhiVcMpa: number;
  /** Upper limit with headed shear studs: phi * 0.66 * sqrt(f'c) MPa (ACI 22.6.6.2) */
  maxStudReinforcedCapacityPhiVnMaxMpa: number;
  concreteOnlyUtilization: number;
  requiresShearStuds: boolean;
  /** Required total stud cross-sectional area A_v per peripheral line (mm^2; 0 if concrete passes) */
  requiredStudAreaPerLineMm2: number;
  passesWithoutShearReinf: boolean;
  passesWithHeadedStuds: boolean;
}

/**
 * ACI 318-19 Section 22.5.5.1.3 / 22.6.5.2 size-effect factor lambda_s (d in mm):
 *   lambda_s = min(1.0, sqrt(2 / (1 + 0.004 * d)))
 */
export function computeAciSizeEffectLambdaS(effectiveDepthDMm: number): number {
  if (effectiveDepthDMm <= 0) {
    throw new Error('Effective depth d must be > 0');
  }
  return Math.min(1.0, Math.sqrt(2 / (1 + 0.004 * effectiveDepthDMm)));
}

/**
 * Evaluates ACI 318-19 two-way flat-plate concrete slab punching shear at
 * interior, edge, or corner columns with unbalanced moment transfer and
 * optional headed shear stud rail sizing.
 */
export function analyzeSlabPunchingShear(
  input: SlabPunchingShearInput,
): SlabPunchingShearResult {
  const {
    columnLocation,
    columnC1Mm: c1,
    columnC2Mm: c2,
    effectiveDepthDMm: d,
    concreteStrengthMpa: fc,
    concreteLambda: lam = 1.0,
    factoredShearVuKn: vuKn,
    unbalancedMomentMuKnM: muKnM = 0,
    phiShear: phi = 0.75,
    studYieldStrengthMpa: fyt = 350,
    studSpacingMm = 0.5 * d,
  } = input;

  if (c1 <= 0 || c2 <= 0 || d <= 0 || fc <= 0 || vuKn < 0) {
    throw new Error('Column dimensions, slab depth d, f\'c > 0 and Vu >= 0 required');
  }

  let b1: number;
  let b2: number;
  let b0: number;
  let alphaS: number;
  let cAB: number;
  let jc: number;

  if (columnLocation === 'interior') {
    b1 = c1 + d;
    b2 = c2 + d;
    b0 = 2 * (b1 + b2);
    alphaS = 40;
    cAB = b1 / 2;
    // ACI 318 R8.4.4.2.3 interior column polar moment J_c
    jc =
      (d * Math.pow(b1, 3)) / 6 +
      (b1 * Math.pow(d, 3)) / 6 +
      (d * b2 * b1 * b1) / 2;
  } else if (columnLocation === 'edge') {
    // Moment perpendicular to free edge (3-sided perimeter: 2 sides b1 + 1 inner side b2)
    b1 = c1 + d / 2;
    b2 = c2 + d;
    b0 = 2 * b1 + b2;
    alphaS = 30;
    // Centroid distance from inner face toward free edge
    cAB = (b1 * b1) / b0;
    const cCD = b1 - cAB;
    jc =
      2 * ((d * Math.pow(b1, 3)) / 12 + (b1 * Math.pow(d, 3)) / 12 + b1 * d * Math.pow(b1 / 2 - cAB, 2)) +
      b2 * d * cAB * cAB;
    // Governing extreme fiber distance max(cAB, cCD)
    cAB = Math.max(cAB, cCD);
  } else {
    // Corner column (2-sided perimeter: b1 + b2)
    b1 = c1 + d / 2;
    b2 = c2 + d / 2;
    b0 = b1 + b2;
    alphaS = 20;
    cAB = (b1 * b1) / (2 * b0);
    const cCD = b1 - cAB;
    jc =
      (d * Math.pow(b1, 3)) / 12 +
      (b1 * Math.pow(d, 3)) / 12 +
      b1 * d * Math.pow(b1 / 2 - cAB, 2) +
      b2 * d * cAB * cAB;
    cAB = Math.max(cAB, cCD);
  }

  const ac = b0 * d;
  const gammaV = 1 - 1 / (1 + (2 / 3) * Math.sqrt(b1 / b2));

  const vDirectMpa = (vuKn * 1000) / ac;
  const vMomentMpa =
    muKnM !== 0 ? (gammaV * Math.abs(muKnM) * 1e6 * cAB) / Math.max(1e-6, jc) : 0;
  const vuMaxMpa = vDirectMpa + vMomentMpa;

  // ACI 318-19 Table 22.6.5.2 concrete punching shear strength v_c (MPa)
  const beta = Math.max(c1, c2) / Math.min(c1, c2);
  const lambdaS = computeAciSizeEffectLambdaS(d);
  const sqrtFc = Math.sqrt(Math.min(69, fc)); // ACI 22.5.3.1 100 psi / 69 MPa cap

  const vc1 = 0.33 * lambdaS * lam * sqrtFc;
  const vc2 = 0.17 * (1 + 2 / beta) * lambdaS * lam * sqrtFc;
  const vc3 = 0.083 * (2 + (alphaS * d) / b0) * lambdaS * lam * sqrtFc;
  const vcMpa = Math.min(vc1, vc2, vc3);
  const phiVcMpa = phi * vcMpa;

  // ACI 318-19 Table 22.6.6.2 maximum stress with headed shear stud reinforcement: 0.66*sqrt(f'c)
  const phiVnMaxStudMpa = phi * 0.66 * sqrtFc;
  const concreteUtil = vuMaxMpa / Math.max(1e-9, phiVcMpa);
  const passesConcrete = vuMaxMpa <= phiVcMpa;
  const passesWithStuds = vuMaxMpa <= phiVnMaxStudMpa;

  // Required stud area per peripheral line A_v when headed studs are needed:
  // ACI 22.6.6.1: v_c with headed studs = 0.25 * lambda_s * lambda * sqrt(f'c) (<= 3*sqrt(f'c) psi)
  // v_s = (v_u / phi) - v_c,stud = (A_v * f_yt) / (b_0 * s)
  let reqAvPerLine = 0;
  if (!passesConcrete && passesWithStuds) {
    const vcWithStuds = Math.min(vcMpa, 0.25 * lambdaS * lam * sqrtFc);
    const vsReqMpa = Math.max(0.17 * sqrtFc, vuMaxMpa / phi - vcWithStuds);
    reqAvPerLine = (vsReqMpa * b0 * studSpacingMm) / Math.max(1, fyt);
  }

  return {
    columnLocation,
    criticalPerimeterB0Mm: b0,
    criticalSectionAreaMm2: ac,
    polarMomentJcMm4: jc,
    momentTransferFractionGammaV: gammaV,
    directShearStressMpa: vDirectMpa,
    momentShearStressMpa: vMomentMpa,
    maxFactoredShearStressVuMpa: vuMaxMpa,
    sizeEffectFactorLambdaS: lambdaS,
    concretePunchingCapacityVcMpa: vcMpa,
    designConcreteCapacityPhiVcMpa: phiVcMpa,
    maxStudReinforcedCapacityPhiVnMaxMpa: phiVnMaxStudMpa,
    concreteOnlyUtilization: concreteUtil,
    requiresShearStuds: !passesConcrete,
    requiredStudAreaPerLineMm2: reqAvPerLine,
    passesWithoutShearReinf: passesConcrete,
    passesWithHeadedStuds: passesWithStuds,
  };
}
