import assert from 'node:assert/strict';
import test from 'node:test';
import {
  evaluateSheetBendTree,
  SHEET_BEND_TREE_DEFAULTS,
  SHEET_BEND_TREE_PRESETS,
} from '../src/ui/sheetBendTreePanelModel';

test('Simultaneous Flat↔Folded Sheet Bend Tree (#3216): maps 2D↔3D & refolds flat cut', () => {
  for (const preset of SHEET_BEND_TREE_PRESETS) {
    const res = evaluateSheetBendTree({
      ...SHEET_BEND_TREE_DEFAULTS,
      presetId: preset.id,
      kFactor: preset.kFactor,
      probeTarget: preset.id === 'heavy-bracket-110' ? 'flange' : 'bend',
    });
    assert.equal(res.valid, true, `preset ${preset.id} failed: ${res.error}`);
    assert.ok(res.planeNodeCount >= 2, 'expected base + flange planes');
    assert.ok(res.bendNodeCount >= 1, 'expected bend arc node');
    assert.ok(res.roundTripErrMM < 1e-4, `roundTripErr too large: ${res.roundTripErrMM}`);
    assert.equal(res.flatCutValid, true, `refolded flat cut invalid for ${preset.id}`);
    assert.ok(res.refoldedHoleAreaMM2 > 10, 'expected circular hole area');
    assert.ok(res.diagramSvg.includes('<svg'), 'expected diagram SVG');
  }
});
