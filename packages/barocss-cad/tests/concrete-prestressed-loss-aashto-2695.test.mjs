import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzePrestressedConcreteLosses } from '../dist/index.js';

test('Post-tensioned bridge girder computes friction, wobble, anchor-set influence zone & long-term AASHTO losses', () => {
  const nearAnchor = analyzePrestressedConcreteLosses({
    systemType: 'post_tensioned',
    jackingStressMpa: 1488,
    concreteTransferStrengthMpa: 38,
    concreteStressAtCgsMpa: 11.5,
    superimposedDeadStressAtCgsMpa: 2.5,
    ambientRelativeHumidityPercent: 70,
    distanceFromJackingEndM: 8,
    cumulativeAngularChangeRad: 0.12,
    frictionCoeffMu: 0.2,
    wobbleCoeffKPerM: 0.00066,
    anchorSetSlipMm: 6.0,
    numberOfPostTensionedTendons: 4,
    lowRelaxationStrand: true,
  });

  // Friction loss = 1488 * (1 - exp(-(0.00066*8 + 0.20*0.12))) = 42.93 MPa
  assert.ok(nearAnchor.frictionLossMpa > 40 && nearAnchor.frictionLossMpa < 46);
  // x_set ~ sqrt(196500 * 0.006 / 5.37) ~ 14.8 m > 8 m -> anchor set loss active at 8 m!
  assert.ok(nearAnchor.anchorSetInfluenceLengthM > 12 && nearAnchor.anchorSetInfluenceLengthM < 18);
  assert.ok(nearAnchor.anchorSetLossMpa > 50);
  assert.ok(nearAnchor.totalLossPercent > 15 && nearAnchor.totalLossPercent < 30);
  assert.ok(nearAnchor.finalEffectivePrestressFpeMpa > 1050 && nearAnchor.finalEffectivePrestressFpeMpa < 1300);

  // Far from jacking end (x = 25 m > x_set) -> zero anchor set loss
  const midSpan = analyzePrestressedConcreteLosses({
    systemType: 'post_tensioned',
    jackingStressMpa: 1488,
    concreteTransferStrengthMpa: 38,
    concreteStressAtCgsMpa: 11.5,
    superimposedDeadStressAtCgsMpa: 2.5,
    ambientRelativeHumidityPercent: 70,
    distanceFromJackingEndM: 25,
    cumulativeAngularChangeRad: 0.35,
    frictionCoeffMu: 0.2,
    wobbleCoeffKPerM: 0.00066,
    anchorSetSlipMm: 6.0,
    numberOfPostTensionedTendons: 4,
    lowRelaxationStrand: true,
  });
  assert.equal(midSpan.anchorSetLossMpa, 0);
  assert.ok(midSpan.frictionLossMpa > nearAnchor.frictionLossMpa);
});

test('Pre-tensioned girder has zero friction/anchor loss, full elastic shortening, and higher loss for stress-relieved strand', () => {
  const lowRelax = analyzePrestressedConcreteLosses({
    systemType: 'pre_tensioned',
    jackingStressMpa: 1395,
    concreteTransferStrengthMpa: 40,
    concreteStressAtCgsMpa: 12.0,
    superimposedDeadStressAtCgsMpa: 2.0,
    ambientRelativeHumidityPercent: 65,
    lowRelaxationStrand: true,
  });
  const stressRelieved = analyzePrestressedConcreteLosses({
    systemType: 'pre_tensioned',
    jackingStressMpa: 1395,
    concreteTransferStrengthMpa: 40,
    concreteStressAtCgsMpa: 12.0,
    superimposedDeadStressAtCgsMpa: 2.0,
    ambientRelativeHumidityPercent: 65,
    lowRelaxationStrand: false,
  });

  assert.equal(lowRelax.frictionLossMpa, 0);
  assert.equal(lowRelax.anchorSetLossMpa, 0);
  assert.ok(lowRelax.elasticShorteningLossMpa > 65 && lowRelax.elasticShorteningLossMpa < 90);
  assert.ok(stressRelieved.relaxationLossMpa > 3 * lowRelax.relaxationLossMpa);
});
