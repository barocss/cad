// Bundles matched tests with esbuild code splitting and runs them with node --test.
// The tests all live in test/: `import.meta.dirname` is that folder in every bundle, so a test's paths are its own
// (`join(import.meta.dirname, 'fixtures/…')`), not the shell's working directory.
//
// Usage:
//   node scripts/test.mjs [name ...]              run tests whose filename contains any pattern (default: all)
//   node scripts/test.mjs --affected              run tests affected by git working-tree / diff changes
//   node scripts/test.mjs --concurrency=4 [..]    override node --test concurrency (or set TEST_CONCURRENCY)
//   node scripts/test.mjs --list [..]             list matched test files without executing
import { build } from 'esbuild';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

const root = resolve(import.meta.dirname, '..');
const dir = join(root, 'test');

const rawArgs = process.argv.slice(2);
let affected = false;
let listOnly = false;
let concurrency = process.env.TEST_CONCURRENCY ? Number(process.env.TEST_CONCURRENCY) : undefined;
const patterns = [];

for (let i = 0; i < rawArgs.length; i++) {
  const arg = rawArgs[i];
  if (arg === '--affected') {
    affected = true;
  } else if (arg === '--list') {
    listOnly = true;
  } else if (arg.startsWith('--concurrency=')) {
    concurrency = Number(arg.slice('--concurrency='.length));
  } else if ((arg === '--concurrency' || arg === '-j') && i + 1 < rawArgs.length) {
    concurrency = Number(rawArgs[++i]);
  } else {
    patterns.push(arg);
  }
}

const allTests = readdirSync(dir).filter(name => name.endsWith('.test.ts')).sort();

function findAffectedTests() {
  const changed = new Set();
  for (const args of [
    ['diff', '--name-only', 'HEAD'],
    ['diff', '--name-only', '--cached'],
    ['ls-files', '--others', '--exclude-standard'],
  ]) {
    try {
      const out = execFileSync('git', args, { cwd: root, encoding: 'utf8' });
      for (const line of out.split('\n')) if (line.trim()) changed.add(line.trim());
    } catch { /* ignore if outside git */ }
  }
  const matched = new Set();
  const stems = new Set();
  for (const file of changed) {
    const mTest = file.match(/packages\/barocss-cad-model\/test\/([^/]+\.test\.ts)$/);
    if (mTest) matched.add(mTest[1]);
    const mSrc = file.match(/packages\/barocss-cad-model\/src\/(?:[^/]+\/)*([^/]+)\.ts$/);
    if (mSrc) {
      const base = mSrc[1].toLowerCase().replace(/[^a-z0-9]+/g, '');
      if (base.length >= 3) stems.add(base);
    }
  }
  if (stems.size > 0) {
    for (const name of allTests) {
      const norm = name.toLowerCase().replace(/[^a-z0-9]+/g, '');
      for (const stem of stems) {
        if (norm.includes(stem)) { matched.add(name); break; }
      }
    }
  }
  return [...matched].sort();
}

let tests;
if (affected) {
  tests = findAffectedTests();
  if (patterns.length) tests = tests.filter(name => patterns.some(p => name.includes(p)));
  if (!tests.length) {
    process.stdout.write('No affected cad-model tests matched current changes.\n');
    process.exit(0);
  }
} else {
  tests = allTests.filter(name => !patterns.length || patterns.some(p => name.includes(p)));
  if (!tests.length) {
    process.stderr.write(`no test file matches ${patterns.join(', ')}\n`);
    process.exit(1);
  }
}

if (listOnly) {
  process.stdout.write(`${tests.length} test files:\n${tests.join('\n')}\n`);
  process.exit(0);
}

const out = mkdtempSync(join(tmpdir(), 'cad-model-test-'));
try {
  // Code splitting shares the workspace kernel + model chunks across all entry points,
  // avoiding GB-scale duplicate bundles and OOM crashes when running the full 783-file suite.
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
    define: { 'import.meta.dirname': JSON.stringify(dir) },
  });

  const effectiveConcurrency = Number.isFinite(concurrency) && concurrency > 0
    ? concurrency
    : (tests.length > 1 ? Math.min(4, Math.max(1, availableParallelism() - 1)) : 1);

  const result = spawnSync(
    process.execPath,
    [
      '--test',
      ...(effectiveConcurrency > 1 ? [`--test-concurrency=${effectiveConcurrency}`] : []),
      ...tests.map(name => join(out, name.replace(/\.ts$/, '.mjs'))),
    ],
    { stdio: 'inherit', cwd: root },
  );
  process.exit(result.status ?? 1);
} finally {
  rmSync(out, { recursive: true, force: true });
}
