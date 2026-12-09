import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { analyzeBallScrewAxis } from '../dist/index.js';

describe('Wave 16 Item 1 (#2349) — Precision Ball-Screw & Linear-Axis Drive Sizing', () => {
  it('computes exact ball-screw RPM, torque, reflected inertia, THK whipping speed, Euler buckling, and ISO 3408-5 L10 life', () => {
    // Standard CNC axis: 32 mm nominal, 10 mm lead, 1000 mm unsupported span, fixed-supported
    const res = analyzeBallScrewAxis({
      screwNominalDiameterMM: 32,
      screwRootDiameterMM: 27.5,
      leadMM: 10,
      unsupportedLengthMM: 1000,
      endSupport: 'fixed-supported',
      dynamicLoadRatingCaN: 34000,
      movingMassKg: 120,
      externalAxialForceN: 2500,
      guideFrictionCoeff: 0.005,
      screwEfficiency: 0.90,
      preloadTorqueNm: 0.4,
      maxLinearSpeedMMPerSec: 300, // 18 m/min -> 1800 RPM
      accelTimeSec: 0.15,          // 2.0 m/s^2 -> F_acc = 240 N
      axisOrientation: 'horizontal',
      loadFactorFw: 1.2,
      motorRotorInertiaKgM2: 0.0005,
    });

    assert.ok(Math.abs(res.operatingSpeedRPM - 1800) < 1e-9);
    assert.ok(Math.abs(res.dnValue - 32 * 1800) < 1e-9);
    assert.ok(Math.abs(res.accelerationForceN - 240) < 1e-9);

    // Steady torque = F_a * 0.01 / (2*pi*0.9) + 0.4
    const expectedSteadyT = (res.steadyAxialForceN * 0.01) / (2 * Math.PI * 0.9) + 0.4;
    assert.ok(Math.abs(res.steadyDrivingTorqueNm - expectedSteadyT) < 1e-9);
    assert.ok(res.peakAccelerationTorqueNm > res.steadyDrivingTorqueNm);

    // Fixed-supported THK critical speed for d_r=27.5mm, L=1000mm (~4148 RPM with 0.8 SF, matching THK 15.1*dr/L^2*1e7)
    assert.ok(res.criticalWhippingSpeedRPM > 4050 && res.criticalWhippingSpeedRPM < 4250);
    assert.ok(res.whippingSpeedSafetyFactor > 2.2);

    // Euler buckling load for fixed-supported (eta = 2) 27.5 mm root diameter steel over 1000 mm
    const expectedBuckle = (2.0 * Math.PI * Math.PI * 206000 * ((Math.PI * 27.5 ** 4) / 64)) / (1000 ** 2);
    assert.ok(Math.abs(res.eulerBucklingForceN - expectedBuckle) / expectedBuckle < 1e-12);
    assert.equal(res.passesSpeedAndBucklingChecks, true);
    assert.ok(res.l10LifeHours > 5000);
    assert.ok((res.inertiaMismatchRatio ?? 0) > 0 && (res.inertiaMismatchRatio ?? 0) < 5);
  });

  it('captures fixed-fixed vs fixed-free end-support stiffening and vertical axis gravity load penalties', () => {
    const base = {
      screwNominalDiameterMM: 20,
      leadMM: 5,
      unsupportedLengthMM: 1200,
      dynamicLoadRatingCaN: 15000,
      movingMassKg: 80,
      externalAxialForceN: 500,
      maxLinearSpeedMMPerSec: 150,
    };
    const ff = analyzeBallScrewAxis({ ...base, endSupport: 'fixed-fixed' });
    const fr = analyzeBallScrewAxis({ ...base, endSupport: 'fixed-free' });
    // Fixed-fixed buckling is 16x higher than fixed-free (eta 4.0 vs 0.25); critical speed ~6.36x higher
    assert.ok(Math.abs(ff.eulerBucklingForceN / fr.eulerBucklingForceN - 16.0) < 1e-12);
    assert.ok(ff.criticalWhippingSpeedRPM > fr.criticalWhippingSpeedRPM * 6.0);
    assert.equal(fr.passesSpeedAndBucklingChecks, false);

    // Vertical orientation adds full m*g gravity load (~784.5 N) -> increases torque & cuts L10 life
    const horiz = analyzeBallScrewAxis({ ...base, endSupport: 'fixed-fixed', axisOrientation: 'horizontal' });
    const vert = analyzeBallScrewAxis({ ...base, endSupport: 'fixed-fixed', axisOrientation: 'vertical' });
    assert.ok(vert.steadyAxialForceN > horiz.steadyAxialForceN + 750);
    assert.ok(vert.steadyDrivingTorqueNm > horiz.steadyDrivingTorqueNm * 2.0);
    assert.ok(vert.l10LifeHours < horiz.l10LifeHours * 0.2);
  });
});
