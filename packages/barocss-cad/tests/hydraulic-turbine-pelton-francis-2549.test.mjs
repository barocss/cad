import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyHydroTurbine,
  computeThomaCriticalSigma,
  analyzeHydroelectricTurbine,
} from '../dist/index.js';

test('specific speed classifies high-head Pelton, medium-head Francis & low-head Kaplan turbines', () => {
  assert.equal(classifyHydroTurbine(25), 'pelton');
  assert.equal(classifyHydroTurbine(180), 'francis');
  assert.equal(classifyHydroTurbine(550), 'kaplan');

  // High-head alpine Pelton: H = 500 m, Q = 6 m^3/s, N = 500 rpm
  const pelton = analyzeHydroelectricTurbine({
    netHeadM: 500,
    flowRateM3PerS: 6.0,
    rotationalSpeedRpm: 500,
    peltonJetCount: 2,
  });
  assert.equal(pelton.recommendedTurbineType, 'pelton');
  assert.ok(pelton.electricalPowerMw > 24 && pelton.electricalPowerMw < 27);
  // Jet velocity ~ 0.98 * sqrt(2*9.80665*500) ≈ 97.0 m/s; pitch diameter ~ 1.74 m
  assert.ok(pelton.jetVelocityMPerS > 94 && pelton.jetVelocityMPerS < 99);
  assert.ok(pelton.peltonJetDiameterM > 0.15 && pelton.peltonJetDiameterM < 0.25);
  assert.equal(pelton.thomaCriticalSigma, 0);

  // Medium-head Francis: H = 120 m, Q = 45 m^3/s, N = 300 rpm
  const francis = analyzeHydroelectricTurbine({
    netHeadM: 120,
    flowRateM3PerS: 45.0,
    rotationalSpeedRpm: 300,
  });
  assert.equal(francis.recommendedTurbineType, 'francis');
  assert.ok(francis.electricalPowerMw > 44 && francis.electricalPowerMw < 49);
  assert.ok(francis.thomaCriticalSigma > 0.05 && francis.thomaCriticalSigma < 0.25);
  assert.ok(francis.runnerDiameterM > 1.8 && francis.runnerDiameterM < 3.5);

  // Low-head run-of-river Kaplan: H = 15 m, Q = 150 m^3/s, N = 125 rpm
  const kaplan = analyzeHydroelectricTurbine({
    netHeadM: 15,
    flowRateM3PerS: 150.0,
    rotationalSpeedRpm: 125,
  });
  assert.equal(kaplan.recommendedTurbineType, 'kaplan');
  assert.ok(kaplan.thomaCriticalSigma > 0.5);
  // High-specific-speed Kaplan requires submerged runner (negative or low suction head)
  assert.ok(kaplan.maxSuctionSettingHeightM < francis.maxSuctionSettingHeightM);
});

test('Thoma critical cavitation parameter increases with specific speed and annual GWh scales linearly', () => {
  const sLow = computeThomaCriticalSigma('francis', 100);
  const sHigh = computeThomaCriticalSigma('francis', 250);
  assert.ok(sHigh > sLow * 5);

  const r1 = analyzeHydroelectricTurbine({
    netHeadM: 100,
    flowRateM3PerS: 20,
    rotationalSpeedRpm: 300,
    capacityFactor: 0.4,
  });
  const r2 = analyzeHydroelectricTurbine({
    netHeadM: 100,
    flowRateM3PerS: 20,
    rotationalSpeedRpm: 300,
    capacityFactor: 0.8,
  });
  assert.ok(Math.abs(r2.annualEnergyGwh / r1.annualEnergyGwh - 2.0) < 1e-9);
});
