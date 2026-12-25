import { build } from 'esbuild';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

function parsePositiveInt(raw, label) {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) {
    throw new Error(`${label} must be a positive integer, got: ${raw}`);
  }
  return n;
}

function parseArgs(argv) {
  const patterns = [];
  let shard = null;
  let testConcurrency = null;
  let listOnly = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') continue;
    if (arg === '--list') {
      listOnly = true;
    } else if (arg.startsWith('--shard=')) {
      const raw = arg.slice('--shard='.length);
      const parts = raw.split('/');
      if (parts.length !== 2) {
        throw new Error(`--shard must be <index>/<total> (1-based), got: ${raw}`);
      }
      const index = parsePositiveInt(parts[0], '--shard index');
      const total = parsePositiveInt(parts[1], '--shard total');
      if (index > total) {
        throw new Error(`--shard index (${index}) must be <= total (${total})`);
      }
      shard = { index, total };
    } else if (arg === '--shard') {
      const raw = argv[++i];
      if (!raw) throw new Error('--shard requires a value of the form <index>/<total>');
      const parts = raw.split('/');
      if (parts.length !== 2) {
        throw new Error(`--shard must be <index>/<total> (1-based), got: ${raw}`);
      }
      const index = parsePositiveInt(parts[0], '--shard index');
      const total = parsePositiveInt(parts[1], '--shard total');
      if (index > total) {
        throw new Error(`--shard index (${index}) must be <= total (${total})`);
      }
      shard = { index, total };
    } else if (arg.startsWith('--test-concurrency=')) {
      testConcurrency = parsePositiveInt(arg.slice('--test-concurrency='.length), '--test-concurrency');
    } else if (arg === '--test-concurrency') {
      const raw = argv[++i];
      if (!raw) throw new Error('--test-concurrency requires a positive integer');
      testConcurrency = parsePositiveInt(raw, '--test-concurrency');
    } else if (arg.startsWith('--')) {
      throw new Error(`Unknown flag: ${arg}`);
    } else {
      patterns.push(arg);
    }
  }

  return { patterns, shard, testConcurrency, listOnly };
}

const root = resolve(import.meta.dirname, '..');
const dir = join(root, 'test');

let parsed;
try {
  parsed = parseArgs(process.argv.slice(2));
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}

const { patterns, shard, testConcurrency, listOnly } = parsed;
let tests = readdirSync(dir)
  .filter(name => name.endsWith('.test.ts') && (!patterns.length || patterns.some(p => name.includes(p))))
  .sort();

if (shard) {
  tests = tests.filter((_, idx) => idx % shard.total === shard.index - 1);
}

if (!tests.length) {
  console.error(`no test file matches ${patterns.join(', ') || '(all)'}${shard ? ` (shard ${shard.index}/${shard.total})` : ''}`);
  process.exit(1);
}

if (listOnly) {
  process.stdout.write(`${tests.join('\n')}\n`);
  process.exit(0);
}

const out = mkdtempSync(join(tmpdir(), 'barocss-cad-cli-test-'));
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
  const nodeTestArgs = ['--test'];
  if (testConcurrency !== null) {
    nodeTestArgs.push(`--test-concurrency=${Math.min(testConcurrency, built.length)}`);
  }
  nodeTestArgs.push(...built);
  const res = spawnSync(process.execPath, nodeTestArgs, { stdio: 'inherit' });
  exitCode = res.status ?? 1;
} finally {
  rmSync(out, { recursive: true, force: true });
}
process.exit(exitCode);
