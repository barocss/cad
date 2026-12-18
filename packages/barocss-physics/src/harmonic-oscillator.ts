export type DampingRegime =
  | 'undamped'
  | 'underdamped'
  | 'critically-damped'
  | 'overdamped';

export interface HarmonicOscillatorInput {
  /** Equivalent lumped mass m in kilograms (must be > 0). */
  massKg: number;
  /** Linear spring stiffness k in N/m (must be > 0). */
  stiffnessNPerM: number;
  /** Viscous damping coefficient c in N·s/m (must be >= 0, defaults to 0). */
  dampingNsPerM?: number;
}

export interface HarmonicOscillatorResult {
  /** Undamped natural circular frequency omega_n = sqrt(k / m) in rad/s. */
  naturalFrequencyRadPerS: number;
  /** Undamped natural frequency f_n = omega_n / (2 * pi) in Hz. */
  naturalFrequencyHz: number;
  /** Critical viscous damping coefficient c_c = 2 * sqrt(k * m) in N·s/m. */
  criticalDampingNsPerM: number;
  /** Dimensionless damping ratio zeta = c / c_c. */
  dampingRatio: number;
  /** Damped natural circular frequency omega_d in rad/s (0 when zeta >= 1). */
  dampedFrequencyRadPerS: number;
  /** Damping classification based on zeta. */
  regime: DampingRegime;
}

const CRITICAL_EPS = 1e-12;

function assertFinitePositive(name: string, value: number): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} must be a finite number > 0, received ${value}`);
  }
}

function assertFiniteNonNegative(name: string, value: number): void {
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError(`${name} must be a finite number >= 0, received ${value}`);
  }
}

/**
 * Computes the critical viscous damping coefficient c_c = 2 * sqrt(k * m) in N·s/m.
 */
export function computeCriticalDamping(massKg: number, stiffnessNPerM: number): number {
  assertFinitePositive('massKg', massKg);
  assertFinitePositive('stiffnessNPerM', stiffnessNPerM);
  return 2 * Math.sqrt(stiffnessNPerM * massKg);
}

/**
 * Computes closed-form natural frequency, critical damping, damping ratio,
 * damped natural frequency, and damping regime for a 1-DOF mass-spring-damper system.
 */
export function computeHarmonicOscillator(
  input: HarmonicOscillatorInput,
): HarmonicOscillatorResult {
  assertFinitePositive('massKg', input.massKg);
  assertFinitePositive('stiffnessNPerM', input.stiffnessNPerM);
  const dampingNsPerM = input.dampingNsPerM ?? 0;
  assertFiniteNonNegative('dampingNsPerM', dampingNsPerM);

  const naturalFrequencyRadPerS = Math.sqrt(input.stiffnessNPerM / input.massKg);
  const naturalFrequencyHz = naturalFrequencyRadPerS / (2 * Math.PI);
  const criticalDampingNsPerM = computeCriticalDamping(input.massKg, input.stiffnessNPerM);
  const dampingRatio = dampingNsPerM / criticalDampingNsPerM;

  let regime: DampingRegime;
  let dampedFrequencyRadPerS: number;

  if (dampingRatio === 0) {
    regime = 'undamped';
    dampedFrequencyRadPerS = naturalFrequencyRadPerS;
  } else if (Math.abs(dampingRatio - 1) <= CRITICAL_EPS) {
    regime = 'critically-damped';
    dampedFrequencyRadPerS = 0;
  } else if (dampingRatio < 1) {
    regime = 'underdamped';
    dampedFrequencyRadPerS = naturalFrequencyRadPerS * Math.sqrt(1 - dampingRatio ** 2);
  } else {
    regime = 'overdamped';
    dampedFrequencyRadPerS = 0;
  }

  return {
    naturalFrequencyRadPerS,
    naturalFrequencyHz,
    criticalDampingNsPerM,
    dampingRatio,
    dampedFrequencyRadPerS,
    regime,
  };
}
