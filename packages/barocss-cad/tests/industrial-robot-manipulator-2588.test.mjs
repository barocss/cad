import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeRobotManipulator } from '../dist/index.js';

test('2-DOF planar RR arm exact forward kinematics, Yoshikawa manipulability & static joint torques', () => {
  // L1 = 1.0 m, L2 = 0.8 m, theta1 = 0 deg, theta2 = 90 deg => tip at (1.0, 0.8, 0)
  // Manipulability w = L1 * L2 * |sin(theta2)| = 0.8
  // External force Fx = 0, Fy = 100 N => tau1 = 100 * 1.0 = 100 N*m, tau2 = 100 * 0 = 0 N*m
  const res = analyzeRobotManipulator({
    joints: [
      { type: 'revolute', aM: 1.0, alphaDeg: 0, dM: 0, thetaOffsetDeg: 0, jointValue: 0, torqueLimit: 150 },
      { type: 'revolute', aM: 0.8, alphaDeg: 0, dM: 0, thetaOffsetDeg: 0, jointValue: 90, torqueLimit: 100 },
    ],
    endEffectorWrench: [0, 100, 0, 0, 0, 0],
  });

  assert.ok(Math.abs(res.endEffectorPositionM[0] - 1.0) < 1e-9);
  assert.ok(Math.abs(res.endEffectorPositionM[1] - 0.8) < 1e-9);
  assert.ok(Math.abs(res.endEffectorPositionM[2]) < 1e-9);
  assert.ok(Math.abs(res.translationalManipulability - 0.8) < 1e-6);
  assert.equal(res.isNearSingular, false);
  assert.ok(Math.abs(res.staticJointTorques[0] - 100) < 1e-6);
  assert.ok(Math.abs(res.staticJointTorques[1]) < 1e-6);
  assert.equal(res.passesTorqueLimits, true);

  // Fully outstretched arm (theta2 = 0 deg) hits kinematic boundary singularity (w = 0)
  const singular = analyzeRobotManipulator({
    joints: [
      { type: 'revolute', aM: 1.0, alphaDeg: 0, dM: 0, thetaOffsetDeg: 0, jointValue: 0 },
      { type: 'revolute', aM: 0.8, alphaDeg: 0, dM: 0, thetaOffsetDeg: 0, jointValue: 0 },
    ],
  });
  assert.equal(singular.isNearSingular, true);
  assert.ok(Math.abs(singular.endEffectorPositionM[0] - 1.8) < 1e-9);
});

test('6-DOF articulated industrial arm (PUMA/UR-style) spatial reach & torque limit check', () => {
  const res = analyzeRobotManipulator({
    joints: [
      { type: 'revolute', aM: 0, alphaDeg: 90, dM: 0.4, thetaOffsetDeg: 0, jointValue: 30, torqueLimit: 200 },
      { type: 'revolute', aM: 0.65, alphaDeg: 0, dM: 0, thetaOffsetDeg: 0, jointValue: 20, torqueLimit: 250 },
      { type: 'revolute', aM: 0.55, alphaDeg: 0, dM: 0, thetaOffsetDeg: 0, jointValue: -60, torqueLimit: 150 },
      { type: 'revolute', aM: 0, alphaDeg: 90, dM: 0.12, thetaOffsetDeg: 0, jointValue: 0, torqueLimit: 50 },
      { type: 'revolute', aM: 0, alphaDeg: -90, dM: 0.1, thetaOffsetDeg: 0, jointValue: 45, torqueLimit: 50 },
      { type: 'revolute', aM: 0, alphaDeg: 0, dM: 0.08, thetaOffsetDeg: 0, jointValue: 0, torqueLimit: 30 },
    ],
    endEffectorWrench: [0, 0, -100, 0, 0, 0], // 10 kg payload
  });

  assert.equal(res.dof, 6);
  assert.ok(res.radialReachM > 0.7 && res.radialReachM < 1.5);
  assert.equal(res.isNearSingular, false);
  assert.equal(res.passesTorqueLimits, true);
});
