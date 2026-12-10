import assert from 'node:assert/strict';
import test from 'node:test';

import {
  computeEdLimitingCurrentDensity,
  analyzeElectrodialysisStack,
} from '../dist/index.js';

test('Electrodialysis limiting current density scales linearly with diluate salinity & velocity^0.6', () => {
  const iLow = computeEdLimitingCurrentDensity({
    diluateSalinityMgPerL: 500,
    channelThicknessMm: 0.8,
    channelVelocityMPerS: 0.08,
  });
  const iDoubleSalt = computeEdLimitingCurrentDensity({
    diluateSalinityMgPerL: 1000,
    channelThicknessMm: 0.8,
    channelVelocityMPerS: 0.08,
  });
  const iDoubleVel = computeEdLimitingCurrentDensity({
    diluateSalinityMgPerL: 500,
    channelThicknessMm: 0.8,
    channelVelocityMPerS: 0.16,
  });

  assert.ok(iLow > 35 && iLow < 80);
  assert.ok(Math.abs(iDoubleSalt / iLow - 2.0) < 1e-9);
  assert.ok(Math.abs(iDoubleVel / iLow - Math.pow(2, 0.6)) < 1e-9);
});

test('Brackish water ED stack obeys Faraday mass/charge balance & safe polarization margin', () => {
  // Commercial 300-cell-pair x 0.5 m^2 ED stack at 5 m^3/h brackish water (2500 -> 400 mg/L, 80% recovery)
  const res = analyzeElectrodialysisStack({
    feedSalinityMgPerL: 2500,
    productSalinityMgPerL: 400,
    productFlowM3PerH: 5,
    waterRecovery: 0.8,
    cellPairCount: 300,
    membraneAreaM2: 0.5,
    channelThicknessMm: 0.8,
    channelVelocityMPerS: 0.12,
    currentEfficiency: 0.92,
  });

  // Exact brine concentration mass balance: 2500 + (0.8/0.2)*(2500 - 400) = 10900 mg/L
  assert.ok(Math.abs(res.concentrateSalinityMgPerL - 10900) < 1e-6);
  assert.ok(Math.abs(res.saltRemovalPct - 84) < 1e-6);
  // Safe polarization margin (< 0.80) and realistic brackish ED energy (~0.15-0.25 kWh/m^3 per 1000 mg/L removed)
  assert.equal(res.safePolarizationMargin, true);
  assert.ok(res.polarizationRatio > 0.2 && res.polarizationRatio <= 0.8);
  assert.ok(res.specificEnergyKWhPerM3 > 0.25 && res.specificEnergyKWhPerM3 < 1.2);
  assert.ok(res.stackVoltageV > 80 && res.stackVoltageV < 350);
  assert.equal(res.totalMembraneAreaM2, 300);

  // Overloading stack flow to 20 m^3/h exceeds limiting current density and flags unsafe polarization
  const overloaded = analyzeElectrodialysisStack({
    feedSalinityMgPerL: 2500,
    productSalinityMgPerL: 400,
    productFlowM3PerH: 20,
    waterRecovery: 0.8,
    cellPairCount: 300,
    membraneAreaM2: 0.5,
  });
  assert.equal(overloaded.safePolarizationMargin, false);
  assert.ok(overloaded.polarizationRatio > 1.0);
});
