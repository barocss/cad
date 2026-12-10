import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeThorntonFlooding,
  analyzeLiquidLiquidExtractionColumn,
} from '../dist/index.js';

test('Thornton flooding holdup equals exact 1/3 at unity phase flow ratio and obeys slip balance', () => {
  const equalFlow = computeThorntonFlooding(1.0, 0.12);
  assert.ok(Math.abs(equalFlow.floodingHoldupFraction - 1 / 3) < 1e-9);
  // U_d,f = U_c,f = 2 * 0.12 * (1/9) * (2/3) = 0.017778 m/s
  assert.ok(Math.abs(equalFlow.floodingDispersedVelocityMPerS - (0.12 * 4) / 27) < 1e-9);
  assert.ok(
    Math.abs(equalFlow.floodingDispersedVelocityMPerS - equalFlow.floodingContinuousVelocityMPerS) < 1e-9
  );

  // Verify Thornton identity: U_d/phi + U_c/(1-phi) == v_0 * (1 - phi) for arbitrary Rq = 0.65
  const asym = computeThorntonFlooding(0.65, 0.1);
  const lhs =
    asym.floodingDispersedVelocityMPerS / asym.floodingHoldupFraction +
    asym.floodingContinuousVelocityMPerS / (1 - asym.floodingHoldupFraction);
  const rhs = 0.1 * (1 - asym.floodingHoldupFraction);
  assert.ok(Math.abs(lhs - rhs) < 1e-9);
});

test('Countercurrent LLE column satisfies Kremser stage limit at E=1, mass balance & column sizing', () => {
  // Exact Kremser unity limit: E = Kd * (Qs/Qf) = 1.0, yS = 0, xF = 20, xN = 4 -> Psi = 5 -> N_th = 4.0
  const unity = analyzeLiquidLiquidExtractionColumn({
    feedVolumetricRateM3PerHr: 10,
    solventVolumetricRateM3PerHr: 5,
    feedSoluteConcKgPerM3: 20,
    targetRaffinateConcKgPerM3: 4,
    distributionCoefficientKd: 2.0,
    characteristicDropletVelocityMPerS: 0.08,
  });
  assert.equal(unity.thermodynamicallyFeasible, true);
  assert.ok(Math.abs(unity.extractionFactorE - 1.0) < 1e-12);
  assert.ok(Math.abs(unity.theoreticalStages - 4.0) < 1e-6);

  // Industrial extraction at E = 1.6 for 95% solute recovery
  const industrial = analyzeLiquidLiquidExtractionColumn({
    feedVolumetricRateM3PerHr: 12,
    solventVolumetricRateM3PerHr: 8,
    feedSoluteConcKgPerM3: 25,
    targetRaffinateConcKgPerM3: 1.25,
    distributionCoefficientKd: 2.4,
    characteristicDropletVelocityMPerS: 0.09,
    floodingApproachFraction: 0.6,
    hetsM: 0.9,
  });
  assert.equal(industrial.thermodynamicallyFeasible, true);
  assert.ok(Math.abs(industrial.soluteRecoveryFraction - 0.95) < 1e-12);
  // Mass balance check: Qf * (xF - xN) == Qs * (y1 - yS)
  assert.ok(Math.abs(industrial.soluteExtractedKgPerHr - 8 * industrial.outletExtractConcKgPerM3) < 1e-9);
  assert.ok(industrial.theoreticalStages > 4 && industrial.theoreticalStages < 6);
  assert.ok(industrial.columnDiameterM > 0.4 && industrial.columnDiameterM < 1.2);
  assert.ok(industrial.activeColumnHeightM > 3.5 && industrial.activeColumnHeightM < 6.0);
});
