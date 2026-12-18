import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computePressBrakeTonnage,
  recommendVDieOpening,
} from '../src/press-brake-tonnage.ts';

function assertClose(actual, expected, tolerance = 1e-6) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `Expected ${actual} to be within ${tolerance} of ${expected}`,
  );
}

test('recommendVDieOpening uses default 8t ratio and supports custom ratios', () => {
  assert.equal(recommendVDieOpening(2), 16);
  assert.equal(recommendVDieOpening(3, 6), 18);
});

test('computePressBrakeTonnage computes force, tonnes, radius, and min flange for mild steel', () => {
  const res = computePressBrakeTonnage({
    thicknessMm: 2,
    bendLengthMm: 1000,
    tensileStrengthMPa: 450,
  });

  const expectedKn = (1.42 * 450 * 4 * 1000) / (1000 * 16);
  assert.equal(res.vDieOpeningMm, 16);
  assertClose(res.forceKn, expectedKn);
  assertClose(res.forceMetricTonnes, expectedKn / 9.80665);
  assertClose(res.estimatedInnerRadiusMm, 2.56);
  assertClose(res.minFlangeLengthMm, 11.2);
});

test('computePressBrakeTonnage honors custom V-die opening and bend factor', () => {
  const res = computePressBrakeTonnage({
    thicknessMm: 3,
    bendLengthMm: 500,
    tensileStrengthMPa: 310,
    vDieOpeningMm: 20,
    bendFactor: 1.5,
  });

  const expectedKn = (1.5 * 310 * 9 * 500) / (1000 * 20);
  assert.equal(res.vDieOpeningMm, 20);
  assertClose(res.forceKn, expectedKn);
  assertClose(res.estimatedInnerRadiusMm, 3.2);
  assertClose(res.minFlangeLengthMm, 14);
});

test('validation rejects non-finite and non-positive inputs', () => {
  assert.throws(() => recommendVDieOpening(0), RangeError);
  assert.throws(() => recommendVDieOpening(2, -6), RangeError);
  assert.throws(
    () =>
      computePressBrakeTonnage({
        thicknessMm: Number.NaN,
        bendLengthMm: 1000,
        tensileStrengthMPa: 450,
      }),
    RangeError,
  );
  assert.throws(
    () =>
      computePressBrakeTonnage({
        thicknessMm: 2,
        bendLengthMm: 1000,
        tensileStrengthMPa: 450,
        vDieOpeningMm: 0,
      }),
    RangeError,
  );
});
