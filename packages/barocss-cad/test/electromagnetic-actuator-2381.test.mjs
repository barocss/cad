import test from 'node:test';
import assert from 'node:assert/strict';

import {
  analyzeSolenoidActuator,
  analyzeVoiceCoilActuator,
} from '../dist/index.js';

test('Wave 21 Item 2 (#2381) — Electromagnetic Solenoid & Voice-Coil Lorentz Actuator Sizing', async (t) => {
  await t.test('evaluates DC solenoid Maxwell pull force, saturation, copper fill, and hot thermal equilibrium', () => {
    const sol = analyzeSolenoidActuator({
      airGapM: 0.002, // 2 mm gap
      poleAreaM2: 4e-4, // 20x20 mm pole face
      gapCount: 1,
      turns: 600,
      wireDiameterMm: 0.45,
      meanTurnLengthM: 0.11,
      bobbinWindowAreaMm2: 180,
      supplyVoltageV: 12,
      dutyCycle: 0.5,
      ambientTempC: 25,
      coilThermalResistanceKW: 8,
    });

    assert.equal(sol.fillFactorFeasible, true);
    assert.ok(sol.copperFillFactor > 0.5 && sol.copperFillFactor < 0.58);
    assert.ok(sol.hotResistanceOhm > sol.resistanceAt20COhm);
    // R_20 ~= 6.97 Ohm, hot equilibrium ~86 C => R_hot ~= 8.8 Ohm, I ~= 1.37 A
    assert.ok(sol.operatingCurrentA > 1.2 && sol.operatingCurrentA < 1.6);
    assert.ok(sol.fluxDensityT > 0.35 && sol.fluxDensityT < 0.6);
    assert.ok(sol.pullForceN > 20 && sol.pullForceN < 60);
    assert.ok(sol.inductanceH > 0.05 && sol.inductanceH < 0.25);
    assert.equal(sol.thermallySafe, true);

    // Over-voltage continuous duty (24V, 100% duty) triggers thermallySafe = false
    const overheated = analyzeSolenoidActuator({
      airGapM: 0.002,
      poleAreaM2: 4e-4,
      turns: 600,
      wireDiameterMm: 0.45,
      meanTurnLengthM: 0.11,
      bobbinWindowAreaMm2: 180,
      supplyVoltageV: 24,
      dutyCycle: 1.0,
      coilThermalResistanceKW: 8,
    });
    assert.equal(overheated.thermallySafe, false);

    // Very small gap (0.1 mm) drives core into magnetic saturation at B_sat = 1.6 T
    const sat = analyzeSolenoidActuator({
      airGapM: 0.0001,
      poleAreaM2: 4e-4,
      turns: 600,
      wireDiameterMm: 0.45,
      meanTurnLengthM: 0.11,
      bobbinWindowAreaMm2: 180,
      currentA: 2.0,
      saturationFluxDensityT: 1.6,
    });
    assert.equal(sat.magneticallySaturated, true);
    assert.equal(sat.fluxDensityT, 1.6);
  });

  await t.test('evaluates voice-coil actuator Lorentz thrust, motor constant Km, acceleration, and bandwidth', () => {
    const vca = analyzeVoiceCoilActuator({
      airGapFluxDensityT: 0.65,
      activeWireLengthM: 18.0,
      coilResistanceOhm: 4.0,
      coilInductanceH: 0.0015,
      currentA: 3.0,
      movingMassKg: 0.12,
    });

    // K_f = 0.65 * 18 = 11.7 N/A, F = 35.1 N, K_m = 11.7 / 2 = 5.85 N/sqrt(W)
    assert.ok(Math.abs(vca.forceConstantNPerA - 11.7) < 1e-12);
    assert.ok(Math.abs(vca.motorConstantNPerSqrtW - 5.85) < 1e-12);
    assert.ok(Math.abs(vca.lorentzForceN - 35.1) < 1e-12);
    assert.ok(Math.abs(vca.powerDissipationW - 36.0) < 1e-12);
    assert.ok(vca.peakAccelerationG > 29 && vca.peakAccelerationG < 30.5);
    assert.ok(vca.electricalBandwidthHz > 420 && vca.electricalBandwidthHz < 430);
  });
});
