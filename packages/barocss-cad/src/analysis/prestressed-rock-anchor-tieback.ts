/**
 * PTI DC35.1 / FHWA-IF-99-015 Post-Tensioned Ground & Rock Anchor Tieback Analyzer.
 *
 * Benchmarks GEO5 / Rocscience RS2 / PTI DC35.1-14 (Recommendations for
 * Prestressed Rock and Soil Anchors):
 *  - Required grout-to-rock/soil bond length Lb with safety factor & PTI minimums
 *  - ASTM A416 Gr. 270 (1860 MPa) 15.2 mm 7-wire prestressing strand sizing
 *    satisfying PTI design (0.60 GUTS), lock-off (0.70 GUTS) & proof-test (0.80 GUTS)
 *  - PTI DC35.1 Section 7.5 elastic tendon elongation acceptance window (min/max mm)
 *  - Horizontal tieback holding force & vertical downward wall surcharge component
 */

export type AnchorGroundType = 'rock' | 'soil';

export interface PrestressedAnchorInput {
  /** Ground type ('rock' -> min bond 3.0 m, 'soil' -> min bond 4.5 m). */
  groundType: AnchorGroundType;
  /** Service design tensile load P_design (kN). */
  designLoadKN: number;
  /** Anchor inclination angle below horizontal (deg, typically 10-35). */
  inclinationDeg: number;
  /** Drilled borehole diameter Dh (mm, typically 100-200). */
  boreholeDiameterMm: number;
  /** Ultimate grout-to-ground bond stress tau_ult (kPa, e.g., 1500 rock, 200 dense sand). */
  ultimateBondStressKPa: number;
  /** Unbonded free stressing length L_f (m; enforced >= 4.5 m per PTI DC35.1 for strands). */
  freeStressingLengthM: number;
  /** Safety factor on ultimate grout-ground bond (default 2.5 for rock, 2.0 for soil). */
  bondSafetyFactor?: number;
  /** Proof test load multiplier on design load (default 1.33 per PTI DC35.1). */
  proofTestMultiplier?: number;
  /** Lock-off load multiplier on design load (default 1.00). */
  lockOffMultiplier?: number;
  /** Single 15.2 mm Grade 270 strand nominal steel area (mm^2, default 140). */
  strandAreaMm2?: number;
  /** Single strand Guaranteed Ultimate Tensile Strength GUTS (kN, default 260.7). */
  strandGutsKN?: number;
  /** Prestressing strand elastic modulus Ep (MPa, default 195000). */
  strandModulusMPa?: number;
}

export interface PrestressedAnchorResult {
  /** Required grout bond length L_b (m). */
  bondLengthM: number;
  /** Effective unbonded free stressing length L_f (m, >= 4.5 m). */
  freeLengthM: number;
  /** Total drilled anchor length L_total = L_f + L_b (m). */
  totalAnchorLengthM: number;
  /** Required number of ASTM A416 Grade 270 prestressing strands. */
  strandCount: number;
  /** Total tendon steel cross-sectional area A_p (mm^2). */
  totalTendonAreaMm2: number;
  /** Total tendon Guaranteed Ultimate Tensile Strength GUTS (kN). */
  totalTendonGutsKN: number;
  /** Proof test load P_test (kN). */
  proofTestLoadKN: number;
  /** Alignment load P_A = 0.05 * P_test (kN). */
  alignmentLoadKN: number;
  /** Design load utilization ratio P_design / GUTS (must be <= 0.60). */
  designGutsRatio: number;
  /** Proof test utilization ratio P_test / GUTS (must be <= 0.80). */
  proofTestGutsRatio: number;
  /** PTI DC35.1 minimum acceptable proof-test elastic elongation (mm). */
  minAcceptableElongationMm: number;
  /** PTI DC35.1 maximum acceptable proof-test elastic elongation (mm). */
  maxAcceptableElongationMm: number;
  /** Nominal expected elastic elongation at design load (mm). */
  nominalDesignElongationMm: number;
  /** Horizontal wall tieback reaction force T_H = P_design * cos(theta) (kN). */
  horizontalTiebackForceKN: number;
  /** Vertical downward load transferred to wall T_V = P_design * sin(theta) (kN). */
  verticalDownwardForceKN: number;
  /** True when tendon stress ratios & bond length satisfy PTI DC35.1 limits. */
  passesPtiCriteria: boolean;
}

/**
 * Computes required grout-to-ground bond length L_b (m) per PTI DC35.1.
 */
export function computeRequiredAnchorBondLengthM(params: {
  designLoadKN: number;
  boreholeDiameterMm: number;
  ultimateBondStressKPa: number;
  bondSafetyFactor: number;
  groundType: AnchorGroundType;
}): number {
  const {
    designLoadKN,
    boreholeDiameterMm,
    ultimateBondStressKPa,
    bondSafetyFactor,
    groundType,
  } = params;
  if (
    designLoadKN <= 0 ||
    boreholeDiameterMm <= 0 ||
    ultimateBondStressKPa <= 0 ||
    bondSafetyFactor < 1.0
  ) {
    throw new Error('Load, borehole diameter, bond stress, and safety factor must be valid positive values.');
  }
  const dM = boreholeDiameterMm * 1e-3;
  const rawLength = (designLoadKN * bondSafetyFactor) / (Math.PI * dM * ultimateBondStressKPa);
  const minPtiBondLength = groundType === 'rock' ? 3.0 : 4.5;
  return Math.max(minPtiBondLength, rawLength);
}

/**
 * Designs and verifies a post-tensioned prestressed rock or soil ground anchor
 * tieback per PTI DC35.1-14 and FHWA-IF-99-015.
 */
export function analyzePrestressedRockAnchor(
  input: PrestressedAnchorInput,
): PrestressedAnchorResult {
  const bondSafetyFactor =
    input.bondSafetyFactor ?? (input.groundType === 'rock' ? 2.5 : 2.0);
  const proofTestMultiplier = input.proofTestMultiplier ?? 1.33;
  const lockOffMultiplier = input.lockOffMultiplier ?? 1.0;
  const strandAreaMm2 = input.strandAreaMm2 ?? 140;
  const strandGutsKN = input.strandGutsKN ?? 260.7;
  const strandModulusMPa = input.strandModulusMPa ?? 195000;

  if (
    input.designLoadKN <= 0 ||
    input.inclinationDeg < 0 ||
    input.inclinationDeg >= 85 ||
    input.freeStressingLengthM <= 0 ||
    proofTestMultiplier < 1.0 ||
    strandAreaMm2 <= 0 ||
    strandGutsKN <= 0 ||
    strandModulusMPa <= 0
  ) {
    throw new Error('Invalid prestressed anchor load, inclination, length, or strand properties.');
  }

  const bondLengthM = computeRequiredAnchorBondLengthM({
    designLoadKN: input.designLoadKN,
    boreholeDiameterMm: input.boreholeDiameterMm,
    ultimateBondStressKPa: input.ultimateBondStressKPa,
    bondSafetyFactor,
    groundType: input.groundType,
  });

  // PTI DC35.1 mandates >= 4.5 m unbonded free stressing length for strand tendons
  const freeLengthM = Math.max(4.5, input.freeStressingLengthM);
  const totalAnchorLengthM = freeLengthM + bondLengthM;

  const proofTestLoadKN = input.designLoadKN * proofTestMultiplier;
  const lockOffLoadKN = input.designLoadKN * lockOffMultiplier;
  const alignmentLoadKN = 0.05 * proofTestLoadKN;

  // Size integer number of strands to satisfy all three PTI DC35.1 tendon stress caps
  const nDesign = Math.ceil(input.designLoadKN / (0.6 * strandGutsKN));
  const nLockOff = Math.ceil(lockOffLoadKN / (0.7 * strandGutsKN));
  const nProof = Math.ceil(proofTestLoadKN / (0.8 * strandGutsKN));
  const strandCount = Math.max(1, nDesign, nLockOff, nProof);

  const totalTendonAreaMm2 = strandCount * strandAreaMm2;
  const totalTendonGutsKN = strandCount * strandGutsKN;

  const designGutsRatio = input.designLoadKN / totalTendonGutsKN;
  const proofTestGutsRatio = proofTestLoadKN / totalTendonGutsKN;

  // Elastic elongation formula: delta_L (mm) = (Delta_P [kN] * 1000 [N/kN]) * (L [m] * 1000 [mm/m]) / (Ap [mm^2] * Ep [N/mm^2])
  // = Delta_P * L * 1e6 / (Ap * Ep)
  const deltaPProofKN = proofTestLoadKN - alignmentLoadKN;
  const minAcceptableElongationMm =
    (0.8 * deltaPProofKN * freeLengthM * 1e6) /
    (totalTendonAreaMm2 * strandModulusMPa);
  const maxAcceptableElongationMm =
    (deltaPProofKN * (freeLengthM + 0.5 * bondLengthM) * 1e6) /
    (totalTendonAreaMm2 * strandModulusMPa);
  const nominalDesignElongationMm =
    (input.designLoadKN * (freeLengthM + 0.25 * bondLengthM) * 1e6) /
    (totalTendonAreaMm2 * strandModulusMPa);

  const incRad = (input.inclinationDeg * Math.PI) / 180;
  const horizontalTiebackForceKN = input.designLoadKN * Math.cos(incRad);
  const verticalDownwardForceKN = input.designLoadKN * Math.sin(incRad);

  const passesPtiCriteria =
    designGutsRatio <= 0.6 + 1e-9 &&
    proofTestGutsRatio <= 0.8 + 1e-9 &&
    bondLengthM <= 12.5; // PTI effective bond transfer cap ~12 m

  return {
    bondLengthM,
    freeLengthM,
    totalAnchorLengthM,
    strandCount,
    totalTendonAreaMm2,
    totalTendonGutsKN,
    proofTestLoadKN,
    alignmentLoadKN,
    designGutsRatio,
    proofTestGutsRatio,
    minAcceptableElongationMm,
    maxAcceptableElongationMm,
    nominalDesignElongationMm,
    horizontalTiebackForceKN,
    verticalDownwardForceKN,
    passesPtiCriteria,
  };
}
