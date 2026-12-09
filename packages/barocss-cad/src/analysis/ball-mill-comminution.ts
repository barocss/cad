/**
 * Mineral Processing Bond Ball Mill Comminution, Critical Speed & Pinion Power Sizing
 *
 * Benchmarks mineral processing & grinding-circuit CAE tools (Metso Outotec, JKSimMet,
 * Molycop Tools, Rowland & Kjos Ball Mill Design) with classical comminution mechanics:
 *  - Bond's Third Theory of Comminution: W = 10 * W_i * (1/sqrt(P_80) - 1/sqrt(F_80)) (kWh/t)
 *  - Rowland industrial efficiency correction factors: EF1 (dry grinding 1.3),
 *    EF2 (open circuit), EF3 (mill diameter scaling (2.44/D)^0.2), EF4 (oversize feed),
 *    EF5 (fineness of grind P_80 < 75 um)
 *  - Mill critical speed N_c = 42.3 / sqrt(D_m) (RPM) and operating % of critical speed
 *  - Steel grinding ball charge volume & mass, and Bond/Hogg-Fuerstenau mill shell power draw
 *  - Recommended top make-up ball diameter B_max (Bond formula) and motor rating kW
 */

export type MillCircuitMode = 'wet-closed' | 'wet-open' | 'dry-closed' | 'dry-open';

export interface BondBallMillInput {
  /** Ore Bond Ball Mill Work Index W_i (kWh / metric tonne, typically 8 - 22 kWh/t). */
  readonly bondWorkIndexKWhPerTonne: number;
  /** Fresh feed 80% passing particle size F_80 (micrometers, e.g. 2000 - 15000 um). */
  readonly feedP80Um: number;
  /** Product 80% passing particle size P_80 (micrometers, < feedP80Um, e.g. 45 - 300 um). */
  readonly productP80Um: number;
  /** Target dry ore throughput tonnage (metric tonnes / hour). */
  readonly throughputTonnesPerHr: number;
  /** Mill inside-liner diameter D (m, e.g. 2.44 - 7.3 m). */
  readonly millDiameterInsideLinersM: number;
  /** Mill effective grinding length L (m, EGL). */
  readonly millEffectiveLengthM: number;
  /** Operating fraction of critical speed phi_c (typically 0.68 - 0.78). */
  readonly fractionCriticalSpeed?: number;
  /** Volumetric ball charge filling J (fraction of mill volume, typically 0.30 - 0.42). */
  readonly ballChargeFillingFraction?: number;
  /** Grinding circuit configuration (governs Rowland EF1 dry & EF2 open-circuit factors). */
  readonly circuitMode?: MillCircuitMode;
  /** Ore specific gravity SG (defaults to 2.7 for quartz/copper ore). */
  readonly oreSpecificGravity?: number;
  /** Grinding media steel bulk density (tonnes/m^3, defaults to 4.65 t/m^3 forged steel balls). */
  readonly ballBulkDensityTonnePerM3?: number;
  /** Drivetrain mechanical + motor efficiency (defaults to 0.93). */
  readonly driveEfficiency?: number;
}

export interface BondBallMillResult {
  readonly reductionRatio: number;
  /** Ideal baseline Bond specific energy W_base (kWh / metric tonne). */
  readonly baseBondEnergyKWhPerTonne: number;
  readonly rowlandEF1Dry: number;
  readonly rowlandEF2OpenCircuit: number;
  readonly rowlandEF3Diameter: number;
  readonly rowlandEF5FineGrind: number;
  readonly combinedEfficiencyFactor: number;
  /** Adjusted specific grinding energy at pinion (kWh / metric tonne). */
  readonly adjustedSpecificEnergyKWhPerTonne: number;
  /** Required grinding pinion power (kW). */
  readonly requiredPinionPowerKW: number;
  /** Required electrical motor input power (kW). */
  readonly requiredMotorPowerKW: number;
  /** Mill critical speed N_c (RPM). */
  readonly criticalSpeedRpm: number;
  /** Operating mill speed (RPM). */
  readonly operatingSpeedRpm: number;
  /** Mill internal cylinder volume (m^3). */
  readonly millVolumeM3: number;
  /** Grinding ball charge mass (metric tonnes). */
  readonly ballChargeMassTonnes: number;
  /** Bond/Rowland mill mechanical power draw capacity at given D, L, J, Cs (kW). */
  readonly millPowerDrawCapacityKW: number;
  /** Ratio of required pinion power to mill capacity (<= 1.0 means mill size is adequate). */
  readonly millLoadUtilization: number;
  /** Bond optimal top make-up steel ball diameter (mm). */
  readonly recommendedMakeUpBallDiaMM: number;
  readonly millSizeAdequate: boolean;
}

function assertPositive(value: number, name: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} must be a positive finite number`);
  }
}

/**
 * Computes ball mill critical rotational speed N_c (RPM) = 42.3 / sqrt(D_m) where
 * centrifugal force balances gravity at the inner liner radius.
 */
export function computeMillCriticalSpeedRpm(millDiameterM: number): number {
  assertPositive(millDiameterM, 'millDiameterM');
  // Exact: N_c = (60 / (2*pi)) * sqrt(2*g / D) = 42.305 / sqrt(D)
  return (30 / Math.PI) * Math.sqrt((2 * 9.80665) / millDiameterM);
}

/**
 * Performs Bond ball mill comminution specific energy, Rowland efficiency factor
 * corrections, critical speed, ball charge mass, and mill pinion/motor power sizing.
 */
export function analyzeBondBallMill(input: BondBallMillInput): BondBallMillResult {
  assertPositive(input.bondWorkIndexKWhPerTonne, 'bondWorkIndexKWhPerTonne');
  assertPositive(input.feedP80Um, 'feedP80Um');
  assertPositive(input.productP80Um, 'productP80Um');
  if (input.productP80Um >= input.feedP80Um) {
    throw new Error('productP80Um must be strictly smaller than feedP80Um');
  }
  assertPositive(input.throughputTonnesPerHr, 'throughputTonnesPerHr');
  assertPositive(input.millDiameterInsideLinersM, 'millDiameterInsideLinersM');
  assertPositive(input.millEffectiveLengthM, 'millEffectiveLengthM');

  const phiC = input.fractionCriticalSpeed ?? 0.74;
  const J = input.ballChargeFillingFraction ?? 0.35;
  const circuit = input.circuitMode ?? 'wet-closed';
  const sgOre = input.oreSpecificGravity ?? 2.7;
  const rhoBallBulk = input.ballBulkDensityTonnePerM3 ?? 4.65;
  const driveEff = input.driveEfficiency ?? 0.93;

  if (phiC <= 0.3 || phiC >= 0.95) throw new Error('fractionCriticalSpeed must be in (0.3, 0.95)');
  if (J <= 0.1 || J >= 0.55) throw new Error('ballChargeFillingFraction must be in (0.1, 0.55)');
  assertPositive(sgOre, 'oreSpecificGravity');
  assertPositive(rhoBallBulk, 'ballBulkDensityTonnePerM3');
  if (driveEff <= 0 || driveEff > 1) throw new Error('driveEfficiency must be in (0, 1]');

  const D = input.millDiameterInsideLinersM;
  const L = input.millEffectiveLengthM;
  const reductionRatio = input.feedP80Um / input.productP80Um;

  // Bond's Third Theory (metric tonne basis): W = 10 * W_i * (1/sqrt(P80) - 1/sqrt(F80))
  const baseBondEnergyKWhPerTonne =
    10 * input.bondWorkIndexKWhPerTonne * (1 / Math.sqrt(input.productP80Um) - 1 / Math.sqrt(input.feedP80Um));

  // Rowland efficiency correction factors
  const isDry = circuit === 'dry-closed' || circuit === 'dry-open';
  const isOpen = circuit === 'wet-open' || circuit === 'dry-open';
  const rowlandEF1Dry = isDry ? 1.3 : 1.0;
  const rowlandEF2OpenCircuit = isOpen ? 1.2 : 1.0;
  // EF3 diameter scaling referenced to 2.44 m (8 ft) standard mill, floored at 0.914 for D >= 3.81 m
  const rowlandEF3Diameter = D >= 3.81 ? 0.914 : Math.pow(2.44 / D, 0.2);
  // EF5 fine grinding penalty below 75 microns: (P80 + 10.3) / (1.145 * P80)
  const rowlandEF5FineGrind =
    input.productP80Um < 75 ? (input.productP80Um + 10.3) / (1.145 * input.productP80Um) : 1.0;

  const combinedEfficiencyFactor =
    rowlandEF1Dry * rowlandEF2OpenCircuit * rowlandEF3Diameter * rowlandEF5FineGrind;
  const adjustedSpecificEnergyKWhPerTonne = baseBondEnergyKWhPerTonne * combinedEfficiencyFactor;

  const requiredPinionPowerKW = adjustedSpecificEnergyKWhPerTonne * input.throughputTonnesPerHr;
  const requiredMotorPowerKW = requiredPinionPowerKW / driveEff;

  const criticalSpeedRpm = computeMillCriticalSpeedRpm(D);
  const operatingSpeedRpm = phiC * criticalSpeedRpm;

  const millVolumeM3 = (Math.PI / 4) * D * D * L;
  const ballChargeMassTonnes = millVolumeM3 * J * rhoBallBulk;

  // Bond / Rowland wet overflow ball mill pinion power draw equation (SI metric):
  // kWb = 4.879 * D^0.3 * (3.2 - 3*J) * phi_c * (1 - 0.1 / 2^(9 - 10*phi_c)) + S_s [kW / tonne of balls]
  // Note: 4.879 * D^0.3 * (3.2 - 3*J) * phi_c gives standard ~10-14 kW per tonne of steel charge
  const slipFactor = 1 - 0.1 / Math.pow(2, 9 - 10 * phiC);
  const kwPerTonneBalls = 4.879 * Math.pow(D, 0.3) * (3.2 - 3 * J) * phiC * slipFactor;
  const millPowerDrawCapacityKW = kwPerTonneBalls * ballChargeMassTonnes;
  const millLoadUtilization = requiredPinionPowerKW / millPowerDrawCapacityKW;

  // Bond make-up ball diameter formula (mm):
  // B = 25.4 * (F80 / 350)^0.5 * (sg * W_i / (100 * phi_c * sqrt(3.281 * D)))^(1/3)
  const kBall = isWetOverflow(circuit) ? 350 : 335;
  const recommendedMakeUpBallDiaMM =
    25.4 *
    Math.sqrt(input.feedP80Um / kBall) *
    Math.cbrt((sgOre * input.bondWorkIndexKWhPerTonne) / (100 * phiC * Math.sqrt(3.28084 * D)));

  return {
    reductionRatio,
    baseBondEnergyKWhPerTonne,
    rowlandEF1Dry,
    rowlandEF2OpenCircuit,
    rowlandEF3Diameter,
    rowlandEF5FineGrind,
    combinedEfficiencyFactor,
    adjustedSpecificEnergyKWhPerTonne,
    requiredPinionPowerKW,
    requiredMotorPowerKW,
    criticalSpeedRpm,
    operatingSpeedRpm,
    millVolumeM3,
    ballChargeMassTonnes,
    millPowerDrawCapacityKW,
    millLoadUtilization,
    recommendedMakeUpBallDiaMM,
    millSizeAdequate: millLoadUtilization <= 1.0 + 1e-9,
  };
}

function isWetOverflow(mode: MillCircuitMode): boolean {
  return mode === 'wet-closed' || mode === 'wet-open';
}
