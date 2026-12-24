// #2381 Wave 21 Item 1: EV Battery Pack Electro-Thermal & Cold-Plate Cooling Analyzer

import { assertAllFiniteFields, assertOwnKey } from '../internal/validation.js';

export type BatteryCellChemistry = 'nmc811' | 'lfp' | 'nca' | 'lto';

interface CellChemistryDefaults {
  readonly nominalVoltageV: number;
  readonly specificHeatJKgK: number;
  readonly entropicCoeffVK: number; // dU/dT in V/K (negative -> exothermic during discharge)
  readonly runawayOnsetTempC: number;
  readonly maxOperatingTempC: number;
}

const CHEMISTRY_DEFAULTS: Record<BatteryCellChemistry, CellChemistryDefaults> = {
  nmc811: {
    nominalVoltageV: 3.65,
    specificHeatJKgK: 1050,
    entropicCoeffVK: -0.00025,
    runawayOnsetTempC: 150,
    maxOperatingTempC: 55,
  },
  lfp: {
    nominalVoltageV: 3.2,
    specificHeatJKgK: 1120,
    entropicCoeffVK: -0.00015,
    runawayOnsetTempC: 230,
    maxOperatingTempC: 60,
  },
  nca: {
    nominalVoltageV: 3.6,
    specificHeatJKgK: 1020,
    entropicCoeffVK: -0.00028,
    runawayOnsetTempC: 145,
    maxOperatingTempC: 55,
  },
  lto: {
    nominalVoltageV: 2.3,
    specificHeatJKgK: 1150,
    entropicCoeffVK: -0.0001,
    runawayOnsetTempC: 260,
    maxOperatingTempC: 65,
  },
};

export interface BatteryPackThermalInput {
  /** Cell chemistry preset for thermal/runaway defaults. */
  readonly chemistry: BatteryCellChemistry;
  /** Number of cells in series (Ns). */
  readonly seriesCount: number;
  /** Number of cells in parallel per series group (Np). */
  readonly parallelCount: number;
  /** Single-cell nominal capacity in Ah. */
  readonly cellCapacityAh: number;
  /** Single-cell mass in kg. */
  readonly cellMassKg: number;
  /** Single-cell DC internal resistance in Ohms. */
  readonly cellInternalResistanceOhm: number;
  /** Override nominal single-cell voltage in V. */
  readonly nominalCellVoltageV?: number;
  /** Override single-cell specific heat capacity in J/(kg*K). */
  readonly specificHeatJKgK?: number;
  /** Override entropic coefficient dU/dT in V/K. */
  readonly entropicCoeffVK?: number;
  /** Specify load via packCurrentA (+ discharge, - charge), packPowerKw (+ discharge), or cRate. */
  readonly packCurrentA?: number;
  readonly packPowerKw?: number;
  readonly cRate?: number;
  /** Initial / ambient cell temperature in C (default 25 C). */
  readonly initialTempC?: number;
  /** Coolant inlet temperature in C (default 25 C). */
  readonly coolantInletTempC?: number;
  /** Coolant mass flow rate in kg/s (default 0.25 kg/s). */
  readonly coolantMassFlowKgS?: number;
  /** Coolant specific heat capacity in J/(kg*K) (default 3300 J/(kg*K) for 50/50 water-glycol). */
  readonly coolantSpecificHeatJKgK?: number;
  /** Total pack-to-coolant thermal resistance R_th in K/W (TIM + cold-plate wall + convection). */
  readonly packThermalResistanceKW: number;
  /** Target maximum coolant delta-T across cold plate in C (default 5 C). */
  readonly maxCoolantDeltaTC?: number;
  /** Optional operating duration in seconds for lumped transient temperature prediction. */
  readonly durationS?: number;
  /** Optional maximum operating cell temperature limit in C (default from chemistry). */
  readonly maxOperatingTempC?: number;
}

export interface BatteryPackThermalResult {
  readonly totalCellCount: number;
  readonly totalCellMassKg: number;
  readonly packNominalVoltageV: number;
  readonly packTerminalVoltageV: number;
  readonly packCapacityAh: number;
  readonly packEnergyKwh: number;
  readonly packCurrentA: number;
  readonly cellCurrentA: number;
  readonly cRate: number;
  readonly electricalEfficiency: number;
  readonly ohmicHeatPerCellW: number;
  readonly entropicHeatPerCellW: number;
  readonly totalPackHeatW: number;
  readonly adiabaticTempRiseRateCPerMin: number;
  readonly coolantDeltaTC: number;
  readonly coolantOutletTempC: number;
  readonly requiredCoolantFlowKgS: number;
  readonly steadyStateMeanCellTempC: number;
  readonly steadyStateMaxCellTempC: number;
  readonly transientMaxCellTempC: number | null;
  readonly thermalTimeConstantS: number;
  readonly runawayOnsetTempC: number;
  readonly thermalRunawayMarginC: number;
  readonly withinOperatingWindow: boolean;
}

/**
 * Evaluates an EV / stationary battery pack's electrical configuration, Bernardi ohmic + entropic
 * heat generation, liquid/air cold-plate coolant temperature rise, lumped transient heating,
 * and thermal runaway safety margin.
 */
export function analyzeBatteryPackThermal(
  input: BatteryPackThermalInput,
): BatteryPackThermalResult {
  assertAllFiniteFields(input, 'analyzeBatteryPackThermal');
  if (input.seriesCount < 1 || input.parallelCount < 1) {
    throw new Error('seriesCount and parallelCount must be >= 1.');
  }
  if (input.cellCapacityAh <= 0 || input.cellMassKg <= 0 || input.cellInternalResistanceOhm <= 0) {
    throw new Error('Cell capacity, mass, and internal resistance must be positive.');
  }
  if (input.packThermalResistanceKW <= 0) {
    throw new Error('packThermalResistanceKW must be positive.');
  }

  const chem = assertOwnKey(CHEMISTRY_DEFAULTS, input.chemistry, 'chemistry');
  const ns = Math.round(input.seriesCount);
  const np = Math.round(input.parallelCount);
  const totalCellCount = ns * np;
  const totalCellMassKg = totalCellCount * input.cellMassKg;
  const vCell = input.nominalCellVoltageV ?? chem.nominalVoltageV;
  const cpCell = input.specificHeatJKgK ?? chem.specificHeatJKgK;
  const dUdT = input.entropicCoeffVK ?? chem.entropicCoeffVK;
  const tInit = input.initialTempC ?? 25;
  const tCoolIn = input.coolantInletTempC ?? 25;
  const mDot = input.coolantMassFlowKgS ?? 0.25;
  const cpCool = input.coolantSpecificHeatJKgK ?? 3300;
  const maxCoolantDt = input.maxCoolantDeltaTC ?? 5;
  const maxOpTempC = input.maxOperatingTempC ?? chem.maxOperatingTempC;

  if (mDot <= 0 || cpCool <= 0) {
    throw new Error('Coolant mass flow and specific heat must be positive.');
  }

  const packNominalVoltageV = ns * vCell;
  const packCapacityAh = np * input.cellCapacityAh;
  const packEnergyKwh = (packNominalVoltageV * packCapacityAh) / 1000;

  let packCurrentA: number;
  if (input.packCurrentA !== undefined) {
    packCurrentA = input.packCurrentA;
  } else if (input.cRate !== undefined) {
    packCurrentA = input.cRate * packCapacityAh;
  } else if (input.packPowerKw !== undefined) {
    packCurrentA = (input.packPowerKw * 1000) / packNominalVoltageV;
  } else {
    throw new Error('Provide one of packCurrentA, packPowerKw, or cRate.');
  }

  const cellCurrentA = packCurrentA / np;
  const cRate = Math.abs(cellCurrentA) / input.cellCapacityAh;
  const packTerminalVoltageV = packNominalVoltageV - cellCurrentA * input.cellInternalResistanceOhm * ns;

  // Bernardi (1985): q_cell = I^2 * R_int - I * T_K * (dU/dT)  (I > 0 for discharge)
  const tempK = tInit + 273.15;
  const ohmicHeatPerCellW = cellCurrentA * cellCurrentA * input.cellInternalResistanceOhm;
  const entropicHeatPerCellW = -cellCurrentA * tempK * dUdT;
  const totalPackHeatW = Math.max(0, totalCellCount * (ohmicHeatPerCellW + entropicHeatPerCellW));

  const nominalPowerW = Math.abs(packNominalVoltageV * packCurrentA);
  const electricalEfficiency =
    nominalPowerW > 0
      ? Math.max(0, 1 - (totalCellCount * ohmicHeatPerCellW) / nominalPowerW)
      : 1;

  const packThermalCapacitanceJK = totalCellMassKg * cpCell;
  const adiabaticTempRiseRateCPerMin =
    (totalPackHeatW / packThermalCapacitanceJK) * 60;

  // Cold-plate coolant energy balance
  const coolantHeatCapacityRateWK = mDot * cpCool;
  const coolantDeltaTC = totalPackHeatW / coolantHeatCapacityRateWK;
  const coolantOutletTempC = tCoolIn + coolantDeltaTC;
  const requiredCoolantFlowKgS =
    maxCoolantDt > 0 ? totalPackHeatW / (cpCool * maxCoolantDt) : 0;

  // Lumped thermal resistance: coolant mean + interface/convection resistance
  const steadyStateMeanCellTempC =
    tCoolIn + 0.5 * coolantDeltaTC + totalPackHeatW * input.packThermalResistanceKW;
  const steadyStateMaxCellTempC =
    coolantOutletTempC + totalPackHeatW * input.packThermalResistanceKW;

  const effectiveTotalRth =
    input.packThermalResistanceKW + 1 / coolantHeatCapacityRateWK;
  const thermalTimeConstantS = packThermalCapacitanceJK * effectiveTotalRth;

  let transientMaxCellTempC: number | null = null;
  if (input.durationS !== undefined) {
    if (input.durationS < 0) throw new Error('durationS must be non-negative.');
    const decay = Math.exp(-input.durationS / thermalTimeConstantS);
    const endCellTempC =
      steadyStateMaxCellTempC + (tInit - steadyStateMaxCellTempC) * decay;
    // Monotonic 1st-order ODE reaches its peak over [0, durationS] at either t=0 or t=durationS (#5299).
    transientMaxCellTempC = Math.max(tInit, endCellTempC);
  }

  const refPeakTemp = transientMaxCellTempC ?? steadyStateMaxCellTempC;
  const thermalRunawayMarginC = chem.runawayOnsetTempC - refPeakTemp;
  const withinOperatingWindow = refPeakTemp <= maxOpTempC;

  return {
    totalCellCount,
    totalCellMassKg,
    packNominalVoltageV,
    packTerminalVoltageV,
    packCapacityAh,
    packEnergyKwh,
    packCurrentA,
    cellCurrentA,
    cRate,
    electricalEfficiency,
    ohmicHeatPerCellW,
    entropicHeatPerCellW,
    totalPackHeatW,
    adiabaticTempRiseRateCPerMin,
    coolantDeltaTC,
    coolantOutletTempC,
    requiredCoolantFlowKgS,
    steadyStateMeanCellTempC,
    steadyStateMaxCellTempC,
    transientMaxCellTempC,
    thermalTimeConstantS,
    runawayOnsetTempC: chem.runawayOnsetTempC,
    thermalRunawayMarginC,
    withinOperatingWindow,
  };
}
