#!/usr/bin/env node
// Runs the CLI (static v2) vs Direct AI SDK (dynamic schemas) comparison harness (scripts/ai-eval/runtimeBench.ts).
// Usage:
//   node scripts/ai-eval/compare-runtime.mjs [--scenarios id1,id2] [--json]
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = resolve(import.meta.dirname, '../..');
const repoRoot = resolve(root, '../..');
const out = mkdtempSync(join(tmpdir(), 'cad-runtime-bench-'));

try {
  await build({
    entryPoints: { bench: join(root, 'scripts/ai-eval/runtimeBench.ts') },
    outdir: out,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    outExtension: { '.js': '.mjs' },
    logLevel: 'warning',
  });
  const { runRuntimeBenchmark, formatRuntimeBenchmarkMarkdown } = await import(pathToFileURL(join(out, 'bench.mjs')).href);
  const args = process.argv.slice(2);
  const scIdx = args.indexOf('--scenarios');
  const scenarioIds = scIdx >= 0 && args[scIdx + 1] ? args[scIdx + 1].split(',').filter(Boolean) : undefined;
  const asJson = args.includes('--json');

  const summary = await runRuntimeBenchmark({ repoRoot, scenarioIds });
  process.stdout.write(asJson ? JSON.stringify(summary, null, 2) + '\n' : formatRuntimeBenchmarkMarkdown(summary));
  const ok = summary.cliStatic.oraclePassRate === 100 && summary.directDynamic.oraclePassRate === 100;
  process.exit(ok ? 0 : 1);
} finally {
  rmSync(out, { recursive: true, force: true });
}
