import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeBendSpringback,
  computeSpringbackRatio,
} from '../src/bend-springback.ts';

function assertClose(actual, expected, tolerance = 1e-6) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `Expected ${actual} to be within ${tolerance} of ${expected}`,
  );
}

test('computeSpringbackRatio follows Gardiner equation for mild steel', () => {
  const ratio = computeSpringbackRatio(4, 2, 250, 200_000);
  const x = (4 * 250) / (200_000 * 2);
  const expected = 4 * x ** 3 - 3 * x + 1;
  assertClose(ratio, expected);
  assert.ok(ratio > 0.99 && ratio < 1);
});

test('computeBendSpringback returns compensated angle, springback delta, and unloaded radius', () => {
  const res = computeBendSpringback({
    innerRadiusMm: 6,
    thicknessMm: 1.5,
    yieldStrengthMPa: 500,
    youngsModulusMPa: 70_000,
    targetBendAngleDeg: 90,
  });

  const x = (6 * 500) / (70_000 * 1.5);
  const expectedKs = 4 * x ** 3 - 3 * x + 1;
  assertClose(res.springbackRatio, expectedKs);
  assertClose(res.compensatedBendAngleDeg, 90 / expectedKs);
  assertClose(res.springbackAngleDeg, 90 / expectedKs - 90);
  assertClose(res.expectedFinalRadiusMm, 6 / expectedKs);
  assert.ok(res.compensatedBendAngleDeg > 90);
  assert.ok(res.expectedFinalRadiusMm > 6);
});

test('validation rejects non-finite, non-positive, and out-of-range inputs', () => {
  assert.throws(() => computeSpringbackRatio(0, 2, 250, 200_000), RangeError);
  assert.throws(() => computeSpringbackRatio(4, -1, 250, 200_000), RangeError);
  assert.throws(
    () =>
      computeBendSpringback({
        innerRadiusMm: 4,
        thicknessMm: 2,
        yieldStrengthMPa: 250,
        youngsModulusMPa: 200_000,
        targetBendAngleDeg: 0,
      }),
    RangeError,
  );
  assert.throws(
    () =>
      computeBendSpringback({
        innerRadiusMm: 4,
        thicknessMm: 2,
        yieldStrengthMPa: 250,
        youngsModulusMPa: 200_000,
        targetBendAngleDeg: 185,
      }),
    RangeError,
  );
  assert.throws(
    () =>
      computeBendSpringback({
        innerRadiusMm: Number.NaN,
        thicknessMm: 2,
        yieldStrengthMPa: 250,
        youngsModulusMPa: 200_000,
        targetBendAngleDeg: 90,
      }),
    RangeError,
  );
});
