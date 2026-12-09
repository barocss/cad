import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateShallowFootingBearing,
  evaluateCantileverRetainingWall,
} from '../dist/index.js';

describe('Wave 34 Item 4 (#2462) — Geotechnical Shallow Footing & Retaining Wall Stability', () => {
  it('matches Meyerhof bearing capacity factors and shows water table reduces capacity', () => {
    // Undrained clay (phi = 0) -> Nc = 5.14, Nq = 1.0, Ngamma = 0
    const clay = evaluateShallowFootingBearing({
      widthM: 2.0,
      lengthM: 2.0,
      embedmentDepthM: 1.0,
      cohesionKPa: 60,
      frictionAngleDeg: 0,
      soilUnitWeightKNPerM3: 18,
      appliedLoadKN: 400,
    });
    assert.ok(Math.abs(clay.nc - 5.1416) < 0.01);
    assert.ok(Math.abs(clay.nq - 1.0) < 1e-6);
    assert.equal(clay.nGamma, 0);
    assert.equal(clay.passesBearing, true);

    // Granular sand (phi = 32 deg): Meyerhof Nq ~ 23.18, Ngamma ~ 22.02
    const drySand = evaluateShallowFootingBearing({
      widthM: 2.0,
      lengthM: 3.0,
      embedmentDepthM: 1.2,
      cohesionKPa: 0,
      frictionAngleDeg: 32,
      soilUnitWeightKNPerM3: 19,
      appliedLoadKN: 1200,
    });
    const wetSand = evaluateShallowFootingBearing({
      widthM: 2.0,
      lengthM: 3.0,
      embedmentDepthM: 1.2,
      cohesionKPa: 0,
      frictionAngleDeg: 32,
      soilUnitWeightKNPerM3: 19,
      appliedLoadKN: 1200,
      waterTableDepthM: 0.5, // shallow groundwater submerges footing!
    });
    assert.ok(Math.abs(drySand.nq - 23.18) < 0.2);
    assert.ok(wetSand.ultimateBearingCapacityKPa < drySand.ultimateBearingCapacityKPa * 0.65);
  });

  it('evaluates cantilever retaining wall Rankine K_a, overturning, sliding & middle-third checks', () => {
    // 5 m tall cantilever wall, 3.6 m base, phi = 30 deg (Ka = 1/3, Kp = 3), gamma = 18 kN/m^3
    // Pa = 0.5 * (1/3) * 18 * 25 = 75 kN/m, Mo = 75 * (5/3) = 125 kN·m/m
    const stable = evaluateCantileverRetainingWall({
      wallHeightM: 5.0,
      baseWidthM: 3.6,
      stabilizingWeightKNPerM: 280,
      weightLeverArmFromToeM: 2.1,
      backfillUnitWeightKNPerM3: 18,
      backfillFrictionAngleDeg: 30,
      passiveToeDepthM: 0.8,
      allowableBearingKPa: 220,
    });

    assert.ok(Math.abs(stable.rankineKa - 1 / 3) < 1e-6);
    assert.ok(Math.abs(stable.rankineKp - 3) < 1e-6);
    assert.ok(Math.abs(stable.activeSoilThrustKNPerM - 75) < 1e-6);
    assert.ok(Math.abs(stable.overturningMomentKNmPerM - 125) < 1e-6);
    assert.equal(stable.passesOverturning, true);
    assert.equal(stable.passesSliding, true);
    assert.equal(stable.withinMiddleThird, true);
    assert.equal(stable.overallStable, true);
    assert.ok(stable.toePressureKPa > stable.heelPressureKPa && stable.heelPressureKPa > 0);
  });

  it('detects sliding and middle-third instability when base is too narrow or light', () => {
    const unstable = evaluateCantileverRetainingWall({
      wallHeightM: 6.0,
      baseWidthM: 2.2,
      stabilizingWeightKNPerM: 120,
      weightLeverArmFromToeM: 1.2,
      backfillUnitWeightKNPerM3: 19,
      backfillFrictionAngleDeg: 28,
      surchargeKPa: 15,
    });
    assert.equal(unstable.passesSliding, false);
    assert.equal(unstable.overallStable, false);
  });
});
