import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { evaluateReferenceSurvivalCorpus } from '../src/referenceSurvivalCorpus.ts';

describe('evaluateReferenceSurvivalCorpus (#4825)', () => {
  it('classifies survived, rematched, and broken references and aggregates failure buckets', () => {
    const report = evaluateReferenceSurvivalCorpus([
      {
        caseId: 'mate-extrude-height',
        editOp: 'dimension_change',
        kind: 'mate',
        beforeSig: 'sig_f1',
        afterSig: 'sig_f1',
      },
      {
        caseId: 'dim-fillet-radius',
        editOp: 'dimension_change',
        kind: 'dimension',
        beforeSig: 'sig_e2',
        afterSig: 'sig_e2_v2',
        rematchedViaFallback: true,
        bypassedSigRefresh: true,
      },
      {
        caseId: 'mate-delete-both-a',
        editOp: 'feature_delete',
        kind: 'mate',
        beforeSig: 'sig_f3',
        afterSig: null,
        failureReason: 'both_refs_broken',
      },
      {
        caseId: 'mate-delete-both-b',
        editOp: 'feature_delete',
        kind: 'drawing',
        beforeSig: 'sig_f4',
        afterSig: null,
        bypassedSigRefresh: true,
        failureReason: 'both_refs_broken',
      },
    ]);

    assert.equal(report.total, 4);
    assert.equal(report.survived, 1);
    assert.equal(report.rematched, 1);
    assert.equal(report.broken, 2);
    assert.equal(report.survivalRate, 0.5);
    assert.equal(report.strictSurvivalRate, 0.25);
    assert.equal(report.sigBypassCount, 2);
    assert.equal(report.byKind.mate.total, 2);
    assert.equal(report.byKind.mate.survived, 1);
    assert.equal(report.byKind.mate.broken, 1);
    assert.deepEqual(report.failureBuckets, [
      {
        failureReason: 'both_refs_broken',
        count: 2,
        caseIds: ['mate-delete-both-a', 'mate-delete-both-b'],
        sigBypassCount: 1,
      },
    ]);
  });

  it('returns unit survival rates for empty corpus and validates malformed entries', () => {
    const empty = evaluateReferenceSurvivalCorpus([]);
    assert.equal(empty.total, 0);
    assert.equal(empty.survivalRate, 1);
    assert.equal(empty.strictSurvivalRate, 1);

    assert.throws(
      () => evaluateReferenceSurvivalCorpus('bad' as unknown as []),
      /must be an array/,
    );
  });
});
