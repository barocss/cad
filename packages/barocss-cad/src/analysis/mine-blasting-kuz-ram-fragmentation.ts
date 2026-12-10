/**
 * Open-Pit Rock Blasting Fragmentation & Ground Vibration Solver (Kuz-Ram & USBM)
 *
 * Benchmarks JKSimBlast, Orica ShotPlus & Cunningham (1987) Kuz-Ram blast design:
 * - Blasthole geometry, charge mass per hole Q_e, rock volume V_0 & specific powder factor K
 * - Kuznetsov mean fragment size X_50 and Cunningham Rosin-Rammler uniformity index n
 * - Characteristic size X_c, 80% passing size X_80, oversize boulder & fines percentages
 * - USBM square-root scaled distance & Peak Particle Velocity (PPV) structural compliance
 */

export interface MineBlastingKuzRamInput {
  /** Lilly / Cunningham rock blastability factor A (typically 1 soft .. 7 medium .. 13 very hard) */
  rockFactorA: number;
  /** Blast row burden B (m) */
  burdenM: number;
  /** Hole-to-hole spacing S (m) */
  spacingM: number;
  /** Bench height H (m) */
  benchHeightM: number;
  /** Subdrill depth J below bench floor (m, default 0.3 * B) */
  subdrillM?: number;
  /** Inert collar stemming length T (m) */
  stemmingLengthM: number;
  /** Blasthole diameter D (mm, e.g. 165 mm) */
  holeDiameterMm: number;
  /** Explosive bulk density rho_e (g/cm^3, e.g. 0.85 ANFO, 1.20 emulsion) */
  explosiveDensityGPerCm3: number;
  /** Explosive Relative Weight Strength RWS (ANFO = 100, emulsion ~ 115) */
  explosiveRws?: number;
  /** Standard deviation of drilling deviation accuracy W (m, default 0.15) */
  drillingDeviationM?: number;
  /** Oversize boulder cutoff size X_over (mm, default 800) */
  oversizeThresholdMm?: number;
  /** Fines cutoff size X_fine (mm, default 50) */
  finesThresholdMm?: number;
  /** Distance from blast to nearest sensitive structure for USBM PPV (m, default 300) */
  vibrationDistanceM?: number;
  /** USBM site transmission constant K_s for metric (mm/s, m, kg; default 1140) */
  usbmSiteConstantK?: number;
  /** USBM site attenuation exponent beta (default 1.6) */
  usbmAttenuationBeta?: number;
  /** Maximum allowable ground vibration PPV (mm/s, default 25) */
  maxAllowablePpvMmPerS?: number;
}

export interface MineBlastingKuzRamResult {
  /** Total drilled hole length L_hole = H + J (m) */
  totalHoleLengthM: number;
  /** Explosive column charge length L_c = L_hole - T (m) */
  chargeLengthM: number;
  /** Linear explosive loading density q_l (kg/m) */
  linearChargeDensityKgPerM: number;
  /** Total explosive charge mass per blasthole Q_e (kg) */
  chargeMassPerHoleKg: number;
  /** Broken rock volume per blasthole V_0 = B * S * H (m^3) */
  rockVolumePerHoleM3: number;
  /** Specific powder factor K = Q_e / V_0 (kg/m^3) */
  powderFactorKgPerM3: number;
  /** Kuznetsov 50% passing mean fragment size X_50 (mm) */
  meanFragmentSizeX50Mm: number;
  /** Cunningham Rosin-Rammler uniformity exponent n */
  uniformityExponentN: number;
  /** Rosin-Rammler characteristic size X_c (mm) */
  characteristicSizeXcMm: number;
  /** 80% passing crusher feed size X_80 (mm) */
  size80PassingX80Mm: number;
  /** Oversize boulder percentage retained above oversizeThresholdMm (%) */
  oversizePercent: number;
  /** Fines percentage passing finesThresholdMm (%) */
  finesPercent: number;
  /** USBM square-root scaled distance SD = R / sqrt(Q_e) (m / kg^0.5) */
  scaledDistanceMPerSqrtKg: number;
  /** Predicted Peak Particle Velocity PPV (mm/s) */
  peakParticleVelocityMmPerS: number;
  /** True when PPV <= maxAllowablePpvMmPerS */
  withinVibrationLimit: boolean;
}

/**
 * Evaluates the Rosin-Rammler cumulative passing fraction P(x) in [0, 1]
 * given fragment size x (mm), median size X_50 (mm), and uniformity exponent n.
 */
export function evaluateRosinRammlerPassing(
  sizeMm: number,
  meanFragmentSizeX50Mm: number,
  uniformityExponentN: number
): number {
  if (sizeMm < 0 || meanFragmentSizeX50Mm <= 0 || uniformityExponentN <= 0) {
    throw new Error('Size must be >= 0, and X50 and uniformity exponent n must be > 0');
  }
  if (sizeMm === 0) return 0;
  return 1 - Math.exp(-Math.LN2 * Math.pow(sizeMm / meanFragmentSizeX50Mm, uniformityExponentN));
}

/**
 * Computes Kuz-Ram blast fragmentation size distribution and USBM ground vibration PPV
 * for an open-pit bench blasting pattern.
 */
export function analyzeMineBlastingKuzRam(
  input: MineBlastingKuzRamInput
): MineBlastingKuzRamResult {
  const {
    rockFactorA: A,
    burdenM: B,
    spacingM: S,
    benchHeightM: H,
    subdrillM: J = 0.3 * input.burdenM,
    stemmingLengthM: T,
    holeDiameterMm: D,
    explosiveDensityGPerCm3: rhoE,
    explosiveRws: rws = 100,
    drillingDeviationM: W = 0.15,
    oversizeThresholdMm = 800,
    finesThresholdMm = 50,
    vibrationDistanceM = 300,
    usbmSiteConstantK = 1140,
    usbmAttenuationBeta = 1.6,
    maxAllowablePpvMmPerS = 25,
  } = input;

  if (A <= 0 || B <= 0 || S <= 0 || H <= 0 || J < 0 || T < 0 || D <= 0 || rhoE <= 0 || rws <= 0) {
    throw new Error('Rock factor, pattern geometry, hole diameter, density, and RWS must be valid positive values');
  }
  if (W < 0 || W >= B) {
    throw new Error('Drilling deviation W must satisfy 0 <= W < burden B');
  }
  if (vibrationDistanceM <= 0 || usbmSiteConstantK <= 0 || usbmAttenuationBeta <= 0) {
    throw new Error('USBM vibration distance and site parameters must be strictly positive');
  }

  const totalHoleLengthM = H + J;
  const chargeLengthM = totalHoleLengthM - T;
  if (chargeLengthM <= 0) {
    throw new Error('Stemming length T must be strictly less than total hole length H + J');
  }

  const holeDiameterM = D / 1000;
  const linearChargeDensityKgPerM = (Math.PI / 4) * holeDiameterM * holeDiameterM * (rhoE * 1000);
  const chargeMassPerHoleKg = linearChargeDensityKgPerM * chargeLengthM;
  const rockVolumePerHoleM3 = B * S * H;
  const powderFactorKgPerM3 = chargeMassPerHoleKg / rockVolumePerHoleM3;

  // Kuznetsov equation (cm -> mm)
  const x50Cm =
    A *
    Math.pow(powderFactorKgPerM3, -0.8) *
    Math.pow(chargeMassPerHoleKg, 1 / 6) *
    Math.pow(115 / rws, 19 / 30);
  const meanFragmentSizeX50Mm = x50Cm * 10;

  // Cunningham (1987) uniformity index n
  const rawN =
    (2.2 - (14 * B) / D) *
    Math.sqrt((1 + S / B) / 2) *
    (1 - W / B) *
    Math.pow(chargeLengthM / H, 0.1);
  const uniformityExponentN = Math.max(0.6, Math.min(2.5, rawN));

  const characteristicSizeXcMm = meanFragmentSizeX50Mm / Math.pow(Math.LN2, 1 / uniformityExponentN);
  const size80PassingX80Mm = characteristicSizeXcMm * Math.pow(-Math.log(0.2), 1 / uniformityExponentN);

  const passingOver = evaluateRosinRammlerPassing(
    oversizeThresholdMm,
    meanFragmentSizeX50Mm,
    uniformityExponentN
  );
  const passingFines = evaluateRosinRammlerPassing(
    finesThresholdMm,
    meanFragmentSizeX50Mm,
    uniformityExponentN
  );
  const oversizePercent = (1 - passingOver) * 100;
  const finesPercent = passingFines * 100;

  const scaledDistanceMPerSqrtKg = vibrationDistanceM / Math.sqrt(chargeMassPerHoleKg);
  const peakParticleVelocityMmPerS =
    usbmSiteConstantK * Math.pow(scaledDistanceMPerSqrtKg, -usbmAttenuationBeta);
  const withinVibrationLimit = peakParticleVelocityMmPerS <= maxAllowablePpvMmPerS;

  return {
    totalHoleLengthM,
    chargeLengthM,
    linearChargeDensityKgPerM,
    chargeMassPerHoleKg,
    rockVolumePerHoleM3,
    powderFactorKgPerM3,
    meanFragmentSizeX50Mm,
    uniformityExponentN,
    characteristicSizeXcMm,
    size80PassingX80Mm,
    oversizePercent,
    finesPercent,
    scaledDistanceMPerSqrtKg,
    peakParticleVelocityMmPerS,
    withinVibrationLimit,
  };
}
