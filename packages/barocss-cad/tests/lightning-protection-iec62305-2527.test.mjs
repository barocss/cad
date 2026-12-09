import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeRollingSphereProtection,
  computeLightningSeparationDistance,
  analyzeEarthRodGrounding,
} from '../dist/index.js';

test('IEC 62305-3 rolling-sphere mast protection radius, double-mast sag & side-flash separation', () => {
  // LPL I (R = 20 m), mast height 10 m, rooftop chiller height 3 m, second mast 16 m away
  const rs = analyzeRollingSphereProtection({
    protectionLevel: 'I',
    mastHeightM: 10,
    objectHeightM: 3,
    secondMastSpacingM: 16,
  });

  assert.equal(rs.rollingSphereRadiusRM, 20);
  assert.equal(rs.minInterceptionCurrentKA, 3);
  // Base radius = sqrt(10 * (40 - 10)) = sqrt(300) = 17.3205 m
  assert.ok(Math.abs(rs.protectionRadiusAtBaseM - Math.sqrt(300)) < 1e-6);
  // Object height 3 m -> xObj = sqrt(3 * 37) = 10.5356 m -> r_p = 6.7848 m
  assert.ok(Math.abs(rs.protectionRadiusAtObjectM - (Math.sqrt(300) - Math.sqrt(111))) < 1e-6);
  // Double-mast sag at d = 16 m (halfD = 8 m): p = 20 - sqrt(400 - 64) = 1.6697 m -> h_prot = 8.33 m > 3 m!
  assert.ok(rs.doubleMastSagDepthM !== null && Math.abs(rs.doubleMastSagDepthM - (20 - Math.sqrt(336))) < 1e-6);
  assert.equal(rs.doubleMastObjectProtected, true);

  // Side-flash separation distance: LPL II (ki = 0.06), 4 down-conductors (kc = 0.44), air (km = 1.0), l = 15 m
  const sep = computeLightningSeparationDistance({
    protectionLevel: 'II',
    conductorLengthM: 15,
    downConductorCount: 4,
    medium: 'air',
  });
  assert.ok(Math.abs(sep.requiredSeparationDistanceM - 0.06 * 0.44 * 15) < 1e-9);
});

test('Dwight vertical earth-rod resistance and parallel multi-rod mutual coupling', () => {
  // 100 Ohm*m soil, 3.0 m rod, 16 mm diameter (a = 0.008 m):
  // R_1 = (100 / (2*pi*3)) * (ln(12 / 0.008) - 1) = 5.305 * 6.313 = 33.49 Ohm
  const single = analyzeEarthRodGrounding({
    soilResistivityOhmM: 100,
    rodLengthM: 3.0,
    rodDiameterMM: 16,
    rodCount: 1,
    targetResistanceOhm: 10,
  });
  const expectedR1 = (100 / (2 * Math.PI * 3.0)) * (Math.log(12.0 / 0.008) - 1);
  assert.ok(Math.abs(single.singleRodResistanceOhm - expectedR1) < 1e-6);
  assert.equal(single.meetsTargetResistance, false);

  // 4 rods in parallel spaced 6 m apart drops resistance below 10 Ohm target (with realistic mutual coupling > R1/4)
  const quad = analyzeEarthRodGrounding({
    soilResistivityOhmM: 100,
    rodLengthM: 3.0,
    rodDiameterMM: 16,
    rodCount: 4,
    rodSpacingM: 6.0,
    targetResistanceOhm: 10,
  });
  assert.ok(quad.totalEarthResistanceOhm > single.singleRodResistanceOhm / 4);
  assert.ok(quad.totalEarthResistanceOhm < 10.0);
  assert.equal(quad.meetsTargetResistance, true);
});
