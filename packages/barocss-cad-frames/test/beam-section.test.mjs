import test from 'node:test';
import assert from 'node:assert/strict';

import {
  computeCircularSection,
  computeHollowCircularSection,
  computeHollowRectSection,
  computeRectangularSection,
  computeSimplySupportedDeflection,
} from '../src/beam-section.ts';

function assertClose(actual, expected, tolerance = 1e-6) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `Expected ${actual} to be within ${tolerance} of ${expected}`,
  );
}

test('computeRectangularSection and computeHollowRectSection match closed-form formulas', () => {
  const solid = computeRectangularSection(50, 100);
  assertClose(solid.areaMm2, 5000);
  assertClose(solid.momentOfInertiaXMm4, (50 * 100 ** 3) / 12);
  assertClose(solid.sectionModulusXMm3, (50 * 100 ** 2) / 6);
  assertClose(solid.radiusOfGyrationXMm, Math.sqrt(solid.momentOfInertiaXMm4 / 5000));

  const tube = computeHollowRectSection(50, 100, 5);
  assertClose(tube.areaMm2, 50 * 100 - 40 * 90);
  assertClose(tube.momentOfInertiaXMm4, (50 * 100 ** 3 - 40 * 90 ** 3) / 12);
  assertClose(tube.sectionModulusXMm3, tube.momentOfInertiaXMm4 / 50);
  assertClose(tube.radiusOfGyrationXMm, Math.sqrt(tube.momentOfInertiaXMm4 / tube.areaMm2));
});

test('computeCircularSection and computeHollowCircularSection match closed-form formulas', () => {
  const solid = computeCircularSection(40);
  assertClose(solid.areaMm2, (Math.PI / 4) * 1600);
  assertClose(solid.momentOfInertiaXMm4, (Math.PI / 64) * 40 ** 4);
  assertClose(solid.sectionModulusXMm3, (Math.PI / 32) * 40 ** 3);
  assertClose(solid.radiusOfGyrationXMm, 10);

  const pipe = computeHollowCircularSection(60, 5);
  assertClose(pipe.areaMm2, (Math.PI / 4) * (60 ** 2 - 50 ** 2));
  assertClose(pipe.momentOfInertiaXMm4, (Math.PI / 64) * (60 ** 4 - 50 ** 4));
  assertClose(pipe.sectionModulusXMm3, pipe.momentOfInertiaXMm4 / 30);
});

test('computeSimplySupportedDeflection handles center-point and uniform loads', () => {
  const section = computeHollowRectSection(50, 100, 4);
  const point = computeSimplySupportedDeflection({
    loadN: 5000,
    spanMm: 2000,
    youngsModulusMPa: 200_000,
    momentOfInertiaMm4: section.momentOfInertiaXMm4,
    loadType: 'center-point',
  });
  const uniform = computeSimplySupportedDeflection({
    loadN: 5000,
    spanMm: 2000,
    youngsModulusMPa: 200_000,
    momentOfInertiaMm4: section.momentOfInertiaXMm4,
    loadType: 'uniform',
  });

  const expectedPoint = (5000 * 2000 ** 3) / (48 * 200_000 * section.momentOfInertiaXMm4);
  assertClose(point, expectedPoint);
  assertClose(uniform / point, (5 / 384) / (1 / 48));
});

test('validation rejects invalid dimensions, wall thickness, and non-finite inputs', () => {
  assert.throws(() => computeRectangularSection(0, 100), RangeError);
  assert.throws(() => computeHollowRectSection(40, 80, 20), RangeError);
  assert.throws(() => computeHollowCircularSection(50, 25), RangeError);
  assert.throws(() => computeCircularSection(Number.NaN), RangeError);
  assert.throws(
    () =>
      computeSimplySupportedDeflection({
        loadN: -100,
        spanMm: 1000,
        youngsModulusMPa: 200_000,
        momentOfInertiaMm4: 1e6,
        loadType: 'center-point',
      }),
    RangeError,
  );
});
