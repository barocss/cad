import assert from 'node:assert/strict';
import test from 'node:test';
import {
  RECOMMENDED_MIN_DRAFT_DEG,
  checkMinimumDraftAngle,
  computeDraftAngleDeg,
  computeDraftRunMm,
  computeTaperedWallTipThicknessMm,
} from '../src/draft-angle-sizing.ts';

function assertClose(actual, expected, tolerance = 1e-9) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `Expected ${actual} to be within ${tolerance} of ${expected}`,
  );
}

test('computeDraftRunMm and computeDraftAngleDeg are exact inverses', () => {
  const run = computeDraftRunMm(50, 2);
  assertClose(run, 50 * Math.tan((2 * Math.PI) / 180));
  assertClose(computeDraftAngleDeg(50, run), 2);
  assert.equal(computeDraftRunMm(25, 0), 0);
});

test('computeTaperedWallTipThicknessMm handles two-sided and one-sided taper', () => {
  const run = computeDraftRunMm(20, 1.5);
  assertClose(computeTaperedWallTipThicknessMm(3, 20, 1.5, true), 3 - 2 * run);
  assertClose(computeTaperedWallTipThicknessMm(3, 20, 1.5, false), 3 - run);
  assert.throws(() => computeTaperedWallTipThicknessMm(0.5, 50, 5, true), RangeError);
});

test('checkMinimumDraftAngle evaluates finish thresholds and rejects invalid inputs', () => {
  const pass = checkMinimumDraftAngle(1.5, 'semi-gloss');
  assert.equal(pass.ok, true);
  assert.equal(pass.minimumDraftDeg, RECOMMENDED_MIN_DRAFT_DEG['semi-gloss']);
  assertClose(pass.marginDeg, 0.5);

  const fail = checkMinimumDraftAngle(1.0, 'light-texture');
  assert.equal(fail.ok, false);
  assertClose(fail.marginDeg, -0.5);

  assert.throws(() => computeDraftRunMm(10, 85), RangeError);
  assert.throws(() => checkMinimumDraftAngle(1, 'toString'), RangeError);
  assert.throws(() => computeDraftAngleDeg(0, 1), RangeError);
});
