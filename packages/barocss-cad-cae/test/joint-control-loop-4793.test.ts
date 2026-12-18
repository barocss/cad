import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { simulateJointControlLoop } from '../src/analysis/joint-control-loop.ts';

describe('simulateJointControlLoop (#4793)', () => {
  it('converges to target with bounded overshoot and finite settling time for well-damped PID gains', () => {
    const report = simulateJointControlLoop({
      targetPositionRad: 1.0,
      gains: { kp: 18, ki: 2, kd: 6, maxTorqueNm: 25 },
      plant: { inertiaKgM2: 0.5, dampingNmsPerRad: 0.8 },
      dtSec: 0.005,
      durationSec: 12.0,
    });

    assert.equal(report.stable, true);
    assert.ok(Math.abs(report.steadyStateErrorRad) < 0.02);
    assert.ok(report.overshootFraction < 0.25);
    assert.ok(report.settlingTimeSec !== null && report.settlingTimeSec > 0 && report.settlingTimeSec < 12.0);
    assert.ok(report.peakTorqueNm <= 25 + 1e-12);
  });

  it('reduces overshoot when derivative gain kd is increased and rejects invalid inputs', () => {
    const lowD = simulateJointControlLoop({
      targetPositionRad: 1.0,
      gains: { kp: 20, ki: 0, kd: 0.5 },
      plant: { inertiaKgM2: 0.5, dampingNmsPerRad: 0.2 },
      dtSec: 0.005,
      durationSec: 4.0,
    });
    const highD = simulateJointControlLoop({
      targetPositionRad: 1.0,
      gains: { kp: 20, ki: 0, kd: 6.0 },
      plant: { inertiaKgM2: 0.5, dampingNmsPerRad: 0.2 },
      dtSec: 0.005,
      durationSec: 4.0,
    });
    assert.ok(highD.overshootFraction < lowD.overshootFraction);

    assert.throws(
      () =>
        simulateJointControlLoop({
          targetPositionRad: Number.NaN,
          gains: { kp: 1, ki: 0, kd: 0 },
          plant: { inertiaKgM2: 1, dampingNmsPerRad: 0.1 },
          dtSec: 0.01,
          durationSec: 1.0,
        }),
      /must be finite/,
    );
  });
});
