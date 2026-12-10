/**
 * Industrial Power Factor Correction (PFC) Capacitor Bank & Detuned Harmonic Filter Solver
 *
 * Benchmarks ETAP, Schneider Electric Ecodial & IEC 60831:
 * - Required reactive compensation Q_c (kVAR), kVA demand release & I^2R feeder loss reduction
 * - Parallel grid-capacitor harmonic resonance order h_r = sqrt(S_sc / Q_c) screening
 * - 5.67% / 7% / 14% detuned reactor sizing (L_r, X_L, X_C, C_Y, C_delta, tuning frequency f_r)
 * - Series-reactor capacitor terminal overvoltage rise V_cap = V_LL / (1 - p) & IEC thermal current
 */

export interface PowerCapacitorBankPfcInput {
  /** Active three-phase plant load P (kW) */
  activeLoadPowerKw: number;
  /** Existing lagging load power factor cos(phi_1) (0.30..0.99) */
  existingPowerFactor: number;
  /** Target corrected lagging power factor cos(phi_2) (> existingPowerFactor, <= 1.0) */
  targetPowerFactor: number;
  /** Three-phase system line-to-line RMS voltage V_LL (V, e.g. 400, 480, 11000) */
  systemLineVoltageV: number;
  /** AC grid frequency f (Hz, typically 50 or 60) */
  frequencyHz: number;
  /** Three-phase bus short-circuit fault level S_sc (MVA) */
  shortCircuitPowerMva: number;
  /** Series detuning reactor factor p (%) = 100 * X_L / X_C (e.g. 0, 5.67, 7.0, 14.0; default 7.0) */
  detuningFactorPercent?: number;
  /** Dominant nonlinear load harmonic orders present on bus (default [5, 7, 11, 13]) */
  dominantHarmonicOrders?: number[];
}

export interface PowerCapacitorBankPfcResult {
  /** Existing and target reactive power Q_1, Q_2 (kVAR) */
  existingReactivePowerKvar: number;
  targetReactivePowerKvar: number;
  /** Required fundamental reactive compensation Q_c = Q_1 - Q_2 (kVAR) */
  requiredCompensationKvar: number;
  /** Apparent power before & after correction (kVA) and released capacity (kVA) */
  existingApparentPowerKva: number;
  targetApparentPowerKva: number;
  releasedCapacityKva: number;
  /** Line current before & after correction (A) */
  existingLineCurrentA: number;
  targetLineCurrentA: number;
  /** Feeder I^2*R ohmic loss reduction (%) */
  feederLossReductionPercent: number;
  /** Undetuned parallel grid-capacitor resonance harmonic order h_r = sqrt(S_sc / Q_c) */
  undetunedResonanceOrderHr: number;
  /** True when undetuned h_r lies within +/-0.5 of a dominant load harmonic */
  undetunedResonanceRisk: boolean;
  /** Detuned series resonance harmonic order h_tune = 1 / sqrt(p) (Infinity if p = 0) */
  detunedSeriesOrderH: number;
  /** Detuned series resonance frequency f_r (Hz, Infinity if p = 0) */
  detunedResonanceFreqHz: number;
  /** Permanent operating voltage across capacitor terminals V_cap = V_LL / (1 - p) (V) */
  capacitorTerminalVoltageV: number;
  /** Equivalent per-phase star (Y) capacitance C_Y and delta capacitance C_delta (uF) */
  perPhaseStarCapacitanceUf: number;
  perPhaseDeltaCapacitanceUf: number;
  /** Series detuning reactor inductance L_r per phase (mH) */
  seriesReactorInductanceMh: number;
  /** Fundamental capacitor bank line current I_c (A) & IEC 60831 1.43x switchgear rating (A) */
  bankFundamentalCurrentA: number;
  recommendedSwitchgearRatingA: number;
  /** True when detuned tuning order stays safely below lowest dominant load harmonic */
  detunedSafeBelowHarmonics: boolean;
}

const DEFAULT_DOMINANT_HARMONICS = [5, 7, 11, 13];

/**
 * Sizes a three-phase industrial PFC capacitor bank and optional series detuning reactor,
 * screening for parallel harmonic resonance amplification.
 */
export function analyzePowerCapacitorBankPfc(
  input: PowerCapacitorBankPfcInput
): PowerCapacitorBankPfcResult {
  const {
    activeLoadPowerKw: P,
    existingPowerFactor: pf1,
    targetPowerFactor: pf2,
    systemLineVoltageV: vLL,
    frequencyHz: f,
    shortCircuitPowerMva: sScMva,
    detuningFactorPercent = 7.0,
    dominantHarmonicOrders = DEFAULT_DOMINANT_HARMONICS,
  } = input;

  if (P <= 0 || vLL <= 0 || f <= 0 || sScMva <= 0) {
    throw new Error('Load power, voltage, frequency, and short-circuit MVA must be positive');
  }
  if (pf1 <= 0.1 || pf1 >= 1.0 || pf2 <= pf1 || pf2 > 1.0) {
    throw new Error('Power factors must satisfy 0.1 < existingPF < targetPF <= 1.0');
  }
  if (detuningFactorPercent < 0 || detuningFactorPercent >= 25) {
    throw new Error('Detuning factor p (%) must lie in [0, 25)');
  }

  const phi1 = Math.acos(pf1);
  const phi2 = Math.acos(pf2);
  const existingReactivePowerKvar = P * Math.tan(phi1);
  const targetReactivePowerKvar = P * Math.tan(phi2);
  const requiredCompensationKvar = existingReactivePowerKvar - targetReactivePowerKvar;

  const existingApparentPowerKva = P / pf1;
  const targetApparentPowerKva = P / pf2;
  const releasedCapacityKva = existingApparentPowerKva - targetApparentPowerKva;

  const sqrt3 = Math.sqrt(3);
  const existingLineCurrentA = (existingApparentPowerKva * 1000) / (sqrt3 * vLL);
  const targetLineCurrentA = (targetApparentPowerKva * 1000) / (sqrt3 * vLL);
  const feederLossReductionPercent = (1 - Math.pow(pf1 / pf2, 2)) * 100;

  const undetunedResonanceOrderHr = Math.sqrt((sScMva * 1000) / requiredCompensationKvar);
  const undetunedResonanceRisk = dominantHarmonicOrders.some(
    (h) => Math.abs(undetunedResonanceOrderHr - h) <= 0.5
  );

  const p = detuningFactorPercent / 100;
  const omega = 2 * Math.PI * f;

  // Fundamental net Qc = V_LL^2 / (X_C - X_L) = V_LL^2 / ((1 - p) * X_C)
  const xcOhm = (vLL * vLL) / ((1 - p) * requiredCompensationKvar * 1000);
  const xlOhm = p * xcOhm;

  const perPhaseStarCapacitanceUf = (1 / (omega * xcOhm)) * 1e6;
  const perPhaseDeltaCapacitanceUf = perPhaseStarCapacitanceUf / 3;
  const seriesReactorInductanceMh = (xlOhm / omega) * 1000;

  const capacitorTerminalVoltageV = vLL / (1 - p);
  const detunedSeriesOrderH = p > 0 ? 1 / Math.sqrt(p) : Infinity;
  const detunedResonanceFreqHz = p > 0 ? f * detunedSeriesOrderH : Infinity;

  const bankFundamentalCurrentA = (requiredCompensationKvar * 1000) / (sqrt3 * vLL);
  const recommendedSwitchgearRatingA = 1.43 * bankFundamentalCurrentA;

  const minDominantHarmonic =
    dominantHarmonicOrders.length > 0 ? Math.min(...dominantHarmonicOrders) : Infinity;
  const detunedSafeBelowHarmonics = p > 0 && detunedSeriesOrderH < minDominantHarmonic - 0.3;

  return {
    existingReactivePowerKvar,
    targetReactivePowerKvar,
    requiredCompensationKvar,
    existingApparentPowerKva,
    targetApparentPowerKva,
    releasedCapacityKva,
    existingLineCurrentA,
    targetLineCurrentA,
    feederLossReductionPercent,
    undetunedResonanceOrderHr,
    undetunedResonanceRisk,
    detunedSeriesOrderH,
    detunedResonanceFreqHz,
    capacitorTerminalVoltageV,
    perPhaseStarCapacitanceUf,
    perPhaseDeltaCapacitanceUf,
    seriesReactorInductanceMh,
    bankFundamentalCurrentA,
    recommendedSwitchgearRatingA,
    detunedSafeBelowHarmonics,
  };
}
