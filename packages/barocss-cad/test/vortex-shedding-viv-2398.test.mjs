import test from 'node:test';
import assert from 'node:assert/strict';

import { analyzeVortexSheddingViv } from '../dist/index.js';

test('Wave 24 Item 1 (#2398) — Vortex-Induced Vibration (VIV) & Strouhal Vortex Shedding', async (t) => {
  await t.test('identifies safe sub-resonant operation vs cross-flow lock-in on an industrial steel stack', () => {
    // 1.0 m diameter steel stack, fn = 3.5 Hz, 15 m/s wind => f_s = 0.2*15/1 = 3.0 Hz (r_f = 0.857 -> cross-flow lock-in!)
    const lockin = analyzeVortexSheddingViv({
      diameterM: 1.0,
      exposedLengthM: 25,
      naturalFrequencyHz: 3.5,
      structuralMassPerLengthKgM: 220,
      dampingRatio: 0.005,
      flowVelocityMs: 15,
      fluidDensityKgM3: 1.225,
    });

    assert.ok(Math.abs(lockin.sheddingFrequencyHz - 3.0) < 1e-9);
    assert.ok(Math.abs(lockin.frequencyRatioFsOverFn - 3.0 / 3.5) < 1e-9);
    assert.equal(lockin.lockInStatus, 'crossflow-lockin-risk');
    assert.equal(lockin.asmeFrequencySafe, false);
    assert.ok(lockin.scrutonNumber > 10 && lockin.scrutonNumber < 13);

    // Stiffer chimney (fn = 6.0 Hz) => f_s/f_n = 0.50 with Sc = 11.3 >= 2.5 => ASME safe!
    const safe = analyzeVortexSheddingViv({
      diameterM: 1.0,
      exposedLengthM: 25,
      naturalFrequencyHz: 6.0,
      structuralMassPerLengthKgM: 220,
      dampingRatio: 0.005,
      flowVelocityMs: 15,
      fluidDensityKgM3: 1.225,
    });
    assert.equal(safe.lockInStatus, 'safe');
    assert.equal(safe.asmeFrequencySafe, true);
  });

  await t.test('flags in-line lock-in risk for low-Scruton water-submerged thermowell and bounds Griffin amplitude', () => {
    const waterWell = analyzeVortexSheddingViv({
      diameterM: 0.02,
      exposedLengthM: 0.25,
      naturalFrequencyHz: 100,
      structuralMassPerLengthKgM: 1.2,
      dampingRatio: 0.002,
      flowVelocityMs: 5.0, // f_s = 0.2*5/0.02 = 50 Hz => r_f = 0.50
      fluidDensityKgM3: 998.2,
      dynamicViscosityPaS: 1.002e-3,
    });

    // Submerged in water: Sc = 4*pi*(1.2 + 0.314)*0.002 / (998.2 * 0.0004) = 0.095 << 2.5!
    assert.ok(waterWell.scrutonNumber < 0.2);
    assert.equal(waterWell.lockInStatus, 'inline-lockin-risk');
    assert.equal(waterWell.asmeFrequencySafe, false);
    // Low Scruton gives large resonant cross-flow amplitude (> 1.0 D)
    assert.ok(waterWell.resonantCrossFlowAmplitudeOverD > 1.0);
  });
});
