#!/usr/bin/env node
/**
 * Deterministic Kernel & SDK Performance Benchmark Gate (`pnpm bench:kernel`, #3542).
 *
 * Benchmarks hot kernel paths with warm-up passes, p50/p95 latency summaries,
 * heap delta tracking, and non-regressing timing/memory ceilings:
 *   1. Tolerant SSI Boolean (`booleanTolerant`)
 *   2. Watertight Co-Tessellation (`coTessellateBrepWatertight`) on a multi-face solid
 *   3. CoW Structural-Sharing B-Rep 100-step Rollmark Undo/Redo (`cow-brep-rollmark`)
 *      — asserts < 0.5 ms median rollback and >= 50% memory reduction vs. full clone
 *   4. Vector Network 2D Planar Arrangement + 2D Booleans (`planar-arrangement`)
 *      — asserts < 16 ms p95 (60 fps budget)
 *   5. Heal & Simplify Analytic Faces (`healBrep` / `simplifyAnalyticFaces`)
 *
 * Usage:
 *   node scripts/bench-kernel.mjs                  # run benchmark gate, exit non-zero on regression
 *   node scripts/bench-kernel.mjs --json           # emit structured JSON report
 *   node scripts/bench-kernel.mjs --iterations 15  # override sample count per workload
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';

const THIS_FILE = fileURLToPath(import.meta.url);
const HERE = dirname(THIS_FILE);
const REPO = resolve(HERE, '..');

export const DEFAULT_BENCHMARK_BUDGETS = Object.freeze({
  tolerant_ssi_boolean: Object.freeze({
    maxP95Ms: 250,
    maxHeapDeltaMB: 128,
  }),
  watertight_cotessellation: Object.freeze({
    maxP95Ms: 200,
    maxHeapDeltaMB: 128,
  }),
  cow_rollmark_undo_redo: Object.freeze({
    maxP50Ms: 0.5,
    maxP95Ms: 5,
    minMemoryReductionPercent: 50,
  }),
  planar_arrangement_2d_boolean: Object.freeze({
    maxP95Ms: 16,
    maxHeapDeltaMB: 64,
  }),
  heal_and_simplify_analytic: Object.freeze({
    maxP95Ms: 150,
    maxHeapDeltaMB: 128,
  }),
});

/**
 * Computes a linear-interpolated percentile (0..100) over a pre-sorted numeric array.
 */
export function computePercentile(sortedValues, percentile) {
  if (!Array.isArray(sortedValues) || sortedValues.length === 0) {
    throw new Error('computePercentile requires a non-empty array of numbers');
  }
  const p = Math.min(100, Math.max(0, Number(percentile)));
  if (sortedValues.length === 1) {
    return sortedValues[0];
  }
  const index = (p / 100) * (sortedValues.length - 1);
  const lower = Math.floor(index);
  const upper = Math.ceil(index);
  if (lower === upper) {
    return sortedValues[lower];
  }
  const weight = index - lower;
  return sortedValues[lower] * (1 - weight) + sortedValues[upper] * weight;
}

/**
 * Summarizes raw timing samples in milliseconds.
 */
export function summarizeSamples(samples) {
  if (!Array.isArray(samples) || samples.length === 0) {
    throw new Error('summarizeSamples requires at least one sample');
  }
  const sorted = [...samples].sort((a, b) => a - b);
  const total = sorted.reduce((acc, value) => acc + value, 0);
  const round3 = (n) => Math.round(n * 1000) / 1000;
  return {
    count: sorted.length,
    minMs: round3(sorted[0]),
    p50Ms: round3(computePercentile(sorted, 50)),
    p95Ms: round3(computePercentile(sorted, 95)),
    maxMs: round3(sorted[sorted.length - 1]),
    meanMs: round3(total / sorted.length),
  };
}

/**
 * Evaluates benchmark measurements against non-regressing timing and memory ceilings.
 */
export function evaluateBenchmarks(results, budgets = DEFAULT_BENCHMARK_BUDGETS) {
  const evaluated = results.map((entry) => {
    const budget = budgets[entry.id] ?? {};
    const failures = [];

    if (budget.maxP50Ms !== undefined && entry.stats.p50Ms > budget.maxP50Ms) {
      failures.push(`p50 ${entry.stats.p50Ms} ms exceeds budget ${budget.maxP50Ms} ms`);
    }
    if (budget.maxP95Ms !== undefined && entry.stats.p95Ms > budget.maxP95Ms) {
      failures.push(`p95 ${entry.stats.p95Ms} ms exceeds budget ${budget.maxP95Ms} ms`);
    }
    if (
      budget.maxHeapDeltaMB !== undefined &&
      entry.heapDeltaMB !== undefined &&
      entry.heapDeltaMB > budget.maxHeapDeltaMB
    ) {
      failures.push(`heap delta ${entry.heapDeltaMB} MB exceeds budget ${budget.maxHeapDeltaMB} MB`);
    }
    if (
      budget.minMemoryReductionPercent !== undefined &&
      entry.metrics?.memoryReductionPercent !== undefined &&
      entry.metrics.memoryReductionPercent < budget.minMemoryReductionPercent
    ) {
      failures.push(
        `memory reduction ${entry.metrics.memoryReductionPercent}% below minimum ${budget.minMemoryReductionPercent}%`,
      );
    }

    return {
      ...entry,
      budget,
      ok: failures.length === 0,
      failures,
    };
  });

  const failedCount = evaluated.filter((item) => !item.ok).length;
  return {
    ok: failedCount === 0,
    total: evaluated.length,
    passed: evaluated.length - failedCount,
    failed: failedCount,
    benchmarks: evaluated,
  };
}

/**
 * Formats a benchmark report as a compact, deterministic console summary.
 */
export function formatBenchmarkSummary(report) {
  const lines = [
    `Kernel Benchmark Gate: ${report.passed}/${report.total} passed (${report.ok ? 'PASS' : 'FAIL'})`,
  ];
  for (const b of report.benchmarks) {
    const status = b.ok ? 'PASS' : 'FAIL';
    const extra = b.metrics?.memoryReductionPercent !== undefined
      ? ` | memSaved=${b.metrics.memoryReductionPercent}%`
      : '';
    const heap = b.heapDeltaMB !== undefined ? ` | heapDelta=${b.heapDeltaMB} MB` : '';
    lines.push(
      `  [${status}] ${b.id}: p50=${b.stats.p50Ms}ms p95=${b.stats.p95Ms}ms mean=${b.stats.meanMs}ms${heap}${extra}`,
    );
    for (const failure of b.failures) {
      lines.push(`         - ${failure}`);
    }
  }
  return lines.join('\n');
}

function measureWorkload(id, label, warmup, iterations, fn, metricsFn) {
  for (let i = 0; i < warmup; i++) {
    fn(i);
  }
  if (typeof globalThis.gc === 'function') {
    globalThis.gc();
  }
  const heapBefore = process.memoryUsage().heapUsed;
  const samples = [];
  let lastResult;
  for (let i = 0; i < iterations; i++) {
    const t0 = performance.now();
    lastResult = fn(i);
    samples.push(performance.now() - t0);
  }
  const heapAfter = process.memoryUsage().heapUsed;
  const heapDeltaMB = Math.round(((heapAfter - heapBefore) / (1024 * 1024)) * 100) / 100;
  const metrics = metricsFn ? metricsFn(lastResult) : undefined;
  return {
    id,
    label,
    heapDeltaMB: Math.max(0, heapDeltaMB),
    stats: summarizeSamples(samples),
    ...(metrics ? { metrics } : {}),
  };
}

function createWorkspaceResolverPlugin() {
  const pkgPath = join(REPO, 'packages/barocss-cad/package.json');
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
  const entry = pkg.exports?.['.']?.default ?? pkg.main ?? './src/index.ts';
  const entryAbs = resolve(REPO, 'packages/barocss-cad', entry.replace(/^\.\/dist\//, './src/').replace(/\.js$/, '.ts'));
  return {
    name: 'workspace-resolver',
    setup(build) {
      build.onResolve({ filter: /^@barocss\/cad$/ }, () => ({
        path: existsSync(entryAbs) ? entryAbs : resolve(REPO, 'packages/barocss-cad/src/index.ts'),
      }));
    },
  };
}

async function loadKernelModules() {
  const require = createRequire(join(REPO, 'package.json'));
  const { build: esbuild } = require('esbuild');
  const tempDir = mkdtempSync(join(tmpdir(), 'barocss-bench-kernel-'));
  const entryFile = join(tempDir, 'entry.ts');
  const outFile = join(tempDir, 'bundle.mjs');

  const source = [
    `export { prismaticFromProfile, brepFromPrismatic } from ${JSON.stringify(resolve(REPO, 'packages/barocss-cad/src/brep/prismatic-solid.ts'))};`,
    `export { booleanTolerant } from ${JSON.stringify(resolve(REPO, 'packages/barocss-cad/src/brep/tolerant-ssi-boolean.ts'))};`,
    `export { coTessellateBrepWatertight, verifyWatertightCoTessellation } from ${JSON.stringify(resolve(REPO, 'packages/barocss-cad/src/brep/watertight-cotessellation.ts'))};`,
    `export { createCowRollmarkTimeline, commitRollmark, undoRollmark, redoRollmark, measureCowMemoryProfile } from ${JSON.stringify(resolve(REPO, 'packages/barocss-cad/src/brep/cow-brep-rollmark.ts'))};`,
    `export { booleanPolygons, planarArrangementCounts } from ${JSON.stringify(resolve(REPO, 'packages/barocss-cad/src/brep/planar-arrangement.ts'))};`,
    `export { healBrep, simplifyAnalyticFaces } from ${JSON.stringify(resolve(REPO, 'packages/barocss-cad/src/brep/brep-heal.ts'))};`,
  ].join('\n');

  writeFileSync(entryFile, source, 'utf8');
  try {
    await esbuild({
      entryPoints: [entryFile],
      bundle: true,
      format: 'esm',
      platform: 'node',
      target: 'node18',
      outfile: outFile,
      plugins: [createWorkspaceResolverPlugin()],
      logLevel: 'silent',
    });
    const mod = await import(pathToFileURL(outFile).href);
    return { mod, cleanup: () => rmSync(tempDir, { recursive: true, force: true }) };
  } catch (err) {
    rmSync(tempDir, { recursive: true, force: true });
    throw err;
  }
}

function makeBoxPolygon(x0, y0, x1, y1) {
  return {
    outer: [
      { x: x0, y: y0 },
      { x: x1, y: y0 },
      { x: x1, y: y1 },
      { x: x0, y: y1 },
    ],
    holes: [],
  };
}

function makeRectProfile(w, h) {
  return [
    { kind: 'line', from: [0, 0], to: [w, 0] },
    { kind: 'line', from: [w, 0], to: [w, h] },
    { kind: 'line', from: [w, h], to: [0, h] },
    { kind: 'line', from: [0, h], to: [0, 0] },
  ];
}

export async function runKernelBenchmarks(options = {}) {
  const warmup = options.warmup ?? 2;
  const iterations = options.iterations ?? 10;
  const budgets = options.budgets ?? DEFAULT_BENCHMARK_BUDGETS;

  const { mod, cleanup } = await loadKernelModules();
  try {
    const boxA = mod.brepFromPrismatic(
      mod.prismaticFromProfile({ outer: makeRectProfile(20, 20), height: 20 }),
      { id: 'bench-box-a' },
    );
    const boxB = mod.brepFromPrismatic(
      mod.prismaticFromProfile({ outer: makeRectProfile(10, 10), height: 20, from: 5 }),
      { id: 'bench-box-b' },
    );

    const results = [];

    results.push(
      measureWorkload('tolerant_ssi_boolean', 'Tolerant SSI Boolean', warmup, iterations, () =>
        mod.booleanTolerant(boxA, boxB, 'union'),
      ),
    );

    results.push(
      measureWorkload(
        'watertight_cotessellation',
        'Watertight Co-Tessellation',
        warmup,
        iterations,
        () => mod.coTessellateBrepWatertight(boxA, { maxChordError: 0.25 }),
      ),
    );

    let timeline = mod.createCowRollmarkTimeline(boxA, 'initial');
    for (let i = 1; i <= 100; i++) {
      timeline = mod.commitRollmark(timeline, { id: `rm-${i}` });
    }
    const memProfile = mod.measureCowMemoryProfile(timeline);
    const memReduction = Math.round(memProfile.memoryReductionPercent * 100) / 100;
    results.push(
      measureWorkload(
        'cow_rollmark_undo_redo',
        'CoW Rollmark 100-Step Undo/Redo',
        warmup,
        iterations,
        () => {
          const undone = mod.undoRollmark(timeline);
          return mod.redoRollmark(undone);
        },
        () => ({ memoryReductionPercent: memReduction }),
      ),
    );

    const polyGroupA = Array.from({ length: 5 }, (_, i) =>
      makeBoxPolygon(i * 6, 0, i * 6 + 10, 10),
    );
    const polyGroupB = Array.from({ length: 5 }, (_, i) =>
      makeBoxPolygon(i * 6 + 3, 2, i * 6 + 13, 12),
    );
    results.push(
      measureWorkload(
        'planar_arrangement_2d_boolean',
        '2D Planar Arrangement & Boolean',
        warmup,
        iterations,
        () => {
          const out = mod.booleanPolygons(polyGroupA, polyGroupB, 'union');
          return mod.planarArrangementCounts(out);
        },
      ),
    );

    results.push(
      measureWorkload(
        'heal_and_simplify_analytic',
        'B-Rep Heal & Simplify Analytic Faces',
        warmup,
        iterations,
        () => {
          const healed = mod.healBrep(boxA);
          return mod.simplifyAnalyticFaces(healed.brep ?? boxA);
        },
      ),
    );

    return evaluateBenchmarks(results, budgets);
  } finally {
    cleanup();
  }
}

function parseArgs(argv) {
  const jsonMode = argv.includes('--json');
  const iterIdx = argv.indexOf('--iterations');
  const iterations = iterIdx >= 0 ? Number(argv[iterIdx + 1]) : undefined;
  return {
    jsonMode,
    iterations: Number.isFinite(iterations) && iterations > 0 ? Math.floor(iterations) : undefined,
  };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(THIS_FILE);
if (isMain) {
  const { jsonMode, iterations } = parseArgs(process.argv.slice(2));
  const report = await runKernelBenchmarks(iterations ? { iterations } : {});
  if (jsonMode) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    process.stdout.write(`${formatBenchmarkSummary(report)}\n`);
  }
  if (!report.ok) {
    process.exit(1);
  }
}
