import assert from 'node:assert/strict';
import test from 'node:test';
import {
  evaluateRadTecCurve,
  RAD_TEC_CURVE_DEFAULTS,
} from '../src/ui/thermalRadTecPanelModel.ts';

test('Perpendicular plate view factor and Peltier TEC operating curve (#3259)', () => {
  const res = evaluateRadTecCurve(RAD_TEC_CURVE_DEFAULTS);
  assert.equal(res.valid, true, res.error ?? 'eval failed');
  assert.ok(res.viewFactorF12 > 0.1 && res.viewFactorF12 < 0.5);
  assert.ok(res.tecOp);
  assert.ok(res.tecOp.coolingPowerW > 0);
  assert.ok(res.tecOp.cop > 0);
  assert.match(res.curveSvg, /TEC Qc\(I\)/);
  assert.equal(/>[^<]*#\d+/.test(res.curveSvg), false);
});
