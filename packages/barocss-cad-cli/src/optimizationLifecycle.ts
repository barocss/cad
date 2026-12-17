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
import { checkSpec, modelHash } from '@barocss/cad-model/chat';

type OptimizationSpecReport = Awaited<ReturnType<typeof checkSpec>>;
type OptimizationEvaluate = Parameters<typeof checkSpec>[2];
import { toCliRefusal, type CliRefusal } from './refusal.ts';

export const OPTIMIZATION_REFUSAL_CODES = {
  INVALID_INPUT: 'OPT_INVALID_INPUT',
  GOAL_SEEK_FAILED: 'OPT_GOAL_SEEK_FAILED',
  OPTIMIZATION_FAILED: 'OPT_OPTIMIZATION_FAILED',
  PARETO_SWEEP_FAILED: 'OPT_PARETO_SWEEP_FAILED',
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
    description: 'Solve a single-variable parametric goal seek, compute baseline delta, re-verify requirements, and attach an evidence hash.',
    inputSchema: {
      type: 'object',
      required: ['doc', 'parameter', 'min', 'max', 'metric', 'target'],
      properties: {
        doc: { type: 'object', description: 'Baseline StudioDoc.' },
        parameter: { type: 'string', description: 'Parameter name to vary.' },
        min: { type: 'number' },
        max: { type: 'number' },
        metric: { type: 'object', description: 'BehavioralMetricSpec JSON.' },
        target: { type: 'number' },
        tolerance: { type: 'number' },
      },
    },
  },
  {
    name: 'optimize_multivariate',
    description: 'Run constrained multivariate behavioral optimization (e.g., minimize mass), compute baseline delta, re-verify requirements, and attach an evidence hash.',
    inputSchema: {
      type: 'object',
      required: ['doc', 'variables', 'objective', 'goal'],
      properties: {
        doc: { type: 'object', description: 'Baseline StudioDoc.' },
        variables: { type: 'array', description: 'Design variable definitions.' },
        objective: { type: 'object', description: 'BehavioralMetricSpec JSON.' },
        goal: { type: 'string', enum: ['minimize', 'maximize'] },
        constraints: { type: 'array', description: 'Optional behavioral constraints.' },
        maxEvaluations: { type: 'number' },
      },
    },
  },
  {
    name: 'optimize_pareto_sweep',
    description: 'Sweep design variables and extract the non-dominated Pareto frontier for two objectives with evidence hash.',
    inputSchema: {
      type: 'object',
      required: ['doc', 'variables', 'objectives'],
      properties: {
        doc: { type: 'object', description: 'Baseline StudioDoc.' },
        variables: { type: 'array', description: 'Design variables with min/max bounds.' },
        objectives: { type: 'array', description: 'Two objective descriptors ({ metric, goal }).' },
        stepsPerVariable: { type: 'number' },
      },
    },
  },
];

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
}

export interface MultivariateLifecycleResult {
  readonly ok: true;
  readonly result: BehavioralOptimizationResult;
  readonly delta: MetricDelta;
  readonly evidence: OptimizationEvidence;
}

export interface ParetoObjectiveSpec {
  readonly id?: string;
  readonly metric: BehavioralMetricSpec;
  readonly goal: 'minimize' | 'maximize';
}

export interface ParetoSamplePoint {
  readonly variables: Readonly<Record<string, number>>;
  readonly objectives: readonly number[];
  readonly feasible: boolean;
  readonly dominated: boolean;
}

export interface ParetoSweepInput {
  readonly doc: StudioDoc;
  readonly variables: readonly BehavioralVariable[];
  readonly objectives: readonly [ParetoObjectiveSpec, ParetoObjectiveSpec];
  readonly constraints?: readonly BehavioralConstraint[];
  readonly stepsPerVariable?: number;
  readonly quality?: number;
  readonly evaluate?: OptimizationEvaluate;
}

export interface ParetoSweepLifecycleResult {
  readonly ok: true;
  readonly totalSamples: number;
  readonly feasibleSamples: number;
  readonly samples: readonly ParetoSamplePoint[];
  readonly frontier: readonly ParetoSamplePoint[];
  readonly deltas: readonly MetricDelta[];
  readonly bestDoc: StudioDoc;
  readonly evidence: OptimizationEvidence;
}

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

function safeMeasureMetric(doc: StudioDoc, metric: BehavioralMetricSpec, quality = 8): number | null {
  try {
    const measured = measureBehavioralMetric(doc, metric, quality);
    return measured.ok && Number.isFinite(measured.value) ? measured.value : null;
  } catch {
    return null;
  }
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
  return {
    ...doc,
    parameters: {
      ...doc.parameters,
      ...values,
    },
  };
}

/** Run parametric goal-seek, compute baseline delta, re-verify requirements, and attach evidence hash. */
export async function runGoalSeekWithEvidence(
  doc: StudioDoc,
  options: GoalSeekOptions & { readonly evaluate?: OptimizationEvaluate },
): Promise<OptimizationOutcome<GoalSeekLifecycleResult>> {
  if (!doc || typeof doc !== 'object') {
    return makeRefusal(OPTIMIZATION_REFUSAL_CODES.INVALID_INPUT, 'A valid StudioDoc is required.');
  }
  try {
    const quality = options.quality ?? 8;
    const baselineValue = safeMeasureMetric(doc, options.metric, quality);
    const result = solveParametricGoalSeek(doc, options);
    const optimizedValue = Number.isFinite(result.measured) ? result.measured : safeMeasureMetric(result.doc, options.metric, quality);
    const delta = computeDelta(baselineValue, optimizedValue);
    const evidence = await buildEvidence(doc, result.doc, delta, options.evaluate);
    return { ok: true, result, delta, evidence };
  } catch (error) {
    const refusal = toCliRefusal(error, OPTIMIZATION_REFUSAL_CODES.GOAL_SEEK_FAILED);
    return makeRefusal(OPTIMIZATION_REFUSAL_CODES.GOAL_SEEK_FAILED, refusal.message);
  }
}

/** Run multivariate behavioral optimization, compute baseline delta, re-verify requirements, and attach evidence hash. */
export async function runMultivariateOptimizationWithEvidence(
  doc: StudioDoc,
  options: BehavioralOptimizationOptions & { readonly evaluate?: OptimizationEvaluate },
): Promise<OptimizationOutcome<MultivariateLifecycleResult>> {
  if (!doc || typeof doc !== 'object') {
    return makeRefusal(OPTIMIZATION_REFUSAL_CODES.INVALID_INPUT, 'A valid StudioDoc is required.');
  }
  try {
    const quality = options.quality ?? 8;
    const baselineValue = safeMeasureMetric(doc, options.objective, quality);
    const result = runBehavioralOptimization(doc, options);
    const optimizedValue = Number.isFinite(result.objectiveValue)
      ? result.objectiveValue
      : safeMeasureMetric(result.doc, options.objective, quality);
    const delta = computeDelta(baselineValue, optimizedValue);
    const evidence = await buildEvidence(doc, result.doc, delta, options.evaluate);
    return { ok: true, result, delta, evidence };
  } catch (error) {
    const refusal = toCliRefusal(error, OPTIMIZATION_REFUSAL_CODES.OPTIMIZATION_FAILED);
    return makeRefusal(OPTIMIZATION_REFUSAL_CODES.OPTIMIZATION_FAILED, refusal.message);
  }
}

function dominates(
  a: readonly number[],
  b: readonly number[],
  objectives: readonly [ParetoObjectiveSpec, ParetoObjectiveSpec],
): boolean {
  let strictlyBetter = false;
  for (let i = 0; i < 2; i++) {
    const sign = objectives[i].goal === 'minimize' ? 1 : -1;
    const av = a[i] * sign;
    const bv = b[i] * sign;
    if (av > bv + 1e-12) return false;
    if (av < bv - 1e-12) strictlyBetter = true;
  }
  return strictlyBetter;
}

/** Evaluate a grid sweep across variables and extract the non-dominated Pareto frontier. */
export async function runParetoSweepWithEvidence(
  input: ParetoSweepInput,
): Promise<OptimizationOutcome<ParetoSweepLifecycleResult>> {
  if (!input?.doc || !Array.isArray(input.variables) || input.variables.length === 0) {
    return makeRefusal(
      OPTIMIZATION_REFUSAL_CODES.INVALID_INPUT,
      'Pareto sweep requires a StudioDoc and at least one variable.',
    );
  }
  if (!Array.isArray(input.objectives) || input.objectives.length !== 2) {
    return makeRefusal(
      OPTIMIZATION_REFUSAL_CODES.INVALID_INPUT,
      'Pareto sweep requires exactly two objectives.',
    );
  }

  try {
    const steps = Math.max(2, Math.min(8, Math.floor(input.stepsPerVariable ?? 3)));
    const quality = input.quality ?? 8;
    const constraints = input.constraints ?? [];
    const baselineObjs = [
      safeMeasureMetric(input.doc, input.objectives[0].metric, quality),
      safeMeasureMetric(input.doc, input.objectives[1].metric, quality),
    ] as const;

    const gridPoints: Record<string, number>[] = [];
    const buildGrid = (idx: number, current: Record<string, number>) => {
      if (idx === input.variables.length) {
        gridPoints.push({ ...current });
        return;
      }
      const v = input.variables[idx];
      for (let s = 0; s < steps; s++) {
        const t = steps === 1 ? 0.5 : s / (steps - 1);
        current[v.parameter] = v.min + (v.max - v.min) * t;
        buildGrid(idx + 1, current);
      }
    };
    buildGrid(0, {});

    const rawSamples: {
      variables: Record<string, number>;
      objectives: number[];
      feasible: boolean;
    }[] = [];

    for (const assignment of gridPoints) {
      const cand = withParams(input.doc, assignment);
      const o0 = safeMeasureMetric(cand, input.objectives[0].metric, quality);
      const o1 = safeMeasureMetric(cand, input.objectives[1].metric, quality);
      if (o0 === null || o1 === null) continue;

      let feasible = true;
      for (const c of constraints) {
        const mv = safeMeasureMetric(cand, c.metric, quality);
        const tol = c.tolerance ?? 1e-4;
        if (mv === null) {
          feasible = false;
          break;
        }
        if (c.op === '<=' && mv > c.value + tol) feasible = false;
        if (c.op === '>=' && mv < c.value - tol) feasible = false;
        if (c.op === '==' && Math.abs(mv - c.value) > tol) feasible = false;
        if (!feasible) break;
      }

      rawSamples.push({ variables: assignment, objectives: [o0, o1], feasible });
    }

    const feasibleIndices = rawSamples
      .map((s, idx) => (s.feasible ? idx : -1))
      .filter((idx) => idx >= 0);

    const samples: ParetoSamplePoint[] = rawSamples.map((s, idx) => {
      let dominated = false;
      if (s.feasible) {
        for (const otherIdx of feasibleIndices) {
          if (otherIdx === idx) continue;
          if (dominates(rawSamples[otherIdx].objectives, s.objectives, input.objectives)) {
            dominated = true;
            break;
          }
        }
      } else {
        dominated = true;
      }
      return {
        variables: s.variables,
        objectives: s.objectives,
        feasible: s.feasible,
        dominated,
      };
    });

    const frontier = samples.filter((s) => s.feasible && !s.dominated);
    const bestSample = frontier[0] ?? samples[0];
    const bestDoc = bestSample ? withParams(input.doc, bestSample.variables) : input.doc;
    const deltas: readonly MetricDelta[] = [
      computeDelta(baselineObjs[0], bestSample ? bestSample.objectives[0] : null),
      computeDelta(baselineObjs[1], bestSample ? bestSample.objectives[1] : null),
    ];

    const evidence = await buildEvidence(input.doc, bestDoc, deltas, input.evaluate);
    return {
      ok: true,
      totalSamples: samples.length,
      feasibleSamples: feasibleIndices.length,
      samples,
      frontier,
      deltas,
      bestDoc,
      evidence,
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
        metric: args.metric as BehavioralMetricSpec,
        target: Number(args.target),
        tolerance: typeof args.tolerance === 'number' ? args.tolerance : undefined,
        evaluate,
      });
    case 'optimize_multivariate':
      return runMultivariateOptimizationWithEvidence(args.doc as StudioDoc, {
        variables: args.variables as readonly BehavioralVariable[],
        objective: args.objective as BehavioralMetricSpec,
        goal: args.goal === 'maximize' ? 'maximize' : 'minimize',
        constraints: Array.isArray(args.constraints) ? (args.constraints as BehavioralConstraint[]) : undefined,
        maxEvaluations: typeof args.maxEvaluations === 'number' ? args.maxEvaluations : undefined,
        evaluate,
      });
    case 'optimize_pareto_sweep':
      return runParetoSweepWithEvidence({
        doc: args.doc as StudioDoc,
        variables: args.variables as readonly BehavioralVariable[],
        objectives: args.objectives as readonly [ParetoObjectiveSpec, ParetoObjectiveSpec],
        constraints: Array.isArray(args.constraints) ? (args.constraints as BehavioralConstraint[]) : undefined,
        stepsPerVariable: typeof args.stepsPerVariable === 'number' ? args.stepsPerVariable : undefined,
        evaluate,
      });
    default:
      return makeRefusal(
        OPTIMIZATION_REFUSAL_CODES.TOOL_UNKNOWN,
        `Unknown optimization lifecycle tool: ${name}`,
      );
  }
}
