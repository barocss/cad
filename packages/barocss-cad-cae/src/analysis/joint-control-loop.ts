// Minimal declarative 1-DOF joint PID control loop simulator and step-response
// analyzer (#4793). Pure TypeScript with zero runtime imports.

export interface PidGains {
  readonly kp: number;
  readonly ki: number;
  readonly kd: number;
  /** Optional symmetric torque saturation limit in N*m. */
  readonly maxTorqueNm?: number;
}

export interface JointPlantParams {
  /** Equivalent joint inertia J in kg*m^2 (> 0). */
  readonly inertiaKgM2: number;
  /** Viscous damping coefficient b in N*m*s/rad (>= 0). */
  readonly dampingNmsPerRad: number;
  /** Optional static gravity/load disturbance torque in N*m. */
  readonly loadTorqueNm?: number;
}

export interface JointControlLoopInput {
  readonly targetPositionRad: number;
  readonly initialPositionRad?: number;
  readonly initialVelocityRadPerS?: number;
  readonly gains: PidGains;
  readonly plant: JointPlantParams;
  readonly dtSec: number;
  readonly durationSec: number;
  /** Fraction of target step used for settling-time band (default 0.02 = 2%). */
  readonly settlingBand?: number;
}

export interface JointControlSample {
  readonly tSec: number;
  readonly positionRad: number;
  readonly velocityRadPerS: number;
  readonly errorRad: number;
  readonly torqueNm: number;
}

export interface JointControlLoopReport {
  readonly finalPositionRad: number;
  readonly steadyStateErrorRad: number;
  readonly overshootFraction: number;
  readonly peakPositionRad: number;
  readonly peakTorqueNm: number;
  readonly settlingTimeSec: number | null;
  readonly saturatedSteps: number;
  readonly stable: boolean;
  readonly samples: readonly JointControlSample[];
}

function assertFinite(value: number, name: string): void {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new RangeError(`${name} must be finite (got ${String(value)})`);
  }
}

function assertPositiveFinite(value: number, name: string): void {
  assertFinite(value, name);
  if (!(value > 0)) {
    throw new RangeError(`${name} must be positive (got ${String(value)})`);
  }
}

/**
 * Simulates a single-joint PID feedback loop with semi-implicit Euler integration
 * and reports overshoot, settling time, steady-state error, peak torque, and stability.
 */
export function simulateJointControlLoop(
  input: JointControlLoopInput,
): JointControlLoopReport {
  assertFinite(input.targetPositionRad, 'targetPositionRad');
  const pos0 = input.initialPositionRad ?? 0;
  const vel0 = input.initialVelocityRadPerS ?? 0;
  assertFinite(pos0, 'initialPositionRad');
  assertFinite(vel0, 'initialVelocityRadPerS');

  const { kp, ki, kd, maxTorqueNm } = input.gains;
  assertFinite(kp, 'gains.kp');
  assertFinite(ki, 'gains.ki');
  assertFinite(kd, 'gains.kd');
  if (kp < 0 || ki < 0 || kd < 0) {
    throw new RangeError('PID gains (kp, ki, kd) must be non-negative');
  }
  if (maxTorqueNm !== undefined) {
    assertPositiveFinite(maxTorqueNm, 'gains.maxTorqueNm');
  }

  const { inertiaKgM2: J, dampingNmsPerRad: b } = input.plant;
  const loadTorque = input.plant.loadTorqueNm ?? 0;
  assertPositiveFinite(J, 'plant.inertiaKgM2');
  assertFinite(b, 'plant.dampingNmsPerRad');
  assertFinite(loadTorque, 'plant.loadTorqueNm');
  if (b < 0) {
    throw new RangeError('plant.dampingNmsPerRad must be non-negative');
  }

  assertPositiveFinite(input.dtSec, 'dtSec');
  assertPositiveFinite(input.durationSec, 'durationSec');
  const stepCount = Math.floor(input.durationSec / input.dtSec);
  if (stepCount < 1 || stepCount > 200_000) {
    throw new RangeError(`step count (${stepCount}) must be between 1 and 200000`);
  }

  const band = input.settlingBand ?? 0.02;
  assertPositiveFinite(band, 'settlingBand');

  const stepMagnitude = input.targetPositionRad - pos0;
  const stepSign = stepMagnitude === 0 ? 1 : Math.sign(stepMagnitude);
  const absStep = Math.max(Math.abs(stepMagnitude), 1e-9);
  const settleTolerance = band * absStep;

  let pos = pos0;
  let vel = vel0;
  let integral = 0;
  let prevError = input.targetPositionRad - pos;
  let peakPos = pos;
  let maxOvershoot = 0;
  let peakTorque = 0;
  let saturatedSteps = 0;
  let stable = true;

  const samples: JointControlSample[] = [];
  for (let i = 0; i <= stepCount; i += 1) {
    const tSec = i * input.dtSec;
    const error = input.targetPositionRad - pos;
    const derivative = i === 0 ? 0 : (error - prevError) / input.dtSec;

    let rawTorque = kp * error + ki * integral + kd * derivative;
    let torque = rawTorque;
    if (maxTorqueNm !== undefined) {
      if (rawTorque > maxTorqueNm) {
        torque = maxTorqueNm;
        saturatedSteps += 1;
      } else if (rawTorque < -maxTorqueNm) {
        torque = -maxTorqueNm;
        saturatedSteps += 1;
      }
    }

    if (!Number.isFinite(pos) || !Number.isFinite(vel) || !Number.isFinite(torque)) {
      stable = false;
      break;
    }

    samples.push({
      tSec,
      positionRad: pos,
      velocityRadPerS: vel,
      errorRad: error,
      torqueNm: torque,
    });

    if (Math.abs(torque) > peakTorque) peakTorque = Math.abs(torque);
    if ((pos - pos0) * stepSign > (peakPos - pos0) * stepSign) {
      peakPos = pos;
    }
    const overshoot = (pos - input.targetPositionRad) * stepSign;
    if (overshoot > maxOvershoot) {
      maxOvershoot = overshoot;
    }

    // Simple anti-windup: accumulate integral only when not saturated pushing further out.
    const pushingBeyondLimit =
      maxTorqueNm !== undefined &&
      ((rawTorque > maxTorqueNm && error > 0) || (rawTorque < -maxTorqueNm && error < 0));
    if (!pushingBeyondLimit) {
      integral += error * input.dtSec;
    }

    prevError = error;

    if (i < stepCount) {
      const accel = (torque - b * vel - loadTorque) / J;
      vel += accel * input.dtSec;
      pos += vel * input.dtSec;
      if (Math.abs(pos) > 1e6 || Math.abs(vel) > 1e6) {
        stable = false;
        break;
      }
    }
  }

  let settlingTimeSec: number | null = null;
  if (stable && samples.length > 0) {
    const last = samples[samples.length - 1];
    if (Math.abs(last.errorRad) <= settleTolerance) {
      let lastOutsideIndex = -1;
      for (let i = 0; i < samples.length; i += 1) {
        if (Math.abs(samples[i].errorRad) > settleTolerance) {
          lastOutsideIndex = i;
        }
      }
      settlingTimeSec =
        lastOutsideIndex + 1 < samples.length ? samples[lastOutsideIndex + 1].tSec : last.tSec;
    }
  }

  const finalSample = samples[samples.length - 1];
  const finalPositionRad = finalSample ? finalSample.positionRad : pos0;
  const steadyStateErrorRad = input.targetPositionRad - finalPositionRad;
  const overshootFraction = maxOvershoot / absStep;

  if (stable && Math.abs(steadyStateErrorRad) > 0.25 * absStep && overshootFraction > 1.0) {
    stable = false;
  }

  return {
    finalPositionRad,
    steadyStateErrorRad,
    overshootFraction,
    peakPositionRad: peakPos,
    peakTorqueNm: peakTorque,
    settlingTimeSec,
    saturatedSteps,
    stable,
    samples,
  };
}
