import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { evaluatePhotoToPartCorpus } from '../src/photoToPartEval.ts';

describe('evaluatePhotoToPartCorpus (#4824)', () => {
  it('computes completion rates, tier averages, and sorted blocker counts', () => {
    const report = evaluatePhotoToPartCorpus([
      {
        caseId: 'plate-01',
        difficulty: 'simple',
        featureCount: 3,
        compareError: 0.02,
        maxAllowedError: 0.05,
        historyPropagated: true,
      },
      {
        caseId: 'bracket-01',
        difficulty: 'bracket',
        featureCount: 7,
        compareError: 0.04,
        maxAllowedError: 0.05,
        historyPropagated: true,
      },
      {
        caseId: 'housing-01',
        difficulty: 'housing',
        featureCount: 12,
        compareError: 0.14,
        maxAllowedError: 0.05,
        historyPropagated: false,
        blocker: 'curved_surface_sketch',
      },
    ]);

    assert.equal(report.total, 3);
    assert.equal(report.completed, 2);
    assert.ok(Math.abs(report.completionRate - 2 / 3) < 1e-9);
    assert.equal(report.byDifficulty.simple.completionRate, 1);
    assert.equal(report.byDifficulty.bracket.completionRate, 1);
    assert.equal(report.byDifficulty.housing.completionRate, 0);
    assert.deepEqual(report.blockerCounts, [{ blocker: 'curved_surface_sketch', count: 1 }]);
  });

  it('validates invalid errors and non-array inputs with RangeError', () => {
    assert.throws(
      () => evaluatePhotoToPartCorpus('invalid' as unknown as []),
      /must be an array/,
    );
    assert.throws(
      () =>
        evaluatePhotoToPartCorpus([
          {
            caseId: 'bad-01',
            difficulty: 'simple',
            featureCount: 2,
            compareError: Number.NaN,
            maxAllowedError: 0.05,
            historyPropagated: true,
          },
        ]),
      /compareError must be a finite non-negative number/,
    );
  });
});
