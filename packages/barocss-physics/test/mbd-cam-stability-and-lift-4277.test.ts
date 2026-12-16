import test from 'node:test';
import assert from 'node:assert/strict';
import { simulateCamFollowerMbd } from '../src/index.ts';

test('#4277: simulateCamFollowerMbd rejects negative lift and never silently returns NaN on stiff ultra-light followers', () => {
  // (A1) Ultra-light stiff follower (m=1e-6 kg) exceeds explicit RK4 stability budget -> must throw RangeError, never silent NaN
  assert.throws(
    () =>
      simulateCamFollowerMbd({
        baseRadiusMM: 25,
        rpm: 3000,
        followerMassKg: 1e-6,
        springStiffnessNPerM: 15000,
        springPreloadN: 40,
        segments: [
          { angleDeg: 90, toLiftMM: 10, law: 'cycloidal' },
          { angleDeg: 60 },
          { angleDeg: 90, toLiftMM: 0, law: 'cycloidal' },
          { angleDeg: 120 },
        ],
      }),
    RangeError,
  );

  // (A2) Moderately light stiff follower (m=1e-5 kg) auto-refines substeps into RK4 stability region and converges cleanly
  const rMid = simulateCamFollowerMbd({
    baseRadiusMM: 25,
    rpm: 3000,
    followerMassKg: 1e-5,
    springStiffnessNPerM: 15000,
    springPreloadN: 40,
    segments: [
      { angleDeg: 90, toLiftMM: 10, law: 'cycloidal' },
      { angleDeg: 60 },
      { angleDeg: 90, toLiftMM: 0, law: 'cycloidal' },
      { angleDeg: 120 },
    ],
  });
  assert.equal(rMid.samples.every((s) => Number.isFinite(s.followerLiftMM) && Number.isFinite(s.contactForceN)), true);
  assert.ok(rMid.maxContactForceN > 100, `expected realistic contact force > 100 N, got ${rMid.maxContactForceN}`);
  assert.ok(Math.abs(rMid.maxLiftMM - 10) < 0.1, `expected peak cam lift ~10 mm, got ${rMid.maxLiftMM}`);
  const maxFollowerLift = Math.max(...rMid.samples.map((s) => s.followerLiftMM));
  assert.ok(maxFollowerLift < 10.5, `expected bounded follower lift without contact blowout, got ${maxFollowerLift}`);

  // (B) Negative cam lift (penetrating below base circle) must be refused with RangeError
  assert.throws(
    () =>
      simulateCamFollowerMbd({
        baseRadiusMM: 25,
        rpm: 1200,
        followerMassKg: 0.15,
        springStiffnessNPerM: 15000,
        springPreloadN: 40,
        segments: [
          { angleDeg: 90, toLiftMM: -50, law: 'cycloidal' },
          { angleDeg: 90, toLiftMM: 0, law: 'cycloidal' },
          { angleDeg: 180 },
        ],
      }),
    RangeError,
  );

  assert.throws(
    () =>
      simulateCamFollowerMbd({
        baseRadiusMM: 25,
        rpm: 1200,
        followerMassKg: 0.15,
        springStiffnessNPerM: 15000,
        springPreloadN: 40,
        segments: [
          { angleDeg: 90, toLiftMM: -0.1, law: 'cycloidal' },
          { angleDeg: 90, toLiftMM: 0, law: 'cycloidal' },
          { angleDeg: 180 },
        ],
      }),
    RangeError,
  );
});
