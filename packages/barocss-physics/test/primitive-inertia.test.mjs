import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyParallelAxisShift,
  computeBoxInertia,
  computeHollowCylinderInertia,
  computeSolidCylinderInertia,
  computeSolidSphereInertia,
} from '../src/primitive-inertia.ts';

function assertClose(actual, expected, tolerance = 1e-9) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `Expected ${actual} to be within ${tolerance} of ${expected}`,
  );
}

test('primitive inertia formulas match analytical center-of-mass values', () => {
  const box = computeBoxInertia(12, 2, 3, 4);
  assertClose(box.ixx, 25);
  assertClose(box.iyy, 20);
  assertClose(box.izz, 13);

  const cyl = computeSolidCylinderInertia(6, 2, 4);
  assertClose(cyl.izz, 12);
  assertClose(cyl.ixx, 14);
  assertClose(cyl.iyy, 14);

  const hollow = computeHollowCylinderInertia(4, 3, 1, 2);
  assertClose(hollow.izz, 20);
  assertClose(hollow.ixx, (4 * (3 * 10 + 4)) / 12);

  const sphere = computeSolidSphereInertia(5, 3);
  assertClose(sphere.ixx, 18);
  assertClose(sphere.iyy, 18);
  assertClose(sphere.izz, 18);
});

test('applyParallelAxisShift shifts diagonal and product inertia terms', () => {
  const base = { ...computeSolidSphereInertia(2, 1), ixy: 0, iyz: 0, izx: 0 };
  const shifted = applyParallelAxisShift(base, 2, [3, 4, 0]);
  assertClose(shifted.ixx, base.ixx + 2 * 16);
  assertClose(shifted.iyy, base.iyy + 2 * 9);
  assertClose(shifted.izz, base.izz + 2 * 25);
  assertClose(shifted.ixy, -24);
  assertClose(shifted.iyz, 0);
  assertClose(shifted.izx, 0);
});

test('validation rejects non-positive mass/dimensions and innerRadius >= outerRadius', () => {
  assert.throws(() => computeBoxInertia(0, 1, 1, 1), RangeError);
  assert.throws(() => computeHollowCylinderInertia(2, 2, 2, 5), RangeError);
  assert.throws(() => computeSolidSphereInertia(1, Number.NaN), RangeError);
  assert.throws(
    () =>
      applyParallelAxisShift(
        { ixx: 1, iyy: 1, izz: 1, ixy: 0, iyz: 0, izx: 0 },
        -1,
        [1, 0, 0],
      ),
    RangeError,
  );
});
