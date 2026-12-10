import {
  evaluateUltrasonicNdtProbe,
  evaluateWireEdmPass,
  type EdmWorkpieceMaterial,
  type NdtAcousticMaterial,
  type UltrasonicNdtResult,
  type WireEdmPassResult,
} from '@barocss/cad-cae/manufacturing';

export interface SelectOption<T extends string> {
  readonly value: T;
  readonly label: string;
}

export interface WireEdmPreset {
  readonly id: string;
  readonly label: string;
  readonly material: EdmWorkpieceMaterial;
  readonly workpieceThicknessMM: number;
  readonly wireDiameterMM: number;
  readonly peakCurrentA: number;
  readonly pulseOnUs: number;
  readonly pulseOffUs: number;
  readonly profileLengthMM: number;
  readonly taperAngleDeg: number;
}

export interface UltrasonicNdtPreset {
  readonly id: string;
  readonly label: string;
  readonly testMaterial: NdtAcousticMaterial;
  readonly frequencyMHz: number;
  readonly elementDiameterMM: number;
  readonly wedgeIncidentAngleDeg: number;
  readonly plateThicknessMM: number;
  readonly flawSoundPathMM: number;
}

export const EDM_MATERIAL_OPTIONS: readonly SelectOption<EdmWorkpieceMaterial>[] = [
  { value: 'tool-steel', label: 'D2 / H13 Tool Steel' },
  { value: 'stainless-steel', label: '316L / 17-4PH Stainless' },
  { value: 'titanium', label: 'Ti-6Al-4V Aerospace' },
  { value: 'aluminum', label: 'Al 7075-T6' },
  { value: 'carbide', label: 'Tungsten Carbide WC-Co' },
];

export const WIRE_EDM_PRESETS: readonly WireEdmPreset[] = [
  {
    id: 'die-punch-rough',
    label: 'D2 Stamping Die (Ø0.25 Rough · 40 mm)',
    material: 'tool-steel',
    workpieceThicknessMM: 40,
    wireDiameterMM: 0.25,
    peakCurrentA: 14,
    pulseOnUs: 12,
    pulseOffUs: 18,
    profileLengthMM: 180,
    taperAngleDeg: 2.0,
  },
  {
    id: 'carbide-skim',
    label: 'WC-Co Carbide Skim (Ø0.10 Fine · 15 mm)',
    material: 'carbide',
    workpieceThicknessMM: 15,
    wireDiameterMM: 0.1,
    peakCurrentA: 4,
    pulseOnUs: 3,
    pulseOffUs: 14,
    profileLengthMM: 90,
    taperAngleDeg: 0,
  },
  {
    id: 'ti-taper-blade',
    label: 'Ti-6Al-4V 4-Axis Taper (Ø0.25 · 12°)',
    material: 'titanium',
    workpieceThicknessMM: 28,
    wireDiameterMM: 0.25,
    peakCurrentA: 10,
    pulseOnUs: 8,
    pulseOffUs: 20,
    profileLengthMM: 140,
    taperAngleDeg: 12.0,
  },
];

export const NDT_MATERIAL_OPTIONS: readonly SelectOption<NdtAcousticMaterial>[] = [
  { value: 'carbon-steel', label: 'Carbon Steel (cL 5920 / cS 3240 m/s)' },
  { value: 'stainless-steel', label: 'Stainless Steel (cL 5790 / cS 3100 m/s)' },
  { value: 'aluminum', label: 'Aluminum Alloy (cL 6320 / cS 3130 m/s)' },
  { value: 'titanium', label: 'Titanium Alloy (cL 6100 / cS 3120 m/s)' },
];

export const ULTRASONIC_NDT_PRESETS: readonly UltrasonicNdtPreset[] = [
  {
    id: 'aws-45-shear-weld',
    label: 'ASME Sec V 45° Shear Weld Probe (4 MHz)',
    testMaterial: 'carbon-steel',
    frequencyMHz: 4.0,
    elementDiameterMM: 10,
    wedgeIncidentAngleDeg: 36.5,
    plateThicknessMM: 25,
    flawSoundPathMM: 42,
  },
  {
    id: 'thin-plate-70-shear',
    label: 'Thin-Plate 70° Shear Probe (5 MHz)',
    testMaterial: 'stainless-steel',
    frequencyMHz: 5.0,
    elementDiameterMM: 8,
    wedgeIncidentAngleDeg: 55.0,
    plateThicknessMM: 12,
    flawSoundPathMM: 28,
  },
  {
    id: 'straight-beam-lamination',
    label: '0° Straight-Beam Plate Lamination (2.25 MHz)',
    testMaterial: 'aluminum',
    frequencyMHz: 2.25,
    elementDiameterMM: 12.7,
    wedgeIncidentAngleDeg: 0,
    plateThicknessMM: 40,
    flawSoundPathMM: 18,
  },
];

export function runWireEdmCalc(input: {
  readonly material: EdmWorkpieceMaterial;
  readonly workpieceThicknessMM: number;
  readonly wireDiameterMM: number;
  readonly peakCurrentA: number;
  readonly pulseOnUs: number;
  readonly pulseOffUs: number;
  readonly profileLengthMM: number;
  readonly taperAngleDeg: number;
}): WireEdmPassResult {
  const wireTensionN = input.wireDiameterMM <= 0.15 ? 4.5 : 12.0;
  return evaluateWireEdmPass({
    material: input.material,
    workpieceThicknessMM: Math.max(1, input.workpieceThicknessMM),
    wireDiameterMM: Math.max(0.05, input.wireDiameterMM),
    peakCurrentA: Math.max(1, input.peakCurrentA),
    pulseOnUs: Math.max(0.5, input.pulseOnUs),
    pulseOffUs: Math.max(1, input.pulseOffUs),
    profileLengthMM: Math.max(5, input.profileLengthMM),
    taperAngleDeg: Math.max(0, Math.min(45, input.taperAngleDeg)),
    wireTensionN,
  });
}

export function runUltrasonicNdtCalc(input: {
  readonly testMaterial: NdtAcousticMaterial;
  readonly frequencyMHz: number;
  readonly elementDiameterMM: number;
  readonly wedgeIncidentAngleDeg: number;
  readonly plateThicknessMM: number;
  readonly flawSoundPathMM: number;
}): UltrasonicNdtResult {
  return evaluateUltrasonicNdtProbe({
    testMaterial: input.testMaterial,
    frequencyMHz: Math.max(0.5, input.frequencyMHz),
    elementDiameterMM: Math.max(2, input.elementDiameterMM),
    wedgeIncidentAngleDeg: Math.max(0, Math.min(85, input.wedgeIncidentAngleDeg)),
    plateThicknessMM: Math.max(2, input.plateThicknessMM),
    flawSoundPathMM: input.flawSoundPathMM > 0 ? input.flawSoundPathMM : undefined,
  });
}
