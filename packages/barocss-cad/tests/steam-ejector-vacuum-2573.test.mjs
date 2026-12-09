import test from 'node:test';
import assert from 'node:assert/strict';
import {
  estimateSaturatedSteamTempC,
  recommendEjectorStages,
  analyzeSteamEjector,
} from '../dist/index.js';

test('steam ejector staging recommendation and saturated steam temperature estimate', () => {
  assert.equal(recommendEjectorStages(4.0), 1);
  assert.equal(recommendEjectorStages(20.0), 2);
  assert.equal(recommendEjectorStages(100.0), 3);
  assert.equal(recommendEjectorStages(500.0), 4);
  // At 1 bar abs ~ 100 C; at 10 bar abs ~ 179 C
  assert.ok(Math.abs(estimateSaturatedSteamTempC(1.0) - 100) < 1.0);
  assert.ok(estimateSaturatedSteamTempC(10.0) > 170 && estimateSaturatedSteamTempC(10.0) < 185);
});

test('two-stage steam-jet vacuum ejector motive steam, supersonic throat & condenser duty', () => {
  // 50 kg/h air leakage from 50 mbar abs to 1013 mbar atm using 10 bar abs motive steam
  // CR = 1013 / 50 = 20.26 => 2-stage train
  const res = analyzeSteamEjector({
    suctionMassFlowKgPerHr: 50,
    suctionMolecularWeight: 28.97,
    suctionTempC: 40,
    suctionPressureMbar: 50,
    dischargePressureMbar: 1013,
    motiveSteamPressureBar: 10,
    ejectorEfficiency: 0.72,
    coolingWaterDeltaTK: 10,
  });

  assert.equal(res.recommendedStages, 2);
  assert.ok(Math.abs(res.compressionRatio - 1013 / 50) < 1e-6);
  assert.ok(res.entrainmentRatio > 0.15 && res.entrainmentRatio < 1.5);
  assert.ok(res.motiveSteamFlowKgPerHr > 30 && res.motiveSteamFlowKgPerHr < 400);
  assert.ok(res.diffuserThroatDiameterMm > res.motiveNozzleThroatDiameterMm);
  assert.ok(res.condenserHeatDutyKw > 20 && res.condenserCoolingWaterM3PerHr > 2);
});

test('deeper vacuum (lower suction pressure) increases required ejector stages and motive steam', () => {
  const base = {
    suctionMassFlowKgPerHr: 40,
    dischargePressureMbar: 1013,
    motiveSteamPressureBar: 8,
  };
  const roughVac = analyzeSteamEjector({ ...base, suctionPressureMbar: 200 }); // CR ~ 5 (1 stage)
  const deepVac = analyzeSteamEjector({ ...base, suctionPressureMbar: 10 }); // CR ~ 101 (3 stages)
  assert.equal(roughVac.recommendedStages, 1);
  assert.equal(deepVac.recommendedStages, 3);
  assert.ok(deepVac.motiveSteamFlowKgPerHr > roughVac.motiveSteamFlowKgPerHr * 2);
});
