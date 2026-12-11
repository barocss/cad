// PTC Creo Behavioral Modeling (BMX)-style Parametric Goal-Seek, Sensitivity Study, and
// Multi-Variable Constrained Optimization over live StudioDoc B-rep evaluations (#2244 Item 2).
import type { StudioDoc } from '../doc/types';
import { boundsOf } from './bounds';
import { evaluateDoc, type BodyResult, type EvalResult } from './evaluate';
import { syncParameterDrivenExpressions } from './parameterUsages';

const DEFAULT_DENSITY_G_PER_CM3 = 2.7; // Aluminium 6061 (matches engine/evaluate.ts)

export type BehavioralMetricKind =
  | 'volume'
  | 'surfaceArea'
  | 'mass'
  | 'cgX'
  | 'cgY'
  | 'cgZ'
  | 'bboxX'
  | 'bboxY'
  | 'bboxZ'
  | 'inertiaXX'
  | 'inertiaYY'
  | 'inertiaZZ'
  | 'custom';

export interface BehavioralMetricSpec {
  readonly kind: BehavioralMetricKind;
  /** Optional target body key (omit to aggregate across all evaluated solid bodies). */
  readonly bodyKey?: string;
  /** Material density in g/cm^3 for mass & inertia metrics (default 2.7 g/cm^3). */
  readonly densityGPerCm3?: number;
  /** Custom metric evaluator when `kind === 'custom'`. */
  readonly evaluate?: (evalResult: Extract<EvalResult, { ok: true }>) => number;
}

export interface BehavioralMeasurement {
  readonly ok: boolean;
  readonly value: number;
  readonly error?: string;
}

export interface SensitivitySample {
  readonly parameterValue: number;
  readonly ok: boolean;
  readonly metricValue: number | null;
  /** Local derivative dM/dp via 2nd-order finite differences (null if invalid/undefined). */
  readonly derivative: number | null;
  /** Normalized elasticity (p / M) * (dM / dp) (null when M ~ 0 or undefined). */
  readonly elasticity: number | null;
  readonly error?: string;
}

export type SensitivityTrend = 'increasing' | 'decreasing' | 'non-monotonic' | 'constant' | 'invalid';

export interface SensitivityStudyOptions {
  readonly parameter: string;
  readonly min: number;
  readonly max: number;
  readonly steps?: number;
  readonly metric: BehavioralMetricSpec;
  readonly quality?: number;
}

export interface SensitivityStudyReport {
  readonly parameter: string;
  readonly min: number;
  readonly max: number;
  readonly samples: readonly SensitivitySample[];
  readonly validCount: number;
  readonly failedCount: number;
  readonly trend: SensitivityTrend;
  readonly minSample: SensitivitySample | null;
  readonly maxSample: SensitivitySample | null;
  readonly meanDerivative: number | null;
}

export interface GoalSeekOptions {
  readonly parameter: string;
  readonly min: number;
  readonly max: number;
  readonly metric: BehavioralMetricSpec;
  readonly target: number;
  /** Residual tolerance on |metric(p) - target| (default 1e-4). */
  readonly tolerance?: number;
  /** Parameter step tolerance |b - a| (default 1e-6). */
  readonly paramTolerance?: number;
  /** Maximum Brent iterations (default 40). */
  readonly maxIterations?: number;
  /** Initial bracket scan segments when endpoints do not bracket the root (default 12). */
  readonly bracketScanSteps?: number;
  readonly quality?: number;
}

export interface GoalSeekIteration {
  readonly iteration: number;
  readonly parameterValue: number;
  readonly measured: number;
  readonly residual: number;
  readonly method: 'bracket' | 'brent-iqi' | 'brent-secant' | 'bisection';
}

export interface GoalSeekResult {
  readonly converged: boolean;
  readonly parameter: string;
  readonly value: number;
  readonly measured: number;
  readonly target: number;
  readonly residual: number;
  readonly iterations: number;
  readonly evaluations: number;
  readonly history: readonly GoalSeekIteration[];
  /** Updated StudioDoc with `parameter` set to `value` and dependent expressions synced. */
  readonly doc: StudioDoc;
  readonly reason?: string;
}

export interface BehavioralVariable {
  readonly parameter: string;
  readonly min: number;
  readonly max: number;
  readonly initial?: number;
}

export type BehavioralConstraintOp = '<=' | '>=' | '==';

export interface BehavioralConstraint {
  readonly id?: string;
  readonly metric: BehavioralMetricSpec;
  readonly op: BehavioralConstraintOp;
  readonly value: number;
  /** Allowed violation tolerance (default 1e-4). */
  readonly tolerance?: number;
  /** Penalty weight multiplier for infeasible solutions (default 1e4). */
  readonly weight?: number;
}

export interface BehavioralConstraintEvaluation {
  readonly id: string;
  readonly op: BehavioralConstraintOp;
  readonly target: number;
  readonly measured: number;
  readonly violation: number;
  readonly satisfied: boolean;
}

export interface BehavioralOptimizationOptions {
  readonly variables: readonly BehavioralVariable[];
  readonly objective: BehavioralMetricSpec;
  readonly goal: 'minimize' | 'maximize';
  readonly constraints?: readonly BehavioralConstraint[];
  readonly maxEvaluations?: number;
  readonly tolerance?: number;
  readonly quality?: number;
}

export interface BehavioralOptimizationResult {
  readonly converged: boolean;
  readonly feasible: boolean;
  readonly goal: 'minimize' | 'maximize';
  readonly objectiveValue: number;
  readonly variables: Readonly<Record<string, number>>;
  readonly constraintResults: readonly BehavioralConstraintEvaluation[];
  readonly evaluations: number;
  readonly history: readonly {
    readonly evaluation: number;
    readonly objectiveValue: number;
    readonly maxViolation: number;
    readonly variables: Readonly<Record<string, number>>;
  }[];
  /** Updated StudioDoc at the best found parameter assignment. */
  readonly doc: StudioDoc;
}

let evalSeq = 1;

function nextRevision(): number {
  return evalSeq++;
}

function withParameterValues(
  doc: StudioDoc,
  updates: Readonly<Record<string, number>>,
): StudioDoc {
  const nextDoc: StudioDoc = {
    ...doc,
    parameters: {
      ...doc.parameters,
      ...updates,
    },
  };
  return syncParameterDrivenExpressions(nextDoc);
}

function selectTargetBodies(bodies: readonly BodyResult[], bodyKey?: string): readonly BodyResult[] {
  if (bodyKey) {
    return bodies.filter((b) => b.key === bodyKey);
  }
  return bodies.filter((b) => b.family !== 'point-cloud');
}

/** Extract a scalar engineering metric from an already-evaluated StudioDoc result. */
export function extractBehavioralMetric(
  evalResult: EvalResult,
  metric: BehavioralMetricSpec,
): BehavioralMeasurement {
  if (!evalResult.ok) {
    return { ok: false, value: Number.NaN, error: evalResult.error.detail || evalResult.error.title };
  }
  if (metric.kind === 'custom') {
    if (!metric.evaluate) {
      return { ok: false, value: Number.NaN, error: 'custom behavioral metric requires evaluate()' };
    }
    try {
      const value = metric.evaluate(evalResult);
      if (!Number.isFinite(value)) {
        return { ok: false, value: Number.NaN, error: 'custom behavioral metric returned non-finite value' };
      }
      return { ok: true, value };
    } catch (err) {
      return { ok: false, value: Number.NaN, error: err instanceof Error ? err.message : String(err) };
    }
  }

  const bodies = selectTargetBodies(evalResult.bodies, metric.bodyKey);
  if (bodies.length === 0) {
    return {
      ok: false,
      value: Number.NaN,
      error: metric.bodyKey ? `body "${metric.bodyKey}" not found` : 'no solid bodies produced',
    };
  }

  const density = metric.densityGPerCm3 ?? DEFAULT_DENSITY_G_PER_CM3;

  switch (metric.kind) {
    case 'volume': {
      let total = 0;
      for (const b of bodies) {
        if (b.volume === null || !Number.isFinite(b.volume)) {
          return { ok: false, value: Number.NaN, error: `body "${b.key}" has no finite volume` };
        }
        total += b.volume;
      }
      return { ok: true, value: total };
    }
    case 'surfaceArea': {
      let total = 0;
      for (const b of bodies) {
        if (b.area === undefined || !Number.isFinite(b.area)) {
          return { ok: false, value: Number.NaN, error: `body "${b.key}" has no finite surface area` };
        }
        total += b.area;
      }
      return { ok: true, value: total };
    }
    case 'mass': {
      let totalVol = 0;
      for (const b of bodies) {
        if (b.volume === null || !Number.isFinite(b.volume)) {
          return { ok: false, value: Number.NaN, error: `body "${b.key}" has no finite volume for mass` };
        }
        totalVol += b.volume;
      }
      // volume in mm^3 -> cm^3 via /1000, times density in g/cm^3 => mass in grams
      return { ok: true, value: (totalVol / 1000) * density };
    }
    case 'cgX':
    case 'cgY':
    case 'cgZ': {
      const axis = metric.kind === 'cgX' ? 0 : metric.kind === 'cgY' ? 1 : 2;
      let totalVol = 0;
      let weighted = 0;
      for (const b of bodies) {
        if (b.volume === null || !Number.isFinite(b.volume) || !b.centroid) {
          return { ok: false, value: Number.NaN, error: `body "${b.key}" has no centroid/volume` };
        }
        totalVol += b.volume;
        weighted += b.volume * b.centroid[axis];
      }
      if (!(Math.abs(totalVol) > 1e-12)) {
        return { ok: false, value: Number.NaN, error: 'zero total volume for center of gravity' };
      }
      return { ok: true, value: weighted / totalVol };
    }
    case 'bboxX':
    case 'bboxY':
    case 'bboxZ': {
      const box = boundsOf(bodies);
      if (!box) {
        return { ok: false, value: Number.NaN, error: 'unable to compute enclosing bounds' };
      }
      const axis = metric.kind === 'bboxX' ? 0 : metric.kind === 'bboxY' ? 1 : 2;
      return { ok: true, value: box.max[axis] - box.min[axis] };
    }
    case 'inertiaXX':
    case 'inertiaYY':
    case 'inertiaZZ': {
      const axis = metric.kind === 'inertiaXX' ? 0 : metric.kind === 'inertiaYY' ? 1 : 2;
      const scale = density / DEFAULT_DENSITY_G_PER_CM3;
      let total = 0;
      for (const b of bodies) {
        const val = b.inertia?.[axis]?.[axis];
        if (val === undefined || !Number.isFinite(val)) {
          return { ok: false, value: Number.NaN, error: `body "${b.key}" has no inertia tensor` };
        }
        total += val * scale;
      }
      return { ok: true, value: total };
    }
  }
}

/** Evaluate a StudioDoc once and measure the requested behavioral metric. */
export function measureBehavioralMetric(
  doc: StudioDoc,
  metric: BehavioralMetricSpec,
  quality = 8,
): BehavioralMeasurement {
  const res = evaluateDoc(doc, nextRevision(), quality, false);
  return extractBehavioralMetric(res, metric);
}

// =====================================================================================================================
// 1. SENSITIVITY STUDY (PARAMETER SWEEP + EXACT LOCAL DERIVATIVES & ELASTICITY)
// =====================================================================================================================

/**
 * PTC Creo BMX Sensitivity Analysis:
 * Sweeps a StudioDoc parameter across [min, max], measuring a target B-rep metric at each point,
 * estimating local derivatives dM/dp and normalized elasticities, and classifying trend monotonicity.
 */
export function runSensitivityStudy(
  doc: StudioDoc,
  options: SensitivityStudyOptions,
): SensitivityStudyReport {
  const steps = Math.max(2, Math.floor(options.steps ?? 9));
  const quality = options.quality ?? 8;
  const { parameter, min, max, metric } = options;

  const raw: { readonly p: number; readonly ok: boolean; readonly m: number | null; readonly error?: string }[] = [];
  for (let i = 0; i < steps; i++) {
    const t = i / (steps - 1);
    const p = min + (max - min) * t;
    const candidate = withParameterValues(doc, { [parameter]: p });
    const meas = measureBehavioralMetric(candidate, metric, quality);
    raw.push({
      p,
      ok: meas.ok,
      m: meas.ok ? meas.value : null,
      error: meas.error,
    });
  }

  const samples: SensitivitySample[] = raw.map((cur, i) => {
    let derivative: number | null = null;
    if (cur.ok && cur.m !== null) {
      const prev = i > 0 ? raw[i - 1] : null;
      const next = i + 1 < raw.length ? raw[i + 1] : null;
      if (prev?.ok && prev.m !== null && next?.ok && next.m !== null && Math.abs(next.p - prev.p) > 1e-12) {
        derivative = (next.m - prev.m) / (next.p - prev.p);
      } else if (next?.ok && next.m !== null && Math.abs(next.p - cur.p) > 1e-12) {
        derivative = (next.m - cur.m) / (next.p - cur.p);
      } else if (prev?.ok && prev.m !== null && Math.abs(cur.p - prev.p) > 1e-12) {
        derivative = (cur.m - prev.m) / (cur.p - prev.p);
      }
    }
    const elasticity =
      derivative !== null && cur.m !== null && Math.abs(cur.m) > 1e-12
        ? (cur.p / cur.m) * derivative
        : null;
    return {
      parameterValue: cur.p,
      ok: cur.ok,
      metricValue: cur.m,
      derivative,
      elasticity,
      ...(cur.error ? { error: cur.error } : {}),
    };
  });

  const valid = samples.filter((s) => s.ok && s.metricValue !== null);
  let minSample: SensitivitySample | null = null;
  let maxSample: SensitivitySample | null = null;
  for (const s of valid) {
    if (!minSample || (s.metricValue as number) < (minSample.metricValue as number)) minSample = s;
    if (!maxSample || (s.metricValue as number) > (maxSample.metricValue as number)) maxSample = s;
  }

  let hasUp = false;
  let hasDown = false;
  for (let i = 1; i < valid.length; i++) {
    const dm = (valid[i].metricValue as number) - (valid[i - 1].metricValue as number);
    const scale = Math.max(1, Math.abs(valid[i].metricValue as number), Math.abs(valid[i - 1].metricValue as number));
    if (dm > 1e-9 * scale) hasUp = true;
    else if (dm < -1e-9 * scale) hasDown = true;
  }
  const trend: SensitivityTrend =
    valid.length < 2
      ? 'invalid'
      : hasUp && hasDown
        ? 'non-monotonic'
        : hasUp
          ? 'increasing'
          : hasDown
            ? 'decreasing'
            : 'constant';

  const derivs = valid.map((s) => s.derivative).filter((d): d is number => d !== null);
  const meanDerivative = derivs.length ? derivs.reduce((a, b) => a + b, 0) / derivs.length : null;

  return {
    parameter,
    min,
    max,
    samples,
    validCount: valid.length,
    failedCount: samples.length - valid.length,
    trend,
    minSample,
    maxSample,
    meanDerivative,
  };
}

// =====================================================================================================================
// 2. PARAMETRIC GOAL-SEEK (BRENT'S ROOT-FINDING SOLVER)
// =====================================================================================================================

/**
 * PTC Creo BMX Feasibility / Goal-Seek:
 * Finds parameter value p in [min, max] such that metric(doc(p)) == target using Brent's method
 * with automatic bracket scanning across failed or non-monotonic intervals.
 */
export function solveParametricGoalSeek(
  doc: StudioDoc,
  options: GoalSeekOptions,
): GoalSeekResult {
  const { parameter, min, max, metric, target } = options;
  const tol = options.tolerance ?? 1e-4;
  const paramTol = options.paramTolerance ?? 1e-6;
  const maxIter = Math.max(5, options.maxIterations ?? 40);
  const scanSteps = Math.max(4, options.bracketScanSteps ?? 12);
  const quality = options.quality ?? 8;

  let evaluations = 0;
  const history: GoalSeekIteration[] = [];
  let bestP = doc.parameters[parameter] ?? (min + max) * 0.5;
  let bestMeasured = Number.NaN;
  let bestAbsResidual = Number.POSITIVE_INFINITY;

  const evalF = (p: number, method: GoalSeekIteration['method']): { ok: boolean; f: number; measured: number } => {
    evaluations++;
    const cand = withParameterValues(doc, { [parameter]: p });
    const meas = measureBehavioralMetric(cand, metric, quality);
    if (!meas.ok) {
      return { ok: false, f: Number.NaN, measured: Number.NaN };
    }
    const f = meas.value - target;
    const absF = Math.abs(f);
    if (absF < bestAbsResidual) {
      bestAbsResidual = absF;
      bestP = p;
      bestMeasured = meas.value;
    }
    history.push({
      iteration: history.length,
      parameterValue: p,
      measured: meas.value,
      residual: f,
      method,
    });
    return { ok: true, f, measured: meas.value };
  };

  // Step 1: Evaluate endpoints; if they don't bracket a sign change, scan [min, max] to find a bracket.
  const lo = Math.min(min, max);
  const hi = Math.max(min, max);
  let a = lo;
  let b = hi;
  const evA = evalF(a, 'bracket');
  const evB = evalF(b, 'bracket');

  if (evA.ok && Math.abs(evA.f) <= tol) {
    return {
      converged: true,
      parameter,
      value: a,
      measured: evA.measured,
      target,
      residual: evA.f,
      iterations: 0,
      evaluations,
      history,
      doc: withParameterValues(doc, { [parameter]: a }),
    };
  }
  if (evB.ok && Math.abs(evB.f) <= tol) {
    return {
      converged: true,
      parameter,
      value: b,
      measured: evB.measured,
      target,
      residual: evB.f,
      iterations: 0,
      evaluations,
      history,
      doc: withParameterValues(doc, { [parameter]: b }),
    };
  }

  let fa = evA.f;
  let fb = evB.f;
  let bracketed = evA.ok && evB.ok && fa * fb <= 0;

  if (!bracketed) {
    const pts: { p: number; f: number; measured: number }[] = [];
    if (evA.ok) pts.push({ p: a, f: fa, measured: evA.measured });
    for (let i = 1; i < scanSteps; i++) {
      const p = lo + ((hi - lo) * i) / scanSteps;
      const ev = evalF(p, 'bracket');
      if (ev.ok) {
        if (Math.abs(ev.f) <= tol) {
          return {
            converged: true,
            parameter,
            value: p,
            measured: ev.measured,
            target,
            residual: ev.f,
            iterations: 0,
            evaluations,
            history,
            doc: withParameterValues(doc, { [parameter]: p }),
          };
        }
        pts.push({ p, f: ev.f, measured: ev.measured });
      }
    }
    if (evB.ok) pts.push({ p: b, f: fb, measured: evB.measured });

    for (let i = 1; i < pts.length; i++) {
      if (pts[i - 1].f * pts[i].f <= 0) {
        a = pts[i - 1].p;
        fa = pts[i - 1].f;
        b = pts[i].p;
        fb = pts[i].f;
        bracketed = true;
        break;
      }
    }
  }

  if (!bracketed) {
    return {
      converged: false,
      parameter,
      value: bestP,
      measured: bestMeasured,
      target,
      residual: Number.isFinite(bestMeasured) ? bestMeasured - target : Number.NaN,
      iterations: 0,
      evaluations,
      history,
      doc: Number.isFinite(bestMeasured) ? withParameterValues(doc, { [parameter]: bestP }) : doc,
      reason: `target ${target} is not bracketed within [${lo}, ${hi}]`,
    };
  }

  // Step 2: Brent's method (Richard Brent, 1973)
  if (Math.abs(fa) < Math.abs(fb)) {
    [a, b] = [b, a];
    [fa, fb] = [fb, fa];
  }
  let c = a;
  let fc = fa;
  let d = b - a;
  let mflag = true;
  let iter = 0;

  for (iter = 1; iter <= maxIter; iter++) {
    if (Math.abs(fb) <= tol || Math.abs(b - a) <= paramTol) {
      break;
    }

    let s: number;
    let method: GoalSeekIteration['method'];
    if (Math.abs(fa - fc) > 1e-15 && Math.abs(fb - fc) > 1e-15) {
      // Inverse quadratic interpolation
      s =
        (a * fb * fc) / ((fa - fb) * (fa - fc)) +
        (b * fa * fc) / ((fb - fa) * (fb - fc)) +
        (c * fa * fb) / ((fc - fa) * (fc - fb));
      method = 'brent-iqi';
    } else {
      // Secant step
      s = b - (fb * (b - a)) / (fb - fa);
      method = 'brent-secant';
    }

    const cond1 = (s < (3 * a + b) / 4 && s < b) || (s > (3 * a + b) / 4 && s > b);
    const cond2 = mflag && Math.abs(s - b) >= Math.abs(b - c) / 2;
    const cond3 = !mflag && Math.abs(s - b) >= Math.abs(c - d) / 2;
    const cond4 = mflag && Math.abs(b - c) < paramTol;
    const cond5 = !mflag && Math.abs(c - d) < paramTol;

    if (!Number.isFinite(s) || cond1 || cond2 || cond3 || cond4 || cond5) {
      s = (a + b) / 2;
      mflag = true;
      method = 'bisection';
    } else {
      mflag = false;
    }

    let evS = evalF(s, method);
    if (!evS.ok) {
      // Fallback to bisection if secant/IQI stepped into an invalid CAD regime
      s = (a + b) / 2;
      mflag = true;
      evS = evalF(s, 'bisection');
      if (!evS.ok) {
        return {
          converged: false,
          parameter,
          value: bestP,
          measured: bestMeasured,
          target,
          residual: bestMeasured - target,
          iterations: iter,
          evaluations,
          history,
          doc: withParameterValues(doc, { [parameter]: bestP }),
          reason: `CAD evaluation failed inside bracket at ${parameter}=${s}`,
        };
      }
    }

    d = c;
    c = b;
    fc = fb;
    if (fa * evS.f < 0) {
      b = s;
      fb = evS.f;
    } else {
      a = s;
      fa = evS.f;
    }
    if (Math.abs(fa) < Math.abs(fb)) {
      [a, b] = [b, a];
      [fa, fb] = [fb, fa];
    }
  }

  const finalMeasured = target + fb;
  const converged = Math.abs(fb) <= tol || Math.abs(b - a) <= paramTol;
  const finalValue = Math.abs(fb) <= bestAbsResidual ? b : bestP;
  const reportedMeasured = Math.abs(fb) <= bestAbsResidual ? finalMeasured : bestMeasured;
  const reportedResidual = reportedMeasured - target;

  return {
    converged,
    parameter,
    value: finalValue,
    measured: reportedMeasured,
    target,
    residual: reportedResidual,
    iterations: iter,
    evaluations,
    history,
    doc: withParameterValues(doc, { [parameter]: finalValue }),
    ...(converged ? {} : { reason: `did not reach tolerance ${tol} within ${maxIter} iterations` }),
  };
}

// =====================================================================================================================
// 3. MULTI-VARIABLE CONSTRAINED BEHAVIORAL OPTIMIZATION (NELDER-MEAD + PATTERN POLISH)
// =====================================================================================================================

interface EvalPoint {
  readonly x: readonly number[];
  readonly ok: boolean;
  readonly objectiveValue: number;
  readonly score: number; // minimization score (penalized)
  readonly maxViolation: number;
  readonly feasible: boolean;
  readonly constraints: readonly BehavioralConstraintEvaluation[];
}

function clampVars(x: readonly number[], vars: readonly BehavioralVariable[]): number[] {
  return vars.map((v, i) => Math.max(v.min, Math.min(v.max, x[i])));
}

function varsRecord(x: readonly number[], vars: readonly BehavioralVariable[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (let i = 0; i < vars.length; i++) {
    out[vars[i].parameter] = x[i];
  }
  return out;
}

/**
 * PTC Creo BMX Multi-Variable Constrained Optimization:
 * Minimizes or maximizes an engineering metric over multiple StudioDoc parameters subject to
 * geometric/mass/CG/bounding-box constraints via box-constrained Nelder-Mead simplex +
 * adaptive coordinate pattern-search polish.
 */
export function runBehavioralOptimization(
  doc: StudioDoc,
  options: BehavioralOptimizationOptions,
): BehavioralOptimizationResult {
  const { variables, objective, goal } = options;
  const constraints = options.constraints ?? [];
  const maxEvals = Math.max(20, options.maxEvaluations ?? 120);
  const tol = options.tolerance ?? 1e-4;
  const quality = options.quality ?? 8;
  const n = variables.length;

  if (n === 0) {
    throw new Error('runBehavioralOptimization requires at least one design variable');
  }

  const sign = goal === 'minimize' ? 1 : -1;
  let evaluations = 0;
  const history: {
    readonly evaluation: number;
    readonly objectiveValue: number;
    readonly maxViolation: number;
    readonly variables: Readonly<Record<string, number>>;
  }[] = [];

  let bestFeasible: EvalPoint | null = null;
  let bestOverall: EvalPoint | null = null;

  const evaluatePoint = (rawX: readonly number[]): EvalPoint => {
    const x = clampVars(rawX, variables);
    evaluations++;
    const rec = varsRecord(x, variables);
    const cand = withParameterValues(doc, rec);
    const evalRes = evaluateDoc(cand, nextRevision(), quality, false);
    const objMeas = extractBehavioralMetric(evalRes, objective);

    if (!objMeas.ok) {
      return {
        x,
        ok: false,
        objectiveValue: Number.NaN,
        score: Number.POSITIVE_INFINITY,
        maxViolation: Number.POSITIVE_INFINITY,
        feasible: false,
        constraints: [],
      };
    }

    const cResults: BehavioralConstraintEvaluation[] = [];
    let penalty = 0;
    let maxViolation = 0;
    let allSatisfied = true;

    for (let i = 0; i < constraints.length; i++) {
      const c = constraints[i];
      const cid = c.id ?? `constraint_${i + 1}`;
      const cTol = c.tolerance ?? 1e-4;
      const weight = c.weight ?? 1e4;
      const m = extractBehavioralMetric(evalRes, c.metric);
      if (!m.ok) {
        cResults.push({
          id: cid,
          op: c.op,
          target: c.value,
          measured: Number.NaN,
          violation: Number.POSITIVE_INFINITY,
          satisfied: false,
        });
        return {
          x,
          ok: false,
          objectiveValue: objMeas.value,
          score: Number.POSITIVE_INFINITY,
          maxViolation: Number.POSITIVE_INFINITY,
          feasible: false,
          constraints: cResults,
        };
      }
      let violation = 0;
      if (c.op === '<=') violation = Math.max(0, m.value - c.value);
      else if (c.op === '>=') violation = Math.max(0, c.value - m.value);
      else violation = Math.abs(m.value - c.value);

      const satisfied = violation <= cTol;
      if (!satisfied) allSatisfied = false;
      if (violation > maxViolation) maxViolation = violation;
      const normDenom = Math.max(1, Math.abs(c.value));
      const normV = violation / normDenom;
      if (violation > 0) {
        penalty += weight * (normV + normV * normV * 10);
      }
      cResults.push({
        id: cid,
        op: c.op,
        target: c.value,
        measured: m.value,
        violation,
        satisfied,
      });
    }

    const score = sign * objMeas.value + penalty;
    const pt: EvalPoint = {
      x,
      ok: true,
      objectiveValue: objMeas.value,
      score,
      maxViolation,
      feasible: allSatisfied,
      constraints: cResults,
    };

    history.push({
      evaluation: evaluations,
      objectiveValue: objMeas.value,
      maxViolation,
      variables: rec,
    });

    if (pt.feasible && (!bestFeasible || sign * pt.objectiveValue < sign * bestFeasible.objectiveValue)) {
      bestFeasible = pt;
    }
    if (!bestOverall || pt.score < bestOverall.score) {
      bestOverall = pt;
    }
    return pt;
  };

  // Initial point x0 from explicit initial, doc.parameters, or box midpoint
  const x0 = variables.map((v) => {
    const raw = v.initial ?? doc.parameters[v.parameter] ?? (v.min + v.max) * 0.5;
    return Math.max(v.min, Math.min(v.max, raw));
  });

  // Build initial simplex of (n + 1) vertices
  const simplex: EvalPoint[] = [evaluatePoint(x0)];
  for (let i = 0; i < n && evaluations < maxEvals; i++) {
    const span = variables[i].max - variables[i].min;
    const step = span * 0.2;
    const xi = [...x0];
    xi[i] = x0[i] + step <= variables[i].max ? x0[i] + step : x0[i] - step;
    simplex.push(evaluatePoint(xi));
  }

  // Phase 1: Nelder-Mead simplex iterations (budget ~75% of maxEvals)
  const nmBudget = Math.floor(maxEvals * 0.75);
  let converged = false;

  while (evaluations < nmBudget && simplex.length === n + 1) {
    simplex.sort((a, b) => a.score - b.score);
    const best = simplex[0];
    const worst = simplex[n];
    const secondWorst = simplex[n - 1];

    // Check simplex diameter convergence in normalized box coordinates
    let maxDiam = 0;
    for (let k = 1; k <= n; k++) {
      let d = 0;
      for (let j = 0; j < n; j++) {
        const span = Math.max(1e-9, variables[j].max - variables[j].min);
        d = Math.max(d, Math.abs(simplex[k].x[j] - best.x[j]) / span);
      }
      if (d > maxDiam) maxDiam = d;
    }
    if (maxDiam < tol) {
      converged = true;
      break;
    }

    // Centroid of best n points
    const centroid = new Array<number>(n).fill(0);
    for (let k = 0; k < n; k++) {
      for (let j = 0; j < n; j++) centroid[j] += simplex[k].x[j] / n;
    }

    // Reflection
    const xr = centroid.map((c, j) => c + (c - worst.x[j]));
    const pr = evaluatePoint(xr);
    if (evaluations >= nmBudget) break;

    if (pr.score < secondWorst.score && pr.score >= best.score) {
      simplex[n] = pr;
      continue;
    }
    if (pr.score < best.score) {
      // Expansion
      const xe = centroid.map((c, j) => c + 2 * (xr[j] - c));
      const pe = evaluatePoint(xe);
      simplex[n] = pe.score < pr.score ? pe : pr;
      continue;
    }
    // Contraction
    const xc =
      pr.score < worst.score
        ? centroid.map((c, j) => c + 0.5 * (xr[j] - c))
        : centroid.map((c, j) => c + 0.5 * (worst.x[j] - c));
    const pc = evaluatePoint(xc);
    if (pc.score < Math.min(pr.score, worst.score)) {
      simplex[n] = pc;
      continue;
    }
    // Shrink toward best
    for (let k = 1; k <= n && evaluations < nmBudget; k++) {
      const xs = simplex[k].x.map((v, j) => best.x[j] + 0.5 * (v - best.x[j]));
      simplex[k] = evaluatePoint(xs);
    }
  }

  // Phase 2: Adaptive Coordinate Pattern-Search Polish around best point (tightens box/constraint boundaries!)
  let current = bestFeasible ?? bestOverall ?? simplex[0];
  let stepFrac = 0.08;
  while (evaluations < maxEvals && stepFrac >= tol) {
    let improved = false;
    for (let j = 0; j < n && evaluations < maxEvals; j++) {
      const span = variables[j].max - variables[j].min;
      const delta = span * stepFrac;
      if (delta <= 1e-9) continue;

      for (const dir of [1, -1] as const) {
        if (evaluations >= maxEvals) break;
        const candX = [...current.x];
        candX[j] = Math.max(variables[j].min, Math.min(variables[j].max, candX[j] + dir * delta));
        if (Math.abs(candX[j] - current.x[j]) <= 1e-12) continue;
        const pt = evaluatePoint(candX);
        const better =
          (pt.feasible && !current.feasible) ||
          (pt.feasible === current.feasible && pt.score < current.score - 1e-12);
        if (better) {
          current = pt;
          improved = true;
          break;
        }
      }
    }
    if (!improved) {
      stepFrac *= 0.45;
    }
  }
  if (stepFrac < tol) converged = true;

  const winner = bestFeasible ?? bestOverall ?? current;
  const finalVars = varsRecord(winner.x, variables);

  return {
    converged,
    feasible: winner.feasible,
    goal,
    objectiveValue: winner.objectiveValue,
    variables: finalVars,
    constraintResults: winner.constraints,
    evaluations,
    history,
    doc: winner.ok ? withParameterValues(doc, finalVars) : doc,
  };
}
