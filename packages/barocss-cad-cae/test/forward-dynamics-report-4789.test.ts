import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  evaluateForwardDynamicsVerification,
  type ForwardDynamicsVerificationInput,
} from '../src/analysis/forward-dynamics-report.ts';

describe('evaluateForwardDynamicsVerification (#4789)', () => {
  it('passes deterministically when contact forces and joint torques stay within limits', () => {
    const input: ForwardDynamicsVerificationInput = {
      samplesDurationSec: 1.0,
      contactSamples: [
        { timeSec: 0.4, bodyA: 'gripper', bodyB: 'part', normalForceN: 42 },
        { timeSec: 0.1, bodyA: 'base', bodyB: 'floor', normalForceN: 18 },
      ],
      jointTorqueSamples: [
        { timeSec: 0.2, jointId: 'j2', torqueNm: -6 },
        { timeSec: 0.5, jointId: 'j2', torqueNm: 8 },
        { timeSec: 0.1, jointId: 'j1', torqueNm: 3 },
      ],
      limits: {
        maxContactForceN: 50,
        jointTorqueLimitNm: { j1: 10, j2: 12 },
      },
    };

    const r1 = evaluateForwardDynamicsVerification(input);
    const r2 = evaluateForwardDynamicsVerification(input);
    assert.deepEqual(r1, r2);
    assert.equal(r1.passed, true);
    assert.equal(r1.violationCount, 0);
    assert.equal(r1.peakContactForceN, 42);
    assert.deepEqual(
      r1.contactEvents.map((e) => e.timeSec),
      [0.1, 0.4],
    );
    assert.deepEqual(
      r1.jointReports.map((j) => j.jointId),
      ['j1', 'j2'],
    );
    assert.equal(r1.jointReports[1].peakTorqueNm, 8);
    assert.equal(r1.jointReports[1].rmsTorqueNm, Math.sqrt((36 + 64) / 2));
  });

  it('flags contact force and joint torque exceedances with timestamps', () => {
    const report = evaluateForwardDynamicsVerification({
      samplesDurationSec: 2.0,
      contactSamples: [
        { timeSec: 0.6, bodyA: 'arm', bodyB: 'fixture', normalForceN: 120 },
      ],
      jointTorqueSamples: [
        { timeSec: 0.3, jointId: 'shoulder', torqueNm: 15 },
        { timeSec: 0.6, jointId: 'shoulder', torqueNm: -28 },
        { timeSec: 0.9, jointId: 'shoulder', torqueNm: 24 },
      ],
      limits: {
        maxContactForceN: 100,
        jointTorqueLimitNm: { shoulder: 20 },
      },
    });

    assert.equal(report.passed, false);
    assert.equal(report.contactExceededCount, 1);
    assert.equal(report.violationCount, 2);
    assert.deepEqual(report.jointReports[0].exceededAtSec, [0.6, 0.9]);
    assert.equal(report.jointReports[0].utilization, 1.4);
  });

  it('rejects NaN, Infinity, and negative physical inputs with RangeError', () => {
    assert.throws(
      () =>
        evaluateForwardDynamicsVerification({
          samplesDurationSec: 1.0,
          contactSamples: [{ timeSec: 0.1, bodyA: 'a', bodyB: 'b', normalForceN: Number.NaN }],
          jointTorqueSamples: [],
          limits: { maxContactForceN: 50, jointTorqueLimitNm: {} },
        }),
      /must be a finite number/,
    );

    assert.throws(
      () =>
        evaluateForwardDynamicsVerification({
          samplesDurationSec: 1.0,
          contactSamples: [],
          jointTorqueSamples: [{ timeSec: 0.1, jointId: 'j1', torqueNm: Number.POSITIVE_INFINITY }],
          limits: { maxContactForceN: 50, jointTorqueLimitNm: { j1: 10 } },
        }),
      /must be a finite number/,
    );

    assert.throws(
      () =>
        evaluateForwardDynamicsVerification({
          samplesDurationSec: 1.0,
          contactSamples: [{ timeSec: 0.1, bodyA: 'a', bodyB: 'b', normalForceN: -5 }],
          jointTorqueSamples: [],
          limits: { maxContactForceN: 50, jointTorqueLimitNm: {} },
        }),
      /must be non-negative/,
    );
  });
});
