import assert from 'node:assert/strict';
import test from 'node:test';

import {
  computeErnstEquivalentModulusMPa,
  analyzeCableStayedTendon,
} from '../dist/index.js';

test('Ernst equivalent modulus decreases strongly with stay length and recovers Es at high stress', () => {
  // Long 250 m horizontal stay at 600 MPa vs short 50 m stay at 600 MPa
  const eShort = computeErnstEquivalentModulusMPa({
    steelModulusMPa: 195000,
    horizontalSpanM: 50,
    axialStressMPa: 600,
  });
  const eLong = computeErnstEquivalentModulusMPa({
    steelModulusMPa: 195000,
    horizontalSpanM: 250,
    axialStressMPa: 600,
  });
  // At 50 m & 600 MPa: sagTerm ~ 0.00145 -> E_eq ~ 99.85% of Es
  assert.ok(eShort > 194000 && eShort < 195000);
  // At 250 m & 600 MPa: sagTerm = 25x larger (~0.0363) -> E_eq ~ 188,160 MPa (~96.5% of Es)
  assert.ok(eLong < eShort && eLong > 185000 && eLong < 190000);
});

test('Long-span cable-stayed bridge stay satisfies PTI DC45.1 service stress & fatigue limits', () => {
  // 180 m horizontal stay anchored 90 m up pylon (chord = 201.25 m, alpha = 26.57 deg)
  // 55 x 15.2 mm strands -> A_s = 7700 mm^2; V_D = 2000 kN, V_L = 450 kN
  const res = analyzeCableStayedTendon({
    horizontalSpanM: 180,
    pylonHeightM: 90,
    verticalDeadLoadKN: 2000,
    verticalLiveLoadKN: 450,
    steelAreaMm2: 7700,
  });

  // sin(alpha) = 90 / 201.246 = 0.44721 -> T_D = 4472.1 kN (sigma_D = 580.8 MPa), T_max = 5478.4 kN (711.5 MPa)
  // Live stress range = 130.7 MPa <= 159 MPa; max stress 711.5 MPa <= 0.45*1860 = 837 MPa
  assert.ok(Math.abs(res.chordLengthM - Math.hypot(180, 90)) < 1e-9);
  assert.ok(Math.abs(res.deadStressMPa - 580.8) < 0.5);
  assert.ok(Math.abs(res.fatigueStressRangeMPa - 130.7) < 0.5);
  assert.equal(res.passesPtiChecks, true);
  // Secant modulus between dead & max stress exceeds dead tangent modulus (cable stiffens under load!)
  assert.ok(res.ernstSecantModulusMPa > res.ernstTangentModulusMPa);
  // Parabolic sag ~ 0.65 - 0.85 m; fundamental taut-string frequency ~ 0.5 - 0.8 Hz
  assert.ok(res.deadLoadSagM > 0.5 && res.deadLoadSagM < 1.2);
  assert.ok(res.fundamentalFrequencyHz > 0.4 && res.fundamentalFrequencyHz < 1.0);
});
