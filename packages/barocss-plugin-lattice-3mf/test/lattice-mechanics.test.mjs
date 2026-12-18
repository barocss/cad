import assert from 'node:assert/strict';
import test from 'node:test';
import {
  GIBSON_ASHBY_MODELS,
  computeEffectiveMassKg,
  computeRelativeDensity,
  estimateEffectiveModulusMPa,
  estimateEffectiveYieldStrengthMPa,
} from '../src/lattice-mechanics.ts';

function assertClose(actual, expected, tolerance = 1e-9) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `Expected ${actual} to be within ${tolerance} of ${expected}`,
  );
}

test('computeRelativeDensity and computeEffectiveMassKg convert volumes accurately', () => {
  const rel = computeRelativeDensity(250_000, 1_000_000);
  assertClose(rel, 0.25);
  assertClose(computeEffectiveMassKg(1_000_000, 4430, rel), 4.43 * 0.25);
  assert.equal(computeRelativeDensity(0, 1000), 0);
});

test('Gibson-Ashby estimators scale stiffness and strength across topologies', () => {
  const eBcc = estimateEffectiveModulusMPa(100_000, 0.2, 'bcc-strut');
  const expectedBcc = 100_000 * GIBSON_ASHBY_MODELS['bcc-strut'].cModulus * 0.2 ** 2;
  assertClose(eBcc, expectedBcc);

  const eOctet = estimateEffectiveModulusMPa(100_000, 0.2, 'octet-truss');
  assert.ok(eOctet > eBcc);

  const sGyroid = estimateEffectiveYieldStrengthMPa(800, 0.3, 'gyroid');
  const expectedGyroid =
    800 * GIBSON_ASHBY_MODELS.gyroid.cStrength * 0.3 ** GIBSON_ASHBY_MODELS.gyroid.nStrength;
  assertClose(sGyroid, expectedGyroid);
});

test('validation rejects invalid volume fractions, densities, and unknown topologies', () => {
  assert.throws(() => computeRelativeDensity(1200, 1000), RangeError);
  assert.throws(() => computeRelativeDensity(-1, 1000), RangeError);
  assert.throws(() => estimateEffectiveModulusMPa(1000, 0, 'gyroid'), RangeError);
  assert.throws(() => estimateEffectiveModulusMPa(1000, 1.1, 'gyroid'), RangeError);
  assert.throws(() => estimateEffectiveYieldStrengthMPa(500, 0.2, 'toString'), RangeError);
  assert.throws(() => computeEffectiveMassKg(1000, 0, 0.2), RangeError);
});
