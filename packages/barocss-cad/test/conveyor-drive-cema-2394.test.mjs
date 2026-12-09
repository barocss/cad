import test from 'node:test';
import assert from 'node:assert/strict';

import { analyzeBeltConveyorCema } from '../dist/index.js';

test('Wave 23 Item 2 (#2394) — CEMA Belt Conveyor Tension, Wrap Drive & Idler Sag Sizing', async (t) => {
  await t.test('sizes an inclined 120 m bulk ore conveyor for Te, T1/T2, sag, take-up mass, and motor kW', () => {
    const conv = analyzeBeltConveyorCema({
      horizontalLengthM: 120,
      verticalLiftM: 15,
      beltSpeedMs: 2.5,
      throughputTph: 500, // 500 t/h / (3.6 * 2.5) = 55.56 kg/m
      beltMassKgPerM: 14,
      idlerRotatingMassKgPerM: 20,
      frictionFactor: 0.025,
      cemaLengthOffsetM: 45,
      driveWrapAngleDeg: 210,
      drivePulleyFrictionCoeff: 0.35,
      carryIdlerSpacingM: 1.2,
      maxSagPercent: 2.0,
      driveEfficiency: 0.88,
      beltWidthMm: 800,
      beltRatedTensionNPerMm: 40, // 32 kN allowable working tension
    });

    assert.ok(Math.abs(conv.materialMassKgPerM - 55.5556) < 0.01);
    assert.equal(conv.isRegenerative, false);
    // Lift tension = 15 * 9.80665 * 55.5556 = 8172.2 N
    assert.ok(Math.abs(conv.liftTensionN - 8172.2) < 2.0);
    // Friction tension = 0.025 * 165 * 9.80665 * (20 + 28 + 55.5556) = 4189.2 N
    assert.ok(Math.abs(conv.frictionTensionN - 4189.2) < 2.0);
    assert.ok(Math.abs(conv.effectiveTensionTeN - (conv.frictionTensionN + conv.liftTensionN)) < 1e-6);
    assert.ok(conv.actualMaxSagPercent <= 2.0001);
    assert.ok(conv.tightSideTensionT1N > 16_000 && conv.tightSideTensionT1N < 22_000);
    assert.ok(conv.requiredMotorPowerKw > 33 && conv.requiredMotorPowerKw < 38);
    assert.equal(conv.beltStrengthPass, true);
  });

  await t.test('detects downhill regenerative conveyor requiring braking power', () => {
    const downhill = analyzeBeltConveyorCema({
      horizontalLengthM: 100,
      verticalLiftM: -20, // steep decline
      beltSpeedMs: 2.0,
      throughputTph: 400,
      beltMassKgPerM: 12,
      frictionFactor: 0.022,
    });
    assert.equal(downhill.isRegenerative, true);
    assert.ok(downhill.effectiveTensionTeN < 0);
    assert.ok(downhill.beltPowerKw < 0);
  });
});
