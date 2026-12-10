import {
  analyzeHydraulicCylinder,
  sizeControlValveLiquid,
  type CylinderMountingStyle,
  type HydraulicCylinderResult,
  type LiquidValveSizingResult,
} from '@barocss/cad-cae/multiphysics';

export interface ValveStylePreset {
  readonly id: string;
  readonly label: string;
  readonly pressureRecoveryFactorFl: number;
}

export interface LiquidFluidPreset {
  readonly id: string;
  readonly label: string;
  readonly specificGravity: number;
  readonly vaporPressureBarAbs: number;
}

export const VALVE_STYLE_PRESETS: readonly ValveStylePreset[] = [
  { id: 'globe', label: 'Globe Valve (FL = 0.90)', pressureRecoveryFactorFl: 0.90 },
  { id: 'v-ball', label: 'Segmented V-Ball (FL = 0.72)', pressureRecoveryFactorFl: 0.72 },
  { id: 'butterfly', label: 'Butterfly 60° (FL = 0.62)', pressureRecoveryFactorFl: 0.62 },
] as const;

export const LIQUID_FLUID_PRESETS: readonly LiquidFluidPreset[] = [
  { id: 'water-20c', label: 'Water 20°C (SG 1.00)', specificGravity: 1.0, vaporPressureBarAbs: 0.0234 },
  { id: 'hydraulic-oil', label: 'ISO VG46 Oil (SG 0.87)', specificGravity: 0.87, vaporPressureBarAbs: 0.001 },
  { id: 'glycol-50', label: '50% Glycol Coolant (SG 1.07)', specificGravity: 1.07, vaporPressureBarAbs: 0.015 },
] as const;

export const CYLINDER_MOUNTING_OPTIONS: readonly {
  readonly value: CylinderMountingStyle;
  readonly label: string;
}[] = [
  { value: 'pinned-pinned', label: 'Pinned-Pinned (K = 1.0)' },
  { value: 'fixed-pinned', label: 'Fixed-Pinned (K = 0.7)' },
  { value: 'fixed-fixed', label: 'Fixed-Fixed (K = 0.5)' },
  { value: 'fixed-free', label: 'Fixed-Free Cantilever (K = 2.0)' },
] as const;

export const CYLINDER_BORE_PRESETS: readonly number[] = [32, 50, 63, 80, 100] as const;

export interface ValveCalcInput {
  readonly fluidId: string;
  readonly valveStyleId: string;
  readonly flowRateLpm: number;
  readonly inletPressureBarAbs: number;
  readonly outletPressureBarAbs: number;
}

export interface CylinderCalcInput {
  readonly boreDiameterMM: number;
  readonly rodDiameterMM: number;
  readonly strokeMM: number;
  readonly operatingPressureBar: number;
  readonly flowRateLpm: number;
  readonly mountingStyle: CylinderMountingStyle;
}

/** Size an incompressible liquid control valve per ANSI/ISA-75.01 with cavitation diagnostics. */
export function runLiquidValveSizing(input: ValveCalcInput): LiquidValveSizingResult {
  const fluid = LIQUID_FLUID_PRESETS.find((f) => f.id === input.fluidId) ?? LIQUID_FLUID_PRESETS[0];
  const style = VALVE_STYLE_PRESETS.find((v) => v.id === input.valveStyleId) ?? VALVE_STYLE_PRESETS[0];
  const p1 = Math.max(0.5, input.inletPressureBarAbs);
  const p2 = Math.max(0.1, Math.min(p1 - 0.05, input.outletPressureBarAbs));
  return sizeControlValveLiquid({
    flowRateLpm: Math.max(0.5, input.flowRateLpm),
    inletPressureBarAbs: p1,
    outletPressureBarAbs: p2,
    specificGravity: fluid.specificGravity,
    vaporPressureBarAbs: fluid.vaporPressureBarAbs,
    pressureRecoveryFactorFl: style.pressureRecoveryFactorFl,
  });
}

/** Analyze a hydraulic cylinder for extend/retract forces, speeds, power & rod buckling safety. */
export function runHydraulicCylinderCalc(input: CylinderCalcInput): HydraulicCylinderResult {
  const bore = Math.max(12, input.boreDiameterMM);
  const rod = Math.max(6, Math.min(bore - 4, input.rodDiameterMM));
  return analyzeHydraulicCylinder({
    boreDiameterMM: bore,
    rodDiameterMM: rod,
    strokeMM: Math.max(10, input.strokeMM),
    operatingPressureBar: Math.max(1, input.operatingPressureBar),
    flowRateLpm: Math.max(0.5, input.flowRateLpm),
    mountingStyle: input.mountingStyle,
  });
}
