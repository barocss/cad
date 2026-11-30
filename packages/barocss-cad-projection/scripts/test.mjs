import { build } from 'esbuild';
import { mkdtempSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
const root = resolve(import.meta.dirname, '..'), selected = process.argv.slice(2), tests = readdirSync(join(root, 'test')).filter(name => name.endsWith('.test.ts') && (!selected.length || selected.some(pattern => name.includes(pattern)))), out = mkdtempSync(join(tmpdir(), 'cad-projection-test-'));
try {
  if (!tests.length) throw new Error(`No tests match ${selected.join(', ')}`);
  await build({ entryPoints: tests.map(name => join(root, 'test', name)), outdir: out, outExtension: { '.js': '.mjs' }, bundle: true, platform: 'node', format: 'esm', target: 'node22', logLevel: 'warning' });
  const result = spawnSync(process.execPath, ['--test', '--test-concurrency=1', ...tests.map(name => join(out, name.replace(/\.ts$/, '.mjs')))], { cwd: root, stdio: 'inherit' });
  process.exitCode = result.status ?? 1;
} finally { rmSync(out, { recursive: true, force: true }); }
