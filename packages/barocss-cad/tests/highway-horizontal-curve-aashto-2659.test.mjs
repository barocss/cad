import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeClothoidSpiralOffsets,
  analyzeHighwayHorizontalCurve,
} from '../dist/index.js';

test('Euler clothoid spiral Fresnel offsets match classical small-angle p = Ls^2 / (24*R) & k = Ls / 2', () => {
  const R = 500;
  const Ls = 80;
  const res = computeClothoidSpiralOffsets(R, Ls);
  assert.ok(Math.abs(res.thetaRad - Ls / (2 * R)) < 1e-12);
  // Classical leading-order checks: p ~ Ls^2 / (24 R) = 0.5333 m, k ~ Ls / 2 = 40 m
  assert.ok(Math.abs(res.shiftPM - (Ls * Ls) / (24 * R)) < 0.002);
  assert.ok(Math.abs(res.shiftKM - Ls / 2) < 0.05);
  assert.ok(res.xM < Ls && res.yM > 0);
});

test('AASHTO 100 km/h highway horizontal curve verifies R_min, clothoid geometry & sightline HSO', () => {
  const res = analyzeHighwayHorizontalCurve({
    designSpeedKph: 100,
    curveRadiusM: 450,
    deflectionAngleDeg: 36,
    superelevationRate: 0.06,
    maxSideFrictionFactor: 0.12,
    laneWidthM: 3.6,
    lanesRotated: 1,
    maxRelativeGradient: 0.0044,
  });

  // R_min = 100^2 / (127 * 0.18) = 437.45 m <= 450 m
  assert.ok(Math.abs(res.minimumRadiusM - 437.445) < 0.1);
  assert.equal(res.meetsMinimumRadius, true);
  assert.ok(res.sideFrictionDemand < 0.12 && res.sideFrictionDemand > 0.10);

  // Simple circular curve geometry for R = 450 m, Delta = 36 deg
  const halfDelta = (18 * Math.PI) / 180;
  assert.ok(Math.abs(res.simpleTangentM - 450 * Math.tan(halfDelta)) < 1e-9);
  assert.ok(Math.abs(res.simpleArcLengthM - 450 * (36 * Math.PI) / 180) < 1e-9);
  assert.equal(res.spiral.validSpiralFit, true);
  assert.ok(res.spiral.totalTangentTsM > res.simpleTangentM);
  assert.ok(res.spiral.totalSpiralizedLengthM > res.simpleArcLengthM);

  // Stopping sight distance ~185 m at 100 km/h -> HSO ~ R*(1 - cos(S/(2R))) ~ 9.4 m
  assert.ok(res.stoppingSightDistanceM > 175 && res.stoppingSightDistanceM < 195);
  assert.ok(res.horizontalSightlineOffsetM > 8 && res.horizontalSightlineOffsetM < 12);
});
