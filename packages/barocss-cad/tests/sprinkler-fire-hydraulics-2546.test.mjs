import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeHazenWilliamsFrictionBarPerM,
  analyzeFireSprinklerHydraulics,
} from '../dist/index.js';

test('NFPA 13 Hazen-Williams pipe friction scales with Q^1.85 and d^-4.87', () => {
  const dp1 = computeHazenWilliamsFrictionBarPerM(200, 35.1, 120);
  const dp2 = computeHazenWilliamsFrictionBarPerM(400, 35.1, 120);
  const dpWide = computeHazenWilliamsFrictionBarPerM(200, 52.5, 120);

  // Doubling flow increases friction loss by 2^1.85 ≈ 3.605
  assert.ok(Math.abs(dp2 / dp1 - Math.pow(2, 1.85)) < 1e-6);
  // Larger pipe ID dramatically reduces friction loss
  assert.ok(dpWide < dp1 * 0.16);
});

test('Ordinary Hazard Group 1 remote sprinkler zone branch balancing & supply margin', () => {
  // OH1: 6.1 mm/min density, 12 m^2 per head, K80.6 (US K5.6), 4 heads/branch x 4 active branches
  const res = analyzeFireSprinklerHydraulics({
    hazardClass: 'ordinary-1',
    coverageAreaPerHeadM2: 12.0,
    sprinklerKFactorMetric: 80.6,
    headsPerBranch: 4,
    activeBranchLines: 4,
    headSpacingM: 3.5,
    branchSpacingM: 3.5,
    branchPipeIdMm: 35.1, // 1-1/4" Sch 40
    crossMainPipeIdMm: 62.7, // 2-1/2" Sch 40
    feedMainEquivLengthM: 45,
    feedMainPipeIdMm: 102.3, // 4" Sch 40
    elevationHeightM: 12.0,
    hazenWilliamsC: 120,
    supplyAvailablePressureBar: 5.5,
  });

  // Min end-head flow = 6.1 * 12 = 73.2 L/min => P_end = (73.2 / 80.6)^2 = 0.8248 bar (> 0.483 bar min)
  assert.ok(Math.abs(res.minFlowPerHeadLpm - 73.2) < 1e-6);
  assert.ok(Math.abs(res.endHeadPressureBar - 0.8248) < 0.01);
  assert.equal(res.branchNodes.length, 4);

  // Pressure and flow must increase monotonically along branch toward cross-main
  for (let i = 1; i < res.branchNodes.length; i++) {
    assert.ok(res.branchNodes[i].pressureBar > res.branchNodes[i - 1].pressureBar);
    assert.ok(res.branchNodes[i].flowLpm > res.branchNodes[i - 1].flowLpm);
  }

  // 16 active heads > 16 * 73.2 = 1171 L/min due to hydraulic over-discharge near main
  assert.ok(res.totalSprinklerFlowLpm > 1200 && res.totalSprinklerFlowLpm < 1900);
  // Elevation loss = 12 * 0.0980665 = 1.1768 bar
  assert.ok(Math.abs(res.elevationLossBar - 1.1768) < 0.005);
  assert.ok(res.requiredSupplyPressureBar > 2.5 && res.requiredSupplyPressureBar < 5.0);
  assert.equal(res.passesSupplyCheck, true);
});

test('insufficient water supply pressure fails NFPA 13 supply check', () => {
  const res = analyzeFireSprinklerHydraulics({
    hazardClass: 'extra-1',
    coverageAreaPerHeadM2: 9.3,
    sprinklerKFactorMetric: 115.2,
    headsPerBranch: 5,
    activeBranchLines: 4,
    headSpacingM: 3.0,
    branchSpacingM: 3.1,
    branchPipeIdMm: 40.9,
    crossMainPipeIdMm: 77.9,
    feedMainEquivLengthM: 60,
    feedMainPipeIdMm: 102.3,
    elevationHeightM: 25.0,
    supplyAvailablePressureBar: 3.0, // too low for 25 m elevation + extra hazard
  });

  assert.equal(res.passesSupplyCheck, false);
  assert.ok(res.pressureSafetyMarginBar < 0);
});
