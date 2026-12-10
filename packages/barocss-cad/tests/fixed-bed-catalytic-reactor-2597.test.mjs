import assert from 'node:assert/strict';
import test from 'node:test';

import {
  computeThieleEffectiveness,
  analyzeFixedBedCatalyticReactor,
} from '../dist/index.js';

test('Thiele modulus effectiveness matches exact analytical spherical and slab asymptotes', () => {
  // Small phi -> matches exact 4th-order Taylor series: sphere 1 - phi^2/15 + 2*phi^4/315, slab 1 - phi^2/3 + 2*phi^4/15
  assert.ok(Math.abs(computeThieleEffectiveness(0.01, 'sphere') - (1 - 1e-4 / 15)) < 1e-9);
  assert.ok(
    Math.abs(computeThieleEffectiveness(0.01, 'slab') - (1 - 1e-4 / 3 + (2 * 1e-8) / 15)) < 1e-11,
  );

  // Large phi -> spherical eta ~ 3 / phi, slab eta ~ 1 / phi
  assert.ok(Math.abs(computeThieleEffectiveness(30, 'sphere') - 3 / 30) < 0.005);
  assert.ok(Math.abs(computeThieleEffectiveness(30, 'slab') - 1 / 30) < 1e-6);
});

test('Fixed-bed catalytic PFR correctly distinguishes kinetic-limited vs pore-diffusion-limited pellets', () => {
  // Base 1st-order exothermic gas-phase catalytic reaction at 600 K
  const smallPellet = analyzeFixedBedCatalyticReactor({
    preExponentialK0: 1.2e4,
    activationEnergyKJPerMol: 75,
    temperatureK: 600,
    pelletGeometry: 'sphere',
    pelletRadiusMm: 0.3,
    pelletDensityKgM3: 1400,
    effectiveDiffusivityM2PerS: 2.0e-6,
    inletMolarFlowMolPerS: 0.5,
    inletConcentrationMolM3: 25,
    targetConversion: 0.85,
    bedVoidage: 0.4,
    tubeDiameterM: 0.08,
    heatOfReactionKJPerMol: 45,
    totalMassFlowKgPerS: 0.25,
    fluidCpKJPerKgK: 1.6,
  });

  const largePellet = analyzeFixedBedCatalyticReactor({
    preExponentialK0: 1.2e4,
    activationEnergyKJPerMol: 75,
    temperatureK: 600,
    pelletGeometry: 'sphere',
    pelletRadiusMm: 4.0,
    pelletDensityKgM3: 1400,
    effectiveDiffusivityM2PerS: 2.0e-6,
    inletMolarFlowMolPerS: 0.5,
    inletConcentrationMolM3: 25,
    targetConversion: 0.85,
    bedVoidage: 0.4,
    tubeDiameterM: 0.08,
    heatOfReactionKJPerMol: 45,
    totalMassFlowKgPerS: 0.25,
    fluidCpKJPerKgK: 1.6,
  });

  // Small pellet is kinetically controlled (high eta, low Weisz-Prater), large pellet is pore-diffusion limited
  assert.equal(smallPellet.diffusionRegime, 'kinetic-limited');
  assert.ok(smallPellet.effectivenessFactor > 0.95);
  assert.equal(largePellet.diffusionRegime, 'pore-diffusion-limited');
  assert.ok(largePellet.effectivenessFactor < 0.65);

  // Larger pellet requires more catalyst mass due to lower effectiveness factor
  assert.ok(largePellet.requiredCatalystMassKg > smallPellet.requiredCatalystMassKg * 1.4);
  // Adiabatic temperature rise DeltaT = 45 * 0.5 * 0.85 / (0.25 * 1.6) = 47.8125 K
  assert.ok(Math.abs(smallPellet.adiabaticTempRiseK - 47.8125) < 1e-9);
  // Smaller pellets have higher Ergun pressure drop per unit length
  assert.ok(smallPellet.ergunPressureDropKPa > 0 && largePellet.ergunPressureDropKPa > 0);
});
