import test from 'node:test';
import assert from 'node:assert/strict';

import {
  LENGTH_UNIT_TO_MM,
  convertLength,
  convertPoint3,
  getLengthScaleFactor,
  isLengthUnit,
  normalizeLengthToMm,
  scaleBoundingBox,
} from '../src/unit-conversion.ts';

function assertClose(actual, expected, tolerance = 1e-9) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `Expected ${actual} to be within ${tolerance} of ${expected}`,
  );
}

test('isLengthUnit validates supported unit literals', () => {
  for (const unit of ['mm', 'cm', 'm', 'in', 'ft', 'mil']) {
    assert.equal(isLengthUnit(unit), true);
  }
  assert.equal(isLengthUnit('km'), false);
  assert.equal(isLengthUnit('toString'), false);
  assert.equal(LENGTH_UNIT_TO_MM.in, 25.4);
});

test('convertLength and normalizeLengthToMm return exact identity for identical units', () => {
  assert.equal(getLengthScaleFactor('mm', 'mm'), 1);
  assert.equal(convertLength(123.456, 'mm', 'mm'), 123.456);
  assert.equal(normalizeLengthToMm(42.5, 'mm'), 42.5);
  assert.equal(getLengthScaleFactor('in', 'in'), 1);
  assert.equal(convertLength(2.5, 'in', 'in'), 2.5);
});

test('convertLength converts accurately between metric and imperial units', () => {
  assertClose(convertLength(1, 'in', 'mm'), 25.4);
  assertClose(convertLength(1, 'ft', 'in'), 12);
  assertClose(convertLength(1000, 'mil', 'in'), 1);
  assertClose(convertLength(2.5, 'm', 'cm'), 250);
  assertClose(normalizeLengthToMm(3, 'm'), 3000);
  assertClose(normalizeLengthToMm(2, 'in'), 50.8);
});

test('convertPoint3 and scaleBoundingBox scale coordinates without mutating inputs', () => {
  const pt = [1, 2, 3];
  const converted = convertPoint3(pt, 'in', 'mm');
  assertClose(converted[0], 25.4);
  assertClose(converted[1], 50.8);
  assertClose(converted[2], 76.2);
  assert.deepEqual(pt, [1, 2, 3]);

  const box = { min: [-1, 0, 2], max: [4, 5, 6] };
  const scaled = scaleBoundingBox(box, 'cm', 'mm');
  assert.deepEqual(scaled, { min: [-10, 0, 20], max: [40, 50, 60] });
  assert.deepEqual(box, { min: [-1, 0, 2], max: [4, 5, 6] });
});

test('validation rejects non-finite numbers and unsupported units', () => {
  assert.throws(() => convertLength(Number.NaN, 'mm', 'in'), RangeError);
  assert.throws(() => convertLength(Number.POSITIVE_INFINITY, 'in', 'mm'), RangeError);
  assert.throws(() => convertLength(10, 'yd', 'mm'), RangeError);
  assert.throws(() => getLengthScaleFactor('mm', 'px'), RangeError);
  assert.throws(() => convertPoint3([0, Number.NaN, 1], 'mm', 'm'), RangeError);
});

test('#5369 convertLength, convertPoint3, and scaleBoundingBox throw RangeError on finite overflow', () => {
  assert.throws(() => convertLength(1e308, 'm', 'mm'), RangeError);
  assert.throws(() => convertLength(-1e308, 'm', 'mm'), RangeError);
  assert.throws(() => normalizeLengthToMm(1e308, 'm'), RangeError);
  assert.throws(() => convertPoint3([1e308, 0, 0], 'm', 'mm'), RangeError);
  assert.throws(() => convertPoint3([0, -1e308, 0], 'ft', 'mil'), RangeError);
  assert.throws(
    () => scaleBoundingBox({ min: [0, 0, 0], max: [0, 0, 1e308] }, 'm', 'mm'),
    RangeError,
  );
  // Identity conversion of large finite values does not overflow and stays exact.
  assert.equal(convertLength(1e308, 'mm', 'mm'), 1e308);
  assert.deepEqual(convertPoint3([1e308, -1e308, 0], 'mm', 'mm'), [1e308, -1e308, 0]);
});
