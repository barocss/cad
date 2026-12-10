import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeActivatedSludgeProcess } from '../dist/index.js';

test('10,000 m3/day municipal activated sludge plant verifies Monod BOD removal, HRT, RAS balance & nitrification O2', () => {
  const withNit = analyzeActivatedSludgeProcess({
    influentFlowM3PerDay: 10000,
    influentBodMgPerL: 240,
    influentTknMgPerL: 40,
    designSrtDays: 10,
    mixedLiquorVssMgPerL: 2800,
    vssToTssRatio: 0.8,
    returnSludgeTssMgPerL: 9000,
    includeNitrification: true,
    clarifierOverflowRateMPerDay: 24,
  });

  assert.equal(withNit.avoidsWashout, true);
  assert.ok(withNit.srtSafetyFactor > 15);
  assert.ok(withNit.effluentSolubleBodMgPerL < 5);
  assert.ok(withNit.bodRemovalEfficiency > 0.98);
  assert.equal(withNit.mixedLiquorTssMgPerL, 3500);
  // RAS recycle ratio R = 3500 / (9000 - 3500) = 0.63636
  assert.ok(Math.abs(withNit.rasRecycleRatio - 3500 / 5500) < 1e-9);
  assert.ok(withNit.hydraulicRetentionTimeHours > 4 && withNit.hydraulicRetentionTimeHours < 10);
  assert.ok(withNit.foodToMicroorganismRatio > 0.2 && withNit.foodToMicroorganismRatio < 0.45);
  assert.ok(withNit.nitrificationOxygenDemandKgPerDay > 1000);
  assert.ok(withNit.clarifierSolidsLoadingKgPerM2Day > 100 && withNit.clarifierSolidsLoadingKgPerM2Day < 160);

  // Disabling nitrification lowers total oxygen demand while keeping reactor volume identical
  const carbOnly = analyzeActivatedSludgeProcess({
    influentFlowM3PerDay: 10000,
    influentBodMgPerL: 240,
    influentTknMgPerL: 40,
    designSrtDays: 10,
    mixedLiquorVssMgPerL: 2800,
    vssToTssRatio: 0.8,
    returnSludgeTssMgPerL: 9000,
    includeNitrification: false,
    clarifierOverflowRateMPerDay: 24,
  });
  assert.equal(carbOnly.nitrificationOxygenDemandKgPerDay, 0);
  assert.equal(carbOnly.aerationBasinVolumeM3, withNit.aerationBasinVolumeM3);
  assert.ok(carbOnly.totalOxygenDemandKgPerDay < withNit.totalOxygenDemandKgPerDay);
});

test('Operating below minimum Monod washout SRT flags biomass washout', () => {
  const washout = analyzeActivatedSludgeProcess({
    influentFlowM3PerDay: 5000,
    influentBodMgPerL: 200,
    designSrtDays: 0.3,
    mixedLiquorVssMgPerL: 2500,
    returnSludgeTssMgPerL: 8000,
  });
  assert.equal(washout.avoidsWashout, false);
  assert.equal(washout.bodRemovalEfficiency, 0);
});
