/**
 * #4846 — Closed-Loop Mechanism Accuracy Corpus & Regression Gate.
 *
 * Provides a 6-case closed-loop kinematic benchmark corpus with explicit per-case
 * closure residual, analytic reference trajectory error, and iteration-count thresholds,
 * plus honest limitation reporting for near-singular dead-center poses and a fail-closed
 * regression gate.
 *
 * Corpus cases:
 *   1. `four-bar-grashof`       — Planar Grashof crank-rocker (vs @barocss/cad-cae analytic solver)
 *   2. `crank-slider-offset`    — Planar offset crank-slider (vs @barocss/cad-cae analytic solver)
 *   3. `watt-six-bar`           — Planar Watt-I 6-bar double-loop linkage (vs chained closed-form analytic)
 *   4. `spatial-rssr`           — 3D spatial RSSR skew-axis loop (vs closed-form sphere-circle analytic)
 *   5. `parallel-gripper`       — Symmetric dual-loop parallel-jaw gripper (vs closed-form jaw kinematics)
 *   6. `near-singular-scissor`  — Flat-folding scissor lift driven into dead-center singularity
 */
import {
  solveFourBarKinematics,
  solveSliderCrankKinematics,
} from '@barocss/cad-cae/mechanical';
import { add, len, sub, type Vec3 } from '../engine/vec3';
import type { Mat3 } from '../engine/placement';
import { digestOf } from '../util/digest';
import {
  diagnoseMechanismDof,
  solveClosedLoopMechanism,
  type MechanismBody,
  type MechanismConnectorFrame,
  type MechanismDofDiagnostics,
  type MechanismJoint,
  type MechanismSolveOptions,
  type MechanismSolveResult,
} from './mechanismSolver';

export const CLOSED_LOOP_ACCURACY_CORPUS_SCHEMA = 'barocss.closed-loop-accuracy-corpus/v1' as const;
export const CLOSED_LOOP_REGRESSION_GATE_SCHEMA = 'barocss.closed-loop-regression-gate/v1' as const;

export const CLOSED_LOOP_CORPUS_CASE_IDS = [
  'four-bar-grashof',
  'crank-slider-offset',
  'watt-six-bar',
  'spatial-rssr',
  'parallel-gripper',
  'near-singular-scissor',
] as const;

export type ClosedLoopCorpusCaseId = (typeof CLOSED_LOOP_CORPUS_CASE_IDS)[number];

export type ClosedLoopCaseCategory =
  | 'planar_four_bar'
  | 'crank_slider'
  | 'six_bar'
  | 'spatial_rssr'
  | 'parallel_gripper'
  | 'near_singular_scissor';

export const CLOSED_LOOP_CORPUS_ERROR_CODES = {
  INVALID_INPUT: 'CORPUS_INVALID_INPUT',
  NON_FINITE_THRESHOLD: 'CORPUS_NON_FINITE_THRESHOLD',
  NEGATIVE_THRESHOLD: 'CORPUS_NEGATIVE_THRESHOLD',
  DUPLICATE_CASE_ID: 'CORPUS_DUPLICATE_CASE_ID',
  UNKNOWN_CASE_ID: 'CORPUS_UNKNOWN_CASE_ID',
  FORBIDDEN_KEY: 'CORPUS_FORBIDDEN_KEY',
  INVALID_STEP_COUNT: 'CORPUS_INVALID_STEP_COUNT',
} as const;

export type ClosedLoopCorpusErrorCode =
  (typeof CLOSED_LOOP_CORPUS_ERROR_CODES)[keyof typeof CLOSED_LOOP_CORPUS_ERROR_CODES];

export class ClosedLoopCorpusError extends Error {
  readonly code: ClosedLoopCorpusErrorCode;
  readonly details?: Readonly<Record<string, unknown>>;

  constructor(
    code: ClosedLoopCorpusErrorCode,
    message: string,
    details?: Readonly<Record<string, unknown>>,
  ) {
    super(message);
    this.name = 'ClosedLoopCorpusError';
    this.code = code;
    if (details) this.details = details;
  }
}

export interface ClosedLoopCaseThresholds {
  /** Upper bound on maximum constraint closure residual across the sweep (mm / scaled). */
  readonly maxClosureResidualMm: number;
  /** Upper bound on maximum RMS constraint residual across the sweep. */
  readonly maxRmsResidualMm: number;
  /** Upper bound on maximum traced-point trajectory error vs analytic reference (mm), or null when no reference exists. */
  readonly maxTrajectoryErrorMm: number | null;
  /** Upper bound on Levenberg-Marquardt iterations for any step in the sweep. */
  readonly maxIterationsPerStep: number;
  /** Minimum fraction of sweep poses that must converge in [0, 1]. */
  readonly minConvergenceRate: number;
}

export interface ClosedLoopDriverSchedule {
  readonly jointId: string;
  readonly parameter: 'angleDeg' | 'positionMm';
  readonly values: readonly number[];
}

export interface ClosedLoopTracePointSpec {
  readonly id: string;
  readonly bodyId: string;
  readonly localPoint: Vec3;
}

export interface ClosedLoopCorpusCaseSpec {
  readonly id: ClosedLoopCorpusCaseId;
  readonly name: string;
  readonly category: ClosedLoopCaseCategory;
  readonly description: string;
  readonly bodies: readonly MechanismBody[];
  readonly joints: readonly MechanismJoint[];
  readonly drivers: readonly ClosedLoopDriverSchedule[];
  readonly tracePoints: readonly ClosedLoopTracePointSpec[];
  readonly solveOptions: MechanismSolveOptions;
  readonly defaultThresholds: ClosedLoopCaseThresholds;
  /**
   * Optional exact analytic reference trajectory evaluator returning expected world coordinates
   * keyed by trace point id for the given step index and driver values.
   */
  readonly analyticReference?: (
    stepIndex: number,
    driverValues: Readonly<Record<string, number>>,
  ) => Readonly<Record<string, Vec3>> | null;
  /**
   * Optional strict normal-regime target used to surface honest limitations (e.g., near dead-center)
   * without hiding degraded poses when they fall inside the case's relaxed hard regression ceiling.
   */
  readonly strictAccuracyTarget?: {
    readonly closureResidualMm: number;
    readonly trajectoryErrorMm: number;
  };
}

export type ClosedLoopLimitationKind =
  | 'near_singular'
  | 'rank_drop_singularity'
  | 'non_converged'
  | 'non_finite_output'
  | 'residual_exceeded'
  | 'trajectory_exceeded'
  | 'iteration_limit';

export interface ClosedLoopPoseLimitation {
  readonly stepIndex: number;
  readonly driverValues: Readonly<Record<string, number>>;
  readonly kind: ClosedLoopLimitationKind;
  readonly closureResidualMm: number;
  readonly trajectoryErrorMm: number | null;
  readonly iterations: number;
  readonly conditioningRatio: number;
  readonly jacobianRank: number;
  readonly actualDof: number;
  readonly summary: string;
}

export interface ClosedLoopStepMetrics {
  readonly stepIndex: number;
  readonly driverValues: Readonly<Record<string, number>>;
  readonly converged: boolean;
  readonly iterations: number;
  readonly maxResidualMm: number;
  readonly rmsResidualMm: number;
  readonly maxJointResidualMm: number;
  readonly tracedPoints: Readonly<Record<string, Vec3>>;
  readonly referencePoints: Readonly<Record<string, Vec3>> | null;
  readonly trajectoryErrorMm: number | null;
  readonly perPointErrorsMm: Readonly<Record<string, number>> | null;
  readonly conditioningRatio: number;
  readonly jacobianRank: number;
  readonly actualDof: number;
  readonly nearSingularity: boolean;
  readonly rankDropped: boolean;
  readonly limitViolations: readonly string[];
}

export interface ClosedLoopThresholdBreach {
  readonly metric:
    | 'maxClosureResidualMm'
    | 'maxRmsResidualMm'
    | 'maxTrajectoryErrorMm'
    | 'maxIterationsPerStep'
    | 'minConvergenceRate'
    | 'nonFiniteOutput';
  readonly actual: number;
  readonly limit: number;
  readonly worstStepIndex: number | null;
  readonly message: string;
}

export interface ClosedLoopCaseReport {
  readonly caseId: string;
  readonly name: string;
  readonly category: ClosedLoopCaseCategory;
  readonly description: string;
  readonly hasAnalyticReference: boolean;
  readonly loopCount: number;
  readonly freeBodyCount: number;
  readonly jointCount: number;
  readonly stepCount: number;
  readonly convergedStepCount: number;
  readonly convergenceRate: number;
  readonly maxClosureResidualMm: number;
  readonly maxRmsResidualMm: number;
  readonly maxTrajectoryErrorMm: number | null;
  readonly rmsTrajectoryErrorMm: number | null;
  readonly maxIterations: number;
  readonly meanIterations: number;
  readonly minConditioningRatio: number;
  readonly nearSingularStepCount: number;
  readonly rankDropStepCount: number;
  readonly thresholds: ClosedLoopCaseThresholds;
  readonly passed: boolean;
  readonly thresholdBreaches: readonly ClosedLoopThresholdBreach[];
  readonly limitations: readonly ClosedLoopPoseLimitation[];
  readonly steps: readonly ClosedLoopStepMetrics[];
  readonly caseDigest: string;
}

export interface ClosedLoopCaseSummaryRow {
  readonly caseId: string;
  readonly category: ClosedLoopCaseCategory;
  readonly passed: boolean;
  readonly convergedStepCount: number;
  readonly stepCount: number;
  readonly maxClosureResidualMm: number;
  readonly maxTrajectoryErrorMm: number | null;
  readonly maxIterations: number;
  readonly minConditioningRatio: number;
  readonly nearSingularStepCount: number;
  readonly rankDropStepCount: number;
  readonly limitationCount: number;
}

export interface ClosedLoopCorpusReportBody {
  readonly schema: typeof CLOSED_LOOP_ACCURACY_CORPUS_SCHEMA;
  readonly caseCount: number;
  readonly passedCaseCount: number;
  readonly failedCaseCount: number;
  readonly limitationCount: number;
  readonly allPassed: boolean;
  readonly summaryTable: readonly ClosedLoopCaseSummaryRow[];
  readonly cases: readonly ClosedLoopCaseReport[];
}

export interface ClosedLoopCorpusReport extends ClosedLoopCorpusReportBody {
  readonly digest: string;
}

export type ClosedLoopMechanismSolverFn = (
  bodies: readonly MechanismBody[],
  joints: readonly MechanismJoint[],
  options?: MechanismSolveOptions,
) => MechanismSolveResult;

export type ClosedLoopDofDiagnoserFn = (
  bodies: readonly MechanismBody[],
  joints: readonly MechanismJoint[],
  options?: { readonly angularScaleMm?: number },
) => MechanismDofDiagnostics;

export interface RunClosedLoopCorpusOptions {
  /** Optional subset of built-in case IDs to execute (default: all 6 built-in cases). */
  readonly caseIds?: readonly ClosedLoopCorpusCaseId[];
  /** Optional custom corpus cases (validated for unique IDs and valid thresholds). */
  readonly customCases?: readonly ClosedLoopCorpusCaseSpec[];
  /** Optional per-case threshold overrides (validated fail-closed). */
  readonly thresholdOverrides?: Readonly<Partial<Record<string, Partial<ClosedLoopCaseThresholds>>>>;
  /** Optional candidate solver implementation to benchmark/gate (default: `solveClosedLoopMechanism`). */
  readonly solver?: ClosedLoopMechanismSolverFn;
  /** Optional DOF/conditioning diagnoser (default: `diagnoseMechanismDof`). */
  readonly diagnoser?: ClosedLoopDofDiagnoserFn;
}

export interface ClosedLoopRegressionTolerance {
  /** Max allowed multiplicative factor over baseline maxClosureResidualMm (default 1.5, plus absolute floor 1e-9). */
  readonly residualFactor?: number;
  /** Max allowed multiplicative factor over baseline maxTrajectoryErrorMm (default 1.5, plus absolute floor 1e-6). */
  readonly trajectoryFactor?: number;
  /** Max allowed increase in maxIterations over baseline (default 5). */
  readonly maxIterationIncrease?: number;
}

export interface ClosedLoopGateFailure {
  readonly caseId: string;
  readonly kind: 'threshold_breach' | 'baseline_regression' | 'missing_baseline_case';
  readonly metric: string;
  readonly actual: number | null;
  readonly limit: number | null;
  readonly message: string;
}

export interface ClosedLoopRegressionGateBody {
  readonly schema: typeof CLOSED_LOOP_REGRESSION_GATE_SCHEMA;
  readonly passed: boolean;
  readonly thresholdFailureCount: number;
  readonly regressionFailureCount: number;
  readonly limitationCount: number;
  readonly failures: readonly ClosedLoopGateFailure[];
  readonly limitations: readonly { readonly caseId: string; readonly limitation: ClosedLoopPoseLimitation }[];
  readonly reportDigest: string;
  readonly baselineDigest: string | null;
}

export interface ClosedLoopRegressionGateResult extends ClosedLoopRegressionGateBody {
  readonly digest: string;
}

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function cleanZero(v: number): number {
  return Object.is(v, -0) || v === 0 ? 0 : v;
}

function formatMetric(v: number): string {
  return Number.isFinite(v) ? v.toExponential(3) : String(v);
}

function assertSafeIdentifier(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new ClosedLoopCorpusError(
      CLOSED_LOOP_CORPUS_ERROR_CODES.INVALID_INPUT,
      `${field} must be a non-empty string.`,
      { field, value },
    );
  }
  if (FORBIDDEN_KEYS.has(value)) {
    throw new ClosedLoopCorpusError(
      CLOSED_LOOP_CORPUS_ERROR_CODES.FORBIDDEN_KEY,
      `${field} value "${value}" is forbidden.`,
      { field, key: value },
    );
  }
  return value;
}

function assertNoForbiddenKeysDeep(
  value: unknown,
  path: string,
  seen: WeakSet<object> = new WeakSet<object>(),
): void {
  if (typeof value !== 'object' || value === null) return;
  if (seen.has(value)) return;
  seen.add(value);
  for (const key of Object.getOwnPropertyNames(value)) {
    if (FORBIDDEN_KEYS.has(key)) {
      throw new ClosedLoopCorpusError(
        CLOSED_LOOP_CORPUS_ERROR_CODES.FORBIDDEN_KEY,
        `${path}.${key} is forbidden.`,
        { path, key },
      );
    }
    const child = (value as Record<string, unknown>)[key];
    if (typeof child === 'object' && child !== null) {
      assertNoForbiddenKeysDeep(child, `${path}.${key}`, seen);
    }
  }
}

function isFiniteVec3(v: unknown): v is Vec3 {
  return (
    Array.isArray(v) &&
    v.length === 3 &&
    typeof v[0] === 'number' &&
    typeof v[1] === 'number' &&
    typeof v[2] === 'number' &&
    Number.isFinite(v[0]) &&
    Number.isFinite(v[1]) &&
    Number.isFinite(v[2])
  );
}

function isFiniteMat3(m: unknown): m is Mat3 {
  if (!Array.isArray(m) || m.length !== 9) return false;
  for (let i = 0; i < 9; i++) {
    if (typeof m[i] !== 'number' || !Number.isFinite(m[i])) return false;
  }
  return true;
}

function applyMat3(M: Mat3, v: Vec3): Vec3 {
  return [
    M[0] * v[0] + M[1] * v[1] + M[2] * v[2],
    M[3] * v[0] + M[4] * v[1] + M[5] * v[2],
    M[6] * v[0] + M[7] * v[1] + M[8] * v[2],
  ];
}

function zFrame(x: number, y: number, z = 0): MechanismConnectorFrame {
  return { origin: [x, y, z], xAxis: [1, 0, 0], zAxis: [0, 0, 1] };
}

function linspace(start: number, end: number, steps: number): number[] {
  const out: number[] = [];
  for (let i = 0; i <= steps; i++) {
    out.push(cleanZero(start + ((end - start) * i) / steps));
  }
  return out;
}

function assertValidThresholds(
  caseId: string,
  thresholds: ClosedLoopCaseThresholds,
): ClosedLoopCaseThresholds {
  if (!thresholds || typeof thresholds !== 'object' || Array.isArray(thresholds)) {
    throw new ClosedLoopCorpusError(
      CLOSED_LOOP_CORPUS_ERROR_CODES.INVALID_INPUT,
      `Case "${caseId}": thresholds must be a plain object.`,
      { caseId },
    );
  }
  assertNoForbiddenKeysDeep(thresholds, `thresholds["${caseId}"]`);
  const checkNonNegFinite = (val: unknown, field: string): number => {
    if (typeof val !== 'number' || !Number.isFinite(val)) {
      throw new ClosedLoopCorpusError(
        CLOSED_LOOP_CORPUS_ERROR_CODES.NON_FINITE_THRESHOLD,
        `Case "${caseId}": threshold "${field}" must be a finite number (got ${String(val)}).`,
        { caseId, field, value: val },
      );
    }
    if (val < 0) {
      throw new ClosedLoopCorpusError(
        CLOSED_LOOP_CORPUS_ERROR_CODES.NEGATIVE_THRESHOLD,
        `Case "${caseId}": threshold "${field}" must be >= 0 (got ${val}).`,
        { caseId, field, value: val },
      );
    }
    return cleanZero(val);
  };

  const maxClosureResidualMm = checkNonNegFinite(thresholds.maxClosureResidualMm, 'maxClosureResidualMm');
  const maxRmsResidualMm = checkNonNegFinite(thresholds.maxRmsResidualMm, 'maxRmsResidualMm');
  const maxTrajectoryErrorMm =
    thresholds.maxTrajectoryErrorMm === null
      ? null
      : checkNonNegFinite(thresholds.maxTrajectoryErrorMm, 'maxTrajectoryErrorMm');
  const maxIterationsPerStep = checkNonNegFinite(thresholds.maxIterationsPerStep, 'maxIterationsPerStep');
  if (!Number.isInteger(maxIterationsPerStep) || maxIterationsPerStep < 1) {
    throw new ClosedLoopCorpusError(
      CLOSED_LOOP_CORPUS_ERROR_CODES.INVALID_INPUT,
      `Case "${caseId}": threshold "maxIterationsPerStep" must be a positive integer (got ${maxIterationsPerStep}).`,
      { caseId, field: 'maxIterationsPerStep', value: maxIterationsPerStep },
    );
  }
  const minConvergenceRate = checkNonNegFinite(thresholds.minConvergenceRate, 'minConvergenceRate');
  if (minConvergenceRate > 1) {
    throw new ClosedLoopCorpusError(
      CLOSED_LOOP_CORPUS_ERROR_CODES.INVALID_INPUT,
      `Case "${caseId}": threshold "minConvergenceRate" must be in [0, 1] (got ${minConvergenceRate}).`,
      { caseId, field: 'minConvergenceRate', value: minConvergenceRate },
    );
  }

  return {
    maxClosureResidualMm,
    maxRmsResidualMm,
    maxTrajectoryErrorMm,
    maxIterationsPerStep,
    minConvergenceRate,
  };
}

/** Exact 2D circle-circle intersection helper (open/upper branch when sign = +1). */
function intersectCircles2D(
  c1: readonly [number, number],
  r1: number,
  c2: readonly [number, number],
  r2: number,
  sign: 1 | -1 = 1,
): readonly [number, number] | null {
  const dx = c2[0] - c1[0];
  const dy = c2[1] - c1[1];
  const d = Math.hypot(dx, dy);
  if (d < 1e-12 || d > r1 + r2 + 1e-9 || d < Math.abs(r1 - r2) - 1e-9) return null;
  const a = (r1 * r1 - r2 * r2 + d * d) / (2 * d);
  const h = Math.sqrt(Math.max(0, r1 * r1 - a * a));
  const ux = dx / d;
  const uy = dy / d;
  return [c1[0] + a * ux - sign * h * uy, c1[1] + a * uy + sign * h * ux];
}

// ---------------------------------------------------------------------------
// 6-Case Canonical Closed-Loop Accuracy Corpus Builders
// ---------------------------------------------------------------------------

/** Case 1: Planar Grashof crank-rocker four-bar cross-checked against `@barocss/cad-cae` analytic kinematics. */
function buildFourBarCase(): ClosedLoopCorpusCaseSpec {
  const L1 = 100;
  const L2 = 30;
  const L3 = 90;
  const L4 = 70;
  const angles = linspace(45, 405, 24);
  const couplerLocal: Vec3 = [45, 15, 0];
  const rp = Math.hypot(couplerLocal[0], couplerLocal[1]);
  const deltaP = (Math.atan2(couplerLocal[1], couplerLocal[0]) * 180) / Math.PI;

  const analytic = solveFourBarKinematics({
    groundL1MM: L1,
    crankL2MM: L2,
    couplerL3MM: L3,
    rockerL4MM: L4,
    crankAnglesDeg: angles,
    circuit: 'open',
    couplerPoint: { radiusMM: rp, angleDeg: deltaP },
  });
  const initPose = analytic.poses[0]!;

  const bodies: MechanismBody[] = [
    { id: 'ground', grounded: true, position: [0, 0, 0], rotation: [0, 0, 0] },
    { id: 'crank', position: [0, 0, 0], rotation: [0, 0, initPose.theta2Deg] },
    { id: 'coupler', position: [initPose.jointA[0], initPose.jointA[1], 0], rotation: [0, 0, initPose.theta3Deg] },
    { id: 'rocker', position: [L1, 0, 0], rotation: [0, 0, initPose.theta4Deg] },
  ];

  const joints: MechanismJoint[] = [
    { id: 'J1_crank', kind: 'revolute', bodyA: 'ground', bodyB: 'crank', frameA: zFrame(0, 0), frameB: zFrame(0, 0), angleDeg: angles[0] },
    { id: 'J2_pin', kind: 'revolute', bodyA: 'crank', bodyB: 'coupler', frameA: zFrame(L2, 0), frameB: zFrame(0, 0) },
    { id: 'J3_pin', kind: 'revolute', bodyA: 'coupler', bodyB: 'rocker', frameA: zFrame(L3, 0), frameB: zFrame(L4, 0) },
    { id: 'J4_rocker', kind: 'revolute', bodyA: 'ground', bodyB: 'rocker', frameA: zFrame(L1, 0), frameB: zFrame(0, 0) },
  ];

  return {
    id: 'four-bar-grashof',
    name: 'Planar Grashof Crank-Rocker Four-Bar',
    category: 'planar_four_bar',
    description: 'Full 360-deg revolution of a Grashof crank-rocker (L1=100, L2=30, L3=90, L4=70 mm) cross-checked against @barocss/cad-cae analytic vector-loop kinematics.',
    bodies,
    joints,
    drivers: [{ jointId: 'J1_crank', parameter: 'angleDeg', values: angles }],
    tracePoints: [
      { id: 'joint_B', bodyId: 'coupler', localPoint: [L3, 0, 0] },
      { id: 'coupler_P', bodyId: 'coupler', localPoint: couplerLocal },
    ],
    solveOptions: { maxIterations: 80, tolerance: 1e-6 },
    defaultThresholds: {
      maxClosureResidualMm: 1e-5,
      maxRmsResidualMm: 5e-6,
      maxTrajectoryErrorMm: 1e-5,
      maxIterationsPerStep: 15,
      minConvergenceRate: 1.0,
    },
    analyticReference: stepIndex => {
      const p = analytic.poses[stepIndex];
      if (!p || !p.assembled) return null;
      return {
        joint_B: [p.jointB[0], p.jointB[1], 0],
        coupler_P: [p.couplerPointP[0], p.couplerPointP[1], 0],
      };
    },
  };
}

/** Case 2: Planar offset crank-slider cross-checked against `@barocss/cad-cae` analytic slider-crank kinematics. */
function buildCrankSliderCase(): ClosedLoopCorpusCaseSpec {
  const r = 25;
  const L = 85;
  const offset = 10;
  const angles = linspace(0, 360, 24);

  const analytic = solveSliderCrankKinematics({
    crankRadiusMM: r,
    conRodLengthMM: L,
    offsetMM: offset,
    crankAnglesDeg: angles,
  });
  const initPose = analytic.poses[0]!;

  const xSlideGround: MechanismConnectorFrame = {
    origin: [0, offset, 0],
    xAxis: [0, 1, 0],
    zAxis: [1, 0, 0],
  };
  const xSlidePiston: MechanismConnectorFrame = {
    origin: [0, 0, 0],
    xAxis: [0, 1, 0],
    zAxis: [1, 0, 0],
  };

  const bodies: MechanismBody[] = [
    { id: 'ground', grounded: true, position: [0, 0, 0], rotation: [0, 0, 0] },
    { id: 'crank', position: [0, 0, 0], rotation: [0, 0, angles[0]!] },
    { id: 'rod', position: [r, 0, 0], rotation: [0, 0, -initPose.conRodAngleDeg] },
    { id: 'piston', position: [initPose.sliderPositionMM, offset, 0], rotation: [0, 0, 0] },
  ];

  const joints: MechanismJoint[] = [
    { id: 'crank_rev', kind: 'revolute', bodyA: 'ground', bodyB: 'crank', frameA: zFrame(0, 0), frameB: zFrame(0, 0), angleDeg: angles[0] },
    { id: 'crank_pin', kind: 'revolute', bodyA: 'crank', bodyB: 'rod', frameA: zFrame(r, 0), frameB: zFrame(0, 0) },
    { id: 'wrist_pin', kind: 'revolute', bodyA: 'rod', bodyB: 'piston', frameA: zFrame(L, 0), frameB: zFrame(0, 0) },
    { id: 'piston_slide', kind: 'slider', bodyA: 'ground', bodyB: 'piston', frameA: xSlideGround, frameB: xSlidePiston },
  ];

  return {
    id: 'crank-slider-offset',
    name: 'Planar Offset Crank-Slider',
    category: 'crank_slider',
    description: 'Full 360-deg revolution of an offset slider-crank (r=25, L=85, offset=10 mm) cross-checked against @barocss/cad-cae analytic slider kinematics.',
    bodies,
    joints,
    drivers: [{ jointId: 'crank_rev', parameter: 'angleDeg', values: angles }],
    tracePoints: [
      { id: 'wrist_pin', bodyId: 'piston', localPoint: [0, 0, 0] },
    ],
    solveOptions: { maxIterations: 80, tolerance: 1e-6 },
    defaultThresholds: {
      maxClosureResidualMm: 1e-5,
      maxRmsResidualMm: 5e-6,
      maxTrajectoryErrorMm: 1e-5,
      maxIterationsPerStep: 15,
      minConvergenceRate: 1.0,
    },
    analyticReference: stepIndex => {
      const p = analytic.poses[stepIndex];
      if (!p) return null;
      return {
        wrist_pin: [p.sliderPositionMM, offset, 0],
      };
    },
  };
}

/** Case 3: Planar Watt-I 6-bar double-loop linkage cross-checked against chained closed-form analytic intersections. */
function buildWattSixBarCase(): ClosedLoopCorpusCaseSpec {
  const L1 = 100;
  const L2 = 30;
  const L3 = 90;
  const L4 = 70;
  const ternaryLocal: readonly [number, number] = [45, 25];
  const O6: readonly [number, number] = [135, 25];
  const L5 = 85;
  const L6 = 75;
  const angles = linspace(30, 180, 15);

  const loop1 = solveFourBarKinematics({
    groundL1MM: L1,
    crankL2MM: L2,
    couplerL3MM: L3,
    rockerL4MM: L4,
    crankAnglesDeg: angles,
    circuit: 'open',
  });

  const analyticPoints: Array<{
    readonly C: readonly [number, number];
    readonly D: readonly [number, number];
    readonly theta5Deg: number;
    readonly theta6Deg: number;
  }> = [];

  for (const p1 of loop1.poses) {
    const th3 = (p1.theta3Deg * Math.PI) / 180;
    const cx = p1.jointA[0] + ternaryLocal[0] * Math.cos(th3) - ternaryLocal[1] * Math.sin(th3);
    const cy = p1.jointA[1] + ternaryLocal[0] * Math.sin(th3) + ternaryLocal[1] * Math.cos(th3);
    const D = intersectCircles2D([cx, cy], L5, O6, L6, 1)!;
    const theta5Deg = (Math.atan2(D[1] - cy, D[0] - cx) * 180) / Math.PI;
    const theta6Deg = (Math.atan2(D[1] - O6[1], D[0] - O6[0]) * 180) / Math.PI;
    analyticPoints.push({ C: [cx, cy], D, theta5Deg, theta6Deg });
  }

  const p0 = loop1.poses[0]!;
  const a0 = analyticPoints[0]!;
  const bodies: MechanismBody[] = [
    { id: 'ground', grounded: true, position: [0, 0, 0], rotation: [0, 0, 0] },
    { id: 'crank', position: [0, 0, 0], rotation: [0, 0, p0.theta2Deg] },
    { id: 'coupler1', position: [p0.jointA[0], p0.jointA[1], 0], rotation: [0, 0, p0.theta3Deg] },
    { id: 'rocker1', position: [L1, 0, 0], rotation: [0, 0, p0.theta4Deg] },
    { id: 'coupler2', position: [a0.C[0], a0.C[1], 0], rotation: [0, 0, a0.theta5Deg] },
    { id: 'rocker2', position: [O6[0], O6[1], 0], rotation: [0, 0, a0.theta6Deg] },
  ];

  const joints: MechanismJoint[] = [
    { id: 'J1_crank', kind: 'revolute', bodyA: 'ground', bodyB: 'crank', frameA: zFrame(0, 0), frameB: zFrame(0, 0), angleDeg: angles[0] },
    { id: 'J2_A', kind: 'revolute', bodyA: 'crank', bodyB: 'coupler1', frameA: zFrame(L2, 0), frameB: zFrame(0, 0) },
    { id: 'J3_B', kind: 'revolute', bodyA: 'coupler1', bodyB: 'rocker1', frameA: zFrame(L3, 0), frameB: zFrame(L4, 0) },
    { id: 'J4_O4', kind: 'revolute', bodyA: 'ground', bodyB: 'rocker1', frameA: zFrame(L1, 0), frameB: zFrame(0, 0) },
    { id: 'J5_C', kind: 'revolute', bodyA: 'coupler1', bodyB: 'coupler2', frameA: zFrame(ternaryLocal[0], ternaryLocal[1]), frameB: zFrame(0, 0) },
    { id: 'J6_D', kind: 'revolute', bodyA: 'coupler2', bodyB: 'rocker2', frameA: zFrame(L5, 0), frameB: zFrame(L6, 0) },
    { id: 'J7_O6', kind: 'revolute', bodyA: 'ground', bodyB: 'rocker2', frameA: zFrame(O6[0], O6[1]), frameB: zFrame(0, 0) },
  ];

  return {
    id: 'watt-six-bar',
    name: 'Planar Watt-I 6-Bar Double-Loop Linkage',
    category: 'six_bar',
    description: '2-loop Watt-I 6-bar linkage (5 free links, 7 revolute joints) cross-checked against chained closed-form circle-circle kinematics.',
    bodies,
    joints,
    drivers: [{ jointId: 'J1_crank', parameter: 'angleDeg', values: angles }],
    tracePoints: [
      { id: 'pin_C', bodyId: 'coupler1', localPoint: [ternaryLocal[0], ternaryLocal[1], 0] },
      { id: 'output_D', bodyId: 'rocker2', localPoint: [L6, 0, 0] },
    ],
    solveOptions: { maxIterations: 100, tolerance: 1e-6 },
    defaultThresholds: {
      maxClosureResidualMm: 1e-5,
      maxRmsResidualMm: 5e-6,
      maxTrajectoryErrorMm: 1e-5,
      maxIterationsPerStep: 20,
      minConvergenceRate: 1.0,
    },
    analyticReference: stepIndex => {
      const a = analyticPoints[stepIndex];
      if (!a) return null;
      return {
        pin_C: [a.C[0], a.C[1], 0],
        output_D: [a.D[0], a.D[1], 0],
      };
    },
  };
}

/**
 * Exact closed-form rocker angle phi (radians) for orthogonal-axis spatial RSSR:
 * Crank rotates about Z at (0,0,0) with arm r1 -> A = [r1 cos(th), r1 sin(th), 0].
 * Rocker rotates about X at (x0, y0, z0) with arm r4 in YZ plane -> B = [x0, y0 + r4 cos(phi), z0 + r4 sin(phi)].
 * Closure ||B - A||^2 = L^2  <=>  P cos(phi) + Q sin(phi) = R.
 */
function solveSpatialRssrAnalytic(
  thetaDeg: number,
  r1: number,
  r4: number,
  L: number,
  rockerPivot: Vec3,
  branch: 1 | -1 = 1,
): { readonly A: Vec3; readonly B: Vec3; readonly phiDeg: number } | null {
  const th = (thetaDeg * Math.PI) / 180;
  const A: Vec3 = [r1 * Math.cos(th), r1 * Math.sin(th), 0];
  const dx = rockerPivot[0] - A[0];
  const dy = rockerPivot[1] - A[1];
  const dz = rockerPivot[2] - A[2];

  const P = 2 * r4 * dy;
  const Q = 2 * r4 * dz;
  const R = L * L - (dx * dx + dy * dy + dz * dz + r4 * r4);
  const mag = Math.hypot(P, Q);
  if (mag < 1e-12 || Math.abs(R) > mag + 1e-9) return null;
  const cosDiff = Math.max(-1, Math.min(1, R / mag));
  const alpha = Math.atan2(Q, P);
  const phi = alpha + branch * Math.acos(cosDiff);
  const B: Vec3 = [
    rockerPivot[0],
    rockerPivot[1] + r4 * Math.cos(phi),
    rockerPivot[2] + r4 * Math.sin(phi),
  ];
  return { A, B, phiDeg: (phi * 180) / Math.PI };
}

/** Case 4: 3D spatial RSSR four-bar loop with orthogonal skew revolute axes (Z and X). */
function buildSpatialRssrCase(): ClosedLoopCorpusCaseSpec {
  const r1 = 20;
  const r4 = 35;
  const L = 75;
  const rockerPivot: Vec3 = [35, 65, 35];
  const angles = linspace(0, 360, 24);

  const analyticPoses = angles.map(deg => solveSpatialRssrAnalytic(deg, r1, r4, L, rockerPivot, 1)!);
  const init = analyticPoses[0]!;
  // Coupler local axis is +X from [0,0,0] (ball A) to [L,0,0] (ball B); build exact initial orientation along B - A
  const ab = sub(init.B, init.A);
  const yawDeg = (Math.atan2(ab[1], ab[0]) * 180) / Math.PI;
  const pitchDeg = (-Math.atan2(ab[2], Math.hypot(ab[0], ab[1])) * 180) / Math.PI;

  // Ground rocker revolute axis along +X: zAxis=[1,0,0], xAxis=[0,1,0] (so yAxis = z x x = [0,0,1])
  // Thus rocker angle phi rotates rocker local xAxis from +Y toward +Z: B = rockerPivot + r4*(cos(phi)*Y + sin(phi)*Z).
  const rockerGroundFrame: MechanismConnectorFrame = {
    origin: rockerPivot,
    xAxis: [0, 1, 0],
    zAxis: [1, 0, 0],
  };
  const rockerLocalFrame: MechanismConnectorFrame = {
    origin: [0, 0, 0],
    xAxis: [0, 1, 0],
    zAxis: [1, 0, 0],
  };

  const bodies: MechanismBody[] = [
    { id: 'ground', grounded: true, position: [0, 0, 0], rotation: [0, 0, 0] },
    { id: 'crank', position: [0, 0, 0], rotation: [0, 0, angles[0]!] },
    { id: 'coupler', position: [...init.A], rotation: [0, pitchDeg, yawDeg] },
    // Initial rocker pose rotated around X by init.phiDeg (matches rockerGroundFrame convention)
    { id: 'rocker', position: [...rockerPivot], rotation: [init.phiDeg, 0, 0] },
  ];

  const joints: MechanismJoint[] = [
    { id: 'J1_crank_R', kind: 'revolute', bodyA: 'ground', bodyB: 'crank', frameA: zFrame(0, 0, 0), frameB: zFrame(0, 0, 0), angleDeg: angles[0] },
    { id: 'J2_ball_A', kind: 'ball', bodyA: 'crank', bodyB: 'coupler', frameA: zFrame(r1, 0, 0), frameB: zFrame(0, 0, 0) },
    { id: 'J3_ball_B', kind: 'ball', bodyA: 'coupler', bodyB: 'rocker', frameA: zFrame(L, 0, 0), frameB: zFrame(0, r4, 0) },
    { id: 'J4_rocker_R', kind: 'revolute', bodyA: 'ground', bodyB: 'rocker', frameA: rockerGroundFrame, frameB: rockerLocalFrame },
  ];

  return {
    id: 'spatial-rssr',
    name: '3D Spatial RSSR Skew-Axis Linkage',
    category: 'spatial_rssr',
    description: 'Full 360-deg 3D spatial RSSR mechanism (orthogonal Z/X ground axes, two spherical joints, L=75 mm coupler) cross-checked against closed-form sphere-circle kinematics.',
    bodies,
    joints,
    drivers: [{ jointId: 'J1_crank_R', parameter: 'angleDeg', values: angles }],
    tracePoints: [
      { id: 'ball_A', bodyId: 'crank', localPoint: [r1, 0, 0] },
      { id: 'ball_B', bodyId: 'rocker', localPoint: [0, r4, 0] },
    ],
    solveOptions: { maxIterations: 100, tolerance: 1e-6 },
    defaultThresholds: {
      maxClosureResidualMm: 1e-5,
      maxRmsResidualMm: 5e-6,
      maxTrajectoryErrorMm: 1e-5,
      maxIterationsPerStep: 20,
      minConvergenceRate: 1.0,
    },
    analyticReference: stepIndex => {
      const a = analyticPoses[stepIndex];
      if (!a) return null;
      return {
        ball_A: a.A,
        ball_B: a.B,
      };
    },
  };
}

/** Case 5: Symmetric dual-loop parallel-jaw gripper keeping both jaws strictly vertical across the stroke. */
function buildParallelGripperCase(): ClosedLoopCorpusCaseSpec {
  const halfBase = 20;
  const jawLinkSpacing = 20;
  const armLen = 40;
  const fingerTipY = 35;
  const leftAngles = linspace(105, 155, 10);
  const rightAngles = leftAngles.map(th => 180 - th);

  const th0Rad = (leftAngles[0]! * Math.PI) / 180;
  const lx0 = -halfBase + armLen * Math.cos(th0Rad);
  const ly0 = armLen * Math.sin(th0Rad);
  const rx0 = halfBase - armLen * Math.cos(th0Rad);
  const ry0 = ly0;

  const bodies: MechanismBody[] = [
    { id: 'ground', grounded: true, position: [0, 0, 0], rotation: [0, 0, 0] },
    { id: 'left_lower', position: [-halfBase, 0, 0], rotation: [0, 0, leftAngles[0]!] },
    { id: 'left_upper', position: [-halfBase, jawLinkSpacing, 0], rotation: [0, 0, leftAngles[0]!] },
    { id: 'left_jaw', position: [lx0, ly0, 0], rotation: [0, 0, 0] },
    { id: 'right_lower', position: [halfBase, 0, 0], rotation: [0, 0, rightAngles[0]!] },
    { id: 'right_upper', position: [halfBase, jawLinkSpacing, 0], rotation: [0, 0, rightAngles[0]!] },
    { id: 'right_jaw', position: [rx0, ry0, 0], rotation: [0, 0, 0] },
  ];

  const joints: MechanismJoint[] = [
    // Left parallelogram 4-bar
    { id: 'L_drive', kind: 'revolute', bodyA: 'ground', bodyB: 'left_lower', frameA: zFrame(-halfBase, 0), frameB: zFrame(0, 0), angleDeg: leftAngles[0] },
    { id: 'L_upper_base', kind: 'revolute', bodyA: 'ground', bodyB: 'left_upper', frameA: zFrame(-halfBase, jawLinkSpacing), frameB: zFrame(0, 0) },
    { id: 'L_lower_jaw', kind: 'revolute', bodyA: 'left_lower', bodyB: 'left_jaw', frameA: zFrame(armLen, 0), frameB: zFrame(0, 0) },
    { id: 'L_upper_jaw', kind: 'revolute', bodyA: 'left_upper', bodyB: 'left_jaw', frameA: zFrame(armLen, 0), frameB: zFrame(0, jawLinkSpacing) },
    // Right parallelogram 4-bar
    { id: 'R_drive', kind: 'revolute', bodyA: 'ground', bodyB: 'right_lower', frameA: zFrame(halfBase, 0), frameB: zFrame(0, 0), angleDeg: rightAngles[0] },
    { id: 'R_upper_base', kind: 'revolute', bodyA: 'ground', bodyB: 'right_upper', frameA: zFrame(halfBase, jawLinkSpacing), frameB: zFrame(0, 0) },
    { id: 'R_lower_jaw', kind: 'revolute', bodyA: 'right_lower', bodyB: 'right_jaw', frameA: zFrame(armLen, 0), frameB: zFrame(0, 0) },
    { id: 'R_upper_jaw', kind: 'revolute', bodyA: 'right_upper', bodyB: 'right_jaw', frameA: zFrame(armLen, 0), frameB: zFrame(0, jawLinkSpacing) },
  ];

  return {
    id: 'parallel-gripper',
    name: 'Symmetric Dual-Loop Parallel-Jaw Gripper',
    category: 'parallel_gripper',
    description: 'Coupled twin-parallelogram parallel gripper (6 free bodies, 8 revolute joints, 2 closed loops) verifying fingertip trajectory and strict jaw parallelism.',
    bodies,
    joints,
    drivers: [
      { jointId: 'L_drive', parameter: 'angleDeg', values: leftAngles },
      { jointId: 'R_drive', parameter: 'angleDeg', values: rightAngles },
    ],
    tracePoints: [
      { id: 'left_tip', bodyId: 'left_jaw', localPoint: [0, fingerTipY, 0] },
      { id: 'right_tip', bodyId: 'right_jaw', localPoint: [0, fingerTipY, 0] },
      // Secondary point on left jaw verifies jaw orientation remains strictly upright (zero tilt)
      { id: 'left_jaw_top', bodyId: 'left_jaw', localPoint: [0, jawLinkSpacing, 0] },
    ],
    solveOptions: { maxIterations: 80, tolerance: 1e-6 },
    defaultThresholds: {
      maxClosureResidualMm: 1e-5,
      maxRmsResidualMm: 5e-6,
      maxTrajectoryErrorMm: 1e-5,
      maxIterationsPerStep: 15,
      minConvergenceRate: 1.0,
    },
    analyticReference: (_stepIndex, driverValues) => {
      const thRad = (driverValues.L_drive * Math.PI) / 180;
      const lx = -halfBase + armLen * Math.cos(thRad);
      const ly = armLen * Math.sin(thRad);
      const rx = halfBase - armLen * Math.cos(thRad);
      return {
        left_tip: [lx, ly + fingerTipY, 0],
        right_tip: [rx, ly + fingerTipY, 0],
        left_jaw_top: [lx, ly + jawLinkSpacing, 0],
      };
    },
  };
}

/**
 * Case 6: Near-singular flat-folding scissor lift driven horizontally by its base carriage
 * from well-conditioned open pose (`x = 60 mm`, elevation `53.1 deg`) all the way into
 * flat dead-center (`x = 100.0 mm`, elevation `0 deg`, infinite vertical sensitivity dy/dx -> -inf).
 */
function buildNearSingularScissorCase(): ClosedLoopCorpusCaseSpec {
  const L = 100;
  // Progressive schedule approaching exact dead-center x = L = 100 mm
  const sliderPositions = [60, 70, 80, 90, 95, 98, 99.5, 99.9, 99.99, 100.0];

  const x0 = sliderPositions[0]!;
  const y0 = Math.sqrt(L * L - x0 * x0);
  const th0Deg = (Math.atan2(y0, x0) * 180) / Math.PI;

  const xSlideFrame: MechanismConnectorFrame = {
    origin: [0, 0, 0],
    xAxis: [0, 1, 0],
    zAxis: [1, 0, 0],
  };
  const yGuideFrame: MechanismConnectorFrame = {
    origin: [0, 0, 0],
    xAxis: [-1, 0, 0],
    zAxis: [0, 1, 0],
  };

  const bodies: MechanismBody[] = [
    { id: 'ground', grounded: true, position: [0, 0, 0], rotation: [0, 0, 0] },
    { id: 'arm_a', position: [0, 0, 0], rotation: [0, 0, th0Deg] },
    // arm_b goes from base_slider (x0, 0) up-left to platform (0, y0) at angle 180 - th0Deg
    { id: 'arm_b', position: [x0, 0, 0], rotation: [0, 0, 180 - th0Deg] },
    { id: 'base_slider', position: [x0, 0, 0], rotation: [0, 0, 0] },
    { id: 'platform', position: [0, y0, 0], rotation: [0, 0, 0] },
    { id: 'top_slider', position: [x0, y0, 0], rotation: [0, 0, 0] },
  ];

  const joints: MechanismJoint[] = [
    { id: 'J_base_rev', kind: 'revolute', bodyA: 'ground', bodyB: 'arm_a', frameA: zFrame(0, 0), frameB: zFrame(0, 0) },
    { id: 'J_base_slide', kind: 'slider', bodyA: 'ground', bodyB: 'base_slider', frameA: xSlideFrame, frameB: xSlideFrame, positionMm: x0 },
    { id: 'J_arm_b_base', kind: 'revolute', bodyA: 'base_slider', bodyB: 'arm_b', frameA: zFrame(0, 0), frameB: zFrame(0, 0) },
    { id: 'J_scissor_mid', kind: 'revolute', bodyA: 'arm_a', bodyB: 'arm_b', frameA: zFrame(L / 2, 0), frameB: zFrame(L / 2, 0) },
    { id: 'J_platform_guide', kind: 'slider', bodyA: 'ground', bodyB: 'platform', frameA: yGuideFrame, frameB: yGuideFrame },
    { id: 'J_arm_b_top', kind: 'revolute', bodyA: 'arm_b', bodyB: 'platform', frameA: zFrame(L, 0), frameB: zFrame(0, 0) },
    { id: 'J_top_slide', kind: 'slider', bodyA: 'platform', bodyB: 'top_slider', frameA: xSlideFrame, frameB: xSlideFrame },
    { id: 'J_arm_a_top', kind: 'revolute', bodyA: 'arm_a', bodyB: 'top_slider', frameA: zFrame(L, 0), frameB: zFrame(0, 0) },
  ];

  return {
    id: 'near-singular-scissor',
    name: 'Near-Singular Flat-Folding Scissor Lift',
    category: 'near_singular_scissor',
    description: 'Symmetric scissor lift (L=100 mm) driven horizontally from x=60 mm into exact flat dead-center x=100.0 mm (theta -> 0 deg), exposing conditioning collapse and near-singular accuracy limits transparently.',
    bodies,
    joints,
    drivers: [{ jointId: 'J_base_slide', parameter: 'positionMm', values: sliderPositions }],
    tracePoints: [
      { id: 'platform_origin', bodyId: 'platform', localPoint: [0, 0, 0] },
      { id: 'scissor_mid', bodyId: 'arm_a', localPoint: [L / 2, 0, 0] },
    ],
    solveOptions: { maxIterations: 120, tolerance: 1e-6 },
    // Hard regression bounds (calibrated to catch degradation even inside the dead-center regime)
    defaultThresholds: {
      maxClosureResidualMm: 1e-4,
      maxRmsResidualMm: 5e-5,
      maxTrajectoryErrorMm: 0.05,
      maxIterationsPerStep: 40,
      minConvergenceRate: 1.0,
    },
    // Strict normal-regime target: any step exceeding these or hitting nearSingularity is explicitly recorded in `limitations`
    strictAccuracyTarget: {
      closureResidualMm: 1e-5,
      trajectoryErrorMm: 1e-3,
    },
    analyticReference: (_stepIndex, driverValues) => {
      const x = driverValues.J_base_slide;
      const y = Math.sqrt(Math.max(0, L * L - x * x));
      return {
        platform_origin: [0, y, 0],
        scissor_mid: [x / 2, y / 2, 0],
      };
    },
  };
}

/** Return the 6 canonical closed-loop mechanism accuracy corpus cases in deterministic order. */
export function getBuiltInClosedLoopCorpusCases(): readonly ClosedLoopCorpusCaseSpec[] {
  return [
    buildFourBarCase(),
    buildCrankSliderCase(),
    buildWattSixBarCase(),
    buildSpatialRssrCase(),
    buildParallelGripperCase(),
    buildNearSingularScissorCase(),
  ];
}

function resolveThresholdOverrides(
  overrides: RunClosedLoopCorpusOptions['thresholdOverrides'],
  knownIds: ReadonlySet<string>,
): ReadonlyMap<string, Partial<ClosedLoopCaseThresholds>> {
  const out = new Map<string, Partial<ClosedLoopCaseThresholds>>();
  if (overrides === undefined) return out;
  if (typeof overrides !== 'object' || overrides === null || Array.isArray(overrides)) {
    throw new ClosedLoopCorpusError(
      CLOSED_LOOP_CORPUS_ERROR_CODES.INVALID_INPUT,
      'thresholdOverrides must be a plain record keyed by caseId.',
    );
  }
  for (const key of Object.getOwnPropertyNames(overrides)) {
    if (FORBIDDEN_KEYS.has(key)) {
      throw new ClosedLoopCorpusError(
        CLOSED_LOOP_CORPUS_ERROR_CODES.FORBIDDEN_KEY,
        `thresholdOverrides key "${key}" is forbidden.`,
        { key },
      );
    }
    if (!knownIds.has(key)) {
      throw new ClosedLoopCorpusError(
        CLOSED_LOOP_CORPUS_ERROR_CODES.UNKNOWN_CASE_ID,
        `thresholdOverrides references unknown caseId "${key}".`,
        { caseId: key },
      );
    }
    const val = overrides[key];
    if (val === undefined) continue;
    if (typeof val !== 'object' || val === null || Array.isArray(val)) {
      throw new ClosedLoopCorpusError(
        CLOSED_LOOP_CORPUS_ERROR_CODES.INVALID_INPUT,
        `thresholdOverrides["${key}"] must be a plain object.`,
        { caseId: key },
      );
    }
    assertNoForbiddenKeysDeep(val, `thresholdOverrides["${key}"]`);
    out.set(key, val);
  }
  return out;
}

/** Execute a single closed-loop accuracy corpus case and return its complete quantitative report. */
export function runClosedLoopAccuracyCase(
  spec: ClosedLoopCorpusCaseSpec,
  options?: {
    readonly thresholdOverride?: Partial<ClosedLoopCaseThresholds>;
    readonly solver?: ClosedLoopMechanismSolverFn;
    readonly diagnoser?: ClosedLoopDofDiagnoserFn;
  },
): ClosedLoopCaseReport {
  if (!spec || typeof spec !== 'object') {
    throw new ClosedLoopCorpusError(
      CLOSED_LOOP_CORPUS_ERROR_CODES.INVALID_INPUT,
      'ClosedLoopCorpusCaseSpec must be an object.',
    );
  }
  assertSafeIdentifier(spec.id, 'ClosedLoopCorpusCaseSpec.id');
  if (options !== undefined) {
    assertNoForbiddenKeysDeep(options, 'options');
  }
  if (options?.thresholdOverride !== undefined) {
    if (
      typeof options.thresholdOverride !== 'object' ||
      options.thresholdOverride === null ||
      Array.isArray(options.thresholdOverride)
    ) {
      throw new ClosedLoopCorpusError(
        CLOSED_LOOP_CORPUS_ERROR_CODES.INVALID_INPUT,
        `Case "${spec.id}": thresholdOverride must be a plain object.`,
        { caseId: spec.id },
      );
    }
    assertNoForbiddenKeysDeep(options.thresholdOverride, 'thresholdOverride');
  }
  if (Array.isArray(spec.bodies)) {
    for (let i = 0; i < spec.bodies.length; i++) {
      assertSafeIdentifier(spec.bodies[i]?.id, `bodies[${i}].id`);
    }
  }
  if (Array.isArray(spec.joints)) {
    for (let i = 0; i < spec.joints.length; i++) {
      assertSafeIdentifier(spec.joints[i]?.id, `joints[${i}].id`);
    }
  }
  if (Array.isArray(spec.tracePoints)) {
    for (let i = 0; i < spec.tracePoints.length; i++) {
      assertSafeIdentifier(spec.tracePoints[i]?.id, `tracePoints[${i}].id`);
      assertSafeIdentifier(spec.tracePoints[i]?.bodyId, `tracePoints[${i}].bodyId`);
    }
  }
  if (!Array.isArray(spec.drivers) || spec.drivers.length === 0) {
    throw new ClosedLoopCorpusError(
      CLOSED_LOOP_CORPUS_ERROR_CODES.INVALID_STEP_COUNT,
      `Case "${spec.id}" must declare at least one driver schedule.`,
      { caseId: spec.id },
    );
  }
  const stepCount = spec.drivers[0]!.values.length;
  if (stepCount < 1) {
    throw new ClosedLoopCorpusError(
      CLOSED_LOOP_CORPUS_ERROR_CODES.INVALID_STEP_COUNT,
      `Case "${spec.id}" driver schedule must contain at least 1 pose.`,
      { caseId: spec.id },
    );
  }
  for (const drv of spec.drivers) {
    assertSafeIdentifier(drv.jointId, `drivers.jointId`);
    if (drv.values.length !== stepCount) {
      throw new ClosedLoopCorpusError(
        CLOSED_LOOP_CORPUS_ERROR_CODES.INVALID_STEP_COUNT,
        `Case "${spec.id}" driver "${drv.jointId}" length (${drv.values.length}) does not match first driver length (${stepCount}).`,
        { caseId: spec.id, jointId: drv.jointId },
      );
    }
    for (let i = 0; i < drv.values.length; i++) {
      if (typeof drv.values[i] !== 'number' || !Number.isFinite(drv.values[i])) {
        throw new ClosedLoopCorpusError(
          CLOSED_LOOP_CORPUS_ERROR_CODES.NON_FINITE_THRESHOLD,
          `Case "${spec.id}" driver "${drv.jointId}" value[${i}] must be finite.`,
          { caseId: spec.id, jointId: drv.jointId, index: i },
        );
      }
    }
  }

  const thresholds = assertValidThresholds(spec.id, {
    ...spec.defaultThresholds,
    ...(options?.thresholdOverride ?? {}),
  });

  const solver = options?.solver ?? solveClosedLoopMechanism;
  const diagnoser = options?.diagnoser ?? diagnoseMechanismDof;

  // Defensive clone so caller's spec bodies/joints are never mutated
  let currentBodies: MechanismBody[] = spec.bodies.map(b => ({
    ...b,
    position: [b.position[0], b.position[1], b.position[2]],
    rotation: [b.rotation[0], b.rotation[1], b.rotation[2]],
  }));

  const steps: ClosedLoopStepMetrics[] = [];
  const limitations: ClosedLoopPoseLimitation[] = [];

  let convergedStepCount = 0;
  let maxClosureResidualMm = 0;
  let maxClosureStepIndex = 0;
  let hasNonFiniteClosureResidual = false;
  let maxRmsResidualMm = 0;
  let maxRmsStepIndex = 0;
  let hasNonFiniteRmsResidual = false;
  let maxTrajectoryErrorMm: number | null = null;
  let maxTrajStepIndex: number | null = null;
  let hasNonFiniteTrajectoryError = false;
  let trajErrSqSum = 0;
  let trajErrCount = 0;
  let maxIterations = 0;
  let maxIterStepIndex = 0;
  let hasNonFiniteIterations = false;
  let totalIterations = 0;
  let minConditioningRatio = Infinity;
  let hasNonFiniteConditioning = false;
  let firstNonFiniteStepIndex: number | null = null;
  const firstNonFiniteReasons: string[] = [];
  let nearSingularStepCount = 0;
  let rankDropStepCount = 0;
  let loopCount = 0;
  let freeBodyCount = 0;
  let baselineRank = 0;

  for (let i = 0; i < stepCount; i++) {
    const driverValues: Record<string, number> = {};
    const stepJoints: MechanismJoint[] = spec.joints.map(j => {
      let next = j;
      for (const drv of spec.drivers) {
        if (drv.jointId === j.id) {
          const val = cleanZero(drv.values[i]!);
          driverValues[drv.jointId] = val;
          next = drv.parameter === 'angleDeg' ? { ...next, angleDeg: val } : { ...next, positionMm: val };
        }
      }
      return next;
    });

    const solved = solver(currentBodies, stepJoints, spec.solveOptions);
    const poseMap = new Map(solved.poses.map(p => [p.id, p]));
    const stepNonFiniteReasons: string[] = [];

    const validMaxResidual =
      typeof solved.maxResidual === 'number' && Number.isFinite(solved.maxResidual) && solved.maxResidual >= 0;
    if (!validMaxResidual) {
      stepNonFiniteReasons.push(`maxResidual=${String(solved.maxResidual)}`);
      if (!hasNonFiniteClosureResidual) {
        hasNonFiniteClosureResidual = true;
        maxClosureStepIndex = i;
      }
      maxClosureResidualMm = Number.NaN;
    }

    const validRmsResidual =
      typeof solved.rmsResidual === 'number' && Number.isFinite(solved.rmsResidual) && solved.rmsResidual >= 0;
    if (!validRmsResidual) {
      stepNonFiniteReasons.push(`rmsResidual=${String(solved.rmsResidual)}`);
      if (!hasNonFiniteRmsResidual) {
        hasNonFiniteRmsResidual = true;
        maxRmsStepIndex = i;
      }
      maxRmsResidualMm = Number.NaN;
    }

    const validIterations =
      typeof solved.iterations === 'number' &&
      Number.isFinite(solved.iterations) &&
      Number.isInteger(solved.iterations) &&
      solved.iterations >= 0;
    if (!validIterations) {
      stepNonFiniteReasons.push(`iterations=${String(solved.iterations)}`);
      if (!hasNonFiniteIterations) {
        hasNonFiniteIterations = true;
        maxIterStepIndex = i;
      }
      maxIterations = Number.NaN;
    }

    let maxJointResidualMm = 0;
    for (const jRes of solved.joints) {
      if (typeof jRes.maxResidual !== 'number' || !Number.isFinite(jRes.maxResidual) || jRes.maxResidual < 0) {
        stepNonFiniteReasons.push(`joint[${jRes.id}].maxResidual=${String(jRes.maxResidual)}`);
        maxJointResidualMm = Number.NaN;
      } else if (!Number.isNaN(maxJointResidualMm) && jRes.maxResidual > maxJointResidualMm) {
        maxJointResidualMm = jRes.maxResidual;
      }
    }

    let allPosesFinite = true;
    const solvedBodies: MechanismBody[] = currentBodies.map(b => {
      const p = poseMap.get(b.id);
      if (!p) return b;
      if (!isFiniteVec3(p.position) || !isFiniteVec3(p.rotation) || !isFiniteMat3(p.matrix)) {
        allPosesFinite = false;
        stepNonFiniteReasons.push(`pose[${b.id}] non-finite`);
        return b;
      }
      return {
        ...b,
        position: [p.position[0], p.position[1], p.position[2]],
        rotation: [p.rotation[0], p.rotation[1], p.rotation[2]],
      };
    });

    const diag = diagnoser(solvedBodies, stepJoints, {
      ...(spec.solveOptions.angularScaleMm !== undefined ? { angularScaleMm: spec.solveOptions.angularScaleMm } : {}),
    });
    const validCond =
      typeof diag.conditioningRatio === 'number' &&
      Number.isFinite(diag.conditioningRatio) &&
      diag.conditioningRatio >= 0;
    if (!validCond) {
      stepNonFiniteReasons.push(`conditioningRatio=${String(diag.conditioningRatio)}`);
      hasNonFiniteConditioning = true;
      minConditioningRatio = Number.NaN;
    }
    if (
      typeof diag.jacobianRank !== 'number' ||
      !Number.isFinite(diag.jacobianRank) ||
      !Number.isInteger(diag.jacobianRank) ||
      diag.jacobianRank < 0
    ) {
      stepNonFiniteReasons.push(`jacobianRank=${String(diag.jacobianRank)}`);
    }
    if (typeof diag.actualDof !== 'number' || !Number.isFinite(diag.actualDof) || !Number.isInteger(diag.actualDof)) {
      stepNonFiniteReasons.push(`actualDof=${String(diag.actualDof)}`);
    }

    if (i === 0) {
      loopCount = diag.closedLoops.length;
      freeBodyCount = diag.freeBodyCount;
      baselineRank = diag.jacobianRank;
    }
    const rankDropped = i > 0 && diag.jacobianRank < baselineRank;
    if (rankDropped) {
      rankDropStepCount += 1;
    }

    const tracedPoints: Record<string, Vec3> = {};
    for (const tp of spec.tracePoints) {
      const pose = poseMap.get(tp.bodyId);
      if (!pose) {
        stepNonFiniteReasons.push(`tracePoint[${tp.id}] missing body "${tp.bodyId}"`);
        tracedPoints[tp.id] = [Number.NaN, Number.NaN, Number.NaN];
        continue;
      }
      const w = add(pose.position, applyMat3(pose.matrix, tp.localPoint));
      if (!isFiniteVec3(w)) {
        stepNonFiniteReasons.push(`tracePoint[${tp.id}] non-finite`);
        tracedPoints[tp.id] = [Number.NaN, Number.NaN, Number.NaN];
      } else {
        tracedPoints[tp.id] = [cleanZero(w[0]), cleanZero(w[1]), cleanZero(w[2])];
      }
    }

    const refPts = spec.analyticReference ? spec.analyticReference(i, driverValues) : null;
    let trajectoryErrorMm: number | null = null;
    let perPointErrorsMm: Record<string, number> | null = null;
    if (refPts) {
      perPointErrorsMm = {};
      let stepMaxErr = 0;
      let stepTrajNonFinite = false;
      for (const [ptId, expected] of Object.entries(refPts)) {
        const actual = tracedPoints[ptId];
        if (!actual || !isFiniteVec3(actual) || !isFiniteVec3(expected)) {
          perPointErrorsMm[ptId] = Number.NaN;
          stepTrajNonFinite = true;
          stepNonFiniteReasons.push(`trajectoryError[${ptId}] non-finite`);
          continue;
        }
        const err = cleanZero(len(sub(actual, expected)));
        if (!Number.isFinite(err) || err < 0) {
          perPointErrorsMm[ptId] = Number.NaN;
          stepTrajNonFinite = true;
          stepNonFiniteReasons.push(`trajectoryError[${ptId}]=${String(err)}`);
        } else {
          perPointErrorsMm[ptId] = err;
          if (err > stepMaxErr) stepMaxErr = err;
        }
      }
      if (stepTrajNonFinite) {
        trajectoryErrorMm = Number.NaN;
        if (!hasNonFiniteTrajectoryError) {
          hasNonFiniteTrajectoryError = true;
          maxTrajStepIndex = i;
        }
        maxTrajectoryErrorMm = Number.NaN;
      } else {
        trajectoryErrorMm = stepMaxErr;
        trajErrSqSum += stepMaxErr * stepMaxErr;
        trajErrCount += 1;
        if (!hasNonFiniteTrajectoryError && (maxTrajectoryErrorMm === null || stepMaxErr > maxTrajectoryErrorMm)) {
          maxTrajectoryErrorMm = stepMaxErr;
          maxTrajStepIndex = i;
        }
      }
    }

    const stepHasNonFinite = stepNonFiniteReasons.length > 0;
    if (stepHasNonFinite && firstNonFiniteStepIndex === null) {
      firstNonFiniteStepIndex = i;
      firstNonFiniteReasons.push(...stepNonFiniteReasons);
    }

    const stepConverged = Boolean(solved.converged) && !stepHasNonFinite;
    if (stepConverged) convergedStepCount += 1;
    if (!hasNonFiniteClosureResidual && validMaxResidual && solved.maxResidual > maxClosureResidualMm) {
      maxClosureResidualMm = solved.maxResidual;
      maxClosureStepIndex = i;
    }
    if (!hasNonFiniteRmsResidual && validRmsResidual && solved.rmsResidual > maxRmsResidualMm) {
      maxRmsResidualMm = solved.rmsResidual;
      maxRmsStepIndex = i;
    }
    if (!hasNonFiniteIterations && validIterations && solved.iterations > maxIterations) {
      maxIterations = solved.iterations;
      maxIterStepIndex = i;
    }
    totalIterations = validIterations && !hasNonFiniteIterations ? totalIterations + solved.iterations : Number.NaN;
    if (!hasNonFiniteConditioning && validCond && diag.conditioningRatio < minConditioningRatio) {
      minConditioningRatio = diag.conditioningRatio;
    }
    if (diag.nearSingularity) {
      nearSingularStepCount += 1;
    }

    const stepResidualOut = validMaxResidual ? cleanZero(solved.maxResidual) : Number.NaN;
    const stepRmsOut = validRmsResidual ? cleanZero(solved.rmsResidual) : Number.NaN;
    const stepIterOut = validIterations ? solved.iterations : Number.NaN;
    const stepCondOut = validCond ? cleanZero(diag.conditioningRatio) : Number.NaN;

    // Honest limitation disclosure (NEVER hide non-finite outputs, non-convergence, rank drop, near-singularity, or degraded accuracy)
    const strictTarget = spec.strictAccuracyTarget;
    if (stepHasNonFinite) {
      limitations.push({
        stepIndex: i,
        driverValues,
        kind: 'non_finite_output',
        closureResidualMm: stepResidualOut,
        trajectoryErrorMm,
        iterations: stepIterOut,
        conditioningRatio: stepCondOut,
        jacobianRank: diag.jacobianRank,
        actualDof: diag.actualDof,
        summary: `Step ${i} (${JSON.stringify(driverValues)}) produced non-finite/invalid solver output: ${stepNonFiniteReasons.join(', ')}.`,
      });
    } else if (!stepConverged) {
      limitations.push({
        stepIndex: i,
        driverValues,
        kind: 'non_converged',
        closureResidualMm: stepResidualOut,
        trajectoryErrorMm,
        iterations: stepIterOut,
        conditioningRatio: stepCondOut,
        jacobianRank: diag.jacobianRank,
        actualDof: diag.actualDof,
        summary: `Step ${i} (${JSON.stringify(driverValues)}) did not converge within ${stepIterOut} iterations (residual=${formatMetric(stepResidualOut)} mm, cond=${formatMetric(stepCondOut)}).`,
      });
    } else if (rankDropped) {
      limitations.push({
        stepIndex: i,
        driverValues,
        kind: 'rank_drop_singularity',
        closureResidualMm: stepResidualOut,
        trajectoryErrorMm,
        iterations: stepIterOut,
        conditioningRatio: stepCondOut,
        jacobianRank: diag.jacobianRank,
        actualDof: diag.actualDof,
        summary: `Step ${i} (${JSON.stringify(driverValues)}) hit rank-drop singularity (rank ${baselineRank} -> ${diag.jacobianRank}, dof=${diag.actualDof}, residual=${formatMetric(stepResidualOut)} mm${trajectoryErrorMm !== null ? `, trajErr=${formatMetric(trajectoryErrorMm)} mm` : ''}).`,
      });
    } else if (diag.nearSingularity) {
      limitations.push({
        stepIndex: i,
        driverValues,
        kind: 'near_singular',
        closureResidualMm: stepResidualOut,
        trajectoryErrorMm,
        iterations: stepIterOut,
        conditioningRatio: stepCondOut,
        jacobianRank: diag.jacobianRank,
        actualDof: diag.actualDof,
        summary: `Step ${i} (${JSON.stringify(driverValues)}) entered near-singular regime (cond=${formatMetric(stepCondOut)}, rank=${diag.jacobianRank}, residual=${formatMetric(stepResidualOut)} mm${trajectoryErrorMm !== null ? `, trajErr=${formatMetric(trajectoryErrorMm)} mm` : ''}).`,
      });
    } else if (strictTarget && stepResidualOut > strictTarget.closureResidualMm) {
      limitations.push({
        stepIndex: i,
        driverValues,
        kind: 'residual_exceeded',
        closureResidualMm: stepResidualOut,
        trajectoryErrorMm,
        iterations: stepIterOut,
        conditioningRatio: stepCondOut,
        jacobianRank: diag.jacobianRank,
        actualDof: diag.actualDof,
        summary: `Step ${i} (${JSON.stringify(driverValues)}) exceeded strict closure target ${strictTarget.closureResidualMm} mm (actual=${formatMetric(stepResidualOut)} mm).`,
      });
    } else if (strictTarget && trajectoryErrorMm !== null && trajectoryErrorMm > strictTarget.trajectoryErrorMm) {
      limitations.push({
        stepIndex: i,
        driverValues,
        kind: 'trajectory_exceeded',
        closureResidualMm: stepResidualOut,
        trajectoryErrorMm,
        iterations: stepIterOut,
        conditioningRatio: stepCondOut,
        jacobianRank: diag.jacobianRank,
        actualDof: diag.actualDof,
        summary: `Step ${i} (${JSON.stringify(driverValues)}) exceeded strict trajectory target ${strictTarget.trajectoryErrorMm} mm (actual=${formatMetric(trajectoryErrorMm)} mm).`,
      });
    }

    steps.push({
      stepIndex: i,
      driverValues,
      converged: stepConverged,
      iterations: stepIterOut,
      maxResidualMm: stepResidualOut,
      rmsResidualMm: stepRmsOut,
      maxJointResidualMm: Number.isFinite(maxJointResidualMm) ? cleanZero(maxJointResidualMm) : Number.NaN,
      tracedPoints,
      referencePoints: refPts,
      trajectoryErrorMm,
      perPointErrorsMm,
      conditioningRatio: stepCondOut,
      jacobianRank: diag.jacobianRank,
      actualDof: diag.actualDof,
      nearSingularity: diag.nearSingularity,
      rankDropped,
      limitViolations: solved.limitViolations,
    });

    // Warm-start next step only when converged with finite poses to preserve branch continuity
    if (stepConverged && allPosesFinite) {
      currentBodies = solvedBodies;
    }
  }

  const convergenceRate = stepCount > 0 ? convergedStepCount / stepCount : 0;
  const meanIterations = stepCount > 0 ? totalIterations / stepCount : 0;
  const rmsTrajectoryErrorMm = hasNonFiniteTrajectoryError
    ? Number.NaN
    : trajErrCount > 0
      ? Math.sqrt(trajErrSqSum / trajErrCount)
      : null;
  const finalMinCond = hasNonFiniteConditioning
    ? Number.NaN
    : Number.isFinite(minConditioningRatio)
      ? cleanZero(minConditioningRatio)
      : 0;

  const thresholdBreaches: ClosedLoopThresholdBreach[] = [];
  if (firstNonFiniteStepIndex !== null) {
    thresholdBreaches.push({
      metric: 'nonFiniteOutput',
      actual: Number.NaN,
      limit: 0,
      worstStepIndex: firstNonFiniteStepIndex,
      message: `Case "${spec.id}" produced non-finite/invalid solver output at step ${firstNonFiniteStepIndex}: ${firstNonFiniteReasons.join(', ')}.`,
    });
  }
  if (!Number.isFinite(maxClosureResidualMm) || maxClosureResidualMm > thresholds.maxClosureResidualMm) {
    thresholdBreaches.push({
      metric: 'maxClosureResidualMm',
      actual: maxClosureResidualMm,
      limit: thresholds.maxClosureResidualMm,
      worstStepIndex: maxClosureStepIndex,
      message: `Case "${spec.id}" maxClosureResidualMm (${formatMetric(maxClosureResidualMm)}) exceeded threshold (${thresholds.maxClosureResidualMm.toExponential(3)}) at step ${maxClosureStepIndex}.`,
    });
  }
  if (!Number.isFinite(maxRmsResidualMm) || maxRmsResidualMm > thresholds.maxRmsResidualMm) {
    thresholdBreaches.push({
      metric: 'maxRmsResidualMm',
      actual: maxRmsResidualMm,
      limit: thresholds.maxRmsResidualMm,
      worstStepIndex: maxRmsStepIndex,
      message: `Case "${spec.id}" maxRmsResidualMm (${formatMetric(maxRmsResidualMm)}) exceeded threshold (${thresholds.maxRmsResidualMm.toExponential(3)}) at step ${maxRmsStepIndex}.`,
    });
  }
  if (
    thresholds.maxTrajectoryErrorMm !== null &&
    ((maxTrajectoryErrorMm !== null &&
      (!Number.isFinite(maxTrajectoryErrorMm) || maxTrajectoryErrorMm > thresholds.maxTrajectoryErrorMm)) ||
      (Boolean(spec.analyticReference) && maxTrajectoryErrorMm === null))
  ) {
    thresholdBreaches.push({
      metric: 'maxTrajectoryErrorMm',
      actual: maxTrajectoryErrorMm ?? Number.NaN,
      limit: thresholds.maxTrajectoryErrorMm,
      worstStepIndex: maxTrajStepIndex,
      message:
        maxTrajectoryErrorMm === null
          ? `Case "${spec.id}" declared analyticReference with maxTrajectoryErrorMm threshold (${thresholds.maxTrajectoryErrorMm.toExponential(3)}) but produced no reference trajectory evaluations.`
          : `Case "${spec.id}" maxTrajectoryErrorMm (${formatMetric(maxTrajectoryErrorMm)}) exceeded threshold (${thresholds.maxTrajectoryErrorMm.toExponential(3)}) at step ${maxTrajStepIndex}.`,
    });
  }
  if (!Number.isFinite(maxIterations) || maxIterations > thresholds.maxIterationsPerStep) {
    thresholdBreaches.push({
      metric: 'maxIterationsPerStep',
      actual: maxIterations,
      limit: thresholds.maxIterationsPerStep,
      worstStepIndex: maxIterStepIndex,
      message: `Case "${spec.id}" maxIterations (${String(maxIterations)}) exceeded threshold (${thresholds.maxIterationsPerStep}) at step ${maxIterStepIndex}.`,
    });
  }
  if (!Number.isFinite(convergenceRate) || convergenceRate < thresholds.minConvergenceRate) {
    thresholdBreaches.push({
      metric: 'minConvergenceRate',
      actual: convergenceRate,
      limit: thresholds.minConvergenceRate,
      worstStepIndex: null,
      message: `Case "${spec.id}" convergenceRate (${Number.isFinite(convergenceRate) ? convergenceRate.toFixed(4) : String(convergenceRate)}) fell below minimum (${thresholds.minConvergenceRate.toFixed(4)}).`,
    });
  }

  const body = {
    caseId: spec.id,
    name: spec.name,
    category: spec.category,
    description: spec.description,
    hasAnalyticReference: Boolean(spec.analyticReference),
    loopCount,
    freeBodyCount,
    jointCount: spec.joints.length,
    stepCount,
    convergedStepCount,
    convergenceRate,
    maxClosureResidualMm: Number.isFinite(maxClosureResidualMm) ? cleanZero(maxClosureResidualMm) : Number.NaN,
    maxRmsResidualMm: Number.isFinite(maxRmsResidualMm) ? cleanZero(maxRmsResidualMm) : Number.NaN,
    maxTrajectoryErrorMm,
    rmsTrajectoryErrorMm,
    maxIterations,
    meanIterations,
    minConditioningRatio: finalMinCond,
    nearSingularStepCount,
    rankDropStepCount,
    thresholds,
    passed: thresholdBreaches.length === 0,
    thresholdBreaches,
    limitations,
    steps,
  };

  return {
    ...body,
    caseDigest: digestOf(body),
  };
}

/**
 * Run the full 6-case (or filtered/extended) Closed-Loop Mechanism Accuracy Corpus
 * and emit a deterministic, content-addressed report.
 */
export function runClosedLoopAccuracyCorpus(
  options: RunClosedLoopCorpusOptions = {},
): ClosedLoopCorpusReport {
  const builtIn = getBuiltInClosedLoopCorpusCases();
  const builtInById = new Map<string, ClosedLoopCorpusCaseSpec>(builtIn.map(c => [c.id, c]));

  const selected: ClosedLoopCorpusCaseSpec[] = [];
  const seenIds = new Set<string>();

  if (options.caseIds !== undefined) {
    if (!Array.isArray(options.caseIds) || options.caseIds.length === 0) {
      throw new ClosedLoopCorpusError(
        CLOSED_LOOP_CORPUS_ERROR_CODES.INVALID_INPUT,
        'caseIds must be a non-empty array of built-in corpus case IDs when provided.',
      );
    }
    for (const id of options.caseIds) {
      assertSafeIdentifier(id, 'caseIds[]');
      const spec = builtInById.get(id);
      if (!spec) {
        throw new ClosedLoopCorpusError(
          CLOSED_LOOP_CORPUS_ERROR_CODES.UNKNOWN_CASE_ID,
          `Unknown built-in closed-loop corpus caseId "${String(id)}".`,
          { caseId: id },
        );
      }
      if (seenIds.has(id)) {
        throw new ClosedLoopCorpusError(
          CLOSED_LOOP_CORPUS_ERROR_CODES.DUPLICATE_CASE_ID,
          `Duplicate caseId "${id}" in caseIds.`,
          { caseId: id },
        );
      }
      seenIds.add(id);
      selected.push(spec);
    }
  } else {
    for (const spec of builtIn) {
      seenIds.add(spec.id);
      selected.push(spec);
    }
  }

  if (options.customCases !== undefined) {
    if (!Array.isArray(options.customCases)) {
      throw new ClosedLoopCorpusError(
        CLOSED_LOOP_CORPUS_ERROR_CODES.INVALID_INPUT,
        'customCases must be an array when provided.',
      );
    }
    for (const custom of options.customCases) {
      if (!custom || typeof custom !== 'object') {
        throw new ClosedLoopCorpusError(
          CLOSED_LOOP_CORPUS_ERROR_CODES.INVALID_INPUT,
          'Every custom corpus case must be an object with a non-empty string id.',
        );
      }
      assertSafeIdentifier(custom.id, 'customCases[].id');
      if (seenIds.has(custom.id)) {
        throw new ClosedLoopCorpusError(
          CLOSED_LOOP_CORPUS_ERROR_CODES.DUPLICATE_CASE_ID,
          `Duplicate corpus caseId "${custom.id}".`,
          { caseId: custom.id },
        );
      }
      seenIds.add(custom.id);
      selected.push(custom);
    }
  }

  const overrideMap = resolveThresholdOverrides(options.thresholdOverrides, seenIds);

  const cases = selected.map(spec =>
    runClosedLoopAccuracyCase(spec, {
      ...(overrideMap.has(spec.id) ? { thresholdOverride: overrideMap.get(spec.id) } : {}),
      ...(options.solver ? { solver: options.solver } : {}),
      ...(options.diagnoser ? { diagnoser: options.diagnoser } : {}),
    }),
  );

  const passedCaseCount = cases.filter(c => c.passed).length;
  const failedCaseCount = cases.length - passedCaseCount;
  const limitationCount = cases.reduce((acc, c) => acc + c.limitations.length, 0);
  const summaryTable: ClosedLoopCaseSummaryRow[] = cases.map(c => ({
    caseId: c.caseId,
    category: c.category,
    passed: c.passed,
    convergedStepCount: c.convergedStepCount,
    stepCount: c.stepCount,
    maxClosureResidualMm: c.maxClosureResidualMm,
    maxTrajectoryErrorMm: c.maxTrajectoryErrorMm,
    maxIterations: c.maxIterations,
    minConditioningRatio: c.minConditioningRatio,
    nearSingularStepCount: c.nearSingularStepCount,
    rankDropStepCount: c.rankDropStepCount,
    limitationCount: c.limitations.length,
  }));

  const body: ClosedLoopCorpusReportBody = {
    schema: CLOSED_LOOP_ACCURACY_CORPUS_SCHEMA,
    caseCount: cases.length,
    passedCaseCount,
    failedCaseCount,
    limitationCount,
    allPassed: failedCaseCount === 0,
    summaryTable,
    cases,
  };

  return {
    ...body,
    digest: digestOf(body),
  };
}

function assertValidCaseReportMetrics(
  c: ClosedLoopCaseReport,
  source: 'report' | 'baseline',
): ClosedLoopCaseThresholds {
  if (!c || typeof c !== 'object') {
    throw new ClosedLoopCorpusError(
      CLOSED_LOOP_CORPUS_ERROR_CODES.INVALID_INPUT,
      `${source} contains a non-object case entry.`,
      { source },
    );
  }
  const caseId = assertSafeIdentifier(c.caseId, `${source}.caseId`);
  const thresholds = assertValidThresholds(caseId, c.thresholds);

  const checkMetric = (val: unknown, field: string): number => {
    if (typeof val !== 'number' || !Number.isFinite(val)) {
      throw new ClosedLoopCorpusError(
        CLOSED_LOOP_CORPUS_ERROR_CODES.NON_FINITE_THRESHOLD,
        `${source} case "${caseId}": metric "${field}" must be a finite number (got ${String(val)}).`,
        { source, caseId, field, value: val },
      );
    }
    if (val < 0) {
      throw new ClosedLoopCorpusError(
        CLOSED_LOOP_CORPUS_ERROR_CODES.NEGATIVE_THRESHOLD,
        `${source} case "${caseId}": metric "${field}" must be >= 0 (got ${val}).`,
        { source, caseId, field, value: val },
      );
    }
    return val;
  };

  checkMetric(c.maxClosureResidualMm, 'maxClosureResidualMm');
  checkMetric(c.maxRmsResidualMm, 'maxRmsResidualMm');
  if (c.maxTrajectoryErrorMm !== null) {
    checkMetric(c.maxTrajectoryErrorMm, 'maxTrajectoryErrorMm');
  }
  if (c.rmsTrajectoryErrorMm !== null && c.rmsTrajectoryErrorMm !== undefined) {
    checkMetric(c.rmsTrajectoryErrorMm, 'rmsTrajectoryErrorMm');
  }
  const convRate = checkMetric(c.convergenceRate, 'convergenceRate');
  if (convRate > 1) {
    throw new ClosedLoopCorpusError(
      CLOSED_LOOP_CORPUS_ERROR_CODES.INVALID_INPUT,
      `${source} case "${caseId}": metric "convergenceRate" must be in [0, 1] (got ${convRate}).`,
      { source, caseId, field: 'convergenceRate', value: convRate },
    );
  }
  const maxIter = checkMetric(c.maxIterations, 'maxIterations');
  if (!Number.isInteger(maxIter)) {
    throw new ClosedLoopCorpusError(
      CLOSED_LOOP_CORPUS_ERROR_CODES.INVALID_INPUT,
      `${source} case "${caseId}": metric "maxIterations" must be a non-negative integer (got ${maxIter}).`,
      { source, caseId, field: 'maxIterations', value: maxIter },
    );
  }
  if (c.minConditioningRatio !== undefined) {
    checkMetric(c.minConditioningRatio, 'minConditioningRatio');
  }
  return thresholds;
}

/**
 * Evaluate the closed-loop accuracy regression gate against per-case thresholds and an optional
 * baseline corpus report. Fails explicitly when any threshold is exceeded, any baseline case is
 * missing, or any metric regresses beyond tolerance.
 */
export function evaluateClosedLoopRegressionGate(
  report: ClosedLoopCorpusReport,
  options?: {
    readonly baseline?: ClosedLoopCorpusReport;
    readonly tolerance?: ClosedLoopRegressionTolerance;
  },
): ClosedLoopRegressionGateResult {
  if (!report || report.schema !== CLOSED_LOOP_ACCURACY_CORPUS_SCHEMA || !Array.isArray(report.cases)) {
    throw new ClosedLoopCorpusError(
      CLOSED_LOOP_CORPUS_ERROR_CODES.INVALID_INPUT,
      `report must be a valid "${CLOSED_LOOP_ACCURACY_CORPUS_SCHEMA}" object.`,
    );
  }
  if (options?.tolerance !== undefined) {
    if (typeof options.tolerance !== 'object' || options.tolerance === null || Array.isArray(options.tolerance)) {
      throw new ClosedLoopCorpusError(
        CLOSED_LOOP_CORPUS_ERROR_CODES.INVALID_INPUT,
        'tolerance must be a plain object when provided.',
      );
    }
    assertNoForbiddenKeysDeep(options.tolerance, 'tolerance');
  }

  const residualFactor = options?.tolerance?.residualFactor ?? 1.5;
  const trajectoryFactor = options?.tolerance?.trajectoryFactor ?? 1.5;
  const maxIterationIncrease = options?.tolerance?.maxIterationIncrease ?? 5;

  for (const [label, val] of [
    ['residualFactor', residualFactor],
    ['trajectoryFactor', trajectoryFactor],
    ['maxIterationIncrease', maxIterationIncrease],
  ] as const) {
    if (typeof val !== 'number' || !Number.isFinite(val) || val < 0) {
      throw new ClosedLoopCorpusError(
        CLOSED_LOOP_CORPUS_ERROR_CODES.NON_FINITE_THRESHOLD,
        `Regression tolerance "${label}" must be a finite non-negative number (got ${String(val)}).`,
        { field: label, value: val },
      );
    }
  }
  if (residualFactor < 1 || trajectoryFactor < 1) {
    throw new ClosedLoopCorpusError(
      CLOSED_LOOP_CORPUS_ERROR_CODES.INVALID_INPUT,
      'Regression factors (residualFactor, trajectoryFactor) must be >= 1.',
    );
  }

  const failures: ClosedLoopGateFailure[] = [];
  const limitations: Array<{ readonly caseId: string; readonly limitation: ClosedLoopPoseLimitation }> = [];
  let thresholdFailureCount = 0;
  let regressionFailureCount = 0;

  const currentById = new Map<string, ClosedLoopCaseReport>();
  for (const c of report.cases) {
    const thresholds = assertValidCaseReportMetrics(c, 'report');
    if (currentById.has(c.caseId)) {
      throw new ClosedLoopCorpusError(
        CLOSED_LOOP_CORPUS_ERROR_CODES.DUPLICATE_CASE_ID,
        `Duplicate caseId "${c.caseId}" in corpus report.`,
        { caseId: c.caseId },
      );
    }
    currentById.set(c.caseId, c);

    const recordedBreachMetrics = new Set<string>();
    const preBreaches = Array.isArray(c.thresholdBreaches) ? c.thresholdBreaches : [];
    for (const breach of preBreaches) {
      recordedBreachMetrics.add(breach.metric);
      thresholdFailureCount += 1;
      failures.push({
        caseId: c.caseId,
        kind: 'threshold_breach',
        metric: breach.metric,
        actual: breach.actual,
        limit: breach.limit,
        message: breach.message,
      });
    }

    // Independently verify metrics against thresholds (never trust a tampered/empty thresholdBreaches array)
    if (c.maxClosureResidualMm > thresholds.maxClosureResidualMm && !recordedBreachMetrics.has('maxClosureResidualMm')) {
      thresholdFailureCount += 1;
      failures.push({
        caseId: c.caseId,
        kind: 'threshold_breach',
        metric: 'maxClosureResidualMm',
        actual: c.maxClosureResidualMm,
        limit: thresholds.maxClosureResidualMm,
        message: `Case "${c.caseId}" maxClosureResidualMm (${c.maxClosureResidualMm.toExponential(3)}) exceeded threshold (${thresholds.maxClosureResidualMm.toExponential(3)}).`,
      });
    }
    if (c.maxRmsResidualMm > thresholds.maxRmsResidualMm && !recordedBreachMetrics.has('maxRmsResidualMm')) {
      thresholdFailureCount += 1;
      failures.push({
        caseId: c.caseId,
        kind: 'threshold_breach',
        metric: 'maxRmsResidualMm',
        actual: c.maxRmsResidualMm,
        limit: thresholds.maxRmsResidualMm,
        message: `Case "${c.caseId}" maxRmsResidualMm (${c.maxRmsResidualMm.toExponential(3)}) exceeded threshold (${thresholds.maxRmsResidualMm.toExponential(3)}).`,
      });
    }
    if (
      thresholds.maxTrajectoryErrorMm !== null &&
      c.maxTrajectoryErrorMm !== null &&
      c.maxTrajectoryErrorMm > thresholds.maxTrajectoryErrorMm &&
      !recordedBreachMetrics.has('maxTrajectoryErrorMm')
    ) {
      thresholdFailureCount += 1;
      failures.push({
        caseId: c.caseId,
        kind: 'threshold_breach',
        metric: 'maxTrajectoryErrorMm',
        actual: c.maxTrajectoryErrorMm,
        limit: thresholds.maxTrajectoryErrorMm,
        message: `Case "${c.caseId}" maxTrajectoryErrorMm (${c.maxTrajectoryErrorMm.toExponential(3)}) exceeded threshold (${thresholds.maxTrajectoryErrorMm.toExponential(3)}).`,
      });
    }
    if (
      c.hasAnalyticReference &&
      thresholds.maxTrajectoryErrorMm !== null &&
      c.maxTrajectoryErrorMm === null &&
      !recordedBreachMetrics.has('maxTrajectoryErrorMm')
    ) {
      thresholdFailureCount += 1;
      failures.push({
        caseId: c.caseId,
        kind: 'threshold_breach',
        metric: 'maxTrajectoryErrorMm',
        actual: null,
        limit: thresholds.maxTrajectoryErrorMm,
        message: `Case "${c.caseId}" claims hasAnalyticReference=true with threshold ${thresholds.maxTrajectoryErrorMm.toExponential(3)} but maxTrajectoryErrorMm is null.`,
      });
    }
    if (c.maxIterations > thresholds.maxIterationsPerStep && !recordedBreachMetrics.has('maxIterationsPerStep')) {
      thresholdFailureCount += 1;
      failures.push({
        caseId: c.caseId,
        kind: 'threshold_breach',
        metric: 'maxIterationsPerStep',
        actual: c.maxIterations,
        limit: thresholds.maxIterationsPerStep,
        message: `Case "${c.caseId}" maxIterations (${c.maxIterations}) exceeded threshold (${thresholds.maxIterationsPerStep}).`,
      });
    }
    if (c.convergenceRate < thresholds.minConvergenceRate && !recordedBreachMetrics.has('minConvergenceRate')) {
      thresholdFailureCount += 1;
      failures.push({
        caseId: c.caseId,
        kind: 'threshold_breach',
        metric: 'minConvergenceRate',
        actual: c.convergenceRate,
        limit: thresholds.minConvergenceRate,
        message: `Case "${c.caseId}" convergenceRate (${c.convergenceRate.toFixed(4)}) fell below minimum (${thresholds.minConvergenceRate.toFixed(4)}).`,
      });
    }
    if (c.passed === false && !failures.some(f => f.caseId === c.caseId && f.kind === 'threshold_breach')) {
      thresholdFailureCount += 1;
      failures.push({
        caseId: c.caseId,
        kind: 'threshold_breach',
        metric: 'passed',
        actual: 0,
        limit: 1,
        message: `Case "${c.caseId}" reported passed=false without itemized threshold breaches.`,
      });
    }

    const caseLims = Array.isArray(c.limitations) ? c.limitations : [];
    for (const lim of caseLims) {
      limitations.push({ caseId: c.caseId, limitation: lim });
    }
  }

  if (options?.baseline) {
    const base = options.baseline;
    if (base.schema !== CLOSED_LOOP_ACCURACY_CORPUS_SCHEMA || !Array.isArray(base.cases)) {
      throw new ClosedLoopCorpusError(
        CLOSED_LOOP_CORPUS_ERROR_CODES.INVALID_INPUT,
        `baseline must be a valid "${CLOSED_LOOP_ACCURACY_CORPUS_SCHEMA}" object.`,
      );
    }
    const seenBaselineIds = new Set<string>();
    for (const baseCase of base.cases) {
      assertValidCaseReportMetrics(baseCase, 'baseline');
      if (seenBaselineIds.has(baseCase.caseId)) {
        throw new ClosedLoopCorpusError(
          CLOSED_LOOP_CORPUS_ERROR_CODES.DUPLICATE_CASE_ID,
          `Duplicate caseId "${baseCase.caseId}" in baseline corpus report.`,
          { caseId: baseCase.caseId },
        );
      }
      seenBaselineIds.add(baseCase.caseId);

      const cur = currentById.get(baseCase.caseId);
      if (!cur) {
        regressionFailureCount += 1;
        failures.push({
          caseId: baseCase.caseId,
          kind: 'missing_baseline_case',
          metric: 'presence',
          actual: 0,
          limit: 1,
          message: `Baseline corpus case "${baseCase.caseId}" is missing from current report.`,
        });
        continue;
      }

      if (cur.convergenceRate < baseCase.convergenceRate - 1e-12) {
        regressionFailureCount += 1;
        failures.push({
          caseId: cur.caseId,
          kind: 'baseline_regression',
          metric: 'convergenceRate',
          actual: cur.convergenceRate,
          limit: baseCase.convergenceRate,
          message: `Case "${cur.caseId}" convergenceRate regressed from ${baseCase.convergenceRate.toFixed(4)} to ${cur.convergenceRate.toFixed(4)}.`,
        });
      }

      const maxAllowedResidual = Math.max(baseCase.maxClosureResidualMm * residualFactor, 1e-9);
      if (cur.maxClosureResidualMm > maxAllowedResidual) {
        regressionFailureCount += 1;
        failures.push({
          caseId: cur.caseId,
          kind: 'baseline_regression',
          metric: 'maxClosureResidualMm',
          actual: cur.maxClosureResidualMm,
          limit: maxAllowedResidual,
          message: `Case "${cur.caseId}" maxClosureResidualMm regressed from ${baseCase.maxClosureResidualMm.toExponential(3)} to ${cur.maxClosureResidualMm.toExponential(3)} (limit ${maxAllowedResidual.toExponential(3)}).`,
        });
      }

      if (baseCase.maxTrajectoryErrorMm !== null) {
        if (cur.maxTrajectoryErrorMm === null) {
          regressionFailureCount += 1;
          failures.push({
            caseId: cur.caseId,
            kind: 'baseline_regression',
            metric: 'maxTrajectoryErrorMm',
            actual: null,
            limit: baseCase.maxTrajectoryErrorMm,
            message: `Case "${cur.caseId}" dropped analytic trajectory reference (baseline maxTrajectoryErrorMm=${baseCase.maxTrajectoryErrorMm.toExponential(3)}, current=null).`,
          });
        } else {
          const maxAllowedTraj = Math.max(baseCase.maxTrajectoryErrorMm * trajectoryFactor, 1e-6);
          if (cur.maxTrajectoryErrorMm > maxAllowedTraj) {
            regressionFailureCount += 1;
            failures.push({
              caseId: cur.caseId,
              kind: 'baseline_regression',
              metric: 'maxTrajectoryErrorMm',
              actual: cur.maxTrajectoryErrorMm,
              limit: maxAllowedTraj,
              message: `Case "${cur.caseId}" maxTrajectoryErrorMm regressed from ${baseCase.maxTrajectoryErrorMm.toExponential(3)} to ${cur.maxTrajectoryErrorMm.toExponential(3)} (limit ${maxAllowedTraj.toExponential(3)}).`,
            });
          }
        }
      }

      const maxAllowedIter = baseCase.maxIterations + maxIterationIncrease;
      if (cur.maxIterations > maxAllowedIter) {
        regressionFailureCount += 1;
        failures.push({
          caseId: cur.caseId,
          kind: 'baseline_regression',
          metric: 'maxIterations',
          actual: cur.maxIterations,
          limit: maxAllowedIter,
          message: `Case "${cur.caseId}" maxIterations regressed from ${baseCase.maxIterations} to ${cur.maxIterations} (limit ${maxAllowedIter}).`,
        });
      }
    }
  }

  const body: ClosedLoopRegressionGateBody = {
    schema: CLOSED_LOOP_REGRESSION_GATE_SCHEMA,
    passed: failures.length === 0,
    thresholdFailureCount,
    regressionFailureCount,
    limitationCount: limitations.length,
    failures,
    limitations,
    reportDigest: report.digest,
    baselineDigest: options?.baseline ? options.baseline.digest : null,
  };

  return {
    ...body,
    digest: digestOf(body),
  };
}
