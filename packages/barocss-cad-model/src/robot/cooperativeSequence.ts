/**
 * Multi-robot cooperative task sequence declaration, validation, and kinematic verification (#4910).
 *
 * Pure kinematic/geometric verification layer supporting:
 * - Ordered/DAG cooperative step declarations across multiple robots and tools
 * - Rigid SE(3) grasp attach/detach/handoff state tracking with carried-part mesh transforms
 * - Quasi-static grasp force / mass / acceleration safety margin diagnostics
 * - Inter-robot synchronization (`dependsOn`, `waitForSignals`/`emitSignals`, explicit timing windows)
 *   catching both prerequisite order violations and concurrent race collisions
 * - Exact triangle-mesh clearance (`@barocss/cad` `meshClearance`) + strict interior solid
 *   interpenetration detection (zero false positives on flush resting contacts, zero false negatives
 *   on coplanar-aligned overlaps or complete containment)
 */
import { meshClearance } from '@barocss/cad';
import type {
  CooperativeGraspActionKind,
  CooperativeGraspEvent,
  CooperativeStepSuccessCriteria,
  CooperativeSyncCondition,
  CooperativeTargetPose,
  CooperativeTaskSequence,
  CooperativeTaskStep,
  Motion,
} from '../doc/domainTypes';
import type { StudioDoc } from '../doc/types';
import { rotationMatrix } from '../engine/placement';

export type {
  CooperativeGraspActionKind,
  CooperativeGraspEvent,
  CooperativeStepSuccessCriteria,
  CooperativeSyncCondition,
  CooperativeTargetPose,
  CooperativeTaskSequence,
  CooperativeTaskStep,
};
import { forwardKinematics, type Motion as FkMotion } from './fk';
import { framePoses } from './frames';
import type { JointTree } from './joints';
import { duration as timedMotionDuration, poseAt, timedPathOf } from './motion';
import { readRobot } from './settings';

export const COOPERATIVE_SEQUENCE_REPORT_SCHEMA = 'barocss-cooperative-sequence-report' as const;
export const COOPERATIVE_SEQUENCE_REPORT_VERSION = '1.0' as const;

const GRAVITY_MS2 = 9.80665;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const DEFAULT_FRICTION_COEFF = 0.3;
const DEFAULT_GRASP_SAFETY_MARGIN = 2.0;
const DEFAULT_STEP_DURATION_SEC = 1.0;
const DEFAULT_SAMPLES_PER_STEP = 9;
const DEFAULT_HANDOFF_TOL_MM = 1.0;
const FORBIDDEN_IDS = new Set(['__proto__', 'constructor', 'prototype']);

export const COOPERATIVE_SEQUENCE_REFUSAL_CODES = {
  INVALID_SEQUENCE: 'COOP_INVALID_SEQUENCE',
  DUPLICATE_STEP_ID: 'COOP_DUPLICATE_STEP_ID',
  NON_FINITE_VALUE: 'COOP_NON_FINITE_VALUE',
  UNKNOWN_DEPENDENCY: 'COOP_UNKNOWN_DEPENDENCY',
  DEPENDENCY_CYCLE: 'COOP_DEPENDENCY_CYCLE',
  PREREQUISITE_ORDER_VIOLATION: 'COOP_PREREQUISITE_ORDER_VIOLATION',
  UNSATISFIED_SIGNAL: 'COOP_UNSATISFIED_SIGNAL',
  SIGNAL_ORDER_VIOLATION: 'COOP_SIGNAL_ORDER_VIOLATION',
  SYNC_RACE_VIOLATION: 'COOP_SYNC_RACE_VIOLATION',
  ROBOT_TIME_OVERLAP: 'COOP_ROBOT_TIME_OVERLAP',
  UNKNOWN_ROBOT: 'COOP_UNKNOWN_ROBOT',
  UNKNOWN_PART: 'COOP_UNKNOWN_PART',
  INVALID_GRASP_PARAM: 'COOP_INVALID_GRASP_PARAM',
  MOTION_UNKNOWN: 'COOP_MOTION_UNKNOWN',
  SEQUENCE_NOT_FOUND: 'COOP_SEQUENCE_NOT_FOUND',
} as const;

export type CooperativeSequenceRefusalCode =
  (typeof COOPERATIVE_SEQUENCE_REFUSAL_CODES)[keyof typeof COOPERATIVE_SEQUENCE_REFUSAL_CODES];

export interface CooperativeSequenceRefusal {
  readonly code: CooperativeSequenceRefusalCode;
  readonly message: string;
  readonly stepId?: string;
  readonly details?: Readonly<Record<string, unknown>>;
}

export type CooperativeStepFailureCode =
  | 'POSITION_ERROR_EXCEEDED'
  | 'ORIENTATION_ERROR_EXCEEDED'
  | 'INTERFERENCE'
  | 'SYNC_COLLISION'
  | 'CLEARANCE_VIOLATION'
  | 'GRASP_MARGIN_INSUFFICIENT'
  | 'GRASP_NOT_HELD'
  | 'GRASP_HANDOFF_TORN'
  | 'JOINT_LIMIT_EXCEEDED';

export interface CooperativePoseInput {
  readonly position: readonly [number, number, number];
  readonly rotationDeg?: readonly [number, number, number];
}

export interface CooperativeSolidMeshInput {
  readonly positions: ArrayLike<number>;
  readonly indices: ArrayLike<number>;
}

export interface CooperativeBoxShapeInput {
  readonly size: readonly [number, number, number];
  readonly center?: readonly [number, number, number];
}

export interface CooperativeRobotSpec {
  readonly id: string;
  readonly tool?: string;
  readonly initialPose?: CooperativePoseInput;
  readonly initialJoints?: Readonly<Record<string, number>>;
  readonly tree?: JointTree;
  readonly motions?: readonly Motion[];
  readonly mesh?: CooperativeSolidMeshInput;
  readonly box?: CooperativeBoxShapeInput;
  readonly linkMeshes?: Readonly<Record<string, { readonly mesh?: CooperativeSolidMeshInput; readonly box?: CooperativeBoxShapeInput }>>;
}

export interface CooperativePartSpec {
  readonly id: string;
  readonly initialPose: CooperativePoseInput;
  readonly massKg?: number;
  readonly mesh?: CooperativeSolidMeshInput;
  readonly box?: CooperativeBoxShapeInput;
}

export interface CooperativeObstacleSpec {
  readonly id: string;
  readonly pose?: CooperativePoseInput;
  readonly mesh?: CooperativeSolidMeshInput;
  readonly box?: CooperativeBoxShapeInput;
}

export interface CooperativeWorkcellSpec {
  readonly robots: readonly CooperativeRobotSpec[];
  readonly parts?: readonly CooperativePartSpec[];
  readonly obstacles?: readonly CooperativeObstacleSpec[];
}

export interface CooperativeSequenceVerifyOptions {
  readonly samplesPerStep?: number;
  readonly handoffConsistencyTolMm?: number;
  readonly allowConcurrentIndependentSteps?: boolean;
}

export interface CooperativeSequenceValidationResult {
  readonly ok: boolean;
  readonly refusal?: CooperativeSequenceRefusal;
  readonly stepCount: number;
  readonly robots: readonly string[];
  readonly schedule: Readonly<Record<string, { readonly startSec: number; readonly endSec: number }>>;
}

export interface CooperativeInterferenceFinding {
  readonly pair: readonly [string, string];
  readonly timestampSec: number;
  readonly clearanceMm: number;
  readonly interpenetrating: boolean;
  readonly isSyncCollision: boolean;
  readonly concurrentStepIds?: readonly string[];
  readonly pointA: readonly [number, number, number] | null;
  readonly pointB: readonly [number, number, number] | null;
}

export interface CooperativeGraspDiagnostic {
  readonly part: string;
  readonly gripper: string;
  readonly action: 'attach' | 'detach' | 'hold';
  readonly ok: boolean;
  readonly gripForceN?: number;
  readonly partMassKg?: number;
  readonly frictionCoeff?: number;
  readonly peakAccelMs2?: number;
  readonly requiredForceN?: number;
  readonly capacityForceN?: number;
  readonly achievedMargin?: number;
  readonly requiredMargin?: number;
  readonly reason?: string;
}

export interface CooperativeStepFailure {
  readonly code: CooperativeStepFailureCode;
  readonly message: string;
  readonly details?: Readonly<Record<string, unknown>>;
}

export interface CooperativeStepVerdict {
  readonly stepId: string;
  readonly index: number;
  readonly robot: string;
  readonly tool: string;
  readonly status: 'PASS' | 'FAIL';
  readonly timeWindow: { readonly startSec: number; readonly endSec: number };
  readonly achievedPose: {
    readonly position: readonly [number, number, number];
    readonly rotationDeg: readonly [number, number, number];
  };
  readonly positionErrorMm: number | null;
  readonly orientationErrorDeg: number | null;
  readonly minClearanceMm: number | null;
  readonly interferences: readonly CooperativeInterferenceFinding[];
  readonly attachedParts: Readonly<Record<string, readonly string[]>>;
  readonly graspChecks: readonly CooperativeGraspDiagnostic[];
  readonly failures: readonly CooperativeStepFailure[];
}

export interface CooperativeSequenceVerificationReport {
  readonly schema: typeof COOPERATIVE_SEQUENCE_REPORT_SCHEMA;
  readonly version: typeof COOPERATIVE_SEQUENCE_REPORT_VERSION;
  readonly sequenceId: string;
  readonly ok: boolean;
  readonly status: 'PASS' | 'FAIL' | 'REFUSED';
  readonly refusal?: CooperativeSequenceRefusal;
  readonly totalDurationSec: number;
  readonly passedSteps: number;
  readonly failedSteps: number;
  readonly firstFailedStepId: string | null;
  readonly stepVerdicts: readonly CooperativeStepVerdict[];
  readonly finalAttachedParts: Readonly<Record<string, readonly string[]>>;
  readonly emittedSignals: readonly string[];
}

interface RigidPose {
  readonly R: Float64Array;
  readonly t: Float64Array;
}

interface SolidMesh {
  readonly positions: Float64Array;
  readonly indices: Uint32Array;
}

interface ActiveGraspHold {
  readonly gripper: string;
  readonly robot: string;
  readonly relPose: RigidPose;
  readonly activeSinceSec: number;
  readonly gripForceN?: number;
  readonly partMassKg?: number;
  readonly frictionCoeff: number;
  readonly peakAccelMs2: number;
  readonly minSafetyMargin: number;
}

function isPlainObject(v: unknown): boolean {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function isSafeId(v: unknown): v is string {
  return typeof v === 'string' && v.trim().length > 0 && !FORBIDDEN_IDS.has(v.trim());
}

function makeNullNumericRecord(src?: Readonly<Record<string, number>>): Record<string, number> {
  const out = Object.create(null) as Record<string, number>;
  if (!src) return out;
  for (const k of Object.keys(src)) {
    if (isSafeId(k)) out[k] = src[k];
  }
  return out;
}

function validateAndBuildSolidMesh(
  mesh: unknown,
  box: unknown,
  label: string,
): { readonly ok: true; readonly solid: SolidMesh | null } | { readonly ok: false; readonly refusal: CooperativeSequenceRefusal } {
  if (mesh !== undefined) {
    if (!isPlainObject(mesh)) {
      return { ok: false, refusal: makeRefusal(COOPERATIVE_SEQUENCE_REFUSAL_CODES.INVALID_SEQUENCE, `${label}.mesh must be an object with positions and indices`) };
    }
    const meshObj = mesh as Record<string, unknown>;
    const rawPos = meshObj.positions;
    const rawIdx = meshObj.indices;
    if (!rawPos || (typeof rawPos !== 'object') || typeof (rawPos as ArrayLike<number>).length !== 'number' || !rawIdx || (typeof rawIdx !== 'object') || typeof (rawIdx as ArrayLike<number>).length !== 'number') {
      return { ok: false, refusal: makeRefusal(COOPERATIVE_SEQUENCE_REFUSAL_CODES.INVALID_SEQUENCE, `${label}.mesh requires numeric array-like positions and indices`) };
    }
    const positions = Float64Array.from(rawPos as ArrayLike<number>);
    const indices = Uint32Array.from(rawIdx as ArrayLike<number>);
    if (positions.length < 9 || positions.length % 3 !== 0) {
      return { ok: false, refusal: makeRefusal(COOPERATIVE_SEQUENCE_REFUSAL_CODES.INVALID_SEQUENCE, `${label}.mesh.positions must have >= 9 entries divisible by 3`) };
    }
    for (let i = 0; i < positions.length; i++) {
      if (!Number.isFinite(positions[i])) {
        return { ok: false, refusal: makeRefusal(COOPERATIVE_SEQUENCE_REFUSAL_CODES.NON_FINITE_VALUE, `${label}.mesh.positions contains non-finite value`) };
      }
    }
    const nv = positions.length / 3;
    if (indices.length < 3 || indices.length % 3 !== 0) {
      return { ok: false, refusal: makeRefusal(COOPERATIVE_SEQUENCE_REFUSAL_CODES.INVALID_SEQUENCE, `${label}.mesh.indices must have >= 3 entries divisible by 3`) };
    }
    for (let i = 0; i < indices.length; i++) {
      const raw = (rawIdx as ArrayLike<unknown>)[i];
      if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 0 || raw >= nv) {
        return { ok: false, refusal: makeRefusal(COOPERATIVE_SEQUENCE_REFUSAL_CODES.INVALID_SEQUENCE, `${label}.mesh.indices[${i}] is out of range`) };
      }
    }
    return { ok: true, solid: { positions, indices } };
  }
  if (box !== undefined) {
    if (!isPlainObject(box)) {
      return { ok: false, refusal: makeRefusal(COOPERATIVE_SEQUENCE_REFUSAL_CODES.NON_FINITE_VALUE, `${label}.box.size must be three finite positive numbers`) };
    }
    const boxObj = box as Record<string, unknown>;
    if (!isFiniteVec3(boxObj.size) || boxObj.size[0] <= 0 || boxObj.size[1] <= 0 || boxObj.size[2] <= 0) {
      return { ok: false, refusal: makeRefusal(COOPERATIVE_SEQUENCE_REFUSAL_CODES.NON_FINITE_VALUE, `${label}.box.size must be three finite positive numbers`) };
    }
    if (boxObj.center !== undefined && !isFiniteVec3(boxObj.center)) {
      return { ok: false, refusal: makeRefusal(COOPERATIVE_SEQUENCE_REFUSAL_CODES.NON_FINITE_VALUE, `${label}.box.center must be three finite numbers`) };
    }
    const center = boxObj.center ? (boxObj.center as readonly [number, number, number]) : ([0, 0, 0] as const);
    return { ok: true, solid: createBoxSolidMesh(boxObj.size as readonly [number, number, number], center) };
  }
  return { ok: true, solid: null };
}

function isFiniteNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function isFiniteVec3(v: unknown): v is readonly [number, number, number] {
  return Array.isArray(v) && v.length === 3 && isFiniteNum(v[0]) && isFiniteNum(v[1]) && isFiniteNum(v[2]);
}

function round6(n: number): number {
  return Math.round(n * 1e6) / 1e6;
}

function identityPose(): RigidPose {
  return {
    R: Float64Array.of(1, 0, 0, 0, 1, 0, 0, 0, 1),
    t: Float64Array.of(0, 0, 0),
  };
}

function poseFromInput(input?: CooperativePoseInput): RigidPose {
  if (!input) return identityPose();
  const rot = input.rotationDeg ?? [0, 0, 0];
  const m = rotationMatrix(rot);
  return {
    R: Float64Array.from(m),
    t: Float64Array.of(input.position[0], input.position[1], input.position[2]),
  };
}

function poseFromFk(m: FkMotion): RigidPose {
  return { R: Float64Array.from(m.R), t: Float64Array.from(m.t) };
}

function composePose(a: RigidPose, b: RigidPose): RigidPose {
  const A = a.R;
  const B = b.R;
  const R = new Float64Array(9);
  const t = new Float64Array(3);
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      R[i * 3 + j] = A[i * 3] * B[j] + A[i * 3 + 1] * B[3 + j] + A[i * 3 + 2] * B[6 + j];
    }
    t[i] = A[i * 3] * b.t[0] + A[i * 3 + 1] * b.t[1] + A[i * 3 + 2] * b.t[2] + a.t[i];
  }
  return { R, t };
}

function invertPose(a: RigidPose): RigidPose {
  const A = a.R;
  const R = new Float64Array(9);
  const t = new Float64Array(3);
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) R[i * 3 + j] = A[j * 3 + i];
  }
  for (let i = 0; i < 3; i++) {
    t[i] = -(R[i * 3] * a.t[0] + R[i * 3 + 1] * a.t[1] + R[i * 3 + 2] * a.t[2]);
  }
  return { R, t };
}

function rotationErrorDeg(a: Float64Array, b: Float64Array): number {
  let tr = 0;
  for (let i = 0; i < 3; i++) {
    tr += a[i * 3] * b[i * 3] + a[i * 3 + 1] * b[i * 3 + 1] + a[i * 3 + 2] * b[i * 3 + 2];
  }
  const cosTheta = Math.max(-1, Math.min(1, 0.5 * (tr - 1)));
  return Math.acos(cosTheta) * RAD_TO_DEG;
}

function rodriguesMatrix(ux: number, uy: number, uz: number, theta: number): Float64Array {
  const c = Math.cos(theta);
  const s = Math.sin(theta);
  const v = 1 - c;
  return Float64Array.of(
    v * ux * ux + c, v * ux * uy - s * uz, v * ux * uz + s * uy,
    v * ux * uy + s * uz, v * uy * uy + c, v * uy * uz - s * ux,
    v * ux * uz - s * uy, v * uy * uz + s * ux, v * uz * uz + c,
  );
}

function interpolatePose(a: RigidPose, b: RigidPose, s: number): RigidPose {
  const u = Math.max(0, Math.min(1, s));
  const t = Float64Array.of(
    a.t[0] + u * (b.t[0] - a.t[0]),
    a.t[1] + u * (b.t[1] - a.t[1]),
    a.t[2] + u * (b.t[2] - a.t[2]),
  );
  // R_rel = a.R^T * b.R
  const A = a.R;
  const B = b.R;
  const rel = new Float64Array(9);
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      rel[i * 3 + j] = A[i] * B[j] + A[3 + i] * B[3 + j] + A[6 + i] * B[6 + j];
    }
  }
  const tr = rel[0] + rel[4] + rel[8];
  const cosTheta = Math.max(-1, Math.min(1, 0.5 * (tr - 1)));
  const theta = Math.acos(cosTheta);
  if (theta < 1e-10) {
    return { R: Float64Array.from(a.R), t };
  }
  let ax = 0;
  let ay = 0;
  let az = 0;
  const sinTheta = Math.sin(theta);
  if (Math.abs(sinTheta) > 1e-6) {
    const inv2s = 0.5 / sinTheta;
    ax = (rel[7] - rel[5]) * inv2s;
    ay = (rel[2] - rel[6]) * inv2s;
    az = (rel[3] - rel[1]) * inv2s;
  } else {
    // theta ≈ pi: extract unit axis from largest diagonal of (rel + I) / 2
    const xx = Math.max(0, 0.5 * (rel[0] + 1));
    const yy = Math.max(0, 0.5 * (rel[4] + 1));
    const zz = Math.max(0, 0.5 * (rel[8] + 1));
    if (xx >= yy && xx >= zz) {
      ax = Math.sqrt(xx);
      ay = ax > 1e-9 ? 0.5 * (rel[1] + rel[3]) / (2 * ax) : 0;
      az = ax > 1e-9 ? 0.5 * (rel[2] + rel[6]) / (2 * ax) : 0;
    } else if (yy >= xx && yy >= zz) {
      ay = Math.sqrt(yy);
      ax = ay > 1e-9 ? 0.5 * (rel[1] + rel[3]) / (2 * ay) : 0;
      az = ay > 1e-9 ? 0.5 * (rel[5] + rel[7]) / (2 * ay) : 0;
    } else {
      az = Math.sqrt(zz);
      ax = az > 1e-9 ? 0.5 * (rel[2] + rel[6]) / (2 * az) : 0;
      ay = az > 1e-9 ? 0.5 * (rel[5] + rel[7]) / (2 * az) : 0;
    }
  }
  const n = Math.hypot(ax, ay, az);
  if (n < 1e-12) return { R: Float64Array.from(a.R), t };
  const dR = rodriguesMatrix(ax / n, ay / n, az / n, u * theta);
  const R = new Float64Array(9);
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      R[i * 3 + j] = A[i * 3] * dR[j] + A[i * 3 + 1] * dR[3 + j] + A[i * 3 + 2] * dR[6 + j];
    }
  }
  return { R, t };
}

function rotationMatrixToEulerXYZDeg(R: Float64Array): [number, number, number] {
  // Inverse of R = Rz(rz) * Ry(ry) * Rx(rx) used by engine/placement.ts
  const sy = Math.max(-1, Math.min(1, -R[6]));
  const ry = Math.asin(sy);
  const cy = Math.cos(ry);
  let rx = 0;
  let rz = 0;
  if (Math.abs(cy) > 1e-7) {
    rx = Math.atan2(R[7], R[8]);
    rz = Math.atan2(R[3], R[0]);
  } else {
    rx = Math.atan2(-R[5], R[4]);
    rz = 0;
  }
  return [round6(rx * RAD_TO_DEG), round6(ry * RAD_TO_DEG), round6(rz * RAD_TO_DEG)];
}

/** Builds a watertight right-handed 12-triangle solid box mesh in local coordinates (mm). */
export function createBoxSolidMesh(
  size: readonly [number, number, number],
  center: readonly [number, number, number] = [0, 0, 0],
): SolidMesh {
  const hx = 0.5 * size[0];
  const hy = 0.5 * size[1];
  const hz = 0.5 * size[2];
  const [cx, cy, cz] = center;
  const positions = Float64Array.of(
    cx - hx, cy - hy, cz - hz,
    cx + hx, cy - hy, cz - hz,
    cx + hx, cy + hy, cz - hz,
    cx - hx, cy + hy, cz - hz,
    cx - hx, cy - hy, cz + hz,
    cx + hx, cy - hy, cz + hz,
    cx + hx, cy + hy, cz + hz,
    cx - hx, cy + hy, cz + hz,
  );
  const indices = Uint32Array.of(
    0, 2, 1, 0, 3, 2, // -Z
    4, 5, 6, 4, 6, 7, // +Z
    0, 1, 5, 0, 5, 4, // -Y
    2, 3, 7, 2, 7, 6, // +Y
    0, 4, 7, 0, 7, 3, // -X
    1, 2, 6, 1, 6, 5, // +X
  );
  return { positions, indices };
}

function transformMeshPositions(mesh: SolidMesh, pose: RigidPose): Float64Array {
  const src = mesh.positions;
  const out = new Float64Array(src.length);
  const R = pose.R;
  const t = pose.t;
  for (let i = 0; i < src.length; i += 3) {
    const x = src[i];
    const y = src[i + 1];
    const z = src[i + 2];
    out[i] = R[0] * x + R[1] * y + R[2] * z + t[0];
    out[i + 1] = R[3] * x + R[4] * y + R[5] * z + t[1];
    out[i + 2] = R[6] * x + R[7] * y + R[8] * z + t[2];
  }
  return out;
}

type Aabb6 = [number, number, number, number, number, number];

function computeAabb(positions: Float64Array): Aabb6 {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i];
    const y = positions[i + 1];
    const z = positions[i + 2];
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }
  return [minX, minY, minZ, maxX, maxY, maxZ];
}

function aabbGap(a: Aabb6, b: Aabb6): number {
  const dx = Math.max(b[0] - a[3], a[0] - b[3], 0);
  const dy = Math.max(b[1] - a[4], a[1] - b[4], 0);
  const dz = Math.max(b[2] - a[5], a[2] - b[5], 0);
  return Math.hypot(dx, dy, dz);
}

const PROBE_RAYS: readonly (readonly [number, number, number])[] = [
  [0.9238795325112867, 0.3121445152258052, 0.2215620206716455],
  [0.2419218955996677, 0.9381913359224842, 0.2475159500559889],
  [0.2981423969999719, 0.22360679774997896, 0.9279607271383369],
];

function pointToTriangleDistSq(
  px: number, py: number, pz: number,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
): number {
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const acx = cx - ax, acy = cy - ay, acz = cz - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) return apx * apx + apy * apy + apz * apz;

  const bpx = px - bx, bpy = py - by, bpz = pz - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return bpx * bpx + bpy * bpy + bpz * bpz;

  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    const dx = px - (ax + v * abx), dy = py - (ay + v * aby), dz = pz - (az + v * abz);
    return dx * dx + dy * dy + dz * dz;
  }

  const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return cpx * cpx + cpy * cpy + cpz * cpz;

  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    const dx = px - (ax + w * acx), dy = py - (ay + w * acy), dz = pz - (az + w * acz);
    return dx * dx + dy * dy + dz * dz;
  }

  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && (d4 - d3) >= 0 && (d5 - d6) >= 0) {
    const w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
    const dx = px - (bx + w * (cx - bx)), dy = py - (by + w * (cy - by)), dz = pz - (bz + w * (cz - bz));
    return dx * dx + dy * dy + dz * dz;
  }

  const denom = 1 / (va + vb + vc);
  const v = vb * denom;
  const w = vc * denom;
  const dx = px - (ax + abx * v + acx * w);
  const dy = py - (ay + aby * v + acy * w);
  const dz = pz - (az + abz * v + acz * w);
  return dx * dx + dy * dy + dz * dz;
}

function pointStrictlyInsideMesh(
  px: number, py: number, pz: number,
  P: Float64Array, I: Uint32Array, aabb: Aabb6, eps = 1e-5,
): boolean {
  if (
    px <= aabb[0] + eps || px >= aabb[3] - eps ||
    py <= aabb[1] + eps || py >= aabb[4] - eps ||
    pz <= aabb[2] + eps || pz >= aabb[5] - eps
  ) {
    return false;
  }
  const eps2 = eps * eps;
  for (let k = 0; k < I.length; k += 3) {
    const i0 = I[k] * 3, i1 = I[k + 1] * 3, i2 = I[k + 2] * 3;
    if (pointToTriangleDistSq(px, py, pz, P[i0], P[i0 + 1], P[i0 + 2], P[i1], P[i1 + 1], P[i1 + 2], P[i2], P[i2 + 1], P[i2 + 2]) <= eps2) {
      return false;
    }
  }
  let oddVotes = 0;
  for (const [rx, ry, rz] of PROBE_RAYS) {
    let hits = 0;
    for (let k = 0; k < I.length; k += 3) {
      const i0 = I[k] * 3, i1 = I[k + 1] * 3, i2 = I[k + 2] * 3;
      const ax = P[i0], ay = P[i0 + 1], az = P[i0 + 2];
      const e1x = P[i1] - ax, e1y = P[i1 + 1] - ay, e1z = P[i1 + 2] - az;
      const e2x = P[i2] - ax, e2y = P[i2 + 1] - ay, e2z = P[i2 + 2] - az;
      const hx = ry * e2z - rz * e2y;
      const hy = rz * e2x - rx * e2z;
      const hz = rx * e2y - ry * e2x;
      const det = e1x * hx + e1y * hy + e1z * hz;
      if (Math.abs(det) < 1e-12) continue;
      const inv = 1 / det;
      const sx = px - ax, sy = py - ay, sz = pz - az;
      const u = (sx * hx + sy * hy + sz * hz) * inv;
      if (u < -1e-9 || u > 1 + 1e-9) continue;
      const qx = sy * e1z - sz * e1y;
      const qy = sz * e1x - sx * e1z;
      const qz = sx * e1y - sy * e1x;
      const v = (rx * qx + ry * qy + rz * qz) * inv;
      if (v < -1e-9 || u + v > 1 + 1e-9) continue;
      const t = (e2x * qx + e2y * qy + e2z * qz) * inv;
      if (t > eps) hits += 1;
    }
    if ((hits & 1) === 1) oddVotes += 1;
  }
  return oddVotes >= 2;
}

function segmentStrictlyPiercesTriangle(
  p0x: number, p0y: number, p0z: number,
  p1x: number, p1y: number, p1z: number,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
): boolean {
  const dx = p1x - p0x, dy = p1y - p0y, dz = p1z - p0z;
  const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
  const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
  const hx = dy * e2z - dz * e2y;
  const hy = dz * e2x - dx * e2z;
  const hz = dx * e2y - dy * e2x;
  const det = e1x * hx + e1y * hy + e1z * hz;
  if (Math.abs(det) < 1e-12) return false;
  const inv = 1 / det;
  const sx = p0x - ax, sy = p0y - ay, sz = p0z - az;
  const u = (sx * hx + sy * hy + sz * hz) * inv;
  if (u <= 1e-6 || u >= 1 - 1e-6) return false;
  const qx = sy * e1z - sz * e1y;
  const qy = sz * e1x - sx * e1z;
  const qz = sx * e1y - sy * e1x;
  const v = (dx * qx + dy * qy + dz * qz) * inv;
  if (v <= 1e-6 || u + v >= 1 - 1e-6) return false;
  const t = (e2x * qx + e2y * qy + e2z * qz) * inv;
  return t > 1e-6 && t < 1 - 1e-6;
}

function meshesInterpenetrateStrict(
  pa: Float64Array, ia: Uint32Array, ba: Aabb6,
  pb: Float64Array, ib: Uint32Array, bb: Aabb6,
): boolean {
  const ox0 = Math.max(ba[0], bb[0]);
  const oy0 = Math.max(ba[1], bb[1]);
  const oz0 = Math.max(ba[2], bb[2]);
  const ox1 = Math.min(ba[3], bb[3]);
  const oy1 = Math.min(ba[4], bb[4]);
  const oz1 = Math.min(ba[5], bb[5]);
  if (ox1 - ox0 <= 1e-5 || oy1 - oy0 <= 1e-5 || oz1 - oz0 <= 1e-5) return false;

  // 1. Overlap-AABB deterministic interior probes (catches coplanar-aligned overlaps & containment)
  const fracs = [0.5, 0.25, 0.75];
  for (const fx of fracs) {
    const px = ox0 + fx * (ox1 - ox0);
    for (const fy of fracs) {
      const py = oy0 + fy * (oy1 - oy0);
      for (const fz of fracs) {
        const pz = oz0 + fz * (oz1 - oz0);
        if (
          pointStrictlyInsideMesh(px, py, pz, pa, ia, ba) &&
          pointStrictlyInsideMesh(px, py, pz, pb, ib, bb)
        ) {
          return true;
        }
      }
    }
  }

  // 2. Strict interior edge-triangle piercing in both directions (catches thin rotated intersections)
  const checkPierces = (P1: Float64Array, I1: Uint32Array, P2: Float64Array, I2: Uint32Array): boolean => {
    for (let k = 0; k < I1.length; k += 3) {
      for (let e = 0; e < 3; e++) {
        const v0 = I1[k + e] * 3;
        const v1 = I1[k + ((e + 1) % 3)] * 3;
        const x0 = P1[v0], y0 = P1[v0 + 1], z0 = P1[v0 + 2];
        const x1 = P1[v1], y1 = P1[v1 + 1], z1 = P1[v1 + 2];
        if (
          Math.max(x0, x1) < ox0 || Math.min(x0, x1) > ox1 ||
          Math.max(y0, y1) < oy0 || Math.min(y0, y1) > oy1 ||
          Math.max(z0, z1) < oz0 || Math.min(z0, z1) > oz1
        ) continue;
        for (let m = 0; m < I2.length; m += 3) {
          const j0 = I2[m] * 3, j1 = I2[m + 1] * 3, j2 = I2[m + 2] * 3;
          if (segmentStrictlyPiercesTriangle(
            x0, y0, z0, x1, y1, z1,
            P2[j0], P2[j0 + 1], P2[j0 + 2],
            P2[j1], P2[j1 + 1], P2[j1 + 2],
            P2[j2], P2[j2 + 1], P2[j2 + 2],
          )) {
            return true;
          }
        }
      }
    }
    return false;
  };
  if (checkPierces(pa, ia, pb, ib) || checkPierces(pb, ib, pa, ia)) return true;

  // 3. Inward-offset triangle centroids overlapping the intersection box
  const checkInwardCentroids = (
    Psrc: Float64Array, Isrc: Uint32Array, Bsrc: Aabb6,
    Pdst: Float64Array, Idst: Uint32Array, Bdst: Aabb6,
  ): boolean => {
    const step = Math.min(ox1 - ox0, oy1 - oy0, oz1 - oz0) * 0.05;
    const nudge = Math.max(2e-4, Math.min(0.05, step));
    for (let k = 0; k < Isrc.length; k += 3) {
      const i0 = Isrc[k] * 3, i1 = Isrc[k + 1] * 3, i2 = Isrc[k + 2] * 3;
      const cx = (Psrc[i0] + Psrc[i1] + Psrc[i2]) / 3;
      const cy = (Psrc[i0 + 1] + Psrc[i1 + 1] + Psrc[i2 + 1]) / 3;
      const cz = (Psrc[i0 + 2] + Psrc[i1 + 2] + Psrc[i2 + 2]) / 3;
      if (cx < ox0 - 1e-4 || cx > ox1 + 1e-4 || cy < oy0 - 1e-4 || cy > oy1 + 1e-4 || cz < oz0 - 1e-4 || cz > oz1 + 1e-4) continue;
      const e1x = Psrc[i1] - Psrc[i0], e1y = Psrc[i1 + 1] - Psrc[i0 + 1], e1z = Psrc[i1 + 2] - Psrc[i0 + 2];
      const e2x = Psrc[i2] - Psrc[i0], e2y = Psrc[i2 + 1] - Psrc[i0 + 1], e2z = Psrc[i2 + 2] - Psrc[i0 + 2];
      const nx = e1y * e2z - e1z * e2y;
      const ny = e1z * e2x - e1x * e2z;
      const nz = e1x * e2y - e1y * e2x;
      const nl = Math.hypot(nx, ny, nz);
      if (nl < 1e-12) continue;
      for (const sign of [-1, 1] as const) {
        const px = cx + sign * (nx / nl) * nudge;
        const py = cy + sign * (ny / nl) * nudge;
        const pz = cz + sign * (nz / nl) * nudge;
        if (
          pointStrictlyInsideMesh(px, py, pz, Psrc, Isrc, Bsrc) &&
          pointStrictlyInsideMesh(px, py, pz, Pdst, Idst, Bdst)
        ) {
          return true;
        }
      }
    }
    return false;
  };
  return checkInwardCentroids(pa, ia, ba, pb, ib, bb) || checkInwardCentroids(pb, ib, bb, pa, ia, ba);
}

function makeRefusal(
  code: CooperativeSequenceRefusalCode,
  message: string,
  stepId?: string,
  details?: Readonly<Record<string, unknown>>,
): CooperativeSequenceRefusal {
  return {
    code,
    message,
    ...(stepId ? { stepId } : {}),
    ...(details ? { details } : {}),
  };
}

/**
 * Validates a cooperative task sequence for schema integrity, finite numbers, unique IDs,
 * DAG acyclicity, prerequisite ordering, signal ordering, and timing/synchronization consistency.
 */
export function validateCooperativeSequence(
  sequence: CooperativeTaskSequence,
  options?: { readonly allowConcurrentIndependentSteps?: boolean },
): CooperativeSequenceValidationResult {
  const emptySchedule: Record<string, { readonly startSec: number; readonly endSec: number }> = {};
  if (!sequence || typeof sequence !== 'object' || Array.isArray(sequence)) {
    return { ok: false, refusal: makeRefusal(COOPERATIVE_SEQUENCE_REFUSAL_CODES.INVALID_SEQUENCE, 'sequence must be an object'), stepCount: 0, robots: [], schedule: emptySchedule };
  }
  if (!isSafeId(sequence.id)) {
    return { ok: false, refusal: makeRefusal(COOPERATIVE_SEQUENCE_REFUSAL_CODES.INVALID_SEQUENCE, 'sequence.id must be a non-empty non-reserved string'), stepCount: 0, robots: [], schedule: emptySchedule };
  }
  if (!Array.isArray(sequence.steps) || sequence.steps.length === 0) {
    return { ok: false, refusal: makeRefusal(COOPERATIVE_SEQUENCE_REFUSAL_CODES.INVALID_SEQUENCE, 'sequence.steps must be a non-empty array'), stepCount: 0, robots: [], schedule: emptySchedule };
  }

  if (sequence.robots !== undefined) {
    if (!Array.isArray(sequence.robots)) {
      return { ok: false, refusal: makeRefusal(COOPERATIVE_SEQUENCE_REFUSAL_CODES.INVALID_SEQUENCE, 'sequence.robots must be an array of valid robot ids'), stepCount: sequence.steps.length, robots: [], schedule: emptySchedule };
    }
    for (let i = 0; i < sequence.robots.length; i++) {
      if (!isSafeId(sequence.robots[i])) {
        return { ok: false, refusal: makeRefusal(COOPERATIVE_SEQUENCE_REFUSAL_CODES.INVALID_SEQUENCE, `sequence.robots[${i}] must be a non-empty non-reserved string`), stepCount: sequence.steps.length, robots: [], schedule: emptySchedule };
      }
    }
  }
  const declaredRobots = sequence.robots
    ? new Set(sequence.robots.map(r => r.trim()))
    : null;
  const stepIndex = new Map<string, number>();
  const stepById = new Map<string, CooperativeTaskStep>();
  const usedRobots = new Set<string>();

  // Pass 1: per-step schema, finite numbers, unique IDs
  for (let idx = 0; idx < sequence.steps.length; idx++) {
    const step = sequence.steps[idx];
    if (!isPlainObject(step)) {
      return { ok: false, refusal: makeRefusal(COOPERATIVE_SEQUENCE_REFUSAL_CODES.INVALID_SEQUENCE, `step[${idx}] must be an object`), stepCount: sequence.steps.length, robots: [], schedule: emptySchedule };
    }
    if (!isSafeId(step.id)) {
      return { ok: false, refusal: makeRefusal(COOPERATIVE_SEQUENCE_REFUSAL_CODES.INVALID_SEQUENCE, `step[${idx}].id must be a non-empty non-reserved string`), stepCount: sequence.steps.length, robots: [], schedule: emptySchedule };
    }
    if (stepIndex.has(step.id)) {
      return { ok: false, refusal: makeRefusal(COOPERATIVE_SEQUENCE_REFUSAL_CODES.DUPLICATE_STEP_ID, `Duplicate step id "${step.id}"`, step.id), stepCount: sequence.steps.length, robots: [], schedule: emptySchedule };
    }
    if (!isSafeId(step.robot)) {
      return { ok: false, refusal: makeRefusal(COOPERATIVE_SEQUENCE_REFUSAL_CODES.INVALID_SEQUENCE, `step "${step.id}" requires a valid robot id`, step.id), stepCount: sequence.steps.length, robots: [], schedule: emptySchedule };
    }
    if (declaredRobots && !declaredRobots.has(step.robot)) {
      return { ok: false, refusal: makeRefusal(COOPERATIVE_SEQUENCE_REFUSAL_CODES.UNKNOWN_ROBOT, `step "${step.id}" references undeclared robot "${step.robot}"`, step.id, { robot: step.robot }), stepCount: sequence.steps.length, robots: [...declaredRobots], schedule: emptySchedule };
    }
    if (step.tool !== undefined && !isSafeId(step.tool)) {
      return { ok: false, refusal: makeRefusal(COOPERATIVE_SEQUENCE_REFUSAL_CODES.INVALID_SEQUENCE, `step "${step.id}" has invalid tool id`, step.id), stepCount: sequence.steps.length, robots: [], schedule: emptySchedule };
    }
    if (step.motion !== undefined && !isSafeId(step.motion)) {
      return { ok: false, refusal: makeRefusal(COOPERATIVE_SEQUENCE_REFUSAL_CODES.INVALID_SEQUENCE, `step "${step.id}".motion must be a non-empty non-reserved string`, step.id), stepCount: sequence.steps.length, robots: [], schedule: emptySchedule };
    }
    if (step.dependsOn !== undefined) {
      if (!Array.isArray(step.dependsOn)) {
        return { ok: false, refusal: makeRefusal(COOPERATIVE_SEQUENCE_REFUSAL_CODES.INVALID_SEQUENCE, `step "${step.id}".dependsOn must be an array of step ids`, step.id), stepCount: sequence.steps.length, robots: [], schedule: emptySchedule };
      }
      for (const dep of step.dependsOn) {
        if (!isSafeId(dep)) {
          return { ok: false, refusal: makeRefusal(COOPERATIVE_SEQUENCE_REFUSAL_CODES.INVALID_SEQUENCE, `step "${step.id}".dependsOn contains invalid step id`, step.id), stepCount: sequence.steps.length, robots: [], schedule: emptySchedule };
        }
      }
    }
    if (step.startTimeSec !== undefined && (!isFiniteNum(step.startTimeSec) || step.startTimeSec < 0)) {
      return { ok: false, refusal: makeRefusal(COOPERATIVE_SEQUENCE_REFUSAL_CODES.NON_FINITE_VALUE, `step "${step.id}".startTimeSec must be a finite number >= 0`, step.id), stepCount: sequence.steps.length, robots: [], schedule: emptySchedule };
    }
    if (step.durationSec !== undefined && (!isFiniteNum(step.durationSec) || step.durationSec <= 0)) {
      return { ok: false, refusal: makeRefusal(COOPERATIVE_SEQUENCE_REFUSAL_CODES.NON_FINITE_VALUE, `step "${step.id}".durationSec must be a finite number > 0`, step.id), stepCount: sequence.steps.length, robots: [], schedule: emptySchedule };
    }
    if (step.joints !== undefined) {
      if (!isPlainObject(step.joints)) {
        return { ok: false, refusal: makeRefusal(COOPERATIVE_SEQUENCE_REFUSAL_CODES.INVALID_SEQUENCE, `step "${step.id}".joints must be a key->number map`, step.id), stepCount: sequence.steps.length, robots: [], schedule: emptySchedule };
      }
      for (const jk of Object.keys(step.joints)) {
        if (!isSafeId(jk)) {
          return { ok: false, refusal: makeRefusal(COOPERATIVE_SEQUENCE_REFUSAL_CODES.INVALID_SEQUENCE, `step "${step.id}".joints contains invalid or reserved key "${jk}"`, step.id), stepCount: sequence.steps.length, robots: [], schedule: emptySchedule };
        }
        if (!isFiniteNum(step.joints[jk])) {
          return { ok: false, refusal: makeRefusal(COOPERATIVE_SEQUENCE_REFUSAL_CODES.NON_FINITE_VALUE, `step "${step.id}".joints["${jk}"] must be finite`, step.id), stepCount: sequence.steps.length, robots: [], schedule: emptySchedule };
        }
      }
    }
    for (const [label, pose] of [['targetPose', step.targetPose], ['commandPose', step.commandPose]] as const) {
      if (pose === undefined) continue;
      if (!isPlainObject(pose) || !isFiniteVec3(pose.position)) {
        return { ok: false, refusal: makeRefusal(COOPERATIVE_SEQUENCE_REFUSAL_CODES.NON_FINITE_VALUE, `step "${step.id}".${label}.position must be [x, y, z] finite numbers`, step.id), stepCount: sequence.steps.length, robots: [], schedule: emptySchedule };
      }
      if (pose.rotationDeg !== undefined && !isFiniteVec3(pose.rotationDeg)) {
        return { ok: false, refusal: makeRefusal(COOPERATIVE_SEQUENCE_REFUSAL_CODES.NON_FINITE_VALUE, `step "${step.id}".${label}.rotationDeg must be [rx, ry, rz] finite numbers`, step.id), stepCount: sequence.steps.length, robots: [], schedule: emptySchedule };
      }
    }
    if (step.criteria !== undefined) {
      if (!isPlainObject(step.criteria)) {
        return { ok: false, refusal: makeRefusal(COOPERATIVE_SEQUENCE_REFUSAL_CODES.INVALID_SEQUENCE, `step "${step.id}".criteria must be an object`, step.id), stepCount: sequence.steps.length, robots: [], schedule: emptySchedule };
      }
      const c = step.criteria;
      for (const [k, v] of [
        ['maxPositionErrorMm', c.maxPositionErrorMm],
        ['maxOrientationErrorDeg', c.maxOrientationErrorDeg],
        ['minClearanceMm', c.minClearanceMm],
        ['minGraspSafetyMargin', c.minGraspSafetyMargin],
      ] as const) {
        if (v !== undefined && (!isFiniteNum(v) || v < 0)) {
          return { ok: false, refusal: makeRefusal(COOPERATIVE_SEQUENCE_REFUSAL_CODES.NON_FINITE_VALUE, `step "${step.id}".criteria.${k} must be a finite number >= 0`, step.id), stepCount: sequence.steps.length, robots: [], schedule: emptySchedule };
        }
      }
    }
    if (step.sync !== undefined) {
      if (!isPlainObject(step.sync)) {
        return { ok: false, refusal: makeRefusal(COOPERATIVE_SEQUENCE_REFUSAL_CODES.INVALID_SEQUENCE, `step "${step.id}".sync must be an object`, step.id), stepCount: sequence.steps.length, robots: [], schedule: emptySchedule };
      }
      if (step.sync.waitForSignals !== undefined) {
        if (!Array.isArray(step.sync.waitForSignals)) {
          return { ok: false, refusal: makeRefusal(COOPERATIVE_SEQUENCE_REFUSAL_CODES.INVALID_SEQUENCE, `step "${step.id}".sync.waitForSignals must be an array of signal names`, step.id), stepCount: sequence.steps.length, robots: [], schedule: emptySchedule };
        }
        for (const sig of step.sync.waitForSignals) {
          if (!isSafeId(sig)) {
            return { ok: false, refusal: makeRefusal(COOPERATIVE_SEQUENCE_REFUSAL_CODES.INVALID_SEQUENCE, `step "${step.id}".sync.waitForSignals contains invalid signal name`, step.id), stepCount: sequence.steps.length, robots: [], schedule: emptySchedule };
          }
        }
      }
      if (step.sync.emitSignals !== undefined) {
        if (!Array.isArray(step.sync.emitSignals)) {
          return { ok: false, refusal: makeRefusal(COOPERATIVE_SEQUENCE_REFUSAL_CODES.INVALID_SEQUENCE, `step "${step.id}".sync.emitSignals must be an array of signal names`, step.id), stepCount: sequence.steps.length, robots: [], schedule: emptySchedule };
        }
        for (const sig of step.sync.emitSignals) {
          if (!isSafeId(sig)) {
            return { ok: false, refusal: makeRefusal(COOPERATIVE_SEQUENCE_REFUSAL_CODES.INVALID_SEQUENCE, `step "${step.id}".sync.emitSignals contains invalid signal name`, step.id), stepCount: sequence.steps.length, robots: [], schedule: emptySchedule };
          }
        }
      }
      if (step.sync.barrier !== undefined && !isSafeId(step.sync.barrier)) {
        return { ok: false, refusal: makeRefusal(COOPERATIVE_SEQUENCE_REFUSAL_CODES.INVALID_SEQUENCE, `step "${step.id}".sync.barrier must be a non-empty non-reserved string`, step.id), stepCount: sequence.steps.length, robots: [], schedule: emptySchedule };
      }
    }
    if (step.graspEvents !== undefined) {
      if (!Array.isArray(step.graspEvents)) {
        return { ok: false, refusal: makeRefusal(COOPERATIVE_SEQUENCE_REFUSAL_CODES.INVALID_GRASP_PARAM, `step "${step.id}".graspEvents must be an array`, step.id), stepCount: sequence.steps.length, robots: [], schedule: emptySchedule };
      }
      for (const ge of step.graspEvents) {
        if (!isPlainObject(ge)) {
          return { ok: false, refusal: makeRefusal(COOPERATIVE_SEQUENCE_REFUSAL_CODES.INVALID_GRASP_PARAM, `step "${step.id}": each grasp event must be an object`, step.id), stepCount: sequence.steps.length, robots: [], schedule: emptySchedule };
        }
        if (ge.action !== 'attach' && ge.action !== 'detach') {
          return { ok: false, refusal: makeRefusal(COOPERATIVE_SEQUENCE_REFUSAL_CODES.INVALID_GRASP_PARAM, `step "${step.id}": grasp action must be "attach" or "detach"`, step.id), stepCount: sequence.steps.length, robots: [], schedule: emptySchedule };
        }
        if (!isSafeId(ge.part)) {
          return { ok: false, refusal: makeRefusal(COOPERATIVE_SEQUENCE_REFUSAL_CODES.INVALID_GRASP_PARAM, `step "${step.id}": grasp event requires a valid part id`, step.id), stepCount: sequence.steps.length, robots: [], schedule: emptySchedule };
        }
        if (ge.gripper !== undefined && !isSafeId(ge.gripper)) {
          return { ok: false, refusal: makeRefusal(COOPERATIVE_SEQUENCE_REFUSAL_CODES.INVALID_GRASP_PARAM, `step "${step.id}": grasp event has invalid gripper id`, step.id), stepCount: sequence.steps.length, robots: [], schedule: emptySchedule };
        }
        if (ge.gripForceN !== undefined && (!isFiniteNum(ge.gripForceN) || ge.gripForceN <= 0)) {
          return { ok: false, refusal: makeRefusal(COOPERATIVE_SEQUENCE_REFUSAL_CODES.INVALID_GRASP_PARAM, `step "${step.id}": gripForceN must be a finite number > 0`, step.id), stepCount: sequence.steps.length, robots: [], schedule: emptySchedule };
        }
        if (ge.partMassKg !== undefined && (!isFiniteNum(ge.partMassKg) || ge.partMassKg < 0)) {
          return { ok: false, refusal: makeRefusal(COOPERATIVE_SEQUENCE_REFUSAL_CODES.INVALID_GRASP_PARAM, `step "${step.id}": partMassKg must be a finite number >= 0`, step.id), stepCount: sequence.steps.length, robots: [], schedule: emptySchedule };
        }
        if (ge.frictionCoeff !== undefined && (!isFiniteNum(ge.frictionCoeff) || ge.frictionCoeff <= 0)) {
          return { ok: false, refusal: makeRefusal(COOPERATIVE_SEQUENCE_REFUSAL_CODES.INVALID_GRASP_PARAM, `step "${step.id}": frictionCoeff must be a finite number > 0`, step.id), stepCount: sequence.steps.length, robots: [], schedule: emptySchedule };
        }
        if (ge.peakAccelMs2 !== undefined && (!isFiniteNum(ge.peakAccelMs2) || ge.peakAccelMs2 < 0)) {
          return { ok: false, refusal: makeRefusal(COOPERATIVE_SEQUENCE_REFUSAL_CODES.INVALID_GRASP_PARAM, `step "${step.id}": peakAccelMs2 must be a finite number >= 0`, step.id), stepCount: sequence.steps.length, robots: [], schedule: emptySchedule };
        }
        if (ge.minSafetyMargin !== undefined && (!isFiniteNum(ge.minSafetyMargin) || ge.minSafetyMargin <= 0)) {
          return { ok: false, refusal: makeRefusal(COOPERATIVE_SEQUENCE_REFUSAL_CODES.INVALID_GRASP_PARAM, `step "${step.id}": minSafetyMargin must be a finite number > 0`, step.id), stepCount: sequence.steps.length, robots: [], schedule: emptySchedule };
        }
      }
    }
    stepIndex.set(step.id, idx);
    stepById.set(step.id, step);
    usedRobots.add(step.robot);
  }

  // Pass 2: unknown dependencies & cycle detection (3-color DFS)
  for (const step of sequence.steps) {
    for (const dep of step.dependsOn ?? []) {
      if (!stepIndex.has(dep)) {
        return {
          ok: false,
          refusal: makeRefusal(
            COOPERATIVE_SEQUENCE_REFUSAL_CODES.UNKNOWN_DEPENDENCY,
            `Step "${step.id}" depends on unknown prerequisite step "${dep}"`,
            step.id,
            { dependency: dep },
          ),
          stepCount: sequence.steps.length,
          robots: [...usedRobots],
          schedule: emptySchedule,
        };
      }
    }
  }

  const color = new Map<string, 0 | 1 | 2>();
  const stack: string[] = [];
  const dfsCycle = (id: string): string[] | null => {
    color.set(id, 1);
    stack.push(id);
    const s = stepById.get(id)!;
    for (const dep of s.dependsOn ?? []) {
      const c = color.get(dep) ?? 0;
      if (c === 1) {
        const at = stack.indexOf(dep);
        return [...stack.slice(at), dep];
      }
      if (c === 0) {
        const found = dfsCycle(dep);
        if (found) return found;
      }
    }
    stack.pop();
    color.set(id, 2);
    return null;
  };
  for (const step of sequence.steps) {
    if ((color.get(step.id) ?? 0) === 0) {
      const cycle = dfsCycle(step.id);
      if (cycle) {
        return {
          ok: false,
          refusal: makeRefusal(
            COOPERATIVE_SEQUENCE_REFUSAL_CODES.DEPENDENCY_CYCLE,
            `Cyclic step dependency detected: ${cycle.join(' -> ')}`,
            cycle[0],
            { cycle },
          ),
          stepCount: sequence.steps.length,
          robots: [...usedRobots],
          schedule: emptySchedule,
        };
      }
    }
  }

  // Pass 3: declared step order must satisfy all `dependsOn` prerequisites
  for (let idx = 0; idx < sequence.steps.length; idx++) {
    const step = sequence.steps[idx];
    for (const dep of step.dependsOn ?? []) {
      const depIdx = stepIndex.get(dep)!;
      if (depIdx >= idx) {
        return {
          ok: false,
          refusal: makeRefusal(
            COOPERATIVE_SEQUENCE_REFUSAL_CODES.PREREQUISITE_ORDER_VIOLATION,
            `Step "${step.id}" (index ${idx}) requires prerequisite "${dep}" (index ${depIdx}) to appear earlier in the sequence`,
            step.id,
            { stepIndex: idx, prerequisiteId: dep, prerequisiteIndex: depIdx },
          ),
          stepCount: sequence.steps.length,
          robots: [...usedRobots],
          schedule: emptySchedule,
        };
      }
    }
  }

  // Pass 4: inter-robot wait/signal consistency
  const signalEmitters = new Map<string, number[]>();
  for (let idx = 0; idx < sequence.steps.length; idx++) {
    for (const sig of sequence.steps[idx].sync?.emitSignals ?? []) {
      if (!isSafeId(sig)) {
        return { ok: false, refusal: makeRefusal(COOPERATIVE_SEQUENCE_REFUSAL_CODES.INVALID_SEQUENCE, `step "${sequence.steps[idx].id}" has invalid signal name`, sequence.steps[idx].id), stepCount: sequence.steps.length, robots: [...usedRobots], schedule: emptySchedule };
      }
      const list = signalEmitters.get(sig) ?? [];
      list.push(idx);
      signalEmitters.set(sig, list);
    }
  }
  for (let idx = 0; idx < sequence.steps.length; idx++) {
    const step = sequence.steps[idx];
    for (const sig of step.sync?.waitForSignals ?? []) {
      const emitters = signalEmitters.get(sig);
      if (!emitters || emitters.length === 0) {
        return {
          ok: false,
          refusal: makeRefusal(
            COOPERATIVE_SEQUENCE_REFUSAL_CODES.UNSATISFIED_SIGNAL,
            `Step "${step.id}" waits for signal "${sig}" which is never emitted by any step`,
            step.id,
            { signal: sig },
          ),
          stepCount: sequence.steps.length,
          robots: [...usedRobots],
          schedule: emptySchedule,
        };
      }
      if (!emitters.some(eIdx => eIdx < idx)) {
        return {
          ok: false,
          refusal: makeRefusal(
            COOPERATIVE_SEQUENCE_REFUSAL_CODES.SIGNAL_ORDER_VIOLATION,
            `Step "${step.id}" (index ${idx}) waits for signal "${sig}" which is only emitted later (step "${sequence.steps[emitters[0]].id}", index ${emitters[0]})`,
            step.id,
            { signal: sig, stepIndex: idx, firstEmitterId: sequence.steps[emitters[0]].id, firstEmitterIndex: emitters[0] },
          ),
          stepCount: sequence.steps.length,
          robots: [...usedRobots],
          schedule: emptySchedule,
        };
      }
    }
  }

  // Pass 5: build deterministic execution schedule and check timing/sync races
  const hasExplicitTimes = sequence.steps.some(s => s.startTimeSec !== undefined);
  const allowConcurrent = options?.allowConcurrentIndependentSteps === true || hasExplicitTimes;
  const schedule: Record<string, { readonly startSec: number; readonly endSec: number }> = Object.create(null);
  const lastRobotEnd = new Map<string, { readonly stepId: string; readonly endSec: number }>();
  let seqCursor = 0;

  for (let idx = 0; idx < sequence.steps.length; idx++) {
    const step = sequence.steps[idx];
    const dur = step.durationSec ?? DEFAULT_STEP_DURATION_SEC;

    // Earliest allowed start from dependencies & signals
    let minAllowedStart = 0;
    let blockingPrereq: { id: string; endSec: number; kind: 'dependsOn' | 'signal'; signal?: string } | null = null;

    for (const dep of step.dependsOn ?? []) {
      const depWin = schedule[dep];
      if (depWin && depWin.endSec > minAllowedStart) {
        minAllowedStart = depWin.endSec;
        blockingPrereq = { id: dep, endSec: depWin.endSec, kind: 'dependsOn' };
      }
    }
    for (const sig of step.sync?.waitForSignals ?? []) {
      const earlierEmitters = (signalEmitters.get(sig) ?? []).filter(eIdx => eIdx < idx);
      let sigReadyAt = Infinity;
      let emitterId = '';
      for (const eIdx of earlierEmitters) {
        const eid = sequence.steps[eIdx].id;
        const end = schedule[eid].endSec;
        if (end < sigReadyAt) {
          sigReadyAt = end;
          emitterId = eid;
        }
      }
      if (Number.isFinite(sigReadyAt) && sigReadyAt > minAllowedStart) {
        minAllowedStart = sigReadyAt;
        blockingPrereq = { id: emitterId, endSec: sigReadyAt, kind: 'signal', signal: sig };
      }
    }

    const prevRobot = lastRobotEnd.get(step.robot);
    let startSec: number;
    if (step.startTimeSec !== undefined) {
      startSec = step.startTimeSec;
      if (blockingPrereq && startSec < blockingPrereq.endSec - 1e-9) {
        return {
          ok: false,
          refusal: makeRefusal(
            COOPERATIVE_SEQUENCE_REFUSAL_CODES.SYNC_RACE_VIOLATION,
            `Step "${step.id}" starts at ${startSec}s before prerequisite ${blockingPrereq.kind === 'signal' ? `signal "${blockingPrereq.signal}" from ` : ''}step "${blockingPrereq.id}" completes at ${blockingPrereq.endSec}s`,
            step.id,
            {
              startTimeSec: startSec,
              requiredAfterSec: blockingPrereq.endSec,
              prerequisiteId: blockingPrereq.id,
              ...(blockingPrereq.signal ? { signal: blockingPrereq.signal } : {}),
            },
          ),
          stepCount: sequence.steps.length,
          robots: [...usedRobots],
          schedule: emptySchedule,
        };
      }
      if (prevRobot && startSec < prevRobot.endSec - 1e-9) {
        return {
          ok: false,
          refusal: makeRefusal(
            COOPERATIVE_SEQUENCE_REFUSAL_CODES.ROBOT_TIME_OVERLAP,
            `Robot "${step.robot}" step "${step.id}" starts at ${startSec}s while prior step "${prevRobot.stepId}" runs until ${prevRobot.endSec}s`,
            step.id,
            { robot: step.robot, startTimeSec: startSec, previousStepId: prevRobot.stepId, previousEndSec: prevRobot.endSec },
          ),
          stepCount: sequence.steps.length,
          robots: [...usedRobots],
          schedule: emptySchedule,
        };
      }
    } else if (allowConcurrent) {
      startSec = Math.max(minAllowedStart, prevRobot ? prevRobot.endSec : 0);
    } else {
      startSec = Math.max(seqCursor, minAllowedStart, prevRobot ? prevRobot.endSec : 0);
    }

    const endSec = round6(startSec + dur);
    schedule[step.id] = { startSec: round6(startSec), endSec };
    lastRobotEnd.set(step.robot, { stepId: step.id, endSec });
    seqCursor = Math.max(seqCursor, endSec);
  }

  return {
    ok: true,
    stepCount: sequence.steps.length,
    robots: [...usedRobots],
    schedule,
  };
}

/**
 * Validates and persists a cooperative task sequence inside `doc.robot.cooperativeSequences`
 * without mutating the input document.
 */
export function declareCooperativeSequence(
  doc: StudioDoc,
  sequence: CooperativeTaskSequence,
): { readonly ok: true; readonly doc: StudioDoc; readonly sequence: CooperativeTaskSequence } | { readonly ok: false; readonly refusal: CooperativeSequenceRefusal } {
  const checked = validateCooperativeSequence(sequence);
  if (!checked.ok || checked.refusal) {
    return { ok: false, refusal: checked.refusal! };
  }
  const existingRobot = readRobot(doc.robot);
  const existingList = existingRobot.cooperativeSequences ?? [];
  const normalized: CooperativeTaskSequence = {
    version: 1,
    id: sequence.id.trim(),
    ...(sequence.name ? { name: sequence.name } : {}),
    ...(sequence.description ? { description: sequence.description } : {}),
    ...(sequence.robots ? { robots: [...sequence.robots] } : {}),
    steps: sequence.steps.map(s => ({ ...s })),
  };
  const nextList = [
    ...existingList.filter(s => s.id !== normalized.id),
    normalized,
  ];
  const nextDoc: StudioDoc = {
    ...doc,
    robot: {
      ...existingRobot,
      cooperativeSequences: nextList,
    },
  };
  return { ok: true, doc: nextDoc, sequence: normalized };
}

interface RuntimeRobotState {
  readonly spec: CooperativeRobotSpec;
  readonly toolId: string;
  readonly mesh: SolidMesh | null;
  readonly linkMeshes: Map<string, SolidMesh>;
  currentPose: RigidPose;
  currentJoints: Record<string, number>;
}

interface RuntimePartState {
  readonly spec: CooperativePartSpec;
  readonly mesh: SolidMesh | null;
  readonly initialPose: RigidPose;
  currentPose: RigidPose;
  readonly holds: Map<string, ActiveGraspHold>; // keyed by gripper ID
}

interface RuntimeObstacleState {
  readonly id: string;
  readonly mesh: SolidMesh;
  readonly worldPositions: Float64Array;
  readonly aabb: Aabb6;
}

interface StepMotionPlan {
  readonly step: CooperativeTaskStep;
  readonly index: number;
  readonly startSec: number;
  readonly endSec: number;
  readonly robotId: string;
  readonly toolId: string;
  readonly startPose: RigidPose;
  readonly endPose: RigidPose;
  readonly startJoints: Record<string, number>;
  readonly endJoints: Record<string, number>;
  readonly jointLimitExceeded: string[];
  readonly evalAt: (s: number) => { readonly toolPose: RigidPose; readonly linkPoses: Map<string, RigidPose> };
}

interface PartTimelineSegment {
  readonly kind: 'static' | 'held';
  readonly t0: number;
  t1: number;
  readonly staticPose?: RigidPose;
  readonly holds: readonly ActiveGraspHold[];
}

function evaluateRobotTreeAt(
  spec: CooperativeRobotSpec,
  jointValuesDegOrMm: Readonly<Record<string, number>>,
  targetFrame?: string,
): { readonly toolPose: RigidPose; readonly linkPoses: Map<string, RigidPose>; readonly outOfLimits: string[] } {
  const tree = spec.tree!;
  const byKey = new Map(tree.joints.map(j => [j.key, j]));
  const radQ = Object.create(null) as Record<string, number>;
  for (const k of Object.keys(jointValuesDegOrMm)) {
    if (!isSafeId(k)) continue;
    const v = jointValuesDegOrMm[k];
    const j = byKey.get(k);
    radQ[k] = j && (j.type === 'revolute' || j.type === 'continuous') ? v * DEG_TO_RAD : v;
  }
  const fk = forwardKinematics(tree, radQ);
  const linkPoses = new Map<string, RigidPose>();
  for (const [linkId, m] of fk.motions.entries()) {
    linkPoses.set(linkId, poseFromFk(m));
  }
  const frames = framePoses(tree, fk.motions);
  const wantedFrame = targetFrame ?? spec.tool;
  let toolPose: RigidPose | undefined;
  if (wantedFrame && frames.has(wantedFrame)) {
    const fp = frames.get(wantedFrame)!;
    toolPose = { R: Float64Array.from(fp.R), t: Float64Array.from(fp.o) };
  } else if (wantedFrame && linkPoses.has(wantedFrame)) {
    toolPose = linkPoses.get(wantedFrame)!;
  } else {
    const lastLink = tree.links[tree.links.length - 1];
    toolPose = (lastLink && linkPoses.get(lastLink.id)) ?? identityPose();
  }
  return { toolPose, linkPoses, outOfLimits: fk.outOfLimits };
}

function evaluateGraspMargin(
  part: string,
  gripper: string,
  action: 'attach' | 'detach' | 'hold',
  gripForceN: number | undefined,
  partMassKg: number | undefined,
  frictionCoeff: number,
  peakAccelMs2: number,
  requiredMargin: number,
): CooperativeGraspDiagnostic {
  if (gripForceN === undefined || partMassKg === undefined) {
    return { part, gripper, action, ok: true };
  }
  const requiredForceN = partMassKg * (GRAVITY_MS2 + peakAccelMs2);
  const capacityForceN = gripForceN * frictionCoeff;
  const achievedMargin = requiredForceN <= 1e-12 ? Infinity : capacityForceN / requiredForceN;
  const ok = achievedMargin >= requiredMargin - 1e-9;
  return {
    part,
    gripper,
    action,
    ok,
    gripForceN: round6(gripForceN),
    partMassKg: round6(partMassKg),
    frictionCoeff: round6(frictionCoeff),
    peakAccelMs2: round6(peakAccelMs2),
    requiredForceN: round6(requiredForceN),
    capacityForceN: round6(capacityForceN),
    achievedMargin: Number.isFinite(achievedMargin) ? round6(achievedMargin) : Infinity,
    requiredMargin: round6(requiredMargin),
    ...(!ok
      ? {
          reason: `Grasp safety margin ${round6(achievedMargin)} < required ${round6(requiredMargin)} (capacity ${round6(capacityForceN)} N vs required load ${round6(requiredForceN)} N for ${partMassKg} kg part)`,
        }
      : {}),
  };
}

function snapshotAttachedParts(parts: ReadonlyMap<string, RuntimePartState>): Record<string, readonly string[]> {
  const out: Record<string, readonly string[]> = {};
  for (const [partId, st] of parts.entries()) {
    if (st.holds.size > 0) {
      out[partId] = [...st.holds.keys()].sort();
    }
  }
  return out;
}

/**
 * Verifies a multi-robot cooperative task sequence via time-coupled kinematic replay,
 * rigid SE(3) grasp attachment tracking, quasi-static grasp margin diagnostics, and
 * exact 3D mesh clearance / solid interpenetration checking (#4910).
 */
export function verifyCooperativeSequence(
  sequence: CooperativeTaskSequence,
  workcell: CooperativeWorkcellSpec,
  options: CooperativeSequenceVerifyOptions = {},
): CooperativeSequenceVerificationReport {
  const seqId = typeof sequence?.id === 'string' && sequence.id.trim() ? sequence.id.trim() : 'unknown';
  const refusedReport = (refusal: CooperativeSequenceRefusal): CooperativeSequenceVerificationReport => ({
    schema: COOPERATIVE_SEQUENCE_REPORT_SCHEMA,
    version: COOPERATIVE_SEQUENCE_REPORT_VERSION,
    sequenceId: seqId,
    ok: false,
    status: 'REFUSED',
    refusal,
    totalDurationSec: 0,
    passedSteps: 0,
    failedSteps: 0,
    firstFailedStepId: refusal.stepId ?? null,
    stepVerdicts: [],
    finalAttachedParts: {},
    emittedSignals: [],
  });

  if (options !== undefined && !isPlainObject(options)) {
    return refusedReport(makeRefusal(COOPERATIVE_SEQUENCE_REFUSAL_CODES.INVALID_SEQUENCE, 'options must be an object when provided'));
  }
  if (options.samplesPerStep !== undefined) {
    if (
      typeof options.samplesPerStep !== 'number' ||
      !Number.isFinite(options.samplesPerStep) ||
      !Number.isInteger(options.samplesPerStep) ||
      options.samplesPerStep < 2 ||
      options.samplesPerStep > 256
    ) {
      return refusedReport(
        makeRefusal(
          COOPERATIVE_SEQUENCE_REFUSAL_CODES.NON_FINITE_VALUE,
          `options.samplesPerStep must be a finite integer between 2 and 256 (got ${String(options.samplesPerStep)})`,
        ),
      );
    }
  }
  if (options.handoffConsistencyTolMm !== undefined) {
    if (!isFiniteNum(options.handoffConsistencyTolMm) || options.handoffConsistencyTolMm <= 0) {
      return refusedReport(
        makeRefusal(
          COOPERATIVE_SEQUENCE_REFUSAL_CODES.NON_FINITE_VALUE,
          `options.handoffConsistencyTolMm must be a finite number > 0 (got ${String(options.handoffConsistencyTolMm)})`,
        ),
      );
    }
  }

  const validated = validateCooperativeSequence(sequence, {
    allowConcurrentIndependentSteps: options.allowConcurrentIndependentSteps,
  });
  if (!validated.ok || validated.refusal) {
    return refusedReport(validated.refusal!);
  }

  if (!isPlainObject(workcell)) {
    return refusedReport(makeRefusal(COOPERATIVE_SEQUENCE_REFUSAL_CODES.INVALID_SEQUENCE, 'workcell must be an object'));
  }
  if (!Array.isArray(workcell.robots)) {
    return refusedReport(makeRefusal(COOPERATIVE_SEQUENCE_REFUSAL_CODES.INVALID_SEQUENCE, 'workcell.robots must be an array'));
  }
  if (workcell.parts !== undefined && !Array.isArray(workcell.parts)) {
    return refusedReport(makeRefusal(COOPERATIVE_SEQUENCE_REFUSAL_CODES.INVALID_SEQUENCE, 'workcell.parts must be an array when provided'));
  }
  if (workcell.obstacles !== undefined && !Array.isArray(workcell.obstacles)) {
    return refusedReport(makeRefusal(COOPERATIVE_SEQUENCE_REFUSAL_CODES.INVALID_SEQUENCE, 'workcell.obstacles must be an array when provided'));
  }

  const samplesPerStep = options.samplesPerStep ?? DEFAULT_SAMPLES_PER_STEP;
  const handoffTolMm = options.handoffConsistencyTolMm ?? DEFAULT_HANDOFF_TOL_MM;

  // Initialize runtime workcell objects with strict structural & finite-input validation
  const robots = new Map<string, RuntimeRobotState>();
  for (let ri = 0; ri < workcell.robots.length; ri++) {
    const rSpec = workcell.robots[ri];
    if (!isPlainObject(rSpec)) {
      return refusedReport(makeRefusal(COOPERATIVE_SEQUENCE_REFUSAL_CODES.INVALID_SEQUENCE, `workcell.robots[${ri}] must be an object`));
    }
    if (!isSafeId(rSpec.id)) {
      return refusedReport(makeRefusal(COOPERATIVE_SEQUENCE_REFUSAL_CODES.INVALID_SEQUENCE, 'Workcell robot id must be a non-empty non-reserved string'));
    }
    if (rSpec.tool !== undefined && !isSafeId(rSpec.tool)) {
      return refusedReport(makeRefusal(COOPERATIVE_SEQUENCE_REFUSAL_CODES.INVALID_SEQUENCE, `Robot "${rSpec.id}".tool must be a valid non-reserved string`));
    }
    if (rSpec.initialPose !== undefined) {
      if (!isPlainObject(rSpec.initialPose) || !isFiniteVec3(rSpec.initialPose.position) || (rSpec.initialPose.rotationDeg !== undefined && !isFiniteVec3(rSpec.initialPose.rotationDeg))) {
        return refusedReport(makeRefusal(COOPERATIVE_SEQUENCE_REFUSAL_CODES.NON_FINITE_VALUE, `Robot "${rSpec.id}" initialPose must contain finite numbers`));
      }
    }
    const initJoints = Object.create(null) as Record<string, number>;
    if (rSpec.initialJoints !== undefined) {
      if (!isPlainObject(rSpec.initialJoints)) {
        return refusedReport(makeRefusal(COOPERATIVE_SEQUENCE_REFUSAL_CODES.INVALID_SEQUENCE, `Robot "${rSpec.id}".initialJoints must be an object`));
      }
      for (const jk of Object.keys(rSpec.initialJoints)) {
        if (!isSafeId(jk)) {
          return refusedReport(makeRefusal(COOPERATIVE_SEQUENCE_REFUSAL_CODES.INVALID_SEQUENCE, `Robot "${rSpec.id}".initialJoints contains invalid or reserved key "${jk}"`));
        }
        const jv = rSpec.initialJoints[jk];
        if (!isFiniteNum(jv)) {
          return refusedReport(makeRefusal(COOPERATIVE_SEQUENCE_REFUSAL_CODES.NON_FINITE_VALUE, `Robot "${rSpec.id}" initialJoints["${jk}"] must be finite`));
        }
        initJoints[jk] = jv;
      }
    }
    const linkMeshes = new Map<string, SolidMesh>();
    if (rSpec.linkMeshes !== undefined) {
      if (!isPlainObject(rSpec.linkMeshes)) {
        return refusedReport(makeRefusal(COOPERATIVE_SEQUENCE_REFUSAL_CODES.INVALID_SEQUENCE, `Robot "${rSpec.id}".linkMeshes must be an object`));
      }
      for (const lk of Object.keys(rSpec.linkMeshes)) {
        if (!isSafeId(lk)) {
          return refusedReport(makeRefusal(COOPERATIVE_SEQUENCE_REFUSAL_CODES.INVALID_SEQUENCE, `Robot "${rSpec.id}".linkMeshes contains invalid or reserved key "${lk}"`));
        }
        const lm = rSpec.linkMeshes[lk];
        if (!isPlainObject(lm)) {
          return refusedReport(makeRefusal(COOPERATIVE_SEQUENCE_REFUSAL_CODES.INVALID_SEQUENCE, `Robot "${rSpec.id}".linkMeshes["${lk}"] must be an object`));
        }
        const built = validateAndBuildSolidMesh(lm.mesh, lm.box, `robot "${rSpec.id}" link "${lk}"`);
        if (!built.ok) return refusedReport(built.refusal);
        if (built.solid) linkMeshes.set(lk, built.solid);
      }
    }
    const robotSolid = validateAndBuildSolidMesh(rSpec.mesh, rSpec.box, `robot "${rSpec.id}"`);
    if (!robotSolid.ok) return refusedReport(robotSolid.refusal);

    const toolId = rSpec.tool ?? rSpec.id;
    let initialPose = poseFromInput(rSpec.initialPose);
    if (rSpec.tree) {
      initialPose = evaluateRobotTreeAt(rSpec, initJoints, toolId).toolPose;
    }
    robots.set(rSpec.id, {
      spec: rSpec,
      toolId,
      mesh: robotSolid.solid,
      linkMeshes,
      currentPose: initialPose,
      currentJoints: initJoints,
    });
  }

  const parts = new Map<string, RuntimePartState>();
  const rawParts = workcell.parts ?? [];
  for (let pi = 0; pi < rawParts.length; pi++) {
    const pSpec = rawParts[pi];
    if (!isPlainObject(pSpec)) {
      return refusedReport(makeRefusal(COOPERATIVE_SEQUENCE_REFUSAL_CODES.INVALID_SEQUENCE, `workcell.parts[${pi}] must be an object`));
    }
    if (!isSafeId(pSpec.id)) {
      return refusedReport(makeRefusal(COOPERATIVE_SEQUENCE_REFUSAL_CODES.INVALID_SEQUENCE, 'Workcell part id must be a non-empty non-reserved string'));
    }
    if (!isPlainObject(pSpec.initialPose) || !isFiniteVec3(pSpec.initialPose.position) || (pSpec.initialPose.rotationDeg !== undefined && !isFiniteVec3(pSpec.initialPose.rotationDeg))) {
      return refusedReport(makeRefusal(COOPERATIVE_SEQUENCE_REFUSAL_CODES.NON_FINITE_VALUE, `Part "${pSpec.id}" requires finite initialPose`));
    }
    if (pSpec.massKg !== undefined && (!isFiniteNum(pSpec.massKg) || pSpec.massKg < 0)) {
      return refusedReport(makeRefusal(COOPERATIVE_SEQUENCE_REFUSAL_CODES.INVALID_GRASP_PARAM, `Part "${pSpec.id}".massKg must be a finite number >= 0`));
    }
    const partSolid = validateAndBuildSolidMesh(pSpec.mesh, pSpec.box, `part "${pSpec.id}"`);
    if (!partSolid.ok) return refusedReport(partSolid.refusal);
    const pose = poseFromInput(pSpec.initialPose);
    parts.set(pSpec.id, {
      spec: pSpec,
      mesh: partSolid.solid,
      initialPose: pose,
      currentPose: pose,
      holds: new Map(),
    });
  }

  const obstacles: RuntimeObstacleState[] = [];
  const rawObstacles = workcell.obstacles ?? [];
  for (let oi = 0; oi < rawObstacles.length; oi++) {
    const oSpec = rawObstacles[oi];
    if (!isPlainObject(oSpec)) {
      return refusedReport(makeRefusal(COOPERATIVE_SEQUENCE_REFUSAL_CODES.INVALID_SEQUENCE, `workcell.obstacles[${oi}] must be an object`));
    }
    if (!isSafeId(oSpec.id)) {
      return refusedReport(makeRefusal(COOPERATIVE_SEQUENCE_REFUSAL_CODES.INVALID_SEQUENCE, `workcell.obstacles[${oi}].id must be a non-empty non-reserved string`));
    }
    if (oSpec.pose !== undefined && (!isPlainObject(oSpec.pose) || !isFiniteVec3(oSpec.pose.position) || (oSpec.pose.rotationDeg !== undefined && !isFiniteVec3(oSpec.pose.rotationDeg)))) {
      return refusedReport(makeRefusal(COOPERATIVE_SEQUENCE_REFUSAL_CODES.NON_FINITE_VALUE, `Obstacle "${oSpec.id}" pose must contain finite numbers`));
    }
    const obsSolid = validateAndBuildSolidMesh(oSpec.mesh, oSpec.box, `obstacle "${oSpec.id}"`);
    if (!obsSolid.ok) return refusedReport(obsSolid.refusal);
    if (!obsSolid.solid) continue;
    const worldPositions = transformMeshPositions(obsSolid.solid, poseFromInput(oSpec.pose));
    obstacles.push({
      id: oSpec.id,
      mesh: obsSolid.solid,
      worldPositions,
      aabb: computeAabb(worldPositions),
    });
  }

  // Verify every step references a known robot and every grasp event references a known part
  for (const step of sequence.steps) {
    if (!robots.has(step.robot)) {
      return refusedReport(
        makeRefusal(
          COOPERATIVE_SEQUENCE_REFUSAL_CODES.UNKNOWN_ROBOT,
          `Step "${step.id}" targets robot "${step.robot}" which is not present in workcell`,
          step.id,
          { robot: step.robot },
        ),
      );
    }
    for (const ge of step.graspEvents ?? []) {
      if (!parts.has(ge.part)) {
        return refusedReport(
          makeRefusal(
            COOPERATIVE_SEQUENCE_REFUSAL_CODES.UNKNOWN_PART,
            `Step "${step.id}" grasp event references unknown part "${ge.part}"`,
            step.id,
            { part: ge.part },
          ),
        );
      }
    }
  }

  // Pre-build per-step kinematic motion plans (so concurrent overlapping steps on other robots can be queried at any timestamp t!)
  const plans: StepMotionPlan[] = [];
  const planPoseCursor = new Map<string, { pose: RigidPose; joints: Record<string, number> }>();
  for (const [rid, rState] of robots.entries()) {
    planPoseCursor.set(rid, { pose: rState.currentPose, joints: makeNullNumericRecord(rState.currentJoints) });
  }

  for (let idx = 0; idx < sequence.steps.length; idx++) {
    const step = sequence.steps[idx];
    const rState = robots.get(step.robot)!;
    const cursor = planPoseCursor.get(step.robot)!;
    const toolId = step.tool ?? rState.toolId;
    const win = validated.schedule[step.id];

    const startPose = cursor.pose;
    const startJoints = makeNullNumericRecord(cursor.joints);
    let endPose = startPose;
    let endJoints = makeNullNumericRecord(startJoints);
    let jointLimitExceeded: string[] = [];
    let evalAt: (s: number) => { readonly toolPose: RigidPose; readonly linkPoses: Map<string, RigidPose> };

    if (rState.spec.tree && step.motion) {
      const savedMotion = rState.spec.motions?.find(m => m.name === step.motion);
      if (!savedMotion) {
        return refusedReport(
          makeRefusal(
            COOPERATIVE_SEQUENCE_REFUSAL_CODES.MOTION_UNKNOWN,
            `Step "${step.id}" references unknown motion "${step.motion}" on robot "${step.robot}"`,
            step.id,
            { robot: step.robot, motion: step.motion },
          ),
        );
      }
      const timed = timedPathOf(rState.spec.tree, savedMotion.path);
      const totalT = timedMotionDuration(timed);
      const byKey = new Map(rState.spec.tree.joints.map(j => [j.key, j]));
      const radToUser = (qRad: Record<string, number>): Record<string, number> => {
        const out = makeNullNumericRecord(startJoints);
        for (const k of Object.keys(qRad)) {
          if (!isSafeId(k)) continue;
          const v = qRad[k];
          const j = byKey.get(k);
          out[k] = j && (j.type === 'revolute' || j.type === 'continuous') ? v * RAD_TO_DEG : v;
        }
        return out;
      };
      const endQUser = radToUser(poseAt(rState.spec.tree, timed, totalT));
      const endEval = evaluateRobotTreeAt(rState.spec, endQUser, step.targetPose?.frame ?? toolId);
      endJoints = endQUser;
      endPose = endEval.toolPose;
      jointLimitExceeded = endEval.outOfLimits;
      evalAt = (s: number) => {
        const qUser = radToUser(poseAt(rState.spec.tree!, timed, s * totalT));
        const ev = evaluateRobotTreeAt(rState.spec, qUser, step.targetPose?.frame ?? toolId);
        return { toolPose: ev.toolPose, linkPoses: ev.linkPoses };
      };
    } else if (rState.spec.tree && step.joints) {
      endJoints = makeNullNumericRecord(startJoints);
      for (const jk of Object.keys(step.joints)) {
        if (isSafeId(jk)) endJoints[jk] = step.joints[jk];
      }
      const endEval = evaluateRobotTreeAt(rState.spec, endJoints, step.targetPose?.frame ?? toolId);
      endPose = endEval.toolPose;
      jointLimitExceeded = endEval.outOfLimits;
      evalAt = (s: number) => {
        const qInterp = makeNullNumericRecord(startJoints);
        for (const k of Object.keys(endJoints)) {
          const a = startJoints[k] ?? 0;
          const b = endJoints[k] ?? a;
          qInterp[k] = a + s * (b - a);
        }
        const ev = evaluateRobotTreeAt(rState.spec, qInterp, step.targetPose?.frame ?? toolId);
        return { toolPose: ev.toolPose, linkPoses: ev.linkPoses };
      };
    } else {
      const cmdPoseInput = step.commandPose ?? (step.targetPose ? { position: step.targetPose.position, rotationDeg: step.targetPose.rotationDeg } : undefined);
      endPose = cmdPoseInput ? poseFromInput(cmdPoseInput) : startPose;
      evalAt = (s: number) => ({
        toolPose: interpolatePose(startPose, endPose, s),
        linkPoses: new Map(),
      });
    }

    plans.push({
      step,
      index: idx,
      startSec: win.startSec,
      endSec: win.endSec,
      robotId: step.robot,
      toolId,
      startPose,
      endPose,
      startJoints,
      endJoints,
      jointLimitExceeded,
      evalAt,
    });
    planPoseCursor.set(step.robot, { pose: endPose, joints: endJoints });
  }

  // Helper to determine every robot's pose at an arbitrary global timestamp t
  const robotStateAtTime = (robotId: string, t: number): {
    readonly toolPose: RigidPose;
    readonly linkPoses: Map<string, RigidPose>;
    readonly activeStepId: string | null;
  } => {
    const rState = robots.get(robotId)!;
    let lastCompleted: StepMotionPlan | null = null;
    for (const p of plans) {
      if (p.robotId !== robotId) continue;
      if (t >= p.startSec - 1e-9 && t <= p.endSec + 1e-9) {
        const span = Math.max(1e-9, p.endSec - p.startSec);
        const s = Math.max(0, Math.min(1, (t - p.startSec) / span));
        const ev = p.evalAt(s);
        return { toolPose: ev.toolPose, linkPoses: ev.linkPoses, activeStepId: p.step.id };
      }
      if (p.endSec < t) {
        lastCompleted = p;
      }
    }
    if (lastCompleted) {
      const ev = lastCompleted.evalAt(1);
      return { toolPose: ev.toolPose, linkPoses: ev.linkPoses, activeStepId: null };
    }
    return {
      toolPose: rState.currentPose,
      linkPoses: rState.spec.tree ? evaluateRobotTreeAt(rState.spec, rState.currentJoints, rState.toolId).linkPoses : new Map(),
      activeStepId: null,
    };
  };

  // Build exact chronological piecewise grasp timelines for every part (strictly ordered by event endSec, tie-broken by plan.index!)
  const partTimelines = new Map<string, PartTimelineSegment[]>();
  for (const [partId, pState] of parts.entries()) {
    partTimelines.set(partId, [{ kind: 'static', t0: 0, t1: Infinity, staticPose: pState.initialPose, holds: [] }]);
  }

  const evalPartFromSegments = (
    partId: string,
    tPose: number,
    tSegment: number,
    gripperPoses?: ReadonlyMap<string, RigidPose>,
  ): { readonly pose: RigidPose; readonly holds: readonly ActiveGraspHold[]; readonly computedPoses: readonly RigidPose[] } => {
    const segs = partTimelines.get(partId)!;
    let chosen = segs[segs.length - 1];
    for (let i = segs.length - 1; i >= 0; i--) {
      const seg = segs[i];
      if (tSegment >= seg.t0 - 1e-12 && tSegment < seg.t1 - 1e-12) {
        chosen = seg;
        break;
      }
    }
    if (chosen.kind === 'held' && chosen.holds.length > 0) {
      const computedPoses: RigidPose[] = [];
      for (const hold of chosen.holds) {
        const gPose =
          gripperPoses?.get(hold.gripper) ??
          gripperPoses?.get(hold.robot) ??
          robotStateAtTime(hold.robot, tPose).toolPose;
        computedPoses.push(composePose(gPose, hold.relPose));
      }
      return {
        pose: computedPoses[0],
        holds: chosen.holds,
        computedPoses,
      };
    }
    return {
      pose: chosen.staticPose ?? parts.get(partId)!.initialPose,
      holds: [],
      computedPoses: [],
    };
  };

  const stepGraspChecksMap = new Map<string, CooperativeGraspDiagnostic[]>();
  const stepGraspFailuresMap = new Map<string, CooperativeStepFailure[]>();
  const stepPostAttachedMap = new Map<string, Record<string, readonly string[]>>();

  const chronoPlans = [...plans].sort((a, b) => (a.endSec !== b.endSec ? a.endSec - b.endSec : a.index - b.index));
  for (const plan of chronoPlans) {
    const { step, endSec, robotId, toolId } = plan;
    const criteria = step.criteria ?? {};
    const checkMaintainGrasp = criteria.maintainGrasp !== false;
    const checks: CooperativeGraspDiagnostic[] = [];
    const graspFailures: CooperativeStepFailure[] = [];

    // 1. Check active holds at this step's completion timestamp (in case criteria tightens minGraspSafetyMargin)
    if (checkMaintainGrasp) {
      for (const [partId, pState] of parts.entries()) {
        for (const hold of pState.holds.values()) {
          const reqMargin = Math.max(hold.minSafetyMargin, criteria.minGraspSafetyMargin ?? 0);
          const diag = evaluateGraspMargin(
            partId,
            hold.gripper,
            'hold',
            hold.gripForceN,
            hold.partMassKg,
            hold.frictionCoeff,
            hold.peakAccelMs2,
            reqMargin,
          );
          if (hold.gripForceN !== undefined && hold.partMassKg !== undefined) {
            checks.push(diag);
            if (!diag.ok) {
              graspFailures.push({
                code: 'GRASP_MARGIN_INSUFFICIENT',
                message: diag.reason ?? `Insufficient grasp margin holding "${partId}"`,
                details: { part: partId, gripper: hold.gripper, achievedMargin: diag.achievedMargin, requiredMargin: diag.requiredMargin },
              });
            }
          }
        }
      }
    }

    // 2. Apply grasp attach/detach events chronologically at t = plan.endSec
    for (const ge of step.graspEvents ?? []) {
      const pState = parts.get(ge.part)!;
      const gripperId = ge.gripper ?? toolId;
      const tPre = endSec > plan.startSec ? endSec - 1e-9 : endSec;
      const currentPartPose = evalPartFromSegments(ge.part, endSec, tPre).pose;

      if (ge.action === 'attach') {
        const gPose = plan.endPose;
        const relPose = composePose(invertPose(gPose), currentPartPose);
        const massKg = ge.partMassKg ?? pState.spec.massKg;
        const frictionCoeff = ge.frictionCoeff ?? DEFAULT_FRICTION_COEFF;
        const peakAccelMs2 = ge.peakAccelMs2 ?? 0;
        const minSafetyMargin = ge.minSafetyMargin ?? criteria.minGraspSafetyMargin ?? DEFAULT_GRASP_SAFETY_MARGIN;
        const diag = evaluateGraspMargin(
          ge.part,
          gripperId,
          'attach',
          ge.gripForceN,
          massKg,
          frictionCoeff,
          peakAccelMs2,
          minSafetyMargin,
        );
        checks.push(diag);
        if (!diag.ok) {
          graspFailures.push({
            code: 'GRASP_MARGIN_INSUFFICIENT',
            message: diag.reason ?? `Insufficient grasp margin attaching "${ge.part}"`,
            details: { part: ge.part, gripper: gripperId, achievedMargin: diag.achievedMargin, requiredMargin: diag.requiredMargin },
          });
        } else {
          pState.holds.set(gripperId, {
            gripper: gripperId,
            robot: robotId,
            relPose,
            activeSinceSec: endSec,
            gripForceN: ge.gripForceN,
            partMassKg: massKg,
            frictionCoeff,
            peakAccelMs2,
            minSafetyMargin,
          });
          const segs = partTimelines.get(ge.part)!;
          segs[segs.length - 1].t1 = endSec;
          segs.push({
            kind: 'held',
            t0: endSec,
            t1: Infinity,
            holds: [...pState.holds.values()],
          });
        }
      } else {
        if (!pState.holds.has(gripperId)) {
          const reason = `Cannot detach part "${ge.part}" from gripper "${gripperId}": part is not currently held by that gripper`;
          checks.push({ part: ge.part, gripper: gripperId, action: 'detach', ok: false, reason });
          graspFailures.push({
            code: 'GRASP_NOT_HELD',
            message: reason,
            details: { part: ge.part, gripper: gripperId },
          });
        } else {
          pState.holds.delete(gripperId);
          checks.push({ part: ge.part, gripper: gripperId, action: 'detach', ok: true });
          const segs = partTimelines.get(ge.part)!;
          segs[segs.length - 1].t1 = endSec;
          if (pState.holds.size > 0) {
            segs.push({
              kind: 'held',
              t0: endSec,
              t1: Infinity,
              holds: [...pState.holds.values()],
            });
          } else {
            segs.push({
              kind: 'static',
              t0: endSec,
              t1: Infinity,
              staticPose: currentPartPose,
              holds: [],
            });
          }
        }
      }
    }

    stepGraspChecksMap.set(step.id, checks);
    stepGraspFailuresMap.set(step.id, graspFailures);
    stepPostAttachedMap.set(step.id, snapshotAttachedParts(parts));
  }

  // Pre-compute transitive dependency / signal ordering between steps (to classify concurrent collisions as SYNC_COLLISION)
  const orderedBefore = (aId: string, bId: string): boolean => {
    const visited = new Set<string>();
    const q = [bId];
    const stepMap = new Map(sequence.steps.map(s => [s.id, s]));
    const emitters = new Map<string, string[]>();
    for (const s of sequence.steps) {
      for (const sig of s.sync?.emitSignals ?? []) {
        const list = emitters.get(sig) ?? [];
        list.push(s.id);
        emitters.set(sig, list);
      }
    }
    while (q.length > 0) {
      const cur = q.pop()!;
      if (cur === aId) return true;
      if (visited.has(cur)) continue;
      visited.add(cur);
      const st = stepMap.get(cur);
      if (!st) continue;
      for (const dep of st.dependsOn ?? []) q.push(dep);
      for (const sig of st.sync?.waitForSignals ?? []) {
        for (const em of emitters.get(sig) ?? []) q.push(em);
      }
    }
    return false;
  };

  // Sample every step against the exact chronological robot & part timelines and emit per-step verdicts
  const stepVerdicts: CooperativeStepVerdict[] = [];
  const emittedSignals = new Set<string>();
  let totalDurationSec = 0;

  for (const plan of plans) {
    const { step, index, startSec, endSec, robotId, toolId } = plan;
    totalDurationSec = Math.max(totalDurationSec, endSec);

    const failures: CooperativeStepFailure[] = [...(stepGraspFailuresMap.get(step.id) ?? [])];
    const graspChecks: CooperativeGraspDiagnostic[] = [...(stepGraspChecksMap.get(step.id) ?? [])];
    const interferences: CooperativeInterferenceFinding[] = [];
    const seenInterferencePairs = new Set<string>();
    const criteria = step.criteria ?? {};
    const checkZeroInterference = criteria.zeroInterference !== false;
    const minClearanceReq = criteria.minClearanceMm ?? 0;
    const checkMaintainGrasp = criteria.maintainGrasp !== false;

    if (plan.jointLimitExceeded.length > 0) {
      failures.push({
        code: 'JOINT_LIMIT_EXCEEDED',
        message: `Joint limit(s) exceeded on robot "${robotId}": ${plan.jointLimitExceeded.join(', ')}`,
        details: { joints: plan.jointLimitExceeded },
      });
    }

    // 1. Sample step trajectory and check interferences + dual-grasp handoff consistency
    let stepMinClearance = Infinity;
    let handoffTornReported = false;

    for (let si = 0; si < samplesPerStep; si++) {
      const frac = samplesPerStep === 1 ? 1 : si / (samplesPerStep - 1);
      const t = startSec + frac * (endSec - startSec);
      const tHold = si === samplesPerStep - 1 && endSec > startSec ? endSec - 1e-9 : t;

      interface WorldSolid {
        readonly id: string;
        readonly ownerRobot: string | null;
        readonly gripperId: string | null;
        readonly partId: string | null;
        readonly activeStepId: string | null;
        readonly positions: Float64Array;
        readonly indices: Uint32Array;
        readonly aabb: Aabb6;
      }
      const worldSolids: WorldSolid[] = [];
      const gripperPoseAtT = new Map<string, RigidPose>();

      for (const [rid, rState] of robots.entries()) {
        const evalR = rid === robotId
          ? { ...plan.evalAt(frac), activeStepId: step.id }
          : robotStateAtTime(rid, t);
        gripperPoseAtT.set(rState.toolId, evalR.toolPose);
        gripperPoseAtT.set(rid, evalR.toolPose);
        if (rid === robotId && toolId !== rState.toolId) {
          gripperPoseAtT.set(toolId, evalR.toolPose);
        }

        if (rState.mesh) {
          const wp = transformMeshPositions(rState.mesh, evalR.toolPose);
          worldSolids.push({
            id: `${rid}:${rState.toolId}`,
            ownerRobot: rid,
            gripperId: rState.toolId,
            partId: null,
            activeStepId: evalR.activeStepId,
            positions: wp,
            indices: rState.mesh.indices,
            aabb: computeAabb(wp),
          });
        }
        for (const [linkId, lMesh] of rState.linkMeshes.entries()) {
          const lPose = evalR.linkPoses.get(linkId);
          if (!lPose) continue;
          const wp = transformMeshPositions(lMesh, lPose);
          worldSolids.push({
            id: `${rid}:${linkId}`,
            ownerRobot: rid,
            gripperId: linkId === rState.toolId ? rState.toolId : null,
            partId: null,
            activeStepId: evalR.activeStepId,
            positions: wp,
            indices: lMesh.indices,
            aabb: computeAabb(wp),
          });
        }
      }

      // Evaluate every part's exact chronological pose and active holders at timestamp t
      const activeHoldGrippersByPart = new Map<string, Set<string>>();
      for (const [partId, pState] of parts.entries()) {
        const evPart = evalPartFromSegments(partId, t, tHold, gripperPoseAtT);
        const holdGrippers = new Set(evPart.holds.map(h => h.gripper));
        activeHoldGrippersByPart.set(partId, holdGrippers);

        if (checkMaintainGrasp && evPart.computedPoses.length >= 2 && !handoffTornReported) {
          for (let hi = 1; hi < evPart.computedPoses.length; hi++) {
            const dp = Math.hypot(
              evPart.computedPoses[0].t[0] - evPart.computedPoses[hi].t[0],
              evPart.computedPoses[0].t[1] - evPart.computedPoses[hi].t[1],
              evPart.computedPoses[0].t[2] - evPart.computedPoses[hi].t[2],
            );
            if (dp > handoffTolMm) {
              handoffTornReported = true;
              failures.push({
                code: 'GRASP_HANDOFF_TORN',
                message: `Part "${partId}" pulled apart by ${round6(dp)} mm while simultaneously held by multiple grippers (${evPart.holds.map(h => h.gripper).join(', ')})`,
                details: { part: partId, separationMm: round6(dp), toleranceMm: handoffTolMm },
              });
            }
          }
        }
        if (pState.mesh) {
          const wp = transformMeshPositions(pState.mesh, evPart.pose);
          const ownerHold = evPart.holds.length === 1 ? evPart.holds[0] : null;
          worldSolids.push({
            id: `part:${partId}`,
            ownerRobot: null,
            gripperId: null,
            partId,
            activeStepId: ownerHold
              ? (ownerHold.robot === robotId ? step.id : robotStateAtTime(ownerHold.robot, t).activeStepId)
              : null,
            positions: wp,
            indices: pState.mesh.indices,
            aabb: computeAabb(wp),
          });
        }
      }

      for (const obs of obstacles) {
        worldSolids.push({
          id: `obstacle:${obs.id}`,
          ownerRobot: null,
          gripperId: null,
          partId: null,
          activeStepId: null,
          positions: obs.worldPositions,
          indices: obs.mesh.indices,
          aabb: obs.aabb,
        });
      }

      // Pairwise exact clearance & strict interpenetration check
      for (let i = 0; i < worldSolids.length; i++) {
        const A = worldSolids[i];
        for (let j = i + 1; j < worldSolids.length; j++) {
          const B = worldSolids[j];
          if (A.ownerRobot && B.ownerRobot && A.ownerRobot === B.ownerRobot) continue;
          if (A.partId && B.gripperId && activeHoldGrippersByPart.get(A.partId)?.has(B.gripperId)) continue;
          if (B.partId && A.gripperId && activeHoldGrippersByPart.get(B.partId)?.has(A.gripperId)) continue;
          if (!A.ownerRobot && !A.partId && !B.ownerRobot && !B.partId) continue;

          const boxGap = aabbGap(A.aabb, B.aabb);
          if (boxGap > Math.max(minClearanceReq + 1e-6, stepMinClearance)) {
            continue;
          }

          const clr = meshClearance(A.positions, A.indices, B.positions, B.indices);
          let dist = clr.distance;
          let interpenetrating = false;

          if (dist <= 1e-5 || boxGap === 0) {
            interpenetrating = meshesInterpenetrateStrict(
              A.positions, A.indices, A.aabb,
              B.positions, B.indices, B.aabb,
            );
            if (interpenetrating) dist = 0;
          }

          if (dist < stepMinClearance) stepMinClearance = dist;

          const violatesClearance = minClearanceReq > 0 && dist < minClearanceReq - 1e-6;
          if (checkZeroInterference && (interpenetrating || violatesClearance)) {
            const pairKey = A.id < B.id ? `${A.id}|${B.id}` : `${B.id}|${A.id}`;
            if (!seenInterferencePairs.has(pairKey)) {
              seenInterferencePairs.add(pairKey);
              const concurrentIds = [A.activeStepId, B.activeStepId].filter(
                (x): x is string => Boolean(x) && x !== step.id,
              );
              const isSyncCollision = concurrentIds.some(
                otherId => !orderedBefore(otherId, step.id) && !orderedBefore(step.id, otherId),
              );
              const finding: CooperativeInterferenceFinding = {
                pair: [A.id, B.id],
                timestampSec: round6(t),
                clearanceMm: round6(dist),
                interpenetrating,
                isSyncCollision,
                ...(concurrentIds.length > 0 ? { concurrentStepIds: [step.id, ...concurrentIds] } : {}),
                pointA: clr.pointA ? [round6(clr.pointA[0]), round6(clr.pointA[1]), round6(clr.pointA[2])] : null,
                pointB: clr.pointB ? [round6(clr.pointB[0]), round6(clr.pointB[1]), round6(clr.pointB[2])] : null,
              };
              interferences.push(finding);
              failures.push({
                code: isSyncCollision
                  ? 'SYNC_COLLISION'
                  : interpenetrating
                    ? 'INTERFERENCE'
                    : 'CLEARANCE_VIOLATION',
                message: isSyncCollision
                  ? `Unsynchronized concurrent collision between ${A.id} and ${B.id} at t=${round6(t)}s (steps ${[step.id, ...concurrentIds].join(' & ')})`
                  : interpenetrating
                    ? `Solid interference detected between ${A.id} and ${B.id} at t=${round6(t)}s`
                    : `Clearance ${round6(dist)} mm between ${A.id} and ${B.id} is below minimum ${minClearanceReq} mm at t=${round6(t)}s`,
                details: { pair: [A.id, B.id], timestampSec: round6(t), clearanceMm: round6(dist), interpenetrating, isSyncCollision },
              });
            }
          }
        }
      }
    }

    // 2. Evaluate targetPose position & orientation error criteria
    let positionErrorMm: number | null = null;
    let orientationErrorDeg: number | null = null;
    if (step.targetPose) {
      const target = poseFromInput(step.targetPose);
      const evalPose = plan.endPose;
      positionErrorMm = round6(
        Math.hypot(
          evalPose.t[0] - target.t[0],
          evalPose.t[1] - target.t[1],
          evalPose.t[2] - target.t[2],
        ),
      );
      const maxPosErr = criteria.maxPositionErrorMm ?? 1.0;
      if (positionErrorMm > maxPosErr + 1e-9) {
        failures.push({
          code: 'POSITION_ERROR_EXCEEDED',
          message: `Step "${step.id}" achieved position error ${positionErrorMm} mm exceeds tolerance ${maxPosErr} mm`,
          details: { positionErrorMm, maxPositionErrorMm: maxPosErr },
        });
      }
      if (step.targetPose.rotationDeg) {
        orientationErrorDeg = round6(rotationErrorDeg(evalPose.R, target.R));
        if (criteria.maxOrientationErrorDeg !== undefined && orientationErrorDeg > criteria.maxOrientationErrorDeg + 1e-9) {
          failures.push({
            code: 'ORIENTATION_ERROR_EXCEEDED',
            message: `Step "${step.id}" achieved orientation error ${orientationErrorDeg}° exceeds tolerance ${criteria.maxOrientationErrorDeg}°`,
            details: { orientationErrorDeg, maxOrientationErrorDeg: criteria.maxOrientationErrorDeg },
          });
        }
      }
    }

    for (const sig of step.sync?.emitSignals ?? []) emittedSignals.add(sig);

    stepVerdicts.push({
      stepId: step.id,
      index,
      robot: robotId,
      tool: toolId,
      status: failures.length === 0 ? 'PASS' : 'FAIL',
      timeWindow: { startSec, endSec },
      achievedPose: {
        position: [round6(plan.endPose.t[0]), round6(plan.endPose.t[1]), round6(plan.endPose.t[2])],
        rotationDeg: rotationMatrixToEulerXYZDeg(plan.endPose.R),
      },
      positionErrorMm,
      orientationErrorDeg,
      minClearanceMm: Number.isFinite(stepMinClearance) ? round6(stepMinClearance) : null,
      interferences,
      attachedParts: stepPostAttachedMap.get(step.id) ?? {},
      graspChecks,
      failures,
    });
  }

  const passedSteps = stepVerdicts.filter(v => v.status === 'PASS').length;
  const failedSteps = stepVerdicts.length - passedSteps;
  const firstFailed = stepVerdicts.find(v => v.status === 'FAIL');

  return {
    schema: COOPERATIVE_SEQUENCE_REPORT_SCHEMA,
    version: COOPERATIVE_SEQUENCE_REPORT_VERSION,
    sequenceId: seqId,
    ok: failedSteps === 0,
    status: failedSteps === 0 ? 'PASS' : 'FAIL',
    totalDurationSec: round6(totalDurationSec),
    passedSteps,
    failedSteps,
    firstFailedStepId: firstFailed ? firstFailed.stepId : null,
    stepVerdicts,
    finalAttachedParts: snapshotAttachedParts(parts),
    emittedSignals: [...emittedSignals].sort(),
  };
}
