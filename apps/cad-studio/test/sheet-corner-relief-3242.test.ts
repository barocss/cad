import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CONTOUR_PROFILE_PRESETS,
  CORNER_RELIEF_STYLE_OPTIONS,
  evaluateSheetReliefAndFlange,
  SHEET_RELIEF_FLANGE_DEFAULTS,
} from '../src/ui/sheetCornerReliefPanelModel.ts';

test('Sheet metal corner relief generator & contour flange section evaluate all styles (#3242)', () => {
  assert.equal(CORNER_RELIEF_STYLE_OPTIONS.length, 5);
  assert.equal(CONTOUR_PROFILE_PRESETS.length, 3);
  for (const style of CORNER_RELIEF_STYLE_OPTIONS) {
    const res = evaluateSheetReliefAndFlange({
      ...SHEET_RELIEF_FLANGE_DEFAULTS,
      reliefStyle: style.id,
    });
    assert.equal(res.valid, true, style.id);
    assert.ok(res.singleRelief);
    assert.ok(res.contourSection);
    assert.equal(res.contourSection.bends.length, 4);
    assert.ok(res.reliefLoopPointCount >= 12);
    assert.match(res.previewSvg, /CORNER RELIEF/);
    assert.equal(/>[^<]*#\d+/.test(res.previewSvg), false);
  }
});
