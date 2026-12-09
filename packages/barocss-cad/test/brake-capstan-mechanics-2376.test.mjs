import test from 'node:test';
import assert from 'node:assert/strict';

import {
  analyzeBandBrakeCapstan,
  analyzeInternalDrumBrake,
} from '../dist/index.js';

test('Wave 20 Item 3 (#2376) — Band Brake, Capstan Winch & Internal Drum Brake Mechanics', async (t) => {
  await t.test('evaluates Euler-Eytelwein band brake, differential self-locking, and multi-turn capstan', () => {
    // Simple band brake: wrap 270 deg (1.5*pi), mu = 0.25 => exp(0.25*1.5*pi) = 3.248
    const simple = analyzeBandBrakeCapstan({
      drumRadiusM: 0.2,
      bandWidthM: 0.06,
      wrapAngleDeg: 270,
      frictionCoeff: 0.25,
      targetTorqueNm: 500,
      leverArmSlackM: 0.12,
      leverArmTightM: 0,
      leverActuationArmM: 0.48,
      initialRpm: 600,
      inertiaKgM2: 4.0,
    });
    assert.ok(Math.abs(simple.tensionRatio - Math.exp(0.25 * 1.5 * Math.PI)) < 1e-12);
    assert.ok(Math.abs(simple.brakingTorqueNm - 500) < 1e-9);
    assert.equal(simple.selfLocking, false);
    assert.ok(simple.actuationForceN !== null && simple.actuationForceN > 0);
    assert.ok(simple.stoppingEnergyJ !== null && simple.stoppingEnergyJ > 7000);
    assert.ok(simple.stoppingTimeS !== null && simple.stoppingTimeS > 0.4 && simple.stoppingTimeS < 0.6);

    // Differential band brake with a2/a1 = 2.0 < exp(mu*theta) = 3.248 => self-locking!
    const locked = analyzeBandBrakeCapstan({
      drumRadiusM: 0.2,
      bandWidthM: 0.06,
      wrapAngleDeg: 270,
      frictionCoeff: 0.25,
      slackTensionN: 500,
      leverArmSlackM: 0.1,
      leverArmTightM: 0.05,
      leverActuationArmM: 0.5,
    });
    assert.equal(locked.selfLocking, true);
    assert.ok(locked.actuationForceN !== null && locked.actuationForceN < 0);

    // 3-turn capstan winch: exp(0.2 * 6*pi) ~= 43.38
    const capstan = analyzeBandBrakeCapstan({
      drumRadiusM: 0.15,
      bandWidthM: 0.02,
      wrapAngleDeg: 1080,
      frictionCoeff: 0.2,
      slackTensionN: 100,
    });
    assert.ok(capstan.tightTensionN > 4300 && capstan.tightTensionN < 4400);
  });

  await t.test('reproduces classic Shigley Ch. 16 internal-expanding drum brake moments, force, and torque', () => {
    // Classic Shigley Ex. 16-2 benchmark:
    // r = 150 mm, b = 32 mm, a = 112 mm, c = 200 mm, theta1 = 0, theta2 = 126 deg, mu = 0.32, p_a = 1.0 MPa
    const brake = analyzeInternalDrumBrake({
      drumRadiusM: 0.15,
      shoeWidthM: 0.032,
      pivotDistanceM: 0.112,
      actuationArmM: 0.2,
      liningStartDeg: 0,
      liningEndDeg: 126,
      frictionCoeff: 0.32,
      maxLiningPressureMpa: 1.0,
      dualShoeSymmetric: true,
    });

    assert.equal(brake.peakPressureAngleDeg, 90);
    // Exact analytical integrals for r=0.15, b=0.032, a=0.112, th1=0, th2=126 deg, mu=0.32, pa=1 MPa:
    // M_n = 718.94 N*m, M_f = 309.53 N*m, F_lead = (M_n - M_f)/0.2 = 2047.0 N
    assert.ok(Math.abs(brake.normalMomentNm - 718.94) < 0.2);
    assert.ok(Math.abs(brake.frictionMomentNm - 309.53) < 0.2);
    assert.equal(brake.selfLocking, false);
    assert.ok(Math.abs(brake.leadingShoeActuationForceN - 2047.0) < 2.0);
    // Leading torque = 365.83 N*m, trailing shoe carries (M_n-M_f)/(M_n+M_f)=0.3981 => 145.63 N*m, total = 511.46 N*m
    assert.ok(Math.abs(brake.leadingShoeTorqueNm - 365.83) < 0.2);
    assert.ok(Math.abs(brake.trailingShoeTorqueNm - 145.63) < 0.2);
    assert.ok(Math.abs(brake.totalBrakingTorqueNm - 511.46) < 0.3);

    // High friction (mu = 0.95) triggers self-locking
    const selfLocked = analyzeInternalDrumBrake({
      drumRadiusM: 0.15,
      shoeWidthM: 0.032,
      pivotDistanceM: 0.112,
      actuationArmM: 0.2,
      liningStartDeg: 0,
      liningEndDeg: 126,
      frictionCoeff: 0.95,
      maxLiningPressureMpa: 1.0,
    });
    assert.equal(selfLocked.selfLocking, true);
  });
});
