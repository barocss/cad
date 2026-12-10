/**
 * Geotechnical Priebe (1995) Vibro-Replacement Stone Column Ground Improvement Solver
 *
 * Benchmarks Rocscience Settle3, PLAXIS & Priebe (1995) Ground Engineering:
 * - Triangular / square grid area replacement ratio a_s = A_c / A & unit cell diameter d_e
 * - Priebe basic improvement factor n_0 (incompressible column)
 * - Column compressibility correction shift Delta(A/A_c) -> n_1 & overburden depth factor -> n_2
 * - Untreated vs stone-column-treated settlement, stress concentration ratio, and
 *   Hughes-Withers (1974) bulging ultimate bearing capacity
 */

export type StoneColumnGridPattern = 'triangular' | 'square';

export interface StoneColumnPriebeInput {
  /** Stone column diameter d_c (m, e.g. 0.8 .. 1.1 m) */
  columnDiameterM: number;
  /** Center-to-center column grid spacing s (m, e.g. 1.8 .. 2.5 m) */
  columnSpacingM: number;
  /** Installation grid layout ('triangular' or 'square', default 'triangular') */
  gridPattern?: StoneColumnGridPattern;
  /** Compacted gravel/crushed-stone internal friction angle phi_c (deg, typically 38 .. 45) */
  columnFrictionAngleDeg: number;
  /** Soft clay / native soil Poisson's ratio nu_s (default 0.333) */
  soilPoissonRatio?: number;
  /** Constrained modulus ratio D_c / D_s (column-to-soil stiffness ratio, default 20) */
  modularRatioDcToDs?: number;
  /** Native soil constrained (oedometer) modulus D_s (MPa, e.g. 3.0 MPa) */
  soilConstrainedModulusMpa: number;
  /** Soft compressible clay layer thickness H (m) */
  compressibleLayerThicknessM: number;
  /** Applied uniform foundation bearing pressure q (kPa) */
  appliedBearingPressureKpa: number;
  /** Native clay undrained shear strength c_u (kPa, for Hughes-Withers bulging check) */
  soilUndrainedShearStrengthKpa: number;
  /** Effective in-situ horizontal earth pressure at critical bulge depth sigma'_r0 (kPa, default 25) */
  initialLateralStressKpa?: number;
  /** Effective submerged/buoyant unit weight of native soil gamma'_s (kN/m^3, default 9.0) */
  soilEffectiveUnitWeightKnPerM3?: number;
  /** Bearing capacity factor of safety for allowable composite stress (default 2.5) */
  bearingSafetyFactor?: number;
}

export interface StoneColumnPriebeResult {
  /** Unit cell tributary area A (m^2) and equivalent cell diameter d_e (m) */
  unitCellAreaM2: number;
  equivalentCellDiameterM: number;
  /** Area replacement ratio a_s = A_c / A and inverse ratio A / A_c */
  areaReplacementRatio: number;
  inverseAreaRatio: number;
  /** Column active earth pressure coefficient K_ac = tan^2(45 - phi_c/2) */
  columnActiveCoeffKac: number;
  /** Priebe (1995) basic improvement factor n_0 (rigid column) */
  basicImprovementFactorN0: number;
  /** Compressibility area-ratio shift Delta(A/A_c) and corrected improvement factor n_1 */
  compressibilityAreaShift: number;
  correctedImprovementFactorN1: number;
  /** Overburden depth factor f_d and depth-modified improvement factor n_2 */
  depthFactorFd: number;
  designImprovementFactorN2: number;
  /** Column-to-soil vertical stress concentration ratio sigma_c / sigma_s */
  stressConcentrationRatio: number;
  /** Untreated vs treated total consolidation settlement (mm) & reduction percentage */
  untreatedSettlementMm: number;
  treatedSettlementMm: number;
  settlementReductionPercent: number;
  /** Hughes-Withers single-column ultimate bulging capacity q_ult,c (kPa) */
  columnBulgingUltimateKpa: number;
  /** Composite allowable bearing pressure q_all,comp (kPa) and bearing adequacy check */
  compositeAllowableBearingKpa: number;
  meetsBearingCapacity: boolean;
}

function priebeF(nu: number, areaRatio: number): number {
  return ((1 - nu) * (1 - areaRatio)) / (1 - 2 * nu + areaRatio);
}

function priebeN0(nu: number, areaRatio: number, kac: number): number {
  const f = priebeF(nu, areaRatio);
  return 1 + areaRatio * ((0.5 + f) / (kac * f) - 1);
}

/**
 * Evaluates vibro-replacement stone column ground improvement using Priebe (1995)
 * settlement reduction factors (n_0, n_1, n_2) and Hughes-Withers bulging capacity.
 */
export function analyzeStoneColumnPriebe(
  input: StoneColumnPriebeInput
): StoneColumnPriebeResult {
  const {
    columnDiameterM: dc,
    columnSpacingM: s,
    gridPattern = 'triangular',
    columnFrictionAngleDeg: phiDeg,
    soilPoissonRatio: nu = 1 / 3,
    modularRatioDcToDs: dcDs = 20,
    soilConstrainedModulusMpa: dsMpa,
    compressibleLayerThicknessM: H,
    appliedBearingPressureKpa: q,
    soilUndrainedShearStrengthKpa: cu,
    initialLateralStressKpa: sigmaR0 = 25,
    soilEffectiveUnitWeightKnPerM3: gammaEff = 9.0,
    bearingSafetyFactor: fs = 2.5,
  } = input;

  if (
    dc <= 0 ||
    s <= dc ||
    phiDeg <= 15 ||
    phiDeg >= 60 ||
    nu < 0 ||
    nu >= 0.495 ||
    dcDs <= 1 ||
    dsMpa <= 0 ||
    H <= 0 ||
    q <= 0 ||
    cu <= 0 ||
    sigmaR0 < 0 ||
    gammaEff <= 0 ||
    fs <= 0
  ) {
    throw new Error('Stone column geometry, friction angle, soil stiffness, and loads must be valid');
  }

  const columnAreaM2 = (Math.PI * dc * dc) / 4;
  const unitCellAreaM2 = gridPattern === 'triangular' ? (Math.sqrt(3) / 2) * s * s : s * s;
  const equivalentCellDiameterM = Math.sqrt((4 * unitCellAreaM2) / Math.PI);
  const areaReplacementRatio = columnAreaM2 / unitCellAreaM2;
  const inverseAreaRatio = 1 / areaReplacementRatio;

  const phiRad = (phiDeg * Math.PI) / 180;
  const tanHalf = Math.tan(Math.PI / 4 - phiRad / 2);
  const columnActiveCoeffKac = tanHalf * tanHalf;
  const kpCol = 1 / columnActiveCoeffKac;

  // Step 1: Priebe basic improvement factor n_0
  const basicImprovementFactorN0 = priebeN0(nu, areaReplacementRatio, columnActiveCoeffKac);

  // Step 2: Compressibility correction Delta(A/A_c) -> n_1
  const denom = columnActiveCoeffKac * dcDs - 1;
  let compressibilityAreaShift = 0;
  if (denom > 0) {
    const fTarget = 0.5 / denom;
    // Solve (1 - nu)*(1 - a1) / (1 - 2*nu + a1) = fTarget for a1 in (0, 1)
    const a1 = ((1 - nu) - fTarget * (1 - 2 * nu)) / ((1 - nu) + fTarget);
    const a1Clamped = Math.max(0.05, Math.min(0.999999, a1));
    compressibilityAreaShift = 1 / a1Clamped - 1;
  } else {
    compressibilityAreaShift = inverseAreaRatio;
  }

  const effectiveAreaRatio = 1 / (inverseAreaRatio + compressibilityAreaShift);
  const rawN1 = priebeN0(nu, effectiveAreaRatio, columnActiveCoeffKac);
  const upperCap = 1 + areaReplacementRatio * (dcDs - 1);
  const correctedImprovementFactorN1 = Math.max(1.0, Math.min(rawN1, upperCap));

  // Step 3: Overburden depth factor f_d evaluated at mid-depth H/2
  const midDepthSigmaV = gammaEff * (H / 2);
  const yDepth = Math.min(0.95, midDepthSigmaV / Math.max(1e-6, q));
  const rawFd = 1 / Math.max(0.2, 1 - yDepth * (1 - 1 / correctedImprovementFactorN1));
  const depthFactorFd = Math.min(rawFd, 1.5);
  const designImprovementFactorN2 = Math.min(correctedImprovementFactorN1 * depthFactorFd, upperCap);

  // Stress concentration ratio sigma_c / sigma_s from equilibrium: n_2 = 1 + a_s*(n_s - 1)
  const stressConcentrationRatio = 1 + (designImprovementFactorN2 - 1) / areaReplacementRatio;

  // Settlement calculations (kPa / MPa = mm/m!)
  const untreatedSettlementMm = (q / dsMpa) * H;
  const treatedSettlementMm = untreatedSettlementMm / designImprovementFactorN2;
  const settlementReductionPercent = (1 - 1 / designImprovementFactorN2) * 100;

  // Hughes & Withers (1974) column bulging ultimate bearing capacity & composite bearing
  const columnBulgingUltimateKpa = kpCol * (4 * cu + sigmaR0);
  const soilUltimateKpa = 5.14 * cu;
  const compositeUltimateKpa =
    areaReplacementRatio * columnBulgingUltimateKpa +
    (1 - areaReplacementRatio) * soilUltimateKpa;
  const compositeAllowableBearingKpa = compositeUltimateKpa / fs;
  const meetsBearingCapacity = q <= compositeAllowableBearingKpa;

  return {
    unitCellAreaM2,
    equivalentCellDiameterM,
    areaReplacementRatio,
    inverseAreaRatio,
    columnActiveCoeffKac,
    basicImprovementFactorN0,
    compressibilityAreaShift,
    correctedImprovementFactorN1,
    depthFactorFd,
    designImprovementFactorN2,
    stressConcentrationRatio,
    untreatedSettlementMm,
    treatedSettlementMm,
    settlementReductionPercent,
    columnBulgingUltimateKpa,
    compositeAllowableBearingKpa,
    meetsBearingCapacity,
  };
}
