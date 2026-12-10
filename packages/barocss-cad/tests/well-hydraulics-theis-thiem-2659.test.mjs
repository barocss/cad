import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeTheisWellFunction,
  analyzeWellHydraulics,
} from '../dist/index.js';

test('Theis well function W(u) = E1(u) matches Abramowitz & Stegun benchmarks across small & large u', () => {
  // Known exact E_1(u) reference values:
  // E_1(0.01) = 4.0379295765, E_1(0.1) = 1.8229239584, E_1(1.0) = 0.2193839344, E_1(2.0) = 0.0489005107
  assert.ok(Math.abs(computeTheisWellFunction(0.01) - 4.0379296) < 1e-5);
  assert.ok(Math.abs(computeTheisWellFunction(0.1) - 1.8229240) < 1e-5);
  assert.ok(Math.abs(computeTheisWellFunction(1.0) - 0.2193839) < 1e-5);
  assert.ok(Math.abs(computeTheisWellFunction(2.0) - 0.0489005) < 1e-5);
});

test('Confined Theis/Cooper-Jacob and unconfined Dupuit pumping tests maintain physical monotonicity', () => {
  // Classic confined aquifer pumping test: Q = 2500 m3/day, K = 20 m/day, b = 25 m (T = 500 m2/day), S = 2e-4
  const confined = analyzeWellHydraulics({
    aquiferType: 'confined',
    pumpingRateM3PerDay: 2500,
    hydraulicConductivityMPerDay: 20,
    saturatedThicknessM: 25,
    storativity: 2e-4,
    wellRadiusM: 0.15,
    observationRadiusM: 50,
    pumpingDurationDays: 1.0,
    radiusOfInfluenceM: 500,
  });

  assert.equal(confined.transmissivityM2PerDay, 500);
  // u = 50^2 * 2e-4 / (4 * 500 * 1) = 0.00025 <= 0.01 -> Cooper-Jacob valid!
  assert.ok(Math.abs(confined.theisArgumentU - 0.00025) < 1e-9);
  assert.equal(confined.cooperJacobValid, true);
  assert.ok(confined.cooperJacobErrorPercent < 0.05, `CJ error ${confined.cooperJacobErrorPercent}%`);
  assert.ok(confined.wellFaceTransientDrawdownM > confined.transientDrawdownM);
  assert.ok(confined.transientDrawdownM > 2.5 && confined.transientDrawdownM < 3.5);
  assert.equal(confined.withinSustainableDrawdown, true);

  // Unconfined aquifer: Dupuit quadratic drawdown exceeds equivalent confined linear drawdown
  const unconfined = analyzeWellHydraulics({
    aquiferType: 'unconfined',
    pumpingRateM3PerDay: 1200,
    hydraulicConductivityMPerDay: 15,
    saturatedThicknessM: 20,
    storativity: 0.18,
    wellRadiusM: 0.2,
    observationRadiusM: 25,
    pumpingDurationDays: 5.0,
    radiusOfInfluenceM: 300,
  });
  const confinedSame = analyzeWellHydraulics({
    aquiferType: 'confined',
    pumpingRateM3PerDay: 1200,
    hydraulicConductivityMPerDay: 15,
    saturatedThicknessM: 20,
    storativity: 0.18,
    wellRadiusM: 0.2,
    observationRadiusM: 25,
    pumpingDurationDays: 5.0,
    radiusOfInfluenceM: 300,
  });
  assert.ok(unconfined.steadyStateDrawdownM > confinedSame.steadyStateDrawdownM);
  assert.ok(unconfined.transientDrawdownM > confinedSame.transientDrawdownM);
  assert.ok(unconfined.transientSpecificCapacityM2PerDay > 0);
});
