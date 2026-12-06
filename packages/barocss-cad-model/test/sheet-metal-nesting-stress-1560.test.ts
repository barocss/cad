import assert from 'node:assert/strict';
import test from 'node:test';
import {
  SHEET_ENCLOSURE_PRESETS,
  buildSheetEnclosureStudioDoc,
  evaluateSheetEnclosureLive,
  runSheetMetalNestingStressSuite,
} from '../src/app/sheetMetalNestingStress';
import { evaluateDoc } from '../src/engine/evaluate';

test('#1560 Sheet Metal 3D multi-flange enclosure, corner reliefs, K-factor unfold (<0.05 mm), press-brake sim & >=85% 2D laser nesting', () => {
  for (const preset of SHEET_ENCLOSURE_PRESETS) {
    const doc = buildSheetEnclosureStudioDoc(preset);
    const evalRes = evaluateDoc(doc, 1, 8, false);
    assert.equal(evalRes.ok, true, `Preset ${preset.id} failed evaluation: ${!evalRes.ok ? evalRes.error.detail : ''}`);
    const live = evaluateSheetEnclosureLive(preset);
    assert.equal(live.valid3D, true, `Preset ${preset.id} invalid 3D/flat`);
    assert.equal(live.bendCount, 4);
    assert.ok(live.perforationHoleCount >= 6, `Expected >= 6 hex vent holes, got ${live.perforationHoleCount}`);
    assert.ok(live.maxBendDimErrorMM < 0.05, `Bend error ${live.maxBendDimErrorMM} mm >= 0.05 mm`);
    assert.ok(live.nestUtilizationPct >= 85, `Nesting util ${live.nestUtilizationPct}% < 85%`);
  }

  const report = runSheetMetalNestingStressSuite();
  assert.equal(report.qualified, true, report.summary);
  assert.equal(report.presetsVerified, 3);
  assert.equal(report.reliefStylesVerified, 5);
  assert.equal(report.pressBrakeCollisionCaught, true);
  assert.equal(report.pressBrakeRecommendedClear, true);
  assert.ok(report.standardSheetUtilizationPct >= 85);
  assert.equal(report.standardSheetDxfValid, true);
  assert.equal(report.negativeControlsPassed, report.negativeControlsTotal);
});
