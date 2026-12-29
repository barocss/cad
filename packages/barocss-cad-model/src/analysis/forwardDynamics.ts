/**
 * #4789 — Deterministic rigid-body forward dynamics verification loop, contact/torque time-series
 * reporting, outcome ledger linkage, and structured agent verification runner.
 *
 * Drives `@barocss/physics` `createPhysicsWorld` directly for rigid-body assemblies and single-hop
 * hinged mechanisms, and couples `robot/dynamics.ts` (`massMatrix` + `rnea`) with world-space
 * contact penalty/friction forces for multi-link articulated serial robot chains.
 */
import { createPhysicsWorld, PhysicsError, type PhysicsCommand, type PhysicsState } from '@barocss/physics';
import type { StudioDoc } from '../doc/types';
import type { BodyResult, EvalResult } from '../engine/evaluate';
import { refusal } from '../engine/refusal';
import { add, cross, dot, len, scale, sub, type Vec3 } from '../engine/vec3';
import { coordinates, massMatrix, rnea } from '../robot/dynamics';
import { applyTo, forwardKinematics, type Motion } from '../robot/fk';
import { pathOf } from '../robot/sweep';
import { digestOf } from '../util/digest';
import { r6 } from '../util/round';
import { mat3ToQuatXYZW } from './engineeringPhysics';
import {
  appendOutcomeLedger,
  recordOutcomeLedgerEntry,
  verifyOutcomeLedgerRecord,
  type OutcomeActor,
  type OutcomeLedgerRecord,
  type OutcomeMetrics,
  type OutcomeVerificationResult,
} from './outcomeLedger';
import {
  buildForwardDynamicsScene,
  buildForwardDynamicsSceneAsync,
  type ForwardDynamicsJointDrive,
  type ForwardDynamicsJointMeta,
  type ForwardDynamicsScene,
  type ForwardDynamicsSceneOptions,
} from './forwardDynamicsScene';

export {
  buildForwardDynamicsScene,
  buildForwardDynamicsSceneAsync,
  type ArticulatedSceneContext,
  type ForwardDynamicsBodyMeta,
  type ForwardDynamicsBodyRole,
  type ForwardDynamicsColliderShape,
  type ForwardDynamicsExternalLoad,
  type ForwardDynamicsInitialVelocity,
  type ForwardDynamicsJointDrive,
  type ForwardDynamicsJointMeta,
  type ForwardDynamicsObstacle,
  type ForwardDynamicsScene,
  type ForwardDynamicsSceneOptions,
  type ForwardDynamicsSolverMode,
} from './forwardDynamicsScene';

export const FORWARD_DYNAMICS_REPORT_SCHEMA = 'barocss.forward-dynamics-report/v1' as const;

export interface ForwardDynamicsVerificationOptions extends ForwardDynamicsSceneOptions {
  /** Maximum allowed peak contact force (N) before marking verification failed. */
  readonly maxContactForceN?: number;
  /** If true, any contact event fails verification unless its pair is listed in `allowedContactPairs`. */
  readonly disallowContacts?: boolean;
  /** Pairs `[bodyA, bodyB]` (CAD IDs, e.g. `['link1', 'floor']`) permitted to contact when `disallowContacts` is true. */
  readonly allowedContactPairs?: readonly (readonly [string, string])[];
  /** Fail verification when any joint exceeds its torque/effort limit (default: true). */
  readonly failOnTorqueLimit?: boolean;
  /** Fail verification when any joint hits/exceeds its angle/position limit (default: false). */
  readonly failOnJointLimit?: boolean;
  /** Downsample factor for stored per-joint time series (1 = every step, default: 1). */
  readonly sampleStride?: number;
  /** Maximum number of contact events retained in the report (default: 512). */
  readonly maxContactEvents?: number;
}

export interface ForwardDynamicsContactEvent {
  readonly stepIndex: number;
  readonly timeSec: number;
  readonly phase: 'begin' | 'stay' | 'end';
  readonly bodyA: string;
  readonly bodyB: string;
  readonly pointMm: readonly [number, number, number];
  readonly normalAtoB: readonly [number, number, number];
  readonly penetrationMm: number;
  readonly normalImpulseNs: number;
  readonly frictionImpulseNs: number;
  readonly normalForceN: number;
  readonly frictionForceN: number;
  readonly totalForceN: number;
}

export interface ForwardDynamicsContactPairSummary {
  readonly pair: readonly [string, string];
  readonly eventCount: number;
  readonly firstContactTimeSec: number;
  readonly lastContactTimeSec: number;
  readonly peakNormalForceN: number;
  readonly peakFrictionForceN: number;
  readonly peakTotalForceN: number;
  readonly peakTimeSec: number;
  readonly maxPenetrationMm: number;
  readonly allowed: boolean;
}

export interface ForwardDynamicsJointSample {
  readonly stepIndex: number;
  readonly timeSec: number;
  readonly position: number;
  readonly velocity: number;
  readonly appliedTorqueNm: number;
  readonly reactionTorqueNm: number;
  readonly demandTorqueNm: number;
  readonly reactionForceN: number;
  readonly torqueLimitExceeded: boolean;
  readonly positionLimitExceeded: boolean;
}

export interface ForwardDynamicsJointReport {
  readonly jointKey: string;
  readonly kind: 'fixed' | 'hinge' | 'prismatic';
  readonly parent: string;
  readonly child: string;
  readonly unitPosition: 'rad' | 'mm';
  readonly unitTorque: 'Nm' | 'N';
  readonly torqueLimitNm: number | null;
  readonly angleLimitsRad: readonly [number, number] | null;
  readonly peakAppliedTorqueNm: number;
  readonly peakReactionTorqueNm: number;
  readonly peakTorqueNm: number;
  readonly rmsTorqueNm: number;
  readonly peakTorqueTimeSec: number;
  readonly maxLimitRatio: number | null;
  readonly torqueLimitExceeded: boolean;
  readonly exceedanceCount: number;
  readonly firstExceedanceTimeSec: number | null;
  readonly minPosition: number;
  readonly maxPosition: number;
  readonly peakVelocity: number;
  readonly positionLimitExceeded: boolean;
  readonly firstPositionLimitTimeSec: number | null;
  readonly timeSeries: readonly ForwardDynamicsJointSample[];
}

export interface ForwardDynamicsBodySummary {
  readonly id: string;
  readonly name: string;
  readonly kind: 'dynamic' | 'static' | 'kinematic';
  readonly massKg: number;
  readonly initialPositionMm: readonly [number, number, number];
  readonly finalPositionMm: readonly [number, number, number];
  readonly finalOrientationXYZW: readonly [number, number, number, number];
  readonly finalVelocityMps: readonly [number, number, number];
  readonly finalAngularVelocityRadps: readonly [number, number, number];
  readonly displacementMm: number;
  readonly peakLinearSpeedMps: number;
  readonly peakAngularSpeedRadps: number;
  readonly sleepingAtEnd: boolean;
}

export type ForwardDynamicsViolationKind =
  | 'TORQUE_LIMIT_EXCEEDED'
  | 'JOINT_LIMIT_EXCEEDED'
  | 'CONTACT_FORCE_EXCEEDED'
  | 'DISALLOWED_CONTACT';

export interface ForwardDynamicsViolation {
  readonly kind: ForwardDynamicsViolationKind;
  readonly entityId: string;
  readonly timeSec: number;
  readonly measured: number;
  readonly limit: number | null;
  readonly message: string;
}

export interface ForwardDynamicsReport {
  readonly schema: typeof FORWARD_DYNAMICS_REPORT_SCHEMA;
  readonly engine: 'barocss-physics-world' | 'articulated-rnea-contact';
  readonly engineReason: string;
  readonly sceneDigest: string;
  readonly dtSec: number;
  readonly stepsSimulated: number;
  readonly durationSec: number;
  readonly gravityMps2: readonly [number, number, number];
  readonly passed: boolean;
  readonly violations: readonly ForwardDynamicsViolation[];
  readonly contacts: {
    readonly totalEvents: number;
    readonly truncated: boolean;
    readonly ccdHitCount: number;
    readonly peakNormalForceN: number;
    readonly peakFrictionForceN: number;
    readonly peakContactForceN: number;
    readonly peakContactTimeSec: number | null;
    readonly peakContactPair: readonly [string, string] | null;
    readonly maxPenetrationMm: number;
    readonly pairSummaries: readonly ForwardDynamicsContactPairSummary[];
    readonly events: readonly ForwardDynamicsContactEvent[];
  };
  readonly joints: readonly ForwardDynamicsJointReport[];
  readonly bodies: readonly ForwardDynamicsBodySummary[];
  readonly summary: {
    readonly peakContactForceN: number;
    readonly contactPairCount: number;
    readonly peakJointTorqueNm: number;
    readonly maxTorqueLimitRatio: number | null;
    readonly torqueLimitViolationCount: number;
    readonly jointLimitViolationCount: number;
  };
  readonly evidenceHash: string;
}

type EvaluateFn = (doc: StudioDoc) => Promise<EvalResult | null>;

const MAX_PHYSICS_FORCE_N = 1_000_000;
const MAX_PHYSICS_TORQUE_NM = 1_000_000;
const MAX_PHYSICS_ANGULAR_IMPULSE_NMS = 100_000;
const ARTICULATED_SUBSTEPS = 8;

const cleanZero = (v: number): number => (Object.is(v, -0) || Math.abs(v) < 1e-15 ? 0 : v);
const r6c = (v: number): number => cleanZero(r6(v));
const r6v = (v: readonly [number, number, number]): [number, number, number] => [r6c(v[0]), r6c(v[1]), r6c(v[2])];
const canonicalPair = (a: string, b: string): [string, string] => (a <= b ? [a, b] : [b, a]);
const pairKey = (a: string, b: string): string => (a <= b ? `${a}\u0000${b}` : `${b}\u0000${a}`);

function evaluateDriveWithGains(
  drive: ForwardDynamicsJointDrive | null,
  tSec: number,
  q: number,
  qd: number,
): { tau: number; kpEff: number; kdEff: number } {
  if (!drive) return { tau: 0, kpEff: 0, kdEff: 0 };
  let tau = 0;
  let kpEff = 0;
  let kdEff = 0;
  if (drive.mode === 'torque') {
    tau = drive.torqueNm;
  } else if (drive.mode === 'velocity') {
    const kd = drive.kd ?? 5.0;
    const raw = kd * (drive.targetSpeedRadps - qd);
    if (drive.maxTorqueNm !== undefined && Math.abs(raw) > drive.maxTorqueNm) {
      tau = Math.sign(raw) * drive.maxTorqueNm;
    } else {
      tau = raw;
      kdEff = kd;
    }
  } else if (drive.mode === 'position') {
    const kp = drive.kp ?? 40.0;
    const kd = drive.kd ?? 4.0;
    const raw = kp * (drive.targetRad - q) - kd * qd;
    if (drive.maxTorqueNm !== undefined && Math.abs(raw) > drive.maxTorqueNm) {
      tau = Math.sign(raw) * drive.maxTorqueNm;
    } else {
      tau = raw;
      kpEff = kp;
      kdEff = kd;
    }
  } else if (drive.mode === 'trajectory') {
    const wps = drive.waypoints;
    let qRef = wps[0].valueRad;
    let qdRef = 0;
    if (tSec <= wps[0].tSec) {
      qRef = wps[0].valueRad;
      qdRef = 0;
    } else if (tSec >= wps[wps.length - 1].tSec) {
      qRef = wps[wps.length - 1].valueRad;
      qdRef = 0;
    } else {
      for (let i = 0; i < wps.length - 1; i++) {
        const a = wps[i], b = wps[i + 1];
        if (tSec >= a.tSec && tSec <= b.tSec) {
          const span = b.tSec - a.tSec;
          const u = span > 1e-12 ? (tSec - a.tSec) / span : 0;
          qRef = a.valueRad + u * (b.valueRad - a.valueRad);
          qdRef = span > 1e-12 ? (b.valueRad - a.valueRad) / span : 0;
          break;
        }
      }
    }
    const kp = drive.kp ?? 60.0;
    const kd = drive.kd ?? 6.0;
    const raw = kp * (qRef - q) + kd * (qdRef - qd);
    if (drive.maxTorqueNm !== undefined && Math.abs(raw) > drive.maxTorqueNm) {
      tau = Math.sign(raw) * drive.maxTorqueNm;
    } else {
      tau = raw;
      kpEff = kp;
      kdEff = kd;
    }
  }
  return { tau: cleanZero(tau), kpEff, kdEff };
}

function evaluateDriveTorque(
  drive: ForwardDynamicsJointDrive | null,
  tSec: number,
  q: number,
  qd: number,
): number {
  return evaluateDriveWithGains(drive, tSec, q, qd).tau;
}

interface JointAccumulator {
  readonly meta: ForwardDynamicsJointMeta;
  peakAppliedTorqueNm: number;
  peakReactionTorqueNm: number;
  peakTorqueNm: number;
  sumSqTorque: number;
  peakTorqueTimeSec: number;
  torqueLimitExceeded: boolean;
  exceedanceCount: number;
  firstExceedanceTimeSec: number | null;
  minPosition: number;
  maxPosition: number;
  peakVelocity: number;
  positionLimitExceeded: boolean;
  firstPositionLimitTimeSec: number | null;
  readonly timeSeries: ForwardDynamicsJointSample[];
}

function createJointAccumulator(meta: ForwardDynamicsJointMeta): JointAccumulator {
  return {
    meta,
    peakAppliedTorqueNm: 0,
    peakReactionTorqueNm: 0,
    peakTorqueNm: 0,
    sumSqTorque: 0,
    peakTorqueTimeSec: 0,
    torqueLimitExceeded: false,
    exceedanceCount: 0,
    firstExceedanceTimeSec: null,
    minPosition: Infinity,
    maxPosition: -Infinity,
    peakVelocity: 0,
    positionLimitExceeded: false,
    firstPositionLimitTimeSec: null,
    timeSeries: [],
  };
}

function recordJointStep(
  acc: JointAccumulator,
  stepIndex: number,
  timeSec: number,
  position: number,
  velocity: number,
  appliedTorqueNm: number,
  reactionTorqueNm: number,
  demandTorqueNm: number,
  reactionForceN: number,
  hitPosLimit: boolean,
  sampleStride: number,
  totalSteps: number,
): void {
  const absApplied = Math.abs(appliedTorqueNm);
  const absReaction = Math.abs(reactionTorqueNm);
  if (absApplied > acc.peakAppliedTorqueNm) acc.peakAppliedTorqueNm = absApplied;
  if (absReaction > acc.peakReactionTorqueNm) acc.peakReactionTorqueNm = absReaction;
  if (demandTorqueNm > acc.peakTorqueNm) {
    acc.peakTorqueNm = demandTorqueNm;
    acc.peakTorqueTimeSec = timeSec;
  }
  acc.sumSqTorque += demandTorqueNm * demandTorqueNm;
  if (position < acc.minPosition) acc.minPosition = position;
  if (position > acc.maxPosition) acc.maxPosition = position;
  if (Math.abs(velocity) > acc.peakVelocity) acc.peakVelocity = Math.abs(velocity);

  const lim = acc.meta.torqueLimitNm;
  const torqueExceeded = lim !== null && demandTorqueNm > lim + 1e-9;
  if (torqueExceeded) {
    acc.torqueLimitExceeded = true;
    acc.exceedanceCount++;
    if (acc.firstExceedanceTimeSec === null) acc.firstExceedanceTimeSec = timeSec;
  }
  if (hitPosLimit) {
    acc.positionLimitExceeded = true;
    if (acc.firstPositionLimitTimeSec === null) acc.firstPositionLimitTimeSec = timeSec;
  }

  if (stepIndex === 1 || stepIndex === totalSteps || stepIndex % sampleStride === 0 || torqueExceeded || hitPosLimit) {
    acc.timeSeries.push({
      stepIndex,
      timeSec: r6c(timeSec),
      position: r6c(position),
      velocity: r6c(velocity),
      appliedTorqueNm: r6c(appliedTorqueNm),
      reactionTorqueNm: r6c(reactionTorqueNm),
      demandTorqueNm: r6c(demandTorqueNm),
      reactionForceN: r6c(reactionForceN),
      torqueLimitExceeded: torqueExceeded,
      positionLimitExceeded: hitPosLimit,
    });
  }
}

interface PairAccum {
  readonly pair: [string, string];
  eventCount: number;
  firstContactTimeSec: number;
  lastContactTimeSec: number;
  peakNormalForceN: number;
  peakFrictionForceN: number;
  peakTotalForceN: number;
  peakTimeSec: number;
  maxPenetrationMm: number;
}

function finalizeJointReports(accs: readonly JointAccumulator[], totalSteps: number): ForwardDynamicsJointReport[] {
  return accs.map(acc => {
    const lim = acc.meta.torqueLimitNm;
    const maxRatio = lim !== null && lim > 0 ? r6c(acc.peakTorqueNm / lim) : null;
    const rms = totalSteps > 0 ? Math.sqrt(acc.sumSqTorque / totalSteps) : 0;
    return {
      jointKey: acc.meta.jointKey,
      kind: acc.meta.kind,
      parent: acc.meta.parentCadId,
      child: acc.meta.childCadId,
      unitPosition: acc.meta.kind === 'prismatic' ? 'mm' : 'rad',
      unitTorque: acc.meta.kind === 'prismatic' ? 'N' : 'Nm',
      torqueLimitNm: lim,
      angleLimitsRad: acc.meta.angleLimitsRad,
      peakAppliedTorqueNm: r6c(acc.peakAppliedTorqueNm),
      peakReactionTorqueNm: r6c(acc.peakReactionTorqueNm),
      peakTorqueNm: r6c(acc.peakTorqueNm),
      rmsTorqueNm: r6c(rms),
      peakTorqueTimeSec: r6c(acc.peakTorqueTimeSec),
      maxLimitRatio: maxRatio,
      torqueLimitExceeded: acc.torqueLimitExceeded,
      exceedanceCount: acc.exceedanceCount,
      firstExceedanceTimeSec: acc.firstExceedanceTimeSec !== null ? r6c(acc.firstExceedanceTimeSec) : null,
      minPosition: Number.isFinite(acc.minPosition) ? r6c(acc.minPosition) : 0,
      maxPosition: Number.isFinite(acc.maxPosition) ? r6c(acc.maxPosition) : 0,
      peakVelocity: r6c(acc.peakVelocity),
      positionLimitExceeded: acc.positionLimitExceeded,
      firstPositionLimitTimeSec: acc.firstPositionLimitTimeSec !== null ? r6c(acc.firstPositionLimitTimeSec) : null,
      timeSeries: acc.timeSeries,
    };
  });
}

function validateVerificationOptions(options: ForwardDynamicsVerificationOptions): {
  maxContactForceN: number | null;
  disallowContacts: boolean;
  allowedPairKeys: Set<string>;
  failOnTorqueLimit: boolean;
  failOnJointLimit: boolean;
  sampleStride: number;
  maxContactEvents: number;
} {
  const maxContactForceN = options.maxContactForceN ?? null;
  if (maxContactForceN !== null && (typeof maxContactForceN !== 'number' || !Number.isFinite(maxContactForceN) || maxContactForceN < 0)) {
    throw refusal('FORWARD_DYNAMICS_INPUT', `maxContactForceN must be a finite non-negative number (got ${String(maxContactForceN)}).`);
  }
  const disallowContacts = Boolean(options.disallowContacts);
  const allowedPairKeys = new Set<string>();
  for (const pair of options.allowedContactPairs ?? []) {
    if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== 'string' || typeof pair[1] !== 'string') {
      throw refusal('FORWARD_DYNAMICS_INPUT', 'Each allowedContactPairs entry must be a [bodyA, bodyB] string tuple.');
    }
    allowedPairKeys.add(pairKey(pair[0], pair[1]));
  }
  const sampleStride = options.sampleStride ?? 1;
  if (!Number.isInteger(sampleStride) || sampleStride < 1) {
    throw refusal('FORWARD_DYNAMICS_INPUT', `sampleStride must be a positive integer (got ${String(sampleStride)}).`);
  }
  const maxContactEvents = options.maxContactEvents ?? 512;
  if (!Number.isInteger(maxContactEvents) || maxContactEvents < 1) {
    throw refusal('FORWARD_DYNAMICS_INPUT', `maxContactEvents must be a positive integer (got ${String(maxContactEvents)}).`);
  }
  return {
    maxContactForceN,
    disallowContacts,
    allowedPairKeys,
    failOnTorqueLimit: options.failOnTorqueLimit !== false,
    failOnJointLimit: Boolean(options.failOnJointLimit),
    sampleStride,
    maxContactEvents,
  };
}

/** Solve linear system A * x = b (small dense n x n SPD mass matrix) via Gaussian elimination with partial pivoting. */
function solveDenseLinear(A: readonly (readonly number[])[], b: readonly number[]): number[] {
  const n = b.length;
  const M = A.map((row, i) => {
    const copy = row.slice();
    if (Math.abs(copy[i]) < 1e-9) copy[i] += 1e-9;
    return copy;
  });
  const rhs = b.slice();
  for (let col = 0; col < n; col++) {
    let pivot = col;
    let best = Math.abs(M[col][col]);
    for (let r = col + 1; r < n; r++) {
      const v = Math.abs(M[r][col]);
      if (v > best) { best = v; pivot = r; }
    }
    if (best < 1e-14) {
      M[col][col] += 1e-9;
      pivot = col;
    }
    if (pivot !== col) {
      [M[col], M[pivot]] = [M[pivot], M[col]];
      [rhs[col], rhs[pivot]] = [rhs[pivot], rhs[col]];
    }
    const diag = M[col][col];
    for (let r = col + 1; r < n; r++) {
      const factor = M[r][col] / diag;
      if (factor === 0) continue;
      for (let c = col + 1; c < n; c++) M[r][c] -= factor * M[col][c];
      rhs[r] -= factor * rhs[col];
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let sum = rhs[r];
    for (let c = r + 1; c < n; c++) sum -= M[r][c] * x[c];
    x[r] = sum / M[r][r];
    if (!Number.isFinite(x[r])) {
      throw refusal('FORWARD_DYNAMICS_SCENE', 'Articulated forward dynamics mass matrix became singular or non-finite.');
    }
  }
  return x;
}

function runPhysicsWorldSimulation(
  scene: ForwardDynamicsScene,
  vOpts: ReturnType<typeof validateVerificationOptions>,
): Omit<ForwardDynamicsReport, 'schema' | 'evidenceHash' | 'passed' | 'violations' | 'summary'> {
  const world = createPhysicsWorld(scene.model!, scene.worldOptions!);
  const dt = scene.dtSec;
  const steps = scene.steps;

  const jointAccs = scene.jointMeta.map(createJointAccumulator);
  const jointAccByPhysId = new Map<string, JointAccumulator>();
  for (const acc of jointAccs) {
    if (acc.meta.physicsId) jointAccByPhysId.set(acc.meta.physicsId, acc);
  }

  const peakSpeedByPhysId = new Map<string, { lin: number; ang: number }>();
  for (const bm of scene.bodyMeta) peakSpeedByPhysId.set(bm.physicsId, { lin: 0, ang: 0 });

  const contactEvents: ForwardDynamicsContactEvent[] = [];
  let totalContactEvents = 0;
  let truncatedContacts = false;
  let ccdHitCount = 0;
  let peakNormalForceN = 0;
  let peakFrictionForceN = 0;
  let peakContactForceN = 0;
  let peakContactTimeSec: number | null = null;
  let peakContactPair: [string, string] | null = null;
  let maxPenetrationMm = 0;
  const pairStats = new Map<string, PairAccum>();

  let lastState: PhysicsState = world.getState();

  try {
    for (let k = 1; k <= steps; k++) {
      const tPrev = (k - 1) * dt;
      const tCur = k * dt;

      const bodyByIdPrev = new Map(lastState.bodies.map(b => [b.id, b]));
      const jointByIdPrev = new Map(lastState.joints.map(j => [j.id, j]));

      // Aggregate per-body commands (at most one force & one torque command per dynamic body per step).
      const forceAccum = new Map<string, [number, number, number]>();
      const torqueAccum = new Map<string, [number, number, number]>();
      const driveTorqueByJointPhysId = new Map<string, number>();

      const addForce = (physId: string, f: readonly [number, number, number]) => {
        const cur = forceAccum.get(physId) ?? [0, 0, 0];
        cur[0] += f[0]; cur[1] += f[1]; cur[2] += f[2];
        forceAccum.set(physId, cur);
      };
      const addTorque = (physId: string, tau: readonly [number, number, number]) => {
        const cur = torqueAccum.get(physId) ?? [0, 0, 0];
        cur[0] += tau[0]; cur[1] += tau[1]; cur[2] += tau[2];
        torqueAccum.set(physId, cur);
      };

      for (const jm of scene.jointMeta) {
        if (!jm.physicsId || !jm.drive) continue;
        const jsPrev = jointByIdPrev.get(jm.physicsId);
        const bPrev = bodyByIdPrev.get(jm.childPhysicsId);
        const aPrev = bodyByIdPrev.get(jm.parentPhysicsId);
        const q = jsPrev?.angleRad ?? 0;
        const wRel: Vec3 = bPrev && aPrev
          ? sub(bPrev.angularVelocityRadps, aPrev.angularVelocityRadps)
          : (bPrev ? [bPrev.angularVelocityRadps[0], bPrev.angularVelocityRadps[1], bPrev.angularVelocityRadps[2]] : [0, 0, 0]);
        const qd = dot(wRel, jm.axisWorld);
        const tauNm = evaluateDriveTorque(jm.drive, tPrev, q, qd);
        driveTorqueByJointPhysId.set(jm.physicsId, tauNm);
        if (tauNm !== 0) {
          addTorque(jm.childPhysicsId, scale(jm.axisWorld, tauNm));
        }
      }

      for (const ld of scene.externalLoads) {
        const s0 = ld.startSec ?? 0;
        const s1 = ld.endSec ?? Infinity;
        if (tPrev < s0 - 1e-12 || tPrev > s1 + 1e-12) continue;
        const bm = scene.bodyByCadId.get(ld.bodyId);
        if (!bm || bm.kind !== 'dynamic') continue;
        if (ld.forceN) addForce(bm.physicsId, ld.forceN);
        if (ld.torqueNm) addTorque(bm.physicsId, ld.torqueNm);
      }

      const commands: PhysicsCommand[] = [];
      for (const [bodyId, forceN] of forceAccum) {
        if (forceN.some(x => Math.abs(x) > MAX_PHYSICS_FORCE_N)) {
          throw refusal('FORWARD_DYNAMICS_INPUT', `Commanded force on "${bodyId}" exceeds ±${MAX_PHYSICS_FORCE_N} N.`);
        }
        if (forceN[0] !== 0 || forceN[1] !== 0 || forceN[2] !== 0) {
          commands.push({ kind: 'force', bodyId, forceN });
        }
      }
      for (const [bodyId, torqueNm] of torqueAccum) {
        if (torqueNm.some(x => Math.abs(x) > MAX_PHYSICS_TORQUE_NM)) {
          throw refusal('FORWARD_DYNAMICS_INPUT', `Commanded torque on "${bodyId}" exceeds ±${MAX_PHYSICS_TORQUE_NM} N·m.`);
        }
        const angularImpulseNms: [number, number, number] = [torqueNm[0] * dt, torqueNm[1] * dt, torqueNm[2] * dt];
        if (angularImpulseNms.some(x => Math.abs(x) > MAX_PHYSICS_ANGULAR_IMPULSE_NMS)) {
          throw refusal('FORWARD_DYNAMICS_INPUT', `Commanded angular impulse on "${bodyId}" exceeds ±${MAX_PHYSICS_ANGULAR_IMPULSE_NMS} N·m·s.`);
        }
        if (angularImpulseNms[0] !== 0 || angularImpulseNms[1] !== 0 || angularImpulseNms[2] !== 0) {
          commands.push({ kind: 'angularImpulse', bodyId, angularImpulseNms });
        }
      }

      let state: PhysicsState;
      try {
        state = world.step(commands);
      } catch (err) {
        if (err instanceof PhysicsError) {
          throw refusal(
            'FORWARD_DYNAMICS_SCENE',
            `@barocss/physics step ${k} (t=${r6c(tCur)} s) failed [${err.code}]: ${err.message}`,
          );
        }
        throw err;
      }
      lastState = state;
      ccdHitCount += state.ccdHits.length;

      const bodyByIdCur = new Map(state.bodies.map(b => [b.id, b]));
      for (const bs of state.bodies) {
        const sp = peakSpeedByPhysId.get(bs.id);
        if (sp) {
          const lin = Math.hypot(bs.velocityMps[0], bs.velocityMps[1], bs.velocityMps[2]);
          const ang = Math.hypot(bs.angularVelocityRadps[0], bs.angularVelocityRadps[1], bs.angularVelocityRadps[2]);
          if (lin > sp.lin) sp.lin = lin;
          if (ang > sp.ang) sp.ang = ang;
        }
      }

      // Map contact event phase by sorted collider pair.
      const phaseByColliderPair = new Map<string, 'begin' | 'stay' | 'end'>();
      for (const ev of state.events) {
        if (ev.kind !== 'contact') continue;
        phaseByColliderPair.set(pairKey(ev.colliderAId, ev.colliderBId), ev.phase);
      }

      for (const c of state.contacts) {
        const cadA = scene.bodyByPhysicsId.get(c.bodyAId)?.cadId ?? c.bodyAId;
        const cadB = scene.bodyByPhysicsId.get(c.bodyBId)?.cadId ?? c.bodyBId;
        const normalImpulseNs = Math.abs(c.normalImpulseNs);
        const frictionImpulseNs = Math.hypot(c.tangentImpulseOnBNs[0], c.tangentImpulseOnBNs[1], c.tangentImpulseOnBNs[2]);
        const normalForceN = normalImpulseNs / dt;
        const frictionForceN = frictionImpulseNs / dt;
        const totalForceN = Math.hypot(normalForceN, frictionForceN);
        const penetrationMm = Math.max(0, c.penetrationM * 1000);
        const phase = phaseByColliderPair.get(pairKey(c.colliderAId, c.colliderBId)) ?? 'stay';
        const pair = canonicalPair(cadA, cadB);
        const pKey = pairKey(pair[0], pair[1]);

        totalContactEvents++;
        if (contactEvents.length < vOpts.maxContactEvents) {
          contactEvents.push({
            stepIndex: k,
            timeSec: r6c(tCur),
            phase,
            bodyA: cadA,
            bodyB: cadB,
            pointMm: r6v([c.pointM[0] * 1000, c.pointM[1] * 1000, c.pointM[2] * 1000]),
            normalAtoB: r6v(c.normalAtoB),
            penetrationMm: r6c(penetrationMm),
            normalImpulseNs: r6c(normalImpulseNs),
            frictionImpulseNs: r6c(frictionImpulseNs),
            normalForceN: r6c(normalForceN),
            frictionForceN: r6c(frictionForceN),
            totalForceN: r6c(totalForceN),
          });
        } else {
          truncatedContacts = true;
        }

        if (normalForceN > peakNormalForceN) peakNormalForceN = normalForceN;
        if (frictionForceN > peakFrictionForceN) peakFrictionForceN = frictionForceN;
        if (totalForceN > peakContactForceN) {
          peakContactForceN = totalForceN;
          peakContactTimeSec = tCur;
          peakContactPair = pair;
        }
        if (penetrationMm > maxPenetrationMm) maxPenetrationMm = penetrationMm;

        let ps = pairStats.get(pKey);
        if (!ps) {
          ps = {
            pair,
            eventCount: 0,
            firstContactTimeSec: tCur,
            lastContactTimeSec: tCur,
            peakNormalForceN: 0,
            peakFrictionForceN: 0,
            peakTotalForceN: 0,
            peakTimeSec: tCur,
            maxPenetrationMm: 0,
          };
          pairStats.set(pKey, ps);
        }
        ps.eventCount++;
        ps.lastContactTimeSec = tCur;
        if (normalForceN > ps.peakNormalForceN) ps.peakNormalForceN = normalForceN;
        if (frictionForceN > ps.peakFrictionForceN) ps.peakFrictionForceN = frictionForceN;
        if (totalForceN > ps.peakTotalForceN) {
          ps.peakTotalForceN = totalForceN;
          ps.peakTimeSec = tCur;
        }
        if (penetrationMm > ps.maxPenetrationMm) ps.maxPenetrationMm = penetrationMm;
      }

      for (const js of state.joints) {
        const acc = jointAccByPhysId.get(js.id);
        if (!acc) continue;
        const jm = acc.meta;
        const bCur = bodyByIdCur.get(jm.childPhysicsId);
        const aCur = bodyByIdCur.get(jm.parentPhysicsId);
        const wRel: Vec3 = bCur && aCur
          ? sub(bCur.angularVelocityRadps, aCur.angularVelocityRadps)
          : (bCur ? [bCur.angularVelocityRadps[0], bCur.angularVelocityRadps[1], bCur.angularVelocityRadps[2]] : [0, 0, 0]);
        const velocity = dot(wRel, jm.axisWorld);
        const position = js.angleRad ?? 0;
        const motorTorqueNm = js.motorImpulseNms !== null ? js.motorImpulseNms / dt : 0;
        const appliedTorqueNm = (driveTorqueByJointPhysId.get(js.id) ?? 0) + motorTorqueNm;
        const reactionTorqueNm = Math.hypot(js.angularImpulseOnBNms[0], js.angularImpulseOnBNms[1], js.angularImpulseOnBNms[2]) / dt;
        const axialReactionNm = Math.abs(dot(js.angularImpulseOnBNms, jm.axisWorld)) / dt;
        const reactionForceN = Math.hypot(js.linearImpulseOnBNs[0], js.linearImpulseOnBNs[1], js.linearImpulseOnBNs[2]) / dt;
        const demandTorqueNm = Math.max(Math.abs(appliedTorqueNm), axialReactionNm);
        const lim = jm.angleLimitsRad;
        const hitPosLimit = lim !== null && (
          position < lim[0] - 1e-6 ||
          position > lim[1] + 1e-6 ||
          ((Math.abs(position - lim[0]) <= 1e-5 || Math.abs(position - lim[1]) <= 1e-5) && axialReactionNm > 1e-4)
        );
        recordJointStep(
          acc,
          k,
          tCur,
          position,
          velocity,
          appliedTorqueNm,
          reactionTorqueNm,
          demandTorqueNm,
          reactionForceN,
          hitPosLimit,
          vOpts.sampleStride,
          steps,
        );
      }
    }
  } finally {
    world.dispose();
  }

  const finalBodyMap = new Map(lastState.bodies.map(b => [b.id, b]));
  const bodySummaries: ForwardDynamicsBodySummary[] = scene.bodyMeta.map(bm => {
    const fin = finalBodyMap.get(bm.physicsId);
    const initMm: [number, number, number] = [bm.initialPositionM[0] * 1000, bm.initialPositionM[1] * 1000, bm.initialPositionM[2] * 1000];
    const finMm: [number, number, number] = fin
      ? [fin.positionM[0] * 1000, fin.positionM[1] * 1000, fin.positionM[2] * 1000]
      : initMm;
    const disp = Math.hypot(finMm[0] - initMm[0], finMm[1] - initMm[1], finMm[2] - initMm[2]);
    const sp = peakSpeedByPhysId.get(bm.physicsId) ?? { lin: 0, ang: 0 };
    return {
      id: bm.cadId,
      name: bm.name,
      kind: bm.kind,
      massKg: r6c(bm.massKg),
      initialPositionMm: r6v(initMm),
      finalPositionMm: r6v(finMm),
      finalOrientationXYZW: fin
        ? [r6c(fin.orientationXYZW[0]), r6c(fin.orientationXYZW[1]), r6c(fin.orientationXYZW[2]), r6c(fin.orientationXYZW[3])]
        : [r6c(bm.initialOrientationXYZW[0]), r6c(bm.initialOrientationXYZW[1]), r6c(bm.initialOrientationXYZW[2]), r6c(bm.initialOrientationXYZW[3])],
      finalVelocityMps: fin ? r6v(fin.velocityMps) : [0, 0, 0],
      finalAngularVelocityRadps: fin ? r6v(fin.angularVelocityRadps) : [0, 0, 0],
      displacementMm: r6c(disp),
      peakLinearSpeedMps: r6c(sp.lin),
      peakAngularSpeedRadps: r6c(sp.ang),
      sleepingAtEnd: fin?.sleeping ?? false,
    };
  });

  const pairSummaries = [...pairStats.values()]
    .sort((a, b) => pairKey(a.pair[0], a.pair[1]).localeCompare(pairKey(b.pair[0], b.pair[1])))
    .map(ps => ({
      pair: ps.pair,
      eventCount: ps.eventCount,
      firstContactTimeSec: r6c(ps.firstContactTimeSec),
      lastContactTimeSec: r6c(ps.lastContactTimeSec),
      peakNormalForceN: r6c(ps.peakNormalForceN),
      peakFrictionForceN: r6c(ps.peakFrictionForceN),
      peakTotalForceN: r6c(ps.peakTotalForceN),
      peakTimeSec: r6c(ps.peakTimeSec),
      maxPenetrationMm: r6c(ps.maxPenetrationMm),
      allowed: !vOpts.disallowContacts || vOpts.allowedPairKeys.has(pairKey(ps.pair[0], ps.pair[1])),
    }));

  return {
    engine: scene.engine,
    engineReason: scene.engineReason,
    sceneDigest: scene.sceneDigest,
    dtSec: scene.dtSec,
    stepsSimulated: steps,
    durationSec: r6c(scene.durationSec),
    gravityMps2: r6v(scene.gravityMps2),
    contacts: {
      totalEvents: totalContactEvents,
      truncated: truncatedContacts,
      ccdHitCount,
      peakNormalForceN: r6c(peakNormalForceN),
      peakFrictionForceN: r6c(peakFrictionForceN),
      peakContactForceN: r6c(peakContactForceN),
      peakContactTimeSec: peakContactTimeSec !== null ? r6c(peakContactTimeSec) : null,
      peakContactPair,
      maxPenetrationMm: r6c(maxPenetrationMm),
      pairSummaries,
      events: contactEvents,
    },
    joints: finalizeJointReports(jointAccs, steps),
    bodies: bodySummaries,
  };
}

function runArticulatedRneaSimulation(
  scene: ForwardDynamicsScene,
  vOpts: ReturnType<typeof validateVerificationOptions>,
): Omit<ForwardDynamicsReport, 'schema' | 'evidenceHash' | 'passed' | 'violations' | 'summary'> {
  const ctx = scene.articulatedContext!;
  const { tree, linkBodies: lbMap, jointDamping, linkLocalBoundsMm } = ctx;
  const dt = scene.dtSec;
  const steps = scene.steps;
  const gVec: Vec3 = [scene.gravityMps2[0], scene.gravityMps2[1], scene.gravityMps2[2]];

  const freeKeys = coordinates(tree);
  const jointByKey = new Map(tree.joints.map(j => [j.key, j]));
  const metaByKey = new Map(scene.jointMeta.map(jm => [jm.jointKey, jm]));
  const jointAccs = scene.jointMeta.map(createJointAccumulator);
  const accByKey = new Map(jointAccs.map(a => [a.meta.jointKey, a]));

  const q: Record<string, number> = {};
  const qd: Record<string, number> = {}; // rad/s for revolute, mm/s for prismatic (matches robot/dynamics.ts)
  for (const k of freeKeys) {
    q[k] = ctx.initialQ[k] ?? 0;
    qd[k] = 0;
  }
  const zeroMap: Record<string, number> = Object.fromEntries(freeKeys.map(k => [k, 0]));

  // Static contact targets: floor & obstacles.
  const floorMeta = scene.bodyMeta.find(b => b.isFloor) ?? null;
  const obstacles = scene.bodyMeta.filter(b => b.isObstacle);
  const substeps = ARTICULATED_SUBSTEPS;
  const h = dt / substeps;

  const quatRotate = (qxyzw: readonly [number, number, number, number], v: Vec3, transpose = false): Vec3 => {
    const [qx, qy, qz, qw] = qxyzw;
    const r00 = 1 - 2 * (qy * qy + qz * qz), r01 = 2 * (qx * qy - qz * qw), r02 = 2 * (qx * qz + qy * qw);
    const r10 = 2 * (qx * qy + qz * qw), r11 = 1 - 2 * (qx * qx + qz * qz), r12 = 2 * (qy * qz - qx * qw);
    const r20 = 2 * (qx * qz - qy * qw), r21 = 2 * (qy * qz + qx * qw), r22 = 1 - 2 * (qx * qx + qy * qy);
    if (transpose) {
      return [
        r00 * v[0] + r10 * v[1] + r20 * v[2],
        r01 * v[0] + r11 * v[1] + r21 * v[2],
        r02 * v[0] + r12 * v[1] + r22 * v[2],
      ];
    }
    return [
      r00 * v[0] + r01 * v[1] + r02 * v[2],
      r10 * v[0] + r11 * v[1] + r12 * v[2],
      r20 * v[0] + r21 * v[1] + r22 * v[2],
    ];
  };

  const contactEvents: ForwardDynamicsContactEvent[] = [];
  let totalContactEvents = 0;
  let truncatedContacts = false;
  let peakNormalForceN = 0;
  let peakFrictionForceN = 0;
  let peakContactForceN = 0;
  let peakContactTimeSec: number | null = null;
  let peakContactPair: [string, string] | null = null;
  let maxPenetrationMm = 0;
  const pairStats = new Map<string, PairAccum>();
  let prevActiveContactPairs = new Set<string>();

  const peakSpeedByCadId = new Map<string, { lin: number; ang: number }>();
  const finalPosMmByCadId = new Map<string, [number, number, number]>();
  const finalOrientationByCadId = new Map<string, [number, number, number, number]>();
  const finalVelMpsByCadId = new Map<string, [number, number, number]>();
  const finalAngVelRadpsByCadId = new Map<string, [number, number, number]>();
  for (const bm of scene.bodyMeta) {
    peakSpeedByCadId.set(bm.cadId, { lin: 0, ang: 0 });
    finalPosMmByCadId.set(bm.cadId, [bm.initialPositionM[0] * 1000, bm.initialPositionM[1] * 1000, bm.initialPositionM[2] * 1000]);
    finalOrientationByCadId.set(bm.cadId, [
      bm.initialOrientationXYZW[0],
      bm.initialOrientationXYZW[1],
      bm.initialOrientationXYZW[2],
      bm.initialOrientationXYZW[3],
    ]);
    finalVelMpsByCadId.set(bm.cadId, [0, 0, 0]);
    finalAngVelRadpsByCadId.set(bm.cadId, [0, 0, 0]);
  }

  // Helper to compute 8 world corners (mm) of a link's local AABB at current FK motion.
  const linkWorldCornersMm = (cadId: string, motion: Motion): Vec3[] => {
    const lb = linkLocalBoundsMm.get(cadId);
    if (!lb) return [];
    const { min, max, placementR: pR, placementT: pT } = lb;
    const xs = [min[0], max[0]], ys = [min[1], max[1]], zs = [min[2], max[2]];
    const corners: Vec3[] = [];
    for (const x of xs) for (const y of ys) for (const z of zs) {
      const placed: Vec3 = [
        pR[0] * x + pR[1] * y + pR[2] * z + pT[0],
        pR[3] * x + pR[4] * y + pR[5] * z + pT[1],
        pR[6] * x + pR[7] * y + pR[8] * z + pT[2],
      ];
      corners.push(applyTo(motion, placed));
    }
    return corners;
  };

  const keyIndex = new Map(freeKeys.map((key, idx) => [key, idx]));

  for (let k = 1; k <= steps; k++) {
    const tStart = (k - 1) * dt;
    const tCur = k * dt;

    // Track step-level peak joint torques & contact events across internal substeps.
    const stepApplied = new Array<number>(freeKeys.length).fill(0);
    const stepReaction = new Array<number>(freeKeys.length).fill(0);
    const stepDemand = new Array<number>(freeKeys.length).fill(0);
    const stepHitLimit = new Array<boolean>(freeKeys.length).fill(false);

    interface StepContactCandidate {
      bodyA: string;
      bodyB: string;
      pointMm: Vec3;
      normalAtoB: Vec3;
      penetrationMm: number;
      normalForceN: number;
      frictionForceN: number;
      totalForceN: number;
      normalImpulseNs: number;
      frictionImpulseNs: number;
    }
    const stepContactsByPair = new Map<string, StepContactCandidate>();
    const worldJointOriginM = new Map<string, Vec3>();
    const worldJointAxis = new Map<string, Vec3>();

    const velocityAtWorldPointMps = (linkId: string, ptM: Vec3): Vec3 => {
      let v: Vec3 = [0, 0, 0];
      for (const jKey of pathOf(tree, linkId)) {
        const j = jointByKey.get(jKey);
        if (!j || j.type === 'fixed') continue;
        const a = worldJointAxis.get(jKey);
        const o = worldJointOriginM.get(jKey);
        if (!a || !o) continue;
        const qdVal = qd[jKey] ?? 0;
        if (j.type === 'prismatic') {
          v = add(v, scale(a, qdVal * 1e-3));
        } else {
          v = add(v, scale(cross(a, sub(ptM, o)), qdVal));
        }
      }
      return v;
    };

    const angularVelocityWorldRadps = (linkId: string): Vec3 => {
      let w: Vec3 = [0, 0, 0];
      for (const jKey of pathOf(tree, linkId)) {
        const j = jointByKey.get(jKey);
        if (!j || j.type === 'fixed' || j.type === 'prismatic') continue;
        const a = worldJointAxis.get(jKey);
        if (!a) continue;
        w = add(w, scale(a, qd[jKey] ?? 0));
      }
      return w;
    };

    for (let s = 0; s < substeps; s++) {
      const tSub = tStart + s * h;
      const fk = forwardKinematics(tree, q);
      const { M } = massMatrix(tree, lbMap, q);
      const Meff = M.map(row => row.slice());
      const bias = rnea(tree, lbMap, q, qd, zeroMap, gVec);

      const tauDrive = new Array<number>(freeKeys.length).fill(0);
      const tauContact = new Array<number>(freeKeys.length).fill(0);
      const tauStop = new Array<number>(freeKeys.length).fill(0);
      const hitLimitFlags = new Array<boolean>(freeKeys.length).fill(false);

      worldJointOriginM.clear();
      worldJointAxis.clear();
      for (const j of tree.joints) {
        const pm = fk.motions.get(j.parent);
        if (!pm) continue;
        const oMm = applyTo(pm, j.origin);
        worldJointOriginM.set(j.key, [oMm[0] * 1e-3, oMm[1] * 1e-3, oMm[2] * 1e-3]);
        const a: Vec3 = [
          pm.R[0] * j.axis[0] + pm.R[1] * j.axis[1] + pm.R[2] * j.axis[2],
          pm.R[3] * j.axis[0] + pm.R[4] * j.axis[1] + pm.R[5] * j.axis[2],
          pm.R[6] * j.axis[0] + pm.R[7] * j.axis[1] + pm.R[8] * j.axis[2],
        ];
        worldJointAxis.set(j.key, a);
      }

      const projectForceToJoints = (linkId: string, ptM: Vec3, forceN: Vec3): void => {
        for (const jKey of pathOf(tree, linkId)) {
          const idx = keyIndex.get(jKey);
          if (idx === undefined) continue;
          const j = jointByKey.get(jKey);
          const a = worldJointAxis.get(jKey);
          const o = worldJointOriginM.get(jKey);
          if (!j || !a || !o) continue;
          if (j.type === 'prismatic') {
            tauContact[idx] += dot(a, forceN);
          } else {
            const Jv = cross(a, sub(ptM, o));
            tauContact[idx] += dot(Jv, forceN);
          }
        }
      };

      const addImplicitContactStabilization = (linkId: string, ptM: Vec3, normalAtoB: Vec3, kC: number, cC: number): void => {
        const jn = new Array<number>(freeKeys.length).fill(0);
        const activeIdxs: number[] = [];
        for (const jKey of pathOf(tree, linkId)) {
          const idx = keyIndex.get(jKey);
          if (idx === undefined) continue;
          const j = jointByKey.get(jKey);
          const a = worldJointAxis.get(jKey);
          const o = worldJointOriginM.get(jKey);
          if (!j || !a || !o) continue;
          jn[idx] = j.type === 'prismatic' ? dot(a, normalAtoB) : dot(cross(a, sub(ptM, o)), normalAtoB);
          if (jn[idx] !== 0) activeIdxs.push(idx);
        }
        const coeff = h * cC + h * h * kC;
        for (const i of activeIdxs) {
          for (const j of activeIdxs) {
            Meff[i][j] += coeff * jn[i] * jn[j];
          }
        }
      };

      // Apply external loads mapped into joint space.
      for (const ld of scene.externalLoads) {
        const s0 = ld.startSec ?? 0;
        const s1 = ld.endSec ?? Infinity;
        if (tSub < s0 - 1e-12 || tSub > s1 + 1e-12) continue;
        const bm = scene.bodyByCadId.get(ld.bodyId);
        const mot = fk.motions.get(ld.bodyId);
        if (!bm || !mot) continue;
        const lb = lbMap.get(ld.bodyId);
        const ptMm = lb ? applyTo(mot, lb.com) : [bm.initialPositionM[0] * 1000, bm.initialPositionM[1] * 1000, bm.initialPositionM[2] * 1000] as Vec3;
        const ptM: Vec3 = [ptMm[0] * 1e-3, ptMm[1] * 1e-3, ptMm[2] * 1e-3];
        if (ld.forceN) projectForceToJoints(ld.bodyId, ptM, [ld.forceN[0], ld.forceN[1], ld.forceN[2]]);
        if (ld.torqueNm) {
          for (const jKey of pathOf(tree, ld.bodyId)) {
            const idx = keyIndex.get(jKey);
            const a = worldJointAxis.get(jKey);
            if (idx !== undefined && a && jointByKey.get(jKey)?.type !== 'prismatic') {
              tauContact[idx] += dot(a, ld.torqueNm);
            }
          }
        }
      }

      // Detect contacts between moving links and floor / static obstacles.
      const applySubstepContact = (
        linkId: string,
        otherId: string,
        ptMm: Vec3,
        normalAtoB: Vec3,
        depthM: number,
        muDyn: number,
        massKg: number,
      ) => {
        const ptM: Vec3 = [ptMm[0] * 1e-3, ptMm[1] * 1e-3, ptMm[2] * 1e-3];
        const vPt = velocityAtWorldPointMps(linkId, ptM);
        const vn = dot(vPt, normalAtoB);
        const mEff = Math.max(0.02, massKg);
        const kC = Math.min(25_000, Math.max(800, mEff * 18_000));
        const cC = 2 * 0.85 * Math.sqrt(kC * mEff);
        const normalForceN = Math.max(0, kC * depthM - cC * Math.min(0, vn));
        const vTang = sub(vPt, scale(normalAtoB, vn));
        const vtSpeed = len(vTang);
        const frictionForceN = vtSpeed > 1e-9 ? Math.min(muDyn * normalForceN, cC * vtSpeed) : 0;
        const frictionVec = vtSpeed > 1e-9 ? scale(vTang, -frictionForceN / vtSpeed) : ([0, 0, 0] as Vec3);
        const totalForceVec = add(scale(normalAtoB, normalForceN), frictionVec);
        projectForceToJoints(linkId, ptM, totalForceVec);
        addImplicitContactStabilization(linkId, ptM, normalAtoB, kC, cC);

        const totalForceN = Math.hypot(normalForceN, frictionForceN);
        const pair = canonicalPair(linkId, otherId);
        const pKey = pairKey(pair[0], pair[1]);
        const penMm = depthM * 1000;
        const prev = stepContactsByPair.get(pKey);
        if (!prev) {
          stepContactsByPair.set(pKey, {
            bodyA: otherId,
            bodyB: linkId,
            pointMm: ptMm,
            normalAtoB,
            penetrationMm: penMm,
            normalForceN,
            frictionForceN,
            totalForceN,
            normalImpulseNs: normalForceN * h,
            frictionImpulseNs: frictionForceN * h,
          });
        } else {
          prev.normalImpulseNs += normalForceN * h;
          prev.frictionImpulseNs += frictionForceN * h;
          if (penMm > prev.penetrationMm) prev.penetrationMm = penMm;
          if (totalForceN > prev.totalForceN) {
            prev.pointMm = ptMm;
            prev.normalAtoB = normalAtoB;
            prev.normalForceN = normalForceN;
            prev.frictionForceN = frictionForceN;
            prev.totalForceN = totalForceN;
          }
        }
      };

      for (const l of tree.links) {
        if (l.part === null || l.id === tree.base) continue;
        const mot = fk.motions.get(l.id);
        const bm = scene.bodyByCadId.get(l.id);
        if (!mot || !bm) continue;
        const corners = linkWorldCornersMm(l.id, mot);
        if (corners.length === 0) continue;

        if (scene.floorZMm !== null) {
          let worstDepthMm = 0;
          let worstPt: Vec3 | null = null;
          for (const c of corners) {
            const depthMm = scene.floorZMm - c[2];
            if (depthMm > worstDepthMm) { worstDepthMm = depthMm; worstPt = c; }
          }
          if (worstPt && worstDepthMm > 1e-6) {
            applySubstepContact(l.id, floorMeta?.cadId ?? 'floor', worstPt, [0, 0, 1], worstDepthMm * 1e-3, bm.frictionDynamic, bm.massKg);
          }
        }

        for (const obs of obstacles) {
          const obsCenterMm: Vec3 = [obs.initialPositionM[0] * 1000, obs.initialPositionM[1] * 1000, obs.initialPositionM[2] * 1000];
          const obsHeMm: Vec3 = [obs.halfExtentsM[0] * 1000, obs.halfExtentsM[1] * 1000, obs.halfExtentsM[2] * 1000];
          let bestDepthMm = 0;
          let bestPt: Vec3 | null = null;
          let bestNormal: Vec3 = [0, 0, 1];
          if (obs.colliderShape === 'sphere') {
            const radMm = obsHeMm[0];
            for (const c of corners) {
              const diff = sub(c, obsCenterMm);
              const dist = len(diff);
              const depthMm = radMm - dist;
              if (depthMm > bestDepthMm) {
                bestDepthMm = depthMm;
                bestPt = c;
                bestNormal = dist > 1e-9 ? scale(diff, 1 / dist) : [0, 0, 1];
              }
            }
          } else {
            for (const c of corners) {
              const dLocal = quatRotate(obs.initialOrientationXYZW, sub(c, obsCenterMm), true);
              const px = obsHeMm[0] - Math.abs(dLocal[0]);
              const py = obsHeMm[1] - Math.abs(dLocal[1]);
              const pz = obsHeMm[2] - Math.abs(dLocal[2]);
              if (px > 0 && py > 0 && pz > 0) {
                let depthMm = px;
                let nLocal: Vec3 = [dLocal[0] >= 0 ? 1 : -1, 0, 0];
                if (py < depthMm) { depthMm = py; nLocal = [0, dLocal[1] >= 0 ? 1 : -1, 0]; }
                if (pz < depthMm) { depthMm = pz; nLocal = [0, 0, dLocal[2] >= 0 ? 1 : -1]; }
                if (depthMm > bestDepthMm) {
                  bestDepthMm = depthMm;
                  bestPt = c;
                  bestNormal = quatRotate(obs.initialOrientationXYZW, nLocal, false);
                }
              }
            }
          }
          if (bestPt && bestDepthMm > 1e-6) {
            applySubstepContact(l.id, obs.cadId, bestPt, bestNormal, bestDepthMm * 1e-3, Math.min(bm.frictionDynamic, obs.frictionDynamic), bm.massKg);
          }
        }
      }

      // Evaluate drives, viscous damping, and joint limit stops with implicit SPD stabilization.
      const rhs = new Array<number>(freeKeys.length).fill(0);
      for (let i = 0; i < freeKeys.length; i++) {
        const jk = freeKeys[i];
        const jm = metaByKey.get(jk);
        const j = jointByKey.get(jk)!;
        const qVal = q[jk];
        const qdVal = qd[jk];
        const qToSiScale = j.type === 'prismatic' ? 1000 : 1;
        const qdSi = j.type === 'prismatic' ? qdVal * 1e-3 : qdVal;
        const drv = evaluateDriveWithGains(jm?.drive ?? null, tSub, qVal, qdVal);
        tauDrive[i] = drv.tau;

        let stopTau = 0;
        let kStop = 0;
        let cStop = 0;
        const lim = jm?.angleLimitsRad ?? null;
        if (lim !== null) {
          const mDiag = Math.max(1e-5, M[i][i]);
          if (qVal < lim[0]) {
            hitLimitFlags[i] = true;
            kStop = Math.min(2_000, Math.max(40, mDiag * 6_000));
            cStop = 2 * 0.9 * Math.sqrt(kStop * mDiag);
            const penSi = j.type === 'prismatic' ? (lim[0] - qVal) * 1e-3 : (lim[0] - qVal);
            stopTau = kStop * penSi - cStop * Math.min(0, qdSi);
          } else if (qVal > lim[1]) {
            hitLimitFlags[i] = true;
            kStop = Math.min(2_000, Math.max(40, mDiag * 6_000));
            cStop = 2 * 0.9 * Math.sqrt(kStop * mDiag);
            const penSi = j.type === 'prismatic' ? (qVal - lim[1]) * 1e-3 : (qVal - lim[1]);
            stopTau = -kStop * penSi - cStop * Math.max(0, qdSi);
          }
        }
        tauStop[i] = stopTau;
        const dampTau = -jointDamping * qdSi;
        rhs[i] = drv.tau + tauContact[i] + stopTau + dampTau - (bias[jk] ?? 0);

        Meff[i][i] += h * (jointDamping + drv.kdEff * qToSiScale + cStop) + h * h * (drv.kpEff * qToSiScale + kStop);
      }

      const qddSi = freeKeys.length > 0 ? solveDenseLinear(Meff, rhs) : [];

      for (let i = 0; i < freeKeys.length; i++) {
        const jk = freeKeys[i];
        const j = jointByKey.get(jk)!;
        const scaleOut = j.type === 'prismatic' ? 1000 : 1;
        qd[jk] += qddSi[i] * scaleOut * h;
        q[jk] += qd[jk] * h;

        const applied = tauDrive[i];
        const reaction = Math.abs(tauStop[i]) + Math.abs(tauContact[i]);
        const demand = Math.max(Math.abs(applied), Math.abs(tauStop[i]));
        if (Math.abs(applied) >= Math.abs(stepApplied[i])) stepApplied[i] = applied;
        if (reaction > stepReaction[i]) stepReaction[i] = reaction;
        if (demand > stepDemand[i]) stepDemand[i] = demand;
        if (hitLimitFlags[i]) stepHitLimit[i] = true;
      }
    }

    // Emit outer-step contact events & pair summaries.
    const curActiveContactPairs = new Set<string>();
    for (const [pKey, c] of stepContactsByPair) {
      curActiveContactPairs.add(pKey);
      const phase: 'begin' | 'stay' = prevActiveContactPairs.has(pKey) ? 'stay' : 'begin';
      const pair = canonicalPair(c.bodyA, c.bodyB);
      totalContactEvents++;
      if (contactEvents.length < vOpts.maxContactEvents) {
        contactEvents.push({
          stepIndex: k,
          timeSec: r6c(tCur),
          phase,
          bodyA: c.bodyA,
          bodyB: c.bodyB,
          pointMm: r6v(c.pointMm),
          normalAtoB: r6v(c.normalAtoB),
          penetrationMm: r6c(c.penetrationMm),
          normalImpulseNs: r6c(c.normalImpulseNs),
          frictionImpulseNs: r6c(c.frictionImpulseNs),
          normalForceN: r6c(c.normalForceN),
          frictionForceN: r6c(c.frictionForceN),
          totalForceN: r6c(c.totalForceN),
        });
      } else {
        truncatedContacts = true;
      }
      if (c.normalForceN > peakNormalForceN) peakNormalForceN = c.normalForceN;
      if (c.frictionForceN > peakFrictionForceN) peakFrictionForceN = c.frictionForceN;
      if (c.totalForceN > peakContactForceN) {
        peakContactForceN = c.totalForceN;
        peakContactTimeSec = tCur;
        peakContactPair = pair;
      }
      if (c.penetrationMm > maxPenetrationMm) maxPenetrationMm = c.penetrationMm;

      let ps = pairStats.get(pKey);
      if (!ps) {
        ps = {
          pair,
          eventCount: 0,
          firstContactTimeSec: tCur,
          lastContactTimeSec: tCur,
          peakNormalForceN: 0,
          peakFrictionForceN: 0,
          peakTotalForceN: 0,
          peakTimeSec: tCur,
          maxPenetrationMm: 0,
        };
        pairStats.set(pKey, ps);
      }
      ps.eventCount++;
      ps.lastContactTimeSec = tCur;
      if (c.normalForceN > ps.peakNormalForceN) ps.peakNormalForceN = c.normalForceN;
      if (c.frictionForceN > ps.peakFrictionForceN) ps.peakFrictionForceN = c.frictionForceN;
      if (c.totalForceN > ps.peakTotalForceN) {
        ps.peakTotalForceN = c.totalForceN;
        ps.peakTimeSec = tCur;
      }
      if (c.penetrationMm > ps.maxPenetrationMm) ps.maxPenetrationMm = c.penetrationMm;
    }
    prevActiveContactPairs = curActiveContactPairs;

    // Record outer-step joint samples.
    for (let i = 0; i < freeKeys.length; i++) {
      const jk = freeKeys[i];
      const acc = accByKey.get(jk);
      if (acc) {
        recordJointStep(
          acc,
          k,
          tCur,
          q[jk],
          qd[jk],
          stepApplied[i],
          stepReaction[i],
          stepDemand[i],
          0,
          stepHitLimit[i],
          vOpts.sampleStride,
          steps,
        );
      }
    }

    // Track link speeds and final poses.
    const fkAfter = forwardKinematics(tree, q);
    worldJointOriginM.clear();
    worldJointAxis.clear();
    for (const j of tree.joints) {
      const pm = fkAfter.motions.get(j.parent);
      if (!pm) continue;
      const oMm = applyTo(pm, j.origin);
      worldJointOriginM.set(j.key, [oMm[0] * 1e-3, oMm[1] * 1e-3, oMm[2] * 1e-3]);
      const a: Vec3 = [
        pm.R[0] * j.axis[0] + pm.R[1] * j.axis[1] + pm.R[2] * j.axis[2],
        pm.R[3] * j.axis[0] + pm.R[4] * j.axis[1] + pm.R[5] * j.axis[2],
        pm.R[6] * j.axis[0] + pm.R[7] * j.axis[1] + pm.R[8] * j.axis[2],
      ];
      worldJointAxis.set(j.key, a);
    }
    for (const l of tree.links) {
      if (l.part === null) continue;
      const mot = fkAfter.motions.get(l.id);
      const bm = scene.bodyByCadId.get(l.id);
      if (!mot || !bm) continue;
      const initWorldMm: Vec3 = [bm.initialPositionM[0] * 1000, bm.initialPositionM[1] * 1000, bm.initialPositionM[2] * 1000];
      const posMm = applyTo(mot, initWorldMm);
      const lb = linkLocalBoundsMm.get(l.id);
      const rWorld = lb
        ? [
            mot.R[0] * lb.placementR[0] + mot.R[1] * lb.placementR[3] + mot.R[2] * lb.placementR[6],
            mot.R[0] * lb.placementR[1] + mot.R[1] * lb.placementR[4] + mot.R[2] * lb.placementR[7],
            mot.R[0] * lb.placementR[2] + mot.R[1] * lb.placementR[5] + mot.R[2] * lb.placementR[8],
            mot.R[3] * lb.placementR[0] + mot.R[4] * lb.placementR[3] + mot.R[5] * lb.placementR[6],
            mot.R[3] * lb.placementR[1] + mot.R[4] * lb.placementR[4] + mot.R[5] * lb.placementR[7],
            mot.R[3] * lb.placementR[2] + mot.R[4] * lb.placementR[5] + mot.R[5] * lb.placementR[8],
            mot.R[6] * lb.placementR[0] + mot.R[7] * lb.placementR[3] + mot.R[8] * lb.placementR[6],
            mot.R[6] * lb.placementR[1] + mot.R[7] * lb.placementR[4] + mot.R[8] * lb.placementR[7],
            mot.R[6] * lb.placementR[2] + mot.R[7] * lb.placementR[5] + mot.R[8] * lb.placementR[8],
          ]
        : mot.R;
      const qWorld = mat3ToQuatXYZW(rWorld);
      const vMps = velocityAtWorldPointMps(l.id, [posMm[0] * 1e-3, posMm[1] * 1e-3, posMm[2] * 1e-3]);
      const wRadps = angularVelocityWorldRadps(l.id);
      finalPosMmByCadId.set(l.id, [posMm[0], posMm[1], posMm[2]]);
      finalOrientationByCadId.set(l.id, [qWorld[0], qWorld[1], qWorld[2], qWorld[3]]);
      finalVelMpsByCadId.set(l.id, [vMps[0], vMps[1], vMps[2]]);
      finalAngVelRadpsByCadId.set(l.id, [wRadps[0], wRadps[1], wRadps[2]]);
      const sp = peakSpeedByCadId.get(l.id);
      if (sp) {
        const lin = len(vMps);
        const ang = len(wRadps);
        if (lin > sp.lin) sp.lin = lin;
        if (ang > sp.ang) sp.ang = ang;
      }
    }
  }

  const bodySummaries: ForwardDynamicsBodySummary[] = scene.bodyMeta.map(bm => {
    const initMm: [number, number, number] = [bm.initialPositionM[0] * 1000, bm.initialPositionM[1] * 1000, bm.initialPositionM[2] * 1000];
    const finMm = finalPosMmByCadId.get(bm.cadId) ?? initMm;
    const finQuat = finalOrientationByCadId.get(bm.cadId) ?? [
      bm.initialOrientationXYZW[0],
      bm.initialOrientationXYZW[1],
      bm.initialOrientationXYZW[2],
      bm.initialOrientationXYZW[3],
    ];
    const finVel = finalVelMpsByCadId.get(bm.cadId) ?? [0, 0, 0] as [number, number, number];
    const finAngVel = finalAngVelRadpsByCadId.get(bm.cadId) ?? [0, 0, 0] as [number, number, number];
    const sp = peakSpeedByCadId.get(bm.cadId) ?? { lin: 0, ang: 0 };
    const disp = Math.hypot(finMm[0] - initMm[0], finMm[1] - initMm[1], finMm[2] - initMm[2]);
    return {
      id: bm.cadId,
      name: bm.name,
      kind: bm.kind,
      massKg: r6c(bm.massKg),
      initialPositionMm: r6v(initMm),
      finalPositionMm: r6v(finMm),
      finalOrientationXYZW: [r6c(finQuat[0]), r6c(finQuat[1]), r6c(finQuat[2]), r6c(finQuat[3])],
      finalVelocityMps: r6v(finVel),
      finalAngularVelocityRadps: r6v(finAngVel),
      displacementMm: r6c(disp),
      peakLinearSpeedMps: r6c(sp.lin),
      peakAngularSpeedRadps: r6c(sp.ang),
      sleepingAtEnd: false,
    };
  });

  const pairSummaries = [...pairStats.values()]
    .sort((a, b) => pairKey(a.pair[0], a.pair[1]).localeCompare(pairKey(b.pair[0], b.pair[1])))
    .map(ps => ({
      pair: ps.pair,
      eventCount: ps.eventCount,
      firstContactTimeSec: r6c(ps.firstContactTimeSec),
      lastContactTimeSec: r6c(ps.lastContactTimeSec),
      peakNormalForceN: r6c(ps.peakNormalForceN),
      peakFrictionForceN: r6c(ps.peakFrictionForceN),
      peakTotalForceN: r6c(ps.peakTotalForceN),
      peakTimeSec: r6c(ps.peakTimeSec),
      maxPenetrationMm: r6c(ps.maxPenetrationMm),
      allowed: !vOpts.disallowContacts || vOpts.allowedPairKeys.has(pairKey(ps.pair[0], ps.pair[1])),
    }));

  return {
    engine: scene.engine,
    engineReason: scene.engineReason,
    sceneDigest: scene.sceneDigest,
    dtSec: scene.dtSec,
    stepsSimulated: steps,
    durationSec: r6c(scene.durationSec),
    gravityMps2: r6v(scene.gravityMps2),
    contacts: {
      totalEvents: totalContactEvents,
      truncated: truncatedContacts,
      ccdHitCount: 0,
      peakNormalForceN: r6c(peakNormalForceN),
      peakFrictionForceN: r6c(peakFrictionForceN),
      peakContactForceN: r6c(peakContactForceN),
      peakContactTimeSec: peakContactTimeSec !== null ? r6c(peakContactTimeSec) : null,
      peakContactPair,
      maxPenetrationMm: r6c(maxPenetrationMm),
      pairSummaries,
      events: contactEvents,
    },
    joints: finalizeJointReports(jointAccs, steps),
    bodies: bodySummaries,
  };
}

function finalizeReport(
  raw: Omit<ForwardDynamicsReport, 'schema' | 'evidenceHash' | 'passed' | 'violations' | 'summary'>,
  vOpts: ReturnType<typeof validateVerificationOptions>,
): ForwardDynamicsReport {
  const violations: ForwardDynamicsViolation[] = [];
  let peakJointTorqueNm = 0;
  let maxTorqueLimitRatio: number | null = null;
  let torqueLimitViolationCount = 0;
  let jointLimitViolationCount = 0;

  for (const jr of raw.joints) {
    if (jr.peakTorqueNm > peakJointTorqueNm) peakJointTorqueNm = jr.peakTorqueNm;
    if (jr.maxLimitRatio !== null && (maxTorqueLimitRatio === null || jr.maxLimitRatio > maxTorqueLimitRatio)) {
      maxTorqueLimitRatio = jr.maxLimitRatio;
    }
    if (jr.torqueLimitExceeded) {
      torqueLimitViolationCount++;
      if (vOpts.failOnTorqueLimit) {
        violations.push({
          kind: 'TORQUE_LIMIT_EXCEEDED',
          entityId: jr.jointKey,
          timeSec: jr.firstExceedanceTimeSec ?? jr.peakTorqueTimeSec,
          measured: jr.peakTorqueNm,
          limit: jr.torqueLimitNm,
          message: `Joint "${jr.jointKey}" peaked at ${jr.peakTorqueNm} ${jr.unitTorque} (limit ${jr.torqueLimitNm} ${jr.unitTorque}, ratio ${jr.maxLimitRatio}).`,
        });
      }
    }
    if (jr.positionLimitExceeded) {
      jointLimitViolationCount++;
      if (vOpts.failOnJointLimit) {
        const lim = jr.angleLimitsRad;
        const lowExcess = lim ? lim[0] - jr.minPosition : 0;
        const highExcess = lim ? jr.maxPosition - lim[1] : 0;
        const hitLower = lim !== null && lowExcess > highExcess;
        violations.push({
          kind: 'JOINT_LIMIT_EXCEEDED',
          entityId: jr.jointKey,
          timeSec: jr.firstPositionLimitTimeSec ?? 0,
          measured: hitLower ? jr.minPosition : jr.maxPosition,
          limit: lim ? (hitLower ? lim[0] : lim[1]) : null,
          message: `Joint "${jr.jointKey}" hit/exceeded its position limit [${lim?.[0]}, ${lim?.[1]}] ${jr.unitPosition}.`,
        });
      }
    }
  }

  if (vOpts.maxContactForceN !== null && raw.contacts.peakContactForceN > vOpts.maxContactForceN + 1e-9) {
    violations.push({
      kind: 'CONTACT_FORCE_EXCEEDED',
      entityId: raw.contacts.peakContactPair ? raw.contacts.peakContactPair.join('~') : 'scene',
      timeSec: raw.contacts.peakContactTimeSec ?? 0,
      measured: raw.contacts.peakContactForceN,
      limit: vOpts.maxContactForceN,
      message: `Peak contact force ${raw.contacts.peakContactForceN} N exceeded limit ${vOpts.maxContactForceN} N.`,
    });
  }

  if (vOpts.disallowContacts) {
    for (const ps of raw.contacts.pairSummaries) {
      if (!ps.allowed) {
        violations.push({
          kind: 'DISALLOWED_CONTACT',
          entityId: ps.pair.join('~'),
          timeSec: ps.firstContactTimeSec,
          measured: ps.peakTotalForceN,
          limit: 0,
          message: `Disallowed contact between "${ps.pair[0]}" and "${ps.pair[1]}" at t=${ps.firstContactTimeSec} s (peak ${ps.peakTotalForceN} N).`,
        });
      }
    }
  }

  const bodyWithoutHash = {
    schema: FORWARD_DYNAMICS_REPORT_SCHEMA,
    ...raw,
    passed: violations.length === 0,
    violations,
    summary: {
      peakContactForceN: raw.contacts.peakContactForceN,
      contactPairCount: raw.contacts.pairSummaries.length,
      peakJointTorqueNm: r6c(peakJointTorqueNm),
      maxTorqueLimitRatio,
      torqueLimitViolationCount,
      jointLimitViolationCount,
    },
  };

  return {
    ...bodyWithoutHash,
    evidenceHash: digestOf(bodyWithoutHash),
  };
}

/** Run deterministic rigid-body forward dynamics verification synchronously on a StudioDoc & bodies. */
export function verifyForwardDynamics(
  doc: StudioDoc,
  bodies: readonly BodyResult[],
  options: ForwardDynamicsVerificationOptions = {},
): ForwardDynamicsReport {
  const vOpts = validateVerificationOptions(options);
  const scene = buildForwardDynamicsScene(doc, bodies, options);
  const raw = scene.engine === 'barocss-physics-world'
    ? runPhysicsWorldSimulation(scene, vOpts)
    : runArticulatedRneaSimulation(scene, vOpts);
  return finalizeReport(raw, vOpts);
}

/** Run deterministic rigid-body forward dynamics verification asynchronously, evaluating instances via `evaluate`. */
export async function verifyForwardDynamicsAsync(
  doc: StudioDoc,
  bodies: readonly BodyResult[],
  evaluate: EvaluateFn,
  options: ForwardDynamicsVerificationOptions = {},
): Promise<ForwardDynamicsReport> {
  const vOpts = validateVerificationOptions(options);
  const scene = await buildForwardDynamicsSceneAsync(doc, bodies, evaluate, options);
  const raw = scene.engine === 'barocss-physics-world'
    ? runPhysicsWorldSimulation(scene, vOpts)
    : runArticulatedRneaSimulation(scene, vOpts);
  return finalizeReport(raw, vOpts);
}

/** Extract canonical numeric OutcomeMetrics from a ForwardDynamicsReport for outcome ledger tracking (#4452, #4789). */
export function forwardDynamicsOutcomeMetrics(report: ForwardDynamicsReport): OutcomeMetrics {
  return {
    passed: report.passed ? 1 : 0,
    violationCount: report.violations.length,
    peakContactForceN: report.contacts.peakContactForceN,
    contactEventCount: report.contacts.totalEvents,
    contactPairCount: report.contacts.pairSummaries.length,
    maxPenetrationMm: report.contacts.maxPenetrationMm,
    peakJointTorqueNm: report.summary.peakJointTorqueNm,
    maxTorqueLimitRatio: report.summary.maxTorqueLimitRatio,
    torqueLimitViolationCount: report.summary.torqueLimitViolationCount,
    jointLimitViolationCount: report.summary.jointLimitViolationCount,
    simulatedDurationSec: report.durationSec,
    stepsSimulated: report.stepsSimulated,
  };
}

export interface RecordForwardDynamicsOutcomeInput {
  readonly id?: string;
  readonly recordedAt?: string;
  readonly actor: OutcomeActor;
  readonly operation?: string;
  readonly baseline: { readonly revision: string; readonly report: ForwardDynamicsReport; readonly capturedAt?: string };
  readonly result: { readonly revision: string; readonly report: ForwardDynamicsReport; readonly capturedAt?: string };
  readonly ledger?: readonly OutcomeLedgerRecord[];
}

export interface RecordForwardDynamicsOutcomeResult {
  readonly record: OutcomeLedgerRecord;
  readonly ledger: readonly OutcomeLedgerRecord[];
  readonly verification: OutcomeVerificationResult;
}

/**
 * Record a baseline -> candidate forward dynamics verification run into the content-addressed
 * outcome ledger using the result report's deterministic SHA-256 `evidenceHash`.
 */
export function recordForwardDynamicsOutcome(
  input: RecordForwardDynamicsOutcomeInput,
): RecordForwardDynamicsOutcomeResult {
  const entryInput = {
    ...(input.id !== undefined ? { id: input.id } : {}),
    ...(input.recordedAt !== undefined ? { recordedAt: input.recordedAt } : {}),
    actor: input.actor,
    operation: input.operation ?? 'verify_forward_dynamics',
    baseline: {
      revision: input.baseline.revision,
      metrics: forwardDynamicsOutcomeMetrics(input.baseline.report),
      ...(input.baseline.capturedAt !== undefined ? { capturedAt: input.baseline.capturedAt } : {}),
    },
    result: {
      revision: input.result.revision,
      metrics: forwardDynamicsOutcomeMetrics(input.result.report),
      ...(input.result.capturedAt !== undefined ? { capturedAt: input.result.capturedAt } : {}),
    },
    evidenceHash: input.result.report.evidenceHash,
  };
  const ledger = input.ledger
    ? appendOutcomeLedger(input.ledger, entryInput)
    : [recordOutcomeLedgerEntry(entryInput)];
  const record = ledger[ledger.length - 1];
  return {
    record,
    ledger,
    verification: verifyOutcomeLedgerRecord(record),
  };
}

/** Structured agent/MCP tool definition metadata (ready for #4787 catalog integration without mutating frozen v2 schema). */
export const FORWARD_DYNAMICS_TOOL_SCHEMA = Object.freeze({
  name: 'verify_forward_dynamics',
  description:
    'Run deterministic rigid-body forward dynamics time integration from an assembly/robot document, reporting contact events, peak contact forces, joint torque time-series vs limits, pass/fail verdict, and SHA-256 evidenceHash.',
  input_schema: {
    type: 'object',
    properties: {
      dtSec: { type: 'number', description: 'Fixed time step in seconds ([1/240, 1/30], default 1/120).' },
      durationSec: { type: 'number', description: 'Simulated duration in seconds (default 1.0).' },
      steps: { type: 'integer', description: 'Explicit step count (1..3600; overrides durationSec).' },
      gravityMps2: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 },
      floorZMm: { type: ['number', 'null'], description: 'Optional horizontal floor Z elevation in mm.' },
      obstacles: { type: 'array', items: { type: 'object' } },
      bodyRoles: { type: 'object', additionalProperties: { type: 'string', enum: ['dynamic', 'static', 'kinematic'] } },
      jointTorqueLimitsNm: { type: 'object', additionalProperties: { type: 'number' } },
      jointLimitsRad: { type: 'object', additionalProperties: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 } },
      jointDrives: { type: 'object' },
      externalLoads: { type: 'array', items: { type: 'object' } },
      maxContactForceN: { type: 'number' },
      disallowContacts: { type: 'boolean' },
      allowedContactPairs: { type: 'array', items: { type: 'array', items: { type: 'string' }, minItems: 2, maxItems: 2 } },
      failOnTorqueLimit: { type: 'boolean' },
      failOnJointLimit: { type: 'boolean' },
      solver: { type: 'string', enum: ['auto', 'physics-world', 'articulated-rnea-contact'] },
      sampleStride: { type: 'integer' },
    },
    additionalProperties: false,
  },
} as const);

export interface RunForwardDynamicsToolInput {
  readonly doc: StudioDoc;
  readonly bodies: readonly BodyResult[];
  readonly args?: Record<string, unknown>;
  readonly evaluate?: EvaluateFn;
}

export type RunForwardDynamicsToolOutput =
  | { readonly ok: true; readonly report: ForwardDynamicsReport; readonly summary: string }
  | { readonly ok: false; readonly code: string; readonly message: string };

/** Structured agent verification runner (read-only; never mutates the document). */
export async function runForwardDynamicsVerificationTool(
  input: RunForwardDynamicsToolInput,
): Promise<RunForwardDynamicsToolOutput> {
  try {
    const options = (input.args ?? {}) as ForwardDynamicsVerificationOptions;
    const report = input.evaluate
      ? await verifyForwardDynamicsAsync(input.doc, input.bodies, input.evaluate, options)
      : verifyForwardDynamics(input.doc, input.bodies, options);
    const summary = report.passed
      ? `PASS (${report.engine}, ${report.stepsSimulated} steps, peak contact ${report.summary.peakContactForceN} N, peak torque ${report.summary.peakJointTorqueNm} N·m)`
      : `FAIL (${report.violations.length} violation(s): ${report.violations.map(v => `${v.kind}@${v.entityId}`).join(', ')})`;
    return { ok: true, report, summary };
  } catch (err) {
    const code = err && typeof err === 'object' && 'code' in err && typeof (err as { code: unknown }).code === 'string'
      ? (err as { code: string }).code
      : 'FORWARD_DYNAMICS_INPUT';
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, code, message };
  }
}
