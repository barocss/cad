/**
 * Photonics Fiber Bragg Grating (FBG) Optical Sensor & WDM Filter Solver (Erdogan CMT)
 *
 * Benchmarks OptiGrating, Lumerical & Erdogan (1997) Coupled-Mode Theory:
 * - Unstrained Bragg resonance lambda_B = 2 * n_eff * Lambda
 * - Exact coupled-mode reflectance spectrum R(lambda), peak reflectivity tanh^2(kappa*L) & notch dB
 * - First-zero bandwidth (FWFZ) & bisection-solved exact FWHM spectral linewidth
 * - Axial strain sensitivity (pm/microstrain) & thermo-optic wavelength shift (pm/C)
 */

export interface FiberBraggGratingInput {
  /** Grating pitch / period Lambda (nm, e.g. 535.2 nm for 1550 nm C-band FBG) */
  gratingPeriodNm: number;
  /** Fundamental core mode effective refractive index n_eff (default 1.448) */
  effectiveCoreIndexNeff?: number;
  /** AC core refractive index modulation amplitude delta_n_eff (e.g. 2.5e-4) */
  indexModulationDeltaN: number;
  /** Physical uniform grating length L (mm, e.g. 10) */
  gratingLengthMm: number;
  /** Core optical mode power confinement overlap factor eta (default 0.80) */
  modeOverlapFactorEta?: number;
  /** Applied axial mechanical strain (microstrain, default 0) */
  appliedAxialStrainMicrostrain?: number;
  /** Temperature change from reference calibration Delta_T (C, default 0) */
  temperatureChangeC?: number;
  /** Silica effective photoelastic strain-optic constant p_e (default 0.22) */
  photoelasticConstantPe?: number;
  /** Fiber linear thermal expansion coefficient alpha_Lambda (1/C, default 0.55e-6) */
  thermalExpansionPerC?: number;
  /** Silica thermo-optic coefficient (1/n)*(dn/dT) (1/C, default 6.6e-6) */
  thermoOpticCoeffPerC?: number;
}

export interface FiberBraggGratingResult {
  /** Reference unstrained Bragg resonance wavelength lambda_B0 (nm) */
  referenceBraggWavelengthNm: number;
  /** Shifted Bragg resonance wavelength under strain & temperature lambda_B (nm) */
  shiftedBraggWavelengthNm: number;
  /** Strain-induced wavelength shift (pm) */
  strainWavelengthShiftPm: number;
  /** Temperature-induced wavelength shift (pm) */
  temperatureWavelengthShiftPm: number;
  /** Strain sensitivity S_eps (pm / microstrain) */
  strainSensitivityPmPerMicrostrain: number;
  /** Temperature sensitivity S_T (pm / C) */
  temperatureSensitivityPmPerC: number;
  /** Coupled-mode AC coupling coefficient kappa (1/m) */
  couplingCoeffKappaPerM: number;
  /** Dimensionless grating strength kappa * L */
  gratingStrengthKappaL: number;
  /** Peak resonant reflectivity R_max = tanh^2(kappa * L) (0..1) */
  peakReflectivity: number;
  /** Peak transmission notch isolation depth -10*log10(1 - R_max) (dB) */
  transmissionNotchDepthDb: number;
  /** Exact full-width between first spectral zeros FWFZ (nm) */
  firstZeroBandwidthNm: number;
  /** Exact coupled-mode Full-Width at Half-Maximum FWHM bandwidth (nm & pm) */
  fwhmBandwidthNm: number;
  fwhmBandwidthPm: number;
}

/**
 * Evaluates exact uniform Fiber Bragg Grating reflectance R(lambda) using
 * Erdogan (1997) coupled-mode theory.
 */
export function evaluateFbgReflectivity(
  wavelengthNm: number,
  braggWavelengthNm: number,
  effectiveIndexNeff: number,
  couplingCoeffKappaPerM: number,
  gratingLengthM: number
): number {
  if (wavelengthNm <= 0 || braggWavelengthNm <= 0 || effectiveIndexNeff <= 0 || couplingCoeffKappaPerM <= 0 || gratingLengthM <= 0) {
    throw new Error('Wavelengths, index, coupling coefficient, and grating length must be positive');
  }
  const lambdaM = wavelengthNm * 1e-9;
  const lambdaBM = braggWavelengthNm * 1e-9;
  const sigmaHat = 2 * Math.PI * effectiveIndexNeff * (1 / lambdaM - 1 / lambdaBM);
  const k2 = couplingCoeffKappaPerM * couplingCoeffKappaPerM;
  const s2 = sigmaHat * sigmaHat;

  if (Math.abs(sigmaHat) < 1e-12) {
    const th = Math.tanh(couplingCoeffKappaPerM * gratingLengthM);
    return th * th;
  }

  if (k2 > s2) {
    const gamma = Math.sqrt(k2 - s2);
    const sh = Math.sinh(gamma * gratingLengthM);
    const ch = Math.cosh(gamma * gratingLengthM);
    return (sh * sh) / (ch * ch - s2 / k2);
  }
  if (Math.abs(k2 - s2) < 1e-18) {
    const kl = couplingCoeffKappaPerM * gratingLengthM;
    return (kl * kl) / (1 + kl * kl);
  }
  const alpha = Math.sqrt(s2 - k2);
  const sn = Math.sin(alpha * gratingLengthM);
  const cs = Math.cos(alpha * gratingLengthM);
  const num = k2 * sn * sn;
  const den = s2 - k2 * cs * cs;
  return Math.max(0, Math.min(1, num / den));
}

/**
 * Analyzes a uniform Fiber Bragg Grating (FBG) optical filter and strain/temperature sensor.
 */
export function analyzeFiberBraggGrating(
  input: FiberBraggGratingInput
): FiberBraggGratingResult {
  const {
    gratingPeriodNm: pitchNm,
    effectiveCoreIndexNeff: nEff = 1.448,
    indexModulationDeltaN: dn,
    gratingLengthMm: lMm,
    modeOverlapFactorEta: eta = 0.8,
    appliedAxialStrainMicrostrain: strainMicro = 0,
    temperatureChangeC: deltaT = 0,
    photoelasticConstantPe: pe = 0.22,
    thermalExpansionPerC: alphaL = 0.55e-6,
    thermoOpticCoeffPerC: xi = 6.6e-6,
  } = input;

  if (pitchNm <= 0 || nEff <= 1 || dn <= 0 || lMm <= 0 || eta <= 0 || eta > 1) {
    throw new Error('Grating pitch, effective index (>1), index modulation, length, and overlap must be valid');
  }

  const referenceBraggWavelengthNm = 2 * nEff * pitchNm;
  const strainSensitivityPmPerMicrostrain = referenceBraggWavelengthNm * (1 - pe) * 1e-3;
  const temperatureSensitivityPmPerC = referenceBraggWavelengthNm * (alphaL + xi) * 1e3;

  const strainWavelengthShiftPm = strainSensitivityPmPerMicrostrain * strainMicro;
  const temperatureWavelengthShiftPm = temperatureSensitivityPmPerC * deltaT;
  const shiftedBraggWavelengthNm =
    referenceBraggWavelengthNm + (strainWavelengthShiftPm + temperatureWavelengthShiftPm) * 1e-3;

  const lambdaBM = referenceBraggWavelengthNm * 1e-9;
  const lengthM = lMm * 1e-3;
  const couplingCoeffKappaPerM = (Math.PI * eta * dn) / lambdaBM;
  const gratingStrengthKappaL = couplingCoeffKappaPerM * lengthM;

  const tanhKL = Math.tanh(gratingStrengthKappaL);
  const peakReflectivity = tanhKL * tanhKL;
  const transmissionNotchDepthDb =
    peakReflectivity < 1 - 1e-12 ? -10 * Math.log10(1 - peakReflectivity) : 120;

  // Erdogan Eq. 20 exact full-width between first zeros
  const firstZeroBandwidthNm =
    ((lambdaBM * lambdaBM) / (Math.PI * nEff * lengthM)) *
    Math.sqrt(gratingStrengthKappaL * gratingStrengthKappaL + Math.PI * Math.PI) *
    1e9;

  // Bisection on upper sideband [0, FWFZ/2] to find exact half-maximum reflectivity
  const targetHalfR = 0.5 * peakReflectivity;
  let lo = 0;
  let hi = 0.5 * firstZeroBandwidthNm;
  for (let i = 0; i < 60; i++) {
    const mid = 0.5 * (lo + hi);
    const rMid = evaluateFbgReflectivity(
      referenceBraggWavelengthNm + mid,
      referenceBraggWavelengthNm,
      nEff,
      couplingCoeffKappaPerM,
      lengthM
    );
    if (rMid > targetHalfR) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  const fwhmBandwidthNm = 2 * (0.5 * (lo + hi));
  const fwhmBandwidthPm = fwhmBandwidthNm * 1000;

  return {
    referenceBraggWavelengthNm,
    shiftedBraggWavelengthNm,
    strainWavelengthShiftPm,
    temperatureWavelengthShiftPm,
    strainSensitivityPmPerMicrostrain,
    temperatureSensitivityPmPerC,
    couplingCoeffKappaPerM,
    gratingStrengthKappaL,
    peakReflectivity,
    transmissionNotchDepthDb,
    firstZeroBandwidthNm,
    fwhmBandwidthNm,
    fwhmBandwidthPm,
  };
}
