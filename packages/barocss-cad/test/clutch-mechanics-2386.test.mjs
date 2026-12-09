import test from 'node:test';
import assert from 'node:assert/strict';

import {
  analyzeFrictionPlateClutch,
  analyzeCentrifugalClutch,
} from '../dist/index.js';

test('Wave 22 Item 2 (#2386) — Multi-Disc, Cone & Centrifugal Friction Clutch Mechanics', async (t) => {
  await t.test('compares uniform-wear vs uniform-pressure multi-plate clutch and checks cone self-wedging', () => {
    const disc = analyzeFrictionPlateClutch({
      outerRadiusM: 0.12,
      innerRadiusM: 0.07,
      frictionCoeff: 0.3,
      frictionSurfaceCount: 4, // 2 driven plates
      axialClampForceN: 5000,
      model: 'uniform-wear',
      engagementDeltaRpm: 1500,
      reflectedInertiaKgM2: 0.35,
      absorbingMassKg: 4.0,
    });

    assert.equal(disc.isConeClutch, false);
    assert.ok(Math.abs(disc.effectiveRadiusWearM - 0.095) < 1e-12);
    // T_wear = 4 * 0.3 * 5000 * 0.095 = 570 N*m
    assert.ok(Math.abs(disc.torqueCapacityNm - 570) < 1e-9);
    // Uniform-pressure effective radius is strictly larger than uniform-wear
    assert.ok(disc.torqueUniformPressureNm > disc.torqueUniformWearNm);
    assert.ok(disc.slipEnergyJ !== null && disc.slipEnergyJ > 4000);
    assert.ok(disc.bulkTempRiseC !== null && disc.bulkTempRiseC > 1.5 && disc.bulkTempRiseC < 3.5);

    // Cone clutch with semi-cone angle 12 deg and mu = 0.25 (atan(0.25) = 14.04 deg) => self-wedging!
    const cone = analyzeFrictionPlateClutch({
      outerRadiusM: 0.15,
      innerRadiusM: 0.11,
      frictionCoeff: 0.25,
      frictionSurfaceCount: 1,
      semiConeAngleDeg: 12,
      axialClampForceN: 1000,
    });
    assert.equal(cone.isConeClutch, true);
    assert.equal(cone.coneWedgingSelfLocking, true);
    assert.ok(cone.normalForceN > 4700);
    assert.ok(cone.axialEngagementForceN > cone.axialHoldingForceN);
  });

  await t.test('evaluates centrifugal drum clutch engagement RPM, slip torque, and transmitted power', () => {
    const below = analyzeCentrifugalClutch({
      shoeCount: 4,
      shoeMassKg: 0.45,
      shoeCgRadiusM: 0.08,
      drumRadiusM: 0.11,
      frictionCoeff: 0.35,
      targetEngagementRpm: 1200,
      operatingRpm: 1000,
    });
    assert.equal(below.engaged, false);
    assert.equal(below.torqueCapacityNm, 0);

    const engaged = analyzeCentrifugalClutch({
      shoeCount: 4,
      shoeMassKg: 0.45,
      shoeCgRadiusM: 0.08,
      drumRadiusM: 0.11,
      frictionCoeff: 0.35,
      targetEngagementRpm: 1200,
      operatingRpm: 2400, // 2x engagement => F_c = 4 * F_s => F_net = 3 * F_s
    });
    assert.equal(engaged.engaged, true);
    assert.ok(Math.abs(engaged.engagementRpm - 1200) < 1e-6);
    assert.ok(Math.abs(engaged.netNormalForcePerShoeN - 3 * engaged.springPreloadPerShoeN) < 1e-6);
    assert.ok(engaged.torqueCapacityNm > 250 && engaged.torqueCapacityNm < 280);
    assert.ok(engaged.transmittedPowerKw > 60 && engaged.transmittedPowerKw < 72);
  });
});
