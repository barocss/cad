/**
 * Electrochemical Impedance Spectroscopy (EIS) Randles-Warburg Analyzer.
 *
 * Benchmarks Gamry Echem Analyst / ZView / Bard & Faulkner / ASTM G59 & G102:
 *  - Complex impedance Z(f) for Randles-CPE-Warburg circuit Rs + [CPE || (Rct + Zw)]
 *  - Semi-infinite Warburg diffusion Zw = sigma * (1 - j) / sqrt(omega)
 *  - Logarithmic frequency sweep generating Nyquist (Z', -Z'') & Bode (|Z|, phase) curves
 *  - Characteristic double-layer relaxation frequency & Stern-Geary corrosion rate (mm/yr)
 */

export interface RandlesCircuitParams {
  /** Uncompensated solution/electrolyte resistance Rs (Ohm). */
  solutionResistanceOhm: number;
  /** Charge-transfer (polarization) resistance Rct (Ohm). */
  chargeTransferResistanceOhm: number;
  /** Double-layer capacitance Cdl or CPE coefficient Q (F or S*s^alpha). */
  doubleLayerCapacitanceF: number;
  /** Constant Phase Element exponent alpha in (0.5, 1.0] (1.0 = ideal capacitor, default 1.0). */
  cpeExponentAlpha?: number;
  /** Semi-infinite Warburg diffusion coefficient sigma (Ohm * s^-0.5, default 0 = pure Randles). */
  warburgSigmaOhmSqrtS?: number;
}

export interface EisSweepInput extends RandlesCircuitParams {
  /** Minimum sweep frequency f_min (Hz, default 0.01). */
  minFrequencyHz?: number;
  /** Maximum sweep frequency f_max (Hz, default 1e5). */
  maxFrequencyHz?: number;
  /** Number of logarithmically spaced points per decade (default 5). */
  pointsPerDecade?: number;
  /** Exposed working electrode surface area (cm^2, default 1.0). */
  electrodeAreaCm2?: number;
  /** Anodic Tafel slope beta_a (mV/decade, default 120). */
  anodicTafelMvPerDec?: number;
  /** Cathodic Tafel slope beta_c (mV/decade, default 120). */
  cathodicTafelMvPerDec?: number;
  /** Alloy equivalent weight EW (g/eq, default 27.92 for Fe -> Fe2+). */
  alloyEquivalentWeight?: number;
  /** Alloy density rho (g/cm^3, default 7.87 for carbon steel). */
  alloyDensityGPerCm3?: number;
}

export interface EisFrequencyPoint {
  frequencyHz: number;
  zRealOhm: number;
  zImagOhm: number;
  /** Positive Nyquist vertical axis value (-Z''). */
  negZImagOhm: number;
  magnitudeOhm: number;
  phaseDeg: number;
}

export interface EisRandlesResult {
  /** High-frequency real intercept Rs (Ohm). */
  highFreqInterceptOhm: number;
  /** Characteristic RC semicircle apex frequency f_c = 1 / (2*pi*Rct*Cdl) (Hz). */
  characteristicFrequencyHz: number;
  /** Interfacial double-layer relaxation time constant tau = Rct * Cdl (s). */
  timeConstantS: number;
  /** Maximum capacitive phase angle magnitude across sweep (deg, negative). */
  peakCapacitivePhaseDeg: number;
  /** Frequency at peak capacitive phase angle (Hz). */
  peakPhaseFrequencyHz: number;
  /** Stern-Geary proportionality constant B (mV). */
  sternGearyConstantMv: number;
  /** Area-normalized polarization resistance Rp = Rct * A (Ohm*cm^2). */
  areaPolarizationResistanceOhmCm2: number;
  /** Corrosion current density i_corr (uA/cm^2). */
  corrosionCurrentDensityUaPerCm2: number;
  /** Uniform ASTM G102 corrosion penetration rate (mm/year). */
  corrosionRateMmPerYear: number;
  /** Logarithmic frequency sweep points (high frequency to low frequency). */
  sweep: EisFrequencyPoint[];
}

/**
 * Evaluates complex Randles-CPE-Warburg impedance Z(f) at a single frequency f (Hz).
 */
export function evaluateRandlesImpedance(
  params: RandlesCircuitParams,
  frequencyHz: number,
): EisFrequencyPoint {
  const rs = params.solutionResistanceOhm;
  const rct = params.chargeTransferResistanceOhm;
  const qCpe = params.doubleLayerCapacitanceF;
  const alpha = params.cpeExponentAlpha ?? 1.0;
  const sigma = params.warburgSigmaOhmSqrtS ?? 0;

  if (
    rs < 0 ||
    rct <= 0 ||
    qCpe <= 0 ||
    alpha <= 0.5 ||
    alpha > 1.0 ||
    sigma < 0 ||
    frequencyHz <= 0
  ) {
    throw new Error('Invalid Randles circuit parameters or frequency.');
  }

  const omega = 2 * Math.PI * frequencyHz;
  const warbMag = sigma / Math.sqrt(omega);

  // Faradaic branch Z_F = (Rct + warbMag) - j * warbMag
  const zfRe = rct + warbMag;
  const zfIm = -warbMag;
  const zfSq = zfRe * zfRe + zfIm * zfIm;
  // Admittance Y_F = 1 / Z_F
  const yfRe = zfRe / zfSq;
  const yfIm = -zfIm / zfSq;

  // CPE admittance Y_CPE = Q * omega^alpha * (cos(alpha*pi/2) + j * sin(alpha*pi/2))
  const cpeMag = qCpe * Math.pow(omega, alpha);
  const cpeAngle = (alpha * Math.PI) / 2;
  const ycRe = cpeMag * Math.cos(cpeAngle);
  const ycIm = cpeMag * Math.sin(cpeAngle);

  // Parallel combination Y_p = Y_F + Y_CPE
  const ypRe = yfRe + ycRe;
  const ypIm = yfIm + ycIm;
  const ypSq = ypRe * ypRe + ypIm * ypIm;

  const zRealOhm = rs + ypRe / ypSq;
  const zImagOhm = -ypIm / ypSq;
  const magnitudeOhm = Math.hypot(zRealOhm, zImagOhm);
  const phaseDeg = (Math.atan2(zImagOhm, zRealOhm) * 180) / Math.PI;

  return {
    frequencyHz,
    zRealOhm,
    zImagOhm,
    negZImagOhm: -zImagOhm,
    magnitudeOhm,
    phaseDeg,
  };
}

/**
 * Runs a logarithmic Electrochemical Impedance Spectroscopy (EIS) sweep on a
 * Randles-Warburg equivalent circuit and computes Stern-Geary corrosion kinetics.
 */
export function analyzeElectrochemicalImpedanceRandles(
  input: EisSweepInput,
): EisRandlesResult {
  const fMin = input.minFrequencyHz ?? 0.01;
  const fMax = input.maxFrequencyHz ?? 1e5;
  const ptsPerDecade = input.pointsPerDecade ?? 5;
  const areaCm2 = input.electrodeAreaCm2 ?? 1.0;
  const betaA = input.anodicTafelMvPerDec ?? 120;
  const betaC = input.cathodicTafelMvPerDec ?? 120;
  const ew = input.alloyEquivalentWeight ?? 27.92;
  const rho = input.alloyDensityGPerCm3 ?? 7.87;

  if (
    fMin <= 0 ||
    fMax <= fMin ||
    ptsPerDecade < 1 ||
    areaCm2 <= 0 ||
    betaA <= 0 ||
    betaC <= 0 ||
    ew <= 0 ||
    rho <= 0
  ) {
    throw new Error('Invalid EIS frequency range or corrosion kinetics parameters.');
  }

  const decades = Math.log10(fMax / fMin);
  const totalSteps = Math.max(2, Math.round(decades * ptsPerDecade));
  const sweep: EisFrequencyPoint[] = [];

  let peakCapacitivePhaseDeg = 0;
  let peakPhaseFrequencyHz = fMax;

  // Standard EIS sweep runs from high frequency down to low frequency
  for (let i = 0; i <= totalSteps; i++) {
    const logF = Math.log10(fMax) - (decades * i) / totalSteps;
    const freq = Math.pow(10, logF);
    const pt = evaluateRandlesImpedance(input, freq);
    sweep.push(pt);
    if (pt.phaseDeg < peakCapacitivePhaseDeg) {
      peakCapacitivePhaseDeg = pt.phaseDeg;
      peakPhaseFrequencyHz = freq;
    }
  }

  const timeConstantS =
    input.chargeTransferResistanceOhm * input.doubleLayerCapacitanceF;
  const characteristicFrequencyHz = 1 / (2 * Math.PI * timeConstantS);

  // Stern-Geary corrosion rate per ASTM G59 & G102
  const sternGearyConstantMv = (betaA * betaC) / (Math.LN10 * (betaA + betaC));
  const areaPolarizationResistanceOhmCm2 =
    input.chargeTransferResistanceOhm * areaCm2;
  // B in mV / Rp in Ohm*cm^2 => mA/cm^2 => * 1000 => uA/cm^2
  const corrosionCurrentDensityUaPerCm2 =
    (sternGearyConstantMv * 1000) / areaPolarizationResistanceOhmCm2;
  const corrosionRateMmPerYear =
    (3.27e-3 * corrosionCurrentDensityUaPerCm2 * ew) / rho;

  return {
    highFreqInterceptOhm: input.solutionResistanceOhm,
    characteristicFrequencyHz,
    timeConstantS,
    peakCapacitivePhaseDeg,
    peakPhaseFrequencyHz,
    sternGearyConstantMv,
    areaPolarizationResistanceOhmCm2,
    corrosionCurrentDensityUaPerCm2,
    corrosionRateMmPerYear,
    sweep,
  };
}
