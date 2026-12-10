import {
  analyzeInterferenceShrinkFit,
  analyzePressureVessel,
  type InterferenceShrinkFitResult,
  type PressFitMaterialSpec,
  type PressureVesselGeometryKind,
  type PressureVesselResult,
} from '@barocss/cad-cae/mechanical';

export type PressFitMaterialPresetId = 'steel-4140' | 'steel-1045' | 'al-6061' | 'ti-6al-4v' | 'cast-iron';
export type VesselMaterialPresetId = 'sa516-70' | 'sa240-316l' | 'sa240-304' | 'al-5083-o' | 'ti-gr2';

export interface PressFitMaterialPreset {
  readonly id: PressFitMaterialPresetId;
  readonly label: string;
  readonly spec: PressFitMaterialSpec;
}

export interface VesselMaterialPreset {
  readonly id: VesselMaterialPresetId;
  readonly label: string;
  readonly allowableStressMPa: number;
  readonly yieldStrengthMPa: number;
}

export const PRESS_FIT_MATERIALS: readonly PressFitMaterialPreset[] = [
  {
    id: 'steel-4140',
    label: 'AISI 4140 Steel (655 MPa)',
    spec: {
      name: 'AISI 4140',
      elasticModulusMPa: 207_000,
      poissonsRatio: 0.29,
      yieldStrengthMPa: 655,
      thermalExpansionPerC: 11.7e-6,
    },
  },
  {
    id: 'steel-1045',
    label: 'AISI 1045 Steel (530 MPa)',
    spec: {
      name: 'AISI 1045',
      elasticModulusMPa: 207_000,
      poissonsRatio: 0.29,
      yieldStrengthMPa: 530,
      thermalExpansionPerC: 11.7e-6,
    },
  },
  {
    id: 'al-6061',
    label: 'Al 6061-T6 (276 MPa)',
    spec: {
      name: 'Al 6061-T6',
      elasticModulusMPa: 68_900,
      poissonsRatio: 0.33,
      yieldStrengthMPa: 276,
      thermalExpansionPerC: 23.6e-6,
    },
  },
  {
    id: 'ti-6al-4v',
    label: 'Ti-6Al-4V (880 MPa)',
    spec: {
      name: 'Ti-6Al-4V',
      elasticModulusMPa: 114_000,
      poissonsRatio: 0.34,
      yieldStrengthMPa: 880,
      thermalExpansionPerC: 8.6e-6,
    },
  },
  {
    id: 'cast-iron',
    label: 'Ductile Cast Iron (350 MPa)',
    spec: {
      name: 'Ductile Iron',
      elasticModulusMPa: 169_000,
      poissonsRatio: 0.28,
      yieldStrengthMPa: 350,
      thermalExpansionPerC: 11.0e-6,
    },
  },
] as const;

export const VESSEL_MATERIALS: readonly VesselMaterialPreset[] = [
  { id: 'sa516-70', label: 'SA-516 Gr. 70 Carbon Steel (S=138 MPa)', allowableStressMPa: 138, yieldStrengthMPa: 260 },
  { id: 'sa240-316l', label: 'SA-240 316L Stainless (S=115 MPa)', allowableStressMPa: 115, yieldStrengthMPa: 170 },
  { id: 'sa240-304', label: 'SA-240 304 Stainless (S=138 MPa)', allowableStressMPa: 138, yieldStrengthMPa: 205 },
  { id: 'al-5083-o', label: 'SB-209 Al 5083-O (S=69 MPa)', allowableStressMPa: 69, yieldStrengthMPa: 125 },
  { id: 'ti-gr2', label: 'SB-265 Titanium Gr. 2 (S=103 MPa)', allowableStressMPa: 103, yieldStrengthMPa: 275 },
] as const;

export const VESSEL_GEOMETRY_OPTIONS: readonly { readonly value: PressureVesselGeometryKind; readonly label: string }[] = [
  { value: 'cylindrical-shell', label: 'Cylindrical Shell (UG-27)' },
  { value: 'spherical-shell', label: 'Spherical Shell (UG-27d)' },
  { value: 'ellipsoidal-2to1-head', label: '2:1 Ellipsoidal Head (UG-32d)' },
  { value: 'hemispherical-head', label: 'Hemispherical Head (UG-32f)' },
] as const;

export const WELD_EFFICIENCY_OPTIONS: readonly { readonly value: number; readonly label: string }[] = [
  { value: 1.0, label: 'E = 1.00 (Full RT)' },
  { value: 0.85, label: 'E = 0.85 (Spot RT)' },
  { value: 0.7, label: 'E = 0.70 (No RT)' },
] as const;

export interface ShrinkFitCalcInput {
  readonly shaftMaterialId: PressFitMaterialPresetId;
  readonly hubMaterialId: PressFitMaterialPresetId;
  readonly nominalDiameterMM: number;
  readonly hubOuterDiameterMM: number;
  readonly shaftInnerDiameterMM: number;
  readonly engagementLengthMM: number;
  readonly diametralInterferenceMM: number;
  readonly slipFrictionMu: number;
}

export interface VesselCalcInput {
  readonly geometry: PressureVesselGeometryKind;
  readonly materialId: VesselMaterialPresetId;
  readonly insideDiameterMM: number;
  readonly wallThicknessMM: number;
  readonly internalPressureMPa: number;
  readonly weldJointEfficiency: number;
  readonly corrosionAllowanceMM: number;
}

export function getPressFitMaterial(id: PressFitMaterialPresetId): PressFitMaterialSpec {
  return (PRESS_FIT_MATERIALS.find(m => m.id === id) ?? PRESS_FIT_MATERIALS[0]).spec;
}

export function getVesselMaterial(id: VesselMaterialPresetId): VesselMaterialPreset {
  return VESSEL_MATERIALS.find(m => m.id === id) ?? VESSEL_MATERIALS[0];
}

export function runShrinkFitCalculation(input: ShrinkFitCalcInput): InterferenceShrinkFitResult {
  const d = Math.max(6, input.nominalDiameterMM);
  const dHub = Math.max(d + 4, input.hubOuterDiameterMM);
  const dBore = Math.max(0, Math.min(d - 2, input.shaftInnerDiameterMM));
  return analyzeInterferenceShrinkFit({
    nominalDiameterMM: d,
    hubOuterDiameterMM: dHub,
    shaftInnerDiameterMM: dBore,
    engagementLengthMM: Math.max(4, input.engagementLengthMM),
    diametralInterferenceMM: Math.max(0.002, input.diametralInterferenceMM),
    shaftMaterial: getPressFitMaterial(input.shaftMaterialId),
    hubMaterial: getPressFitMaterial(input.hubMaterialId),
    slipFrictionMu: Math.max(0.05, Math.min(0.6, input.slipFrictionMu)),
  });
}

export function runAsmeVesselCalculation(input: VesselCalcInput): PressureVesselResult {
  const mat = getVesselMaterial(input.materialId);
  const ca = Math.max(0, input.corrosionAllowanceMM);
  const t = Math.max(ca + 0.5, input.wallThicknessMM);
  return analyzePressureVessel({
    geometry: input.geometry,
    insideDiameterMM: Math.max(20, input.insideDiameterMM),
    wallThicknessMM: t,
    internalPressureMPa: Math.max(0.05, input.internalPressureMPa),
    allowableStressMPa: mat.allowableStressMPa,
    yieldStrengthMPa: mat.yieldStrengthMPa,
    weldJointEfficiency: input.weldJointEfficiency,
    corrosionAllowanceMM: ca,
  });
}
