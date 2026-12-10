/**
 * ASHRAE Ch. 24 Cold-Room Refrigeration Thermal Load & Compressor Duty Solver
 *
 * Benchmarks Coolselector, Bitzer & ASHRAE Handbook - Refrigeration (Chapter 24):
 * - Insulated cold-room envelope transmission (walls, ceiling, slab floor)
 * - Product pull-down sensible, latent freezing & fresh-produce respiration loads
 * - Gosney-Olama (1975) doorway air infiltration thermal load with strip-curtain factor
 * - Internal fan/lighting/defrost gains & compressor capacity sizing for run-time duty
 */

export interface ColdRoomHeatLoadInput {
  /** Cold-room interior length L, width W, and height H (m) */
  roomLengthM: number;
  roomWidthM: number;
  roomHeightM: number;
  /** Maintained cold-room interior air temperature T_i (deg C, e.g. -20 freezer or +2 chiller) */
  roomTempC: number;
  /** External ambient air temperature T_a (deg C, default 32) */
  ambientTempC?: number;
  /** Sub-slab ground / floor boundary temperature T_g (deg C, default 15) */
  groundTempC?: number;
  /** Insulated panel core thickness t_ins (mm, e.g. 120) */
  insulationThicknessMm: number;
  /** Insulation thermal conductivity k_ins (W/(m*K), default 0.023 PUR/PIR) */
  insulationConductivityWPerMK?: number;
  /** Daily incoming product mass throughput m_p (kg/day) */
  dailyProductTurnoverKg: number;
  /** Entering product temperature T_p1 (deg C) */
  productEnteringTempC: number;
  /** Product initial freezing temperature T_f (deg C, default -1.5) */
  productFreezingPointC?: number;
  /** Product specific heat above freezing c_p1 (kJ/(kg*K), default 3.5) */
  productCpAboveFreezingKjPerKgK?: number;
  /** Product specific heat below freezing c_p2 (kJ/(kg*K), default 1.8) */
  productCpBelowFreezingKjPerKgK?: number;
  /** Product latent heat of fusion h_if (kJ/kg, default 250) */
  productLatentHeatKjPerKg?: number;
  /** Fresh-produce heat of respiration (W/tonne, active when T_i > T_f; default 0) */
  productRespirationWPerTonne?: number;
  /** Total stored product mass for respiration load (tonnes, default 0) */
  totalStoredProductTonnes?: number;
  /** Cold-room doorway opening area A_d (m^2, default 4.0) & height H_d (m, default 2.5) */
  doorAreaM2?: number;
  doorHeightM?: number;
  /** Cumulative open-door duration per day (hours/day, default 1.5) */
  doorOpenHoursPerDay?: number;
  /** Strip-curtain / air-curtain infiltration protection effectiveness (0..0.90, default 0.50) */
  stripCurtainEffectiveness?: number;
  /** Continuous internal heat gains from evaporator fans, lighting & defrost (kW, default 1.5) */
  internalFanLightingKw?: number;
  /** Target compressor run-time duty (hours/day, typically 16..20; default 18) */
  compressorRunHoursPerDay?: number;
  /** Engineering sizing safety factor (default 1.10) */
  safetyFactor?: number;
}

export interface ColdRoomHeatLoadResult {
  /** Cold-room internal volume (m^3) & total insulated surface area (m^2) */
  roomVolumeM3: number;
  envelopeAreaM2: number;
  /** Overall insulated panel U-value (W/(m^2*K)) */
  panelUValueWPerM2K: number;
  /** 24-hour average thermal load components (kW) */
  transmissionLoadKw: number;
  productPullDownLoadKw: number;
  productRespirationLoadKw: number;
  doorwayInfiltrationLoadKw: number;
  internalGainsLoadKw: number;
  /** Total 24-hour average refrigeration load Q_24 (kW) */
  total24HrAverageLoadKw: number;
  /** Required compressor cooling capacity accounting for run-time & safety factor (kW) */
  requiredCompressorCapacityKw: number;
  /** Required compressor cooling capacity in Refrigeration Tons (RT) */
  requiredCompressorCapacityRt: number;
  /** Peak instantaneous open-door Gosney-Olama infiltration rate (kW) */
  peakOpenDoorInfiltrationKw: number;
  /** Specific volumetric cooling load (W/m^3) */
  specificLoadWPerM3: number;
}

const GRAVITY_M_PER_S2 = 9.80665;
const KW_PER_RT = 3.51685;

function airHumidityRatio(tempC: number, rhFraction: number): number {
  // Magnus-Tetens saturation vapor pressure (kPa) over water/ice
  const pSatKpa =
    tempC >= 0
      ? 0.61078 * Math.exp((17.27 * tempC) / (tempC + 237.3))
      : 0.61078 * Math.exp((21.875 * tempC) / (tempC + 265.5));
  const pV = Math.min(90, rhFraction * pSatKpa);
  return (0.62198 * pV) / (101.325 - pV);
}

/**
 * Computes ASHRAE Chapter 24 cold-room refrigeration thermal loads (transmission, product
 * sensible/latent/respiration, Gosney-Olama doorway infiltration, internal) and compressor duty.
 */
export function analyzeColdRoomHeatLoad(
  input: ColdRoomHeatLoadInput
): ColdRoomHeatLoadResult {
  const {
    roomLengthM: L,
    roomWidthM: W,
    roomHeightM: H,
    roomTempC: tI,
    ambientTempC: tA = 32,
    groundTempC: tG = 15,
    insulationThicknessMm: tInsMm,
    insulationConductivityWPerMK: kIns = 0.023,
    dailyProductTurnoverKg: mP,
    productEnteringTempC: tP1,
    productFreezingPointC: tF = -1.5,
    productCpAboveFreezingKjPerKgK: cp1 = 3.5,
    productCpBelowFreezingKjPerKgK: cp2 = 1.8,
    productLatentHeatKjPerKg: hIf = 250,
    productRespirationWPerTonne: qResp = 0,
    totalStoredProductTonnes: mStore = 0,
    doorAreaM2: aDoor = 4.0,
    doorHeightM: hDoor = 2.5,
    doorOpenHoursPerDay: tOpen = 1.5,
    stripCurtainEffectiveness: curtainEff = 0.5,
    internalFanLightingKw: qInt = 1.5,
    compressorRunHoursPerDay: tRun = 18,
    safetyFactor: sf = 1.1,
  } = input;

  if (L <= 0 || W <= 0 || H <= 0 || tInsMm <= 0 || kIns <= 0 || mP < 0 || aDoor < 0 || hDoor <= 0 || tOpen < 0 || tOpen > 24 || qInt < 0 || tRun <= 0 || tRun > 24 || sf < 1) {
    throw new Error('Room dimensions, insulation, product mass, run-time (0..24 hr), and safety factor must be valid');
  }
  if (curtainEff < 0 || curtainEff >= 1) {
    throw new Error('Strip curtain effectiveness must lie in [0, 1)');
  }

  const roomVolumeM3 = L * W * H;
  const wallCeilArea = 2 * H * (L + W) + L * W;
  const floorArea = L * W;
  const envelopeAreaM2 = wallCeilArea + floorArea;

  // Overall panel U-value (h_out = 23 W/m2K, h_in = 8 W/m2K)
  const panelUValueWPerM2K = 1 / (1 / 23 + (tInsMm / 1000) / kIns + 1 / 8);

  const qWallCeilKw = (panelUValueWPerM2K * wallCeilArea * Math.max(0, tA - tI)) / 1000;
  const qFloorKw = (panelUValueWPerM2K * floorArea * Math.max(0, tG - tI)) / 1000;
  const transmissionLoadKw = qWallCeilKw + qFloorKw;

  // Product sensible + latent pull-down load (kJ/day -> kW)
  let productKjPerDay = 0;
  if (tP1 > tI) {
    if (tI >= tF) {
      productKjPerDay = mP * cp1 * (tP1 - tI);
    } else if (tP1 > tF) {
      productKjPerDay = mP * (cp1 * (tP1 - tF) + hIf + cp2 * (tF - tI));
    } else {
      productKjPerDay = mP * cp2 * (tP1 - tI);
    }
  }
  const productPullDownLoadKw = productKjPerDay / 86400;
  const productRespirationLoadKw = tI > tF ? (mStore * qResp) / 1000 : 0;

  // Gosney-Olama (1975) doorway air infiltration
  let peakOpenDoorInfiltrationKw = 0;
  if (tA > tI && aDoor > 0) {
    const rhoI = 101.325 / (0.287 * (tI + 273.15));
    const rhoA = 101.325 / (0.287 * (tA + 273.15));
    const wA = airHumidityRatio(tA, 0.6);
    const wI = airHumidityRatio(tI, 0.85);
    const hA = 1.006 * tA + wA * (2501 + 1.86 * tA);
    const hI = 1.006 * tI + wI * (2501 + 1.86 * tI);
    const fm = Math.pow(2 / (1 + Math.cbrt(rhoI / rhoA)), 1.5);
    peakOpenDoorInfiltrationKw =
      0.221 *
      aDoor *
      Math.max(0, hA - hI) *
      rhoI *
      Math.sqrt(Math.max(0, 1 - rhoA / rhoI)) *
      Math.sqrt(GRAVITY_M_PER_S2 * hDoor) *
      fm;
  }
  const doorwayInfiltrationLoadKw =
    peakOpenDoorInfiltrationKw * (tOpen / 24) * (1 - curtainEff);

  const total24HrAverageLoadKw =
    transmissionLoadKw +
    productPullDownLoadKw +
    productRespirationLoadKw +
    doorwayInfiltrationLoadKw +
    qInt;

  const requiredCompressorCapacityKw = total24HrAverageLoadKw * (24 / tRun) * sf;
  const requiredCompressorCapacityRt = requiredCompressorCapacityKw / KW_PER_RT;
  const specificLoadWPerM3 = (requiredCompressorCapacityKw * 1000) / roomVolumeM3;

  return {
    roomVolumeM3,
    envelopeAreaM2,
    panelUValueWPerM2K,
    transmissionLoadKw,
    productPullDownLoadKw,
    productRespirationLoadKw,
    doorwayInfiltrationLoadKw,
    internalGainsLoadKw: qInt,
    total24HrAverageLoadKw,
    requiredCompressorCapacityKw,
    requiredCompressorCapacityRt,
    peakOpenDoorInfiltrationKw,
    specificLoadWPerM3,
  };
}
