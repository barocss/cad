import { build } from 'esbuild';
import { mkdtempSync, realpathSync, rmSync, readdirSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/**
 * Measured relative execution weights (seconds) for `@barocss/barocad` test suites.
 * Used by `partitionBarocadTestsLpt` for deterministic LPT (Longest Processing Time
 * first) bin-packing across `--shard=K/N` runners so shards finish together without
 * CPU oversubscription. Unlisted test files receive `DEFAULT_BAROCAD_TEST_WEIGHT_SEC`.
 */
export const BAROCAD_TEST_WEIGHTS_SEC = Object.freeze({
  'barocad-hardware-drive.test.ts': 85.1,
  'barocad-solid-blends.test.ts': 69.1,
  'barocad-surface-detail.test.ts': 80.0,
  'barocad-surfacing-subd.test.ts': 40.8,
  'barocad-compiler.test.ts': 35.0,
  'barocad-sketch-curves.test.ts': 29.8,
  'barocad-sheet-frame.test.ts': 26.5,
  'barocad-grammar-validation.test.ts': 10.6,
  'barocad-assembly-motion.test.ts': 34.0,
  'barocad-prompt-parity.test.ts': 7.1,
  'barocad-clearance-slice-cache.test.ts': 4.0,
});

export const DEFAULT_BAROCAD_TEST_WEIGHT_SEC = 15.0;

export function getBarocadTestWeight(fileName) {
  return BAROCAD_TEST_WEIGHTS_SEC[fileName] ?? DEFAULT_BAROCAD_TEST_WEIGHT_SEC;
}

function parsePositiveInt(raw, label) {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) {
    throw new Error(`${label} must be a positive integer, got: ${raw}`);
  }
  return n;
}

/**
 * Deterministic LPT (Longest Processing Time first) bin-packer for `@barocss/barocad`
 * test suites. Partitions 100% of `files` disjointly into `totalShards` balanced buckets,
 * preserving descending weight order inside each bucket.
 */
export function partitionBarocadTestsLpt(files, totalShards) {
  const total = parsePositiveInt(totalShards, 'totalShards');
  const sorted = [...files].sort((a, b) => {
    const dw = getBarocadTestWeight(b) - getBarocadTestWeight(a);
    if (dw !== 0) return dw;
    return a < b ? -1 : a > b ? 1 : 0;
  });
  const buckets = Array.from({ length: total }, () => ({ load: 0, files: [] }));
  for (const file of sorted) {
    let bestIdx = 0;
    for (let i = 1; i < buckets.length; i++) {
      if (buckets[i].load < buckets[bestIdx].load) {
        bestIdx = i;
      }
    }
    buckets[bestIdx].files.push(file);
    buckets[bestIdx].load += getBarocadTestWeight(file);
  }
  return buckets.map((b) => b.files);
}

export function parseArgs(argv) {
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

async function main() {
  const scriptDir = dirname(fileURLToPath(import.meta.url));
  const root = resolve(scriptDir, '..');
  const allTests = readdirSync(join(root, 'test'))
    .filter((name) => name.endsWith('.test.mjs') || name.endsWith('.test.ts'))
    .sort();

  let parsed;
  try {
    parsed = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }

  const { patterns, shard, testConcurrency, listOnly } = parsed;
  let tests = patterns.length
    ? allTests.filter((name) => patterns.some((p) => name.includes(p)))
    : allTests;

  if (shard) {
    tests = partitionBarocadTestsLpt(tests, shard.total)[shard.index - 1] ?? [];
  } else {
    tests = partitionBarocadTestsLpt(tests, 1)[0] ?? [];
  }

  if (!tests.length) {
    console.error(`No @barocss/barocad tests match: ${patterns.join(', ') || '(all)'}${shard ? ` (shard ${shard.index}/${shard.total})` : ''}`);
    process.exit(1);
  }

  if (listOnly) {
    process.stdout.write(`${tests.join('\n')}\n`);
    process.exit(0);
  }

  // Enforce Markdown prompt SSoT parity on every test/CI run (<30ms).
  const promptSync = spawnSync(
    process.execPath,
    [join(root, 'scripts', 'sync-prompts.mjs'), '--check'],
    { cwd: root, stdio: 'inherit' },
  );
  if (promptSync.status !== 0) {
    process.exit(promptSync.status ?? 1);
  }

  const envConcurrencyRaw = process.env.TEST_CONCURRENCY?.trim();
  const requestedConcurrency = testConcurrency !== null
    ? testConcurrency
    : envConcurrencyRaw
      ? parsePositiveInt(envConcurrencyRaw, 'TEST_CONCURRENCY')
      : Math.min(4, availableParallelism());
  const concurrency = Math.max(1, Math.min(requestedConcurrency, tests.length));

  const out = mkdtempSync(join(tmpdir(), 'barocad-test-'));
  try {
    await build({
      entryPoints: tests.map((name) => join(root, 'test', name)),
      outdir: out,
      outExtension: { '.js': '.mjs' },
      bundle: true,
      splitting: true,
      chunkNames: 'chunks/[name]-[hash]',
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
}

function isDirectEntry(argv1, metaUrl) {
  if (!argv1) return false;
  const selfPath = fileURLToPath(metaUrl);
  try {
    return realpathSync(argv1) === realpathSync(selfPath);
  } catch {
    return resolve(argv1) === resolve(selfPath);
  }
}

if (isDirectEntry(process.argv[1], import.meta.url)) {
  await main();
}
