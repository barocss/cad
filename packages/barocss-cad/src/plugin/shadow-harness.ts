/**
 * Kernel Operation Shadow A/B Harness & Automated Promotion Gate (`#3577`, `#3596`).
 *
 * Enables safe side-by-side evaluation of experimental/lab kernel algorithms (`fillet`, `boolean`,
 * `carve`, `rebindTnp`, or custom operations) in `baseline` | `shadow-compare` | `override` mode.
 *
 * - Strictly browser & Web Worker safe (zero `node:*` imports).
 * - Validates both baseline and candidate B-Reps with `checkBrep({ strict: true })`.
 * - Enforces manifold validity, tight relative + absolute volume parity (`1e-4` & `1.0 mm³` by
 *   default so small missing fillets cannot slip through), face/edge topology parity, vertex
 *   Hausdorff distance upper bound, TopoKey name stability, and optional speedup gates.
 * - In `shadow-compare` mode, ALWAYS returns the safe baseline result to callers.
 * - Supports external experimental `kernelOps` registration, accumulated `ShadowDiffReport`
 *   persistence/aggregation, corpus certification for `override` mode, and `evaluatePromotionGate()`.
 */
import { checkBrep, type Brep } from '../brep/brep-core.js';
import { brepMassProperties } from '../brep/solid-mass.js';

export type KernelOpKind = 'fillet' | 'boolean' | 'carve' | 'rebindTnp' | (string & {});

export type KernelOpExecutionMode = 'baseline' | 'shadow-compare' | 'override';

export type ShadowDiffVerdict =
  | 'PROMOTE_CANDIDATE'
  | 'BLOCKED_NON_MANIFOLD_OR_CRASH'
  | 'BLOCKED_VOLUME_DRIFT'
  | 'BLOCKED_TOPOLOGY_DRIFT'
  | 'BLOCKED_GEOMETRY_DRIFT'
  | 'BLOCKED_TOPOKEY_DRIFT'
  | 'BLOCKED_SLOWER_THAN_BASELINE';

export interface KernelOpSpec<TInput = unknown, TResult = unknown> {
  readonly id: string;
  readonly op: KernelOpKind;
  readonly channel?: 'stable' | 'lab' | 'experimental';
  readonly mode?: KernelOpExecutionMode;
  readonly description?: string;
  /** Maximum tolerated relative volume drift vs baseline (default: `1e-4` = 0.01%). */
  readonly maxVolumeDriftRatio?: number;
  /** Maximum tolerated absolute volume delta in mm³ (default: `1.0` mm³ to catch missing small fillets). */
  readonly maxAbsVolumeDeltaMm3?: number;
  /** Require exact face/edge count parity (`faceCountDelta === 0 && edgeCountDelta === 0`). Default: `true`. */
  readonly requireTopologyMatch?: boolean;
  /** Maximum tolerated symmetric vertex Hausdorff distance in mm (default: `0.05` mm). */
  readonly maxHausdorffMm?: number;
  /** Minimum required TopoKey face/edge name stability Jaccard ratio `[0, 1]` when enabled. */
  readonly minTopoKeyStabilityRatio?: number;
  /** Optional minimum speedup ratio (`baseMs / expMs`) required for promotion. */
  readonly minSpeedupRatio?: number;
  /** True only if this candidate has passed the CI corpus promotion gate. */
  readonly corpusCertified?: boolean;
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
  /** Symmetric nearest-vertex Hausdorff distance upper bound (mm) between baseline and candidate B-Reps. */
  readonly maxVertexHausdorffMm: number | null;
  /** Jaccard overlap `[0, 1]` of canonical face + edge TopoKey names between baseline and candidate. */
  readonly topoKeyStabilityRatio: number | null;
  /** `baseMs / max(expMs, 1e-6)` (> 1.0 means candidate is faster than baseline). */
  readonly speedupRatio: number;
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
  readonly maxAbsVolumeDeltaMm3?: number;
  readonly requireTopologyMatch?: boolean;
  readonly maxHausdorffMm?: number;
  readonly minTopoKeyStabilityRatio?: number;
  readonly minSpeedupRatio?: number;
  readonly extractBrep?: (result: TResult) => Brep | null;
}

export interface ShadowRunOutcome<TResult> {
  readonly result: TResult;
  readonly report: ShadowDiffReport | null;
  readonly usedCandidate: boolean;
  readonly overrideBlockedReason?: string;
}

export interface ShadowCandidateSummary {
  readonly candidateId: string;
  readonly runCount: number;
  readonly promoteCount: number;
  readonly blockedCount: number;
  readonly manifoldPassCount: number;
  readonly manifoldPassRate: number;
  readonly maxVolumeDriftRatio: number;
  readonly maxAbsVolumeDeltaMm3: number;
  readonly maxAbsFaceCountDelta: number;
  readonly maxAbsEdgeCountDelta: number;
  readonly maxVertexHausdorffMm: number;
  readonly minTopoKeyStabilityRatio: number | null;
  readonly p50BaseMs: number;
  readonly p50ExpMs: number;
  readonly p50SpeedupRatio: number;
  readonly verdicts: Readonly<Record<string, number>>;
}

export interface ShadowPromotionPolicy {
  readonly minRuns?: number;
  readonly requiredManifoldPassRate?: number;
  readonly maxVolumeDriftRatio?: number;
  readonly maxAbsVolumeDeltaMm3?: number;
  readonly requireTopologyMatch?: boolean;
  readonly maxHausdorffMm?: number;
  readonly minTopoKeyStabilityRatio?: number;
  readonly minSpeedupRatio?: number;
  /** Automatically mark the candidate as corpus-certified on the harness when promoted. */
  readonly certifyOnPromote?: boolean;
}

export interface ShadowPromotionDecision {
  readonly candidateId: string;
  readonly promoted: boolean;
  readonly verdict: 'PROMOTE' | 'BLOCKED';
  readonly reasons: readonly string[];
  readonly metrics: ShadowCandidateSummary;
}

export interface ShadowHarnessOptions {
  readonly mode?: KernelOpExecutionMode;
  readonly maxHistory?: number;
  /**
   * When true, `mode: 'override'` ONLY switches to candidate output if the candidate has been
   * certified via `markCorpusCertified()` / `evaluatePromotionGate({ certifyOnPromote: true })`
   * or `candidate.corpusCertified === true`.
   */
  readonly requireCorpusCertificationForOverride?: boolean;
}

const DEFAULT_MAX_VOLUME_DRIFT_RATIO = 1e-4;
const DEFAULT_MAX_ABS_VOLUME_DELTA_MM3 = 1.0;
const DEFAULT_MAX_HAUSDORFF_MM = 0.05;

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

function computeSymmetricVertexHausdorffMm(a: Brep | null, b: Brep | null): number | null {
  if (!a || !b || a.vertices.length === 0 || b.vertices.length === 0) return null;
  const ptsA = a.vertices.map((v) => v.point);
  const ptsB = b.vertices.map((v) => v.point);
  let maxDistSq = 0;

  for (let i = 0; i < ptsA.length; i++) {
    const pa = ptsA[i];
    let bestSq = Infinity;
    for (let j = 0; j < ptsB.length; j++) {
      const pb = ptsB[j];
      const dx = pa[0] - pb[0];
      const dy = pa[1] - pb[1];
      const dz = pa[2] - pb[2];
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 < bestSq) bestSq = d2;
    }
    if (bestSq > maxDistSq) maxDistSq = bestSq;
  }

  for (let j = 0; j < ptsB.length; j++) {
    const pb = ptsB[j];
    let bestSq = Infinity;
    for (let i = 0; i < ptsA.length; i++) {
      const pa = ptsA[i];
      const dx = pb[0] - pa[0];
      const dy = pb[1] - pa[1];
      const dz = pb[2] - pa[2];
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 < bestSq) bestSq = d2;
    }
    if (bestSq > maxDistSq) maxDistSq = bestSq;
  }

  return Math.sqrt(maxDistSq);
}

function collectTopoKeyNames(brep: Brep): ReadonlySet<string> {
  const names = new Set<string>();
  for (const f of brep.faces) {
    const n = (f.name ?? '').trim();
    if (n) names.add(`F:${n}`);
  }
  for (const e of brep.edges) {
    const n = (e.name ?? '').trim();
    if (n) names.add(`E:${n}`);
  }
  return names;
}

function computeTopoKeyStabilityRatio(a: Brep | null, b: Brep | null): number | null {
  if (!a || !b) return null;
  const setA = collectTopoKeyNames(a);
  const setB = collectTopoKeyNames(b);
  if (setA.size === 0 && setB.size === 0) return null;
  let intersection = 0;
  for (const k of setA) {
    if (setB.has(k)) intersection++;
  }
  const union = setA.size + setB.size - intersection;
  return union > 0 ? intersection / union : 1;
}

function medianOf(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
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
  private readonly candidates = new Map<string, KernelOpSpec>();
  private readonly certifiedCandidates = new Map<string, { readonly corpusName: string; readonly passedCases: number }>();
  private readonly maxHistory: number;
  private readonly defaultMode: KernelOpExecutionMode;
  private readonly requireCertificationForOverride: boolean;

  constructor(options: ShadowHarnessOptions = {}) {
    this.defaultMode = options.mode ?? 'shadow-compare';
    this.maxHistory = Math.max(1, options.maxHistory ?? 512);
    this.requireCertificationForOverride = options.requireCorpusCertificationForOverride === true;
  }

  /** Register an external experimental `KernelOpSpec` for live routing, returning an idempotent disposer. */
  registerCandidate<TInput = unknown, TResult = unknown>(spec: KernelOpSpec<TInput, TResult>): () => void {
    const id = spec.id?.trim();
    if (!id) throw new RangeError('KernelOpShadowHarness.registerCandidate: spec.id must be non-empty');
    if (typeof spec.execute !== 'function') {
      throw new TypeError(`KernelOpShadowHarness.registerCandidate(${id}): execute must be a function`);
    }
    const frozen = Object.freeze({ ...spec, id }) as KernelOpSpec;
    this.candidates.set(id, frozen);
    let disposed = false;
    return () => {
      if (disposed) return;
      disposed = true;
      if (this.candidates.get(id) === frozen) {
        this.candidates.delete(id);
      }
    };
  }

  unregisterCandidate(candidateId: string): boolean {
    return this.candidates.delete(candidateId);
  }

  listCandidates(op?: KernelOpKind): readonly KernelOpSpec[] {
    const all = Array.from(this.candidates.values());
    return op === undefined ? all : all.filter((c) => c.op === op);
  }

  getActiveCandidate(op: KernelOpKind): KernelOpSpec | undefined {
    for (const c of this.candidates.values()) {
      if (c.op === op) return c;
    }
    return undefined;
  }

  /** Record CI corpus certification allowing a candidate to be promoted into `override` mode. */
  markCorpusCertified(candidateId: string, proof: { readonly corpusName?: string; readonly passedCases?: number } = {}): void {
    this.certifiedCandidates.set(candidateId, {
      corpusName: proof.corpusName ?? 'industrial-corpus',
      passedCases: proof.passedCases ?? 1,
    });
  }

  revokeCorpusCertification(candidateId: string): boolean {
    return this.certifiedCandidates.delete(candidateId);
  }

  isCorpusCertified(candidateId: string): boolean {
    return this.certifiedCandidates.has(candidateId);
  }

  getReports(candidateId?: string): readonly ShadowDiffReport[] {
    if (!candidateId) return [...this.reports];
    return this.reports.filter((r) => r.candidateId === candidateId);
  }

  clearReports(): void {
    this.reports.length = 0;
  }

  exportReportsJson(): string {
    return JSON.stringify(
      {
        schema: 'barocss-shadow-diff-reports',
        version: 1,
        count: this.reports.length,
        reports: this.reports,
      },
      null,
      2,
    );
  }

  importReportsJson(rawJson: string): number {
    const parsed = JSON.parse(rawJson) as { readonly reports?: readonly ShadowDiffReport[] };
    const incoming = Array.isArray(parsed?.reports) ? parsed.reports : [];
    let added = 0;
    for (const r of incoming) {
      if (r && typeof r === 'object' && typeof r.candidateId === 'string' && typeof r.verdict === 'string') {
        this.record(Object.freeze({ ...r }));
        added++;
      }
    }
    return added;
  }

  private record(report: ShadowDiffReport): void {
    this.reports.push(report);
    if (this.reports.length > this.maxHistory) {
      this.reports.splice(0, this.reports.length - this.maxHistory);
    }
  }

  /**
   * Route a live kernel operation (`fillet`, `boolean`, `carve`, `rebindTnp`) through any registered
   * experimental candidate for `op`. Defaults to `shadow-compare` (always returns safe baseline).
   */
  route<TInput, TResult>(
    op: KernelOpKind,
    input: TInput,
    baseline: (input: TInput) => TResult,
    options: Omit<ShadowRunOptions<TInput, TResult>, 'op' | 'input' | 'baseline'> = {},
  ): ShadowRunOutcome<TResult> {
    const candidate = (options.candidate ?? this.getActiveCandidate(op)) as KernelOpSpec<TInput, TResult> | undefined;
    return this.run({
      ...options,
      op,
      input,
      baseline,
      candidate,
    });
  }

  run<TInput, TResult>(options: ShadowRunOptions<TInput, TResult>): ShadowRunOutcome<TResult> {
    const mode = options.mode ?? options.candidate?.mode ?? this.defaultMode;
    const candidate = options.candidate;
    const extract = options.extractBrep ?? defaultExtractBrep;
    const maxDrift = options.maxVolumeDriftRatio
      ?? candidate?.maxVolumeDriftRatio
      ?? DEFAULT_MAX_VOLUME_DRIFT_RATIO;
    const maxAbsDelta = options.maxAbsVolumeDeltaMm3
      ?? candidate?.maxAbsVolumeDeltaMm3
      ?? DEFAULT_MAX_ABS_VOLUME_DELTA_MM3;
    const requireTopologyMatch = options.requireTopologyMatch
      ?? candidate?.requireTopologyMatch
      ?? true;
    const maxHausdorff = options.maxHausdorffMm
      ?? candidate?.maxHausdorffMm
      ?? DEFAULT_MAX_HAUSDORFF_MM;
    const minTopoKey = options.minTopoKeyStabilityRatio
      ?? candidate?.minTopoKeyStabilityRatio;
    const minSpeedup = options.minSpeedupRatio
      ?? candidate?.minSpeedupRatio;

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
    const speedupRatio = baseMs / Math.max(expMs, 1e-6);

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
        maxVertexHausdorffMm: null,
        topoKeyStabilityRatio: null,
        speedupRatio,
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

    // Guard against candidate returning null/non-B-Rep or missing volume when baseline produced a valid B-Rep solid
    const missingCandidateBrep = baseBrep !== null && expBrep === null;
    const missingCandidateVolume = baseInfo.volumeMm3 !== null && expInfo.volumeMm3 === null;
    const expValid = expInfo.valid && !missingCandidateBrep && !missingCandidateVolume;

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
    const maxVertexHausdorffMm = computeSymmetricVertexHausdorffMm(baseBrep, expBrep);
    const topoKeyStabilityRatio = computeTopoKeyStabilityRatio(baseBrep, expBrep);

    const extraIssues: string[] = [...expInfo.issues];
    if (missingCandidateBrep) {
      extraIssues.push('Candidate returned null/non-B-Rep output while baseline produced a valid B-Rep');
    } else if (missingCandidateVolume) {
      extraIssues.push('Candidate produced a B-Rep without finite volume while baseline had finite volume');
    }
    let verdict: ShadowDiffVerdict = 'PROMOTE_CANDIDATE';
    if (!expValid) {
      verdict = 'BLOCKED_NON_MANIFOLD_OR_CRASH';
    } else if (
      (volumeDriftRatio !== null && volumeDriftRatio > maxDrift) ||
      (volumeDeltaMm3 !== null && Math.abs(volumeDeltaMm3) > maxAbsDelta)
    ) {
      verdict = 'BLOCKED_VOLUME_DRIFT';
      extraIssues.push(
        `Volume delta ${volumeDeltaMm3?.toFixed(4) ?? 'n/a'} mm³ (ratio=${volumeDriftRatio?.toExponential(2) ?? 'n/a'}) exceeded thresholds (${maxAbsDelta} mm³ / ${maxDrift})`,
      );
    } else if (
      requireTopologyMatch &&
      ((faceCountDelta !== null && faceCountDelta !== 0) || (edgeCountDelta !== null && edgeCountDelta !== 0))
    ) {
      verdict = 'BLOCKED_TOPOLOGY_DRIFT';
      extraIssues.push(`Topology mismatch: faceCountDelta=${String(faceCountDelta)}, edgeCountDelta=${String(edgeCountDelta)}`);
    } else if (maxVertexHausdorffMm !== null && maxVertexHausdorffMm > maxHausdorff) {
      verdict = 'BLOCKED_GEOMETRY_DRIFT';
      extraIssues.push(`Vertex Hausdorff distance ${maxVertexHausdorffMm.toFixed(4)} mm exceeded ${maxHausdorff} mm`);
    } else if (
      minTopoKey !== undefined &&
      topoKeyStabilityRatio !== null &&
      topoKeyStabilityRatio < minTopoKey
    ) {
      verdict = 'BLOCKED_TOPOKEY_DRIFT';
      extraIssues.push(`TopoKey stability ${topoKeyStabilityRatio.toFixed(3)} below required ${minTopoKey}`);
    } else if (minSpeedup !== undefined && speedupRatio < minSpeedup) {
      verdict = 'BLOCKED_SLOWER_THAN_BASELINE';
      extraIssues.push(`Speedup ${speedupRatio.toFixed(2)}x below required ${minSpeedup}x`);
    }

    const report: ShadowDiffReport = Object.freeze({
      op: options.op,
      candidateId: candidate.id,
      mode,
      verdict,
      baseValid: baseInfo.valid,
      expValid,
      baseVolumeMm3: baseInfo.volumeMm3,
      expVolumeMm3: expInfo.volumeMm3,
      volumeDeltaMm3,
      volumeDriftRatio,
      faceCountDelta,
      edgeCountDelta,
      maxVertexHausdorffMm,
      topoKeyStabilityRatio,
      speedupRatio,
      baseMs,
      expMs,
      ...(extraIssues.length ? { issues: extraIssues } : {}),
    });
    this.record(report);

    // `shadow-compare` ALWAYS returns the safe baseline result.
    // `override` promotes ONLY healthy candidates AND enforces corpus certification when enabled.
    let useExp = mode === 'override' && verdict === 'PROMOTE_CANDIDATE';
    let overrideBlockedReason: string | undefined;
    if (useExp && this.requireCertificationForOverride) {
      const certified = candidate.corpusCertified === true || this.isCorpusCertified(candidate.id);
      if (!certified) {
        useExp = false;
        overrideBlockedReason = `Candidate "${candidate.id}" is not corpus-certified for override mode; pass evaluatePromotionGate() first.`;
      }
    }

    return {
      result: useExp ? (expResult as TResult) : baseResult,
      report,
      usedCandidate: useExp,
      ...(overrideBlockedReason ? { overrideBlockedReason } : {}),
    };
  }

  /** Aggregate accumulated `ShadowDiffReport` metrics for a candidate. */
  summarizeCandidate(candidateId: string): ShadowCandidateSummary {
    const items = this.reports.filter((r) => r.candidateId === candidateId);
    const verdicts: Record<string, number> = {};
    let promoteCount = 0;
    let manifoldPassCount = 0;
    let maxVolumeDriftRatio = 0;
    let maxAbsVolumeDeltaMm3 = 0;
    let maxAbsFaceCountDelta = 0;
    let maxAbsEdgeCountDelta = 0;
    let maxVertexHausdorffMm = 0;
    let minTopoKeyStabilityRatio: number | null = null;
    const baseTimes: number[] = [];
    const expTimes: number[] = [];
    const speedups: number[] = [];

    for (const r of items) {
      verdicts[r.verdict] = (verdicts[r.verdict] ?? 0) + 1;
      if (r.verdict === 'PROMOTE_CANDIDATE') promoteCount++;
      if (r.expValid) manifoldPassCount++;
      if (r.volumeDriftRatio !== null && r.volumeDriftRatio > maxVolumeDriftRatio) {
        maxVolumeDriftRatio = r.volumeDriftRatio;
      }
      if (r.volumeDeltaMm3 !== null && Math.abs(r.volumeDeltaMm3) > maxAbsVolumeDeltaMm3) {
        maxAbsVolumeDeltaMm3 = Math.abs(r.volumeDeltaMm3);
      }
      if (r.faceCountDelta !== null && Math.abs(r.faceCountDelta) > maxAbsFaceCountDelta) {
        maxAbsFaceCountDelta = Math.abs(r.faceCountDelta);
      }
      if (r.edgeCountDelta !== null && Math.abs(r.edgeCountDelta) > maxAbsEdgeCountDelta) {
        maxAbsEdgeCountDelta = Math.abs(r.edgeCountDelta);
      }
      if (r.maxVertexHausdorffMm !== null && r.maxVertexHausdorffMm > maxVertexHausdorffMm) {
        maxVertexHausdorffMm = r.maxVertexHausdorffMm;
      }
      if (r.topoKeyStabilityRatio !== null) {
        minTopoKeyStabilityRatio = minTopoKeyStabilityRatio === null
          ? r.topoKeyStabilityRatio
          : Math.min(minTopoKeyStabilityRatio, r.topoKeyStabilityRatio);
      }
      baseTimes.push(r.baseMs);
      expTimes.push(r.expMs);
      speedups.push(r.speedupRatio);
    }

    const runCount = items.length;
    return Object.freeze({
      candidateId,
      runCount,
      promoteCount,
      blockedCount: runCount - promoteCount,
      manifoldPassCount,
      manifoldPassRate: runCount > 0 ? manifoldPassCount / runCount : 0,
      maxVolumeDriftRatio,
      maxAbsVolumeDeltaMm3,
      maxAbsFaceCountDelta,
      maxAbsEdgeCountDelta,
      maxVertexHausdorffMm,
      minTopoKeyStabilityRatio,
      p50BaseMs: medianOf(baseTimes),
      p50ExpMs: medianOf(expTimes),
      p50SpeedupRatio: medianOf(speedups),
      verdicts: Object.freeze(verdicts),
    });
  }

  /**
   * Automated promotion gate evaluating accumulated shadow reports against strict CI thresholds:
   * 100% manifold validity, volume parity, topology parity, Hausdorff bound, TopoKey stability,
   * and speedup advantage.
   */
  evaluatePromotionGate(
    candidateId: string,
    policy: ShadowPromotionPolicy = {},
  ): ShadowPromotionDecision {
    const metrics = this.summarizeCandidate(candidateId);
    const reasons: string[] = [];

    const minRuns = policy.minRuns ?? 1;
    const reqManifold = policy.requiredManifoldPassRate ?? 1.0;
    const maxDrift = policy.maxVolumeDriftRatio ?? DEFAULT_MAX_VOLUME_DRIFT_RATIO;
    const maxAbsDelta = policy.maxAbsVolumeDeltaMm3 ?? DEFAULT_MAX_ABS_VOLUME_DELTA_MM3;
    const reqTopo = policy.requireTopologyMatch ?? true;
    const maxHausdorff = policy.maxHausdorffMm ?? DEFAULT_MAX_HAUSDORFF_MM;

    if (metrics.runCount < minRuns) {
      reasons.push(`Insufficient shadow runs: ${metrics.runCount} < required ${minRuns}`);
    }
    if (metrics.blockedCount > 0) {
      reasons.push(`${metrics.blockedCount}/${metrics.runCount} shadow run(s) had BLOCKED verdicts`);
    }
    if (metrics.manifoldPassRate < reqManifold) {
      reasons.push(`Manifold pass rate ${(metrics.manifoldPassRate * 100).toFixed(1)}% < required ${(reqManifold * 100).toFixed(1)}%`);
    }
    if (metrics.maxVolumeDriftRatio > maxDrift) {
      reasons.push(`Max volume drift ratio ${metrics.maxVolumeDriftRatio.toExponential(2)} > ${maxDrift}`);
    }
    if (metrics.maxAbsVolumeDeltaMm3 > maxAbsDelta) {
      reasons.push(`Max absolute volume delta ${metrics.maxAbsVolumeDeltaMm3.toFixed(4)} mm³ > ${maxAbsDelta} mm³`);
    }
    if (reqTopo && (metrics.maxAbsFaceCountDelta > 0 || metrics.maxAbsEdgeCountDelta > 0)) {
      reasons.push(`Topology count drift detected (faces=${metrics.maxAbsFaceCountDelta}, edges=${metrics.maxAbsEdgeCountDelta})`);
    }
    if (metrics.maxVertexHausdorffMm > maxHausdorff) {
      reasons.push(`Max vertex Hausdorff distance ${metrics.maxVertexHausdorffMm.toFixed(4)} mm > ${maxHausdorff} mm`);
    }
    if (
      policy.minTopoKeyStabilityRatio !== undefined &&
      metrics.minTopoKeyStabilityRatio !== null &&
      metrics.minTopoKeyStabilityRatio < policy.minTopoKeyStabilityRatio
    ) {
      reasons.push(`Min TopoKey stability ${metrics.minTopoKeyStabilityRatio.toFixed(3)} < ${policy.minTopoKeyStabilityRatio}`);
    }
    if (policy.minSpeedupRatio !== undefined && metrics.p50SpeedupRatio < policy.minSpeedupRatio) {
      reasons.push(`Median speedup ${metrics.p50SpeedupRatio.toFixed(2)}x < required ${policy.minSpeedupRatio}x`);
    }

    const promoted = reasons.length === 0;
    if (promoted && policy.certifyOnPromote !== false) {
      this.markCorpusCertified(candidateId, {
        corpusName: 'shadow-promotion-gate',
        passedCases: metrics.runCount,
      });
    }

    return Object.freeze({
      candidateId,
      promoted,
      verdict: promoted ? 'PROMOTE' : 'BLOCKED',
      reasons: Object.freeze(reasons),
      metrics,
    });
  }
}

/**
 * Shared production-safe singleton Shadow Harness for routing live `fillet`, `boolean`, and `carve`
 * operations (`mode: 'shadow-compare'`, corpus certification mandatory before any `override`).
 */
export const GlobalKernelOpShadowHarness = new KernelOpShadowHarness({
  mode: 'shadow-compare',
  maxHistory: 512,
  requireCorpusCertificationForOverride: true,
});
