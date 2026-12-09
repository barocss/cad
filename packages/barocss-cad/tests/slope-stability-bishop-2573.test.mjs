import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeInfiniteSlopeFs,
  evaluateBishopCircle,
  analyzeSlopeStabilityBishop,
} from '../dist/index.js';

test('infinite-slope translational FS matches analytical dry & pore-pressure limits', () => {
  // Cohesionless dry sand: phi' = 35 deg on beta = 25 deg slope => tan(35)/tan(25) = 1.5015
  const fsDry = computeInfiniteSlopeFs(25, 0, 35, 19, 2.0, 0);
  assert.ok(Math.abs(fsDry - Math.tan((35 * Math.PI) / 180) / Math.tan((25 * Math.PI) / 180)) < 1e-9);

  // Pore-water pressure r_u = 0.35 lowers effective normal stress and FS markedly
  const fsWet = computeInfiniteSlopeFs(25, 0, 35, 19, 2.0, 0.35);
  assert.ok(fsWet < fsDry * 0.65);
});

test('Simplified Bishop circular-slip stability converges above Fellenius OMS and checks safety', () => {
  // 10 m tall 30-deg cohesive-frictional embankment (c' = 18 kPa, phi' = 28 deg, gamma = 19 kN/m^3)
  const dryRes = analyzeSlopeStabilityBishop({
    slopeHeightM: 10,
    slopeAngleDeg: 30,
    soilUnitWeightKnPerM3: 19,
    cohesionKpa: 18,
    frictionAngleDeg: 28,
    porePressureRatioRu: 0,
    seismicCoeffKh: 0,
    targetFactorOfSafety: 1.5,
  });

  assert.ok(dryRes.criticalCircle.sliceCount >= 12);
  assert.ok(dryRes.criticalCircle.convergedIterations >= 1);
  // Bishop FS is classically slightly higher than conservative Fellenius OMS
  assert.ok(dryRes.bishopFactorOfSafety >= dryRes.felleniusFactorOfSafety * 0.99);
  assert.ok(dryRes.bishopFactorOfSafety > 1.5 && dryRes.bishopFactorOfSafety < 2.8);
  assert.equal(dryRes.passesStabilityCheck, true);

  // High pore pressure (r_u = 0.4) + pseudostatic earthquake (k_h = 0.20) drops FS sharply
  const seismicWet = analyzeSlopeStabilityBishop({
    slopeHeightM: 10,
    slopeAngleDeg: 30,
    soilUnitWeightKnPerM3: 19,
    cohesionKpa: 18,
    frictionAngleDeg: 28,
    porePressureRatioRu: 0.4,
    seismicCoeffKh: 0.2,
    targetFactorOfSafety: 1.1,
  });
  assert.ok(seismicWet.bishopFactorOfSafety < dryRes.bishopFactorOfSafety * 0.65);
});

test('explicit user slip circle evaluation returns finite positive driving & resisting moments', () => {
  const c = evaluateBishopCircle(4, 15, Math.hypot(4, 15), 10, 35, 19, 15, 25, 0.1, 0, 20);
  assert.ok(c.totalSlidingWeightKnPerM > 500);
  assert.ok(c.drivingMomentKnMPerM > 1000);
  assert.ok(c.resistingMomentKnMPerM > 1000);
  assert.ok(c.bishopFactorOfSafety > 0.8 && c.bishopFactorOfSafety < 3.0);
});
