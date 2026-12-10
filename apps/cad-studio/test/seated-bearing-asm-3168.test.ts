import assert from 'node:assert/strict';
import test from 'node:test';
import { checkBrep } from '@barocss/cad';
import { snapshotOf } from '@barocss/cad-model/engine';
import {
  SEATED_BEARING_PRESETS,
  buildSeatedBearingAsmDoc,
  evaluateSeatedBearingAsm,
} from '../src/ui/seatedBearingAsmPanelModel';

test('3D Seated Rolling Bearing + Shaft + Key + Circlip 4-Body Assembly (#3168)', () => {
  for (const preset of SEATED_BEARING_PRESETS) {
    const input = {
      presetId: preset.id,
      shaftFitClass: 'k5' as const,
      shoulderDiaMM: preset.shoulderDiaMM,
      shoulderFilletMM: preset.shoulderFilletMM,
      includeKey: true,
      includeRing: true,
    };
    const ev = evaluateSeatedBearingAsm(input);
    assert.equal(ev.valid, true, `preset ${preset.id}: ${ev.error}`);
    assert.equal(ev.bodyCountPlanned, 4);

    const built = buildSeatedBearingAsmDoc(input);
    assert.equal(built.bodyCount, 4, `preset ${preset.id} should produce 4 watertight bodies`);
    assert.ok(built.totalVolumeMM3 > 10000);

    const snap = snapshotOf(built.doc);
    const breps = Object.values(snap.outputs).map((o) => o.brep);
    assert.equal(breps.length, 4);
    for (const [idx, brep] of breps.entries()) {
      const checked = checkBrep(brep);
      assert.equal(checked.valid, true, `preset ${preset.id} body ${idx}: ${checked.issues.join('; ')}`);
    }
  }
});
