import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  DEFAULT_FILLET_CORPUS,
  FILLET_CORPUS_SCHEMA,
  evaluateFilletCorpus,
  evaluateFilletCorpusRatchet,
  promoteRescueCaseToCorpus,
} from '../dist/fillet-corpus.js';

describe('fillet corpus scoreboard and CI ratchet (#4602)', () => {
  it('computes overall success rate, refusal distribution, and axis breakdowns', async () => {
    const scoreboard = await evaluateFilletCorpus(DEFAULT_FILLET_CORPUS, (c) => {
      if (c.axes.radiusToWidthRatio === 'limit') {
        return { ok: false, refusalCode: 'RADIUS_TOO_LARGE' };
      }
      return { ok: true, valid: true, maxTangentError: 1e-4 };
    });

    assert.equal(scoreboard.schema, FILLET_CORPUS_SCHEMA);
    assert.equal(scoreboard.total, DEFAULT_FILLET_CORPUS.length);
    assert.equal(scoreboard.passed, DEFAULT_FILLET_CORPUS.length - 1);
    assert.equal(scoreboard.failed, 1);
    assert.equal(scoreboard.refusalCounts.RADIUS_TOO_LARGE, 1);
    assert.equal(scoreboard.byAxis.radiusToWidthRatio.limit.failed, 1);
    assert.equal(scoreboard.byAxis.convexity.concave.successRate, 1);
    assert.equal(scoreboard.byAxis.adjacentFaceKind.plane.total > 0, true);
  });

  it('catches an intentional case regression and refusal spike in the CI ratchet', async () => {
    const runnerOk = (c) => {
      if (c.axes.radiusToWidthRatio === 'limit') {
        return { ok: false, refusalCode: 'RADIUS_TOO_LARGE' };
      }
      return { ok: true, valid: true, maxTangentError: 1e-4 };
    };
    const baseline = await evaluateFilletCorpus(DEFAULT_FILLET_CORPUS, runnerOk);

    const regressed = await evaluateFilletCorpus(DEFAULT_FILLET_CORPUS, (c) => {
      if (c.id === 'box-convex-single-plane') {
        return { ok: false, refusalCode: 'GEOMETRY' };
      }
      return runnerOk(c);
    });

    const checkPass = evaluateFilletCorpusRatchet(baseline, baseline);
    assert.equal(checkPass.ok, true);
    assert.deepEqual(checkPass.regressions, []);

    const checkFail = evaluateFilletCorpusRatchet(baseline, regressed);
    assert.equal(checkFail.ok, false);
    assert.deepEqual(checkFail.regressedCases, ['box-convex-single-plane']);
    assert.ok(checkFail.regressions.some(r => r.includes('successRate dropped')));
    assert.ok(checkFail.regressions.some(r => r.includes('GEOMETRY')));
  });

  it('promotes rescue case bundles without duplicating existing ids', () => {
    const promoted = promoteRescueCaseToCorpus(DEFAULT_FILLET_CORPUS, {
      id: 'rescue-rib-pocket-v3',
      label: 'Promoted rescue bundle for concave rib pocket',
      sourceRef: 'rescue-bundle-001',
      axes: {
        convexity: 'concave',
        cornerValence: 3,
        adjacentFaceKinds: ['plane', 'cylinder'],
        radiusToWidthRatio: 'medium',
        chainLength: 3,
        tangentAdjacent: true,
      },
    });
    assert.equal(promoted.length, DEFAULT_FILLET_CORPUS.length + 1);

    const deduped = promoteRescueCaseToCorpus(promoted, promoted[promoted.length - 1]);
    assert.equal(deduped.length, promoted.length);
  });
});
