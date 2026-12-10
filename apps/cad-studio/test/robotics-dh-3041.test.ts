import assert from 'node:assert/strict';
import test from 'node:test';
import { ROBOT_DH_PRESETS, evaluateRobotDhKinematics } from '../src/ui/roboticsDhPanelModel';

test('Robot DH Forward Kinematics, Jacobian & Static Torque solves all 3 serial robot presets (#3041)', () => {
  for (const preset of ROBOT_DH_PRESETS) {
    const res = evaluateRobotDhKinematics({
      presetId: preset.id,
      jointValues: preset.joints.map(j => j.jointValue),
      payloadForceZN: preset.defaultPayloadN,
      lateralForceXN: preset.defaultLateralN,
    });
    assert.equal(res.result.dof, preset.joints.length);
    assert.ok(res.result.radialReachM > 0.1, `${preset.id} reach must be > 0.1 m`);
    assert.equal(res.result.staticJointTorques.length, preset.joints.length);
    assert.equal(res.result.passesTorqueLimits, true, `${preset.id} defaults should pass torque limits`);
  }
});

test('Fully extended 3-DOF arm flags near-singularity via Yoshikawa manipulability (#3041)', () => {
  const bent = evaluateRobotDhKinematics({
    presetId: 'planar-3dof',
    jointValues: [0, 35, -70],
    payloadForceZN: 25,
    lateralForceXN: 0,
  });
  const straight = evaluateRobotDhKinematics({
    presetId: 'planar-3dof',
    jointValues: [0, 0, 0],
    payloadForceZN: 25,
    lateralForceXN: 0,
  });
  assert.ok(bent.result.translationalManipulability > straight.result.translationalManipulability);
  assert.equal(straight.result.isNearSingular, true);
});
