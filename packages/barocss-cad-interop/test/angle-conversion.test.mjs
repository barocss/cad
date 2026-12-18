import assert from 'node:assert/strict';
import test from 'node:test';
import {
  convertAngle,
  isAngleUnit,
  normalizeAngleDeg,
  shortestSignedAngleDeltaDeg,
} from '../src/angle-conversion.ts';

function assertClose(actual, expected, tolerance = 1e-9) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `Expected ${actual} to be within ${tolerance} of ${expected}`,
  );
}

test('isAngleUnit validates supported unit literals', () => {
  for (const unit of ['deg', 'rad', 'grad', 'arcmin', 'arcsec']) {
    assert.equal(isAngleUnit(unit), true);
  }
  assert.equal(isAngleUnit('turn'), false);
  assert.equal(isAngleUnit('toString'), false);
});

test('convertAngle returns exact identity for matching units and converts accurately', () => {
  assert.equal(convertAngle(45.123, 'deg', 'deg'), 45.123);
  assert.equal(convertAngle(1.5, 'rad', 'rad'), 1.5);
  assertClose(convertAngle(Math.PI, 'rad', 'deg'), 180);
  assertClose(convertAngle(100, 'grad', 'deg'), 90);
  assertClose(convertAngle(60, 'arcmin', 'deg'), 1);
  assertClose(convertAngle(3600, 'arcsec', 'deg'), 1);
});

test('normalizeAngleDeg and shortestSignedAngleDeltaDeg handle wrap-around correctly', () => {
  assertClose(normalizeAngleDeg(-90, '0-360'), 270);
  assertClose(normalizeAngleDeg(450, '0-360'), 90);
  assertClose(normalizeAngleDeg(180, '-180-180'), -180);
  assertClose(normalizeAngleDeg(270, '-180-180'), -90);
  assertClose(shortestSignedAngleDeltaDeg(350, 10), 20);
  assertClose(shortestSignedAngleDeltaDeg(10, 350), -20);
});

test('validation rejects non-finite numbers and unsupported units', () => {
  assert.throws(() => convertAngle(Number.NaN, 'deg', 'rad'), RangeError);
  assert.throws(() => convertAngle(90, 'deg', 'turn'), RangeError);
  assert.throws(() => normalizeAngleDeg(Number.POSITIVE_INFINITY), RangeError);
  assert.throws(() => shortestSignedAngleDeltaDeg(0, Number.NaN), RangeError);
});
