import {
  TURNING_WORKPIECE_MATERIALS,
  analyzeTurningOperation,
  evaluateLaserCuttingOptics,
  type LaserCuttingMaterial,
  type LaserCuttingOpticsResult,
  type TurningOperationResult,
  type TurningWorkpieceMaterialId,
} from '@barocss/cad-cae/manufacturing';

export interface CamSelectOption<T extends string> {
  readonly id: T;
  readonly label: string;
}

export const TURNING_MATERIAL_OPTIONS: readonly CamSelectOption<TurningWorkpieceMaterialId>[] = [
  { id: 'aisi-1045-steel', label: 'AISI 1045 Steel (Coated Carbide)' },
  { id: 'aisi-4140-alloy-steel', label: 'AISI 4140 Alloy Steel' },
  { id: 'ss316l-stainless', label: 'AISI 316L Stainless Steel' },
  { id: 'al6061-t6', label: 'Aluminum 6061-T6 (Carbide/PCD)' },
  { id: 'ti6al4v', label: 'Ti-6Al-4V Grade 5 Titanium' },
  { id: 'cast-iron-gg25', label: 'Gray Cast Iron GG25' },
] as const;

export const LASER_MATERIAL_OPTIONS: readonly CamSelectOption<LaserCuttingMaterial>[] = [
  { id: 'mild-steel', label: 'Mild Steel (O2/N2 Assist)' },
  { id: 'stainless-steel', label: 'Stainless Steel (N2 Assist)' },
  { id: 'aluminum', label: 'Aluminum Alloy' },
  { id: 'titanium', label: 'Titanium Alloy' },
  { id: 'acrylic', label: 'Cast Acrylic (PMMA)' },
] as const;

export const LASER_SOURCE_PRESETS: readonly {
  readonly id: string;
  readonly label: string;
  readonly wavelengthNm: number;
  readonly m2: number;
}[] = [
  { id: 'fiber-1070', label: 'Fiber Laser 1070 nm (M²=1.3)', wavelengthNm: 1070, m2: 1.3 },
  { id: 'co2-10600', label: 'CO2 Laser 10.6 μm (M²=1.2)', wavelengthNm: 10600, m2: 1.2 },
] as const;

export interface TurningCalcInput {
  readonly material: TurningWorkpieceMaterialId;
  readonly workpieceDiameterMM: number;
  readonly cutLengthMM: number;
  readonly cuttingSpeedMPerMin: number;
  readonly feedPerRevMM: number;
  readonly depthOfCutMM: number;
  readonly toolNoseRadiusMM: number;
}

export interface LaserOpticsCalcInput {
  readonly sourceId: string;
  readonly material: LaserCuttingMaterial;
  readonly laserPowerW: number;
  readonly plateThicknessMM: number;
  readonly focalLengthMM: number;
  readonly collimatedBeamMM: number;
}

const DEFAULT_TURNING_ECONOMICS = {
  machineRatePerMin: 1.5,
  toolEdgeCost: 3.5,
  toolChangeTimeMin: 2.0,
  handlingTimeMin: 1.0,
} as const;

export function getTurningMaterialMeta(id: TurningWorkpieceMaterialId) {
  return TURNING_WORKPIECE_MATERIALS[id];
}

export function runTurningOperationCalc(input: TurningCalcInput): TurningOperationResult {
  return analyzeTurningOperation({
    material: input.material,
    workpieceDiameterMM: Math.max(4, input.workpieceDiameterMM),
    cutLengthMM: Math.max(2, input.cutLengthMM),
    cuttingSpeedMPerMin: Math.max(10, input.cuttingSpeedMPerMin),
    feedPerRevMM: Math.max(0.02, input.feedPerRevMM),
    depthOfCutMM: Math.max(0.1, input.depthOfCutMM),
    toolNoseRadiusMM: Math.max(0.1, input.toolNoseRadiusMM),
    economics: DEFAULT_TURNING_ECONOMICS,
  });
}

export function runLaserOpticsCalc(input: LaserOpticsCalcInput): LaserCuttingOpticsResult {
  const src = LASER_SOURCE_PRESETS.find(s => s.id === input.sourceId) ?? LASER_SOURCE_PRESETS[0];
  return evaluateLaserCuttingOptics({
    laserPowerW: Math.max(50, input.laserPowerW),
    wavelengthNm: src.wavelengthNm,
    beamQualityM2: src.m2,
    collimatedBeamDiameterMM: Math.max(4, input.collimatedBeamMM),
    focalLengthMM: Math.max(40, input.focalLengthMM),
    material: input.material,
    plateThicknessMM: Math.max(0.2, input.plateThicknessMM),
  });
}
