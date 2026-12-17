import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  DEFAULT_BENCHMARK_BUDGETS,
  computePercentile,
  evaluateBenchmarks,
  formatBenchmarkSummary,
  summarizeSamples,
} from './bench-kernel.mjs';

test('computePercentile interpolates sorted values accurately', () => {
  assert.equal(computePercentile([10], 50), 10);
  assert.equal(computePercentile([1, 2, 3, 4, 5], 0), 1);
  assert.equal(computePercentile([1, 2, 3, 4, 5], 50), 3);
  assert.equal(computePercentile([1, 2, 3, 4, 5], 100), 5);
  assert.equal(computePercentile([10, 20], 25), 12.5);
  assert.throws(() => computePercentile([], 50));
});

test('summarizeSamples reports min, p50, p95, max, and mean', () => {
  const summary = summarizeSamples([5, 1, 3, 4, 2]);
  assert.equal(summary.count, 5);
  assert.equal(summary.minMs, 1);
  assert.equal(summary.p50Ms, 3);
  assert.equal(summary.p95Ms, 4.8);
  assert.equal(summary.maxMs, 5);
  assert.equal(summary.meanMs, 3);
});

test('evaluateBenchmarks enforces timing, heap, and CoW memory reduction ceilings', () => {
  const passing = evaluateBenchmarks([
    {
      id: 'cow_rollmark_undo_redo',
      label: 'CoW Rollmark Undo/Redo',
      heapDeltaMB: 1.2,
      stats: { count: 5, minMs: 0.05, p50Ms: 0.12, p95Ms: 0.4, maxMs: 0.5, meanMs: 0.18 },
      metrics: { memoryReductionPercent: 85.5 },
    },
    {
      id: 'planar_arrangement_2d_boolean',
      label: '2D Planar Arrangement',
      heapDeltaMB: 4.5,
      stats: { count: 5, minMs: 2.1, p50Ms: 3.4, p95Ms: 8.2, maxMs: 9.0, meanMs: 4.1 },
    },
  ]);
  assert.equal(passing.ok, true);
  assert.equal(passing.passed, 2);
  assert.equal(passing.failed, 0);

  const failing = evaluateBenchmarks([
    {
      id: 'cow_rollmark_undo_redo',
      label: 'CoW Rollmark Undo/Redo',
      heapDeltaMB: 1.0,
      stats: { count: 5, minMs: 0.6, p50Ms: 0.9, p95Ms: 6.2, maxMs: 7.0, meanMs: 1.8 },
      metrics: { memoryReductionPercent: 40 },
    },
  ]);
  assert.equal(failing.ok, false);
  assert.equal(failing.failed, 1);
  assert.equal(failing.benchmarks[0].failures.length, 3);

  const formatted = formatBenchmarkSummary(failing);
  assert.match(formatted, /FAIL/);
  assert.match(formatted, /cow_rollmark_undo_redo/);
  assert.match(formatted, /memSaved=40%/);
});

test('package.json exposes bench:kernel script matching default budget keys', () => {
  const pkgPath = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'package.json');
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
  assert.equal(pkg.scripts['bench:kernel'], 'node scripts/bench-kernel.mjs');
  assert.ok(DEFAULT_BENCHMARK_BUDGETS.cow_rollmark_undo_redo.maxP50Ms === 0.5);
  assert.ok(DEFAULT_BENCHMARK_BUDGETS.cow_rollmark_undo_redo.minMemoryReductionPercent === 50);
  assert.ok(DEFAULT_BENCHMARK_BUDGETS.planar_arrangement_2d_boolean.maxP95Ms === 16);
});
