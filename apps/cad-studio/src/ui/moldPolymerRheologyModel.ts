import {
  analyzePolymerExtrusionDie,
  type ExtrusionDieInput,
  type ExtrusionDieResult,
} from '@barocss/cad-cae/manufacturing';

export type ExtrusionDiePresetId = 'hdpe-pipe-annular' | 'abs-sheet-slit' | 'pa66-filament-cap';

export interface ExtrusionDiePreset {
  readonly id: ExtrusionDiePresetId;
  readonly label: string;
  readonly input: ExtrusionDieInput;
}

export const EXTRUSION_DIE_PRESETS: readonly ExtrusionDiePreset[] = [
  {
    id: 'hdpe-pipe-annular',
    label: 'HDPE Pipe Annular Die (Ø32/26 × 45 mm)',
    input: {
      geometry: { kind: 'annular', outerDiameterMM: 32, innerDiameterMM: 26, landLengthMM: 45 },
      material: {
        name: 'HDPE Pipe Grade (PE100)',
        consistencyIndexKPaSn: 18_500,
        powerLawIndexN: 0.38,
        referenceTempC: 200,
        activationEnergyJPerMol: 32_000,
        meltDensityKgPerM3: 765,
        specificHeatJPerKgK: 2450,
        criticalShearStressPa: 180_000,
      },
      meltTempC: 210,
      volumetricFlowCm3PerS: 14,
      bagleyEntranceCorrection: 2.0,
    },
  },
  {
    id: 'abs-sheet-slit',
    label: 'ABS Sheet Slit Die (250 × 2.0 × 30 mm)',
    input: {
      geometry: { kind: 'slit', widthMM: 250, gapHeightMM: 2.0, landLengthMM: 30 },
      material: {
        name: 'ABS Extrusion Grade',
        consistencyIndexKPaSn: 24_000,
        powerLawIndexN: 0.32,
        referenceTempC: 220,
        activationEnergyJPerMol: 48_000,
        meltDensityKgPerM3: 940,
        specificHeatJPerKgK: 2050,
        criticalShearStressPa: 220_000,
      },
      meltTempC: 230,
      volumetricFlowCm3PerS: 18,
      bagleyEntranceCorrection: 1.8,
    },
  },
  {
    id: 'pa66-filament-cap',
    label: 'PA66 Filament Capillary (Ø2.4 × 18 mm)',
    input: {
      geometry: { kind: 'capillary', diameterMM: 2.4, landLengthMM: 18 },
      material: {
        name: 'PA66 Nylon Melt',
        consistencyIndexKPaSn: 4200,
        powerLawIndexN: 0.52,
        referenceTempC: 275,
        activationEnergyJPerMol: 55_000,
        meltDensityKgPerM3: 980,
        specificHeatJPerKgK: 2500,
        criticalShearStressPa: 250_000,
      },
      meltTempC: 280,
      volumetricFlowCm3PerS: 0.65,
      bagleyEntranceCorrection: 1.5,
    },
  },
] as const;

export function getExtrusionDiePreset(id: ExtrusionDiePresetId): ExtrusionDiePreset {
  return EXTRUSION_DIE_PRESETS.find(p => p.id === id) ?? EXTRUSION_DIE_PRESETS[0];
}

export function evaluateExtrusionDiePanel(
  presetId: ExtrusionDiePresetId,
  meltTempC: number,
  volumetricFlowCm3PerS: number,
  bagleyEntranceCorrection: number,
): ExtrusionDieResult {
  const base = getExtrusionDiePreset(presetId).input;
  return analyzePolymerExtrusionDie({
    ...base,
    meltTempC,
    volumetricFlowCm3PerS,
    bagleyEntranceCorrection,
  });
}
