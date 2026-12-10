import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ISO_FIT_PRESETS,
  evaluateIso286Fit,
  validateIsoReferenceTable,
} from '../src/ui/isoFitsPanelModel';

test('ISO 286-2 Limits & Fits Calculator (#3144): validates reference table and classifies clearance, transition & interference fits', () => {
  assert.equal(validateIsoReferenceTable(), null, 'ISO 286-2 table must pass fitTableProblem');
  assert.equal(ISO_FIT_PRESETS.length, 5);

  const sliding = evaluateIso286Fit('H7', 'g6', 25);
  assert.equal(sliding.limits.kind, 'clearance');
  assert.ok(sliding.minClearanceUm > 0 && sliding.maxClearanceUm > sliding.minClearanceUm);
  assert.ok(sliding.zoneDiagramSvg.includes('<svg') && sliding.zoneDiagramSvg.includes('CLEARANCE'));

  const trans = evaluateIso286Fit('H7', 'k6', 30);
  assert.equal(trans.limits.kind, 'transition');
  assert.ok(trans.minClearanceUm < 0 && trans.maxClearanceUm > 0);

  const press = evaluateIso286Fit('H7', 'p6', 50);
  assert.equal(press.limits.kind, 'interference');
  assert.ok(press.maxClearanceUm < 0);

  const heavy = evaluateIso286Fit('H7', 's6', 60);
  assert.equal(heavy.limits.kind, 'interference');
  assert.ok(heavy.minClearanceUm < press.minClearanceUm);
});
