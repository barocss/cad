#!/usr/bin/env node
// AI Product Benchmark CLI entrypoint (Issue #932).
// Bundles TypeScript sources via esbuild for Node 22 ESM execution (same pattern as apps/cad-studio/scripts/rb9.mjs).
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const dir = resolve(import.meta.dirname);
const out = mkdtempSync(join(tmpdir(), 'cad-ai-eval-'));

try {
  await build({
    entryPoints: { cli: join(dir, 'cli.ts') },
    outdir: out,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    outExtension: { '.js': '.mjs' },
    logLevel: 'warning',
  });
  const { benchmarkMain } = await import(pathToFileURL(join(out, 'cli.mjs')).href);
  const code = await benchmarkMain(process.argv.slice(2), join(dir, 'reports'));
  process.exitCode = code;
} finally {
  rmSync(out, { recursive: true, force: true });
}
