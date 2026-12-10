import assert from 'node:assert/strict';
import test from 'node:test';

import {
  computeApi650CourseThicknessMm,
  analyzeApi650StorageTank,
} from '../dist/index.js';

test('API 650 1-Foot Method matches exact SI formula & minimum nominal shell plate thickness', () => {
  // D = 30 m, H = 14.4 m, G = 0.85, Sd = 160 MPa, St = 171 MPa, CA = 3.0 mm
  // td = 4.9 * 30 * (14.4 - 0.3) * 0.85 / 160 + 3.0 = 11.01 + 3.0 = 14.01 mm
  // tt = 4.9 * 30 * 14.1 / 171 = 12.12 mm -> td governs!
  const res = computeApi650CourseThicknessMm({
    tankDiameterM: 30,
    liquidHeadM: 14.4,
    specificGravity: 0.85,
    designStressMPa: 160,
    hydroTestStressMPa: 171,
    corrosionAllowanceMm: 3.0,
  });
  assert.ok(Math.abs(res.designThicknessMm - 14.01) < 0.02);
  assert.ok(Math.abs(res.hydroTestThicknessMm - 12.12) < 0.02);
  assert.ok(Math.abs(res.governingThicknessMm - res.designThicknessMm) < 1e-9);
});

test('30 m crude oil API 650 tank produces monotonically tapering courses, wind girder Z & stability check', () => {
  const tank = analyzeApi650StorageTank({
    tankDiameterM: 30,
    shellHeightM: 14.4,
    courseCount: 6,
    specificGravity: 0.85,
    designStressMPa: 160,
    hydroTestStressMPa: 171,
    corrosionAllowanceMm: 3.0,
    designWindSpeedKmh: 190,
  });

  // Capacity = pi/4 * 30^2 * 14.4 = 10,178.76 m^3 (~64,022 bbl)
  assert.ok(Math.abs(tank.nominalCapacityM3 - 10178.76) < 0.5);
  assert.equal(tank.courses.length, 6);
  // Thickness decreases monotonically from bottom course 1 to top course 6 (floor 6 mm for D=30 m)
  assert.equal(tank.minNominalPlateThicknessMm, 6.0);
  for (let i = 1; i < tank.courses.length; i++) {
    assert.ok(tank.courses[i].governingThicknessMm <= tank.courses[i - 1].governingThicknessMm);
  }
  assert.ok(tank.courses[5].governingThicknessMm >= 6.0);
  // API 650 wind girder Z = 0.058 * 30^2 * 14.4 = 751.68 cm^3
  assert.ok(Math.abs(tank.windGirderSectionModulusCm3 - 751.68) < 0.1);
  // Broad 30 m x 14.4 m squat tank is self-anchored against wind overturning (FS >> 1.5)
  assert.equal(tank.anchorBoltsRequired, false);
  assert.ok(tank.windOverturningSafetyFactor > 4.0);
});
