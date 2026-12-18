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
});
