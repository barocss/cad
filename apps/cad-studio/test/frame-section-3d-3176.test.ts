import assert from 'node:assert/strict';
import test from 'node:test';
import { checkBrep } from '@barocss/cad';
import { snapshotOf } from '@barocss/cad-model/engine';
import {
  FRAME_PROFILE_PRESETS,
  buildFrameMemberStudioDoc,
  evaluateFrameProfilePanel,
} from '../src/ui/frameSection3dPanelModel';

test('Structural Frame Profile & 3D Member Builder (#3176): all 6 profiles evaluate & build watertight 3D beams + 3-bar portal', () => {
  for (const preset of FRAME_PROFILE_PRESETS) {
    const ev = evaluateFrameProfilePanel(preset.id, preset.defaultAlloy, preset.defaultLengthMM);
    assert.equal(ev.valid, true, `preset ${preset.id}: ${ev.error}`);
    assert.ok(ev.areaMM2 > 50);
    assert.ok(ev.linearMassKgPerM > 0.2);
    assert.ok(ev.svgLoops.length >= 1);

    const beam = buildFrameMemberStudioDoc(preset.id, preset.defaultLengthMM, false);
    assert.equal(beam.bodyCount, 1);
    assert.ok(beam.totalVolumeMM3 > 10000);
    const snap = snapshotOf(beam.doc);
    const breps = Object.values(snap.outputs).map((o) => o.brep);
    assert.equal(breps.length, 1);
    const checked = checkBrep(breps[0]);
    assert.equal(checked.valid, true, `preset ${preset.id} beam: ${checked.issues.join('; ')}`);
  }

  // Verify 3-bar portal frame on 2020 T-Slot builds 3 watertight solids
  const portal = buildFrameMemberStudioDoc('tslot-2020', 240, true);
  assert.equal(portal.bodyCount, 3);
  const snapP = snapshotOf(portal.doc);
  const brepsP = Object.values(snapP.outputs).map((o) => o.brep);
  assert.equal(brepsP.length, 3);
  for (const [idx, b] of brepsP.entries()) {
    const checked = checkBrep(b);
    assert.equal(checked.valid, true, `portal bar ${idx}: ${checked.issues.join('; ')}`);
  }
});
