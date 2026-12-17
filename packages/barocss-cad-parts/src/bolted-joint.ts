export interface BoltedJointInput {
  /** Nominal major thread diameter in millimetres (must be > 0). */
  nominalDiameterMm: number;
  /** Thread pitch in millimetres (must be > 0 and smaller than d / 0.9382). */
  pitchMm: number;
  /** Fastener proof strength in MPa (N/mm^2, must be > 0). */
  proofStrengthMPa: number;
  /** Target fraction of proof load (default 0.75 for reusable joints, in (0, 1]). */
  utilization?: number;
  /** Dimensionless torque/nut factor K (default 0.20 for dry steel, must be > 0). */
  nutFactorK?: number;
}

export interface BoltedJointSpec {
  /** ISO 898-1 tensile stress area in mm^2. */
  tensileStressAreaMm2: number;
  /** Target clamp preload force in Newtons. */
  preloadN: number;
  /** Estimated tightening torque in N*m. */
  tighteningTorqueNm: number;
  /** Axial tensile stress at preload in MPa. */
  axialStressMPa: number;
  /** Ratio of proof strength to preload axial stress. */
  safetyFactorToProof: number;
}

const ISO_STRESS_AREA_PITCH_FACTOR = 0.9382;
const DEFAULT_UTILIZATION = 0.75;
const DEFAULT_NUT_FACTOR = 0.20;

function assertFinitePositive(name: string, value: number): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} must be a finite number greater than 0, received ${value}`);
  }
}

/**
 * Computes the ISO 898-1 metric tensile stress area:
 *   A_s = (pi / 4) * (d - 0.9382 * p)^2
 */
export function computeTensileStressArea(nominalDiameterMm: number, pitchMm: number): number {
  assertFinitePositive('nominalDiameterMm', nominalDiameterMm);
  assertFinitePositive('pitchMm', pitchMm);
  const effectiveDiameter = nominalDiameterMm - ISO_STRESS_AREA_PITCH_FACTOR * pitchMm;
  if (effectiveDiameter <= 0) {
    throw new RangeError(
      `effective stress diameter must be positive (d=${nominalDiameterMm}, p=${pitchMm})`,
    );
  }
  return (Math.PI / 4) * effectiveDiameter * effectiveDiameter;
}

/**
 * Computes target bolt preload from tensile stress area, proof strength, and utilization:
 *   F_i = utilization * A_s * S_p
 */
export function computeProofPreload(input: {
  tensileStressAreaMm2: number;
  proofStrengthMPa: number;
  utilization?: number;
}): number {
  assertFinitePositive('tensileStressAreaMm2', input.tensileStressAreaMm2);
  assertFinitePositive('proofStrengthMPa', input.proofStrengthMPa);
  const utilization = input.utilization ?? DEFAULT_UTILIZATION;
  if (!Number.isFinite(utilization) || utilization <= 0 || utilization > 1) {
    throw new RangeError(`utilization must be a finite number in (0, 1], received ${utilization}`);
  }
  return utilization * input.tensileStressAreaMm2 * input.proofStrengthMPa;
}

/**
 * Estimates tightening torque in N*m using the torque-coefficient relation:
 *   T = K * F_i * d / 1000
 */
export function computeTighteningTorque(input: {
  preloadN: number;
  nominalDiameterMm: number;
  nutFactorK?: number;
}): number {
  assertFinitePositive('preloadN', input.preloadN);
  assertFinitePositive('nominalDiameterMm', input.nominalDiameterMm);
  const nutFactorK = input.nutFactorK ?? DEFAULT_NUT_FACTOR;
  assertFinitePositive('nutFactorK', nutFactorK);
  return (nutFactorK * input.preloadN * input.nominalDiameterMm) / 1000;
}

/**
 * Computes tensile stress area, preload, tightening torque, axial stress, and proof safety factor.
 */
export function computeBoltedJointSpec(input: BoltedJointInput): BoltedJointSpec {
  const tensileStressAreaMm2 = computeTensileStressArea(input.nominalDiameterMm, input.pitchMm);
  const preloadN = computeProofPreload({
    tensileStressAreaMm2,
    proofStrengthMPa: input.proofStrengthMPa,
    utilization: input.utilization,
  });
  const tighteningTorqueNm = computeTighteningTorque({
    preloadN,
    nominalDiameterMm: input.nominalDiameterMm,
    nutFactorK: input.nutFactorK,
  });
  const axialStressMPa = preloadN / tensileStressAreaMm2;
  return {
    tensileStressAreaMm2,
    preloadN,
    tighteningTorqueNm,
    axialStressMPa,
    safetyFactorToProof: input.proofStrengthMPa / axialStressMPa,
  };
}
