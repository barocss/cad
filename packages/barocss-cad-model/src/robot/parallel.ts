// Spatial closed-loop parallel mechanism kinematics (#4912):
// Declarative 6-DOF Stewart/Gough platform, 3-DOF Delta robot, and 2-DOF 5-bar parallel kinematics.
// Provides fail-closed validation, exact IK, branch-preserving FK (analytical + SE(3) Levenberg-Marquardt),
// and exact analytical Jacobian singularity & manipulability metrics (one-sided Jacobi SVD).
import type {
  ParallelBranchMode,
  ParallelLegSpec,
  ParallelMechanismKind,
  ParallelMechanismSpec,
  ParallelPose,
} from '../doc/domainTypes';
import type { Vec3 } from '../doc/refTypes';
import { refusal } from '../engine/refusal';
import type { RobotMat3 } from './mat3-internal';

export type {
  ParallelBranchMode,
  ParallelLegSpec,
  ParallelMechanismKind,
  ParallelMechanismSpec,
  ParallelPose,
};

export interface ParallelLimitViolation {
  legId: string;
  kind: 'actuator-min' | 'actuator-max' | 'base-joint-tilt' | 'platform-joint-tilt';
  value: number;
  limit: number;
  unit: 'mm' | 'rad';
}

export interface ParallelSolvedLeg {
  id: string;
  actuatorKind: 'prismatic' | 'revolute';
  /** Actuated value: leg length in mm for prismatic, angle in rad for revolute. */
  value: number;
  /** Base anchor in base frame (mm). */
  baseAnchor: Vec3;
  /** Intermediate elbow point in base frame (mm) for revolute-actuated legs (Delta / 5-bar). */
  elbowPoint?: Vec3;
  /** Platform attachment point in base frame (mm). */
  platformPoint: Vec3;
  /** Prismatic leg length or forearm length in mm. */
  lengthMm: number;
  /** Base passive joint tilt angle from nominal axis (rad), when axis/limit applies. */
  baseJointTiltRad?: number;
  /** Platform passive joint tilt angle from nominal axis (rad), when axis/limit applies. */
  platformJointTiltRad?: number;
}

export type ParallelSingularityType = 'none' | 'type1-serial' | 'type2-parallel' | 'combined';

export interface ParallelSingularityMetrics {
  /** Dimension of task/actuator space (6 for Stewart, 3 for Delta, 2 for 5-bar). */
  dof: number;
  /** Characteristic length used to normalize rotational Jacobian columns (mm). */
  characteristicLengthMm: number;
  /** Singular values of the direct/parallel Jacobian J_x (descending). */
  singularValues: number[];
  /** Overall worst condition number max(cond(J_x), cond(J_q)). */
  conditionNumber: number;
  /** Type-1 (serial / inverse-kinematics) Jacobian condition number. */
  type1ConditionNumber: number;
  /** Type-2 (parallel / direct-kinematics) Jacobian condition number. */
  type2ConditionNumber: number;
  /** Inverse condition number in [0, 1] (0 at singularity, 1 at isotropic pose). */
  inverseConditionNumber: number;
  /** Smallest normalized singular value across J_x and J_q. */
  minSingularValue: number;
  /** Smooth bounded manipulability index (>= 0; approaches 0 at Type-1 or Type-2 singularities). */
  manipulability: number;
  /** Normalized singularity proximity in [0, 1] (0 isotropic, 1 singular). */
  singularityProximity: number;
  /** Classification of active singularity proximity. */
  singularityType: ParallelSingularityType;
  /** Whether the pose is within the near-singularity threshold. */
  nearSingularity: boolean;
}

export interface ParallelIkOptions {
  /** Refuse with PARALLEL_LIMIT_EXCEEDED when actuator or passive joint limits are exceeded (default true). */
  enforceLimits?: boolean;
  /** Refuse with PARALLEL_BRANCH_FLIP when pose violates declared assembly branch (default true). */
  enforceBranch?: boolean;
  /** Condition number threshold for nearSingularity reporting (default 100). */
  singularityConditionThreshold?: number;
}

export interface ParallelIkResult {
  pose: { position: Vec3; rotation: Vec3 };
  rotationMatrix: RobotMat3;
  /** Ordered actuator values matching spec.legs order (mm for prismatic, rad for revolute). */
  actuators: number[];
  /** Actuator values keyed by leg id. */
  legValues: Record<string, number>;
  legs: ParallelSolvedLeg[];
  limitViolations: ParallelLimitViolation[];
  branch: ParallelBranchMode;
  elbowBranch?: 'elbow-out' | 'elbow-in' | 'elbow-up' | 'elbow-down';
  singularity: ParallelSingularityMetrics;
}

export interface ParallelFkOptions {
  /** Optional initial guess for iterative FK (Stewart) or branch-consistency guard (all kinds). */
  seedPose?: ParallelPose;
  /** Refuse with PARALLEL_LIMIT_EXCEEDED when actuator or passive joint limits are exceeded (default true). */
  enforceLimits?: boolean;
  /** Refuse with PARALLEL_BRANCH_FLIP when solution/seed switches assembly branch (default true). */
  enforceBranch?: boolean;
  /** Maximum LM/Newton iterations for Stewart FK (default 80). */
  maxIterations?: number;
  /** Residual convergence tolerance in mm for Stewart FK (default 1e-9). */
  toleranceMm?: number;
  /** Condition number threshold for nearSingularity reporting (default 100). */
  singularityConditionThreshold?: number;
}

export interface ParallelFkResult extends ParallelIkResult {
  /** Maximum closed-loop length constraint residual in mm. */
  residualMm: number;
  /** Solver iteration count (0 for closed-form analytical Delta / 5-bar FK). */
  iterations: number;
}

export type ParallelActuatorInput = readonly number[] | Readonly<Record<string, number>>;

// ── Vector & SE(3) Math Helpers ──

const EPS = 1e-12;
const DEFAULT_SINGULARITY_COND = 100;
const MIN_SINGULAR_EPS = 1e-12;
const FORBIDDEN_RECORD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const isFiniteNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isFiniteVec3 = (v: unknown): v is Vec3 =>
  Array.isArray(v) && v.length === 3 && isFiniteNum(v[0]) && isFiniteNum(v[1]) && isFiniteNum(v[2]);

function sub3(a: readonly number[], b: readonly number[]): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}
function add3(a: readonly number[], b: readonly number[]): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}
function scale3(a: readonly number[], s: number): Vec3 {
  return [a[0] * s, a[1] * s, a[2] * s];
}
function dot3(a: readonly number[], b: readonly number[]): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}
function cross3(a: readonly number[], b: readonly number[]): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}
function norm3(a: readonly number[]): number {
  return Math.hypot(a[0], a[1], a[2]);
}
function unitOrThrow(v: readonly number[], label: string): Vec3 {
  const n = norm3(v);
  if (!(n > EPS)) throw refusal('PARALLEL_INVALID_SPEC', `${label} must be a non-zero finite vector`);
  return [v[0] / n, v[1] / n, v[2] / n];
}
function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}
function wrapAngleRad(a: number): number {
  let r = (a + Math.PI) % (2 * Math.PI);
  if (r < 0) r += 2 * Math.PI;
  return r - Math.PI;
}
function angleDiffRad(a: number, b: number): number {
  return Math.abs(wrapAngleRad(a - b));
}

/** Intrinsic ZYX Euler angles [rx, ry, rz] (rad) -> 3x3 row-major rotation matrix R = Rz(rz) * Ry(ry) * Rx(rx). */
export function parallelRotationMatrix(rot: readonly [number, number, number] = [0, 0, 0]): RobotMat3 {
  const [rx, ry, rz] = rot;
  const cx = Math.cos(rx), sx = Math.sin(rx);
  const cy = Math.cos(ry), sy = Math.sin(ry);
  const cz = Math.cos(rz), sz = Math.sin(rz);
  return [
    cz * cy, cz * sy * sx - sz * cx, cz * sy * cx + sz * sx,
    sz * cy, sz * sy * sx + cz * cx, sz * sy * cx - cz * sx,
    -sy, cy * sx, cy * cx,
  ];
}

/** 3x3 row-major rotation matrix -> intrinsic ZYX Euler angles [rx, ry, rz] (rad). */
export function parallelRotationFromMatrix(R: readonly number[]): Vec3 {
  const sy = clamp(-R[6], -1, 1);
  const ry = Math.asin(sy);
  if (Math.abs(Math.abs(sy) - 1) < 1e-12) {
    // Gimbal lock: choose rx = 0 and extract rz from upper-right block.
    const rz = Math.atan2(-R[1], R[4]);
    return [0, ry, rz];
  }
  const rx = Math.atan2(R[7], R[8]);
  const rz = Math.atan2(R[3], R[0]);
  return [rx, ry, rz];
}

/** Geodesic angular distance between two 3x3 rotation matrices (rad). */
export function parallelRotationErrorRad(Ra: readonly number[], Rb: readonly number[]): number {
  const tr =
    Ra[0] * Rb[0] + Ra[3] * Rb[3] + Ra[6] * Rb[6] +
    Ra[1] * Rb[1] + Ra[4] * Rb[4] + Ra[7] * Rb[7] +
    Ra[2] * Rb[2] + Ra[5] * Rb[5] + Ra[8] * Rb[8];
  return Math.acos(clamp((tr - 1) * 0.5, -1, 1));
}

function mulMat3Local(a: readonly number[], b: readonly number[]): RobotMat3 {
  return [
    a[0] * b[0] + a[1] * b[3] + a[2] * b[6], a[0] * b[1] + a[1] * b[4] + a[2] * b[7], a[0] * b[2] + a[1] * b[5] + a[2] * b[8],
    a[3] * b[0] + a[4] * b[3] + a[5] * b[6], a[3] * b[1] + a[4] * b[4] + a[5] * b[7], a[3] * b[2] + a[4] * b[5] + a[5] * b[8],
    a[6] * b[0] + a[7] * b[3] + a[8] * b[6], a[6] * b[1] + a[7] * b[4] + a[8] * b[7], a[6] * b[2] + a[7] * b[5] + a[8] * b[8],
  ];
}

function applyMat3Local(m: readonly number[], v: readonly number[]): Vec3 {
  return [
    m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
    m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
    m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
  ];
}

/** SO(3) exponential map exp([w]_x) using Rodrigues formula with small-angle Taylor series. */
function expSO3(w: readonly [number, number, number]): RobotMat3 {
  const [wx, wy, wz] = w;
  const theta = Math.hypot(wx, wy, wz);
  let A: number;
  let B: number;
  if (theta < 1e-6) {
    const t2 = theta * theta;
    A = 1 - t2 / 6 + (t2 * t2) / 120;
    B = 0.5 - t2 / 24 + (t2 * t2) / 720;
  } else {
    A = Math.sin(theta) / theta;
    B = (1 - Math.cos(theta)) / (theta * theta);
  }
  const xx = wx * wx, yy = wy * wy, zz = wz * wz;
  const xy = wx * wy, xz = wx * wz, yz = wy * wz;
  return [
    1 - B * (yy + zz), B * xy - A * wz, B * xz + A * wy,
    B * xy + A * wz, 1 - B * (xx + zz), B * yz - A * wx,
    B * xz - A * wy, B * yz + A * wx, 1 - B * (xx + yy),
  ];
}

/** Orthonormal basis (u, v, n) for a plane with unit normal n. */
function basisFromNormal(n: Vec3): { u: Vec3; v: Vec3; n: Vec3 } {
  // Choose deterministic reference vector not parallel to n (prefers +X for Z-normal).
  const ref: Vec3 = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const d = dot3(ref, n);
  const u = unitOrThrow(sub3(ref, scale3(n, d)), 'plane tangent u');
  const v = cross3(n, u);
  return { u, v, n };
}

/** Solve n x n linear system A x = b via Gaussian elimination with partial pivoting; returns null if singular. */
function solveLinearSystem(A: readonly number[], b: readonly number[], n: number): number[] | null {
  const M = new Float64Array(A);
  const rhs = new Float64Array(b);
  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    let pivotVal = Math.abs(M[col * n + col]);
    for (let r = col + 1; r < n; r++) {
      const v = Math.abs(M[r * n + col]);
      if (v > pivotVal) { pivotVal = v; pivotRow = r; }
    }
    if (!(pivotVal > 1e-15)) return null;
    if (pivotRow !== col) {
      for (let c = col; c < n; c++) {
        const tmp = M[col * n + c];
        M[col * n + c] = M[pivotRow * n + c];
        M[pivotRow * n + c] = tmp;
      }
      const tr = rhs[col]; rhs[col] = rhs[pivotRow]; rhs[pivotRow] = tr;
    }
    const diag = M[col * n + col];
    for (let r = col + 1; r < n; r++) {
      const factor = M[r * n + col] / diag;
      if (factor === 0) continue;
      M[r * n + col] = 0;
      for (let c = col + 1; c < n; c++) M[r * n + c] -= factor * M[col * n + c];
      rhs[r] -= factor * rhs[col];
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let sum = rhs[r];
    for (let c = r + 1; c < n; c++) sum -= M[r * n + c] * x[c];
    x[r] = sum / M[r * n + r];
  }
  return x;
}

/**
 * One-sided Jacobi SVD on an n x n row-major matrix J.
 * Orthogonalizes columns directly without forming J^T J, preserving machine precision for tiny singular values.
 * Returns singular values sorted descending.
 */
function singularValuesNxN(J: readonly number[], n: number): number[] {
  const A = new Float64Array(J);
  const maxSweeps = 60;
  for (let sweep = 0; sweep < maxSweeps; sweep++) {
    let converged = true;
    for (let p = 0; p < n - 1; p++) {
      for (let q = p + 1; q < n; q++) {
        let alpha = 0, beta = 0, gamma = 0;
        for (let i = 0; i < n; i++) {
          const ap = A[i * n + p];
          const aq = A[i * n + q];
          alpha += ap * ap;
          beta += aq * aq;
          gamma += ap * aq;
        }
        const scale = Math.sqrt(alpha * beta);
        if (!(scale > 0) || Math.abs(gamma) <= 1e-15 * scale) continue;
        converged = false;
        const zeta = (beta - alpha) / (2 * gamma);
        const sign = zeta >= 0 ? 1 : -1;
        const t = sign / (Math.abs(zeta) + Math.sqrt(1 + zeta * zeta));
        const c = 1 / Math.sqrt(1 + t * t);
        const s = c * t;
        for (let i = 0; i < n; i++) {
          const ap = A[i * n + p];
          const aq = A[i * n + q];
          A[i * n + p] = c * ap - s * aq;
          A[i * n + q] = s * ap + c * aq;
        }
      }
    }
    if (converged) break;
  }
  const sv: number[] = [];
  for (let col = 0; col < n; col++) {
    let sumSq = 0;
    for (let i = 0; i < n; i++) {
      const v = A[i * n + col];
      sumSq += v * v;
    }
    sv.push(Math.sqrt(sumSq));
  }
  sv.sort((a, b) => b - a);
  return sv;
}

// ── Normalized Internal Representation & Fail-Closed Validation ──

interface NormalizedLeg {
  spec: ParallelLegSpec;
  baseAnchor: Vec3;
  platformAnchor: Vec3;
  radialDir: Vec3;
  tangentDir: Vec3;
  baseJointAxis?: Vec3;
  platformJointAxis?: Vec3;
}

interface ValidatedParallelMechanism {
  spec: ParallelMechanismSpec;
  baseNormal: Vec3;
  planeU: Vec3;
  planeV: Vec3;
  baseCentroid: Vec3;
  characteristicLengthMm: number;
  legs: NormalizedLeg[];
  nominalPosition: Vec3;
  nominalRotation: Vec3;
  elbowBranch: 'elbow-out' | 'elbow-in' | 'elbow-up' | 'elbow-down';
}

function checkNonFinitePose(pose: ParallelPose, label: string): { position: Vec3; rotation: Vec3 } {
  if (!pose || typeof pose !== 'object') {
    throw refusal('PARALLEL_INVALID_SPEC', `${label} must be an object with position`);
  }
  if (!isFiniteVec3(pose.position)) {
    throw refusal('PARALLEL_NON_FINITE', `${label}.position must be a finite [x, y, z] vector`);
  }
  const rot = pose.rotation ?? [0, 0, 0];
  if (!isFiniteVec3(rot)) {
    throw refusal('PARALLEL_NON_FINITE', `${label}.rotation must be a finite [rx, ry, rz] vector`);
  }
  return {
    position: [pose.position[0], pose.position[1], pose.position[2]],
    rotation: [rot[0], rot[1], rot[2]],
  };
}

/** Validate a parallel mechanism specification fail-closed before running IK/FK/workspace/interference queries. */
export function validateParallelMechanism(spec: ParallelMechanismSpec): void {
  normalizeSpec(spec);
}

function normalizeSpec(spec: ParallelMechanismSpec): ValidatedParallelMechanism {
  if (!spec || typeof spec !== 'object') {
    throw refusal('PARALLEL_INVALID_SPEC', 'Parallel mechanism spec must be an object');
  }
  if (typeof spec.id !== 'string' || !spec.id.trim()) {
    throw refusal('PARALLEL_INVALID_SPEC', 'Parallel mechanism spec.id must be a non-empty string');
  }
  if (FORBIDDEN_RECORD_KEYS.has(spec.id) || FORBIDDEN_RECORD_KEYS.has(spec.id.trim())) {
    throw refusal('PARALLEL_INVALID_SPEC', `Parallel mechanism spec.id '${spec.id}' is a forbidden prototype key`);
  }
  if (spec.kind !== 'stewart-6dof' && spec.kind !== 'delta-3dof' && spec.kind !== 'five-bar-2dof') {
    throw refusal('PARALLEL_INVALID_SPEC', `Unsupported parallel mechanism kind: ${String((spec as { kind?: unknown }).kind)}`);
  }
  if (!Array.isArray(spec.legs)) {
    throw refusal('PARALLEL_INVALID_SPEC', 'Parallel mechanism spec.legs must be an array');
  }
  const expectedLegs = spec.kind === 'stewart-6dof' ? 6 : spec.kind === 'delta-3dof' ? 3 : 2;
  if (spec.legs.length !== expectedLegs) {
    throw refusal('PARALLEL_INVALID_SPEC', `${spec.kind} requires exactly ${expectedLegs} legs (got ${spec.legs.length})`);
  }

  const nominal = checkNonFinitePose(spec.nominalPose, 'spec.nominalPose');

  const baseNormalRaw = spec.baseNormal ?? [0, 0, 1];
  if (!isFiniteVec3(baseNormalRaw)) {
    throw refusal('PARALLEL_NON_FINITE', 'spec.baseNormal must be a finite [x, y, z] vector');
  }
  const baseNormal = unitOrThrow(baseNormalRaw, 'spec.baseNormal');
  const { u: planeU, v: planeV } = basisFromNormal(baseNormal);

  // Validate branch declarations per kind.
  if (spec.kind === 'stewart-6dof' || spec.kind === 'delta-3dof') {
    if (spec.branch !== 'platform-above' && spec.branch !== 'platform-below') {
      throw refusal('PARALLEL_INVALID_SPEC', `${spec.kind} branch must be 'platform-above' or 'platform-below' (got ${String(spec.branch)})`);
    }
  } else if (
    spec.branch !== 'elbow-out' && spec.branch !== 'elbow-in' &&
    spec.branch !== 'elbow-up' && spec.branch !== 'elbow-down' &&
    spec.branch !== 'platform-above' && spec.branch !== 'platform-below'
  ) {
    throw refusal('PARALLEL_INVALID_SPEC', `five-bar-2dof branch is invalid: ${String(spec.branch)}`);
  }

  const elbowBranch = spec.elbowBranch ?? (spec.kind === 'delta-3dof' ? 'elbow-out' : (
    spec.branch === 'elbow-in' || spec.branch === 'elbow-up' || spec.branch === 'elbow-down' ? spec.branch : 'elbow-out'
  ));
  if (elbowBranch !== 'elbow-out' && elbowBranch !== 'elbow-in' && elbowBranch !== 'elbow-up' && elbowBranch !== 'elbow-down') {
    throw refusal('PARALLEL_INVALID_SPEC', `Unsupported elbowBranch: ${String(elbowBranch)}`);
  }

  // Optional scalar geometry guards.
  for (const [name, val] of [
    ['platformRadiusMm', spec.platformRadiusMm],
    ['platformThicknessMm', spec.platformThicknessMm],
    ['baseRadiusMm', spec.baseRadiusMm],
    ['baseThicknessMm', spec.baseThicknessMm],
  ] as const) {
    if (val !== undefined && (!isFiniteNum(val) || val <= 0)) {
      throw refusal(isFiniteNum(val) ? 'PARALLEL_INVALID_SPEC' : 'PARALLEL_NON_FINITE', `spec.${name} must be a positive finite number`);
    }
  }
  if (spec.minClearanceMm !== undefined && (!isFiniteNum(spec.minClearanceMm) || spec.minClearanceMm < 0)) {
    throw refusal(isFiniteNum(spec.minClearanceMm) ? 'PARALLEL_INVALID_SPEC' : 'PARALLEL_NON_FINITE', 'spec.minClearanceMm must be a non-negative finite number');
  }

  // Validate per-leg declarations and unique IDs.
  const seenIds = new Set<string>();
  let cx = 0, cy = 0, cz = 0;
  for (let i = 0; i < spec.legs.length; i++) {
    const leg = spec.legs[i];
    if (!leg || typeof leg !== 'object') {
      throw refusal('PARALLEL_INVALID_SPEC', `spec.legs[${i}] must be an object`);
    }
    if (typeof leg.id !== 'string' || !leg.id.trim()) {
      throw refusal('PARALLEL_INVALID_SPEC', `spec.legs[${i}].id must be a non-empty string`);
    }
    if (FORBIDDEN_RECORD_KEYS.has(leg.id) || FORBIDDEN_RECORD_KEYS.has(leg.id.trim())) {
      throw refusal('PARALLEL_INVALID_SPEC', `spec.legs[${i}].id '${leg.id}' is a forbidden prototype key`);
    }
    if (seenIds.has(leg.id)) {
      throw refusal('PARALLEL_INVALID_SPEC', `Duplicate parallel leg id: ${leg.id}`);
    }
    seenIds.add(leg.id);
    if (!isFiniteVec3(leg.baseAnchor)) {
      throw refusal('PARALLEL_NON_FINITE', `leg ${leg.id}: baseAnchor must be a finite [x, y, z] vector`);
    }
    if (!isFiniteVec3(leg.platformAnchor)) {
      throw refusal('PARALLEL_NON_FINITE', `leg ${leg.id}: platformAnchor must be a finite [x, y, z] vector`);
    }
    if (!leg.limit || !isFiniteNum(leg.limit.min) || !isFiniteNum(leg.limit.max)) {
      throw refusal('PARALLEL_NON_FINITE', `leg ${leg.id}: limit.min and limit.max must be finite numbers`);
    }
    if (leg.limit.min > leg.limit.max) {
      throw refusal('PARALLEL_INVALID_SPEC', `leg ${leg.id}: limit.min (${leg.limit.min}) > limit.max (${leg.limit.max})`);
    }
    if (spec.kind === 'stewart-6dof') {
      if (leg.actuatorKind !== 'prismatic') {
        throw refusal('PARALLEL_INVALID_SPEC', `stewart-6dof leg ${leg.id} must have actuatorKind='prismatic'`);
      }
      if (!(leg.limit.min > 0)) {
        throw refusal('PARALLEL_INVALID_SPEC', `stewart-6dof leg ${leg.id}: prismatic limit.min must be > 0 (got ${leg.limit.min})`);
      }
    } else {
      if (leg.actuatorKind !== 'revolute') {
        throw refusal('PARALLEL_INVALID_SPEC', `${spec.kind} leg ${leg.id} must have actuatorKind='revolute'`);
      }
      if (!isFiniteNum(leg.upperArmLengthMm) || !(leg.upperArmLengthMm > 0)) {
        throw refusal(isFiniteNum(leg.upperArmLengthMm) ? 'PARALLEL_INVALID_SPEC' : 'PARALLEL_NON_FINITE', `leg ${leg.id}: upperArmLengthMm must be a positive finite number`);
      }
      if (!isFiniteNum(leg.forearmLengthMm) || !(leg.forearmLengthMm > 0)) {
        throw refusal(isFiniteNum(leg.forearmLengthMm) ? 'PARALLEL_INVALID_SPEC' : 'PARALLEL_NON_FINITE', `leg ${leg.id}: forearmLengthMm must be a positive finite number`);
      }
    }
    if (leg.radiusMm !== undefined && (!isFiniteNum(leg.radiusMm) || !(leg.radiusMm > 0))) {
      throw refusal(isFiniteNum(leg.radiusMm) ? 'PARALLEL_INVALID_SPEC' : 'PARALLEL_NON_FINITE', `leg ${leg.id}: radiusMm must be a positive finite number`);
    }
    if (leg.forearmRadiusMm !== undefined && (!isFiniteNum(leg.forearmRadiusMm) || !(leg.forearmRadiusMm > 0))) {
      throw refusal(isFiniteNum(leg.forearmRadiusMm) ? 'PARALLEL_INVALID_SPEC' : 'PARALLEL_NON_FINITE', `leg ${leg.id}: forearmRadiusMm must be a positive finite number`);
    }
    if (leg.baseJointMaxTiltRad !== undefined && (!isFiniteNum(leg.baseJointMaxTiltRad) || !(leg.baseJointMaxTiltRad > 0))) {
      throw refusal(isFiniteNum(leg.baseJointMaxTiltRad) ? 'PARALLEL_INVALID_SPEC' : 'PARALLEL_NON_FINITE', `leg ${leg.id}: baseJointMaxTiltRad must be a positive finite number`);
    }
    if (leg.platformJointMaxTiltRad !== undefined && (!isFiniteNum(leg.platformJointMaxTiltRad) || !(leg.platformJointMaxTiltRad > 0))) {
      throw refusal(isFiniteNum(leg.platformJointMaxTiltRad) ? 'PARALLEL_INVALID_SPEC' : 'PARALLEL_NON_FINITE', `leg ${leg.id}: platformJointMaxTiltRad must be a positive finite number`);
    }
    cx += leg.baseAnchor[0]; cy += leg.baseAnchor[1]; cz += leg.baseAnchor[2];
  }
  const baseCentroid: Vec3 = [cx / spec.legs.length, cy / spec.legs.length, cz / spec.legs.length];

  // Check non-degenerate anchor layouts.
  checkAnchorLayoutNonDegenerate(spec, baseNormal);

  // Build normalized legs (with radialDir / tangentDir for Delta & passive axes if provided).
  const legs: NormalizedLeg[] = spec.legs.map((leg) => {
    let radialDir: Vec3 = planeU;
    if (leg.radialDir !== undefined) {
      if (!isFiniteVec3(leg.radialDir)) {
        throw refusal('PARALLEL_NON_FINITE', `leg ${leg.id}: radialDir must be a finite [x, y, z] vector`);
      }
      const proj = sub3(leg.radialDir, scale3(baseNormal, dot3(leg.radialDir, baseNormal)));
      radialDir = unitOrThrow(proj, `leg ${leg.id} radialDir projected onto base plane`);
    } else if (spec.kind === 'delta-3dof') {
      const fromCenter = sub3(leg.baseAnchor, baseCentroid);
      const proj = sub3(fromCenter, scale3(baseNormal, dot3(fromCenter, baseNormal)));
      radialDir = unitOrThrow(proj, `leg ${leg.id} auto radialDir`);
    }
    const tangentDir = cross3(baseNormal, radialDir);
    const baseJointAxis = leg.baseJointAxis !== undefined
      ? (isFiniteVec3(leg.baseJointAxis) ? unitOrThrow(leg.baseJointAxis, `leg ${leg.id} baseJointAxis`) : (() => { throw refusal('PARALLEL_NON_FINITE', `leg ${leg.id}: baseJointAxis must be finite`); })())
      : undefined;
    const platformJointAxis = leg.platformJointAxis !== undefined
      ? (isFiniteVec3(leg.platformJointAxis) ? unitOrThrow(leg.platformJointAxis, `leg ${leg.id} platformJointAxis`) : (() => { throw refusal('PARALLEL_NON_FINITE', `leg ${leg.id}: platformJointAxis must be finite`); })())
      : undefined;
    return {
      spec: leg,
      baseAnchor: [leg.baseAnchor[0], leg.baseAnchor[1], leg.baseAnchor[2]],
      platformAnchor: [leg.platformAnchor[0], leg.platformAnchor[1], leg.platformAnchor[2]],
      radialDir,
      tangentDir,
      baseJointAxis,
      platformJointAxis,
    };
  });

  // Compute characteristic length for Jacobian scaling.
  let charLen = 1;
  if (spec.kind === 'stewart-6dof') {
    let sumR = 0;
    for (const l of legs) sumR += norm3(l.platformAnchor);
    charLen = Math.max(1e-3, sumR / legs.length);
  } else {
    let sumF = 0;
    for (const l of legs) sumF += l.spec.forearmLengthMm!;
    charLen = Math.max(1e-3, sumF / legs.length);
  }

  return {
    spec,
    baseNormal,
    planeU,
    planeV,
    baseCentroid,
    characteristicLengthMm: charLen,
    legs,
    nominalPosition: nominal.position,
    nominalRotation: nominal.rotation,
    elbowBranch,
  };
}

function checkAnchorLayoutNonDegenerate(spec: ParallelMechanismSpec, baseNormal: Vec3): void {
  const n = spec.legs.length;
  // Base anchors must not all coincide.
  let maxBaseDist = 0;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const d = norm3(sub3(spec.legs[i].baseAnchor, spec.legs[j].baseAnchor));
      if (d > maxBaseDist) maxBaseDist = d;
    }
  }
  if (!(maxBaseDist > 1e-4)) {
    throw refusal('PARALLEL_INVALID_SPEC', 'Degenerate base anchors: all base anchors coincide');
  }

  if (spec.kind === 'five-bar-2dof') {
    // Both base anchors must lie in the same plane normal to baseNormal.
    const dz = Math.abs(dot3(sub3(spec.legs[1].baseAnchor, spec.legs[0].baseAnchor), baseNormal));
    if (dz > 1e-5) {
      throw refusal('PARALLEL_INVALID_SPEC', `five-bar-2dof base anchors must lie in a common plane (out-of-plane offset ${dz.toFixed(6)} mm)`);
    }
    return;
  }

  // For Stewart and Delta, base anchors must span non-zero area (not all collinear).
  let maxArea2 = 0;
  const a0 = spec.legs[0].baseAnchor;
  for (let i = 1; i < n; i++) {
    const e1 = sub3(spec.legs[i].baseAnchor, a0);
    for (let j = i + 1; j < n; j++) {
      const e2 = sub3(spec.legs[j].baseAnchor, a0);
      const area2 = norm3(cross3(e1, e2));
      if (area2 > maxArea2) maxArea2 = area2;
    }
  }
  if (!(maxArea2 > 1e-4)) {
    throw refusal('PARALLEL_INVALID_SPEC', `Degenerate ${spec.kind} base anchors: anchors are collinear`);
  }

  if (spec.kind === 'stewart-6dof') {
    let maxPlatArea2 = 0;
    const b0 = spec.legs[0].platformAnchor;
    for (let i = 1; i < n; i++) {
      const e1 = sub3(spec.legs[i].platformAnchor, b0);
      for (let j = i + 1; j < n; j++) {
        const e2 = sub3(spec.legs[j].platformAnchor, b0);
        const area2 = norm3(cross3(e1, e2));
        if (area2 > maxPlatArea2) maxPlatArea2 = area2;
      }
    }
    if (!(maxPlatArea2 > 1e-4)) {
      throw refusal('PARALLEL_INVALID_SPEC', 'Degenerate stewart-6dof platform anchors: anchors are collinear');
    }
  }
}

// ── Singularity & Jacobian Analysis ──

function computeSingularityFromJacobians(
  dof: number,
  characteristicLengthMm: number,
  Jx: readonly number[],
  Jq: readonly number[] | null,
  condThreshold: number,
): ParallelSingularityMetrics {
  const svX = singularValuesNxN(Jx, dof);
  const sMaxX = svX[0] ?? 0;
  const sMinX = svX[svX.length - 1] ?? 0;
  const condX = sMinX > MIN_SINGULAR_EPS ? sMaxX / sMinX : Infinity;

  let sMinQ = 1;
  let sMaxQ = 1;
  let condQ = 1;
  let detQ = 1;
  if (Jq !== null) {
    const svQ = singularValuesNxN(Jq, dof);
    sMaxQ = svQ[0] ?? 0;
    sMinQ = svQ[svQ.length - 1] ?? 0;
    condQ = sMinQ > MIN_SINGULAR_EPS ? sMaxQ / sMinQ : Infinity;
    for (const s of svQ) detQ *= s;
  }

  let detX = 1;
  for (const s of svX) detX *= s;

  const conditionNumber = Math.max(condX, condQ);
  const minSingularValue = Math.min(sMinX, sMinQ);
  const invCondX = sMaxX > MIN_SINGULAR_EPS ? sMinX / sMaxX : 0;
  const invCondQ = sMaxQ > MIN_SINGULAR_EPS ? sMinQ / sMaxQ : 0;
  const inverseConditionNumber = clamp(Math.min(invCondX, invCondQ), 0, 1);
  const singularityProximity = clamp(1 - inverseConditionNumber, 0, 1);
  const manipulability = Number.isFinite(detX * detQ) ? Math.max(0, detX * detQ) : 0;

  const type1Near = !(condQ < condThreshold);
  const type2Near = !(condX < condThreshold);
  const singularityType: ParallelSingularityType =
    type1Near && type2Near ? 'combined' : type1Near ? 'type1-serial' : type2Near ? 'type2-parallel' : 'none';

  return {
    dof,
    characteristicLengthMm,
    singularValues: svX,
    conditionNumber,
    type1ConditionNumber: condQ,
    type2ConditionNumber: condX,
    inverseConditionNumber,
    minSingularValue,
    manipulability,
    singularityProximity,
    singularityType,
    nearSingularity: type1Near || type2Near,
  };
}

function stewartJacobianUnscaled(v: ValidatedParallelMechanism, p: Vec3, R: RobotMat3): { J: number[]; lengths: number[]; units: Vec3[] } {
  const J = new Array<number>(36).fill(0);
  const lengths = new Array<number>(6);
  const units: Vec3[] = [];
  for (let i = 0; i < 6; i++) {
    const leg = v.legs[i];
    const rb = applyMat3Local(R, leg.platformAnchor);
    const l = sub3(add3(p, rb), leg.baseAnchor);
    const L = norm3(l);
    if (!(L > EPS)) {
      throw refusal('PARALLEL_SINGULAR', `stewart-6dof leg ${leg.spec.id} collapsed to zero length`);
    }
    const u: Vec3 = [l[0] / L, l[1] / L, l[2] / L];
    const rXu = cross3(rb, u);
    const row = i * 6;
    J[row] = u[0]; J[row + 1] = u[1]; J[row + 2] = u[2];
    J[row + 3] = rXu[0]; J[row + 4] = rXu[1]; J[row + 5] = rXu[2];
    lengths[i] = L;
    units.push(u);
  }
  return { J, lengths, units };
}

function stewartSingularity(v: ValidatedParallelMechanism, p: Vec3, R: RobotMat3, condThreshold: number): ParallelSingularityMetrics {
  const { J } = stewartJacobianUnscaled(v, p, R);
  const invChar = 1 / v.characteristicLengthMm;
  const Jscaled = new Array<number>(36);
  for (let i = 0; i < 6; i++) {
    const row = i * 6;
    Jscaled[row] = J[row];
    Jscaled[row + 1] = J[row + 1];
    Jscaled[row + 2] = J[row + 2];
    Jscaled[row + 3] = J[row + 3] * invChar;
    Jscaled[row + 4] = J[row + 4] * invChar;
    Jscaled[row + 5] = J[row + 5] * invChar;
  }
  return computeSingularityFromJacobians(6, v.characteristicLengthMm, Jscaled, null, condThreshold);
}

function deltaSingularity(
  v: ValidatedParallelMechanism,
  p: Vec3,
  thetas: readonly number[],
  elbows: readonly Vec3[],
  condThreshold: number,
): ParallelSingularityMetrics {
  const Jx = new Array<number>(9).fill(0);
  const Jq = new Array<number>(9).fill(0);
  for (let i = 0; i < 3; i++) {
    const leg = v.legs[i];
    const w = add3(p, leg.platformAnchor);
    const s = sub3(w, elbows[i]);
    const Lf = leg.spec.forearmLengthMm!;
    const su: Vec3 = [s[0] / Lf, s[1] / Lf, s[2] / Lf];
    Jx[i * 3] = su[0]; Jx[i * 3 + 1] = su[1]; Jx[i * 3 + 2] = su[2];
    // de_i / dtheta_i / L_u = -sin(theta) * r_hat - cos(theta) * n
    const th = thetas[i];
    const deUnit = add3(scale3(leg.radialDir, -Math.sin(th)), scale3(v.baseNormal, -Math.cos(th)));
    Jq[i * 3 + i] = dot3(su, deUnit);
  }
  return computeSingularityFromJacobians(3, v.characteristicLengthMm, Jx, Jq, condThreshold);
}

function fiveBarSingularity(
  v: ValidatedParallelMechanism,
  p: Vec3,
  thetas: readonly number[],
  elbows: readonly Vec3[],
  condThreshold: number,
): ParallelSingularityMetrics {
  const Jx = new Array<number>(4).fill(0);
  const Jq = new Array<number>(4).fill(0);
  for (let i = 0; i < 2; i++) {
    const leg = v.legs[i];
    const w = add3(p, leg.platformAnchor);
    const s = sub3(w, elbows[i]);
    const L2 = leg.spec.forearmLengthMm!;
    const su: Vec3 = [s[0] / L2, s[1] / L2, s[2] / L2];
    Jx[i * 2] = dot3(su, v.planeU);
    Jx[i * 2 + 1] = dot3(su, v.planeV);
    const th = thetas[i];
    const deUnit = add3(scale3(v.planeU, -Math.sin(th)), scale3(v.planeV, Math.cos(th)));
    Jq[i * 2 + i] = dot3(su, deUnit);
  }
  return computeSingularityFromJacobians(2, v.characteristicLengthMm, Jx, Jq, condThreshold);
}

/** Compute exact analytical Jacobian condition number, manipulability, and singularity proximity at a pose. */
export function analyzeParallelSingularity(
  spec: ParallelMechanismSpec,
  poseOrSolved: ParallelPose | ParallelIkResult,
  options: { singularityConditionThreshold?: number } = {},
): ParallelSingularityMetrics {
  const condThreshold = options.singularityConditionThreshold ?? DEFAULT_SINGULARITY_COND;
  if (!isFiniteNum(condThreshold) || !(condThreshold > 1)) {
    throw refusal('PARALLEL_INVALID_SPEC', 'singularityConditionThreshold must be a finite number > 1');
  }
  if ('legs' in poseOrSolved && 'singularity' in poseOrSolved && 'rotationMatrix' in poseOrSolved) {
    const v = normalizeSpec(spec);
    if (v.spec.kind === 'stewart-6dof') {
      return stewartSingularity(v, poseOrSolved.pose.position, poseOrSolved.rotationMatrix, condThreshold);
    }
    const elbows = poseOrSolved.legs.map((l) => l.elbowPoint!);
    if (v.spec.kind === 'delta-3dof') {
      return deltaSingularity(v, poseOrSolved.pose.position, poseOrSolved.actuators, elbows, condThreshold);
    }
    return fiveBarSingularity(v, poseOrSolved.pose.position, poseOrSolved.actuators, elbows, condThreshold);
  }
  const ik = solveParallelIk(spec, poseOrSolved, {
    enforceLimits: false,
    enforceBranch: false,
    singularityConditionThreshold: condThreshold,
  });
  return ik.singularity;
}

// ── Limit & Branch Helpers ──

function checkPassiveJointTilts(
  v: ValidatedParallelMechanism,
  leg: NormalizedLeg,
  legDirBaseToPlat: Vec3,
  R: RobotMat3,
  violations: ParallelLimitViolation[],
): { baseTilt?: number; platformTilt?: number } {
  let baseTilt: number | undefined;
  let platformTilt: number | undefined;
  const baseAxis = leg.baseJointAxis ?? (v.spec.branch === 'platform-below' ? scale3(v.baseNormal, -1) : v.baseNormal);
  if (leg.spec.baseJointMaxTiltRad !== undefined) {
    baseTilt = Math.acos(clamp(dot3(legDirBaseToPlat, baseAxis), -1, 1));
    if (baseTilt > leg.spec.baseJointMaxTiltRad + 1e-9) {
      violations.push({
        legId: leg.spec.id,
        kind: 'base-joint-tilt',
        value: baseTilt,
        limit: leg.spec.baseJointMaxTiltRad,
        unit: 'rad',
      });
    }
  }
  if (leg.spec.platformJointMaxTiltRad !== undefined) {
    const platLocalAxis = leg.platformJointAxis ?? (v.spec.branch === 'platform-below' ? v.baseNormal : scale3(v.baseNormal, -1));
    const platAxisWorld = applyMat3Local(R, platLocalAxis);
    const dirPlatToBase = scale3(legDirBaseToPlat, -1);
    platformTilt = Math.acos(clamp(dot3(dirPlatToBase, platAxisWorld), -1, 1));
    if (platformTilt > leg.spec.platformJointMaxTiltRad + 1e-9) {
      violations.push({
        legId: leg.spec.id,
        kind: 'platform-joint-tilt',
        value: platformTilt,
        limit: leg.spec.platformJointMaxTiltRad,
        unit: 'rad',
      });
    }
  }
  return { baseTilt, platformTilt };
}

function checkActuatorLimit(
  leg: ParallelLegSpec,
  value: number,
  violations: ParallelLimitViolation[],
): void {
  const unit = leg.actuatorKind === 'prismatic' ? 'mm' : 'rad';
  if (value < leg.limit.min - 1e-9) {
    violations.push({ legId: leg.id, kind: 'actuator-min', value, limit: leg.limit.min, unit });
  } else if (value > leg.limit.max + 1e-9) {
    violations.push({ legId: leg.id, kind: 'actuator-max', value, limit: leg.limit.max, unit });
  }
}

function observeStewartBranch(v: ValidatedParallelMechanism, p: Vec3, R: RobotMat3): 'platform-above' | 'platform-below' | 'platform-inverted' {
  const platNormal = applyMat3Local(R, v.baseNormal);
  const orientDot = dot3(platNormal, v.baseNormal);
  if (orientDot <= 0) return 'platform-inverted';
  const height = dot3(sub3(p, v.baseCentroid), v.baseNormal);
  return height >= 0 ? 'platform-above' : 'platform-below';
}

function deltaElbowPoint(v: ValidatedParallelMechanism, leg: NormalizedLeg, theta: number): Vec3 {
  const Lu = leg.spec.upperArmLengthMm!;
  return add3(
    leg.baseAnchor,
    add3(scale3(leg.radialDir, Lu * Math.cos(theta)), scale3(v.baseNormal, -Lu * Math.sin(theta))),
  );
}

function deltaLegRoots(v: ValidatedParallelMechanism, leg: NormalizedLeg, p: Vec3): { elbowOut: number; elbowIn: number } {
  const Lu = leg.spec.upperArmLengthMm!;
  const Lf = leg.spec.forearmLengthMm!;
  const w = add3(p, leg.platformAnchor);
  const d = sub3(w, leg.baseAnchor);
  const u = dot3(d, leg.radialDir);
  const lat = dot3(d, leg.tangentDir);
  const zDown = -dot3(d, v.baseNormal);
  const rho = Math.hypot(u, zDown);
  if (!(rho > 1e-9)) {
    throw refusal('PARALLEL_UNREACHABLE', `delta-3dof leg ${leg.spec.id}: wrist lies on revolute hinge axis`);
  }
  const C = (u * u + lat * lat + zDown * zDown + Lu * Lu - Lf * Lf) / (2 * Lu);
  const ratio = C / rho;
  if (Math.abs(ratio) > 1 + 1e-9) {
    throw refusal('PARALLEL_UNREACHABLE', `delta-3dof leg ${leg.spec.id} cannot reach pose (|C/rho|=${Math.abs(ratio).toFixed(6)} > 1)`, {
      legId: leg.spec.id,
      ratio,
    });
  }
  const alpha = Math.atan2(zDown, u);
  const delta = Math.acos(clamp(ratio, -1, 1));
  const t1 = wrapAngleRad(alpha - delta);
  const t2 = wrapAngleRad(alpha + delta);
  const r1 = Math.cos(t1);
  const r2 = Math.cos(t2);
  if (Math.abs(r1 - r2) > 1e-12) {
    return r1 >= r2 ? { elbowOut: t1, elbowIn: t2 } : { elbowOut: t2, elbowIn: t1 };
  }
  // Tie-break when radial projections match: choose knee on the same side as declared platform branch.
  const zSign = v.spec.branch === 'platform-below' ? 1 : -1;
  return zSign * Math.sin(t1) >= zSign * Math.sin(t2) ? { elbowOut: t1, elbowIn: t2 } : { elbowOut: t2, elbowIn: t1 };
}

function fiveBarElbowPoint(v: ValidatedParallelMechanism, leg: NormalizedLeg, theta: number): Vec3 {
  const L1 = leg.spec.upperArmLengthMm!;
  return add3(
    leg.baseAnchor,
    add3(scale3(v.planeU, L1 * Math.cos(theta)), scale3(v.planeV, L1 * Math.sin(theta))),
  );
}

function fiveBarLegRoots(v: ValidatedParallelMechanism, leg: NormalizedLeg, p: Vec3): { plus: number; minus: number } {
  const L1 = leg.spec.upperArmLengthMm!;
  const L2 = leg.spec.forearmLengthMm!;
  const w = add3(p, leg.platformAnchor);
  const d = sub3(w, leg.baseAnchor);
  const dz = Math.abs(dot3(d, v.baseNormal));
  if (dz > 1e-5) {
    throw refusal('PARALLEL_UNREACHABLE', `five-bar-2dof target is out of mechanism plane by ${dz.toFixed(6)} mm`);
  }
  const du = dot3(d, v.planeU);
  const dv = dot3(d, v.planeV);
  const dist = Math.hypot(du, dv);
  if (!(dist > 1e-9) || dist > L1 + L2 + 1e-7 || dist < Math.abs(L1 - L2) - 1e-7) {
    throw refusal('PARALLEL_UNREACHABLE', `five-bar-2dof leg ${leg.spec.id} cannot reach distance ${dist.toFixed(4)} mm (range [${Math.abs(L1 - L2).toFixed(4)}, ${(L1 + L2).toFixed(4)}])`, {
      legId: leg.spec.id,
      distanceMm: dist,
    });
  }
  const phi = Math.atan2(dv, du);
  const cosPsi = clamp((L1 * L1 + dist * dist - L2 * L2) / (2 * L1 * dist), -1, 1);
  const psi = Math.acos(cosPsi);
  return { plus: wrapAngleRad(phi + psi), minus: wrapAngleRad(phi - psi) };
}

function pickFiveBarLegTheta(
  v: ValidatedParallelMechanism,
  legIndex: number,
  roots: { plus: number; minus: number },
  branch: 'elbow-out' | 'elbow-in' | 'elbow-up' | 'elbow-down',
): number {
  const leg = v.legs[legIndex];
  const ePlus = fiveBarElbowPoint(v, leg, roots.plus);
  const eMinus = fiveBarElbowPoint(v, leg, roots.minus);
  if (branch === 'elbow-up') {
    return dot3(ePlus, v.planeV) >= dot3(eMinus, v.planeV) ? roots.plus : roots.minus;
  }
  if (branch === 'elbow-down') {
    return dot3(ePlus, v.planeV) <= dot3(eMinus, v.planeV) ? roots.plus : roots.minus;
  }
  // elbow-out vs elbow-in: compare distance from midpoint of base anchors along baseline direction.
  const baseline = unitOrThrow(sub3(v.legs[1].baseAnchor, v.legs[0].baseAnchor), 'five-bar baseline');
  const outwardSign = legIndex === 0 ? -1 : 1;
  const scorePlus = dot3(sub3(ePlus, v.baseCentroid), baseline) * outwardSign;
  const scoreMinus = dot3(sub3(eMinus, v.baseCentroid), baseline) * outwardSign;
  return branch === 'elbow-out'
    ? (scorePlus >= scoreMinus ? roots.plus : roots.minus)
    : (scorePlus <= scoreMinus ? roots.plus : roots.minus);
}

function fiveBarExpectedSide(branch: ParallelBranchMode): 1 | -1 {
  return branch === 'elbow-down' || branch === 'platform-below' ? -1 : 1;
}

function normalizeActuatorInput(v: ValidatedParallelMechanism, input: ParallelActuatorInput): number[] {
  if (Array.isArray(input)) {
    if (input.length !== v.legs.length) {
      throw refusal('PARALLEL_INVALID_SPEC', `Expected ${v.legs.length} actuator values (got ${input.length})`);
    }
    const out: number[] = [];
    for (let i = 0; i < input.length; i++) {
      const val = input[i];
      if (!isFiniteNum(val)) {
        throw refusal('PARALLEL_NON_FINITE', `Actuator value for leg ${v.legs[i].spec.id} must be finite (got ${String(val)})`);
      }
      if (v.legs[i].spec.actuatorKind === 'prismatic' && !(val > 0)) {
        throw refusal('PARALLEL_INVALID_SPEC', `Prismatic actuator length for leg ${v.legs[i].spec.id} must be > 0 (got ${val})`);
      }
      out.push(val);
    }
    return out;
  }
  if (!input || typeof input !== 'object') {
    throw refusal('PARALLEL_INVALID_SPEC', 'Actuator input must be an array or a Record<legId, number>');
  }
  const rec = input as Readonly<Record<string, number>>;
  const known = new Set(v.legs.map((l) => l.spec.id));
  for (const key of Object.keys(rec)) {
    if (FORBIDDEN_RECORD_KEYS.has(key)) {
      throw refusal('PARALLEL_INVALID_SPEC', `Actuator key '${key}' is a forbidden prototype key`);
    }
    if (!known.has(key)) {
      throw refusal('PARALLEL_INVALID_SPEC', `Unknown parallel leg id '${key}'; expected ${[...known].join(', ')}`);
    }
  }
  const out: number[] = [];
  for (const leg of v.legs) {
    if (!Object.prototype.hasOwnProperty.call(rec, leg.spec.id)) {
      throw refusal('PARALLEL_INVALID_SPEC', `Missing actuator value for leg '${leg.spec.id}'`);
    }
    const val = rec[leg.spec.id];
    if (!isFiniteNum(val)) {
      throw refusal('PARALLEL_NON_FINITE', `Actuator value for leg ${leg.spec.id} must be finite (got ${String(val)})`);
    }
    if (leg.spec.actuatorKind === 'prismatic' && !(val > 0)) {
      throw refusal('PARALLEL_INVALID_SPEC', `Prismatic actuator length for leg ${leg.spec.id} must be > 0 (got ${val})`);
    }
    out.push(val);
  }
  return out;
}

// ── Inverse Kinematics (IK) ──

/**
 * Solve closed-form Inverse Kinematics (platform pose -> per-leg actuator values).
 * Enforces reachability, declared assembly branch, and actuator/passive joint limits fail-closed.
 */
export function solveParallelIk(
  spec: ParallelMechanismSpec,
  pose: ParallelPose,
  options: ParallelIkOptions = {},
): ParallelIkResult {
  const v = normalizeSpec(spec);
  const { position, rotation } = checkNonFinitePose(pose, 'pose');
  const enforceLimits = options.enforceLimits !== false;
  const enforceBranch = options.enforceBranch !== false;
  const condThreshold = options.singularityConditionThreshold ?? DEFAULT_SINGULARITY_COND;
  if (!isFiniteNum(condThreshold) || !(condThreshold > 1)) {
    throw refusal('PARALLEL_INVALID_SPEC', 'singularityConditionThreshold must be a finite number > 1');
  }

  if (v.spec.kind === 'stewart-6dof') {
    const R = parallelRotationMatrix(rotation);
    const observedBranch = observeStewartBranch(v, position, R);
    if (enforceBranch && observedBranch !== v.spec.branch) {
      throw refusal(
        'PARALLEL_BRANCH_FLIP',
        `stewart-6dof pose lies on '${observedBranch}' branch, violating declared '${v.spec.branch}' branch`,
        { expectedBranch: v.spec.branch, observedBranch, pose: { position, rotation } },
      );
    }

    const legs: ParallelSolvedLeg[] = [];
    const actuators: number[] = [];
    const legValues: Record<string, number> = {};
    const limitViolations: ParallelLimitViolation[] = [];

    for (const leg of v.legs) {
      const platWorld = add3(position, applyMat3Local(R, leg.platformAnchor));
      const vec = sub3(platWorld, leg.baseAnchor);
      const lengthMm = norm3(vec);
      if (!(lengthMm > EPS)) {
        throw refusal('PARALLEL_SINGULAR', `stewart-6dof leg ${leg.spec.id} collapsed to zero length`);
      }
      const dir: Vec3 = [vec[0] / lengthMm, vec[1] / lengthMm, vec[2] / lengthMm];
      checkActuatorLimit(leg.spec, lengthMm, limitViolations);
      const tilts = checkPassiveJointTilts(v, leg, dir, R, limitViolations);
      actuators.push(lengthMm);
      legValues[leg.spec.id] = lengthMm;
      legs.push({
        id: leg.spec.id,
        actuatorKind: 'prismatic',
        value: lengthMm,
        baseAnchor: leg.baseAnchor,
        platformPoint: platWorld,
        lengthMm,
        ...(tilts.baseTilt !== undefined ? { baseJointTiltRad: tilts.baseTilt } : {}),
        ...(tilts.platformTilt !== undefined ? { platformJointTiltRad: tilts.platformTilt } : {}),
      });
    }

    if (enforceLimits && limitViolations.length > 0) {
      const first = limitViolations[0];
      throw refusal(
        'PARALLEL_LIMIT_EXCEEDED',
        `stewart-6dof leg ${first.legId} violated ${first.kind} (${first.value.toFixed(4)} ${first.unit} vs limit ${first.limit.toFixed(4)} ${first.unit})`,
        { limitViolations, actuators, legValues },
      );
    }

    const singularity = stewartSingularity(v, position, R, condThreshold);
    return {
      pose: { position, rotation },
      rotationMatrix: R,
      actuators,
      legValues,
      legs,
      limitViolations,
      branch: v.spec.branch,
      singularity,
    };
  }

  if (v.spec.kind === 'delta-3dof') {
    if (norm3(rotation) > 1e-9) {
      throw refusal('PARALLEL_UNREACHABLE', 'delta-3dof is purely translational and cannot achieve non-zero platform rotation', {
        rotation,
      });
    }
    const R: RobotMat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];
    const elbows: Vec3[] = [];
    const actuators: number[] = [];
    const legValues: Record<string, number> = {};
    const legs: ParallelSolvedLeg[] = [];
    const limitViolations: ParallelLimitViolation[] = [];

    for (const leg of v.legs) {
      const roots = deltaLegRoots(v, leg, position);
      const theta = v.elbowBranch === 'elbow-in' ? roots.elbowIn : roots.elbowOut;
      const elbow = deltaElbowPoint(v, leg, theta);
      const platWorld = add3(position, leg.platformAnchor);
      const forearm = sub3(platWorld, elbow);
      const forearmLen = norm3(forearm);
      const dir: Vec3 = [forearm[0] / forearmLen, forearm[1] / forearmLen, forearm[2] / forearmLen];
      checkActuatorLimit(leg.spec, theta, limitViolations);
      const tilts = checkPassiveJointTilts(v, leg, dir, R, limitViolations);
      elbows.push(elbow);
      actuators.push(theta);
      legValues[leg.spec.id] = theta;
      legs.push({
        id: leg.spec.id,
        actuatorKind: 'revolute',
        value: theta,
        baseAnchor: leg.baseAnchor,
        elbowPoint: elbow,
        platformPoint: platWorld,
        lengthMm: forearmLen,
        ...(tilts.baseTilt !== undefined ? { baseJointTiltRad: tilts.baseTilt } : {}),
        ...(tilts.platformTilt !== undefined ? { platformJointTiltRad: tilts.platformTilt } : {}),
      });
    }

    // Check platform side relative to shifted elbow plane (c_0, c_1, c_2).
    const c = v.legs.map((l, i) => sub3(elbows[i], l.platformAnchor));
    const planeNormalRaw = cross3(sub3(c[1], c[0]), sub3(c[2], c[0]));
    if (norm3(planeNormalRaw) > 1e-9) {
      let pn = unitOrThrow(planeNormalRaw, 'delta elbow plane normal');
      if (dot3(pn, v.baseNormal) < 0) pn = scale3(pn, -1);
      const side = dot3(sub3(position, c[0]), pn);
      const observedBranch: ParallelBranchMode = side >= 0 ? 'platform-above' : 'platform-below';
      if (enforceBranch && (Math.abs(side) < 1e-6 || observedBranch !== v.spec.branch)) {
        throw refusal(
          'PARALLEL_BRANCH_FLIP',
          `delta-3dof pose lies on '${observedBranch}' branch (signed height ${side.toFixed(4)} mm), violating declared '${v.spec.branch}' branch`,
          { expectedBranch: v.spec.branch, observedBranch, signedHeightMm: side },
        );
      }
    }

    if (enforceLimits && limitViolations.length > 0) {
      const first = limitViolations[0];
      throw refusal(
        'PARALLEL_LIMIT_EXCEEDED',
        `delta-3dof leg ${first.legId} violated ${first.kind} (${first.value.toFixed(4)} ${first.unit} vs limit ${first.limit.toFixed(4)} ${first.unit})`,
        { limitViolations, actuators, legValues },
      );
    }

    const singularity = deltaSingularity(v, position, actuators, elbows, condThreshold);
    return {
      pose: { position, rotation: [0, 0, 0] },
      rotationMatrix: R,
      actuators,
      legValues,
      legs,
      limitViolations,
      branch: v.spec.branch,
      elbowBranch: v.elbowBranch,
      singularity,
    };
  }

  // five-bar-2dof
  if (norm3(rotation) > 1e-9) {
    throw refusal('PARALLEL_UNREACHABLE', 'five-bar-2dof is purely translational in its plane and cannot achieve platform rotation', {
      rotation,
    });
  }
  const R: RobotMat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const elbows: Vec3[] = [];
  const actuators: number[] = [];
  const legValues: Record<string, number> = {};
  const legs: ParallelSolvedLeg[] = [];
  const limitViolations: ParallelLimitViolation[] = [];

  for (let i = 0; i < 2; i++) {
    const leg = v.legs[i];
    const roots = fiveBarLegRoots(v, leg, position);
    const theta = pickFiveBarLegTheta(v, i, roots, v.elbowBranch);
    const elbow = fiveBarElbowPoint(v, leg, theta);
    const platWorld = add3(position, leg.platformAnchor);
    const forearm = sub3(platWorld, elbow);
    const forearmLen = norm3(forearm);
    checkActuatorLimit(leg.spec, theta, limitViolations);
    elbows.push(elbow);
    actuators.push(theta);
    legValues[leg.spec.id] = theta;
    legs.push({
      id: leg.spec.id,
      actuatorKind: 'revolute',
      value: theta,
      baseAnchor: leg.baseAnchor,
      elbowPoint: elbow,
      platformPoint: platWorld,
      lengthMm: forearmLen,
    });
  }

  // Check platform assembly side relative to shifted elbow chord (c_1 - c_0),
  // using a consistent orientation relative to the base-anchor baseline normal so crossing elbows (elbow-in) don't flip sign.
  const c0 = sub3(elbows[0], v.legs[0].platformAnchor);
  const c1 = sub3(elbows[1], v.legs[1].platformAnchor);
  const chord = sub3(c1, c0);
  const chordLen = norm3(chord);
  if (chordLen > 1e-9) {
    const baseLine = unitOrThrow(sub3(v.legs[1].baseAnchor, v.legs[0].baseAnchor), 'five-bar baseline');
    const basePerp = cross3(v.baseNormal, baseLine);
    const chordUnit = scale3(chord, 1 / chordLen);
    let perp = cross3(v.baseNormal, chordUnit);
    if (dot3(perp, basePerp) < 0) perp = scale3(perp, -1);
    const side = dot3(sub3(position, c0), perp);
    const expected = fiveBarExpectedSide(v.spec.branch);
    if (enforceBranch && side * expected <= 1e-6) {
      throw refusal(
        'PARALLEL_BRANCH_FLIP',
        `five-bar-2dof pose lies on opposite assembly branch (signed side ${side.toFixed(4)} mm vs expected sign ${expected})`,
        { expectedBranch: v.spec.branch, signedSideMm: side },
      );
    }
  }

  if (enforceLimits && limitViolations.length > 0) {
    const first = limitViolations[0];
    throw refusal(
      'PARALLEL_LIMIT_EXCEEDED',
      `five-bar-2dof leg ${first.legId} violated ${first.kind} (${first.value.toFixed(4)} ${first.unit} vs limit ${first.limit.toFixed(4)} ${first.unit})`,
      { limitViolations, actuators, legValues },
    );
  }

  const singularity = fiveBarSingularity(v, position, actuators, elbows, condThreshold);
  return {
    pose: { position, rotation: [0, 0, 0] },
    rotationMatrix: R,
    actuators,
    legValues,
    legs,
    limitViolations,
    branch: v.spec.branch,
    elbowBranch: v.elbowBranch,
    singularity,
  };
}

// ── Forward Kinematics (FK) ──

/**
 * Solve Forward Kinematics (per-leg actuator values -> platform pose).
 * - 6-DOF Stewart: SE(3) Levenberg-Marquardt with exact analytical Plücker Jacobian.
 * - 3-DOF Delta: Exact analytical 3-sphere trilateration.
 * - 2-DOF 5-bar: Exact analytical 2-circle intersection.
 * Declares and strictly preserves the assembly branch; refuses PARALLEL_BRANCH_FLIP if a solution
 * or seed jumps branches rather than silently returning an alternate branch.
 */
export function solveParallelFk(
  spec: ParallelMechanismSpec,
  actuatorsInput: ParallelActuatorInput,
  options: ParallelFkOptions = {},
): ParallelFkResult {
  const v = normalizeSpec(spec);
  const actuators = normalizeActuatorInput(v, actuatorsInput);
  const enforceLimits = options.enforceLimits !== false;
  const enforceBranch = options.enforceBranch !== false;
  const condThreshold = options.singularityConditionThreshold ?? DEFAULT_SINGULARITY_COND;
  if (!isFiniteNum(condThreshold) || !(condThreshold > 1)) {
    throw refusal('PARALLEL_INVALID_SPEC', 'singularityConditionThreshold must be a finite number > 1');
  }

  const seed = options.seedPose !== undefined ? checkNonFinitePose(options.seedPose, 'options.seedPose') : null;

  // Check actuator limits up-front (before solving) so out-of-range inputs report structured violations.
  const actuatorViolations: ParallelLimitViolation[] = [];
  for (let i = 0; i < v.legs.length; i++) {
    checkActuatorLimit(v.legs[i].spec, actuators[i], actuatorViolations);
  }

  if (v.spec.kind === 'stewart-6dof') {
    return solveStewartFk(v, actuators, seed, actuatorViolations, {
      enforceLimits,
      enforceBranch,
      maxIterations: options.maxIterations ?? 80,
      toleranceMm: options.toleranceMm ?? 1e-9,
      condThreshold,
    });
  }
  if (v.spec.kind === 'delta-3dof') {
    return solveDeltaFk(v, actuators, seed, actuatorViolations, { enforceLimits, enforceBranch, condThreshold });
  }
  return solveFiveBarFk(v, actuators, seed, actuatorViolations, { enforceLimits, enforceBranch, condThreshold });
}

function solveStewartFk(
  v: ValidatedParallelMechanism,
  targetLengths: readonly number[],
  seed: { position: Vec3; rotation: Vec3 } | null,
  actuatorViolations: ParallelLimitViolation[],
  opts: { enforceLimits: boolean; enforceBranch: boolean; maxIterations: number; toleranceMm: number; condThreshold: number },
): ParallelFkResult {
  if (!Number.isSafeInteger(opts.maxIterations) || opts.maxIterations < 1) {
    throw refusal('PARALLEL_INVALID_SPEC', `maxIterations must be a positive safe integer (got ${opts.maxIterations})`);
  }
  if (!isFiniteNum(opts.toleranceMm) || !(opts.toleranceMm > 0)) {
    throw refusal('PARALLEL_INVALID_SPEC', `toleranceMm must be a positive finite number (got ${opts.toleranceMm})`);
  }
  if (opts.enforceLimits && actuatorViolations.length > 0) {
    const first = actuatorViolations[0];
    throw refusal(
      'PARALLEL_LIMIT_EXCEEDED',
      `stewart-6dof leg ${first.legId} actuator ${first.value.toFixed(4)} mm violates ${first.kind} (${first.limit.toFixed(4)} mm)`,
      { limitViolations: actuatorViolations },
    );
  }

  let p: Vec3 = seed ? [...seed.position] : [...v.nominalPosition];
  let R: RobotMat3 = parallelRotationMatrix(seed ? seed.rotation : v.nominalRotation);

  // If explicit seed was provided on another branch, remember it and refuse branch flip cleanly
  // (never mask a wrong-branch seed as PARALLEL_UNREACHABLE or silently converge onto the mirror branch).
  const seedBranch = seed ? observeStewartBranch(v, p, R) : v.spec.branch;
  if (opts.enforceBranch && seedBranch !== v.spec.branch) {
    throw refusal(
      'PARALLEL_BRANCH_FLIP',
      `stewart-6dof FK seedPose lies on '${seedBranch}' branch, violating declared '${v.spec.branch}' branch`,
      { expectedBranch: v.spec.branch, observedBranch: seedBranch, seedPose: seed },
    );
  }

  const evalResidual = (pos: Vec3, rot: RobotMat3) => {
    const f = new Array<number>(6);
    let maxErr = 0;
    let cost = 0;
    for (let i = 0; i < 6; i++) {
      const leg = v.legs[i];
      const plat = add3(pos, applyMat3Local(rot, leg.platformAnchor));
      const L = norm3(sub3(plat, leg.baseAnchor));
      const err = L - targetLengths[i];
      f[i] = err;
      const absErr = Math.abs(err);
      if (absErr > maxErr) maxErr = absErr;
      cost += 0.5 * err * err;
    }
    return { f, maxErr, cost };
  };

  let cur = evalResidual(p, R);
  let lambda = 1e-6;
  let iterations = 0;
  const rp2 = v.characteristicLengthMm * v.characteristicLengthMm;

  for (let iter = 0; iter < opts.maxIterations; iter++) {
    if (cur.maxErr <= opts.toleranceMm) break;
    iterations = iter + 1;
    const { J } = stewartJacobianUnscaled(v, p, R);
    // Build normal equations H = J^T J + lambda * D, g = -J^T f.
    const H = new Array<number>(36).fill(0);
    const g = new Array<number>(6).fill(0);
    for (let r = 0; r < 6; r++) {
      for (let c = 0; c < 6; c++) {
        let sum = 0;
        for (let k = 0; k < 6; k++) sum += J[k * 6 + r] * J[k * 6 + c];
        H[r * 6 + c] = sum;
      }
      let gs = 0;
      for (let k = 0; k < 6; k++) gs -= J[k * 6 + r] * cur.f[k];
      g[r] = gs;
    }

    let accepted = false;
    for (let attempt = 0; attempt < 16; attempt++) {
      const Hdamp = H.slice();
      for (let d = 0; d < 6; d++) {
        const scale = d < 3 ? 1 : rp2;
        Hdamp[d * 6 + d] += lambda * Math.max(scale, H[d * 6 + d]);
      }
      const step = solveLinearSystem(Hdamp, g, 6);
      if (!step || step.some((x) => !Number.isFinite(x))) {
        lambda = Math.min(lambda * 10, 1e10);
        continue;
      }
      // Clamp large angular steps to <= 0.5 rad per step for smooth manifold convergence.
      const wNorm = Math.hypot(step[3], step[4], step[5]);
      const stepScale = wNorm > 0.5 ? 0.5 / wNorm : 1;
      const pCand: Vec3 = [
        p[0] + step[0] * stepScale,
        p[1] + step[1] * stepScale,
        p[2] + step[2] * stepScale,
      ];
      const RCand = mulMat3Local(expSO3([step[3] * stepScale, step[4] * stepScale, step[5] * stepScale]), R);
      const next = evalResidual(pCand, RCand);
      if (next.cost < cur.cost) {
        p = pCand;
        R = RCand;
        cur = next;
        lambda = Math.max(lambda * 0.2, 1e-12);
        accepted = true;
        break;
      }
      lambda = Math.min(lambda * 5, 1e10);
    }
    if (!accepted) break;
  }

  if (!(cur.maxErr <= opts.toleranceMm)) {
    const code = cur.maxErr > 1e-3 ? 'PARALLEL_UNREACHABLE' : 'PARALLEL_FK_NO_CONVERGENCE';
    throw refusal(
      code,
      `stewart-6dof FK could not close loop within ${opts.toleranceMm} mm (residual ${cur.maxErr.toFixed(6)} mm after ${iterations} iterations)`,
      { residualMm: cur.maxErr, toleranceMm: opts.toleranceMm, iterations, targetLengths: [...targetLengths] },
    );
  }

  // Strict assembly branch verification (never silently return a mirror or inverted platform!).
  const observedBranch = observeStewartBranch(v, p, R);
  if (opts.enforceBranch && (observedBranch !== v.spec.branch || seedBranch !== v.spec.branch)) {
    throw refusal(
      'PARALLEL_BRANCH_FLIP',
      `stewart-6dof FK switched assembly branch (expected '${v.spec.branch}', observed '${observedBranch}', seed '${seedBranch}')`,
      {
        expectedBranch: v.spec.branch,
        observedBranch,
        seedBranch,
        pose: { position: p, rotation: parallelRotationFromMatrix(R) },
        residualMm: cur.maxErr,
      },
    );
  }

  // Re-evaluate full leg geometry, passive joint limits, and singularity metrics at converged pose.
  const rotation = parallelRotationFromMatrix(R);
  const legs: ParallelSolvedLeg[] = [];
  const legValues: Record<string, number> = {};
  const limitViolations: ParallelLimitViolation[] = [...actuatorViolations];

  for (let i = 0; i < 6; i++) {
    const leg = v.legs[i];
    const platWorld = add3(p, applyMat3Local(R, leg.platformAnchor));
    const vec = sub3(platWorld, leg.baseAnchor);
    const lengthMm = norm3(vec);
    const dir: Vec3 = [vec[0] / lengthMm, vec[1] / lengthMm, vec[2] / lengthMm];
    const tilts = checkPassiveJointTilts(v, leg, dir, R, limitViolations);
    legValues[leg.spec.id] = lengthMm;
    legs.push({
      id: leg.spec.id,
      actuatorKind: 'prismatic',
      value: lengthMm,
      baseAnchor: leg.baseAnchor,
      platformPoint: platWorld,
      lengthMm,
      ...(tilts.baseTilt !== undefined ? { baseJointTiltRad: tilts.baseTilt } : {}),
      ...(tilts.platformTilt !== undefined ? { platformJointTiltRad: tilts.platformTilt } : {}),
    });
  }

  if (opts.enforceLimits && limitViolations.length > 0) {
    const first = limitViolations[0];
    throw refusal(
      'PARALLEL_LIMIT_EXCEEDED',
      `stewart-6dof FK leg ${first.legId} violated ${first.kind} (${first.value.toFixed(4)} ${first.unit} vs limit ${first.limit.toFixed(4)} ${first.unit})`,
      { limitViolations, pose: { position: p, rotation } },
    );
  }

  const singularity = stewartSingularity(v, p, R, opts.condThreshold);
  return {
    pose: { position: p, rotation },
    rotationMatrix: R,
    actuators: legs.map((l) => l.value),
    legValues,
    legs,
    limitViolations,
    branch: v.spec.branch,
    singularity,
    residualMm: cur.maxErr,
    iterations,
  };
}

function solveDeltaFk(
  v: ValidatedParallelMechanism,
  thetas: readonly number[],
  seed: { position: Vec3; rotation: Vec3 } | null,
  actuatorViolations: ParallelLimitViolation[],
  opts: { enforceLimits: boolean; enforceBranch: boolean; condThreshold: number },
): ParallelFkResult {
  if (opts.enforceLimits && actuatorViolations.length > 0) {
    const first = actuatorViolations[0];
    throw refusal(
      'PARALLEL_LIMIT_EXCEEDED',
      `delta-3dof leg ${first.legId} actuator ${first.value.toFixed(4)} rad violates ${first.kind} (${first.limit.toFixed(4)} rad)`,
      { limitViolations: actuatorViolations },
    );
  }

  // Compute elbow points e_i and shifted sphere centers c_i = e_i - b_i.
  const elbows = v.legs.map((leg, i) => deltaElbowPoint(v, leg, thetas[i]));
  const c = v.legs.map((leg, i) => sub3(elbows[i], leg.platformAnchor));
  const r0 = v.legs[0].spec.forearmLengthMm!;
  const r1 = v.legs[1].spec.forearmLengthMm!;
  const r2 = v.legs[2].spec.forearmLengthMm!;

  // Exact analytical 3-sphere trilateration in local frame (ex, ey, ez).
  const c01 = sub3(c[1], c[0]);
  const d = norm3(c01);
  if (!(d > 1e-9)) {
    throw refusal('PARALLEL_SINGULAR', 'delta-3dof FK degenerate: elbow sphere centers 0 and 1 coincide');
  }
  const ex = scale3(c01, 1 / d);
  const c02 = sub3(c[2], c[0]);
  const iVal = dot3(ex, c02);
  const tmp = sub3(c02, scale3(ex, iVal));
  const jVal = norm3(tmp);
  if (!(jVal > 1e-9)) {
    throw refusal('PARALLEL_SINGULAR', 'delta-3dof FK degenerate: elbow sphere centers are collinear');
  }
  const ey = scale3(tmp, 1 / jVal);
  let ez = cross3(ex, ey);
  if (dot3(ez, v.baseNormal) < 0) ez = scale3(ez, -1);

  const x = (r0 * r0 - r1 * r1 + d * d) / (2 * d);
  const y = (r0 * r0 - r2 * r2 + iVal * iVal + jVal * jVal - 2 * iVal * x) / (2 * jVal);
  const zSq = r0 * r0 - x * x - y * y;
  if (zSq < -1e-6) {
    throw refusal(
      'PARALLEL_UNREACHABLE',
      `delta-3dof FK forearm spheres do not intersect (z^2 = ${zSq.toFixed(6)} mm^2)`,
      { zSquaredMm2: zSq, actuators: [...thetas] },
    );
  }
  const z = Math.sqrt(Math.max(0, zSq));
  if (z < 1e-5) {
    throw refusal(
      'PARALLEL_SINGULAR',
      'delta-3dof FK lies on the elbow-plane singularity where platform-above and platform-below branches coalesce',
      { zMm: z },
    );
  }

  // If explicit seedPose was provided on the opposite side of the elbow plane, refuse PARALLEL_BRANCH_FLIP.
  if (opts.enforceBranch && seed) {
    const seedSide = dot3(sub3(seed.position, c[0]), ez);
    const seedBranch: ParallelBranchMode = seedSide >= 0 ? 'platform-above' : 'platform-below';
    if (Math.abs(seedSide) > 1e-6 && seedBranch !== v.spec.branch) {
      throw refusal(
        'PARALLEL_BRANCH_FLIP',
        `delta-3dof FK seedPose lies on '${seedBranch}' branch, violating declared '${v.spec.branch}' branch`,
        { expectedBranch: v.spec.branch, observedBranch: seedBranch, seedPose: seed },
      );
    }
  }

  const branchSign = v.spec.branch === 'platform-above' ? 1 : -1;
  const position = add3(c[0], add3(scale3(ex, x), add3(scale3(ey, y), scale3(ez, branchSign * z))));

  // Verify elbow branch consistency: do the input motor angles belong to the declared elbowBranch?
  if (opts.enforceBranch) {
    for (let i = 0; i < 3; i++) {
      const roots = deltaLegRoots(v, v.legs[i], position);
      const expectedAngle = v.elbowBranch === 'elbow-in' ? roots.elbowIn : roots.elbowOut;
      const otherAngle = v.elbowBranch === 'elbow-in' ? roots.elbowOut : roots.elbowIn;
      const dExpected = angleDiffRad(thetas[i], expectedAngle);
      const dOther = angleDiffRad(thetas[i], otherAngle);
      if (dOther + 1e-4 < dExpected) {
        const observedElbow = v.elbowBranch === 'elbow-in' ? 'elbow-out' : 'elbow-in';
        throw refusal(
          'PARALLEL_BRANCH_FLIP',
          `delta-3dof FK leg ${v.legs[i].spec.id} angle ${thetas[i].toFixed(4)} rad belongs to '${observedElbow}' branch, violating declared '${v.elbowBranch}' branch`,
          { legId: v.legs[i].spec.id, expectedElbowBranch: v.elbowBranch, observedElbowBranch: observedElbow },
        );
      }
    }
  }

  const R: RobotMat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const legs: ParallelSolvedLeg[] = [];
  const legValues: Record<string, number> = {};
  const limitViolations: ParallelLimitViolation[] = [...actuatorViolations];
  let maxErr = 0;

  for (let i = 0; i < 3; i++) {
    const leg = v.legs[i];
    const platWorld = add3(position, leg.platformAnchor);
    const forearm = sub3(platWorld, elbows[i]);
    const actualLen = norm3(forearm);
    maxErr = Math.max(maxErr, Math.abs(actualLen - leg.spec.forearmLengthMm!));
    const dir: Vec3 = [forearm[0] / actualLen, forearm[1] / actualLen, forearm[2] / actualLen];
    const tilts = checkPassiveJointTilts(v, leg, dir, R, limitViolations);
    legValues[leg.spec.id] = thetas[i];
    legs.push({
      id: leg.spec.id,
      actuatorKind: 'revolute',
      value: thetas[i],
      baseAnchor: leg.baseAnchor,
      elbowPoint: elbows[i],
      platformPoint: platWorld,
      lengthMm: actualLen,
      ...(tilts.baseTilt !== undefined ? { baseJointTiltRad: tilts.baseTilt } : {}),
      ...(tilts.platformTilt !== undefined ? { platformJointTiltRad: tilts.platformTilt } : {}),
    });
  }

  if (opts.enforceLimits && limitViolations.length > 0) {
    const first = limitViolations[0];
    throw refusal(
      'PARALLEL_LIMIT_EXCEEDED',
      `delta-3dof FK leg ${first.legId} violated ${first.kind} (${first.value.toFixed(4)} ${first.unit} vs limit ${first.limit.toFixed(4)} ${first.unit})`,
      { limitViolations, pose: { position, rotation: [0, 0, 0] } },
    );
  }

  const singularity = deltaSingularity(v, position, thetas, elbows, opts.condThreshold);
  return {
    pose: { position, rotation: [0, 0, 0] },
    rotationMatrix: R,
    actuators: [...thetas],
    legValues,
    legs,
    limitViolations,
    branch: v.spec.branch,
    elbowBranch: v.elbowBranch,
    singularity,
    residualMm: maxErr,
    iterations: 0,
  };
}

function solveFiveBarFk(
  v: ValidatedParallelMechanism,
  thetas: readonly number[],
  seed: { position: Vec3; rotation: Vec3 } | null,
  actuatorViolations: ParallelLimitViolation[],
  opts: { enforceLimits: boolean; enforceBranch: boolean; condThreshold: number },
): ParallelFkResult {
  if (opts.enforceLimits && actuatorViolations.length > 0) {
    const first = actuatorViolations[0];
    throw refusal(
      'PARALLEL_LIMIT_EXCEEDED',
      `five-bar-2dof leg ${first.legId} actuator ${first.value.toFixed(4)} rad violates ${first.kind} (${first.limit.toFixed(4)} rad)`,
      { limitViolations: actuatorViolations },
    );
  }

  const elbows = [fiveBarElbowPoint(v, v.legs[0], thetas[0]), fiveBarElbowPoint(v, v.legs[1], thetas[1])];
  const c0 = sub3(elbows[0], v.legs[0].platformAnchor);
  const c1 = sub3(elbows[1], v.legs[1].platformAnchor);
  const r0 = v.legs[0].spec.forearmLengthMm!;
  const r1 = v.legs[1].spec.forearmLengthMm!;
  const chord = sub3(c1, c0);
  const D = norm3(chord);
  if (!(D > 1e-9) || D > r0 + r1 + 1e-7 || D < Math.abs(r0 - r1) - 1e-7) {
    throw refusal(
      'PARALLEL_UNREACHABLE',
      `five-bar-2dof FK forearm circles do not intersect (distance ${D.toFixed(4)} mm vs range [${Math.abs(r0 - r1).toFixed(4)}, ${(r0 + r1).toFixed(4)}])`,
      { elbowDistanceMm: D, actuators: [...thetas] },
    );
  }
  const baseLine = unitOrThrow(sub3(v.legs[1].baseAnchor, v.legs[0].baseAnchor), 'five-bar baseline');
  const basePerp = cross3(v.baseNormal, baseLine);
  const ex = scale3(chord, 1 / D);
  let perp = cross3(v.baseNormal, ex);
  if (dot3(perp, basePerp) < 0) perp = scale3(perp, -1);
  const aDist = (r0 * r0 - r1 * r1 + D * D) / (2 * D);
  const hSq = r0 * r0 - aDist * aDist;
  if (hSq < -1e-6) {
    throw refusal('PARALLEL_UNREACHABLE', `five-bar-2dof FK forearm circles do not intersect (h^2 = ${hSq.toFixed(6)})`);
  }
  const h = Math.sqrt(Math.max(0, hSq));
  if (h < 1e-5) {
    throw refusal('PARALLEL_SINGULAR', 'five-bar-2dof FK forearms are collinear (Type-2 singularity)', { hMm: h });
  }

  const expectedSide = fiveBarExpectedSide(v.spec.branch);
  if (opts.enforceBranch && seed) {
    const seedSide = dot3(sub3(seed.position, c0), perp);
    if (Math.abs(seedSide) > 1e-6 && seedSide * expectedSide < 0) {
      throw refusal(
        'PARALLEL_BRANCH_FLIP',
        `five-bar-2dof FK seedPose lies on opposite assembly branch from declared '${v.spec.branch}'`,
        { expectedBranch: v.spec.branch, seedSideMm: seedSide },
      );
    }
  }

  const mid = add3(c0, scale3(ex, aDist));
  const position = add3(mid, scale3(perp, expectedSide * h));

  // Verify elbow branch consistency against input motor angles.
  if (opts.enforceBranch) {
    const oppositeElbow: 'elbow-out' | 'elbow-in' | 'elbow-up' | 'elbow-down' =
      v.elbowBranch === 'elbow-out' ? 'elbow-in'
        : v.elbowBranch === 'elbow-in' ? 'elbow-out'
          : v.elbowBranch === 'elbow-up' ? 'elbow-down'
            : 'elbow-up';
    for (let i = 0; i < 2; i++) {
      const roots = fiveBarLegRoots(v, v.legs[i], position);
      const expectedAngle = pickFiveBarLegTheta(v, i, roots, v.elbowBranch);
      const otherAngle = pickFiveBarLegTheta(v, i, roots, oppositeElbow);
      const dExp = angleDiffRad(thetas[i], expectedAngle);
      const dOther = angleDiffRad(thetas[i], otherAngle);
      if (dOther + 1e-4 < dExp) {
        throw refusal(
          'PARALLEL_BRANCH_FLIP',
          `five-bar-2dof FK leg ${v.legs[i].spec.id} angle ${thetas[i].toFixed(4)} rad belongs to '${oppositeElbow}' branch, violating declared '${v.elbowBranch}'`,
          { legId: v.legs[i].spec.id, expectedElbowBranch: v.elbowBranch, observedElbowBranch: oppositeElbow },
        );
      }
    }
  }

  const R: RobotMat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const legs: ParallelSolvedLeg[] = [];
  const legValues: Record<string, number> = {};
  let maxErr = 0;
  for (let i = 0; i < 2; i++) {
    const leg = v.legs[i];
    const platWorld = add3(position, leg.platformAnchor);
    const forearmLen = norm3(sub3(platWorld, elbows[i]));
    maxErr = Math.max(maxErr, Math.abs(forearmLen - leg.spec.forearmLengthMm!));
    legValues[leg.spec.id] = thetas[i];
    legs.push({
      id: leg.spec.id,
      actuatorKind: 'revolute',
      value: thetas[i],
      baseAnchor: leg.baseAnchor,
      elbowPoint: elbows[i],
      platformPoint: platWorld,
      lengthMm: forearmLen,
    });
  }

  const singularity = fiveBarSingularity(v, position, thetas, elbows, opts.condThreshold);
  return {
    pose: { position, rotation: [0, 0, 0] },
    rotationMatrix: R,
    actuators: [...thetas],
    legValues,
    legs,
    limitViolations: [],
    branch: v.spec.branch,
    elbowBranch: v.elbowBranch,
    singularity,
    residualMm: maxErr,
    iterations: 0,
  };
}
