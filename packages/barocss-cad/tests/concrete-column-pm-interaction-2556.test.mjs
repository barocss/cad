import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeAciBeta1,
  computeAciPhiFactor,
  analyzeRcColumnPmInteraction,
} from '../dist/index.js';

test('ACI 318 beta1 and phi transition factors match code thresholds', () => {
  assert.equal(computeAciBeta1(28), 0.85);
  assert.ok(Math.abs(computeAciBeta1(42) - 0.75) < 1e-9);
  assert.equal(computeAciBeta1(60), 0.65);

  // Tied column phi = 0.65 at eps_t <= 0.0021, 0.90 at eps_t >= 0.0051
  assert.equal(computeAciPhiFactor(0.001, 420, 200000, 'tied'), 0.65);
  assert.equal(computeAciPhiFactor(0.006, 420, 200000, 'tied'), 0.9);
  assert.equal(computeAciPhiFactor(0.001, 420, 200000, 'spiral'), 0.75);
});

test('500x500 mm tied RC column P-M interaction envelope, balanced point & capacity check', () => {
  // 500x500 mm column, 8-#25 bars (Ast = 4080 mm^2, rho_g = 1.63%), f'c = 35 MPa, fy = 420 MPa
  const res = analyzeRcColumnPmInteraction({
    widthMm: 500,
    depthMm: 500,
    rebarCentroidCoverMm: 65,
    totalRebarAreaMm2: 4080,
    concreteStrengthMpa: 35,
    steelYieldMpa: 420,
    confinement: 'tied',
    appliedAxialPuKn: 1800,
    appliedMomentMuKnM: 220,
    unsupportedLengthM: 3.6,
  });

  assert.equal(res.grossAreaMm2, 250000);
  assert.equal(res.passesRebarRatioLimits, true);
  // Pure axial cap: P0 = 0.85*35*(250000-4080) + 420*4080 = 9030 kN => phiPn_max = 0.65*0.80*9030 = 4695 kN
  assert.ok(Math.abs(res.maxDesignAxialPhiPnMaxKn - 4695.6) < 5);
  // Balanced moment exceeds pure bending moment (classic P-M nose)
  assert.ok(res.balancedPoint.designPhiMnKnM > res.pureBendingPhiM0KnM);
  assert.ok(res.balancedPoint.designPhiPnKn > 1000 && res.balancedPoint.designPhiPnKn < 2800);
  // Short stocky column (k*lu/r = 3600/150 = 24 <= 34) => delta_ns = 1.0
  assert.equal(res.isSlender, false);
  assert.equal(res.momentMagnifierDeltaNs, 1.0);
  assert.equal(res.passesCapacityCheck, true);
});

test('slender column activates ACI 318 moment magnifier delta_ns > 1 and overload fails check', () => {
  const slender = analyzeRcColumnPmInteraction({
    widthMm: 400,
    depthMm: 400,
    rebarCentroidCoverMm: 60,
    totalRebarAreaMm2: 3200,
    concreteStrengthMpa: 30,
    steelYieldMpa: 420,
    appliedAxialPuKn: 1500,
    appliedMomentMuKnM: 120,
    unsupportedLengthM: 6.0, // k*lu/r = 6000 / 120 = 50 > 34
    effectiveLengthFactorK: 1.0,
  });

  assert.equal(slender.isSlender, true);
  assert.ok(slender.slendernessRatioKluOverR > 48);
  assert.ok(slender.momentMagnifierDeltaNs > 1.25);
  assert.ok(slender.magnifiedMomentMcKnM > 150);

  // Extreme overload fails capacity check
  const overloaded = analyzeRcColumnPmInteraction({
    widthMm: 400,
    depthMm: 400,
    rebarCentroidCoverMm: 60,
    totalRebarAreaMm2: 3200,
    concreteStrengthMpa: 30,
    steelYieldMpa: 420,
    appliedAxialPuKn: 3500, // exceeds phiPn_max
    appliedMomentMuKnM: 100,
  });
  assert.equal(overloaded.passesCapacityCheck, false);
});
