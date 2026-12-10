import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeGeosyntheticMseWall } from '../dist/index.js';

test('6 m FHWA geosynthetic MSE retaining wall (L = 0.75*H) passes external & internal checks', () => {
  const res = analyzeGeosyntheticMseWall({
    wallHeightM: 6.0,
    reinforcementLengthM: 4.5, // L/H = 0.75 >= 0.70 FHWA minimum
    verticalSpacingM: 0.6,
    reinforcedBackfillPhiDeg: 36,
    reinforcedBackfillGammaKnPerM3: 19.5,
    retainedBackfillPhiDeg: 30,
    foundationPhiDeg: 32,
    foundationAllowableBearingKpa: 300,
    surchargeKpa: 12,
    geogridAllowableStrengthKnPerM: 40,
    pulloutInteractionCoeffCi: 0.8,
  });

  assert.equal(res.lengthToHeightRatio, 0.75);
  assert.equal(res.layerResults.length, 10);
  assert.ok(res.slidingSafetyFactor > 1.8);
  assert.ok(res.overturningSafetyFactor > 3.0);
  assert.ok(res.baseEccentricityM < 4.5 / 6);
  assert.equal(res.passesExternalStability, true);
  assert.ok(res.minRuptureSafetyFactor > 1.5);
  assert.ok(res.minPulloutSafetyFactor > 1.5);
  assert.equal(res.passesInternalStability, true);
  assert.equal(res.passesAllChecks, true);
});

test('short geogrid length (L = 0.45*H) fails external sliding and internal pullout', () => {
  const res = analyzeGeosyntheticMseWall({
    wallHeightM: 6.0,
    reinforcementLengthM: 2.7, // too short!
    verticalSpacingM: 0.6,
    reinforcedBackfillPhiDeg: 34,
    reinforcedBackfillGammaKnPerM3: 19.0,
    retainedBackfillPhiDeg: 28,
    foundationPhiDeg: 28,
    geogridAllowableStrengthKnPerM: 40,
  });

  assert.equal(res.passesExternalStability, false);
  assert.equal(res.passesInternalStability, false);
  assert.equal(res.passesAllChecks, false);
});
