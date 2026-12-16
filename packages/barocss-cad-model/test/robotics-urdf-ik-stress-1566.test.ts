import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ROBOT_POSE_PRESETS,
  buildRoboticsArmStudioDoc,
  evaluateRoboticsPresetLive,
  runRoboticsUrdfIkStressSuite,
} from '../src/app/roboticsUrdfIkStress';
import { brepsFor, evaluateDoc, evaluatePart } from '../src/engine/evaluate';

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
  const evalRes = evaluateDoc(doc, 1);
  assert.equal(evalRes.ok, true);
  assert.equal(evalRes.bodies.length, 1, 'base_link is the base part body');
  assert.equal(doc.instances?.length, 6, '6 articulated moving link instances');
  assert.equal(doc.mates?.length, 12, '6 revolute joints (concentric + coincident pairs)');
  const placed = brepsFor(doc);
  assert.ok(!('error' in placed) && placed.breps.length === 7, '7 world-placed link B-reps');
  for (const inst of doc.instances ?? []) {
    const r = evaluatePart(inst.doc, 1);
    assert.equal(r.ok, true, `instance ${inst.id} evaluates`);
    assert.equal(r.bodies.length, 1);
    assert.ok(r.bodies[0].volume > 1000, `instance ${inst.id} volume=${r.bodies[0].volume}`);
  }
  assert.ok(evalRes.bodies[0].volume > 1000, `base_link volume=${evalRes.bodies[0].volume}`);
});
