/**
 * NCEER / Seed-Idriss SPT Seismic Soil Liquefaction Triggering Analyzer.
 *
 * Benchmarks NovoLIQ / Cliq / Youd et al. (2001) NCEER/NSF Workshop (ASCE JGGE)
 * & Seed & Idriss (1971):
 *  - Total & effective overburden stresses and Liao-Whitman depth reduction r_d
 *  - Cyclic Stress Ratio CSR = 0.65 * (a_max/g) * (sigma_v0 / sigma'_v0) * r_d
 *  - SPT overburden (CN), energy (CE) & NCEER fines-content clean-sand (N1)60cs
 *  - Clean-sand CRR_7.5, Idriss Magnitude Scaling Factor MSF & Liquefaction FS_L
 */

export type LiquefactionRiskStatus =
  | 'non-liquefiable-above-wt'
  | 'non-liquefiable-dense-sand'
  | 'safe'
  | 'marginal'
  | 'liquefaction-predicted';

export interface SeismicLiquefactionInput {
  /** Evaluation layer depth below ground surface z (m). */
  depthM: number;
  /** Groundwater table depth z_w (m; liquefaction requires z > z_w). */
  waterTableDepthM: number;
  /** Moist soil unit weight gamma above water table (kN/m^3, default 17.5). */
  moistUnitWeightKNM3?: number;
  /** Saturated soil unit weight gamma_sat below water table (kN/m^3, default 19.5). */
  saturatedUnitWeightKNM3?: number;
  /** Peak ground horizontal acceleration PGA = a_max / g (dimensionless g, e.g., 0.25). */
  pgaG: number;
  /** Design earthquake moment magnitude M_w (e.g., 7.5). */
  earthquakeMagnitudeMw: number;
  /** Measured field SPT blow count N_m (blows / 300 mm). */
  sptBlowCountNm: number;
  /** Hammer energy ratio ER (%, default 60 for standard donut/safety hammer). */
  hammerEnergyRatioPct?: number;
  /** Soil fines content passing #200 sieve FC (%, 0-100, default 5). */
  finesContentPct?: number;
  /** Combined borehole/rod/sampler correction factor CB*CR*CS (default 1.0). */
  sptCorrectionProduct?: number;
}

export interface SeismicLiquefactionResult {
  /** Total vertical overburden stress sigma_v0 (kPa). */
  totalOverburdenStressKPa: number;
  /** Effective vertical overburden stress sigma'_v0 (kPa). */
  effectiveOverburdenStressKPa: number;
  /** Liao-Whitman / NCEER shear stress depth reduction coefficient r_d. */
  stressReductionRd: number;
  /** Earthquake-induced Cyclic Stress Ratio CSR. */
  cyclicStressRatio: number;
  /** Overburden correction factor C_N (capped at 1.7 per NCEER). */
  overburdenFactorCn: number;
  /** Energy- and overburden-corrected blow count (N1)60. */
  n160: number;
  /** Fines-corrected clean-sand equivalent blow count (N1)60cs. */
  n160cs: number;
  /** Clean-sand Cyclic Resistance Ratio for M_w = 7.5 earthquake (Infinity if (N1)60cs >= 30). */
  crr75: number;
  /** Idriss (1999) NCEER Magnitude Scaling Factor MSF = 10^2.24 / M_w^2.56. */
  magnitudeScalingFactor: number;
  /** Magnitude-adjusted Cyclic Resistance Ratio CRR = CRR_7.5 * MSF. */
  cyclicResistanceRatio: number;
  /** Liquefaction Factor of Safety FS_L = CRR / CSR. */
  factorOfSafety: number;
  /** Triggering classification ('safe' if FS_L >= 1.2, 'marginal' 1.0-1.2, 'liquefaction-predicted' < 1.0). */
  status: LiquefactionRiskStatus;
}

const GAMMA_WATER_KN_M3 = 9.81;

/**
 * Computes the Youd et al. (2001) NCEER clean-sand Cyclic Resistance Ratio
 * CRR_7.5 for M_w = 7.5 from clean-sand equivalent SPT blow count (N1)60cs.
 */
export function computeNceerCrr75(n160cs: number): number {
  if (n160cs < 0) {
    throw new Error('n160cs must be non-negative.');
  }
  if (n160cs >= 30) {
    return Infinity;
  }
  return (
    1 / (34 - n160cs) +
    n160cs / 135 +
    50 / (10 * n160cs + 45) ** 2 -
    1 / 200
  );
}

/**
 * Evaluates seismic soil liquefaction triggering resistance via the NCEER
 * Youd et al. (2001) / Seed-Idriss SPT simplified procedure.
 */
export function analyzeSeismicLiquefactionNceer(
  input: SeismicLiquefactionInput,
): SeismicLiquefactionResult {
  const gamma = input.moistUnitWeightKNM3 ?? 17.5;
  const gammaSat = input.saturatedUnitWeightKNM3 ?? 19.5;
  const erPct = input.hammerEnergyRatioPct ?? 60;
  const fc = input.finesContentPct ?? 5;
  const cProd = input.sptCorrectionProduct ?? 1.0;

  if (
    input.depthM <= 0 ||
    input.waterTableDepthM < 0 ||
    gamma <= 0 ||
    gammaSat <= GAMMA_WATER_KN_M3 ||
    input.pgaG <= 0 ||
    input.earthquakeMagnitudeMw < 4.5 ||
    input.earthquakeMagnitudeMw > 9.5 ||
    input.sptBlowCountNm < 0 ||
    erPct <= 0 ||
    fc < 0 ||
    fc > 100 ||
    cProd <= 0
  ) {
    throw new Error('Invalid depth, unit weights, PGA, magnitude, or SPT inputs.');
  }

  const z = input.depthM;
  const zw = input.waterTableDepthM;
  const isSaturated = z > zw;

  const totalOverburdenStressKPa = isSaturated
    ? gamma * zw + gammaSat * (z - zw)
    : gamma * z;
  const porePressureKPa = isSaturated ? GAMMA_WATER_KN_M3 * (z - zw) : 0;
  const effectiveOverburdenStressKPa = Math.max(
    1.0,
    totalOverburdenStressKPa - porePressureKPa,
  );

  // Liao & Whitman (1986) / NCEER stress reduction factor r_d
  let stressReductionRd: number;
  if (z <= 9.15) {
    stressReductionRd = 1.0 - 0.00765 * z;
  } else if (z <= 23.0) {
    stressReductionRd = 1.174 - 0.0267 * z;
  } else {
    stressReductionRd = Math.max(0.5, 0.744 - 0.008 * z);
  }

  const cyclicStressRatio =
    0.65 *
    input.pgaG *
    (totalOverburdenStressKPa / effectiveOverburdenStressKPa) *
    stressReductionRd;

  // SPT overburden (Liao & Whitman capped at 1.7) & fines correction (Youd et al. 2001)
  const overburdenFactorCn = Math.min(
    1.7,
    Math.sqrt(100 / effectiveOverburdenStressKPa),
  );
  const ce = erPct / 60;
  const n160 = input.sptBlowCountNm * overburdenFactorCn * ce * cProd;

  let alpha = 0;
  let beta = 1.0;
  if (fc > 5 && fc < 35) {
    alpha = Math.exp(1.76 - 190 / (fc * fc));
    beta = 0.99 + Math.pow(fc, 1.5) / 1000;
  } else if (fc >= 35) {
    alpha = 5.0;
    beta = 1.2;
  }
  const n160cs = alpha + beta * n160;

  const crr75 = computeNceerCrr75(n160cs);
  // Idriss (1999) NCEER Magnitude Scaling Factor (MSF = 1.00 at Mw = 7.5)
  const magnitudeScalingFactor =
    Math.pow(10, 2.24) / Math.pow(input.earthquakeMagnitudeMw, 2.56);
  const cyclicResistanceRatio = crr75 * magnitudeScalingFactor;

  let factorOfSafety: number;
  let status: LiquefactionRiskStatus;

  if (!isSaturated) {
    factorOfSafety = Infinity;
    status = 'non-liquefiable-above-wt';
  } else if (!Number.isFinite(crr75)) {
    factorOfSafety = Infinity;
    status = 'non-liquefiable-dense-sand';
  } else {
    factorOfSafety = cyclicResistanceRatio / cyclicStressRatio;
    if (factorOfSafety >= 1.2) status = 'safe';
    else if (factorOfSafety >= 1.0) status = 'marginal';
    else status = 'liquefaction-predicted';
  }

  return {
    totalOverburdenStressKPa,
    effectiveOverburdenStressKPa,
    stressReductionRd,
    cyclicStressRatio,
    overburdenFactorCn,
    n160,
    n160cs,
    crr75,
    magnitudeScalingFactor,
    cyclicResistanceRatio,
    factorOfSafety,
    status,
  };
}
