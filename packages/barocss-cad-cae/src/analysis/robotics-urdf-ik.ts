// #1566: Robotics URDF/MJCF Parser/Exporter, B-Rep SI Inertia Bridge, Forward Kinematics,
// Geometric Jacobian, Damped Least-Squares 6-DOF IK, Self-Collision, Gravity Torque & Workspace Analysis.
import { symmetricEigen3, type Brep, type Vec3 } from '@barocss/cad';
import { brepMassProperties, readNativeSIInertia } from '@barocss/cad/brep';
import { norm3 as normalize3, cross3 } from '../internal/vec3.js';

export type RobotVec3 = Vec3;
/** Row-major 4x4 homogeneous transformation matrix. */
export type RobotMat4 = readonly number[];

export type UrdfJointType = 'revolute' | 'continuous' | 'prismatic' | 'fixed';

export interface UrdfPoseOrigin {
  readonly xyz: RobotVec3;
  readonly rpy?: RobotVec3;
}

export interface UrdfInertial {
  readonly massKg: number;
  readonly origin?: UrdfPoseOrigin;
  readonly ixx?: number;
  readonly iyy?: number;
  readonly izz?: number;
  readonly ixy?: number;
  readonly ixz?: number;
  readonly iyz?: number;
}

export type UrdfGeometrySpec =
  | { readonly kind: 'box'; readonly size: RobotVec3 }
  | { readonly kind: 'cylinder'; readonly radius: number; readonly length: number }
  | { readonly kind: 'sphere'; readonly radius: number }
  | { readonly kind: 'mesh'; readonly filename: string; readonly scale?: RobotVec3 };

export interface UrdfLinkSpec {
  readonly name: string;
  readonly inertial?: UrdfInertial;
  readonly visual?: {
    readonly origin?: UrdfPoseOrigin;
    readonly geometry: UrdfGeometrySpec;
  };
  /** Visual-separated collision geometry (`undefined` = omitted/disabled in URDF, #3877). */
  readonly collision?: {
    readonly origin?: UrdfPoseOrigin;
    readonly geometry: UrdfGeometrySpec;
  };
}

export interface UrdfJointLimit {
  readonly lower: number;
  readonly upper: number;
  readonly effort?: number;
  readonly velocity?: number;
}

export interface UrdfJointSpec {
  readonly name: string;
  readonly type: UrdfJointType;
  readonly parent: string;
  readonly child: string;
  readonly origin: UrdfPoseOrigin;
  readonly axis?: RobotVec3;
  readonly limit?: UrdfJointLimit;
}

export interface UrdfRobotModel {
  readonly name: string;
  readonly links: readonly UrdfLinkSpec[];
  readonly joints: readonly UrdfJointSpec[];
}

export interface RobotLinkPose {
  readonly linkName: string;
  readonly transform: RobotMat4;
  readonly position: RobotVec3;
  readonly rotationRpyRad: RobotVec3;
}

export interface RobotFkResult {
  readonly rootLink: string;
  readonly linkPoses: Readonly<Record<string, RobotLinkPose>>;
  readonly jointPositions: Readonly<Record<string, number>>;
}

export interface RobotJacobianResult {
  readonly jointNames: readonly string[];
  /** 6 x N row-major geometric Jacobian [vx, vy, vz, wx, wy, wz]^T. */
  readonly rows: readonly (readonly number[])[];
  readonly positionManipulability: number;
  readonly poseManipulability: number;
}

export interface RobotIkTarget {
  readonly endEffectorLink: string;
  readonly position: RobotVec3;
  /** Optional target orientation as intrinsic ZYX / extrinsic XYZ roll-pitch-yaw radians. */
  readonly rotationRpyRad?: RobotVec3;
  readonly positionWeight?: number;
  readonly orientationWeight?: number;
}

export interface RobotIkOptions {
  readonly initialJointPositions?: Readonly<Record<string, number>>;
  readonly maxIterations?: number;
  readonly positionTol?: number;
  readonly orientationTolRad?: number;
  readonly damping?: number;
  readonly stepLimit?: number;
}

export interface RobotIkResult {
  readonly converged: boolean;
  readonly iterations: number;
  readonly positionError: number;
  readonly orientationErrorRad: number;
  readonly jointPositions: Readonly<Record<string, number>>;
  readonly endEffectorPose: RobotLinkPose;
  readonly manipulability: number;
}

export interface RobotWorkspaceEnvelope {
  readonly sampleCount: number;
  readonly minBounds: RobotVec3;
  readonly maxBounds: RobotVec3;
  readonly maxReachRadius: number;
}

// ---- SE(3) / SO(3) Math Helpers ----

function identityMat4(): number[] {
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
}

function mulMat4(a: readonly number[], b: readonly number[]): number[] {
  const out = new Array<number>(16).fill(0);
  for (let r = 0; r < 4; r++) {
    const r4 = r * 4;
    for (let c = 0; c < 4; c++) {
      out[r4 + c] =
        a[r4] * b[c] + a[r4 + 1] * b[4 + c] + a[r4 + 2] * b[8 + c] + a[r4 + 3] * b[12 + c];
    }
  }
  return out;
}

/** URDF standard RPY (roll about X, pitch about Y, yaw about Z: R = Rz(yaw) * Ry(pitch) * Rx(roll)). */
function rpyToMat3(rpy: RobotVec3): number[] {
  const [r, p, y] = rpy;
  const cr = Math.cos(r), sr = Math.sin(r);
  const cp = Math.cos(p), sp = Math.sin(p);
  const cy = Math.cos(y), sy = Math.sin(y);
  return [
    cy * cp, cy * sp * sr - sy * cr, cy * sp * cr + sy * sr,
    sy * cp, sy * sp * sr + cy * cr, sy * sp * cr - cy * sr,
    -sp,     cp * sr,                cp * cr,
  ];
}

function mat4ToRpy(m: readonly number[]): RobotVec3 {
  const r20 = Math.max(-1, Math.min(1, m[8]));
  const pitch = Math.asin(-r20);
  const cp = Math.cos(pitch);
  if (Math.abs(cp) > 1e-6) {
    const roll = Math.atan2(m[9], m[10]);
    const yaw = Math.atan2(m[4], m[0]);
    return [roll, pitch, yaw];
  }
  const roll = 0;
  const yaw = Math.atan2(-m[1], m[5]);
  return [roll, pitch, yaw];
}

function originToMat4(origin: UrdfPoseOrigin): number[] {
  const R = origin.rpy ? rpyToMat3(origin.rpy) : [1, 0, 0, 0, 1, 0, 0, 0, 1];
  return [
    R[0], R[1], R[2], origin.xyz[0],
    R[3], R[4], R[5], origin.xyz[1],
    R[6], R[7], R[8], origin.xyz[2],
    0,    0,    0,    1,
  ];
}

function axisAngleToMat4(axis: RobotVec3, angle: number): number[] {
  const [ux, uy, uz] = normalize3(axis);
  const c = Math.cos(angle), s = Math.sin(angle), t = 1 - c;
  return [
    t * ux * ux + c,      t * ux * uy - s * uz, t * ux * uz + s * uy, 0,
    t * ux * uy + s * uz, t * uy * uy + c,      t * uy * uz - s * ux, 0,
    t * ux * uz - s * uy, t * uy * uz + s * ux, t * uz * uz + c,      0,
    0,                    0,                    0,                    1,
  ];
}

function jointMotionMat4(joint: UrdfJointSpec, q: number): number[] {
  const axis = joint.axis ?? [0, 0, 1];
  if (joint.type === 'fixed') return identityMat4();
  if (joint.type === 'prismatic') {
    const [ax, ay, az] = normalize3(axis);
    return [1, 0, 0, ax * q, 0, 1, 0, ay * q, 0, 0, 1, az * q, 0, 0, 0, 1];
  }
  return axisAngleToMat4(axis, q);
}

/** Exact SO(3) orientation error vector log(R_target * R_cur^T) in radians. */
function rotationErrorVec(Rtarget: readonly number[], mCur: readonly number[]): [number, number, number] {
  // R_err = R_target * R_cur^T
  const r00 = Rtarget[0] * mCur[0] + Rtarget[1] * mCur[1] + Rtarget[2] * mCur[2];
  const r01 = Rtarget[0] * mCur[4] + Rtarget[1] * mCur[5] + Rtarget[2] * mCur[6];
  const r02 = Rtarget[0] * mCur[8] + Rtarget[1] * mCur[9] + Rtarget[2] * mCur[10];
  const r10 = Rtarget[3] * mCur[0] + Rtarget[4] * mCur[1] + Rtarget[5] * mCur[2];
  const r11 = Rtarget[3] * mCur[4] + Rtarget[4] * mCur[5] + Rtarget[5] * mCur[6];
  const r12 = Rtarget[3] * mCur[8] + Rtarget[4] * mCur[9] + Rtarget[5] * mCur[10];
  const r20 = Rtarget[6] * mCur[0] + Rtarget[7] * mCur[1] + Rtarget[8] * mCur[2];
  const r21 = Rtarget[6] * mCur[4] + Rtarget[7] * mCur[5] + Rtarget[8] * mCur[6];
  const r22 = Rtarget[6] * mCur[8] + Rtarget[7] * mCur[9] + Rtarget[8] * mCur[10];

  const trace = Math.max(-1, Math.min(3, r00 + r11 + r22));
  const cosTheta = Math.max(-1, Math.min(1, 0.5 * (trace - 1)));
  const skew: RobotVec3 = [r21 - r12, r02 - r20, r10 - r01];
  const sinTheta = 0.5 * Math.hypot(...skew);
  const theta = Math.atan2(sinTheta, cosTheta);
  if (theta < 1e-7) {
    return [0.5 * skew[0], 0.5 * skew[1], 0.5 * skew[2]];
  }
  if (sinTheta < 1e-6) {
    // At π, skew is zero but the symmetric off-diagonal terms retain
    // the relative axis signs. Anchor on the largest diagonal to avoid
    // dividing by a small component, then use skew to pick the near-π sign.
    const diag = [r00, r11, r22];
    const k = diag[0] >= diag[1] && diag[0] >= diag[2] ? 0 : diag[1] >= diag[2] ? 1 : 2;
    const axis: [number, number, number] = [0, 0, 0];
    const d = 1 - cosTheta;
    axis[k] = Math.sqrt(Math.max(0, (diag[k] - cosTheta) / d));
    const symmetric = [[0, r01 + r10, r02 + r20], [r01 + r10, 0, r12 + r21], [r02 + r20, r12 + r21, 0]];
    for (let j = 0; j < 3; j++) if (j !== k) axis[j] = symmetric[k][j] / (2 * d * axis[k]);
    const u = normalize3(axis);
    const sign = sinTheta > 1e-12 && (u[0] * skew[0] + u[1] * skew[1] + u[2] * skew[2]) < 0 ? -1 : 1;
    return [theta * sign * u[0], theta * sign * u[1], theta * sign * u[2]];
  }
  const f = theta / (2 * sinTheta);
  return [skew[0] * f, skew[1] * f, skew[2] * f];
}

function solveDenseLinear(A: number[][], b: readonly number[]): number[] | null {
  const n = b.length;
  const M = A.map(row => row.slice());
  const rhs = b.slice();
  for (let c = 0; c < n; c++) {
    let piv = c, best = Math.abs(M[c][c]);
    for (let r = c + 1; r < n; r++) {
      const v = Math.abs(M[r][c]);
      if (v > best) { best = v; piv = r; }
    }
    if (best < 1e-18) return null;
    if (piv !== c) {
      const t = M[c]; M[c] = M[piv]; M[piv] = t;
      const tb = rhs[c]; rhs[c] = rhs[piv]; rhs[piv] = tb;
    }
    const diag = M[c][c];
    for (let r = c + 1; r < n; r++) {
      const f = M[r][c] / diag;
      if (f === 0) continue;
      for (let k = c + 1; k < n; k++) M[r][k] -= f * M[c][k];
      rhs[r] -= f * rhs[c];
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = rhs[r];
    for (let k = r + 1; k < n; k++) s -= M[r][k] * x[k];
    x[r] = s / M[r][r];
    if (!Number.isFinite(x[r])) return null;
  }
  return x;
}

function detDense(M: number[][]): number {
  const n = M.length;
  if (n === 0) return 0;
  const A = M.map(r => r.slice());
  let det = 1;
  for (let c = 0; c < n; c++) {
    let piv = c, best = Math.abs(A[c][c]);
    for (let r = c + 1; r < n; r++) {
      const v = Math.abs(A[r][c]);
      if (v > best) { best = v; piv = r; }
    }
    if (best < 1e-18) return 0;
    if (piv !== c) {
      const t = A[c]; A[c] = A[piv]; A[piv] = t;
      det = -det;
    }
    det *= A[c][c];
    for (let r = c + 1; r < n; r++) {
      const f = A[r][c] / A[c][c];
      for (let k = c + 1; k < n; k++) A[r][k] -= f * A[c][k];
    }
  }
  return det;
}

function clampJoint(joint: UrdfJointSpec, q: number): number {
  if (joint.type === 'fixed') return 0;
  if (joint.type === 'continuous' || !joint.limit) return q;
  return Math.max(joint.limit.lower, Math.min(joint.limit.upper, q));
}

// ---- Forward Kinematics & Kinematic Chain Helpers ----

function findRootLink(robot: UrdfRobotModel): string {
  const children = new Set(robot.joints.map(j => j.child));
  for (const link of robot.links) {
    if (!children.has(link.name)) return link.name;
  }
  return robot.links[0]?.name ?? '';
}

/**
 * Solves Forward Kinematics for a URDF robot kinematic tree, returning the world-space
 * SE(3) pose of every link for the supplied joint positions.
 */
export function solveForwardKinematics(
  robot: UrdfRobotModel,
  jointPositions: Readonly<Record<string, number>> = {},
): RobotFkResult {
  for (const [k, v] of Object.entries(jointPositions)) {
    if (!Number.isFinite(v)) {
      throw new RangeError(`solveForwardKinematics: jointPositions["${k}"] must be finite (got ${v})`);
    }
  }
  const rootLink = findRootLink(robot);
  const clamped: Record<string, number> = {};
  const byParent = new Map<string, UrdfJointSpec[]>();
  for (const j of robot.joints) {
    if (j.type !== 'fixed' && j.axis) {
      const [ax, ay, az] = j.axis;
      if (!Number.isFinite(ax) || !Number.isFinite(ay) || !Number.isFinite(az) || Math.hypot(ax, ay, az) <= 1e-12) {
        throw new RangeError(`solveForwardKinematics: joint "${j.name}" axis must be a finite non-zero vector`);
      }
    }
    clamped[j.name] = clampJoint(j, jointPositions[j.name] ?? 0);
    if (!byParent.has(j.parent)) byParent.set(j.parent, []);
    byParent.get(j.parent)!.push(j);
  }

  const poses: Record<string, RobotLinkPose> = {};
  const rootT = identityMat4();
  poses[rootLink] = {
    linkName: rootLink,
    transform: rootT,
    position: [0, 0, 0],
    rotationRpyRad: [0, 0, 0],
  };

  const queue: string[] = [rootLink];
  const visited = new Set<string>([rootLink]);
  while (queue.length > 0) {
    const parentName = queue.shift()!;
    const parentT = poses[parentName].transform;
    for (const j of byParent.get(parentName) ?? []) {
      if (j.parent === j.child || visited.has(j.child)) {
        throw new RangeError(`Kinematic cycle detected in URDF joint graph at link "${j.child}" via joint "${j.name}"`);
      }
      visited.add(j.child);
      const originT = originToMat4(j.origin);
      const motionT = jointMotionMat4(j, clamped[j.name]);
      const childT = mulMat4(mulMat4(parentT, originT), motionT);
      poses[j.child] = {
        linkName: j.child,
        transform: childT,
        position: [childT[3], childT[7], childT[11]],
        rotationRpyRad: mat4ToRpy(childT),
      };
      queue.push(j.child);
    }
  }

  return { rootLink, linkPoses: poses, jointPositions: clamped };
}

function extractActiveChain(robot: UrdfRobotModel, endEffectorLink: string): UrdfJointSpec[] {
  const jointByChild = new Map<string, UrdfJointSpec>();
  for (const j of robot.joints) jointByChild.set(j.child, j);
  const chain: UrdfJointSpec[] = [];
  let cur = endEffectorLink;
  const seen = new Set<string>();
  while (jointByChild.has(cur) && !seen.has(cur)) {
    seen.add(cur);
    const j = jointByChild.get(cur)!;
    chain.push(j);
    cur = j.parent;
  }
  chain.reverse();
  return chain;
}

/**
 * Computes the exact 6 x N analytical geometric Jacobian and Yoshikawa manipulability
 * index for `endEffectorLink` at the given joint configuration.
 */
export function computeGeometricJacobian(
  robot: UrdfRobotModel,
  endEffectorLink: string,
  jointPositions: Readonly<Record<string, number>> = {},
): RobotJacobianResult {
  const fk = solveForwardKinematics(robot, jointPositions);
  const eePose = fk.linkPoses[endEffectorLink];
  if (!eePose) throw new Error(`RoboticsIK: unknown endEffectorLink '${endEffectorLink}'`);
  const eePos = eePose.position;

  const chain = extractActiveChain(robot, endEffectorLink);
  const activeJoints = chain.filter(j => j.type !== 'fixed');
  const n = activeJoints.length;
  const rows: number[][] = Array.from({ length: 6 }, () => new Array<number>(n).fill(0));

  for (let col = 0; col < n; col++) {
    const j = activeJoints[col];
    const parentT = fk.linkPoses[j.parent].transform;
    const jointFrame = mulMat4(parentT, originToMat4(j.origin));
    const jPos: RobotVec3 = [jointFrame[3], jointFrame[7], jointFrame[11]];
    const axLocal = normalize3(j.axis ?? [0, 0, 1]);
    // Transform local joint axis to world space
    const axWorld: [number, number, number] = [
      jointFrame[0] * axLocal[0] + jointFrame[1] * axLocal[1] + jointFrame[2] * axLocal[2],
      jointFrame[4] * axLocal[0] + jointFrame[5] * axLocal[1] + jointFrame[6] * axLocal[2],
      jointFrame[8] * axLocal[0] + jointFrame[9] * axLocal[1] + jointFrame[10] * axLocal[2],
    ];
    if (j.type === 'prismatic') {
      rows[0][col] = axWorld[0];
      rows[1][col] = axWorld[1];
      rows[2][col] = axWorld[2];
    } else {
      const rVec = [eePos[0] - jPos[0], eePos[1] - jPos[1], eePos[2] - jPos[2]];
      const lin = cross3(axWorld, rVec);
      rows[0][col] = lin[0];
      rows[1][col] = lin[1];
      rows[2][col] = lin[2];
      rows[3][col] = axWorld[0];
      rows[4][col] = axWorld[1];
      rows[5][col] = axWorld[2];
    }
  }

  const manipOf = (mRows: number): number => {
    if (n < mRows) return 0;
    const JJT: number[][] = Array.from({ length: mRows }, () => new Array<number>(mRows).fill(0));
    for (let a = 0; a < mRows; a++) {
      for (let b = a; b < mRows; b++) {
        let s = 0;
        for (let k = 0; k < n; k++) s += rows[a][k] * rows[b][k];
        JJT[a][b] = s;
        JJT[b][a] = s;
      }
    }
    return Math.sqrt(Math.max(0, detDense(JJT)));
  };

  return {
    jointNames: activeJoints.map(j => j.name),
    rows,
    positionManipulability: manipOf(3),
    poseManipulability: manipOf(6),
  };
}

/**
 * Solves 3-DOF (position) or 6-DOF (position + SO(3) orientation) Inverse Kinematics
 * using adaptive Damped Least-Squares (Levenberg-Marquardt) with joint-limit clamping.
 */
export function solveInverseKinematics(
  robot: UrdfRobotModel,
  target: RobotIkTarget,
  options: RobotIkOptions = {},
): RobotIkResult {
  if (!Number.isFinite(target.position[0]) || !Number.isFinite(target.position[1]) || !Number.isFinite(target.position[2])) {
    throw new RangeError('solveInverseKinematics: target.position must have finite coordinates');
  }
  if (target.rotationRpyRad && (!Number.isFinite(target.rotationRpyRad[0]) || !Number.isFinite(target.rotationRpyRad[1]) || !Number.isFinite(target.rotationRpyRad[2]))) {
    throw new RangeError('solveInverseKinematics: target.rotationRpyRad must have finite angles');
  }
  if (options.initialJointPositions) {
    for (const [jointName, angle] of Object.entries(options.initialJointPositions)) {
      if (!Number.isFinite(angle)) {
        throw new RangeError(`solveInverseKinematics: initialJointPositions['${jointName}'] must be finite (got ${String(angle)})`);
      }
    }
  }
  const maxIter = Math.max(1, Math.floor(options.maxIterations ?? 150));
  const posTol = Math.max(1e-9, options.positionTol ?? 1e-4);
  const oriTol = Math.max(1e-9, options.orientationTolRad ?? 1e-3);
  const wPos = target.positionWeight ?? 1.0;
  const wOri = target.orientationWeight ?? 1.0;
  const stepLimit = Math.max(0.05, options.stepLimit ?? 0.45);
  let lambda = Math.max(1e-5, options.damping ?? 0.05);

  const useOri = target.rotationRpyRad !== undefined;
  const targetR = useOri ? rpyToMat3(target.rotationRpyRad!) : null;
  const m = useOri ? 6 : 3;

  const chain = extractActiveChain(robot, target.endEffectorLink);
  const activeJoints = chain.filter(j => j.type !== 'fixed');
  const n = activeJoints.length;

  const q: Record<string, number> = {};
  for (const j of robot.joints) {
    q[j.name] = clampJoint(j, options.initialJointPositions?.[j.name] ?? 0);
  }

  const evalErr = (qMap: Readonly<Record<string, number>>) => {
    const fk = solveForwardKinematics(robot, qMap);
    const ee = fk.linkPoses[target.endEffectorLink];
    if (!ee) throw new Error(`RoboticsIK: unknown endEffectorLink '${target.endEffectorLink}'`);
    const ex = target.position[0] - ee.position[0];
    const ey = target.position[1] - ee.position[1];
    const ez = target.position[2] - ee.position[2];
    const posErr = Math.hypot(ex, ey, ez);
    let oriErr = 0;
    let errVec: number[];
    if (useOri && targetR) {
      const [wx, wy, wz] = rotationErrorVec(targetR, ee.transform);
      oriErr = Math.hypot(wx, wy, wz);
      errVec = [ex * wPos, ey * wPos, ez * wPos, wx * wOri, wy * wOri, wz * wOri];
    } else {
      errVec = [ex * wPos, ey * wPos, ez * wPos];
    }
    const cost = errVec.reduce((s, v) => s + v * v, 0);
    return { ee, posErr, oriErr, errVec, cost };
  };

  let cur = evalErr(q);
  let iterations = 0;
  let converged = cur.posErr <= posTol && (!useOri || cur.oriErr <= oriTol);

  if (!converged && n > 0) {
    for (let it = 1; it <= maxIter; it++) {
      iterations = it;
      const jac = computeGeometricJacobian(robot, target.endEffectorLink, q);
      // Weighted Jacobian rows
      const J: number[][] = [];
      for (let r = 0; r < m; r++) {
        const w = r < 3 ? wPos : wOri;
        J.push(jac.rows[r].map(v => v * w));
      }

      let accepted = false;
      for (let tries = 0; tries < 8; tries++) {
        // Form A = J * J^T + lambda^2 * I (m x m)
        const A: number[][] = Array.from({ length: m }, () => new Array<number>(m).fill(0));
        for (let a = 0; a < m; a++) {
          for (let b = a; b < m; b++) {
            let s = 0;
            for (let k = 0; k < n; k++) s += J[a][k] * J[b][k];
            A[a][b] = s;
            A[b][a] = s;
          }
          A[a][a] += lambda * lambda;
        }
        // Exactly opposite orientation admits two equivalent log vectors.
        // A joint limit can block the first direction but permit the other.
        const rhs = useOri && Math.abs(cur.oriErr - Math.PI) <= 1e-10 && tries % 2 === 1
          ? cur.errVec.map((x, i) => i < 3 ? x : -x)
          : cur.errVec;
        const y = solveDenseLinear(A, rhs);
        if (!y) { lambda = Math.min(10, lambda * 5); continue; }

        // dq = J^T * y
        const dq = new Array<number>(n).fill(0);
        let maxStep = 0;
        for (let k = 0; k < n; k++) {
          let s = 0;
          for (let r = 0; r < m; r++) s += J[r][k] * y[r];
          dq[k] = s;
          if (Math.abs(s) > maxStep) maxStep = Math.abs(s);
        }
        const scale = maxStep > stepLimit ? stepLimit / maxStep : 1;

        const cand: Record<string, number> = { ...q };
        for (let k = 0; k < n; k++) {
          const j = activeJoints[k];
          cand[j.name] = clampJoint(j, q[j.name] + dq[k] * scale);
        }
        const next = evalErr(cand);
        if (next.cost < cur.cost - 1e-16) {
          for (let k = 0; k < n; k++) q[activeJoints[k].name] = cand[activeJoints[k].name];
          cur = next;
          lambda = Math.max(1e-5, lambda * 0.5);
          accepted = true;
          break;
        }
        lambda = Math.min(10, lambda * 4);
      }

      if (cur.posErr <= posTol && (!useOri || cur.oriErr <= oriTol)) {
        converged = true;
        break;
      }
      if (!accepted) break;
    }
  }

  const finalJac = computeGeometricJacobian(robot, target.endEffectorLink, q);
  return {
    converged,
    iterations,
    positionError: cur.posErr,
    orientationErrorRad: cur.oriErr,
    jointPositions: q,
    endEffectorPose: cur.ee,
    manipulability: useOri ? finalJac.poseManipulability : finalJac.positionManipulability,
  };
}

/**
 * Samples the reachable 3D workspace envelope of `endEffectorLink` using deterministic
 * pseudo-random joint configurations within joint limits.
 */
export function sampleWorkspaceEnvelope(
  robot: UrdfRobotModel,
  endEffectorLink: string,
  sampleCount = 400,
  seed = 0x1566cafe,
): RobotWorkspaceEnvelope {
  let state = seed >>> 0;
  const rand = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  let maxReach = 0;
  const n = Math.max(1, Math.floor(sampleCount));

  for (let s = 0; s < n; s++) {
    const q: Record<string, number> = {};
    for (const j of robot.joints) {
      if (j.type === 'fixed') continue;
      if (j.limit) {
        q[j.name] = j.limit.lower + rand() * (j.limit.upper - j.limit.lower);
      } else {
        q[j.name] = (rand() * 2 - 1) * Math.PI;
      }
    }
    const fk = solveForwardKinematics(robot, q);
    const p = fk.linkPoses[endEffectorLink]?.position;
    if (!p) continue;
    if (p[0] < minX) minX = p[0]; if (p[0] > maxX) maxX = p[0];
    if (p[1] < minY) minY = p[1]; if (p[1] > maxY) maxY = p[1];
    if (p[2] < minZ) minZ = p[2]; if (p[2] > maxZ) maxZ = p[2];
    const r = Math.hypot(p[0], p[1], p[2]);
    if (r > maxReach) maxReach = r;
  }

  return {
    sampleCount: n,
    minBounds: [minX, minY, minZ],
    maxBounds: [maxX, maxY, maxZ],
    maxReachRadius: maxReach,
  };
}

// ---- URDF XML Exporter & Parser ----

function fmtVec3(v: RobotVec3): string {
  return `${Number(v[0].toFixed(6))} ${Number(v[1].toFixed(6))} ${Number(v[2].toFixed(6))}`;
}

function escapeXmlAttr(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * Exports a `UrdfRobotModel` to a ROS-compliant URDF XML string.
 */
export function exportUrdfXml(robot: UrdfRobotModel): string {
  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<robot name="${escapeXmlAttr(robot.name)}">`,
  ];

  for (const link of robot.links) {
    lines.push(`  <link name="${escapeXmlAttr(link.name)}">`);
    if (link.inertial) {
      const inr = link.inertial;
      lines.push('    <inertial>');
      if (inr.origin) {
        lines.push(`      <origin xyz="${fmtVec3(inr.origin.xyz)}" rpy="${fmtVec3(inr.origin.rpy ?? [0, 0, 0])}" />`);
      }
      lines.push(`      <mass value="${inr.massKg}" />`);
      lines.push(
        `      <inertia ixx="${inr.ixx ?? 0.001}" ixy="${inr.ixy ?? 0}" ixz="${inr.ixz ?? 0}" iyy="${inr.iyy ?? 0.001}" iyz="${inr.iyz ?? 0}" izz="${inr.izz ?? 0.001}" />`,
      );
      lines.push('    </inertial>');
    }
    if (link.visual) {
      lines.push('    <visual>');
      if (link.visual.origin) {
        lines.push(`      <origin xyz="${fmtVec3(link.visual.origin.xyz)}" rpy="${fmtVec3(link.visual.origin.rpy ?? [0, 0, 0])}" />`);
      }
      lines.push('      <geometry>');
      const g = link.visual.geometry;
      if (g.kind === 'box') lines.push(`        <box size="${fmtVec3(g.size)}" />`);
      else if (g.kind === 'cylinder') lines.push(`        <cylinder radius="${g.radius}" length="${g.length}" />`);
      else if (g.kind === 'sphere') lines.push(`        <sphere radius="${g.radius}" />`);
      else lines.push(`        <mesh filename="${escapeXmlAttr(g.filename)}"${g.scale ? ` scale="${fmtVec3(g.scale)}"` : ''} />`);
      lines.push('      </geometry>');
      lines.push('    </visual>');
    }
    if (link.collision) {
      lines.push('    <collision>');
      if (link.collision.origin) {
        lines.push(`      <origin xyz="${fmtVec3(link.collision.origin.xyz)}" rpy="${fmtVec3(link.collision.origin.rpy ?? [0, 0, 0])}" />`);
      }
      lines.push('      <geometry>');
      const cg = link.collision.geometry;
      if (cg.kind === 'box') lines.push(`        <box size="${fmtVec3(cg.size)}" />`);
      else if (cg.kind === 'cylinder') lines.push(`        <cylinder radius="${cg.radius}" length="${cg.length}" />`);
      else if (cg.kind === 'sphere') lines.push(`        <sphere radius="${cg.radius}" />`);
      else lines.push(`        <mesh filename="${escapeXmlAttr(cg.filename)}"${cg.scale ? ` scale="${fmtVec3(cg.scale)}"` : ''} />`);
      lines.push('      </geometry>');
      lines.push('    </collision>');
    }
    lines.push('  </link>');
  }

  for (const j of robot.joints) {
    lines.push(`  <joint name="${escapeXmlAttr(j.name)}" type="${j.type}">`);
    lines.push(`    <parent link="${escapeXmlAttr(j.parent)}" />`);
    lines.push(`    <child link="${escapeXmlAttr(j.child)}" />`);
    lines.push(`    <origin xyz="${fmtVec3(j.origin.xyz)}" rpy="${fmtVec3(j.origin.rpy ?? [0, 0, 0])}" />`);
    if (j.axis) lines.push(`    <axis xyz="${fmtVec3(j.axis)}" />`);
    if (j.limit) {
      lines.push(
        `    <limit lower="${j.limit.lower}" upper="${j.limit.upper}" effort="${j.limit.effort ?? 100}" velocity="${j.limit.velocity ?? 3.14}" />`,
      );
    }
    lines.push('  </joint>');
  }

  lines.push('</robot>');
  return lines.join('\n') + '\n';
}

function parseAttr(tag: string, name: string): string | undefined {
  const re = new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`);
  const m = tag.match(re);
  return m ? m[1] : undefined;
}

function parseVec3Attr(s: string | undefined, fallback: RobotVec3 = [0, 0, 0]): RobotVec3 {
  if (!s) return fallback;
  const parts = s.trim().split(/\s+/).map(Number);
  if (parts.length >= 3 && parts.every(Number.isFinite)) return [parts[0], parts[1], parts[2]];
  return fallback;
}

function parsePositiveNumAttr(s: string | undefined, fallback: number): number {
  if (!s || !s.trim()) return fallback;
  const v = Number(s);
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

const VALID_PHYSICAL_PROVENANCES: ReadonlySet<string> = new Set([
  'calculated',
  'measured',
  'vendor_datasheet',
]);

/**
 * Parses a ROS URDF XML string into a structured `UrdfRobotModel` (links, inertials,
 * visual geometries, joints, origins, axes, and limits).
 */
export function parseUrdfXml(xml: string): UrdfRobotModel {
  const robotTag = xml.match(/<robot\b[^>]*>/)?.[0] ?? '';
  const name = parseAttr(robotTag, 'name') ?? 'robot';

  const links: UrdfLinkSpec[] = [];
  const linkRe = /<link\b([^>]*)(?:\/>|>([\s\S]*?)<\/link>)/g;
  let lm: RegExpExecArray | null;
  while ((lm = linkRe.exec(xml)) !== null) {
    const lname = parseAttr(lm[1], 'name') ?? `link_${links.length}`;
    const body = lm[2] ?? '';
    let inertial: UrdfInertial | undefined;
    const inrMatch = body.match(/<inertial\b[^>]*>([\s\S]*?)<\/inertial>/);
    if (inrMatch) {
      const ib = inrMatch[1];
      const massTag = ib.match(/<mass\b[^>]*>/)?.[0] ?? '';
      const massKg = Number(parseAttr(massTag, 'value') ?? '0');
      const orgTag = ib.match(/<origin\b[^>]*>/)?.[0];
      const inertiaTag = ib.match(/<inertia\b[^>]*>/)?.[0] ?? '';
      inertial = {
        massKg,
        ...(orgTag ? { origin: { xyz: parseVec3Attr(parseAttr(orgTag, 'xyz')), rpy: parseVec3Attr(parseAttr(orgTag, 'rpy')) } } : {}),
        ixx: Number(parseAttr(inertiaTag, 'ixx') ?? '0'),
        iyy: Number(parseAttr(inertiaTag, 'iyy') ?? '0'),
        izz: Number(parseAttr(inertiaTag, 'izz') ?? '0'),
        ixy: Number(parseAttr(inertiaTag, 'ixy') ?? '0'),
        ixz: Number(parseAttr(inertiaTag, 'ixz') ?? '0'),
        iyz: Number(parseAttr(inertiaTag, 'iyz') ?? '0'),
      };
    }
    const parseGeomBlock = (block: string): UrdfLinkSpec['visual'] | undefined => {
      const orgTag = block.match(/<origin\b[^>]*>/)?.[0];
      const boxTag = block.match(/<box\b[^>]*>/)?.[0];
      const cylTag = block.match(/<cylinder\b[^>]*>/)?.[0];
      const sphTag = block.match(/<sphere\b[^>]*>/)?.[0];
      const meshTag = block.match(/<mesh\b[^>]*>/)?.[0];
      let geometry: UrdfGeometrySpec | undefined;
      if (boxTag) geometry = { kind: 'box', size: parseVec3Attr(parseAttr(boxTag, 'size'), [1, 1, 1]) };
      else if (cylTag) geometry = { kind: 'cylinder', radius: parsePositiveNumAttr(parseAttr(cylTag, 'radius'), 0.1), length: parsePositiveNumAttr(parseAttr(cylTag, 'length'), 1) };
      else if (sphTag) geometry = { kind: 'sphere', radius: parsePositiveNumAttr(parseAttr(sphTag, 'radius'), 0.1) };
      else if (meshTag) {
        const scaleAttr = parseAttr(meshTag, 'scale');
        geometry = {
          kind: 'mesh',
          filename: parseAttr(meshTag, 'filename') ?? '',
          ...(scaleAttr !== undefined ? { scale: parseVec3Attr(scaleAttr, [1, 1, 1]) } : {}),
        };
      }
      if (!geometry) return undefined;
      return {
        ...(orgTag ? { origin: { xyz: parseVec3Attr(parseAttr(orgTag, 'xyz')), rpy: parseVec3Attr(parseAttr(orgTag, 'rpy')) } } : {}),
        geometry,
      };
    };
    const visMatch = body.match(/<visual\b[^>]*>([\s\S]*?)<\/visual>/);
    const visual = visMatch ? parseGeomBlock(visMatch[1]) : undefined;
    const colMatch = body.match(/<collision\b[^>]*>([\s\S]*?)<\/collision>/);
    const collision = colMatch ? parseGeomBlock(colMatch[1]) : undefined;
    links.push({ name: lname, ...(inertial ? { inertial } : {}), ...(visual ? { visual } : {}), ...(collision ? { collision } : {}) });
  }

  const joints: UrdfJointSpec[] = [];
  const jointRe = /<joint\b([^>]*)>([\s\S]*?)<\/joint>/g;
  let jm: RegExpExecArray | null;
  while ((jm = jointRe.exec(xml)) !== null) {
    const jname = parseAttr(jm[1], 'name') ?? `joint_${joints.length}`;
    const jtype = (parseAttr(jm[1], 'type') ?? 'fixed') as UrdfJointType;
    const jb = jm[2];
    const parentTag = jb.match(/<parent\b[^>]*>/)?.[0] ?? '';
    const childTag = jb.match(/<child\b[^>]*>/)?.[0] ?? '';
    const orgTag = jb.match(/<origin\b[^>]*>/)?.[0] ?? '';
    const axisTag = jb.match(/<axis\b[^>]*>/)?.[0];
    const limTag = jb.match(/<limit\b[^>]*>/)?.[0];
    joints.push({
      name: jname,
      type: jtype,
      parent: parseAttr(parentTag, 'link') ?? '',
      child: parseAttr(childTag, 'link') ?? '',
      origin: {
        xyz: parseVec3Attr(parseAttr(orgTag, 'xyz')),
        rpy: parseVec3Attr(parseAttr(orgTag, 'rpy')),
      },
      ...(axisTag ? { axis: parseVec3Attr(parseAttr(axisTag, 'xyz'), [0, 0, 1]) } : {}),
      ...(limTag ? {
        limit: {
          lower: Number(parseAttr(limTag, 'lower') ?? '-3.14159'),
          upper: Number(parseAttr(limTag, 'upper') ?? '3.14159'),
          effort: Number(parseAttr(limTag, 'effort') ?? '100'),
          velocity: Number(parseAttr(limTag, 'velocity') ?? '3.14'),
        },
      } : {}),
    });
  }

  return { name, links, joints };
}

// ---- B-Rep Native SI Inertia Bridge, MuJoCo MJCF Exporter, Self-Collision & Gravity Torque ----

export interface BrepPhysicalOverrideInput {
  readonly massKg: number;
  readonly centerOfMassLocal?: readonly [number, number, number];
  readonly inertiaTensorLocal?:
    | readonly [number, number, number, number, number, number]
    | { readonly moments: readonly [number, number, number]; readonly axes?: readonly number[] };
  readonly provenance?: 'calculated' | 'measured' | 'vendor_datasheet';
}

export interface BrepUrdfInertial extends UrdfInertial {
  readonly siProvenance: 'native-si' | 'mmgs-fallback' | 'physical-override';
  readonly physicalProvenance?: 'calculated' | 'measured' | 'vendor_datasheet';
  readonly volumeMM3: number;
}

/**
 * Computes exact SI mass (kg), center of mass (m), and 3x3 inertia tensor (kg·m²) directly
 * from a B-Rep solid using `brepMassProperties` + `readNativeSIInertia`, or honors a validated
 * COTS `physicalOverride` (`#3877`) as single source of truth.
 */
export function computeUrdfInertialFromBrep(
  brep: Brep,
  densityGPerCm3 = 2.7,
  physicalOverride?: BrepPhysicalOverrideInput,
): BrepUrdfInertial {
  const props = brepMassProperties(brep, densityGPerCm3);
  if (physicalOverride !== undefined) {
    if (typeof physicalOverride.massKg !== 'number' || !Number.isFinite(physicalOverride.massKg) || !(physicalOverride.massKg > 0)) {
      throw new Error(`physicalOverride.massKg must be a strictly positive finite number (got ${String(physicalOverride.massKg)}).`);
    }
    if (
      physicalOverride.provenance !== undefined
      && (typeof physicalOverride.provenance !== 'string' || !VALID_PHYSICAL_PROVENANCES.has(physicalOverride.provenance))
    ) {
      throw new Error(
        `physicalOverride.provenance must be "calculated", "measured", or "vendor_datasheet" (got ${String(physicalOverride.provenance)}).`,
      );
    }
    const comMm = physicalOverride.centerOfMassLocal ?? props.centroid;
    if (!Array.isArray(comMm) || comMm.length !== 3 || !comMm.every(v => typeof v === 'number' && Number.isFinite(v))) {
      throw new Error('physicalOverride.centerOfMassLocal must be a 3-element finite tuple [x, y, z] in mm.');
    }
    const comM: RobotVec3 = [comMm[0] / 1000, comMm[1] / 1000, comMm[2] / 1000];
    let M: [number, number, number, number, number, number, number, number, number];
    if (physicalOverride.inertiaTensorLocal !== undefined) {
      const t = physicalOverride.inertiaTensorLocal;
      if (Array.isArray(t)) {
        if (t.length !== 6 || !t.every(v => typeof v === 'number' && Number.isFinite(v))) {
          throw new Error('physicalOverride.inertiaTensorLocal tuple must contain 6 finite numbers [Ixx, Iyy, Izz, Ixy, Ixz, Iyz].');
        }
        M = [t[0], t[3], t[4], t[3], t[1], t[5], t[4], t[5], t[2]];
      } else if (t && typeof t === 'object' && 'moments' in t) {
        const moments = t.moments;
        if (!Array.isArray(moments) || moments.length !== 3 || !moments.every(v => typeof v === 'number' && Number.isFinite(v))) {
          throw new Error('physicalOverride.inertiaTensorLocal.moments must contain 3 finite numbers.');
        }
        const A = t.axes ?? [1, 0, 0, 0, 1, 0, 0, 0, 1];
        if (!Array.isArray(A) || A.length !== 9 || !A.every(v => typeof v === 'number' && Number.isFinite(v))) {
          throw new Error('physicalOverride.inertiaTensorLocal.axes must be a 9-element orthonormal 3x3 matrix.');
        }
        // Check orthonormality (A^T A == I) and right-handedness (det(A) == +1)
        let maxErr = 0;
        for (let i = 0; i < 3; i++) {
          for (let j = 0; j < 3; j++) {
            const d = A[i] * A[j] + A[3 + i] * A[3 + j] + A[6 + i] * A[6 + j];
            const err = Math.abs(d - (i === j ? 1 : 0));
            if (err > maxErr) maxErr = err;
          }
        }
        const det = A[0] * (A[4] * A[8] - A[5] * A[7]) - A[1] * (A[3] * A[8] - A[5] * A[6]) + A[2] * (A[3] * A[7] - A[4] * A[6]);
        if (maxErr > 1e-6 || Math.abs(det - 1) > 1e-6) {
          throw new Error('physicalOverride.inertiaTensorLocal.axes must be a right-handed orthonormal 3x3 matrix.');
        }
        const raw = new Array<number>(9);
        for (let r = 0; r < 3; r++) {
          for (let c = 0; c < 3; c++) {
            raw[r * 3 + c] =
              A[r * 3] * moments[0] * A[c * 3] +
              A[r * 3 + 1] * moments[1] * A[c * 3 + 1] +
              A[r * 3 + 2] * moments[2] * A[c * 3 + 2];
          }
        }
        M = [
          raw[0], 0.5 * (raw[1] + raw[3]), 0.5 * (raw[2] + raw[6]),
          0.5 * (raw[1] + raw[3]), raw[4], 0.5 * (raw[5] + raw[7]),
          0.5 * (raw[2] + raw[6]), 0.5 * (raw[5] + raw[7]), raw[8],
        ];
      } else {
        throw new Error('physicalOverride.inertiaTensorLocal must be a 6-tuple or { moments, axes? }.');
      }
      const eig = symmetricEigen3(M);
      const [l1, l2, l3] = eig.values;
      const tol = 1e-9 * Math.max(Math.abs(l3), 1e-300);
      if (!(l1 > tol)) {
        throw new Error(`physicalOverride.inertiaTensorLocal is not strictly positive definite (min eigenvalue ${l1.toExponential(4)}).`);
      }
      if (l3 > l1 + l2 + tol) {
        throw new Error(`physicalOverride.inertiaTensorLocal violates triangle inequality (${l1.toExponential(4)} + ${l2.toExponential(4)} < ${l3.toExponential(4)}).`);
      }
    } else {
      const calcMassKg = props.mass / 1000;
      if (!Number.isFinite(calcMassKg) || !(calcMassKg > 0) || !(props.volume > 0)) {
        throw new Error('Cannot scale B-Rep inertia for mass-only physicalOverride when B-Rep mass or volume is zero or non-positive; provide explicit inertiaTensorLocal.');
      }
      const scale = (physicalOverride.massKg / calcMassKg) * 1e-9;
      M = [
        props.inertia[0][0] * scale, props.inertia[0][1] * scale, props.inertia[0][2] * scale,
        props.inertia[1][0] * scale, props.inertia[1][1] * scale, props.inertia[1][2] * scale,
        props.inertia[2][0] * scale, props.inertia[2][1] * scale, props.inertia[2][2] * scale,
      ];
    }
    return {
      massKg: physicalOverride.massKg,
      origin: { xyz: comM, rpy: [0, 0, 0] },
      ixx: M[0],
      ixy: M[1],
      ixz: M[2],
      iyy: M[4],
      iyz: M[5],
      izz: M[8],
      siProvenance: 'physical-override',
      ...(physicalOverride.provenance ? { physicalProvenance: physicalOverride.provenance } : {}),
      volumeMM3: props.volume,
    };
  }

  const nativeSi = readNativeSIInertia(props);
  const massKg = props.mass / 1000;
  const comM: RobotVec3 = [props.centroid[0] / 1000, props.centroid[1] / 1000, props.centroid[2] / 1000];
  if (nativeSi.ok) {
    const I = nativeSi.inertia;
    return {
      massKg,
      origin: { xyz: comM, rpy: [0, 0, 0] },
      ixx: I[0][0],
      ixy: I[0][1],
      ixz: I[0][2],
      iyy: I[1][1],
      iyz: I[1][2],
      izz: I[2][2],
      siProvenance: 'native-si',
      physicalProvenance: 'calculated',
      volumeMM3: props.volume,
    };
  }
  const scale = 1e-9; // g·mm² -> kg·m²
  return {
    massKg,
    origin: { xyz: comM, rpy: [0, 0, 0] },
    ixx: props.inertia[0][0] * scale,
    ixy: props.inertia[0][1] * scale,
    ixz: props.inertia[0][2] * scale,
    iyy: props.inertia[1][1] * scale,
    iyz: props.inertia[1][2] * scale,
    izz: props.inertia[2][2] * scale,
    siProvenance: 'mmgs-fallback',
    physicalProvenance: 'calculated',
    volumeMM3: props.volume,
  };
}

function fmtExact(n: number): string {
  return Number.isFinite(n) ? String(n) : '0';
}

function fmtExactVec3(v: RobotVec3): string {
  return `${fmtExact(v[0])} ${fmtExact(v[1])} ${fmtExact(v[2])}`;
}

/**
 * Exports a `UrdfRobotModel` to a MuJoCo MJCF XML model with recursive kinematic bodies,
 * exact SI fullinertia tensors (`ixx iyy izz ixy ixz iyz`), joints, visual geoms, and actuators.
 */
export function exportMjcfXml(
  robot: UrdfRobotModel,
  options?: { readonly includeActuators?: boolean; readonly gravity?: RobotVec3 },
): string {
  const gravity = options?.gravity ?? [0, 0, -9.81];
  const includeActuators = options?.includeActuators ?? true;
  const rootLink = findRootLink(robot);
  const linkByName = new Map(robot.links.map(l => [l.name, l]));
  const jointsByParent = new Map<string, UrdfJointSpec[]>();
  for (const j of robot.joints) {
    if (!jointsByParent.has(j.parent)) jointsByParent.set(j.parent, []);
    jointsByParent.get(j.parent)!.push(j);
  }

  const lines: string[] = [
    `<mujoco model="${escapeXmlAttr(robot.name)}">`,
    `  <compiler angle="radian" inertiafromgeom="false" />`,
    `  <option gravity="${fmtExactVec3(gravity)}" timestep="0.002" />`,
    '  <worldbody>',
  ];

  const emitBody = (linkName: string, incomingJoint: UrdfJointSpec | null, depth: number) => {
    const pad = '  '.repeat(depth);
    const link = linkByName.get(linkName);
    const posStr = incomingJoint ? fmtExactVec3(incomingJoint.origin.xyz) : '0 0 0';
    const eulerStr = incomingJoint?.origin.rpy ? ` euler="${fmtExactVec3(incomingJoint.origin.rpy)}"` : '';
    lines.push(`${pad}<body name="${escapeXmlAttr(linkName)}" pos="${posStr}"${eulerStr}>`);

    if (incomingJoint && incomingJoint.type !== 'fixed') {
      const mjType = incomingJoint.type === 'prismatic' ? 'slide' : 'hinge';
      const axStr = fmtExactVec3(incomingJoint.axis ?? [0, 0, 1]);
      const rangeStr = incomingJoint.limit
        ? ` limited="true" range="${fmtExact(incomingJoint.limit.lower)} ${fmtExact(incomingJoint.limit.upper)}"`
        : '';
      lines.push(`${pad}  <joint name="${escapeXmlAttr(incomingJoint.name)}" type="${mjType}" axis="${axStr}"${rangeStr} />`);
    }

    if (link?.inertial) {
      const inr = link.inertial;
      const com = inr.origin?.xyz ?? [0, 0, 0];
      const fullInertia = [
        inr.ixx ?? 0.001,
        inr.iyy ?? 0.001,
        inr.izz ?? 0.001,
        inr.ixy ?? 0,
        inr.ixz ?? 0,
        inr.iyz ?? 0,
      ].map(fmtExact).join(' ');
      lines.push(
        `${pad}  <inertial pos="${fmtExactVec3(com)}" mass="${fmtExact(inr.massKg)}" fullinertia="${fullInertia}" />`,
      );
    }

    if (link?.visual) {
      const g = link.visual.geometry;
      const gPos = link.visual.origin?.xyz ? ` pos="${fmtExactVec3(link.visual.origin.xyz)}"` : '';
      if (g.kind === 'box') {
        const half: RobotVec3 = [g.size[0] * 0.5, g.size[1] * 0.5, g.size[2] * 0.5];
        lines.push(`${pad}  <geom type="box" size="${fmtExactVec3(half)}"${gPos} />`);
      } else if (g.kind === 'cylinder') {
        lines.push(`${pad}  <geom type="cylinder" size="${fmtExact(g.radius)} ${fmtExact(g.length * 0.5)}"${gPos} />`);
      } else if (g.kind === 'sphere') {
        lines.push(`${pad}  <geom type="sphere" size="${fmtExact(g.radius)}"${gPos} />`);
      } else {
        lines.push(`${pad}  <geom type="mesh" mesh="${escapeXmlAttr(g.filename)}"${gPos} />`);
      }
    }

    for (const cj of jointsByParent.get(linkName) ?? []) {
      emitBody(cj.child, cj, depth + 1);
    }
    lines.push(`${pad}</body>`);
  };

  if (rootLink) emitBody(rootLink, null, 2);
  lines.push('  </worldbody>');

  if (includeActuators) {
    const activeJoints = robot.joints.filter(j => j.type !== 'fixed');
    if (activeJoints.length > 0) {
      lines.push('  <actuator>');
      for (const j of activeJoints) {
        const eff = j.limit?.effort ?? 100;
        lines.push(`    <motor name="${escapeXmlAttr(j.name)}_act" joint="${escapeXmlAttr(j.name)}" ctrllimited="true" ctrlrange="-${fmtExact(eff)} ${fmtExact(eff)}" />`);
      }
      lines.push('  </actuator>');
    }
  }

  lines.push('</mujoco>');
  return lines.join('\n') + '\n';
}

/** Parses `<body name="..."><inertial .../>` entries from an MJCF XML string for round-trip inertia audits. */
export function parseMjcfInertials(mjcfXml: string): Readonly<Record<string, UrdfInertial>> {
  const out: Record<string, UrdfInertial> = {};
  const bodyRe = /<body\b([^>]*)>[\s\S]*?<inertial\b([^>]*)\/>/g;
  // Walk each <body name="..."> and find its immediate child <inertial> before any nested <body>.
  const tokenRe = /<body\b([^>]*)>|<\/body>|<inertial\b([^>]*)\/>/g;
  const stack: string[] = [];
  let m: RegExpExecArray | null;
  void bodyRe;
  while ((m = tokenRe.exec(mjcfXml)) !== null) {
    if (m[0].startsWith('<body')) {
      stack.push(parseAttr(m[1], 'name') ?? '');
    } else if (m[0] === '</body>') {
      stack.pop();
    } else if (m[0].startsWith('<inertial') && stack.length > 0) {
      const bodyName = stack[stack.length - 1];
      const attrs = m[2];
      const massKg = Number(parseAttr(attrs, 'mass') ?? '0');
      const pos = parseVec3Attr(parseAttr(attrs, 'pos'));
      const fi = (parseAttr(attrs, 'fullinertia') ?? '').trim().split(/\s+/).map(Number);
      if (bodyName && fi.length >= 6 && fi.every(Number.isFinite)) {
        out[bodyName] = {
          massKg,
          origin: { xyz: pos, rpy: [0, 0, 0] },
          ixx: fi[0],
          iyy: fi[1],
          izz: fi[2],
          ixy: fi[3],
          ixz: fi[4],
          iyz: fi[5],
        };
      }
    }
  }
  return out;
}

export interface JointTorqueEstimate {
  readonly jointName: string;
  readonly gravityTorqueNm: number;
  readonly effortLimitNm: number;
  readonly utilizationPct: number;
  readonly withinLimit: boolean;
}

export interface RobotDynamicsAudit {
  readonly selfCollisionClear: boolean;
  readonly minClearanceM: number;
  readonly closestPair: readonly [string, string] | null;
  readonly jointTorques: readonly JointTorqueEstimate[];
  readonly maxTorqueUtilizationPct: number;
  readonly withinEffortLimits: boolean;
}

function segmentToSegmentDist(a0: RobotVec3, a1: RobotVec3, b0: RobotVec3, b1: RobotVec3): number {
  const u = [a1[0] - a0[0], a1[1] - a0[1], a1[2] - a0[2]];
  const v = [b1[0] - b0[0], b1[1] - b0[1], b1[2] - b0[2]];
  const w = [a0[0] - b0[0], a0[1] - b0[1], a0[2] - b0[2]];
  const a = u[0] * u[0] + u[1] * u[1] + u[2] * u[2];
  const b = u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
  const c = v[0] * v[0] + v[1] * v[1] + v[2] * v[2];
  const d = u[0] * w[0] + u[1] * w[1] + u[2] * w[2];
  const e = v[0] * w[0] + v[1] * w[1] + v[2] * w[2];
  const D = a * c - b * b;
  let sN: number, sD = D;
  let tN: number, tD = D;
  const EPS = 1e-10;
  if (D < EPS) {
    sN = 0; sD = 1; tN = e; tD = c;
  } else {
    sN = b * e - c * d;
    tN = a * e - b * d;
    if (sN < 0) { sN = 0; tN = e; tD = c; }
    else if (sN > sD) { sN = sD; tN = e + b; tD = c; }
  }
  if (tN < 0) {
    tN = 0;
    if (-d < 0) sN = 0;
    else if (-d > a) sN = sD;
    else { sN = -d; sD = a; }
  } else if (tN > tD) {
    tN = tD;
    if (-d + b < 0) sN = 0;
    else if (-d + b > a) sN = sD;
    else { sN = -d + b; sD = a; }
  }
  const sc = Math.abs(sN) < EPS ? 0 : sN / sD;
  const tc = Math.abs(tN) < EPS ? 0 : tN / tD;
  const dx = w[0] + sc * u[0] - tc * v[0];
  const dy = w[1] + sc * u[1] - tc * v[1];
  const dz = w[2] + sc * u[2] - tc * v[2];
  return Math.hypot(dx, dy, dz);
}

function transformPoint(m: RobotMat4, p: RobotVec3): RobotVec3 {
  return [
    m[0] * p[0] + m[1] * p[1] + m[2] * p[2] + m[3],
    m[4] * p[0] + m[5] * p[1] + m[6] * p[2] + m[7],
    m[8] * p[0] + m[9] * p[1] + m[10] * p[2] + m[11],
  ];
}

/**
 * Checks non-adjacent link capsule self-collision clearance and computes exact static gravity
 * joint torques across the kinematic tree.
 */
export function analyzeRobotSelfCollisionAndTorque(
  robot: UrdfRobotModel,
  jointPositions: Readonly<Record<string, number>> = {},
  options?: { readonly linkRadiusM?: number; readonly gravity?: RobotVec3; readonly payloadKg?: number },
): RobotDynamicsAudit {
  const fk = solveForwardKinematics(robot, jointPositions);
  const linkRadiusM = options?.linkRadiusM ?? 0.035;
  const g = options?.gravity ?? [0, 0, -9.81];
  const payloadKg = options?.payloadKg ?? 0;

  // Build capsule segments for each link from <collision> geometry when present, or kinematic child spans
  const childrenByParent = new Map<string, UrdfJointSpec[]>();
  const parentByChild = new Map<string, UrdfJointSpec>();
  const adjacent = new Set<string>();

  for (const j of robot.joints) {
    if (!childrenByParent.has(j.parent)) childrenByParent.set(j.parent, []);
    childrenByParent.get(j.parent)!.push(j);
    parentByChild.set(j.child, j);
    adjacent.add(`${j.parent}|${j.child}`);
    adjacent.add(`${j.child}|${j.parent}`);
  }
  // Exclude N-hop pairs connected through consecutive zero-length wrist/gimbal links
  // sharing an identical world origin (handles 2-DOF, 3-DOF, and N-DOF spherical wrists
  // without exempting sibling branches).
  for (const link of robot.links) {
    const startPose = fk.linkPoses[link.name];
    if (!startPose) continue;
    let cur = link.name;
    let curPose = startPose;
    let walkedZeroLength = false;
    const seen = new Set<string>([cur]);
    while (true) {
      const pj = parentByChild.get(cur);
      if (!pj || seen.has(pj.parent)) break;
      const pPose = fk.linkPoses[pj.parent];
      if (!pPose) break;
      const d = Math.hypot(
        curPose.position[0] - pPose.position[0],
        curPose.position[1] - pPose.position[1],
        curPose.position[2] - pPose.position[2],
      );
      if (d < 1e-6) {
        walkedZeroLength = true;
        adjacent.add(`${link.name}|${pj.parent}`);
        adjacent.add(`${pj.parent}|${link.name}`);
        seen.add(pj.parent);
        cur = pj.parent;
        curPose = pPose;
      } else {
        if (walkedZeroLength) {
          adjacent.add(`${link.name}|${pj.parent}`);
          adjacent.add(`${pj.parent}|${link.name}`);
        }
        break;
      }
    }
  }

  const segments: { name: string; p0: RobotVec3; p1: RobotVec3; radius: number }[] = [];
  for (const link of robot.links) {
    const pose = fk.linkPoses[link.name];
    if (!pose) continue;
    const col = link.collision;
    if (col && col.geometry.kind !== 'mesh') {
      const colT = col.origin ? mulMat4(pose.transform, originToMat4(col.origin)) : pose.transform;
      if (col.geometry.kind === 'box') {
        const [sx, sy, sz] = col.geometry.size;
        let majorIdx = 0;
        let majorLen = sx;
        let t1 = sy;
        let t2 = sz;
        if (sy >= sx && sy >= sz) {
          majorIdx = 1;
          majorLen = sy;
          t1 = sx;
          t2 = sz;
        } else if (sz >= sx && sz >= sy) {
          majorIdx = 2;
          majorLen = sz;
          t1 = sx;
          t2 = sy;
        }
        const radius = 0.5 * Math.hypot(t1, t2);
        const halfSpan = Math.max(0, 0.5 * majorLen - radius);
        const aLocal: [number, number, number] = [0, 0, 0];
        const bLocal: [number, number, number] = [0, 0, 0];
        aLocal[majorIdx] = -halfSpan;
        bLocal[majorIdx] = halfSpan;
        segments.push({
          name: link.name,
          p0: transformPoint(colT, aLocal),
          p1: transformPoint(colT, bLocal),
          radius,
        });
        continue;
      }
      if (col.geometry.kind === 'cylinder') {
        const radius = col.geometry.radius;
        const halfSpan = Math.max(0, 0.5 * col.geometry.length - radius);
        segments.push({
          name: link.name,
          p0: transformPoint(colT, [0, 0, -halfSpan]),
          p1: transformPoint(colT, [0, 0, halfSpan]),
          radius,
        });
        continue;
      }
      if (col.geometry.kind === 'sphere') {
        const center = transformPoint(colT, [0, 0, 0]);
        segments.push({
          name: link.name,
          p0: center,
          p1: center,
          radius: col.geometry.radius,
        });
        continue;
      }
    }

    const kids = childrenByParent.get(link.name) ?? [];
    const p0 = pose.position;
    if (kids.length > 0) {
      for (const kid of kids) {
        const p1 = fk.linkPoses[kid.child]?.position ?? p0;
        segments.push({ name: link.name, p0, p1, radius: linkRadiusM });
      }
    } else {
      const p1 = transformPoint(pose.transform, [0.06, 0, 0]);
      segments.push({ name: link.name, p0, p1, radius: linkRadiusM });
    }
  }

  let minClearanceM = Infinity;
  let closestPair: readonly [string, string] | null = null;
  for (let i = 0; i < segments.length; i++) {
    for (let j = i + 1; j < segments.length; j++) {
      const a = segments[i], b = segments[j];
      if (a.name === b.name || adjacent.has(`${a.name}|${b.name}`)) continue;
      const d = segmentToSegmentDist(a.p0, a.p1, b.p0, b.p1) - (a.radius + b.radius);
      if (d < minClearanceM) {
        minClearanceM = d;
        closestPair = [a.name, b.name];
      }
    }
  }
  if (!Number.isFinite(minClearanceM)) minClearanceM = 1.0;

  // Collect descendant links for each joint to compute exact static gravity torques
  const descendantsOf = (linkName: string): string[] => {
    const out: string[] = [linkName];
    const visited = new Set<string>([linkName]);
    const q: string[] = [linkName];
    while (q.length > 0) {
      const cur = q.shift()!;
      for (const cj of childrenByParent.get(cur) ?? []) {
        if (visited.has(cj.child)) {
          throw new RangeError(`Kinematic cycle detected in URDF joint graph at link "${cj.child}" via joint "${cj.name}"`);
        }
        visited.add(cj.child);
        out.push(cj.child);
        q.push(cj.child);
      }
    }
    return out;
  };

  const linkByName = new Map(robot.links.map(l => [l.name, l]));
  const leafLink = robot.links[robot.links.length - 1]?.name ?? '';
  const jointTorques: JointTorqueEstimate[] = [];
  let maxUtil = 0;

  for (const j of robot.joints) {
    if (j.type === 'fixed') continue;
    const parentT = fk.linkPoses[j.parent]?.transform;
    if (!parentT) continue;
    const jf = mulMat4(parentT, originToMat4(j.origin));
    const jPos: RobotVec3 = [jf[3], jf[7], jf[11]];
    const axLocal = normalize3(j.axis ?? [0, 0, 1]);
    const axWorld: RobotVec3 = [
      jf[0] * axLocal[0] + jf[1] * axLocal[1] + jf[2] * axLocal[2],
      jf[4] * axLocal[0] + jf[5] * axLocal[1] + jf[6] * axLocal[2],
      jf[8] * axLocal[0] + jf[9] * axLocal[1] + jf[10] * axLocal[2],
    ];

    let tau = 0;
    for (const dName of descendantsOf(j.child)) {
      const link = linkByName.get(dName);
      const pose = fk.linkPoses[dName];
      if (!link || !pose) continue;
      const mKg = (link.inertial?.massKg ?? 0) + (dName === leafLink ? payloadKg : 0);
      if (mKg <= 0) continue;
      const comWorld = transformPoint(pose.transform, link.inertial?.origin?.xyz ?? [0, 0, 0]);
      // Gravity force Fg = m * g; holding torque opposes gravity: -r x Fg = Fg x r (or r x (-Fg))
      const negFg: RobotVec3 = [-mKg * g[0], -mKg * g[1], -mKg * g[2]];
      if (j.type === 'prismatic') {
        tau += axWorld[0] * negFg[0] + axWorld[1] * negFg[1] + axWorld[2] * negFg[2];
      } else {
        const r = [comWorld[0] - jPos[0], comWorld[1] - jPos[1], comWorld[2] - jPos[2]];
        const mom = cross3(r, negFg);
        tau += axWorld[0] * mom[0] + axWorld[1] * mom[1] + axWorld[2] * mom[2];
      }
    }

    const effortLimitNm = j.limit?.effort ?? 100;
    const util = effortLimitNm > 0 ? (Math.abs(tau) / effortLimitNm) * 100 : 0;
    if (util > maxUtil) maxUtil = util;
    jointTorques.push({
      jointName: j.name,
      gravityTorqueNm: +tau.toFixed(3),
      effortLimitNm,
      utilizationPct: +util.toFixed(2),
      withinLimit: Math.abs(tau) <= effortLimitNm,
    });
  }

  return {
    selfCollisionClear: minClearanceM >= 0,
    minClearanceM: +minClearanceM.toFixed(4),
    closestPair,
    jointTorques,
    maxTorqueUtilizationPct: +maxUtil.toFixed(2),
    withinEffortLimits: jointTorques.every(t => t.withinLimit),
  };
}

export interface WorkspaceManipulabilityPoint {
  readonly position: RobotVec3;
  readonly manipulability: number;
}

export interface WorkspaceManipulabilityReport extends RobotWorkspaceEnvelope {
  readonly points: readonly WorkspaceManipulabilityPoint[];
  readonly meanManipulability: number;
  readonly maxManipulability: number;
}

/**
 * Samples the 3D reachable workspace along with Yoshikawa manipulability indices for
 * workspace shell and manipulability heatmap visualization.
 */
export function sampleWorkspaceManipulability(
  robot: UrdfRobotModel,
  endEffectorLink: string,
  sampleCount = 240,
  seed = 0x1566cafe,
): WorkspaceManipulabilityReport {
  let state = seed >>> 0;
  const rand = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  let maxReach = 0;
  let sumM = 0;
  let maxM = 0;
  const points: WorkspaceManipulabilityPoint[] = [];
  const n = Math.max(1, Math.floor(sampleCount));

  for (let s = 0; s < n; s++) {
    const q: Record<string, number> = {};
    for (const j of robot.joints) {
      if (j.type === 'fixed') continue;
      if (j.limit) q[j.name] = j.limit.lower + rand() * (j.limit.upper - j.limit.lower);
      else q[j.name] = (rand() * 2 - 1) * Math.PI;
    }
    const fk = solveForwardKinematics(robot, q);
    const p = fk.linkPoses[endEffectorLink]?.position;
    if (!p) continue;
    const jac = computeGeometricJacobian(robot, endEffectorLink, q);
    const w = jac.positionManipulability;
    points.push({ position: p, manipulability: w });
    sumM += w;
    if (w > maxM) maxM = w;
    if (p[0] < minX) minX = p[0]; if (p[0] > maxX) maxX = p[0];
    if (p[1] < minY) minY = p[1]; if (p[1] > maxY) maxY = p[1];
    if (p[2] < minZ) minZ = p[2]; if (p[2] > maxZ) maxZ = p[2];
    const r = Math.hypot(p[0], p[1], p[2]);
    if (r > maxReach) maxReach = r;
  }

  return {
    sampleCount: points.length,
    minBounds: [minX, minY, minZ],
    maxBounds: [maxX, maxY, maxZ],
    maxReachRadius: maxReach,
    points,
    meanManipulability: points.length > 0 ? +(sumM / points.length).toFixed(4) : 0,
    maxManipulability: +maxM.toFixed(4),
  };
}

/**
 * Renders an X-Z cross-section Workspace & Yoshikawa Manipulability Heatmap SVG overlaid
 * with the live 6-DOF robot arm posture and target TCP crosshair.
 */
export function renderWorkspaceManipulabilitySvg(
  robot: UrdfRobotModel,
  endEffectorLink: string,
  jointPositions: Readonly<Record<string, number>>,
  workspace: WorkspaceManipulabilityReport,
  targetPos?: RobotVec3,
): string {
  const W = 460, H = 220;
  const padX = 36, padY = 28;
  const spanR = Math.max(0.5, workspace.maxReachRadius * 1.1);
  const mapX = (r: number) => padX + ((r + spanR) / (2 * spanR)) * (W - 2 * padX);
  const mapZ = (z: number) => H - padY - ((z + 0.15) / (spanR + 0.35)) * (H - 2 * padY);

  const dots: string[] = [];
  const maxW = Math.max(1e-6, workspace.maxManipulability);
  for (const pt of workspace.points) {
    const radial = Math.hypot(pt.position[0], pt.position[1]) * (pt.position[0] >= 0 ? 1 : -1);
    const x = mapX(radial);
    const y = mapZ(pt.position[2]);
    const t = Math.min(1, pt.manipulability / maxW);
    const fill = t > 0.65 ? '#22c55e' : t > 0.35 ? '#facc15' : '#ef4444';
    dots.push(`<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="2.2" fill="${fill}" opacity="0.55"/>`);
  }

  // Stick figure of current robot arm
  const fk = solveForwardKinematics(robot, jointPositions);
  const chain = extractActiveChain(robot, endEffectorLink);
  const armPts: [number, number][] = [];
  const rootPos = fk.linkPoses[fk.rootLink]?.position ?? [0, 0, 0];
  armPts.push([mapX(0), mapZ(rootPos[2])]);
  for (const j of chain) {
    const p = fk.linkPoses[j.child]?.position;
    if (!p) continue;
    const sign = p[0] >= 0 ? 1 : -1;
    armPts.push([mapX(Math.hypot(p[0], p[1]) * sign), mapZ(p[2])]);
  }
  const poly = armPts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  const jointsMarkup = armPts
    .map(([x, y], i) => `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${i === armPts.length - 1 ? 4.5 : 3}" fill="${i === armPts.length - 1 ? '#38bdf8' : '#f8fafc'}" stroke="#0f172a" stroke-width="1"/>`)
    .join('');

  let targetMarkup = '';
  if (targetPos) {
    const sign = targetPos[0] >= 0 ? 1 : -1;
    const tx = mapX(Math.hypot(targetPos[0], targetPos[1]) * sign);
    const ty = mapZ(targetPos[2]);
    targetMarkup = `<circle cx="${tx.toFixed(1)}" cy="${ty.toFixed(1)}" r="6" fill="none" stroke="#f59e0b" stroke-width="1.5"/>`
      + `<line x1="${(tx - 8).toFixed(1)}" y1="${ty.toFixed(1)}" x2="${(tx + 8).toFixed(1)}" y2="${ty.toFixed(1)}" stroke="#f59e0b" stroke-width="1"/>`
      + `<line x1="${tx.toFixed(1)}" y1="${(ty - 8).toFixed(1)}" x2="${tx.toFixed(1)}" y2="${(ty + 8).toFixed(1)}" stroke="#f59e0b" stroke-width="1"/>`;
  }

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}">`,
    `<rect width="100%" height="100%" fill="#0f172a"/>`,
    `<text x="12" y="18" fill="#f8fafc" font-family="monospace" font-size="10.5" font-weight="bold">WORKSPACE &amp; MANIPULABILITY · REACH ${workspace.maxReachRadius.toFixed(2)} m · MAX w=${workspace.maxManipulability.toFixed(3)}</text>`,
    `<line x1="${padX}" y1="${mapZ(0).toFixed(1)}" x2="${W - padX}" y2="${mapZ(0).toFixed(1)}" stroke="#334155" stroke-dasharray="4,3"/>`,
    ...dots,
    `<polyline points="${poly}" fill="none" stroke="#e2e8f0" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>`,
    jointsMarkup,
    targetMarkup,
    `<text x="12" y="${H - 8}" fill="#94a3b8" font-family="monospace" font-size="8.5">Green: High w · Yellow: Mid · Red: Near-Singularity · Crosshair: IK Target</text>`,
    `</svg>`,
  ].join('');
}
