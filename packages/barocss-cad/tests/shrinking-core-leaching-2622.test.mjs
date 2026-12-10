import assert from 'node:assert/strict';
import test from 'node:test';

import {
  computeShrinkingCoreTimeS,
  analyzeShrinkingCoreLeaching,
} from '../dist/index.js';

test('Levenspiel shrinking-core conversion laws satisfy exact half-radius (X = 7/8) identities', () => {
  // When unreacted core radius shrinks to half (r_c/R = 0.5), X_B = 1 - 0.5^3 = 0.875:
  //  - film: t/tau_film = 0.875
  //  - ash:  t/tau_ash  = 1 - 3*(0.25) + 2*(0.125) = 0.500 EXACTLY!
  //  - rxn:  t/tau_rxn  = 1 - 0.5 = 0.500 EXACTLY!
  const res = computeShrinkingCoreTimeS({
    conversion: 0.875,
    tauFilmS: 100,
    tauAshS: 200,
    tauReactionS: 300,
  });
  assert.ok(Math.abs(res.filmTimeS - 87.5) < 1e-12);
  assert.ok(Math.abs(res.ashTimeS - 100) < 1e-12);
  assert.ok(Math.abs(res.reactionTimeS - 150) < 1e-12);
  assert.ok(Math.abs(res.totalTimeS - 337.5) < 1e-12);
});

test('Hydrometallurgical leaching identifies ash-layer control & exact inverse residence-time conversion', () => {
  // 2 mm radius copper-oxide ore particle leached in acid (ash-layer pore diffusion dominated)
  const res = analyzeShrinkingCoreLeaching({
    particleRadiusMm: 2.0,
    solidMolarDensityMolM3: 40000,
    bulkFluidConcMolM3: 1000,
    stoichiometricB: 1.0,
    filmMassTransferMPerS: 5e-4,
    ashDiffusivityM2PerS: 1e-9,
    surfaceRateConstantMPerS: 2e-4,
    targetConversion: 0.9,
  });

  // tau_ash = 40000 * (0.002)^2 / (6 * 1000 * 1e-9) = 26666.7 s >> tau_rxn = 400 s >> tau_film = 53.3 s
  assert.equal(res.controllingMechanism, 'ash-layer-diffusion');
  assert.ok(res.ashResistanceShare > 0.95);
  assert.ok(Math.abs(res.unreactedCoreRadiusRatio - Math.cbrt(0.1)) < 1e-12);

  // Passing solved timeToTargetConversionS back as residenceTimeS recovers exact targetConversion = 0.90
  const roundTrip = analyzeShrinkingCoreLeaching({
    particleRadiusMm: 2.0,
    solidMolarDensityMolM3: 40000,
    bulkFluidConcMolM3: 1000,
    stoichiometricB: 1.0,
    filmMassTransferMPerS: 5e-4,
    ashDiffusivityM2PerS: 1e-9,
    surfaceRateConstantMPerS: 2e-4,
    targetConversion: 0.9,
    residenceTimeS: res.timeToTargetConversionS,
  });
  assert.ok(Math.abs(roundTrip.conversionAtResidenceTime - 0.9) < 1e-9);
});
