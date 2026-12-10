/**
 * IEEE 519 Passive Single-Tuned RLC Harmonic Filter Sizing & Distortion Compliance
 *
 * Benchmarks commercial electrical power-quality CAE suites (ETAP Harmonics,
 * EasyPower, SKM HI_WAVE, IEEE Std 519-2022 / IEEE Std 1531):
 *  - Three-phase fundamental reactive compensation bank Q_c (kvar) & capacitance C
 *  - Detuned series reactor inductance L (mH) tuned slightly below target harmonic
 *    order h_tune (e.g. 4.7 for 5th harmonic, 6.7 for 7th) to avoid parallel resonance
 *  - Fundamental steady-state capacitor voltage elevation V_cap = V_sys * h_t^2 / (h_t^2 - 1)
 *  - Harmonic current divider between utility source impedance X_s and tuned filter Z_f
 *  - Pre-filter vs post-filter Total Demand Distortion (TDD %) and IEEE 519 Table 2 check
 */

export interface HarmonicComponent {
  /** Harmonic order h (e.g. 5, 7, 11, 13) */
  order: number;
  /** Unfiltered harmonic load current magnitude I_h (A RMS) */
  currentA: number;
}

export interface HarmonicFilterInput {
  /** Three-phase system line-to-line RMS voltage V_LL (V; e.g. 480 V, 4160 V, 13800 V) */
  systemVoltageLLV: number;
  /** Fundamental power frequency f_1 (Hz; 50 or 60 Hz; defaults to 60 Hz) */
  fundamentalFreqHz?: number;
  /** Utility short-circuit fault capacity at PCC S_sc (MVA) */
  shortCircuitMva: number;
  /** Utility source X/R ratio at PCC (defaults to 10) */
  sourceXrRatio?: number;
  /** Maximum fundamental demand load current I_L (A RMS) for IEEE 519 I_sc/I_L ratio */
  maxDemandCurrentA: number;
  /** Net fundamental reactive power Q_net supplied by filter at system voltage (kvar) */
  filterNetKvar: number;
  /** Tuned harmonic order h_tune (e.g. 4.7 for 5th harmonic detuned filter) */
  tunedHarmonicOrder: number;
  /** Filter tuning reactor quality factor Q_f = X_L(h_t) / R_f (typically 30–80; defaults to 50) */
  reactorQualityFactorQ?: number;
  /** Non-linear load harmonic current spectrum */
  harmonics: readonly HarmonicComponent[];
}

export interface HarmonicOrderEvaluation {
  order: number;
  sourceCurrentBeforeA: number;
  utilityCurrentAfterA: number;
  filterAbsorbedCurrentA: number;
  attenuationFactor: number;
}

export interface HarmonicFilterResult {
  capacitorReactanceXcOhm: number;
  reactorReactanceXlOhm: number;
  filterResistanceRfOhm: number;
  phaseCapacitanceUf: number;
  phaseInductanceMh: number;
  /** Capacitor bank rated RMS voltage elevation factor h_t^2 / (h_t^2 - 1) */
  capacitorVoltageElevationFactor: number;
  capacitorOperatingVoltageLLV: number;
  installedCapacitorBankKvar: number;
  shortCircuitRatioIscOverIl: number;
  ieee519TddLimitPct: number;
  preFilterTddPct: number;
  postFilterTddPct: number;
  /** Parallel resonance harmonic order h_p between filter and utility source impedance */
  parallelResonanceOrder: number;
  harmonicEvaluations: HarmonicOrderEvaluation[];
  passesIeee519TddLimit: boolean;
}

/**
 * IEEE Std 519-2022 Table 2 Total Demand Distortion (TDD %) limit for systems
 * 120 V through 69 kV as a function of I_sc / I_L.
 */
export function lookupIeee519TddLimitPct(iscOverIl: number): number {
  if (iscOverIl < 20) return 5.0;
  if (iscOverIl < 50) return 8.0;
  if (iscOverIl < 100) return 12.0;
  if (iscOverIl < 1000) return 15.0;
  return 20.0;
}

/**
 * Designs a three-phase passive single-tuned RLC harmonic filter and evaluates
 * harmonic current diversion, capacitor voltage elevation, parallel resonance,
 * and IEEE 519 TDD compliance.
 */
export function analyzePassiveHarmonicFilter(
  input: HarmonicFilterInput,
): HarmonicFilterResult {
  const {
    systemVoltageLLV: vLL,
    fundamentalFreqHz: f1 = 60,
    shortCircuitMva: sScMva,
    sourceXrRatio: xr = 10,
    maxDemandCurrentA: iLoad,
    filterNetKvar: qNetKvar,
    tunedHarmonicOrder: ht,
    reactorQualityFactorQ: qFactor = 50,
    harmonics,
  } = input;

  if (vLL <= 0 || f1 <= 0 || sScMva <= 0 || iLoad <= 0 || qNetKvar <= 0 || ht <= 1.2) {
    throw new Error('Voltage, frequency, S_sc, I_L, kvar > 0 and tuned order > 1.2 required');
  }
  if (!harmonics || harmonics.length === 0) {
    throw new Error('At least one harmonic component is required');
  }

  const omega1 = 2 * Math.PI * f1;
  const vKv = vLL / 1000;

  // Net fundamental reactance X_net = X_C - X_L = V_kV^2 / Q_Mvar = 1000 * V_kV^2 / Q_kvar
  const xNet = (1000 * vKv * vKv) / qNetKvar;
  // Since X_C = h_t^2 * X_L => X_net = X_C * (1 - 1/h_t^2)
  const vElev = (ht * ht) / (ht * ht - 1);
  const xc = xNet * vElev;
  const xl = xc / (ht * ht);

  const capF = 1 / (omega1 * xc);
  const indH = xl / omega1;
  // Filter reactor resistance R_f = (h_t * X_L) / Q_f
  const rf = (ht * xl) / Math.max(5, qFactor);

  // Capacitor continuous RMS voltage & required installed bank kvar rating at operating voltage
  const vCapLL = vLL * vElev;
  const installedCapKvar = qNetKvar * vElev;

  // Utility source fundamental impedance Z_s = V_kV^2 / S_sc_MVA
  const zsMag = (vKv * vKv) / sScMva;
  const xs1 = zsMag / Math.sqrt(1 + 1 / (xr * xr));
  const rs1 = xs1 / xr;

  // Short-circuit ratio I_sc / I_L
  const iScA = (sScMva * 1e6) / (Math.sqrt(3) * vLL);
  const iscOverIl = iScA / iLoad;
  const tddLimit = lookupIeee519TddLimitPct(iscOverIl);

  // Parallel resonance order between filter C and (X_L + X_s): h_p = sqrt(X_C / (X_L + X_s))
  const hp = Math.sqrt(xc / (xl + xs1));

  // Complex current divider at each harmonic order h
  const evals: HarmonicOrderEvaluation[] = [];
  let sumPreSq = 0;
  let sumPostSq = 0;

  for (const hComp of harmonics) {
    const h = hComp.order;
    const ih = Math.max(0, hComp.currentA);
    sumPreSq += ih * ih;

    // Source impedance at harmonic h: Z_s(h) = R_s + j*(h * X_s1)
    const zsr = rs1;
    const zsi = h * xs1;
    // Filter impedance at harmonic h: Z_f(h) = R_f + j*(h * X_L - X_C / h)
    const zfr = rf;
    const zfi = h * xl - xc / h;

    // Sum impedance Z_tot = Z_s + Z_f
    const ztr = zsr + zfr;
    const zti = zsi + zfi;
    const ztMag = Math.hypot(ztr, zti);
    const zfMag = Math.hypot(zfr, zfi);
    const zsHMag = Math.hypot(zsr, zsi);

    const fracUtility = zfMag / Math.max(1e-12, ztMag);
    const fracFilter = zsHMag / Math.max(1e-12, ztMag);
    const iUtil = ih * fracUtility;
    const iFilt = ih * fracFilter;
    sumPostSq += iUtil * iUtil;

    evals.push({
      order: h,
      sourceCurrentBeforeA: ih,
      utilityCurrentAfterA: iUtil,
      filterAbsorbedCurrentA: iFilt,
      attenuationFactor: fracUtility,
    });
  }

  const preTdd = (Math.sqrt(sumPreSq) / iLoad) * 100;
  const postTdd = (Math.sqrt(sumPostSq) / iLoad) * 100;

  return {
    capacitorReactanceXcOhm: xc,
    reactorReactanceXlOhm: xl,
    filterResistanceRfOhm: rf,
    phaseCapacitanceUf: capF * 1e6,
    phaseInductanceMh: indH * 1e3,
    capacitorVoltageElevationFactor: vElev,
    capacitorOperatingVoltageLLV: vCapLL,
    installedCapacitorBankKvar: installedCapKvar,
    shortCircuitRatioIscOverIl: iscOverIl,
    ieee519TddLimitPct: tddLimit,
    preFilterTddPct: preTdd,
    postFilterTddPct: postTdd,
    parallelResonanceOrder: hp,
    harmonicEvaluations: evals,
    passesIeee519TddLimit: postTdd <= tddLimit,
  };
}
