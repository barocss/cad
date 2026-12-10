import assert from 'node:assert/strict';
import test from 'node:test';

import {
  computeWellerSteinerPermeateFraction,
  analyzeMembraneGasSeparation,
} from '../dist/index.js';

test('Weller-Steiner permeate composition obeys high-pressure-ratio & pressure-ratio-limited ceilings', () => {
  // Very high pressure ratio (gamma = 1e-4): approaches ideal selectivity limit alpha*x / (1 + (alpha-1)*x)
  const yHighPr = computeWellerSteinerPermeateFraction({
    retentateMoleFraction: 0.2,
    idealSelectivity: 30,
    inversePressureRatio: 1e-4,
  });
  const idealLimit = (30 * 0.2) / (1 + 29 * 0.2); // 6 / 6.8 = 0.88235
  assert.ok(Math.abs(yHighPr - idealLimit) < 0.002);

  // Moderate pressure ratio (Pr = 5, gamma = 0.2) with high selectivity (alpha = 100) at x = 0.10:
  // Pressure-ratio ceiling is min(1, x * Pr) = 0.50 -> y_p must stay strictly below 0.50
  const yPrLimited = computeWellerSteinerPermeateFraction({
    retentateMoleFraction: 0.1,
    idealSelectivity: 100,
    inversePressureRatio: 0.2,
  });
  assert.ok(yPrLimited > 0.45 && yPrLimited < 0.5);
});

test('Biogas CO2/CH4 hollow-fiber membrane upgrading satisfies exact component mass balance', () => {
  // 500 Nm^3/h raw biogas (40% CO2, 60% CH4) at 20 bar feed / 1 bar permeate, alpha(CO2/CH4) = 35
  const res = analyzeMembraneGasSeparation({
    feedFlowNm3PerH: 500,
    feedFastMoleFraction: 0.4,
    feedPressureBar: 20,
    permeatePressureBar: 1.0,
    stageCut: 0.42,
    fastGasPermeanceGpu: 120,
    idealSelectivity: 35,
  });

  // Exact overall CO2 molar conservation: (1 - theta)*xR + theta*yP === xF = 0.40
  const massCheck =
    (1 - 0.42) * res.retentateFastMoleFraction +
    0.42 * res.permeateFastMoleFraction;
  assert.ok(Math.abs(massCheck - 0.4) < 1e-10);

  // Single-stage complete-mixing upgrades 60% CH4 feed to >86% CH4 retentate and >75% CO2 permeate
  assert.ok(res.retentateSlowPurity > 0.86);
  assert.ok(res.permeateFastMoleFraction > 0.75);
  assert.ok(res.slowGasRetentateRecovery > 0.82);
  assert.ok(res.requiredMembraneAreaM2 > 150 && res.requiredMembraneAreaM2 < 450);
  assert.ok(res.feedCompressorPowerKW > 40 && res.feedCompressorPowerKW < 150);
});
