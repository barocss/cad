/**
 * Optical Fabry-Perot Etalon & Resonator Cavity Solver
 *
 * Benchmarks Zemax OpticStudio, VirtualLab Fusion & Thorlabs etalon analysis:
 * - Free Spectral Range (FSR) in frequency (GHz) and wavelength (nm)
 * - Coefficient of finesse F, exact reflection finesse (arcsin), and Airy transmission T(phi)
 * - Spectral FWHM linewidth (MHz & pm), chromatic resolving power R = m * F_ref
 * - Mirror absorption/scatter peak transmission penalty, contrast ratio, Q-factor & photon lifetime
 */

export interface FabryPerotEtalonInput {
  /** Power reflectivity R of mirror 1 (0 < R < 1) */
  mirrorReflectivityR: number;
  /** Optional mirror 2 reflectivity R2 (defaults to mirrorReflectivityR for symmetric cavity) */
  mirrorReflectivityR2?: number;
  /** Physical mirror spacing d (mm) */
  cavitySpacingMm: number;
  /** Cavity medium refractive index n (default 1.0 for air/vacuum, e.g. 1.458 fused silica) */
  refractiveIndexN?: number;
  /** Vacuum center wavelength lambda_0 (nm) */
  wavelengthNm: number;
  /** Internal angle of incidence theta_i inside cavity (degrees, default 0) */
  incidenceAngleDeg?: number;
  /** Single-mirror absorption/scattering loss fraction A (0 <= A < 1 - R, default 0) */
  mirrorLossA?: number;
}

export interface FabryPerotEtalonResult {
  /** Geometric-mean effective mirror reflectivity R_eff = sqrt(R1 * R2) */
  effectiveReflectivityR: number;
  /** Round-trip optical path difference OPD = 2 * n * d * cos(theta) (mm) */
  opticalPathDifferenceMm: number;
  /** Longitudinal interference order m = OPD / lambda_0 */
  interferenceOrderM: number;
  /** Optical center frequency nu_0 = c / lambda_0 (THz) */
  centerFrequencyThz: number;
  /** Free Spectral Range in frequency Delta_nu_FSR (GHz) */
  fsrGhz: number;
  /** Free Spectral Range in wavelength Delta_lambda_FSR (nm) */
  fsrNm: number;
  /** Coefficient of finesse F = 4 * R / (1 - R)^2 */
  coefficientOfFinesseF: number;
  /** Exact reflection finesse F_ref = pi / (2 * arcsin((1 - R)/(2*sqrt(R)))) */
  reflectionFinesse: number;
  /** Spectral FWHM bandwidth in frequency (MHz) */
  fwhmMhz: number;
  /** Spectral FWHM bandwidth in wavelength (pm) */
  fwhmPm: number;
  /** Peak resonant transmission T_max (accounting for mirror loss A) */
  peakTransmission: number;
  /** Minimum off-resonance transmission T_min */
  minTransmission: number;
  /** Fringe contrast ratio C = T_max / T_min = 1 + F */
  contrastRatio: number;
  /** Chromatic resolving power R_res = m * F_ref = lambda_0 / delta_lambda */
  resolvingPower: number;
  /** Optical resonator quality factor Q = nu_0 / delta_nu_FWHM */
  cavityQualityFactorQ: number;
  /** Intracavity photon lifetime tau_p = 1 / (2 * pi * delta_nu_FWHM) (ns) */
  photonLifetimeNs: number;
}

const SPEED_OF_LIGHT_M_PER_S = 299792458;

/**
 * Evaluates the Fabry-Perot Airy transmission function T(phi) at round-trip phase shift phi (rad),
 * including symmetric mirror absorption/scatter loss A.
 */
export function evaluateAiryTransmission(
  roundTripPhaseRad: number,
  effectiveReflectivityR: number,
  mirrorLossA = 0
): number {
  if (effectiveReflectivityR <= 0 || effectiveReflectivityR >= 1) {
    throw new Error('Effective mirror reflectivity R must lie strictly in (0, 1)');
  }
  if (mirrorLossA < 0 || mirrorLossA >= 1 - effectiveReflectivityR) {
    throw new Error('Mirror loss A must satisfy 0 <= A < 1 - R');
  }
  const oneMinusR = 1 - effectiveReflectivityR;
  const tMax = Math.pow((oneMinusR - mirrorLossA) / oneMinusR, 2);
  const coeffF = (4 * effectiveReflectivityR) / (oneMinusR * oneMinusR);
  const sinHalf = Math.sin(roundTripPhaseRad / 2);
  return tMax / (1 + coeffF * sinHalf * sinHalf);
}

/**
 * Analyzes an optical Fabry-Perot etalon or passive laser resonator cavity.
 */
export function analyzeFabryPerotEtalon(
  input: FabryPerotEtalonInput
): FabryPerotEtalonResult {
  const {
    mirrorReflectivityR: r1,
    mirrorReflectivityR2: r2 = r1,
    cavitySpacingMm: dMm,
    refractiveIndexN: n = 1.0,
    wavelengthNm,
    incidenceAngleDeg = 0,
    mirrorLossA = 0,
  } = input;

  if (r1 <= 0 || r1 >= 1 || r2 <= 0 || r2 >= 1) {
    throw new Error('Mirror reflectivities R1 and R2 must lie strictly in (0, 1)');
  }
  if (dMm <= 0 || n <= 0 || wavelengthNm <= 0) {
    throw new Error('Cavity spacing, refractive index, and wavelength must be strictly positive');
  }
  if (incidenceAngleDeg < 0 || incidenceAngleDeg >= 90) {
    throw new Error('Internal incidence angle must lie in [0, 90) degrees');
  }

  const rEff = Math.sqrt(r1 * r2);
  const oneMinusR = 1 - rEff;
  if (mirrorLossA < 0 || mirrorLossA >= oneMinusR) {
    throw new Error('Mirror loss A must satisfy 0 <= A < 1 - R_eff');
  }

  const cosTheta = Math.cos((incidenceAngleDeg * Math.PI) / 180);
  const opdMm = 2 * n * dMm * cosTheta;
  const opdM = opdMm * 1e-3;
  const lambdaM = wavelengthNm * 1e-9;

  const interferenceOrderM = opdM / lambdaM;
  const centerFrequencyHz = SPEED_OF_LIGHT_M_PER_S / lambdaM;
  const centerFrequencyThz = centerFrequencyHz / 1e12;

  const fsrHz = SPEED_OF_LIGHT_M_PER_S / opdM;
  const fsrGhz = fsrHz / 1e9;
  const fsrNm = (lambdaM * lambdaM) / opdM * 1e9;

  const coefficientOfFinesseF = (4 * rEff) / (oneMinusR * oneMinusR);
  const invSqrtF = oneMinusR / (2 * Math.sqrt(rEff));
  const reflectionFinesse =
    invSqrtF < 1 ? Math.PI / (2 * Math.asin(invSqrtF)) : (Math.PI * Math.sqrt(rEff)) / oneMinusR;

  const fwhmHz = fsrHz / reflectionFinesse;
  const fwhmMhz = fwhmHz / 1e6;
  const fwhmPm = (fsrNm / reflectionFinesse) * 1000;

  const peakTransmission = evaluateAiryTransmission(0, rEff, mirrorLossA);
  const minTransmission = evaluateAiryTransmission(Math.PI, rEff, mirrorLossA);
  const contrastRatio = 1 + coefficientOfFinesseF;

  const resolvingPower = interferenceOrderM * reflectionFinesse;
  const cavityQualityFactorQ = centerFrequencyHz / fwhmHz;
  const photonLifetimeNs = (1 / (2 * Math.PI * fwhmHz)) * 1e9;

  return {
    effectiveReflectivityR: rEff,
    opticalPathDifferenceMm: opdMm,
    interferenceOrderM,
    centerFrequencyThz,
    fsrGhz,
    fsrNm,
    coefficientOfFinesseF,
    reflectionFinesse,
    fwhmMhz,
    fwhmPm,
    peakTransmission,
    minTransmission,
    contrastRatio,
    resolvingPower,
    cavityQualityFactorQ,
    photonLifetimeNs,
  };
}
