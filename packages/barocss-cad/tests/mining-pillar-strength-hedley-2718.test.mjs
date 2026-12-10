import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeMiningPillarStability } from '../dist/index.js';

test('Hard-rock room-and-pillar layout verifies extraction ratio, tributary stress, Hedley-Grant & Lunder-Pakalnis FS', () => {
  const safeMine = analyzeMiningPillarStability({
    overburdenDepthM: 350,
    overburdenUnitWeightKnPerM3: 27,
    pillarWidthM: 8.0,
    pillarLengthM: 8.0,
    pillarHeightM: 5.0,
    roomSpanM: 10.0,
    intactRockUcsMpa: 180,
    roofBedThicknessM: 2.5,
    targetSafetyFactor: 1.5,
  });

  // Extraction ratio e = 1 - 64 / 324 = 0.8025; virgin stress = 9.45 MPa -> pillar stress = 47.84 MPa
  assert.ok(Math.abs(safeMine.extractionRatio - (1 - 64 / 324)) < 1e-9);
  assert.ok(Math.abs(safeMine.virginVerticalStressMpa - 9.45) < 1e-9);
  assert.ok(Math.abs(safeMine.tributaryPillarStressMpa - 9.45 / (64 / 324)) < 1e-6);
  // Both Hedley-Grant and Lunder-Pakalnis predict strong hard-rock pillar > 85 MPa -> FS > 1.8
  assert.ok(safeMine.hedleyGrantStrengthMpa > 90 && safeMine.hedleyGrantStrengthMpa < 120);
  assert.ok(safeMine.lunderPakalnisStrengthMpa > 80 && safeMine.lunderPakalnisStrengthMpa < 120);
  assert.ok(safeMine.governingPillarSafetyFactor > 1.5);
  assert.equal(safeMine.miningLayoutSafe, true);
});

test('Deep mining horizon with high extraction ratio drops pillar FS below 1.5 and flags unsafe layout', () => {
  const overstressed = analyzeMiningPillarStability({
    overburdenDepthM: 750,
    pillarWidthM: 6.0,
    pillarHeightM: 6.0,
    roomSpanM: 12.0,
    intactRockUcsMpa: 150,
    targetSafetyFactor: 1.5,
  });

  assert.ok(overstressed.extractionRatio > 0.85);
  assert.ok(overstressed.governingPillarSafetyFactor < 1.0);
  assert.equal(overstressed.miningLayoutSafe, false);
  assert.ok(overstressed.maxSafeExtractionRatio < overstressed.extractionRatio);
});
