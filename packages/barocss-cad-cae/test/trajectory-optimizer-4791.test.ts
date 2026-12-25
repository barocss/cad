import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  evaluateTrapezoidProfile,
  optimizeSingleJointTrajectory,
} from '../src/analysis/trajectory-optimizer.ts';

describe('trajectory-optimizer (#4791)', () => {
  it('reduces move duration under min_time while respecting velocity, accel, and torque limits', () => {
    const result = optimizeSingleJointTrajectory({
      distanceRad: Math.PI / 2,
      baselineDurationSec: 2.0,
      inertiaKgM2: 0.4,
      dampingNmsPerRad: 0.1,
      gravityTorqueNm: 1.5,
      limits: {
        maxVelocityRadS: 4.0,
        maxAccelRadS2: 10.0,
        maxTorqueNm: 5.5,
      },
      objective: 'min_time',
    });

    assert.equal(result.feasible, true);
    assert.ok(result.optimal.durationSec < result.baseline.durationSec);
    assert.ok(result.timeImprovementPercent > 0);
    assert.ok(result.optimal.peakVelocityRadS <= 4.0 + 1e-6);
    assert.ok(result.optimal.peakAccelRadS2 <= 10.0 + 1e-6);
    assert.ok(result.optimal.peakTorqueNm <= 5.5 + 1e-6);
    assert.ok(['velocity', 'acceleration', 'torque'].includes(result.optimal.bindingConstraint));
  });

  it('reduces peak torque under min_peak_torque within maxDurationFactor', () => {
    const result = optimizeSingleJointTrajectory({
      distanceRad: Math.PI,
      baselineDurationSec: 1.2,
      inertiaKgM2: 0.5,
      gravityTorqueNm: 1.0,
      limits: {
        maxVelocityRadS: 6.0,
        maxAccelRadS2: 20.0,
        maxTorqueNm: 20.0,
      },
      objective: 'min_peak_torque',
      maxDurationFactor: 2.0,
    });

    assert.equal(result.feasible, true);
    assert.ok(result.optimal.peakTorqueNm < result.baseline.peakTorqueNm);
    assert.ok(result.peakTorqueImprovementPercent > 0);
    assert.ok(result.optimal.durationSec <= 2.4 + 1e-9);
  });

  it('reports infeasible when gravity torque exceeds maxTorqueNm and validates inputs', () => {
    const infeasible = optimizeSingleJointTrajectory({
      distanceRad: 1.0,
      baselineDurationSec: 1.0,
      inertiaKgM2: 0.2,
      gravityTorqueNm: 10.0,
      limits: {
        maxVelocityRadS: 5.0,
        maxAccelRadS2: 10.0,
        maxTorqueNm: 5.0,
      },
    });
    assert.equal(infeasible.feasible, false);

    assert.throws(
      () =>
        evaluateTrapezoidProfile(
          {
            distanceRad: 1.0,
            baselineDurationSec: 1.0,
            inertiaKgM2: 0.1,
            limits: { maxVelocityRadS: 2, maxAccelRadS2: 5, maxTorqueNm: 5 },
          },
          0,
        ),
      RangeError,
    );
  });

  it('#5181 stretches duration beyond minFeasibleDuration when baselineDurationSec is optimistic and computes exact linear-ramp energyProxy', () => {
    const baseArgs = {
      distanceRad: Math.PI,
      baselineDurationSec: 0.1,
      inertiaKgM2: 2.5,
      dampingNmsPerRad: 0.4,
      gravityTorqueNm: 5.0,
      limits: { maxVelocityRadS: 2, maxAccelRadS2: 4, maxTorqueNm: 20 },
      maxDurationFactor: 2.0,
    } as const;

    const minTime = optimizeSingleJointTrajectory({ ...baseArgs, objective: 'min_time' });
    const minPeak = optimizeSingleJointTrajectory({ ...baseArgs, objective: 'min_peak_torque' });
    const minEnergy = optimizeSingleJointTrajectory({ ...baseArgs, objective: 'min_energy' });

    assert.equal(minPeak.feasible, true);
    assert.ok(
      minPeak.optimal.durationSec > minTime.optimal.durationSec * 1.5,
      `expected stretched duration > ${minTime.optimal.durationSec * 1.5}, got ${minPeak.optimal.durationSec}`,
    );
    assert.ok(
      minPeak.optimal.durationSec <= minTime.optimal.durationSec * 2.0 + 1e-6,
      `duration must not exceed minFeasible * maxDurationFactor`,
    );
    assert.ok(minPeak.optimal.peakTorqueNm < minTime.optimal.peakTorqueNm);
    assert.ok(minEnergy.optimal.energyProxy <= minTime.optimal.energyProxy);

    // Exact linear-ramp quadrature verification of energyProxy = int_0^T (I*a + b*v + g)^2 dt
    const T = 3.0;
    const prof = evaluateTrapezoidProfile(baseArgs, T);
    const frac = 1 / 3;
    const ta = T * frac;
    const tc = T - 2 * ta;
    const vPeak = Math.PI / (T * (1 - frac));
    const aPeak = vPeak / ta;
    const N = 30_000;
    const dt = T / N;
    let quadEnergy = 0;
    for (let i = 0; i < N; i++) {
      const t = (i + 0.5) * dt;
      let a = 0;
      let v = vPeak;
      if (t < ta) {
        a = aPeak;
        v = aPeak * t;
      } else if (t > ta + tc) {
        a = -aPeak;
        v = aPeak * (T - t);
      }
      const tau = baseArgs.inertiaKgM2 * a + baseArgs.dampingNmsPerRad * v + baseArgs.gravityTorqueNm;
      quadEnergy += tau * tau * dt;
    }
    assert.ok(
      Math.abs(prof.energyProxy - quadEnergy) / quadEnergy < 1e-5,
      `energyProxy=${prof.energyProxy} vs quadrature=${quadEnergy}`,
    );
  });
});
