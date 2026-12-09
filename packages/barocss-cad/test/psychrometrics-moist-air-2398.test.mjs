import test from 'node:test';
import assert from 'node:assert/strict';

import {
  analyzeMoistAirState,
  mixMoistAirStreams,
  analyzeCoolingCoilPsychrometrics,
} from '../dist/index.js';

test('Wave 24 Item 3 (#2398) — ASHRAE Psychrometrics, Mixing & Condensing Coil Analyzer', async (t) => {
  await t.test('matches ASHRAE standard sea-level psychrometric chart for 25 C / 50% RH and wet-bulb round-trip', () => {
    const state = analyzeMoistAirState({
      dryBulbC: 25,
      relativeHumidity: 0.5,
      pressurePa: 101325,
    });

    // ASHRAE chart at 25 C, 50% RH, 101.325 kPa:
    // P_ws ~= 3169 Pa, W ~= 0.00988 kg/kg, T_dp ~= 13.86 C, T_wb ~= 17.85 C, h ~= 50.3 kJ/kg, v ~= 0.858 m^3/kg
    assert.ok(Math.abs(state.saturationVaporPressurePa - 3169) < 8);
    assert.ok(Math.abs(state.humidityRatioKgPerKg - 0.00988) < 0.0001);
    assert.ok(Math.abs(state.dewPointC - 13.86) < 0.15);
    assert.ok(Math.abs(state.wetBulbC - 17.85) < 0.15);
    assert.ok(Math.abs(state.enthalpyKjPerKgDa - 50.3) < 0.3);
    assert.ok(Math.abs(state.specificVolumeM3PerKgDa - 0.858) < 0.003);

    // Round-trip from wet-bulb temperature recovers original relative humidity
    const fromWb = analyzeMoistAirState({
      dryBulbC: 25,
      wetBulbC: state.wetBulbC,
      pressurePa: 101325,
    });
    assert.ok(Math.abs(fromWb.relativeHumidity - 0.5) < 1e-4);
  });

  await t.test('computes adiabatic two-stream air mixing and cooling/dehumidification coil loads & condensate', () => {
    const mixed = mixMoistAirStreams(
      { dryAirMassFlowKgS: 1.0, state: { dryBulbC: 35, relativeHumidity: 0.6 } },
      { dryAirMassFlowKgS: 3.0, state: { dryBulbC: 24, relativeHumidity: 0.5 } },
    );
    assert.equal(mixed.totalDryAirMassFlowKgS, 4.0);
    assert.ok(mixed.mixedState.dryBulbC > 26.5 && mixed.mixedState.dryBulbC < 27.1);

    // Cool 2.0 kg/s of 32 C / 60% RH outdoor air down to 13 C / 95% RH supply air
    const coil = analyzeCoolingCoilPsychrometrics({
      dryAirMassFlowKgS: 2.0,
      inlet: { dryBulbC: 32, relativeHumidity: 0.6 },
      outlet: { dryBulbC: 13, relativeHumidity: 0.95 },
    });
    assert.ok(coil.totalCoolingKw > 80 && coil.totalCoolingKw < 100);
    assert.ok(coil.sensibleCoolingKw > 35 && coil.sensibleCoolingKw < 45);
    assert.ok(coil.latentCoolingKw > 40 && coil.latentCoolingKw < 55);
    assert.ok(coil.sensibleHeatRatio > 0.4 && coil.sensibleHeatRatio < 0.52);
    assert.ok(coil.condensateLitersPerHour > 60 && coil.condensateLitersPerHour < 80);
  });
});
