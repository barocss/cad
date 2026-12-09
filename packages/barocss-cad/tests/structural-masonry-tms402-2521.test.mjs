import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeTms402SlendernessFactor,
  analyzeMasonryWallTms402,
} from '../dist/index.js';

test('TMS 402 slenderness factor continuity at h/r = 99 and reinforced CMU wall design', () => {
  // At h/r = 99, parabolic [1 - (99/140)^2] = 0.500 and Euler (70/99)^2 = 0.500!
  const r99 = computeTms402SlendernessFactor(99);
  const r99Plus = computeTms402SlendernessFactor(99.0001);
  assert.ok(Math.abs(r99 - 0.5) < 1e-3);
  assert.ok(Math.abs(r99 - r99Plus) < 1e-3);

  // 8-in (194 mm) solidly grouted CMU wall, h = 4.2 m, f'm = 13.8 MPa (2000 psi),
  // #5 (200 mm^2) vertical bars @ 813 mm O.C., Pu = 45 kN/m, wind wu = 1.8 kPa
  const wall = analyzeMasonryWallTms402({
    actualThicknessMM: 194,
    clearHeightM: 4.2,
    masonryStrengthFmMPa: 13.8,
    rebarYieldFyMPa: 420,
    verticalBarAreaMM2: 200,
    verticalBarSpacingMM: 813,
    solidlyGrouted: true,
    factoredAxialLoadKNPerM: 45,
    factoredLateralPressureKPa: 1.8,
  });

  // Radius of gyration = 194 / sqrt(12) = 56.0 mm -> h/r = 4200 / 56 = 75.0
  assert.ok(Math.abs(wall.slendernessHOverR - 75.0) < 0.1);
  assert.ok(wall.slendernessReductionFactor > 0.70 && wall.slendernessReductionFactor < 0.73);
  // First-order wind moment = 1.8 * 4.2^2 / 8 = 3.969 kN*m/m
  assert.ok(Math.abs(wall.firstOrderMomentKNMPerM - 3.969) < 1e-6);
  assert.ok(wall.magnifiedMomentKNMPerM > wall.firstOrderMomentKNMPerM);
  assert.ok(wall.factoredMomentCapacityKNMPerM > 10 && wall.factoredMomentCapacityKNMPerM < 18);
  assert.ok(wall.factoredAxialCapacityKNPerM > 800);
  assert.equal(wall.compliant, true);

  // Tall slender wall under heavy lateral wind fails flexure check
  const overloaded = analyzeMasonryWallTms402({
    actualThicknessMM: 194,
    clearHeightM: 7.5,
    masonryStrengthFmMPa: 13.8,
    verticalBarAreaMM2: 200,
    verticalBarSpacingMM: 1219,
    factoredAxialLoadKNPerM: 20,
    factoredLateralPressureKPa: 3.5,
  });
  assert.equal(overloaded.compliant, false);
  assert.ok(overloaded.flexureUtilization > 1.0);
});
