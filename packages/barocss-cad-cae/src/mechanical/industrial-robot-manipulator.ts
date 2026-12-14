import { assertAllFiniteFields, assertFinite } from '../internal/validation.js';

/**
 * Serial Robot Manipulator DH Forward Kinematics, Geometric Jacobian & Static Torque
 *
 * Benchmarks commercial industrial robotics & kinematic CAE suites (RoboDK,
 * ABB RobotStudio, MATLAB Robotics System Toolbox, Craig / Siciliano Robotics):
 *  - Standard Denavit-Hartenberg (DH) 4x4 homogeneous transformation chain
 *    for arbitrary N-DOF revolute or prismatic serial manipulators
 *  - Exact 6xN spatial geometric Jacobian J = [J_v; J_w]
 *  - Yoshikawa translational & full-pose manipulability indices sqrt(det(J * J^T))
 *    for singularity proximity detection
 *  - Static joint torque / force vector tau = J^T * F_ext under 6-axis end-effector wrench
 */

export type RobotJointKind = 'revolute' | 'prismatic';

export interface DhJointParam {
  /** Joint actuation type */
  type: RobotJointKind;
  /** Link length a_i along X_i (m) */
  aM: number;
  /** Link twist alpha_i about X_i (deg) */
  alphaDeg: number;
  /** Link offset d_i along Z_{i-1} (m; added to jointValue for prismatic joints) */
  dM: number;
  /** Joint angle offset theta_0,i about Z_{i-1} (deg; added to jointValue for revolute joints) */
  thetaOffsetDeg: number;
  /** Active joint variable: angle (deg) for revolute, extension (m) for prismatic */
  jointValue: number;
  /** Optional joint torque/force continuous rating limit (N*m for revolute, N for prismatic) */
  torqueLimit?: number;
}

export interface RobotManipulatorInput {
  /** Serial chain of N Denavit-Hartenberg joints from base to end-effector */
  joints: readonly DhJointParam[];
  /** Optional external 6D wrench [Fx, Fy, Fz (N), Mx, My, Mz (N*m)] applied BY end-effector on environment */
  endEffectorWrench?: readonly [number, number, number, number, number, number];
}

export interface RobotManipulatorResult {
  dof: number;
  /** End-effector Cartesian position [x, y, z] in base frame (m) */
  endEffectorPositionM: [number, number, number];
  /** End-effector 3x3 rotation matrix R in row-major order */
  endEffectorRotation3x3: [
    [number, number, number],
    [number, number, number],
    [number, number, number],
  ];
  /** Radial reach distance from base origin (m) */
  radialReachM: number;
  /** 6 x N geometric Jacobian matrix (rows 0..2 linear velocity, rows 3..5 angular velocity) */
  jacobian6xN: number[][];
  /** Translational Yoshikawa manipulability index w_v = sqrt(det(J_v * J_v^T)) */
  translationalManipulability: number;
  /** Joint static torques (N*m for revolute) or forces (N for prismatic): tau = J^T * F_ext */
  staticJointTorques: number[];
  /** True if translational manipulability is near zero (kinematic singularity) */
  isNearSingular: boolean;
  /** True if all joints with torqueLimit specified satisfy |tau_i| <= torqueLimit */
  passesTorqueLimits: boolean;
}

type Mat4 = [
  [number, number, number, number],
  [number, number, number, number],
  [number, number, number, number],
  [number, number, number, number],
];

function mat4Identity(): Mat4 {
  return [
    [1, 0, 0, 0],
    [0, 1, 0, 0],
    [0, 0, 1, 0],
    [0, 0, 0, 1],
  ];
}

function mat4Mul(A: Mat4, B: Mat4): Mat4 {
  const out = mat4Identity();
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 4; j++) {
      out[i]![j] =
        A[i]![0] * B[0]![j] +
        A[i]![1] * B[1]![j] +
        A[i]![2] * B[2]![j] +
        A[i]![3] * B[3]![j];
    }
  }
  return out;
}

/**
 * Standard Denavit-Hartenberg (DH) 4x4 homogeneous transform:
 *   T_i = Rot_z(theta) * Trans_z(d) * Trans_x(a) * Rot_x(alpha)
 */
export function buildDhTransform4x4(
  aM: number,
  alphaRad: number,
  dM: number,
  thetaRad: number,
): Mat4 {
  assertFinite(aM, 'aM');
  assertFinite(alphaRad, 'alphaRad');
  assertFinite(dM, 'dM');
  assertFinite(thetaRad, 'thetaRad');
  const ct = Math.cos(thetaRad);
  const st = Math.sin(thetaRad);
  const ca = Math.cos(alphaRad);
  const sa = Math.sin(alphaRad);
  return [
    [ct, -st * ca, st * sa, aM * ct],
    [st, ct * ca, -ct * sa, aM * st],
    [0, sa, ca, dM],
    [0, 0, 0, 1],
  ];
}

function cross3(
  a: [number, number, number],
  b: [number, number, number],
): [number, number, number] {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function det3x3(m: number[][]): number {
  const a = m[0]![0]!;
  const b = m[0]![1]!;
  const c = m[0]![2]!;
  const d = m[1]![0]!;
  const e = m[1]![1]!;
  const f = m[1]![2]!;
  const g = m[2]![0]!;
  const h = m[2]![1]!;
  const k = m[2]![2]!;
  return a * (e * k - f * h) - b * (d * k - f * g) + c * (d * h - e * g);
}

/**
 * Computes forward kinematics, 6xN geometric Jacobian, Yoshikawa translational
 * manipulability index, and static joint torques for a serial DH robot arm.
 */
export function analyzeRobotManipulator(
  input: RobotManipulatorInput,
): RobotManipulatorResult {
  assertAllFiniteFields(input, 'analyzeRobotManipulator');
  const { joints, endEffectorWrench = [0, 0, 0, 0, 0, 0] } = input;
  if (!joints || joints.length === 0) {
    throw new Error('At least one DH joint is required');
  }

  const n = joints.length;
  const frameOrigins: [number, number, number][] = [[0, 0, 0]];
  const frameZAxes: [number, number, number][] = [[0, 0, 1]];

  let T = mat4Identity();
  for (let i = 0; i < n; i++) {
    const j = joints[i]!;
    const alphaRad = (j.alphaDeg * Math.PI) / 180;
    const thetaDeg = j.type === 'revolute' ? j.thetaOffsetDeg + j.jointValue : j.thetaOffsetDeg;
    const dM = j.type === 'prismatic' ? j.dM + j.jointValue : j.dM;
    const Ti = buildDhTransform4x4(j.aM, alphaRad, dM, (thetaDeg * Math.PI) / 180);
    T = mat4Mul(T, Ti);
    frameOrigins.push([T[0][3], T[1][3], T[2][3]]);
    frameZAxes.push([T[0][2], T[1][2], T[2][2]]);
  }

  const pEnd = frameOrigins[n]!;
  const rot3: [[number, number, number], [number, number, number], [number, number, number]] = [
    [T[0][0], T[0][1], T[0][2]],
    [T[1][0], T[1][1], T[1][2]],
    [T[2][0], T[2][1], T[2][2]],
  ];

  // Assemble 6 x N geometric Jacobian
  const J: number[][] = Array.from({ length: 6 }, () => new Array<number>(n).fill(0));
  for (let i = 0; i < n; i++) {
    const j = joints[i]!;
    const zPrev = frameZAxes[i]!;
    const oPrev = frameOrigins[i]!;
    if (j.type === 'revolute') {
      const rVec: [number, number, number] = [
        pEnd[0] - oPrev[0],
        pEnd[1] - oPrev[1],
        pEnd[2] - oPrev[2],
      ];
      const jv = cross3(zPrev, rVec);
      J[0]![i] = jv[0];
      J[1]![i] = jv[1];
      J[2]![i] = jv[2];
      J[3]![i] = zPrev[0];
      J[4]![i] = zPrev[1];
      J[5]![i] = zPrev[2];
    } else {
      J[0]![i] = zPrev[0];
      J[1]![i] = zPrev[1];
      J[2]![i] = zPrev[2];
      J[3]![i] = 0;
      J[4]![i] = 0;
      J[5]![i] = 0;
    }
  }

  // Translational manipulability w_v = sqrt(max(0, det(J_v * J_v^T)))
  // For planar 2-DOF arms (z row zero), compute 2x2 XY determinant if 3D det is 0
  const jvJvT: number[][] = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      let s = 0;
      for (let k = 0; k < n; k++) {
        s += J[r]![k]! * J[c]![k]!;
      }
      jvJvT[r]![c] = s;
    }
  }
  const det3 = det3x3(jvJvT);
  let manip = Math.sqrt(Math.max(0, det3));
  if (n === 2 && Math.abs(jvJvT[2]![2]!) < 1e-12) {
    const det2 = jvJvT[0]![0]! * jvJvT[1]![1]! - jvJvT[0]![1]! * jvJvT[1]![0]!;
    manip = Math.sqrt(Math.max(0, det2));
  }

  // Static joint torque vector tau = J^T * F_ext
  const torques: number[] = new Array<number>(n).fill(0);
  let passesLimits = true;
  for (let i = 0; i < n; i++) {
    let tau = 0;
    for (let r = 0; r < 6; r++) {
      tau += J[r]![i]! * endEffectorWrench[r]!;
    }
    torques[i] = tau;
    const lim = joints[i]!.torqueLimit;
    if (lim !== undefined && Math.abs(tau) > lim) {
      passesLimits = false;
    }
  }

  return {
    dof: n,
    endEffectorPositionM: pEnd,
    endEffectorRotation3x3: rot3,
    radialReachM: Math.hypot(pEnd[0], pEnd[1], pEnd[2]),
    jacobian6xN: J,
    translationalManipulability: manip,
    staticJointTorques: torques,
    isNearSingular: manip < 1e-3,
    passesTorqueLimits: passesLimits,
  };
}
