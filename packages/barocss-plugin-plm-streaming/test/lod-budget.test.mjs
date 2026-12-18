import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeScreenCoverageRatio,
  estimateMeshMemoryBytes,
  fitBudgetCount,
  selectLodLevel,
} from '../src/lod-budget.ts';

function assertClose(actual, expected, tolerance = 1e-9) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `Expected ${actual} to be within ${tolerance} of ${expected}`,
  );
}

test('computeScreenCoverageRatio and selectLodLevel choose expected LOD indices', () => {
  // At 90 deg vertical FOV, half-height at distance 10 is 10.
  assertClose(computeScreenCoverageRatio(5, 10, Math.PI / 2), 0.5);
  assert.equal(selectLodLevel(0.6, [0.5, 0.25, 0.1]), 0);
  assert.equal(selectLodLevel(0.3, [0.5, 0.25, 0.1]), 1);
  assert.equal(selectLodLevel(0.05, [0.5, 0.25, 0.1]), 3);
});

test('estimateMeshMemoryBytes and fitBudgetCount compute GPU memory budgets', () => {
  assert.equal(estimateMeshMemoryBytes(100, 60), 60 * 24 + 100 * 3 * 4);
  assert.equal(
    estimateMeshMemoryBytes(100, 60, { positionBytes: 12, normalBytes: 0, indexBytes: 2 }),
    60 * 12 + 100 * 3 * 2,
  );
  assert.equal(fitBudgetCount([10, 20, 30, 40], 55), 2);
  assert.equal(fitBudgetCount([10, 20], 100), 2);
  assert.equal(fitBudgetCount([], 100), 0);
});

test('validation rejects invalid FOV, unsorted thresholds, negative counts, and bad costs', () => {
  assert.throws(() => computeScreenCoverageRatio(1, 0, Math.PI / 3), RangeError);
  assert.throws(() => computeScreenCoverageRatio(1, 10, Math.PI), RangeError);
  assert.throws(() => selectLodLevel(0.2, [0.2, 0.5]), RangeError);
  assert.throws(() => estimateMeshMemoryBytes(1.5, 10), RangeError);
  assert.throws(() => fitBudgetCount([5, -1], 10), RangeError);
});
