import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeBeltDriveGeometry,
  computeOpenBeltLengthMm,
} from '../src/belt-drive.ts';

function assertClose(actual, expected, tolerance = 1e-6) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `Expected ${actual} to be within ${tolerance} of ${expected}`,
  );
}

test('equal pulleys give L = 2*C + pi*D and 180 degree wrap angles', () => {
  const input = {
    driverPitchDiameterMm: 100,
    drivenPitchDiameterMm: 100,
    centerDistanceMm: 300,
  };
  const len = computeOpenBeltLengthMm(input);
  assertClose(len, 600 + 100 * Math.PI);

  const geo = computeBeltDriveGeometry(input);
  assertClose(geo.beltLengthMm, len);
  assertClose(geo.speedRatio, 1);
  assertClose(geo.driverWrapAngleDeg, 180);
  assertClose(geo.drivenWrapAngleDeg, 180);
});

test('unequal pulleys compute exact wrap angles summing to 360 degrees', () => {
  const input = {
    driverPitchDiameterMm: 80,
    drivenPitchDiameterMm: 200,
    centerDistanceMm: 400,
  };
  const geo = computeBeltDriveGeometry(input);
  const alpha = Math.asin(120 / 800);
  const expectedLen =
    2 * Math.sqrt(400 ** 2 - 60 ** 2) + 0.5 * Math.PI * 280 + 120 * alpha;

  assertClose(geo.beltLengthMm, expectedLen);
  assertClose(geo.speedRatio, 2.5);
  assertClose(geo.driverWrapAngleRad, Math.PI - 2 * alpha);
  assertClose(geo.drivenWrapAngleRad, Math.PI + 2 * alpha);
  assertClose(geo.driverWrapAngleDeg + geo.drivenWrapAngleDeg, 360);
});

test('validation rejects overlapping pulleys and non-positive values', () => {
  assert.throws(
    () =>
      computeOpenBeltLengthMm({
        driverPitchDiameterMm: 100,
        drivenPitchDiameterMm: 100,
        centerDistanceMm: 100,
      }),
    RangeError,
  );
  assert.throws(
    () =>
      computeBeltDriveGeometry({
        driverPitchDiameterMm: -50,
        drivenPitchDiameterMm: 100,
        centerDistanceMm: 300,
      }),
    RangeError,
  );
  assert.throws(
    () =>
      computeBeltDriveGeometry({
        driverPitchDiameterMm: Number.NaN,
        drivenPitchDiameterMm: 100,
        centerDistanceMm: 300,
      }),
    RangeError,
  );
});
