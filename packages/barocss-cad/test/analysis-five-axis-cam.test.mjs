import test from 'node:test';
import assert from 'node:assert/strict';
import {
  solveFiveAxisKinematics,
  computeLeadLagTiltAxis,
  smoothToolAxesC2,
  postProcessFiveAxisRtcp,
  runImpeller12Blade5AxisBenchmark,
  generateFiveAxisSwarfToolpath,
} from '../dist/index.js';

test('#1582 5-Axis kinematics IK (Trunnion A/C & Head-Head B/C) unwraps C-axis & guards pole singularity', () => {
  // Continuous C-axis unwrapping across -180/+180 seam
  const k1 = solveFiveAxisKinematics([-0.05, 0.5, 0.86], 'trunnion-ac');
  const k2 = solveFiveAxisKinematics([0.05, 0.5, 0.86], 'trunnion-ac', k1);
  assert.ok(Math.abs(k2.cDeg - k1.cDeg) < 20, `expected smooth C transition without 360 jump, got ${k1.cDeg} -> ${k2.cDeg}`);

  // Pole singularity guard near A = 0 deg retains previous C angle
  const pole = solveFiveAxisKinematics([0.002, 0.002, 0.99999], 'trunnion-ac', { primaryDeg: 5, cDeg: 132 });
  assert.equal(pole.cDeg, 132);

  // Head-Head B/C kinematics solves valid B tilt
  const hh = solveFiveAxisKinematics([0, 0.5, 0.866025], 'head-head-bc');
  assert.ok(Math.abs(hh.primaryDeg - 30) < 0.2);

  // Lead/Lag + Tilt returns normalized tilted tool axis
  const tilted = computeLeadLagTiltAxis([0, 0, 1], [1, 0, 0], 12, 8);
  const len = Math.hypot(tilted[0], tilted[1], tilted[2]);
  assert.ok(Math.abs(len - 1) < 1e-6);
  assert.ok(tilted[0] > 0.15, '12 deg lead must tilt toward +X feed tangent');

  // C2 spherical smoothing reduces angular oscillation
  const noisy = Array.from({ length: 12 }, (_, i) => {
    const s = (i % 2 === 0 ? 1 : -1) * 0.22;
    const l = Math.hypot(s, 0.2, 0.95);
    return [s / l, 0.2 / l, 0.95 / l];
  });
  const smooth = smoothToolAxesC2(noisy, 10, 0.5);
  assert.ok(Math.abs(smooth[5][0]) < Math.abs(noisy[5][0]) * 0.35, 'C2 filter must damp alternating tool-axis jitter');
});

test('#1582 12-Blade Ti-6Al-4V Impeller benchmark achieves 0 holder/blade collisions, smooth rotary accel & 60fps sim', () => {
  const bench = runImpeller12Blade5AxisBenchmark();
  assert.equal(bench.impeller.bladeCount, 12);
  assert.ok(bench.rawCollisionCount >= 4, `expected raw un-tilted path to hit blade/holder, got ${bench.rawCollisionCount}`);
  assert.equal(bench.smoothedCollisionCount, 0, `expected 0 holder/blade collisions, got ${bench.smoothedCollisionCount}`);
  assert.ok(bench.minBladeClearanceMM > 0, `expected positive blade clearance, got ${bench.minBladeClearanceMM} mm`);
  assert.equal(bench.smoothedDynamics.withinAccelLimit, true, `smoothed accel ${bench.smoothedDynamics.maxAngularAccelDegPerSec2} exceeded limit ${bench.maxRotaryAccelLimitDegPerSec2}`);
  assert.ok(
    bench.smoothedDynamics.maxAngularAccelDegPerSec2 < bench.rawDynamics.maxAngularAccelDegPerSec2,
    `C2 smoothing must reduce peak rotary acceleration (${bench.smoothedDynamics.maxAngularAccelDegPerSec2} vs ${bench.rawDynamics.maxAngularAccelDegPerSec2})`,
  );
  assert.equal(bench.meets60FpsSim, true);
  assert.equal(bench.meetsAllCriteria, true);

  // Verify both Fanuc G43.4 and Siemens TRAORI RTCP G-code output
  assert.ok(bench.gcodeFanucG434.includes('G43.4 H1'));
  assert.ok(bench.gcodeFanucG434.some((l) => l.includes('A') && l.includes('C')));
  assert.ok(bench.gcodeSiemensTraori.includes('TRAORI'));
  assert.ok(bench.gcodeSiemensTraori.some((l) => l.includes('A3=') && l.includes('B3=') && l.includes('C3=')));

  // Post-processor standalone check + backward-compatible swarf generator
  const post = postProcessFiveAxisRtcp(bench.smoothedWaypoints.slice(0, 3), 'siemens-traori');
  assert.ok(post.includes('TRAFOOF'));
  const swarf = generateFiveAxisSwarfToolpath([[0, 0, 10], [20, 0, 10]], [[0, 4, 30], [20, 6, 30]]);
  assert.equal(swarf.collisionFree, true);
});
