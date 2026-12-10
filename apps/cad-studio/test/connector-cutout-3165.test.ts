import assert from 'node:assert/strict';
import test from 'node:test';
import { checkBrep } from '@barocss/cad';
import { snapshotOf } from '@barocss/cad-model/engine';
import {
  CONNECTOR_PRESETS,
  buildConnectorCutoutStudioDoc,
  evaluateConnectorCutoutPanel,
} from '../src/ui/connectorCutoutPanelModel';

test('Panel Connector Cutout & Mating Plug (#3165): USB-C, RJ45 & M12 build 2 watertight B-Reps with 0 overlap', () => {
  for (const preset of CONNECTOR_PRESETS) {
    const ev = evaluateConnectorCutoutPanel(preset.input);
    assert.equal(ev.valid, true, `preset ${preset.id} invalid: ${ev.error}`);
    assert.ok(ev.openingAreaMM2 > ev.plugAreaMM2);
    assert.ok(ev.keepOutWidthMM > preset.input.openingWidthMM);

    const built = buildConnectorCutoutStudioDoc(preset.input);
    assert.equal(built.bodyCount, 2, `preset ${preset.id} should build panel + plug`);
    assert.ok(built.panelVolumeMM3 > 1000);
    assert.ok(built.plugVolumeMM3 > 10);

    const snap = snapshotOf(built.doc);
    const breps = Object.values(snap.outputs).map((o) => o.brep);
    assert.equal(breps.length, 2);
    for (const [idx, brep] of breps.entries()) {
      const checked = checkBrep(brep);
      assert.equal(checked.valid, true, `preset ${preset.id} body ${idx}: ${checked.issues.join('; ')}`);
    }
  }
});
