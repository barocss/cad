import { build } from 'esbuild';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const root = resolve(import.meta.dirname, '..');
const dir = join(root, 'test');
const patterns = process.argv.slice(2);
const tests = readdirSync(dir)
  .filter(name => name.endsWith('.test.ts') && (!patterns.length || patterns.some(p => name.includes(p))))
  .sort();

if (!tests.length) {
  console.error(`no test file matches ${patterns.join(', ') || '(all)'}`);
  process.exit(1);
}

const out = mkdtempSync(join(tmpdir(), 'barocss-cad-lang-test-'));
let exitCode = 1;
try {
  await build({
    entryPoints: tests.map(t => join(dir, t)),
    outdir: out,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    define: {
      'import.meta.dirname': JSON.stringify(dir),
    },
    splitting: true,
    chunkNames: 'chunks/[name]-[hash]',
    outExtension: { '.js': '.mjs' },
    logLevel: 'warning',
  });
  const built = tests.map(t => join(out, t.replace(/\.ts$/, '.mjs')));
  const res = spawnSync(process.execPath, ['--test', ...built], { stdio: 'inherit' });
  exitCode = res.status ?? 1;
} finally {
  rmSync(out, { recursive: true, force: true });
}
process.exit(exitCode);
