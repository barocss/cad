import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateDoc } from '@barocss/cad-model/engine';
import {
  RACK_PINION_PRESETS,
  buildRackPinionStudioDoc,
  evaluateRackPinionPanel,
} from '../src/ui/rackPinionPanelModel';

test('Spur Rack & Meshing Pinion Drive (#3145): validates mesh contact ratio and builds watertight 2-body 3D meshing assembly', () => {
  assert.equal(RACK_PINION_PRESETS.length, 3);

  for (const preset of RACK_PINION_PRESETS) {
    const res = evaluateRackPinionPanel(preset.input);
    assert.equal(res.meshValid, true, `${preset.id} should have interference-free mesh`);
    assert.ok(res.pairCheck.usableContactRatio >= 1.2, `${preset.id} contact ratio >= 1.2`);
    assert.ok(res.travelPerRevMM > 50);
    assert.equal(res.rackReport.generator, 'spur-rack@1');

    // Verify 1-click 3D meshing Pinion + Filleted Spur Rack StudioDoc evaluates to 2 watertight 3D bodies!
    const doc = buildRackPinionStudioDoc(preset.input);
    const ev = evaluateDoc(doc, 0);
    assert.equal(ev.ok, true, `${preset.id} 3D rack+pinion doc failed: ${ev.ok ? '' : JSON.stringify(ev)}`);
    if (ev.ok) {
      assert.equal(ev.bodies.length, 2, `${preset.id} should produce 2 meshing 3D solid bodies (pinion + rack)`);
    }
  }
});
