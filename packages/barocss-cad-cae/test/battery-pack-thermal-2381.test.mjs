import test from 'node:test';
import assert from 'node:assert/strict';

import { analyzeBatteryPackThermal } from '../src/index.ts';

test('Wave 21 Item 1 (#2381) — EV Battery Pack Electro-Thermal & Cold-Plate Cooling Analyzer', async (t) => {
  await t.test('sizes an 800V NMC811 EV pack under 2C fast discharge with liquid cold-plate cooling', () => {
    // 216s2p of 50 Ah NMC811 prismatic cells => ~788.4 V, 100 Ah, 78.84 kWh
    const res = analyzeBatteryPackThermal({
      chemistry: 'nmc811',
      seriesCount: 216,
      parallelCount: 2,
      cellCapacityAh: 50,
      cellMassKg: 0.85,
      cellInternalResistanceOhm: 0.0012,
      cRate: 2.0, // 200 A pack, 100 A cell
      coolantInletTempC: 25,
      coolantMassFlowKgS: 0.35, // ~20 L/min water-glycol
      packThermalResistanceKW: 0.0025,
      durationS: 1200, // 20 min sustained 2C run
    });

    assert.equal(res.totalCellCount, 432);
    assert.ok(Math.abs(res.packNominalVoltageV - 788.4) < 1e-6);
    assert.ok(Math.abs(res.packEnergyKwh - 78.84) < 1e-6);
    assert.ok(Math.abs(res.ohmicHeatPerCellW - 12.0) < 1e-9);
    // Entropic term: -100 * 298.15 * (-0.00025) = +7.45375 W/cell => total ~19.45 W/cell * 432 ~= 8404 W
    assert.ok(res.totalPackHeatW > 8300 && res.totalPackHeatW < 8500);
    assert.ok(res.coolantDeltaTC > 6.5 && res.coolantDeltaTC < 8.0);
    assert.ok(res.steadyStateMaxCellTempC > 50 && res.steadyStateMaxCellTempC < 56);
    assert.ok(res.transientMaxCellTempC !== null && res.transientMaxCellTempC < res.steadyStateMaxCellTempC);
    assert.equal(res.withinOperatingWindow, true);
    assert.ok(res.thermalRunawayMarginC > 90);
  });

  await t.test('flags overheating when coolant flow is starved and reflects LFP higher runaway margin', () => {
    const starved = analyzeBatteryPackThermal({
      chemistry: 'nmc811',
      seriesCount: 96,
      parallelCount: 1,
      cellCapacityAh: 50,
      cellMassKg: 0.85,
      cellInternalResistanceOhm: 0.002,
      packCurrentA: 180,
      coolantMassFlowKgS: 0.05,
      packThermalResistanceKW: 0.006,
    });
    assert.equal(starved.withinOperatingWindow, false);
    assert.ok(starved.requiredCoolantFlowKgS > 0.05);

    const lfp = analyzeBatteryPackThermal({
      chemistry: 'lfp',
      seriesCount: 100,
      parallelCount: 2,
      cellCapacityAh: 100,
      cellMassKg: 1.9,
      cellInternalResistanceOhm: 0.0005,
      packPowerKw: 64,
      coolantMassFlowKgS: 0.25,
      packThermalResistanceKW: 0.004,
    });
    assert.equal(lfp.runawayOnsetTempC, 230);
    assert.equal(lfp.withinOperatingWindow, true);
    assert.ok(lfp.thermalRunawayMarginC > 180);
  });

  await t.test('preserves initial peak temperature during cooling transient so overheating is not masked (#5299)', () => {
    const cooling = analyzeBatteryPackThermal({
      chemistry: 'nmc811', // maxOperatingTempC = 55 C, runawayOnsetTempC = 150 C
      seriesCount: 96,
      parallelCount: 2,
      cellCapacityAh: 50,
      cellMassKg: 0.85,
      cellInternalResistanceOhm: 0.0012,
      cRate: 1.0,
      initialTempC: 75,
      coolantInletTempC: 25,
      coolantMassFlowKgS: 0.35,
      packThermalResistanceKW: 0.0025,
      durationS: 1200,
    });
    assert.ok(cooling.steadyStateMaxCellTempC < 55, `sanity: steady state ${cooling.steadyStateMaxCellTempC} C should be below 55 C`);
    assert.equal(cooling.transientMaxCellTempC, 75);
    assert.equal(cooling.withinOperatingWindow, false);
    assert.equal(cooling.thermalRunawayMarginC, 150 - 75);
  });
});
