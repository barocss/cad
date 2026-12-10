import assert from 'node:assert/strict';
import test from 'node:test';

import {
  computeRankineCoefficients,
  analyzeSheetPileBulkheadWall,
} from '../dist/index.js';

test('Rankine active and passive coefficients satisfy Ka * Kp = 1 and exact phi = 30 deg values', () => {
  const { ka, kp } = computeRankineCoefficients(30);
  assert.ok(Math.abs(ka - 1 / 3) < 1e-12);
  assert.ok(Math.abs(kp - 3) < 1e-12);
  assert.ok(Math.abs(ka * kp - 1) < 1e-12);
});

test('Anchored free-earth bulkhead reduces embedment & bending moment vs cantilever sheet-pile wall', () => {
  // Textbook 6 m waterfront bulkhead in medium dense sand (phi'=32 deg, gamma=17, gamma_sat=20, WT at 2 m)
  const anchored = analyzeSheetPileBulkheadWall({
    mode: 'anchored-free-earth',
    retainedHeightM: 6.0,
    soilFrictionAngleDeg: 32,
    moistUnitWeightKNM3: 17,
    saturatedUnitWeightKNM3: 20,
    waterTableDepthM: 2.0,
    surchargeKPa: 10,
    anchorDepthM: 1.5,
    allowableSteelStressMPa: 172,
  });

  const cantilever = analyzeSheetPileBulkheadWall({
    mode: 'cantilever',
    retainedHeightM: 6.0,
    soilFrictionAngleDeg: 32,
    moistUnitWeightKNM3: 17,
    saturatedUnitWeightKNM3: 20,
    waterTableDepthM: 2.0,
    surchargeKPa: 10,
    allowableSteelStressMPa: 172,
  });

  // Anchored wall requires significantly shallower embedment and smaller max bending moment than cantilever
  assert.ok(anchored.theoreticalEmbedmentM > 1.5 && anchored.theoreticalEmbedmentM < 5.0);
  assert.ok(cantilever.theoreticalEmbedmentM > anchored.theoreticalEmbedmentM * 1.4);
  assert.ok(anchored.anchorTensionKNPerM > 30 && anchored.anchorTensionKNPerM < 150);
  assert.equal(cantilever.anchorTensionKNPerM, 0);
  assert.ok(cantilever.maxBendingMomentKNmPerM > anchored.maxBendingMomentKNmPerM * 2.0);
  assert.ok(anchored.requiredSectionModulusCm3PerM > 200);
  assert.ok(cantilever.requiredSectionModulusCm3PerM > anchored.requiredSectionModulusCm3PerM * 2.0);
});
