import assert from 'node:assert/strict';
import test from 'node:test';

import {
  computeBlastScaledOverpressureKPa,
  analyzeBlastAirblastKingery,
} from '../dist/index.js';

test('Kinney-Graham free-air scaled overpressure matches textbook Z = 1, 5, 10 m/kg^(1/3) benchmarks', () => {
  // Textbook benchmarks: Z=1 -> ~1000 kPa, Z=5 -> ~29 kPa, Z=10 -> ~10 kPa
  const pZ1 = computeBlastScaledOverpressureKPa(1.0);
  const pZ5 = computeBlastScaledOverpressureKPa(5.0);
  const pZ10 = computeBlastScaledOverpressureKPa(10.0);

  assert.ok(pZ1 > 920 && pZ1 < 1080);
  assert.ok(pZ5 > 26 && pZ5 < 33);
  assert.ok(pZ10 > 8.5 && pZ10 < 12);
});

test('Hemispherical surface burst amplifies overpressure & obeys exact Rankine-Hugoniot reflection factor (2..8)', () => {
  // 1000 kg TNT (W^(1/3) = 10) at 50 m standoff (Z = 5.0 m/kg^(1/3))
  const freeAir = analyzeBlastAirblastKingery({
    tntMassKg: 1000,
    standoffDistanceM: 50,
    burstType: 'spherical-free-air',
  });
  const surface = analyzeBlastAirblastKingery({
    tntMassKg: 1000,
    standoffDistanceM: 50,
    burstType: 'hemispherical-surface',
  });

  // Surface burst 1.8x reflection produces significantly higher incident & reflected overpressures
  assert.ok(surface.incidentOverpressureKPa > freeAir.incidentOverpressureKPa * 1.25);
  assert.ok(surface.reflectionFactor > 2.0 && surface.reflectionFactor < 8.0);
  assert.ok(surface.shockMachNumber > 1.0 && surface.shockVelocityMPerS > 340.3);
  assert.ok(surface.positiveDurationMs > 25 && surface.positiveDurationMs < 60);
  assert.ok(surface.reflectedImpulseKPaMs > surface.incidentImpulseKPaMs * 2);

  // Near-field strong shock (Z = 0.8) has reflection factor > 4 and severe structural damage class
  const nearField = analyzeBlastAirblastKingery({
    tntMassKg: 1000,
    standoffDistanceM: 8,
    burstType: 'hemispherical-surface',
  });
  assert.equal(nearField.damageClass, 'severe-structural');
  assert.ok(nearField.reflectionFactor > 5.0 && nearField.reflectionFactor < 8.0);
});
