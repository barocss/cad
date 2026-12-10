import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateBurrillCavitationLimits,
  analyzeNavalPropellerCavitation,
} from '../dist/index.js';

test('Burrill back-cavitation envelopes increase monotonically with sigma_0.7R and match chart benchmarks', () => {
  const low = evaluateBurrillCavitationLimits(0.2);
  const mid = evaluateBurrillCavitationLimits(0.5);
  assert.ok(low.limit2_5Pct < low.limit5Pct && low.limit5Pct < low.limit10Pct);
  assert.ok(mid.limit5Pct > low.limit5Pct);
  assert.ok(Math.abs(low.limit2_5Pct - 0.085) < 0.005);
  assert.ok(Math.abs(mid.limit5Pct - 0.228) < 0.005);
});

test('Merchant cargo ship propeller verifies hull efficiency, Burrill cavitation margin & Keller EAR', () => {
  const merchant = analyzeNavalPropellerCavitation({
    shipSpeedKnots: 16,
    propellerDiameterM: 6.2,
    shaftRpm: 105,
    thrustKn: 720,
    expandedBladeAreaRatio: 0.65,
    bladeCountZ: 4,
    pitchToDiameterRatio: 0.92,
    shaftImmersionM: 6.0,
    wakeFractionW: 0.28,
    thrustDeductionT: 0.19,
    vesselClass: 'merchant_single',
  });

  // Hull efficiency eta_H = (1 - 0.19) / (1 - 0.28) = 1.125
  assert.ok(Math.abs(merchant.hullEfficiency - 0.81 / 0.72) < 1e-9);
  assert.ok(Math.abs(merchant.effectivePowerKw / merchant.thrustPowerKw - merchant.hullEfficiency) < 1e-9);
  assert.ok(merchant.cavitationNumber07R > 0.35 && merchant.cavitationNumber07R < 0.75);
  assert.equal(merchant.meetsKellerAreaRatio, true);
  assert.ok(
    merchant.cavitationStatus === 'safe_under_2.5pct' ||
      merchant.cavitationStatus === 'moderate_2.5_to_5pct'
  );

  // Overloaded shallow-immersion small-area propeller trips heavy/excessive cavitation & Keller check
  const cavitating = analyzeNavalPropellerCavitation({
    shipSpeedKnots: 22,
    propellerDiameterM: 4.0,
    shaftRpm: 220,
    thrustKn: 950,
    expandedBladeAreaRatio: 0.42,
    bladeCountZ: 4,
    pitchToDiameterRatio: 1.0,
    shaftImmersionM: 2.5,
    vesselClass: 'merchant_single',
  });
  assert.equal(cavitating.meetsKellerAreaRatio, false);
  assert.equal(cavitating.cavitationStatus, 'excessive_over_10pct');
});
