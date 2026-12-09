import test from 'node:test';
import assert from 'node:assert/strict';

import {
  analyzeFourBarLinkage,
  analyzeOffsetSliderCrank,
} from '../dist/index.js';

test('Wave 27 Item 1 (#2417) — Planar 4-Bar Linkage & Offset Slider-Crank Kinematics', async (t) => {
  await t.test('classifies Grashof crank-rocker, solves exact loop closure, angular velocities, and transmission angle', () => {
    // Classic crank-rocker: L1=100, L2=35, L3=95, L4=75 => S+L = 35+100 = 135 < P+Q = 75+95 = 170
    const res = analyzeFourBarLinkage({
      groundLength: 100,
      crankLength: 35,
      couplerLength: 95,
      rockerLength: 75,
      crankAngleDeg: 60,
      crankOmegaRadS: 10,
      couplerPointRadius: 47.5,
      couplerPointAngleDeg: 30,
    });

    assert.equal(res.isGrashof, true);
    assert.equal(res.grashofClass, 'crank-rocker');
    assert.equal(res.assemblableAtAngle, true);
    assert.ok(res.pinB !== null);
    // Verify exact link-length loop closure to machine precision
    const distAB = Math.hypot(res.pinB[0] - res.pinA[0], res.pinB[1] - res.pinA[1]);
    const distO4B = Math.hypot(res.pinB[0] - 100, res.pinB[1]);
    assert.ok(Math.abs(distAB - 95) < 1e-9);
    assert.ok(Math.abs(distO4B - 75) < 1e-9);
    assert.ok(res.minTransmissionAngleDeg !== null && res.minTransmissionAngleDeg > 41);
    assert.equal(res.transmissionAngleGood, true);
    assert.ok(res.couplerPoint !== null);

    // Non-Grashof triple rocker: L1=100, L2=40, L3=50, L4=70 => S+L = 140 > 120
    const nonGrashof = analyzeFourBarLinkage({
      groundLength: 100,
      crankLength: 40,
      couplerLength: 50,
      rockerLength: 70,
      crankAngleDeg: 30,
    });
    assert.equal(nonGrashof.isGrashof, false);
    assert.equal(nonGrashof.grashofClass, 'non-grashof-triple-rocker');
  });

  await t.test('evaluates inline vs offset quick-return slider-crank stroke, velocity, and acceleration', () => {
    // Inline slider-crank (e = 0): stroke = 2*r = 100, at TDC (theta2 = 0): x = l+r = 250, v = 0, a = -r*w^2*(1 + r/l)
    const inlineTdc = analyzeOffsetSliderCrank({
      crankRadius: 50,
      connectingRodLength: 200,
      sliderOffset: 0,
      crankAngleDeg: 0,
      crankOmegaRadS: 10,
    });
    assert.ok(Math.abs(inlineTdc.strokeLength - 100) < 1e-9);
    assert.ok(Math.abs(inlineTdc.quickReturnTimeRatio - 1.0) < 1e-12);
    assert.ok(Math.abs(inlineTdc.pistonPosition - 250) < 1e-9);
    assert.ok(Math.abs(inlineTdc.pistonVelocity) < 1e-9);
    // Exact TDC acceleration: -50 * 100 * (1 + 50/200) = -6250 mm/s^2
    assert.ok(Math.abs(inlineTdc.pistonAcceleration + 6250) < 1e-6);

    // Offset slider-crank (e = 40) increases stroke > 2*r and produces quick-return ratio > 1
    const offset = analyzeOffsetSliderCrank({
      crankRadius: 50,
      connectingRodLength: 200,
      sliderOffset: 40,
      crankAngleDeg: 90,
      crankOmegaRadS: 10,
    });
    assert.ok(offset.strokeLength > 100);
    assert.ok(offset.quickReturnTimeRatio > 1.05);
  });
});
