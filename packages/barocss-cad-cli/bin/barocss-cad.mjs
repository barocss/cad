#!/usr/bin/env node
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = resolve(import.meta.dirname, '..');
if (!process.env.BAROCSS_CAD_CLI_ROOT) {
  process.env.BAROCSS_CAD_CLI_ROOT = root;
}
const distCli = join(root, 'dist/cli.mjs');
const srcBin = join(root, 'src/bin.ts');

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

const useDist = existsSync(distCli) && (!existsSync(srcBin) || process.env.BAROCSS_CAD_USE_DIST === '1');
if (useDist) {
  const { runCli } = await import(pathToFileURL(distCli).href);
  const code = await runCli(process.argv.slice(2));
  await exitWithCode(code);
}

if (!existsSync(srcBin)) {
  process.stderr.write(`barocss-cad: missing compiled CLI entrypoint at ${distCli}\n`);
  await exitWithCode(1);
}

const { build } = await import('esbuild');
const out = mkdtempSync(join(tmpdir(), 'barocss-cad-bin-'));
let code = 1;
try {
  await build({
    entryPoints: { cli: srcBin },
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
