/**
 * Kernel Operation Shadow A/B Harness (`#3577` Wave 1 K2).
 *
 * Enables safe evaluation of experimental/lab kernel algorithms (`fillet`, `boolean`, `carve`,
 * `rebindTnp`, or custom operations) in `baseline` | `shadow-compare` | `override` mode.
 *
 * - Strictly browser & Web Worker safe (zero `node:*` imports).
 * - Automatically validates both baseline and candidate B-Reps with `checkBrep({ strict: true })`,
 *   computes volume/face/edge/latency deltas, and classifies verdict as:
 *   `PROMOTE_CANDIDATE` | `BLOCKED_NON_MANIFOLD_OR_CRASH` | `BLOCKED_VOLUME_DRIFT`.
 * - In `shadow-compare` mode, ALWAYS returns the safe baseline result to callers.
 */
import { checkBrep, type Brep } from '../brep/brep-core.js';
import { brepMassProperties } from '../brep/solid-mass.js';

export type KernelOpKind = 'fillet' | 'boolean' | 'carve' | 'rebindTnp' | (string & {});

export type KernelOpExecutionMode = 'baseline' | 'shadow-compare' | 'override';

export type ShadowDiffVerdict =
  | 'PROMOTE_CANDIDATE'
  | 'BLOCKED_NON_MANIFOLD_OR_CRASH'
  | 'BLOCKED_VOLUME_DRIFT';

export interface KernelOpSpec<TInput = unknown, TResult = unknown> {
  readonly id: string;
  readonly op: KernelOpKind;
  readonly channel?: 'stable' | 'lab' | 'experimental';
  readonly mode?: KernelOpExecutionMode;
  readonly description?: string;
  /** Maximum tolerated relative volume drift vs baseline before blocking (default: `1e-3` = 0.1%). */
  readonly maxVolumeDriftRatio?: number;
  readonly execute: (input: TInput) => TResult;
}

export interface ShadowDiffReport {
  readonly op: KernelOpKind;
  readonly candidateId: string;
  readonly mode: KernelOpExecutionMode;
  readonly verdict: ShadowDiffVerdict;
  readonly baseValid: boolean;
  readonly expValid: boolean;
  readonly baseVolumeMm3: number | null;
  readonly expVolumeMm3: number | null;
  readonly volumeDeltaMm3: number | null;
  readonly volumeDriftRatio: number | null;
  readonly faceCountDelta: number | null;
  readonly edgeCountDelta: number | null;
  readonly baseMs: number;
  readonly expMs: number;
  readonly error?: string;
  readonly issues?: readonly string[];
}

export interface ShadowRunOptions<TInput, TResult> {
  readonly op: KernelOpKind;
  readonly input: TInput;
  readonly baseline: (input: TInput) => TResult;
  readonly candidate?: KernelOpSpec<TInput, TResult>;
  readonly mode?: KernelOpExecutionMode;
  readonly maxVolumeDriftRatio?: number;
  readonly extractBrep?: (result: TResult) => Brep | null;
}

export interface ShadowRunOutcome<TResult> {
  readonly result: TResult;
  readonly report: ShadowDiffReport | null;
  readonly usedCandidate: boolean;
}

const DEFAULT_MAX_VOLUME_DRIFT_RATIO = 1e-3;

function nowMs(): number {
  const perf = (globalThis as { performance?: { now?: () => number } }).performance;
  return typeof perf?.now === 'function' ? perf.now() : Date.now();
}

function isBrepLike(v: unknown): v is Brep {
  if (!v || typeof v !== 'object') return false;
  const r = v as Record<string, unknown>;
  return Array.isArray(r.bodies)
    && Array.isArray(r.shells)
    && Array.isArray(r.faces)
    && Array.isArray(r.loops)
    && Array.isArray(r.coedges)
    && Array.isArray(r.edges)
    && Array.isArray(r.vertices);
}

function defaultExtractBrep(result: unknown): Brep | null {
  if (isBrepLike(result)) return result;
  if (result && typeof result === 'object' && 'brep' in result) {
    const inner = (result as { brep?: unknown }).brep;
    if (isBrepLike(inner)) return inner;
  }
  return null;
}

function inspectBrep(brep: Brep | null): {
  readonly valid: boolean;
  readonly volumeMm3: number | null;
  readonly faceCount: number | null;
  readonly edgeCount: number | null;
  readonly issues: readonly string[];
} {
  if (!brep) {
    return { valid: true, volumeMm3: null, faceCount: null, edgeCount: null, issues: [] };
  }
  const chk = checkBrep(brep, { strict: true });
  const hasBodies = brep.bodies.length > 0 && brep.faces.length > 0;
  const valid = chk.valid && hasBodies;
  let volumeMm3: number | null = null;
  if (valid) {
    try {
      const mass = brepMassProperties(brep, 1);
      volumeMm3 = Number.isFinite(mass.volume) ? mass.volume : null;
    } catch {
      volumeMm3 = null;
    }
  }
  const issues = !hasBodies ? [...chk.issues, 'Empty B-Rep body/face list'] : chk.issues;
  return {
    valid,
    volumeMm3,
    faceCount: brep.faces.length,
    edgeCount: brep.edges.length,
    issues,
  };
}

/**
 * Stateful, worker-safe Shadow A/B harness for evaluating experimental kernel operations
 * side-by-side against production baselines without risking corrupt user geometry.
 */
export class KernelOpShadowHarness {
  private readonly reports: ShadowDiffReport[] = [];
  private readonly maxHistory: number;
  private readonly defaultMode: KernelOpExecutionMode;

  constructor(options: { readonly mode?: KernelOpExecutionMode; readonly maxHistory?: number } = {}) {
    this.defaultMode = options.mode ?? 'shadow-compare';
    this.maxHistory = Math.max(1, options.maxHistory ?? 128);
  }

  getReports(): readonly ShadowDiffReport[] {
    return [...this.reports];
  }

  clearReports(): void {
    this.reports.length = 0;
  }

  private record(report: ShadowDiffReport): void {
    this.reports.push(report);
    if (this.reports.length > this.maxHistory) {
      this.reports.splice(0, this.reports.length - this.maxHistory);
    }
  }

  run<TInput, TResult>(options: ShadowRunOptions<TInput, TResult>): ShadowRunOutcome<TResult> {
    const mode = options.mode ?? options.candidate?.mode ?? this.defaultMode;
    const candidate = options.candidate;
    const extract = options.extractBrep ?? defaultExtractBrep;
    const maxDrift = options.maxVolumeDriftRatio
      ?? candidate?.maxVolumeDriftRatio
      ?? DEFAULT_MAX_VOLUME_DRIFT_RATIO;

    if (mode === 'baseline' || !candidate) {
      const result = options.baseline(options.input);
      return { result, report: null, usedCandidate: false };
    }

    // Measure baseline
    const t0Base = nowMs();
    const baseResult = options.baseline(options.input);
    const baseMs = nowMs() - t0Base;
    const baseBrep = extract(baseResult);
    const baseInfo = inspectBrep(baseBrep);

    // Measure candidate inside crash guard
    const t0Exp = nowMs();
    let expResult: TResult | undefined;
    let expError: string | undefined;
    try {
      expResult = candidate.execute(options.input);
    } catch (err) {
      expError = err instanceof Error ? err.message : String(err);
    }
    const expMs = nowMs() - t0Exp;

    if (expError !== undefined) {
      const report: ShadowDiffReport = Object.freeze({
        op: options.op,
        candidateId: candidate.id,
        mode,
        verdict: 'BLOCKED_NON_MANIFOLD_OR_CRASH',
        baseValid: baseInfo.valid,
        expValid: false,
        baseVolumeMm3: baseInfo.volumeMm3,
        expVolumeMm3: null,
        volumeDeltaMm3: null,
        volumeDriftRatio: null,
        faceCountDelta: null,
        edgeCountDelta: null,
        baseMs,
        expMs,
        error: expError,
        issues: [expError],
      });
      this.record(report);
      return { result: baseResult, report, usedCandidate: false };
    }

    const expBrep = extract(expResult as TResult);
    const expInfo = inspectBrep(expBrep);

    const volumeDeltaMm3 =
      baseInfo.volumeMm3 !== null && expInfo.volumeMm3 !== null
        ? expInfo.volumeMm3 - baseInfo.volumeMm3
        : null;
    const volumeDriftRatio =
      volumeDeltaMm3 !== null && baseInfo.volumeMm3 !== null && Math.abs(baseInfo.volumeMm3) > 1e-9
        ? Math.abs(volumeDeltaMm3) / Math.abs(baseInfo.volumeMm3)
        : null;
    const faceCountDelta =
      baseInfo.faceCount !== null && expInfo.faceCount !== null
        ? expInfo.faceCount - baseInfo.faceCount
        : null;
    const edgeCountDelta =
      baseInfo.edgeCount !== null && expInfo.edgeCount !== null
        ? expInfo.edgeCount - baseInfo.edgeCount
        : null;

    let verdict: ShadowDiffVerdict = 'PROMOTE_CANDIDATE';
    if (!expInfo.valid) {
      verdict = 'BLOCKED_NON_MANIFOLD_OR_CRASH';
    } else if (volumeDriftRatio !== null && volumeDriftRatio > maxDrift) {
      verdict = 'BLOCKED_VOLUME_DRIFT';
    }

    const report: ShadowDiffReport = Object.freeze({
      op: options.op,
      candidateId: candidate.id,
      mode,
      verdict,
      baseValid: baseInfo.valid,
      expValid: expInfo.valid,
      baseVolumeMm3: baseInfo.volumeMm3,
      expVolumeMm3: expInfo.volumeMm3,
      volumeDeltaMm3,
      volumeDriftRatio,
      faceCountDelta,
      edgeCountDelta,
      baseMs,
      expMs,
      ...(expInfo.issues.length ? { issues: expInfo.issues } : {}),
    });
    this.record(report);

    // `shadow-compare` ALWAYS returns the safe baseline result; `override` promotes only healthy candidates.
    const useExp = mode === 'override' && verdict === 'PROMOTE_CANDIDATE';
    return {
      result: useExp ? (expResult as TResult) : baseResult,
      report,
      usedCandidate: useExp,
    };
  }
}
