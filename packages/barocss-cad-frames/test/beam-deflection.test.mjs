import assert from 'node:assert/strict';
import test from 'node:test';
import { computeBeamDeflection } from '../src/beam-deflection.ts';

function assertClose(actual, expected, tolerance = 1e-6) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `Expected ${actual} to be within ${tolerance} of ${expected}`,
  );
}

test('computeBeamDeflection matches cantilever end-load closed form', () => {
  const res = computeBeamDeflection({
    supportCase: 'cantilever-end-load',
    lengthMm: 1000,
    youngsModulusMPa: 200_000,
    momentOfInertiaMm4: 500_000,
    loadN: 1000,
    sectionModulusMm3: 20_000,
  });

  const EI = 200_000 * 500_000;
  assertClose(res.maxDeflectionMm, (1000 * 1000 ** 3) / (3 * EI));
  assertClose(res.maxBendingMomentNmm, 1_000_000);
  assertClose(res.maxBendingStressMPa, 50);
  assertClose(res.maxSlopeRad, (1000 * 1000 ** 2) / (2 * EI));
});

test('computeBeamDeflection covers simply-supported and fixed-fixed cases', () => {
  const base = {
    lengthMm: 2000,
    youngsModulusMPa: 200_000,
    momentOfInertiaMm4: 1_000_000,
    loadN: 4000,
  };
  const EI = base.youngsModulusMPa * base.momentOfInertiaMm4;

  const ssCenter = computeBeamDeflection({ ...base, supportCase: 'simply-supported-center-load' });
  assertClose(ssCenter.maxDeflectionMm, (4000 * 2000 ** 3) / (48 * EI));
  assertClose(ssCenter.maxBendingMomentNmm, (4000 * 2000) / 4);
  assert.equal(ssCenter.maxBendingStressMPa, null);

  const ssUniform = computeBeamDeflection({ ...base, supportCase: 'simply-supported-uniform' });
  assertClose(ssUniform.maxDeflectionMm, (5 * 4000 * 2000 ** 3) / (384 * EI));
  assertClose(ssUniform.maxBendingMomentNmm, (4000 * 2000) / 8);

  const ffUniform = computeBeamDeflection({ ...base, supportCase: 'fixed-fixed-uniform' });
  assertClose(ffUniform.maxDeflectionMm, (4000 * 2000 ** 3) / (384 * EI));
  assertClose(ffUniform.maxBendingMomentNmm, (4000 * 2000) / 12);
  assert.equal(ffUniform.maxSlopeRad, 0);
});

test('computeBeamDeflection rejects invalid support cases and non-positive inputs', () => {
  assert.throws(
    () =>
      computeBeamDeflection({
        supportCase: 'invalid',
        lengthMm: 1000,
        youngsModulusMPa: 200_000,
        momentOfInertiaMm4: 500_000,
        loadN: 1000,
      }),
    RangeError,
  );
  assert.throws(
    () =>
      computeBeamDeflection({
        supportCase: 'simply-supported-uniform',
        lengthMm: 1000,
        youngsModulusMPa: 200_000,
        momentOfInertiaMm4: 0,
        loadN: 1000,
      }),
    RangeError,
  );
  assert.throws(
    () =>
      computeBeamDeflection({
        supportCase: 'cantilever-end-load',
        lengthMm: 1000,
        youngsModulusMPa: 200_000,
        momentOfInertiaMm4: 500_000,
        loadN: 1000,
        sectionModulusMm3: -10,
      }),
    RangeError,
  );
});
