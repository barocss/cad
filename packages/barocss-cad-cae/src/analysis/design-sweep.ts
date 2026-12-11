// Deterministic Parametric Design Sweep / DoE & Multi-Objective Pareto Frontier (#3371 P1 #5):
// Supports Cartesian grid and deterministic seeded Latin-Hypercube Sampling (LHS),
// cooperative AbortSignal, bounded concurrency, constraint feasibility, NSGA-II non-dominated ranking,
// and normalized Utopia knee-point selection. Pure TS, zero node:* imports, zero Math.random().

export type DesignSweepParamValue = number | string;

export interface DesignSweepContinuousParam {
  readonly name: string;
  readonly kind?: 'continuous';
  readonly min: number;
  readonly max: number;
  /** Number of grid points along this axis when `strategy === 'grid'` (default: 3, must be >= 1). */
  readonly steps?: number;
  /** Optional decimal precision rounding for deterministic reproducible parameter values. */
  readonly precision?: number;
}

export interface DesignSweepDiscreteParam {
  readonly name: string;
  readonly kind: 'discrete';
  readonly values: readonly DesignSweepParamValue[];
}

export type DesignSweepParameter = DesignSweepContinuousParam | DesignSweepDiscreteParam;

export type DesignSweepParamVector = Readonly<Record<string, DesignSweepParamValue>>;

export interface DesignSweepObjective {
  readonly key: string;
  readonly direction: 'min' | 'max';
  /** Optional positive weight used when computing the normalized Utopia knee-point recommendation. */
  readonly weight?: number;
}

export interface DesignSweepConstraint {
  readonly key: string;
  readonly min?: number;
  readonly max?: number;
}

export interface DesignSweepSamplePlanOptions {
  readonly parameters: readonly DesignSweepParameter[];
  readonly strategy: 'grid' | 'lhs';
  /** Sample count for `'lhs'` strategy (required for `'lhs'`, ignored for `'grid'`). */
  readonly sampleCount?: number;
  /** Deterministic PRNG seed for `'lhs'` sampling (default: 1337). */
  readonly seed?: number;
  /** When true, LHS places each sample at the exact center of its stratum rather than jittered. */
  readonly centered?: boolean;
  /** Safety cap on generated sample count (default: 10000). */
  readonly maxSamples?: number;
}

export interface DesignSweepEvalContext {
  readonly sampleIndex: number;
  readonly totalSamples: number;
  readonly signal?: AbortSignal;
}

export interface DesignSweepProgress {
  readonly completed: number;
  readonly failed: number;
  readonly total: number;
  readonly sampleIndex: number;
}

export interface DesignSweepRunOptions<TMeta = undefined> extends DesignSweepSamplePlanOptions {
  readonly objectives: readonly DesignSweepObjective[];
  readonly constraints?: readonly DesignSweepConstraint[];
  readonly evaluate: (
    params: DesignSweepParamVector,
    context: DesignSweepEvalContext,
  ) =>
    | Promise<{ readonly metrics: Readonly<Record<string, number>>; readonly meta?: TMeta }>
    | { readonly metrics: Readonly<Record<string, number>>; readonly meta?: TMeta };
  /** Bounded concurrent worker count (default: 1). */
  readonly concurrency?: number;
  /** Cooperative cancellation signal. */
  readonly signal?: AbortSignal;
  /** Behavior on abort: `'return-partial'` (default) returns completed evaluations; `'throw'` rejects with AbortError. */
  readonly onAbort?: 'return-partial' | 'throw';
  /** Dominance epsilon for floating-point comparisons (default: 1e-12). */
  readonly dominanceEps?: number;
  readonly onProgress?: (progress: DesignSweepProgress) => void;
}

export interface DesignSweepEvaluation<TMeta = undefined> {
  readonly sampleIndex: number;
  readonly params: DesignSweepParamVector;
  readonly status: 'ok' | 'error';
  readonly metrics: Readonly<Record<string, number>>;
  readonly meta?: TMeta;
  readonly error?: string;
  readonly feasible: boolean;
  readonly violatedConstraints: readonly string[];
  /** 0 = Pareto frontier (non-dominated), 1 = second front, ..., -1 = infeasible or failed. */
  readonly paretoRank: number;
  readonly paretoOptimal: boolean;
  /** Normalized weighted Euclidean distance to the Utopia ideal point (smaller is better). */
  readonly utopiaDistance?: number;
}

export interface DesignSweepResult<TMeta = undefined> {
  readonly strategy: 'grid' | 'lhs';
  readonly seed?: number;
  readonly totalPlanned: number;
  readonly completedCount: number;
  readonly feasibleCount: number;
  readonly failedCount: number;
  readonly aborted: boolean;
  readonly evaluations: readonly DesignSweepEvaluation<TMeta>[];
  readonly paretoFrontier: readonly DesignSweepEvaluation<TMeta>[];
  /** Pareto-optimal candidate closest to the normalized Utopia point (best balanced tradeoff). */
  readonly recommended: DesignSweepEvaluation<TMeta> | null;
}

const DEFAULT_MAX_SAMPLES = 10_000;
const DEFAULT_SEED = 1337;
const DEFAULT_DOMINANCE_EPS = 1e-12;
const EMPTY_METRICS: Readonly<Record<string, number>> = Object.freeze({});
const EMPTY_VIOLATIONS: readonly string[] = Object.freeze([]);

/** Deterministic 32-bit SplitMix PRNG returning uniform numbers in [0, 1). */
function createSplitMix32(seed: number): () => number {
  let state = (seed >>> 0) || 1;
  return () => {
    state = (state + 0x9e3779b9) >>> 0;
    let z = state;
    z = Math.imul(z ^ (z >>> 16), 0x85ebca6b) >>> 0;
    z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35) >>> 0;
    z = (z ^ (z >>> 16)) >>> 0;
    return z / 4294967296;
  };
}

function roundPrecision(v: number, precision: number | undefined): number {
  if (precision === undefined) return v;
  const factor = 10 ** precision;
  const r = Math.round(v * factor) / factor;
  return Object.is(r, -0) ? 0 : r;
}

function validateParameters(parameters: readonly DesignSweepParameter[]): void {
  if (parameters.length === 0) {
    throw new Error('design-sweep: parameters array must not be empty');
  }
  const names = new Set<string>();
  for (const p of parameters) {
    if (!p.name || !p.name.trim()) {
      throw new Error('design-sweep: parameter name must be non-empty');
    }
    if (names.has(p.name)) {
      throw new Error(`design-sweep: duplicate parameter name "${p.name}"`);
    }
    names.add(p.name);
    if (p.kind === 'discrete') {
      if (p.values.length === 0) {
        throw new Error(`design-sweep: discrete parameter "${p.name}" must have at least 1 value`);
      }
    } else {
      if (!Number.isFinite(p.min) || !Number.isFinite(p.max) || p.min > p.max) {
        throw new Error(`design-sweep: continuous parameter "${p.name}" requires finite min <= max`);
      }
      if (p.steps !== undefined && (!Number.isInteger(p.steps) || p.steps < 1)) {
        throw new Error(`design-sweep: parameter "${p.name}" steps must be an integer >= 1`);
      }
    }
  }
}

/**
 * Generates deterministic parameter vectors for either Cartesian `'grid'` or seeded Latin-Hypercube `'lhs'` DoE.
 */
export function generateDesignSweepSamples(
  options: DesignSweepSamplePlanOptions,
): readonly DesignSweepParamVector[] {
  validateParameters(options.parameters);
  const maxSamples = Math.max(1, Math.floor(options.maxSamples ?? DEFAULT_MAX_SAMPLES));

  if (options.strategy === 'grid') {
    const axes: (readonly DesignSweepParamValue[])[] = options.parameters.map(p => {
      if (p.kind === 'discrete') return [...p.values];
      const steps = p.steps ?? 3;
      if (steps === 1 || p.min === p.max) return [roundPrecision(p.min, p.precision)];
      const vals: number[] = [];
      for (let i = 0; i < steps; i++) {
        const t = i / (steps - 1);
        vals.push(roundPrecision(p.min + t * (p.max - p.min), p.precision));
      }
      return vals;
    });

    let total = 1;
    for (const axis of axes) {
      total *= axis.length;
      if (total > maxSamples) {
        throw new Error(`design-sweep: Cartesian grid size exceeds maxSamples limit (${maxSamples})`);
      }
    }

    const samples: DesignSweepParamVector[] = [];
    const cursor = new Array<number>(axes.length).fill(0);
    for (let s = 0; s < total; s++) {
      const vec: Record<string, DesignSweepParamValue> = {};
      for (let d = 0; d < axes.length; d++) {
        vec[options.parameters[d].name] = axes[d][cursor[d]];
      }
      samples.push(vec);
      for (let d = axes.length - 1; d >= 0; d--) {
        cursor[d]++;
        if (cursor[d] < axes[d].length) break;
        cursor[d] = 0;
      }
    }
    return samples;
  }

  // Deterministic seeded Latin-Hypercube Sampling (LHS)
  const n = options.sampleCount ?? 12;
  if (!Number.isInteger(n) || n < 1 || n > maxSamples) {
    throw new Error(`design-sweep: lhs sampleCount must be an integer in [1, ${maxSamples}]`);
  }
  const rand = createSplitMix32(options.seed ?? DEFAULT_SEED);
  const centered = options.centered === true;

  // Build stratified & shuffled column per parameter dimension
  const columns: DesignSweepParamValue[][] = options.parameters.map(p => {
    const col: DesignSweepParamValue[] = new Array<DesignSweepParamValue>(n);
    if (p.kind === 'discrete') {
      const m = p.values.length;
      for (let i = 0; i < n; i++) {
        col[i] = p.values[i % m];
      }
    } else {
      for (let i = 0; i < n; i++) {
        const u = centered ? (i + 0.5) / n : (i + rand()) / n;
        col[i] = roundPrecision(p.min + u * (p.max - p.min), p.precision);
      }
    }
    // Deterministic Fisher-Yates shuffle
    for (let i = n - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      const tmp = col[i];
      col[i] = col[j];
      col[j] = tmp;
    }
    return col;
  });

  const samples: DesignSweepParamVector[] = [];
  for (let i = 0; i < n; i++) {
    const vec: Record<string, DesignSweepParamValue> = {};
    for (let d = 0; d < options.parameters.length; d++) {
      vec[options.parameters[d].name] = columns[d][i];
    }
    samples.push(vec);
  }
  return samples;
}

function checkConstraints(
  metrics: Readonly<Record<string, number>>,
  constraints: readonly DesignSweepConstraint[],
): readonly string[] {
  if (constraints.length === 0) return EMPTY_VIOLATIONS;
  const violations: string[] = [];
  for (const c of constraints) {
    const v = metrics[c.key];
    if (typeof v !== 'number' || !Number.isFinite(v)) {
      violations.push(`${c.key} missing/non-finite`);
      continue;
    }
    if (c.min !== undefined && v < c.min) {
      violations.push(`${c.key} (${v}) < min (${c.min})`);
    }
    if (c.max !== undefined && v > c.max) {
      violations.push(`${c.key} (${v}) > max (${c.max})`);
    }
  }
  return violations;
}

function dominates(
  a: Readonly<Record<string, number>>,
  b: Readonly<Record<string, number>>,
  objectives: readonly DesignSweepObjective[],
  eps: number,
): boolean {
  let strictlyBetter = false;
  for (const obj of objectives) {
    const va = a[obj.key];
    const vb = b[obj.key];
    if (obj.direction === 'min') {
      if (va > vb + eps) return false;
      if (va < vb - eps) strictlyBetter = true;
    } else {
      if (va < vb - eps) return false;
      if (va > vb + eps) strictlyBetter = true;
    }
  }
  return strictlyBetter;
}

/**
 * Computes constraint feasibility, NSGA-II non-dominated Pareto ranks (`paretoRank = 0` is the Pareto frontier),
 * and normalized weighted Utopia knee-point recommendation across evaluated candidates.
 */
export function extractParetoFrontier<TMeta = undefined>(
  candidates: readonly {
    readonly sampleIndex: number;
    readonly params: DesignSweepParamVector;
    readonly status?: 'ok' | 'error';
    readonly metrics: Readonly<Record<string, number>>;
    readonly meta?: TMeta;
    readonly error?: string;
  }[],
  objectives: readonly DesignSweepObjective[],
  constraints: readonly DesignSweepConstraint[] = [],
  dominanceEps = DEFAULT_DOMINANCE_EPS,
): {
  readonly ranked: readonly DesignSweepEvaluation<TMeta>[];
  readonly frontier: readonly DesignSweepEvaluation<TMeta>[];
  readonly recommended: DesignSweepEvaluation<TMeta> | null;
} {
  if (objectives.length === 0) {
    throw new Error('extractParetoFrontier: objectives array must not be empty');
  }

  // Filter feasible candidates that have finite values for all objectives
  const evaluatedMeta = candidates.map(c => {
    const status = c.status ?? 'ok';
    const violations = status === 'ok' ? [...checkConstraints(c.metrics, constraints)] : ['evaluation failed'];
    if (status === 'ok') {
      for (const obj of objectives) {
        const v = c.metrics[obj.key];
        if (typeof v !== 'number' || !Number.isFinite(v)) {
          violations.push(`objective ${obj.key} missing/non-finite`);
        }
      }
    }
    return {
      ...c,
      status,
      feasible: status === 'ok' && violations.length === 0,
      violatedConstraints: violations,
    };
  });

  const feasibleIndices: number[] = [];
  for (let i = 0; i < evaluatedMeta.length; i++) {
    if (evaluatedMeta[i].feasible) feasibleIndices.push(i);
  }

  // Non-dominated sorting across feasible candidates
  const ranks = new Array<number>(evaluatedMeta.length).fill(-1);
  let remaining = [...feasibleIndices];
  let currentRank = 0;
  while (remaining.length > 0) {
    const front: number[] = [];
    for (const idxA of remaining) {
      let isDominated = false;
      for (const idxB of remaining) {
        if (idxA === idxB) continue;
        if (dominates(evaluatedMeta[idxB].metrics, evaluatedMeta[idxA].metrics, objectives, dominanceEps)) {
          isDominated = true;
          break;
        }
      }
      if (!isDominated) front.push(idxA);
    }
    for (const idx of front) ranks[idx] = currentRank;
    const frontSet = new Set(front);
    remaining = remaining.filter(idx => !frontSet.has(idx));
    currentRank++;
  }

  // Compute min/max bounds over feasible candidates for normalized Utopia distance
  const minByObj = new Map<string, number>();
  const maxByObj = new Map<string, number>();
  for (const obj of objectives) {
    let mn = Infinity;
    let mx = -Infinity;
    for (const idx of feasibleIndices) {
      const v = evaluatedMeta[idx].metrics[obj.key];
      if (v < mn) mn = v;
      if (v > mx) mx = v;
    }
    minByObj.set(obj.key, mn);
    maxByObj.set(obj.key, mx);
  }

  const ranked: DesignSweepEvaluation<TMeta>[] = evaluatedMeta.map((c, idx) => {
    let utopiaDistance: number | undefined;
    if (c.feasible) {
      let sumSq = 0;
      for (const obj of objectives) {
        const mn = minByObj.get(obj.key)!;
        const mx = maxByObj.get(obj.key)!;
        const span = mx - mn;
        const v = c.metrics[obj.key];
        // Ideal is 0: normalized distance from ideal in [0, 1]
        const normDist = span > 1e-15 ? (obj.direction === 'min' ? (v - mn) / span : (mx - v) / span) : 0;
        const w = obj.weight !== undefined && obj.weight > 0 ? obj.weight : 1;
        sumSq += w * normDist * normDist;
      }
      utopiaDistance = Math.sqrt(sumSq);
    }
    const rank = ranks[idx];
    return {
      sampleIndex: c.sampleIndex,
      params: c.params,
      status: c.status,
      metrics: c.metrics,
      ...(c.meta !== undefined ? { meta: c.meta } : {}),
      ...(c.error !== undefined ? { error: c.error } : {}),
      feasible: c.feasible,
      violatedConstraints: c.violatedConstraints,
      paretoRank: rank,
      paretoOptimal: rank === 0,
      ...(utopiaDistance !== undefined ? { utopiaDistance } : {}),
    };
  });

  // Sort Pareto frontier deterministically by primary objective (best first), tie-breaking by sampleIndex
  const primary = objectives[0];
  const frontier = ranked
    .filter(r => r.paretoOptimal)
    .sort((a, b) => {
      const va = a.metrics[primary.key];
      const vb = b.metrics[primary.key];
      if (Math.abs(va - vb) > dominanceEps) {
        return primary.direction === 'min' ? va - vb : vb - va;
      }
      return a.sampleIndex - b.sampleIndex;
    });

  let recommended: DesignSweepEvaluation<TMeta> | null = null;
  for (const cand of frontier) {
    if (
      recommended === null ||
      (cand.utopiaDistance ?? Infinity) < (recommended.utopiaDistance ?? Infinity) - 1e-15 ||
      (Math.abs((cand.utopiaDistance ?? Infinity) - (recommended.utopiaDistance ?? Infinity)) <= 1e-15 &&
        cand.sampleIndex < recommended.sampleIndex)
    ) {
      recommended = cand;
    }
  }

  return { ranked, frontier, recommended };
}

function createAbortError(signal: AbortSignal): Error {
  const reason = (signal as { reason?: unknown }).reason;
  if (reason instanceof Error) return reason;
  const err = new Error(typeof reason === 'string' ? reason : 'Design sweep aborted');
  err.name = 'AbortError';
  return err;
}

/**
 * Runs a deterministic parametric design sweep (Cartesian grid or seeded Latin-Hypercube Sampling)
 * with bounded concurrency, cooperative `AbortSignal`, resilient error capture, and automatic
 * multi-objective Pareto frontier extraction.
 */
export async function runDesignSweep<TMeta = undefined>(
  options: DesignSweepRunOptions<TMeta>,
): Promise<DesignSweepResult<TMeta>> {
  const samples = generateDesignSweepSamples(options);
  if (options.objectives.length === 0) {
    throw new Error('runDesignSweep: objectives array must not be empty');
  }

  const concurrency = Math.max(1, Math.floor(options.concurrency ?? 1));
  const onAbort = options.onAbort ?? 'return-partial';
  const signal = options.signal;
  const totalPlanned = samples.length;

  const rawResults: Array<
    | {
        readonly sampleIndex: number;
        readonly params: DesignSweepParamVector;
        readonly status: 'ok' | 'error';
        readonly metrics: Readonly<Record<string, number>>;
        readonly meta?: TMeta;
        readonly error?: string;
      }
    | undefined
  > = new Array(totalPlanned);

  let nextIdx = 0;
  let completedCount = 0;
  let failedCount = 0;
  let aborted = false;

  if (signal?.aborted) {
    if (onAbort === 'throw') throw createAbortError(signal);
    aborted = true;
  } else {
    const workerCount = Math.min(concurrency, totalPlanned);
    const workers: Promise<void>[] = [];

    for (let w = 0; w < workerCount; w++) {
      workers.push(
        (async () => {
          while (true) {
            if (signal?.aborted) {
              aborted = true;
              if (onAbort === 'throw') throw createAbortError(signal);
              return;
            }
            const idx = nextIdx++;
            if (idx >= totalPlanned) return;
            const params = samples[idx];
            try {
              const out = await options.evaluate(params, {
                sampleIndex: idx,
                totalSamples: totalPlanned,
                ...(signal ? { signal } : {}),
              });
              rawResults[idx] = {
                sampleIndex: idx,
                params,
                status: 'ok',
                metrics: out.metrics,
                ...(out.meta !== undefined ? { meta: out.meta } : {}),
              };
              completedCount++;
            } catch (err) {
              if (signal?.aborted && onAbort === 'throw') {
                throw createAbortError(signal);
              }
              const message = err instanceof Error ? err.message : String(err);
              rawResults[idx] = {
                sampleIndex: idx,
                params,
                status: 'error',
                metrics: EMPTY_METRICS,
                error: message,
              };
              completedCount++;
              failedCount++;
            }
            options.onProgress?.({
              completed: completedCount,
              failed: failedCount,
              total: totalPlanned,
              sampleIndex: idx,
            });
          }
        })(),
      );
    }

    await Promise.all(workers);
  }

  const compact = rawResults.filter((r): r is NonNullable<typeof r> => r !== undefined);
  const { ranked, frontier, recommended } = extractParetoFrontier(
    compact,
    options.objectives,
    options.constraints ?? [],
    options.dominanceEps ?? DEFAULT_DOMINANCE_EPS,
  );

  const feasibleCount = ranked.filter(r => r.feasible).length;

  return {
    strategy: options.strategy,
    ...(options.strategy === 'lhs' ? { seed: options.seed ?? DEFAULT_SEED } : {}),
    totalPlanned,
    completedCount,
    feasibleCount,
    failedCount,
    aborted,
    evaluations: ranked,
    paretoFrontier: frontier,
    recommended,
  };
}
