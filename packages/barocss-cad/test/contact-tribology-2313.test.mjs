import test from 'node:test';
import assert from 'node:assert/strict';

import {
  analyzeHertzianContact,
  analyzeClutchBrakeThermal,
} from '../dist/index.js';

test('Hertzian 3D Contact Mechanics: exact sphere-on-plane, parallel-cylinder & crossed-cylinder pressure and subsurface shear depth', () => {
  const bearingSteel = {
    name: '52100 Bearing Steel',
    elasticModulusMPa: 207_000,
    poissonsRatio: 0.30,
    yieldStrengthMPa: 2000,
  };

  // 1. Sphere-on-plane: R = 10 mm steel ball pressed against flat steel raceway with F = 1000 N
  const sphere = analyzeHertzianContact({
    geometry: 'sphere-on-plane',
    normalLoadN: 1000,
    radius1MM: 10,
    material1: bearingSteel,
  });

  const eStar = 207_000 / (2 * (1 - 0.09));
  const expectedA = Math.cbrt((3 * 1000 * 10) / (4 * eStar));
  const expectedPMax = (3 * 1000) / (2 * Math.PI * expectedA * expectedA);
  assert.ok(Math.abs(sphere.contactSemiMajorMM - expectedA) < 1e-6);
  assert.ok(Math.abs(sphere.maxContactPressureMPa - expectedPMax) < 1e-4);
  // Classic Hertz sphere subsurface shear maximum for nu=0.30: tau_max = 0.310 * p_max at z = 0.48 * a
  assert.ok(Math.abs(sphere.maxSubsurfaceShearMPa / sphere.maxContactPressureMPa - 0.31) < 0.005);
  assert.ok(Math.abs(sphere.maxShearDepthMM / sphere.contactSemiMajorMM - 0.48) < 0.02);

  // 2. Parallel cylinders (cam-roller / cylindrical roller bearing): R1 = 15 mm, R2 = 30 mm, L = 20 mm, F = 5000 N
  const cyl = analyzeHertzianContact({
    geometry: 'parallel-cylinders',
    normalLoadN: 5000,
    radius1MM: 15,
    radius2MM: 30,
    contactLengthMM: 20,
    material1: bearingSteel,
  });
  const rStarCyl = 1 / (1 / 15 + 1 / 30); // exact 10 mm
  const expectedB = Math.sqrt((4 * 5000 * rStarCyl) / (Math.PI * 20 * eStar));
  const expectedPMaxCyl = (2 * 5000) / (Math.PI * expectedB * 20);
  assert.ok(Math.abs(cyl.equivalentRadiusMM - 10) < 1e-9);
  assert.ok(Math.abs(cyl.contactSemiMinorMM - expectedB) < 1e-6);
  assert.ok(Math.abs(cyl.maxContactPressureMPa - expectedPMaxCyl) < 1e-4);
  // Classic Hertz line-contact subsurface shear maximum: tau_max = 0.300 * p_max at z = 0.786 * b
  assert.ok(Math.abs(cyl.maxSubsurfaceShearMPa / cyl.maxContactPressureMPa - 0.300) < 0.005);
  assert.ok(Math.abs(cyl.maxShearDepthMM / cyl.contactSemiMinorMM - 0.786) < 0.02);

  // 3. Orthogonal 90-deg crossed equal cylinders (R1 = R2 = 10 mm) MUST collapse exactly to circular sphere-on-plane!
  const crossed = analyzeHertzianContact({
    geometry: 'crossed-cylinders',
    normalLoadN: 1000,
    radius1MM: 10,
    radius2MM: 10,
    crossingAngleDeg: 90,
    material1: bearingSteel,
  });
  assert.ok(Math.abs(crossed.contactSemiMajorMM - crossed.contactSemiMinorMM) < 1e-6, 'equal 90-deg crossed cylinders have circular patch');
  assert.ok(
    Math.abs(crossed.maxContactPressureMPa - sphere.maxContactPressureMPa) / sphere.maxContactPressureMPa < 0.01,
    'equal 90-deg crossed cylinders must match sphere-on-plane Hertzian pressure',
  );
});

test('Multi-Plate Friction Clutch & Caliper Disc Brake: exact Uniform-Wear vs Uniform-Pressure torque & adiabatic stopping heat', () => {
  // 1. Single-disc double-sided caliper brake: ri = 90 mm, ro = 140 mm, padArc = 60 deg, 2 faces, mu = 0.35, Fa = 12,000 N
  const brakeWear = analyzeClutchBrakeThermal({
    innerRadiusMM: 90,
    outerRadiusMM: 140,
    padArcAngleDeg: 60,
    frictionFaceCount: 2,
    frictionMu: 0.35,
    actuatingForceN: 12_000,
    wearModel: 'uniform-wear',
    initialRpm: 1200,
    finalRpm: 0,
    rotorInertiaKgM2: 4.5,
    rotorMassKg: 7.0,
    rotorSpecificHeatJPerKgK: 460,
  });

  const brakePress = analyzeClutchBrakeThermal({
    innerRadiusMM: 90,
    outerRadiusMM: 140,
    padArcAngleDeg: 60,
    frictionFaceCount: 2,
    frictionMu: 0.35,
    actuatingForceN: 12_000,
    wearModel: 'uniform-pressure',
    initialRpm: 1200,
    finalRpm: 0,
    rotorInertiaKgM2: 4.5,
    rotorMassKg: 7.0,
    rotorSpecificHeatJPerKgK: 460,
  });

  // Exact Shigley Uniform-Wear re = (90+140)/2 = 115 mm; T = 2 * 0.35 * 12000 * 0.115 = 966 N*m
  assert.ok(Math.abs(brakeWear.effectiveRadiusMM - 115) < 1e-9);
  assert.ok(Math.abs(brakeWear.torqueCapacityNm - 966) < 1e-6);

  // Uniform-Pressure effective radius (2/3)*(ro^3-ri^3)/(ro^2-ri^2) > Uniform-Wear re -> slightly higher torque
  const expectedRePress = (2 / 3) * ((140 ** 3 - 90 ** 3) / (140 ** 2 - 90 ** 2));
  assert.ok(Math.abs(brakePress.effectiveRadiusMM - expectedRePress) < 1e-9);
  assert.ok(brakePress.torqueCapacityNm > brakeWear.torqueCapacityNm);

  // Exact kinetic energy E_k = 0.5 * J * w0^2, stopping time t_s = w0 / (T/J), adiabatic deltaT = E_k / (m * cp)
  const w0 = (2 * Math.PI * 1200) / 60;
  const expectedEk = 0.5 * 4.5 * w0 * w0;
  const expectedStopSec = w0 / (966 / 4.5);
  const expectedDeltaT = expectedEk / (7.0 * 460);
  assert.ok(Math.abs(brakeWear.kineticEnergyDissipatedJ - expectedEk) < 1e-6);
  assert.ok(Math.abs(brakeWear.stoppingTimeSec - expectedStopSec) < 1e-6);
  assert.ok(Math.abs(brakeWear.adiabaticTempRiseC - expectedDeltaT) < 1e-6);
});
