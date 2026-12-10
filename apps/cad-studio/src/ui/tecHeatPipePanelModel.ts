import {
  evaluateHeatPipeThermal,
  extractTecParameters,
  solveCoupledTecHeatsink,
  type CoupledTecHeatsinkResult,
  type HeatPipeAnalysisResult,
  type HeatPipeFluid,
  type HeatPipeInput,
  type HeatPipeWickType,
  type TecDatasheetSpec,
  type TecModuleParameters,
} from '@barocss/cad-cae/multiphysics';

export type TecPresetId = 'laser-diode-tec' | 'ccd-sensor-tec' | 'compact-enclosure-tec';
export type HeatPipePresetId = 'cpu-copper-water' | 'spacecraft-ammonia' | 'avionics-methanol';

export interface TecPreset {
  readonly id: TecPresetId;
  readonly label: string;
  readonly datasheet: TecDatasheetSpec;
  readonly currentA: number;
  readonly coldSideLoadW: number;
  readonly ambientTempC: number;
  readonly heatsinkResistanceKPerW: number;
  readonly maxHotSideTempC: number;
}

export interface HeatPipePreset {
  readonly id: HeatPipePresetId;
  readonly label: string;
  readonly input: HeatPipeInput;
}

export interface TecEvalSummary {
  readonly params: TecModuleParameters;
  readonly coupled: CoupledTecHeatsinkResult;
}

export const TEC_PRESETS: readonly TecPreset[] = [
  {
    id: 'laser-diode-tec',
    label: 'Laser Diode 40×40 TEC1-12706 (6A, 15.4V)',
    datasheet: { iMaxA: 6.0, vMaxV: 15.4, deltaTMaxK: 68, hotSideRefTempC: 27 },
    currentA: 3.6,
    coldSideLoadW: 18,
    ambientTempC: 25,
    heatsinkResistanceKPerW: 0.45,
    maxHotSideTempC: 85,
  },
  {
    id: 'ccd-sensor-tec',
    label: 'Cooled CMOS Sensor 30×30 (3.9A, 8.6V)',
    datasheet: { iMaxA: 3.9, vMaxV: 8.6, deltaTMaxK: 67, hotSideRefTempC: 27 },
    currentA: 2.4,
    coldSideLoadW: 4.5,
    ambientTempC: 22,
    heatsinkResistanceKPerW: 0.9,
    maxHotSideTempC: 75,
  },
  {
    id: 'compact-enclosure-tec',
    label: 'Industrial Box Cooler 50×50 (10A, 15.4V)',
    datasheet: { iMaxA: 10.0, vMaxV: 15.4, deltaTMaxK: 69, hotSideRefTempC: 27 },
    currentA: 6.2,
    coldSideLoadW: 35,
    ambientTempC: 30,
    heatsinkResistanceKPerW: 0.25,
    maxHotSideTempC: 85,
  },
] as const;

export const HEAT_PIPE_FLUID_OPTIONS: readonly { readonly value: HeatPipeFluid; readonly label: string }[] = [
  { value: 'water', label: 'Water (20–150 °C)' },
  { value: 'ammonia', label: 'Ammonia (-40–60 °C)' },
  { value: 'methanol', label: 'Methanol (10–110 °C)' },
  { value: 'acetone', label: 'Acetone (0–100 °C)' },
] as const;

export const HEAT_PIPE_WICK_OPTIONS: readonly { readonly value: HeatPipeWickType; readonly label: string }[] = [
  { value: 'sintered-powder', label: 'Sintered Copper Powder' },
  { value: 'wrapped-screen', label: 'Wrapped Screen Mesh' },
] as const;

export const HEAT_PIPE_PRESETS: readonly HeatPipePreset[] = [
  {
    id: 'cpu-copper-water',
    label: 'Ø8 mm Copper-Water Sintered (65W, 0°)',
    input: {
      fluid: 'water',
      operatingTempC: 65,
      appliedHeatLoadW: 65,
      outerDiameterMM: 8,
      wallThicknessMM: 0.5,
      wallConductivityWPerMK: 390,
      evaporatorLengthMM: 45,
      adiabaticLengthMM: 110,
      condenserLengthMM: 65,
      wickThicknessMM: 0.85,
      wickType: 'sintered-powder',
      wickPorosity: 0.5,
      wickParticleOrWireDiameterMM: 0.14,
      wickSolidConductivityWPerMK: 390,
      tiltAngleDeg: 0,
    },
  },
  {
    id: 'spacecraft-ammonia',
    label: 'Ø12 mm Al-Ammonia Radiator (25W, 0g)',
    input: {
      fluid: 'ammonia',
      operatingTempC: 20,
      appliedHeatLoadW: 25,
      outerDiameterMM: 12,
      wallThicknessMM: 0.9,
      wallConductivityWPerMK: 167,
      evaporatorLengthMM: 120,
      adiabaticLengthMM: 220,
      condenserLengthMM: 160,
      wickThicknessMM: 0.65,
      wickType: 'sintered-powder',
      wickPorosity: 0.55,
      wickParticleOrWireDiameterMM: 0.14,
      wickSolidConductivityWPerMK: 167,
      tiltAngleDeg: 0,
    },
  },
  {
    id: 'avionics-methanol',
    label: 'Ø10 mm Cu-Methanol Cold-Start (18W, +5°)',
    input: {
      fluid: 'methanol',
      operatingTempC: 50,
      appliedHeatLoadW: 18,
      outerDiameterMM: 10,
      wallThicknessMM: 0.6,
      wallConductivityWPerMK: 390,
      evaporatorLengthMM: 75,
      adiabaticLengthMM: 100,
      condenserLengthMM: 90,
      wickThicknessMM: 0.65,
      wickType: 'sintered-powder',
      wickPorosity: 0.52,
      wickParticleOrWireDiameterMM: 0.14,
      wickSolidConductivityWPerMK: 390,
      tiltAngleDeg: 5,
    },
  },
] as const;

export function getTecPreset(id: TecPresetId): TecPreset {
  return TEC_PRESETS.find(p => p.id === id) ?? TEC_PRESETS[0];
}

export function getHeatPipePreset(id: HeatPipePresetId): HeatPipePreset {
  return HEAT_PIPE_PRESETS.find(p => p.id === id) ?? HEAT_PIPE_PRESETS[0];
}

export function evaluateTecPanel(
  datasheet: TecDatasheetSpec,
  currentA: number,
  coldSideLoadW: number,
  ambientTempC: number,
  heatsinkResistanceKPerW: number,
  maxHotSideTempC = 85,
): TecEvalSummary {
  const params = extractTecParameters(datasheet);
  const coupled = solveCoupledTecHeatsink({
    params,
    currentA,
    coldSideLoadW,
    ambientTempC,
    heatsinkResistanceKPerW,
    maxHotSideTempC,
  });
  return { params, coupled };
}

export function evaluateHeatPipePanel(input: HeatPipeInput): HeatPipeAnalysisResult {
  return evaluateHeatPipeThermal(input);
}
