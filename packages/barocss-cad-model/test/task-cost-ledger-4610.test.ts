import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  TASK_COST_RECORD_SCHEMA,
  createTaskCostRecord,
  recommendRouting,
  summarizeTaskCostLedger,
  validateTaskCostRecord,
} from '../src/analysis/taskCostLedger.ts';

describe('model routing and task cost ledger (#4610)', () => {
  it('maps routine, default, and unverifiable tasks to expected tiers and efforts', () => {
    assert.equal(recommendRouting('status-check').tier, 'economy');
    assert.equal(recommendRouting('status-check').effort, 'low');
    assert.equal(recommendRouting('bugfix').tier, 'standard');
    assert.equal(recommendRouting('bugfix').effort, 'medium');
    assert.equal(recommendRouting('cross-package-debug').tier, 'capable');
    assert.equal(recommendRouting('cross-package-debug').effort, 'high');
    assert.equal(recommendRouting('novel-math').tier, 'frontier');
    assert.equal(recommendRouting('novel-math').effort, 'max');
  });

  it('creates and validates task cost records with policy defaults', () => {
    const rec = createTaskCostRecord({
      runId: 'run-1',
      taskId: '#4610',
      taskType: 'feature',
      model: 'model-standard-v1',
      inputTokens: 12000,
      outputTokens: 3000,
      durationMs: 42000,
      costUsd: 0.18,
      verdict: 'pass',
      closedIssues: [4610, 4610],
      qaDelta: { passDelta: 2, failDelta: 0 },
      timestamp: '2026-12-17T07:00:00Z',
    });

    assert.equal(rec.schema, TASK_COST_RECORD_SCHEMA);
    assert.equal(rec.tier, 'standard');
    assert.equal(rec.effort, 'medium');
    assert.equal(rec.tokens.total, 15000);
    assert.deepEqual(rec.closedIssues, [4610]);
    assert.deepEqual(validateTaskCostRecord(rec), []);
  });

  it('aggregates periodic cost-per-outcome metrics across tiers and efforts', () => {
    const r1 = createTaskCostRecord({
      runId: 'run-1',
      taskId: 'sched-check',
      taskType: 'status-check',
      model: 'model-economy-v1',
      inputTokens: 2000,
      outputTokens: 500,
      durationMs: 5000,
      costUsd: 0.01,
      verdict: 'pass',
      timestamp: '2026-12-17T06:00:00Z',
    });
    const r2 = createTaskCostRecord({
      runId: 'run-2',
      taskId: '#4451',
      taskType: 'feature',
      model: 'model-standard-v1',
      inputTokens: 20000,
      outputTokens: 5000,
      durationMs: 60000,
      costUsd: 0.39,
      verdict: 'pass',
      closedIssues: [4451],
      qaDelta: { passDelta: 4, failDelta: -1, regressionCount: 0 },
      timestamp: '2026-12-17T07:00:00Z',
    });

    const summary = summarizeTaskCostLedger([r1, r2]);
    assert.equal(summary.totalRuns, 2);
    assert.equal(summary.totalTokens, 27500);
    assert.equal(summary.totalDurationMs, 65000);
    assert.ok(Math.abs(summary.totalCostUsd - 0.4) < 1e-9);
    assert.equal(summary.closedIssuesCount, 1);
    assert.ok(Math.abs((summary.costPerClosedIssueUsd ?? 0) - 0.4) < 1e-9);
    assert.equal(summary.tokensPerClosedIssue, 27500);
    assert.equal(summary.byTier.economy.runs, 1);
    assert.equal(summary.byTier.standard.runs, 1);
    assert.equal(summary.byEffort.low.runs, 1);
    assert.equal(summary.byEffort.medium.runs, 1);
    assert.equal(summary.qaDelta.passDelta, 4);
    assert.equal(summary.qaDelta.failDelta, -1);
  });

  it('rejects malformed records', () => {
    const issues = validateTaskCostRecord({ schema: 'wrong', version: 2 });
    assert.ok(issues.length >= 4);
    assert.throws(() => createTaskCostRecord({
      runId: 'bad',
      taskId: '#4610',
      taskType: 'feature',
      model: 'm',
      inputTokens: -1,
      outputTokens: 0,
      durationMs: 100,
      verdict: 'fail',
    }));
  });
});
