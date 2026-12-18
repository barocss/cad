import assert from 'node:assert/strict';
import test from 'node:test';
import {
  EFFECTIVE_LENGTH_FACTORS,
  computeEulerBuckling,
  computeSlendernessRatio,
} from '../src/column-buckling.ts';

function assertClose(actual, expected, tolerance = 1e-6) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `Expected ${actual} to be within ${tolerance} of ${expected}`,
  );
}

test('computeEulerBuckling matches analytical Euler loads across end conditions', () => {
  const pinned = computeEulerBuckling({
    youngsModulusMPa: 200_000,
    momentOfInertiaMm4: 500_000,
    lengthMm: 2000,
  });
  const expectedPinned = (Math.PI ** 2 * 200_000 * 500_000) / 2000 ** 2;
  assert.equal(pinned.effectiveLengthFactor, 1.0);
  assert.equal(pinned.effectiveLengthMm, 2000);
  assertClose(pinned.criticalLoadN, expectedPinned);
  assert.equal(pinned.criticalStressMPa, null);
  assert.equal(pinned.slendernessRatio, null);

  const fixedFixed = computeEulerBuckling({
    youngsModulusMPa: 200_000,
    momentOfInertiaMm4: 500_000,
    lengthMm: 2000,
    endCondition: 'fixed-fixed',
    areaMm2: 1200,
  });
  assert.equal(fixedFixed.effectiveLengthFactor, EFFECTIVE_LENGTH_FACTORS['fixed-fixed']);
  assertClose(fixedFixed.criticalLoadN, expectedPinned * 4);
  assertClose(fixedFixed.criticalStressMPa, (expectedPinned * 4) / 1200);
  assertClose(
    fixedFixed.slendernessRatio,
    computeSlendernessRatio(1000, Math.sqrt(500_000 / 1200)),
  );
});

test('validation rejects invalid dimensions, area, and endCondition', () => {
  assert.throws(() => computeSlendernessRatio(0, 10), RangeError);
  assert.throws(
    () =>
      computeEulerBuckling({
        youngsModulusMPa: 200_000,
        momentOfInertiaMm4: -1,
        lengthMm: 1000,
      }),
    RangeError,
  );
  assert.throws(
    () =>
      computeEulerBuckling({
        youngsModulusMPa: 200_000,
        momentOfInertiaMm4: 100_000,
        lengthMm: 1000,
        endCondition: 'toString',
      }),
    RangeError,
  );
  assert.throws(
    () =>
      computeEulerBuckling({
        youngsModulusMPa: 200_000,
        momentOfInertiaMm4: 100_000,
        lengthMm: 1000,
        areaMm2: 0,
      }),
    RangeError,
  );
});
