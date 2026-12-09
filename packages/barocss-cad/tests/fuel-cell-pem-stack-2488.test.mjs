import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeNafionConductivitySCm,
  evaluatePemCellPolarization,
  sweepPemPolarizationCurve,
  analyzePemFuelCellStack,
} from '../dist/index.js';

test('PEM fuel cell Nernst potential, Nafion conductivity, and monotonic voltage drop', () => {
  // Springer Nafion conductivity increases with both hydration lambda and temperature
  const sigDry = computeNafionConductivitySCm(353.15, 7);
  const sigWet = computeNafionConductivitySCm(353.15, 14);
  const sigCold = computeNafionConductivitySCm(303.15, 14);
  assert.ok(sigWet > sigDry * 2);
  assert.ok(sigWet > sigCold * 1.5);

  const cellParams = {
    temperatureC: 80,
    hydrogenPressureBar: 2.0,
    oxygenPressureBar: 0.42, // 2.0 bar air * 0.21
    membraneThicknessUm: 25,
    membraneWaterContent: 14,
    contactAsrOhmCm2: 0.05,
    limitingCurrentDensityACm2: 2.2,
  };

  const ocv = evaluatePemCellPolarization(cellParams, 0);
  const mid = evaluatePemCellPolarization(cellParams, 0.8);
  const high = evaluatePemCellPolarization(cellParams, 1.8);

  // Nernst voltage at 80 C and 2 bar H2 / 0.42 bar O2 ~ 1.186 V
  assert.ok(ocv.nernstPotentialV > 1.17 && ocv.nernstPotentialV < 1.21);
  assert.ok(ocv.cellVoltageV > mid.cellVoltageV);
  assert.ok(mid.cellVoltageV > high.cellVoltageV);
  assert.ok(mid.cellVoltageV > 0.62 && mid.cellVoltageV < 0.82);
  assert.ok(high.concentrationLossV > mid.concentrationLossV * 2);
});

test('PEM polarization curve sweep locates peak power density and stack balance-of-plant closes mass/energy balance', () => {
  const cellParams = {
    temperatureC: 75,
    hydrogenPressureBar: 1.8,
    oxygenPressureBar: 0.38,
    membraneThicknessUm: 25,
    membraneWaterContent: 14,
    contactAsrOhmCm2: 0.05,
    limitingCurrentDensityACm2: 2.0,
  };

  const curve = sweepPemPolarizationCurve(cellParams, 40);
  assert.equal(curve.points.length, 41);
  assert.ok(curve.peakPowerDensityWCm2 > 0.7 && curve.peakPowerDensityWCm2 < 1.4);
  assert.ok(curve.currentDensityAtPeakPowerACm2 > 1.0 && curve.currentDensityAtPeakPowerACm2 < 1.9);
  assert.ok(curve.voltageAtPeakPowerV > 0.45 && curve.voltageAtPeakPowerV < 0.75);

  // Automotive-class 300-cell, 300 cm^2 PEM stack at 1.0 A/cm^2 (300 A)
  const stack = analyzePemFuelCellStack({
    cellParams,
    cellCount: 300,
    activeAreaCm2: 300,
    operatingCurrentDensityACm2: 1.0,
    hydrogenStoichiometry: 1.1,
    airStoichiometry: 2.0,
    parasiticLoadFraction: 0.08,
  });

  assert.equal(stack.stackCurrentA, 300);
  assert.ok(stack.stackVoltageV > 180 && stack.stackVoltageV < 240);
  assert.ok(stack.grossElectricalPowerW > 55000 && stack.grossElectricalPowerW < 75000);
  assert.ok(Math.abs(stack.netElectricalPowerW - stack.grossElectricalPowerW * 0.92) < 1e-6);

  // Exact Faraday hydrogen consumption: 300 * 300 / (2 * 96485.33212) * 2.01588 = 0.94019 g/s
  const expectedH2 = ((300 * 300) / (2 * 96485.33212)) * 2.01588;
  assert.ok(Math.abs(stack.hydrogenConsumedGPerS - expectedH2) < 1e-6);
  assert.ok(Math.abs(stack.hydrogenSuppliedGPerS - expectedH2 * 1.1) < 1e-6);

  // Water mass produced = H2_consumed * (18.01528 / 2.01588) ≈ 8.9367 * H2
  assert.ok(Math.abs(stack.waterProducedGPerS / stack.hydrogenConsumedGPerS - 18.01528 / 2.01588) < 1e-5);

  // Conservation of energy: grossElectricalPowerW + wasteHeatHhvW == N * I * 1.481
  assert.ok(Math.abs(stack.grossElectricalPowerW + stack.wasteHeatHhvW - 300 * 300 * 1.481) < 1e-6);
  assert.ok(stack.netEfficiencyLhv > 0.45 && stack.netEfficiencyLhv < 0.62);
  assert.ok(stack.grossEfficiencyHhv < stack.grossEfficiencyLhv);
});
