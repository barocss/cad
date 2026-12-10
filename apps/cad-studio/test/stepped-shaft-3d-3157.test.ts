import assert from 'node:assert/strict';
import test from 'node:test';
import { checkBrep } from '@barocss/cad';
import { snapshotOf } from '@barocss/cad-model/engine';
import {
  SHAFT_3D_PRESETS,
  buildShaft3dStudioDoc,
  evaluateShaft3dPanel,
} from '../src/ui/steppedShaft3dPanelModel';

test('3D Stepped Shaft Designer (#3157): validates all shaft@0 presets & builds watertight B-Reps with keyseats, grooves & pin holes', () => {
  for (const preset of SHAFT_3D_PRESETS) {
    const ev = evaluateShaft3dPanel(preset.input);
    assert.equal(ev.valid, true, `preset ${preset.id} invalid: ${ev.error}`);
    assert.ok(ev.report !== null);
    assert.equal(ev.report.steps.length, 3);
    assert.equal(ev.report.shoulders.length, 2);
    assert.equal(ev.report.keyseats.length, preset.input.includeKeyseat ? 1 : 0);
    assert.equal(ev.report.grooves.length, preset.input.includeGroove ? 1 : 0);
    assert.equal(ev.report.holes.length, preset.input.includeCrossHole ? 1 : 0);
    assert.equal(ev.diagram.stepRects.length, 3);

    const built = buildShaft3dStudioDoc(preset.input);
    assert.ok(built.volumeMM3 > 1000, `preset ${preset.id} volume too small: ${built.volumeMM3}`);
    assert.ok(built.faceCount >= 10, `preset ${preset.id} faces: ${built.faceCount}`);
    assert.equal(built.doc.nodes[0]?.kind, 'shaft');

    const snap = snapshotOf(built.doc);
    const breps = Object.values(snap.outputs).map((o) => o.brep);
    assert.equal(breps.length, 1);
    const checked = checkBrep(breps[0]);
    assert.equal(checked.valid, true, `preset ${preset.id} B-Rep issues: ${checked.issues.join('; ')}`);
  }
});
