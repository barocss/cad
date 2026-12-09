import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  planSCurveSegment1D,
  sampleSCurveState,
  planLookAheadFeedProfile,
} from '../dist/index.js';

describe('Wave 16 Item 3 (#2349) — CNC 7-Phase S-Curve & Look-Ahead Corner-Blending Planner', () => {
  it('plans exact 7-phase S-curves across all four kinematic regimes with C2 continuity and exact endpoint closure', () => {
    const cases = [
      // 1. Full cruise: reaches aMax=1000, vMax=200, long stroke 200 mm
      { distanceMM: 200, maxVelocityMMPerSec: 200, maxAccelMMPerSec2: 1000, maxJerkMMPerSec3: 10000, expectedRegime: 'full-cruise' },
      // 2. Trapezoidal accel no cruise: reaches aMax=1000 but stops short of vMax=200
      { distanceMM: 40, maxVelocityMMPerSec: 200, maxAccelMMPerSec2: 1000, maxJerkMMPerSec3: 10000, expectedRegime: 'trapezoidal-accel-no-cruise' },
      // 3. Jerk-limited short stroke: reaches neither aMax nor vMax (d < 2*a^3/j^2 = 20 mm)
      { distanceMM: 5, maxVelocityMMPerSec: 200, maxAccelMMPerSec2: 1000, maxJerkMMPerSec3: 10000, expectedRegime: 'jerk-limited-short-stroke' },
      // 4. Triangular accel cruise: vMax=50 < a^2/j=100, reaches vMax without hitting aMax
      { distanceMM: 100, maxVelocityMMPerSec: 50, maxAccelMMPerSec2: 1000, maxJerkMMPerSec3: 10000, expectedRegime: 'triangular-accel-cruise' },
    ];

    for (const c of cases) {
      const prof = planSCurveSegment1D(c);
      assert.equal(prof.regime, c.expectedRegime);
      assert.ok(prof.peakVelocityMMPerSec <= c.maxVelocityMMPerSec + 1e-9);
      assert.ok(prof.peakAccelMMPerSec2 <= c.maxAccelMMPerSec2 + 1e-9);

      // Exact midpoint symmetry: pos(T/2) === D/2, vel(T/2) === peakVel, acc(T/2) === 0
      const mid = sampleSCurveState(prof, 0.5 * prof.totalTimeSec);
      assert.ok(Math.abs(mid.positionMM - 0.5 * c.distanceMM) < 1e-7, `${c.expectedRegime} mid pos=${mid.positionMM}`);
      assert.ok(Math.abs(mid.velocityMMPerSec - prof.peakVelocityMMPerSec) < 1e-7);
      assert.ok(Math.abs(mid.accelMMPerSec2) < 1e-7);

      // Exact endpoint boundary conditions: pos(T) === D, vel(T) === 0, acc(T) === 0
      const end = sampleSCurveState(prof, prof.totalTimeSec - 1e-12);
      assert.ok(Math.abs(end.positionMM - c.distanceMM) < 1e-6);
      assert.ok(Math.abs(end.velocityMMPerSec) < 1e-6);
      assert.ok(Math.abs(end.accelMMPerSec2) < 1e-5);

      // Verify numerical integral of velocity matches D and bounds never violated
      const steps = 200;
      const dt = prof.totalTimeSec / steps;
      let prevV = 0;
      let integratedD = 0;
      for (let k = 1; k <= steps; k++) {
        const st = sampleSCurveState(prof, k * dt);
        assert.ok(st.velocityMMPerSec >= -1e-9 && st.velocityMMPerSec <= c.maxVelocityMMPerSec + 1e-6);
        assert.ok(Math.abs(st.accelMMPerSec2) <= c.maxAccelMMPerSec2 + 1e-6);
        integratedD += 0.5 * (prevV + st.velocityMMPerSec) * dt;
        prevV = st.velocityMMPerSec;
      }
      assert.ok(Math.abs(integratedD - c.distanceMM) / c.distanceMM < 1e-3);
    }
  });

  it('plans multi-segment CNC look-ahead junction velocities enforcing centripetal corner caps and forward/backward deceleration', () => {
    // 100mm square path with 90-degree corners under G64 tolerance = 0.05 mm vs tight exact-stop (tol = 0)
    const square = [
      [0, 0, 0],
      [100, 0, 0],
      [100, 100, 0],
      [0, 100, 0],
      [0, 0, 0],
    ];
    const g64 = planLookAheadFeedProfile(square, {
      commandedFeedMMPerSec: 150,
      maxAccelMMPerSec2: 2000,
      cornerBlendToleranceMM: 0.05,
    });
    const exactStop = planLookAheadFeedProfile(square, {
      commandedFeedMMPerSec: 150,
      maxAccelMMPerSec2: 2000,
      cornerBlendToleranceMM: 0,
    });

    assert.ok(Math.abs(g64.totalPathLengthMM - 400) < 1e-9);
    assert.equal(g64.junctions[0].plannedVelocityMMPerSec, 0);
    assert.equal(g64.junctions[4].plannedVelocityMMPerSec, 0);
    assert.ok(Math.abs(g64.junctions[1].deflectionAngleDeg - 90) < 1e-9);
    assert.ok(g64.junctions[1].plannedVelocityMMPerSec > 0);
    assert.equal(exactStop.junctions[1].plannedVelocityMMPerSec, 0);
    // G64 corner blending finishes strictly faster than exact-stop
    assert.ok(g64.totalCycleTimeSec < exactStop.totalCycleTimeSec);
    assert.ok(g64.feedEfficiencyPercent > exactStop.feedEfficiencyPercent);

    // Every segment obeys kinematic feasibility |v1^2 - v0^2| <= 2 * a_max * L
    for (const seg of g64.segments) {
      const dv2 = Math.abs(seg.exitVelocityMMPerSec ** 2 - seg.entryVelocityMMPerSec ** 2);
      assert.ok(dv2 <= 2 * 2000 * seg.lengthMM + 1e-6);
    }

    // Collinear dense micro-segments maintain full commanded feedrate (look-ahead does NOT stall!)
    const straightMicro = Array.from({ length: 21 }, (_, i) => [i * 2, 0, 0]);
    const microRes = planLookAheadFeedProfile(straightMicro, {
      commandedFeedMMPerSec: 100,
      maxAccelMMPerSec2: 2000,
      cornerBlendToleranceMM: 0.01,
    });
    assert.ok(Math.abs(microRes.junctions[10].plannedVelocityMMPerSec - 100) < 1e-9);
  });
});
