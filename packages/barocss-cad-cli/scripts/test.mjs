import { build } from 'esbuild';
import { mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/**
 * Measured relative execution weights (seconds) for heavy CLI test files.
 * Used by `partitionCliTestsLpt` for deterministic LPT (Longest Processing Time
 * first) bin-packing across `--shard=i/N` buckets so no shard becomes a tail bottleneck.
 * Any unlisted test file receives `DEFAULT_CLI_TEST_WEIGHT_SEC`.
 */
export const CLI_TEST_WEIGHTS_SEC = Object.freeze({
  'cli.test.ts': 64.0,
  'feat-1348-e2e.test.ts': 33.2,
  'mcp-e2e.test.ts': 31.2,
  'plugin-cli.test.ts': 13.2,
  'clean-room-plugin-e2e.test.ts': 12.0,
  'snapshot-bbox-1290.test.ts': 10.7,
  'skills-mcp.test.ts': 8.5,
  'explode-text-mcp-cli.test.ts': 8.2,
  'trusted-cache-plugin-namespace-cli-3869.test.ts': 6.3,
  'init-studio-mcp.test.ts': 6.2,
  'skills-marketplace-evals-4684-4685-4687.test.ts': 4.9,
  'mcp-step-log.test.ts': 4.6,
  'fea-mesh-convergence.test.ts': 2.7,
  'export-studio-preview.test.ts': 2.6,
  'compare-picture.test.ts': 2.6,
  'mesh-check-repair-and-vision-mcp-4895-4946.test.ts': 2.5,
  'export-variants-3872.test.ts': 2.2,
  'pcb-mcp-cli-4890.test.ts': 2.2,
  'mcp-plugin-discovery.test.ts': 2.1,
  'mcp-normalize.test.ts': 2.0,
});

export const DEFAULT_CLI_TEST_WEIGHT_SEC = 1.2;

export function getCliTestWeight(fileName) {
  return CLI_TEST_WEIGHTS_SEC[fileName] ?? DEFAULT_CLI_TEST_WEIGHT_SEC;
}

/**
 * Deterministic LPT (Longest Processing Time first) bin-packer.
 * Partitions 100% of `files` disjointly into `totalShards` balanced buckets,
 * preserving descending weight order within each bucket so intra-shard
 * concurrency also starts the slowest tests first.
 */
export function partitionCliTestsLpt(files, totalShards) {
  const total = parsePositiveInt(totalShards, 'totalShards');
  const sorted = [...files].sort((a, b) => {
    const dw = getCliTestWeight(b) - getCliTestWeight(a);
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
    buckets[bestIdx].load += getCliTestWeight(file);
  }
  return buckets.map(b => b.files);
}

function parsePositiveInt(raw, label) {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) {
    throw new Error(`${label} must be a positive integer, got: ${raw}`);
  }
  return n;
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
    tests = partitionCliTestsLpt(tests, shard.total)[shard.index - 1] ?? [];
  } else {
    // Also order unsharded runs LPT (slowest first) so parallel workers finish together.
    tests = partitionCliTestsLpt(tests, 1)[0] ?? [];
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
