import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ROBOT_POSE_PRESETS,
  buildRoboticsArmStudioDoc,
  evaluateRoboticsPresetLive,
  runRoboticsUrdfIkStressSuite,
} from '../src/app/roboticsUrdfIkStress';
import { evaluateDoc } from '../src/engine/evaluate';

test('#1566 Robotics 6-DOF Arm: B-Rep SI inertia URDF/MJCF (<1e-6), DLS IK (<0.05mm, 60fps), workspace & self-collision', () => {
  const report = runRoboticsUrdfIkStressSuite();
  assert.equal(report.qualified, true, report.summary);
  assert.equal(report.posesConverged, ROBOT_POSE_PRESETS.length);
  assert.ok(report.maxPositionErrorMM < 0.05, `maxPositionErrorMM=${report.maxPositionErrorMM}`);
  assert.ok(report.meanIkSolveMs < 16.6, `meanIkSolveMs=${report.meanIkSolveMs}`);
  assert.ok(report.maxInertiaRoundTripErr < 1e-6);
  assert.equal(report.nativeSiLinks, 7);
  assert.equal(report.allSelfCollisionClear, true);
  assert.equal(report.allWithinTorqueLimits, true);
  assert.equal(report.negativeControlsPassed, report.negativeControlsTotal);

  const live = evaluateRoboticsPresetLive(ROBOT_POSE_PRESETS[0]);
  assert.ok(live.workspaceSvg.includes('<svg'));
  assert.ok(live.urdfByteLength > 1500 && live.mjcfByteLength > 1000);

  const doc = buildRoboticsArmStudioDoc(ROBOT_POSE_PRESETS[0]);
  const evalRes = evaluateDoc(doc);
  assert.equal(evalRes.bodies.length, 7);
  for (const body of evalRes.bodies) {
    assert.ok(body.volume > 1000, `body ${body.id} volume=${body.volume}`);
  }
});
