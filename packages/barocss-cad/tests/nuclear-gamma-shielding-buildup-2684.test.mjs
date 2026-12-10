import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeTaylorBuildupFactor,
  analyzeNuclearGammaShielding,
} from '../dist/index.js';

test('Taylor buildup factor equals exactly 1.0 at zero thickness and strictly exceeds 1.0 for positive optical depth', () => {
  assert.equal(computeTaylorBuildupFactor(0, 2.9, -0.049, 0.14), 1.0);
  const b5 = computeTaylorBuildupFactor(5, 2.9, -0.049, 0.14);
  const b10 = computeTaylorBuildupFactor(10, 2.9, -0.049, 0.14);
  assert.ok(b5 > 2.5 && b10 > b5);
});

test('Co-60 lead & concrete gamma shields verify HVL/TVL, broad-beam buildup penalty & exact required thickness inversion', () => {
  const lead = analyzeNuclearGammaShielding({
    material: 'lead',
    photonEnergyKey: '1.25MeV_Co60',
    unshieldedDoseRateAt1mUSvPerHr: 50000,
    receptorDistanceM: 2.0,
    shieldThicknessCm: 10,
    targetDoseRateUSvPerHr: 10,
  });

  // Inverse-square law: 50000 / 2^2 = 12500 uSv/hr unshielded at 2 m
  assert.equal(lead.unshieldedReceptorDoseRateUSvPerHr, 12500);
  // Lead Co-60 HVL = ln(2) / 0.66 = 1.050 cm, TVL = ln(10) / 0.66 = 3.489 cm
  assert.ok(Math.abs(lead.halfValueLayerCm - Math.LN2 / 0.66) < 1e-9);
  assert.ok(Math.abs(lead.tenthValueLayerCm - Math.LN10 / 0.66) < 1e-9);
  assert.ok(lead.broadBeamDoseRateUSvPerHr > lead.narrowBeamDoseRateUSvPerHr);

  // Re-evaluating at solved requiredThicknessCm must hit targetDoseRateUSvPerHr (10 uSv/hr) to high precision
  const atRequired = analyzeNuclearGammaShielding({
    material: 'lead',
    photonEnergyKey: '1.25MeV_Co60',
    unshieldedDoseRateAt1mUSvPerHr: 50000,
    receptorDistanceM: 2.0,
    shieldThicknessCm: lead.requiredThicknessCm,
    targetDoseRateUSvPerHr: 10,
  });
  assert.ok(Math.abs(atRequired.broadBeamDoseRateUSvPerHr - 10) < 1e-5);
  assert.equal(atRequired.meetsDoseLimit, true);

  // Concrete requires substantially thicker slab than lead for identical Co-60 attenuation
  const concrete = analyzeNuclearGammaShielding({
    material: 'concrete',
    photonEnergyKey: '1.25MeV_Co60',
    unshieldedDoseRateAt1mUSvPerHr: 50000,
    receptorDistanceM: 2.0,
    shieldThicknessCm: 10,
    targetDoseRateUSvPerHr: 10,
  });
  assert.ok(concrete.requiredThicknessCm > 4 * lead.requiredThicknessCm);
});
