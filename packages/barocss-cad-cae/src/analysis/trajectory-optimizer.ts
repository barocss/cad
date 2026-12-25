// Deterministic single-joint trajectory time-scaling optimizer (#4791).
// Pure TypeScript, zero runtime imports.

export type TrajectoryObjective = 'min_time' | 'min_energy' | 'min_peak_torque';

export type TrajectoryBindingConstraint = 'velocity' | 'acceleration' | 'torque' | 'none';

export interface JointMotionLimits {
  readonly maxVelocityRadS: number;
  readonly maxAccelRadS2: number;
  readonly maxTorqueNm: number;
}

export interface TrajectoryOptimizationInput {
  /** Total angular displacement magnitude in radians (must be finite and > 0). */
  readonly distanceRad: number;
  /** Baseline move duration in seconds (used as initial reference for improvement delta). */
  readonly baselineDurationSec: number;
  /** Equivalent joint inertia in kg*m^2 (>= 0). */
  readonly inertiaKgM2: number;
  /** Optional viscous damping coefficient in N*m*s/rad (>= 0). */
  readonly dampingNmsPerRad?: number;
  /** Optional worst-case static/gravity torque magnitude in N*m (>= 0). */
  readonly gravityTorqueNm?: number;
  /** Actuator velocity, acceleration, and torque limits. */
  readonly limits: JointMotionLimits;
  /** Optimization objective (default: 'min_time'). */
  readonly objective?: TrajectoryObjective;
  /** Fraction of move spent in acceleration phase for trapezoid profile (0 < frac <= 0.5, default: 1/3). */
  readonly accelFraction?: number;
  /** Maximum duration stretch ratio allowed for energy/peak-torque objectives (default: 2.0). */
  readonly maxDurationFactor?: number;
}

export interface TrajectoryProfileMetrics {
  readonly durationSec: number;
  readonly peakVelocityRadS: number;
  readonly peakAccelRadS2: number;
  readonly peakTorqueNm: number;
  readonly rmsTorqueNm: number;
  readonly energyProxy: number;
  readonly feasible: boolean;
  readonly bindingConstraint: TrajectoryBindingConstraint;
}

export interface TrajectoryOptimizationResult {
  readonly objective: TrajectoryObjective;
  readonly feasible: boolean;
  readonly baseline: TrajectoryProfileMetrics;
  readonly optimal: TrajectoryProfileMetrics;
  readonly timeImprovementPercent: number;
  readonly peakTorqueImprovementPercent: number;
  readonly energyImprovementPercent: number;
}

function assertPositiveFinite(value: number, name: string): void {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} must be a positive finite number`);
  }
}

function assertNonNegativeFinite(value: number, name: string): void {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative finite number`);
  }
}

export function evaluateTrapezoidProfile(
  input: TrajectoryOptimizationInput,
  durationSec: number,
): TrajectoryProfileMetrics {
  assertPositiveFinite(durationSec, 'durationSec');
  const dist = Math.abs(input.distanceRad);
  const damping = input.dampingNmsPerRad ?? 0;
  const gravity = Math.abs(input.gravityTorqueNm ?? 0);
  const frac = input.accelFraction ?? 1 / 3;

  const ta = durationSec * frac;
  const tc = durationSec - 2 * ta;
  // Trapezoid velocity peak: dist = v_peak * (ta + tc) = v_peak * duration * (1 - frac)
  const vPeak = dist / (durationSec * (1 - frac));
  const aPeak = vPeak / ta;

  const tauAccelPeak = Math.abs(input.inertiaKgM2 * aPeak + damping * vPeak) + gravity;
  const tauCruise = Math.abs(damping * vPeak) + gravity;
  const tauDecelPeak = Math.abs(input.inertiaKgM2 * aPeak - damping * vPeak) + gravity;
  const peakTorqueNm = Math.max(tauAccelPeak, tauCruise, tauDecelPeak);

  // Exact piecewise mean-square torque integral over linear accel / cruise / decel ramps (#5181):
  // int_0^1 (tau0 + dv * u)^2 du = tau0^2 + tau0 * dv + dv^2 / 3
  const dv = damping * vPeak;
  const tau0Accel = input.inertiaKgM2 * aPeak + gravity;
  const tau0Decel = -input.inertiaKgM2 * aPeak + gravity;
  const meanTauSqAccel = tau0Accel ** 2 + tau0Accel * dv + (dv ** 2) / 3;
  const meanTauSqCruise = tauCruise ** 2;
  const meanTauSqDecel = tau0Decel ** 2 + tau0Decel * dv + (dv ** 2) / 3;
  const energyProxy =
    ta * meanTauSqAccel + Math.max(0, tc) * meanTauSqCruise + ta * meanTauSqDecel;
  const rmsTorqueNm = Math.sqrt(energyProxy / durationSec);

  const velRatio = vPeak / input.limits.maxVelocityRadS;
  const accRatio = aPeak / input.limits.maxAccelRadS2;
  const trqRatio = peakTorqueNm / input.limits.maxTorqueNm;
  const maxRatio = Math.max(velRatio, accRatio, trqRatio);
  const eps = 1e-9;
  const feasible = maxRatio <= 1 + eps;

  let bindingConstraint: TrajectoryBindingConstraint = 'none';
  if (maxRatio >= 0.99) {
    if (trqRatio >= velRatio && trqRatio >= accRatio) {
      bindingConstraint = 'torque';
    } else if (accRatio >= velRatio) {
      bindingConstraint = 'acceleration';
    } else {
      bindingConstraint = 'velocity';
    }
  }

  return {
    durationSec,
    peakVelocityRadS: vPeak,
    peakAccelRadS2: aPeak,
    peakTorqueNm,
    rmsTorqueNm,
    energyProxy,
    feasible,
    bindingConstraint,
  };
}

function pctImprovement(baseline: number, candidate: number): number {
  if (baseline <= 0) return 0;
  return ((baseline - candidate) / baseline) * 100;
}

export function optimizeSingleJointTrajectory(
  input: TrajectoryOptimizationInput,
): TrajectoryOptimizationResult {
  assertPositiveFinite(input.distanceRad, 'distanceRad');
  assertPositiveFinite(input.baselineDurationSec, 'baselineDurationSec');
  assertNonNegativeFinite(input.inertiaKgM2, 'inertiaKgM2');
  assertNonNegativeFinite(input.dampingNmsPerRad ?? 0, 'dampingNmsPerRad');
  assertNonNegativeFinite(input.gravityTorqueNm ?? 0, 'gravityTorqueNm');
  assertPositiveFinite(input.limits.maxVelocityRadS, 'limits.maxVelocityRadS');
  assertPositiveFinite(input.limits.maxAccelRadS2, 'limits.maxAccelRadS2');
  assertPositiveFinite(input.limits.maxTorqueNm, 'limits.maxTorqueNm');

  const frac = input.accelFraction ?? 1 / 3;
  if (!Number.isFinite(frac) || frac <= 0 || frac > 0.5) {
    throw new RangeError('accelFraction must be in (0, 0.5]');
  }

  const maxDurationFactor = input.maxDurationFactor ?? 2.0;
  if (!Number.isFinite(maxDurationFactor) || maxDurationFactor < 1) {
    throw new RangeError('maxDurationFactor must be a finite number >= 1');
  }

  const objective = input.objective ?? 'min_time';
  const baseline = evaluateTrapezoidProfile(input, input.baselineDurationSec);

  // Analytical lower bound from kinematic limits
  const minVelDuration = input.distanceRad / (input.limits.maxVelocityRadS * (1 - frac));
  const minAccDuration = Math.sqrt(
    input.distanceRad / (input.limits.maxAccelRadS2 * frac * (1 - frac)),
  );
  let low = Math.max(minVelDuration, minAccDuration);
  let high = Math.max(low, input.baselineDurationSec * maxDurationFactor);

  // Ensure upper bound is feasible (otherwise static gravity torque exceeds limit)
  while (!evaluateTrapezoidProfile(input, high).feasible) {
    high *= 2;
    if (high > 1e6) {
      return {
        objective,
        feasible: false,
        baseline,
        optimal: baseline,
        timeImprovementPercent: 0,
        peakTorqueImprovementPercent: 0,
        energyImprovementPercent: 0,
      };
    }
  }

  // Bisection for minimum feasible duration
  for (let i = 0; i < 60; i++) {
    const mid = (low + high) * 0.5;
    if (evaluateTrapezoidProfile(input, mid).feasible) {
      high = mid;
    } else {
      low = mid;
    }
  }
  const minFeasibleDuration = high;

  let optimal: TrajectoryProfileMetrics;
  if (objective === 'min_time') {
    optimal = evaluateTrapezoidProfile(input, minFeasibleDuration);
  } else {
    const upperDuration =
      Math.max(minFeasibleDuration, input.baselineDurationSec) * maxDurationFactor;
    const samples = 64;
    let best = evaluateTrapezoidProfile(input, minFeasibleDuration);
    for (let i = 1; i <= samples; i++) {
      const t = minFeasibleDuration + ((upperDuration - minFeasibleDuration) * i) / samples;
      const candidate = evaluateTrapezoidProfile(input, t);
      if (!candidate.feasible) continue;
      const better =
        objective === 'min_energy'
          ? candidate.energyProxy < best.energyProxy
          : candidate.peakTorqueNm < best.peakTorqueNm;
      if (better) {
        best = candidate;
      }
    }
    optimal = best;
  }

  return {
    objective,
    feasible: optimal.feasible,
    baseline,
    optimal,
    timeImprovementPercent: pctImprovement(baseline.durationSec, optimal.durationSec),
    peakTorqueImprovementPercent: pctImprovement(baseline.peakTorqueNm, optimal.peakTorqueNm),
    energyImprovementPercent: pctImprovement(baseline.energyProxy, optimal.energyProxy),
  };
}
