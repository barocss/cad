import assert from 'node:assert/strict';
import test from 'node:test';
import {
  SHEET_FORMING_MATERIAL_OPTIONS,
  runSheetDeepDrawCalculation,
  runSheetSpringbackCalculation,
} from '../src/ui/sheetFormingPanelModel';

test('Sheet-Metal Bend Springback & V-Die Tonnage evaluates all forming alloys (#3030)', () => {
  for (const mat of SHEET_FORMING_MATERIAL_OPTIONS) {
    const res = runSheetSpringbackCalculation({
      material: mat.id,
      thicknessMM: 2.0,
      insideRadiusMM: 4.0,
      targetBendAngleDeg: 90,
      bendLengthMM: 250,
      vDieFactor: 8,
    });
    assert.ok(res.requiredOverbendAngleDeg >= 90, `${mat.id} overbend must be >= target angle`);
    assert.ok(res.bendingTonnageMetricTonnes > 0, `${mat.id} press tonnage must be positive`);
    assert.ok(res.springbackFactorKs > 0 && res.springbackFactorKs <= 1);
  }
});

test('Deep-Drawing Cup computes exact blank diameter D0 and schedules multi-stage redraws when DR > LDR (#3030)', () => {
  const shallow = runSheetDeepDrawCalculation({
    material: 'dc04-mild-steel',
    cupDiameterMM: 80,
    cupHeightMM: 30,
    thicknessMM: 1.2,
    bottomCornerRadiusMM: 5,
    flangeDiameterMM: 80,
  });
  assert.equal(shallow.feasibleInSingleDraw, true);
  assert.equal(shallow.stages.length, 1);
  assert.ok(shallow.blankDiameterMM > 80);

  const deep = runSheetDeepDrawCalculation({
    material: 'dc04-mild-steel',
    cupDiameterMM: 50,
    cupHeightMM: 90,
    thicknessMM: 1.2,
    bottomCornerRadiusMM: 5,
    flangeDiameterMM: 64,
  });
  assert.equal(deep.feasibleInSingleDraw, false);
  assert.ok(deep.stages.length >= 2, 'deep cup must schedule redraw stages');
  assert.ok(deep.totalPressTonnageMetricTonnes > 0);
});
