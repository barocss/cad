// Pure-TS 5-state verification evidence vocabulary, Gate/Coverage separation, gap taxonomy,
// and SHA-256 hash-bound stale report invalidation (#3705).
// Shared single source of truth across kernel oracles, validators, benchmarks, CLI, and MCP envelopes.
// Zero Node.js imports (edge-runtime safe); intentionally kept outside `@barocss/cad/api#part`.

import { isFrom, kernelRefusal, type KernelDiagnostic, type KernelError } from '../core/barocss-error.js';
import { computeExportSha256 } from '../io/export-determinism.js';

import { isFiniteNum } from '../core/kernel-ssot-utils.js';
import {
  normalizeCheckProvenance,
  type EvidenceProvenance,
  type EvidenceProvenanceClass,
  type EvidenceProvenanceInput,
} from './evidence-provenance.js';

export const EVIDENCE_CONTRACT_VERSION = 'barocss-evidence-v1' as const;

export const EVIDENCE_STATUSES = Object.freeze(['PASS', 'FAIL', 'SKIP', 'ERROR', 'NOT_RUN'] as const);
export type EvidenceStatus = (typeof EVIDENCE_STATUSES)[number];

/**
 * Checker contrast-pair qualification statuses (#4969), kept explicitly distinct from
 * per-target execution statuses (`PASS | FAIL | SKIP | ERROR | NOT_RUN`):
 * - `'qualified'`: checker proved both `knownGood -> PASS` (with observation) and `knownBad -> FAIL` at this `checkerVersion`.
 * - `'unqualified'`: checker declared qualification requirement, but has no current-version qualification record (version mismatch or never qualified).
 * - `'qualification_failed'`: checker failed contrast-pair qualification (e.g., passed `knownBad`, or returned unbound `NOT_RUN`/`SKIP`/`ERROR`).
 */
export const CHECKER_QUALIFICATION_STATUSES = Object.freeze([
  'qualified',
  'unqualified',
  'qualification_failed',
] as const);
export type CheckerQualificationStatus = (typeof CHECKER_QUALIFICATION_STATUSES)[number];

export const EVIDENCE_GAP_KINDS = Object.freeze([
  'cannot_measure',
  'cannot_build',
  'not_attempted',
  'failed',
] as const);
export type EvidenceGapKind = (typeof EVIDENCE_GAP_KINDS)[number];

export type EvidenceSurface = 'oracle' | 'validator' | 'bench' | 'cli' | 'mcp' | 'qa';

export interface EvidenceStatusSemantic {
  readonly status: EvidenceStatus;
  /** True only when a check ran and produced a measured geometric/domain verdict. */
  readonly executed: boolean;
  /** True only for measured PASS/FAIL verdicts; false for SKIP, ERROR, and NOT_RUN. */
  readonly isGeometricResult: boolean;
  /** Only PASS itself may represent PASS; SKIP, NOT_RUN, ERROR, and FAIL can NEVER promote to PASS. */
  readonly canPromoteToPass: boolean;
  /** How this status affects the correctness gate. */
  readonly gateBlocking: 'never' | 'always' | 'strict-only';
  readonly description: string;
}

/** Canonical meaning table for the 5-state verification evidence vocabulary. */
export const EVIDENCE_STATUS_SEMANTICS: Readonly<Record<EvidenceStatus, EvidenceStatusSemantic>> = Object.freeze({
  PASS: Object.freeze({
    status: 'PASS',
    executed: true,
    isGeometricResult: true,
    canPromoteToPass: true,
    gateBlocking: 'never',
    description: 'Named check executed and met its threshold with an attached observation.',
  }),
  FAIL: Object.freeze({
    status: 'FAIL',
    executed: true,
    isGeometricResult: true,
    canPromoteToPass: false,
    gateBlocking: 'always',
    description: 'Named check executed and measured a genuine geometric or specification failure.',
  }),
  SKIP: Object.freeze({
    status: 'SKIP',
    executed: false,
    isGeometricResult: false,
    canPromoteToPass: false,
    gateBlocking: 'never',
    description: 'Check intentionally not applicable for this input; explicitly distinct from PASS.',
  }),
  ERROR: Object.freeze({
    status: 'ERROR',
    executed: false,
    isGeometricResult: false,
    canPromoteToPass: false,
    gateBlocking: 'always',
    description: 'Tool, runtime, build, or evaluation failure prevented a valid geometric measurement.',
  }),
  NOT_RUN: Object.freeze({
    status: 'NOT_RUN',
    executed: false,
    isGeometricResult: false,
    canPromoteToPass: false,
    gateBlocking: 'strict-only',
    description: 'Check was never attempted or could not be measured; never promotes to PASS and fails strict gates.',
  }),
});

export type EvidenceErrorCode = 'OBSERVATION' | 'CONFLICT' | 'VALUE' | 'INVALID_INPUT';
export type EvidenceErrorReason = 'UNOBSERVED_PASS' | 'INVALID_PROMOTION' | 'INVALID_STATUS' | 'INVALID_INPUT';

export const evidenceError = (
  code: EvidenceErrorCode,
  detail: string,
  diagnostic?: KernelDiagnostic,
  reason?: EvidenceErrorReason,
): KernelError & { readonly code: EvidenceErrorCode } =>
  kernelRefusal(
    'evidence',
    code,
    `Evidence [${reason ?? code}]: ${detail}`,
    undefined,
    diagnostic,
  ) as KernelError & { readonly code: EvidenceErrorCode };

export const isEvidenceError = (e: unknown): e is KernelError & { readonly code: EvidenceErrorCode } =>
  isFrom<EvidenceErrorCode>(e, 'evidence');

/** Measured value attached to an executed check (mandatory for every PASS entry). */
export interface EvidenceObservation {
  readonly metric: string;
  readonly observed: number | string | boolean | readonly number[];
  readonly expected?: number | string | boolean | readonly number[];
  readonly unit?: string;
  readonly tolerance?: number;
  readonly detail?: string;
}

export interface EvidenceCheckInput {
  readonly id: string;
  readonly name: string;
  readonly status: EvidenceStatus;
  readonly observation?: EvidenceObservation;
  readonly gap?: EvidenceGapKind;
  readonly reason?: string;
  readonly durationMs?: number;
  readonly meta?: Readonly<Record<string, unknown>>;
  /** Trust provenance metadata (#4971); omitted defaults to `'heuristic'` and is explicitly flagged. */
  readonly provenance?: EvidenceProvenanceInput;
}

export interface EvidenceCheckEntry {
  readonly id: string;
  readonly name: string;
  readonly status: EvidenceStatus;
  readonly observation?: EvidenceObservation;
  readonly gap?: EvidenceGapKind;
  readonly reason?: string;
  readonly durationMs?: number;
  readonly meta?: Readonly<Record<string, unknown>>;
  readonly qualificationStatus?: CheckerQualificationStatus;
  readonly provenance: EvidenceProvenance;
  readonly provenanceDeclared: boolean;
  readonly outOfScope?: boolean;
  readonly outOfScopeReason?: string;
}

export interface EvidenceProvenanceBucket {
  readonly total: number;
  readonly passed: number;
  readonly failed: number;
  readonly errored: number;
  readonly skipped: number;
  readonly notRun: number;
  readonly outOfScope: number;
}

export interface EvidenceProvenanceSummary {
  readonly byClass: Readonly<Record<EvidenceProvenanceClass, EvidenceProvenanceBucket>>;
  readonly unclassifiedIds: readonly string[];
  readonly outOfScopeIds: readonly string[];
  /** True iff at least one `verified_tool` or `cited_standard` check passed (heuristics-only passes cannot establish readiness). */
  readonly hasAuthoritativePass: boolean;
}

export interface CheckerContrastPair<TInput = unknown> {
  readonly pairId: string;
  readonly checkerId: string;
  readonly knownGood: TInput;
  readonly knownBad: TInput;
  readonly description?: string;
}

export interface CheckerQualificationRecord {
  readonly pairId: string;
  readonly checkerId: string;
  readonly checkerVersion: string;
  readonly qualifiedAt: string;
  readonly status: 'qualified' | 'qualification_failed';
  readonly expected: {
    readonly knownGood: 'PASS';
    readonly knownBad: 'FAIL';
  };
  readonly actual: {
    readonly knownGood: EvidenceStatus;
    readonly knownBad: EvidenceStatus;
  };
  readonly failureReason?: string;
}

export interface EvidenceQualificationSummary {
  readonly requiredCheckIds: readonly string[];
  readonly records: readonly CheckerQualificationRecord[];
  /** Count of PASS checks that are either non-gated or backed by a matching-version `'qualified'` record. */
  readonly qualifiedPassCount: number;
  /** Required checks that reported PASS without a matching-version qualification record (`'unqualified'`). */
  readonly unqualifiedPassIds: readonly string[];
  /** Required checks whose contrast-pair qualification record failed (`'qualification_failed'`). */
  readonly failedQualificationIds: readonly string[];
  /** Readiness aggregation pass verdict: true iff `gate.passed` AND zero unqualified/failed-qualification PASSes. */
  readonly effectiveReadinessPassed: boolean;
}

export interface EvidenceInputBindings {
  /** Document revision string or canonical serialized document payload. */
  readonly docRevision?: string;
  readonly docCanonical?: string | Uint8Array;
  readonly docHash?: string;
  /** Specification / requirements payload or pre-computed hash. */
  readonly specCanonical?: string | Uint8Array;
  readonly specHash?: string;
  /** Output artifact bytes (STEP/STL/GLB/mesh/etc.) or pre-computed hash. */
  readonly artifactBytes?: string | Uint8Array;
  readonly artifactHash?: string;
  /** Optional extra binding key-value map hashed into `combinedHash`. */
  readonly extra?: Readonly<Record<string, string | number | boolean>>;
}

export interface EvidenceInputHashes {
  readonly algorithm: 'sha256';
  readonly docHash?: string;
  readonly specHash?: string;
  readonly artifactHash?: string;
  readonly combinedHash: string;
}

export interface EvidenceGateSummary {
  /** Correctness verdict: true iff zero FAIL, zero ERROR, and under `strict: true` zero NOT_RUN (with >= 1 check). */
  readonly passed: boolean;
  readonly strict: boolean;
  readonly exitCode: 0 | 1;
  readonly counts: Readonly<Record<EvidenceStatus, number>>;
  readonly blockingChecks: readonly string[];
}

export interface EvidenceCoverageSummary {
  /** Progress / completeness metrics kept strictly separate from `gate.passed`. */
  readonly total: number;
  readonly attempted: number;
  readonly measured: number;
  readonly passed: number;
  readonly failed: number;
  readonly errored: number;
  readonly skipped: number;
  readonly notRun: number;
  readonly attemptedRate: number;
  readonly measuredRate: number;
  readonly passRateOfMeasured: number;
}

export interface EvidenceGapEntry {
  readonly checkId: string;
  readonly name: string;
  readonly status: EvidenceStatus;
  readonly gap: EvidenceGapKind;
  readonly reason?: string;
}

export interface EvidenceGapSummary {
  readonly totalGaps: number;
  readonly byKind: Readonly<Record<EvidenceGapKind, number>>;
  readonly entries: readonly EvidenceGapEntry[];
}

export interface EvidenceReport {
  readonly schema: 'barocss-evidence-report';
  readonly contract: typeof EVIDENCE_CONTRACT_VERSION;
  readonly checkerVersion: string;
  readonly surface: EvidenceSurface;
  readonly strict: boolean;
  readonly inputHashes: EvidenceInputHashes;
  readonly checks: readonly EvidenceCheckEntry[];
  readonly gate: EvidenceGateSummary;
  readonly coverage: EvidenceCoverageSummary;
  readonly gaps: EvidenceGapSummary;
  readonly provenance: EvidenceProvenanceSummary;
  readonly qualification?: EvidenceQualificationSummary;
}

export interface BuildEvidenceReportInput {
  readonly checkerVersion: string;
  readonly surface: EvidenceSurface;
  readonly checks: readonly EvidenceCheckInput[];
  readonly inputs: EvidenceInputBindings;
  readonly strict?: boolean;
  /** Optional check IDs requiring contrast-pair qualification before their PASS counts toward readiness (#4969). */
  readonly requiredQualificationCheckIds?: readonly string[];
  /** Optional contrast-pair qualification records recorded for declared checkers (#4969). */
  readonly qualifications?: readonly CheckerQualificationRecord[];
}

export interface EvidenceFreshnessInput {
  readonly checkerVersion?: string;
  readonly inputs: EvidenceInputBindings;
}

export interface EvidenceFreshnessResult {
  /** True iff checkerVersion (if given) and every bound input hash match the report exactly. */
  readonly fresh: boolean;
  /** Never true when `fresh === false`: stale PASS reports are invalidated automatically. */
  readonly effectiveGatePassed: boolean;
  readonly staleReasons: readonly string[];
  readonly matchedFields: readonly string[];
  readonly mismatchedFields: readonly string[];
}

export interface McpEvidenceEnvelope {
  /** True ONLY for tool/runtime/infrastructure ERROR; measured geometric FAIL returns isError: false. */
  readonly isError: boolean;
  readonly outcome: 'pass' | 'measured_fail' | 'tool_error' | 'strict_not_run';
  readonly reason?: string;
}

export interface OracleEvidenceRowInput {
  readonly id: string;
  readonly name?: string;
  readonly rawStatus: string;
  readonly observation?: EvidenceObservation;
  readonly detail?: string;
  readonly durationMs?: number;
  readonly gap?: EvidenceGapKind;
}

const VALID_STATUS_SET: ReadonlySet<string> = new Set(EVIDENCE_STATUSES);
const VALID_GAP_SET: ReadonlySet<string> = new Set(EVIDENCE_GAP_KINDS);
const SHA256_HEX_RE = /^[a-f0-9]{64}$/;
const UTF8_ENCODER = new TextEncoder();

function roundRate(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}

/** Deterministically hash a UTF-8 string or raw bytes to lowercase 64-hex SHA-256. */
export function computeEvidenceHash(value: string | Uint8Array): string {
  const bytes = typeof value === 'string' ? UTF8_ENCODER.encode(value) : value;
  return computeExportSha256(bytes);
}

function canonicalHashOrRaw(
  precomputed: string | undefined,
  raw: string | Uint8Array | undefined,
  fieldLabel: string,
): string | undefined {
  if (precomputed !== undefined) {
    const trimmed = precomputed.trim().toLowerCase();
    if (!SHA256_HEX_RE.test(trimmed)) {
      throw evidenceError('INVALID_INPUT', `${fieldLabel} must be a 64-character lowercase SHA-256 hex digest.`, undefined, 'INVALID_INPUT');
    }
    return trimmed;
  }
  if (raw !== undefined) {
    return computeEvidenceHash(raw);
  }
  return undefined;
}

/** Compute deterministic SHA-256 input bindings (`docHash`, `specHash`, `artifactHash`, `combinedHash`). */
export function computeEvidenceInputHashes(bindings: EvidenceInputBindings): EvidenceInputHashes {
  const docSource = bindings.docCanonical !== undefined
    ? bindings.docCanonical
    : bindings.docRevision !== undefined
      ? `rev:${bindings.docRevision}`
      : undefined;
  const docHash = canonicalHashOrRaw(bindings.docHash, docSource, 'docHash');
  const specHash = canonicalHashOrRaw(bindings.specHash, bindings.specCanonical, 'specHash');
  const artifactHash = canonicalHashOrRaw(bindings.artifactHash, bindings.artifactBytes, 'artifactHash');

  const extraEntries = bindings.extra
    ? Object.keys(bindings.extra)
        .sort()
        .map(k => [k, bindings.extra![k]] as const)
    : [];

  const combinedPayload = JSON.stringify({
    docHash: docHash ?? null,
    specHash: specHash ?? null,
    artifactHash: artifactHash ?? null,
    ...(extraEntries.length > 0 ? { extra: extraEntries } : {}),
  });
  const combinedHash = computeEvidenceHash(combinedPayload);

  return Object.freeze({
    algorithm: 'sha256' as const,
    ...(docHash !== undefined ? { docHash } : {}),
    ...(specHash !== undefined ? { specHash } : {}),
    ...(artifactHash !== undefined ? { artifactHash } : {}),
    combinedHash,
  });
}

function isValidObservation(obs: EvidenceObservation | undefined): obs is EvidenceObservation {
  if (!obs || typeof obs !== 'object') return false;
  if (typeof obs.metric !== 'string' || !obs.metric.trim()) return false;
  const v = obs.observed;
  if (typeof v === 'number') return Number.isFinite(v);
  if (typeof v === 'string') return v.length > 0;
  if (typeof v === 'boolean') return true;
  if (Array.isArray(v)) return v.length > 0 && v.every(n => isFiniteNum(n));
  return false;
}

/**
 * Guard forbidding promotion of `NOT_RUN`, `SKIP`, `ERROR`, or `FAIL` into `PASS`.
 * Only a fresh executed check with a concrete observation may produce `PASS`.
 */
export function assertNoStatusPromotion(from: EvidenceStatus, to: EvidenceStatus): void {
  if (!VALID_STATUS_SET.has(from) || !VALID_STATUS_SET.has(to)) {
    throw evidenceError('VALUE', `Invalid evidence status transition "${String(from)}" -> "${String(to)}".`, undefined, 'INVALID_STATUS');
  }
  if (to === 'PASS' && !EVIDENCE_STATUS_SEMANTICS[from].canPromoteToPass) {
    throw evidenceError(
      'CONFLICT',
      `Cannot promote evidence status "${from}" to "PASS": only an executed check with a measured observation may be PASS.`,
      undefined,
      'INVALID_PROMOTION',
    );
  }
}

/**
 * Validate and freeze a single 5-state evidence check entry.
 * Hard invariant: `status === 'PASS'` requires a non-empty `observation` (`metric` + finite/defined `observed`).
 */
export function createEvidenceCheck(input: EvidenceCheckInput): EvidenceCheckEntry {
  if (!input || typeof input !== 'object') {
    throw evidenceError('INVALID_INPUT', 'Evidence check entry must be an object.', undefined, 'INVALID_INPUT');
  }
  if (typeof input.id !== 'string' || !input.id.trim()) {
    throw evidenceError('INVALID_INPUT', 'Evidence check requires a non-empty id.', undefined, 'INVALID_INPUT');
  }
  if (typeof input.name !== 'string' || !input.name.trim()) {
    throw evidenceError('INVALID_INPUT', `Evidence check "${input.id}" requires a non-empty name.`, undefined, 'INVALID_INPUT');
  }
  if (!VALID_STATUS_SET.has(input.status)) {
    throw evidenceError('VALUE', `Unknown evidence status "${String(input.status)}" on check "${input.id}".`, undefined, 'INVALID_STATUS');
  }
  if (input.gap !== undefined && !VALID_GAP_SET.has(input.gap)) {
    throw evidenceError('INVALID_INPUT', `Unknown evidence gap kind "${String(input.gap)}" on check "${input.id}".`, undefined, 'INVALID_INPUT');
  }
  const normProv = normalizeCheckProvenance(input.provenance, input.id.trim());
  const effectiveStatus: EvidenceStatus =
    normProv.outOfScope && input.status !== 'NOT_RUN' && input.status !== 'ERROR'
      ? 'SKIP'
      : input.status;
  const effectiveReason = normProv.outOfScope
    ? (normProv.outOfScopeReason ?? input.reason)
    : input.reason;

  if (effectiveStatus === 'PASS' && !isValidObservation(input.observation)) {
    throw evidenceError(
      'OBSERVATION',
      `Check "${input.id}" cannot claim PASS without an attached measured observation (metric + observed value).`,
      undefined,
      'UNOBSERVED_PASS',
    );
  }

  let gap: EvidenceGapKind | undefined = input.gap;
  if (gap === undefined) {
    if (effectiveStatus === 'FAIL') gap = 'failed';
    else if (effectiveStatus === 'NOT_RUN') gap = 'not_attempted';
    else if (effectiveStatus === 'ERROR') gap = 'cannot_measure';
  }

  const frozenObs: EvidenceObservation | undefined = input.observation
    ? Object.freeze({
        metric: input.observation.metric,
        observed: Array.isArray(input.observation.observed)
          ? Object.freeze([...input.observation.observed])
          : input.observation.observed,
        ...(input.observation.expected !== undefined
          ? {
              expected: Array.isArray(input.observation.expected)
                ? Object.freeze([...input.observation.expected])
                : input.observation.expected,
            }
          : {}),
        ...(input.observation.unit !== undefined ? { unit: input.observation.unit } : {}),
        ...(input.observation.tolerance !== undefined ? { tolerance: input.observation.tolerance } : {}),
        ...(input.observation.detail !== undefined ? { detail: input.observation.detail } : {}),
      })
    : undefined;

  return Object.freeze({
    id: input.id.trim(),
    name: input.name.trim(),
    status: effectiveStatus,
    ...(frozenObs ? { observation: frozenObs } : {}),
    ...(gap !== undefined ? { gap } : {}),
    ...(effectiveReason !== undefined ? { reason: effectiveReason } : {}),
    ...(input.durationMs !== undefined && Number.isFinite(input.durationMs)
      ? { durationMs: Math.max(0, input.durationMs) }
      : {}),
    ...(input.meta !== undefined ? { meta: Object.freeze({ ...input.meta }) } : {}),
    provenance: normProv.provenance,
    provenanceDeclared: normProv.declared,
    ...(normProv.outOfScope ? { outOfScope: true, outOfScopeReason: normProv.outOfScopeReason } : {}),
  });
}

/**
 * Build a canonical hash-bound 5-state `EvidenceReport` with strictly separated
 * `gate` (correctness), `coverage` (progress/completeness), and `gaps` (failure taxonomy).
 */
export function buildEvidenceReport(input: BuildEvidenceReportInput): EvidenceReport {
  if (!input || typeof input !== 'object') {
    throw evidenceError('INVALID_INPUT', 'Evidence report input must be an object.', undefined, 'INVALID_INPUT');
  }
  if (typeof input.checkerVersion !== 'string' || !input.checkerVersion.trim()) {
    throw evidenceError('INVALID_INPUT', 'checkerVersion must be a non-empty string.', undefined, 'INVALID_INPUT');
  }
  const strict = input.strict === true;
  const inputHashes = computeEvidenceInputHashes(input.inputs);

  const seenIds = new Set<string>();
  const checks: EvidenceCheckEntry[] = [];
  const trimmedCheckerVer = input.checkerVersion.trim();
  const hasQualConfig =
    (input.requiredQualificationCheckIds?.length ?? 0) > 0 || (input.qualifications?.length ?? 0) > 0;
  const requiredQualSet = new Set<string>(
    (input.requiredQualificationCheckIds ?? []).map(id => id.trim()).filter(Boolean),
  );
  const qualByChecker = new Map<string, CheckerQualificationRecord>();
  for (const rec of input.qualifications ?? []) {
    qualByChecker.set(rec.checkerId.trim(), rec);
  }

  for (const raw of input.checks) {
    const baseEntry = createEvidenceCheck(raw);
    if (seenIds.has(baseEntry.id)) {
      throw evidenceError('INVALID_INPUT', `Duplicate evidence check id "${baseEntry.id}".`, undefined, 'INVALID_INPUT');
    }
    seenIds.add(baseEntry.id);
    let qualificationStatus: CheckerQualificationStatus | undefined;
    if (requiredQualSet.has(baseEntry.id) || qualByChecker.has(baseEntry.id)) {
      const rec = qualByChecker.get(baseEntry.id);
      if (!rec || rec.checkerVersion !== trimmedCheckerVer) {
        qualificationStatus = 'unqualified';
      } else if (rec.status === 'qualification_failed') {
        qualificationStatus = 'qualification_failed';
      } else {
        qualificationStatus = 'qualified';
      }
    }
    checks.push(
      qualificationStatus
        ? Object.freeze({ ...baseEntry, qualificationStatus })
        : baseEntry,
    );
  }

  const counts: Record<EvidenceStatus, number> = {
    PASS: 0,
    FAIL: 0,
    SKIP: 0,
    ERROR: 0,
    NOT_RUN: 0,
  };
  const blockingChecks: string[] = [];
  const byKind: Record<EvidenceGapKind, number> = {
    cannot_measure: 0,
    cannot_build: 0,
    not_attempted: 0,
    failed: 0,
  };
  const gapEntries: EvidenceGapEntry[] = [];
  const provByClass: Record<EvidenceProvenanceClass, {
    total: number;
    passed: number;
    failed: number;
    errored: number;
    skipped: number;
    notRun: number;
    outOfScope: number;
  }> = {
    verified_tool: { total: 0, passed: 0, failed: 0, errored: 0, skipped: 0, notRun: 0, outOfScope: 0 },
    cited_standard: { total: 0, passed: 0, failed: 0, errored: 0, skipped: 0, notRun: 0, outOfScope: 0 },
    heuristic: { total: 0, passed: 0, failed: 0, errored: 0, skipped: 0, notRun: 0, outOfScope: 0 },
  };
  const unclassifiedIds: string[] = [];
  const outOfScopeIds: string[] = [];

  for (const c of checks) {
    counts[c.status]++;
    const pb = provByClass[c.provenance.kind];
    pb.total++;
    if (c.status === 'PASS') pb.passed++;
    else if (c.status === 'FAIL') pb.failed++;
    else if (c.status === 'ERROR') pb.errored++;
    else if (c.status === 'SKIP') pb.skipped++;
    else if (c.status === 'NOT_RUN') pb.notRun++;
    if (c.outOfScope) {
      pb.outOfScope++;
      outOfScopeIds.push(c.id);
    }
    if (!c.provenanceDeclared) {
      unclassifiedIds.push(c.id);
    }
    const sem = EVIDENCE_STATUS_SEMANTICS[c.status];
    if (
      sem.gateBlocking === 'always' ||
      (strict && (sem.gateBlocking === 'strict-only' || c.outOfScope === true))
    ) {
      blockingChecks.push(c.id);
    }
    if (c.gap !== undefined) {
      byKind[c.gap]++;
      gapEntries.push(Object.freeze({
        checkId: c.id,
        name: c.name,
        status: c.status,
        gap: c.gap,
        ...(c.reason !== undefined ? { reason: c.reason } : {}),
      }));
    }
  }

  const provenanceSummary: EvidenceProvenanceSummary = Object.freeze({
    byClass: Object.freeze({
      verified_tool: Object.freeze({ ...provByClass.verified_tool }),
      cited_standard: Object.freeze({ ...provByClass.cited_standard }),
      heuristic: Object.freeze({ ...provByClass.heuristic }),
    }),
    unclassifiedIds: Object.freeze(unclassifiedIds),
    outOfScopeIds: Object.freeze(outOfScopeIds),
    hasAuthoritativePass: (provByClass.verified_tool.passed + provByClass.cited_standard.passed) > 0,
  });

  const total = checks.length;
  const attempted = counts.PASS + counts.FAIL + counts.ERROR;
  const measured = counts.PASS + counts.FAIL;
  const gatePassed =
    blockingChecks.length === 0
    && (!strict || total > 0);

  let qualification: EvidenceQualificationSummary | undefined;
  if (hasQualConfig) {
    const unqualifiedPassIds: string[] = [];
    const failedQualificationIds: string[] = [];
    let qualifiedPassCount = 0;
    for (const c of checks) {
      if (c.qualificationStatus === 'qualification_failed') {
        failedQualificationIds.push(c.id);
      } else if (c.status === 'PASS') {
        if (c.qualificationStatus === 'unqualified') {
          unqualifiedPassIds.push(c.id);
        } else {
          qualifiedPassCount++;
        }
      }
    }
    // Also surface required checkers whose qualification failed even if the check itself wasn't PASS
    for (const reqId of requiredQualSet) {
      const rec = qualByChecker.get(reqId);
      if (rec && rec.checkerVersion === trimmedCheckerVer && rec.status === 'qualification_failed' && !failedQualificationIds.includes(reqId)) {
        failedQualificationIds.push(reqId);
      }
    }
    const effectiveReadinessPassed =
      gatePassed && unqualifiedPassIds.length === 0 && failedQualificationIds.length === 0;
    qualification = Object.freeze({
      requiredCheckIds: Object.freeze([...requiredQualSet]),
      records: Object.freeze([...(input.qualifications ?? [])]),
      qualifiedPassCount,
      unqualifiedPassIds: Object.freeze(unqualifiedPassIds),
      failedQualificationIds: Object.freeze(failedQualificationIds),
      effectiveReadinessPassed,
    });
  }

  return Object.freeze({
    schema: 'barocss-evidence-report' as const,
    contract: EVIDENCE_CONTRACT_VERSION,
    checkerVersion: trimmedCheckerVer,
    surface: input.surface,
    strict,
    inputHashes,
    checks: Object.freeze(checks),
    gate: Object.freeze({
      passed: gatePassed,
      strict,
      exitCode: gatePassed ? 0 : 1,
      counts: Object.freeze(counts),
      blockingChecks: Object.freeze(blockingChecks),
    }),
    coverage: Object.freeze({
      total,
      attempted,
      measured,
      passed: counts.PASS,
      failed: counts.FAIL,
      errored: counts.ERROR,
      skipped: counts.SKIP,
      notRun: counts.NOT_RUN,
      attemptedRate: total > 0 ? roundRate(attempted / total) : 0,
      measuredRate: total > 0 ? roundRate(measured / total) : 0,
      passRateOfMeasured: measured > 0 ? roundRate(counts.PASS / measured) : 0,
    }),
    gaps: Object.freeze({
      totalGaps: gapEntries.length,
      byKind: Object.freeze(byKind),
      entries: Object.freeze(gapEntries),
    }),
    provenance: provenanceSummary,
    ...(qualification ? { qualification } : {}),
  });
}

/**
 * Verify whether an existing `EvidenceReport` is still fresh for the current inputs & checker version.
 * Stale reports are ALWAYS invalidated (`fresh: false`, `effectiveGatePassed: false`) and can never
 * be accepted as a current PASS.
 */
export function verifyEvidenceReportFreshness(
  report: EvidenceReport,
  current: EvidenceFreshnessInput,
): EvidenceFreshnessResult {
  const staleReasons: string[] = [];
  const matchedFields: string[] = [];
  const mismatchedFields: string[] = [];

  if (current.checkerVersion !== undefined) {
    const curVer = current.checkerVersion.trim();
    if (report.checkerVersion === curVer) {
      matchedFields.push('checkerVersion');
    } else {
      mismatchedFields.push('checkerVersion');
      staleReasons.push(`checkerVersion changed: report="${report.checkerVersion}" vs current="${curVer}".`);
    }
  }

  const currentHashes = computeEvidenceInputHashes(current.inputs);
  const fields: readonly ('docHash' | 'specHash' | 'artifactHash')[] = ['docHash', 'specHash', 'artifactHash'];
  for (const field of fields) {
    const repVal = report.inputHashes[field];
    const curVal = currentHashes[field];
    if (repVal === undefined && curVal === undefined) continue;
    if (repVal === curVal) {
      matchedFields.push(field);
    } else {
      mismatchedFields.push(field);
      staleReasons.push(
        `${field} mismatch: report=${repVal ?? 'unbound'} vs current=${curVal ?? 'unbound'}.`,
      );
    }
  }

  if (report.inputHashes.combinedHash === currentHashes.combinedHash) {
    matchedFields.push('combinedHash');
  } else {
    mismatchedFields.push('combinedHash');
    if (staleReasons.length === 0) {
      staleReasons.push(
        `combinedHash mismatch: report=${report.inputHashes.combinedHash} vs current=${currentHashes.combinedHash}.`,
      );
    }
  }

  const fresh = staleReasons.length === 0;
  return Object.freeze({
    fresh,
    effectiveGatePassed: fresh && report.gate.passed,
    staleReasons: Object.freeze(staleReasons),
    matchedFields: Object.freeze(matchedFields),
    mismatchedFields: Object.freeze(mismatchedFields),
  });
}

/**
 * Classify how an MCP tool call wrapping an `EvidenceReport` should set `isError`:
 * - `ERROR` (tool/build/runtime failure) -> `isError: true` (`tool_error`).
 * - Measured geometric `FAIL` -> `isError: false` (`measured_fail`: completed tool call!).
 * - Strict `NOT_RUN` -> `isError: false` (`strict_not_run`: structured gate failure).
 * - All clear -> `isError: false` (`pass`).
 */
export function classifyMcpEvidenceEnvelope(report: EvidenceReport): McpEvidenceEnvelope {
  if (report.gate.counts.ERROR > 0) {
    const errIds = report.checks.filter(c => c.status === 'ERROR').map(c => c.id);
    return Object.freeze({
      isError: true,
      outcome: 'tool_error' as const,
      reason: `Tool/runtime error in check(s): ${errIds.join(', ')}.`,
    });
  }
  if (report.gate.counts.FAIL > 0) {
    const failIds = report.checks.filter(c => c.status === 'FAIL').map(c => c.id);
    return Object.freeze({
      isError: false,
      outcome: 'measured_fail' as const,
      reason: `Measured check failure in: ${failIds.join(', ')}.`,
    });
  }
  if (
    report.strict &&
    (report.gate.counts.NOT_RUN > 0 || report.provenance.outOfScopeIds.length > 0 || report.checks.length === 0)
  ) {
    const notRunIds = report.checks.filter(c => c.status === 'NOT_RUN').map(c => c.id);
    const oosIds = report.provenance.outOfScopeIds;
    const parts: string[] = [];
    if (notRunIds.length > 0) parts.push(`unrun check(s): ${notRunIds.join(', ')}`);
    if (oosIds.length > 0) parts.push(`out-of-scope check(s): ${oosIds.join(', ')}`);
    return Object.freeze({
      isError: false,
      outcome: 'strict_not_run' as const,
      reason: parts.length > 0
        ? `Strict gate rejected ${parts.join('; ')}.`
        : 'Strict gate rejected empty check suite.',
    });
  }
  return Object.freeze({
    isError: false,
    outcome: 'pass' as const,
  });
}

/** Map legacy robustness/oracle stage statuses into the canonical 5-state vocabulary + gap kind. */
export function mapOracleStageStatus(
  rawStatus: string,
): { readonly status: EvidenceStatus; readonly gap?: EvidenceGapKind } {
  const normalized = rawStatus.trim().toUpperCase();
  if (normalized === 'PASS' || normalized === 'OK') {
    return Object.freeze({ status: 'PASS' as const });
  }
  if (normalized === 'FAIL' || normalized === 'MISMATCH' || normalized === 'INVALID' || normalized === 'REGRESSION') {
    return Object.freeze({ status: 'FAIL' as const, gap: 'failed' as const });
  }
  if (normalized === 'SKIP' || normalized === 'SKIPPED' || normalized === 'KNOWN' || normalized === 'NOT_APPLICABLE') {
    return Object.freeze({ status: 'SKIP' as const });
  }
  if (normalized === 'CRASH' || normalized === 'TIMEOUT' || normalized === 'REFUSED' || normalized === 'BUILD_ERROR') {
    return Object.freeze({ status: 'ERROR' as const, gap: 'cannot_build' as const });
  }
  if (normalized === 'ERROR') {
    return Object.freeze({ status: 'ERROR' as const, gap: 'cannot_measure' as const });
  }
  return Object.freeze({ status: 'NOT_RUN' as const, gap: 'not_attempted' as const });
}

/**
 * Convert kernel oracle / robustness rows into a canonical hash-bound 5-state `EvidenceReport`
 * with Gate/Coverage separation and Gap taxonomy.
 */
export function buildOracleEvidenceReport(input: {
  readonly checkerVersion: string;
  readonly rows: readonly OracleEvidenceRowInput[];
  readonly inputs: EvidenceInputBindings;
  readonly strict?: boolean;
}): EvidenceReport {
  const checks: EvidenceCheckInput[] = input.rows.map(row => {
    const mapped = mapOracleStageStatus(row.rawStatus);
    const observation = row.observation ?? (mapped.status === 'PASS'
      ? { metric: 'oracle_stage', observed: row.rawStatus.trim().toUpperCase() }
      : undefined);
    return {
      id: row.id,
      name: row.name ?? row.id,
      status: mapped.status,
      ...(observation ? { observation } : {}),
      ...(row.gap ?? mapped.gap ? { gap: row.gap ?? mapped.gap } : {}),
      ...(row.detail !== undefined ? { reason: row.detail } : {}),
      ...(row.durationMs !== undefined ? { durationMs: row.durationMs } : {}),
    };
  });
  return buildEvidenceReport({
    checkerVersion: input.checkerVersion,
    surface: 'oracle',
    checks,
    inputs: input.inputs,
    strict: input.strict,
  });
}

function finalizeContrastPairRecord(
  pairId: string,
  checkerId: string,
  checkerVersion: string,
  qualifiedAt: string,
  goodRaw: EvidenceCheckInput | Error,
  badRaw: EvidenceCheckInput | Error,
): CheckerQualificationRecord {
  const reasons: string[] = [];
  let goodStatus: EvidenceStatus = 'ERROR';
  let badStatus: EvidenceStatus = 'ERROR';

  if (goodRaw instanceof Error) {
    reasons.push(`knownGood threw: ${goodRaw.message}`);
  } else {
    try {
      const validatedGood = createEvidenceCheck(goodRaw);
      goodStatus = validatedGood.status;
      if (validatedGood.status !== 'PASS') {
        reasons.push(`knownGood expected PASS with measured observation, got ${validatedGood.status}${validatedGood.reason ? ` (${validatedGood.reason})` : ''}`);
      }
    } catch (err) {
      goodStatus = 'ERROR';
      reasons.push(`knownGood invalid check output: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  if (badRaw instanceof Error) {
    reasons.push(`knownBad threw instead of returning measured FAIL: ${badRaw.message}`);
  } else {
    try {
      const validatedBad = createEvidenceCheck(badRaw);
      badStatus = validatedBad.status;
      if (validatedBad.status !== 'FAIL') {
        reasons.push(
          `knownBad expected measured FAIL, got ${validatedBad.status}${
            validatedBad.status === 'PASS'
              ? ' (false-clear: checker failed to detect known defect)'
              : validatedBad.status === 'NOT_RUN' || validatedBad.status === 'SKIP'
                ? ' (unbound or unexecuted checker cannot qualify)'
                : ''
          }`,
        );
      }
    } catch (err) {
      badStatus = 'ERROR';
      reasons.push(`knownBad invalid check output: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const passed = reasons.length === 0 && goodStatus === 'PASS' && badStatus === 'FAIL';
  return Object.freeze({
    pairId: pairId.trim(),
    checkerId: checkerId.trim(),
    checkerVersion: checkerVersion.trim(),
    qualifiedAt,
    status: passed ? ('qualified' as const) : ('qualification_failed' as const),
    expected: Object.freeze({ knownGood: 'PASS' as const, knownBad: 'FAIL' as const }),
    actual: Object.freeze({ knownGood: goodStatus, knownBad: badStatus }),
    ...(reasons.length > 0 ? { failureReason: reasons.join('; ') } : {}),
  });
}

/**
 * Execute a contrast-pair qualification probe (`knownGood -> PASS`, `knownBad -> FAIL`)
 * for a checker at a pinned `checkerVersion` (#4969).
 * Catches always-pass / false-clear checkers AND unbound/empty (`NOT_RUN` / unobserved `PASS`) checkers.
 */
export function qualifyCheckerWithContrastPair<TInput>(input: {
  readonly pair: CheckerContrastPair<TInput>;
  readonly checkerVersion: string;
  readonly runCheck: (sample: TInput, role: 'knownGood' | 'knownBad') => EvidenceCheckInput;
  readonly qualifiedAt?: string;
}): CheckerQualificationRecord {
  if (!input.pair?.pairId?.trim() || !input.pair?.checkerId?.trim()) {
    throw evidenceError('INVALID_INPUT', 'Contrast pair requires non-empty pairId and checkerId.', undefined, 'INVALID_INPUT');
  }
  if (!input.checkerVersion?.trim()) {
    throw evidenceError('INVALID_INPUT', 'checkerVersion must be a non-empty string.', undefined, 'INVALID_INPUT');
  }
  const qualifiedAt = input.qualifiedAt ?? new Date().toISOString();
  let goodOut: EvidenceCheckInput | Error;
  let badOut: EvidenceCheckInput | Error;
  try {
    goodOut = input.runCheck(input.pair.knownGood, 'knownGood');
  } catch (err) {
    goodOut = err instanceof Error ? err : new Error(String(err));
  }
  try {
    badOut = input.runCheck(input.pair.knownBad, 'knownBad');
  } catch (err) {
    badOut = err instanceof Error ? err : new Error(String(err));
  }
  return finalizeContrastPairRecord(
    input.pair.pairId,
    input.pair.checkerId,
    input.checkerVersion,
    qualifiedAt,
    goodOut,
    badOut,
  );
}

/**
 * Evaluate readiness aggregation of an existing `EvidenceReport` against contrast-pair qualification records (#4969).
 * Any required check whose PASS lacks a `'qualified'` record at the exact `currentCheckerVersion` (default `report.checkerVersion`)
 * is classified as `'unqualified'` or `'qualification_failed'` (distinct from `FAIL`/`SKIP`/`NOT_RUN`) and excluded from `qualifiedPassCount`.
 */
export function evaluateQualifiedReadiness(
  report: EvidenceReport,
  options: {
    readonly requiredCheckIds: readonly string[];
    readonly qualifications: readonly CheckerQualificationRecord[];
    readonly currentCheckerVersion?: string;
  },
): EvidenceQualificationSummary & {
  readonly checkStatuses: Readonly<Record<string, CheckerQualificationStatus>>;
} {
  const targetVer = (options.currentCheckerVersion ?? report.checkerVersion).trim();
  const requiredSet = new Set(options.requiredCheckIds.map(id => id.trim()).filter(Boolean));
  const byChecker = new Map<string, CheckerQualificationRecord>();
  for (const rec of options.qualifications) {
    byChecker.set(rec.checkerId.trim(), rec);
  }
  const checkStatuses: Record<string, CheckerQualificationStatus> = {};
  const unqualifiedPassIds: string[] = [];
  const failedQualificationIds: string[] = [];
  let qualifiedPassCount = 0;

  for (const c of report.checks) {
    if (requiredSet.has(c.id) || byChecker.has(c.id)) {
      const rec = byChecker.get(c.id);
      const qStatus: CheckerQualificationStatus =
        !rec || rec.checkerVersion !== targetVer
          ? 'unqualified'
          : rec.status === 'qualification_failed'
            ? 'qualification_failed'
            : 'qualified';
      checkStatuses[c.id] = qStatus;
      if (qStatus === 'qualification_failed') {
        failedQualificationIds.push(c.id);
      } else if (c.status === 'PASS') {
        if (qStatus === 'unqualified') unqualifiedPassIds.push(c.id);
        else qualifiedPassCount++;
      }
    } else if (c.status === 'PASS') {
      qualifiedPassCount++;
    }
  }

  for (const reqId of requiredSet) {
    if (!(reqId in checkStatuses)) {
      const rec = byChecker.get(reqId);
      const qStatus: CheckerQualificationStatus =
        !rec || rec.checkerVersion !== targetVer
          ? 'unqualified'
          : rec.status === 'qualification_failed'
            ? 'qualification_failed'
            : 'qualified';
      checkStatuses[reqId] = qStatus;
      if (qStatus === 'qualification_failed' && !failedQualificationIds.includes(reqId)) {
        failedQualificationIds.push(reqId);
      }
    }
  }

  const effectiveReadinessPassed =
    report.gate.passed
    && report.checkerVersion === targetVer
    && unqualifiedPassIds.length === 0
    && failedQualificationIds.length === 0;

  return Object.freeze({
    requiredCheckIds: Object.freeze([...requiredSet]),
    records: Object.freeze([...options.qualifications]),
    qualifiedPassCount,
    unqualifiedPassIds: Object.freeze(unqualifiedPassIds),
    failedQualificationIds: Object.freeze(failedQualificationIds),
    effectiveReadinessPassed,
    checkStatuses: Object.freeze(checkStatuses),
  });
}
