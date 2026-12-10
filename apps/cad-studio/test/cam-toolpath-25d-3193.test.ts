import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc } from '@barocss/cad-model/doc';
import {
  CAM_OP_PRESETS,
  CAM_TOOLPATH_DEFAULTS,
  evaluateCamToolpathPanel,
} from '../src/ui/camToolpath25dPanelModel';

test('2.5D CNC Milling Toolpath & G-Code (#3193): generates pocket & profile toolpaths, chip load & ISO G-code', () => {
  const doc = emptyDoc();
  for (const preset of CAM_OP_PRESETS) {
    const res = evaluateCamToolpathPanel(doc, {
      ...CAM_TOOLPATH_DEFAULTS,
      presetId: preset.id,
      toolDiaMM: preset.defaultToolDiaMM,
    });
    assert.equal(res.valid, true, `${preset.id} failed: ${res.error}`);
    assert.ok((res.toolpath?.moves.length ?? 0) >= 10);
    assert.ok((res.toolpath?.stats.cuttingLengthMM ?? 0) > 50);
    assert.ok(res.gcode.includes('G90 G21 G17'), 'should emit metric XY G-code header');
    assert.ok(res.chipLoadMM > 0 && res.surfaceSpeedMPerMin > 0);
  }
});
