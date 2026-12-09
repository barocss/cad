import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  DIN_6885_PARALLEL_KEYS,
  lookupDin6885Key,
  analyzeParallelKeyJoint,
  analyzeInvoluteSplineJoint,
  analyzeCrossPinShearJoint,
} from '../dist/index.js';

describe('Wave 14 Item 2 (#2336) — DIN 6885 Parallel Key, DIN 5480 Involute Spline & Cross-Pin Joint', () => {
  it('evaluates DIN 6885 parallel key shear, shaft/hub bearing crushing, dual-key 1.5x sharing, and exact min key length', () => {
    assert.ok(DIN_6885_PARALLEL_KEYS.length >= 15);

    // 40 mm shaft -> standard DIN 6885 12x8 key (t1 = 5.0, t2 = 3.3)
    const row = lookupDin6885Key(40);
    assert.equal(row.widthMM, 12);
    assert.equal(row.heightMM, 8);
    assert.equal(row.shaftGrooveDepthMM, 5.0);
    assert.equal(row.hubGrooveDepthMM, 3.3);

    const res = analyzeParallelKeyJoint({
      shaftDiameterMM: 40,
      torqueNm: 250,
      keyLengthMM: 52,
      keyEnds: 'round', // L_eff = 52 - 12 = 40 mm
      keyYieldMPa: 420,
      shaftYieldMPa: 500,
      hubYieldMPa: 250, // softer cast-iron/mild hub governs bearing!
      targetSafetyFactor: 2.0,
    });
    // Ft = 2 * 250000 / 40 = 12500 N
    assert.ok(Math.abs(res.tangentialForcePerKeyN - 12500) < 1e-9);
    assert.ok(Math.abs(res.effectiveLengthMM - 40) < 1e-9);
    assert.ok(Math.abs(res.keyShearStressMPa - 12500 / (12 * 40)) < 1e-9);
    assert.ok(Math.abs(res.hubBearingStressMPa - 12500 / (3.0 * 40)) < 1e-9);
    assert.equal(res.governingMode, 'hub-bearing');

    // Re-evaluating at exact minRequiredLengthMM achieves exact targetSafetyFactor = 2.0
    const check = analyzeParallelKeyJoint({
      shaftDiameterMM: 40,
      torqueNm: 250,
      keyLengthMM: res.minRequiredLengthMM,
      keyEnds: 'round',
      keyYieldMPa: 420,
      shaftYieldMPa: 500,
      hubYieldMPa: 250,
      targetSafetyFactor: 2.0,
    });
    assert.ok(Math.abs(check.governingSafetyFactor - 2.0) < 1e-9);

    // Dual keys (180 deg) reduce per-key load by DIN 6892 factor 1.5
    const dual = analyzeParallelKeyJoint({
      shaftDiameterMM: 40,
      torqueNm: 250,
      keyLengthMM: 52,
      keyEnds: 'round',
      keyCount: 2,
      keyYieldMPa: 420,
      shaftYieldMPa: 500,
      hubYieldMPa: 250,
    });
    assert.ok(Math.abs(dual.governingSafetyFactor / res.governingSafetyFactor - 1.5) < 1e-9);
  });

  it('evaluates DIN 5480 involute spline torque rating and transverse cross-pin double shear & breakaway torque', () => {
    // 1. DIN 5480 involute spline: m = 2 mm, z = 20 -> dp = 40 mm, dr = 37.6 mm, L = 35 mm, T = 1200 Nm
    const spline = analyzeInvoluteSplineJoint({
      moduleMM: 2.0,
      toothCount: 20,
      engagementLengthMM: 35,
      torqueNm: 1200,
      loadSharingFactorKm: 0.75,
      shaftYieldMPa: 650,
      hubYieldMPa: 550,
    });
    assert.ok(Math.abs(spline.pitchDiameterMM - 40) < 1e-12);
    assert.ok(Math.abs(spline.rootDiameterMM - 37.6) < 1e-12);
    assert.ok(Math.abs(spline.effectiveTeeth - 15) < 1e-12);
    assert.ok(Math.abs(spline.tangentialForceN - 60000) < 1e-9);
    assert.ok(spline.flankBearingPressureMPa > spline.toothRootShearStressMPa);
    assert.ok(spline.governingSafetyFactor > 1.5);

    // Hollow shaft bore increases shaft torsional shear stress strictly
    const hollowSpline = analyzeInvoluteSplineJoint({
      moduleMM: 2.0,
      toothCount: 20,
      engagementLengthMM: 35,
      torqueNm: 1200,
      innerBoreDiameterMM: 26,
      shaftYieldMPa: 650,
      hubYieldMPa: 550,
    });
    assert.ok(hollowSpline.shaftTorsionalShearMPa > spline.shaftTorsionalShearMPa * 1.25);

    // 2. Transverse cross-pin & fail-safe shear-pin breakaway torque
    const pin = analyzeCrossPinShearJoint({
      shaftDiameterMM: 25,
      hubOuterDiameterMM: 45,
      pinDiameterMM: 6,
      torqueNm: 80,
      pinYieldMPa: 320,
      pinUltimateMPa: 450,
      shaftYieldMPa: 550,
      hubYieldMPa: 450,
    });
    const aPin = 0.25 * Math.PI * 36;
    const expectedTau = 80000 / (25 * aPin);
    assert.ok(Math.abs(pin.pinDoubleShearStressMPa - expectedTau) < 1e-9);
    assert.equal(pin.governingMode, 'pin-shear');
    // Breakaway torque = (0.6 * 450) * 25 * aPin / 1000
    const expectedBreakaway = (0.6 * 450 * 25 * aPin) / 1000;
    assert.ok(Math.abs(pin.breakawayShearTorqueNm - expectedBreakaway) < 1e-9);
    assert.ok(pin.breakawayShearTorqueNm > 80);
  });
});
