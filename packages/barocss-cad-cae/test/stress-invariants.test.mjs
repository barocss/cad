import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeHydrostaticStress,
  computePlaneStressPrincipal,
  computeSafetyFactor,
  computeVonMisesStress,
} from '../src/stress-invariants.ts';

function assertClose(actual, expected, tolerance = 1e-9) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `Expected ${actual} to be within ${tolerance} of ${expected}`,
  );
}

test('computeVonMisesStress matches uniaxial, pure shear, and hydrostatic states', () => {
  assertClose(computeVonMisesStress({ xx: 120, yy: 0, zz: 0, xy: 0, yz: 0, zx: 0 }), 120);
  assertClose(
    computeVonMisesStress({ xx: 0, yy: 0, zz: 0, xy: 100, yz: 0, zx: 0 }),
    Math.sqrt(3) * 100,
  );
  assertClose(computeVonMisesStress({ xx: 50, yy: 50, zz: 50, xy: 0, yz: 0, zx: 0 }), 0);
  assertClose(computeHydrostaticStress({ xx: 30, yy: 60, zz: 90, xy: 10, yz: 0, zx: 0 }), 60);
});

test('computePlaneStressPrincipal matches Mohr circle analytical results', () => {
  const res = computePlaneStressPrincipal(80, 20, 40);
  assertClose(res.sigma1, 100);
  assertClose(res.sigma2, 0);
  assertClose(res.maxShear, 50);
});

test('computeSafetyFactor handles positive, zero, and invalid inputs', () => {
  assertClose(computeSafetyFactor(276, 138), 2);
  assert.equal(computeSafetyFactor(276, 0), Number.POSITIVE_INFINITY);
  assert.throws(() => computeSafetyFactor(0, 100), RangeError);
  assert.throws(() => computeSafetyFactor(276, -1), RangeError);
  assert.throws(() => computeVonMisesStress({ xx: Number.NaN, yy: 0, zz: 0, xy: 0, yz: 0, zx: 0 }), RangeError);
  assert.throws(() => computePlaneStressPrincipal(0, Number.POSITIVE_INFINITY, 0), RangeError);
});
