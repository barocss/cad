import assert from 'node:assert/strict';
import test from 'node:test';
import {
  evaluateOrificeRhgCurve,
  ORIFICE_RHG_DEFAULTS,
  ORIFICE_RHG_TAPPING_LABELS,
} from '../src/ui/orificeRhgPanelModel.ts';

test('ISO 5167-2 Reader-Harris/Gallagher C(beta, Re) curve evaluates all 3 tappings (#3260)', () => {
  assert.equal(ORIFICE_RHG_TAPPING_LABELS.length, 3);
  const res = evaluateOrificeRhgCurve(ORIFICE_RHG_DEFAULTS);
  assert.equal(res.valid, true, res.error ?? 'eval failed');
  assert.ok(res.cFlange > 0.59 && res.cFlange < 0.63);
  assert.ok(res.cCorner > 0.59 && res.cCorner < 0.63);
  assert.ok(res.cDD2 > 0.59 && res.cDD2 < 0.63);
  assert.match(res.curveSvg, /ISO 5167-2 RHG C/);
  assert.equal(/>[^<]*#\d+/.test(res.curveSvg), false);
});
