import assert from 'node:assert/strict';
import test from 'node:test';

import {
  computeNceerCrr75,
  analyzeSeismicLiquefactionNceer,
} from '../dist/index.js';

test('Youd et al. NCEER clean-sand CRR_7.5 curve matches standard SPT benchmarks & dense cutoff', () => {
  // Textbook NCEER CRR_7.5 benchmarks: (N1)60cs = 10 -> ~0.114, 15 -> ~0.161, 20 -> ~0.215, >= 30 -> Infinity
  const crr10 = computeNceerCrr75(10);
  const crr15 = computeNceerCrr75(15);
  const crr20 = computeNceerCrr75(20);
  const crr30 = computeNceerCrr75(30);

  assert.ok(Math.abs(crr10 - 0.115) < 0.01);
  assert.ok(Math.abs(crr15 - 0.161) < 0.01);
  assert.ok(Math.abs(crr20 - 0.216) < 0.01);
  assert.equal(crr30, Infinity);
});

test('NCEER liquefaction solver separates loose liquefiable sand from dense safe sand & above-WT layers', () => {
  // Loose saturated clean sand at z = 6 m (WT = 2 m), Mw = 7.5, PGA = 0.25 g, N_m = 8 blows -> liquefies!
  const looseSand = analyzeSeismicLiquefactionNceer({
    depthM: 6.0,
    waterTableDepthM: 2.0,
    pgaG: 0.25,
    earthquakeMagnitudeMw: 7.5,
    sptBlowCountNm: 8,
    finesContentPct: 5,
  });

  // Idriss MSF at Mw = 7.5 is 10^2.24 / 7.5^2.56 = 1.000
  assert.ok(Math.abs(looseSand.magnitudeScalingFactor - 1.0) < 0.01);
  assert.equal(looseSand.status, 'liquefaction-predicted');
  assert.ok(looseSand.factorOfSafety < 0.7);

  // Dense sand (N_m = 28) at same site -> non-liquefiable dense sand
  const denseSand = analyzeSeismicLiquefactionNceer({
    depthM: 6.0,
    waterTableDepthM: 2.0,
    pgaG: 0.25,
    earthquakeMagnitudeMw: 7.5,
    sptBlowCountNm: 28,
    finesContentPct: 5,
  });
  assert.equal(denseSand.status, 'non-liquefiable-dense-sand');
  assert.equal(denseSand.factorOfSafety, Infinity);

  // Soil layer above groundwater table (z = 1.5 m < WT = 2.0 m) -> non-liquefiable
  const dryLayer = analyzeSeismicLiquefactionNceer({
    depthM: 1.5,
    waterTableDepthM: 2.0,
    pgaG: 0.25,
    earthquakeMagnitudeMw: 7.5,
    sptBlowCountNm: 6,
  });
  assert.equal(dryLayer.status, 'non-liquefiable-above-wt');
});
