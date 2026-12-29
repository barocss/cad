import { createHash } from 'node:crypto';
import type { StudioDoc } from '@barocss/cad-model/doc';
import {
  measureBehavioralMetric,
  runBehavioralOptimization,
  solveParametricGoalSeek,
  type BehavioralConstraint,
  type BehavioralMetricSpec,
  type BehavioralOptimizationOptions,
  type BehavioralOptimizationResult,
  type BehavioralVariable,
  type GoalSeekOptions,
  type GoalSeekResult,
} from '@barocss/cad-model/engine';
import {
  recordOutcomeLedgerEntry,
  type OutcomeActor,
  type OutcomeLedgerRecord,
} from '@barocss/cad-model/analysis/outcomeLedger';
import { revisionOf } from '@barocss/cad-model/util/revision';
import {
  runDesignSweep,
  type DesignSweepConstraint,
  type DesignSweepObjective,
  type DesignSweepParameter,
} from '@barocss/cad-cae';
import { checkSpec, modelHash } from '@barocss/cad-agent/spec';
import {
  analyzeFeaForDoc,
  analyzeThermalForDoc,
  type AnalyzeFeaInput,
  type AnalyzeFeaReport,
  type AnalyzeThermalInput,
  type AnalyzeThermalReport,
} from './cae.ts';
import {
  createDesignSweepLedgerEntry,
  type DesignSweepLedgerEntry,
  type DesignSweepMetricSnapshot,
} from './designSweepLedger.ts';
import { toCliRefusal, type CliRefusal } from './refusal.ts';

type OptimizationSpecReport = Awaited<ReturnType<typeof checkSpec>>;
type OptimizationEvaluate = Parameters<typeof checkSpec>[2];

export const MAX_PARETO_SWEEP_SAMPLES = 256;

const RESERVED_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
  'toString',
  'valueOf',
  'hasOwnProperty',
]);

function isSafeKey(key: unknown): key is string {
  return typeof key === 'string' && key.trim().length > 0 && !RESERVED_KEYS.has(key.trim());
}

const BEHAVIORAL_METRIC_KINDS = new Set([
  'volume',
  'surfaceArea',
  'mass',
  'cgX',
  'cgY',
  'cgZ',
  'bboxX',
  'bboxY',
  'bboxZ',
  'inertiaXX',
  'inertiaYY',
  'inertiaZZ',
  'custom',
]);

function validateMetricSpec(spec: unknown, label: string): string | null {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    return `${label} must be a valid metric specification object.`;
  }
  const kind = (spec as { kind?: unknown }).kind;
  if (kind === 'analysis') {
    const metric = (spec as { metric?: unknown }).metric;
    if (!isSafeKey(metric)) {
      return `${label}.metric "${String(metric)}" is invalid or reserved.`;
    }
    return null;
  }
  if (!isSafeKey(kind) || !BEHAVIORAL_METRIC_KINDS.has(kind)) {
    return `${label}.kind "${String(kind)}" is invalid or reserved.`;
  }
  return null;
}

export const OPTIMIZATION_REFUSAL_CODES = {
  INVALID_INPUT: 'OPT_INVALID_INPUT',
  GOAL_SEEK_FAILED: 'OPT_GOAL_SEEK_FAILED',
  OPTIMIZATION_FAILED: 'OPT_OPTIMIZATION_FAILED',
  PARETO_SWEEP_FAILED: 'OPT_PARETO_SWEEP_FAILED',
  METRIC_PROVIDER_FAILED: 'OPT_METRIC_PROVIDER_FAILED',
  TOOL_UNKNOWN: 'OPT_TOOL_UNKNOWN',
} as const;

export type OptimizationRefusalCode =
  (typeof OPTIMIZATION_REFUSAL_CODES)[keyof typeof OPTIMIZATION_REFUSAL_CODES];

export const OPTIMIZATION_LIFECYCLE_TOOL_NAMES = [
  'optimize_goal_seek',
  'optimize_multivariate',
  'optimize_pareto_sweep',
] as const;

export type OptimizationLifecycleToolName =
  (typeof OPTIMIZATION_LIFECYCLE_TOOL_NAMES)[number];

export interface OptimizationMcpToolDescriptor {
  readonly name: OptimizationLifecycleToolName;
  readonly description: string;
  readonly inputSchema: {
    readonly type: 'object';
    readonly required: readonly string[];
    readonly properties: Readonly<Record<string, unknown>>;
  };
}

export const OPTIMIZATION_LIFECYCLE_TOOLS: readonly OptimizationMcpToolDescriptor[] = [
  {
    name: 'optimize_goal_seek',
    description: 'Solve a single-variable parametric goal seek, compute baseline delta, re-verify requirements, record an outcome ledger entry, and attach an evidence hash.',
    inputSchema: {
      type: 'object',
      required: ['doc', 'parameter', 'min', 'max', 'metric', 'target'],
      properties: {
        doc: { type: 'object', description: 'Baseline StudioDoc.' },
        parameter: { type: 'string', description: 'Parameter name to vary.' },
        min: { type: 'number' },
        max: { type: 'number' },
        metric: { type: 'object', description: 'BehavioralMetricSpec or AnalysisMetricSpec JSON.' },
        target: { type: 'number' },
        tolerance: { type: 'number' },
      },
    },
  },
  {
    name: 'optimize_multivariate',
    description: 'Run constrained multivariate behavioral optimization (e.g., minimize mass), compute baseline delta, re-verify requirements, record an outcome ledger entry, and attach an evidence hash.',
    inputSchema: {
      type: 'object',
      required: ['doc', 'variables', 'objective', 'goal'],
      properties: {
        doc: { type: 'object', description: 'Baseline StudioDoc.' },
        variables: { type: 'array', description: 'Design variable definitions.' },
        objective: { type: 'object', description: 'BehavioralMetricSpec or AnalysisMetricSpec JSON.' },
        goal: { type: 'string', enum: ['minimize', 'maximize'] },
        constraints: { type: 'array', description: 'Optional behavioral or analysis constraints.' },
        maxEvaluations: { type: 'number' },
      },
    },
  },
  {
    name: 'optimize_pareto_sweep',
    description: 'Sweep design variables via Cartesian grid or seeded LHS (design-sweep.ts), extract the NSGA-II Pareto frontier and Utopia knee-point recommendation, record an outcome ledger entry, and attach an evidence hash.',
    inputSchema: {
      type: 'object',
      required: ['doc', 'variables', 'objectives'],
      properties: {
        doc: { type: 'object', description: 'Baseline StudioDoc.' },
        variables: { type: 'array', description: 'Design variables with min/max bounds or discrete values.' },
        objectives: { type: 'array', description: 'Two or more objective descriptors ({ id?, metric, goal, weight? }).' },
        constraints: { type: 'array', description: 'Optional geometric or analysis constraints.' },
        strategy: { type: 'string', enum: ['grid', 'lhs'] },
        stepsPerVariable: { type: 'number' },
        sampleCount: { type: 'number' },
        seed: { type: 'number' },
        applyRecommended: { type: 'boolean' },
        applyCandidateIndex: { type: 'integer' },
      },
    },
  },
];

// ---------------------------------------------------------------------------
// Extensible Analysis Metric Provider Interface (#4787 Deliverable 4)
// ---------------------------------------------------------------------------

export interface AnalysisMetricSpec {
  readonly kind: 'analysis';
  /** Registered metric name (e.g. 'fea_max_von_mises_mpa', 'fea_min_safety_factor', 'thermal_max_temp_c', or custom aero/CFD metric). */
  readonly metric: string;
  /** Optional provider-specific analysis input configuration. */
  readonly options?: Readonly<Record<string, unknown>>;
}

export type OptimizationMetricSpec = BehavioralMetricSpec | AnalysisMetricSpec;

export interface OptimizationConstraintSpec {
  readonly id?: string;
  readonly metric: OptimizationMetricSpec;
  readonly op: '<=' | '>=' | '==';
  readonly value: number;
  readonly tolerance?: number;
}

export interface OptimizationMetricMeasurement {
  readonly ok: boolean;
  readonly value: number;
  readonly unit?: string;
  readonly providerId?: string;
  readonly providerError?: boolean;
  readonly error?: string;
}

export interface OptimizationMetricProviderContext {
  readonly quality: number;
  /** Per-candidate cache so multiple FEA/thermal metrics on the same candidate solve once. */
  readonly cache: Map<string, unknown>;
}

export interface OptimizationMetricProvider {
  readonly id: string;
  readonly metrics: readonly string[];
  supports(spec: AnalysisMetricSpec): boolean;
  measure(
    doc: StudioDoc,
    spec: AnalysisMetricSpec,
    context: OptimizationMetricProviderContext,
  ): Promise<OptimizationMetricMeasurement> | OptimizationMetricMeasurement;
}

export function isAnalysisMetricSpec(spec: unknown): spec is AnalysisMetricSpec {
  return (
    typeof spec === 'object' &&
    spec !== null &&
    !Array.isArray(spec) &&
    (spec as { kind?: unknown }).kind === 'analysis' &&
    typeof (spec as { metric?: unknown }).metric === 'string' &&
    (spec as { metric: string }).metric.trim().length > 0
  );
}

const FEA_METRIC_KEYS = [
  'fea_max_von_mises_mpa',
  'fea_min_safety_factor',
  'fea_max_displacement_mm',
  'fea_strain_energy_nmm',
] as const;

const THERMAL_METRIC_KEYS = [
  'thermal_max_temp_c',
  'thermal_min_temp_c',
  'thermal_mean_temp_c',
  'thermal_delta_temp_c',
  'thermal_max_heat_flux_w_m2',
] as const;

function canonicalOptionsKey(prefix: string, options?: Readonly<Record<string, unknown>>): string {
  if (!options) return `${prefix}:{}`;
  const keys = Object.keys(options).sort();
  const normalized: Record<string, unknown> = Object.create(null);
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(options, key) || !isSafeKey(key)) continue;
    normalized[key] = options[key];
  }
  return `${prefix}:${JSON.stringify(normalized)}`;
}

/** Built-in structural Hex8 FEA metric provider backed by `analyzeFeaForDoc`. */
export function createFeaMetricProvider(): OptimizationMetricProvider {
  const supported = new Set<string>(FEA_METRIC_KEYS);
  return {
    id: 'fea-structural',
    metrics: FEA_METRIC_KEYS,
    supports(spec: AnalysisMetricSpec): boolean {
      return supported.has(spec.metric);
    },
    measure(
      doc: StudioDoc,
      spec: AnalysisMetricSpec,
      context: OptimizationMetricProviderContext,
    ): OptimizationMetricMeasurement {
      try {
        const cacheKey = canonicalOptionsKey('fea', spec.options);
        let report = context.cache.get(cacheKey) as AnalyzeFeaReport | undefined;
        if (!report) {
          report = analyzeFeaForDoc(doc, (spec.options ?? {}) as AnalyzeFeaInput);
          context.cache.set(cacheKey, report);
        }
        switch (spec.metric) {
          case 'fea_max_von_mises_mpa':
            return { ok: Number.isFinite(report.maxVonMisesMPa), value: report.maxVonMisesMPa, unit: 'MPa', providerId: 'fea-structural' };
          case 'fea_min_safety_factor':
            return { ok: Number.isFinite(report.minSafetyFactor), value: report.minSafetyFactor, unit: 'ratio', providerId: 'fea-structural' };
          case 'fea_max_displacement_mm':
            return { ok: Number.isFinite(report.maxDisplacementMM), value: report.maxDisplacementMM, unit: 'mm', providerId: 'fea-structural' };
          case 'fea_strain_energy_nmm':
            return { ok: Number.isFinite(report.strainEnergyNMM), value: report.strainEnergyNMM, unit: 'N·mm', providerId: 'fea-structural' };
          default:
            return { ok: false, value: Number.NaN, providerId: 'fea-structural', error: `Unsupported FEA metric "${spec.metric}".` };
        }
      } catch (err) {
        return {
          ok: false,
          value: Number.NaN,
          providerId: 'fea-structural',
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },
  };
}

/** Built-in 3D thermal conduction metric provider backed by `analyzeThermalForDoc`. */
export function createThermalMetricProvider(): OptimizationMetricProvider {
  const supported = new Set<string>(THERMAL_METRIC_KEYS);
  return {
    id: 'thermal-conduction',
    metrics: THERMAL_METRIC_KEYS,
    supports(spec: AnalysisMetricSpec): boolean {
      return supported.has(spec.metric);
    },
    measure(
      doc: StudioDoc,
      spec: AnalysisMetricSpec,
      context: OptimizationMetricProviderContext,
    ): OptimizationMetricMeasurement {
      try {
        const cacheKey = canonicalOptionsKey('thermal', spec.options);
        let report = context.cache.get(cacheKey) as AnalyzeThermalReport | undefined;
        if (!report) {
          report = analyzeThermalForDoc(doc, (spec.options ?? {}) as AnalyzeThermalInput);
          context.cache.set(cacheKey, report);
        }
        switch (spec.metric) {
          case 'thermal_max_temp_c':
            return { ok: Number.isFinite(report.maxTempC), value: report.maxTempC, unit: 'C', providerId: 'thermal-conduction' };
          case 'thermal_min_temp_c':
            return { ok: Number.isFinite(report.minTempC), value: report.minTempC, unit: 'C', providerId: 'thermal-conduction' };
          case 'thermal_mean_temp_c':
            return { ok: Number.isFinite(report.meanTempC), value: report.meanTempC, unit: 'C', providerId: 'thermal-conduction' };
          case 'thermal_delta_temp_c':
            return { ok: Number.isFinite(report.deltaTempC), value: report.deltaTempC, unit: 'C', providerId: 'thermal-conduction' };
          case 'thermal_max_heat_flux_w_m2':
            return { ok: Number.isFinite(report.maxHeatFluxWPerM2), value: report.maxHeatFluxWPerM2, unit: 'W/m^2', providerId: 'thermal-conduction' };
          default:
            return { ok: false, value: Number.NaN, providerId: 'thermal-conduction', error: `Unsupported thermal metric "${spec.metric}".` };
        }
      } catch (err) {
        return {
          ok: false,
          value: Number.NaN,
          providerId: 'thermal-conduction',
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },
  };
}

export const DEFAULT_OPTIMIZATION_METRIC_PROVIDERS: readonly OptimizationMetricProvider[] = Object.freeze([
  createFeaMetricProvider(),
  createThermalMetricProvider(),
]);

function behavioralMetricUnit(spec: BehavioralMetricSpec): string {
  switch (spec.kind) {
    case 'mass':
      return 'g';
    case 'volume':
      return 'mm^3';
    case 'surfaceArea':
      return 'mm^2';
    case 'cgX':
    case 'cgY':
    case 'cgZ':
    case 'bboxX':
    case 'bboxY':
    case 'bboxZ':
      return 'mm';
    case 'inertiaXX':
    case 'inertiaYY':
    case 'inertiaZZ':
      return 'g·mm^2';
    default:
      return 'unit';
  }
}

function metricLabel(spec: OptimizationMetricSpec, fallbackId?: string): string {
  if (fallbackId && isSafeKey(fallbackId)) return fallbackId.trim();
  if (isAnalysisMetricSpec(spec)) return spec.metric.trim();
  return spec.kind;
}

/**
 * Evaluates either a geometric `BehavioralMetricSpec` or an `AnalysisMetricSpec`
 * via registered `OptimizationMetricProvider` instances (custom providers take precedence).
 */
export async function measureOptimizationMetric(
  doc: StudioDoc,
  spec: OptimizationMetricSpec,
  options?: {
    readonly quality?: number;
    readonly metricProviders?: readonly OptimizationMetricProvider[];
    readonly context?: OptimizationMetricProviderContext;
  },
): Promise<OptimizationMetricMeasurement> {
  const quality = options?.quality ?? 8;
  const specError = validateMetricSpec(spec, 'metric');
  if (specError) {
    return {
      ok: false,
      value: Number.NaN,
      error: specError,
    };
  }
  if (!isAnalysisMetricSpec(spec)) {
    try {
      const measured = measureBehavioralMetric(doc, spec, quality);
      return {
        ok: measured.ok && Number.isFinite(measured.value),
        value: measured.value,
        unit: behavioralMetricUnit(spec),
        providerId: 'behavioral-geometry',
        ...(measured.error ? { error: measured.error } : {}),
      };
    } catch (err) {
      return {
        ok: false,
        value: Number.NaN,
        providerId: 'behavioral-geometry',
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  const providers = [
    ...(options?.metricProviders ?? []),
    ...DEFAULT_OPTIMIZATION_METRIC_PROVIDERS,
  ];
  let provider: OptimizationMetricProvider | undefined;
  for (const candidate of providers) {
    try {
      if (candidate.supports(spec)) {
        provider = candidate;
        break;
      }
    } catch (err) {
      return {
        ok: false,
        value: Number.NaN,
        providerId: candidate.id,
        providerError: true,
        error: `Provider "${candidate.id}" supports() threw: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }
  if (!provider) {
    const known = providers.flatMap(p => p.metrics);
    return {
      ok: false,
      value: Number.NaN,
      error: `No OptimizationMetricProvider registered for analysis metric "${spec.metric}". Available: ${known.join(', ')}.`,
    };
  }

  const ctx: OptimizationMetricProviderContext = options?.context ?? {
    quality,
    cache: new Map<string, unknown>(),
  };
  let out: OptimizationMetricMeasurement;
  try {
    out = await provider.measure(doc, spec, ctx);
  } catch (err) {
    return {
      ok: false,
      value: Number.NaN,
      providerId: provider.id,
      providerError: true,
      error: `Provider "${provider.id}" measure() threw: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  if (!out || typeof out !== 'object' || !out.ok || !Number.isFinite(out.value)) {
    return {
      ok: false,
      value: Number.NaN,
      providerId: out?.providerId ?? provider.id,
      ...(out?.unit ? { unit: out.unit } : {}),
      error: out?.error ?? `Provider "${provider.id}" returned non-finite value for "${spec.metric}".`,
    };
  }
  return {
    ok: true,
    value: out.value,
    providerId: out.providerId ?? provider.id,
    ...(out.unit ? { unit: out.unit } : {}),
  };
}

// ---------------------------------------------------------------------------
// Shared Result Types
// ---------------------------------------------------------------------------

export interface MetricDelta {
  readonly baseline: number | null;
  readonly optimized: number | null;
  readonly absolute: number | null;
  readonly relative: number | null;
}

export interface OptimizationEvidence {
  readonly hash: string;
  readonly baselineModelHash: string;
  readonly optimizedModelHash: string;
  readonly verifiedAt: string;
  readonly requirementCheck: {
    readonly ran: boolean;
    readonly summary?: OptimizationSpecReport['summary'];
    readonly failures?: OptimizationSpecReport['failures'];
    readonly unknowns?: OptimizationSpecReport['unknowns'];
    readonly skippedReason?: string;
  };
}

export interface OptimizationRefusalResult {
  readonly ok: false;
  readonly refusal: CliRefusal;
}

export type OptimizationOutcome<T> = T | OptimizationRefusalResult;

export interface GoalSeekLifecycleResult {
  readonly ok: true;
  readonly result: GoalSeekResult;
  readonly delta: MetricDelta;
  readonly evidence: OptimizationEvidence;
  readonly outcomeLedgerEntry: OutcomeLedgerRecord;
  readonly sweepLedgerEntry: DesignSweepLedgerEntry;
}

export interface MultivariateLifecycleResult {
  readonly ok: true;
  readonly result: BehavioralOptimizationResult;
  readonly delta: MetricDelta;
  readonly evidence: OptimizationEvidence;
  readonly outcomeLedgerEntry: OutcomeLedgerRecord;
  readonly sweepLedgerEntry: DesignSweepLedgerEntry;
}

export interface ParetoObjectiveSpec {
  readonly id?: string;
  readonly metric: OptimizationMetricSpec;
  readonly goal: 'minimize' | 'maximize';
  readonly weight?: number;
}

export interface ParetoSweepVariableSpec {
  readonly parameter: string;
  readonly min?: number;
  readonly max?: number;
  readonly steps?: number;
  readonly values?: readonly number[];
  readonly initial?: number;
}

export interface ParetoSamplePoint {
  readonly sampleIndex: number;
  readonly variables: Readonly<Record<string, number>>;
  readonly objectives: readonly number[];
  readonly metrics?: Readonly<Record<string, number>>;
  readonly feasible: boolean;
  readonly dominated: boolean;
  readonly paretoRank: number;
  readonly utopiaDistance?: number;
  readonly violatedConstraints?: readonly string[];
}

export interface ParetoSweepInput {
  readonly doc: StudioDoc;
  readonly variables: readonly (BehavioralVariable | ParetoSweepVariableSpec)[];
  readonly objectives: readonly ParetoObjectiveSpec[];
  readonly constraints?: readonly OptimizationConstraintSpec[];
  readonly strategy?: 'grid' | 'lhs';
  readonly stepsPerVariable?: number;
  readonly sampleCount?: number;
  readonly seed?: number;
  readonly quality?: number;
  readonly applyRecommended?: boolean;
  readonly applyCandidateIndex?: number;
  readonly metricProviders?: readonly OptimizationMetricProvider[];
  readonly actor?: OutcomeActor;
  readonly evaluate?: OptimizationEvaluate;
}

export interface ParetoSweepLifecycleResult {
  readonly ok: true;
  readonly strategy: 'grid' | 'lhs';
  readonly seed?: number;
  readonly totalSamples: number;
  readonly feasibleSamples: number;
  readonly failedSamples: number;
  readonly samples: readonly ParetoSamplePoint[];
  readonly frontier: readonly ParetoSamplePoint[];
  readonly recommended: ParetoSamplePoint | null;
  readonly selectedCandidate: ParetoSamplePoint | null;
  readonly selectedCandidateIndex: number | null;
  readonly deltas: readonly MetricDelta[];
  readonly bestDoc: StudioDoc;
  readonly evidence: OptimizationEvidence;
  readonly outcomeLedgerEntry: OutcomeLedgerRecord;
  readonly sweepLedgerEntry: DesignSweepLedgerEntry;
}

export interface GoalSeekLifecycleOptions extends Omit<GoalSeekOptions, 'metric'> {
  readonly metric: OptimizationMetricSpec;
  readonly metricProviders?: readonly OptimizationMetricProvider[];
  readonly actor?: OutcomeActor;
  readonly evaluate?: OptimizationEvaluate;
}

export interface MultivariateLifecycleOptions extends Omit<BehavioralOptimizationOptions, 'objective' | 'constraints'> {
  readonly objective: OptimizationMetricSpec;
  readonly constraints?: readonly OptimizationConstraintSpec[];
  readonly metricProviders?: readonly OptimizationMetricProvider[];
  readonly actor?: OutcomeActor;
  readonly evaluate?: OptimizationEvaluate;
}

const DEFAULT_LEDGER_ACTOR: OutcomeActor = Object.freeze({
  kind: 'agent',
  id: 'barocss-cad-mcp',
  name: 'barocss-cad-optimization',
});

function makeRefusal(
  code: OptimizationRefusalCode,
  message: string,
): OptimizationRefusalResult {
  return {
    ok: false,
    refusal: { code, message },
  };
}

function computeDelta(baseline: number | null, optimized: number | null): MetricDelta {
  if (
    baseline === null ||
    optimized === null ||
    !Number.isFinite(baseline) ||
    !Number.isFinite(optimized)
  ) {
    return {
      baseline: baseline !== null && Number.isFinite(baseline) ? baseline : null,
      optimized: optimized !== null && Number.isFinite(optimized) ? optimized : null,
      absolute: null,
      relative: null,
    };
  }
  const absolute = optimized - baseline;
  const relative = Math.abs(baseline) > 1e-12 ? absolute / Math.abs(baseline) : null;
  return { baseline, optimized, absolute, relative };
}

function sha256Hex(payload: unknown): string {
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

async function buildEvidence(
  baselineDoc: StudioDoc,
  optimizedDoc: StudioDoc,
  deltaPayload: unknown,
  evaluate?: OptimizationEvaluate,
): Promise<OptimizationEvidence> {
  const baselineModelHash = modelHash(baselineDoc);
  const optimizedModelHash = modelHash(optimizedDoc);
  const verifiedAt = new Date().toISOString();

  let requirementCheck: OptimizationEvidence['requirementCheck'];
  if (!evaluate) {
    requirementCheck = {
      ran: false,
      skippedReason: 'no evaluator callback supplied',
    };
  } else {
    const evaluated = await evaluate(optimizedDoc);
    if (!evaluated || !evaluated.ok) {
      requirementCheck = {
        ran: false,
        skippedReason: 'optimized document failed to evaluate',
      };
    } else {
      const report = await checkSpec(optimizedDoc, evaluated.bodies, evaluate);
      requirementCheck = {
        ran: true,
        summary: report.summary,
        failures: report.failures,
        unknowns: report.unknowns,
      };
    }
  }

  const hash = sha256Hex({
    baselineModelHash,
    optimizedModelHash,
    delta: deltaPayload,
    requirementSummary: requirementCheck.summary ?? null,
  });

  return {
    hash,
    baselineModelHash,
    optimizedModelHash,
    verifiedAt,
    requirementCheck,
  };
}

function withParams(doc: StudioDoc, values: Readonly<Record<string, number>>): StudioDoc {
  const nextParams: Record<string, number> = { ...(doc.parameters ?? {}) };
  for (const key of Object.keys(values)) {
    if (!Object.prototype.hasOwnProperty.call(values, key)) continue;
    if (!isSafeKey(key)) {
      throw new RangeError(`Unsafe parameter name "${key}".`);
    }
    const val = values[key];
    if (typeof val !== 'number' || !Number.isFinite(val)) {
      throw new RangeError(`Parameter "${key}" must be finite.`);
    }
    nextParams[key] = val;
  }
  return {
    ...doc,
    parameters: nextParams,
  };
}

function buildLedgerEntries(args: {
  readonly operation: OptimizationLifecycleToolName;
  readonly baselineDoc: StudioDoc;
  readonly resultDoc: StudioDoc;
  readonly baselineMetrics: Readonly<Record<string, number | null>>;
  readonly resultMetrics: Readonly<Record<string, number | null>>;
  readonly units: Readonly<Record<string, string>>;
  readonly evidence: OptimizationEvidence;
  readonly candidateCount: number;
  readonly paretoCount: number;
  readonly selectedCandidateId?: string;
  readonly actor?: OutcomeActor;
}): {
  readonly outcomeLedgerEntry: OutcomeLedgerRecord;
  readonly sweepLedgerEntry: DesignSweepLedgerEntry;
} {
  const baseRev = revisionOf(args.baselineDoc);
  const resRev = revisionOf(args.resultDoc);
  const outcomeLedgerEntry = recordOutcomeLedgerEntry({
    actor: args.actor ?? DEFAULT_LEDGER_ACTOR,
    operation: args.operation,
    baseline: {
      revision: baseRev,
      metrics: args.baselineMetrics,
    },
    result: {
      revision: resRev,
      metrics: args.resultMetrics,
    },
    evidenceHash: args.evidence.hash,
    recordedAt: args.evidence.verifiedAt,
  });

  const beforeSnapshots: DesignSweepMetricSnapshot[] = [];
  const afterSnapshots: DesignSweepMetricSnapshot[] = [];
  for (const key of Object.keys(args.baselineMetrics).sort()) {
    const bv = args.baselineMetrics[key];
    if (typeof bv === 'number' && Number.isFinite(bv)) {
      beforeSnapshots.push({ name: key, value: bv, unit: args.units[key] ?? '' });
    }
  }
  for (const key of Object.keys(args.resultMetrics).sort()) {
    const rv = args.resultMetrics[key];
    if (typeof rv === 'number' && Number.isFinite(rv)) {
      afterSnapshots.push({ name: key, value: rv, unit: args.units[key] ?? '' });
    }
  }

  const safeCandidateCount = Math.max(0, Math.floor(args.candidateCount));
  const safeParetoCount = Math.max(0, Math.min(safeCandidateCount, Math.floor(args.paretoCount)));
  const sweepLedgerEntry = createDesignSweepLedgerEntry({
    runId: outcomeLedgerEntry.id,
    toolName: args.operation,
    baseRevision: 0,
    resultRevision: baseRev === resRev ? 0 : 1,
    beforeMetrics: beforeSnapshots,
    afterMetrics: afterSnapshots,
    candidateCount: safeCandidateCount,
    paretoCount: safeParetoCount,
    ...(args.selectedCandidateId ? { selectedCandidateId: args.selectedCandidateId } : {}),
  });

  return { outcomeLedgerEntry, sweepLedgerEntry };
}

/** Deterministic async goal-seek solver for AnalysisMetricSpec (FEA/thermal/custom providers). */
async function solveAnalysisGoalSeek(
  doc: StudioDoc,
  options: GoalSeekLifecycleOptions,
): Promise<GoalSeekResult> {
  const { parameter, min, max, metric, target } = options;
  const tolerance = options.tolerance ?? 1e-3;
  const paramTolerance = options.paramTolerance ?? 1e-4;
  const maxIterations = Math.max(4, Math.min(40, Math.floor(options.maxIterations ?? 16)));
  const bracketSteps = Math.max(2, Math.min(16, Math.floor(options.bracketScanSteps ?? 6)));
  const quality = options.quality ?? 8;

  const history: Array<{
    readonly iteration: number;
    readonly parameterValue: number;
    readonly measured: number;
    readonly residual: number;
    readonly method: 'bracket' | 'brent-iqi' | 'brent-secant' | 'bisection';
  }> = [];

  let bestP = min;
  let bestVal = Number.NaN;
  let bestAbsErr = Infinity;
  let evaluations = 0;

  const evalAt = async (p: number, method: 'bracket' | 'brent-iqi' | 'brent-secant' | 'bisection') => {
    const cand = withParams(doc, { [parameter]: p });
    const m = await measureOptimizationMetric(cand, metric, {
      quality,
      metricProviders: options.metricProviders,
    });
    evaluations++;
    if (!m.ok || !Number.isFinite(m.value)) return null;
    const residual = m.value - target;
    history.push({
      iteration: evaluations,
      parameterValue: p,
      measured: m.value,
      residual,
      method,
    });
    if (Math.abs(residual) < bestAbsErr) {
      bestAbsErr = Math.abs(residual);
      bestP = p;
      bestVal = m.value;
    }
    return { p, value: m.value, residual };
  };

  // Scan for a sign-change bracket
  let prevSample: { p: number; value: number; residual: number } | null = null;
  let bracket: [{ p: number; residual: number }, { p: number; residual: number }] | null = null;

  for (let i = 0; i <= bracketSteps; i++) {
    const p = min + ((max - min) * i) / bracketSteps;
    const s = await evalAt(p, 'bracket');
    if (!s) continue;
    if (Math.abs(s.residual) <= tolerance) {
      return {
        converged: true,
        parameter,
        value: s.p,
        measured: s.value,
        target,
        residual: s.residual,
        iterations: history.length,
        evaluations,
        doc: withParams(doc, { [parameter]: s.p }),
        history,
      };
    }
    if (prevSample && prevSample.residual * s.residual < 0) {
      bracket = [prevSample, s];
      break;
    }
    prevSample = s;
  }

  let converged = false;
  if (bracket) {
    let a = bracket[0];
    let b = bracket[1];
    for (let iter = 0; iter < maxIterations; iter++) {
      if (Math.abs(b.p - a.p) <= paramTolerance) {
        converged = Math.abs(bestVal - target) <= tolerance;
        break;
      }
      // Secant clamped to bracket midpoint fallback
      const denom = b.residual - a.residual;
      let nextP = Math.abs(denom) > 1e-12 ? b.p - (b.residual * (b.p - a.p)) / denom : 0.5 * (a.p + b.p);
      let method: 'brent-secant' | 'bisection' = 'brent-secant';
      const lo = Math.min(a.p, b.p);
      const hi = Math.max(a.p, b.p);
      const margin = 0.05 * (hi - lo);
      if (!Number.isFinite(nextP) || nextP <= lo + margin || nextP >= hi - margin) {
        nextP = 0.5 * (a.p + b.p);
        method = 'bisection';
      }
      const s = await evalAt(nextP, method);
      if (!s) break;
      if (Math.abs(s.residual) <= tolerance) {
        converged = true;
        break;
      }
      if (a.residual * s.residual <= 0) {
        b = s;
      } else {
        a = s;
      }
    }
  }

  if (!Number.isFinite(bestVal)) {
    throw new Error(`Goal seek could not evaluate analysis metric for parameter "${parameter}".`);
  }

  return {
    converged: converged || bestAbsErr <= tolerance,
    parameter,
    value: bestP,
    measured: bestVal,
    target,
    residual: bestVal - target,
    iterations: history.length,
    evaluations,
    doc: withParams(doc, { [parameter]: bestP }),
    history,
  };
}

/** Deterministic constrained search for multivariate optimization when AnalysisMetricSpec is used. */
async function solveAnalysisMultivariate(
  doc: StudioDoc,
  options: MultivariateLifecycleOptions,
): Promise<BehavioralOptimizationResult> {
  const vars = options.variables;
  const quality = options.quality ?? 8;
  const maxEvals = Math.max(vars.length * 3, Math.min(128, Math.floor(options.maxEvaluations ?? 36)));
  const constraints = options.constraints ?? [];
  const sign = options.goal === 'minimize' ? 1 : -1;

  let evaluations = 0;
  let bestParams: Record<string, number> | null = null;
  let bestObj = Number.NaN;
  let bestScore = Infinity;
  let bestFeasible = false;
  let bestViolations: Array<{ readonly index: number; readonly measured: number | null; readonly violation: number }> = [];

  const history: Array<{
    readonly evaluation: number;
    readonly objectiveValue: number;
    readonly maxViolation: number;
    readonly variables: Readonly<Record<string, number>>;
  }> = [];

  const evaluateCandidate = async (params: Record<string, number>) => {
    const cand = withParams(doc, params);
    const ctx: OptimizationMetricProviderContext = { quality, cache: new Map<string, unknown>() };
    const objMeasured = await measureOptimizationMetric(cand, options.objective, {
      quality,
      metricProviders: options.metricProviders,
      context: ctx,
    });
    evaluations++;
    if (!objMeasured.ok || !Number.isFinite(objMeasured.value)) return null;

    let maxViolation = 0;
    const violations: Array<{ readonly index: number; readonly measured: number | null; readonly violation: number }> = [];
    for (let i = 0; i < constraints.length; i++) {
      const c = constraints[i];
      const cm = await measureOptimizationMetric(cand, c.metric, {
        quality,
        metricProviders: options.metricProviders,
        context: ctx,
      });
      const tol = c.tolerance ?? 1e-4;
      let viol = 0;
      if (!cm.ok || !Number.isFinite(cm.value)) {
        viol = 1e6;
      } else if (c.op === '<=') {
        viol = Math.max(0, cm.value - c.value - tol);
      } else if (c.op === '>=') {
        viol = Math.max(0, c.value - cm.value - tol);
      } else {
        viol = Math.max(0, Math.abs(cm.value - c.value) - tol);
      }
      if (viol > maxViolation) maxViolation = viol;
      violations.push({ index: i, measured: cm.ok ? cm.value : null, violation: viol });
    }

    history.push({
      evaluation: evaluations,
      objectiveValue: objMeasured.value,
      maxViolation,
      variables: { ...params },
    });

    const feasible = maxViolation <= 0;
    const score = objMeasured.value * sign;
    const better =
      bestParams === null ||
      (feasible && !bestFeasible) ||
      (feasible === bestFeasible &&
        (feasible ? score < bestScore : maxViolation < (bestViolations.reduce((m, v) => Math.max(m, v.violation), 0) || Infinity)));

    if (better) {
      bestParams = { ...params };
      bestObj = objMeasured.value;
      bestScore = score;
      bestFeasible = feasible;
      bestViolations = violations;
    }
    return { objective: objMeasured.value, feasible, score };
  };

  // Phase 1: evaluate initial + midpoint + coarse LHS/sweep points
  const initial: Record<string, number> = {};
  for (const v of vars) {
    const start =
      typeof v.initial === 'number' && Number.isFinite(v.initial)
        ? Math.min(v.max, Math.max(v.min, v.initial))
        : 0.5 * (v.min + v.max);
    initial[v.parameter] = start;
  }
  await evaluateCandidate(initial);

  // Coordinate-wise pattern search refinement
  const steps: Record<string, number> = {};
  for (const v of vars) {
    steps[v.parameter] = 0.25 * (v.max - v.min);
  }
  let current = { ...(bestParams ?? initial) };
  for (let round = 0; round < 6 && evaluations < maxEvals; round++) {
    let improved = false;
    for (const v of vars) {
      if (evaluations >= maxEvals) break;
      const step = steps[v.parameter];
      for (const dir of [-1, 1] as const) {
        if (evaluations >= maxEvals) break;
        const candidateVal = Math.min(v.max, Math.max(v.min, current[v.parameter] + dir * step));
        if (Math.abs(candidateVal - current[v.parameter]) <= 1e-9) continue;
        const prevBestScore: number = bestScore;
        const prevBestFeasible: boolean = bestFeasible;
        await evaluateCandidate({ ...current, [v.parameter]: candidateVal });
        if ((bestFeasible && !prevBestFeasible) || (bestFeasible === prevBestFeasible && bestScore < prevBestScore - 1e-9)) {
          current = { ...bestParams! };
          improved = true;
        }
      }
    }
    if (!improved) {
      for (const v of vars) steps[v.parameter] *= 0.5;
    }
  }

  if (!bestParams || !Number.isFinite(bestObj)) {
    throw new Error('Multivariate analysis optimization produced no valid candidate evaluations.');
  }

  return {
    converged: bestFeasible,
    feasible: bestFeasible,
    goal: options.goal,
    variables: bestParams,
    objectiveValue: bestObj,
    constraintResults: bestViolations.map((v, idx) => {
      const c = constraints[idx];
      return {
        id: c.id ?? `constraint_${idx}`,
        op: c.op,
        target: c.value,
        measured: v.measured ?? Number.NaN,
        satisfied: v.violation <= 0,
        violation: v.violation,
      };
    }),
    evaluations,
    history,
    doc: withParams(doc, bestParams),
  };
}

/** Run parametric goal-seek, compute baseline delta, re-verify requirements, record outcome ledger, and attach evidence hash. */
export async function runGoalSeekWithEvidence(
  doc: StudioDoc,
  options: GoalSeekLifecycleOptions,
): Promise<OptimizationOutcome<GoalSeekLifecycleResult>> {
  if (!doc || typeof doc !== 'object') {
    return makeRefusal(OPTIMIZATION_REFUSAL_CODES.INVALID_INPUT, 'A valid StudioDoc is required.');
  }
  if (!isSafeKey(options?.parameter)) {
    return makeRefusal(OPTIMIZATION_REFUSAL_CODES.INVALID_INPUT, 'A valid parameter name is required.');
  }
  if (
    typeof options.min !== 'number' ||
    typeof options.max !== 'number' ||
    !Number.isFinite(options.min) ||
    !Number.isFinite(options.max) ||
    options.min >= options.max
  ) {
    return makeRefusal(OPTIMIZATION_REFUSAL_CODES.INVALID_INPUT, 'Goal seek requires finite bounds with min < max.');
  }
  if (typeof options.target !== 'number' || !Number.isFinite(options.target)) {
    return makeRefusal(OPTIMIZATION_REFUSAL_CODES.INVALID_INPUT, 'Goal seek requires a finite numeric target.');
  }
  const metricErr = validateMetricSpec(options.metric, 'metric');
  if (metricErr) {
    return makeRefusal(OPTIMIZATION_REFUSAL_CODES.INVALID_INPUT, metricErr);
  }

  try {
    const quality = options.quality ?? 8;
    const baselineMeasured = await measureOptimizationMetric(doc, options.metric, {
      quality,
      metricProviders: options.metricProviders,
    });
    if (baselineMeasured.providerError) {
      return makeRefusal(
        OPTIMIZATION_REFUSAL_CODES.METRIC_PROVIDER_FAILED,
        baselineMeasured.error ?? 'Custom metric provider failed during goal-seek baseline evaluation.',
      );
    }
    const baselineValue = baselineMeasured.ok ? baselineMeasured.value : null;

    const result = isAnalysisMetricSpec(options.metric)
      ? await solveAnalysisGoalSeek(doc, options)
      : solveParametricGoalSeek(doc, {
          ...options,
          metric: options.metric,
        });

    const optimizedMeasured = Number.isFinite(result.measured)
      ? { ok: true, value: result.measured, unit: baselineMeasured.unit }
      : await measureOptimizationMetric(result.doc, options.metric, {
          quality,
          metricProviders: options.metricProviders,
        });
    const optimizedValue = optimizedMeasured.ok ? optimizedMeasured.value : null;
    const delta = computeDelta(baselineValue, optimizedValue);
    const evidence = await buildEvidence(doc, result.doc, delta, options.evaluate);

    const key = metricLabel(options.metric);
    const { outcomeLedgerEntry, sweepLedgerEntry } = buildLedgerEntries({
      operation: 'optimize_goal_seek',
      baselineDoc: doc,
      resultDoc: result.doc,
      baselineMetrics: { [key]: baselineValue },
      resultMetrics: { [key]: optimizedValue },
      units: { [key]: baselineMeasured.unit ?? optimizedMeasured.unit ?? '' },
      evidence,
      candidateCount: Math.max(1, result.evaluations),
      paretoCount: result.converged ? 1 : 0,
      selectedCandidateId: `${options.parameter}=${result.value}`,
      actor: options.actor,
    });

    return { ok: true, result, delta, evidence, outcomeLedgerEntry, sweepLedgerEntry };
  } catch (error) {
    const refusal = toCliRefusal(error, OPTIMIZATION_REFUSAL_CODES.GOAL_SEEK_FAILED);
    return makeRefusal(OPTIMIZATION_REFUSAL_CODES.GOAL_SEEK_FAILED, refusal.message);
  }
}

/** Run multivariate behavioral optimization, compute baseline delta, re-verify requirements, record outcome ledger, and attach evidence hash. */
export async function runMultivariateOptimizationWithEvidence(
  doc: StudioDoc,
  options: MultivariateLifecycleOptions,
): Promise<OptimizationOutcome<MultivariateLifecycleResult>> {
  if (!doc || typeof doc !== 'object') {
    return makeRefusal(OPTIMIZATION_REFUSAL_CODES.INVALID_INPUT, 'A valid StudioDoc is required.');
  }
  if (!Array.isArray(options?.variables) || options.variables.length === 0) {
    return makeRefusal(OPTIMIZATION_REFUSAL_CODES.INVALID_INPUT, 'Multivariate optimization requires at least one variable.');
  }
  const seenParams = new Set<string>();
  for (const v of options.variables) {
    if (!v || !isSafeKey(v.parameter)) {
      return makeRefusal(OPTIMIZATION_REFUSAL_CODES.INVALID_INPUT, 'Each variable must have a valid parameter name.');
    }
    if (seenParams.has(v.parameter)) {
      return makeRefusal(OPTIMIZATION_REFUSAL_CODES.INVALID_INPUT, `Duplicate variable parameter "${v.parameter}".`);
    }
    seenParams.add(v.parameter);
    if (typeof v.min !== 'number' || typeof v.max !== 'number' || !Number.isFinite(v.min) || !Number.isFinite(v.max) || v.min >= v.max) {
      return makeRefusal(OPTIMIZATION_REFUSAL_CODES.INVALID_INPUT, `Variable "${v.parameter}" requires finite min < max.`);
    }
  }
  const objErr = validateMetricSpec(options.objective, 'objective');
  if (objErr) {
    return makeRefusal(OPTIMIZATION_REFUSAL_CODES.INVALID_INPUT, objErr);
  }
  for (let i = 0; i < (options.constraints ?? []).length; i++) {
    const c = options.constraints![i];
    if (c.id !== undefined && !isSafeKey(c.id)) {
      return makeRefusal(OPTIMIZATION_REFUSAL_CODES.INVALID_INPUT, `Constraint [${i}] id "${String(c.id)}" is invalid or reserved.`);
    }
    const cErr = validateMetricSpec(c?.metric, `constraints[${i}].metric`);
    if (cErr) {
      return makeRefusal(OPTIMIZATION_REFUSAL_CODES.INVALID_INPUT, cErr);
    }
  }
  if (options.goal !== 'minimize' && options.goal !== 'maximize') {
    return makeRefusal(
      OPTIMIZATION_REFUSAL_CODES.INVALID_INPUT,
      `Invalid optimization goal "${String(options.goal)}". Expected "minimize" or "maximize".`,
    );
  }

  try {
    const quality = options.quality ?? 8;
    const baselineMeasured = await measureOptimizationMetric(doc, options.objective, {
      quality,
      metricProviders: options.metricProviders,
    });
    if (baselineMeasured.providerError) {
      return makeRefusal(
        OPTIMIZATION_REFUSAL_CODES.METRIC_PROVIDER_FAILED,
        baselineMeasured.error ?? 'Custom metric provider failed during multivariate baseline evaluation.',
      );
    }
    const baselineValue = baselineMeasured.ok ? baselineMeasured.value : null;

    const usesAnalysis =
      isAnalysisMetricSpec(options.objective) ||
      (options.constraints ?? []).some(c => isAnalysisMetricSpec(c.metric));

    const result = usesAnalysis
      ? await solveAnalysisMultivariate(doc, options)
      : runBehavioralOptimization(doc, {
          ...options,
          objective: options.objective as BehavioralMetricSpec,
          constraints: options.constraints as readonly BehavioralConstraint[] | undefined,
        });

    const optimizedMeasured = Number.isFinite(result.objectiveValue)
      ? { ok: true, value: result.objectiveValue, unit: baselineMeasured.unit }
      : await measureOptimizationMetric(result.doc, options.objective, {
          quality,
          metricProviders: options.metricProviders,
        });
    const optimizedValue = optimizedMeasured.ok ? optimizedMeasured.value : null;
    const delta = computeDelta(baselineValue, optimizedValue);
    const evidence = await buildEvidence(doc, result.doc, delta, options.evaluate);

    const key = metricLabel(options.objective);
    const { outcomeLedgerEntry, sweepLedgerEntry } = buildLedgerEntries({
      operation: 'optimize_multivariate',
      baselineDoc: doc,
      resultDoc: result.doc,
      baselineMetrics: { [key]: baselineValue },
      resultMetrics: { [key]: optimizedValue },
      units: { [key]: baselineMeasured.unit ?? optimizedMeasured.unit ?? '' },
      evidence,
      candidateCount: Math.max(1, result.evaluations),
      paretoCount: result.feasible ? 1 : 0,
      selectedCandidateId: Object.entries(result.variables).map(([k, v]) => `${k}=${v}`).join(','),
      actor: options.actor,
    });

    return { ok: true, result, delta, evidence, outcomeLedgerEntry, sweepLedgerEntry };
  } catch (error) {
    const refusal = toCliRefusal(error, OPTIMIZATION_REFUSAL_CODES.OPTIMIZATION_FAILED);
    return makeRefusal(OPTIMIZATION_REFUSAL_CODES.OPTIMIZATION_FAILED, refusal.message);
  }
}

/**
 * Evaluate a parametric design sweep (Cartesian grid or seeded LHS via `@barocss/cad-cae` `runDesignSweep`),
 * extract the NSGA-II non-dominated Pareto frontier and Utopia knee-point recommendation,
 * support geometric & analysis (`OptimizationMetricProvider`) objectives/constraints,
 * and record an outcome ledger entry with SHA-256 evidence hash.
 */
export async function runParetoSweepWithEvidence(
  input: ParetoSweepInput,
): Promise<OptimizationOutcome<ParetoSweepLifecycleResult>> {
  if (!input?.doc || !Array.isArray(input.variables) || input.variables.length === 0) {
    return makeRefusal(
      OPTIMIZATION_REFUSAL_CODES.INVALID_INPUT,
      'Pareto sweep requires a StudioDoc and at least one variable.',
    );
  }
  if (!Array.isArray(input.objectives) || input.objectives.length < 2) {
    return makeRefusal(
      OPTIMIZATION_REFUSAL_CODES.INVALID_INPUT,
      'Pareto sweep requires at least two objectives.',
    );
  }
  if (input.applyRecommended !== undefined && typeof input.applyRecommended !== 'boolean') {
    return makeRefusal(
      OPTIMIZATION_REFUSAL_CODES.INVALID_INPUT,
      'applyRecommended must be a boolean.',
    );
  }
  if (input.applyRecommended === true && input.applyCandidateIndex !== undefined) {
    return makeRefusal(
      OPTIMIZATION_REFUSAL_CODES.INVALID_INPUT,
      'Specify either applyRecommended or applyCandidateIndex, not both.',
    );
  }
  if (
    input.applyCandidateIndex !== undefined &&
    (typeof input.applyCandidateIndex !== 'number' || !Number.isInteger(input.applyCandidateIndex) || input.applyCandidateIndex < 0)
  ) {
    return makeRefusal(
      OPTIMIZATION_REFUSAL_CODES.INVALID_INPUT,
      'applyCandidateIndex must be a non-negative integer.',
    );
  }

  const strategy: 'grid' | 'lhs' = input.strategy ?? 'grid';
  if (strategy !== 'grid' && strategy !== 'lhs') {
    return makeRefusal(
      OPTIMIZATION_REFUSAL_CODES.INVALID_INPUT,
      `Invalid sweep strategy "${String(input.strategy)}". Expected "grid" or "lhs".`,
    );
  }

  if (
    input.stepsPerVariable !== undefined &&
    (typeof input.stepsPerVariable !== 'number' || !Number.isFinite(input.stepsPerVariable) || input.stepsPerVariable < 2)
  ) {
    return makeRefusal(
      OPTIMIZATION_REFUSAL_CODES.INVALID_INPUT,
      'stepsPerVariable must be a finite number >= 2.',
    );
  }
  if (
    input.sampleCount !== undefined &&
    (typeof input.sampleCount !== 'number' || !Number.isInteger(input.sampleCount) || input.sampleCount < 1)
  ) {
    return makeRefusal(
      OPTIMIZATION_REFUSAL_CODES.INVALID_INPUT,
      'sampleCount must be a positive integer.',
    );
  }
  if (input.seed !== undefined && (typeof input.seed !== 'number' || !Number.isFinite(input.seed))) {
    return makeRefusal(OPTIMIZATION_REFUSAL_CODES.INVALID_INPUT, 'seed must be a finite number.');
  }

  const defaultSteps = Math.max(2, Math.min(8, Math.floor(input.stepsPerVariable ?? 3)));
  const seenParams = new Set<string>();
  const sweepParams: DesignSweepParameter[] = [];
  let gridProduct = 1;

  for (const v of input.variables) {
    if (!v || !isSafeKey(v.parameter)) {
      return makeRefusal(
        OPTIMIZATION_REFUSAL_CODES.INVALID_INPUT,
        'Each Pareto sweep variable must have a valid parameter name.',
      );
    }
    if (seenParams.has(v.parameter)) {
      return makeRefusal(
        OPTIMIZATION_REFUSAL_CODES.INVALID_INPUT,
        `Duplicate variable parameter "${v.parameter}".`,
      );
    }
    seenParams.add(v.parameter);

    const spec = v as ParetoSweepVariableSpec;
    if (Array.isArray(spec.values)) {
      if (spec.values.length === 0 || spec.values.some(x => typeof x !== 'number' || !Number.isFinite(x))) {
        return makeRefusal(
          OPTIMIZATION_REFUSAL_CODES.INVALID_INPUT,
          `Discrete variable "${v.parameter}" must have a non-empty array of finite numbers.`,
        );
      }
      sweepParams.push({ kind: 'discrete', name: v.parameter, values: [...spec.values] });
      gridProduct *= spec.values.length;
    } else {
      if (
        typeof spec.min !== 'number' ||
        typeof spec.max !== 'number' ||
        !Number.isFinite(spec.min) ||
        !Number.isFinite(spec.max) ||
        spec.min >= spec.max
      ) {
        return makeRefusal(
          OPTIMIZATION_REFUSAL_CODES.INVALID_INPUT,
          `Continuous variable "${v.parameter}" requires finite bounds with min < max.`,
        );
      }
      const steps =
        spec.steps !== undefined
          ? Math.floor(spec.steps)
          : defaultSteps;
      if (!Number.isFinite(steps) || steps < 2) {
        return makeRefusal(
          OPTIMIZATION_REFUSAL_CODES.INVALID_INPUT,
          `Variable "${v.parameter}" steps must be >= 2.`,
        );
      }
      sweepParams.push({
        kind: 'continuous',
        name: v.parameter,
        min: spec.min,
        max: spec.max,
        ...(strategy === 'grid' ? { steps } : {}),
      });
      gridProduct *= steps;
    }
  }

  const plannedSamples = strategy === 'lhs' ? (input.sampleCount ?? Math.min(16, Math.max(4, input.variables.length * 4))) : gridProduct;
  if (plannedSamples > MAX_PARETO_SWEEP_SAMPLES) {
    return makeRefusal(
      OPTIMIZATION_REFUSAL_CODES.INVALID_INPUT,
      `Planned sweep size (${plannedSamples}) exceeds safe limit of ${MAX_PARETO_SWEEP_SAMPLES} samples. Reduce stepsPerVariable or sampleCount.`,
    );
  }

  const objectiveKeys: string[] = [];
  const designSweepObjectives: DesignSweepObjective[] = [];
  for (let i = 0; i < input.objectives.length; i++) {
    const obj = input.objectives[i];
    if (!obj || !obj.metric || (obj.goal !== 'minimize' && obj.goal !== 'maximize')) {
      return makeRefusal(
        OPTIMIZATION_REFUSAL_CODES.INVALID_INPUT,
        `Objective [${i}] must specify a metric and goal ("minimize" or "maximize").`,
      );
    }
    if (obj.id !== undefined && !isSafeKey(obj.id)) {
      return makeRefusal(
        OPTIMIZATION_REFUSAL_CODES.INVALID_INPUT,
        `Objective [${i}] id "${String(obj.id)}" is invalid or reserved.`,
      );
    }
    const objMetricErr = validateMetricSpec(obj.metric, `objectives[${i}].metric`);
    if (objMetricErr) {
      return makeRefusal(OPTIMIZATION_REFUSAL_CODES.INVALID_INPUT, objMetricErr);
    }
    if (obj.weight !== undefined && (typeof obj.weight !== 'number' || !Number.isFinite(obj.weight) || obj.weight <= 0)) {
      return makeRefusal(
        OPTIMIZATION_REFUSAL_CODES.INVALID_INPUT,
        `Objective [${i}] weight must be a finite positive number.`,
      );
    }
    const baseKey = metricLabel(obj.metric, obj.id);
    if (!isSafeKey(baseKey)) {
      return makeRefusal(
        OPTIMIZATION_REFUSAL_CODES.INVALID_INPUT,
        `Objective [${i}] resolved key "${baseKey}" is invalid or reserved.`,
      );
    }
    const key = objectiveKeys.includes(baseKey) ? `${baseKey}_${i}` : baseKey;
    objectiveKeys.push(key);
    designSweepObjectives.push({
      key,
      direction: obj.goal === 'minimize' ? 'min' : 'max',
      ...(obj.weight !== undefined ? { weight: obj.weight } : {}),
    });
  }

  const constraints = input.constraints ?? [];
  const constraintKeys: string[] = [];
  const designSweepConstraints: DesignSweepConstraint[] = [];
  for (let i = 0; i < constraints.length; i++) {
    const c = constraints[i];
    if (
      !c ||
      !c.metric ||
      (c.op !== '<=' && c.op !== '>=' && c.op !== '==') ||
      typeof c.value !== 'number' ||
      !Number.isFinite(c.value)
    ) {
      return makeRefusal(
        OPTIMIZATION_REFUSAL_CODES.INVALID_INPUT,
        `Constraint [${i}] must specify metric, op ("<=" | ">=" | "=="), and finite numeric value.`,
      );
    }
    if (c.id !== undefined && !isSafeKey(c.id)) {
      return makeRefusal(
        OPTIMIZATION_REFUSAL_CODES.INVALID_INPUT,
        `Constraint [${i}] id "${String(c.id)}" is invalid or reserved.`,
      );
    }
    const cMetricErr = validateMetricSpec(c.metric, `constraints[${i}].metric`);
    if (cMetricErr) {
      return makeRefusal(OPTIMIZATION_REFUSAL_CODES.INVALID_INPUT, cMetricErr);
    }
    if (c.tolerance !== undefined && (typeof c.tolerance !== 'number' || !Number.isFinite(c.tolerance) || c.tolerance < 0)) {
      return makeRefusal(
        OPTIMIZATION_REFUSAL_CODES.INVALID_INPUT,
        `Constraint [${i}] tolerance must be a finite non-negative number.`,
      );
    }
    const tol = c.tolerance ?? 1e-4;
    const key = `__constraint_${i}_${metricLabel(c.metric)}`;
    constraintKeys.push(key);
    if (c.op === '<=') {
      designSweepConstraints.push({ key, max: c.value + tol });
    } else if (c.op === '>=') {
      designSweepConstraints.push({ key, min: c.value - tol });
    } else {
      designSweepConstraints.push({ key, min: c.value - tol, max: c.value + tol });
    }
  }

  try {
    const quality = input.quality ?? 8;
    const baselineCtx: OptimizationMetricProviderContext = { quality, cache: new Map<string, unknown>() };
    const baselineObjValues: Array<number | null> = [];
    const baselineMetricsMap: Record<string, number | null> = Object.create(null);
    const unitsMap: Record<string, string> = Object.create(null);
    let firstProviderError: string | null = null;

    for (let i = 0; i < input.objectives.length; i++) {
      const m = await measureOptimizationMetric(input.doc, input.objectives[i].metric, {
        quality,
        metricProviders: input.metricProviders,
        context: baselineCtx,
      });
      if (m.providerError) {
        return makeRefusal(
          OPTIMIZATION_REFUSAL_CODES.METRIC_PROVIDER_FAILED,
          m.error ?? `Custom metric provider failed on objective "${objectiveKeys[i]}".`,
        );
      }
      const val = m.ok ? m.value : null;
      baselineObjValues.push(val);
      baselineMetricsMap[objectiveKeys[i]] = val;
      unitsMap[objectiveKeys[i]] = m.unit ?? '';
    }

    const sweepResult = await runDesignSweep({
      strategy,
      parameters: sweepParams,
      ...(strategy === 'lhs' ? { sampleCount: plannedSamples, ...(input.seed !== undefined ? { seed: input.seed } : {}) } : {}),
      objectives: designSweepObjectives,
      constraints: designSweepConstraints,
      concurrency: 1,
      evaluate: async (rawParams) => {
        const numericParams: Record<string, number> = Object.create(null);
        for (const [k, val] of Object.entries(rawParams)) {
          if (typeof val !== 'number' || !Number.isFinite(val)) {
            throw new Error(`Non-numeric design sweep value for parameter "${k}".`);
          }
          numericParams[k] = val;
        }
        const candDoc = withParams(input.doc, numericParams);
        const ctx: OptimizationMetricProviderContext = { quality, cache: new Map<string, unknown>() };
        const metrics: Record<string, number> = Object.create(null);

        for (let i = 0; i < input.objectives.length; i++) {
          const m = await measureOptimizationMetric(candDoc, input.objectives[i].metric, {
            quality,
            metricProviders: input.metricProviders,
            context: ctx,
          });
          if (m.providerError && firstProviderError === null) {
            firstProviderError = m.error ?? `Custom metric provider failed on "${objectiveKeys[i]}".`;
          }
          if (!m.ok || !Number.isFinite(m.value)) {
            throw new Error(m.error ?? `Objective "${objectiveKeys[i]}" evaluation failed.`);
          }
          metrics[objectiveKeys[i]] = m.value;
          if (!unitsMap[objectiveKeys[i]] && m.unit) {
            unitsMap[objectiveKeys[i]] = m.unit;
          }
        }

        for (let i = 0; i < constraints.length; i++) {
          const cm = await measureOptimizationMetric(candDoc, constraints[i].metric, {
            quality,
            metricProviders: input.metricProviders,
            context: ctx,
          });
          if (cm.providerError && firstProviderError === null) {
            firstProviderError = cm.error ?? `Custom metric provider failed on constraint [${i}].`;
          }
          if (!cm.ok || !Number.isFinite(cm.value)) {
            metrics[constraintKeys[i]] = Number.NaN;
          } else {
            metrics[constraintKeys[i]] = cm.value;
          }
        }

        return { metrics };
      },
    });

    if (firstProviderError !== null && sweepResult.evaluations.every(ev => ev.status === 'error')) {
      return makeRefusal(OPTIMIZATION_REFUSAL_CODES.METRIC_PROVIDER_FAILED, firstProviderError);
    }

    const toSamplePoint = (ev: (typeof sweepResult.evaluations)[number]): ParetoSamplePoint => {
      const vars: Record<string, number> = Object.create(null);
      for (const [k, val] of Object.entries(ev.params)) {
        if (typeof val === 'number') vars[k] = val;
      }
      const objVals = objectiveKeys.map(k => (typeof ev.metrics[k] === 'number' ? ev.metrics[k] : Number.NaN));
      const cleanMetrics: Record<string, number> = Object.create(null);
      for (const k of objectiveKeys) {
        if (typeof ev.metrics[k] === 'number' && Number.isFinite(ev.metrics[k])) {
          cleanMetrics[k] = ev.metrics[k];
        }
      }
      return {
        sampleIndex: ev.sampleIndex,
        variables: { ...vars },
        objectives: objVals,
        metrics: { ...cleanMetrics },
        feasible: ev.feasible,
        dominated: !ev.paretoOptimal,
        paretoRank: ev.paretoRank,
        ...(ev.utopiaDistance !== undefined ? { utopiaDistance: ev.utopiaDistance } : {}),
        ...(ev.violatedConstraints.length > 0 ? { violatedConstraints: ev.violatedConstraints } : {}),
      };
    };

    const samples = sweepResult.evaluations
      .filter(ev => ev.status === 'ok')
      .map(toSamplePoint);
    const frontier = sweepResult.paretoFrontier.map(toSamplePoint);
    const recommended = sweepResult.recommended ? toSamplePoint(sweepResult.recommended) : null;

    let selectedCandidate: ParetoSamplePoint | null = null;
    if (input.applyCandidateIndex !== undefined) {
      const found = samples.find(s => s.sampleIndex === input.applyCandidateIndex);
      if (!found) {
        return makeRefusal(
          OPTIMIZATION_REFUSAL_CODES.INVALID_INPUT,
          `applyCandidateIndex ${input.applyCandidateIndex} did not match any valid evaluated sample.`,
        );
      }
      selectedCandidate = found;
    } else if (input.applyRecommended === true) {
      if (!recommended) {
        return makeRefusal(
          OPTIMIZATION_REFUSAL_CODES.PARETO_SWEEP_FAILED,
          'No feasible Pareto candidate is available to apply.',
        );
      }
      selectedCandidate = recommended;
    } else {
      selectedCandidate = recommended ?? frontier[0] ?? samples[0] ?? null;
    }

    const bestDoc = selectedCandidate ? withParams(input.doc, selectedCandidate.variables) : input.doc;
    const deltas: readonly MetricDelta[] = objectiveKeys.map((_, idx) =>
      computeDelta(baselineObjValues[idx], selectedCandidate ? selectedCandidate.objectives[idx] : null),
    );
    const resultMetricsMap: Record<string, number | null> = Object.create(null);
    for (let i = 0; i < objectiveKeys.length; i++) {
      const v = selectedCandidate ? selectedCandidate.objectives[i] : null;
      resultMetricsMap[objectiveKeys[i]] = v !== null && Number.isFinite(v) ? v : null;
    }

    const evidence = await buildEvidence(input.doc, bestDoc, deltas, input.evaluate);
    const { outcomeLedgerEntry, sweepLedgerEntry } = buildLedgerEntries({
      operation: 'optimize_pareto_sweep',
      baselineDoc: input.doc,
      resultDoc: bestDoc,
      baselineMetrics: { ...baselineMetricsMap },
      resultMetrics: { ...resultMetricsMap },
      units: { ...unitsMap },
      evidence,
      candidateCount: sweepResult.completedCount,
      paretoCount: frontier.length,
      selectedCandidateId: selectedCandidate ? `cand-${selectedCandidate.sampleIndex}` : undefined,
      actor: input.actor,
    });

    return {
      ok: true,
      strategy: sweepResult.strategy,
      ...(sweepResult.seed !== undefined ? { seed: sweepResult.seed } : {}),
      totalSamples: samples.length,
      feasibleSamples: sweepResult.feasibleCount,
      failedSamples: sweepResult.failedCount,
      samples,
      frontier,
      recommended,
      selectedCandidate,
      selectedCandidateIndex: selectedCandidate?.sampleIndex ?? null,
      deltas,
      bestDoc,
      evidence,
      outcomeLedgerEntry,
      sweepLedgerEntry,
    };
  } catch (error) {
    const refusal = toCliRefusal(error, OPTIMIZATION_REFUSAL_CODES.PARETO_SWEEP_FAILED);
    return makeRefusal(OPTIMIZATION_REFUSAL_CODES.PARETO_SWEEP_FAILED, refusal.message);
  }
}

/** Dispatch MCP tool invocations for the optimization lifecycle tool family. */
export async function handleOptimizationLifecycleTool(
  name: string,
  args: Record<string, unknown>,
  evaluate?: OptimizationEvaluate,
  options?: {
    readonly metricProviders?: readonly OptimizationMetricProvider[];
    readonly actor?: OutcomeActor;
  },
): Promise<
  OptimizationOutcome<
    GoalSeekLifecycleResult | MultivariateLifecycleResult | ParetoSweepLifecycleResult
  >
> {
  switch (name) {
    case 'optimize_goal_seek':
      return runGoalSeekWithEvidence(args.doc as StudioDoc, {
        parameter: String(args.parameter),
        min: Number(args.min),
        max: Number(args.max),
        metric: args.metric as OptimizationMetricSpec,
        target: Number(args.target),
        tolerance: typeof args.tolerance === 'number' ? args.tolerance : undefined,
        maxIterations: typeof args.maxIterations === 'number' ? args.maxIterations : undefined,
        metricProviders: options?.metricProviders,
        actor: options?.actor,
        evaluate,
      });
    case 'optimize_multivariate':
      return runMultivariateOptimizationWithEvidence(args.doc as StudioDoc, {
        variables: args.variables as readonly BehavioralVariable[],
        objective: args.objective as OptimizationMetricSpec,
        goal: args.goal as 'minimize' | 'maximize',
        constraints: Array.isArray(args.constraints) ? (args.constraints as OptimizationConstraintSpec[]) : undefined,
        maxEvaluations: typeof args.maxEvaluations === 'number' ? args.maxEvaluations : undefined,
        metricProviders: options?.metricProviders,
        actor: options?.actor,
        evaluate,
      });
    case 'optimize_pareto_sweep':
      return runParetoSweepWithEvidence({
        doc: args.doc as StudioDoc,
        variables: args.variables as readonly (BehavioralVariable | ParetoSweepVariableSpec)[],
        objectives: args.objectives as readonly ParetoObjectiveSpec[],
        constraints: Array.isArray(args.constraints) ? (args.constraints as OptimizationConstraintSpec[]) : undefined,
        strategy: args.strategy as 'grid' | 'lhs' | undefined,
        stepsPerVariable: args.stepsPerVariable as number | undefined,
        sampleCount: args.sampleCount as number | undefined,
        seed: args.seed as number | undefined,
        applyRecommended: args.applyRecommended as boolean | undefined,
        applyCandidateIndex: args.applyCandidateIndex as number | undefined,
        metricProviders: options?.metricProviders,
        actor: options?.actor,
        evaluate,
      });
    default:
      return makeRefusal(
        OPTIMIZATION_REFUSAL_CODES.TOOL_UNKNOWN,
        `Unknown optimization lifecycle tool: ${name}`,
      );
  }
}
