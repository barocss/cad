import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeRizkSaltationVelocity,
  analyzeDilutePneumaticConveying,
} from '../dist/index.js';

test('Dilute-phase pneumatic conveying Rizk saltation velocity, pressure drop breakdown, and blower power', () => {
  const vSaltFine = computeRizkSaltationVelocity(0.15, 0.2, 4.0);
  const vSaltCoarse = computeRizkSaltationVelocity(0.15, 2.0, 4.0);
  assert.ok(vSaltCoarse > vSaltFine);
  assert.ok(vSaltFine > 8 && vSaltFine < 18);

  // 150 mm ID pipeline, 60 m horizontal + 15 m vertical lift, 4 bends, 1.5 kg/s pellets (0.5 mm), 0.55 kg/s air
  const res = analyzeDilutePneumaticConveying({
    pipeInnerDiameterMM: 150,
    horizontalLengthM: 60,
    verticalLiftM: 15,
    bendCount90Deg: 4,
    solidsMassRateKgPerS: 1.5,
    gasMassRateKgPerS: 0.55,
    particleDensityKgPerM3: 1100,
    particleDiameterMM: 0.5,
    gasDensityKgPerM3: 1.25,
  });

  // Solids loading ratio = 1.5 / 0.55 = 2.727 (dilute phase)
  assert.ok(Math.abs(res.solidsLoadingRatio - 1.5 / 0.55) < 1e-6);
  // Gas velocity = (0.55/1.25) / (pi * 0.075^2) = 24.9 m/s > 1.2 * v_salt
  assert.ok(res.gasVelocityMPerS > 22 && res.gasVelocityMPerS < 28);
  assert.equal(res.safeDilutePhaseFlow, true);
  assert.ok(res.particleVelocityMPerS < res.gasVelocityMPerS);

  // Sum of pressure drop components equals total pressure drop exactly
  const sumKPa =
    res.accelerationLossKPa +
    res.gasFrictionLossKPa +
    res.solidsFrictionLossKPa +
    res.verticalElevationLossKPa +
    res.bendLossKPa;
  assert.ok(Math.abs(sumKPa - res.totalPressureDropKPa) < 1e-9);
  assert.ok(res.totalPressureDropKPa > 8 && res.totalPressureDropKPa < 35);
  assert.ok(res.requiredBlowerPowerKW > 5 && res.requiredBlowerPowerKW < 30);

  // Dropping air flow too low violates saltation safety
  const plugged = analyzeDilutePneumaticConveying({
    pipeInnerDiameterMM: 150,
    horizontalLengthM: 60,
    verticalLiftM: 15,
    bendCount90Deg: 4,
    solidsMassRateKgPerS: 2.5,
    gasMassRateKgPerS: 0.25,
    particleDensityKgPerM3: 1500,
    particleDiameterMM: 1.5,
  });
  assert.equal(plugged.safeDilutePhaseFlow, false);
});
