import assert from 'node:assert/strict';
import test from 'node:test';
import {
  NUT_FACTORS,
  computeBoltAxialStressMPa,
  computeBoltPreloadN,
  computeTensileStressAreaMm2,
  computeTighteningTorqueNm,
} from '../src/bolt-torque.ts';

function assertClose(actual, expected, tolerance = 1e-6) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `Expected ${actual} to be within ${tolerance} of ${expected}`,
  );
}

test('computeTighteningTorqueNm and computeBoltPreloadN are exact inverses', () => {
  const torque = computeTighteningTorqueNm(10, 25_000, NUT_FACTORS.drySteel);
  assertClose(torque, 50);
  assertClose(computeBoltPreloadN(torque, 10, NUT_FACTORS.drySteel), 25_000);
});

test('computeTensileStressAreaMm2 and computeBoltAxialStressMPa match ISO M10x1.5', () => {
  const area = computeTensileStressAreaMm2(10, 1.5);
  assertClose(area, 57.9896, 1e-3);
  assertClose(computeBoltAxialStressMPa(28_994.8, area), 500, 1e-1);
});

test('validation rejects non-positive inputs and oversized pitch', () => {
  assert.throws(() => computeTighteningTorqueNm(0, 1000), RangeError);
  assert.throws(() => computeBoltPreloadN(10, 10, 0), RangeError);
  assert.throws(() => computeTensileStressAreaMm2(4, 5), RangeError);
  assert.throws(() => computeBoltAxialStressMPa(1000, Number.NaN), RangeError);
});

test('computeTighteningTorqueNm and computeBoltPreloadN support options-object overloads identically', () => {
  const posTorque = computeTighteningTorqueNm(10, 25_000, NUT_FACTORS.lubricated);
  const optTorque = computeTighteningTorqueNm({
    nominalDiameterMm: 10,
    preloadN: 25_000,
    nutFactorK: NUT_FACTORS.lubricated,
  });
  assertClose(optTorque, posTorque);

  const posPreload = computeBoltPreloadN(optTorque, 10, NUT_FACTORS.lubricated);
  const optPreload = computeBoltPreloadN({
    torqueNm: optTorque,
    nominalDiameterMm: 10,
    nutFactorK: NUT_FACTORS.lubricated,
  });
  assertClose(optPreload, posPreload);

  assert.throws(() => computeTighteningTorqueNm(null), RangeError);
  assert.throws(() => computeTighteningTorqueNm({ nominalDiameterMm: 10, preloadN: 25_000 }, 25_000), /not both/);
  assert.throws(() => computeBoltPreloadN(null), RangeError);
  assert.throws(() => computeBoltPreloadN({ torqueNm: 50, nominalDiameterMm: 10 }, 10), /not both/);

  const poisonedTorque = JSON.parse('{"nominalDiameterMm":10,"preloadN":25000,"__proto__":{"polluted":true}}');
  const poisonedPreload = JSON.parse('{"torqueNm":50,"nominalDiameterMm":10,"constructor":{"polluted":true}}');
  assert.throws(() => computeTighteningTorqueNm(poisonedTorque), /forbidden property key/);
  assert.throws(() => computeBoltPreloadN(poisonedPreload), /forbidden property key/);
});
