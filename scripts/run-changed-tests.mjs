#!/usr/bin/env node
/* eslint-disable no-console */
/**
 * Runs any package test files (`packages/<pkg>/test(s)/*.test.{ts,mjs}`) added or modified
 * in the current PR/push using each package's native test runner.
 *
 * Deleted test files are skipped gracefully; if no existing package test files changed,
 * the script exits 0 cleanly as a no-op.
 *
 * Usage (in GitHub Actions):
 *   node scripts/run-changed-tests.mjs
 * Usage (local dry-run / explicit list):
 *   node scripts/run-changed-tests.mjs --files "packages/barocss-cad/test/error-codes.test.mjs" --dry-run
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const PACKAGE_TEST_FILE_RE = /^packages\/([^/]+)\/(tests?)\/([^/]+\.test\.(?:ts|mjs))$/;

/**
 * CI parallel suites whose Step-10 command already runs 100% of the listed package's
 * test files. Skipping them here avoids running heavy suites (notably `@barocss/barocad`)
 * twice back-to-back inside the same `CAD CI/test` job.
 */
export const FULL_SUITE_COVERED_PACKAGES = Object.freeze({
  barocad: ['barocss-barocad'],
  'cad-separated-packages': ['barocss-cad-solver', 'barocss-cad-drawing', 'barocss-cad-agent'],
  physics: ['barocss-physics'],
  'plugin-convergent-mesh': ['barocss-plugin-convergent-mesh'],
  'plugin-lattice-3mf': ['barocss-plugin-lattice-3mf'],
  'plugin-vcarve-text': ['barocss-plugin-vcarve-text'],
  'plugin-runtime': ['barocss-plugin-runtime'],
  'plugin-plm-streaming': ['barocss-plugin-plm-streaming'],
  'plugin-wave2': ['barocss-plugin-ai-diff', 'barocss-plugin-mold-plastics'],
});

const FULL_CLI_SHARD_SUITES = Object.freeze(['cad-cli-1', 'cad-cli-2', 'cad-cli-3', 'cad-cli-4']);

/**
 * Resolves package directory names that will already be tested in full by the
 * parallel CI test runners (`test-barocad`, `test-cli`, `test-sdk`), given
 * `AFFECTED_TEST_SUITES` and `EVENT_NAME`.
 */
export function resolveCoveredPackagesFromEnv(env = process.env) {
  const eventName = env.EVENT_NAME ?? '';
  const rawSuites = (env.AFFECTED_TEST_SUITES ?? '').trim();
  const covered = new Set();
  if (eventName === 'pull_request' && rawSuites) {
    const suiteSet = new Set(rawSuites.split(',').map(s => s.trim()).filter(Boolean));
    for (const suite of suiteSet) {
      for (const pkg of FULL_SUITE_COVERED_PACKAGES[suite] ?? []) {
        covered.add(pkg);
      }
    }
    if (FULL_CLI_SHARD_SUITES.every(s => suiteSet.has(s))) {
      covered.add('barocss-cad-cli');
    }
    return covered;
  }
  if (eventName && eventName !== 'pull_request') {
    for (const pkgs of Object.values(FULL_SUITE_COVERED_PACKAGES)) {
      for (const pkg of pkgs) covered.add(pkg);
    }
    covered.add('barocss-cad-cli');
  }
  return covered;
}
const REVERSE_DEP_TEST_MAP = [
  {
    prefix: 'packages/barocss-cad-cae/',
    tests: [
      'packages/barocss-cad-cli/test/fea-mesh-convergence.test.ts',
      'packages/barocss-cad-cli/test/mcp-cae-tools.test.ts',
    ],
  },
  {
    prefix: 'packages/barocss-cad-model/src/sketch/',
    tests: [
      'packages/barocss-cad-model/test/sketch-operation-matrix.test.ts',
    ],
  },
  {
    prefix: 'packages/barocss-cad-model/src/doc/featureSpecs.ts',
    tests: [
      'packages/barocss-cad-model/test/zod-schema.test.ts',
    ],
  },
  {
    prefix: 'packages/barocss-cad-model/src/schema/',
    tests: [
      'packages/barocss-cad-model/test/zod-schema.test.ts',
    ],
  },
  {
    prefix: 'packages/barocss-cad-model/src/chat/features.ts',
    tests: [
      'packages/barocss-cad-model/test/zod-schema.test.ts',
    ],
  },
];

function tryGit(args, cwd = REPO_ROOT) {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
}

/**
 * Resolve changed repository file paths from GitHub Actions environment variables.
 * Uses `--diff-filter=ACMR` so deleted files are excluded upfront.
 */
export function detectChangedFilesFromGitEnv(env = process.env, { cwd = REPO_ROOT } = {}) {
  const eventName = env.EVENT_NAME ?? '';
  if (eventName === 'workflow_dispatch') {
    return { files: [], skippedReason: 'workflow_dispatch' };
  }

  const baseSha =
    eventName === 'pull_request'
      ? (env.PR_BASE_SHA ?? '')
      : (env.PUSH_BEFORE_SHA ?? '');
  const headSha = env.PUSH_SHA || 'HEAD';

  if (!baseSha || /^0+$/.test(baseSha)) {
    return { files: [], skippedReason: 'no-base-sha' };
  }

  if (tryGit(['cat-file', '-e', `${baseSha}^{commit}`], cwd) === null) {
    tryGit(['fetch', '--no-tags', '--depth=1', 'origin', baseSha], cwd);
  }
  if (tryGit(['cat-file', '-e', `${baseSha}^{commit}`], cwd) === null) {
    return { files: [], skippedReason: 'missing-base-commit' };
  }

  const range =
    eventName === 'pull_request' && tryGit(['merge-base', baseSha, headSha], cwd)
      ? `${baseSha}...${headSha}`
      : `${baseSha}..${headSha}`;
  const out = tryGit(['diff', '--name-only', '--diff-filter=ACMR', range], cwd);
  if (out === null) {
    return { files: [], skippedReason: 'git-diff-failed' };
  }

  return {
    files: out.split('\n').map(s => s.trim()).filter(Boolean),
    skippedReason: null,
  };
}

/**
 * Pure planner: maps changed repo-relative paths to deterministic per-package test commands.
 * Gracefully ignores non-test files, nested helpers, and deleted files that no longer exist on disk.
 */
export function planChangedTestRuns(
  files,
  { repoRoot = REPO_ROOT, exists = p => existsSync(p), nodeBin = process.execPath, skipPackages = null } = {},
) {
  if (!Array.isArray(files) || files.length === 0) return [];
  const skipSet = skipPackages ? new Set(skipPackages) : null;

  /** @type {Map<string, { pkgDir: string; testDir: string; files: Set<string> }>} */
  const groups = new Map();
  const addTestPath = (file) => {
    const m = PACKAGE_TEST_FILE_RE.exec(file);
    if (!m) return;

    const [, pkgDir, testDir, basename] = m;
    if (skipSet && skipSet.has(pkgDir)) return;
    const absPath = resolve(repoRoot, file);
    if (!exists(absPath)) return;

    const groupKey = `${pkgDir}:${testDir}`;
    let group = groups.get(groupKey);
    if (!group) {
      group = { pkgDir, testDir, files: new Set() };
      groups.set(groupKey, group);
    }
    group.files.add(basename);
  };

  for (const raw of files) {
    const file = String(raw).replace(/\\/g, '/').replace(/^\.\//, '');
    addTestPath(file);
    for (const rule of REVERSE_DEP_TEST_MAP) {
      if (file.startsWith(rule.prefix)) {
        for (const depTest of rule.tests) addTestPath(depTest);
      }
    }
  }

  const plans = [];
  for (const groupKey of [...groups.keys()].sort()) {
    const { pkgDir, testDir, files: fileSet } = groups.get(groupKey);
    const basenames = [...fileSet].sort();
    const relPaths = basenames.map(name => `${testDir}/${name}`);
    const pkgRoot = resolve(repoRoot, 'packages', pkgDir);
    const hasPkgTestScript = exists(resolve(pkgRoot, 'scripts/test.mjs'));

    if (pkgDir === 'barocss-cad-react') {
      plans.push({
        pkgDir,
        cwd: pkgRoot,
        files: relPaths,
        cmd: nodeBin,
        args: ['scripts/test.mjs', ...relPaths],
      });
    } else if (pkgDir === 'barocss-gpu') {
      plans.push({
        pkgDir,
        cwd: pkgRoot,
        files: relPaths,
        cmd: nodeBin,
        args: ['--import', './tests/cad-dist.mjs', '--test', ...relPaths],
      });
    } else if (pkgDir === 'barocss-viewer') {
      plans.push({
        pkgDir,
        cwd: pkgRoot,
        files: relPaths,
        cmd: nodeBin,
        args: ['--test', ...relPaths],
      });
    } else if (pkgDir === 'barocss-cad-interop') {
      const INTEROP_IO_BUNDLED = new Set([
        'kicad-pcb.test.mjs',
        'kicad-pcb-import.test.mjs',
        'associative-drawing-1557.test.mjs',
        'drawing-titleblock-4363.test.mjs',
        'exploded-drawing-balloons-4416.test.mjs',
        'hybrid-reverse-engineering.test.mjs',
        'three-r3f-bridge.test.mjs',
      ]);
      const bundled = basenames.filter(name => INTEROP_IO_BUNDLED.has(name));
      const direct = relPaths.filter((_, i) => !INTEROP_IO_BUNDLED.has(basenames[i]));
      if (bundled.length > 0) {
        plans.push({
          pkgDir,
          cwd: pkgRoot,
          files: bundled.map(name => `${testDir}/${name}`),
          cmd: nodeBin,
          args: ['scripts/test-interop-io.mjs', ...bundled],
        });
      }
      if (direct.length > 0) {
        plans.push({
          pkgDir,
          cwd: pkgRoot,
          files: direct,
          ensureDist: { filter: '@barocss/cad-interop', file: resolve(pkgRoot, 'dist/index.js') },
          cmd: nodeBin,
          args: ['--test', ...direct],
        });
      }
    } else if (testDir === 'test' && hasPkgTestScript) {
      plans.push({
        pkgDir,
        cwd: pkgRoot,
        files: relPaths,
        cmd: nodeBin,
        args: ['scripts/test.mjs', ...basenames],
      });
    } else {
      const mjsOnly = relPaths.filter(p => p.endsWith('.mjs'));
      if (mjsOnly.length === 0) continue;
      plans.push({
        pkgDir,
        cwd: pkgRoot,
        files: mjsOnly,
        cmd: nodeBin,
        args: ['--test', ...mjsOnly],
      });
    }
  }

  return plans;
}

function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const filesIdx = args.indexOf('--files');

  const detected =
    filesIdx >= 0 && args[filesIdx + 1] !== undefined
      ? {
          files: args[filesIdx + 1].split(',').map(s => s.trim()).filter(Boolean),
          skippedReason: null,
        }
      : detectChangedFilesFromGitEnv();

  if (detected.skippedReason) {
    console.log(`[run-changed-tests] Skipped (${detected.skippedReason}); nothing to run.`);
    return;
  }

  const skipPackages = resolveCoveredPackagesFromEnv();
  const plans = planChangedTestRuns(detected.files, { skipPackages });
  if (plans.length === 0) {
    const note = skipPackages.size > 0 ? ` (covered in full by parallel suites: ${[...skipPackages].sort().join(', ')})` : '';
    console.log(`[run-changed-tests] No un-covered changed package test files (${detected.files.length} changed file(s) inspected)${note}; skipping.`);
    return;
  }

  for (const plan of plans) {
    console.log(`[run-changed-tests] ${plan.pkgDir}: ${plan.files.join(', ')}`);
    if (dryRun) {
      console.log(`  dry-run: (${plan.cwd}) ${plan.cmd} ${plan.args.join(' ')}`);
      continue;
    }

    if (plan.ensureDist && !existsSync(plan.ensureDist.file)) {
      console.log(`[run-changed-tests] Building missing dist for ${plan.ensureDist.filter}...`);
      const buildRes = spawnSync('pnpm', ['--filter', plan.ensureDist.filter, 'build:library'], {
        cwd: REPO_ROOT,
        stdio: 'inherit',
      });
      if ((buildRes.status ?? 1) !== 0) {
        process.exit(buildRes.status ?? 1);
      }
    }

    const res = spawnSync(plan.cmd, plan.args, { cwd: plan.cwd, stdio: 'inherit' });
    if ((res.status ?? 1) !== 0) {
      process.exit(res.status ?? 1);
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
