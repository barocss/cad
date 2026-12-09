import test from 'node:test';
import assert from 'node:assert/strict';

import {
  classifyGrashofFourBar,
  solveFourBarKinematics,
  solveSliderCrankKinematics,
} from '../dist/index.js';

test('Four-Bar Linkage: Grashof classification, exact loop closure, transmission angle & finite-difference velocity/acceleration verification', () => {
  assert.equal(classifyGrashofFourBar(100, 35, 90, 75).kind, 'crank-rocker');
  assert.equal(classifyGrashofFourBar(35, 100, 90, 75).kind, 'double-crank');
  assert.equal(classifyGrashofFourBar(100, 80, 90, 85).kind, 'non-grashof-triple-rocker');
  assert.equal(classifyGrashofFourBar(100, 50, 100, 50).kind, 'change-point');
  assert.equal(classifyGrashofFourBar(200, 30, 40, 50).kind, 'invalid');

  // Full 360-deg sweep of crank-rocker (L1=100, L2=35, L3=90, L4=75)
  const sweepAngles = Array.from({ length: 36 }, (_, i) => i * 10);
  const res = solveFourBarKinematics({
    groundL1MM: 100,
    crankL2MM: 35,
    couplerL3MM: 90,
    rockerL4MM: 75,
    crankAnglesDeg: sweepAngles,
    omega2RadPerS: 10,
    couplerPoint: { radiusMM: 60, angleDeg: 30 },
  });

  assert.equal(res.grashof.inputFullRotation, true);
  assert.equal(res.poses.every(p => p.assembled), true);

  // Verify exact link lengths at every pose
  for (const p of res.poses) {
    assert.ok(Math.abs(Math.hypot(p.jointA[0], p.jointA[1]) - 35) < 1e-9);
    assert.ok(Math.abs(Math.hypot(p.jointB[0] - p.jointA[0], p.jointB[1] - p.jointA[1]) - 90) < 1e-9);
    assert.ok(Math.abs(Math.hypot(p.jointB[0] - 100, p.jointB[1]) - 75) < 1e-9);
  }

  // Exact analytical min transmission angle occurs at theta2 = 0 (d = L1 - L2 = 65) or 180 (d = L1 + L2 = 135)
  const cosMu0 = (90 * 90 + 75 * 75 - 65 * 65) / (2 * 90 * 75);
  const cosMu180 = (90 * 90 + 75 * 75 - 135 * 135) / (2 * 90 * 75);
  const mu0 = (Math.acos(cosMu0) * 180) / Math.PI;
  const mu180 = 180 - (Math.acos(cosMu180) * 180) / Math.PI;
  const expectedMinMu = Math.min(mu0, mu180);
  assert.ok(Math.abs(res.minTransmissionAngleDeg - expectedMinMu) < 1e-6);

  // Central finite-difference verification of analytical omega3, omega4, alpha3, alpha4 & coupler V/A at theta2 = 60 deg
  const epsDeg = 1e-4;
  const w2 = 10;
  const dt = ((epsDeg * Math.PI) / 180) / w2;
  const fd = solveFourBarKinematics({
    groundL1MM: 100,
    crankL2MM: 35,
    couplerL3MM: 90,
    rockerL4MM: 75,
    crankAnglesDeg: [60 - epsDeg, 60, 60 + epsDeg],
    omega2RadPerS: w2,
    couplerPoint: { radiusMM: 60, angleDeg: 30 },
  });
  const [pM, p0, pP] = fd.poses;
  const numW3 = (((pP.theta3Deg - pM.theta3Deg) * Math.PI) / 180) / (2 * dt);
  const numW4 = (((pP.theta4Deg - pM.theta4Deg) * Math.PI) / 180) / (2 * dt);
  const numA3 = (pP.omega3RadPerS - pM.omega3RadPerS) / (2 * dt);
  const numA4 = (pP.omega4RadPerS - pM.omega4RadPerS) / (2 * dt);
  const numVpx = (pP.couplerPointP[0] - pM.couplerPointP[0]) / (2 * dt);
  const numVpy = (pP.couplerPointP[1] - pM.couplerPointP[1]) / (2 * dt);
  const numApx = (pP.couplerVelocityMMPerS[0] - pM.couplerVelocityMMPerS[0]) / (2 * dt);
  const numApy = (pP.couplerVelocityMMPerS[1] - pM.couplerVelocityMMPerS[1]) / (2 * dt);

  assert.ok(Math.abs(p0.omega3RadPerS - numW3) < 1e-5);
  assert.ok(Math.abs(p0.omega4RadPerS - numW4) < 1e-5);
  assert.ok(Math.abs(p0.alpha3RadPerS2 - numA3) < 1e-4);
  assert.ok(Math.abs(p0.alpha4RadPerS2 - numA4) < 1e-4);
  assert.ok(Math.abs(p0.couplerVelocityMMPerS[0] - numVpx) < 1e-4);
  assert.ok(Math.abs(p0.couplerVelocityMMPerS[1] - numVpy) < 1e-4);
  assert.ok(Math.abs(p0.couplerAccelerationMMPerS2[0] - numApx) < 1e-2);
  assert.ok(Math.abs(p0.couplerAccelerationMMPerS2[1] - numApy) < 1e-2);
});

test('Offset Slider-Crank Kinematics & Dynamics: exact virtual-work power balance & finite-difference kinematics', () => {
  const epsDeg = 1e-4;
  const rpm = 3000;
  const omega = (2 * Math.PI * rpm) / 60;
  const dt = ((epsDeg * Math.PI) / 180) / omega;

  const sc = solveSliderCrankKinematics({
    crankRadiusMM: 45,
    conRodLengthMM: 150,
    offsetMM: 10,
    crankAnglesDeg: [0, 45 - epsDeg, 45, 45 + epsDeg, 90, 180],
    crankRpm: rpm,
    pistonForceN: 10_000,
  });

  // Exact virtual-work identity at EVERY crank angle: T_crank * omega === -F_piston * v_slider!
  for (const p of sc.poses) {
    const shaftPowerW = p.crankTorqueNm * sc.crankOmegaRadPerS;
    const pistonPowerW = -10_000 * p.sliderVelocityMPerS;
    assert.ok(
      Math.abs(shaftPowerW - pistonPowerW) < 1e-6,
      `virtual work mismatch at ${p.crankAngleDeg} deg: ${shaftPowerW} vs ${pistonPowerW}`,
    );
  }

  // Central finite-difference verification of velocity & acceleration at 45 deg
  const pM = sc.poses[1], p0 = sc.poses[2], pP = sc.poses[3];
  const numV = ((pP.sliderPositionMM - pM.sliderPositionMM) * 1e-3) / (2 * dt);
  const numA = (pP.sliderVelocityMPerS - pM.sliderVelocityMPerS) / (2 * dt);
  assert.ok(Math.abs(p0.sliderVelocityMPerS - numV) < 1e-4);
  assert.ok(Math.abs(p0.sliderAccelerationMPerS2 - numA) < 1e-1);
  assert.ok(sc.strokeMM > 90, 'offset slider-crank stroke must slightly exceed 2*r = 90 mm');
});
