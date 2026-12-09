import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeZiviVoidFraction,
  computeHomogeneousVoidFraction,
  analyzeTwoPhasePipeFlow,
} from '../dist/index.js';

test('Zivi void fraction is strictly below homogeneous void fraction for rho_L > rho_G', () => {
  // Steam-water at moderate pressure (rho_L = 850, rho_G = 10, x = 0.2)
  const aHom = computeHomogeneousVoidFraction(0.2, 850, 10);
  const aZivi = computeZiviVoidFraction(0.2, 850, 10);
  // Homogeneous: 1/(1 + 4*(10/850)) = 0.955; Zivi slip S = 85^(1/3) = 4.4 => 0.828
  assert.ok(aHom > 0.94 && aHom < 0.97);
  assert.ok(aZivi > 0.80 && aZivi < 0.86);
  assert.ok(aZivi < aHom);
});

test('Lockhart-Martinelli Chisholm turbulent-turbulent R410A/steam evaporating pipe flow', () => {
  // Boiling two-phase refrigerant in 15 mm ID tube, L = 4 m, x = 0.35 -> 0.65
  const res = analyzeTwoPhasePipeFlow({
    totalMassFlowKgPerS: 0.08,
    vaporQuality: 0.35,
    outletVaporQuality: 0.65,
    pipeDiameterM: 0.015,
    pipeLengthM: 4.0,
    inclinationDeg: 0,
    liquidDensityKgPerM3: 1100,
    vaporDensityKgPerM3: 45,
    liquidViscosityPaS: 1.5e-4,
    vaporViscosityPaS: 1.3e-5,
  });

  assert.equal(res.viscosityRegime, 'tt');
  assert.equal(res.chisholmC, 20);
  // Two-phase friction gradient must exceed both single-phase liquid and vapor gradients
  assert.ok(res.twoPhaseFrictionGradientPaPerM > res.liquidOnlyFrictionGradientPaPerM);
  assert.ok(res.twoPhaseFrictionGradientPaPerM > res.vaporOnlyFrictionGradientPaPerM);
  assert.ok(res.phiLiquidSquared > 1);
  // Evaporating flow (x_out > x_in) produces positive accelerational pressure drop
  assert.ok(res.accelerationalPressureDropPa > 0);
  assert.equal(res.gravitationalPressureDropPa, 0);
  assert.ok(res.totalPressureDropPa > res.frictionalPressureDropPa);
});

test('vertical upward two-phase riser adds positive hydrostatic gravity pressure drop', () => {
  const base = {
    totalMassFlowKgPerS: 0.25,
    vaporQuality: 0.15,
    pipeDiameterM: 0.05,
    pipeLengthM: 10.0,
    liquidDensityKgPerM3: 900,
    vaporDensityKgPerM3: 20,
    liquidViscosityPaS: 2.0e-4,
    vaporViscosityPaS: 1.5e-5,
  };
  const horiz = analyzeTwoPhasePipeFlow({ ...base, inclinationDeg: 0 });
  const vert = analyzeTwoPhasePipeFlow({ ...base, inclinationDeg: 90 });

  assert.equal(horiz.gravitationalPressureDropPa, 0);
  assert.ok(vert.gravitationalPressureDropPa > 10000);
  assert.ok(vert.totalPressureDropPa > horiz.totalPressureDropPa + 10000);
});
