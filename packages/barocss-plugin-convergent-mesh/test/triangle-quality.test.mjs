import assert from 'node:assert/strict';
import test from 'node:test';
import { computeTriangleArea, computeTriangleQuality } from '../src/triangle-quality.ts';

function assertClose(actual, expected, tolerance = 1e-6) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `Expected ${actual} to be within ${tolerance} of ${expected}`,
  );
}

test('computeTriangleQuality returns aspectRatio 1 and 60-deg angles for equilateral triangle', () => {
  const s = Math.sqrt(3) / 2;
  const q = computeTriangleQuality([0, 0, 0], [1, 0, 0], [0.5, s, 0]);
  assert.equal(q.isDegenerate, false);
  assertClose(q.area, Math.sqrt(3) / 4);
  assertClose(q.aspectRatio, 1.0);
  assertClose(q.minAngleDeg, 60);
  assertClose(q.maxAngleDeg, 60);
});

test('computeTriangleQuality identifies right and degenerate triangles accurately', () => {
  const right = computeTriangleQuality([0, 0, 0], [3, 0, 0], [0, 4, 0]);
  assert.equal(right.isDegenerate, false);
  assertClose(right.area, 6);
  assertClose(right.maxAngleDeg, 90);
  assertClose(right.minAngleDeg, Math.atan2(3, 4) * (180 / Math.PI));
  assert.ok(right.aspectRatio > 1);

  const collinear = computeTriangleQuality([0, 0, 0], [1, 0, 0], [2, 0, 0]);
  assert.equal(collinear.isDegenerate, true);
  assert.equal(collinear.area, 0);
  assert.equal(collinear.aspectRatio, Number.POSITIVE_INFINITY);
});

test('validation rejects non-finite coordinates and negative areaEps', () => {
  assert.throws(() => computeTriangleArea([Number.NaN, 0, 0], [1, 0, 0], [0, 1, 0]), RangeError);
  assert.throws(() => computeTriangleQuality([0, 0, 0], [1, 0, 0], [0, 1, 0], -1), RangeError);
});
