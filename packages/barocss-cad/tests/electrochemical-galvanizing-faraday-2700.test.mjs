import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeElectroplatingBath } from '../dist/index.js';

test('Watts nickel electroplating bath matches textbook Faraday deposition rate, mass & Wagner throwing power', () => {
  const nickel = analyzeElectroplatingBath({
    metal: 'nickel',
    cathodeAreaM2: 2.5,
    currentDensityAPerDm2: 4.0,
    targetThicknessMicrons: 25,
    anodeCathodeSpacingM: 0.15,
    electrolyteConductivitySPerM: 18,
    characteristicLengthM: 0.05,
    polarizationSlopeOhmM2: 0.003,
  });

  // 4 A/dm2 * 250 dm2 = 1000 A; Watts nickel at 4 A/dm2 & 96% eff ~ 0.787 um/min (~31.8 min for 25 um)
  assert.equal(nickel.totalRectifierCurrentA, 1000);
  assert.ok(nickel.depositionRateMicronsPerMin > 0.75 && nickel.depositionRateMicronsPerMin < 0.82);
  assert.ok(nickel.requiredPlatingTimeMin > 30 && nickel.requiredPlatingTimeMin < 34);
  // Deposit mass = 2.5 * 25e-6 * 8908 = 0.55675 kg
  assert.ok(Math.abs(nickel.depositedMetalMassKg - 2.5 * 25e-6 * 8908) < 1e-9);
  // Wa = 18 * 0.003 / 0.05 = 1.08 -> secondary_uniform
  assert.ok(Math.abs(nickel.wagnerNumber - 1.08) < 1e-9);
  assert.equal(nickel.distributionRegime, 'secondary_uniform');
});

test('Hexavalent hard chrome plating requires much higher specific energy than acid copper due to low current efficiency', () => {
  const copper = analyzeElectroplatingBath({
    metal: 'copper_acid',
    cathodeAreaM2: 1.0,
    currentDensityAPerDm2: 5.0,
    targetThicknessMicrons: 30,
  });
  const chrome = analyzeElectroplatingBath({
    metal: 'chrome_hex',
    cathodeAreaM2: 1.0,
    currentDensityAPerDm2: 25.0,
    targetThicknessMicrons: 30,
  });

  assert.ok(chrome.specificEnergyKwhPerKg > 10 * copper.specificEnergyKwhPerKg);
  assert.ok(chrome.rectifierPowerKw > copper.rectifierPowerKw);
});
