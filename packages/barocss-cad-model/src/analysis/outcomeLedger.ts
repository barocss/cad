/**
 * #4452 — Outcome ledger record schema, recording path, and digest verification.
 * Links baseline revision + metrics, intervention actor (agent/model/human),
 * resulting revision + metrics, computed deltas, and evidence hash.
 */
import { digestOf } from '../util/digest';

export const OUTCOME_LEDGER_SCHEMA = 'barocss.outcome-ledger/v1' as const;

export type OutcomeActorKind = 'agent' | 'model' | 'human';

export interface OutcomeActor {
  readonly kind: OutcomeActorKind;
  readonly id: string;
  readonly name?: string;
  readonly model?: string;
}

export type OutcomeMetrics = Readonly<Record<string, number | null>>;

export interface OutcomeSnapshot {
  readonly revision: string;
  readonly metrics: OutcomeMetrics;
  readonly capturedAt?: string;
}

export interface OutcomeMetricDelta {
  readonly baseline: number | null;
  readonly result: number | null;
  readonly absolute: number | null;
  readonly relative: number | null;
}

export interface OutcomeLedgerRecordBody {
  readonly schema: typeof OUTCOME_LEDGER_SCHEMA;
  readonly id: string;
  readonly recordedAt: string;
  readonly actor: OutcomeActor;
  readonly operation: string;
  readonly baseline: OutcomeSnapshot;
  readonly result: OutcomeSnapshot;
  readonly deltas: Readonly<Record<string, OutcomeMetricDelta>>;
  readonly evidenceHash: string;
}

export interface OutcomeLedgerRecord extends OutcomeLedgerRecordBody {
  readonly digest: string;
}

export interface RecordOutcomeInput {
  readonly id?: string;
  readonly recordedAt?: string;
  readonly actor: OutcomeActor;
  readonly operation: string;
  readonly baseline: OutcomeSnapshot;
  readonly result: OutcomeSnapshot;
  readonly evidenceHash: string;
}

export interface OutcomeVerificationResult {
  readonly valid: boolean;
  readonly expectedDigest: string;
  readonly actualDigest: string;
}

const SHA256_HEX_RE = /^[a-f0-9]{64}$/;

/** Compute per-metric baseline-to-result deltas across the union of metric keys. */
export function computeOutcomeDeltas(
  baseline: OutcomeMetrics,
  result: OutcomeMetrics,
): Readonly<Record<string, OutcomeMetricDelta>> {
  const keys = new Set<string>([...Object.keys(baseline), ...Object.keys(result)]);
  const out: Record<string, OutcomeMetricDelta> = {};
  for (const key of [...keys].sort()) {
    const bRaw = baseline[key];
    const rRaw = result[key];
    const b = typeof bRaw === 'number' && Number.isFinite(bRaw) ? bRaw : null;
    const r = typeof rRaw === 'number' && Number.isFinite(rRaw) ? rRaw : null;
    if (b === null || r === null) {
      out[key] = { baseline: b, result: r, absolute: null, relative: null };
    } else {
      const absolute = r - b;
      const relative = Math.abs(b) > 1e-12 ? absolute / Math.abs(b) : null;
      out[key] = { baseline: b, result: r, absolute, relative };
    }
  }
  return out;
}

function assertNonEmptyString(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`outcome ledger: ${label} must be a non-empty string`);
  }
  return value.trim();
}

function cloneBody(record: OutcomeLedgerRecordBody): OutcomeLedgerRecordBody {
  return {
    schema: OUTCOME_LEDGER_SCHEMA,
    id: record.id,
    recordedAt: record.recordedAt,
    actor: {
      kind: record.actor.kind,
      id: record.actor.id,
      ...(record.actor.name !== undefined ? { name: record.actor.name } : {}),
      ...(record.actor.model !== undefined ? { model: record.actor.model } : {}),
    },
    operation: record.operation,
    baseline: {
      revision: record.baseline.revision,
      metrics: { ...record.baseline.metrics },
      ...(record.baseline.capturedAt !== undefined ? { capturedAt: record.baseline.capturedAt } : {}),
    },
    result: {
      revision: record.result.revision,
      metrics: { ...record.result.metrics },
      ...(record.result.capturedAt !== undefined ? { capturedAt: record.result.capturedAt } : {}),
    },
    deltas: { ...record.deltas },
    evidenceHash: record.evidenceHash,
  };
}

/** Build an immutable, content-addressed outcome ledger record from one optimization/edit run. */
export function recordOutcomeLedgerEntry(input: RecordOutcomeInput): OutcomeLedgerRecord {
  if (!input || typeof input !== 'object') {
    throw new Error('outcome ledger: input must be an object');
  }
  const actorKind = input.actor?.kind;
  if (actorKind !== 'agent' && actorKind !== 'model' && actorKind !== 'human') {
    throw new Error('outcome ledger: actor.kind must be agent, model, or human');
  }
  const actorId = assertNonEmptyString(input.actor.id, 'actor.id');
  const operation = assertNonEmptyString(input.operation, 'operation');
  const baselineRev = assertNonEmptyString(input.baseline?.revision, 'baseline.revision');
  const resultRev = assertNonEmptyString(input.result?.revision, 'result.revision');
  const evidenceHash = assertNonEmptyString(input.evidenceHash, 'evidenceHash');
  if (!SHA256_HEX_RE.test(evidenceHash)) {
    throw new Error('outcome ledger: evidenceHash must be a 64-char lowercase hex SHA-256 digest');
  }

  const deltas = computeOutcomeDeltas(input.baseline.metrics, input.result.metrics);
  const recordedAt = input.recordedAt ?? new Date().toISOString();
  const baseId =
    input.id && input.id.trim().length > 0
      ? input.id.trim()
      : `ol_${digestOf({ actorId, operation, baselineRev, resultRev, evidenceHash, recordedAt }).slice(0, 16)}`;

  const body: OutcomeLedgerRecordBody = cloneBody({
    schema: OUTCOME_LEDGER_SCHEMA,
    id: baseId,
    recordedAt,
    actor: {
      kind: actorKind,
      id: actorId,
      ...(input.actor.name ? { name: input.actor.name } : {}),
      ...(input.actor.model ? { model: input.actor.model } : {}),
    },
    operation,
    baseline: {
      revision: baselineRev,
      metrics: input.baseline.metrics,
      ...(input.baseline.capturedAt ? { capturedAt: input.baseline.capturedAt } : {}),
    },
    result: {
      revision: resultRev,
      metrics: input.result.metrics,
      ...(input.result.capturedAt ? { capturedAt: input.result.capturedAt } : {}),
    },
    deltas,
    evidenceHash,
  });

  return {
    ...body,
    digest: digestOf(body),
  };
}

/** Recompute the canonical SHA-256 digest and verify record integrity. */
export function verifyOutcomeLedgerRecord(record: OutcomeLedgerRecord): OutcomeVerificationResult {
  const expectedDigest = digestOf(cloneBody(record));
  const actualDigest = typeof record.digest === 'string' ? record.digest : '';
  return {
    valid: expectedDigest === actualDigest,
    expectedDigest,
    actualDigest,
  };
}

/** Immutably append a newly recorded outcome ledger entry to an existing ledger array. */
export function appendOutcomeLedger(
  ledger: readonly OutcomeLedgerRecord[],
  input: RecordOutcomeInput,
): readonly OutcomeLedgerRecord[] {
  return [...ledger, recordOutcomeLedgerEntry(input)];
}
