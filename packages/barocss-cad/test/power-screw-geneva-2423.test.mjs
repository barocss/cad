import test from 'node:test';
import assert from 'node:assert/strict';

import {
  analyzePowerScrewDrive,
  analyzeExternalGenevaWheel,
} from '../dist/index.js';

test('Wave 28 Item 4 (#2423) — Power-Screw (Acme/Trapezoidal) & External Geneva Indexing Wheel', async (t) => {
  await t.test('reproduces Shigley Ch. 8 Acme jackscrew torque, self-locking, and multi-start overhauling', () => {
    // Classic Shigley Ex. 8-1 style Tr32x4 single-start screw lifting 6.4 kN
    const singleStart = analyzePowerScrewDrive({
      threadForm: 'trapezoidal',
      majorDiameterMm: 32,
      pitchMm: 4,
      starts: 1,
      axialLoadN: 6400,
      threadFrictionCoeff: 0.12,
      collarMeanDiameterMm: 40,
      collarFrictionCoeff: 0.08,
    });

    assert.equal(singleStart.leadMm, 4);
    assert.equal(singleStart.pitchDiameterMm, 30);
    // Lead angle = atan(4 / (pi*30)) = 2.43 deg; mu=0.12 >> tan(2.43 deg) => strictly self-locking!
    assert.equal(singleStart.selfLockingThread, true);
    assert.equal(singleStart.selfLockingWithCollar, true);
    assert.ok(singleStart.totalRaisingTorqueNm > 20 && singleStart.totalRaisingTorqueNm < 30);
    assert.ok(singleStart.totalLoweringTorqueNm > 10 && singleStart.totalLoweringTorqueNm < 22);
    assert.ok(singleStart.overallEfficiency > 0.14 && singleStart.overallEfficiency < 0.22);

    // 4-start high-lead screw (l = 16 mm, tan(lambda) = 0.170 > mu=0.08) overhauls (not self-locking)
    const multiStart = analyzePowerScrewDrive({
      threadForm: 'square',
      majorDiameterMm: 32,
      pitchMm: 4,
      starts: 4,
      axialLoadN: 6400,
      threadFrictionCoeff: 0.08,
      collarFrictionCoeff: 0,
    });
    assert.equal(multiStart.selfLockingThread, false);
    assert.ok(multiStart.threadLoweringTorqueNm < 0);
    assert.ok(multiStart.threadEfficiency > 0.65);
  });

  await t.test('evaluates 4-slot and 6-slot external Geneva indexing drives with textbook acceleration ratios', () => {
    // 4-slot Geneva: k = sin(45 deg) = 0.7071, motion = 90 deg (25%), dwell = 270 deg (75%), ratio = 3:1
    // Peak velocity ratio = k/(1-k) = 2.4142, peak accel ratio = 5.409 * omega^2!
    const g4 = analyzeExternalGenevaWheel({
      slotCount: 4,
      crankRadiusMm: 50,
      driverSpeedRpm: 60, // omega_in = 2*pi rad/s
      drivenInertiaKgM2: 0.02,
    });

    const wIn = 2 * Math.PI;
    assert.ok(Math.abs(g4.centerDistanceMm - 50 * Math.SQRT2) < 1e-9);
    assert.ok(Math.abs(g4.dwellToIndexRatio - 3.0) < 1e-12);
    assert.ok(Math.abs(g4.maxWheelAngularVelocityRadS / wIn - (1 + Math.SQRT2)) < 1e-6);
    // Exact textbook 4-slot peak acceleration factor is 5.409 * omega_in^2
    assert.ok(Math.abs(g4.peakWheelAngularAccelRadS2 / (wIn * wIn) - 5.409) < 0.01);
    assert.ok(g4.peakIndexingTorqueNm > 4.0 && g4.peakIndexingTorqueNm < 4.5);

    // 6-slot Geneva is much gentler (peak accel factor ~= 1.35 * omega_in^2)
    const g6 = analyzeExternalGenevaWheel({
      slotCount: 6,
      crankRadiusMm: 50,
      driverSpeedRpm: 60,
      drivenInertiaKgM2: 0.02,
    });
    assert.ok(Math.abs(g6.centerDistanceMm - 100) < 1e-9);
    assert.ok(g6.peakWheelAngularAccelRadS2 < g4.peakWheelAngularAccelRadS2 * 0.3);
  });
});
