import {
  analyzeMillingCuttingPhysics,
  type MachiningMaterialId,
  type MillingCuttingPhysicsResult,
} from '@barocss/cad-cae/manufacturing';

export interface CuttingMaterialOption {
  readonly value: MachiningMaterialId;
  readonly label: string;
}

export const CUTTING_MATERIAL_OPTIONS: readonly CuttingMaterialOption[] = [
  { value: 'aluminum-6061', label: 'Aluminum 6061-T6' },
  { value: 'steel-1045', label: 'Carbon Steel 1045' },
  { value: 'alloy-steel-4140', label: 'Alloy Steel 4140' },
  { value: 'stainless-304', label: 'Stainless Steel 304' },
  { value: 'titanium-ti6al4v', label: 'Titanium Ti-6Al-4V' },
  { value: 'gray-cast-iron', label: 'Gray Cast Iron GG25' },
  { value: 'brass-c360', label: 'Free-Machining Brass C360' },
] as const;

export const END_MILL_DIAMETER_PRESETS: readonly number[] = [4, 6, 8, 10, 12] as const;

export interface CuttingPhysicsInput {
  readonly material: MachiningMaterialId;
  readonly toolDiameterMM: number;
  readonly fluteCount: number;
  readonly toolOverhangMM: number;
  readonly axialDepthMM: number;
  readonly radialEngagementMM: number;
  readonly spindleRpm: number;
  readonly feedPerToothMM: number;
  readonly maxSpindlePowerKW: number;
  readonly maxAllowedDeflectionMM: number;
}

export const DEFAULT_CUTTING_PHYSICS_INPUT: CuttingPhysicsInput = {
  material: 'aluminum-6061',
  toolDiameterMM: 10,
  fluteCount: 3,
  toolOverhangMM: 25,
  axialDepthMM: 2,
  radialEngagementMM: 3,
  spindleRpm: 12000,
  feedPerToothMM: 0.05,
  maxSpindlePowerKW: 7.5,
  maxAllowedDeflectionMM: 0.03,
};

/** Evaluate Kienzle milling cutting forces, power/torque, deflection, roughness & Taylor tool life. */
export function runMillingCuttingPhysics(input: CuttingPhysicsInput): MillingCuttingPhysicsResult {
  const diameter = Math.max(1, input.toolDiameterMM);
  const ae = Math.min(diameter, Math.max(0.2, input.radialEngagementMM));
  return analyzeMillingCuttingPhysics({
    material: input.material,
    toolDiameterMM: diameter,
    fluteCount: Math.max(1, Math.round(input.fluteCount)),
    toolOverhangMM: Math.max(5, input.toolOverhangMM),
    axialDepthMM: Math.max(0.2, input.axialDepthMM),
    radialEngagementMM: ae,
    spindleRpm: Math.max(200, Math.round(input.spindleRpm)),
    feedPerToothMM: Math.max(0.005, input.feedPerToothMM),
    maxSpindlePowerKW: Math.max(0.5, input.maxSpindlePowerKW),
    maxAllowedDeflectionMM: Math.max(0.002, input.maxAllowedDeflectionMM),
  });
}
