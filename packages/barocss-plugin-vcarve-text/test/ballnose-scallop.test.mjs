import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeBallNoseEffectiveRadiusMm,
  computeBallNoseScallopHeightMm,
  computeBallNoseStepoverMm,
} from '../src/ballnose-scallop.ts';

function assertClose(actual, expected, tolerance = 1e-9) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `Expected ${actual} to be within ${tolerance} of ${expected}`,
  );
}

test('scallop height and stepover are exact inverses', () => {
  const radius = 3;
  const stepover = 1.2;
  const height = computeBallNoseScallopHeightMm(radius, stepover);
  assertClose(height, 3 - Math.sqrt(9 - 0.36));
  assertClose(computeBallNoseStepoverMm(radius, height), stepover);
  assert.equal(computeBallNoseScallopHeightMm(radius, 0), 0);
  assertClose(computeBallNoseScallopHeightMm(radius, 6), 3);
});

test('computeBallNoseEffectiveRadiusMm matches chord geometry and saturates at tool radius', () => {
  assert.equal(computeBallNoseEffectiveRadiusMm(3, 0), 0);
  assertClose(computeBallNoseEffectiveRadiusMm(3, 1.5), Math.sqrt(9 - 2.25));
  assert.equal(computeBallNoseEffectiveRadiusMm(3, 3), 3);
  assert.equal(computeBallNoseEffectiveRadiusMm(3, 5), 3);
});

test('validation rejects non-finite, negative, and out-of-range inputs', () => {
  assert.throws(() => computeBallNoseScallopHeightMm(0, 1), RangeError);
  assert.throws(() => computeBallNoseScallopHeightMm(3, 6.1), RangeError);
  assert.throws(() => computeBallNoseStepoverMm(3, -0.01), RangeError);
  assert.throws(() => computeBallNoseStepoverMm(3, 3.1), RangeError);
  assert.throws(() => computeBallNoseEffectiveRadiusMm(Number.NaN, 1), RangeError);
});
