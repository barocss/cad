// Wave 18 Item 2 (#2362): ASME B31.3 Thermal Pipe Expansion Loop, Guided-Cantilever
// Flexibility Sizing, Anchor Thrust, & Elbow Stress Intensification Factor (SIF) Analyzer.
//
// Benchmarks ASME B31.3 Process Piping & Kellogg Guided Cantilever flexibility methods.

import { assertAllFiniteFields, assertOwnKey } from '../internal/validation.js';

export type PipeAlloyId = 'a106-grb-carbon-steel' | 'ss304-stainless' | 'ss316l-stainless' | 'copper-type-l' | 'p11-chrome-moly';

export interface PipeAlloyMaterial {
  readonly id: PipeAlloyId;
  readonly name: string;
  /** Cold elastic modulus Ec in MPa. */
  readonly elasticModulusMPa: number;
  /** Mean coefficient of linear thermal expansion alpha in 1/K (e.g. 12e-6). */
  readonly thermalExpansionPerK: number;
  /** ASME B31.3 basic allowable stress at ambient installation temp Sc in MPa. */
  readonly allowableColdStressMPa: number;
  /** ASME B31.3 basic allowable stress at elevated operating temp Sh in MPa. */
  readonly allowableHotStressMPa: number;
}

export const PIPE_ALLOY_MATERIALS: Readonly<Record<PipeAlloyId, PipeAlloyMaterial>> = {
  'a106-grb-carbon-steel': {
    id: 'a106-grb-carbon-steel',
    name: 'ASTM A106 Grade B Carbon Steel',
    elasticModulusMPa: 203400,
    thermalExpansionPerK: 12.1e-6,
    allowableColdStressMPa: 138,
    allowableHotStressMPa: 138,
  },
  'ss304-stainless': {
    id: 'ss304-stainless',
    name: 'ASTM A312 TP304 Austenitic Stainless Steel',
    elasticModulusMPa: 195100,
    thermalExpansionPerK: 17.3e-6,
    allowableColdStressMPa: 138,
    allowableHotStressMPa: 121,
  },
  'ss316l-stainless': {
    id: 'ss316l-stainless',
    name: 'ASTM A312 TP316L Stainless Steel',
    elasticModulusMPa: 195100,
    thermalExpansionPerK: 16.6e-6,
    allowableColdStressMPa: 115,
    allowableHotStressMPa: 103,
  },
  'copper-type-l': {
    id: 'copper-type-l',
    name: 'ASTM B88 Type L Copper Tubing',
    elasticModulusMPa: 117000,
    thermalExpansionPerK: 17.0e-6,
    allowableColdStressMPa: 41.4,
    allowableHotStressMPa: 38.0,
  },
  'p11-chrome-moly': {
    id: 'p11-chrome-moly',
    name: 'ASTM A335 P11 (1.25Cr-0.5Mo Alloy Steel)',
    elasticModulusMPa: 204800,
    thermalExpansionPerK: 12.6e-6,
    allowableColdStressMPa: 138,
    allowableHotStressMPa: 131,
  },
};

export interface ThermalPipeExpansionSpec {
  readonly material: PipeAlloyId | PipeAlloyMaterial;
  /** Pipe outside diameter Do in mm. */
  readonly pipeOuterDiameterMM: number;
  /** Pipe wall thickness t in mm (< Do / 2). */
  readonly wallThicknessMM: number;
  /** Straight heated pipe run length between anchors/guides in meters. */
  readonly straightRunLengthM: number;
  /** Ambient installation temperature in Celsius (default: 20 C). */
  readonly installTempC?: number;
  /** Peak operating fluid temperature in Celsius. */
  readonly operatingTempC: number;
  /** Elbow centerline bend radius R1 in mm (default: 1.5 * Do long-radius elbow). */
  readonly elbowBendRadiusMM?: number;
  /** Expected full thermal cycle count N over plant life (default: 7000 -> f = 1.0). */
  readonly thermalCycleCount?: number;
  /** Flexibility geometry: 'l-bend' (1 absorbing leg) or 'u-loop' (2 symmetric absorbing legs). */
  readonly loopGeometry?: 'l-bend' | 'u-loop';
  /** Optional actual absorbing leg length L_leg in meters to verify code stress compliance. */
  readonly providedLegLengthM?: number;
}

export interface ThermalPipeExpansionResult {
  readonly materialName: string;
  readonly temperatureDeltaC: number;
  /** Free unrestrained axial thermal expansion deltaL in mm. */
  readonly freeThermalExpansionMM: number;
  /** Fully restrained rigid-anchor axial thrust force E * A * alpha * dT in Newtons. */
  readonly rigidAnchorThrustN: number;
  /** ASME B31.3 fatigue stress-range reduction factor f and allowable stress range SA (MPa). */
  readonly stressRangeFactorF: number;
  readonly allowableStressRangeSaMPa: number;
  /** ASME B31.3 elbow flexibility characteristic h, flexibility factor k, and in-plane SIF i_i. */
  readonly elbowCharacteristicH: number;
  readonly elbowFlexibilityFactorK: number;
  readonly elbowInPlaneSifI: number;
  /** Required minimum guided-cantilever absorbing leg length in meters (per leg for U-loop). */
  readonly minRequiredLegLengthM: number;
  /** Evaluated intensified expansion bending stress SE (MPa) at provided (or min required) leg length. */
  readonly intensifiedBendingStressMPa: number;
  /** Elastic reaction force at anchors with expansion bend/loop in Newtons. */
  readonly flexibleAnchorForceN: number;
  readonly stressSafetyFactor: number;
  readonly passesAsmeB313Code: boolean;
}

/**
 * Evaluates thermal pipe expansion growth, rigid anchor thrust, ASME B31.3 elbow SIF &
 * allowable displacement stress range SA, and guided-cantilever L-bend / U-loop sizing.
 */
export function analyzeThermalPipeExpansion(
  spec: ThermalPipeExpansionSpec,
): ThermalPipeExpansionResult {
  assertAllFiniteFields(spec, 'analyzeThermalPipeExpansion');
  const mat =
    typeof spec.material === 'string'
      ? assertOwnKey(PIPE_ALLOY_MATERIALS, spec.material, 'material')
      : spec.material;
  const Do = spec.pipeOuterDiameterMM;
  const t = spec.wallThicknessMM;
  const LrunM = spec.straightRunLengthM;
  const tInst = spec.installTempC ?? 20;
  const tOp = spec.operatingTempC;
  const R1 = spec.elbowBendRadiusMM ?? 1.5 * Do;
  const cycles = spec.thermalCycleCount ?? 7000;
  const geom = spec.loopGeometry ?? 'l-bend';

  if (!(Do > 0) || !(t > 0 && t < 0.5 * Do) || !(LrunM > 0) || !(R1 > 0.5 * Do) || !(cycles > 0)) {
    throw new Error('ThermalPipeExpansionSpec requires valid pipe OD, wall thickness (< Do/2), run length, bend radius, and cycle count.');
  }

  const Di = Do - 2 * t;
  const rMean = 0.5 * (Do - t);
  const Ametal = 0.25 * Math.PI * (Do * Do - Di * Di);
  const I = (Math.PI / 64) * (Math.pow(Do, 4) - Math.pow(Di, 4));

  const deltaT = Math.abs(tOp - tInst);
  const freeExpansionMM = mat.thermalExpansionPerK * (LrunM * 1000) * deltaT;
  const rigidAnchorThrustN = mat.elasticModulusMPa * Ametal * mat.thermalExpansionPerK * deltaT;

  // ASME B31.3 Table 302.3.5 stress-range reduction factor f = min(1.0, max(0.15, 6.0 * N^-0.2))
  const f = cycles <= 7000 ? 1.0 : Math.min(1.0, Math.max(0.15, 6.0 * Math.pow(cycles, -0.2)));
  const SA = f * (1.25 * mat.allowableColdStressMPa + 0.25 * mat.allowableHotStressMPa);

  // ASME B31.3 Appendix D smooth welding elbow flexibility characteristic h, k, and in-plane SIF i_i
  const h = (t * R1) / (rMean * rMean);
  const k = Math.max(1.0, 1.65 / h);
  const sifI = Math.max(1.0, 0.9 / Math.pow(h, 2 / 3));

  // Guided cantilever: L-bend absorbs full deltaL in 1 leg; U-loop splits deltaL/2 across 2 symmetric side legs
  const deltaPerLegMM = geom === 'u-loop' ? 0.5 * freeExpansionMM : freeExpansionMM;
  const minLegMM = deltaPerLegMM > 1e-12
    ? Math.sqrt((3 * sifI * mat.elasticModulusMPa * Do * deltaPerLegMM) / SA)
    : 0;
  const minRequiredLegLengthM = minLegMM / 1000;

  const evalLegMM = spec.providedLegLengthM !== undefined
    ? spec.providedLegLengthM * 1000
    : Math.max(1e-6, minLegMM);
  if (!(evalLegMM > 0)) throw new Error('providedLegLengthM must be positive.');

  const intensifiedBendingStressMPa = deltaPerLegMM > 1e-12
    ? (3 * sifI * mat.elasticModulusMPa * Do * deltaPerLegMM) / (evalLegMM * evalLegMM)
    : 0;
  const flexibleAnchorForceN = deltaPerLegMM > 1e-12
    ? (12 * mat.elasticModulusMPa * I * deltaPerLegMM) / Math.pow(evalLegMM, 3)
    : 0;
  const stressSafetyFactor = intensifiedBendingStressMPa > 1e-12
    ? SA / intensifiedBendingStressMPa
    : Infinity;

  return {
    materialName: mat.name,
    temperatureDeltaC: deltaT,
    freeThermalExpansionMM: freeExpansionMM,
    rigidAnchorThrustN,
    stressRangeFactorF: f,
    allowableStressRangeSaMPa: SA,
    elbowCharacteristicH: h,
    elbowFlexibilityFactorK: k,
    elbowInPlaneSifI: sifI,
    minRequiredLegLengthM,
    intensifiedBendingStressMPa,
    flexibleAnchorForceN,
    stressSafetyFactor,
    passesAsmeB313Code: intensifiedBendingStressMPa <= SA + 1e-6,
  };
}
