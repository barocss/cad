import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assessFacetOverhang,
  estimateLayerCount,
} from '../src/print-overhang.ts';

function assertClose(actual, expected, tolerance = 1e-6) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `Expected ${actual} to be within ${tolerance} of ${expected}`,
  );
}

test('estimateLayerCount rounds up partial top layer', () => {
  assert.equal(estimateLayerCount(10, 0.2), 50);
  assert.equal(estimateLayerCount(10.01, 0.2), 51);
});

test('assessFacetOverhang classifies upward, vertical, 45-degree, and ceiling facets', () => {
  const upward = assessFacetOverhang(0.8, 45, 0.2);
  assert.equal(upward.requiresSupport, false);
  assert.equal(upward.overhangAngleFromVerticalDeg, 0);
  assertClose(upward.stairstepHeightMm, 0.16);

  const vertical = assessFacetOverhang(0);
  assert.equal(vertical.requiresSupport, false);
  assertClose(vertical.overhangAngleFromVerticalDeg, 0);
  assertClose(vertical.angleFromBuildPlateDeg, 90);
  assert.equal(vertical.stairstepHeightMm, null);

  const exact45 = assessFacetOverhang(-Math.SQRT1_2, 45);
  assertClose(exact45.overhangAngleFromVerticalDeg, 45);
  assertClose(exact45.angleFromBuildPlateDeg, 45);
  assert.equal(exact45.requiresSupport, false);

  const steep = assessFacetOverhang(-0.8660254037844386, 45, 0.2);
  assertClose(steep.overhangAngleFromVerticalDeg, 60);
  assertClose(steep.angleFromBuildPlateDeg, 30);
  assert.equal(steep.requiresSupport, true);
  assertClose(steep.stairstepHeightMm, 0.2 * 0.8660254037844386);
});

test('validation rejects invalid normalZ, angle threshold, and layer heights', () => {
  assert.throws(() => estimateLayerCount(0, 0.2), RangeError);
  assert.throws(() => estimateLayerCount(10, -0.2), RangeError);
  assert.throws(() => assessFacetOverhang(-1.1), RangeError);
  assert.throws(() => assessFacetOverhang(-0.5, 90), RangeError);
  assert.throws(() => assessFacetOverhang(-0.5, 45, 0), RangeError);
});
