/**
 * Geotechnical 1-D Terzaghi Clay Consolidation & Settlement Solver
 *
 * Benchmarks Rocscience Settle3, PLAXIS & Holtz-Kovacs geotechnical settlement analysis:
 * - Normally consolidated (NC) & over-consolidated (OC) primary consolidation settlement (Cc, Cr, sigma'_p)
 * - Exact Fourier-series Terzaghi average degree of consolidation U(Tv)
 * - Drainage path H_dr (single vs double drainage), time to 50% & 90% consolidation (t50, t90)
 * - Secondary compression (creep) settlement S_s via C_alpha after primary consolidation
 */

export type ConsolidationDrainageType = 'double' | 'single';
export type ClayConsolidationRegime = 'normally_consolidated' | 'overconsolidated_elastic' | 'overconsolidated_yielding';

export interface GeotechnicalConsolidationInput {
  /** Compressible clay stratum thickness H (m) */
  clayLayerThicknessM: number;
  /** Drainage boundary condition: 'double' (H_dr = H/2) or 'single' (H_dr = H) */
  drainageCondition: ConsolidationDrainageType;
  /** Initial void ratio e_0 */
  initialVoidRatioE0: number;
  /** Virgin compression index C_c */
  compressionIndexCc: number;
  /** Recompression (swell) index C_r */
  recompressionIndexCr: number;
  /** Initial in-situ vertical effective stress at layer mid-depth sigma'_v0 (kPa) */
  initialEffectiveStressKpa: number;
  /** Preconsolidation pressure sigma'_p (kPa, >= sigma'_v0) */
  preconsolidationStressKpa: number;
  /** Surcharge effective vertical stress increment Delta_sigma'_v (kPa) */
  stressIncrementKpa: number;
  /** Coefficient of vertical consolidation c_v (m^2/year) */
  consolidationCoeffCvM2PerYear: number;
  /** Time after surcharge placement for transient settlement evaluation t (years) */
  evaluationTimeYears: number;
  /** Secondary compression creep index C_alpha (default 0.04 * Cc) */
  secondaryCompressionIndexCa?: number;
  /** Target service-life horizon for secondary creep evaluation t_2 (years, default 50) */
  secondaryHorizonYears?: number;
}

export interface GeotechnicalConsolidationResult {
  /** Overconsolidation ratio OCR = sigma'_p / sigma'_v0 */
  overconsolidationRatio: number;
  /** Consolidation stress regime */
  regime: ClayConsolidationRegime;
  /** Final vertical effective stress sigma'_vf (kPa) */
  finalEffectiveStressKpa: number;
  /** Maximum drainage path length H_dr (m) */
  drainagePathM: number;
  /** Ultimate primary consolidation settlement S_c (mm) */
  primarySettlementMm: number;
  /** Dimensionless Terzaghi time factor T_v = c_v * t / H_dr^2 */
  timeFactorTv: number;
  /** Exact average degree of consolidation U(T_v) (0..1) */
  degreeOfConsolidationU: number;
  /** Primary consolidation settlement achieved at evaluation time t (mm) */
  settlementAtTimeMm: number;
  /** Residual primary settlement remaining at time t (mm) */
  remainingPrimarySettlementMm: number;
  /** Time to reach 50% primary consolidation t_50 (years) */
  timeTo50PctYears: number;
  /** Time to reach 90% primary consolidation t_90 (years) */
  timeTo90PctYears: number;
  /** Void ratio at end of primary consolidation e_p */
  endOfPrimaryVoidRatio: number;
  /** Secondary compression creep settlement from t_90 to secondaryHorizonYears (mm) */
  secondaryCreepSettlementMm: number;
  /** Combined primary + secondary creep settlement at service-life horizon (mm) */
  totalLongTermSettlementMm: number;
}

const TV_50 = 0.1967291;
const TV_90 = 0.8480964;

/**
 * Computes the exact Terzaghi 1-D average degree of consolidation U(T_v)
 * using the analytical Fourier series (or exact short-time asymptotic for T_v < 1e-4).
 */
export function computeTerzaghiDegreeOfConsolidation(timeFactorTv: number): number {
  if (!Number.isFinite(timeFactorTv) || timeFactorTv < 0) {
    throw new Error('Terzaghi time factor Tv must be finite and >= 0');
  }
  if (timeFactorTv === 0) return 0;
  if (timeFactorTv < 1e-4) {
    return Math.min(1, 2 * Math.sqrt(timeFactorTv / Math.PI));
  }
  let sum = 0;
  for (let m = 0; m < 80; m++) {
    const M = (Math.PI * (2 * m + 1)) / 2;
    const term = (2 / (M * M)) * Math.exp(-M * M * timeFactorTv);
    sum += term;
    if (term < 1e-14) break;
  }
  return Math.max(0, Math.min(1, 1 - sum));
}

/**
 * Solves 1-D primary consolidation settlement, time-rate curve U(T_v), and secondary creep
 * for a compressible clay layer under surcharge loading.
 */
export function analyzeGeotechnicalConsolidation(
  input: GeotechnicalConsolidationInput
): GeotechnicalConsolidationResult {
  const {
    clayLayerThicknessM: H,
    drainageCondition,
    initialVoidRatioE0: e0,
    compressionIndexCc: Cc,
    recompressionIndexCr: Cr,
    initialEffectiveStressKpa: sv0,
    preconsolidationStressKpa: sp,
    stressIncrementKpa: dsv,
    consolidationCoeffCvM2PerYear: cv,
    evaluationTimeYears: t,
    secondaryCompressionIndexCa: Ca = 0.04 * input.compressionIndexCc,
    secondaryHorizonYears: t2 = 50,
  } = input;

  if (H <= 0 || e0 <= 0 || Cc <= 0 || Cr <= 0 || sv0 <= 0 || sp <= 0 || dsv <= 0 || cv <= 0 || t < 0) {
    throw new Error('Soil parameters, stresses, layer thickness, and cv must be positive (t >= 0)');
  }
  if (sp < sv0 - 1e-9) {
    throw new Error('Preconsolidation stress sigma_p must be >= initial effective stress sigma_v0');
  }
  if (Ca < 0 || t2 <= 0) {
    throw new Error('Secondary compression index Ca must be >= 0 and horizon t2 > 0');
  }

  const overconsolidationRatio = sp / sv0;
  const finalEffectiveStressKpa = sv0 + dsv;
  const drainagePathM = drainageCondition === 'double' ? H / 2 : H;

  let regime: ClayConsolidationRegime;
  let primarySettlementM: number;

  if (sp <= sv0 * (1 + 1e-6)) {
    regime = 'normally_consolidated';
    primarySettlementM = ((Cc * H) / (1 + e0)) * Math.log10(finalEffectiveStressKpa / sv0);
  } else if (finalEffectiveStressKpa <= sp) {
    regime = 'overconsolidated_elastic';
    primarySettlementM = ((Cr * H) / (1 + e0)) * Math.log10(finalEffectiveStressKpa / sv0);
  } else {
    regime = 'overconsolidated_yielding';
    primarySettlementM =
      ((Cr * H) / (1 + e0)) * Math.log10(sp / sv0) +
      ((Cc * H) / (1 + e0)) * Math.log10(finalEffectiveStressKpa / sp);
  }

  const primarySettlementMm = primarySettlementM * 1000;
  const timeFactorTv = (cv * t) / (drainagePathM * drainagePathM);
  const degreeOfConsolidationU = computeTerzaghiDegreeOfConsolidation(timeFactorTv);
  const settlementAtTimeMm = primarySettlementMm * degreeOfConsolidationU;
  const remainingPrimarySettlementMm = primarySettlementMm - settlementAtTimeMm;

  const timeTo50PctYears = (TV_50 * drainagePathM * drainagePathM) / cv;
  const timeTo90PctYears = (TV_90 * drainagePathM * drainagePathM) / cv;

  const deltaE = (primarySettlementM * (1 + e0)) / H;
  const endOfPrimaryVoidRatio = Math.max(0.1, e0 - deltaE);

  const secondaryCreepSettlementMm =
    t2 > timeTo90PctYears
      ? ((Ca * H) / (1 + endOfPrimaryVoidRatio)) * Math.log10(t2 / timeTo90PctYears) * 1000
      : 0;
  const totalLongTermSettlementMm = primarySettlementMm + secondaryCreepSettlementMm;

  return {
    overconsolidationRatio,
    regime,
    finalEffectiveStressKpa,
    drainagePathM,
    primarySettlementMm,
    timeFactorTv,
    degreeOfConsolidationU,
    settlementAtTimeMm,
    remainingPrimarySettlementMm,
    timeTo50PctYears,
    timeTo90PctYears,
    endOfPrimaryVoidRatio,
    secondaryCreepSettlementMm,
    totalLongTermSettlementMm,
  };
}
