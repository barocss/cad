import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateDoc } from '@barocss/cad-model/engine';
import {
  CAM_PRESETS,
  buildDiscCamStudioDoc,
  evaluateCamKinematicsPanel,
} from '../src/ui/camKinematicsPanelModel';

test('Cam Profile & Follower Kinematics Designer (#3149): validates motion laws, curvature & builds watertight 3D Disc Cam', () => {
  assert.equal(CAM_PRESETS.length, 3);

  for (const preset of CAM_PRESETS) {
    const res = evaluateCamKinematicsPanel(preset.input);
    assert.equal(res.report.generator, 'cam@0');
    assert.ok(res.report.stroke > 5);
    assert.ok(res.report.curvature.leastProfileRadius > 0);
    assert.ok(res.peakVelocityMmPerRad > 0 && res.peakAccelMmPerRad2 > 0);
    assert.ok(res.motionSvg.includes('<svg') && res.motionSvg.includes('Follower Lift'));

    // Verify 1-click 3D Disc Cam StudioDoc evaluates to a watertight solid!
    const doc = buildDiscCamStudioDoc(preset.input);
    const ev = evaluateDoc(doc, 0);
    assert.equal(ev.ok, true, `${preset.id} 3D disc cam failed: ${ev.ok ? '' : JSON.stringify(ev)}`);
    if (ev.ok) {
      assert.equal(ev.bodies.length, 1, `${preset.id} should produce 1 watertight 3D disc cam solid`);
    }
  }
});
