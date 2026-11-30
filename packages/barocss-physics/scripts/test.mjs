import { build } from 'esbuild';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const root = resolve(import.meta.dirname, '..');
const dir = join(root, 'test');
const patterns = process.argv.slice(2);
const tests = readdirSync(dir)
  .filter(name => (name.endsWith('.test.ts') || name.endsWith('.test.mjs')) && (!patterns.length || patterns.some(p => name.includes(p))))
  .sort();

if (!tests.length) {
  process.stderr.write(`no test file matches ${patterns.join(', ')}\n`);
  process.exit(1);
}

const out = mkdtempSync(join(tmpdir(), 'barocss-physics-test-'));
try {
  await build({
    entryPoints: tests.map(name => join(dir, name)),
    outdir: out,
    bundle: true,
    splitting: true,
    chunkNames: 'chunks/[name]-[hash]',
    platform: 'node',
    format: 'esm',
    target: 'node22',
    outExtension: { '.js': '.mjs' },
    logLevel: 'warning',
  });
  const result = spawnSync(
    process.execPath,
    ['--test', ...tests.map(name => join(out, name.replace(/\.(ts|mjs)$/, '.mjs')))],
    { stdio: 'inherit', cwd: root },
  );
  process.exit(result.status ?? 1);
} finally {
  rmSync(out, { recursive: true, force: true });
}
