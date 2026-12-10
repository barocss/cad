import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ROBOT_EXPORT_PRESETS,
  ROBOT_URDF_MJCF_DEFAULTS,
  evaluateRobotUrdfMjcf,
} from '../src/ui/robotUrdfMjcfPanelModel';

test('6-DOF Robot Manipulability, Torque & URDF/MJCF Exporter (#3202): computes workspace, torque & exports valid XML', () => {
  for (const preset of ROBOT_EXPORT_PRESETS) {
    const res = evaluateRobotUrdfMjcf({
      ...ROBOT_URDF_MJCF_DEFAULTS,
      presetId: preset.id,
      payloadKg: preset.defaultPayloadKg,
    });
    assert.equal(res.valid, true, `${preset.id} failed: ${res.error}`);
    assert.ok((res.workspace?.maxReachRadius ?? 0) > 0.3);
    assert.ok(res.peakTorqueNm > 0);
    assert.ok(res.workspaceSvg.includes('<svg'));
    assert.ok(res.urdfXml.includes('<robot'));
    assert.ok(res.mjcfXml.includes('<mujoco'));
    assert.ok(res.mjcfXml.includes('<actuator>'));
  }
});
