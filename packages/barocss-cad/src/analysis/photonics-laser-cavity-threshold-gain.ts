/**
 * Laser Physics Cavity Threshold Gain, Rigrod Output Coupler & Schawlow-Townes Linewidth Solver
 *
 * Benchmarks LASCAD, RP Fiber Power & Yariv/Koechner Solid-State Laser Engineering:
 * - Round-trip mirror loss alpha_m, total threshold gain g_th, photon lifetime tau_c & FSR
 * - Quantum-defect slope efficiency eta_s, threshold absorbed pump power P_th & optical output P_out
 * - Optimal output coupler transmission T_2,opt & reflectivity R_2,opt maximizing output power
 * - Fundamental quantum-limited Schawlow-Townes spectral linewidth Delta_nu_ST
 */

export interface LaserCavityThresholdInput {
  /** Lasing emission wavelength lambda_L (nm, e.g. 1064 for Nd:YAG) */
  lasingWavelengthNm: number;
  /** Optical pump wavelength lambda_p (nm, e.g. 808 for Nd:YAG, must be < lasingWavelengthNm) */
  pumpWavelengthNm: number;
  /** Active gain medium length L_g (m, e.g. 0.05) */
  gainLengthM: number;
  /** Total physical optical cavity length L_cav (m, >= gainLengthM) */
  cavityLengthM: number;
  /** Effective cavity refractive index n_eff (default 1.5) */
  effectiveRefractiveIndex?: number;
  /** Distributed internal passive scattering/absorption loss alpha_i (1/m, e.g. 0.2) */
  internalLossPerM: number;
  /** Rear high-reflectivity mirror reflectance R_1 (0 < R_1 <= 1, default 0.999) */
  rearMirrorReflectivity?: number;
  /** Output coupler mirror reflectance R_2 (0 < R_2 < 1, e.g. 0.90) */
  outputCouplerReflectivity: number;
  /** Gain medium saturation intensity I_sat (W/m^2, e.g. 2.9e7 for Nd:YAG) */
  saturationIntensityWPerM2: number;
  /** Fundamental intracavity laser mode cross-section area A_m (m^2, e.g. 1e-6) */
  modeAreaM2: number;
  /** Absorbed pump optical power P_abs (W) */
  absorbedPumpPowerW: number;
  /** Pump-to-laser spatial mode overlap efficiency eta_mode (default 0.85) */
  modeOverlapEfficiency?: number;
}

export interface LaserCavityThresholdResult {
  /** Mirror output-coupling loss alpha_m & threshold gain coefficient g_th (1/m) */
  mirrorLossPerM: number;
  thresholdGainPerM: number;
  /** Round-trip internal loss delta_i & mirror loss delta_m (dimensionless) */
  roundTripInternalLoss: number;
  roundTripMirrorLoss: number;
  /** Cavity free spectral range FSR (MHz), photon lifetime tau_c (ns) & cold linewidth (MHz) */
  freeSpectralRangeMhz: number;
  photonLifetimeNs: number;
  coldCavityLinewidthMhz: number;
  /** Quantum defect efficiency eta_q, extraction efficiency eta_ext & optical slope efficiency */
  quantumDefectEfficiency: number;
  outputExtractionEfficiency: number;
  slopeEfficiency: number;
  /** Small-signal round-trip unsaturated gain 2*g_0*L_g at absorbedPumpPowerW */
  smallSignalRoundTripGain: number;
  /** Threshold absorbed pump power P_th (W) & continuous-wave laser output power P_out (W) */
  thresholdPumpPowerW: number;
  isAboveThreshold: boolean;
  outputOpticalPowerW: number;
  /** Optimal output-coupler transmission T_opt & reflectivity R_2,opt for current pump level */
  optimalOutputTransmission: number;
  optimalOutputCouplerReflectivity: number;
  /** Fundamental Schawlow-Townes quantum spectral linewidth Delta_nu_ST (Hz, null if below threshold) */
  schawlowTownesLinewidthHz: number | null;
}

const SPEED_OF_LIGHT = 299792458;
const PLANCK_H = 6.62607015e-34;

/**
 * Evaluates laser optical resonator threshold gain, slope efficiency, CW output power,
 * Yariv/Koechner optimal output coupling, and Schawlow-Townes spectral linewidth.
 */
export function analyzeLaserCavityThreshold(
  input: LaserCavityThresholdInput
): LaserCavityThresholdResult {
  const {
    lasingWavelengthNm: lambdaLNm,
    pumpWavelengthNm: lambdaPNm,
    gainLengthM: lg,
    cavityLengthM: lcav,
    effectiveRefractiveIndex: nEff = 1.5,
    internalLossPerM: alphaI,
    rearMirrorReflectivity: r1 = 0.999,
    outputCouplerReflectivity: r2,
    saturationIntensityWPerM2: iSat,
    modeAreaM2: areaM2,
    absorbedPumpPowerW: pAbs,
    modeOverlapEfficiency: etaMode = 0.85,
  } = input;

  if (
    lambdaLNm <= 0 ||
    lambdaPNm <= 0 ||
    lambdaPNm >= lambdaLNm ||
    lg <= 0 ||
    lcav < lg ||
    nEff < 1 ||
    alphaI < 0 ||
    r1 <= 0 ||
    r1 > 1 ||
    r2 <= 0 ||
    r2 >= 1 ||
    iSat <= 0 ||
    areaM2 <= 0 ||
    pAbs < 0 ||
    etaMode <= 0 ||
    etaMode > 1
  ) {
    throw new Error('Wavelengths (lambda_p < lambda_L), cavity dimensions, reflectivities, saturation intensity, and pump power must be valid');
  }

  const roundTripInternalLoss = 2 * alphaI * lg;
  const roundTripMirrorLoss = -Math.log(r1 * r2);
  const mirrorLossPerM = roundTripMirrorLoss / (2 * lg);
  const thresholdGainPerM = alphaI + mirrorLossPerM;

  const totalRoundTripLoss = roundTripInternalLoss + roundTripMirrorLoss;
  const roundTripTimeS = (2 * nEff * lcav) / SPEED_OF_LIGHT;
  const freeSpectralRangeMhz = 1 / (roundTripTimeS * 1e6);

  const photonLifetimeS = roundTripTimeS / Math.max(1e-12, totalRoundTripLoss);
  const photonLifetimeNs = photonLifetimeS * 1e9;
  const coldCavityLinewidthHz = 1 / (2 * Math.PI * photonLifetimeS);
  const coldCavityLinewidthMhz = coldCavityLinewidthHz / 1e6;

  const quantumDefectEfficiency = lambdaPNm / lambdaLNm;
  const outputExtractionEfficiency =
    totalRoundTripLoss > 0 ? roundTripMirrorLoss / totalRoundTripLoss : 0;
  const slopeEfficiency = quantumDefectEfficiency * outputExtractionEfficiency * etaMode;

  const pSatW = iSat * areaM2;
  const thresholdPumpPowerW =
    (pSatW * totalRoundTripLoss) / (2 * quantumDefectEfficiency * etaMode);
  const smallSignalRoundTripGain =
    (2 * pAbs * quantumDefectEfficiency * etaMode) / pSatW;

  const isAboveThreshold = pAbs > thresholdPumpPowerW;
  const outputOpticalPowerW = isAboveThreshold
    ? slopeEfficiency * (pAbs - thresholdPumpPowerW)
    : 0;

  // Classic Koechner / Yariv optimal output coupler transmission: T_opt = sqrt(2*g0*L * delta_i) - delta_i
  const rawOptT =
    smallSignalRoundTripGain > roundTripInternalLoss && roundTripInternalLoss > 0
      ? Math.sqrt(smallSignalRoundTripGain * roundTripInternalLoss) - roundTripInternalLoss
      : 0;
  const optimalOutputTransmission = Math.max(0.001, Math.min(0.95, rawOptT));
  const optimalOutputCouplerReflectivity = Math.exp(-optimalOutputTransmission);

  const photonEnergyJ = (PLANCK_H * SPEED_OF_LIGHT) / (lambdaLNm * 1e-9);
  const schawlowTownesLinewidthHz =
    outputOpticalPowerW > 1e-12
      ? (2 * Math.PI * photonEnergyJ * coldCavityLinewidthHz * coldCavityLinewidthHz) /
        outputOpticalPowerW
      : null;

  return {
    mirrorLossPerM,
    thresholdGainPerM,
    roundTripInternalLoss,
    roundTripMirrorLoss,
    freeSpectralRangeMhz,
    photonLifetimeNs,
    coldCavityLinewidthMhz,
    quantumDefectEfficiency,
    outputExtractionEfficiency,
    slopeEfficiency,
    smallSignalRoundTripGain,
    thresholdPumpPowerW,
    isAboveThreshold,
    outputOpticalPowerW,
    optimalOutputTransmission,
    optimalOutputCouplerReflectivity,
    schawlowTownesLinewidthHz,
  };
}
