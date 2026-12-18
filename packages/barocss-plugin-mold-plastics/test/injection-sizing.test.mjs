import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeClampForce,
  computeCoolingTimeSeconds,
} from '../src/injection-sizing.ts';

function assertClose(actual, expected, tolerance = 1e-6) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `Expected ${actual} to be within ${tolerance} of ${expected}`,
  );
}

test('computeClampForce calculates nominal force, safe force, and metric tonnes', () => {
  const res = computeClampForce({
    projectedAreaMm2: 10_000,
    cavityPressureMPa: 40,
  });

  assertClose(res.projectedAreaCm2, 100);
  assertClose(res.nominalForceKn, 400);
  assertClose(res.recommendedForceKn, 460);
  assertClose(res.recommendedTonnes, 460 / 9.80665);
});

test('computeClampForce honors custom safety factor and rejects invalid inputs', () => {
  const res = computeClampForce({
    projectedAreaMm2: 5000,
    cavityPressureMPa: 50,
    safetyFactor: 1.25,
  });
  assertClose(res.nominalForceKn, 250);
  assertClose(res.recommendedForceKn, 312.5);

  assert.throws(
    () =>
      computeClampForce({
        projectedAreaMm2: 0,
        cavityPressureMPa: 40,
      }),
    RangeError,
  );
  assert.throws(
    () =>
      computeClampForce({
        projectedAreaMm2: 5000,
        cavityPressureMPa: 40,
        safetyFactor: 0.9,
      }),
    RangeError,
  );
});

test('computeCoolingTimeSeconds follows 1D slab conduction formula and validates temperature order', () => {
  const tc = computeCoolingTimeSeconds({
    wallThicknessMm: 2.5,
    thermalDiffusivityMm2PerS: 0.1,
    meltTempC: 240,
    moldTempC: 60,
    ejectTempC: 90,
  });
  const expected =
    (2.5 ** 2 / (Math.PI ** 2 * 0.1)) * Math.log((4 / Math.PI) * ((240 - 60) / (90 - 60)));
  assertClose(tc, expected);
  assert.ok(tc > 0);

  assert.throws(
    () =>
      computeCoolingTimeSeconds({
        wallThicknessMm: 2.5,
        thermalDiffusivityMm2PerS: 0.1,
        meltTempC: 240,
        moldTempC: 60,
        ejectTempC: 60,
      }),
    RangeError,
  );
  assert.throws(
    () =>
      computeCoolingTimeSeconds({
        wallThicknessMm: 2.5,
        thermalDiffusivityMm2PerS: 0.1,
        meltTempC: 240,
        moldTempC: 60,
        ejectTempC: 250,
      }),
    RangeError,
  );
});
