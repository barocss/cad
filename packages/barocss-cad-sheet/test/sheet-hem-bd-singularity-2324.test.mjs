import assert from 'node:assert/strict';
import test from 'node:test';
import { bendAllowance, bendDeduction, outsideSetback, registerCadSheetOperations } from '../src/index.ts';
registerCadSheetOperations();

test('outsideSetback and bendDeduction return exact finite values for < 180° bends and NaN for >= 180° hems', () => {
  // 90° bend: OSSB = R + T, BA = (π/2)*(R + K*T), BD = 2*OSSB - BA
  const th90 = Math.PI / 2;
  const ossb90 = outsideSetback(th90, 2, 1.5);
  const ba90 = bendAllowance(th90, 2, 1.5, 0.44);
  const bd90 = bendDeduction(th90, 2, 1.5, 0.44);
  assert.ok(Math.abs(ossb90 - 3.5) < 1e-12);
  assert.ok(Math.abs(bd90 - (2 * 3.5 - ba90)) < 1e-12);

  // 180° Open/Closed hem, 220° Teardrop hem, 250° Rolled hem: no virtual sharp -> NaN (never ~1.63e16)
  for (const deg of [180, 220, 250]) {
    const rad = (deg * Math.PI) / 180;
    assert.ok(Number.isNaN(outsideSetback(rad, 1, 1.5)), `expected NaN OSSB at ${deg}°`);
    assert.ok(Number.isNaN(bendDeduction(rad, 1, 1.5, 0.5)), `expected NaN BD at ${deg}°`);
    assert.ok(Number.isFinite(bendAllowance(rad, 1, 1.5, 0.5)), `expected finite BA at ${deg}°`);
  }
});
