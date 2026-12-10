import {
  analyzeThermalPipeExpansion,
  sizeGasReliefValveApi520,
  sizeLiquidReliefValveApi520,
  type GasPrvApi520Input,
  type GasPrvApi520Result,
  type LiquidPrvApi520Input,
  type LiquidPrvApi520Result,
  type PipeAlloyId,
  type ThermalPipeExpansionResult,
  type ThermalPipeExpansionSpec,
} from '@barocss/cad-cae/multiphysics';

export type PipeExpansionPresetId = 'steam-header-a106' | 'cryo-transfer-ss304' | 'process-loop-ss316';
export type GasPrvPresetId = 'steam-drum-psv' | 'methane-header-psv' | 'air-receiver-psv';
export type LiquidPrvPresetId = 'hydrocarbon-pump-prv' | 'thermal-relief-water' | 'glycol-chiller-prv';

export interface PipeExpansionPreset {
  readonly id: PipeExpansionPresetId;
  readonly label: string;
  readonly spec: ThermalPipeExpansionSpec;
}

export interface GasPrvPreset {
  readonly id: GasPrvPresetId;
  readonly label: string;
  readonly input: GasPrvApi520Input;
}

export interface LiquidPrvPreset {
  readonly id: LiquidPrvPresetId;
  readonly label: string;
  readonly input: LiquidPrvApi520Input;
}

export const PIPE_ALLOY_OPTIONS: readonly { readonly value: PipeAlloyId; readonly label: string }[] = [
  { value: 'a106-grb-carbon-steel', label: 'ASTM A106 Gr.B Carbon Steel' },
  { value: 'ss304-stainless', label: 'ASTM A312 TP304 Stainless' },
  { value: 'ss316l-stainless', label: 'ASTM A312 TP316L Stainless' },
  { value: 'p11-chrome-moly', label: 'ASTM A335 P11 Chrome-Moly' },
  { value: 'copper-type-l', label: 'ASTM B88 Type L Copper' },
] as const;

export const PIPE_EXPANSION_PRESETS: readonly PipeExpansionPreset[] = [
  {
    id: 'steam-header-a106',
    label: 'DN150 A106 Steam Header (260 °C, U-Loop)',
    spec: {
      material: 'a106-grb-carbon-steel',
      pipeOuterDiameterMM: 168.3,
      wallThicknessMM: 7.11,
      straightRunLengthM: 45,
      installTempC: 20,
      operatingTempC: 260,
      loopGeometry: 'u-loop',
      providedLegLengthM: 9.0,
      thermalCycleCount: 7000,
    },
  },
  {
    id: 'process-loop-ss316',
    label: 'DN100 SS316L Reactor Line (185 °C, L-Bend)',
    spec: {
      material: 'ss316l-stainless',
      pipeOuterDiameterMM: 114.3,
      wallThicknessMM: 6.02,
      straightRunLengthM: 24,
      installTempC: 20,
      operatingTempC: 185,
      loopGeometry: 'l-bend',
      providedLegLengthM: 9.5,
      thermalCycleCount: 7000,
    },
  },
  {
    id: 'cryo-transfer-ss304',
    label: 'DN80 SS304 LN2 Line (-190 °C, U-Loop)',
    spec: {
      material: 'ss304-stainless',
      pipeOuterDiameterMM: 88.9,
      wallThicknessMM: 5.49,
      straightRunLengthM: 32,
      installTempC: 20,
      operatingTempC: -190,
      loopGeometry: 'u-loop',
      providedLegLengthM: 6.5,
      thermalCycleCount: 5000,
    },
  },
] as const;

export const GAS_PRV_PRESETS: readonly GasPrvPreset[] = [
  {
    id: 'steam-drum-psv',
    label: 'Process Steam Drum PSV (1800 kg/h, 12 bar)',
    input: {
      massFlowKgPerH: 1800,
      setPressureKPaG: 1200,
      overpressurePct: 10,
      backPressureKPaG: 50,
      relievingTempC: 192,
      molarMassKgPerKmol: 18.02,
      specificHeatRatioK: 1.31,
      compressibilityZ: 0.96,
    },
  },
  {
    id: 'methane-header-psv',
    label: 'Fuel Gas Header PSV (2400 kg/h, 25 bar)',
    input: {
      massFlowKgPerH: 2400,
      setPressureKPaG: 2500,
      overpressurePct: 10,
      backPressureKPaG: 100,
      relievingTempC: 60,
      molarMassKgPerKmol: 16.04,
      specificHeatRatioK: 1.31,
      compressibilityZ: 0.95,
    },
  },
  {
    id: 'air-receiver-psv',
    label: 'Compressed Air Receiver (950 kg/h, 8.5 bar)',
    input: {
      massFlowKgPerH: 950,
      setPressureKPaG: 850,
      overpressurePct: 10,
      backPressureKPaG: 0,
      relievingTempC: 55,
      molarMassKgPerKmol: 28.97,
      specificHeatRatioK: 1.4,
      compressibilityZ: 1.0,
    },
  },
] as const;

export const LIQUID_PRV_PRESETS: readonly LiquidPrvPreset[] = [
  {
    id: 'hydrocarbon-pump-prv',
    label: 'Blocked Pump Discharge (420 L/min, 15 bar)',
    input: {
      volumetricFlowLPerMin: 420,
      setPressureKPaG: 1500,
      overpressurePct: 10,
      backPressureKPaG: 120,
      specificGravity: 0.84,
      viscosityCp: 4.5,
    },
  },
  {
    id: 'thermal-relief-water',
    label: 'Cooling Water Header PRV (180 L/min, 10 bar)',
    input: {
      volumetricFlowLPerMin: 180,
      setPressureKPaG: 1000,
      overpressurePct: 10,
      backPressureKPaG: 50,
      specificGravity: 1.0,
      viscosityCp: 1.0,
    },
  },
  {
    id: 'glycol-chiller-prv',
    label: 'Viscous Glycol Loop PRV (260 L/min, 8 bar)',
    input: {
      volumetricFlowLPerMin: 260,
      setPressureKPaG: 800,
      overpressurePct: 10,
      backPressureKPaG: 40,
      specificGravity: 1.06,
      viscosityCp: 22.0,
    },
  },
] as const;

export function getPipeExpansionPreset(id: PipeExpansionPresetId): PipeExpansionPreset {
  return PIPE_EXPANSION_PRESETS.find(p => p.id === id) ?? PIPE_EXPANSION_PRESETS[0];
}

export function getGasPrvPreset(id: GasPrvPresetId): GasPrvPreset {
  return GAS_PRV_PRESETS.find(p => p.id === id) ?? GAS_PRV_PRESETS[0];
}

export function getLiquidPrvPreset(id: LiquidPrvPresetId): LiquidPrvPreset {
  return LIQUID_PRV_PRESETS.find(p => p.id === id) ?? LIQUID_PRV_PRESETS[0];
}

export function evaluatePipeExpansionPanel(
  spec: ThermalPipeExpansionSpec,
): ThermalPipeExpansionResult {
  return analyzeThermalPipeExpansion(spec);
}

export function evaluateGasPrvPanel(input: GasPrvApi520Input): GasPrvApi520Result {
  return sizeGasReliefValveApi520(input);
}

export function evaluateLiquidPrvPanel(input: LiquidPrvApi520Input): LiquidPrvApi520Result {
  return sizeLiquidReliefValveApi520(input);
}
