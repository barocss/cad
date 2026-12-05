// #1566: Robotics URDF Parser/Exporter, Forward Kinematics, Geometric Jacobian &
// Damped Least-Squares (Levenberg-Marquardt) 6-DOF Inverse Kinematics Solver.

export type RobotVec3 = readonly [number, number, number];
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

function normalize3(v: RobotVec3): [number, number, number] {
  const l = Math.hypot(v[0], v[1], v[2]);
  return l > 1e-12 ? [v[0] / l, v[1] / l, v[2] / l] : [0, 0, 1];
}

function cross3(a: readonly number[], b: readonly number[]): [number, number, number] {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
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
  const rootLink = findRootLink(robot);
  const clamped: Record<string, number> = {};
  const byParent = new Map<string, UrdfJointSpec[]>();
  for (const j of robot.joints) {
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
  while (queue.length > 0) {
    const parentName = queue.shift()!;
    const parentT = poses[parentName].transform;
    for (const j of byParent.get(parentName) ?? []) {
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
    let visual: UrdfLinkSpec['visual'];
    const visMatch = body.match(/<visual\b[^>]*>([\s\S]*?)<\/visual>/);
    if (visMatch) {
      const vb = visMatch[1];
      const orgTag = vb.match(/<origin\b[^>]*>/)?.[0];
      const boxTag = vb.match(/<box\b[^>]*>/)?.[0];
      const cylTag = vb.match(/<cylinder\b[^>]*>/)?.[0];
      const sphTag = vb.match(/<sphere\b[^>]*>/)?.[0];
      const meshTag = vb.match(/<mesh\b[^>]*>/)?.[0];
      let geometry: UrdfGeometrySpec | undefined;
      if (boxTag) geometry = { kind: 'box', size: parseVec3Attr(parseAttr(boxTag, 'size'), [1, 1, 1]) };
      else if (cylTag) geometry = { kind: 'cylinder', radius: Number(parseAttr(cylTag, 'radius') ?? '0.1'), length: Number(parseAttr(cylTag, 'length') ?? '1') };
      else if (sphTag) geometry = { kind: 'sphere', radius: Number(parseAttr(sphTag, 'radius') ?? '0.1') };
      else if (meshTag) geometry = { kind: 'mesh', filename: parseAttr(meshTag, 'filename') ?? '' };
      if (geometry) {
        visual = {
          ...(orgTag ? { origin: { xyz: parseVec3Attr(parseAttr(orgTag, 'xyz')), rpy: parseVec3Attr(parseAttr(orgTag, 'rpy')) } } : {}),
          geometry,
        };
      }
    }
    links.push({ name: lname, ...(inertial ? { inertial } : {}), ...(visual ? { visual } : {}) });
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
