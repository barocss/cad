import assert from 'node:assert/strict';
import test from 'node:test';
import { checkBrep } from '@barocss/cad';
import { snapshotOf } from '@barocss/cad-model/engine';
import {
  COUPLING_PRESETS,
  STANDOFF_PRESETS,
  buildCouplingStudioDoc,
  buildStandoffStudioDoc,
  evaluateCouplingPanel,
  evaluateStandoffPanel,
} from '../src/ui/standoffCouplingPanelModel';

test('Hex Standoff & Rigid Coupling 3D Hardware (#3166): all presets build watertight B-Reps', () => {
  for (const preset of STANDOFF_PRESETS) {
    const ev = evaluateStandoffPanel(preset.input);
    assert.equal(ev.valid, true, `standoff ${preset.id}: ${ev.error}`);
    assert.ok(ev.minWallMM > 1);
    const built = buildStandoffStudioDoc(preset.input);
    assert.ok(built.volumeMM3 > 100);
    const snap = snapshotOf(built.doc);
    const breps = Object.values(snap.outputs).map((o) => o.brep);
    assert.equal(breps.length, 1);
    const checked = checkBrep(breps[0]);
    assert.equal(checked.valid, true, checked.issues.join('; '));
  }

  for (const preset of COUPLING_PRESETS) {
    const ev = evaluateCouplingPanel(preset.input);
    assert.equal(ev.valid, true, `coupling ${preset.id}: ${ev.error}`);
    assert.ok(ev.minWallMM > 5);
    const built = buildCouplingStudioDoc(preset.input);
    assert.ok(built.volumeMM3 > 5000);
    assert.equal(built.doc.nodes[0]?.kind, 'coupling');
    const snap = snapshotOf(built.doc);
    const breps = Object.values(snap.outputs).map((o) => o.brep);
    assert.equal(breps.length, 1);
    const checked = checkBrep(breps[0]);
    assert.equal(checked.valid, true, checked.issues.join('; '));
  }
});
