import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeIoU,
  computeNumericDelta,
  computePercentChange,
} from '../src/diff-summary-metrics.ts';

function assertClose(actual, expected, tolerance = 1e-9) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `Expected ${actual} to be within ${tolerance} of ${expected}`,
  );
}

test('computeNumericDelta and computePercentChange handle increase, decrease, unchanged, and zero baseline', () => {
  const inc = computeNumericDelta(100, 125);
  assert.equal(inc.delta, 25);
  assertClose(inc.relativeDelta, 0.25);
  assert.equal(inc.direction, 'increase');
  assertClose(computePercentChange(100, 125), 25);

  const dec = computeNumericDelta(80, 60);
  assert.equal(dec.delta, -20);
  assert.equal(dec.direction, 'decrease');

  const same = computeNumericDelta(10, 10 + 1e-15);
  assert.equal(same.direction, 'unchanged');

  const zero = computeNumericDelta(0, 5);
  assert.equal(zero.relativeDelta, null);
  assert.equal(computePercentChange(0, 5), null);
});

test('computeIoU computes Jaccard index and validates overlap bounds', () => {
  assertClose(computeIoU(10, 10, 5), 5 / 15);
  assert.equal(computeIoU(0, 0, 0), 1);
  assert.equal(computeIoU(10, 10, 10), 1);
  assert.throws(() => computeIoU(10, 5, 6), RangeError);
  assert.throws(() => computeNumericDelta(Number.NaN, 1), RangeError);
  assert.throws(() => computeNumericDelta(1, 2, -1), RangeError);
});
