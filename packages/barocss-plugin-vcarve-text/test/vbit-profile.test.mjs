import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeVBitCrossSectionArea,
  computeVBitCutDepth,
  computeVBitCutWidth,
  computeVBitStepoverDepths,
} from '../src/vbit-profile.ts';

function assertClose(actual, expected, tolerance = 1e-9) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `Expected ${actual} to be within ${tolerance} of ${expected}`,
  );
}

test('computeVBitCutWidth, computeVBitCutDepth, and area match 90-deg and 60-deg geometry', () => {
  // 90-deg V-bit: width = 2 * depth, area = depth^2
  assertClose(computeVBitCutWidth(3, 90), 6);
  assertClose(computeVBitCutDepth(6, 90), 3);
  assertClose(computeVBitCrossSectionArea(3, 90), 9);

  // 60-deg V-bit: inverse round-trip
  const width60 = computeVBitCutWidth(4, 60);
  assertClose(computeVBitCutDepth(width60, 60), 4);
  assertClose(computeVBitCutWidth(0, 60), 0);
});

test('computeVBitStepoverDepths partitions target depth into equal passes', () => {
  const depths = computeVBitStepoverDepths(5, 2);
  assert.equal(depths.length, 3);
  assertClose(depths[0], 5 / 3);
  assertClose(depths[1], (5 * 2) / 3);
  assert.equal(depths[2], 5);

  assert.deepEqual(computeVBitStepoverDepths(1.5, 2), [1.5]);
});

test('validation rejects invalid angles, negative depths, and non-positive pass sizes', () => {
  assert.throws(() => computeVBitCutWidth(2, 0), RangeError);
  assert.throws(() => computeVBitCutWidth(2, 180), RangeError);
  assert.throws(() => computeVBitCutDepth(-1, 60), RangeError);
  assert.throws(() => computeVBitStepoverDepths(0, 1), RangeError);
  assert.throws(() => computeVBitStepoverDepths(5, -1), RangeError);
});
