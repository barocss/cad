import assert from 'node:assert/strict';
import test from 'node:test';
import {
  OUTCOME_LEDGER_SCHEMA,
  appendOutcomeLedger,
  computeOutcomeDeltas,
  recordOutcomeLedgerEntry,
  verifyOutcomeLedgerRecord,
} from '../src/analysis/outcomeLedger.ts';

const SAMPLE_EVIDENCE_HASH = 'a'.repeat(64);

test('#4452 recordOutcomeLedgerEntry records actor, snapshots, deltas, evidence hash, and verifies digest', () => {
  const record = recordOutcomeLedgerEntry({
    id: 'ol_run_001',
    recordedAt: '2026-12-17T06:00:00.000Z',
    actor: { kind: 'agent', id: 'cad-optimizer', model: 'gemini-3' },
    operation: 'optimize_multivariate',
    baseline: { revision: 'rev_001', metrics: { mass_g: 100, safety_factor: 2.1 } },
    result: { revision: 'rev_002', metrics: { mass_g: 80, safety_factor: 2.0 } },
    evidenceHash: SAMPLE_EVIDENCE_HASH,
  });

  assert.equal(record.schema, OUTCOME_LEDGER_SCHEMA);
  assert.equal(record.actor.kind, 'agent');
  assert.equal(record.deltas.mass_g.absolute, -20);
  assert.equal(record.deltas.mass_g.relative, -0.2);
  assert.equal(record.evidenceHash, SAMPLE_EVIDENCE_HASH);
  assert.equal(record.digest.length, 64);

  const check = verifyOutcomeLedgerRecord(record);
  assert.equal(check.valid, true);
  assert.equal(check.actualDigest, check.expectedDigest);

  // Tampering with a metric must invalidate digest verification.
  const tampered = {
    ...record,
    result: { ...record.result, metrics: { ...record.result.metrics, mass_g: 50 } },
  };
  assert.equal(verifyOutcomeLedgerRecord(tampered).valid, false);
});

test('#4452 appendOutcomeLedger is immutable and rejects invalid evidenceHash', () => {
  const deltas = computeOutcomeDeltas({ mass_g: 0, cost: null }, { mass_g: 10, cost: 5 });
  assert.equal(deltas.mass_g.absolute, 10);
  assert.equal(deltas.mass_g.relative, null);
  assert.equal(deltas.cost.absolute, null);

  const ledger0: ReturnType<typeof recordOutcomeLedgerEntry>[] = [];
  const ledger1 = appendOutcomeLedger(ledger0, {
    actor: { kind: 'human', id: 'engineer-1', name: 'Alex' },
    operation: 'feature_edit',
    baseline: { revision: 'rev_10', metrics: { mass_g: 50 } },
    result: { revision: 'rev_11', metrics: { mass_g: 45 } },
    evidenceHash: 'b'.repeat(64),
  });
  assert.equal(ledger0.length, 0);
  assert.equal(ledger1.length, 1);
  assert.equal(verifyOutcomeLedgerRecord(ledger1[0]).valid, true);

  assert.throws(
    () =>
      recordOutcomeLedgerEntry({
        actor: { kind: 'model', id: 'm1' },
        operation: 'optimize_goal_seek',
        baseline: { revision: 'rev_1', metrics: {} },
        result: { revision: 'rev_2', metrics: {} },
        evidenceHash: 'not-a-sha256',
      }),
    /evidenceHash/,
  );
});
