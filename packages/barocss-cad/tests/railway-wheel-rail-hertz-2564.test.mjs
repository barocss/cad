import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeNadalDerailmentLimit,
  analyzeWheelRailContact,
} from '../dist/index.js';

test('Nadal flange-climb derailment L/V limit matches exact trigonometric formula', () => {
  // delta = 68 deg, mu = 0.32 => (tan(68) - 0.32) / (1 + 0.32*tan(68)) = 2.155 / 1.792 = 1.2026
  const limit = computeNadalDerailmentLimit(68, 0.32);
  const expected = (Math.tan((68 * Math.PI) / 180) - 0.32) / (1 + 0.32 * Math.tan((68 * Math.PI) / 180));
  assert.ok(Math.abs(limit - expected) < 1e-12);
  // Higher flange friction reduces derailment safety limit
  assert.ok(computeNadalDerailmentLimit(68, 0.45) < limit);
});

test('UIC60 rail & 460 mm passenger wheel Hertzian contact stress, Carter traction & Klingel wavelength', () => {
  // 100 kN wheel load (20-tonne axle), Rw = 460 mm, rail crown Rr = 300 mm, lateral Y = 45 kN
  const res = analyzeWheelRailContact({
    verticalWheelLoadKn: 100,
    lateralForceKn: 45,
    wheelRadiusMm: 460,
    railCrownRadiusMm: 300,
    frictionCoeffMu: 0.32,
    longitudinalCreepage: 0.002,
    flangeAngleDeg: 68,
    halfTrackGaugeMm: 750,
    equivalentConicity: 0.1,
  });

  // Typical 100 kN wheel-rail contact patch: a ~ 6-9 mm, b ~ 4-7 mm, p_0 ~ 1000-1450 MPa
  assert.ok(res.longitudinalSemiAxisAMm > 5.0 && res.longitudinalSemiAxisAMm < 10.0);
  assert.ok(res.lateralSemiAxisBMm > 3.5 && res.lateralSemiAxisBMm < 8.5);
  assert.ok(res.maxContactPressureMpa > 950 && res.maxContactPressureMpa < 1550);
  assert.ok(Math.abs(res.maxContactPressureMpa - 1.5 * res.meanContactPressureMpa) < 1e-6);
  // Max subsurface shear ~ 0.31 * p_0
  assert.ok(res.maxSubsurfaceShearMpa > 300 && res.maxSubsurfaceShearMpa < 500);
  // Carter traction force bounded by mu * Q = 32 kN
  assert.ok(res.carterTractionForceKn > 5 && res.carterTractionForceKn <= 32.0);
  // L/V = 0.45 << Nadal limit (~1.20) => passes
  assert.equal(res.passesNadalDerailmentCheck, true);
  // Klingel hunting wavelength: 2*pi*sqrt(0.46 * 0.75 / 0.1) = 11.67 m
  assert.ok(Math.abs(res.klingelWavelengthM - 11.67) < 0.1);
});

test('excessive lateral guiding force triggers Nadal flange-climb derailment failure', () => {
  const res = analyzeWheelRailContact({
    verticalWheelLoadKn: 60, // wheel unloading on curve
    lateralForceKn: 75, // L/V = 1.25 > Nadal limit at mu=0.35 (~1.13)
    wheelRadiusMm: 460,
    railCrownRadiusMm: 300,
    frictionCoeffMu: 0.35,
    flangeAngleDeg: 68,
  });
  assert.equal(res.passesNadalDerailmentCheck, false);
  assert.ok(res.derailmentSafetyFactor < 1.0);
});
