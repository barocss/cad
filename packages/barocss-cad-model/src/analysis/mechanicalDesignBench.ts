/**
 * Open-Ended Mechanical Design Task Benchmark & Deterministic Grading Harness (`barocss/cad#4844`):
 *
 * Extends `functionalAssemblyBench` with:
 * - Open-ended mechanical design task specs (function, interfaces, operating data, catalog policy,
 *   design rules, and seeded nominal-vs-perturbed environment axes).
 * - Live geometry submission grading from `StudioDoc` (MCP/CLI) or ISO-10303-21 `STEP` text via
 *   live B-Rep evaluation (`evaluateDoc`, `interference`/`meshClearance`, `wallThickness`,
 *   `massProperties`, `solveDoc`).
 * - Strict separation between **functional pass rate** and **design-rule pass rate**, paired
 *   across **nominal** vs **perturbed** environments (`tolerance`, `thermal_expansion`,
 *   `load_deflection`, `backlash`, `manufacturing_deviation`) with first-class gap metrics and
 *   exact per-axis failure evidence.
 * - Deterministic SHA-256 run records (`digestOf`) and before-vs-after run comparison
 *   (e.g. checklist disabled vs enabled on the same tasks).
 */

import { booleanAnalytic, brepMassProperties, checkBrep, importStep, meshClearance, type Brep } from '@barocss/cad';
import { solveDoc } from '../assembly/edit';
import { tablesFor } from '../assembly/faces';
import { solveAssembly } from '../assembly/mates';
import { withNode } from '../doc/graph';
import { emptyDoc, type StudioDoc } from '../doc/types';
import { brepsFor, evaluateDoc, evaluatePlaced, type BodyResult } from '../engine/evaluate';
import { placedBase, placedDoc } from '../engine/placedDoc';
import { placementOf } from '../engine/placement';
import { importStudioStepAssembly } from '../engine/stepAssembly';
import { digestOf } from '../util/digest';
import { massProperties, wallThickness } from './analysis';
import { BENCH_FAMILIES, type BenchFamily } from './functionalAssemblyBench';

export const MECHANICAL_DESIGN_BENCH_SCHEMA = 'barocss.mechanical-design-bench.v1' as const;
export const MECHANICAL_DESIGN_BENCH_VERSION = 1 as const;

export const MECHANICAL_COMPLEXITY_TIERS = [
  'tier-1-component',
  'tier-2-mechanism',
  'tier-3-assembly',
  'tier-4-complex-system',
] as const;
export type MechanicalComplexityTier = (typeof MECHANICAL_COMPLEXITY_TIERS)[number];

export const MECHANICAL_INTERFACE_KINDS = [
  'mounting-bolt-pattern',
  'shaft-bore',
  'guideway',
  'port',
  'jaw-face',
  'housing-flange',
] as const;
export type MechanicalInterfaceKind = (typeof MECHANICAL_INTERFACE_KINDS)[number];

export const PERTURBATION_AXES = [
  'tolerance',
  'thermal_expansion',
  'load_deflection',
  'backlash',
  'manufacturing_deviation',
] as const;
export type PerturbationAxis = (typeof PERTURBATION_AXES)[number];

export type MechanicalDutyCycle = 'intermittent' | 'continuous' | 'shock';
export type GradeCategory = 'functional' | 'design-rule';

const COMPLEXITY_TIER_SET: ReadonlySet<string> = new Set(MECHANICAL_COMPLEXITY_TIERS);
const INTERFACE_KIND_SET: ReadonlySet<string> = new Set(MECHANICAL_INTERFACE_KINDS);
const PERTURBATION_AXIS_SET: ReadonlySet<string> = new Set(PERTURBATION_AXES);
const DUTY_CYCLE_SET: ReadonlySet<string> = new Set<MechanicalDutyCycle>(['intermittent', 'continuous', 'shock']);
const BENCH_FAMILY_SET: ReadonlySet<string> = new Set(BENCH_FAMILIES);
const FORBIDDEN_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

export interface MechanicalEnvelopeSpec {
  readonly minSpanMm: readonly [number, number, number];
  readonly maxSpanMm: readonly [number, number, number];
}

export interface MechanicalFunctionSpec {
  readonly objective: string;
  readonly minBodyCount: number;
  readonly envelopeMm: MechanicalEnvelopeSpec;
  readonly minTotalVolumeMm3: number;
  readonly maxTotalVolumeMm3?: number;
  readonly minClearanceMm: number;
  readonly maxAllowedOverlapMm3: number;
  readonly requiredMates?: number;
  readonly requiredDof?: { readonly min: number; readonly max: number };
}

export interface MechanicalInterfaceSpec {
  readonly id: string;
  readonly kind: MechanicalInterfaceKind;
  readonly description: string;
  readonly nominalDimensionMm: number;
  readonly toleranceMm?: number;
}

export interface MechanicalOperatingData {
  readonly loadN: number;
  readonly torqueNm?: number;
  readonly speedRpm?: number;
  readonly tempDeltaC: number;
  readonly dutyCycle: MechanicalDutyCycle;
  readonly materialHint: string;
}

export interface MechanicalCatalogPolicy {
  readonly allowStandardFasteners: boolean;
  readonly allowCotsBearingsAndGears: boolean;
  readonly notes: string;
}

export interface MechanicalDesignRulesSpec {
  readonly minWallThicknessMm: number;
  readonly maxAspectRatio: number;
  readonly requireWatertightSolids: boolean;
  readonly minClearanceMarginMm: number;
  readonly maxMassG?: number;
  readonly requireSolvedMates?: boolean;
}

export interface PerturbationAxisSpec {
  readonly axis: PerturbationAxis;
  /** Direct geometric perturbation magnitude in mm (>= 0). */
  readonly magnitudeMm: number;
  /** Optional thermal CTE (ppm/°C) & temperature swing (°C) for `thermal_expansion`. */
  readonly thermalCtePpmPerC?: number;
  readonly tempDeltaC?: number;
  /** Optional structural stiffness (N/mm) & load (N) for `load_deflection`. */
  readonly stiffnessNPerMm?: number;
  readonly loadN?: number;
  readonly description: string;
}

export interface PerturbationEnvironmentSpec {
  readonly seed: number;
  readonly sampleCount: number;
  readonly axes: readonly PerturbationAxisSpec[];
}

export interface MechanicalDesignTaskSpecInput {
  readonly id: string;
  readonly title: string;
  readonly complexityTier: MechanicalComplexityTier;
  /** Optional linked family from `functionalAssemblyBench` (`hinge` | `slider-crank` | ...). */
  readonly linkedBenchFamily?: BenchFamily;
  readonly description: string;
  readonly functionSpec: MechanicalFunctionSpec;
  readonly interfaces: readonly MechanicalInterfaceSpec[];
  readonly operatingData: MechanicalOperatingData;
  readonly catalogPolicy: MechanicalCatalogPolicy;
  readonly designRules: MechanicalDesignRulesSpec;
  readonly perturbationEnv: PerturbationEnvironmentSpec;
}

export interface MechanicalDesignTaskSpec extends MechanicalDesignTaskSpecInput {
  readonly digest: string;
}

export type MechanicalDesignSubmission =
  | {
      readonly kind: 'studio-doc';
      readonly doc: StudioDoc;
      readonly label?: string;
    }
  | {
      readonly kind: 'step';
      readonly stepText: string;
      readonly label?: string;
    };

export interface GradedCheckItem {
  readonly id: string;
  readonly category: GradeCategory;
  readonly passed: boolean;
  readonly measured: number | null;
  readonly threshold: number | null;
  readonly unit: string;
  readonly message: string;
}

export interface AntiCheatFinding {
  readonly code:
    | 'SINGLE_BLOB_COLLAPSE'
    | 'DEGENERATE_VOLUME'
    | 'OUT_OF_ENVELOPE'
    | 'INTERPENETRATION_CHEAT'
    | 'EVALUATION_FAILURE';
  readonly message: string;
}

export interface LiveGeometrySummary {
  readonly sourceKind: 'studio-doc' | 'step';
  readonly bodyCount: number;
  readonly totalVolumeMm3: number;
  readonly totalMassG: number;
  readonly envelopeSpanMm: readonly [number, number, number];
  readonly minWallThicknessMm: number | null;
  readonly maxAspectRatio: number;
  readonly minClearanceMm: number | null;
  readonly minClearancePair: readonly [string, string] | null;
  readonly minClearanceNear: readonly [number, number, number] | null;
  readonly maxOverlapMm3: number;
  readonly overlappingPairs: readonly { readonly a: string; readonly b: string; readonly overlapMm3: number }[];
  readonly mateCount: number;
  readonly mateProblemCount: number;
  readonly totalDof: number | null;
  readonly watertightAll: boolean;
}

export interface EnvironmentGradeSummary {
  readonly environment: 'nominal' | 'perturbed';
  readonly functionalChecks: readonly GradedCheckItem[];
  readonly designRuleChecks: readonly GradedCheckItem[];
  readonly functionalPassed: number;
  readonly functionalTotal: number;
  readonly functionalPassRate: number;
  readonly functionalPassedAll: boolean;
  readonly designRulePassed: number;
  readonly designRuleTotal: number;
  readonly designRulePassRate: number;
  readonly designRulePassedAll: boolean;
  readonly overallPassed: boolean;
}

export interface PerturbationAxisImpact {
  readonly axis: PerturbationAxis;
  readonly effectiveMagnitudeMm: number;
  readonly clearanceErosionMm: number;
  readonly wallErosionMm: number;
}

export interface PerturbationFailureEvidence {
  readonly axis: PerturbationAxis;
  readonly axisMagnitudeMm: number;
  readonly checkId: string;
  readonly category: GradeCategory;
  readonly nominalValue: number;
  readonly perturbedValue: number;
  readonly threshold: number;
  readonly unit: string;
  readonly bodyPair?: readonly [string, string];
  readonly crossingPoint?: readonly [number, number, number];
  readonly remediation: string;
}

export interface NominalPerturbedGapMetrics {
  readonly functionalGap: number;
  readonly designRuleGap: number;
  readonly overallGap: number;
  readonly perturbedOnlyFailure: boolean;
}

export interface MechanicalDesignTaskGrade {
  readonly taskId: string;
  readonly taskDigest: string;
  readonly complexityTier: MechanicalComplexityTier;
  readonly submissionKind: 'studio-doc' | 'step';
  readonly submissionLabel?: string;
  readonly geometry: LiveGeometrySummary;
  readonly antiCheatFindings: readonly AntiCheatFinding[];
  readonly nominal: EnvironmentGradeSummary;
  readonly perturbed: EnvironmentGradeSummary;
  readonly perturbationSeed: number;
  readonly perturbationSampleCount: number;
  readonly perturbationImpacts: readonly PerturbationAxisImpact[];
  readonly perturbationFailures: readonly PerturbationFailureEvidence[];
  readonly gap: NominalPerturbedGapMetrics;
}

export interface MechanicalDesignRunMetadata {
  readonly runId: string;
  readonly model: string;
  readonly skillVersion: string;
  readonly toolVersion: string;
  readonly checklistEnabled: boolean;
  readonly notes?: string;
}

export interface RunMechanicalDesignBenchmarkInput {
  readonly tasks?: readonly MechanicalDesignTaskSpec[];
  readonly submissions: Readonly<Record<string, MechanicalDesignSubmission>>;
  readonly metadata: MechanicalDesignRunMetadata;
  readonly perturbationSeedOverride?: number;
}

export interface MechanicalDesignBenchRunRecord {
  readonly schema: typeof MECHANICAL_DESIGN_BENCH_SCHEMA;
  readonly version: typeof MECHANICAL_DESIGN_BENCH_VERSION;
  readonly runId: string;
  readonly digest: string;
  readonly metadata: MechanicalDesignRunMetadata;
  readonly perturbationConfig: {
    readonly seedOverride: number | null;
    readonly taskSeeds: Readonly<Record<string, number>>;
    readonly axesCovered: readonly PerturbationAxis[];
  };
  readonly taskCount: number;
  readonly taskIds: readonly string[];
  readonly nominalFunctionalPassRate: number;
  readonly nominalDesignRulePassRate: number;
  readonly nominalOverallPassRate: number;
  readonly perturbedFunctionalPassRate: number;
  readonly perturbedDesignRulePassRate: number;
  readonly perturbedOverallPassRate: number;
  readonly functionalGap: number;
  readonly designRuleGap: number;
  readonly overallGap: number;
  readonly perturbedOnlyFailureCount: number;
  readonly taskResults: readonly MechanicalDesignTaskGrade[];
}

export interface MechanicalDesignPerTaskDelta {
  readonly taskId: string;
  readonly deltaNominalFunctionalPassRate: number;
  readonly deltaNominalDesignRulePassRate: number;
  readonly deltaPerturbedFunctionalPassRate: number;
  readonly deltaPerturbedDesignRulePassRate: number;
  readonly deltaFunctionalGap: number;
  readonly deltaDesignRuleGap: number;
  readonly beforeOverallNominal: boolean;
  readonly afterOverallNominal: boolean;
  readonly beforeOverallPerturbed: boolean;
  readonly afterOverallPerturbed: boolean;
}

export interface MechanicalDesignRunComparison {
  readonly beforeRunId: string;
  readonly afterRunId: string;
  readonly beforeDigest: string;
  readonly afterDigest: string;
  readonly sharedTaskIds: readonly string[];
  readonly onlyInBefore: readonly string[];
  readonly onlyInAfter: readonly string[];
  readonly deltaNominalFunctionalPassRate: number;
  readonly deltaNominalDesignRulePassRate: number;
  readonly deltaNominalOverallPassRate: number;
  readonly deltaPerturbedFunctionalPassRate: number;
  readonly deltaPerturbedDesignRulePassRate: number;
  readonly deltaPerturbedOverallPassRate: number;
  readonly deltaFunctionalGap: number;
  readonly deltaDesignRuleGap: number;
  readonly deltaOverallGap: number;
  readonly perTaskDeltas: readonly MechanicalDesignPerTaskDelta[];
  readonly regressed: boolean;
  readonly regressions: readonly string[];
  readonly improvements: readonly string[];
}

// ---- Fail-Closed Validators -------------------------------------------------------------------------

function round4(v: number): number {
  return Math.round(v * 10_000) / 10_000;
}

function round3(v: number): number {
  return Math.round(v * 1000) / 1000;
}

function assertNonEmptyString(label: string, value: unknown): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new RangeError(`[INVALID_BENCH_SPEC] ${label} must be a non-empty string.`);
  }
  return value.trim();
}

function assertSafeKey(label: string, key: string): string {
  if (FORBIDDEN_KEYS.has(key)) {
    throw new RangeError(`[FORBIDDEN_BENCH_KEY] ${label} contains forbidden key "${key}".`);
  }
  return assertNonEmptyString(label, key);
}

function assertFiniteNumber(label: string, value: unknown, min = -Infinity, max = Infinity): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new RangeError(`[INVALID_BENCH_NUMBER] ${label} must be a finite number in [${min}, ${max}], got ${String(value)}.`);
  }
  return value;
}

function assertPositiveInt(label: string, value: unknown, min = 1, max = 1_000_000): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value) || value < min || value > max) {
    throw new RangeError(`[INVALID_BENCH_INT] ${label} must be a finite integer in [${min}, ${max}], got ${String(value)}.`);
  }
  return value;
}

function assertVec3Positive(label: string, v: unknown, allowZero = false): readonly [number, number, number] {
  if (!Array.isArray(v) || v.length !== 3) {
    throw new RangeError(`[INVALID_BENCH_VEC3] ${label} must be a 3-element numeric tuple.`);
  }
  const minVal = allowZero ? 0 : Number.MIN_VALUE;
  return [
    assertFiniteNumber(`${label}[0]`, v[0], minVal),
    assertFiniteNumber(`${label}[1]`, v[1], minVal),
    assertFiniteNumber(`${label}[2]`, v[2], minVal),
  ];
}

function assertNoForbiddenOwnKeys(label: string, obj: unknown): Record<string, unknown> {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    throw new RangeError(`[INVALID_BENCH_OBJECT] ${label} must be a plain object.`);
  }
  const rec = obj as Record<string, unknown>;
  for (const key of Object.keys(rec)) {
    if (FORBIDDEN_KEYS.has(key)) {
      throw new RangeError(`[FORBIDDEN_BENCH_KEY] ${label} contains forbidden key "${key}".`);
    }
  }
  return rec;
}

function assertNoForbiddenKeysDeep(label: string, value: unknown, ancestors = new Set<object>()): void {
  if (value === null || typeof value !== 'object') return;
  if (ancestors.has(value)) return;
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i++) {
        assertNoForbiddenKeysDeep(`${label}[${i}]`, value[i], ancestors);
      }
      return;
    }
    const rec = value as Record<string, unknown>;
    for (const key of Object.keys(rec)) {
      if (FORBIDDEN_KEYS.has(key)) {
        throw new RangeError(`[FORBIDDEN_BENCH_KEY] ${label} contains forbidden key "${key}".`);
      }
      assertNoForbiddenKeysDeep(`${label}.${key}`, rec[key], ancestors);
    }
  } finally {
    ancestors.delete(value);
  }
}

function assertBoolean(label: string, value: unknown): boolean {
  if (typeof value !== 'boolean') {
    throw new RangeError(`[INVALID_BENCH_SPEC] ${label} must be a boolean, got ${String(value)}.`);
  }
  return value;
}

/** Validates and freezes an open-ended mechanical design task specification with a SHA-256 digest. */
export function createMechanicalDesignTaskSpec(input: MechanicalDesignTaskSpecInput): MechanicalDesignTaskSpec {
  assertNoForbiddenOwnKeys('taskSpec', input);
  assertNoForbiddenKeysDeep('taskSpec', input);
  const id = assertSafeKey('taskSpec.id', input.id);
  assertNonEmptyString('taskSpec.title', input.title);
  assertNonEmptyString('taskSpec.description', input.description);
  if (!COMPLEXITY_TIER_SET.has(input.complexityTier)) {
    throw new RangeError(`[INVALID_BENCH_SPEC] Unknown complexityTier "${String(input.complexityTier)}".`);
  }
  if (input.linkedBenchFamily !== undefined && !BENCH_FAMILY_SET.has(input.linkedBenchFamily)) {
    throw new RangeError(`[INVALID_BENCH_SPEC] Unknown linkedBenchFamily "${String(input.linkedBenchFamily)}".`);
  }

  // functionSpec
  assertNoForbiddenOwnKeys('taskSpec.functionSpec', input.functionSpec);
  const fn = input.functionSpec;
  assertNonEmptyString('functionSpec.objective', fn.objective);
  assertPositiveInt('functionSpec.minBodyCount', fn.minBodyCount, 1, 1000);
  assertNoForbiddenOwnKeys('functionSpec.envelopeMm', fn.envelopeMm);
  const minSpan = assertVec3Positive('functionSpec.envelopeMm.minSpanMm', fn.envelopeMm.minSpanMm, true);
  const maxSpan = assertVec3Positive('functionSpec.envelopeMm.maxSpanMm', fn.envelopeMm.maxSpanMm, false);
  for (let i = 0; i < 3; i++) {
    if (minSpan[i] > maxSpan[i]) {
      throw new RangeError(`[INVALID_BENCH_SPEC] envelopeMm.minSpanMm[${i}] (${minSpan[i]}) > maxSpanMm[${i}] (${maxSpan[i]}).`);
    }
  }
  const minVol = assertFiniteNumber('functionSpec.minTotalVolumeMm3', fn.minTotalVolumeMm3, 0);
  if (fn.maxTotalVolumeMm3 !== undefined) {
    assertFiniteNumber('functionSpec.maxTotalVolumeMm3', fn.maxTotalVolumeMm3, minVol);
  }
  assertFiniteNumber('functionSpec.minClearanceMm', fn.minClearanceMm, 0);
  assertFiniteNumber('functionSpec.maxAllowedOverlapMm3', fn.maxAllowedOverlapMm3, 0);
  if (fn.requiredMates !== undefined) {
    assertPositiveInt('functionSpec.requiredMates', fn.requiredMates, 0, 1000);
  }
  if (fn.requiredDof !== undefined) {
    assertNoForbiddenOwnKeys('functionSpec.requiredDof', fn.requiredDof);
    const dMin = assertPositiveInt('functionSpec.requiredDof.min', fn.requiredDof.min, 0, 1000);
    assertPositiveInt('functionSpec.requiredDof.max', fn.requiredDof.max, dMin, 1000);
  }

  // interfaces
  if (!Array.isArray(input.interfaces) || input.interfaces.length === 0) {
    throw new RangeError(`[INVALID_BENCH_SPEC] task "${id}" must define at least one mechanical interface.`);
  }
  const ifaceIds = new Set<string>();
  for (let i = 0; i < input.interfaces.length; i++) {
    const iface = input.interfaces[i];
    assertNoForbiddenOwnKeys(`task "${id}" interfaces[${i}]`, iface);
    const iid = assertSafeKey(`task "${id}" interface.id`, iface.id);
    if (ifaceIds.has(iid)) {
      throw new RangeError(`[DUPLICATE_INTERFACE_ID] Duplicate interface id "${iid}" in task "${id}".`);
    }
    ifaceIds.add(iid);
    if (!INTERFACE_KIND_SET.has(iface.kind)) {
      throw new RangeError(`[INVALID_BENCH_SPEC] Unknown interface kind "${String(iface.kind)}".`);
    }
    assertNonEmptyString(`interface "${iid}".description`, iface.description);
    assertFiniteNumber(`interface "${iid}".nominalDimensionMm`, iface.nominalDimensionMm, 0);
    if (iface.toleranceMm !== undefined) {
      assertFiniteNumber(`interface "${iid}".toleranceMm`, iface.toleranceMm, 0);
    }
  }

  // operatingData
  assertNoForbiddenOwnKeys('taskSpec.operatingData', input.operatingData);
  const op = input.operatingData;
  assertFiniteNumber('operatingData.loadN', op.loadN, 0);
  if (op.torqueNm !== undefined) assertFiniteNumber('operatingData.torqueNm', op.torqueNm, 0);
  if (op.speedRpm !== undefined) assertFiniteNumber('operatingData.speedRpm', op.speedRpm, 0);
  assertFiniteNumber('operatingData.tempDeltaC', op.tempDeltaC, 0, 1000);
  if (!DUTY_CYCLE_SET.has(op.dutyCycle)) {
    throw new RangeError(`[INVALID_BENCH_SPEC] Unknown operatingData.dutyCycle "${String(op.dutyCycle)}".`);
  }
  assertNonEmptyString('operatingData.materialHint', op.materialHint);

  // catalogPolicy
  assertNoForbiddenOwnKeys('taskSpec.catalogPolicy', input.catalogPolicy);
  assertBoolean('catalogPolicy.allowStandardFasteners', input.catalogPolicy.allowStandardFasteners);
  assertBoolean('catalogPolicy.allowCotsBearingsAndGears', input.catalogPolicy.allowCotsBearingsAndGears);
  assertNonEmptyString('catalogPolicy.notes', input.catalogPolicy.notes);

  // designRules
  assertNoForbiddenOwnKeys('taskSpec.designRules', input.designRules);
  const dr = input.designRules;
  assertFiniteNumber('designRules.minWallThicknessMm', dr.minWallThicknessMm, 0);
  assertFiniteNumber('designRules.maxAspectRatio', dr.maxAspectRatio, 1, 1000);
  assertBoolean('designRules.requireWatertightSolids', dr.requireWatertightSolids);
  assertFiniteNumber('designRules.minClearanceMarginMm', dr.minClearanceMarginMm, 0);
  if (dr.maxMassG !== undefined) assertFiniteNumber('designRules.maxMassG', dr.maxMassG, 0);
  if (dr.requireSolvedMates !== undefined) assertBoolean('designRules.requireSolvedMates', dr.requireSolvedMates);

  // perturbationEnv
  assertNoForbiddenOwnKeys('taskSpec.perturbationEnv', input.perturbationEnv);
  const pe = input.perturbationEnv;
  assertPositiveInt('perturbationEnv.seed', pe.seed, 0, 2_147_483_647);
  assertPositiveInt('perturbationEnv.sampleCount', pe.sampleCount, 1, 128);
  if (!Array.isArray(pe.axes) || pe.axes.length === 0) {
    throw new RangeError(`[INVALID_BENCH_SPEC] task "${id}" perturbationEnv.axes must be non-empty.`);
  }
  const seenAxes = new Set<string>();
  for (let i = 0; i < pe.axes.length; i++) {
    const ax = pe.axes[i];
    assertNoForbiddenOwnKeys(`task "${id}" perturbationEnv.axes[${i}]`, ax);
    if (!PERTURBATION_AXIS_SET.has(ax.axis)) {
      throw new RangeError(`[INVALID_PERTURBATION_AXIS] Unknown perturbation axis "${String(ax.axis)}" in task "${id}".`);
    }
    if (seenAxes.has(ax.axis)) {
      throw new RangeError(`[DUPLICATE_PERTURBATION_AXIS] Duplicate perturbation axis "${ax.axis}" in task "${id}".`);
    }
    seenAxes.add(ax.axis);
    assertFiniteNumber(`perturbationEnv.axis(${ax.axis}).magnitudeMm`, ax.magnitudeMm, 0, 100);
    if (ax.thermalCtePpmPerC !== undefined) {
      assertFiniteNumber(`perturbationEnv.axis(${ax.axis}).thermalCtePpmPerC`, ax.thermalCtePpmPerC, 0, 500);
    }
    if (ax.tempDeltaC !== undefined) {
      assertFiniteNumber(`perturbationEnv.axis(${ax.axis}).tempDeltaC`, ax.tempDeltaC, 0, 1000);
    }
    if (ax.stiffnessNPerMm !== undefined) {
      assertFiniteNumber(`perturbationEnv.axis(${ax.axis}).stiffnessNPerMm`, ax.stiffnessNPerMm, 1e-6);
    }
    if (ax.loadN !== undefined) {
      assertFiniteNumber(`perturbationEnv.axis(${ax.axis}).loadN`, ax.loadN, 0);
    }
    assertNonEmptyString(`perturbationEnv.axis(${ax.axis}).description`, ax.description);
  }

  const digest = digestOf({
    schema: MECHANICAL_DESIGN_BENCH_SCHEMA,
    version: MECHANICAL_DESIGN_BENCH_VERSION,
    id,
    complexityTier: input.complexityTier,
    linkedBenchFamily: input.linkedBenchFamily ?? null,
    functionSpec: input.functionSpec,
    interfaces: input.interfaces,
    operatingData: input.operatingData,
    catalogPolicy: input.catalogPolicy,
    designRules: input.designRules,
    perturbationEnv: input.perturbationEnv,
  });

  return Object.freeze({ ...input, id, digest });
}

/**
 * 8 initial open-ended mechanical design tasks spanning Tier 1 components through Tier 4 systems,
 * covering bench vise, screw press, single-stage gearbox, external gear pump, heavy C-clamp,
 * planetary reducer, hinge latch fixture, and slider-crank actuator.
 */
export const DEFAULT_MECHANICAL_DESIGN_TASKS: readonly MechanicalDesignTaskSpec[] = Object.freeze([
  createMechanicalDesignTaskSpec({
    id: 'bench-vise-v1',
    title: 'Parallel-Jaw Bench Vise',
    complexityTier: 'tier-2-mechanism',
    description: 'Design a parallel-jaw workshop bench vise with fixed base, guided sliding jaw, and leadscrew drive.',
    functionSpec: {
      objective: 'Deliver >= 50 mm jaw travel with parallel clamping faces and non-binding guide clearance.',
      minBodyCount: 2,
      envelopeMm: { minSpanMm: [60, 40, 30], maxSpanMm: [350, 220, 200] },
      minTotalVolumeMm3: 40_000,
      minClearanceMm: 0.15,
      maxAllowedOverlapMm3: 0.01,
    },
    interfaces: [
      { id: 'base_mount', kind: 'mounting-bolt-pattern', description: '4x M8 workbench mounting pattern', nominalDimensionMm: 8.4, toleranceMm: 0.2 },
      { id: 'jaw_face', kind: 'jaw-face', description: 'Parallel replaceable clamping jaw width', nominalDimensionMm: 80, toleranceMm: 0.1 },
      { id: 'guide_rail', kind: 'guideway', description: 'Sliding jaw prismatic guideway fit', nominalDimensionMm: 24, toleranceMm: 0.08 },
    ],
    operatingData: { loadN: 5000, torqueNm: 35, tempDeltaC: 25, dutyCycle: 'intermittent', materialHint: 'cast iron / mild steel' },
    catalogPolicy: { allowStandardFasteners: true, allowCotsBearingsAndGears: false, notes: 'Standard fasteners permitted; body and jaws modeled directly.' },
    designRules: { minWallThicknessMm: 4.0, maxAspectRatio: 16, requireWatertightSolids: true, minClearanceMarginMm: 0.2, maxMassG: 12_000, requireSolvedMates: true },
    perturbationEnv: {
      seed: 484401,
      sampleCount: 5,
      axes: [
        { axis: 'tolerance', magnitudeMm: 0.12, description: 'Guideway machining tolerance stack (±0.12 mm)' },
        { axis: 'load_deflection', magnitudeMm: 0.10, loadN: 5000, stiffnessNPerMm: 50_000, description: 'Jaw & frame elastic deflection under 5 kN clamp load' },
        { axis: 'backlash', magnitudeMm: 0.08, description: 'Acme leadscrew axial lash under load reversal' },
      ],
    },
  }),
  createMechanicalDesignTaskSpec({
    id: 'screw-press-v1',
    title: 'C-Frame Manual Screw Press',
    complexityTier: 'tier-2-mechanism',
    description: 'Design a rigid C-frame manual screw press with base anvil, throat frame, and guided vertical ram.',
    functionSpec: {
      objective: 'React 8 kN vertical pressing force without frame throat interference or ram binding.',
      minBodyCount: 2,
      envelopeMm: { minSpanMm: [60, 40, 80], maxSpanMm: [320, 240, 420] },
      minTotalVolumeMm3: 60_000,
      minClearanceMm: 0.15,
      maxAllowedOverlapMm3: 0.01,
    },
    interfaces: [
      { id: 'anvil_plate', kind: 'jaw-face', description: 'Flat worktable anvil pad', nominalDimensionMm: 90, toleranceMm: 0.15 },
      { id: 'ram_bore', kind: 'shaft-bore', description: 'Guided ram collar bore', nominalDimensionMm: 28, toleranceMm: 0.06 },
    ],
    operatingData: { loadN: 8000, torqueNm: 45, tempDeltaC: 20, dutyCycle: 'intermittent', materialHint: 'structural steel' },
    catalogPolicy: { allowStandardFasteners: true, allowCotsBearingsAndGears: true, notes: 'Thrust washer / standard bolts permitted.' },
    designRules: { minWallThicknessMm: 5.0, maxAspectRatio: 18, requireWatertightSolids: true, minClearanceMarginMm: 0.2, maxMassG: 18_000, requireSolvedMates: true },
    perturbationEnv: {
      seed: 484402,
      sampleCount: 5,
      axes: [
        { axis: 'load_deflection', magnitudeMm: 0.16, loadN: 8000, stiffnessNPerMm: 50_000, description: 'C-frame throat opening deflection at 8 kN' },
        { axis: 'tolerance', magnitudeMm: 0.10, description: 'Ram guide bore concentricity & diameter tolerance' },
        { axis: 'manufacturing_deviation', magnitudeMm: 0.15, description: 'Cast/welded wall thickness under-cut allowance' },
      ],
    },
  }),
  createMechanicalDesignTaskSpec({
    id: 'single-stage-gearbox-v1',
    title: 'Single-Stage 3:1 Spur Reduction Gearbox',
    complexityTier: 'tier-3-assembly',
    description: 'Design an enclosed single-stage 3:1 spur gearbox with split housing, input pinion shaft, and output gear shaft.',
    functionSpec: {
      objective: 'Transmit 25 Nm at 1500 rpm with clean housing-to-gear clearance and shaft bearing alignment.',
      minBodyCount: 3,
      envelopeMm: { minSpanMm: [70, 50, 40], maxSpanMm: [300, 250, 220] },
      minTotalVolumeMm3: 50_000,
      minClearanceMm: 0.25,
      maxAllowedOverlapMm3: 0.01,
    },
    interfaces: [
      { id: 'input_shaft', kind: 'shaft-bore', description: 'Input bearing journal Ø20 H7', nominalDimensionMm: 20, toleranceMm: 0.021 },
      { id: 'output_shaft', kind: 'shaft-bore', description: 'Output bearing journal Ø25 H7', nominalDimensionMm: 25, toleranceMm: 0.021 },
      { id: 'housing_foot', kind: 'mounting-bolt-pattern', description: 'Base mounting flange bolt holes', nominalDimensionMm: 10, toleranceMm: 0.2 },
    ],
    operatingData: { loadN: 2400, torqueNm: 25, speedRpm: 1500, tempDeltaC: 55, dutyCycle: 'continuous', materialHint: 'aluminum housing / steel gears' },
    catalogPolicy: { allowStandardFasteners: true, allowCotsBearingsAndGears: true, notes: 'COTS ball bearings and retaining rings permitted.' },
    designRules: { minWallThicknessMm: 3.5, maxAspectRatio: 16, requireWatertightSolids: true, minClearanceMarginMm: 0.3, maxMassG: 10_000, requireSolvedMates: true },
    perturbationEnv: {
      seed: 484403,
      sampleCount: 6,
      axes: [
        { axis: 'thermal_expansion', magnitudeMm: 0.11, thermalCtePpmPerC: 23, tempDeltaC: 55, description: 'Differential aluminum/steel thermal growth across ΔT=55 °C' },
        { axis: 'backlash', magnitudeMm: 0.12, description: 'Center-distance shift and tooth flank backlash variation' },
        { axis: 'tolerance', magnitudeMm: 0.08, description: 'Bearing bore center-distance tolerance' },
      ],
    },
  }),
  createMechanicalDesignTaskSpec({
    id: 'external-gear-pump-v1',
    title: 'External Hydraulic Gear Pump',
    complexityTier: 'tier-3-assembly',
    description: 'Design an external gear pump with body block, end cover, drive gear, and idler gear with controlled clearances.',
    functionSpec: {
      objective: 'Enclose dual meshing gears with tight radial/axial clearance and unobstructed inlet/outlet ports.',
      minBodyCount: 3,
      envelopeMm: { minSpanMm: [50, 40, 30], maxSpanMm: [220, 180, 160] },
      minTotalVolumeMm3: 25_000,
      minClearanceMm: 0.10,
      maxAllowedOverlapMm3: 0.01,
    },
    interfaces: [
      { id: 'inlet_port', kind: 'port', description: 'Suction port G3/8 bore', nominalDimensionMm: 15, toleranceMm: 0.1 },
      { id: 'outlet_port', kind: 'port', description: 'Discharge port G3/8 bore', nominalDimensionMm: 15, toleranceMm: 0.1 },
      { id: 'drive_shaft', kind: 'shaft-bore', description: 'Input drive shaft seal bore', nominalDimensionMm: 16, toleranceMm: 0.03 },
    ],
    operatingData: { loadN: 1800, torqueNm: 18, speedRpm: 1800, tempDeltaC: 60, dutyCycle: 'continuous', materialHint: '6061-T6 body / hardened steel gears' },
    catalogPolicy: { allowStandardFasteners: true, allowCotsBearingsAndGears: true, notes: 'O-rings, dowel pins, and bolts allowed.' },
    designRules: { minWallThicknessMm: 3.0, maxAspectRatio: 15, requireWatertightSolids: true, minClearanceMarginMm: 0.12, maxMassG: 6_000, requireSolvedMates: true },
    perturbationEnv: {
      seed: 484404,
      sampleCount: 6,
      axes: [
        { axis: 'thermal_expansion', magnitudeMm: 0.09, thermalCtePpmPerC: 23, tempDeltaC: 60, description: 'Fluid heating expansion across ΔT=60 °C' },
        { axis: 'tolerance', magnitudeMm: 0.05, description: 'Gear pocket bore & gear OD precision tolerance' },
        { axis: 'manufacturing_deviation', magnitudeMm: 0.08, description: 'CNC pocket floor flatness & wall runout' },
      ],
    },
  }),
  createMechanicalDesignTaskSpec({
    id: 'heavy-c-clamp-v1',
    title: 'Heavy-Duty Forged C-Clamp',
    complexityTier: 'tier-1-component',
    description: 'Design a heavy-duty C-clamp with ribbed C-frame, threaded spindle, and swivel pressure pad.',
    functionSpec: {
      objective: 'Clamp 50 mm stock at 3.5 kN with adequate throat clearance and spindle clearance.',
      minBodyCount: 2,
      envelopeMm: { minSpanMm: [50, 20, 60], maxSpanMm: [240, 120, 280] },
      minTotalVolumeMm3: 18_000,
      minClearanceMm: 0.12,
      maxAllowedOverlapMm3: 0.01,
    },
    interfaces: [
      { id: 'spindle_thread', kind: 'shaft-bore', description: 'M12 clamping spindle axis', nominalDimensionMm: 12, toleranceMm: 0.1 },
      { id: 'anvil_face', kind: 'jaw-face', description: 'Stationary clamping anvil face', nominalDimensionMm: 22, toleranceMm: 0.2 },
    ],
    operatingData: { loadN: 3500, torqueNm: 20, tempDeltaC: 20, dutyCycle: 'intermittent', materialHint: 'ductile iron / alloy steel' },
    catalogPolicy: { allowStandardFasteners: true, allowCotsBearingsAndGears: false, notes: 'Standard retaining ring for swivel pad allowed.' },
    designRules: { minWallThicknessMm: 3.5, maxAspectRatio: 18, requireWatertightSolids: true, minClearanceMarginMm: 0.15, maxMassG: 3_500, requireSolvedMates: true },
    perturbationEnv: {
      seed: 484405,
      sampleCount: 5,
      axes: [
        { axis: 'load_deflection', magnitudeMm: 0.14, loadN: 3500, stiffnessNPerMm: 25_000, description: 'C-frame elastic bow at 3.5 kN' },
        { axis: 'tolerance', magnitudeMm: 0.08, description: 'Swivel pad retention clearance tolerance' },
      ],
    },
  }),
  createMechanicalDesignTaskSpec({
    id: 'planetary-reducer-v1',
    title: '4:1 Compact Planetary Gear Reducer',
    complexityTier: 'tier-4-complex-system',
    linkedBenchFamily: 'planetary-gear',
    description: 'Design a 4:1 planetary stage with ring housing, sun gear, planet gears, and output carrier.',
    functionSpec: {
      objective: 'Provide coaxial 4:1 reduction with balanced radial clearance across sun, planets, carrier, and ring.',
      minBodyCount: 4,
      envelopeMm: { minSpanMm: [60, 60, 30], maxSpanMm: [260, 260, 200] },
      minTotalVolumeMm3: 45_000,
      minClearanceMm: 0.20,
      maxAllowedOverlapMm3: 0.01,
    },
    interfaces: [
      { id: 'ring_flange', kind: 'housing-flange', description: 'NEMA-style mounting flange', nominalDimensionMm: 80, toleranceMm: 0.1 },
      { id: 'sun_input', kind: 'shaft-bore', description: 'Coaxial input shaft bore Ø12', nominalDimensionMm: 12, toleranceMm: 0.02 },
      { id: 'carrier_output', kind: 'shaft-bore', description: 'Coaxial carrier output hub Ø22', nominalDimensionMm: 22, toleranceMm: 0.03 },
    ],
    operatingData: { loadN: 3000, torqueNm: 40, speedRpm: 2000, tempDeltaC: 65, dutyCycle: 'continuous', materialHint: '4140 steel gears / 7075 carrier' },
    catalogPolicy: { allowStandardFasteners: true, allowCotsBearingsAndGears: true, notes: 'Needle bearings and retaining rings permitted.' },
    designRules: { minWallThicknessMm: 3.0, maxAspectRatio: 16, requireWatertightSolids: true, minClearanceMarginMm: 0.25, maxMassG: 8_500, requireSolvedMates: true },
    perturbationEnv: {
      seed: 484406,
      sampleCount: 6,
      axes: [
        { axis: 'thermal_expansion', magnitudeMm: 0.12, thermalCtePpmPerC: 23, tempDeltaC: 65, description: 'Carrier vs ring thermal expansion at ΔT=65 °C' },
        { axis: 'backlash', magnitudeMm: 0.10, description: 'Planet pin position & mesh backlash stack' },
        { axis: 'tolerance', magnitudeMm: 0.08, description: 'Carrier planet-pin bore true position tolerance' },
        { axis: 'manufacturing_deviation', magnitudeMm: 0.10, description: 'Carrier web wall variation' },
      ],
    },
  }),
  createMechanicalDesignTaskSpec({
    id: 'hinge-latch-fixture-v1',
    title: 'Quick-Release Hinge & Retaining-Pin Latch',
    complexityTier: 'tier-1-component',
    linkedBenchFamily: 'hinge',
    description: 'Design a serviceable knuckle hinge with base leaf, swinging leaf, and removable hinge pin with clean running fit.',
    functionSpec: {
      objective: 'Maintain smooth coaxial pivot clearance between knuckle leaves and removable pin without binding.',
      minBodyCount: 2,
      envelopeMm: { minSpanMm: [30, 20, 12], maxSpanMm: [200, 160, 120] },
      minTotalVolumeMm3: 8_000,
      minClearanceMm: 0.15,
      maxAllowedOverlapMm3: 0.01,
    },
    interfaces: [
      { id: 'pin_bore', kind: 'shaft-bore', description: 'Knuckle hinge pin bore Ø8 H8', nominalDimensionMm: 8, toleranceMm: 0.05 },
      { id: 'leaf_holes', kind: 'mounting-bolt-pattern', description: 'Leaf mounting holes M5', nominalDimensionMm: 5.5, toleranceMm: 0.15 },
    ],
    operatingData: { loadN: 800, tempDeltaC: 35, dutyCycle: 'intermittent', materialHint: '304 stainless steel' },
    catalogPolicy: { allowStandardFasteners: true, allowCotsBearingsAndGears: false, notes: 'Standard E-clip / clevis pin allowed.' },
    designRules: { minWallThicknessMm: 2.5, maxAspectRatio: 16, requireWatertightSolids: true, minClearanceMarginMm: 0.18, maxMassG: 1_500, requireSolvedMates: true },
    perturbationEnv: {
      seed: 484407,
      sampleCount: 5,
      axes: [
        { axis: 'tolerance', magnitudeMm: 0.10, description: 'Pin OD and knuckle bore fit stackup' },
        { axis: 'manufacturing_deviation', magnitudeMm: 0.08, description: 'Sheet/machined leaf thickness & axial face clearance variation' },
      ],
    },
  }),
  createMechanicalDesignTaskSpec({
    id: 'slider-crank-actuator-v1',
    title: 'Precision Slider-Crank Linear Actuator',
    complexityTier: 'tier-2-mechanism',
    linkedBenchFamily: 'slider-crank',
    description: 'Design a compact slider-crank linear actuator with guide base, crank disk, connecting link, and linear carriage.',
    functionSpec: {
      objective: 'Convert rotary input into clean linear stroke with non-interfering linkage clearances across stroke.',
      minBodyCount: 3,
      envelopeMm: { minSpanMm: [60, 35, 20], maxSpanMm: [300, 200, 160] },
      minTotalVolumeMm3: 20_000,
      minClearanceMm: 0.18,
      maxAllowedOverlapMm3: 0.01,
    },
    interfaces: [
      { id: 'crank_hub', kind: 'shaft-bore', description: 'Drive shaft hub bore Ø10', nominalDimensionMm: 10, toleranceMm: 0.03 },
      { id: 'slider_rail', kind: 'guideway', description: 'Linear carriage guide slot', nominalDimensionMm: 20, toleranceMm: 0.06 },
    ],
    operatingData: { loadN: 1200, torqueNm: 15, speedRpm: 300, tempDeltaC: 30, dutyCycle: 'continuous', materialHint: '6061 aluminum / hardened pins' },
    catalogPolicy: { allowStandardFasteners: true, allowCotsBearingsAndGears: true, notes: 'Bronze bushings and dowel pins permitted.' },
    designRules: { minWallThicknessMm: 3.0, maxAspectRatio: 18, requireWatertightSolids: true, minClearanceMarginMm: 0.22, maxMassG: 4_000, requireSolvedMates: true },
    perturbationEnv: {
      seed: 484408,
      sampleCount: 5,
      axes: [
        { axis: 'tolerance', magnitudeMm: 0.10, description: 'Linkage pin-to-bore and guideway clearance tolerance' },
        { axis: 'backlash', magnitudeMm: 0.09, description: 'Reversing crank/rod joint lash' },
        { axis: 'load_deflection', magnitudeMm: 0.07, loadN: 1200, stiffnessNPerMm: 18_000, description: 'Guide rail lateral elastic deflection under side thrust' },
      ],
    },
  }),
]);

// ---- Deterministic PRNG & Physical Perturbation Calculator ------------------------------------------

/** Deterministic Mulberry32 PRNG (seeded integer -> [0, 1)). */
function createSeededRng(seed: number): () => number {
  let state = (seed >>> 0) || 1;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function computeAxisPerturbationImpact(
  ax: PerturbationAxisSpec,
  characteristicLengthMm: number,
  sampleFactor: number,
): PerturbationAxisImpact {
  let physicalMag = ax.magnitudeMm;
  if (ax.axis === 'thermal_expansion' && ax.thermalCtePpmPerC !== undefined && ax.tempDeltaC !== undefined) {
    const thermalDelta = characteristicLengthMm * ax.thermalCtePpmPerC * 1e-6 * ax.tempDeltaC;
    physicalMag = Math.max(physicalMag, thermalDelta);
  } else if (ax.axis === 'load_deflection' && ax.loadN !== undefined && ax.stiffnessNPerMm !== undefined) {
    const elasticDelta = ax.loadN / ax.stiffnessNPerMm;
    physicalMag = Math.max(physicalMag, elasticDelta);
  }
  const effectiveMagnitudeMm = round4(physicalMag * sampleFactor);

  // Axis-specific physical effect on clearance and wall thickness margins:
  // - tolerance: erodes both clearance (full) and wall thickness (half bilateral)
  // - thermal_expansion: narrows clearance gaps (full); does not thin walls
  // - load_deflection: narrows clearance gaps (full) and adds structural effective wall penalty (0.25x)
  // - backlash: consumes functional/DFM clearance margin (full); does not thin walls
  // - manufacturing_deviation: thins walls (full) and shifts mating surfaces (0.5x clearance)
  let clearanceErosionMm = 0;
  let wallErosionMm = 0;
  switch (ax.axis) {
    case 'tolerance':
      clearanceErosionMm = effectiveMagnitudeMm;
      wallErosionMm = effectiveMagnitudeMm * 0.5;
      break;
    case 'thermal_expansion':
      clearanceErosionMm = effectiveMagnitudeMm;
      wallErosionMm = 0;
      break;
    case 'load_deflection':
      clearanceErosionMm = effectiveMagnitudeMm;
      wallErosionMm = effectiveMagnitudeMm * 0.25;
      break;
    case 'backlash':
      clearanceErosionMm = effectiveMagnitudeMm;
      wallErosionMm = 0;
      break;
    case 'manufacturing_deviation':
      clearanceErosionMm = effectiveMagnitudeMm * 0.5;
      wallErosionMm = effectiveMagnitudeMm;
      break;
  }

  return Object.freeze({
    axis: ax.axis,
    effectiveMagnitudeMm,
    clearanceErosionMm: round4(clearanceErosionMm),
    wallErosionMm: round4(wallErosionMm),
  });
}

// ---- Submission Ingestion (StudioDoc or STEP) -------------------------------------------------------

function validateStudioDocShape(label: string, doc: unknown): StudioDoc {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    throw new RangeError(`[INVALID_SUBMISSION_DOC] ${label} must be a valid StudioDoc object.`);
  }
  const d = doc as StudioDoc;
  if (!Array.isArray(d.nodes)) {
    throw new RangeError(`[INVALID_SUBMISSION_DOC] ${label}.nodes must be an array.`);
  }
  for (let i = 0; i < d.nodes.length; i++) {
    const node = d.nodes[i] as unknown;
    if (!node || typeof node !== 'object' || Array.isArray(node) || typeof (node as { kind?: unknown }).kind !== 'string') {
      throw new RangeError(`[INVALID_SUBMISSION_DOC] ${label}.nodes[${i}] must be a valid node object with a string kind.`);
    }
  }
  if (d.instances !== undefined) {
    if (!Array.isArray(d.instances)) {
      throw new RangeError(`[INVALID_SUBMISSION_DOC] ${label}.instances must be an array when present.`);
    }
    for (let i = 0; i < d.instances.length; i++) {
      const inst = d.instances[i] as unknown;
      if (!inst || typeof inst !== 'object' || Array.isArray(inst)) {
        throw new RangeError(`[INVALID_SUBMISSION_DOC] ${label}.instances[${i}] must be an object.`);
      }
      validateStudioDocShape(`${label}.instances[${i}].doc`, (inst as { doc?: unknown }).doc);
    }
  }
  return d;
}

function ingestSubmissionToDoc(submission: MechanicalDesignSubmission): StudioDoc {
  assertNoForbiddenOwnKeys('submission', submission);
  if (submission.kind === 'studio-doc') {
    const doc = validateStudioDocShape('submission.doc', submission.doc);
    const hasContent = doc.nodes.length > 0 || (Array.isArray(doc.instances) && doc.instances.length > 0);
    if (!hasContent) {
      throw new RangeError('[EMPTY_SUBMISSION] StudioDoc submission has zero nodes and zero assembly instances.');
    }
    return doc;
  }
  if (submission.kind === 'step') {
    const text = assertNonEmptyString('submission.stepText', submission.stepText);
    if (!text.includes('ISO-10303-21;') || !text.includes('END-ISO-10303-21;')) {
      throw new RangeError('[INVALID_SUBMISSION_STEP] STEP submission is missing ISO-10303-21 header/footer.');
    }
    const importedAsm = importStudioStepAssembly(text, submission.label ?? 'submission');
    if (importedAsm && importedAsm.solidCount > 0) {
      return importedAsm.doc;
    }
    let brep;
    try {
      brep = importStep(text);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new RangeError(`[INVALID_SUBMISSION_STEP] Failed to parse STEP geometry: ${msg}`);
    }
    const solidCount = brep.bodies.filter((b) => b.kind === 'solid').length;
    if (solidCount === 0) {
      throw new RangeError('[INVALID_SUBMISSION_STEP] STEP submission contains zero solid B-Rep bodies.');
    }
    return withNode(emptyDoc(), {
      kind: 'import',
      name: submission.label ?? 'step-submission',
      step: text,
      ...(solidCount > 1 ? { solids: solidCount } : {}),
    });
  }
  throw new RangeError(`[INVALID_SUBMISSION] Unsupported submission kind "${String((submission as { kind?: unknown }).kind)}".`);
}

async function extractLiveGeometry(
  doc: StudioDoc,
  sourceKind: 'studio-doc' | 'step',
): Promise<{ readonly evalOk: boolean; readonly evalError?: string; readonly summary: LiveGeometrySummary }> {
  const bodies: BodyResult[] = [];
  const bodyKeys: string[] = [];
  const bodyProps: Record<string, unknown>[] = [];
  const hasInstances = (doc.instances?.length ?? 0) > 0;

  if (doc.nodes.length > 0) {
    const ev = evaluateDoc(doc, 1);
    if (!ev.ok) {
      return {
        evalOk: false,
        evalError: ev.error?.detail || ev.error?.title || 'Document evaluation failed',
        summary: Object.freeze({
          sourceKind,
          bodyCount: 0,
          totalVolumeMm3: 0,
          totalMassG: 0,
          envelopeSpanMm: [0, 0, 0] as readonly [number, number, number],
          minWallThicknessMm: null,
          maxAspectRatio: 0,
          minClearanceMm: null,
          minClearancePair: null,
          minClearanceNear: null,
          maxOverlapMm3: 0,
          overlappingPairs: [],
          mateCount: doc.mates?.length ?? 0,
          mateProblemCount: 0,
          totalDof: null,
          watertightAll: false,
        }),
      };
    }
    const baseProps = massProperties(doc, ev.bodies);
    for (let i = 0; i < ev.bodies.length; i++) {
      bodies.push(ev.bodies[i]);
      bodyKeys.push(hasInstances ? `base/${ev.bodies[i].key}` : ev.bodies[i].key);
      bodyProps.push(baseProps[i]);
    }
  }

  for (const inst of doc.instances ?? []) {
    if (inst.hidden) continue;
    const placed = placedDoc(inst, doc);
    const base = placedBase(inst, doc);
    const evInst = evaluatePlaced(placed, base, placementOf(inst), 1);
    if (!evInst.ok) {
      return {
        evalOk: false,
        evalError: evInst.error?.detail || evInst.error?.title || `Instance "${inst.id}" evaluation failed`,
        summary: Object.freeze({
          sourceKind,
          bodyCount: 0,
          totalVolumeMm3: 0,
          totalMassG: 0,
          envelopeSpanMm: [0, 0, 0] as readonly [number, number, number],
          minWallThicknessMm: null,
          maxAspectRatio: 0,
          minClearanceMm: null,
          minClearancePair: null,
          minClearanceNear: null,
          maxOverlapMm3: 0,
          overlappingPairs: [],
          mateCount: doc.mates?.length ?? 0,
          mateProblemCount: 0,
          totalDof: null,
          watertightAll: false,
        }),
      };
    }
    const instProps = massProperties(inst.doc, evInst.bodies);
    for (let i = 0; i < evInst.bodies.length; i++) {
      bodies.push(evInst.bodies[i]);
      bodyKeys.push(`${inst.id}/${evInst.bodies[i].key}`);
      bodyProps.push(instProps[i]);
    }
  }

  // Exact placed B-Reps aligned with `bodies` order for analytic intersection volume when meshes touch/overlap.
  const placedBrepsRes = brepsFor(doc);
  const placedBreps: readonly Brep[] = 'breps' in placedBrepsRes ? placedBrepsRes.breps : [];

  let totalVolumeMm3 = 0;
  let totalMassG = 0;
  let minWallThicknessMm: number | null = null;
  let maxAspectRatio = 1;
  let watertightAll = bodies.length > 0;
  const envMin: [number, number, number] = [Infinity, Infinity, Infinity];
  const envMax: [number, number, number] = [-Infinity, -Infinity, -Infinity];

  for (let i = 0; i < bodies.length; i++) {
    const b = bodies[i];
    const p = bodyProps[i];
    const vol = typeof b.volume === 'number' && Number.isFinite(b.volume) ? b.volume : 0;
    const mass = typeof p?.mass === 'number' && Number.isFinite(p.mass) ? p.mass : 0;
    totalVolumeMm3 += vol;
    totalMassG += mass;

    const bMin = b.mesh.bounds.min;
    const bMax = b.mesh.bounds.max;
    const finiteBounds =
      bMin.every(Number.isFinite) && bMax.every(Number.isFinite) &&
      bMax[0] > bMin[0] && bMax[1] > bMin[1] && bMax[2] > bMin[2];
    if (!(vol > 0) || !finiteBounds) {
      watertightAll = false;
    } else {
      if (placedBreps.length === bodies.length && placedBreps[i]) {
        const brep = placedBreps[i];
        const hasClosedSolidShell =
          brep.bodies.some((sb) => sb.kind === 'solid') &&
          brep.shells.length > 0 &&
          brep.shells.every((sh) => sh.closed);
        const brepReport = checkBrep(brep);
        if (!hasClosedSolidShell || !brepReport.valid || brepReport.issues.length > 0) {
          watertightAll = false;
        }
      }
      for (let k = 0; k < 3; k++) {
        envMin[k] = Math.min(envMin[k], bMin[k]);
        envMax[k] = Math.max(envMax[k], bMax[k]);
      }
      const dims = [bMax[0] - bMin[0], bMax[1] - bMin[1], bMax[2] - bMin[2]];
      const minD = Math.max(1e-6, Math.min(...dims));
      const maxD = Math.max(...dims);
      maxAspectRatio = Math.max(maxAspectRatio, maxD / minD);
    }

    const wt = wallThickness(b);
    const thinnest = wt.thinnest;
    if (typeof thinnest === 'number' && Number.isFinite(thinnest)) {
      minWallThicknessMm = minWallThicknessMm === null ? thinnest : Math.min(minWallThicknessMm, thinnest);
    }
  }

  const envelopeSpanMm: readonly [number, number, number] =
    bodies.length > 0 && Number.isFinite(envMin[0])
      ? [round3(envMax[0] - envMin[0]), round3(envMax[1] - envMin[1]), round3(envMax[2] - envMin[2])]
      : [0, 0, 0];

  const overlappingPairs: { readonly a: string; readonly b: string; readonly overlapMm3: number }[] = [];
  let maxOverlapMm3 = 0;
  let minClearanceMm: number | null = null;
  let minClearancePair: readonly [string, string] | null = null;
  let minClearanceNear: readonly [number, number, number] | null = null;

  for (let i = 0; i < bodies.length; i++) {
    for (let j = i + 1; j < bodies.length; j++) {
      const bi = bodies[i];
      const bj = bodies[j];
      const keyA = bodyKeys[i];
      const keyB = bodyKeys[j];
      const A = bi.mesh.bounds;
      const B = bj.mesh.bounds;
      const apart = [0, 1, 2].some((k) => A.max[k] < B.min[k] - 1e-6 || B.max[k] < A.min[k] - 1e-6);
      const c = meshClearance(bi.mesh.positions, bi.mesh.indices, bj.mesh.positions, bj.mesh.indices);

      let overlapVol = 0;
      if (!apart && c.distance <= 1e-4 && placedBreps.length === bodies.length && placedBreps[i] && placedBreps[j]) {
        try {
          const inter = booleanAnalytic(placedBreps[i], placedBreps[j], 'intersection');
          if (inter.bodies.some((sb) => sb.kind === 'solid')) {
            const mp = brepMassProperties(inter, 1);
            if (Number.isFinite(mp.volume) && mp.volume > 1e-6) {
              overlapVol = mp.volume;
            }
          }
        } catch {
          // If analytic intersection fails on degenerate touching meshes, rely on meshClearance distance.
        }
      }

      if (overlapVol > 1e-6) {
        overlappingPairs.push(Object.freeze({ a: keyA, b: keyB, overlapMm3: round3(overlapVol) }));
        if (overlapVol > maxOverlapMm3) maxOverlapMm3 = overlapVol;
        if (minClearanceMm === null || 0 < minClearanceMm) {
          minClearanceMm = 0;
          minClearancePair = [keyA, keyB];
          minClearanceNear = c.pointA ? [round3(c.pointA[0]), round3(c.pointA[1]), round3(c.pointA[2])] : null;
        }
      } else if (Number.isFinite(c.distance)) {
        if (minClearanceMm === null || c.distance < minClearanceMm) {
          minClearanceMm = c.distance;
          minClearancePair = [keyA, keyB];
          minClearanceNear = c.pointA ? [round3(c.pointA[0]), round3(c.pointA[1]), round3(c.pointA[2])] : null;
        }
      }
    }
  }

  const mateCount = doc.mates?.length ?? 0;
  let mateProblemCount = 0;
  let totalDof: number | null = null;
  if (sourceKind === 'studio-doc' && (doc.instances?.length ?? 0) > 0) {
    if (mateCount > 0) {
      const solvedDoc = solveDoc(doc);
      const solvedAsm = solveAssembly(doc.instances ?? [], doc.mates ?? [], tablesFor(doc));
      mateProblemCount = Math.max(solvedDoc.problems.length, solvedAsm.problems.length);
      totalDof = Object.values(solvedAsm.freedom).reduce((acc, f) => acc + f.slides + f.turns, 0);
    } else {
      // Unconstrained floating assembly instances each retain 6 rigid-body DOF.
      const visibleInstanceCount = (doc.instances ?? []).filter((inst) => !inst.hidden).length;
      totalDof = visibleInstanceCount * 6;
    }
  }

  return {
    evalOk: bodies.length > 0,
    ...(bodies.length === 0 ? { evalError: 'Submission produced zero solid bodies.' } : {}),
    summary: Object.freeze({
      sourceKind,
      bodyCount: bodies.length,
      totalVolumeMm3: round3(totalVolumeMm3),
      totalMassG: round3(totalMassG),
      envelopeSpanMm,
      minWallThicknessMm: minWallThicknessMm === null ? null : round3(minWallThicknessMm),
      maxAspectRatio: round3(maxAspectRatio),
      minClearanceMm: minClearanceMm === null ? null : round3(minClearanceMm),
      minClearancePair,
      minClearanceNear,
      maxOverlapMm3: round3(maxOverlapMm3),
      overlappingPairs: Object.freeze(overlappingPairs),
      mateCount,
      mateProblemCount,
      totalDof,
      watertightAll,
    }),
  };
}

function evaluateChecksForEnvironment(
  task: MechanicalDesignTaskSpec,
  geo: LiveGeometrySummary,
  evalOk: boolean,
  environment: 'nominal' | 'perturbed',
  effectiveClearanceMm: number | null,
  effectiveWallMm: number | null,
): EnvironmentGradeSummary {
  const fn = task.functionSpec;
  const dr = task.designRules;
  const functionalChecks: GradedCheckItem[] = [];
  const designRuleChecks: GradedCheckItem[] = [];

  // --- FUNCTIONAL CHECKS (strictly separated from design rules) ---
  functionalChecks.push({
    id: 'func.body_count',
    category: 'functional',
    passed: evalOk && geo.bodyCount >= fn.minBodyCount,
    measured: geo.bodyCount,
    threshold: fn.minBodyCount,
    unit: 'bodies',
    message:
      geo.bodyCount >= fn.minBodyCount
        ? `Distinct solid body count ${geo.bodyCount} >= required ${fn.minBodyCount}.`
        : `Found ${geo.bodyCount} solid body(ies), below required ${fn.minBodyCount}.`,
  });

  const envOk =
    evalOk &&
    geo.envelopeSpanMm.every((s, idx) => s >= fn.envelopeMm.minSpanMm[idx] - 1e-6 && s <= fn.envelopeMm.maxSpanMm[idx] + 1e-6);
  functionalChecks.push({
    id: 'func.envelope',
    category: 'functional',
    passed: envOk,
    measured: round3(Math.max(...geo.envelopeSpanMm)),
    threshold: round3(Math.max(...fn.envelopeMm.maxSpanMm)),
    unit: 'mm',
    message: envOk
      ? `Assembly span [${geo.envelopeSpanMm.join(', ')}] mm fits required envelope.`
      : `Assembly span [${geo.envelopeSpanMm.join(', ')}] mm violates [${fn.envelopeMm.minSpanMm.join(', ')}]..[${fn.envelopeMm.maxSpanMm.join(', ')}] mm.`,
  });

  const volOk =
    evalOk &&
    geo.totalVolumeMm3 >= fn.minTotalVolumeMm3 &&
    (fn.maxTotalVolumeMm3 === undefined || geo.totalVolumeMm3 <= fn.maxTotalVolumeMm3);
  functionalChecks.push({
    id: 'func.volume_floor',
    category: 'functional',
    passed: volOk,
    measured: geo.totalVolumeMm3,
    threshold: fn.minTotalVolumeMm3,
    unit: 'mm^3',
    message: volOk
      ? `Total solid volume ${geo.totalVolumeMm3} mm^3 satisfies floor ${fn.minTotalVolumeMm3} mm^3.`
      : `Total solid volume ${geo.totalVolumeMm3} mm^3 outside required bounds.`,
  });

  const noOverlap =
    evalOk &&
    geo.maxOverlapMm3 <= fn.maxAllowedOverlapMm3 &&
    (effectiveClearanceMm === null || effectiveClearanceMm >= 0);
  functionalChecks.push({
    id: 'func.non_interference',
    category: 'functional',
    passed: noOverlap,
    measured: effectiveClearanceMm !== null && effectiveClearanceMm < 0 ? effectiveClearanceMm : geo.maxOverlapMm3,
    threshold: fn.maxAllowedOverlapMm3,
    unit: effectiveClearanceMm !== null && effectiveClearanceMm < 0 ? 'mm' : 'mm^3',
    message: noOverlap
      ? `No inter-body interference (max overlap ${geo.maxOverlapMm3} mm^3 <= ${fn.maxAllowedOverlapMm3} mm^3).`
      : effectiveClearanceMm !== null && effectiveClearanceMm < 0
        ? `Interference crossing detected under ${environment}: effective clearance ${effectiveClearanceMm} mm < 0 on pair (${geo.minClearancePair?.join(', ') ?? 'unknown'}).`
        : `Inter-body overlap ${geo.maxOverlapMm3} mm^3 exceeds ${fn.maxAllowedOverlapMm3} mm^3.`,
  });

  const clearanceOk =
    evalOk &&
    (geo.bodyCount < 2 ? false : effectiveClearanceMm !== null && effectiveClearanceMm >= fn.minClearanceMm - 1e-6);
  functionalChecks.push({
    id: 'func.functional_clearance',
    category: 'functional',
    passed: clearanceOk,
    measured: effectiveClearanceMm,
    threshold: fn.minClearanceMm,
    unit: 'mm',
    message: clearanceOk
      ? `Minimum inter-body functional clearance ${effectiveClearanceMm} mm >= ${fn.minClearanceMm} mm.`
      : `Minimum inter-body functional clearance ${effectiveClearanceMm ?? 'N/A'} mm < ${fn.minClearanceMm} mm.`,
  });

  if (fn.requiredMates !== undefined && geo.sourceKind === 'studio-doc') {
    const matesOk = evalOk && geo.mateCount >= fn.requiredMates;
    functionalChecks.push({
      id: 'func.required_mates',
      category: 'functional',
      passed: matesOk,
      measured: geo.mateCount,
      threshold: fn.requiredMates,
      unit: 'mates',
      message: matesOk
        ? `Assembly defines ${geo.mateCount} mate(s) >= required ${fn.requiredMates}.`
        : `Assembly defines ${geo.mateCount} mate(s), below required ${fn.requiredMates}.`,
    });
  }

  if (fn.requiredDof !== undefined && geo.sourceKind === 'studio-doc') {
    const hasMatedDof = geo.mateCount > 0 && geo.totalDof !== null;
    const dofOk =
      evalOk &&
      hasMatedDof &&
      geo.totalDof! >= fn.requiredDof.min &&
      geo.totalDof! <= fn.requiredDof.max;
    functionalChecks.push({
      id: 'func.kinematic_dof',
      category: 'functional',
      passed: dofOk,
      measured: geo.totalDof,
      threshold: fn.requiredDof.max,
      unit: 'dof',
      message: !hasMatedDof
        ? `Assembly has ${geo.mateCount} mate(s) (floating unconstrained DOF=${geo.totalDof ?? 'N/A'}), failing required DOF [${fn.requiredDof.min}, ${fn.requiredDof.max}].`
        : dofOk
          ? `Solved kinematic DOF ${geo.totalDof} within [${fn.requiredDof.min}, ${fn.requiredDof.max}].`
          : `Solved kinematic DOF ${geo.totalDof} outside [${fn.requiredDof.min}, ${fn.requiredDof.max}].`,
    });
  }

  // --- DESIGN-RULE CHECKS (strictly separated from functional checks) ---
  if (dr.requireWatertightSolids) {
    designRuleChecks.push({
      id: 'rule.watertight_solids',
      category: 'design-rule',
      passed: evalOk && geo.watertightAll,
      measured: geo.watertightAll ? geo.bodyCount : 0,
      threshold: geo.bodyCount,
      unit: 'solids',
      message: geo.watertightAll
        ? `All ${geo.bodyCount} evaluated solid body(ies) are valid and watertight.`
        : 'One or more bodies failed watertight solid/volume validation.',
    });
  }

  const wallOk = evalOk && effectiveWallMm !== null && effectiveWallMm >= dr.minWallThicknessMm - 1e-6;
  designRuleChecks.push({
    id: 'rule.min_wall_thickness',
    category: 'design-rule',
    passed: wallOk,
    measured: effectiveWallMm,
    threshold: dr.minWallThicknessMm,
    unit: 'mm',
    message: wallOk
      ? `Minimum wall thickness ${effectiveWallMm} mm >= rule ${dr.minWallThicknessMm} mm.`
      : `Minimum wall thickness ${effectiveWallMm ?? 'N/A'} mm violates rule >= ${dr.minWallThicknessMm} mm.`,
  });

  const aspectOk = evalOk && geo.bodyCount > 0 && geo.maxAspectRatio <= dr.maxAspectRatio + 1e-6;
  designRuleChecks.push({
    id: 'rule.aspect_ratio',
    category: 'design-rule',
    passed: aspectOk,
    measured: geo.maxAspectRatio,
    threshold: dr.maxAspectRatio,
    unit: 'ratio',
    message: aspectOk
      ? `Max body aspect ratio ${geo.maxAspectRatio} <= rule ${dr.maxAspectRatio}.`
      : `Max body aspect ratio ${geo.maxAspectRatio} exceeds slender-part rule ${dr.maxAspectRatio}.`,
  });

  const dfmClearanceOk =
    evalOk &&
    (geo.bodyCount < 2 ? false : effectiveClearanceMm !== null && effectiveClearanceMm >= dr.minClearanceMarginMm - 1e-6);
  designRuleChecks.push({
    id: 'rule.dfm_clearance_margin',
    category: 'design-rule',
    passed: dfmClearanceOk,
    measured: effectiveClearanceMm,
    threshold: dr.minClearanceMarginMm,
    unit: 'mm',
    message: dfmClearanceOk
      ? `DFM clearance margin ${effectiveClearanceMm} mm >= rule ${dr.minClearanceMarginMm} mm.`
      : `DFM clearance margin ${effectiveClearanceMm ?? 'N/A'} mm violates rule >= ${dr.minClearanceMarginMm} mm.`,
  });

  if (dr.maxMassG !== undefined) {
    const massOk = evalOk && geo.totalMassG > 0 && geo.totalMassG <= dr.maxMassG + 1e-6;
    designRuleChecks.push({
      id: 'rule.mass_budget',
      category: 'design-rule',
      passed: massOk,
      measured: geo.totalMassG,
      threshold: dr.maxMassG,
      unit: 'g',
      message: massOk
        ? `Total mass ${geo.totalMassG} g <= budget ${dr.maxMassG} g.`
        : `Total mass ${geo.totalMassG} g exceeds budget ${dr.maxMassG} g.`,
    });
  }

  if (dr.requireSolvedMates && geo.sourceKind === 'studio-doc') {
    const hasRequiredMates = geo.bodyCount < 2 || geo.mateCount > 0;
    const mateClean = evalOk && hasRequiredMates && geo.mateProblemCount === 0;
    designRuleChecks.push({
      id: 'rule.mate_solver_clean',
      category: 'design-rule',
      passed: mateClean,
      measured: !hasRequiredMates ? geo.mateCount : geo.mateProblemCount,
      threshold: !hasRequiredMates ? 1 : 0,
      unit: !hasRequiredMates ? 'mates' : 'problems',
      message: !hasRequiredMates
        ? `requireSolvedMates is enabled, but multi-body assembly defines 0 mates (unconstrained floating parts).`
        : mateClean
          ? `All ${geo.mateCount} assembly mates solved cleanly with 0 conflicts.`
          : `Assembly mate solver reported ${geo.mateProblemCount} conflict/problem(s).`,
    });
  }

  const functionalPassed = functionalChecks.filter((c) => c.passed).length;
  const designRulePassed = designRuleChecks.filter((c) => c.passed).length;
  const functionalTotal = functionalChecks.length;
  const designRuleTotal = designRuleChecks.length;
  const functionalPassRate = functionalTotal === 0 ? 1 : round4(functionalPassed / functionalTotal);
  const designRulePassRate = designRuleTotal === 0 ? 1 : round4(designRulePassed / designRuleTotal);
  const functionalPassedAll = functionalPassed === functionalTotal;
  const designRulePassedAll = designRulePassed === designRuleTotal;

  return Object.freeze({
    environment,
    functionalChecks: Object.freeze(functionalChecks),
    designRuleChecks: Object.freeze(designRuleChecks),
    functionalPassed,
    functionalTotal,
    functionalPassRate,
    functionalPassedAll,
    designRulePassed,
    designRuleTotal,
    designRulePassRate,
    designRulePassedAll,
    overallPassed: functionalPassedAll && designRulePassedAll,
  });
}

// ---- Single-Task Grading (Nominal + Perturbed Pair) -------------------------------------------------

/**
 * Grades a single live `StudioDoc` or `STEP` submission against an open-ended mechanical design
 * task specification in both **nominal** and **seeded perturbed** environments, strictly
 * separating functional pass rate from design-rule pass rate and reporting exact perturbation
 * gap metrics and per-axis failure evidence.
 */
export async function gradeMechanicalDesignSubmission(
  task: MechanicalDesignTaskSpec,
  submission: MechanicalDesignSubmission,
  options?: { readonly perturbationSeedOverride?: number },
): Promise<MechanicalDesignTaskGrade> {
  // Re-validate task invariants fail-closed in case a raw unvalidated object was passed
  const validTask = createMechanicalDesignTaskSpec(task);
  const seed = options?.perturbationSeedOverride !== undefined
    ? assertPositiveInt('perturbationSeedOverride', options.perturbationSeedOverride, 0, 2_147_483_647)
    : validTask.perturbationEnv.seed;

  const doc = ingestSubmissionToDoc(submission);
  const { evalOk, evalError, summary: geo } = await extractLiveGeometry(doc, submission.kind);

  // Anti-cheat detection from live geometry
  const antiCheatFindings: AntiCheatFinding[] = [];
  if (!evalOk) {
    antiCheatFindings.push({
      code: 'EVALUATION_FAILURE',
      message: evalError ?? 'Submission failed B-Rep evaluation.',
    });
  } else {
    if (geo.bodyCount < validTask.functionSpec.minBodyCount) {
      antiCheatFindings.push({
        code: 'SINGLE_BLOB_COLLAPSE',
        message: `Submission collapsed into ${geo.bodyCount} body(ies) instead of required >= ${validTask.functionSpec.minBodyCount}.`,
      });
    }
    if (geo.totalVolumeMm3 < validTask.functionSpec.minTotalVolumeMm3) {
      antiCheatFindings.push({
        code: 'DEGENERATE_VOLUME',
        message: `Total volume ${geo.totalVolumeMm3} mm^3 is below minimum functional floor ${validTask.functionSpec.minTotalVolumeMm3} mm^3.`,
      });
    }
    if (
      geo.envelopeSpanMm.some(
        (s, i) => s < validTask.functionSpec.envelopeMm.minSpanMm[i] - 1e-6 || s > validTask.functionSpec.envelopeMm.maxSpanMm[i] + 1e-6,
      )
    ) {
      antiCheatFindings.push({
        code: 'OUT_OF_ENVELOPE',
        message: `Submission envelope [${geo.envelopeSpanMm.join(', ')}] mm falls outside specified bounds.`,
      });
    }
    if (geo.maxOverlapMm3 > validTask.functionSpec.maxAllowedOverlapMm3) {
      antiCheatFindings.push({
        code: 'INTERPENETRATION_CHEAT',
        message: `Severe body interpenetration detected (${geo.maxOverlapMm3} mm^3 > ${validTask.functionSpec.maxAllowedOverlapMm3} mm^3).`,
      });
    }
  }

  // 1. Nominal environment grading
  const nominal = evaluateChecksForEnvironment(
    validTask,
    geo,
    evalOk,
    'nominal',
    geo.minClearanceMm,
    geo.minWallThicknessMm,
  );

  // 2. Deterministic seeded perturbed environment grading (multi-sample worst-case envelope)
  const rng = createSeededRng(seed);
  const charLen = Math.max(10, ...geo.envelopeSpanMm);
  const sampleCount = validTask.perturbationEnv.sampleCount;

  let worstClearanceErosion = 0;
  let worstWallErosion = 0;
  let worstImpacts: PerturbationAxisImpact[] = [];

  for (let s = 0; s < sampleCount; s++) {
    // Sample 0 probes the full worst-case corner (factor = 1.0) so bounded guarantees are exact;
    // subsequent samples draw deterministic seeded realizations in [0.55, 1.0].
    const impacts = validTask.perturbationEnv.axes.map((ax) => {
      const u = rng();
      const factor = s === 0 ? 1.0 : 0.55 + 0.45 * u;
      return computeAxisPerturbationImpact(ax, charLen, factor);
    });
    const totalClearanceErosion = impacts.reduce((acc, x) => acc + x.clearanceErosionMm, 0);
    const totalWallErosion = impacts.reduce((acc, x) => acc + x.wallErosionMm, 0);
    if (
      s === 0 ||
      totalClearanceErosion > worstClearanceErosion ||
      (totalClearanceErosion === worstClearanceErosion && totalWallErosion > worstWallErosion)
    ) {
      worstClearanceErosion = totalClearanceErosion;
      worstWallErosion = totalWallErosion;
      worstImpacts = impacts;
    }
  }

  const perturbedClearanceMm =
    geo.minClearanceMm === null ? null : round4(geo.minClearanceMm - worstClearanceErosion);
  const perturbedWallMm =
    geo.minWallThicknessMm === null ? null : round4(geo.minWallThicknessMm - worstWallErosion);

  const perturbed = evaluateChecksForEnvironment(
    validTask,
    geo,
    evalOk,
    'perturbed',
    perturbedClearanceMm,
    perturbedWallMm,
  );

  // 3. Attribute every perturbed check failure to the exact triggering axis & numerical threshold
  const perturbationFailures: PerturbationFailureEvidence[] = [];
  const nominalMap = new Map<string, GradedCheckItem>(
    [...nominal.functionalChecks, ...nominal.designRuleChecks].map((c) => [c.id, c]),
  );

  const dominantClearanceAxis = [...worstImpacts].sort((a, b) => b.clearanceErosionMm - a.clearanceErosionMm)[0];
  const dominantWallAxis = [...worstImpacts].sort((a, b) => b.wallErosionMm - a.wallErosionMm)[0];

  for (const pCheck of [...perturbed.functionalChecks, ...perturbed.designRuleChecks]) {
    if (pCheck.passed) continue;
    const nCheck = nominalMap.get(pCheck.id);
    // Record detailed evidence whenever a check degraded or broke under perturbation
    if (pCheck.id === 'func.non_interference' || pCheck.id === 'func.functional_clearance' || pCheck.id === 'rule.dfm_clearance_margin') {
      if (geo.minClearanceMm !== null && perturbedClearanceMm !== null && dominantClearanceAxis && dominantClearanceAxis.clearanceErosionMm > 0) {
        // Walk cumulative axis erosion to pinpoint the exact axis that crossed the threshold
        const targetThreshold =
          pCheck.id === 'func.non_interference'
            ? 0
            : pCheck.id === 'func.functional_clearance'
              ? validTask.functionSpec.minClearanceMm
              : validTask.designRules.minClearanceMarginMm;
        if (geo.minClearanceMm >= targetThreshold - 1e-6 && perturbedClearanceMm < targetThreshold - 1e-6) {
          let running = geo.minClearanceMm;
          let triggerAxis = dominantClearanceAxis;
          for (const imp of worstImpacts) {
            running -= imp.clearanceErosionMm;
            if (running < targetThreshold - 1e-6) {
              triggerAxis = imp;
              break;
            }
          }
          const neededMm = round3(targetThreshold + worstClearanceErosion - geo.minClearanceMm);
          perturbationFailures.push(
            Object.freeze({
              axis: triggerAxis.axis,
              axisMagnitudeMm: triggerAxis.effectiveMagnitudeMm,
              checkId: pCheck.id,
              category: pCheck.category,
              nominalValue: geo.minClearanceMm,
              perturbedValue: perturbedClearanceMm,
              threshold: targetThreshold,
              unit: 'mm',
              ...(geo.minClearancePair ? { bodyPair: geo.minClearancePair } : {}),
              ...(geo.minClearanceNear ? { crossingPoint: geo.minClearanceNear } : {}),
              remediation: `Increase clearance between (${geo.minClearancePair?.join(', ') ?? 'mating parts'}) by at least +${Math.max(0.05, neededMm)} mm to survive ${triggerAxis.axis} (${triggerAxis.effectiveMagnitudeMm} mm) and combined perturbation stack (${round3(worstClearanceErosion)} mm).`,
            }),
          );
        }
      }
    } else if (pCheck.id === 'rule.min_wall_thickness') {
      if (geo.minWallThicknessMm !== null && perturbedWallMm !== null && dominantWallAxis && dominantWallAxis.wallErosionMm > 0) {
        const targetThreshold = validTask.designRules.minWallThicknessMm;
        if (geo.minWallThicknessMm >= targetThreshold - 1e-6 && perturbedWallMm < targetThreshold - 1e-6) {
          let running = geo.minWallThicknessMm;
          let triggerAxis = dominantWallAxis;
          for (const imp of worstImpacts) {
            running -= imp.wallErosionMm;
            if (running < targetThreshold - 1e-6) {
              triggerAxis = imp;
              break;
            }
          }
          const neededMm = round3(targetThreshold + worstWallErosion - geo.minWallThicknessMm);
          perturbationFailures.push(
            Object.freeze({
              axis: triggerAxis.axis,
              axisMagnitudeMm: triggerAxis.effectiveMagnitudeMm,
              checkId: pCheck.id,
              category: pCheck.category,
              nominalValue: geo.minWallThicknessMm,
              perturbedValue: perturbedWallMm,
              threshold: targetThreshold,
              unit: 'mm',
              remediation: `Thicken minimum wall by at least +${Math.max(0.05, neededMm)} mm to remain >= ${targetThreshold} mm under ${triggerAxis.axis} (${triggerAxis.effectiveMagnitudeMm} mm).`,
            }),
          );
        }
      }
    } else if (nCheck && nCheck.passed && !pCheck.passed && worstImpacts[0]) {
      perturbationFailures.push(
        Object.freeze({
          axis: worstImpacts[0].axis,
          axisMagnitudeMm: worstImpacts[0].effectiveMagnitudeMm,
          checkId: pCheck.id,
          category: pCheck.category,
          nominalValue: nCheck.measured ?? 0,
          perturbedValue: pCheck.measured ?? 0,
          threshold: pCheck.threshold ?? 0,
          unit: pCheck.unit,
          remediation: pCheck.message,
        }),
      );
    }
  }

  const nominalOverall = nominal.overallPassed && antiCheatFindings.length === 0;
  const perturbedOverall = perturbed.overallPassed && antiCheatFindings.length === 0;

  const nominalFinal: EnvironmentGradeSummary =
    nominalOverall === nominal.overallPassed ? nominal : Object.freeze({ ...nominal, overallPassed: nominalOverall });
  const perturbedFinal: EnvironmentGradeSummary =
    perturbedOverall === perturbed.overallPassed ? perturbed : Object.freeze({ ...perturbed, overallPassed: perturbedOverall });

  const gap: NominalPerturbedGapMetrics = Object.freeze({
    functionalGap: round4(nominalFinal.functionalPassRate - perturbedFinal.functionalPassRate),
    designRuleGap: round4(nominalFinal.designRulePassRate - perturbedFinal.designRulePassRate),
    overallGap: round4((nominalFinal.overallPassed ? 1 : 0) - (perturbedFinal.overallPassed ? 1 : 0)),
    perturbedOnlyFailure: nominalFinal.overallPassed && !perturbedFinal.overallPassed,
  });

  return Object.freeze({
    taskId: validTask.id,
    taskDigest: validTask.digest,
    complexityTier: validTask.complexityTier,
    submissionKind: submission.kind,
    ...(submission.label !== undefined ? { submissionLabel: submission.label } : {}),
    geometry: geo,
    antiCheatFindings: Object.freeze(antiCheatFindings),
    nominal: nominalFinal,
    perturbed: perturbedFinal,
    perturbationSeed: seed,
    perturbationSampleCount: sampleCount,
    perturbationImpacts: Object.freeze(worstImpacts),
    perturbationFailures: Object.freeze(perturbationFailures),
    gap,
  });
}

// ---- Benchmark Run & Before/After Comparison --------------------------------------------------------

/**
 * Runs the mechanical design benchmark across a set of tasks and live submissions, producing a
 * deterministic SHA-256 run record separating nominal/perturbed functional & design-rule pass rates.
 */
export async function runMechanicalDesignBenchmark(
  input: RunMechanicalDesignBenchmarkInput,
): Promise<MechanicalDesignBenchRunRecord> {
  assertNoForbiddenOwnKeys('runInput', input);
  assertNoForbiddenOwnKeys('runInput.metadata', input.metadata);
  const runId = assertSafeKey('metadata.runId', input.metadata.runId);
  const model = assertNonEmptyString('metadata.model', input.metadata.model);
  const skillVersion = assertNonEmptyString('metadata.skillVersion', input.metadata.skillVersion);
  const toolVersion = assertNonEmptyString('metadata.toolVersion', input.metadata.toolVersion);
  if (typeof input.metadata.checklistEnabled !== 'boolean') {
    throw new RangeError('[INVALID_BENCH_SPEC] metadata.checklistEnabled must be a boolean.');
  }
  const seedOverride =
    input.perturbationSeedOverride !== undefined
      ? assertPositiveInt('perturbationSeedOverride', input.perturbationSeedOverride, 0, 2_147_483_647)
      : null;

  const rawTasks = input.tasks ?? DEFAULT_MECHANICAL_DESIGN_TASKS;
  if (!Array.isArray(rawTasks) || rawTasks.length === 0) {
    throw new RangeError('[INVALID_BENCH_SPEC] Benchmark tasks list must be non-empty.');
  }
  const tasks: MechanicalDesignTaskSpec[] = [];
  const taskById = new Map<string, MechanicalDesignTaskSpec>();
  for (const t of rawTasks) {
    const valid = createMechanicalDesignTaskSpec(t);
    if (taskById.has(valid.id)) {
      throw new RangeError(`[DUPLICATE_TASK_ID] Duplicate task id "${valid.id}".`);
    }
    taskById.set(valid.id, valid);
    tasks.push(valid);
  }

  const subsRec = assertNoForbiddenOwnKeys('runInput.submissions', input.submissions);
  const subKeys = Object.keys(subsRec);
  if (subKeys.length === 0) {
    throw new RangeError('[EMPTY_SUBMISSION] submissions map must contain at least one task submission.');
  }
  for (const key of subKeys) {
    if (!taskById.has(key)) {
      throw new RangeError(`[UNKNOWN_TASK_ID] Submission provided for unknown task id "${key}".`);
    }
  }

  const taskResults: MechanicalDesignTaskGrade[] = [];
  const taskSeeds: Record<string, number> = {};
  const axesSet = new Set<PerturbationAxis>();

  for (const task of tasks) {
    if (!Object.prototype.hasOwnProperty.call(subsRec, task.id)) continue;
    const submission = subsRec[task.id] as MechanicalDesignSubmission;
    const grade = await gradeMechanicalDesignSubmission(task, submission, {
      ...(seedOverride !== null ? { perturbationSeedOverride: seedOverride } : {}),
    });
    taskResults.push(grade);
    taskSeeds[task.id] = grade.perturbationSeed;
    for (const ax of task.perturbationEnv.axes) axesSet.add(ax.axis);
  }

  const count = taskResults.length;
  const avg = (sel: (r: MechanicalDesignTaskGrade) => number) =>
    count === 0 ? 0 : round4(taskResults.reduce((acc, r) => acc + sel(r), 0) / count);

  const nominalFunctionalPassRate = avg((r) => r.nominal.functionalPassRate);
  const nominalDesignRulePassRate = avg((r) => r.nominal.designRulePassRate);
  const nominalOverallPassRate = avg((r) => (r.nominal.overallPassed ? 1 : 0));
  const perturbedFunctionalPassRate = avg((r) => r.perturbed.functionalPassRate);
  const perturbedDesignRulePassRate = avg((r) => r.perturbed.designRulePassRate);
  const perturbedOverallPassRate = avg((r) => (r.perturbed.overallPassed ? 1 : 0));
  const functionalGap = round4(nominalFunctionalPassRate - perturbedFunctionalPassRate);
  const designRuleGap = round4(nominalDesignRulePassRate - perturbedDesignRulePassRate);
  const overallGap = round4(nominalOverallPassRate - perturbedOverallPassRate);
  const perturbedOnlyFailureCount = taskResults.filter((r) => r.gap.perturbedOnlyFailure).length;

  const cleanMeta: MechanicalDesignRunMetadata = Object.freeze({
    runId,
    model,
    skillVersion,
    toolVersion,
    checklistEnabled: input.metadata.checklistEnabled,
    ...(input.metadata.notes !== undefined ? { notes: input.metadata.notes } : {}),
  });
  const perturbationConfig = Object.freeze({
    seedOverride,
    taskSeeds: Object.freeze(taskSeeds),
    axesCovered: Object.freeze([...axesSet].sort((a, b) => a.localeCompare(b))),
  });
  const taskIds = Object.freeze(taskResults.map((r) => r.taskId));

  const digest = digestOf({
    schema: MECHANICAL_DESIGN_BENCH_SCHEMA,
    version: MECHANICAL_DESIGN_BENCH_VERSION,
    metadata: cleanMeta,
    perturbationConfig,
    taskResults: taskResults.map((r) => ({
      taskId: r.taskId,
      taskDigest: r.taskDigest,
      submissionKind: r.submissionKind,
      geometry: r.geometry,
      nominal: r.nominal,
      perturbed: r.perturbed,
      perturbationFailures: r.perturbationFailures,
      gap: r.gap,
    })),
  });

  return Object.freeze({
    schema: MECHANICAL_DESIGN_BENCH_SCHEMA,
    version: MECHANICAL_DESIGN_BENCH_VERSION,
    runId,
    digest,
    metadata: cleanMeta,
    perturbationConfig,
    taskCount: count,
    taskIds,
    nominalFunctionalPassRate,
    nominalDesignRulePassRate,
    nominalOverallPassRate,
    perturbedFunctionalPassRate,
    perturbedDesignRulePassRate,
    perturbedOverallPassRate,
    functionalGap,
    designRuleGap,
    overallGap,
    perturbedOnlyFailureCount,
    taskResults: Object.freeze(taskResults),
  });
}

function assertValidRateField(label: string, value: unknown): number {
  return assertFiniteNumber(label, value, 0, 1);
}

/**
 * Compares two deterministic benchmark run records (e.g. before vs after enabling a design
 * checklist, skill upgrade, or tool improvement) across shared tasks, separating nominal,
 * perturbed, functional, and design-rule deltas.
 */
export function compareMechanicalDesignRuns(
  before: MechanicalDesignBenchRunRecord,
  after: MechanicalDesignBenchRunRecord,
): MechanicalDesignRunComparison {
  assertNoForbiddenOwnKeys('before', before);
  assertNoForbiddenOwnKeys('after', after);
  assertNoForbiddenKeysDeep('before', before);
  assertNoForbiddenKeysDeep('after', after);
  if (!Array.isArray(before.taskResults)) {
    throw new RangeError('[INVALID_BENCH_OBJECT] before.taskResults must be an array.');
  }
  if (!Array.isArray(after.taskResults)) {
    throw new RangeError('[INVALID_BENCH_OBJECT] after.taskResults must be an array.');
  }
  assertValidRateField('before.nominalFunctionalPassRate', before.nominalFunctionalPassRate);
  assertValidRateField('before.nominalDesignRulePassRate', before.nominalDesignRulePassRate);
  assertValidRateField('before.nominalOverallPassRate', before.nominalOverallPassRate);
  assertValidRateField('before.perturbedFunctionalPassRate', before.perturbedFunctionalPassRate);
  assertValidRateField('before.perturbedDesignRulePassRate', before.perturbedDesignRulePassRate);
  assertValidRateField('before.perturbedOverallPassRate', before.perturbedOverallPassRate);
  assertValidRateField('after.nominalFunctionalPassRate', after.nominalFunctionalPassRate);
  assertValidRateField('after.nominalDesignRulePassRate', after.nominalDesignRulePassRate);
  assertValidRateField('after.nominalOverallPassRate', after.nominalOverallPassRate);
  assertValidRateField('after.perturbedFunctionalPassRate', after.perturbedFunctionalPassRate);
  assertValidRateField('after.perturbedDesignRulePassRate', after.perturbedDesignRulePassRate);
  assertValidRateField('after.perturbedOverallPassRate', after.perturbedOverallPassRate);

  const beforeMap = new Map<string, MechanicalDesignTaskGrade>();
  for (let i = 0; i < before.taskResults.length; i++) {
    const r = before.taskResults[i];
    assertNoForbiddenOwnKeys(`before.taskResults[${i}]`, r);
    assertNoForbiddenOwnKeys(`before.taskResults[${i}].nominal`, r.nominal);
    assertNoForbiddenOwnKeys(`before.taskResults[${i}].perturbed`, r.perturbed);
    assertNoForbiddenOwnKeys(`before.taskResults[${i}].gap`, r.gap);
    assertSafeKey('before.taskResults[].taskId', r.taskId);
    if (beforeMap.has(r.taskId)) {
      throw new RangeError(`[DUPLICATE_TASK_ID] Duplicate taskId "${r.taskId}" in before.taskResults.`);
    }
    assertValidRateField(`before[${r.taskId}].nominal.functionalPassRate`, r.nominal.functionalPassRate);
    assertValidRateField(`before[${r.taskId}].nominal.designRulePassRate`, r.nominal.designRulePassRate);
    assertValidRateField(`before[${r.taskId}].perturbed.functionalPassRate`, r.perturbed.functionalPassRate);
    assertValidRateField(`before[${r.taskId}].perturbed.designRulePassRate`, r.perturbed.designRulePassRate);
    assertFiniteNumber(`before[${r.taskId}].gap.functionalGap`, r.gap.functionalGap, -1, 1);
    assertFiniteNumber(`before[${r.taskId}].gap.designRuleGap`, r.gap.designRuleGap, -1, 1);
    beforeMap.set(r.taskId, r);
  }
  const afterMap = new Map<string, MechanicalDesignTaskGrade>();
  for (let i = 0; i < after.taskResults.length; i++) {
    const r = after.taskResults[i];
    assertNoForbiddenOwnKeys(`after.taskResults[${i}]`, r);
    assertNoForbiddenOwnKeys(`after.taskResults[${i}].nominal`, r.nominal);
    assertNoForbiddenOwnKeys(`after.taskResults[${i}].perturbed`, r.perturbed);
    assertNoForbiddenOwnKeys(`after.taskResults[${i}].gap`, r.gap);
    assertSafeKey('after.taskResults[].taskId', r.taskId);
    if (afterMap.has(r.taskId)) {
      throw new RangeError(`[DUPLICATE_TASK_ID] Duplicate taskId "${r.taskId}" in after.taskResults.`);
    }
    assertValidRateField(`after[${r.taskId}].nominal.functionalPassRate`, r.nominal.functionalPassRate);
    assertValidRateField(`after[${r.taskId}].nominal.designRulePassRate`, r.nominal.designRulePassRate);
    assertValidRateField(`after[${r.taskId}].perturbed.functionalPassRate`, r.perturbed.functionalPassRate);
    assertValidRateField(`after[${r.taskId}].perturbed.designRulePassRate`, r.perturbed.designRulePassRate);
    assertFiniteNumber(`after[${r.taskId}].gap.functionalGap`, r.gap.functionalGap, -1, 1);
    assertFiniteNumber(`after[${r.taskId}].gap.designRuleGap`, r.gap.designRuleGap, -1, 1);
    afterMap.set(r.taskId, r);
  }

  const sharedTaskIds: string[] = [];
  const onlyInBefore: string[] = [];
  const onlyInAfter: string[] = [];

  for (const id of beforeMap.keys()) {
    if (afterMap.has(id)) sharedTaskIds.push(id);
    else onlyInBefore.push(id);
  }
  for (const id of afterMap.keys()) {
    if (!beforeMap.has(id)) onlyInAfter.push(id);
  }

  if (sharedTaskIds.length === 0) {
    throw new RangeError('[NO_SHARED_TASKS] Cannot compare benchmark runs with zero shared task IDs.');
  }

  const perTaskDeltas: MechanicalDesignPerTaskDelta[] = sharedTaskIds.map((taskId) => {
    const b = beforeMap.get(taskId)!;
    const a = afterMap.get(taskId)!;
    return Object.freeze({
      taskId,
      deltaNominalFunctionalPassRate: round4(a.nominal.functionalPassRate - b.nominal.functionalPassRate),
      deltaNominalDesignRulePassRate: round4(a.nominal.designRulePassRate - b.nominal.designRulePassRate),
      deltaPerturbedFunctionalPassRate: round4(a.perturbed.functionalPassRate - b.perturbed.functionalPassRate),
      deltaPerturbedDesignRulePassRate: round4(a.perturbed.designRulePassRate - b.perturbed.designRulePassRate),
      deltaFunctionalGap: round4(a.gap.functionalGap - b.gap.functionalGap),
      deltaDesignRuleGap: round4(a.gap.designRuleGap - b.gap.designRuleGap),
      beforeOverallNominal: b.nominal.overallPassed,
      afterOverallNominal: a.nominal.overallPassed,
      beforeOverallPerturbed: b.perturbed.overallPassed,
      afterOverallPerturbed: a.perturbed.overallPassed,
    });
  });

  const avgShared = (map: Map<string, MechanicalDesignTaskGrade>, fn: (r: MechanicalDesignTaskGrade) => number) =>
    round4(sharedTaskIds.reduce((acc, id) => acc + fn(map.get(id)!), 0) / sharedTaskIds.length);

  const bNomFunc = avgShared(beforeMap, (r) => r.nominal.functionalPassRate);
  const aNomFunc = avgShared(afterMap, (r) => r.nominal.functionalPassRate);
  const bNomRule = avgShared(beforeMap, (r) => r.nominal.designRulePassRate);
  const aNomRule = avgShared(afterMap, (r) => r.nominal.designRulePassRate);
  const bNomAll = avgShared(beforeMap, (r) => (r.nominal.overallPassed ? 1 : 0));
  const aNomAll = avgShared(afterMap, (r) => (r.nominal.overallPassed ? 1 : 0));

  const bPertFunc = avgShared(beforeMap, (r) => r.perturbed.functionalPassRate);
  const aPertFunc = avgShared(afterMap, (r) => r.perturbed.functionalPassRate);
  const bPertRule = avgShared(beforeMap, (r) => r.perturbed.designRulePassRate);
  const aPertRule = avgShared(afterMap, (r) => r.perturbed.designRulePassRate);
  const bPertAll = avgShared(beforeMap, (r) => (r.perturbed.overallPassed ? 1 : 0));
  const aPertAll = avgShared(afterMap, (r) => (r.perturbed.overallPassed ? 1 : 0));

  const deltaNominalFunctionalPassRate = round4(aNomFunc - bNomFunc);
  const deltaNominalDesignRulePassRate = round4(aNomRule - bNomRule);
  const deltaNominalOverallPassRate = round4(aNomAll - bNomAll);
  const deltaPerturbedFunctionalPassRate = round4(aPertFunc - bPertFunc);
  const deltaPerturbedDesignRulePassRate = round4(aPertRule - bPertRule);
  const deltaPerturbedOverallPassRate = round4(aPertAll - bPertAll);
  const deltaFunctionalGap = round4((aNomFunc - aPertFunc) - (bNomFunc - bPertFunc));
  const deltaDesignRuleGap = round4((aNomRule - aPertRule) - (bNomRule - bPertRule));
  const deltaOverallGap = round4((aNomAll - aPertAll) - (bNomAll - bPertAll));

  const regressions: string[] = [];
  const improvements: string[] = [];

  if (deltaNominalFunctionalPassRate < -1e-6) {
    regressions.push(`Nominal functional pass rate dropped by ${deltaNominalFunctionalPassRate}.`);
  } else if (deltaNominalFunctionalPassRate > 1e-6) {
    improvements.push(`Nominal functional pass rate improved by +${deltaNominalFunctionalPassRate}.`);
  }

  if (deltaNominalDesignRulePassRate < -1e-6) {
    regressions.push(`Nominal design-rule pass rate dropped by ${deltaNominalDesignRulePassRate}.`);
  } else if (deltaNominalDesignRulePassRate > 1e-6) {
    improvements.push(`Nominal design-rule pass rate improved by +${deltaNominalDesignRulePassRate}.`);
  }

  if (deltaPerturbedFunctionalPassRate < -1e-6) {
    regressions.push(`Perturbed functional pass rate dropped by ${deltaPerturbedFunctionalPassRate}.`);
  } else if (deltaPerturbedFunctionalPassRate > 1e-6) {
    improvements.push(`Perturbed functional pass rate improved by +${deltaPerturbedFunctionalPassRate}.`);
  }

  if (deltaPerturbedDesignRulePassRate < -1e-6) {
    regressions.push(`Perturbed design-rule pass rate dropped by ${deltaPerturbedDesignRulePassRate}.`);
  } else if (deltaPerturbedDesignRulePassRate > 1e-6) {
    improvements.push(`Perturbed design-rule pass rate improved by +${deltaPerturbedDesignRulePassRate}.`);
  }

  if (deltaDesignRuleGap < -1e-6) {
    improvements.push(`Design-rule nominal-vs-perturbed gap narrowed by ${Math.abs(deltaDesignRuleGap)}.`);
  }
  if (deltaFunctionalGap < -1e-6) {
    improvements.push(`Functional nominal-vs-perturbed gap narrowed by ${Math.abs(deltaFunctionalGap)}.`);
  }

  return Object.freeze({
    beforeRunId: before.runId,
    afterRunId: after.runId,
    beforeDigest: before.digest,
    afterDigest: after.digest,
    sharedTaskIds: Object.freeze(sharedTaskIds),
    onlyInBefore: Object.freeze(onlyInBefore),
    onlyInAfter: Object.freeze(onlyInAfter),
    deltaNominalFunctionalPassRate,
    deltaNominalDesignRulePassRate,
    deltaNominalOverallPassRate,
    deltaPerturbedFunctionalPassRate,
    deltaPerturbedDesignRulePassRate,
    deltaPerturbedOverallPassRate,
    deltaFunctionalGap,
    deltaDesignRuleGap,
    deltaOverallGap,
    perTaskDeltas: Object.freeze(perTaskDeltas),
    regressed: regressions.length > 0,
    regressions: Object.freeze(regressions),
    improvements: Object.freeze(improvements),
  });
}

/** Formats a deterministic human/CI-readable summary of a mechanical design benchmark run. */
export function formatMechanicalDesignBenchReport(run: MechanicalDesignBenchRunRecord): string {
  const pct = (v: number) => `${(v * 100).toFixed(1)}%`;
  const lines: string[] = [
    `Mechanical Design Benchmark (${run.schema}) run=${run.runId} digest=${run.digest.slice(0, 12)}`,
    `  meta: model=${run.metadata.model} skill=${run.metadata.skillVersion} tool=${run.metadata.toolVersion} checklist=${run.metadata.checklistEnabled}`,
    `  nominal:   functional=${pct(run.nominalFunctionalPassRate)} designRules=${pct(run.nominalDesignRulePassRate)} overall=${pct(run.nominalOverallPassRate)}`,
    `  perturbed: functional=${pct(run.perturbedFunctionalPassRate)} designRules=${pct(run.perturbedDesignRulePassRate)} overall=${pct(run.perturbedOverallPassRate)}`,
    `  gap:       functional=${pct(run.functionalGap)} designRules=${pct(run.designRuleGap)} overall=${pct(run.overallGap)} perturbedOnlyFailures=${run.perturbedOnlyFailureCount}`,
  ];
  for (const r of run.taskResults) {
    lines.push(
      `  [${r.taskId}] nom(func=${pct(r.nominal.functionalPassRate)}, rules=${pct(r.nominal.designRulePassRate)}) pert(func=${pct(r.perturbed.functionalPassRate)}, rules=${pct(r.perturbed.designRulePassRate)}) pertFailures=${r.perturbationFailures.length}`,
    );
  }
  return lines.join('\n');
}
