import { build } from 'esbuild';
import { mkdtempSync, rmSync, readdirSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const root = resolve(scriptDir, '..');
const allTests = readdirSync(join(root, 'test'))
  .filter((name) => name.endsWith('.test.mjs') || name.endsWith('.test.ts'))
  .sort();

const args = process.argv.slice(2);
const patterns = args.filter((a) => !a.startsWith('-'));
const tests = patterns.length
  ? allTests.filter((name) => patterns.some((p) => name.includes(p)))
  : allTests;

if (!tests.length) {
  throw new Error(`No @barocss/barocad tests match: ${args.join(', ')}`);
}

const concurrency = Math.max(1, Math.min(4, availableParallelism(), tests.length));
const out = mkdtempSync(join(tmpdir(), 'barocad-test-'));
try {
  await build({
    entryPoints: tests.map((name) => join(root, 'test', name)),
    outdir: out,
    outExtension: { '.js': '.mjs' },
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node18',
    logLevel: 'warning',
  });
  const result = spawnSync(
    process.execPath,
    [
      '--test',
      `--test-concurrency=${concurrency}`,
      ...tests.map((name) => join(out, name.replace(/\.(ts|mjs)$/, '.mjs'))),
    ],
    { cwd: root, stdio: 'inherit' },
  );
  process.exitCode = result.status ?? 1;
} finally {
  rmSync(out, { recursive: true, force: true });
}
