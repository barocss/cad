#!/usr/bin/env node
import { build } from 'esbuild';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = resolve(import.meta.dirname, '..');
const distCli = join(root, 'dist/cli.mjs');

async function flushStream(stream) {
  if (!stream || stream.destroyed) return;
  await new Promise(resolveDrain => {
    stream.write('', () => resolveDrain());
  });
}

async function exitWithCode(code) {
  await flushStream(process.stdout);
  await flushStream(process.stderr);
  process.exit(code);
}

if (process.env.BAROCSS_CAD_USE_DIST === '1' && existsSync(distCli)) {
  const { runCli } = await import(pathToFileURL(distCli).href);
  const code = await runCli(process.argv.slice(2));
  await exitWithCode(code);
}

const out = mkdtempSync(join(tmpdir(), 'barocss-cad-bin-'));
let code = 1;
try {
  await build({
    entryPoints: { cli: join(root, 'src/bin.ts') },
    outdir: out,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    outExtension: { '.js': '.mjs' },
    logLevel: 'silent',
  });
  const { runCli } = await import(pathToFileURL(join(out, 'cli.mjs')).href);
  code = await runCli(process.argv.slice(2));
} finally {
  rmSync(out, { recursive: true, force: true });
}
await exitWithCode(code);
