/**
 * Failure Feedback Pipeline (#4929):
 * Extensible failure taxonomy, deterministic reproducible regression/eval case ingestion
 * with SHA-256 fingerprint deduplication, regression-gate & agent-eval suite execution
 * with pass/regression state transitions, and taxonomy pass-rate aggregation + before/after
 * delta reporting.
 *
 * Pure TypeScript, zero Node-only APIs, zero external runtime dependencies beyond `../util/digest`.
 */
import { sha256Text } from '../util/digest';

export const FAILURE_FEEDBACK_SCHEMA = 'barocss.failure-feedback/v1' as const;

export const CANONICAL_FAILURE_CATEGORIES = [
  'concurrent_change_misattribution',
  'state_carryover_ignored',
  'measurement_misread',
  'physical_path_missing',
  'reference_lost',
  'silent_degradation',
] as const;

export type CanonicalFailureCategory = (typeof CANONICAL_FAILURE_CATEGORIES)[number];

/**
 * Extensible failure category: any canonical category or validated custom taxonomy slug
 * (lowercase alphanumeric + `_` / `-` / `:`, e.g. `custom:cam_gouge`).
 */
export type FailureCategory = CanonicalFailureCategory | (string & {});

export const FAILURE_CATEGORY_DESCRIPTIONS: Readonly<Record<CanonicalFailureCategory, string>> = Object.freeze({
  concurrent_change_misattribution: 'Concurrent or multi-edit change misattributed to the wrong root cause or feature.',
  state_carryover_ignored: 'Residual state from an earlier step (thermal, stress, wear, fixture, pressure) ignored under independent reset assumption.',
  measurement_misread: 'Exact numeric value misapplied to answer the wrong geometric or engineering question.',
  physical_path_missing: 'Required physical assembly/disassembly, tooling, or routing path is missing or blocked.',
  reference_lost: 'Topological/entity reference lost, detached, or misbound across parametric rebuild or edit.',
  silent_degradation: 'Operation failed or fell back silently to an empty/degraded output without reporting an error.',
});

export const FAILURE_SOURCES = ['qa', 'production', 'benchmark'] as const;
export type FailureSource = (typeof FAILURE_SOURCES)[number];

export type RegressionEvalCaseStatus = 'failing' | 'passing' | 'regressed';
export type FailureFeedbackExecutionTarget = 'regression_gate' | 'agent_eval';

export interface FailureTaxonomyCategorySpec {
  readonly category: FailureCategory;
  readonly description: string;
  readonly isCanonical: boolean;
}

export interface FailureTaxonomyRegistry {
  readonly categories: ReadonlyMap<string, FailureTaxonomyCategorySpec>;
  has(category: string): boolean;
  list(): readonly FailureTaxonomyCategorySpec[];
  register(
    category: string,
    description: string,
    options?: { readonly allowOverwrite?: boolean },
  ): FailureTaxonomyRegistry;
}

export interface FailureReproInput {
  /** Optional serialized document, fixture ID, or geometry input. */
  readonly doc?: unknown;
  /** Human/agent task or command prompt reproducing the failure. */
  readonly task?: string;
  /** Structured reproduction parameters. */
  readonly params?: Readonly<Record<string, unknown>>;
}

export type NumericComparisonOp = '>=' | '<=' | '>' | '<' | '==' | 'abs_diff_le';

export type DeterministicCheckSpec =
  | {
      readonly kind: 'numeric_threshold';
      readonly metric: string;
      readonly op: NumericComparisonOp;
      readonly target: number;
      /** Tolerance used by `==` (default 1e-9) or `abs_diff_le` (required >= 0). */
      readonly tolerance?: number;
      readonly unit?: string;
    }
  | {
      readonly kind: 'verifier_rule';
      readonly ruleId: string;
      readonly expectedVerdict: 'PASS' | 'FAIL';
    }
  | {
      readonly kind: 'exact_match';
      readonly field?: string;
      readonly expected: unknown;
    }
  | {
      readonly kind: 'no_silent_empty';
      readonly minCount?: number;
      readonly requireErrorOnFailure?: boolean;
    }
  | {
      readonly kind: 'custom_predicate';
      readonly name: string;
      readonly description: string;
    };

export interface FailureRecordInput {
  readonly id?: string;
  readonly category: FailureCategory;
  readonly tags?: readonly string[];
  readonly source: FailureSource;
  readonly summary?: string;
  readonly reproInput: FailureReproInput;
  readonly procedure?: readonly string[];
  readonly expected: unknown;
  readonly actual: unknown;
  readonly deterministicCheck?: DeterministicCheckSpec;
  readonly solverCode?: string;
  readonly verifierRule?: string;
  readonly recordedAt?: string;
}

export interface FailureRecord {
  readonly schema: typeof FAILURE_FEEDBACK_SCHEMA;
  readonly id: string;
  readonly category: FailureCategory;
  readonly tags: readonly string[];
  readonly source: FailureSource;
  readonly summary?: string;
  readonly reproInput: FailureReproInput;
  readonly procedure?: readonly string[];
  readonly expected: unknown;
  readonly actual: unknown;
  readonly deterministicCheck?: DeterministicCheckSpec;
  readonly solverCode?: string;
  readonly verifierRule?: string;
  readonly recordedAt: string;
}

export interface CaseTransitionEvent {
  readonly timestamp: string;
  readonly fromStatus: RegressionEvalCaseStatus | null;
  readonly toStatus: RegressionEvalCaseStatus;
  readonly target: FailureFeedbackExecutionTarget | 'ingestion';
  readonly summary: string;
  readonly fixEvidence?: string;
  readonly observed?: unknown;
  readonly runId?: string;
}

export interface RegressionEvalCase {
  readonly schema: typeof FAILURE_FEEDBACK_SCHEMA;
  readonly caseId: string;
  readonly fingerprint: string;
  readonly category: FailureCategory;
  readonly tags: readonly string[];
  readonly sources: readonly FailureSource[];
  readonly sourceRecordIds: readonly string[];
  readonly summary?: string;
  readonly input: FailureReproInput;
  readonly procedure: readonly string[];
  readonly expected: unknown;
  readonly lastActual: unknown;
  readonly deterministicCheck: DeterministicCheckSpec;
  readonly solverCode?: string;
  readonly verifierRule?: string;
  readonly status: RegressionEvalCaseStatus;
  readonly occurrences: number;
  readonly firstSeenAt: string;
  readonly lastSeenAt: string;
  readonly fixEvidence?: string;
  readonly fixedAt?: string;
  readonly history: readonly CaseTransitionEvent[];
}

export interface IngestFailureOptions {
  readonly registry?: FailureTaxonomyRegistry;
  readonly defaultProcedure?: readonly string[];
}

export interface MergeCasesOptions {
  readonly registry?: FailureTaxonomyRegistry;
  readonly mergedAt?: string;
}

export interface MergeFailureCasesResult {
  readonly cases: readonly RegressionEvalCase[];
  readonly addedCount: number;
  readonly mergedCount: number;
  readonly regressedCount: number;
}

export interface DeterministicCheckEvaluation {
  readonly passed: boolean;
  readonly detail: string;
}

export interface CaseEvaluatorOutput {
  /** Explicit pass/fail decision. If omitted, evaluated deterministically from `case.deterministicCheck` against `observed`. */
  readonly passed?: boolean;
  readonly observed?: unknown;
  readonly detail?: string;
  readonly fixEvidence?: string;
}

export interface FailureFeedbackCaseEvalContext {
  readonly target: FailureFeedbackExecutionTarget;
  readonly runId: string;
}

export type FailureFeedbackCaseEvaluator = (
  evalCase: RegressionEvalCase,
  context: FailureFeedbackCaseEvalContext,
) => CaseEvaluatorOutput | Promise<CaseEvaluatorOutput>;

export interface RunFailureFeedbackSuiteOptions {
  readonly target?: FailureFeedbackExecutionTarget;
  readonly runId?: string;
  readonly evaluatedAt?: string;
  readonly fixEvidence?: string;
  readonly categories?: readonly FailureCategory[];
  readonly statuses?: readonly RegressionEvalCaseStatus[];
}

export interface CaseExecutionResult {
  readonly caseId: string;
  readonly fingerprint: string;
  readonly category: FailureCategory;
  readonly previousStatus: RegressionEvalCaseStatus;
  readonly nextStatus: RegressionEvalCaseStatus;
  readonly passed: boolean;
  readonly transitioned: boolean;
  readonly detail: string;
  readonly observed?: unknown;
}

export interface CategoryTaxonomyStats {
  readonly category: FailureCategory;
  readonly isCanonical: boolean;
  readonly total: number;
  readonly failing: number;
  readonly passing: number;
  readonly regressed: number;
  readonly totalOccurrences: number;
  readonly passRate: number;
  readonly sources: Readonly<Record<FailureSource, number>>;
}

export interface TaxonomySummaryReport {
  readonly schema: typeof FAILURE_FEEDBACK_SCHEMA;
  readonly generatedAt: string;
  readonly label?: string;
  readonly totalCases: number;
  readonly totalOccurrences: number;
  readonly failing: number;
  readonly passing: number;
  readonly regressed: number;
  readonly overallPassRate: number;
  readonly byCategory: readonly CategoryTaxonomyStats[];
  readonly bySource: Readonly<Record<FailureSource, number>>;
}

export interface SummarizeTaxonomyOptions {
  readonly label?: string;
  readonly generatedAt?: string;
  /** When true, always includes all 6 canonical categories even when they have 0 cases. */
  readonly includeEmptyCanonical?: boolean;
}

export type TaxonomyDeltaTrend = 'improved' | 'regressed' | 'unchanged' | 'new';

export interface CategoryTaxonomyDelta {
  readonly category: FailureCategory;
  readonly isCanonical: boolean;
  readonly beforeTotal: number;
  readonly afterTotal: number;
  readonly totalDelta: number;
  readonly beforePassing: number;
  readonly afterPassing: number;
  readonly beforeFailing: number;
  readonly afterFailing: number;
  readonly beforeRegressed: number;
  readonly afterRegressed: number;
  readonly beforePassRate: number;
  readonly afterPassRate: number;
  readonly passRateDelta: number;
  readonly trend: TaxonomyDeltaTrend;
}

export interface TaxonomyDeltaReport {
  readonly schema: typeof FAILURE_FEEDBACK_SCHEMA;
  readonly beforeLabel?: string;
  readonly afterLabel?: string;
  readonly overallPassRateBefore: number;
  readonly overallPassRateAfter: number;
  readonly overallPassRateDelta: number;
  readonly totalCasesBefore: number;
  readonly totalCasesAfter: number;
  readonly improvedCategories: readonly FailureCategory[];
  readonly regressedCategories: readonly FailureCategory[];
  readonly unchangedCategories: readonly FailureCategory[];
  readonly newCategories: readonly FailureCategory[];
  readonly byCategory: readonly CategoryTaxonomyDelta[];
}

export interface FailureFeedbackSuiteReport {
  readonly schema: typeof FAILURE_FEEDBACK_SCHEMA;
  readonly runId: string;
  readonly target: FailureFeedbackExecutionTarget;
  readonly evaluatedAt: string;
  readonly gatePassed: boolean;
  readonly evaluatedCount: number;
  readonly cases: readonly RegressionEvalCase[];
  readonly results: readonly CaseExecutionResult[];
  readonly newlyFixedIds: readonly string[];
  readonly newlyRegressedIds: readonly string[];
  readonly stillFailingIds: readonly string[];
  readonly passedIds: readonly string[];
  readonly summary: TaxonomySummaryReport;
}

// ---- Type-Tagged Cycle-Safe Canonical Serialization & Validation Helpers ----

const CANONICAL_SET: ReadonlySet<string> = new Set(CANONICAL_FAILURE_CATEGORIES);
const SOURCE_SET: ReadonlySet<string> = new Set(FAILURE_SOURCES);
const NUMERIC_OP_SET: ReadonlySet<string> = new Set(['>=', '<=', '>', '<', '==', 'abs_diff_le']);
const CATEGORY_SLUG_RE = /^[a-z][a-z0-9_:-]{1,63}$/;
const RESERVED_CATEGORY_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
  'tostring',
  'valueof',
  'hasownproperty',
  'isprototypeof',
  'propertyisenumerable',
  'tolocalestring',
  '__definegetter__',
  '__definesetter__',
  '__lookupgetter__',
  '__lookupsetter__',
]);

function hasOwn(obj: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

/**
 * Deterministic, type-tagged, cycle-safe canonical serializer that distinguishes
 * `null`, `undefined`, `NaN`, `+Infinity`, `-Infinity`, `-0` vs `0`, `BigInt`,
 * typed arrays, Maps/Sets, and circular object references without throwing.
 */
function canonicalizeValue(value: unknown, ancestors: Map<object, number> = new Map()): string {
  if (value === null) return 'null';
  if (value === undefined) return 'undef';
  const kind = typeof value;
  if (kind === 'boolean') return value ? 'bool:true' : 'bool:false';
  if (kind === 'number') {
    const n = value as number;
    if (Number.isNaN(n)) return 'num:NaN';
    if (n === Infinity) return 'num:+Infinity';
    if (n === -Infinity) return 'num:-Infinity';
    if (Object.is(n, -0)) return 'num:-0';
    return `num:${String(n)}`;
  }
  if (kind === 'bigint') return `bigint:${(value as bigint).toString()}`;
  if (kind === 'string') return `str:${JSON.stringify(value)}`;
  if (kind === 'symbol') return `sym:${String(value)}`;
  if (kind === 'function') {
    return `fn:${(value as { name?: string }).name || 'anonymous'}`;
  }

  const obj = value as object;
  const existingDepth = ancestors.get(obj);
  if (existingDepth !== undefined) {
    return `[Circular:${existingDepth}]`;
  }
  ancestors.set(obj, ancestors.size);
  try {
    if (obj instanceof Date) {
      return `date:${Number.isNaN(obj.getTime()) ? 'Invalid' : obj.toISOString()}`;
    }
    if (obj instanceof RegExp) {
      return `regexp:${obj.toString()}`;
    }
    if (ArrayBuffer.isView(obj)) {
      if (obj instanceof DataView) {
        const bytes: number[] = [];
        for (let i = 0; i < obj.byteLength; i++) bytes.push(obj.getUint8(i));
        return `typed:DataView[${bytes.join(',')}]`;
      }
      const arr = obj as unknown as ArrayLike<number | bigint>;
      const parts: string[] = [];
      for (let i = 0; i < arr.length; i++) {
        parts.push(canonicalizeValue(arr[i], ancestors));
      }
      return `typed:${obj.constructor?.name ?? 'TypedArray'}[${parts.join(',')}]`;
    }
    if (Array.isArray(obj)) {
      const parts: string[] = [];
      for (let i = 0; i < obj.length; i++) {
        parts.push(canonicalizeValue(obj[i], ancestors));
      }
      return `arr:[${parts.join(',')}]`;
    }
    if (obj instanceof Map) {
      const entries = [...obj.entries()]
        .map(([k, v]) => `${canonicalizeValue(k, ancestors)}=>${canonicalizeValue(v, ancestors)}`)
        .sort();
      return `map:{${entries.join(',')}}`;
    }
    if (obj instanceof Set) {
      const items = [...obj.values()].map((v) => canonicalizeValue(v, ancestors)).sort();
      return `set:[${items.join(',')}]`;
    }
    const rec = obj as Record<string, unknown>;
    const keys = Object.keys(rec).sort();
    const parts = keys.map((k) => `${JSON.stringify(k)}:${canonicalizeValue(rec[k], ancestors)}`);
    return `obj:{${parts.join(',')}}`;
  } finally {
    ancestors.delete(obj);
  }
}

function stableDigest(value: unknown): string {
  return sha256Text(canonicalizeValue(value));
}

function safeFormatValue(value: unknown): string {
  const s = canonicalizeValue(value);
  return s.length > 200 ? `${s.slice(0, 197)}...` : s;
}

export function isCanonicalFailureCategory(category: string): category is CanonicalFailureCategory {
  return CANONICAL_SET.has(category);
}

function normalizeCategorySlug(raw: unknown): FailureCategory {
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    throw new RangeError('failure feedback: category must be a non-empty string');
  }
  const normalized = raw.trim();
  if (RESERVED_CATEGORY_KEYS.has(normalized.toLowerCase())) {
    throw new RangeError(
      `failure feedback: category "${normalized}" is a reserved JavaScript prototype key`,
    );
  }
  if (!CATEGORY_SLUG_RE.test(normalized)) {
    throw new RangeError(
      `failure feedback: category "${normalized}" must match /^[a-z][a-z0-9_:-]{1,63}$/`,
    );
  }
  return normalized;
}

function normalizeTags(tags: readonly string[] | undefined): readonly string[] {
  if (!tags || tags.length === 0) return [];
  const out = new Set<string>();
  for (const tag of tags) {
    if (typeof tag !== 'string' || tag.trim().length === 0) {
      throw new RangeError('failure feedback: tags must be non-empty strings');
    }
    out.add(tag.trim());
  }
  return [...out].sort();
}

function validateDeterministicCheck(spec: DeterministicCheckSpec): DeterministicCheckSpec {
  if (!spec || typeof spec !== 'object') {
    throw new RangeError('failure feedback: deterministicCheck must be an object');
  }
  switch (spec.kind) {
    case 'numeric_threshold': {
      if (typeof spec.metric !== 'string' || spec.metric.trim().length === 0) {
        throw new RangeError('failure feedback: numeric_threshold.metric must be a non-empty string');
      }
      if (!NUMERIC_OP_SET.has(spec.op)) {
        throw new RangeError(
          `failure feedback: numeric_threshold.op "${String(spec.op)}" must be one of >=, <=, >, <, ==, abs_diff_le`,
        );
      }
      if (!Number.isFinite(spec.target)) {
        throw new RangeError('failure feedback: numeric_threshold.target must be a finite number');
      }
      if (spec.tolerance !== undefined && (!Number.isFinite(spec.tolerance) || spec.tolerance < 0)) {
        throw new RangeError('failure feedback: numeric_threshold.tolerance must be a non-negative finite number');
      }
      if (spec.op === 'abs_diff_le' && spec.tolerance === undefined) {
        throw new RangeError('failure feedback: numeric_threshold with op="abs_diff_le" requires tolerance');
      }
      return {
        kind: 'numeric_threshold',
        metric: spec.metric.trim(),
        op: spec.op,
        target: spec.target,
        ...(spec.tolerance !== undefined ? { tolerance: spec.tolerance } : {}),
        ...(spec.unit ? { unit: spec.unit.trim() } : {}),
      };
    }
    case 'verifier_rule': {
      if (typeof spec.ruleId !== 'string' || spec.ruleId.trim().length === 0) {
        throw new RangeError('failure feedback: verifier_rule.ruleId must be a non-empty string');
      }
      if (spec.expectedVerdict !== 'PASS' && spec.expectedVerdict !== 'FAIL') {
        throw new RangeError('failure feedback: verifier_rule.expectedVerdict must be "PASS" or "FAIL"');
      }
      return {
        kind: 'verifier_rule',
        ruleId: spec.ruleId.trim(),
        expectedVerdict: spec.expectedVerdict,
      };
    }
    case 'exact_match':
      return {
        kind: 'exact_match',
        ...(spec.field ? { field: spec.field.trim() } : {}),
        expected: spec.expected,
      };
    case 'no_silent_empty': {
      if (spec.minCount !== undefined && (!Number.isInteger(spec.minCount) || spec.minCount < 1)) {
        throw new RangeError('failure feedback: no_silent_empty.minCount must be a positive integer');
      }
      return {
        kind: 'no_silent_empty',
        ...(spec.minCount !== undefined ? { minCount: spec.minCount } : {}),
        ...(spec.requireErrorOnFailure !== undefined
          ? { requireErrorOnFailure: spec.requireErrorOnFailure }
          : {}),
      };
    }
    case 'custom_predicate': {
      if (typeof spec.name !== 'string' || spec.name.trim().length === 0) {
        throw new RangeError('failure feedback: custom_predicate.name must be a non-empty string');
      }
      return {
        kind: 'custom_predicate',
        name: spec.name.trim(),
        description: (spec.description ?? '').trim(),
      };
    }
    default:
      throw new RangeError('failure feedback: unsupported deterministicCheck kind');
  }
}

/**
 * Create an extensible failure taxonomy registry pre-populated with all 6 canonical categories.
 */
export function createFailureTaxonomyRegistry(
  customCategories?: Readonly<Record<string, string>>,
): FailureTaxonomyRegistry {
  const map = new Map<string, FailureTaxonomyCategorySpec>();
  for (const cat of CANONICAL_FAILURE_CATEGORIES) {
    map.set(cat, {
      category: cat,
      description: FAILURE_CATEGORY_DESCRIPTIONS[cat],
      isCanonical: true,
    });
  }
  if (customCategories) {
    for (const [rawKey, desc] of Object.entries(customCategories)) {
      const key = normalizeCategorySlug(rawKey);
      if (map.has(key)) {
        throw new RangeError(
          `failure feedback: category "${key}" is already registered in taxonomy registry`,
        );
      }
      if (typeof desc !== 'string' || desc.trim().length === 0) {
        throw new RangeError(`failure feedback: description for category "${key}" must be non-empty`);
      }
      map.set(key, {
        category: key,
        description: desc.trim(),
        isCanonical: false,
      });
    }
  }

  const makeRegistry = (entries: ReadonlyMap<string, FailureTaxonomyCategorySpec>): FailureTaxonomyRegistry => ({
    categories: entries,
    has(category: string): boolean {
      return entries.has(category);
    },
    list(): readonly FailureTaxonomyCategorySpec[] {
      const canonical = CANONICAL_FAILURE_CATEGORIES
        .map((c) => entries.get(c))
        .filter((s): s is FailureTaxonomyCategorySpec => s !== undefined);
      const custom = [...entries.values()]
        .filter((s) => !s.isCanonical)
        .sort((a, b) => a.category.localeCompare(b.category));
      return [...canonical, ...custom];
    },
    register(
      category: string,
      description: string,
      options?: { readonly allowOverwrite?: boolean },
    ): FailureTaxonomyRegistry {
      const key = normalizeCategorySlug(category);
      if (entries.has(key) && options?.allowOverwrite !== true) {
        throw new RangeError(
          `failure feedback: category "${key}" is already registered in taxonomy registry`,
        );
      }
      if (typeof description !== 'string' || description.trim().length === 0) {
        throw new RangeError(`failure feedback: description for category "${key}" must be non-empty`);
      }
      const next = new Map(entries);
      next.set(key, {
        category: key,
        description: description.trim(),
        isCanonical: isCanonicalFailureCategory(key),
      });
      return makeRegistry(next);
    },
  });

  return makeRegistry(map);
}

/** Validate and normalize a raw failure observation into a canonical `FailureRecord`. */
export function createFailureRecord(
  input: FailureRecordInput,
  registry?: FailureTaxonomyRegistry,
): FailureRecord {
  if (!input || typeof input !== 'object') {
    throw new RangeError('failure feedback: failure record input must be an object');
  }
  const category = normalizeCategorySlug(input.category);
  if (registry && !registry.has(category)) {
    throw new RangeError(`failure feedback: category "${category}" is not registered in taxonomy registry`);
  }
  if (!SOURCE_SET.has(input.source)) {
    throw new RangeError(`failure feedback: source must be one of ${FAILURE_SOURCES.join(', ')}`);
  }
  if (
    !input.reproInput
    || typeof input.reproInput !== 'object'
    || Array.isArray(input.reproInput)
    || (
      input.reproInput.doc === undefined
      && input.reproInput.task === undefined
      && input.reproInput.params === undefined
    )
  ) {
    throw new RangeError('failure feedback: reproInput must provide at least one of doc, task, or params');
  }

  const tags = normalizeTags(input.tags);
  const recordedAt =
    typeof input.recordedAt === 'string' && input.recordedAt.trim().length > 0
      ? input.recordedAt.trim()
      : new Date().toISOString();
  const deterministicCheck = input.deterministicCheck
    ? validateDeterministicCheck(input.deterministicCheck)
    : undefined;
  const procedure = input.procedure
    ? input.procedure.map((step) => {
        if (typeof step !== 'string' || step.trim().length === 0) {
          throw new RangeError('failure feedback: procedure steps must be non-empty strings');
        }
        return step.trim();
      })
    : undefined;

  const reproInput: FailureReproInput = {
    ...(input.reproInput.doc !== undefined ? { doc: input.reproInput.doc } : {}),
    ...(input.reproInput.task !== undefined ? { task: input.reproInput.task.trim() } : {}),
    ...(input.reproInput.params !== undefined ? { params: { ...input.reproInput.params } } : {}),
  };

  const solverCode = input.solverCode?.trim() || undefined;
  const verifierRule = input.verifierRule?.trim() || undefined;
  const summary = input.summary?.trim() || undefined;
  const id =
    typeof input.id === 'string' && input.id.trim().length > 0
      ? input.id.trim()
      : `fr_${stableDigest({
          category,
          source: input.source,
          reproInput,
          expected: input.expected,
          actual: input.actual,
          solverCode,
          verifierRule,
          recordedAt,
        }).slice(0, 16)}`;

  return {
    schema: FAILURE_FEEDBACK_SCHEMA,
    id,
    category,
    tags,
    source: input.source,
    ...(summary ? { summary } : {}),
    reproInput,
    ...(procedure && procedure.length > 0 ? { procedure } : {}),
    expected: input.expected,
    actual: input.actual,
    ...(deterministicCheck ? { deterministicCheck } : {}),
    ...(solverCode ? { solverCode } : {}),
    ...(verifierRule ? { verifierRule } : {}),
    recordedAt,
  };
}

// ---- Deterministic Check Inference, Fingerprinting & Ingestion ----

function inferDeterministicCheck(record: FailureRecord): DeterministicCheckSpec {
  if (record.deterministicCheck) return record.deterministicCheck;
  if (record.verifierRule) {
    return {
      kind: 'verifier_rule',
      ruleId: record.verifierRule,
      expectedVerdict: 'PASS',
    };
  }
  if (record.category === 'silent_degradation') {
    return {
      kind: 'no_silent_empty',
      minCount: 1,
      requireErrorOnFailure: true,
    };
  }
  if (typeof record.expected === 'number' && Number.isFinite(record.expected)) {
    return {
      kind: 'numeric_threshold',
      metric: 'value',
      op: 'abs_diff_le',
      target: record.expected,
      tolerance: 1e-6,
    };
  }
  return {
    kind: 'exact_match',
    expected: record.expected,
  };
}

function inferProcedure(record: FailureRecord, defaultProcedure?: readonly string[]): readonly string[] {
  if (record.procedure && record.procedure.length > 0) return [...record.procedure];
  if (defaultProcedure && defaultProcedure.length > 0) return [...defaultProcedure];
  const steps: string[] = [];
  if (record.reproInput.doc !== undefined) {
    steps.push('Load reproInput.doc into isolated evaluation context.');
  }
  if (record.reproInput.task) {
    steps.push(`Execute task: ${record.reproInput.task}`);
  } else {
    steps.push(`Execute reproduction parameters for category "${record.category}".`);
  }
  if (record.verifierRule) {
    steps.push(`Run deterministic verifier rule "${record.verifierRule}".`);
  } else if (record.solverCode) {
    steps.push(`Verify solver does not regress into refusal "${record.solverCode}".`);
  } else {
    steps.push('Evaluate deterministicCheck criterion against observed output.');
  }
  return steps;
}

/**
 * Compute a deterministic 64-char SHA-256 fingerprint over the failure's normalized
 * category, reproduction input, procedure, assertion criterion, and solver/verifier tags.
 * Transient metadata (`id`, `source`, `recordedAt`, `actual`) is intentionally excluded
 * so identical failures reported across QA, production, and benchmarks deduplicate cleanly.
 */
export function computeFailureFingerprint(
  record: FailureRecord | FailureRecordInput,
  options: IngestFailureOptions = {},
): string {
  const normalized =
    'schema' in record && record.schema === FAILURE_FEEDBACK_SCHEMA
      ? record
      : createFailureRecord(record, options.registry);
  const check = inferDeterministicCheck(normalized);
  const procedure = inferProcedure(normalized, options.defaultProcedure);
  return stableDigest({
    category: normalized.category,
    reproInput: normalized.reproInput,
    procedure,
    deterministicCheck: check,
    expected: normalized.expected,
    solverCode: normalized.solverCode ?? null,
    verifierRule: normalized.verifierRule ?? null,
  });
}

/**
 * Convert a `FailureRecord` (or raw `FailureRecordInput`) into a deterministic,
 * reproducible `RegressionEvalCase` with SHA-256 fingerprint and initial `'failing'` status.
 */
export function ingestFailureToCase(
  input: FailureRecord | FailureRecordInput,
  options: IngestFailureOptions = {},
): RegressionEvalCase {
  const record =
    'schema' in input && input.schema === FAILURE_FEEDBACK_SCHEMA
      ? input
      : createFailureRecord(input, options.registry);
  const deterministicCheck = inferDeterministicCheck(record);
  const procedure = inferProcedure(record, options.defaultProcedure);
  const fingerprint = stableDigest({
    category: record.category,
    reproInput: record.reproInput,
    procedure,
    deterministicCheck,
    expected: record.expected,
    solverCode: record.solverCode ?? null,
    verifierRule: record.verifierRule ?? null,
  });
  const caseId = `ff_${fingerprint.slice(0, 16)}`;

  return {
    schema: FAILURE_FEEDBACK_SCHEMA,
    caseId,
    fingerprint,
    category: record.category,
    tags: record.tags,
    sources: [record.source],
    sourceRecordIds: [record.id],
    ...(record.summary ? { summary: record.summary } : {}),
    input: record.reproInput,
    procedure,
    expected: record.expected,
    lastActual: record.actual,
    deterministicCheck,
    ...(record.solverCode ? { solverCode: record.solverCode } : {}),
    ...(record.verifierRule ? { verifierRule: record.verifierRule } : {}),
    status: 'failing',
    occurrences: 1,
    firstSeenAt: record.recordedAt,
    lastSeenAt: record.recordedAt,
    history: [
      {
        timestamp: record.recordedAt,
        fromStatus: null,
        toStatus: 'failing',
        target: 'ingestion',
        summary: `Ingested failure record ${record.id} from ${record.source} (${record.category}).`,
        observed: record.actual,
      },
    ],
  };
}

function isRegressionEvalCase(item: RegressionEvalCase | FailureRecord | FailureRecordInput): item is RegressionEvalCase {
  return (
    typeof item === 'object'
    && item !== null
    && 'caseId' in item
    && 'fingerprint' in item
    && 'occurrences' in item
  );
}

function earlierIso(a: string, b: string): string {
  return a <= b ? a : b;
}

function laterIso(a: string, b: string): string {
  return a >= b ? a : b;
}

/**
 * Deduplicate and merge incoming failure records or cases into an existing corpus by `fingerprint`.
 * Repeated reports with the same fingerprint increment `occurrences` and merge `sources`/`tags`/`sourceRecordIds`
 * without creating duplicate cases. If a previously `'passing'` case receives a new failure report,
 * its status transitions to `'regressed'`.
 */
export function mergeFailureCases(
  existingCases: readonly RegressionEvalCase[],
  incoming: readonly (RegressionEvalCase | FailureRecord | FailureRecordInput)[],
  options: MergeCasesOptions = {},
): MergeFailureCasesResult {
  const byFingerprint = new Map<string, RegressionEvalCase>();
  const orderedFingerprints: string[] = [];

  for (const existing of existingCases) {
    if (byFingerprint.has(existing.fingerprint)) {
      throw new RangeError(`failure feedback: existingCases contains duplicate fingerprint ${existing.fingerprint}`);
    }
    byFingerprint.set(existing.fingerprint, existing);
    orderedFingerprints.push(existing.fingerprint);
  }

  let addedCount = 0;
  let mergedCount = 0;
  let regressedCount = 0;

  for (const rawItem of incoming) {
    const incomingCase = isRegressionEvalCase(rawItem)
      ? rawItem
      : ingestFailureToCase(rawItem, { registry: options.registry });
    const prev = byFingerprint.get(incomingCase.fingerprint);

    if (!prev) {
      byFingerprint.set(incomingCase.fingerprint, incomingCase);
      orderedFingerprints.push(incomingCase.fingerprint);
      addedCount += 1;
      continue;
    }

    mergedCount += 1;
    const sources = [...new Set<FailureSource>([...prev.sources, ...incomingCase.sources])].sort();
    const tags = [...new Set<string>([...prev.tags, ...incomingCase.tags])].sort();
    const sourceRecordIds = [...prev.sourceRecordIds];
    const seenIds = new Set(sourceRecordIds);
    for (const rid of incomingCase.sourceRecordIds) {
      if (!seenIds.has(rid)) {
        seenIds.add(rid);
        sourceRecordIds.push(rid);
      }
    }

    const reoccurredOnPassing = prev.status === 'passing' && incomingCase.status !== 'passing';
    const nextStatus: RegressionEvalCaseStatus = reoccurredOnPassing ? 'regressed' : prev.status;
    if (reoccurredOnPassing) regressedCount += 1;

    const mergedAt = options.mergedAt ?? laterIso(prev.lastSeenAt, incomingCase.lastSeenAt);
    const mergeEvent: CaseTransitionEvent = {
      timestamp: mergedAt,
      fromStatus: prev.status,
      toStatus: nextStatus,
      target: 'ingestion',
      summary: reoccurredOnPassing
        ? `Duplicate failure re-occurred on previously passing case (occurrences=${prev.occurrences + incomingCase.occurrences}); transitioned to regressed.`
        : `Merged duplicate failure report (occurrences=${prev.occurrences + incomingCase.occurrences}, sources=[${sources.join(', ')}]).`,
      observed: incomingCase.lastActual,
    };

    const merged: RegressionEvalCase = {
      ...prev,
      tags,
      sources,
      sourceRecordIds,
      lastActual: incomingCase.lastActual,
      status: nextStatus,
      occurrences: prev.occurrences + incomingCase.occurrences,
      firstSeenAt: earlierIso(prev.firstSeenAt, incomingCase.firstSeenAt),
      lastSeenAt: laterIso(prev.lastSeenAt, incomingCase.lastSeenAt),
      history: [...prev.history, mergeEvent],
    };
    byFingerprint.set(incomingCase.fingerprint, merged);
  }

  return {
    cases: orderedFingerprints.map((fp) => byFingerprint.get(fp)!),
    addedCount,
    mergedCount,
    regressedCount,
  };
}

// ---- Deterministic Check Evaluator & Suite Runner ----

function extractMetricValue(observed: unknown, metric: string): number | null {
  if (typeof observed === 'number' && Number.isFinite(observed)) return observed;
  if (observed && typeof observed === 'object' && !Array.isArray(observed) && hasOwn(observed, metric)) {
    const val = (observed as Record<string, unknown>)[metric];
    if (typeof val === 'number' && Number.isFinite(val)) return val;
  }
  return null;
}

/** Deterministically evaluate a `DeterministicCheckSpec` against an observed output value. */
export function evaluateDeterministicCheck(
  spec: DeterministicCheckSpec,
  observed: unknown,
): DeterministicCheckEvaluation {
  if (!spec || typeof spec !== 'object') {
    return { passed: false, detail: 'Invalid deterministicCheck specification (must be an object).' };
  }
  switch (spec.kind) {
    case 'numeric_threshold': {
      if (typeof spec.metric !== 'string' || spec.metric.trim().length === 0) {
        return { passed: false, detail: 'Invalid numeric_threshold spec: metric must be non-empty.' };
      }
      if (!NUMERIC_OP_SET.has(spec.op)) {
        return { passed: false, detail: `Invalid numeric_threshold operator "${String(spec.op)}".` };
      }
      if (!Number.isFinite(spec.target)) {
        return { passed: false, detail: `Invalid numeric_threshold target (${String(spec.target)}): must be finite.` };
      }
      if (spec.tolerance !== undefined && (!Number.isFinite(spec.tolerance) || spec.tolerance < 0)) {
        return { passed: false, detail: `Invalid numeric_threshold tolerance (${String(spec.tolerance)}): must be a non-negative finite number.` };
      }
      if (spec.op === 'abs_diff_le' && spec.tolerance === undefined) {
        return { passed: false, detail: 'Invalid numeric_threshold spec: op="abs_diff_le" requires finite tolerance.' };
      }
      const value = extractMetricValue(observed, spec.metric);
      if (value === null) {
        return {
          passed: false,
          detail: `Metric "${spec.metric}" missing or non-finite in observed output.`,
        };
      }
      const tol = spec.tolerance ?? 1e-9;
      let passed = false;
      if (spec.op === '>=') passed = value >= spec.target - 1e-12;
      else if (spec.op === '<=') passed = value <= spec.target + 1e-12;
      else if (spec.op === '>') passed = value > spec.target;
      else if (spec.op === '<') passed = value < spec.target;
      else if (spec.op === '==' || spec.op === 'abs_diff_le') {
        passed = Math.abs(value - spec.target) <= tol;
      }
      const unitSuffix = spec.unit ? ` ${spec.unit}` : '';
      return {
        passed,
        detail: `${spec.metric}=${value}${unitSuffix} (expected ${spec.op} ${spec.target}${unitSuffix}${spec.op === 'abs_diff_le' || spec.op === '==' ? ` ±${tol}` : ''})`,
      };
    }
    case 'verifier_rule': {
      if (typeof spec.ruleId !== 'string' || spec.ruleId.trim().length === 0) {
        return { passed: false, detail: 'Invalid verifier_rule spec: ruleId must be non-empty.' };
      }
      if (spec.expectedVerdict !== 'PASS' && spec.expectedVerdict !== 'FAIL') {
        return { passed: false, detail: `Invalid verifier_rule expectedVerdict "${String(spec.expectedVerdict)}".` };
      }
      let actualVerdict: unknown = observed;
      if (observed && typeof observed === 'object' && !Array.isArray(observed)) {
        const obj = observed as Record<string, unknown>;
        if (hasOwn(obj, 'verdict') && typeof obj.verdict === 'string') actualVerdict = obj.verdict;
        else if (hasOwn(obj, 'status') && typeof obj.status === 'string') actualVerdict = obj.status;
        else if (hasOwn(obj, 'checks') && Array.isArray(obj.checks)) {
          const matched = (obj.checks as Array<Record<string, unknown>>).find(
            (c) => c && typeof c === 'object' && hasOwn(c, 'ruleId') && c.ruleId === spec.ruleId,
          );
          actualVerdict =
            matched && hasOwn(matched, 'verdict')
              ? matched.verdict
              : matched && hasOwn(matched, 'status')
                ? matched.status
                : undefined;
        }
      }
      const passed = actualVerdict === spec.expectedVerdict;
      return {
        passed,
        detail: `rule "${spec.ruleId}" verdict=${String(actualVerdict)} (expected ${spec.expectedVerdict})`,
      };
    }
    case 'exact_match': {
      const candidate =
        spec.field
          ? (observed && typeof observed === 'object' && !Array.isArray(observed) && hasOwn(observed, spec.field)
              ? (observed as Record<string, unknown>)[spec.field]
              : undefined)
          : observed;
      const passed = stableDigest(candidate) === stableDigest(spec.expected);
      return {
        passed,
        detail: passed
          ? `Exact match passed${spec.field ? ` on "${spec.field}"` : ''}.`
          : `Exact match mismatch${spec.field ? ` on "${spec.field}"` : ''}: observed=${safeFormatValue(candidate)}, expected=${safeFormatValue(spec.expected)}.`,
      };
    }
    case 'no_silent_empty': {
      const minCount = spec.minCount ?? 1;
      if (!Number.isInteger(minCount) || minCount < 1) {
        return { passed: false, detail: `Invalid no_silent_empty minCount (${String(spec.minCount)}): must be a positive integer.` };
      }
      if (Array.isArray(observed)) {
        const passed = observed.length >= minCount;
        return {
          passed,
          detail: `Array length=${observed.length} (minCount=${minCount})`,
        };
      }
      if (observed && typeof observed === 'object') {
        const obj = observed as Record<string, unknown>;
        const hasError = Boolean(
          (hasOwn(obj, 'error') && obj.error)
          || (hasOwn(obj, 'refusal') && obj.refusal)
          || (hasOwn(obj, 'isError') && obj.isError === true),
        );
        const count =
          hasOwn(obj, 'count') && typeof obj.count === 'number'
            ? (Number.isFinite(obj.count) ? obj.count : null)
            : hasOwn(obj, 'items') && Array.isArray(obj.items)
              ? obj.items.length
              : hasOwn(obj, 'bodies') && Array.isArray(obj.bodies)
                ? obj.bodies.length
                : null;
        if (count !== null && count >= minCount) {
          return { passed: true, detail: `Non-empty output count=${count} (>= ${minCount}).` };
        }
        if (spec.requireErrorOnFailure !== false && hasError) {
          return { passed: true, detail: 'Empty output accompanied by explicit error/refusal (no silent degradation).' };
        }
        return {
          passed: false,
          detail: `Silent degradation detected: count=${String(count)} (< ${minCount}) with no explicit error/refusal.`,
        };
      }
      const passed = observed !== null && observed !== undefined && observed !== '';
      return {
        passed,
        detail: passed ? 'Non-empty output observed.' : 'Silent empty/null output observed.',
      };
    }
    case 'custom_predicate':
      return {
        passed: Boolean(observed),
        detail: `Custom predicate "${spec.name}" observed=${safeFormatValue(observed)}`,
      };
    default:
      return { passed: false, detail: 'Unsupported deterministicCheck kind.' };
  }
}

/**
 * Execute ingested regression/eval cases against a deterministic evaluator (for either
 * `'regression_gate'` or `'agent_eval'`), updating case states (`failing -> passing` with
 * `fixEvidence`, `passing -> regressed` on recurrence) and returning a taxonomy summary report.
 */
export async function runFailureFeedbackSuite(
  cases: readonly RegressionEvalCase[],
  evaluator: FailureFeedbackCaseEvaluator,
  options: RunFailureFeedbackSuiteOptions = {},
): Promise<FailureFeedbackSuiteReport> {
  if (!Array.isArray(cases)) {
    throw new RangeError('failure feedback: cases must be an array');
  }
  if (typeof evaluator !== 'function') {
    throw new RangeError('failure feedback: evaluator must be a function');
  }

  const target: FailureFeedbackExecutionTarget = options.target ?? 'regression_gate';
  const evaluatedAt = options.evaluatedAt ?? new Date().toISOString();
  const runId =
    options.runId && options.runId.trim().length > 0
      ? options.runId.trim()
      : `run_${stableDigest({ target, evaluatedAt, caseIds: cases.map((c) => c.caseId) }).slice(0, 12)}`;
  const categoryFilter = options.categories ? new Set(options.categories) : null;
  const statusFilter = options.statuses ? new Set(options.statuses) : null;

  const updatedCases: RegressionEvalCase[] = [];
  const results: CaseExecutionResult[] = [];
  const newlyFixedIds: string[] = [];
  const newlyRegressedIds: string[] = [];
  const stillFailingIds: string[] = [];
  const passedIds: string[] = [];

  for (const evalCase of cases) {
    const selected =
      (!categoryFilter || categoryFilter.has(evalCase.category))
      && (!statusFilter || statusFilter.has(evalCase.status));
    if (!selected) {
      updatedCases.push(evalCase);
      continue;
    }

    let rawOutput: CaseEvaluatorOutput;
    let passed: boolean;
    let detail: string;
    try {
      rawOutput = await evaluator(evalCase, { target, runId });
      if (typeof rawOutput.passed === 'boolean') {
        passed = rawOutput.passed;
        detail = rawOutput.detail ?? (passed ? 'Evaluator reported PASS.' : 'Evaluator reported FAIL.');
      } else {
        const checkEval = evaluateDeterministicCheck(evalCase.deterministicCheck, rawOutput.observed);
        passed = checkEval.passed;
        detail = rawOutput.detail ? `${rawOutput.detail} (${checkEval.detail})` : checkEval.detail;
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      rawOutput = {
        passed: false,
        observed: { error: msg },
        detail: `Evaluator threw error: ${msg}`,
      };
      passed = false;
      detail = rawOutput.detail!;
    }

    const previousStatus = evalCase.status;
    let nextStatus: RegressionEvalCaseStatus;
    if (passed) {
      nextStatus = 'passing';
      passedIds.push(evalCase.caseId);
      if (previousStatus !== 'passing') {
        newlyFixedIds.push(evalCase.caseId);
      }
    } else if (previousStatus === 'passing') {
      nextStatus = 'regressed';
      newlyRegressedIds.push(evalCase.caseId);
      stillFailingIds.push(evalCase.caseId);
    } else {
      nextStatus = previousStatus; // stays 'failing' or 'regressed'
      stillFailingIds.push(evalCase.caseId);
    }

    const transitioned = nextStatus !== previousStatus;
    const appliedFixEvidence =
      passed && transitioned
        ? (rawOutput.fixEvidence ?? options.fixEvidence ?? `Verified passing in ${target} (${runId})`)
        : undefined;

    const event: CaseTransitionEvent = {
      timestamp: evaluatedAt,
      fromStatus: previousStatus,
      toStatus: nextStatus,
      target,
      summary: transitioned
        ? `Status transitioned ${previousStatus} -> ${nextStatus}: ${detail}`
        : `Evaluated (${nextStatus}): ${detail}`,
      ...(appliedFixEvidence ? { fixEvidence: appliedFixEvidence } : {}),
      ...(rawOutput.observed !== undefined ? { observed: rawOutput.observed } : {}),
      runId,
    };

    const nextCase: RegressionEvalCase = {
      ...evalCase,
      status: nextStatus,
      lastSeenAt: laterIso(evalCase.lastSeenAt, evaluatedAt),
      ...(rawOutput.observed !== undefined && !passed ? { lastActual: rawOutput.observed } : {}),
      ...(passed && appliedFixEvidence ? { fixEvidence: appliedFixEvidence, fixedAt: evaluatedAt } : {}),
      history: [...evalCase.history, event],
    };
    updatedCases.push(nextCase);

    results.push({
      caseId: evalCase.caseId,
      fingerprint: evalCase.fingerprint,
      category: evalCase.category,
      previousStatus,
      nextStatus,
      passed,
      transitioned,
      detail,
      ...(rawOutput.observed !== undefined ? { observed: rawOutput.observed } : {}),
    });
  }

  const summary = summarizeFailureTaxonomy(updatedCases, {
    label: `${target}:${runId}`,
    generatedAt: evaluatedAt,
  });

  return {
    schema: FAILURE_FEEDBACK_SCHEMA,
    runId,
    target,
    evaluatedAt,
    gatePassed: stillFailingIds.length === 0 && newlyRegressedIds.length === 0,
    evaluatedCount: results.length,
    cases: updatedCases,
    results,
    newlyFixedIds,
    newlyRegressedIds,
    stillFailingIds,
    passedIds,
    summary,
  };
}

// ---- Taxonomy Aggregation & Before/After Delta Comparison ----

/**
 * Aggregate failure case counts, occurrences, source breakdowns, and pass rates per failure category.
 */
export function summarizeFailureTaxonomy(
  cases: readonly RegressionEvalCase[],
  options: SummarizeTaxonomyOptions = {},
): TaxonomySummaryReport {
  const generatedAt = options.generatedAt ?? new Date().toISOString();
  const buckets = new Map<
    string,
    {
      total: number;
      failing: number;
      passing: number;
      regressed: number;
      totalOccurrences: number;
      sources: Record<FailureSource, number>;
    }
  >();

  const ensureBucket = (category: string) => {
    let b = buckets.get(category);
    if (!b) {
      b = {
        total: 0,
        failing: 0,
        passing: 0,
        regressed: 0,
        totalOccurrences: 0,
        sources: { qa: 0, production: 0, benchmark: 0 },
      };
      buckets.set(category, b);
    }
    return b;
  };

  if (options.includeEmptyCanonical) {
    for (const cat of CANONICAL_FAILURE_CATEGORIES) {
      ensureBucket(cat);
    }
  }

  let totalOccurrences = 0;
  let failing = 0;
  let passing = 0;
  let regressed = 0;
  const bySource: Record<FailureSource, number> = { qa: 0, production: 0, benchmark: 0 };

  for (const c of cases) {
    const b = ensureBucket(c.category);
    b.total += 1;
    b.totalOccurrences += c.occurrences;
    totalOccurrences += c.occurrences;
    if (c.status === 'passing') {
      b.passing += 1;
      passing += 1;
    } else if (c.status === 'regressed') {
      b.regressed += 1;
      regressed += 1;
    } else {
      b.failing += 1;
      failing += 1;
    }
    for (const src of c.sources) {
      b.sources[src] += 1;
      bySource[src] += 1;
    }
  }

  const orderedKeys: string[] = [];
  for (const cat of CANONICAL_FAILURE_CATEGORIES) {
    if (buckets.has(cat)) orderedKeys.push(cat);
  }
  const customKeys = [...buckets.keys()]
    .filter((k) => !isCanonicalFailureCategory(k))
    .sort((a, b) => a.localeCompare(b));
  orderedKeys.push(...customKeys);

  const byCategory: CategoryTaxonomyStats[] = orderedKeys.map((category) => {
    const b = buckets.get(category)!;
    return {
      category,
      isCanonical: isCanonicalFailureCategory(category),
      total: b.total,
      failing: b.failing,
      passing: b.passing,
      regressed: b.regressed,
      totalOccurrences: b.totalOccurrences,
      passRate: b.total > 0 ? b.passing / b.total : 0,
      sources: { ...b.sources },
    };
  });

  const totalCases = cases.length;
  return {
    schema: FAILURE_FEEDBACK_SCHEMA,
    generatedAt,
    ...(options.label ? { label: options.label } : {}),
    totalCases,
    totalOccurrences,
    failing,
    passing,
    regressed,
    overallPassRate: totalCases > 0 ? passing / totalCases : 0,
    byCategory,
    bySource,
  };
}

/**
 * Compare two taxonomy summary snapshots (e.g. before vs after a skill, tool, or solver change)
 * and quantify per-category pass-rate deltas and trend classifications.
 */
export function compareTaxonomySnapshots(
  before: TaxonomySummaryReport,
  after: TaxonomySummaryReport,
): TaxonomyDeltaReport {
  const beforeMap = new Map(before.byCategory.map((c) => [c.category, c]));
  const afterMap = new Map(after.byCategory.map((c) => [c.category, c]));

  const allCategoriesSet = new Set<string>([...beforeMap.keys(), ...afterMap.keys()]);
  const orderedCategories: string[] = [];
  for (const cat of CANONICAL_FAILURE_CATEGORIES) {
    if (allCategoriesSet.has(cat)) orderedCategories.push(cat);
  }
  const customCategories = [...allCategoriesSet]
    .filter((k) => !isCanonicalFailureCategory(k))
    .sort((a, b) => a.localeCompare(b));
  orderedCategories.push(...customCategories);

  const improvedCategories: FailureCategory[] = [];
  const regressedCategories: FailureCategory[] = [];
  const unchangedCategories: FailureCategory[] = [];
  const newCategories: FailureCategory[] = [];

  const byCategory: CategoryTaxonomyDelta[] = orderedCategories.map((category) => {
    const b = beforeMap.get(category);
    const a = afterMap.get(category);
    const beforeTotal = b?.total ?? 0;
    const afterTotal = a?.total ?? 0;
    const beforePassing = b?.passing ?? 0;
    const afterPassing = a?.passing ?? 0;
    const beforeFailing = b?.failing ?? 0;
    const afterFailing = a?.failing ?? 0;
    const beforeRegressed = b?.regressed ?? 0;
    const afterRegressed = a?.regressed ?? 0;
    const beforePassRate = b?.passRate ?? 0;
    const afterPassRate = a?.passRate ?? 0;
    const passRateDelta = afterPassRate - beforePassRate;

    let trend: TaxonomyDeltaTrend;
    if (beforeTotal === 0 && afterTotal > 0) {
      trend = 'new';
      newCategories.push(category);
    } else if (passRateDelta > 1e-12) {
      trend = 'improved';
      improvedCategories.push(category);
    } else if (passRateDelta < -1e-12) {
      trend = 'regressed';
      regressedCategories.push(category);
    } else {
      trend = 'unchanged';
      unchangedCategories.push(category);
    }

    return {
      category,
      isCanonical: isCanonicalFailureCategory(category),
      beforeTotal,
      afterTotal,
      totalDelta: afterTotal - beforeTotal,
      beforePassing,
      afterPassing,
      beforeFailing,
      afterFailing,
      beforeRegressed,
      afterRegressed,
      beforePassRate,
      afterPassRate,
      passRateDelta,
      trend,
    };
  });

  return {
    schema: FAILURE_FEEDBACK_SCHEMA,
    ...(before.label ? { beforeLabel: before.label } : {}),
    ...(after.label ? { afterLabel: after.label } : {}),
    overallPassRateBefore: before.overallPassRate,
    overallPassRateAfter: after.overallPassRate,
    overallPassRateDelta: after.overallPassRate - before.overallPassRate,
    totalCasesBefore: before.totalCases,
    totalCasesAfter: after.totalCases,
    improvedCategories,
    regressedCategories,
    unchangedCategories,
    newCategories,
    byCategory,
  };
}
