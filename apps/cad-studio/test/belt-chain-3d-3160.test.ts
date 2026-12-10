import assert from 'node:assert/strict';
import test from 'node:test';
import { checkBrep } from '@barocss/cad';
import { snapshotOf } from '@barocss/cad-model/engine';
import {
  DRIVE_3D_PRESETS,
  buildDrive3dStudioDoc,
  evaluateDrive3dPanel,
} from '../src/ui/beltChain3dPanelModel';

test('3D Belt & Chain Drive Assembly (#3160): all 3 drive presets build 3 watertight 3D bodies', () => {
  for (const preset of DRIVE_3D_PRESETS) {
    const ev = evaluateDrive3dPanel(preset.input);
    assert.equal(ev.valid, true, `preset ${preset.id} invalid: ${ev.error}`);
    assert.ok(ev.beltLengthMM > 100);
    assert.ok(ev.wrapDriverDeg > 90 && ev.wrapDriverDeg < 270);
    if (preset.input.kind === 'chain') {
      assert.ok(ev.chainLinksCount !== null && ev.chainLinksCount % 2 === 0);
    }

    const built = buildDrive3dStudioDoc(preset.input);
    assert.equal(built.bodyCount, 3, `preset ${preset.id} should produce 3 bodies (2 wheels + belt/chain)`);
    assert.ok(built.totalVolumeMM3 > 1000);

    const snap = snapshotOf(built.doc);
    const breps = Object.values(snap.outputs).map((o) => o.brep);
    assert.equal(breps.length, 3);
    for (const [idx, brep] of breps.entries()) {
      const checked = checkBrep(brep);
      assert.equal(checked.valid, true, `preset ${preset.id} body ${idx} invalid: ${checked.issues.join('; ')}`);
    }
  }
});
