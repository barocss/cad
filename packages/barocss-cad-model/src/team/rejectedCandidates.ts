/**
 * #4972 — Rejected Candidate Persistence Ledger.
 *
 * Persists rejected/refused design candidates (from gate failures, user rejections,
 * or superseding replacements) inside `StudioDoc.rejectedCandidates`, strictly isolated
 * from accepted design state (`REVISION_FIELDS` / `requirementEvidenceRevision`).
 * Follows the exact canonical SHA-256 evidence-hash and digest convention used by
 * `analysis/outcomeLedger.ts` (`digestOf` / 64-char lowercase hex SHA-256).
 */
import type { StudioDoc } from '../doc/types';
import {
  REJECTED_CANDIDATE_LEDGER_SCHEMA,
  type Op,
  type RejectedCandidateFinding,
  type RejectedCandidateGateSummary,
  type RejectedCandidateGateVerdict,
  type RejectedCandidateReason,
  type RejectedCandidateRecord,
  type RejectedCandidateRecordBody,
} from '../doc/workflowTypes';
import { digestOf } from '../util/digest';

export {
  REJECTED_CANDIDATE_LEDGER_SCHEMA,
  type RejectedCandidateFinding,
  type RejectedCandidateGateSummary,
  type RejectedCandidateGateVerdict,
  type RejectedCandidateReason,
  type RejectedCandidateRecord,
  type RejectedCandidateRecordBody,
};

export interface CandidateFingerprintInput {
  readonly ops: readonly Op[];
  readonly units?: string;
}

export interface RecordRejectedCandidateInput {
  readonly id?: string;
  readonly candidateId: string;
  /** Canonical 64-char lowercase hex SHA-256 fingerprint (or derived from `ops` + `units`). */
  readonly fingerprint?: string;
  readonly ops?: readonly Op[];
  readonly units?: string;
  readonly baseRevision: string;
  readonly gateVerdict?: RejectedCandidateGateVerdict;
  readonly findings?: readonly RejectedCandidateFinding[];
  readonly gates?: readonly RejectedCandidateGateSummary[];
  readonly rejectionReason: RejectedCandidateReason;
  readonly rejectedBy?: string;
  readonly note?: string;
  readonly rejectedAt?: string;
  /** Optional explicit 64-char lowercase hex SHA-256 evidence digest (auto-computed via `digestOf` when omitted). */
  readonly evidenceHash?: string;
}

export interface RejectedCandidateFilter {
  readonly candidateId?: string;
  readonly fingerprint?: string;
  readonly baseRevision?: string;
  readonly rejectionReason?: RejectedCandidateReason;
  readonly gateVerdict?: RejectedCandidateGateVerdict;
  readonly limit?: number;
}

export interface PriorRejectionQuery {
  readonly candidateId?: string;
  readonly fingerprint?: string;
  readonly ops?: readonly Op[];
  readonly units?: string;
  readonly baseRevision?: string;
  readonly rejectionReason?: RejectedCandidateReason;
}

export interface RejectedCandidateVerificationResult {
  readonly valid: boolean;
  readonly expectedDigest: string;
  readonly actualDigest: string;
  readonly validEvidenceHash: boolean;
  readonly validFingerprint: boolean;
}

const SHA256_HEX_RE = /^[a-f0-9]{64}$/;
const VALID_REASONS = new Set<RejectedCandidateReason>(['gate_failed', 'user_rejected', 'superseded']);
const VALID_VERDICTS = new Set<RejectedCandidateGateVerdict>(['pass', 'fail', 'undecided', 'skipped', 'none']);
const NOTE_MAX_CHARS = 500;

function assertNonEmptyString(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`rejected candidate ledger: ${label} must be a non-empty string`);
  }
  return value.trim();
}

function normalizeFinding(raw: RejectedCandidateFinding): RejectedCandidateFinding {
  const code = assertNonEmptyString(raw.code, 'finding.code');
  const message = assertNonEmptyString(raw.message, 'finding.message');
  const entities = Array.isArray(raw.entities) && raw.entities.length > 0
    ? raw.entities.map(e => String(e))
    : undefined;
  return {
    code,
    message,
    ...(raw.gate ? { gate: String(raw.gate) } : {}),
    ...(entities ? { entities } : {}),
  };
}

function normalizeGates(
  gates: readonly RejectedCandidateGateSummary[] | undefined,
): readonly RejectedCandidateGateSummary[] | undefined {
  if (!gates || gates.length === 0) return undefined;
  return gates.map(g => ({
    gate: assertNonEmptyString(g.gate, 'gate.gate'),
    verdict: assertNonEmptyString(g.verdict, 'gate.verdict'),
    findings: (g.findings ?? []).map(normalizeFinding),
  }));
}

function cloneBody(record: RejectedCandidateRecordBody): RejectedCandidateRecordBody {
  return {
    schema: record.schema,
    id: record.id,
    candidateId: record.candidateId,
    fingerprint: record.fingerprint,
    baseRevision: record.baseRevision,
    gateVerdict: record.gateVerdict,
    findings: record.findings.map(f => ({
      code: f.code,
      message: f.message,
      ...(f.gate !== undefined ? { gate: f.gate } : {}),
      ...(f.entities !== undefined ? { entities: [...f.entities] } : {}),
    })),
    ...(record.gates !== undefined
      ? {
          gates: record.gates.map(g => ({
            gate: g.gate,
            verdict: g.verdict,
            findings: g.findings.map(f => ({
              code: f.code,
              message: f.message,
              ...(f.gate !== undefined ? { gate: f.gate } : {}),
              ...(f.entities !== undefined ? { entities: [...f.entities] } : {}),
            })),
          })),
        }
      : {}),
    rejectionReason: record.rejectionReason,
    ...(record.rejectedBy !== undefined ? { rejectedBy: record.rejectedBy } : {}),
    ...(record.note !== undefined ? { note: record.note } : {}),
    rejectedAt: record.rejectedAt,
    evidenceHash: record.evidenceHash,
  };
}

function cloneRecord(record: RejectedCandidateRecord): RejectedCandidateRecord {
  return {
    ...cloneBody(record),
    digest: record.digest,
  };
}

/**
 * Computes a deterministic 64-char lowercase hex SHA-256 candidate fingerprint from
 * proposed operations and unit system, independent of ephemeral operation IDs or timestamps.
 */
export function candidateFingerprintOf(input: CandidateFingerprintInput): string {
  if (!input || !Array.isArray(input.ops)) {
    throw new Error('rejected candidate ledger: ops must be an array to compute candidate fingerprint');
  }
  return digestOf({
    ops: input.ops,
    units: input.units ?? 'mm',
  });
}

/**
 * Computes a 64-char lowercase hex SHA-256 evidence digest matching `outcomeLedger.ts`.
 */
export function computeRejectedCandidateEvidenceHash(payload: unknown): string {
  return digestOf(payload);
}

/**
 * Builds an immutable, content-addressed `RejectedCandidateRecord` with canonical SHA-256
 * `fingerprint`, `evidenceHash`, and `digest`.
 */
export function createRejectedCandidateRecord(
  input: RecordRejectedCandidateInput,
): RejectedCandidateRecord {
  if (!input || typeof input !== 'object') {
    throw new Error('rejected candidate ledger: input must be an object');
  }
  const candidateId = assertNonEmptyString(input.candidateId, 'candidateId');
  const baseRevision = assertNonEmptyString(input.baseRevision, 'baseRevision');

  const rejectionReason = input.rejectionReason;
  if (!VALID_REASONS.has(rejectionReason)) {
    throw new Error(
      `rejected candidate ledger: rejectionReason must be gate_failed, user_rejected, or superseded (got "${String(rejectionReason)}")`,
    );
  }

  let fingerprint: string;
  if (input.fingerprint !== undefined) {
    fingerprint = assertNonEmptyString(input.fingerprint, 'fingerprint');
    if (!SHA256_HEX_RE.test(fingerprint)) {
      throw new Error('rejected candidate ledger: fingerprint must be a 64-char lowercase hex SHA-256 digest');
    }
  } else if (input.ops !== undefined) {
    fingerprint = candidateFingerprintOf({ ops: input.ops, units: input.units });
  } else {
    throw new Error('rejected candidate ledger: either fingerprint or ops must be provided');
  }

  const gates = normalizeGates(input.gates);
  const findings: readonly RejectedCandidateFinding[] = (input.findings ?? []).map(normalizeFinding);

  const inferredVerdict: RejectedCandidateGateVerdict =
    input.gateVerdict ??
    (gates?.some(g => g.verdict === 'fail')
      ? 'fail'
      : gates?.some(g => g.verdict === 'undecided')
        ? 'undecided'
        : gates?.some(g => g.verdict === 'pass')
          ? 'pass'
          : gates?.length
            ? 'skipped'
            : rejectionReason === 'gate_failed'
              ? 'fail'
              : 'none');
  if (!VALID_VERDICTS.has(inferredVerdict)) {
    throw new Error(`rejected candidate ledger: invalid gateVerdict "${String(inferredVerdict)}"`);
  }

  let evidenceHash: string;
  if (input.evidenceHash !== undefined) {
    evidenceHash = assertNonEmptyString(input.evidenceHash, 'evidenceHash');
    if (!SHA256_HEX_RE.test(evidenceHash)) {
      throw new Error('rejected candidate ledger: evidenceHash must be a 64-char lowercase hex SHA-256 digest');
    }
  } else {
    evidenceHash = computeRejectedCandidateEvidenceHash({
      candidateId,
      fingerprint,
      baseRevision,
      gateVerdict: inferredVerdict,
      findings,
      ...(gates ? { gates } : {}),
      rejectionReason,
    });
  }

  const rejectedAt = input.rejectedAt && input.rejectedAt.trim().length > 0
    ? input.rejectedAt.trim()
    : new Date().toISOString();
  const rejectedBy = input.rejectedBy?.trim() ? input.rejectedBy.trim() : undefined;
  const note = input.note?.trim()
    ? input.note.trim().slice(0, NOTE_MAX_CHARS)
    : undefined;

  const id = input.id && input.id.trim().length > 0
    ? input.id.trim()
    : `rc_${digestOf({ candidateId, fingerprint, baseRevision, rejectionReason, evidenceHash, rejectedAt }).slice(0, 16)}`;

  const body: RejectedCandidateRecordBody = cloneBody({
    schema: REJECTED_CANDIDATE_LEDGER_SCHEMA,
    id,
    candidateId,
    fingerprint,
    baseRevision,
    gateVerdict: inferredVerdict,
    findings,
    ...(gates ? { gates } : {}),
    rejectionReason,
    ...(rejectedBy !== undefined ? { rejectedBy } : {}),
    ...(note !== undefined ? { note } : {}),
    rejectedAt,
    evidenceHash,
  });

  return {
    ...body,
    digest: digestOf(body),
  };
}

/**
 * Recomputes the canonical SHA-256 digest and verifies record integrity + hash format.
 */
export function verifyRejectedCandidateRecord(
  record: RejectedCandidateRecord,
): RejectedCandidateVerificationResult {
  const validSchema = record.schema === REJECTED_CANDIDATE_LEDGER_SCHEMA;
  const expectedDigest = digestOf(cloneBody(record));
  const actualDigest = typeof record.digest === 'string' ? record.digest : '';
  const validEvidenceHash = typeof record.evidenceHash === 'string' && SHA256_HEX_RE.test(record.evidenceHash);
  const validFingerprint = typeof record.fingerprint === 'string' && SHA256_HEX_RE.test(record.fingerprint);
  return {
    valid: validSchema && expectedDigest === actualDigest && validEvidenceHash && validFingerprint,
    expectedDigest,
    actualDigest,
    validEvidenceHash,
    validFingerprint,
  };
}

/**
 * Purely appends a rejected candidate record to `doc.rejectedCandidates` without mutating
 * the input document or altering accepted geometry/revision state.
 */
export function recordRejectedCandidate(
  doc: StudioDoc,
  input: RecordRejectedCandidateInput,
): { readonly doc: StudioDoc; readonly record: RejectedCandidateRecord } {
  const record = createRejectedCandidateRecord(input);
  const nextDoc: StudioDoc = {
    ...doc,
    rejectedCandidates: [...(doc.rejectedCandidates ?? []), record],
  };
  return { doc: nextDoc, record };
}

/**
 * Queries persisted rejected candidates on a document, returning cloned immutable records.
 */
export function listRejectedCandidates(
  doc: StudioDoc,
  filter?: RejectedCandidateFilter,
): readonly RejectedCandidateRecord[] {
  const raw = doc.rejectedCandidates ?? [];
  if (raw.length === 0) return [];
  let matches = raw.filter(rec => {
    if (filter?.candidateId !== undefined && rec.candidateId !== filter.candidateId) return false;
    if (filter?.fingerprint !== undefined && rec.fingerprint !== filter.fingerprint) return false;
    if (filter?.baseRevision !== undefined && rec.baseRevision !== filter.baseRevision) return false;
    if (filter?.rejectionReason !== undefined && rec.rejectionReason !== filter.rejectionReason) return false;
    if (filter?.gateVerdict !== undefined && rec.gateVerdict !== filter.gateVerdict) return false;
    return true;
  });
  if (filter?.limit !== undefined) {
    if (!Number.isInteger(filter.limit) || filter.limit < 0) {
      throw new Error(`rejected candidate ledger: limit must be a non-negative integer (got ${String(filter.limit)})`);
    }
    matches = filter.limit === 0 ? [] : matches.slice(-filter.limit);
  }
  return matches.map(cloneRecord);
}

/**
 * Returns all prior rejected candidate records matching either a candidate fingerprint
 * (explicit or derived from `ops` + `units`) or `candidateId`.
 */
export function findAllPriorRejections(
  doc: StudioDoc,
  query: PriorRejectionQuery,
): readonly RejectedCandidateRecord[] {
  const raw = doc.rejectedCandidates ?? [];
  if (raw.length === 0) return [];
  const targetFingerprint =
    query.fingerprint ?? (query.ops !== undefined ? candidateFingerprintOf({ ops: query.ops, units: query.units }) : undefined);
  const targetId = query.candidateId?.trim() || undefined;
  if (!targetFingerprint && !targetId) return [];

  return raw
    .filter(rec => {
      if (query.baseRevision !== undefined && rec.baseRevision !== query.baseRevision) return false;
      if (query.rejectionReason !== undefined && rec.rejectionReason !== query.rejectionReason) return false;
      if (targetFingerprint && rec.fingerprint === targetFingerprint) return true;
      if (targetId && rec.candidateId === targetId) return true;
      return false;
    })
    .map(cloneRecord);
}

/**
 * Finds the most recent prior rejection matching a re-proposed candidate (by canonical
 * `fingerprint` / `ops` or `candidateId`), or `null` when none exists.
 */
export function findPriorRejection(
  doc: StudioDoc,
  query: PriorRejectionQuery,
): RejectedCandidateRecord | null {
  const all = findAllPriorRejections(doc, query);
  return all.length > 0 ? all[all.length - 1] : null;
}
