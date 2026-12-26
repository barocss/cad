import test from 'node:test';
import assert from 'node:assert/strict';

import {
  analyzePowerScrew,
  analyzeBeltDrive,
} from '../src/index.ts';

test('Power Screw (Shigley Ch. 8): exact Square/Acme raising/lowering torque, self-locking vs ballscrew back-driving & buckling', () => {
  // Classic Shigley Example 8-1: Square-thread power screw d = 32 mm, p = 4 mm, double-start (l = 8 mm),
  // F = 6400 N, mu = 0.08, mu_c = 0.08, dc = 40 mm
  const sq = analyzePowerScrew({
    profile: 'square',
    majorDiameterMM: 32,
    pitchMM: 4,
    starts: 2,
    axialLoadN: 6400,
    threadFrictionMu: 0.08,
    collarFrictionMu: 0.08,
    collarMeanDiameterMM: 40,
    unsupportedLengthMM: 600,
    endCondition: 'pinned-pinned',
    rpm: 60,
  });

  // dm = 30 mm, dr = 28 mm, l = 8 mm -> tan(lambda) = 8/(pi*30) = 0.08488 > mu = 0.08 -> NOT self-locking!
  assert.equal(sq.pitchDiameterMM, 30);
  assert.equal(sq.minorDiameterMM, 28);
  assert.equal(sq.leadMM, 8);
  assert.equal(sq.isSelfLocking, false);
  assert.ok(sq.threadLoweringTorqueNm < 0, 'back-driving leadscrew must have negative thread lowering torque');

  // Exact Shigley Eq. 8-1 thread raising torque
  const expectedTrThread = ((6400 * 30) / 2000) * ((8 + Math.PI * 0.08 * 30) / (Math.PI * 30 - 0.08 * 8));
  const expectedTc = (6400 * 0.08 * 40) / 2000;
  assert.ok(Math.abs(sq.threadRaisingTorqueNm - expectedTrThread) < 1e-6);
  assert.ok(Math.abs(sq.collarTorqueNm - expectedTc) < 1e-6);
  assert.ok(Math.abs(sq.totalRaisingTorqueNm - (expectedTrThread + expectedTc)) < 1e-6);
  assert.ok(sq.overallEfficiency > 0.30 && sq.overallEfficiency < 0.45);
  assert.ok(sq.bucklingSafetyFactor > 5.0);

  // Single-start Acme screw with mu = 0.15 MUST be self-locking; ballscrew MUST achieve >85% thread efficiency
  const acme = analyzePowerScrew({
    profile: 'acme',
    majorDiameterMM: 32,
    pitchMM: 6,
    starts: 1,
    axialLoadN: 10_000,
    threadFrictionMu: 0.15,
    collarFrictionMu: 0.12,
  });
  assert.equal(acme.isSelfLocking, true);
  assert.ok(acme.threadLoweringTorqueNm > 0);

  const ball = analyzePowerScrew({
    profile: 'ballscrew',
    majorDiameterMM: 32,
    pitchMM: 10,
    starts: 1,
    axialLoadN: 10_000,
    threadFrictionMu: 0.008,
    collarFrictionMu: 0.005,
  });
  assert.equal(ball.isSelfLocking, false);
  assert.ok(ball.threadEfficiency > 0.90, `expected ballscrew thread eff > 90%, got ${(ball.threadEfficiency * 100).toFixed(1)}%`);
});

test('Euler-Eytelwein Flat & V-Belt Drive: exact wrap angle, centrifugal tension, V-groove wedge amplification & slip margin', () => {
  // Flat belt: D1 = 150 mm, D2 = 300 mm, C = 600 mm, n1 = 1750 RPM, P = 10 kW, mu = 0.30, m' = 0.20 kg/m
  const flat = analyzeBeltDrive({
    beltKind: 'flat',
    driverDiameterMM: 150,
    drivenDiameterMM: 300,
    centerDistanceMM: 600,
    driverRpm: 1750,
    transmittedPowerW: 10_000,
    frictionMu: 0.30,
    beltMassPerMeterKg: 0.20,
  });

  // Exact kinematics & open-belt wrap angle
  const expectedV = (Math.PI * 150 * 1750) / 60_000;
  const phi = Math.asin((300 - 150) / (2 * 600));
  const expectedTheta1 = Math.PI - 2 * phi;
  const expectedFc = 0.20 * expectedV * expectedV;
  const expectedKe = Math.exp(0.30 * expectedTheta1);

  assert.equal(flat.speedRatio, 2.0);
  assert.equal(flat.drivenRpm, 875);
  assert.ok(Math.abs(flat.beltSpeedMPerS - expectedV) < 1e-9);
  assert.ok(Math.abs(flat.driverWrapAngleRad - expectedTheta1) < 1e-9);
  assert.ok(Math.abs(flat.centrifugalTensionPerBeltN - expectedFc) < 1e-9);
  assert.ok(Math.abs(flat.maxTractionRatio - expectedKe) < 1e-9);
  // At impending-slip default pretension, (T1 - Fc) / (T2 - Fc) == Ke AND slipSafetyFactor == 1.0!
  const actualRatio = (flat.tightSideTensionPerBeltN - flat.centrifugalTensionPerBeltN) /
    (flat.slackSideTensionPerBeltN - flat.centrifugalTensionPerBeltN);
  assert.ok(Math.abs(actualRatio - expectedKe) < 1e-6);
  assert.ok(Math.abs(flat.slipSafetyFactor - 1.0) < 1e-6);

  // V-belt (36-deg groove) at identical load needs drastically lower pretension & shaft hub load!
  const vbelt = analyzeBeltDrive({
    beltKind: 'v-belt',
    driverDiameterMM: 150,
    drivenDiameterMM: 300,
    centerDistanceMM: 600,
    driverRpm: 1750,
    transmittedPowerW: 10_000,
    frictionMu: 0.30,
    grooveAngleDeg: 36,
    beltMassPerMeterKg: 0.20,
    initialTensionPerBeltN: 600,
  });
  assert.ok(vbelt.effectiveFrictionMu > flat.effectiveFrictionMu * 3.0);
  assert.ok(vbelt.minRequiredInitialTensionPerBeltN < flat.minRequiredInitialTensionPerBeltN * 0.6);
  // With fixed-center centrifugal relief (Fi_eff = 600 - 37.78 = 562.22 N), exact SF = 1.3694 > 1.35
  assert.ok(vbelt.slipSafetyFactor > 1.35, `600 N pretension on V-belt should give comfortable slip margin, got ${vbelt.slipSafetyFactor}`);

  // #5207: high-speed centrifugal tension relief (Fc >> Fi) must collapse slip capacity to 0
  const lowRpm = analyzeBeltDrive({
    beltKind: 'flat',
    driverDiameterMM: 200,
    drivenDiameterMM: 200,
    centerDistanceMM: 600,
    driverRpm: 300,
    transmittedPowerW: 500,
    frictionMu: 0.30,
    beltMassPerMeterKg: 0.50,
    initialTensionPerBeltN: 300,
  });
  const highRpm = analyzeBeltDrive({
    beltKind: 'flat',
    driverDiameterMM: 200,
    drivenDiameterMM: 200,
    centerDistanceMM: 600,
    driverRpm: 6000,
    transmittedPowerW: 500,
    frictionMu: 0.30,
    beltMassPerMeterKg: 0.50,
    initialTensionPerBeltN: 300,
  });
  assert.ok(highRpm.centrifugalTensionPerBeltN > 1900);
  assert.ok(lowRpm.slipPowerCapacityW > 0);
  assert.equal(highRpm.slipPowerCapacityW, 0, 'centrifugal lift-off Fc >> Fi must yield 0 slip power capacity');
  assert.equal(highRpm.slipSafetyFactor, 0);

  // #5207: non-finite fields must throw in both analyzeBeltDrive and analyzePowerScrew
  assert.throws(
    () => analyzeBeltDrive({
      beltKind: 'flat',
      driverDiameterMM: 150,
      drivenDiameterMM: 300,
      centerDistanceMM: 600,
      driverRpm: 1750,
      transmittedPowerW: 1000,
      frictionMu: Number.NaN,
    }),
    /finite/i,
  );
  assert.throws(
    () => analyzePowerScrew({
      profile: 'square',
      majorDiameterMM: 32,
      pitchMM: 4,
      axialLoadN: 6400,
      threadFrictionMu: Number.NaN,
    }),
    /finite/i,
  );
});
