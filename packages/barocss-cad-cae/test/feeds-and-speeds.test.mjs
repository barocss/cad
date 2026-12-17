import test from 'node:test';
import assert from 'node:assert/strict';

import {
  computeFeedRate,
  computeMaterialRemovalRate,
  computeMillingFeeds,
  computeRadialChipThinningFactor,
  computeSpindleRpm,
} from '../src/cam/feeds-and-speeds.ts';

function assertClose(actual, expected, tolerance = 1e-6) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `Expected ${actual} to be within ${tolerance} of ${expected}`,
  );
}

test('computeSpindleRpm, computeFeedRate, and computeMaterialRemovalRate match closed-form math', () => {
  const rpm = computeSpindleRpm(200, 10);
  const expectedRpm = 200_000 / (Math.PI * 10);
  assertClose(rpm, expectedRpm);

  const feed = computeFeedRate(rpm, 4, 0.05);
  assertClose(feed, expectedRpm * 4 * 0.05);

  const mrr = computeMaterialRemovalRate(5, 4, feed);
  assertClose(mrr, (5 * 4 * feed) / 1000);
});

test('computeRadialChipThinningFactor returns 1 at >= D/2 and increases for light radial cuts', () => {
  assert.equal(computeRadialChipThinningFactor(5, 10), 1);
  assert.equal(computeRadialChipThinningFactor(10, 10), 1);
  const light = computeRadialChipThinningFactor(1, 10);
  assertClose(light, 1 / Math.sqrt(1 - 0.8 * 0.8));
});

test('computeMillingFeeds computes MRR, power, torque, and chip thinning compensation', () => {
  const result = computeMillingFeeds({
    toolDiameterMm: 10,
    flutes: 4,
    surfaceSpeedMpm: 250,
    chipLoadMmPerTooth: 0.05,
    axialDepthMm: 8,
    radialDepthMm: 1,
    compensateChipThinning: true,
    specificCuttingEnergyNPerMm2: 800,
    efficiency: 0.8,
  });

  const expectedRpm = 250_000 / (Math.PI * 10);
  const expectedFactor = 1 / Math.sqrt(1 - 0.8 * 0.8);
  const expectedFeed = expectedRpm * 4 * 0.05 * expectedFactor;
  const expectedMrr = (8 * 1 * expectedFeed) / 1000;
  const expectedPower = (expectedMrr * 800) / (60_000 * 0.8);

  assertClose(result.spindleRpm, expectedRpm);
  assertClose(result.chipThinningFactor, expectedFactor);
  assertClose(result.feedRateMmPerMin, expectedFeed);
  assertClose(result.materialRemovalRateCm3PerMin, expectedMrr);
  assertClose(result.cuttingPowerKw, expectedPower);
  assertClose(result.spindleTorqueNm, (9549.29658551372 * expectedPower) / expectedRpm);
});

test('validation rejects invalid flutes, depths, efficiency, and non-finite inputs', () => {
  assert.throws(() => computeSpindleRpm(0, 10), RangeError);
  assert.throws(() => computeFeedRate(5000, 2.5, 0.05), RangeError);
  assert.throws(() => computeRadialChipThinningFactor(12, 10), RangeError);
  assert.throws(
    () =>
      computeMillingFeeds({
        toolDiameterMm: 10,
        flutes: 4,
        surfaceSpeedMpm: 200,
        chipLoadMmPerTooth: 0.05,
        compensateChipThinning: true,
      }),
    RangeError,
  );
  assert.throws(
    () =>
      computeMillingFeeds({
        toolDiameterMm: 10,
        flutes: 4,
        surfaceSpeedMpm: 200,
        chipLoadMmPerTooth: 0.05,
        axialDepthMm: 5,
        radialDepthMm: 5,
        specificCuttingEnergyNPerMm2: 1000,
        efficiency: 1.5,
      }),
    RangeError,
  );
});
