import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeSweepEvidenceHash,
  createDesignSweepLedgerEntry,
} from '../src/designSweepLedger.ts';

describe('design-sweep outcome ledger (#4787)', () => {
  it('builds a deterministic entry with stable evidence hash regardless of metric order', () => {
    const a = createDesignSweepLedgerEntry({
      runId: 'sweep-001',
      toolName: 'optimize_pareto_sweep',
      baseRevision: 10,
      resultRevision: 11,
      beforeMetrics: [
        { name: 'mass', value: 1.4, unit: 'kg' },
        { name: 'maxStress', value: 180, unit: 'MPa' },
      ],
      afterMetrics: [
        { name: 'maxStress', value: 195, unit: 'MPa' },
        { name: 'mass', value: 1.1, unit: 'kg' },
      ],
      candidateCount: 24,
      paretoCount: 5,
      selectedCandidateId: 'cand-12',
    });

    const b = computeSweepEvidenceHash({
      runId: 'sweep-001',
      toolName: 'optimize_pareto_sweep',
      baseRevision: 10,
      resultRevision: 11,
      beforeMetrics: [
        { name: 'maxStress', value: 180, unit: 'MPa' },
        { name: 'mass', value: 1.4, unit: 'kg' },
      ],
      afterMetrics: [
        { name: 'mass', value: 1.1, unit: 'kg' },
        { name: 'maxStress', value: 195, unit: 'MPa' },
      ],
      candidateCount: 24,
      paretoCount: 5,
      selectedCandidateId: 'cand-12',
    });

    assert.equal(a.evidenceHash, b);
    assert.match(a.evidenceHash, /^fnv1a-[0-9a-f]{8}$/);
    assert.deepEqual(a.improvedMetrics, ['mass']);
    assert.deepEqual(a.regressedMetrics, ['maxStress']);
  });

  it('rejects paretoCount > candidateCount and non-finite metrics', () => {
    assert.throws(
      () =>
        createDesignSweepLedgerEntry({
          runId: 'sweep-bad',
          toolName: 'optimize_goal_seek',
          baseRevision: 1,
          resultRevision: 2,
          beforeMetrics: [],
          afterMetrics: [],
          candidateCount: 3,
          paretoCount: 4,
        }),
      /paretoCount cannot exceed candidateCount/,
    );

    assert.throws(
      () =>
        createDesignSweepLedgerEntry({
          runId: 'sweep-nan',
          toolName: 'optimize_multivariate',
          baseRevision: 1,
          resultRevision: 2,
          beforeMetrics: [{ name: 'mass', value: Number.NaN, unit: 'kg' }],
          afterMetrics: [],
          candidateCount: 1,
          paretoCount: 1,
        }),
      /must be finite/,
    );
  });
});
