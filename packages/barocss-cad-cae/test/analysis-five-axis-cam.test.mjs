import test from 'node:test';
import assert from 'node:assert/strict';
import {
  solveFiveAxisKinematics,
  computeLeadLagTiltAxis,
  smoothToolAxesC2,
  postProcessFiveAxisRtcp,
  runImpeller12Blade5AxisBenchmark,
  generateFiveAxisSwarfToolpath,
} from '../src/index.ts';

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

test('#5168 solveFiveAxisKinematics guards southern pole (A≈180 deg) and computeLeadLagTiltAxis preserves lead/tilt on vertical plunge', () => {
  // 1) Southern pole 0.2-deg step across [0, 0, -1] must hold previous C without 180-deg whip
  const ax1 = [Math.sin((-0.1 * Math.PI) / 180), 1e-6, -Math.cos((-0.1 * Math.PI) / 180)];
  const ax2 = [Math.sin((0.1 * Math.PI) / 180), 1e-6, -Math.cos((0.1 * Math.PI) / 180)];
  for (const kin of ['trunnion-ac', 'head-head-bc']) {
    const s1 = solveFiveAxisKinematics(ax1, kin);
    const s2 = solveFiveAxisKinematics(ax2, kin, s1);
    assert.ok(s1.primaryDeg > 178.5 && s2.primaryDeg > 178.5);
    assert.equal(s2.cDeg, s1.cDeg, `${kin}: southern pole C-axis must hold without whip (${s1.cDeg} -> ${s2.cDeg})`);
  }

  // 2) Vertical plunge (collinear normal=[0,0,1], feed=[0,0,-1]) preserves exact composite tilt acos(cos 15 * cos 10) = 17.964 deg
  const tilted = computeLeadLagTiltAxis([0, 0, 1], [0, 0, -1], 15, 10);
  const tiltedLen = Math.hypot(tilted[0], tilted[1], tilted[2]);
  assert.ok(Math.abs(tiltedLen - 1) < 1e-9, `expected unit vector, got len=${tiltedLen}`);
  const expectedTiltDeg = (Math.acos(Math.cos((15 * Math.PI) / 180) * Math.cos((10 * Math.PI) / 180)) * 180) / Math.PI;
  const actualTiltDeg = (Math.acos(Math.max(-1, Math.min(1, tilted[2]))) * 180) / Math.PI;
  assert.ok(
    Math.abs(actualTiltDeg - expectedTiltDeg) < 1e-6,
    `expected ${expectedTiltDeg.toFixed(4)} deg tilt, got ${actualTiltDeg.toFixed(4)} deg`,
  );

  // 3) Extreme lead=90 deg on collinear normal/feed stays unit-length and orthogonal to normal (never collapses to [0,0,0])
  const lead90 = computeLeadLagTiltAxis([0, 0, 1], [0, 0, -1], 90, 0);
  assert.ok(Math.abs(Math.hypot(lead90[0], lead90[1], lead90[2]) - 1) < 1e-9);
  assert.ok(Math.abs(lead90[2]) < 1e-9);

  // 4) Zero-length surface normal rejected cleanly
  assert.throws(() => computeLeadLagTiltAxis([0, 0, 0], [1, 0, 0], 10, 5), RangeError);
});
