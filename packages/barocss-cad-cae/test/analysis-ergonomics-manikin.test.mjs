import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MANIKIN_JOINT_ROM_LIMITS,
  getManikinAnthropometry,
  evaluateManikinServiceability,
  solveManikinArmIk,
  evaluateRulaRebaScore,
  evaluateToolSwingClearance,
  evaluateBinocularVisionLineOfSight,
  computeManikinReachEnvelope,
  runEvServiceBayErgonomicsBenchmark,
} from '../src/index.ts';

test('#1592 ANSUR/ISO 7250 anthropometry & multi-segment 7-DOF arm+trunk IK solver respect ROM & reach limits', () => {
  const f5 = getManikinAnthropometry('5th-female');
  const m50 = getManikinAnthropometry('50th-male');
  const m95 = getManikinAnthropometry('95th-male');
  assert.ok(f5.statureMM < m50.statureMM && m50.statureMM < m95.statureMM);
  assert.ok(f5.armReachRadiusMM < m95.armReachRadiusMM);
  assert.ok(MANIKIN_JOINT_ROM_LIMITS.elbowFlexionDeg[1] >= 140);

  // Comfortable mid-chest target reachable by 5th-female with zero residual error
  const okIk = solveManikinArmIk('5th-female', [0, 0, 0], [0, 1, 0], [160, 440, 1180], { arm: 'right' });
  assert.equal(okIk.reachable, true);
  assert.equal(okIk.withinRom, true);
  assert.equal(okIk.residualErrorMM, 0);
  assert.ok(okIk.solveTimeMs < 5);

  // RULA/REBA posture score stays low for neutral reach and rises for high/extended reach
  const neutralRula = evaluateRulaRebaScore(okIk.anglesDeg, { loadKg: 1.0 });
  assert.ok(neutralRula.rulaScore >= 1 && neutralRula.rulaScore <= 7);
  assert.ok(neutralRula.rebaScore >= 1 && neutralRula.rebaScore <= 15);

  const strainedRula = evaluateRulaRebaScore(
    {
      trunkFlexionDeg: 52,
      neckFlexionDeg: 32,
      shoulderFlexionDeg: 112,
      shoulderAbductionDeg: 48,
      elbowFlexionDeg: 18,
      wristDeviationDeg: 24,
    },
    { loadKg: 11, staticHold: true },
  );
  assert.ok(strainedRula.rulaScore > neutralRula.rulaScore, 'strained posture must yield higher RULA score');
  assert.equal(strainedRula.rulaActionLevel, 'change-immediately');

  // Reach envelope dome produces bounded 3D points
  const env = computeManikinReachEnvelope('50th-male', [0, 0, 0]);
  assert.equal(env.boundaryPointsMM.length, 84);
  assert.equal(env.maxReachRadiusMM, m50.armReachRadiusMM);
});

test('#1592 3D swept tool swing clearance & binocular vision line-of-sight raycasting detect exact collisions', () => {
  const obstacles = [
    { id: 'LEFT_WALL', minMM: [-90, -200, 0], maxMM: [-35, 200, 200] },
    { id: 'RIGHT_WALL', minMM: [35, -200, 0], maxMM: [90, 200, 200] },
    { id: 'TOP_SHROUD', minMM: [-200, 320, 1320], maxMM: [200, 520, 1440] },
  ];

  // Open bolt -> full 360 deg swing
  const openSwing = evaluateToolSwingClearance(
    [0, 0, 300],
    [0, 0, 1],
    { kind: 'ratchet-wrench', handleLengthMM: 160, headRadiusMM: 16, socketDepthMM: 25, requiredMinSwingDeg: 30 },
    obstacles,
  );
  assert.equal(openSwing.swingClearanceOk, true);
  assert.equal(openSwing.maxContiguousFreeSwingDeg, 360);

  // Bolt trapped in narrow 70 mm channel between LEFT_WALL and RIGHT_WALL -> < 30 deg free swing
  const trappedSwing = evaluateToolSwingClearance(
    [0, 0, 60],
    [0, 0, 1],
    { kind: 'torque-wrench', handleLengthMM: 220, headRadiusMM: 18, socketDepthMM: 20, requiredMinSwingDeg: 30 },
    obstacles,
  );
  assert.equal(trappedSwing.swingClearanceOk, false);
  assert.ok(trappedSwing.maxContiguousFreeSwingDeg < 30, `expected <30 deg, got ${trappedSwing.maxContiguousFreeSwingDeg}`);
  assert.ok(trappedSwing.collidingObstacleIds.includes('LEFT_WALL'));
  assert.ok(trappedSwing.collidingObstacleIds.includes('RIGHT_WALL'));

  // Binocular vision raycast occluded by TOP_SHROUD
  const occ = evaluateBinocularVisionLineOfSight(
    [-32, 60, 1640],
    [32, 60, 1640],
    [0, 0.9, -0.43],
    [0, 500, 1180],
    obstacles,
  );
  assert.equal(occ.status, 'occluded-by-obstacle');
  assert.equal(occ.visible, false);
  assert.ok(occ.blockingObstacleIds.includes('TOP_SHROUD'));
  assert.ok(occ.nearestOcclusionDistMM !== null && occ.nearestOcclusionDistMM > 0);
});

test('#1592 EV Service Bay benchmark achieves 100% 5th/95th reach, tool-swing & vision accuracy and 60fps IK drag', () => {
  const bench = runEvServiceBayErgonomicsBenchmark();
  assert.equal(bench.reachAccuracyPct, 100, `expected 100% reach accuracy, got ${bench.reachAccuracyPct}%`);
  assert.equal(bench.toolSwingAccuracyPct, 100, `expected 100% tool swing accuracy, got ${bench.toolSwingAccuracyPct}%`);
  assert.equal(bench.visionAccuracyPct, 100, `expected 100% vision accuracy, got ${bench.visionAccuracyPct}%`);
  assert.equal(bench.meets60FpsIkBudget, true);
  assert.ok(bench.ikAvgSolveMs < 2.0, `expected <2 ms avg IK drag solve, got ${bench.ikAvgSolveMs} ms`);

  // Backward-compatible quick check remains intact
  const quick = evaluateManikinServiceability('5th-female', [0, 0, 0], [0, 1, 0], {
    id: 'FILTER_CAP',
    positionMM: [0, 450, 1300],
    accessApertureMM: 120,
  });
  assert.equal(quick.serviceable, true);
});

test('reach envelope agrees 100% with upright IK across all percentiles, firewall blocks torso/head tunneling, overhead gaze is symmetric, and continuous shaft catches 23 mm post', () => {
  // 1) 100% of reach-envelope boundary points are reachable by solveManikinArmIk without trunk lean
  for (const pct of ['5th-female', '50th-male', '95th-male']) {
    const env = computeManikinReachEnvelope(pct, [0, 0, 0], { azimuthSteps: 14, elevationSteps: 2 });
    assert.equal(env.boundaryPointsMM.length, 28);
    const hits = env.boundaryPointsMM.filter(
      (pt) => solveManikinArmIk(pct, [0, 0, 0], [0, 1, 0], pt, { arm: 'right', allowTrunkLean: false }).reachable,
    );
    assert.equal(hits.length, env.boundaryPointsMM.length, `${pct}: ${hits.length}/${env.boundaryPointsMM.length} reachable`);
  }

  // 2) Floor-to-ceiling 60 mm solid steel firewall prevents torso/head from tunneling through
  const wall = [{ id: 'FIREWALL', minMM: [-600, 100, 0], maxMM: [600, 160, 2000] }];
  const ik = solveManikinArmIk('50th-male', [0, 0, 0], [0, 1, 0], [180, 620, 1250], {
    arm: 'right',
    allowTrunkLean: true,
    maxTrunkFlexionDeg: 55,
    obstacles: wall,
  });
  assert.equal(ik.armCollisionFree, false);
  assert.ok(ik.collidingObstacleIds.includes('FIREWALL'));
  assert.ok(ik.pose.shoulderMM[1] < 100, `shoulder tunneled into/past wall: y=${ik.pose.shoulderMM[1]}`);
  assert.ok(ik.pose.leftEyeMM[1] < 100, `eye tunneled into/past wall: y=${ik.pose.leftEyeMM[1]}`);
  const vis = evaluateBinocularVisionLineOfSight(ik.pose.leftEyeMM, ik.pose.rightEyeMM, [0, 1, 0], [180, 620, 1250], wall);
  assert.equal(vis.status, 'occluded-by-obstacle');

  // 3) Overhead vertical gaze [0, 0, 1] avoids gimbal lock and preserves left/right symmetry
  const leftEye = [-32, 0, 1600];
  const rightEye = [32, 0, 1600];
  const visPos = evaluateBinocularVisionLineOfSight(leftEye, rightEye, [0, 0, 1], [148, 0, 1700], []);
  const visNeg = evaluateBinocularVisionLineOfSight(leftEye, rightEye, [0, 0, 1], [-148, 0, 1700], []);
  assert.equal(visPos.status, 'clear-binocular');
  assert.equal(visNeg.status, 'clear-binocular');
  assert.ok(Math.abs(visPos.horizontalAngleDeg + visNeg.horizontalAngleDeg) < 0.2);
  assert.ok(Math.abs(visPos.verticalAngleDeg) < 0.2 && Math.abs(visNeg.verticalAngleDeg) < 0.2);

  // 4) Continuous O(1) segment-to-AABB distance detects 23 mm solid steel post along 600 mm torque wrench shaft
  const swing = evaluateToolSwingClearance(
    [0, 0, 20],
    [0, 0, 1],
    { kind: 'torque-wrench', handleLengthMM: 600, headRadiusMM: 18, socketDepthMM: 0, requiredMinSwingDeg: 30 },
    [{ id: 'STEEL_POST', minMM: [251, -10, 0], maxMM: [274, 10, 80] }],
  );
  assert.ok(swing.collidingObstacleIds.includes('STEEL_POST'), '600 mm shaft must collide with 23 mm steel post');
  assert.ok(swing.maxContiguousFreeSwingDeg < 360, `expected blocked swing < 360 deg, got ${swing.maxContiguousFreeSwingDeg}`);
});
