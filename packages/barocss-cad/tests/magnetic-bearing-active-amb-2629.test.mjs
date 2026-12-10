import assert from 'node:assert/strict';
import test from 'node:test';

import {
  computeAmbLinearizedStiffness,
  analyzeActiveMagneticBearing,
} from '../dist/index.js';

test('AMB linearized stiffnesses satisfy exact k_i / |k_x| = g0 / I_0 identity', () => {
  const lin = computeAmbLinearizedStiffness({
    poleFaceAreaMm2: 600,
    turnsPerPolePair: 120,
    nominalAirgapMm: 0.5,
    biasCurrentA: 4.0,
    poleHalfAngleDeg: 22.5,
  });

  // Exact analytical ratio: |k_x| (N/mm) / k_i (N/A) === I_0 / g0_mm = 4.0 / 0.5 = 8.0 A/mm
  assert.ok(
    Math.abs(lin.negativePositionStiffnessNPerMm / lin.currentStiffnessNPerA - 8.0) < 1e-9,
  );
  assert.ok(lin.currentStiffnessNPerA > 150 && lin.currentStiffnessNPerA < 250);
});

test('Active Magnetic Bearing nonlinear force agrees with linearized model at zero displacement & checks saturation', () => {
  // At x = 0, differential quadratic terms cancel identically: F_net === k_i * i_c EXACTLY!
  const centered = analyzeActiveMagneticBearing({
    poleFaceAreaMm2: 600,
    turnsPerPolePair: 120,
    nominalAirgapMm: 0.5,
    poleHalfAngleDeg: 22.5,
    biasCurrentA: 4.0,
    controlCurrentA: 2.5,
    rotorDisplacementMm: 0,
    saturationFluxDensityT: 1.5,
    coilResistanceOhm: 0.4,
  });

  assert.ok(Math.abs(centered.netForceN - centered.linearizedForceN) < 1e-9);
  assert.equal(centered.withinLinearFluxRegion, true);
  assert.ok(centered.peakAirgapFluxDensityT > 0.8 && centered.peakAirgapFluxDensityT < 1.2);
  assert.ok(centered.saturationLoadCapacityN > centered.netForceN);
  // Copper loss = 0.4 * ((4+2.5)^2 + (4-2.5)^2) = 0.4 * (42.25 + 2.25) = 17.8 W
  assert.ok(Math.abs(centered.copperLossW - 17.8) < 1e-9);

  // Large positive rotor displacement increases nonlinear attractive pull beyond linearized estimate
  const eccentric = analyzeActiveMagneticBearing({
    poleFaceAreaMm2: 600,
    turnsPerPolePair: 120,
    nominalAirgapMm: 0.5,
    biasCurrentA: 4.0,
    controlCurrentA: 2.5,
    rotorDisplacementMm: 0.2,
  });
  assert.ok(eccentric.netForceN > eccentric.linearizedForceN);
  assert.ok(eccentric.peakAirgapFluxDensityT > centered.peakAirgapFluxDensityT);
});
