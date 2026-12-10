import {
  analyzeCoolingCoilPsychrometrics,
  analyzeHydraulicAccumulator,
  analyzeOrificePlateIso5167,
  analyzeWaterHammerSurge,
  saturationVaporPressurePa,
  type CoolingCoilPsychrometricsInput,
  type CoolingCoilPsychrometricsResult,
  type HydraulicAccumulatorInput,
  type HydraulicAccumulatorResult,
  type OrificePlateIso5167Input,
  type OrificePlateIso5167Result,
  type OrificeTappingType,
  type WaterHammerSurgeInput,
  type WaterHammerSurgeResult,
} from '@barocss/cad-cae/multiphysics';

// ---------------------------------------------------------------------------
// ISO 5167-2 Orifice Plate Flow Meter
// ---------------------------------------------------------------------------

export type OrificePresetId = 'dn100-water-flange' | 'dn150-compressed-air' | 'dn80-steam-corner';

export interface OrificePreset {
  readonly id: OrificePresetId;
  readonly label: string;
  readonly input: OrificePlateIso5167Input;
}

export const ORIFICE_TAPPING_OPTIONS: readonly {
  readonly value: OrificeTappingType;
  readonly label: string;
}[] = [
  { value: 'flange', label: 'Flange Taps (25.4 mm)' },
  { value: 'd_and_d2', label: 'D & D/2 Radius Taps' },
  { value: 'corner', label: 'Corner Taps' },
];

export const ORIFICE_PRESETS: readonly OrificePreset[] = [
  {
    id: 'dn100-water-flange',
    label: 'DN100 Process Water (Flange Taps)',
    input: {
      pipeInnerDiameterMm: 102.3,
      orificeBoreDiameterMm: 61.4,
      tappingType: 'flange',
      differentialPressureKpa: 25,
      upstreamPressureKpa: 600,
      fluidDensityKgPerM3: 998,
      dynamicViscosityPaS: 1.0e-3,
      fluidPhase: 'liquid',
    },
  },
  {
    id: 'dn150-compressed-air',
    label: 'DN150 Compressed Air Header (Gas)',
    input: {
      pipeInnerDiameterMm: 154.1,
      orificeBoreDiameterMm: 85.0,
      tappingType: 'd_and_d2',
      differentialPressureKpa: 18,
      upstreamPressureKpa: 800,
      fluidDensityKgPerM3: 9.4,
      dynamicViscosityPaS: 1.85e-5,
      fluidPhase: 'gas',
      isentropicExponentKappa: 1.4,
    },
  },
  {
    id: 'dn80-steam-corner',
    label: 'DN80 Saturated Steam Line (Corner)',
    input: {
      pipeInnerDiameterMm: 77.9,
      orificeBoreDiameterMm: 46.7,
      tappingType: 'corner',
      differentialPressureKpa: 30,
      upstreamPressureKpa: 1200,
      fluidDensityKgPerM3: 6.13,
      dynamicViscosityPaS: 1.52e-5,
      fluidPhase: 'gas',
      isentropicExponentKappa: 1.31,
    },
  },
];

export function getOrificePreset(id: OrificePresetId): OrificePreset {
  return ORIFICE_PRESETS.find(p => p.id === id) ?? ORIFICE_PRESETS[0];
}

export function evaluateOrificePanel(
  input: OrificePlateIso5167Input,
): OrificePlateIso5167Result {
  return analyzeOrificePlateIso5167(input);
}

// ---------------------------------------------------------------------------
// ASHRAE Psychrometrics Moist-Air & Cooling/Dehumidification Coil
// ---------------------------------------------------------------------------

export type PsychroPresetId =
  | 'summer-ahu-dehumid'
  | 'datacenter-sensible'
  | 'tropical-fresh-air';

export interface PsychroCoilPreset {
  readonly id: PsychroPresetId;
  readonly label: string;
  readonly input: CoolingCoilPsychrometricsInput;
}

export const PSYCHRO_COIL_PRESETS: readonly PsychroCoilPreset[] = [
  {
    id: 'summer-ahu-dehumid',
    label: 'Summer Office AHU (32 °C 60% → 13 °C 95%)',
    input: {
      dryAirMassFlowKgS: 2.5,
      inlet: { dryBulbC: 32, relativeHumidity: 0.6 },
      outlet: { dryBulbC: 13, relativeHumidity: 0.95 },
    },
  },
  {
    id: 'datacenter-sensible',
    label: 'Data Center CRAC (35 °C 25% → 18 °C 55%)',
    input: {
      dryAirMassFlowKgS: 4.0,
      inlet: { dryBulbC: 35, relativeHumidity: 0.25 },
      outlet: { dryBulbC: 18, relativeHumidity: 0.55 },
    },
  },
  {
    id: 'tropical-fresh-air',
    label: 'Tropical DOAS Dehumidifier (36 °C 75% → 12 °C)',
    input: {
      dryAirMassFlowKgS: 1.8,
      inlet: { dryBulbC: 36, relativeHumidity: 0.75 },
      outlet: { dryBulbC: 12, relativeHumidity: 0.95 },
    },
  },
];

export function getPsychroPreset(id: PsychroPresetId): PsychroCoilPreset {
  return PSYCHRO_COIL_PRESETS.find(p => p.id === id) ?? PSYCHRO_COIL_PRESETS[0];
}

export function evaluatePsychroPanel(
  input: CoolingCoilPsychrometricsInput,
): CoolingCoilPsychrometricsResult {
  return analyzeCoolingCoilPsychrometrics(input);
}

export interface PsychroChartPoint {
  readonly tempC: number;
  readonly wGPerKg: number;
}

/** Precomputed 100% RH sea-level saturation curve (0..45 °C) for the SVG chart. */
export const PSYCHRO_SATURATION_CURVE: readonly PsychroChartPoint[] = Array.from(
  { length: 24 },
  (_, idx) => {
    const tempC = idx * 2;
    const pws = saturationVaporPressurePa(tempC);
    const wKg = (0.621945 * pws) / Math.max(1000, 101_325 - pws);
    return { tempC, wGPerKg: wKg * 1000 };
  },
);

// ---------------------------------------------------------------------------
// Hydraulic Nitrogen Accumulator & Joukowsky Water-Hammer Surge
// ---------------------------------------------------------------------------

export type SurgePresetId =
  | 'press-n2-bladder'
  | 'injection-mold-surge'
  | 'plant-water-header';

export interface AccumulatorSurgePreset {
  readonly id: SurgePresetId;
  readonly label: string;
  readonly accumulator: HydraulicAccumulatorInput;
  readonly surge: WaterHammerSurgeInput;
}

export const ACCUMULATOR_SURGE_PRESETS: readonly AccumulatorSurgePreset[] = [
  {
    id: 'press-n2-bladder',
    label: '210 bar Hydraulic Press Bladder & Line',
    accumulator: {
      minPressureBarAbs: 140,
      maxPressureBarAbs: 210,
      prechargePressureBarAbs: 125,
      requiredOilVolumeL: 6.0,
      workingPolytropicIndex: 1.4,
    },
    surge: {
      pipeInnerDiameterM: 0.025,
      pipeWallThicknessM: 0.003,
      pipeLengthM: 24,
      initialVelocityMs: 3.5,
      valveClosureTimeS: 0.08,
      operatingPressurePa: 18e6,
      fluidDensityKgM3: 870,
      fluidBulkModulusPa: 1.5e9,
      pipeElasticModulusPa: 207e9,
      pipeYieldStrengthMpa: 355,
    },
  },
  {
    id: 'injection-mold-surge',
    label: '160 bar Fast-Valve Rapid Joukowsky Surge',
    accumulator: {
      minPressureBarAbs: 110,
      maxPressureBarAbs: 165,
      prechargePressureBarAbs: 98,
      requiredOilVolumeL: 3.5,
      workingPolytropicIndex: 1.4,
    },
    surge: {
      pipeInnerDiameterM: 0.032,
      pipeWallThicknessM: 0.004,
      pipeLengthM: 35,
      initialVelocityMs: 4.5,
      valveClosureTimeS: 0.025,
      operatingPressurePa: 16e6,
      fluidDensityKgM3: 870,
      fluidBulkModulusPa: 1.5e9,
      pipeElasticModulusPa: 207e9,
      pipeYieldStrengthMpa: 355,
    },
  },
  {
    id: 'plant-water-header',
    label: '12 bar DN100 Plant Water Header (Gradual)',
    accumulator: {
      minPressureBarAbs: 8,
      maxPressureBarAbs: 14,
      prechargePressureBarAbs: 7.2,
      requiredOilVolumeL: 15,
      workingPolytropicIndex: 1.4,
    },
    surge: {
      pipeInnerDiameterM: 0.102,
      pipeWallThicknessM: 0.006,
      pipeLengthM: 120,
      initialVelocityMs: 2.2,
      valveClosureTimeS: 0.8,
      operatingPressurePa: 1.2e6,
      fluidDensityKgM3: 998,
      fluidBulkModulusPa: 2.15e9,
      pipeElasticModulusPa: 207e9,
      pipeYieldStrengthMpa: 250,
    },
  },
];

export function getSurgePreset(id: SurgePresetId): AccumulatorSurgePreset {
  return ACCUMULATOR_SURGE_PRESETS.find(p => p.id === id) ?? ACCUMULATOR_SURGE_PRESETS[0];
}

export interface AccumulatorSurgeEvaluation {
  readonly accumulator: HydraulicAccumulatorResult;
  readonly surge: WaterHammerSurgeResult;
}

export function evaluateAccumulatorSurgePanel(
  accumulator: HydraulicAccumulatorInput,
  surge: WaterHammerSurgeInput,
): AccumulatorSurgeEvaluation {
  return {
    accumulator: analyzeHydraulicAccumulator(accumulator),
    surge: analyzeWaterHammerSurge(surge),
  };
}
