/**
 * Hollow-Fiber Binary Gas Separation Membrane Analyzer.
 *
 * Benchmarks Aspen Custom Modeler / Air Liquide / Baker (Membrane Technology
 * and Applications) & Weller-Steiner (1950):
 *  - Exact Weller-Steiner quadratic permeate purity for binary gas mixtures
 *  - Coupled complete-mixing stage mass balance solving retentate & permeate compositions
 *  - Pressure-ratio-limited vs selectivity-limited separation ceiling diagnostics
 *  - Required active membrane area (GPU permeance), component recoveries & compression power
 */

export interface GasMembraneInput {
  /** Feed gas volumetric flow rate at STP (Nm^3/h). */
  feedFlowNm3PerH: number;
  /** Feed mole fraction of fast-permeating component A (0 < x_F < 1). */
  feedFastMoleFraction: number;
  /** Feed-side absolute pressure P_f (bar). */
  feedPressureBar: number;
  /** Permeate-side absolute pressure P_p (bar, < P_f). */
  permeatePressureBar: number;
  /** Target stage cut theta = F_permeate / F_feed (0.01 - 0.95). */
  stageCut: number;
  /** Membrane permeance of fast component A in GPU (1 GPU = 3.348e-10 mol/(m^2*s*Pa)). */
  fastGasPermeanceGpu: number;
  /** Ideal membrane selectivity alpha = Q_A / Q_B (> 1). */
  idealSelectivity: number;
  /** Upstream feed gas suction pressure before compressor (bar, default 1.013). */
  suctionPressureBar?: number;
  /** Feed gas inlet temperature T_in (deg C, default 30). */
  feedTempC?: number;
  /** Gas heat capacity ratio k = Cp/Cv for compression power (default 1.30). */
  gasGamma?: number;
  /** Isentropic compressor efficiency eta_c (default 0.78). */
  compressorEfficiency?: number;
}

export interface GasMembraneResult {
  /** Pressure ratio P_f / P_p. */
  pressureRatio: number;
  /** Permeate mole fraction of fast component A, y_p. */
  permeateFastMoleFraction: number;
  /** Retentate mole fraction of fast component A, x_R. */
  retentateFastMoleFraction: number;
  /** Retentate purity of slow component B, 1 - x_R. */
  retentateSlowPurity: number;
  /** Fractional recovery of fast gas A in permeate stream. */
  fastGasPermeateRecovery: number;
  /** Fractional recovery of slow gas B in retentate stream. */
  slowGasRetentateRecovery: number;
  /** Permeate volumetric flow rate at STP (Nm^3/h). */
  permeateFlowNm3PerH: number;
  /** Retentate volumetric flow rate at STP (Nm^3/h). */
  retentateFlowNm3PerH: number;
  /** Required active hollow-fiber membrane surface area (m^2). */
  requiredMembraneAreaM2: number;
  /** Maximum theoretical permeate purity at infinite selectivity (min(1, x_R * P_f / P_p)). */
  pressureRatioCeilingMoleFraction: number;
  /** Whether separation is primarily pressure-ratio limited (P_f/P_p < alpha / 2). */
  isPressureRatioLimited: boolean;
  /** Feed gas compressor shaft power from suctionPressureBar to feedPressureBar (kW). */
  feedCompressorPowerKW: number;
}

const GPU_TO_SI_MOL_M2_S_PA = 3.348e-10;
const NM3_TO_MOL = 44.615; // mol per Nm^3 at 0 C, 1 atm
const GAS_CONSTANT_J_PER_MOL_K = 8.314462618;

/**
 * Computes the exact Weller-Steiner local permeate mole fraction y_p for a
 * binary gas mixture with retentate fraction x, ideal selectivity alpha, and
 * inverse pressure ratio gamma = P_p / P_f.
 */
export function computeWellerSteinerPermeateFraction(params: {
  retentateMoleFraction: number;
  idealSelectivity: number;
  inversePressureRatio: number;
}): number {
  const { retentateMoleFraction: x, idealSelectivity: alpha, inversePressureRatio: gamma } = params;
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  if (alpha <= 1 || gamma <= 0 || gamma >= 1) {
    throw new Error('Require idealSelectivity > 1 and 0 < P_p/P_f < 1.');
  }

  const a = (alpha - 1) * gamma;
  const b = gamma * (alpha - 1) + 1 + (alpha - 1) * x;
  const c = alpha * x;
  const disc = Math.max(0, b * b - 4 * a * c);
  return Math.min(1, Math.max(0, (b - Math.sqrt(disc)) / (2 * a)));
}

/**
 * Analyzes a single-stage complete-mixing hollow-fiber binary gas separation
 * membrane module (e.g., CO2/CH4 biogas upgrading or N2 air generation).
 */
export function analyzeMembraneGasSeparation(
  input: GasMembraneInput,
): GasMembraneResult {
  const suctionP = input.suctionPressureBar ?? 1.01325;
  const tempK = (input.feedTempC ?? 30) + 273.15;
  const k = input.gasGamma ?? 1.3;
  const etaC = input.compressorEfficiency ?? 0.78;

  if (
    input.feedFlowNm3PerH <= 0 ||
    input.feedFastMoleFraction <= 0 ||
    input.feedFastMoleFraction >= 1 ||
    input.feedPressureBar <= input.permeatePressureBar ||
    input.permeatePressureBar <= 0 ||
    input.stageCut <= 0 ||
    input.stageCut >= 0.99 ||
    input.fastGasPermeanceGpu <= 0 ||
    input.idealSelectivity <= 1
  ) {
    throw new Error('Invalid gas membrane feed, pressure, stage cut, permeance, or selectivity.');
  }

  const pressureRatio = input.feedPressureBar / input.permeatePressureBar;
  const gamma = 1 / pressureRatio;
  const theta = input.stageCut;
  const xF = input.feedFastMoleFraction;

  // Solve mass balance: f(xR) = (1 - theta)*xR + theta*y_p(xR) - xF = 0 via monotone bisection
  let lo = 0;
  let hi = xF;
  for (let iter = 0; iter < 80; iter++) {
    const mid = 0.5 * (lo + hi);
    const ypMid = computeWellerSteinerPermeateFraction({
      retentateMoleFraction: mid,
      idealSelectivity: input.idealSelectivity,
      inversePressureRatio: gamma,
    });
    const balance = (1 - theta) * mid + theta * ypMid - xF;
    if (balance < 0) lo = mid;
    else hi = mid;
  }

  const retentateFastMoleFraction = 0.5 * (lo + hi);
  const permeateFastMoleFraction = computeWellerSteinerPermeateFraction({
    retentateMoleFraction: retentateFastMoleFraction,
    idealSelectivity: input.idealSelectivity,
    inversePressureRatio: gamma,
  });

  const retentateSlowPurity = 1 - retentateFastMoleFraction;
  const fastGasPermeateRecovery = (theta * permeateFastMoleFraction) / xF;
  const slowGasRetentateRecovery =
    ((1 - theta) * (1 - retentateFastMoleFraction)) / (1 - xF);

  const permeateFlowNm3PerH = input.feedFlowNm3PerH * theta;
  const retentateFlowNm3PerH = input.feedFlowNm3PerH * (1 - theta);

  // Active membrane area A = F_p * y_p / (Q_A_SI * (P_f * x_R - P_p * y_p))
  const feedMolPerS = (input.feedFlowNm3PerH * NM3_TO_MOL) / 3600;
  const permeateAMolPerS = feedMolPerS * theta * permeateFastMoleFraction;
  const qaSi = input.fastGasPermeanceGpu * GPU_TO_SI_MOL_M2_S_PA;
  const drivingForcePa =
    (input.feedPressureBar * retentateFastMoleFraction -
      input.permeatePressureBar * permeateFastMoleFraction) *
    1e5;
  const requiredMembraneAreaM2 =
    drivingForcePa > 1e-3 ? permeateAMolPerS / (qaSi * drivingForcePa) : Infinity;

  const pressureRatioCeilingMoleFraction = Math.min(
    1,
    retentateFastMoleFraction * pressureRatio,
  );
  const isPressureRatioLimited = pressureRatio < input.idealSelectivity * 0.5;

  // Feed compression power (single-stage isentropic approximation, kW)
  const compRatio = Math.max(1, input.feedPressureBar / suctionP);
  const feedCompressorPowerKW =
    compRatio > 1.001
      ? (feedMolPerS *
          (k / (k - 1)) *
          GAS_CONSTANT_J_PER_MOL_K *
          tempK *
          (Math.pow(compRatio, (k - 1) / k) - 1)) /
        (etaC * 1000)
      : 0;

  return {
    pressureRatio,
    permeateFastMoleFraction,
    retentateFastMoleFraction,
    retentateSlowPurity,
    fastGasPermeateRecovery,
    slowGasRetentateRecovery,
    permeateFlowNm3PerH,
    retentateFlowNm3PerH,
    requiredMembraneAreaM2,
    pressureRatioCeilingMoleFraction,
    isPressureRatioLimited,
    feedCompressorPowerKW,
  };
}
