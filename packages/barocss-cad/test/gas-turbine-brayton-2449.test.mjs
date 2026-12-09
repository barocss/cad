import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateBraytonPowerCycle,
  evaluateTurbojetPropulsion,
} from '../dist/index.js';

describe('Wave 32 Item 4 (#2449) — Gas Turbine Brayton Cycle & Turbojet Propulsion', () => {
  it('matches Cengel & Boles ideal and real Brayton cycle with regeneration efficiency boost', () => {
    // Simple real cycle: T1 = 300 K, rp = 8, T3 = 1300 K, eta_c = 0.85, eta_t = 0.88
    const simple = evaluateBraytonPowerCycle({
      ambientTempK: 300,
      pressureRatio: 8,
      turbineInletTempK: 1300,
      compressorEfficiency: 0.85,
      turbineEfficiency: 0.88,
      regeneratorEffectiveness: 0,
      massFlowKgPerS: 10,
    });
    const regen = evaluateBraytonPowerCycle({
      ambientTempK: 300,
      pressureRatio: 8,
      turbineInletTempK: 1300,
      compressorEfficiency: 0.85,
      turbineEfficiency: 0.88,
      regeneratorEffectiveness: 0.8,
      massFlowKgPerS: 10,
    });

    // Ideal air-standard Brayton efficiency at rp=8, gamma=1.4: 1 - 8^(-0.285714) = 0.4479
    assert.ok(Math.abs(simple.idealBraytonEfficiency - 0.4479) < 0.002);
    assert.ok(simple.thermalEfficiency > 0.25 && simple.thermalEfficiency < simple.idealBraytonEfficiency);
    assert.ok(simple.backWorkRatio > 0.45 && simple.backWorkRatio < 0.65);
    assert.equal(regen.regenerationActive, true);
    // Regeneration at moderate rp = 8 significantly increases thermal efficiency without changing net work
    assert.ok(Math.abs(regen.netSpecificWorkKJPerKg - simple.netSpecificWorkKJPerKg) < 1e-9);
    assert.ok(regen.thermalEfficiency > simple.thermalEfficiency + 0.08);
    assert.ok(regen.thermalEfficiency < regen.carnotEfficiency);
  });

  it('evaluates cruise turbojet specific thrust, TSFC, and overall propulsion efficiency', () => {
    // High-altitude subsonic cruise: T0 = 216.65 K, M0 = 0.85, pi_c = 12, TIT = 1500 K
    const jet = evaluateTurbojetPropulsion({
      ambientTempK: 216.65,
      flightMach: 0.85,
      compressorPressureRatio: 12,
      turbineInletTempK: 1500,
      airMassFlowKgPerS: 50,
    });

    assert.ok(jet.flightVelocityMPerS > 245 && jet.flightVelocityMPerS < 256);
    assert.ok(jet.nozzleExitVelocityMPerS > 750 && jet.nozzleExitVelocityMPerS < 1100);
    assert.ok(jet.specificThrustNsPerKg > 500 && jet.specificThrustNsPerKg < 900);
    assert.ok(jet.totalThrustN > 25000);
    // Classic turbojet cruise TSFC ~ 22-35 g/(kN·s)
    assert.ok(jet.tsfcGPerKNs > 20 && jet.tsfcGPerKNs < 40, `TSFC=${jet.tsfcGPerKNs}`);
    assert.ok(jet.propulsiveEfficiency > 0.35 && jet.propulsiveEfficiency < 0.65);
    assert.ok(jet.overallEfficiency > 0.15 && jet.overallEfficiency < 0.40);
  });

  it('rejects invalid pressure ratio and TIT <= ambient temperature', () => {
    assert.throws(
      () =>
        evaluateBraytonPowerCycle({
          ambientTempK: 300,
          pressureRatio: 1.0,
          turbineInletTempK: 1200,
        }),
      /pressureRatio/,
    );
    assert.throws(
      () =>
        evaluateTurbojetPropulsion({
          ambientTempK: 288,
          flightMach: 0,
          compressorPressureRatio: 10,
          turbineInletTempK: 250,
        }),
      /turbineInletTempK/,
    );
  });
});
