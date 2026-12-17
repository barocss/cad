// Shared engineering measurement registry used by both specification requirements (`chat/spec.ts`)
// and optimization objectives/constraints (#4444).
// Single source of truth for `fea_safety_factor`, `dfm_score`, `unit_cost`, `max_temp`, and `strain_energy`.
import type { StudioDoc } from '../doc/types';
import type { BodyResult } from '../engine/evaluate';
import { analyzePcbComponentsThermal } from './pcbThermal';

export const SHARED_METRIC_NAMES = Object.freeze([
  'fea_safety_factor',
  'dfm_score',
  'unit_cost',
  'max_temp',
  'strain_energy',
] as const);

export type SharedMetricName = (typeof SHARED_METRIC_NAMES)[number];

export type MetricDirection = 'minimize' | 'maximize';

export interface SharedMetricDescriptor {
  readonly name: SharedMetricName;
  readonly unit: string;
  readonly direction: MetricDirection;
  readonly description: string;
}

export const SHARED_METRIC_REGISTRY: Readonly<Record<SharedMetricName, SharedMetricDescriptor>> = Object.freeze({
  fea_safety_factor: Object.freeze({
    name: 'fea_safety_factor',
    unit: 'ratio',
    direction: 'maximize',
    description: 'Minimum structural FEA factor of safety (yield strength / peak von Mises stress).',
  }),
  dfm_score: Object.freeze({
    name: 'dfm_score',
    unit: 'score',
    direction: 'maximize',
    description: 'Composite manufacturability score normalized to [0, 100].',
  }),
  unit_cost: Object.freeze({
    name: 'unit_cost',
    unit: 'currency',
    direction: 'minimize',
    description: 'Estimated per-unit manufacturing cost.',
  }),
  max_temp: Object.freeze({
    name: 'max_temp',
    unit: 'C',
    direction: 'minimize',
    description: 'Maximum steady-state or transient temperature across the part or declared PCB components.',
  }),
  strain_energy: Object.freeze({
    name: 'strain_energy',
    unit: 'N*mm',
    direction: 'minimize',
    description: 'Total structural elastic strain energy (compliance proxy under applied loads).',
  }),
});

export type SharedMetricProvider = (
  doc: StudioDoc,
  bodies: readonly BodyResult[],
  options?: { readonly body?: string; readonly quantity?: number },
) => number | null | undefined | Promise<number | null | undefined>;

/** Shared context passed to both `checkSpec` and optimization evaluators. */
export interface MeasurementContext {
  /** Pre-computed metric values (e.g. from CLI/MCP CAE runs or cached solver outputs). */
  readonly metrics?: Readonly<Partial<Record<SharedMetricName, number>>>;
  /** Optional dynamic metric providers keyed by shared metric name. */
  readonly providers?: Readonly<Partial<Record<SharedMetricName, SharedMetricProvider>>>;
  /** Optional ambient temperature in deg C when auto-evaluating PCB component thermal `max_temp`. */
  readonly ambientTempC?: number;
}

export type SharedMeasurementResult =
  | { readonly x: number; readonly unit: string; readonly entities?: string[]; readonly hint?: string }
  | { readonly unknown: string };

export function isSharedMetricName(value: unknown): value is SharedMetricName {
  return typeof value === 'string' && (SHARED_METRIC_NAMES as readonly string[]).includes(value);
}

const r4 = (v: number): number => Math.round(v * 1e4) / 1e4;

/**
 * Measures one of the 5 shared engineering metrics through a single registry path.
 * Never fabricates missing CAE values: returns `{ unknown: reason }` when no source is available.
 */
export async function measureSharedMetric(
  name: SharedMetricName,
  doc: StudioDoc,
  bodies: readonly BodyResult[],
  context?: MeasurementContext,
  options?: { readonly body?: string; readonly quantity?: number },
): Promise<SharedMeasurementResult> {
  const desc = SHARED_METRIC_REGISTRY[name];

  const precomputed = context?.metrics?.[name];
  if (typeof precomputed === 'number') {
    if (!Number.isFinite(precomputed)) {
      return { unknown: `${name} metric value is not finite` };
    }
    return {
      x: r4(precomputed),
      unit: desc.unit,
      ...(options?.body ? { entities: [options.body] } : {}),
      hint: `${name} from measurement context (${r4(precomputed)} ${desc.unit})`,
    };
  }

  const provider = context?.providers?.[name];
  if (provider) {
    const val = await provider(doc, bodies, options);
    if (typeof val === 'number' && Number.isFinite(val)) {
      return {
        x: r4(val),
        unit: desc.unit,
        ...(options?.body ? { entities: [options.body] } : {}),
        hint: `${name} from registered provider (${r4(val)} ${desc.unit})`,
      };
    }
    return { unknown: `${name} provider did not return a finite numeric measurement` };
  }

  // Built-in PCB thermal fallback for `max_temp` when components declare thermal specs (#4479).
  if (name === 'max_temp' && doc.pcb && doc.pcb.components.some(c => c.thermal && c.thermal.powerW > 0)) {
    const report = analyzePcbComponentsThermal(doc.pcb, {
      ...(context?.ambientTempC !== undefined ? { ambientTempC: context.ambientTempC } : {}),
    });
    if (report.results.length > 0) {
      const hottest = report.results.reduce((a, b) => (b.estimatedJunctionTempC > a.estimatedJunctionTempC ? b : a));
      return {
        x: r4(hottest.estimatedJunctionTempC),
        unit: desc.unit,
        entities: [hottest.refdes],
        hint: `peak junction temperature at ${hottest.refdes} (${r4(hottest.estimatedJunctionTempC)} C${report.summary.uninspectedCount > 0 ? `; ${report.summary.uninspectedCount} undeclared` : ''})`,
      };
    }
  }

  return {
    unknown: `${name} has no measurement provider or pre-computed analysis value in the current context`,
  };
}

export interface OptimizationMetricConstraint {
  readonly metric: SharedMetricName;
  readonly op: '==' | '<=' | '>=' | 'between';
  readonly value?: number;
  readonly tol?: number;
  readonly min?: number;
  readonly max?: number;
  readonly body?: string;
  readonly quantity?: number;
}

export interface OptimizationConstraintResult {
  readonly metric: SharedMetricName;
  readonly status: 'pass' | 'fail' | 'unknown';
  readonly ok: boolean;
  readonly unit: string;
  readonly value?: number;
  readonly reason?: string;
}

/** Evaluates an optimization constraint using the exact same shared measurement registry as `checkSpec`. */
export async function evaluateOptimizationConstraint(
  constraint: OptimizationMetricConstraint,
  doc: StudioDoc,
  bodies: readonly BodyResult[],
  context?: MeasurementContext,
): Promise<OptimizationConstraintResult> {
  const m = await measureSharedMetric(
    constraint.metric,
    doc,
    bodies,
    context,
    { body: constraint.body, quantity: constraint.quantity },
  );
  const unit = SHARED_METRIC_REGISTRY[constraint.metric].unit;
  if ('unknown' in m) {
    return { metric: constraint.metric, status: 'unknown', ok: false, unit, reason: m.unknown };
  }
  const eps = 1e-6;
  let ok = false;
  switch (constraint.op) {
    case '==':
      ok = constraint.value !== undefined && Math.abs(m.x - constraint.value) <= (constraint.tol ?? eps);
      break;
    case '>=':
      ok = constraint.value !== undefined && m.x >= constraint.value - eps;
      break;
    case '<=':
      ok = constraint.value !== undefined && m.x <= constraint.value + eps;
      break;
    case 'between':
      ok = constraint.min !== undefined && constraint.max !== undefined
        && m.x >= constraint.min - eps && m.x <= constraint.max + eps;
      break;
  }
  return {
    metric: constraint.metric,
    status: ok ? 'pass' : 'fail',
    ok,
    unit,
    value: m.x,
    ...(m.hint ? { reason: m.hint } : {}),
  };
}

export interface OptimizationMetricObjective {
  readonly metric: SharedMetricName;
  readonly direction?: MetricDirection;
  readonly body?: string;
  readonly quantity?: number;
}

/** Evaluates an optimization objective (normalized so lower `score` is always better). */
export async function evaluateOptimizationObjective(
  objective: OptimizationMetricObjective,
  doc: StudioDoc,
  bodies: readonly BodyResult[],
  context?: MeasurementContext,
): Promise<
  | { readonly ok: true; readonly metric: SharedMetricName; readonly rawValue: number; readonly score: number; readonly unit: string; readonly direction: MetricDirection }
  | { readonly ok: false; readonly metric: SharedMetricName; readonly unknown: string }
> {
  const m = await measureSharedMetric(
    objective.metric,
    doc,
    bodies,
    context,
    { body: objective.body, quantity: objective.quantity },
  );
  if ('unknown' in m) {
    return { ok: false, metric: objective.metric, unknown: m.unknown };
  }
  const direction = objective.direction ?? SHARED_METRIC_REGISTRY[objective.metric].direction;
  const score = direction === 'maximize' ? -m.x : m.x;
  return { ok: true, metric: objective.metric, rawValue: m.x, score, unit: m.unit, direction };
}
