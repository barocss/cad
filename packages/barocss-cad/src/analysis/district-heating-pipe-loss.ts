/**
 * EN 13941 / Wallenten Buried Pre-Insulated District Heating Twin-Pipe Analyzer.
 *
 * Benchmarks Logstor / Termis / EN 13941-1 & Wallenten (1991):
 *  - Buried parallel supply/return pipe thermal resistances (PUR foam, soil & mutual coupling)
 *  - Symmetrical & antisymmetrical linear heat-loss rates q_supply, q_return & q_total (W/m)
 *  - End-of-line supply/return temperature drop & seasonal transmission efficiency
 */

export interface DistrictHeatingPipeInput {
  /** Steel carrier pipe outer diameter d_s (mm, e.g., 114.3 for DN100). */
  carrierOuterDiameterMm: number;
  /** Outer HDPE casing diameter around PUR insulation D_c (mm, e.g., 225). */
  casingOuterDiameterMm: number;
  /** Trench route length L (m). */
  trenchLengthM: number;
  /** Burial depth from ground surface to pipe centerline H (m, default 0.8). */
  burialDepthM?: number;
  /** Center-to-center horizontal separation between supply & return pipes C_sep (m, default 0.4). */
  pipeSeparationM?: number;
  /** Supply water inlet temperature T_s (deg C, e.g., 90). */
  supplyTempC: number;
  /** Return water inlet temperature T_r (deg C, e.g., 50). */
  returnTempC: number;
  /** Undisturbed ambient ground surface temperature T_g (deg C, default 8). */
  groundTempC?: number;
  /** Circulating water mass flow rate m_dot (kg/s). */
  waterMassFlowKgPerS: number;
  /** PUR foam thermal conductivity lambda_i (W/(m*K), default 0.026). */
  insulationConductivityWPerMK?: number;
  /** Surrounding soil thermal conductivity lambda_g (W/(m*K), default 1.5). */
  soilConductivityWPerMK?: number;
  /** Ground surface convective film resistance R_0 (m^2*K/W, EN 13941 default 0.0685). */
  surfaceResistanceM2KPerW?: number;
}

export interface BuriedTwinPipeResistances {
  /** Effective burial depth H_c = H + R_0 * lambda_g (m). */
  effectiveBurialDepthM: number;
  /** Insulation layer cylindrical thermal resistance R_i (m*K/W). */
  insulationResistanceMKPerW: number;
  /** Single-pipe ground thermal resistance R_s (m*K/W). */
  soilResistanceMKPerW: number;
  /** Mutual ground thermal coupling resistance between supply & return pipes R_h (m*K/W). */
  mutualCouplingResistanceMKPerW: number;
  /** Symmetrical total resistance R_sym = R_i + R_s + R_h (m*K/W). */
  symmetricalResistanceMKPerW: number;
  /** Antisymmetrical resistance R_anti = R_i + R_s - R_h (m*K/W). */
  antisymmetricalResistanceMKPerW: number;
}

export interface DistrictHeatingPipeResult {
  resistances: BuriedTwinPipeResistances;
  /** Supply pipe linear heat loss rate q_s (W/m). */
  supplyHeatLossWPerM: number;
  /** Return pipe linear heat loss rate q_r (W/m). */
  returnHeatLossWPerM: number;
  /** Total twin-pipe trench linear heat loss q_total = q_s + q_r (W/m). */
  totalLinearHeatLossWPerM: number;
  /** Total thermal heat loss along full trench length (kW). */
  totalTrenchHeatLossKW: number;
  /** End-of-line supply water temperature drop DeltaT_s (K). */
  supplyTempDropK: number;
  /** End-of-line return water temperature drop DeltaT_r (K). */
  returnTempDropK: number;
  /** Supply water arrival temperature at end of trench (deg C). */
  supplyOutletTempC: number;
  /** Nominal thermal power carried by circulating water flow (kW). */
  transmittedThermalPowerKW: number;
  /** Network transmission thermal efficiency = P_delivered / (P_delivered + Q_loss). */
  transmissionEfficiency: number;
  /** Annual heat energy loss assuming continuous 8760 h operation (MWh/year). */
  annualHeatLossMWh: number;
}

const WATER_CP_J_PER_KG_K = 4186;

/**
 * Computes EN 13941 / Wallenten buried twin-pipe cylindrical insulation, soil,
 * and mutual thermal coupling resistances (m*K/W).
 */
export function computeBuriedTwinPipeResistances(params: {
  carrierOuterDiameterMm: number;
  casingOuterDiameterMm: number;
  burialDepthM: number;
  pipeSeparationM: number;
  insulationConductivityWPerMK?: number;
  soilConductivityWPerMK?: number;
  surfaceResistanceM2KPerW?: number;
}): BuriedTwinPipeResistances {
  const {
    carrierOuterDiameterMm: dsMm,
    casingOuterDiameterMm: dcMm,
    burialDepthM: h,
    pipeSeparationM: sep,
    insulationConductivityWPerMK: lamI = 0.026,
    soilConductivityWPerMK: lamG = 1.5,
    surfaceResistanceM2KPerW: r0 = 0.0685,
  } = params;

  if (
    dsMm <= 0 ||
    dcMm <= dsMm ||
    h <= 0 ||
    sep <= dcMm * 1e-3 ||
    lamI <= 0 ||
    lamG <= 0 ||
    r0 < 0
  ) {
    throw new Error('Require casing diameter > carrier diameter, pipeSeparation > casing diameter, and positive conductivities.');
  }

  const dcM = dcMm * 1e-3;
  const effectiveBurialDepthM = h + r0 * lamG;
  if (effectiveBurialDepthM <= dcM / 2) {
    throw new Error('Burial depth must exceed outer casing radius.');
  }

  const insulationResistanceMKPerW =
    Math.log(dcMm / dsMm) / (2 * Math.PI * lamI);
  const soilResistanceMKPerW =
    Math.log((4 * effectiveBurialDepthM) / dcM) / (2 * Math.PI * lamG);
  const mutualCouplingResistanceMKPerW =
    Math.log(Math.hypot(1, (2 * effectiveBurialDepthM) / sep)) /
    (2 * Math.PI * lamG);

  const symmetricalResistanceMKPerW =
    insulationResistanceMKPerW +
    soilResistanceMKPerW +
    mutualCouplingResistanceMKPerW;
  const antisymmetricalResistanceMKPerW =
    insulationResistanceMKPerW +
    soilResistanceMKPerW -
    mutualCouplingResistanceMKPerW;

  return {
    effectiveBurialDepthM,
    insulationResistanceMKPerW,
    soilResistanceMKPerW,
    mutualCouplingResistanceMKPerW,
    symmetricalResistanceMKPerW,
    antisymmetricalResistanceMKPerW,
  };
}

/**
 * Analyzes heat losses, temperature drops, and transmission efficiency of a
 * buried pre-insulated district heating twin-pipe trench per EN 13941.
 */
export function analyzeDistrictHeatingPipeLoss(
  input: DistrictHeatingPipeInput,
): DistrictHeatingPipeResult {
  const burialDepthM = input.burialDepthM ?? 0.8;
  const pipeSeparationM = input.pipeSeparationM ?? 0.4;
  const groundTempC = input.groundTempC ?? 8;

  if (
    input.trenchLengthM <= 0 ||
    input.waterMassFlowKgPerS <= 0 ||
    input.supplyTempC <= input.returnTempC
  ) {
    throw new Error('trenchLengthM and waterMassFlowKgPerS must be positive, with supplyTempC > returnTempC.');
  }

  const resistances = computeBuriedTwinPipeResistances({
    carrierOuterDiameterMm: input.carrierOuterDiameterMm,
    casingOuterDiameterMm: input.casingOuterDiameterMm,
    burialDepthM,
    pipeSeparationM,
    insulationConductivityWPerMK: input.insulationConductivityWPerMK,
    soilConductivityWPerMK: input.soilConductivityWPerMK,
    surfaceResistanceM2KPerW: input.surfaceResistanceM2KPerW,
  });

  const tMean = 0.5 * (input.supplyTempC + input.returnTempC);
  const halfDeltaT = 0.5 * (input.supplyTempC - input.returnTempC);

  const qSym = (tMean - groundTempC) / resistances.symmetricalResistanceMKPerW;
  const qAnti = halfDeltaT / resistances.antisymmetricalResistanceMKPerW;

  const supplyHeatLossWPerM = qSym + qAnti;
  const returnHeatLossWPerM = qSym - qAnti;
  const totalLinearHeatLossWPerM = supplyHeatLossWPerM + returnHeatLossWPerM;
  const totalTrenchHeatLossKW =
    (totalLinearHeatLossWPerM * input.trenchLengthM) / 1000;

  const heatCapacityRateWPerK = input.waterMassFlowKgPerS * WATER_CP_J_PER_KG_K;
  const supplyTempDropK =
    (supplyHeatLossWPerM * input.trenchLengthM) / heatCapacityRateWPerK;
  const returnTempDropK =
    (returnHeatLossWPerM * input.trenchLengthM) / heatCapacityRateWPerK;
  const supplyOutletTempC = input.supplyTempC - supplyTempDropK;

  const transmittedThermalPowerKW =
    (heatCapacityRateWPerK * (input.supplyTempC - input.returnTempC)) / 1000;
  const transmissionEfficiency =
    transmittedThermalPowerKW /
    Math.max(transmittedThermalPowerKW + totalTrenchHeatLossKW, 1e-9);
  const annualHeatLossMWh = (totalTrenchHeatLossKW * 8760) / 1000;

  return {
    resistances,
    supplyHeatLossWPerM,
    returnHeatLossWPerM,
    totalLinearHeatLossWPerM,
    totalTrenchHeatLossKW,
    supplyTempDropK,
    returnTempDropK,
    supplyOutletTempC,
    transmittedThermalPowerKW,
    transmissionEfficiency,
    annualHeatLossMWh,
  };
}
