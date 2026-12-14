import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatKernelInvariantsSummary, runKernelInvariantsSuite } from './kernel-invariants-suite.mjs';

describe('check-kernel-invariants suite contract', () => {
  it('runs all 4 pillars with bounded latency & zero failures', () => {
    const report = runKernelInvariantsSuite({ dragIterations: 150 });
    const summary = formatKernelInvariantsSummary(report);
    assert.equal(report.ok, true, summary);
    assert.equal(report.pillars.length, 4);
    assert.ok(report.total >= 70, `expected >= 70 invariant cases, got ${report.total}`);
    assert.equal(report.passed, report.total);
    assert.match(summary, /Kernel Invariants & Torture Suite: PASS/);
  });
});
