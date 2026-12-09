import test from 'node:test';
import assert from 'node:assert/strict';

import {
  analyzeHydraulicAccumulator,
  analyzeWaterHammerSurge,
} from '../dist/index.js';

test('Wave 23 Item 1 (#2394) — Hydraulic Accumulator Sizing & Water-Hammer Surge', async (t) => {
  await t.test('sizes nitrogen bladder accumulator V0 across isothermal precharge & adiabatic discharge', () => {
    // 10 L usable oil between P1 = 100 bar and P2 = 200 bar, P0 = 90 bar (0.9*P1), n1 = 1.0, n2 = 1.4
    const acc = analyzeHydraulicAccumulator({
      minPressureBarAbs: 100,
      maxPressureBarAbs: 200,
      requiredOilVolumeL: 10,
      prechargePolytropicIndex: 1.0,
      workingPolytropicIndex: 1.4,
    });

    // factor = 0.9 * (1 - 0.5^(1/1.4)) = 0.9 * (1 - 0.60951) = 0.35144 => V0 = 10 / 0.35144 = 28.45 L
    assert.ok(Math.abs(acc.prechargePressureBarAbs - 90) < 1e-9);
    assert.ok(Math.abs(acc.accumulatorVolumeL - 28.454) < 0.05);
    assert.equal(acc.bladderCompressionSafe, true);
    assert.ok(acc.peakGasTempC > 75 && acc.peakGasTempC < 90);
    assert.ok(acc.storedHydraulicEnergyKj > 130 && acc.storedHydraulicEnergyKj < 160);

    // Round-trip forward verification: given V0, recovers exact 10 L usable oil
    const fwd = analyzeHydraulicAccumulator({
      minPressureBarAbs: 100,
      maxPressureBarAbs: 200,
      accumulatorVolumeL: acc.accumulatorVolumeL,
    });
    assert.ok(Math.abs(fwd.usableOilVolumeL - 10) < 1e-9);
  });

  await t.test('evaluates elastic pipe wave speed, rapid Joukowsky spike, and gradual closure attenuation', () => {
    // Steel water pipeline: D = 0.2 m, t = 8 mm, L = 300 m, v0 = 2.0 m/s
    const rapid = analyzeWaterHammerSurge({
      pipeInnerDiameterM: 0.2,
      pipeWallThicknessM: 0.008,
      pipeLengthM: 300,
      initialVelocityMs: 2.0,
      valveClosureTimeS: 0.2, // < 2*L/c (~0.47 s) => rapid Joukowsky
      operatingPressurePa: 500_000,
      fluidDensityKgM3: 998.2,
      fluidBulkModulusPa: 2.15e9,
      pipeElasticModulusPa: 207e9,
      pipeYieldStrengthMpa: 250,
    });

    // c = sqrt((2.15e9/998.2) / (1 + (2.15/207)*(200/8))) = sqrt(2.1539e6 / 1.2597) = 1307.6 m/s
    assert.ok(Math.abs(rapid.waveSpeedMs - 1307.6) < 2.0);
    assert.equal(rapid.regime, 'rapid-joukowsky');
    // dP = 998.2 * 1307.6 * 2.0 = 2.61 MPa = 26.1 bar
    assert.ok(Math.abs(rapid.surgePressureRiseBar - 26.1) < 0.2);
    assert.ok(rapid.hoopSafetyFactor !== null && rapid.hoopSafetyFactor > 5);

    // Slow closure (2.0 s >> 0.46 s) attenuates spike by T_crit / t_c
    const slow = analyzeWaterHammerSurge({
      pipeInnerDiameterM: 0.2,
      pipeWallThicknessM: 0.008,
      pipeLengthM: 300,
      initialVelocityMs: 2.0,
      valveClosureTimeS: 2.0,
      operatingPressurePa: 500_000,
      fluidDensityKgM3: 998.2,
      fluidBulkModulusPa: 2.15e9,
      pipeElasticModulusPa: 207e9,
    });
    assert.equal(slow.regime, 'gradual-attenuated');
    assert.ok(slow.surgePressureRisePa < rapid.surgePressureRisePa * 0.25);
  });
});
