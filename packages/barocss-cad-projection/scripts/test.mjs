import { build } from 'esbuild';
import { mkdtempSync, rmSync, readdirSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const root = resolve(import.meta.dirname, '..');
const repoRoot = resolve(root, '../..');
const allTests = readdirSync(join(root, 'test'))
  .filter(name => name.endsWith('.test.ts'))
  .sort();

/**
 * Measured Ubuntu CI test weights (ms) used for both LPT heavy-first worker ordering
 * and greedy balanced bin-packing across `--shard=k/n` CI matrix runners.
 */
const TEST_WEIGHT_MS = Object.freeze({
  'remaining-assemblies.test.ts': 53000,
  'raster-fast-fill.test.ts': 46000,
  'compact-fills.test.ts': 41000,
  'complex-industrial-assembly.test.ts': 35000,
  'direct-builders.test.ts': 31000,
  'hardware.test.ts': 28000,
  'reducer-robot.test.ts': 13000,
  'worm-wheel-capacity.test.ts': 11000,
  'face-guides.test.ts': 7000,
  'authored-features.test.ts': 6000,
  'spring-contour-hlr.test.ts': 6000,
  'racetrack-sweep-hlr.test.ts': 5000,
  'mixed-robot.test.ts': 4500,
  'remaining-modeling.test.ts': 4500,
  'robot.test.ts': 3500,
  'direct.test.ts': 3500,
  'operations.test.ts': 3000,
  'adjacent-fillet-miter-hlr.test.ts': 2500,
  'fill-render-validation.test.ts': 2500,
});
const DEFAULT_TEST_WEIGHT_MS = 1200;

function testWeight(name) {
  return TEST_WEIGHT_MS[name] ?? DEFAULT_TEST_WEIGHT_MS;
}

function assignBalancedShard(sortedTests, index, total) {
  const buckets = Array.from({ length: total }, () => ({ load: 0, items: [] }));
  for (const name of sortedTests) {
    let minBucket = buckets[0];
    for (let i = 1; i < buckets.length; i++) {
      if (buckets[i].load < minBucket.load) minBucket = buckets[i];
    }
    minBucket.items.push(name);
    minBucket.load += testWeight(name);
  }
  return buckets[index - 1].items;
}

const BASE_GROUPS = Object.freeze({
  core: Object.freeze([
    'projection.test.ts',
    'authored-features.test.ts',
    'operations.test.ts',
    'direct.test.ts',
    'direct-builders.test.ts',
    'empty-results.test.ts',
    'polygon-area.test.ts',
    'raster-coverage.test.ts',
    'raster-fast-fill.test.ts',
    'rational-hull.test.ts',
    'face-guides.test.ts',
    'face-guide-strokes.test.ts',
    'inspect.test.ts',
    'diff-and-explode.test.ts',
    'racetrack-sweep-hlr.test.ts',
    'spring-contour-hlr.test.ts',
    'adjacent-fillet-miter-hlr.test.ts',
    'six-views.test.ts',
    'detail-dimetric-trimetric.test.ts',
    'explode-text.test.ts',
    'projection-modular-and-perf.test.ts',
    'complex-industrial-assembly.test.ts',
    'pdf-dxf-export.test.ts',
    'studio-preview.test.ts',
  ]),
  fills: Object.freeze([
    'fills.test.ts',
    'fill-render-validation.test.ts',
    'fill-single-color.test.ts',
    'fill-spur.test.ts',
    'fill-visibility.test.ts',
  ]),
  assemblies: Object.freeze([
    'compact-fills.test.ts',
    'assembly-scale.test.ts',
    'remaining-assemblies.test.ts',
    'worm-wheel-capacity.test.ts',
    'robot.test.ts',
    'mixed-robot.test.ts',
    'reducer-robot.test.ts',
  ]),
});

const GROUPS = Object.freeze({
  ...BASE_GROUPS,
  fast: Object.freeze([...new Set([...BASE_GROUPS.core, ...BASE_GROUPS.fills])]),
  heavy: Object.freeze([...new Set([...BASE_GROUPS.assemblies, 'complex-industrial-assembly.test.ts'])]),
});

const FILL_EXTRA_AFFECTED = Object.freeze([
  'projection.test.ts',
  'raster-coverage.test.ts',
  'polygon-area.test.ts',
  'compact-fills.test.ts',
]);
const HLR_EXTRA_AFFECTED = Object.freeze([
  'worm-wheel-capacity.test.ts',
  'remaining-modeling.test.ts',
  'remaining-assemblies.test.ts',
]);
const TESSELLATE_EXTRA_AFFECTED = Object.freeze([
  'remaining-modeling.test.ts',
  'fills.test.ts',
]);

function parsePositiveInt(raw, label) {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) throw new Error(`${label} must be a positive integer, got: ${raw}`);
  return n;
}

function sortByHeavyFirst(names) {
  return [...names].sort((a, b) => {
    const diff = testWeight(b) - testWeight(a);
    return diff !== 0 ? diff : a.localeCompare(b);
  });
}

function changedRepoFiles(baseRef) {
  const diffArgs = baseRef
    ? ['diff', '--name-only', `${baseRef}...HEAD`]
    : ['status', '--porcelain', '--untracked-files=all'];
  const res = spawnSync('git', diffArgs, { cwd: repoRoot, encoding: 'utf8' });
  if (res.status !== 0) return [];
  const lines = res.stdout.split(/\r?\n/).filter(Boolean);
  if (baseRef) return lines;
  return lines.map(line => {
    const body = line.slice(3).trim();
    const arrow = body.lastIndexOf(' -> ');
    return arrow >= 0 ? body.slice(arrow + 4) : body;
  });
}

function selectAffected(baseRef) {
  const files = changedRepoFiles(baseRef);
  const picked = new Set();
  for (const file of files) {
    if (file.startsWith('packages/barocss-cad-projection/test/') && file.endsWith('.test.ts')) {
      const name = file.slice('packages/barocss-cad-projection/test/'.length);
      if (allTests.includes(name)) picked.add(name);
      continue;
    }
    if (file.startsWith('packages/barocss-cad-projection/src/')) {
      if (file.includes('fill') || file.includes('raster')) {
        for (const t of GROUPS.fills) picked.add(t);
        for (const t of FILL_EXTRA_AFFECTED) picked.add(t);
      } else {
        for (const t of GROUPS.fast) picked.add(t);
      }
      continue;
    }
    if (file.startsWith('packages/barocss-cad/src/brep/brep-hidden') || file.startsWith('packages/barocss-cad/src/brep/brep-face-guides')) {
      for (const t of GROUPS.core) picked.add(t);
      for (const t of HLR_EXTRA_AFFECTED) picked.add(t);
      continue;
    }
    if (file.startsWith('packages/barocss-cad/src/brep/brep-tessellate') || file.startsWith('packages/barocss-cad/src/part/')) {
      for (const t of GROUPS.core) picked.add(t);
      for (const t of TESSELLATE_EXTRA_AFFECTED) picked.add(t);
      continue;
    }
    if (file === 'packages/barocss-cad-projection/scripts/test.mjs') {
      for (const t of GROUPS.core) picked.add(t);
    }
  }
  const existing = [...picked].filter(name => allTests.includes(name)).sort();
  return existing.length ? existing : [...GROUPS.core].filter(name => allTests.includes(name));
}

const args = process.argv.slice(2);
const patterns = [];
const selectedGroups = [];
const excludedGroups = [];
let shard = null;
let listOnly = false;
let affectedMode = false;
let affectedBase = '';
let concurrency = process.env.TEST_CONCURRENCY
  ? parsePositiveInt(process.env.TEST_CONCURRENCY, 'TEST_CONCURRENCY')
  : Math.max(1, Math.min(process.env.CI ? 2 : 4, availableParallelism()));

for (const arg of args) {
  if (arg === '--list') {
    listOnly = true;
  } else if (arg === '--affected') {
    affectedMode = true;
  } else if (arg.startsWith('--affected=')) {
    affectedMode = true;
    affectedBase = arg.slice('--affected='.length);
  } else if (arg.startsWith('--concurrency=')) {
    concurrency = parsePositiveInt(arg.slice('--concurrency='.length), '--concurrency');
  } else if (arg.startsWith('--group=')) {
    const name = arg.slice('--group='.length);
    if (!(name in GROUPS)) throw new Error(`Unknown test group: ${name}. Available: ${Object.keys(GROUPS).join(', ')}`);
    selectedGroups.push(name);
  } else if (arg.startsWith('--exclude-group=')) {
    const name = arg.slice('--exclude-group='.length);
    if (!(name in GROUPS)) throw new Error(`Unknown test group: ${name}. Available: ${Object.keys(GROUPS).join(', ')}`);
    excludedGroups.push(name);
  } else if (arg.startsWith('--shard=')) {
    const raw = arg.slice('--shard='.length);
    const parts = raw.split('/');
    if (parts.length !== 2) throw new Error(`--shard must be <index>/<total> (1-based), got: ${raw}`);
    const index = parsePositiveInt(parts[0], '--shard index');
    const total = parsePositiveInt(parts[1], '--shard total');
    if (index > total) throw new Error(`--shard index (${index}) must be <= total (${total})`);
    shard = { index, total };
  } else if (arg.startsWith('--') && arg.slice(2) in GROUPS) {
    selectedGroups.push(arg.slice(2));
  } else if (arg.startsWith('--')) {
    throw new Error(`Unknown flag: ${arg}`);
  } else {
    patterns.push(arg);
  }
}

let tests;
if (affectedMode || selectedGroups.length || patterns.length) {
  const picked = new Set();
  if (affectedMode) for (const t of selectAffected(affectedBase)) picked.add(t);
  for (const g of selectedGroups) for (const t of GROUPS[g]) if (allTests.includes(t)) picked.add(t);
  if (patterns.length) {
    for (const name of allTests) {
      if (patterns.some(pattern => name.includes(pattern))) picked.add(name);
    }
  }
  tests = allTests.filter(name => picked.has(name));
} else {
  tests = allTests;
}

if (excludedGroups.length) {
  const excluded = new Set();
  for (const g of excludedGroups) for (const t of GROUPS[g]) excluded.add(t);
  tests = tests.filter(name => !excluded.has(name));
}

tests = sortByHeavyFirst(tests);

if (shard) {
  tests = assignBalancedShard(tests, shard.index, shard.total);
}

if (!tests.length) throw new Error(`No tests match ${args.join(', ')}`);

if (listOnly) {
  process.stdout.write(`${tests.join('\n')}\n`);
  process.exit(0);
}

const effectiveConcurrency = Math.min(concurrency, tests.length);
const out = mkdtempSync(join(tmpdir(), 'cad-projection-test-'));
try {
  await build({
    entryPoints: tests.map(name => join(root, 'test', name)),
    outdir: out,
    outExtension: { '.js': '.mjs' },
    bundle: true,
    splitting: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    logLevel: 'warning',
  });
  const result = spawnSync(
    process.execPath,
    ['--test', `--test-concurrency=${effectiveConcurrency}`, ...tests.map(name => join(out, name.replace(/\.ts$/, '.mjs')))],
    { cwd: root, stdio: 'inherit' },
  );
  if (result.signal) {
    process.stderr.write(`cad-projection test runner terminated by signal ${result.signal}\n`);
  }
  process.exitCode = result.status ?? 1;
} finally {
  rmSync(out, { recursive: true, force: true });
}
