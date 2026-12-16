import assert from 'node:assert/strict';
import test from 'node:test';
import { bendAllowance, bendDeduction, outsideSetback } from '../src/index.ts';

const isParamErr = (err) => err instanceof Error && err.code === 'PARAMETER';

test('#4251: bendAllowance, outsideSetback, and bendDeduction reject NaN, Infinity, and out-of-range parameters while preserving >=180° hem NaN', () => {
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, 0, -0.5]) {
    assert.throws(() => bendAllowance(bad, 2, 1.5, 0.4), isParamErr);
    assert.throws(() => outsideSetback(bad, 2, 1.5), isParamErr);
    assert.throws(() => bendDeduction(bad, 2, 1.5, 0.4), isParamErr);
  }
  assert.throws(() => bendAllowance(Math.PI / 2, -1, 1.5, 0.4), isParamErr);
  assert.throws(() => bendAllowance(Math.PI / 2, Number.NaN, 1.5, 0.4), isParamErr);
  assert.throws(() => bendAllowance(Math.PI / 2, 2, 0, 0.4), isParamErr);
  assert.throws(() => bendAllowance(Math.PI / 2, 2, -1, 0.4), isParamErr);
  assert.throws(() => bendAllowance(Math.PI / 2, 2, 1.5, -0.1), isParamErr);
  assert.throws(() => bendAllowance(Math.PI / 2, 2, 1.5, 1.2), isParamErr);
  assert.throws(() => bendDeduction(Math.PI / 2, 2, 1.5, Number.NaN), isParamErr);

  // Preserve valid >= 180° hem contract (no virtual sharp -> NaN OSSB/BD, finite BA)
  assert.ok(Number.isNaN(outsideSetback(Math.PI, 1, 1.5)));
  assert.ok(Number.isNaN(bendDeduction(Math.PI, 1, 1.5, 0.5)));
  assert.ok(Number.isFinite(bendAllowance(Math.PI, 1, 1.5, 0.5)));
});
