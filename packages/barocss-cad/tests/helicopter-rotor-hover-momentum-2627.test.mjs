import assert from 'node:assert/strict';
import test from 'node:test';

import {
  computeIsaAirDensityKgM3,
  analyzeRotorHoverMomentum,
} from '../dist/index.js';

test('ISA troposphere air density matches exact sea-level 1.225 and 3000 m (~0.909) standard values', () => {
  assert.ok(Math.abs(computeIsaAirDensityKgM3(0) - 1.225) < 1e-9);
  assert.ok(Math.abs(computeIsaAirDensityKgM3(3000) - 0.90925) < 0.002);
});

test('Medium helicopter & eVTOL hover model matches Figure of Merit, altitude penalty & Cheeseman-Bennett IGE', () => {
  // 4500 kg utility helicopter, single 12 m 4-blade rotor (chord 0.35 m), V_tip = 210 m/s
  const ogeSea = analyzeRotorHoverMomentum({
    grossMassKg: 4500,
    rotorCount: 1,
    rotorDiameterM: 12.0,
    bladesPerRotor: 4,
    bladeChordM: 0.35,
    tipSpeedMPerS: 210,
    altitudeM: 0,
  });

  // Realistic helicopter hover FM ~ 0.65 - 0.80 and total hover power ~ 550 - 850 kW
  assert.ok(ogeSea.figureOfMerit > 0.65 && ogeSea.figureOfMerit < 0.82);
  assert.ok(ogeSea.totalPowerOgeKW > 550 && ogeSea.totalPowerOgeKW < 850);
  assert.equal(ogeSea.igeInducedFactor, 1.0);

  // Hovering In-Ground-Effect at z = 6 m (z/R = 1.0): Cheeseman-Bennett induced factor = 1 - 1/16 = 0.9375
  const ige = analyzeRotorHoverMomentum({
    grossMassKg: 4500,
    rotorCount: 1,
    rotorDiameterM: 12.0,
    bladesPerRotor: 4,
    bladeChordM: 0.35,
    tipSpeedMPerS: 210,
    altitudeM: 0,
    heightAboveGroundM: 6.0,
  });
  assert.ok(Math.abs(ige.igeInducedFactor - 15 / 16) < 1e-12);
  assert.ok(ige.totalPowerIgeKW < ogeSea.totalPowerOgeKW);

  // High altitude (3000 m) lowers air density -> increases induced power
  const highAlt = analyzeRotorHoverMomentum({
    grossMassKg: 4500,
    rotorCount: 1,
    rotorDiameterM: 12.0,
    bladesPerRotor: 4,
    bladeChordM: 0.35,
    tipSpeedMPerS: 210,
    altitudeM: 3000,
  });
  assert.ok(highAlt.inducedPowerOgeKW > ogeSea.inducedPowerOgeKW * 1.12);
});
