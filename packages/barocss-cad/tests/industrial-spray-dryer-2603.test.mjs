import assert from 'node:assert/strict';
import test from 'node:test';

import {
  computeRotaryAtomizerSauterDiameterUm,
  analyzeIndustrialSprayDryer,
} from '../dist/index.js';

test('Rotary wheel atomizer Sauter mean droplet diameter decreases strongly with wheel speed', () => {
  const dSlow = computeRotaryAtomizerSauterDiameterUm({
    feedMassFlowKgPerH: 1000,
    wheelDiameterMm: 150,
    wheelSpeedRpm: 10000,
  });
  const dFast = computeRotaryAtomizerSauterDiameterUm({
    feedMassFlowKgPerH: 1000,
    wheelDiameterMm: 150,
    wheelSpeedRpm: 20000,
  });
  // Friedman-Gluckert-Marshall scales as N^(-0.6): 2^(-0.6) = 0.6598
  const ratio = dFast / dSlow;
  assert.ok(Math.abs(ratio - Math.pow(2, -0.6)) < 1e-9);
  assert.ok(dFast > 40 && dFast < 250);
});

test('Cocurrent industrial dairy spray dryer satisfies exact mass/energy balance & RH margin', () => {
  // 2000 kg/h milk concentrate (40% solids -> 4% residual moisture), T_in=200 C, T_out=88 C
  const res = analyzeIndustrialSprayDryer({
    feedMassFlowKgPerH: 2000,
    feedSolidsFraction: 0.4,
    productMoistureFraction: 0.04,
    feedTempC: 30,
    inletAirTempC: 200,
    outletAirTempC: 88,
    ambientAirTempC: 20,
    inletHumidityKgPerKg: 0.01,
    heatLossFraction: 0.05,
    wheelDiameterMm: 180,
    wheelSpeedRpm: 16000,
    gasResidenceTimeS: 25,
  });

  // Exact solids conservation: 2000 * 0.4 = 800 kg/h dry solids -> 800 / 0.96 = 833.333 kg/h powder
  assert.ok(Math.abs(res.drySolidsRateKgPerH - 800) < 1e-9);
  assert.ok(Math.abs(res.productRateKgPerH - 800 / 0.96) < 1e-9);
  assert.ok(
    Math.abs(res.waterEvaporationRateKgPerH - (2000 - 800 / 0.96)) < 1e-9,
  );
  // Masters thermal efficiency: (200 - 88) / (200 - 20) = 112 / 180 = 0.6222
  assert.ok(Math.abs(res.thermalEfficiency - 112 / 180) < 1e-9);
  // Typical specific thermal energy for spray dryers is 4000-5500 kJ/kg water evaporated
  assert.ok(res.specificEnergyKJPerKgEvap > 3800 && res.specificEnergyKJPerKgEvap < 5600);
  // Exhaust RH at 88 C is well below 60% sticky threshold
  assert.equal(res.safeWallStickingMargin, true);
  assert.ok(res.outletRelativeHumidityPct > 5 && res.outletRelativeHumidityPct < 30);
  assert.ok(res.chamberDiameterM > 3 && res.chamberDiameterM < 8);
  assert.ok(res.dropletEvaporationTimeS > 0 && res.dropletEvaporationTimeS < 25);
});
