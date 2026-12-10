import assert from 'node:assert/strict';
import test from 'node:test';
import { checkBrep } from '@barocss/cad';
import { snapshotOf } from '@barocss/cad-model/engine';
import {
  KICAD_BOARD_PRESETS,
  buildKicadBoardStudioDoc,
  evaluateKicadPcbSource,
} from '../src/ui/kicadPcbPanelModel';

test('Native KiCad .kicad_pcb Importer (#3161): parses presets, encodes GLB & builds watertight 3D PCB solids', () => {
  for (const preset of KICAD_BOARD_PRESETS) {
    const ev = evaluateKicadPcbSource(preset.source);
    assert.equal(ev.valid, true, `preset ${preset.id} parse error: ${ev.error}`);
    assert.equal(ev.boardBrepValid, true, `preset ${preset.id} board B-Rep invalid`);
    assert.ok(ev.widthMM >= 30 && ev.heightMM >= 20);
    assert.ok(ev.trackCount >= 3);
    assert.ok(ev.viaCount >= 2);
    assert.ok(ev.holeCount >= 3);
    assert.ok(ev.glbBytes > 1000, `preset ${preset.id} GLB bytes too small: ${ev.glbBytes}`);

    const built = buildKicadBoardStudioDoc(ev);
    assert.ok(built.volumeMM3 > 500, `preset ${preset.id} volume: ${built.volumeMM3}`);
    assert.ok(built.faceCount >= 6);

    const snap = snapshotOf(built.doc);
    const breps = Object.values(snap.outputs).map((o) => o.brep);
    assert.equal(breps.length, 1);
    const checked = checkBrep(breps[0]);
    assert.equal(checked.valid, true, checked.issues.join('; '));
  }

  // Invalid S-expr fails gracefully
  const bad = evaluateKicadPcbSource('(not_a_kicad_file)');
  assert.equal(bad.valid, false);
  assert.ok(bad.error !== null);
});
