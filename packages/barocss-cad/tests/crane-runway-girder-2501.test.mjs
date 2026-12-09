import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeTwoWheelMaxMoment,
  computeTwoWheelMaxDeflectionMM,
  analyzeCraneRunwayGirder,
} from '../dist/index.js';

test('Eddy theorem two-wheel moving load max moment and single-wheel crossover at a = (2-sqrt(2))*L', () => {
  // Span L = 10 m, P = 100 kN, spacing a = 3 m (< 5.858 m) -> M_max = (100 / 20) * (10 - 1.5)^2 = 361.25 kN*m
  const two = computeTwoWheelMaxMoment(10, 100, 3);
  assert.equal(two.bothWheelsOnSpan, true);
  assert.ok(Math.abs(two.maxMomentKNM - 361.25) < 1e-9);
  assert.ok(Math.abs(two.criticalWheelPosM - 4.25) < 1e-9);

  // When a = 6.5 m > 5.858 m, single centered wheel governs: M_max = P*L/4 = 250 kN*m
  const one = computeTwoWheelMaxMoment(10, 100, 6.5);
  assert.equal(one.bothWheelsOnSpan, false);
  assert.ok(Math.abs(one.maxMomentKNM - 250) < 1e-9);

  // Two-wheel symmetric deflection matches closed-form P*c*(3L^2 - 4c^2)/(24*E*I) = 12.2014 mm
  const dMM = computeTwoWheelMaxDeflectionMM(10, 100, 3, 200000, 1.5e9);
  const expectedDMM = (1e5 * 3500 * (3 * 1e8 - 4 * 3500 * 3500)) / (24 * 200000 * 1.5e9);
  assert.ok(Math.abs(dMM - expectedDMM) < 1e-9);
});

test('AISC Design Guide 7 cab-operated crane runway girder biaxial stress & L/800 deflection check', () => {
  // 10-ton (100 kN) cab-operated bridge crane, 9 m runway girder (W610x125 + C380x50 cap channel approx):
  const res = analyzeCraneRunwayGirder({
    spanM: 9.0,
    maxStaticWheelLoadKN: 110,
    wheelSpacingM: 3.2,
    ratedCapacityKN: 100,
    trolleyWeightKN: 25,
    wheelsOnGirder: 2,
    serviceClass: 'cab-standard',
    girderSelfWeightKNPerM: 2.2,
    momentOfInertiaIxMM4: 1.45e9,
    sectionModulusSxMM3: 4.5e6,
    topFlangeInertiaIyMM4: 1.2e8,
    topFlangeModulusSyMM3: 6.2e5,
    yieldStrengthMPa: 345,
  });

  assert.equal(res.verticalImpactFactor, 0.25);
  assert.ok(Math.abs(res.wheelLoadWithImpactKN - 137.5) < 1e-9);
  // Lateral force = 0.20 * (100 + 25) = 25 kN across 4 bridge wheels -> 6.25 kN per wheel
  assert.ok(Math.abs(res.lateralForcePerWheelKN - 6.25) < 1e-9);
  // Longitudinal braking = 10% of (2 * 110 kN) = 22 kN
  assert.ok(Math.abs(res.longitudinalTractiveForceKN - 22.0) < 1e-9);

  assert.ok(res.totalMomentXKNM > 420 && res.totalMomentXKNM < 470);
  assert.ok(res.maxSupportShearKN > 220 && res.maxSupportShearKN < 260);
  assert.equal(res.requiredVerticalSpanRatio, 800);
  assert.ok(res.verticalDeflectionSpanRatio > 800);
  assert.ok(res.horizontalDeflectionSpanRatio > 400);
  assert.ok(res.biaxialInteractionRatio < 0.75);
  assert.equal(res.overallCompliant, true);
});
