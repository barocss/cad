import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeIttc57FrictionCoeff,
  analyzeShipPropulsionHoltrop,
} from '../dist/index.js';

test('ITTC-1957 model-ship frictional resistance coefficient matches exact formula', () => {
  // At Re = 10^9 => log10(Re) = 9 => C_F = 0.075 / 49 = 0.0015306
  const cf = computeIttc57FrictionCoeff(1e9);
  assert.ok(Math.abs(cf - 0.075 / 49) < 1e-12);
});

test('180 m cargo ship Holtrop-Mennen resistance, wake/thrust deduction & propulsion power', () => {
  // Handy/Panamax general cargo / container feeder: L = 180 m, B = 28 m, T = 10 m, CB = 0.72, V = 18 kn
  const res = analyzeShipPropulsionHoltrop({
    waterlineLengthM: 180,
    beamM: 28,
    draftM: 10,
    blockCoefficientCB: 0.72,
    serviceSpeedKnots: 18,
  });

  // Displacement = 180 * 28 * 10 * 0.72 * 1.025 = 37,195 tonnes
  assert.ok(Math.abs(res.displacementTonnes - 37195.2) < 1.0);
  // Froude number = (18 * 0.514444) / sqrt(9.80665 * 180) ≈ 0.220
  assert.ok(res.froudeNumber > 0.21 && res.froudeNumber < 0.23);
  assert.ok(res.formFactorOnePlusK1 > 1.1 && res.formFactorOnePlusK1 < 1.38);
  assert.ok(res.hullEfficiencyEtaH > 1.0 && res.hullEfficiencyEtaH < 1.35);
  assert.ok(res.quasiPropulsiveCoeffEtaD > 0.62 && res.quasiPropulsiveCoeffEtaD < 0.85);
  // 180 m cargo ship at 18 knots requires roughly 6–18 MW brake power
  assert.ok(res.installedBrakePowerKw > 5000 && res.installedBrakePowerKw < 22000);
  assert.ok(res.deliveredPowerKw > res.effectivePowerKw);
  assert.ok(res.admiraltyCoefficient > 250 && res.admiraltyCoefficient < 1200);
});

test('propulsion power grows faster than cubic speed due to wave-making drag at higher Froude number', () => {
  const base = {
    waterlineLengthM: 140,
    beamM: 22,
    draftM: 8,
    blockCoefficientCB: 0.65,
  };
  const slow = analyzeShipPropulsionHoltrop({ ...base, serviceSpeedKnots: 14 });
  const fast = analyzeShipPropulsionHoltrop({ ...base, serviceSpeedKnots: 21 });
  // Speed ratio = 1.5 => V^3 = 3.375; with wave drag growth, power ratio exceeds 3.3
  assert.ok(fast.effectivePowerKw / slow.effectivePowerKw > 3.3);
  assert.ok(fast.waveMakingResistanceKn > slow.waveMakingResistanceKn * 2);
});
