import {
  analyzeCopvFilamentWinding,
  analyzeSandwichPanelBending,
  type CopvFilamentWindingResult,
  type SandwichCoreMaterialId,
  type SandwichLoadingKind,
  type SandwichPanelBendingResult,
} from '@barocss/cad-cae/structural';

export interface SelectOption<T extends string> {
  readonly value: T;
  readonly label: string;
}

export interface SandwichPreset {
  readonly id: string;
  readonly label: string;
  readonly core: SandwichCoreMaterialId;
  readonly loading: SandwichLoadingKind;
  readonly spanMM: number;
  readonly widthMM: number;
  readonly faceThicknessMM: number;
  readonly coreThicknessMM: number;
  readonly faceElasticModulusMPa: number;
  readonly faceStrengthMPa: number;
  readonly totalLoadN: number;
}

export interface CopvPreset {
  readonly id: string;
  readonly label: string;
  readonly innerRadiusMm: number;
  readonly cylinderLengthMm: number;
  readonly polarBossRadiusMm: number;
  readonly operatingPressureMpa: number;
  readonly burstSafetyFactor: number;
  readonly compositeFiberStrengthMpa: number;
  readonly linerAndBossMassKg: number;
}

export const SANDWICH_CORE_OPTIONS: readonly SelectOption<SandwichCoreMaterialId>[] = [
  { value: 'nomex-honeycomb-48', label: 'Nomex Honeycomb 48 kg/m³ (3.2 mm)' },
  { value: 'al5052-honeycomb-72', label: 'Al 5052 Honeycomb 72 kg/m³ (4.8 mm)' },
  { value: 'rohacell-pmi-75', label: 'Rohacell 71 PMI Foam 75 kg/m³' },
  { value: 'divinycell-pvc-h80', label: 'Divinycell H80 PVC Foam 80 kg/m³' },
  { value: 'balsa-endgrain-150', label: 'End-Grain Balsa 150 kg/m³' },
];

export const SANDWICH_LOADING_OPTIONS: readonly SelectOption<SandwichLoadingKind>[] = [
  { value: '3-point', label: '3-Point Simply Supported' },
  { value: '4-point-quarter', label: '4-Point Quarter-Span' },
  { value: 'uniform', label: 'Uniform Distributed Load' },
  { value: 'cantilever-tip', label: 'Cantilever Tip Load' },
];

export const SANDWICH_FAILURE_LABELS: Readonly<
  Record<SandwichPanelBendingResult['governingFailureMode'], string>
> = {
  'face-strength': 'Face Strength',
  'core-shear': 'Core Shear',
  'face-wrinkling': 'Face Wrinkling',
  'intracellular-dimpling': 'Cell Dimpling',
  'shear-crimping': 'Shear Crimping',
};

export const SANDWICH_PRESETS: readonly SandwichPreset[] = [
  {
    id: 'aero-floor-nomex',
    label: 'Aircraft Floor Panel (CFRP / Nomex 15 mm)',
    core: 'nomex-honeycomb-48',
    loading: '3-point',
    spanMM: 600,
    widthMM: 120,
    faceThicknessMM: 1.0,
    coreThicknessMM: 15,
    faceElasticModulusMPa: 65000,
    faceStrengthMPa: 520,
    totalLoadN: 2400,
  },
  {
    id: 'sat-optical-al5052',
    label: 'Spacecraft Bench (CFRP / Al-5052 25 mm)',
    core: 'al5052-honeycomb-72',
    loading: '4-point-quarter',
    spanMM: 900,
    widthMM: 180,
    faceThicknessMM: 1.5,
    coreThicknessMM: 25,
    faceElasticModulusMPa: 72000,
    faceStrengthMPa: 600,
    totalLoadN: 5500,
  },
  {
    id: 'uav-wing-pmi',
    label: 'UAV Wing Skin (CFRP / Rohacell 10 mm)',
    core: 'rohacell-pmi-75',
    loading: 'uniform',
    spanMM: 450,
    widthMM: 100,
    faceThicknessMM: 0.6,
    coreThicknessMM: 10,
    faceElasticModulusMPa: 65000,
    faceStrengthMPa: 480,
    totalLoadN: 1400,
  },
];

export const COPV_PRESETS: readonly CopvPreset[] = [
  {
    id: 'h2-700bar-type4',
    label: '700-Bar H₂ Type-IV Tank (T700 CFRP)',
    innerRadiusMm: 165,
    cylinderLengthMm: 950,
    polarBossRadiusMm: 35,
    operatingPressureMpa: 70,
    burstSafetyFactor: 2.25,
    compositeFiberStrengthMpa: 2400,
    linerAndBossMassKg: 7.5,
  },
  {
    id: 'aerospace-he-copv',
    label: 'Launch Vehicle He COPV (310 Bar)',
    innerRadiusMm: 220,
    cylinderLengthMm: 600,
    polarBossRadiusMm: 42,
    operatingPressureMpa: 31,
    burstSafetyFactor: 2.0,
    compositeFiberStrengthMpa: 2700,
    linerAndBossMassKg: 4.8,
  },
  {
    id: 'cng-250bar-bus',
    label: '250-Bar CNG Cylinder (T300 CFRP)',
    innerRadiusMm: 180,
    cylinderLengthMm: 1200,
    polarBossRadiusMm: 38,
    operatingPressureMpa: 25,
    burstSafetyFactor: 2.25,
    compositeFiberStrengthMpa: 1950,
    linerAndBossMassKg: 9.0,
  },
];

export function runSandwichPanelCalc(input: {
  readonly core: SandwichCoreMaterialId;
  readonly loading: SandwichLoadingKind;
  readonly spanMM: number;
  readonly widthMM: number;
  readonly faceThicknessMM: number;
  readonly coreThicknessMM: number;
  readonly faceElasticModulusMPa: number;
  readonly faceStrengthMPa: number;
  readonly totalLoadN: number;
}): SandwichPanelBendingResult {
  return analyzeSandwichPanelBending({
    core: input.core,
    loading: input.loading,
    spanMM: Math.max(50, input.spanMM),
    widthMM: Math.max(10, input.widthMM),
    faceThicknessMM: Math.max(0.2, input.faceThicknessMM),
    coreThicknessMM: Math.max(2, input.coreThicknessMM),
    faceElasticModulusMPa: Math.max(5000, input.faceElasticModulusMPa),
    faceStrengthMPa: Math.max(50, input.faceStrengthMPa),
    totalLoadN: Math.max(10, input.totalLoadN),
  });
}

export function runCopvWindingCalc(input: {
  readonly innerRadiusMm: number;
  readonly cylinderLengthMm: number;
  readonly polarBossRadiusMm: number;
  readonly operatingPressureMpa: number;
  readonly burstSafetyFactor: number;
  readonly compositeFiberStrengthMpa: number;
  readonly linerAndBossMassKg: number;
}): CopvFilamentWindingResult {
  const safeR = Math.max(25, input.innerRadiusMm);
  const safeBoss = Math.min(safeR - 5, Math.max(5, input.polarBossRadiusMm));
  return analyzeCopvFilamentWinding({
    innerRadiusMm: safeR,
    cylinderLengthMm: Math.max(0, input.cylinderLengthMm),
    polarBossRadiusMm: safeBoss,
    operatingPressureMpa: Math.max(1, input.operatingPressureMpa),
    burstSafetyFactor: Math.max(1.1, input.burstSafetyFactor),
    compositeFiberStrengthMpa: Math.max(500, input.compositeFiberStrengthMpa),
    linerAndBossMassKg: Math.max(0, input.linerAndBossMassKg),
  });
}
