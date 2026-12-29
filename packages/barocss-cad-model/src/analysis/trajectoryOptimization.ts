/**
 * #4791 — Deterministic robot trajectory time-allocation & profile optimization.
 *
 * Optimizes per-segment `trapezoid` / `s-curve` motion profiles against live RNEA inverse
 * dynamics (`moveTorques` / `rnea`) under per-joint torque, velocity, acceleration (and jerk)
 * limits for `'min_time' | 'min_energy' | 'min_peak_torque' | 'weighted'` objectives, returning
 * baseline vs optimized deltas, phase-plane TOPP lower bounds, outcome-ledger metrics, and a
 * directly replayable `MotionPath` ready to save into `doc.robot.motions`.
 */
import type { MotionPath } from '../doc/domainTypes';
import type { StudioDoc } from '../doc/types';
import { solveDoc } from '../assembly/edit';
import { evaluateDoc, type BodyResult, type EvalResult } from '../engine/evaluate';
import { refusal } from '../engine/refusal';
import {
  coordinates,
  linkBodies,
  moveTorques,
  rnea,
  STANDARD_GRAVITY,
  type LinkBody,
  type MoveLimits,
} from '../robot/dynamics';
import type { Joint, JointTree } from '../robot/joints';
import { checkPath, motionNamed, motionOf, timedPathOf } from '../robot/motion';
import { onSegment, sCurve, trapezoid, type Profile, type ProfileKind } from '../robot/profile';
import { readRobot } from '../robot/settings';
import type { JointLimits, TimedPath } from '../robot/timing';
import { partsOf, robotViewOf, treeOf, type RobotView } from '../robot/verbs';
import { digestOf, documentRevision } from '../util/digest';
import { r6 } from '../util/round';
import {
  appendOutcomeLedger,
  recordOutcomeLedgerEntry,
  verifyOutcomeLedgerRecord,
  type OutcomeActor,
  type OutcomeLedgerRecord,
  type OutcomeMetrics,
  type OutcomeVerificationResult,
} from './outcomeLedger';

export const TRAJECTORY_OPTIMIZATION_REPORT_SCHEMA = 'barocss.trajectory-optimization-report/v1' as const;

export type TrajectoryOptimizationObjective = 'min_time' | 'min_energy' | 'min_peak_torque' | 'weighted';

export interface TrajectoryOptimizationWeights {
  readonly time?: number;
  readonly energy?: number;
  readonly peakTorque?: number;
}

export interface TrajectoryJointConstraint {
  /** Maximum allowable absolute torque (N·m for revolute/continuous) or force (N for prismatic). */
  readonly maxTorqueNm?: number;
  /** Maximum velocity in rad/s (revolute/continuous) or mm/s (prismatic). */
  readonly maxVelocityRadPerSec?: number;
  /** Maximum acceleration in rad/s² (revolute/continuous) or mm/s² (prismatic). */
  readonly maxAccelRadPerSec2?: number;
  /** Maximum jerk in rad/s³ (revolute/continuous) or mm/s³ (prismatic); required for 's-curve'. */
  readonly maxJerkRadPerSec3?: number;
}

export interface TrajectoryBaselineJointRate {
  readonly velocity: number;
  readonly acceleration: number;
  readonly jerk?: number;
}

export interface TrajectoryOptimizationOptions {
  /** Name of an existing motion in `doc.robot.motions` to optimize. */
  readonly motionName?: string;
  /** Explicit baseline `MotionPath` (in document units: degrees/mm) to optimize. */
  readonly motion?: MotionPath;
  /** Explicit joint-space waypoints in SI units (rad for turning joints, mm for slides). */
  readonly waypointsRad?: readonly Readonly<Record<string, number>>[];
  /** Motion profile kind ('trapezoid' | 's-curve'; defaults to baseline motion profile or 'trapezoid'). */
  readonly profile?: ProfileKind;
  /** Explicit baseline joint rates in SI (overrides motion limits for baseline warm-start evaluation). */
  readonly baselineLimitsSi?: Readonly<Record<string, TrajectoryBaselineJointRate>> & {
    readonly default?: TrajectoryBaselineJointRate;
  };
  /** Optimization objective (default: 'min_time'). */
  readonly objective?: TrajectoryOptimizationObjective;
  /** Dimensionless objective weights when objective === 'weighted' (all >= 0, sum > 0). */
  readonly weights?: TrajectoryOptimizationWeights;
  /** Per-joint torque & kinematic limits (SI: N·m or N, rad/s or mm/s, rad/s² or mm/s²). */
  readonly jointLimits?: Readonly<Record<string, TrajectoryJointConstraint>> & {
    readonly default?: TrajectoryJointConstraint;
  };
  /** Optional upper bound on total trajectory duration (s). */
  readonly maxDurationSec?: number;
  /** World gravity vector in m/s² (default [0, 0, -9.80665]). */
  readonly gravityMps2?: readonly [number, number, number];
  /** Copper/Joule loss weight alpha in E = ∫(max(0, τ·q̇) + alpha·τ²) dt (default 0.1). */
  readonly copperLossWeight?: number;
  /** Torque safety margin multiplier in (0, 1] applied to maxTorqueNm (default 1.0). */
  readonly torqueSafetyFactor?: number;
  /** Pre-evaluated placed part bodies map (keyed by instance ID). */
  readonly instanceBodies?: ReadonlyMap<string, readonly BodyResult[]>;
}

export interface TrajectoryJointEvaluation {
  readonly jointKey: string;
  readonly unitPosition: 'rad' | 'mm';
  readonly unitTorque: 'Nm' | 'N';
  readonly peakTorqueNm: number;
  readonly rmsTorqueNm: number;
  readonly maxTorqueNm: number | null;
  readonly torqueUtilization: number | null;
  readonly torqueLimitExceeded: boolean;
  readonly peakVelocity: number;
  readonly maxVelocity: number;
  readonly peakAccel: number;
  readonly maxAccel: number;
  readonly peakJerk: number;
  readonly maxJerk: number | null;
  readonly mechanicalWorkJ: number;
  readonly copperLossJ: number;
  readonly energyJ: number;
}

export interface TrajectorySegmentEvaluation {
  readonly segmentIndex: number;
  readonly from: Readonly<Record<string, number>>;
  readonly to: Readonly<Record<string, number>>;
  readonly stationary: boolean;
  readonly durationSec: number;
  readonly normalizedVelocity: number;
  readonly normalizedAccel: number;
  readonly normalizedJerk: number | null;
  readonly peakTorqueNm: number;
  readonly maxTorqueUtilization: number | null;
  readonly feasible: boolean;
  readonly mechanicalWorkJ: number;
  readonly copperLossJ: number;
  readonly torqueSquaredIntegralNm2s: number;
  readonly energyJ: number;
  readonly toppLowerBoundSec: number;
  readonly joints: readonly TrajectoryJointEvaluation[];
}

export interface TrajectoryProfileSummary {
  readonly profile: ProfileKind;
  readonly durationSec: number;
  readonly peakTorqueNm: number;
  readonly maxTorqueUtilization: number | null;
  readonly feasible: boolean;
  readonly mechanicalWorkJ: number;
  readonly copperLossJ: number;
  readonly torqueSquaredIntegralNm2s: number;
  readonly energyJ: number;
  readonly joints: readonly TrajectoryJointEvaluation[];
  readonly segments: readonly TrajectorySegmentEvaluation[];
}

export interface TrajectoryJointComparison {
  readonly jointKey: string;
  readonly unitPosition: 'rad' | 'mm';
  readonly unitTorque: 'Nm' | 'N';
  readonly maxTorqueNm: number | null;
  readonly baselinePeakTorqueNm: number;
  readonly optimizedPeakTorqueNm: number;
  readonly peakTorqueDeltaNm: number;
  readonly baselineUtilization: number | null;
  readonly optimizedUtilization: number | null;
  readonly baselinePeakVelocity: number;
  readonly optimizedPeakVelocity: number;
  readonly maxVelocity: number;
  readonly baselinePeakAccel: number;
  readonly optimizedPeakAccel: number;
  readonly maxAccel: number;
}

export interface TrajectoryComparisonSummary {
  readonly baselineDurationSec: number;
  readonly optimizedDurationSec: number;
  readonly durationDeltaSec: number;
  readonly durationDeltaPct: number;
  readonly baselinePeakTorqueNm: number;
  readonly optimizedPeakTorqueNm: number;
  readonly peakTorqueDeltaNm: number;
  readonly peakTorqueDeltaPct: number;
  readonly baselineEnergyJ: number;
  readonly optimizedEnergyJ: number;
  readonly energyDeltaJ: number;
  readonly energyDeltaPct: number;
  readonly baselineFeasible: boolean;
  readonly feasible: boolean;
  readonly improved: boolean;
  readonly toppLowerBoundSec: number;
}

export interface TrajectoryOptimizationReport {
  readonly schema: typeof TRAJECTORY_OPTIMIZATION_REPORT_SCHEMA;
  readonly docRevision: string;
  readonly objective: TrajectoryOptimizationObjective;
  readonly weights: { readonly time: number; readonly energy: number; readonly peakTorque: number };
  readonly profile: ProfileKind;
  readonly gravityMps2: readonly [number, number, number];
  readonly copperLossWeight: number;
  readonly torqueSafetyFactor: number;
  readonly maxDurationSec: number | null;
  readonly waypointCount: number;
  readonly segmentCount: number;
  readonly baseline: TrajectoryProfileSummary;
  readonly optimized: TrajectoryProfileSummary;
  readonly comparison: TrajectoryComparisonSummary;
  readonly joints: readonly TrajectoryJointComparison[];
  /** Optimized motion in document units (degrees for turning joints, mm for slides), directly saveable & replayable. */
  readonly optimizedMotion: MotionPath;
  /** Optimized timed path in SI units (rad / mm) for direct kernel `poseAt` / `duration` / `sweepTimed` replay. */
  readonly optimizedTimedPath: TimedPath;
  readonly evidenceHash: string;
}

type EvaluateFn = (doc: StudioDoc) => Promise<EvalResult | null>;

interface ResolvedJointBound {
  readonly key: string;
  readonly joint: Joint;
  readonly prismatic: boolean;
  readonly maxTorqueNm: number | null;
  readonly effectiveTorqueNm: number | null;
  readonly maxVelocity: number;
  readonly maxAccel: number;
  readonly maxJerk: number | null;
}

interface SegmentDynamicsModel {
  readonly segmentIndex: number;
  readonly from: Record<string, number>;
  readonly to: Record<string, number>;
  readonly dq: Record<string, number>;
  readonly movingKeys: readonly string[];
  readonly stationary: boolean;
  /** Grid nodes s_i = i / gridN in [0, 1] for exact RNEA affine-quadratic model tau = a*sdd + b*sd^2 + c. */
  readonly gridN: number;
  readonly coeffA: readonly Float64Array[]; // per joint index in keys
  readonly coeffB: readonly Float64Array[];
  readonly coeffC: readonly Float64Array[];
  readonly vMaxNorm: number;
  readonly aMaxNorm: number;
  readonly jMaxNorm: number | null;
  readonly baselineVNorm: number;
  readonly baselineANorm: number;
  readonly baselineJNorm: number | null;
  readonly toppLowerBoundSec: number;
}

interface FastEvalMetrics {
  readonly durationSec: number;
  readonly peakTorqueNm: number;
  readonly maxTorqueUtilization: number | null;
  readonly feasible: boolean;
  readonly mechanicalWorkJ: number;
  readonly copperLossJ: number;
  readonly torqueSquaredIntegralNm2s: number;
  readonly energyJ: number;
}

const GRID_SAMPLES = 32;
const FAST_SAMPLES_PER_PROFILE_SEG = 16;
const EXACT_ENERGY_SAMPLES_PER_PROFILE_SEG = 64;
const FEASIBILITY_EPS = 1e-6;
const cleanZero = (v: number): number => (Object.is(v, -0) || Math.abs(v) < 1e-15 ? 0 : v);
const r6c = (v: number): number => cleanZero(r6(v));

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function assertSafeKey(key: string, label: string): void {
  if (FORBIDDEN_KEYS.has(key)) {
    throw refusal('TRAJECTORY_OPT_INVALID_INPUT', `${label}: forbidden key "${key}".`);
  }
}

function assertFinitePositive(v: unknown, label: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || !(v > 0)) {
    throw refusal('TRAJECTORY_OPT_INVALID_INPUT', `${label} must be a finite number > 0 (got ${String(v)}).`);
  }
  return v;
}

function assertFiniteNonNegative(v: unknown, label: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) {
    throw refusal('TRAJECTORY_OPT_INVALID_INPUT', `${label} must be a finite number >= 0 (got ${String(v)}).`);
  }
  return v;
}

function validateGravity(g: readonly [number, number, number] | undefined): [number, number, number] {
  if (g === undefined) return [0, 0, -STANDARD_GRAVITY];
  if (
    !Array.isArray(g)
    || g.length !== 3
    || typeof g[0] !== 'number' || !Number.isFinite(g[0])
    || typeof g[1] !== 'number' || !Number.isFinite(g[1])
    || typeof g[2] !== 'number' || !Number.isFinite(g[2])
  ) {
    throw refusal('TRAJECTORY_OPT_INVALID_INPUT', 'gravityMps2 must be a finite [gx, gy, gz] vector in m/s².');
  }
  return [g[0], g[1], g[2]];
}

function resolveObjectiveAndWeights(
  objective: TrajectoryOptimizationObjective | undefined,
  weights: TrajectoryOptimizationWeights | undefined,
): { objective: TrajectoryOptimizationObjective; weights: { time: number; energy: number; peakTorque: number } } {
  const obj = objective ?? 'min_time';
  if (obj !== 'min_time' && obj !== 'min_energy' && obj !== 'min_peak_torque' && obj !== 'weighted') {
    throw refusal(
      'TRAJECTORY_OPT_INVALID_INPUT',
      `objective must be 'min_time' | 'min_energy' | 'min_peak_torque' | 'weighted' (got ${String(obj)}).`,
    );
  }
  if (obj === 'min_time') return { objective: obj, weights: { time: 1, energy: 0, peakTorque: 0 } };
  if (obj === 'min_energy') return { objective: obj, weights: { time: 0, energy: 1, peakTorque: 0 } };
  if (obj === 'min_peak_torque') return { objective: obj, weights: { time: 0, energy: 0, peakTorque: 1 } };

  if (!weights || typeof weights !== 'object' || Array.isArray(weights)) {
    throw refusal('TRAJECTORY_OPT_INVALID_INPUT', 'objective "weighted" requires a weights object { time?, energy?, peakTorque? }.');
  }
  const time = weights.time === undefined ? 0 : assertFiniteNonNegative(weights.time, 'weights.time');
  const energy = weights.energy === undefined ? 0 : assertFiniteNonNegative(weights.energy, 'weights.energy');
  const peakTorque = weights.peakTorque === undefined ? 0 : assertFiniteNonNegative(weights.peakTorque, 'weights.peakTorque');
  const sum = time + energy + peakTorque;
  if (!(sum > 0)) {
    throw refusal('TRAJECTORY_OPT_INVALID_INPUT', 'weighted objective requires at least one positive weight.');
  }
  return { objective: obj, weights: { time: time / sum, energy: energy / sum, peakTorque: peakTorque / sum } };
}

function buildSyncView(
  doc: StudioDoc,
  bodies: readonly BodyResult[],
  instanceBodies?: ReadonlyMap<string, readonly BodyResult[]>,
): RobotView {
  const solved = solveDoc(doc).doc;
  const parts = new Map<string, readonly BodyResult[]>();
  for (const inst of solved.instances ?? []) {
    if (instanceBodies?.has(inst.id)) {
      parts.set(inst.id, instanceBodies.get(inst.id)!);
    } else {
      const r = inst.doc.nodes.length ? evaluateDoc(inst.doc, 1) : null;
      parts.set(inst.id, r?.ok ? r.bodies : []);
    }
  }
  return { doc, bodies, parts };
}

function resolveBaselineInput(
  doc: StudioDoc,
  tree: JointTree,
  options: TrajectoryOptimizationOptions,
): {
  waypointsSi: Record<string, number>[];
  profile: ProfileKind;
  baselineLimits: Record<string, JointLimits>;
  baselineSegLimits: (Record<string, JointLimits> | undefined)[] | undefined;
} {
  const sources = [
    options.motionName !== undefined ? 'motionName' : null,
    options.motion !== undefined ? 'motion' : null,
    options.waypointsRad !== undefined ? 'waypointsRad' : null,
  ].filter((x): x is string => x !== null);
  if (sources.length !== 1) {
    throw refusal(
      'TRAJECTORY_OPT_INVALID_INPUT',
      `Specify exactly one trajectory source: motionName, motion, or waypointsRad (received: ${sources.join(', ') || 'none'}).`,
    );
  }

  const keys = coordinates(tree);
  const keySet = new Set(keys);
  const byKey = new Map(tree.joints.map(j => [j.key, j]));

  let rawWaypointsSi: Record<string, number>[];
  let profile: ProfileKind;
  let baselineLimits: Record<string, JointLimits> = {};
  let baselineSegLimits: (Record<string, JointLimits> | undefined)[] | undefined;

  if (options.motionName !== undefined || options.motion !== undefined) {
    let sourceMotion: MotionPath;
    if (options.motionName !== undefined) {
      if (typeof options.motionName !== 'string' || !options.motionName.trim()) {
        throw refusal('TRAJECTORY_OPT_INVALID_INPUT', 'motionName must be a non-empty string.');
      }
      sourceMotion = motionNamed(readRobot(doc.robot).motions, options.motionName).path;
    } else {
      const m = options.motion;
      if (!m || typeof m !== 'object' || Array.isArray(m) || !Array.isArray(m.waypoints)) {
        throw refusal('TRAJECTORY_OPT_INVALID_INPUT', 'motion must be a valid MotionPath with a waypoints array.');
      }
      sourceMotion = m;
    }
    if (sourceMotion.waypoints.length < 2) {
      throw refusal('TRAJECTORY_OPT_INVALID_INPUT', 'Trajectory requires at least 2 waypoints.');
    }
    // Validate raw MotionPath waypoints, limits, and segmentLimits BEFORE timedPathOf so null/non-object
    // entries or forbidden keys never trigger a raw TypeError or silently drop keys.
    for (let i = 0; i < sourceMotion.waypoints.length; i++) {
      const wp = sourceMotion.waypoints[i];
      if (!wp || typeof wp !== 'object' || Array.isArray(wp)) {
        throw refusal('TRAJECTORY_OPT_INVALID_INPUT', `motion.waypoints[${i}] must be a plain record of joint values.`);
      }
      for (const k of Object.keys(wp)) {
        assertSafeKey(k, `motion.waypoints[${i}]`);
        const v = (wp as Record<string, unknown>)[k];
        if (typeof v !== 'number' || !Number.isFinite(v)) {
          throw refusal('TRAJECTORY_OPT_INVALID_INPUT', `motion.waypoints[${i}].${k} must be a finite number.`);
        }
      }
    }
    const validateRawMotionLimitRec = (raw: unknown, label: string): void => {
      if (raw === undefined) return;
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw refusal('TRAJECTORY_OPT_INVALID_INPUT', `${label} must be a plain record of joint rate limits.`);
      }
      for (const k of Object.keys(raw)) {
        assertSafeKey(k, label);
        const entry = (raw as Record<string, unknown>)[k];
        if (entry === undefined) continue;
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
          throw refusal('TRAJECTORY_OPT_INVALID_INPUT', `${label}.${k} must be a plain object with velocity and acceleration.`);
        }
        const rec = entry as Record<string, unknown>;
        assertFinitePositive(rec.velocity, `${label}.${k}.velocity`);
        assertFinitePositive(rec.acceleration, `${label}.${k}.acceleration`);
        if (rec.jerk !== undefined) assertFinitePositive(rec.jerk, `${label}.${k}.jerk`);
      }
    };
    validateRawMotionLimitRec(sourceMotion.limits, 'motion.limits');
    if (sourceMotion.segmentLimits !== undefined) {
      if (!Array.isArray(sourceMotion.segmentLimits)) {
        throw refusal('TRAJECTORY_OPT_INVALID_INPUT', 'motion.segmentLimits must be an array.');
      }
      for (let i = 0; i < sourceMotion.segmentLimits.length; i++) {
        const seg = sourceMotion.segmentLimits[i];
        if (seg === undefined || seg === null) continue;
        validateRawMotionLimitRec(seg, `motion.segmentLimits[${i}]`);
      }
    }

    const timed = timedPathOf(tree, sourceMotion);
    profile = options.profile ?? timed.profile;
    rawWaypointsSi = timed.waypoints.map(w => ({ ...w }));
    baselineLimits = { ...timed.limits };
    baselineSegLimits = timed.segmentLimits?.map(s => (s ? { ...s } : undefined));
  } else {
    const wps = options.waypointsRad!;
    if (!Array.isArray(wps) || wps.length < 2) {
      throw refusal('TRAJECTORY_OPT_INVALID_INPUT', 'waypointsRad must contain at least 2 waypoints.');
    }
    profile = options.profile ?? 'trapezoid';
    rawWaypointsSi = wps.map((w, idx) => {
      if (!w || typeof w !== 'object' || Array.isArray(w)) {
        throw refusal('TRAJECTORY_OPT_INVALID_INPUT', `waypointsRad[${idx}] must be a plain record of joint values.`);
      }
      const copy = Object.create(null) as Record<string, number>;
      for (const k of Object.keys(w)) {
        assertSafeKey(k, `waypointsRad[${idx}]`);
        const v = (w as Record<string, unknown>)[k];
        if (typeof v !== 'number' || !Number.isFinite(v)) {
          throw refusal('TRAJECTORY_OPT_INVALID_INPUT', `waypointsRad[${idx}].${k} must be a finite number.`);
        }
        copy[k] = v;
      }
      return copy;
    });
  }

  if (profile !== 'trapezoid' && profile !== 's-curve') {
    throw refusal('TRAJECTORY_OPT_INVALID_INPUT', `profile must be 'trapezoid' or 's-curve' (got ${String(profile)}).`);
  }

  // Validate waypoint keys & joint bounds strictly.
  for (let i = 0; i < rawWaypointsSi.length; i++) {
    const w = rawWaypointsSi[i];
    for (const [k, v] of Object.entries(w)) {
      if (typeof v !== 'number' || !Number.isFinite(v)) {
        throw refusal('TRAJECTORY_OPT_INVALID_INPUT', `waypoint ${i}: ${k} must be a finite number.`);
      }
      const j = byKey.get(k);
      if (!j || j.type === 'fixed') {
        throw refusal('TRAJECTORY_OPT_INVALID_INPUT', `waypoint ${i}: unknown or fixed joint "${k}".`);
      }
      if (j.mimic) {
        throw refusal('TRAJECTORY_OPT_INVALID_INPUT', `waypoint ${i}: mimic/follower joint "${k}" cannot be commanded directly.`);
      }
      if (
        (j.limit?.lower !== undefined && v < j.limit.lower - 1e-12)
        || (j.limit?.upper !== undefined && v > j.limit.upper + 1e-12)
      ) {
        throw refusal(
          'TRAJECTORY_OPT_INVALID_INPUT',
          `waypoint ${i}: joint "${k}" = ${v} is outside limits [${j.limit?.lower ?? '-Inf'}, ${j.limit?.upper ?? '+Inf'}].`,
        );
      }
    }
  }

  // Carry omitted keys forward across waypoints (matching robot/motion.ts densePathOf semantics).
  const cur: Record<string, number> = Object.fromEntries(keys.map(k => [k, 0]));
  const waypointsSi = rawWaypointsSi.map(w => {
    for (const [k, v] of Object.entries(w)) {
      if (keySet.has(k)) cur[k] = v;
    }
    return { ...cur };
  });

  // Apply explicit baselineLimitsSi overrides when provided.
  if (options.baselineLimitsSi !== undefined) {
    if (!options.baselineLimitsSi || typeof options.baselineLimitsSi !== 'object' || Array.isArray(options.baselineLimitsSi)) {
      throw refusal('TRAJECTORY_OPT_INVALID_INPUT', 'baselineLimitsSi must be an object.');
    }
    baselineLimits = {};
    baselineSegLimits = undefined;
    const def = options.baselineLimitsSi.default;
    if (def !== undefined) {
      if (!def || typeof def !== 'object' || Array.isArray(def)) {
        throw refusal('TRAJECTORY_OPT_INVALID_INPUT', 'baselineLimitsSi.default must be an object.');
      }
      const v = assertFinitePositive(def.velocity, 'baselineLimitsSi.default.velocity');
      const a = assertFinitePositive(def.acceleration, 'baselineLimitsSi.default.acceleration');
      const j = def.jerk !== undefined ? assertFinitePositive(def.jerk, 'baselineLimitsSi.default.jerk') : undefined;
      for (const k of keys) baselineLimits[k] = { v, a, ...(j !== undefined ? { j } : {}) };
    }
    for (const k of Object.keys(options.baselineLimitsSi)) {
      assertSafeKey(k, 'baselineLimitsSi');
      const lim = options.baselineLimitsSi[k];
      if (k === 'default' || lim === undefined) continue;
      if (!keySet.has(k)) {
        throw refusal('TRAJECTORY_OPT_INVALID_INPUT', `baselineLimitsSi references unknown or non-driven joint "${k}".`);
      }
      if (!lim || typeof lim !== 'object' || Array.isArray(lim)) {
        throw refusal('TRAJECTORY_OPT_INVALID_INPUT', `baselineLimitsSi.${k} must be an object.`);
      }
      const v = assertFinitePositive(lim.velocity, `baselineLimitsSi.${k}.velocity`);
      const a = assertFinitePositive(lim.acceleration, `baselineLimitsSi.${k}.acceleration`);
      const j = lim.jerk !== undefined ? assertFinitePositive(lim.jerk, `baselineLimitsSi.${k}.jerk`) : undefined;
      baselineLimits[k] = { v, a, ...(j !== undefined ? { j } : {}) };
    }
  }

  return { waypointsSi, profile, baselineLimits, baselineSegLimits };
}

function resolveJointBounds(
  tree: JointTree,
  keys: readonly string[],
  profile: ProfileKind,
  movingJointKeys: ReadonlySet<string>,
  baselineLimits: Readonly<Record<string, JointLimits>>,
  baselineSegLimits: readonly (Readonly<Record<string, JointLimits>> | undefined)[] | undefined,
  jointLimits: TrajectoryOptimizationOptions['jointLimits'],
  torqueSafetyFactor: number,
): ResolvedJointBound[] {
  const keySet = new Set(keys);
  const byKey = new Map(tree.joints.map(j => [j.key, j]));

  if (jointLimits !== undefined) {
    if (!jointLimits || typeof jointLimits !== 'object' || Array.isArray(jointLimits)) {
      throw refusal('TRAJECTORY_OPT_INVALID_INPUT', 'jointLimits must be an object.');
    }
    for (const k of Object.keys(jointLimits)) {
      assertSafeKey(k, 'jointLimits');
      const entry = jointLimits[k];
      if (entry === undefined) continue;
      if (k !== 'default' && !keySet.has(k)) {
        throw refusal('TRAJECTORY_OPT_INVALID_INPUT', `jointLimits references unknown, fixed, or follower joint "${k}".`);
      }
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        throw refusal('TRAJECTORY_OPT_INVALID_INPUT', `jointLimits.${k} must be an object.`);
      }
      if (entry.maxTorqueNm !== undefined) assertFinitePositive(entry.maxTorqueNm, `jointLimits.${k}.maxTorqueNm`);
      if (entry.maxVelocityRadPerSec !== undefined) assertFinitePositive(entry.maxVelocityRadPerSec, `jointLimits.${k}.maxVelocityRadPerSec`);
      if (entry.maxAccelRadPerSec2 !== undefined) assertFinitePositive(entry.maxAccelRadPerSec2, `jointLimits.${k}.maxAccelRadPerSec2`);
      if (entry.maxJerkRadPerSec3 !== undefined) assertFinitePositive(entry.maxJerkRadPerSec3, `jointLimits.${k}.maxJerkRadPerSec3`);
    }
  }

  const def = jointLimits?.default;
  const out: ResolvedJointBound[] = [];
  for (const k of keys) {
    const joint = byKey.get(k)!;
    const spec = jointLimits?.[k];
    const baseLim = baselineLimits[k] ?? baselineSegLimits?.find(s => s?.[k])?.[k];

    const maxTorqueNm = spec?.maxTorqueNm ?? def?.maxTorqueNm ?? joint.limit?.effort ?? null;
    if (maxTorqueNm !== null) assertFinitePositive(maxTorqueNm, `joint ${k} maxTorqueNm`);

    const rawVel = spec?.maxVelocityRadPerSec ?? def?.maxVelocityRadPerSec ?? joint.limit?.velocity ?? baseLim?.v;
    const rawAcc = spec?.maxAccelRadPerSec2 ?? def?.maxAccelRadPerSec2 ?? baseLim?.a;
    const rawJerk = spec?.maxJerkRadPerSec3 ?? def?.maxJerkRadPerSec3 ?? baseLim?.j ?? null;

    if (movingJointKeys.has(k)) {
      if (rawVel === undefined || !Number.isFinite(rawVel) || !(rawVel > 0)) {
        throw refusal('TRAJECTORY_OPT_INVALID_INPUT', `Moving joint "${k}" requires a positive maxVelocityRadPerSec (or joint/baseline velocity limit).`);
      }
      if (rawAcc === undefined || !Number.isFinite(rawAcc) || !(rawAcc > 0)) {
        throw refusal('TRAJECTORY_OPT_INVALID_INPUT', `Moving joint "${k}" requires a positive maxAccelRadPerSec2 (or baseline acceleration limit).`);
      }
      if (profile === 's-curve' && (rawJerk === null || !Number.isFinite(rawJerk) || !(rawJerk > 0))) {
        throw refusal('TRAJECTORY_OPT_INVALID_INPUT', `Moving joint "${k}" requires a positive maxJerkRadPerSec3 for 's-curve' profile.`);
      }
    }

    const maxVelocity = rawVel !== undefined && Number.isFinite(rawVel) && rawVel > 0 ? rawVel : 1;
    const maxAccel = rawAcc !== undefined && Number.isFinite(rawAcc) && rawAcc > 0 ? rawAcc : 1;
    const maxJerk = rawJerk !== null && Number.isFinite(rawJerk) && rawJerk > 0 ? rawJerk : null;

    out.push({
      key: k,
      joint,
      prismatic: joint.type === 'prismatic',
      maxTorqueNm,
      effectiveTorqueNm: maxTorqueNm !== null ? maxTorqueNm * torqueSafetyFactor : null,
      maxVelocity,
      maxAccel,
      maxJerk,
    });
  }
  return out;
}

/** Computes exact Bobrow/TOPP continuous-time phase-plane lower bound for a segment using (a, b, c) coefficients. */
function computeToppLowerBoundSec(
  gridN: number,
  coeffA: readonly Float64Array[],
  coeffB: readonly Float64Array[],
  coeffC: readonly Float64Array[],
  bounds: readonly ResolvedJointBound[],
  vMaxNorm: number,
  aMaxNorm: number,
): number {
  const ds = 1 / gridN;
  const xVelMax = vMaxNorm * vMaxNorm;

  const accelBoundsAt = (idx: number, x: number): { lo: number; hi: number } => {
    let lo = -aMaxNorm;
    let hi = aMaxNorm;
    for (let j = 0; j < bounds.length; j++) {
      const lim = bounds[j].effectiveTorqueNm;
      if (lim === null) continue;
      const a = coeffA[j][idx];
      const rhsBase = coeffB[j][idx] * x + coeffC[j][idx];
      if (Math.abs(a) <= 1e-12) {
        if (Math.abs(rhsBase) > lim + 1e-9) return { lo: 1, hi: -1 };
        continue;
      }
      const u1 = (-lim - rhsBase) / a;
      const u2 = (lim - rhsBase) / a;
      const jLo = Math.min(u1, u2);
      const jHi = Math.max(u1, u2);
      if (jLo > lo) lo = jLo;
      if (jHi < hi) hi = jHi;
      if (lo > hi) return { lo: 1, hi: -1 };
    }
    return { lo, hi };
  };

  // Maximum dynamically admissible squared velocity x_max(s_i) at each grid node.
  const xCap = new Float64Array(gridN + 1);
  for (let i = 0; i <= gridN; i++) {
    const checkFull = accelBoundsAt(i, xVelMax);
    if (checkFull.lo <= checkFull.hi) {
      xCap[i] = xVelMax;
      continue;
    }
    let lo = 0;
    let hi = xVelMax;
    for (let it = 0; it < 28; it++) {
      const mid = 0.5 * (lo + hi);
      const b = accelBoundsAt(i, mid);
      if (b.lo <= b.hi) lo = mid;
      else hi = mid;
    }
    xCap[i] = lo;
  }

  // Forward pass from rest x[0] = 0.
  const x = new Float64Array(gridN + 1);
  x[0] = 0;
  for (let i = 0; i < gridN; i++) {
    const b = accelBoundsAt(i, x[i]);
    if (b.lo > b.hi) {
      x[i + 1] = 0;
      continue;
    }
    const xNext = Math.max(0, x[i] + 2 * b.hi * ds);
    x[i + 1] = Math.min(xCap[i + 1], xNext);
  }

  // Backward pass from rest x[gridN] = 0.
  x[gridN] = 0;
  for (let i = gridN - 1; i >= 0; i--) {
    const b = accelBoundsAt(i + 1, x[i + 1]);
    if (b.lo > b.hi) continue;
    const xPrev = Math.max(0, x[i + 1] - 2 * b.lo * ds);
    if (xPrev < x[i]) x[i] = xPrev;
  }

  let totalT = 0;
  for (let i = 0; i < gridN; i++) {
    const v0 = Math.sqrt(Math.max(0, x[i]));
    const v1 = Math.sqrt(Math.max(0, x[i + 1]));
    const denom = v0 + v1;
    if (denom > 1e-12) totalT += (2 * ds) / denom;
  }
  return totalT;
}

function buildSegmentDynamicsModel(
  tree: JointTree,
  bodies: ReadonlyMap<string, LinkBody>,
  bounds: readonly ResolvedJointBound[],
  segmentIndex: number,
  from: Record<string, number>,
  to: Record<string, number>,
  profile: ProfileKind,
  baselineLimits: Readonly<Record<string, JointLimits>>,
  baselineSegLim: Readonly<Record<string, JointLimits>> | undefined,
  gravity: [number, number, number],
): SegmentDynamicsModel {
  const dq: Record<string, number> = {};
  const zeroMap: Record<string, number> = {};
  const movingKeys: string[] = [];
  for (const b of bounds) {
    const delta = (to[b.key] ?? 0) - (from[b.key] ?? 0);
    dq[b.key] = delta;
    zeroMap[b.key] = 0;
    if (Math.abs(delta) > 1e-15) movingKeys.push(b.key);
  }

  const coeffA = bounds.map(() => new Float64Array(GRID_SAMPLES + 1));
  const coeffB = bounds.map(() => new Float64Array(GRID_SAMPLES + 1));
  const coeffC = bounds.map(() => new Float64Array(GRID_SAMPLES + 1));
  const zeroG: [number, number, number] = [0, 0, 0];

  if (movingKeys.length === 0) {
    // Stationary segment: still validate static gravity holding torque fail-closed!
    const tauG = rnea(tree, bodies, from, zeroMap, zeroMap, gravity);
    for (let j = 0; j < bounds.length; j++) {
      const b = bounds[j];
      const gTorque = tauG[b.key] ?? 0;
      coeffC[j].fill(gTorque);
      if (b.effectiveTorqueNm !== null && Math.abs(gTorque) > b.effectiveTorqueNm + 1e-9) {
        throw refusal(
          'TRAJECTORY_OPT_INFEASIBLE_GRAVITY',
          `Segment ${segmentIndex}: static gravity torque on joint "${b.key}" (${Math.abs(gTorque).toFixed(4)} ${b.prismatic ? 'N' : 'N·m'}) exceeds allowed limit (${b.effectiveTorqueNm.toFixed(4)}).`,
          {
            segmentIndex,
            s: 0,
            jointKey: b.key,
            gravityTorqueNm: Math.abs(gTorque),
            maxTorqueNm: b.effectiveTorqueNm,
          },
        );
      }
    }
    return {
      segmentIndex,
      from,
      to,
      dq,
      movingKeys,
      stationary: true,
      gridN: GRID_SAMPLES,
      coeffA,
      coeffB,
      coeffC,
      vMaxNorm: 1,
      aMaxNorm: 1,
      jMaxNorm: profile === 's-curve' ? 1 : null,
      baselineVNorm: 1,
      baselineANorm: 1,
      baselineJNorm: profile === 's-curve' ? 1 : null,
      toppLowerBoundSec: 0,
    };
  }

  for (let i = 0; i <= GRID_SAMPLES; i++) {
    const s = i / GRID_SAMPLES;
    const q: Record<string, number> = {};
    for (const b of bounds) q[b.key] = (from[b.key] ?? 0) + s * dq[b.key];
    const tauC = rnea(tree, bodies, q, zeroMap, zeroMap, gravity);
    const tauA = rnea(tree, bodies, q, zeroMap, dq, zeroG);
    const tauB = rnea(tree, bodies, q, dq, zeroMap, zeroG);
    for (let j = 0; j < bounds.length; j++) {
      const b = bounds[j];
      const gVal = tauC[b.key] ?? 0;
      coeffA[j][i] = tauA[b.key] ?? 0;
      coeffB[j][i] = tauB[b.key] ?? 0;
      coeffC[j][i] = gVal;
      if (b.effectiveTorqueNm !== null && Math.abs(gVal) > b.effectiveTorqueNm + 1e-9) {
        throw refusal(
          'TRAJECTORY_OPT_INFEASIBLE_GRAVITY',
          `Segment ${segmentIndex} (s=${s.toFixed(3)}): static gravity torque on joint "${b.key}" (${Math.abs(gVal).toFixed(4)} ${b.prismatic ? 'N' : 'N·m'}) exceeds allowed limit (${b.effectiveTorqueNm.toFixed(4)}).`,
          {
            segmentIndex,
            s,
            jointKey: b.key,
            gravityTorqueNm: Math.abs(gVal),
            maxTorqueNm: b.effectiveTorqueNm,
          },
        );
      }
    }
  }

  // Normalized kinematic upper bounds over moving joints.
  let vMaxNorm = Infinity;
  let aMaxNorm = Infinity;
  let jMaxNorm = Infinity;
  let baselineVNorm = Infinity;
  let baselineANorm = Infinity;
  let baselineJNorm = Infinity;

  for (const b of bounds) {
    const d = Math.abs(dq[b.key]);
    if (!(d > 1e-15)) continue;
    vMaxNorm = Math.min(vMaxNorm, b.maxVelocity / d);
    aMaxNorm = Math.min(aMaxNorm, b.maxAccel / d);
    if (b.maxJerk !== null) jMaxNorm = Math.min(jMaxNorm, b.maxJerk / d);

    const bLim = baselineSegLim?.[b.key] ?? baselineLimits[b.key];
    const bV = bLim?.v ?? b.maxVelocity;
    const bA = bLim?.a ?? b.maxAccel;
    const bJ = bLim?.j ?? b.maxJerk ?? undefined;
    baselineVNorm = Math.min(baselineVNorm, bV / d);
    baselineANorm = Math.min(baselineANorm, bA / d);
    if (bJ !== undefined) baselineJNorm = Math.min(baselineJNorm, bJ / d);
  }

  if (profile === 's-curve' && !Number.isFinite(jMaxNorm)) {
    throw refusal('TRAJECTORY_OPT_INVALID_INPUT', `Segment ${segmentIndex}: s-curve profile requires positive jerk limits.`);
  }
  if (profile === 's-curve' && !Number.isFinite(baselineJNorm)) {
    baselineJNorm = jMaxNorm;
  }

  const toppLowerBoundSec = computeToppLowerBoundSec(
    GRID_SAMPLES,
    coeffA,
    coeffB,
    coeffC,
    bounds,
    vMaxNorm,
    aMaxNorm,
  );

  return {
    segmentIndex,
    from,
    to,
    dq,
    movingKeys,
    stationary: false,
    gridN: GRID_SAMPLES,
    coeffA,
    coeffB,
    coeffC,
    vMaxNorm,
    aMaxNorm,
    jMaxNorm: profile === 's-curve' ? jMaxNorm : null,
    baselineVNorm,
    baselineANorm,
    baselineJNorm: profile === 's-curve' ? baselineJNorm : null,
    toppLowerBoundSec,
  };
}

function buildNormalizedProfile(
  profile: ProfileKind,
  vNorm: number,
  aNorm: number,
  jNorm: number | null,
): Profile {
  return profile === 's-curve'
    ? sCurve(1, vNorm, aNorm, jNorm!)
    : trapezoid(1, vNorm, aNorm);
}

/** Fast, exact-coefficient evaluator using precomputed RNEA (a, b, c) tables along the segment. */
function evaluateFastProfile(
  model: SegmentDynamicsModel,
  bounds: readonly ResolvedJointBound[],
  prof: Profile,
  copperLossWeight: number,
): FastEvalMetrics {
  const G = model.gridN;
  const nJ = bounds.length;
  let peakTorqueNm = 0;
  let maxUtil: number | null = null;
  let mechWorkJ = 0;
  let tauSqInt = 0;

  const dqSi = new Float64Array(nJ);
  for (let j = 0; j < nJ; j++) {
    dqSi[j] = bounds[j].prismatic ? model.dq[bounds[j].key] * 1e-3 : model.dq[bounds[j].key];
  }

  for (const seg of prof.segments) {
    const n = FAST_SAMPLES_PER_PROFILE_SEG;
    const h = (seg.t1 - seg.t0) / n;
    let segMech = 0;
    let segTauSq = 0;

    for (let i = 0; i <= n; i++) {
      const t = seg.t0 + i * h;
      const st = onSegment(seg, t);
      const sClamped = Math.max(0, Math.min(1, st.s));
      const pos = sClamped * G;
      const i0 = Math.min(G - 1, Math.floor(pos));
      const frac = pos - i0;
      const sd = st.v;
      const sd2 = sd * sd;
      const sdd = st.a;
      const w = i === 0 || i === n ? 1 : (i & 1) === 1 ? 4 : 2;

      let pMech = 0;
      let pTauSq = 0;
      for (let j = 0; j < nJ; j++) {
        const a = model.coeffA[j][i0] + frac * (model.coeffA[j][i0 + 1] - model.coeffA[j][i0]);
        const b = model.coeffB[j][i0] + frac * (model.coeffB[j][i0 + 1] - model.coeffB[j][i0]);
        const c = model.coeffC[j][i0] + frac * (model.coeffC[j][i0 + 1] - model.coeffC[j][i0]);
        const tau = a * sdd + b * sd2 + c;
        const absTau = Math.abs(tau);
        if (absTau > peakTorqueNm) peakTorqueNm = absTau;
        const lim = bounds[j].effectiveTorqueNm;
        if (lim !== null) {
          const u = absTau / lim;
          if (maxUtil === null || u > maxUtil) maxUtil = u;
        }
        const power = tau * (sd * dqSi[j]);
        if (power > 0) pMech += power;
        pTauSq += tau * tau;
      }
      segMech += w * pMech;
      segTauSq += w * pTauSq;
    }
    mechWorkJ += (segMech * h) / 3;
    tauSqInt += (segTauSq * h) / 3;
  }

  const copperLossJ = copperLossWeight * tauSqInt;
  const energyJ = mechWorkJ + copperLossJ;
  const feasible = maxUtil === null || maxUtil <= 1 - FEASIBILITY_EPS;

  return {
    durationSec: prof.duration,
    peakTorqueNm,
    maxTorqueUtilization: maxUtil,
    feasible,
    mechanicalWorkJ: mechWorkJ,
    copperLossJ,
    torqueSquaredIntegralNm2s: tauSqInt,
    energyJ,
  };
}

/**
 * Certifies a candidate segment profile using live full `moveTorques` (256 samples/segment +
 * golden-section peak refinement) and full RNEA Simpson energy integration.
 */
function evaluateExactSegment(
  tree: JointTree,
  bodies: ReadonlyMap<string, LinkBody>,
  bounds: readonly ResolvedJointBound[],
  model: SegmentDynamicsModel,
  profile: ProfileKind,
  vNorm: number,
  aNorm: number,
  jNorm: number | null,
  gravity: [number, number, number],
  copperLossWeight: number,
): TrajectorySegmentEvaluation {
  if (model.stationary) {
    let peakTorque = 0;
    let maxUtil: number | null = null;
    let maxEffUtil: number | null = null;
    const joints: TrajectoryJointEvaluation[] = bounds.map((b, idx) => {
      const gVal = Math.abs(model.coeffC[idx][0]);
      if (gVal > peakTorque) peakTorque = gVal;
      const util = b.maxTorqueNm !== null ? gVal / b.maxTorqueNm : null;
      const effUtil = b.effectiveTorqueNm !== null ? gVal / b.effectiveTorqueNm : null;
      if (util !== null && (maxUtil === null || util > maxUtil)) maxUtil = util;
      if (effUtil !== null && (maxEffUtil === null || effUtil > maxEffUtil)) maxEffUtil = effUtil;
      return {
        jointKey: b.key,
        unitPosition: b.prismatic ? 'mm' : 'rad',
        unitTorque: b.prismatic ? 'N' : 'Nm',
        peakTorqueNm: r6c(gVal),
        rmsTorqueNm: r6c(gVal),
        maxTorqueNm: b.maxTorqueNm,
        torqueUtilization: util !== null ? r6c(util) : null,
        torqueLimitExceeded: effUtil !== null && effUtil > 1 + 1e-9,
        peakVelocity: 0,
        maxVelocity: b.maxVelocity,
        peakAccel: 0,
        maxAccel: b.maxAccel,
        peakJerk: 0,
        maxJerk: b.maxJerk,
        mechanicalWorkJ: 0,
        copperLossJ: 0,
        energyJ: 0,
      };
    });
    return {
      segmentIndex: model.segmentIndex,
      from: { ...model.from },
      to: { ...model.to },
      stationary: true,
      durationSec: 0,
      normalizedVelocity: 0,
      normalizedAccel: 0,
      normalizedJerk: null,
      peakTorqueNm: r6c(peakTorque),
      maxTorqueUtilization: maxUtil !== null ? r6c(maxUtil) : null,
      feasible: maxEffUtil === null || maxEffUtil <= 1 + 1e-6,
      mechanicalWorkJ: 0,
      copperLossJ: 0,
      torqueSquaredIntegralNm2s: 0,
      energyJ: 0,
      toppLowerBoundSec: 0,
      joints,
    };
  }

  const perJointLimits = (key: string): MoveLimits => {
    const d = Math.abs(model.dq[key] ?? 0);
    if (!(d > 1e-15)) return { velocity: 1, acceleration: 1, ...(profile === 's-curve' ? { jerk: 1 } : {}) };
    return {
      velocity: vNorm * d,
      acceleration: aNorm * d,
      ...(profile === 's-curve' ? { jerk: jNorm! * d } : {}),
    };
  };

  const mt = moveTorques(tree, bodies, model.from, model.to, profile, perJointLimits, gravity);
  const prof = buildNormalizedProfile(profile, vNorm, aNorm, jNorm);

  // Full live RNEA Simpson energy integration along the exact polynomial profile segments.
  const nJ = bounds.length;
  const jointMech = new Float64Array(nJ);
  const jointTauSq = new Float64Array(nJ);
  const q: Record<string, number> = {};
  const qd: Record<string, number> = {};
  const qdd: Record<string, number> = {};

  for (const seg of prof.segments) {
    const n = EXACT_ENERGY_SAMPLES_PER_PROFILE_SEG;
    const h = (seg.t1 - seg.t0) / n;
    const segMech = new Float64Array(nJ);
    const segTauSq = new Float64Array(nJ);
    for (let i = 0; i <= n; i++) {
      const st = onSegment(seg, seg.t0 + i * h);
      for (const b of bounds) {
        const d = model.dq[b.key];
        q[b.key] = (model.from[b.key] ?? 0) + st.s * d;
        qd[b.key] = st.v * d;
        qdd[b.key] = st.a * d;
      }
      const tau = rnea(tree, bodies, q, qd, qdd, gravity);
      const w = i === 0 || i === n ? 1 : (i & 1) === 1 ? 4 : 2;
      for (let j = 0; j < nJ; j++) {
        const b = bounds[j];
        const tVal = tau[b.key] ?? 0;
        const qdSi = b.prismatic ? qd[b.key] * 1e-3 : qd[b.key];
        const power = tVal * qdSi;
        if (power > 0) segMech[j] += w * power;
        segTauSq[j] += w * tVal * tVal;
      }
    }
    for (let j = 0; j < nJ; j++) {
      jointMech[j] += (segMech[j] * h) / 3;
      jointTauSq[j] += (segTauSq[j] * h) / 3;
    }
  }

  let peakTorqueNm = 0;
  let maxUtil: number | null = null;
  let maxEffUtil: number | null = null;
  let totalMechJ = 0;
  let totalTauSq = 0;
  let kinematicExceeded = false;

  const joints: TrajectoryJointEvaluation[] = bounds.map((b, j) => {
    const jt = mt.joints[b.key];
    const peak = Math.abs(jt?.peak ?? 0);
    const rms = Math.abs(jt?.rms ?? 0);
    if (peak > peakTorqueNm) peakTorqueNm = peak;
    const util = b.maxTorqueNm !== null ? peak / b.maxTorqueNm : null;
    const effUtil = b.effectiveTorqueNm !== null ? peak / b.effectiveTorqueNm : null;
    if (util !== null && (maxUtil === null || util > maxUtil)) maxUtil = util;
    if (effUtil !== null && (maxEffUtil === null || effUtil > maxEffUtil)) maxEffUtil = effUtil;
    const vPeak = jt?.vPeak ?? 0;
    const aPeak = jt?.aPeak ?? 0;
    const jPeak = jt?.jPeak ?? 0;
    if (vPeak > b.maxVelocity * (1 + 1e-6) || aPeak > b.maxAccel * (1 + 1e-6)) kinematicExceeded = true;
    if (profile === 's-curve' && b.maxJerk !== null && jPeak > b.maxJerk * (1 + 1e-6)) kinematicExceeded = true;

    const mJ = jointMech[j];
    const cJ = copperLossWeight * jointTauSq[j];
    totalMechJ += mJ;
    totalTauSq += jointTauSq[j];

    return {
      jointKey: b.key,
      unitPosition: b.prismatic ? 'mm' : 'rad',
      unitTorque: b.prismatic ? 'N' : 'Nm',
      peakTorqueNm: r6c(peak),
      rmsTorqueNm: r6c(rms),
      maxTorqueNm: b.maxTorqueNm,
      torqueUtilization: util !== null ? r6c(util) : null,
      torqueLimitExceeded: effUtil !== null && effUtil > 1 + 1e-9,
      peakVelocity: r6c(vPeak),
      maxVelocity: b.maxVelocity,
      peakAccel: r6c(aPeak),
      maxAccel: b.maxAccel,
      peakJerk: r6c(jPeak),
      maxJerk: b.maxJerk,
      mechanicalWorkJ: r6c(mJ),
      copperLossJ: r6c(cJ),
      energyJ: r6c(mJ + cJ),
    };
  });

  const totalCopperJ = copperLossWeight * totalTauSq;
  const totalEnergyJ = totalMechJ + totalCopperJ;
  const feasible = !kinematicExceeded && (maxEffUtil === null || maxEffUtil <= 1 + 1e-9);

  return {
    segmentIndex: model.segmentIndex,
    from: { ...model.from },
    to: { ...model.to },
    stationary: false,
    durationSec: r6c(mt.duration),
    normalizedVelocity: vNorm,
    normalizedAccel: aNorm,
    normalizedJerk: profile === 's-curve' ? jNorm : null,
    peakTorqueNm: r6c(peakTorqueNm),
    maxTorqueUtilization: maxUtil !== null ? r6c(maxUtil) : null,
    feasible,
    mechanicalWorkJ: r6c(totalMechJ),
    copperLossJ: r6c(totalCopperJ),
    torqueSquaredIntegralNm2s: r6c(totalTauSq),
    energyJ: r6c(totalEnergyJ),
    toppLowerBoundSec: r6c(model.toppLowerBoundSec),
    joints,
  };
}

/** Finds maximum torque-feasible acceleration in (0, aMax] for a given cruise speed v using bisection. */
function maxFeasibleAccelForVelocity(
  model: SegmentDynamicsModel,
  bounds: readonly ResolvedJointBound[],
  profile: ProfileKind,
  v: number,
  copperLossWeight: number,
): { a: number; j: number | null; metrics: FastEvalMetrics } | null {
  const jForA = (a: number): number | null => {
    if (profile !== 's-curve') return null;
    // Preserve relative smoothness when scaling down acceleration while respecting jMaxNorm.
    const ratio = model.jMaxNorm! / model.aMaxNorm;
    return Math.min(model.jMaxNorm!, Math.max(1e-9, a * ratio));
  };

  const test = (a: number): FastEvalMetrics =>
    evaluateFastProfile(model, bounds, buildNormalizedProfile(profile, v, a, jForA(a)), copperLossWeight);

  // Fast path: full kinematic acceleration is already torque-feasible.
  const atMax = test(model.aMaxNorm);
  if (atMax.feasible) {
    return { a: model.aMaxNorm, j: jForA(model.aMaxNorm), metrics: atMax };
  }

  // Find a strictly feasible lower bound by halving a (down to 1e-7 * aMaxNorm).
  let lo = model.aMaxNorm * 0.5;
  let loMetrics = test(lo);
  let found = loMetrics.feasible;
  for (let k = 0; k < 24 && !found; k++) {
    lo *= 0.5;
    loMetrics = test(lo);
    if (loMetrics.feasible) found = true;
  }
  if (!found) return null;

  let hi = lo * 2;
  for (let it = 0; it < 28; it++) {
    const mid = 0.5 * (lo + hi);
    const m = test(mid);
    if (m.feasible) {
      lo = mid;
      loMetrics = m;
    } else {
      hi = mid;
    }
  }
  return { a: lo, j: jForA(lo), metrics: loMetrics };
}

/** Optimizes a single moving segment for minimum duration under exact kinematic + torque constraints. */
function optimizeSegmentMinTime(
  model: SegmentDynamicsModel,
  bounds: readonly ResolvedJointBound[],
  profile: ProfileKind,
  copperLossWeight: number,
): { v: number; a: number; j: number | null; metrics: FastEvalMetrics } {
  // Fast check: full kinematic upper bound (vMax, aMax, jMax).
  const fullProf = buildNormalizedProfile(profile, model.vMaxNorm, model.aMaxNorm, model.jMaxNorm);
  const fullMetrics = evaluateFastProfile(model, bounds, fullProf, copperLossWeight);
  if (fullMetrics.feasible) {
    return { v: model.vMaxNorm, a: model.aMaxNorm, j: model.jMaxNorm, metrics: fullMetrics };
  }

  // Dense log-spaced sweep over cruise velocity v in [1e-3 * vMax, vMax] + exact bisect on a*(v).
  const GRID_V = 24;
  const vMin = model.vMaxNorm * 1e-3;
  const logMin = Math.log(vMin);
  const logMax = Math.log(model.vMaxNorm);
  const vSamples: number[] = [];
  for (let i = 0; i <= GRID_V; i++) {
    vSamples.push(Math.exp(logMin + (i / GRID_V) * (logMax - logMin)));
  }

  let bestIdx = -1;
  let best: { v: number; a: number; j: number | null; metrics: FastEvalMetrics } | null = null;
  for (let i = 0; i < vSamples.length; i++) {
    const v = vSamples[i];
    const cand = maxFeasibleAccelForVelocity(model, bounds, profile, v, copperLossWeight);
    if (!cand) continue;
    if (!best || cand.metrics.durationSec < best.metrics.durationSec) {
      best = { v, a: cand.a, j: cand.j, metrics: cand.metrics };
      bestIdx = i;
    }
  }

  if (!best) {
    // Fallback: scale down (v, a) together by gamma -> gamma^2 (guaranteed feasible since static gravity < limit).
    let gammaLo = 1e-6;
    let gammaHi = 1;
    let bestGamma: { v: number; a: number; j: number | null; metrics: FastEvalMetrics } | null = null;
    for (let it = 0; it < 36; it++) {
      const g = 0.5 * (gammaLo + gammaHi);
      const v = model.vMaxNorm * g;
      const a = model.aMaxNorm * g * g;
      const j = profile === 's-curve' ? model.jMaxNorm! * g * g * g : null;
      const m = evaluateFastProfile(model, bounds, buildNormalizedProfile(profile, v, a, j), copperLossWeight);
      if (m.feasible) {
        gammaLo = g;
        bestGamma = { v, a, j, metrics: m };
      } else {
        gammaHi = g;
      }
    }
    if (!bestGamma) {
      throw refusal(
        'TRAJECTORY_OPT_INFEASIBLE',
        `Segment ${model.segmentIndex}: no feasible motion profile satisfies torque limits.`,
        { segmentIndex: model.segmentIndex },
      );
    }
    return bestGamma;
  }

  // Golden-section refinement around best velocity bracket [vLeft, vRight].
  let vLo = bestIdx > 0 ? vSamples[bestIdx - 1] : vSamples[0] * 0.25;
  let vHi = bestIdx + 1 < vSamples.length ? vSamples[bestIdx + 1] : model.vMaxNorm;
  const phi = 0.618033988749895;
  for (let it = 0; it < 16; it++) {
    const m1 = vHi - (vHi - vLo) * phi;
    const m2 = vLo + (vHi - vLo) * phi;
    const c1 = maxFeasibleAccelForVelocity(model, bounds, profile, m1, copperLossWeight);
    const c2 = maxFeasibleAccelForVelocity(model, bounds, profile, m2, copperLossWeight);
    const d1 = c1 ? c1.metrics.durationSec : Infinity;
    const d2 = c2 ? c2.metrics.durationSec : Infinity;
    if (c1 && d1 < best.metrics.durationSec) best = { v: m1, a: c1.a, j: c1.j, metrics: c1.metrics };
    if (c2 && d2 < best.metrics.durationSec) best = { v: m2, a: c2.a, j: c2.j, metrics: c2.metrics };
    if (d1 < d2) vHi = m2;
    else vLo = m1;
  }
  return best;
}

/** Optimizes a single moving segment for min_energy, min_peak_torque, or weighted objective within maxSegDurationSec. */
function optimizeSegmentGeneral(
  model: SegmentDynamicsModel,
  bounds: readonly ResolvedJointBound[],
  profile: ProfileKind,
  objective: TrajectoryOptimizationObjective,
  weights: { time: number; energy: number; peakTorque: number },
  ref: { durationSec: number; energyJ: number; peakTorqueNm: number },
  maxSegDurationSec: number,
  minTimeCand: { v: number; a: number; j: number | null; metrics: FastEvalMetrics },
  baselineCand: { v: number; a: number; j: number | null; metrics: FastEvalMetrics } | null,
  copperLossWeight: number,
): { v: number; a: number; j: number | null; metrics: FastEvalMetrics } {
  const jForA = (a: number): number | null => {
    if (profile !== 's-curve') return null;
    const ratio = model.jMaxNorm! / model.aMaxNorm;
    return Math.min(model.jMaxNorm!, Math.max(1e-9, a * ratio));
  };

  const scoreOf = (m: FastEvalMetrics): number => {
    if (objective === 'min_energy') return m.energyJ;
    if (objective === 'min_peak_torque') {
      // Primary: minimize peak torque; subtle tie-breaker: prefer shorter duration when peak torque ties.
      return m.peakTorqueNm + 1e-6 * m.durationSec;
    }
    return (
      weights.time * (m.durationSec / Math.max(1e-9, ref.durationSec))
      + weights.energy * (m.energyJ / Math.max(1e-9, ref.energyJ))
      + weights.peakTorque * (m.peakTorqueNm / Math.max(1e-9, ref.peakTorqueNm))
    );
  };

  let best = minTimeCand;
  let bestScore = scoreOf(best.metrics);

  // Never worsen an already-feasible baseline that obeys kinematic & duration bounds.
  if (
    baselineCand
    && baselineCand.metrics.feasible
    && baselineCand.v <= model.vMaxNorm * (1 + 1e-9)
    && baselineCand.a <= model.aMaxNorm * (1 + 1e-9)
    && baselineCand.metrics.durationSec <= maxSegDurationSec + 1e-9
  ) {
    const bs = scoreOf(baselineCand.metrics);
    if (bs < bestScore) {
      best = baselineCand;
      bestScore = bs;
    }
  }

  const evalCandidate = (v: number, a: number): void => {
    if (!(v > 0 && v <= model.vMaxNorm * (1 + 1e-12) && a > 0 && a <= model.aMaxNorm * (1 + 1e-12))) return;
    const vc = Math.min(v, model.vMaxNorm);
    const ac = Math.min(a, model.aMaxNorm);
    const jc = jForA(ac);
    const prof = buildNormalizedProfile(profile, vc, ac, jc);
    if (prof.duration > maxSegDurationSec + 1e-9) return;
    const m = evaluateFastProfile(model, bounds, prof, copperLossWeight);
    if (!m.feasible) return;
    const sc = scoreOf(m);
    if (sc < bestScore) {
      best = { v: vc, a: ac, j: jc, metrics: m };
      bestScore = sc;
    }
  };

  // Lower bounds implied by maxSegDurationSec: for a trapezoid over d=1, v >= 1 / T_max and a >= 4 / T_max^2.
  const vFloor = Math.min(model.vMaxNorm, Math.max(model.vMaxNorm * 1e-3, 1.001 / maxSegDurationSec));
  const aFloor = Math.min(model.aMaxNorm, Math.max(model.aMaxNorm * 1e-4, 4.004 / (maxSegDurationSec * maxSegDurationSec)));

  // 2D log-spaced grid sweep (18 x 18 = 324 fast evaluations).
  const GV = 18;
  const GA = 18;
  const logV0 = Math.log(vFloor);
  const logV1 = Math.log(model.vMaxNorm);
  const logA0 = Math.log(aFloor);
  const logA1 = Math.log(model.aMaxNorm);
  for (let iv = 0; iv <= GV; iv++) {
    const v = Math.exp(logV0 + (iv / GV) * (logV1 - logV0));
    for (let ia = 0; ia <= GA; ia++) {
      const a = Math.exp(logA0 + (ia / GA) * (logA1 - logA0));
      evalCandidate(v, a);
    }
  }
  // Also sample triangular (minimum-acceleration) boundary curve a = 4/T^2, v = 2/T across T in [T_min, T_max].
  for (let k = 0; k <= 24; k++) {
    const T = minTimeCand.metrics.durationSec + (k / 24) * Math.max(0, maxSegDurationSec - minTimeCand.metrics.durationSec);
    if (!(T > 0)) continue;
    evalCandidate(Math.min(model.vMaxNorm, 2 / T), Math.min(model.aMaxNorm, 4 / (T * T)));
  }

  // Multi-scale log-space coordinate pattern-search refinement around best (v, a).
  let step = 0.25;
  for (let round = 0; round < 6; round++) {
    let improved = true;
    for (let iter = 0; iter < 8 && improved; iter++) {
      improved = false;
      const curV = best.v;
      const curA = best.a;
      const curScore = bestScore;
      const deltas: readonly [number, number][] = [
        [step, 0], [-step, 0],
        [0, step], [0, -step],
        [step, step], [step, -step], [-step, step], [-step, -step],
      ];
      for (const [dv, da] of deltas) {
        evalCandidate(curV * Math.exp(dv), curA * Math.exp(da));
      }
      if (bestScore < curScore - 1e-12) improved = true;
    }
    step *= 0.45;
  }

  return best;
}

/**
 * Certifies optimized segment parameters against live `moveTorques`, backing off uniformly in
 * time (v*γ, a*γ², j*γ³) if golden-section RNEA peak exceeds torque limit by even 1e-9.
 */
function certifySegmentExact(
  tree: JointTree,
  bodies: ReadonlyMap<string, LinkBody>,
  bounds: readonly ResolvedJointBound[],
  model: SegmentDynamicsModel,
  profile: ProfileKind,
  cand: { v: number; a: number; j: number | null },
  gravity: [number, number, number],
  copperLossWeight: number,
  maxSegDurationSec: number | null,
): TrajectorySegmentEvaluation {
  let evalRes = evaluateExactSegment(tree, bodies, bounds, model, profile, cand.v, cand.a, cand.j, gravity, copperLossWeight);
  const strictlyWithinLimit = (res: TrajectorySegmentEvaluation): boolean =>
    res.feasible && res.joints.every((jt, idx) => {
      const lim = bounds[idx].effectiveTorqueNm;
      return lim === null || jt.peakTorqueNm <= lim;
    });
  if (strictlyWithinLimit(evalRes)) return evalRes;

  // Uniform time-scaling backoff guarantees exact moveTorques feasibility since |G(q)| < effectiveTorqueNm.
  let lo = 0;
  let hi = 1;
  let bestFeasible: TrajectorySegmentEvaluation | null = null;
  for (let it = 0; it < 28; it++) {
    const g = 0.5 * (lo + hi);
    const v = cand.v * g;
    const a = cand.a * g * g;
    const j = profile === 's-curve' && cand.j !== null ? cand.j * g * g * g : null;
    const res = evaluateExactSegment(tree, bodies, bounds, model, profile, v, a, j, gravity, copperLossWeight);
    if (strictlyWithinLimit(res)) {
      lo = g;
      bestFeasible = res;
    } else {
      hi = g;
    }
  }
  if (!bestFeasible) {
    throw refusal(
      'TRAJECTORY_OPT_INFEASIBLE',
      `Segment ${model.segmentIndex}: could not certify live RNEA torque feasibility within joint limits.`,
      { segmentIndex: model.segmentIndex },
    );
  }
  evalRes = bestFeasible;
  if (maxSegDurationSec !== null && evalRes.durationSec > maxSegDurationSec + 1e-6) {
    throw refusal(
      'TRAJECTORY_OPT_INFEASIBLE',
      `Segment ${model.segmentIndex}: certified torque-feasible duration (${evalRes.durationSec.toFixed(4)} s) exceeds allowed budget (${maxSegDurationSec.toFixed(4)} s).`,
      { segmentIndex: model.segmentIndex, durationSec: evalRes.durationSec, maxSegDurationSec },
    );
  }
  return evalRes;
}

function summarizeProfile(
  profile: ProfileKind,
  bounds: readonly ResolvedJointBound[],
  segments: readonly TrajectorySegmentEvaluation[],
): TrajectoryProfileSummary {
  let totalDuration = 0;
  let peakTorque = 0;
  let maxUtil: number | null = null;
  let totalMech = 0;
  let totalCopper = 0;
  let totalTauSq = 0;
  let feasible = true;

  const nJ = bounds.length;
  const jPeak = new Float64Array(nJ);
  const jSqWeighted = new Float64Array(nJ);
  const jVel = new Float64Array(nJ);
  const jAcc = new Float64Array(nJ);
  const jJerk = new Float64Array(nJ);
  const jMech = new Float64Array(nJ);
  const jCopper = new Float64Array(nJ);

  for (const seg of segments) {
    totalDuration += seg.durationSec;
    if (seg.peakTorqueNm > peakTorque) peakTorque = seg.peakTorqueNm;
    if (seg.maxTorqueUtilization !== null && (maxUtil === null || seg.maxTorqueUtilization > maxUtil)) {
      maxUtil = seg.maxTorqueUtilization;
    }
    if (!seg.feasible) feasible = false;
    totalMech += seg.mechanicalWorkJ;
    totalCopper += seg.copperLossJ;
    totalTauSq += seg.torqueSquaredIntegralNm2s;

    for (let j = 0; j < nJ; j++) {
      const jt = seg.joints[j];
      if (jt.peakTorqueNm > jPeak[j]) jPeak[j] = jt.peakTorqueNm;
      jSqWeighted[j] += jt.rmsTorqueNm * jt.rmsTorqueNm * seg.durationSec;
      if (jt.peakVelocity > jVel[j]) jVel[j] = jt.peakVelocity;
      if (jt.peakAccel > jAcc[j]) jAcc[j] = jt.peakAccel;
      if (jt.peakJerk > jJerk[j]) jJerk[j] = jt.peakJerk;
      jMech[j] += jt.mechanicalWorkJ;
      jCopper[j] += jt.copperLossJ;
    }
  }

  const joints: TrajectoryJointEvaluation[] = bounds.map((b, j) => {
    const peak = jPeak[j];
    const rms = totalDuration > 1e-12 ? Math.sqrt(jSqWeighted[j] / totalDuration) : peak;
    const util = b.maxTorqueNm !== null ? peak / b.maxTorqueNm : null;
    const effUtil = b.effectiveTorqueNm !== null ? peak / b.effectiveTorqueNm : null;
    return {
      jointKey: b.key,
      unitPosition: b.prismatic ? 'mm' : 'rad',
      unitTorque: b.prismatic ? 'N' : 'Nm',
      peakTorqueNm: r6c(peak),
      rmsTorqueNm: r6c(rms),
      maxTorqueNm: b.maxTorqueNm,
      torqueUtilization: util !== null ? r6c(util) : null,
      torqueLimitExceeded: effUtil !== null && effUtil > 1 + 1e-9,
      peakVelocity: r6c(jVel[j]),
      maxVelocity: b.maxVelocity,
      peakAccel: r6c(jAcc[j]),
      maxAccel: b.maxAccel,
      peakJerk: r6c(jJerk[j]),
      maxJerk: b.maxJerk,
      mechanicalWorkJ: r6c(jMech[j]),
      copperLossJ: r6c(jCopper[j]),
      energyJ: r6c(jMech[j] + jCopper[j]),
    };
  });

  return {
    profile,
    durationSec: r6c(totalDuration),
    peakTorqueNm: r6c(peakTorque),
    maxTorqueUtilization: maxUtil !== null ? r6c(maxUtil) : null,
    feasible,
    mechanicalWorkJ: r6c(totalMech),
    copperLossJ: r6c(totalCopper),
    torqueSquaredIntegralNm2s: r6c(totalTauSq),
    energyJ: r6c(totalMech + totalCopper),
    joints,
    segments,
  };
}

function buildOptimizedTimedPath(
  waypointsSi: readonly Record<string, number>[],
  profile: ProfileKind,
  bounds: readonly ResolvedJointBound[],
  models: readonly SegmentDynamicsModel[],
  optSegments: readonly TrajectorySegmentEvaluation[],
): TimedPath {
  const segLimitsList: Record<string, JointLimits>[] = [];
  const envelopeLimits: Record<string, JointLimits> = {};

  for (let k = 0; k < models.length; k++) {
    const model = models[k];
    const seg = optSegments[k];
    if (model.stationary) {
      // Emit `{}` rather than `undefined` so JSON.parse(JSON.stringify(optimizedTimedPath)) round-trips cleanly.
      segLimitsList.push({});
      continue;
    }
    const rec: Record<string, JointLimits> = {};
    for (const b of bounds) {
      const d = Math.abs(model.dq[b.key] ?? 0);
      if (!(d > 1e-15)) continue;
      const lim: JointLimits = {
        v: seg.normalizedVelocity * d,
        a: seg.normalizedAccel * d,
        ...(profile === 's-curve' && seg.normalizedJerk !== null ? { j: seg.normalizedJerk * d } : {}),
      };
      rec[b.key] = lim;
      const prev = envelopeLimits[b.key];
      if (!prev) {
        envelopeLimits[b.key] = { ...lim };
      } else {
        envelopeLimits[b.key] = {
          v: Math.max(prev.v, lim.v),
          a: Math.max(prev.a, lim.a),
          ...(lim.j !== undefined || prev.j !== undefined ? { j: Math.max(prev.j ?? 0, lim.j ?? 0) } : {}),
        };
      }
    }
    segLimitsList.push(rec);
  }

  // Fill any unmoved joint with its nominal kinematic limit as safe fallback.
  for (const b of bounds) {
    if (!envelopeLimits[b.key]) {
      envelopeLimits[b.key] = {
        v: b.maxVelocity,
        a: b.maxAccel,
        ...(profile === 's-curve' && b.maxJerk !== null ? { j: b.maxJerk } : {}),
      };
    }
  }

  // Single-segment paths need only `limits`; multi-segment paths carry exact per-segment `segmentLimits`.
  const usePerSegment = models.length > 1 && segLimitsList.some(seg => Object.keys(seg).length > 0);
  return {
    waypoints: waypointsSi.map(w => ({ ...w })),
    profile,
    limits: envelopeLimits,
    ...(usePerSegment ? { segmentLimits: segLimitsList } : {}),
  };
}

function pctDelta(before: number, after: number): number {
  if (!(Math.abs(before) > 1e-12)) return 0;
  return r6c(((after - before) / before) * 100);
}

function runOptimizationCore(
  view: RobotView,
  options: TrajectoryOptimizationOptions,
): TrajectoryOptimizationReport {
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw refusal('TRAJECTORY_OPT_INVALID_INPUT', 'TrajectoryOptimizationOptions must be an object.');
  }

  const tree = treeOf(view);
  if (tree.loops.length > 0) {
    throw refusal('TRAJECTORY_OPT_INVALID_INPUT', 'Trajectory optimization currently requires an open-chain kinematic tree (closed loops unsupported).');
  }
  const keys = coordinates(tree);
  if (keys.length === 0) {
    throw refusal('TRAJECTORY_OPT_INVALID_INPUT', 'Robot has no independent moving joints to optimize.');
  }

  const { objective, weights } = resolveObjectiveAndWeights(options.objective, options.weights);
  const gravity = validateGravity(options.gravityMps2);
  const copperLossWeight = options.copperLossWeight === undefined
    ? 0.1
    : assertFiniteNonNegative(options.copperLossWeight, 'copperLossWeight');
  const torqueSafetyFactor = options.torqueSafetyFactor === undefined
    ? 1.0
    : assertFinitePositive(options.torqueSafetyFactor, 'torqueSafetyFactor');
  if (torqueSafetyFactor > 1) {
    throw refusal('TRAJECTORY_OPT_INVALID_INPUT', `torqueSafetyFactor must be in (0, 1] (got ${torqueSafetyFactor}).`);
  }
  const maxDurationSec = options.maxDurationSec === undefined
    ? null
    : assertFinitePositive(options.maxDurationSec, 'maxDurationSec');

  const { waypointsSi, profile, baselineLimits, baselineSegLimits } = resolveBaselineInput(view.doc, tree, options);

  const movingJointKeys = new Set<string>();
  for (let k = 0; k + 1 < waypointsSi.length; k++) {
    const w0 = waypointsSi[k], w1 = waypointsSi[k + 1];
    for (const key of keys) {
      if (Math.abs((w1[key] ?? 0) - (w0[key] ?? 0)) > 1e-15) movingJointKeys.add(key);
    }
  }
  if (movingJointKeys.size === 0) {
    throw refusal('TRAJECTORY_OPT_INVALID_INPUT', 'Trajectory has zero joint displacement across all waypoints.');
  }

  const bounds = resolveJointBounds(
    tree,
    keys,
    profile,
    movingJointKeys,
    baselineLimits,
    baselineSegLimits,
    options.jointLimits,
    torqueSafetyFactor,
  );
  const bodiesMap = linkBodies(tree, partsOf(view));

  // Build exact RNEA affine-quadratic dynamics models + static gravity feasibility check per segment.
  const models: SegmentDynamicsModel[] = [];
  for (let k = 0; k + 1 < waypointsSi.length; k++) {
    models.push(
      buildSegmentDynamicsModel(
        tree,
        bodiesMap,
        bounds,
        k,
        waypointsSi[k],
        waypointsSi[k + 1],
        profile,
        baselineLimits,
        baselineSegLimits?.[k],
        gravity,
      ),
    );
  }

  // Evaluate exact baseline trajectory using live moveTorques & RNEA energy integration.
  const baselineSegments: TrajectorySegmentEvaluation[] = models.map(m =>
    evaluateExactSegment(
      tree,
      bodiesMap,
      bounds,
      m,
      profile,
      m.baselineVNorm,
      m.baselineANorm,
      m.baselineJNorm,
      gravity,
      copperLossWeight,
    ),
  );
  const baselineSummary = summarizeProfile(profile, bounds, baselineSegments);

  // Stage 1: Solve minimum-time on every segment (establishes exact feasible lower bound on total duration).
  const minTimeFast = models.map(m =>
    m.stationary
      ? null
      : optimizeSegmentMinTime(m, bounds, profile, copperLossWeight),
  );
  const minTimeTotalSec = minTimeFast.reduce((acc, c) => acc + (c ? c.metrics.durationSec : 0), 0);
  if (maxDurationSec !== null && minTimeTotalSec > maxDurationSec + 1e-6) {
    throw refusal(
      'TRAJECTORY_OPT_INFEASIBLE',
      `Minimum torque-feasible trajectory duration (${minTimeTotalSec.toFixed(4)} s) exceeds maxDurationSec (${maxDurationSec.toFixed(4)} s).`,
      { minTimeDurationSec: minTimeTotalSec, maxDurationSec },
    );
  }

  // Allocate per-segment time upper bounds for non-min_time objectives.
  const movingSegCount = models.filter(m => !m.stationary).length;
  const effectiveMaxTotalSec = maxDurationSec
    ?? Math.max(baselineSummary.durationSec * 3.0, minTimeTotalSec * 4.0, 2.0 * movingSegCount);

  const optimizedSegments: TrajectorySegmentEvaluation[] = [];
  for (let k = 0; k < models.length; k++) {
    const model = models[k];
    if (model.stationary) {
      optimizedSegments.push(baselineSegments[k]);
      continue;
    }
    const mtCand = minTimeFast[k]!;
    const segBudgetSec = maxDurationSec !== null
      ? (minTimeTotalSec > 1e-12 ? maxDurationSec * (mtCand.metrics.durationSec / minTimeTotalSec) : maxDurationSec / movingSegCount)
      : Math.max(
          baselineSegments[k].durationSec * 3.0,
          mtCand.metrics.durationSec * 4.0,
          minTimeTotalSec > 1e-12 ? effectiveMaxTotalSec * (mtCand.metrics.durationSec / minTimeTotalSec) : 2.0,
        );

    let chosen: { v: number; a: number; j: number | null; metrics: FastEvalMetrics };
    if (objective === 'min_time') {
      chosen = mtCand;
      // If baseline is feasible and somehow matches/beats fast min-time within tolerance, keep baseline.
      const baseFast = evaluateFastProfile(
        model,
        bounds,
        buildNormalizedProfile(profile, model.baselineVNorm, model.baselineANorm, model.baselineJNorm),
        copperLossWeight,
      );
      if (
        baseFast.feasible
        && model.baselineVNorm <= model.vMaxNorm * (1 + 1e-9)
        && model.baselineANorm <= model.aMaxNorm * (1 + 1e-9)
        && baseFast.durationSec < chosen.metrics.durationSec
      ) {
        chosen = { v: model.baselineVNorm, a: model.baselineANorm, j: model.baselineJNorm, metrics: baseFast };
      }
    } else {
      const baseFast = evaluateFastProfile(
        model,
        bounds,
        buildNormalizedProfile(profile, model.baselineVNorm, model.baselineANorm, model.baselineJNorm),
        copperLossWeight,
      );
      const refDur = Math.max(1e-6, baselineSegments[k].durationSec || mtCand.metrics.durationSec);
      const refEnergy = Math.max(1e-6, baselineSegments[k].energyJ || mtCand.metrics.energyJ);
      const refPeak = Math.max(1e-6, baselineSegments[k].peakTorqueNm || mtCand.metrics.peakTorqueNm);
      chosen = optimizeSegmentGeneral(
        model,
        bounds,
        profile,
        objective,
        weights,
        { durationSec: refDur, energyJ: refEnergy, peakTorqueNm: refPeak },
        segBudgetSec,
        mtCand,
        { v: model.baselineVNorm, a: model.baselineANorm, j: model.baselineJNorm, metrics: baseFast },
        copperLossWeight,
      );
    }

    const certified = certifySegmentExact(
      tree,
      bodiesMap,
      bounds,
      model,
      profile,
      chosen,
      gravity,
      copperLossWeight,
      maxDurationSec !== null ? segBudgetSec : null,
    );
    optimizedSegments.push(certified);
  }

  const optimizedSummary = summarizeProfile(profile, bounds, optimizedSegments);
  const optimizedTimedPath = buildOptimizedTimedPath(waypointsSi, profile, bounds, models, optimizedSegments);
  const pathProblems = checkPath(tree, optimizedTimedPath);
  if (pathProblems.length > 0) {
    throw refusal('TRAJECTORY_OPT_INVALID_INPUT', `Optimized path validation failed: ${pathProblems[0].message}`);
  }
  const optimizedMotion = motionOf(tree, optimizedTimedPath);

  const rawTopp = models.reduce((acc, m) => acc + m.toppLowerBoundSec, 0);
  const toppLowerBoundSec = r6c(Math.min(rawTopp, optimizedSummary.durationSec));
  const durationDeltaSec = r6c(optimizedSummary.durationSec - baselineSummary.durationSec);
  const peakTorqueDeltaNm = r6c(optimizedSummary.peakTorqueNm - baselineSummary.peakTorqueNm);
  const energyDeltaJ = r6c(optimizedSummary.energyJ - baselineSummary.energyJ);

  let improved = false;
  if (!baselineSummary.feasible && optimizedSummary.feasible) {
    improved = true;
  } else if (optimizedSummary.feasible) {
    if (objective === 'min_time') improved = optimizedSummary.durationSec < baselineSummary.durationSec - 1e-6;
    else if (objective === 'min_energy') improved = optimizedSummary.energyJ < baselineSummary.energyJ - 1e-6;
    else if (objective === 'min_peak_torque') improved = optimizedSummary.peakTorqueNm < baselineSummary.peakTorqueNm - 1e-6;
    else {
      const refD = Math.max(1e-6, baselineSummary.durationSec);
      const refE = Math.max(1e-6, baselineSummary.energyJ);
      const refP = Math.max(1e-6, baselineSummary.peakTorqueNm);
      const baseCost = weights.time + weights.energy + weights.peakTorque;
      const optCost =
        weights.time * (optimizedSummary.durationSec / refD)
        + weights.energy * (optimizedSummary.energyJ / refE)
        + weights.peakTorque * (optimizedSummary.peakTorqueNm / refP);
      improved = optCost < baseCost - 1e-6;
    }
  }

  const jointComparisons: TrajectoryJointComparison[] = bounds.map((b, i) => {
    const bj = baselineSummary.joints[i];
    const oj = optimizedSummary.joints[i];
    return {
      jointKey: b.key,
      unitPosition: b.prismatic ? 'mm' : 'rad',
      unitTorque: b.prismatic ? 'N' : 'Nm',
      maxTorqueNm: b.maxTorqueNm,
      baselinePeakTorqueNm: bj.peakTorqueNm,
      optimizedPeakTorqueNm: oj.peakTorqueNm,
      peakTorqueDeltaNm: r6c(oj.peakTorqueNm - bj.peakTorqueNm),
      baselineUtilization: bj.torqueUtilization,
      optimizedUtilization: oj.torqueUtilization,
      baselinePeakVelocity: bj.peakVelocity,
      optimizedPeakVelocity: oj.peakVelocity,
      maxVelocity: b.maxVelocity,
      baselinePeakAccel: bj.peakAccel,
      optimizedPeakAccel: oj.peakAccel,
      maxAccel: b.maxAccel,
    };
  });

  const bodyWithoutHash = {
    schema: TRAJECTORY_OPTIMIZATION_REPORT_SCHEMA,
    docRevision: documentRevision(view.doc),
    objective,
    weights,
    profile,
    gravityMps2: [cleanZero(gravity[0]), cleanZero(gravity[1]), cleanZero(gravity[2])] as const,
    copperLossWeight,
    torqueSafetyFactor,
    maxDurationSec,
    waypointCount: waypointsSi.length,
    segmentCount: models.length,
    baseline: baselineSummary,
    optimized: optimizedSummary,
    comparison: {
      baselineDurationSec: baselineSummary.durationSec,
      optimizedDurationSec: optimizedSummary.durationSec,
      durationDeltaSec,
      durationDeltaPct: pctDelta(baselineSummary.durationSec, optimizedSummary.durationSec),
      baselinePeakTorqueNm: baselineSummary.peakTorqueNm,
      optimizedPeakTorqueNm: optimizedSummary.peakTorqueNm,
      peakTorqueDeltaNm,
      peakTorqueDeltaPct: pctDelta(baselineSummary.peakTorqueNm, optimizedSummary.peakTorqueNm),
      baselineEnergyJ: baselineSummary.energyJ,
      optimizedEnergyJ: optimizedSummary.energyJ,
      energyDeltaJ,
      energyDeltaPct: pctDelta(baselineSummary.energyJ, optimizedSummary.energyJ),
      baselineFeasible: baselineSummary.feasible,
      feasible: optimizedSummary.feasible,
      improved,
      toppLowerBoundSec,
    },
    joints: jointComparisons,
    optimizedMotion,
    optimizedTimedPath,
  };

  return {
    ...bodyWithoutHash,
    evidenceHash: digestOf(bodyWithoutHash),
  };
}

/** Synchronously optimizes a robot trajectory under per-joint torque, velocity, and acceleration limits (#4791). */
export function optimizeRobotTrajectory(
  doc: StudioDoc,
  bodies: readonly BodyResult[],
  options: TrajectoryOptimizationOptions,
): TrajectoryOptimizationReport {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    throw refusal('TRAJECTORY_OPT_INVALID_INPUT', 'doc must be a valid StudioDoc.');
  }
  if (!Array.isArray(bodies)) {
    throw refusal('TRAJECTORY_OPT_INVALID_INPUT', 'bodies must be an array of BodyResult.');
  }
  const view = buildSyncView(doc, bodies, options?.instanceBodies);
  return runOptimizationCore(view, options);
}

/** Asynchronously optimizes a robot trajectory, evaluating placed part instances via `evaluate` (#4791). */
export async function optimizeRobotTrajectoryAsync(
  doc: StudioDoc,
  bodies: readonly BodyResult[],
  evaluate: EvaluateFn,
  options: TrajectoryOptimizationOptions,
): Promise<TrajectoryOptimizationReport> {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    throw refusal('TRAJECTORY_OPT_INVALID_INPUT', 'doc must be a valid StudioDoc.');
  }
  if (!Array.isArray(bodies)) {
    throw refusal('TRAJECTORY_OPT_INVALID_INPUT', 'bodies must be an array of BodyResult.');
  }
  const view = await robotViewOf(doc, bodies, evaluate);
  return runOptimizationCore(view, options);
}

/**
 * Persists an optimized trajectory profile into `doc.robot.motions` under `motionName` (immutable copy),
 * ready for immediate playback via `poseAt` / `duration` / `robot.motion(motionName)`.
 */
export function saveOptimizedTrajectoryMotion(
  doc: StudioDoc,
  motionName: string,
  report: Pick<TrajectoryOptimizationReport, 'optimizedMotion'>,
): StudioDoc {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    throw refusal('TRAJECTORY_OPT_INVALID_INPUT', 'doc must be a valid StudioDoc.');
  }
  if (typeof motionName !== 'string' || !motionName.trim()) {
    throw refusal('TRAJECTORY_OPT_INVALID_INPUT', 'motionName must be a non-empty string.');
  }
  if (!report || typeof report !== 'object' || !report.optimizedMotion || !Array.isArray(report.optimizedMotion.waypoints)) {
    throw refusal('TRAJECTORY_OPT_INVALID_INPUT', 'report.optimizedMotion must be a valid MotionPath.');
  }
  const was = readRobot(doc.robot);
  const motions = [...(was.motions ?? [])];
  const idx = motions.findIndex(m => m.name === motionName);
  const saved = { name: motionName, path: structuredClone(report.optimizedMotion) };
  if (idx >= 0) motions[idx] = saved;
  else motions.push(saved);
  return {
    ...doc,
    robot: {
      ...was,
      motions,
    },
  };
}

/** Extract canonical numeric OutcomeMetrics from a TrajectoryOptimizationReport for outcome ledger tracking (#4791). */
export function trajectoryOptimizationOutcomeMetrics(report: TrajectoryOptimizationReport): OutcomeMetrics {
  return {
    feasible: report.comparison.feasible ? 1 : 0,
    improved: report.comparison.improved ? 1 : 0,
    baselineDurationSec: report.comparison.baselineDurationSec,
    optimizedDurationSec: report.comparison.optimizedDurationSec,
    durationDeltaPct: report.comparison.durationDeltaPct,
    baselinePeakTorqueNm: report.comparison.baselinePeakTorqueNm,
    optimizedPeakTorqueNm: report.comparison.optimizedPeakTorqueNm,
    peakTorqueDeltaPct: report.comparison.peakTorqueDeltaPct,
    baselineEnergyJ: report.comparison.baselineEnergyJ,
    optimizedEnergyJ: report.comparison.optimizedEnergyJ,
    energyDeltaPct: report.comparison.energyDeltaPct,
    toppLowerBoundSec: report.comparison.toppLowerBoundSec,
  };
}

export interface RecordTrajectoryOptimizationOutcomeInput {
  readonly id?: string;
  readonly recordedAt?: string;
  readonly actor: OutcomeActor;
  readonly operation?: string;
  readonly baselineRevision: string;
  readonly resultRevision: string;
  readonly report: TrajectoryOptimizationReport;
  readonly capturedAt?: string;
  readonly ledger?: readonly OutcomeLedgerRecord[];
}

export interface RecordTrajectoryOptimizationOutcomeResult {
  readonly record: OutcomeLedgerRecord;
  readonly ledger: readonly OutcomeLedgerRecord[];
  readonly verification: OutcomeVerificationResult;
}

/** Records baseline -> optimized trajectory metrics into the content-addressed outcome ledger (#4791). */
export function recordTrajectoryOptimizationOutcome(
  input: RecordTrajectoryOptimizationOutcomeInput,
): RecordTrajectoryOptimizationOutcomeResult {
  const baselineMetrics: OutcomeMetrics = {
    feasible: input.report.baseline.feasible ? 1 : 0,
    durationSec: input.report.baseline.durationSec,
    peakTorqueNm: input.report.baseline.peakTorqueNm,
    energyJ: input.report.baseline.energyJ,
    maxTorqueUtilization: input.report.baseline.maxTorqueUtilization ?? 0,
  };
  const resultMetrics: OutcomeMetrics = {
    feasible: input.report.optimized.feasible ? 1 : 0,
    durationSec: input.report.optimized.durationSec,
    peakTorqueNm: input.report.optimized.peakTorqueNm,
    energyJ: input.report.optimized.energyJ,
    maxTorqueUtilization: input.report.optimized.maxTorqueUtilization ?? 0,
  };
  const entryInput = {
    ...(input.id !== undefined ? { id: input.id } : {}),
    ...(input.recordedAt !== undefined ? { recordedAt: input.recordedAt } : {}),
    actor: input.actor,
    operation: input.operation ?? 'optimize_robot_trajectory',
    baseline: {
      revision: input.baselineRevision,
      metrics: baselineMetrics,
      ...(input.capturedAt !== undefined ? { capturedAt: input.capturedAt } : {}),
    },
    result: {
      revision: input.resultRevision,
      metrics: resultMetrics,
      ...(input.capturedAt !== undefined ? { capturedAt: input.capturedAt } : {}),
    },
    evidenceHash: input.report.evidenceHash,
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

/** Structured agent/MCP tool definition metadata (paired with #4789 FORWARD_DYNAMICS_TOOL_SCHEMA). */
export const TRAJECTORY_OPTIMIZATION_TOOL_SCHEMA = Object.freeze({
  name: 'optimize_robot_trajectory',
  description:
    'Optimize robot joint-space trajectory time allocation and trapezoid/s-curve profiles under per-joint torque, velocity, and acceleration limits for min_time, min_energy, min_peak_torque, or weighted objectives, returning baseline-vs-optimized deltas, TOPP lower bound, replayable optimizedMotion, and SHA-256 evidenceHash.',
  input_schema: {
    type: 'object',
    properties: {
      motionName: { type: 'string', description: 'Saved motion name in doc.robot.motions to optimize.' },
      motion: { type: 'object', description: 'Explicit baseline MotionPath in document units (degrees/mm).' },
      waypointsRad: { type: 'array', items: { type: 'object' }, minItems: 2, description: 'Waypoints in SI (rad/mm).' },
      profile: { type: 'string', enum: ['trapezoid', 's-curve'] },
      objective: { type: 'string', enum: ['min_time', 'min_energy', 'min_peak_torque', 'weighted'] },
      weights: {
        type: 'object',
        properties: {
          time: { type: 'number' },
          energy: { type: 'number' },
          peakTorque: { type: 'number' },
        },
        additionalProperties: false,
      },
      jointLimits: { type: 'object' },
      baselineLimitsSi: { type: 'object' },
      maxDurationSec: { type: 'number' },
      gravityMps2: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 },
      copperLossWeight: { type: 'number' },
      torqueSafetyFactor: { type: 'number' },
      saveAsMotion: { type: 'string', description: 'Optional motion name to save the optimized profile into a returned updatedDoc.' },
    },
    additionalProperties: false,
  },
} as const);

export interface RunTrajectoryOptimizationToolInput {
  readonly doc: StudioDoc;
  readonly bodies: readonly BodyResult[];
  readonly args?: Record<string, unknown>;
  readonly evaluate?: EvaluateFn;
}

export type RunTrajectoryOptimizationToolOutput =
  | {
      readonly ok: true;
      readonly report: TrajectoryOptimizationReport;
      readonly summary: string;
      readonly updatedDoc?: StudioDoc;
    }
  | { readonly ok: false; readonly code: string; readonly message: string };

/** Structured agent trajectory optimization runner (matches #4789 runForwardDynamicsVerificationTool surface). */
export async function runTrajectoryOptimizationTool(
  input: RunTrajectoryOptimizationToolInput,
): Promise<RunTrajectoryOptimizationToolOutput> {
  try {
    const rawArgs = (input.args ?? {}) as TrajectoryOptimizationOptions & { readonly saveAsMotion?: string };
    const { saveAsMotion, ...options } = rawArgs;
    const report = input.evaluate
      ? await optimizeRobotTrajectoryAsync(input.doc, input.bodies, input.evaluate, options)
      : optimizeRobotTrajectory(input.doc, input.bodies, options);
    const updatedDoc = saveAsMotion !== undefined
      ? saveOptimizedTrajectoryMotion(input.doc, saveAsMotion, report)
      : undefined;
    const c = report.comparison;
    const summary =
      `${report.objective} (${report.profile}): duration ${c.baselineDurationSec}s -> ${c.optimizedDurationSec}s (${c.durationDeltaPct >= 0 ? '+' : ''}${c.durationDeltaPct}%), `
      + `peak torque ${c.baselinePeakTorqueNm} -> ${c.optimizedPeakTorqueNm} Nm, energy ${c.baselineEnergyJ} -> ${c.optimizedEnergyJ} J`
      + (updatedDoc ? ` [saved as "${saveAsMotion}"]` : '');
    return {
      ok: true,
      report,
      summary,
      ...(updatedDoc ? { updatedDoc } : {}),
    };
  } catch (err) {
    const code = err && typeof err === 'object' && 'code' in err && typeof (err as { code: unknown }).code === 'string'
      ? (err as { code: string }).code
      : 'TRAJECTORY_OPT_INVALID_INPUT';
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, code, message };
  }
}
