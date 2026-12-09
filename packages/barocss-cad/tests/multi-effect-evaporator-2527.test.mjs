import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeMultiEffectEvaporator,
  analyzeMvrEvaporator,
} from '../dist/index.js';

test('Triple-effect industrial evaporator solute mass balance, steam economy & BPE penalty', () => {
  // Concentrate 20,000 kg/hr from 10% solids to 40% solids -> product = 5,000 kg/hr, evap = 15,000 kg/hr
  const evap3 = analyzeMultiEffectEvaporator({
    feedFlowKgPerHr: 20000,
    feedSolidsFraction: 0.10,
    productSolidsFraction: 0.40,
    effectCount: 3,
    liveSteamTempC: 125,
    condenserTempC: 50,
    feedTempC: 70,
    avgBpePerEffectK: 1.5,
    overallU_WPerM2K: [2400, 1800, 1200],
  });

  assert.ok(Math.abs(evap3.productFlowKgPerHr - 5000) < 1e-6);
  assert.ok(Math.abs(evap3.totalEvaporationKgPerHr - 15000) < 1e-6);
  assert.equal(evap3.effects.length, 3);
  // Final effect outlet concentration matches target 0.40 exactly
  assert.ok(Math.abs(evap3.effects[2].outletSolidsFraction - 0.40) < 1e-6);
  // Net driving deltaT = (125 - 50) - 3 * 1.5 = 70.5 K
  assert.ok(Math.abs(evap3.netDrivingDeltaTK - 70.5) < 1e-9);
  // Triple-effect steam economy is typically ~2.1 - 2.8 kg evap / kg live steam
  assert.ok(evap3.steamEconomy > 2.0 && evap3.steamEconomy < 2.9);
  // Lower U in Effect 3 receives larger deltaT slice to balance heat transfer areas
  assert.ok(evap3.effects[2].effectiveDeltaTK > evap3.effects[0].effectiveDeltaTK * 1.5);
});

test('Mechanical Vapor Recompression (MVR) evaporator achieves high thermal COP and low kWh/tonne', () => {
  const mvr = analyzeMvrEvaporator({
    evaporationRateKgPerHr: 10000, // 10 tonnes/hr water evaporated
    boilingTempC: 95,
    boilingPointElevationK: 2.0,
    hxDeltaTK: 6.0,
    overallU_WPerM2K: 2500,
  });

  assert.equal(mvr.requiredSaturationTempLiftK, 8.0);
  // 8 K saturation temperature lift around 95 C corresponds to pressure ratio ~1.30 - 1.38
  assert.ok(mvr.pressureRatio > 1.25 && mvr.pressureRatio < 1.45);
  // MVR specific electrical energy is remarkably low: ~15 - 28 kWh / tonne evaporated (vs ~630 kWh thermal latent heat!)
  assert.ok(mvr.specificEnergyKWhPerTonne > 12 && mvr.specificEnergyKWhPerTonne < 30);
  assert.ok(mvr.thermalCop > 20 && mvr.thermalCop < 50);
  assert.ok(mvr.heatTransferAreaM2 > 350 && mvr.heatTransferAreaM2 < 500);
});
