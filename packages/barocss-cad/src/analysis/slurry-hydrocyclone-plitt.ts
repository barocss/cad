/**
 * Mineral-Processing Slurry Hydrocyclone Classifier Solver (Plitt Model)
 *
 * Benchmarks JKSimMet, Krebs Engineers & Metso hydrocyclone sizing tools:
 * - Plitt (1976) corrected cut size d50c (microns)
 * - Cyclone feed pressure drop Delta P (kPa) & slurry pressure head H_p (m)
 * - Volumetric flow split S = Q_underflow / Q_overflow & water bypass fraction R_f
 * - Plitt separation sharpness exponent m & analytical imperfection I = (d75 - d25)/(2*d50)
 * - Corrected and actual Rosin-Rammler partition efficiency curve E(d)
 */

export interface PlittCalibrationFactors {
  /** Multiplier for cut size d50c (default 1.0) */
  f1CutSize?: number;
  /** Multiplier for pressure drop Delta P (default 1.0) */
  f2PressureDrop?: number;
  /** Multiplier for volumetric flow split S (default 1.0) */
  f3FlowSplit?: number;
  /** Multiplier for sharpness parameter m (default 1.0) */
  f4Sharpness?: number;
}

export interface SlurryHydrocycloneInput {
  /** Cyclone cylindrical body diameter Dc (mm) */
  cycloneDiameterMm: number;
  /** Feed inlet equivalent diameter Di (mm) */
  inletDiameterMm: number;
  /** Overflow vortex finder diameter Do (mm) */
  vortexFinderDiameterMm: number;
  /** Underflow apex/spigot diameter Du (mm) */
  spigotDiameterMm: number;
  /** Free vortex height h from bottom of vortex finder to top of spigot (mm) */
  freeVortexHeightMm: number;
  /** Volumetric slurry feed rate Q (m^3/hr) */
  feedFlowRateM3PerHr: number;
  /** Feed solids volume fraction phi (0 < phi < 0.60) */
  feedSolidsVolumeFraction: number;
  /** Solid particle density rho_s (kg/m^3, e.g. 2650 for quartz) */
  solidDensityKgPerM3: number;
  /** Carrier liquid density rho_l (kg/m^3, default 1000 for water) */
  liquidDensityKgPerM3?: number;
  /** Optional Plitt plant calibration factors (defaults all 1.0) */
  calibrationFactors?: PlittCalibrationFactors;
  /** Particle diameters (microns) for partition curve evaluation */
  particleSizesMicrons?: number[];
}

export interface HydrocyclonePartitionPoint {
  diameterMicrons: number;
  correctedEfficiency: number;
  actualEfficiency: number;
}

export interface SlurryHydrocycloneResult {
  /** Slurry bulk density rho_slurry (kg/m^3) */
  slurryDensityKgPerM3: number;
  /** Feed solids mass fraction (wt%) */
  feedSolidsMassPercent: number;
  /** Volumetric feed rate (L/min) */
  feedFlowRateLpm: number;
  /** Feed inlet velocity v_i (m/s) */
  inletVelocityMPerS: number;
  /** Plitt corrected cut size d50c (microns) */
  d50cMicrons: number;
  /** Feed pressure drop Delta P (kPa) */
  pressureDropKpa: number;
  /** Feed pressure head in meters of slurry H_p (m) */
  slurryHeadM: number;
  /** Volumetric flow split S = Q_underflow / Q_overflow */
  volumetricFlowSplitS: number;
  /** Pulp volume recovery / water bypass fraction to underflow R_v = S / (1 + S) */
  bypassFractionRf: number;
  /** Underflow volumetric discharge rate (m^3/hr) */
  underflowRateM3PerHr: number;
  /** Overflow volumetric discharge rate (m^3/hr) */
  overflowRateM3PerHr: number;
  /** Plitt separation sharpness exponent m */
  sharpnessM: number;
  /** Corrected d25c (microns) */
  d25cMicrons: number;
  /** Corrected d75c (microns) */
  d75cMicrons: number;
  /** Analytical Ecart Probable imperfection I = (d75c - d25c) / (2 * d50c) */
  imperfectionI: number;
  /** Partition curve points evaluated across particle sizes */
  partitionCurve: HydrocyclonePartitionPoint[];
  /** True when operating within typical industrial spray-discharge regime (40 <= DeltaP <= 300 kPa, Rf < 0.45) */
  sprayDischargeRegime: boolean;
}

const DEFAULT_PARTICLE_SIZES_MICRONS = [5, 10, 20, 38, 53, 75, 106, 150, 212];
const GRAVITY_M_PER_S2 = 9.80665;

/**
 * Evaluates corrected and actual Plitt/Rosin-Rammler hydrocyclone partition efficiency
 * for a given particle diameter (microns).
 */
export function evaluatePlittPartition(
  diameterMicrons: number,
  d50cMicrons: number,
  sharpnessM: number,
  bypassFractionRf: number
): HydrocyclonePartitionPoint {
  if (diameterMicrons < 0 || d50cMicrons <= 0 || sharpnessM <= 0) {
    throw new Error('Diameter must be >= 0, and d50c and sharpness m must be strictly positive');
  }
  if (bypassFractionRf < 0 || bypassFractionRf >= 1) {
    throw new Error('Bypass fraction Rf must be in [0, 1)');
  }
  const ratio = diameterMicrons / d50cMicrons;
  const correctedEfficiency = 1 - Math.exp(-Math.LN2 * Math.pow(ratio, sharpnessM));
  const actualEfficiency = bypassFractionRf + (1 - bypassFractionRf) * correctedEfficiency;
  return {
    diameterMicrons,
    correctedEfficiency,
    actualEfficiency,
  };
}

/**
 * Solves mineral-processing hydrocyclone classification performance using the Plitt (1976) model.
 */
export function analyzeSlurryHydrocyclonePlitt(
  input: SlurryHydrocycloneInput
): SlurryHydrocycloneResult {
  const {
    cycloneDiameterMm,
    inletDiameterMm,
    vortexFinderDiameterMm,
    spigotDiameterMm,
    freeVortexHeightMm,
    feedFlowRateM3PerHr,
    feedSolidsVolumeFraction: phi,
    solidDensityKgPerM3,
    liquidDensityKgPerM3 = 1000,
    calibrationFactors = {},
    particleSizesMicrons = DEFAULT_PARTICLE_SIZES_MICRONS,
  } = input;

  if (
    cycloneDiameterMm <= 0 ||
    inletDiameterMm <= 0 ||
    vortexFinderDiameterMm <= 0 ||
    spigotDiameterMm <= 0 ||
    freeVortexHeightMm <= 0 ||
    feedFlowRateM3PerHr <= 0
  ) {
    throw new Error('All cyclone geometry dimensions and flow rate must be strictly positive');
  }
  if (phi <= 0 || phi >= 0.6) {
    throw new Error('Feed solids volume fraction phi must lie in (0, 0.60)');
  }
  if (solidDensityKgPerM3 <= liquidDensityKgPerM3 || liquidDensityKgPerM3 <= 0) {
    throw new Error('Solid density must exceed positive liquid density for centrifugal separation');
  }

  const f1 = calibrationFactors.f1CutSize ?? 1.0;
  const f2 = calibrationFactors.f2PressureDrop ?? 1.0;
  const f3 = calibrationFactors.f3FlowSplit ?? 1.0;
  const f4 = calibrationFactors.f4Sharpness ?? 1.0;

  // Convert to Plitt standard units: cm, L/min, g/cm^3, vol%
  const Dc = cycloneDiameterMm / 10;
  const Di = inletDiameterMm / 10;
  const Do = vortexFinderDiameterMm / 10;
  const Du = spigotDiameterMm / 10;
  const h = freeVortexHeightMm / 10;
  const qLpm = (feedFlowRateM3PerHr * 1000) / 60;
  const phiPct = phi * 100;
  const rhoS = solidDensityKgPerM3 / 1000;
  const rhoL = liquidDensityKgPerM3 / 1000;
  const slurryDensityKgPerM3 = phi * solidDensityKgPerM3 + (1 - phi) * liquidDensityKgPerM3;
  const rhoSlurry = slurryDensityKgPerM3 / 1000;
  const feedSolidsMassPercent = ((phi * solidDensityKgPerM3) / slurryDensityKgPerM3) * 100;

  const inletAreaM2 = Math.PI * Math.pow(inletDiameterMm / 2000, 2);
  const inletVelocityMPerS = feedFlowRateM3PerHr / 3600 / inletAreaM2;

  // 1. Plitt corrected cut size d50c (microns)
  const d50cMicrons =
    (f1 *
      50.5 *
      Math.pow(Dc, 0.46) *
      Math.pow(Di, 0.6) *
      Math.pow(Do, 1.21) *
      Math.exp(0.063 * phiPct)) /
    (Math.pow(Du, 0.71) *
      Math.pow(h, 0.38) *
      Math.pow(qLpm, 0.45) *
      Math.pow(rhoS - rhoL, 0.5));

  // 2. Plitt feed pressure drop Delta P (kPa) & slurry head Hp (m)
  const du2Do2 = Du * Du + Do * Do;
  const pressureDropKpa =
    (f2 * 1.88 * Math.pow(qLpm, 1.78) * Math.exp(0.0055 * phiPct)) /
    (Math.pow(Dc, 0.37) * Math.pow(Di, 0.94) * Math.pow(h, 0.28) * Math.pow(du2Do2, 0.87));

  const slurryHeadM = pressureDropKpa / (GRAVITY_M_PER_S2 * rhoSlurry);

  // 3. Plitt volumetric flow split S = Qu / Qo and bypass fraction Rf = Rv = S / (1 + S)
  const volumetricFlowSplitS =
    (f3 *
      1.9 *
      Math.pow(Du / Do, 3.31) *
      Math.pow(h, 0.54) *
      Math.pow(du2Do2, 0.36) *
      Math.exp(0.0054 * phiPct)) /
    (Math.pow(slurryHeadM, 0.24) * Math.pow(Dc, 1.11));

  const bypassFractionRf = volumetricFlowSplitS / (1 + volumetricFlowSplitS);
  const underflowRateM3PerHr = feedFlowRateM3PerHr * bypassFractionRf;
  const overflowRateM3PerHr = feedFlowRateM3PerHr - underflowRateM3PerHr;

  // 4. Plitt sharpness exponent m
  const sharpnessM =
    f4 * 1.94 * Math.exp(-1.58 * bypassFractionRf) * Math.pow((Dc * Dc * h) / qLpm, 0.15);

  const d25cMicrons = d50cMicrons * Math.pow(-Math.log(0.75) / Math.LN2, 1 / sharpnessM);
  const d75cMicrons = d50cMicrons * Math.pow(-Math.log(0.25) / Math.LN2, 1 / sharpnessM);
  const imperfectionI = (d75cMicrons - d25cMicrons) / (2 * d50cMicrons);

  const partitionCurve = particleSizesMicrons.map((d) =>
    evaluatePlittPartition(d, d50cMicrons, sharpnessM, bypassFractionRf)
  );

  const sprayDischargeRegime =
    pressureDropKpa >= 40 && pressureDropKpa <= 300 && bypassFractionRf < 0.45;

  return {
    slurryDensityKgPerM3,
    feedSolidsMassPercent,
    feedFlowRateLpm: qLpm,
    inletVelocityMPerS,
    d50cMicrons,
    pressureDropKpa,
    slurryHeadM,
    volumetricFlowSplitS,
    bypassFractionRf,
    underflowRateM3PerHr,
    overflowRateM3PerHr,
    sharpnessM,
    d25cMicrons,
    d75cMicrons,
    imperfectionI,
    partitionCurve,
    sprayDischargeRegime,
  };
}
