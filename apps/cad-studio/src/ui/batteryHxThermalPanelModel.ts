import {
  analyzeBatteryPackThermal,
  analyzeHeatExchangerLmtd,
  type BatteryCellChemistry,
  type BatteryPackThermalResult,
  type HeatExchangerLmtdResult,
  type HeatExchangerLmtdSpec,
} from '@barocss/cad-cae/multiphysics';

export interface SelectOption<T extends string> {
  readonly value: T;
  readonly label: string;
}

export interface BatteryPackPreset {
  readonly id: string;
  readonly label: string;
  readonly chemistry: BatteryCellChemistry;
  readonly seriesCount: number;
  readonly parallelCount: number;
  readonly cellCapacityAh: number;
  readonly cellMassKg: number;
  readonly cellInternalResistanceOhm: number;
  readonly cRate: number;
  readonly coolantInletTempC: number;
  readonly coolantMassFlowKgS: number;
  readonly packThermalResistanceKW: number;
  readonly durationS: number;
}

export interface HeatExchangerPreset {
  readonly id: string;
  readonly label: string;
  readonly arrangement: HeatExchangerLmtdSpec['arrangement'];
  readonly hotInletTempC: number;
  readonly hotOutletTempC: number;
  readonly coldInletTempC: number;
  readonly coldOutletTempC: number;
  readonly heatDutyKw: number;
  readonly overallUValueWPerM2K: number;
  readonly foulingFactorM2KPerW: number;
}

export const BATTERY_CHEMISTRY_OPTIONS: readonly SelectOption<BatteryCellChemistry>[] = [
  { value: 'nmc811', label: 'NMC 811 (3.65V · Max 55°C · Runaway 150°C)' },
  { value: 'lfp', label: 'LFP LiFePO4 (3.20V · Max 60°C · Runaway 230°C)' },
  { value: 'nca', label: 'NCA 21700 (3.60V · Max 55°C · Runaway 145°C)' },
  { value: 'lto', label: 'LTO Fast-Charge (2.30V · Max 65°C · Runaway 260°C)' },
];

export const BATTERY_PACK_PRESETS: readonly BatteryPackPreset[] = [
  {
    id: 'ev-800v-nmc',
    label: '800V EV Traction Pack (192S2P NMC811 · 2C)',
    chemistry: 'nmc811',
    seriesCount: 192,
    parallelCount: 2,
    cellCapacityAh: 52,
    cellMassKg: 0.85,
    cellInternalResistanceOhm: 0.0014,
    cRate: 2.0,
    coolantInletTempC: 25,
    coolantMassFlowKgS: 0.35,
    packThermalResistanceKW: 0.0032,
    durationS: 900,
  },
  {
    id: 'bess-lfp-400v',
    label: '400V LFP Storage Rack (128S1P · 1.5C)',
    chemistry: 'lfp',
    seriesCount: 128,
    parallelCount: 1,
    cellCapacityAh: 105,
    cellMassKg: 1.98,
    cellInternalResistanceOhm: 0.00055,
    cRate: 1.5,
    coolantInletTempC: 25,
    coolantMassFlowKgS: 0.25,
    packThermalResistanceKW: 0.0045,
    durationS: 1200,
  },
  {
    id: 'drone-high-c',
    label: 'eVTOL High-Discharge Pack (24S4P NCA · 4C)',
    chemistry: 'nca',
    seriesCount: 24,
    parallelCount: 4,
    cellCapacityAh: 5.0,
    cellMassKg: 0.07,
    cellInternalResistanceOhm: 0.014,
    cRate: 4.0,
    coolantInletTempC: 22,
    coolantMassFlowKgS: 0.12,
    packThermalResistanceKW: 0.018,
    durationS: 360,
  },
];

export const HX_ARRANGEMENT_OPTIONS: readonly SelectOption<HeatExchangerLmtdSpec['arrangement']>[] = [
  { value: 'counter-flow', label: 'Counter-Flow (F = 1.00)' },
  { value: 'shell-tube-1-2', label: 'ASME TEMA 1-2 Shell & Tube' },
  { value: 'parallel-flow', label: 'Parallel-Flow (Co-Current)' },
  { value: 'phase-change', label: 'Condenser / Evaporator (Phase Change)' },
];

export const HX_PRESETS: readonly HeatExchangerPreset[] = [
  {
    id: 'oil-cooler-1-2',
    label: 'Hydraulic Oil Cooler (1-2 Shell & Tube)',
    arrangement: 'shell-tube-1-2',
    hotInletTempC: 85,
    hotOutletTempC: 55,
    coldInletTempC: 25,
    coldOutletTempC: 42,
    heatDutyKw: 65,
    overallUValueWPerM2K: 520,
    foulingFactorM2KPerW: 0.00025,
  },
  {
    id: 'ev-chiller-counter',
    label: 'EV Coolant-to-Glycol Counter-Flow',
    arrangement: 'counter-flow',
    hotInletTempC: 48,
    hotOutletTempC: 34,
    coldInletTempC: 18,
    coldOutletTempC: 30,
    heatDutyKw: 24,
    overallUValueWPerM2K: 1400,
    foulingFactorM2KPerW: 0.00012,
  },
  {
    id: 'steam-condenser',
    label: 'Process Steam Condenser (Phase Change)',
    arrangement: 'phase-change',
    hotInletTempC: 100,
    hotOutletTempC: 100,
    coldInletTempC: 24,
    coldOutletTempC: 46,
    heatDutyKw: 180,
    overallUValueWPerM2K: 2200,
    foulingFactorM2KPerW: 0.00018,
  },
];

export interface BatteryCalcInput {
  readonly chemistry: BatteryCellChemistry;
  readonly seriesCount: number;
  readonly parallelCount: number;
  readonly cellCapacityAh: number;
  readonly cellMassKg: number;
  readonly cellInternalResistanceOhm: number;
  readonly cRate: number;
  readonly coolantInletTempC: number;
  readonly coolantMassFlowKgS: number;
  readonly packThermalResistanceKW: number;
  readonly durationS: number;
}

export function runBatteryPackThermalCalc(input: BatteryCalcInput): BatteryPackThermalResult {
  return analyzeBatteryPackThermal({
    chemistry: input.chemistry,
    seriesCount: Math.max(1, Math.round(input.seriesCount)),
    parallelCount: Math.max(1, Math.round(input.parallelCount)),
    cellCapacityAh: Math.max(0.5, input.cellCapacityAh),
    cellMassKg: Math.max(0.02, input.cellMassKg),
    cellInternalResistanceOhm: Math.max(0.0001, input.cellInternalResistanceOhm),
    cRate: Math.max(0.1, input.cRate),
    coolantInletTempC: input.coolantInletTempC,
    coolantMassFlowKgS: Math.max(0.02, input.coolantMassFlowKgS),
    packThermalResistanceKW: Math.max(0.0002, input.packThermalResistanceKW),
    durationS: Math.max(10, input.durationS),
  });
}

export interface HeatExchangerCalcInput {
  readonly arrangement: HeatExchangerLmtdSpec['arrangement'];
  readonly hotInletTempC: number;
  readonly hotOutletTempC: number;
  readonly coldInletTempC: number;
  readonly coldOutletTempC: number;
  readonly heatDutyKw: number;
  readonly overallUValueWPerM2K: number;
  readonly foulingFactorM2KPerW: number;
}

export function runHeatExchangerLmtdCalc(
  input: HeatExchangerCalcInput,
): HeatExchangerLmtdResult {
  return analyzeHeatExchangerLmtd({
    arrangement: input.arrangement,
    hotInletTempC: input.hotInletTempC,
    hotOutletTempC: input.hotOutletTempC,
    coldInletTempC: input.coldInletTempC,
    coldOutletTempC: input.coldOutletTempC,
    heatDutyW: Math.max(100, input.heatDutyKw * 1000),
    overallUValueWPerM2K: Math.max(10, input.overallUValueWPerM2K),
    foulingFactorM2KPerW: Math.max(0, input.foulingFactorM2KPerW),
  });
}
