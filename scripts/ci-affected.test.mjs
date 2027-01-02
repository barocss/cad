import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  ALL_TEST_SUITES,
  BAROCAD_TEST_SUITES,
  CLI_TEST_SUITES,
  SDK_TEST_SUITES,
  classifyChangedFiles,
  isAnTTOnlyChange,
  isPureReleaseBumpCommit,
  isReleaseBumpAllowedFile,
  parsePureSemverBumpFileDiff,
  partitionAffectedTestSuites,
  resolveCiLanes,
  selectAffectedTestSuites,
  shouldRunInteropWorldReader,
} from './ci-affected.mjs';
import {
  CLI_TEST_WEIGHTS_SEC,
  getCliTestWeight,
  partitionCliTestsLpt,
} from '../packages/barocss-cad-cli/scripts/test.mjs';
import {
  BAROCAD_TEST_WEIGHTS_SEC,
  getBarocadTestWeight,
  partitionBarocadTestsLpt,
} from '../packages/barocss-barocad/scripts/test.mjs';
import {
  normalizePackageJsonForHash,
  parseArgs as parseBuildLibraryArgs,
  resolveTargetLibraries,
} from './build-library.mjs';

test('docs-only PR runs ONLY docs lane (skips type-check, build, tests, and 4x projection shards)', () => {
  const res = classifyChangedFiles(['apps/library-docs/docs/packages/cad/modeling.md']);
  assert.deepEqual(res, {
    run_type_check: false,
    run_libs_build: false,
    run_apps_build: false,
    run_docs: true,
    run_tests: false,
    run_projection: false,
  });
});

test('Studio UI PR skips library builds, docs, and 4x cad-projection shards', () => {
  const res = classifyChangedFiles(['apps/cad-studio/src/ui/Ribbon.tsx']);
  assert.deepEqual(res, {
    run_type_check: true,
    run_libs_build: false,
    run_apps_build: true,
    run_docs: false,
    run_tests: true,
    run_projection: false,
  });
});

test('Kernel runtime PR runs type-check, builds, tests, and projection shards, but skips docs', () => {
  const res = classifyChangedFiles(['packages/barocss-cad/src/io/dxf-import.ts']);
  assert.deepEqual(res, {
    run_type_check: true,
    run_libs_build: true,
    run_apps_build: true,
    run_docs: false,
    run_tests: true,
    run_projection: true,
  });
});

test('Kernel test-only or benchmark markdown PR skips projection shards, app builds, and docs', () => {
  const res = classifyChangedFiles([
    'packages/barocss-cad/BENCHMARKS.md',
    'packages/barocss-cad/test/benchmark-report.test.mjs',
  ]);
  assert.deepEqual(res, {
    run_type_check: false,
    run_libs_build: false,
    run_apps_build: false,
    run_docs: false,
    run_tests: true,
    run_projection: false,
  });
});

test('Non-kernel SDK package (e.g. physics, viewer, gpu) triggers tests/build/type-check and skips 4x projection shards and docs', () => {
  for (const file of [
    'packages/barocss-physics/src/world.ts',
    'packages/barocss-viewer/src/index.ts',
    'packages/barocss-gpu/src/index.ts',
  ]) {
    const res = classifyChangedFiles([file]);
    assert.deepEqual(res, {
      run_type_check: true,
      run_libs_build: true,
      run_apps_build: true,
      run_docs: false,
      run_tests: true,
      run_projection: false,
    }, `unexpected lane classification for ${file}`);
  }
});

test('Lockfile or workflow changes conservatively trigger all lanes', () => {
  const res = classifyChangedFiles(['pnpm-lock.yaml']);
  assert.deepEqual(res, {
    run_type_check: true,
    run_libs_build: true,
    run_apps_build: true,
    run_docs: true,
    run_tests: true,
    run_projection: true,
  });
});

test('forceAll or empty changed file list safely enables all lanes', () => {
  assert.equal(classifyChangedFiles([], { forceAll: false }).run_projection, true);
  assert.equal(classifyChangedFiles(['apps/library-docs/README.md'], { forceAll: true }).run_tests, true);
});

test('cad-interop world-reader contract examples trigger type-check and library build lanes', () => {
  const res = classifyChangedFiles([
    'packages/barocss-cad-interop/examples/paired-surface-material-body-world-points-physical-contract.ts',
  ]);
  assert.deepEqual(res, {
    run_type_check: true,
    run_libs_build: true,
    run_apps_build: true,
    run_docs: false,
    run_tests: true,
    run_projection: false,
  });
});

test('pure lockstep release bump routes exclusively to release-check lane and skips heavy build/test/projection jobs', () => {
  const diffs = new Map([
    [
      'packages/barocss-cad/package.json',
      [
        'diff --git a/packages/barocss-cad/package.json b/packages/barocss-cad/package.json',
        'index 0e1c67e2..6d3076e9 100644',
        '--- a/packages/barocss-cad/package.json',
        '+++ b/packages/barocss-cad/package.json',
        '@@ -3 +3 @@',
        '-  "version": "0.5.61",',
        '+  "version": "0.5.62",',
      ].join('\n'),
    ],
    [
      '.claude-plugin/marketplace.json',
      [
        'diff --git a/.claude-plugin/marketplace.json b/.claude-plugin/marketplace.json',
        'index 574fd0f8..31526efa 100644',
        '--- a/.claude-plugin/marketplace.json',
        '+++ b/.claude-plugin/marketplace.json',
        '@@ -9 +9 @@',
        '-    "version": "0.5.61"',
        '+    "version": "0.5.62"',
        '@@ -16 +16 @@',
        '-      "version": "0.5.61",',
        '+      "version": "0.5.62",',
      ].join('\n'),
    ],
    [
      'packages/barocss-cad-model/src/engine/trustedCache.ts',
      [
        'diff --git a/packages/barocss-cad-model/src/engine/trustedCache.ts b/packages/barocss-cad-model/src/engine/trustedCache.ts',
        'index 76c5eefe..82980fb8 100644',
        '--- a/packages/barocss-cad-model/src/engine/trustedCache.ts',
        '+++ b/packages/barocss-cad-model/src/engine/trustedCache.ts',
        '@@ -61,2 +61,2 @@ export const DEFAULT_TRUSTED_CACHE_IDENTITY: TrustedCacheIdentity = Object.freez',
        "-  kernelVersion: '0.5.61',",
        "-  buildCommitSha: '0.5.61-main',",
        "+  kernelVersion: '0.5.62',",
        "+  buildCommitSha: '0.5.62-main',",
      ].join('\n'),
    ],
    [
      'packages/barocss-cad-cli/src/mcp.ts',
      [
        'diff --git a/packages/barocss-cad-cli/src/mcp.ts b/packages/barocss-cad-cli/src/mcp.ts',
        'index 9e2d9233..59aae92b 100644',
        '--- a/packages/barocss-cad-cli/src/mcp.ts',
        '+++ b/packages/barocss-cad-cli/src/mcp.ts',
        '@@ -289 +289 @@ function readCliPackageVersion(): string {',
        "-  return '0.5.61';",
        "+  return '0.5.62';",
      ].join('\n'),
    ],
    [
      'packages/barocss-plugin-ai-diff/src/plugin.ts',
      [
        'diff --git a/packages/barocss-plugin-ai-diff/src/plugin.ts b/packages/barocss-plugin-ai-diff/src/plugin.ts',
        'index f1b53395..002c3eee 100644',
        '--- a/packages/barocss-plugin-ai-diff/src/plugin.ts',
        '+++ b/packages/barocss-plugin-ai-diff/src/plugin.ts',
        '@@ -28 +28 @@',
        "-export const AI_DIFF_PLUGIN_VERSION = '0.5.61' as const;",
        "+export const AI_DIFF_PLUGIN_VERSION = '0.5.62' as const;",
      ].join('\n'),
    ],
  ]);

  const files = [
    'CHANGELOG.md',
    'packages/barocss-plugin-ai-diff/README.md',
    ...diffs.keys(),
  ];

  assert.equal(isPureReleaseBumpCommit({ files, readFileDiff: f => diffs.get(f) ?? '' }), true);
  assert.deepEqual(
    resolveCiLanes({ files, readFileDiff: f => diffs.get(f) ?? '' }),
    {
      run_type_check: false,
      run_libs_build: false,
      run_apps_build: false,
      run_docs: false,
      run_tests: false,
      run_projection: false,
      run_release_check: true,
    },
  );
});

test('non-version edits, version drift, or non-allowlisted files reject release fast-path and run full CI', () => {
  assert.equal(isReleaseBumpAllowedFile('packages/barocss-cad/src/index.ts'), false);
  assert.equal(isReleaseBumpAllowedFile('pnpm-lock.yaml'), false);
  assert.equal(isReleaseBumpAllowedFile('packages/barocss-cad/package.json'), true);

  // Suffix mutation ('-main' -> '-fork') is rejected.
  assert.equal(
    parsePureSemverBumpFileDiff([
      'diff --git a/packages/barocss-cad-model/src/engine/trustedCache.ts b/packages/barocss-cad-model/src/engine/trustedCache.ts',
      '--- a/packages/barocss-cad-model/src/engine/trustedCache.ts',
      '+++ b/packages/barocss-cad-model/src/engine/trustedCache.ts',
      '@@ -62 +62 @@',
      "-  buildCommitSha: '0.5.61-main',",
      "+  buildCommitSha: '0.5.62-fork',",
    ].join('\n')).ok,
    false,
  );

  // Dependency edit inside package.json is rejected.
  const depEditDiffs = new Map([
    [
      'packages/barocss-cad/package.json',
      [
        'diff --git a/packages/barocss-cad/package.json b/packages/barocss-cad/package.json',
        '--- a/packages/barocss-cad/package.json',
        '+++ b/packages/barocss-cad/package.json',
        '@@ -3,2 +3,2 @@',
        '-  "version": "0.5.61",',
        '-  "type": "module",',
        '+  "version": "0.5.62",',
        '+  "type": "commonjs",',
      ].join('\n'),
    ],
  ]);
  const lanes = resolveCiLanes({
    files: ['CHANGELOG.md', 'packages/barocss-cad/package.json'],
    readFileDiff: f => depEditDiffs.get(f) ?? '',
  });
  assert.equal(lanes.run_release_check, false);
  assert.equal(lanes.run_type_check, true);
  assert.equal(lanes.run_libs_build, true);
  assert.equal(lanes.run_tests, true);
  assert.equal(lanes.run_projection, true);

  // Cross-file version drift (0.5.62 vs 0.5.63) is rejected.
  const driftDiffs = new Map([
    [
      'packages/barocss-cad/package.json',
      [
        'diff --git a/packages/barocss-cad/package.json b/packages/barocss-cad/package.json',
        '--- a/packages/barocss-cad/package.json',
        '+++ b/packages/barocss-cad/package.json',
        '@@ -3 +3 @@',
        '-  "version": "0.5.61",',
        '+  "version": "0.5.62",',
      ].join('\n'),
    ],
    [
      'packages/barocss-gpu/package.json',
      [
        'diff --git a/packages/barocss-gpu/package.json b/packages/barocss-gpu/package.json',
        '--- a/packages/barocss-gpu/package.json',
        '+++ b/packages/barocss-gpu/package.json',
        '@@ -3 +3 @@',
        '-  "version": "0.5.61",',
        '+  "version": "0.5.63",',
      ].join('\n'),
    ],
  ]);
  assert.equal(
    isPureReleaseBumpCommit({
      files: ['CHANGELOG.md', 'packages/barocss-cad/package.json', 'packages/barocss-gpu/package.json'],
      readFileDiff: f => driftDiffs.get(f) ?? '',
    }),
    false,
  );
});

test('AnTT formal spec and conformance script edits trigger run_libs_build and run_tests', () => {
  const specOnly = classifyChangedFiles(['packages/barocss-cad/specs/antt/src/BrepEuler.antt']);
  assert.equal(specOnly.run_libs_build, true);
  assert.equal(specOnly.run_tests, true);

  const gateScript = classifyChangedFiles(['scripts/check-antt-invariants.mjs']);
  assert.equal(gateScript.run_libs_build, true);
  assert.equal(gateScript.run_tests, true);
});

test('isAnTTOnlyChange isolates AnTT-only PRs while rejecting mixed kernel or global edits', () => {
  assert.equal(isAnTTOnlyChange(['packages/barocss-cad/specs/antt/src/BrepEuler.antt']), true);
  assert.equal(
    isAnTTOnlyChange([
      'packages/barocss-cad/specs/antt/src/BrepEuler.antt',
      'scripts/check-antt-invariants.mjs',
      'scripts/check-antt-invariants.test.mjs',
      'packages/barocss-cad/specs/antt/README.md',
    ]),
    true,
  );
  assert.equal(
    isAnTTOnlyChange([
      'packages/barocss-cad/specs/antt/src/BrepEuler.antt',
      'packages/barocss-cad/src/brep/editor.ts',
    ]),
    false,
  );
  assert.equal(isAnTTOnlyChange(['README.md']), false);
  assert.equal(isAnTTOnlyChange(['packages/barocss-cad/specs/antt/src/BrepEuler.antt'], { forceAll: true }), false);
  assert.equal(isAnTTOnlyChange([]), false);
});

test('shouldRunInteropWorldReader gates world-reader contract checks to interop, kernel src, convergent-mesh, or global config', () => {
  assert.equal(shouldRunInteropWorldReader(['packages/barocss-cad-interop/src/step.ts']), true);
  assert.equal(shouldRunInteropWorldReader(['packages/barocss-cad/src/brep/editor.ts']), true);
  assert.equal(shouldRunInteropWorldReader(['packages/barocss-plugin-convergent-mesh/src/index.ts']), true);
  assert.equal(shouldRunInteropWorldReader(['pnpm-lock.yaml']), true);
  assert.equal(shouldRunInteropWorldReader([], { forceAll: false }), true);
  assert.equal(shouldRunInteropWorldReader(['packages/barocss-gpu/src/index.ts'], { forceAll: true }), true);

  assert.equal(shouldRunInteropWorldReader(['packages/barocss-cad-model/src/doc.ts']), false);
  assert.equal(shouldRunInteropWorldReader(['packages/barocss-plugin-ai-diff/src/index.ts']), false);
  assert.equal(shouldRunInteropWorldReader(['packages/barocss-cad/test/api-part.test.mjs']), false);
});

test('selectAffectedTestSuites filters PR suites safely while preserving full suites on global config or forceAll', () => {
  assert.deepEqual(
    selectAffectedTestSuites(['packages/barocss-cad/src/brep/fillet.ts']),
    ['cad-api-and-step', 'cad-model-smoke', 'ci-scripts'],
  );
  assert.deepEqual(
    selectAffectedTestSuites(['packages/barocss-plugin-ai-diff/src/index.ts']),
    ['plugin-wave2', 'ci-scripts'],
  );
  assert.deepEqual(
    selectAffectedTestSuites(['packages/barocss-viewer/src/index.ts']),
    ['viewer', 'cad-react', 'ci-scripts'],
  );
  assert.deepEqual(
    selectAffectedTestSuites(['packages/barocss-cad-cli/src/cli.ts']),
    ['cad-cli-1', 'cad-cli-2', 'cad-cli-3', 'cad-cli-4', 'ci-scripts'],
  );
  assert.deepEqual(
    selectAffectedTestSuites(['packages/barocss-cad-agent/src/index.ts']),
    ['cad-cli-1', 'cad-cli-2', 'cad-cli-3', 'cad-cli-4', 'cad-separated-packages', 'ci-scripts'],
  );
  assert.deepEqual(
    selectAffectedTestSuites(['packages/barocss-plugin-convergent-mesh/src/index.ts']),
    ['plugin-convergent-mesh', 'ci-scripts'],
  );
  assert.deepEqual(
    selectAffectedTestSuites(['packages/barocss-plugin-lattice-3mf/src/index.ts']),
    ['plugin-lattice-3mf', 'ci-scripts'],
  );
  assert.deepEqual(
    selectAffectedTestSuites(['packages/barocss-plugin-vcarve-text/src/index.ts']),
    ['plugin-vcarve-text', 'ci-scripts'],
  );
  assert.deepEqual(
    selectAffectedTestSuites(['packages/barocss-plugin-runtime/src/index.ts']),
    ['ci-scripts', 'plugin-runtime'],
  );
  assert.deepEqual(
    selectAffectedTestSuites(['examples/starters/basic/index.ts']),
    ['starters', 'ci-scripts'],
  );
  assert.deepEqual(
    selectAffectedTestSuites(['scripts/check-bundle-size.mjs']),
    ['ci-scripts'],
  );
  assert.deepEqual(selectAffectedTestSuites(['pnpm-lock.yaml']), [...ALL_TEST_SUITES]);
  assert.deepEqual(selectAffectedTestSuites([]), [...ALL_TEST_SUITES]);
  assert.deepEqual(
    selectAffectedTestSuites(['packages/barocss-gpu/src/index.ts'], { forceAll: true }),
    [...ALL_TEST_SUITES],
  );
});

test('build-library normalizePackageJsonForHash strips version field and resolveTargetLibraries includes transitive deps', () => {
  const pkgV85 = JSON.stringify({ name: '@barocss/cad', version: '0.5.85', type: 'module', dependencies: { a: '1.0.0' } }, null, 2);
  const pkgV86 = JSON.stringify({ dependencies: { a: '1.0.0' }, type: 'module', version: '0.5.86', name: '@barocss/cad' });
  const pkgDepChanged = JSON.stringify({ name: '@barocss/cad', version: '0.5.86', type: 'module', dependencies: { a: '2.0.0' } });

  assert.deepEqual(normalizePackageJsonForHash(pkgV85), normalizePackageJsonForHash(pkgV86));
  assert.notDeepEqual(normalizePackageJsonForHash(pkgV86), normalizePackageJsonForHash(pkgDepChanged));

  const nonJson = Buffer.from('not-json{', 'utf8');
  assert.deepEqual(normalizePackageJsonForHash(nonJson), nonJson);

  const parsed = parseBuildLibraryArgs(['--only=barocss-cad-cae,barocss-gpu', '--concurrency=2']);
  assert.deepEqual(parsed.only, ['barocss-cad-cae', 'barocss-gpu']);
  assert.equal(parsed.concurrency, 2);

  const targets = resolveTargetLibraries(['barocss-cad-cae', 'barocss-gpu']).map(l => l.id);
  assert.deepEqual(targets, ['barocss-cad', 'barocss-cad-cae', 'barocss-gpu']);
  assert.throws(() => resolveTargetLibraries(['nonexistent-pkg']), /unknown library id/);
});

test('barocad edits select dedicated barocad suite without dragging unrelated separated packages', () => {
  assert.deepEqual(
    selectAffectedTestSuites(['packages/barocss-barocad/src/compiler.ts']),
    ['barocad', 'ci-scripts'],
  );
});

test('partitionAffectedTestSuites routes PR suites cleanly to test-barocad, test-cli, and test-sdk runners', () => {
  const barocadPr = partitionAffectedTestSuites(selectAffectedTestSuites(['packages/barocss-barocad/src/compiler.ts']));
  assert.equal(barocadPr.run_test_barocad, true);
  assert.equal(barocadPr.run_test_cli, false);
  assert.equal(barocadPr.run_test_sdk, true);
  assert.deepEqual(barocadPr.test_suites_barocad, ['barocad']);
  assert.deepEqual(barocadPr.test_suites_cli, []);
  assert.deepEqual(barocadPr.test_suites_sdk, ['ci-scripts']);

  const cliPr = partitionAffectedTestSuites(selectAffectedTestSuites(['packages/barocss-cad-cli/src/cli.ts']));
  assert.equal(cliPr.run_test_barocad, false);
  assert.equal(cliPr.run_test_cli, true);
  assert.equal(cliPr.run_test_sdk, true);
  assert.deepEqual(cliPr.test_suites_cli, ['cad-cli-1', 'cad-cli-2', 'cad-cli-3', 'cad-cli-4']);

  const viewerPr = partitionAffectedTestSuites(selectAffectedTestSuites(['packages/barocss-viewer/src/index.ts']));
  assert.equal(viewerPr.run_test_barocad, false);
  assert.equal(viewerPr.run_test_cli, false);
  assert.equal(viewerPr.run_test_sdk, true);
  assert.deepEqual(viewerPr.test_suites_sdk, ['viewer', 'cad-react', 'ci-scripts']);

  const fullRun = partitionAffectedTestSuites(selectAffectedTestSuites(['pnpm-lock.yaml']));
  assert.equal(fullRun.run_test_barocad, true);
  assert.equal(fullRun.run_test_cli, true);
  assert.equal(fullRun.run_test_sdk, true);
  assert.deepEqual(
    [...fullRun.test_suites_barocad, ...fullRun.test_suites_cli, ...fullRun.test_suites_sdk],
    [...ALL_TEST_SUITES],
  );
});

test('ALL_TEST_SUITES stays 100% consistent with cad-ci.yml parallel runner ci-parallel labels and test gate', () => {
  const repoRoot = resolve(import.meta.dirname, '..');
  const workflow = readFileSync(resolve(repoRoot, '.github/workflows/cad-ci.yml'), 'utf8');
  const blocks = [...workflow.matchAll(/node scripts\/ci-parallel\.mjs[^\n]*\n([\s\S]*?)(?:\n\n|$)/g)];
  assert.equal(blocks.length, 3, `expected 3 ci-parallel.mjs blocks (barocad, cli, sdk), got ${blocks.length}`);

  const perRunnerLabels = blocks.map(b => [...b[1].matchAll(/"([a-z0-9-]+)::/g)].map(m => m[1]));
  assert.deepEqual(perRunnerLabels[0], [...BAROCAD_TEST_SUITES]);
  assert.deepEqual(perRunnerLabels[1], [...CLI_TEST_SUITES]);
  assert.deepEqual(perRunnerLabels[2], [...SDK_TEST_SUITES]);

  const combined = perRunnerLabels.flat();
  assert.equal(new Set(combined).size, combined.length, 'duplicate suite label across parallel runners');
  assert.deepEqual(combined, [...ALL_TEST_SUITES]);

  // Verify the lightweight `test` gate job aggregates all 3 parallel runners with `always()`.
  assert.match(workflow, /\n {2}test:\n {4}needs: \[changes, test-barocad, test-cli, test-sdk\]\n {4}if: "always\(\) && /);
  // Verify `test-barocad` runs a 4-shard matrix with TEST_CONCURRENCY=2 to avoid 4-way CPU contention.
  assert.match(workflow, /test-barocad:[\s\S]*?matrix:\n {8}shard: \[1, 2, 3, 4\][\s\S]*?TEST_CONCURRENCY: "2"[\s\S]*?--shard=\$\{\{ matrix\.shard \}\}\/4/);
});

test('cad-cli test runner --shard=1/4..4/4 partitions all 77 tests LPT-balanced, disjointly, and completely', () => {
  const repoRoot = resolve(import.meta.dirname, '..');
  const cliScript = resolve(repoRoot, 'packages/barocss-cad-cli/scripts/test.mjs');
  const list = args => {
    const res = spawnSync(process.execPath, [cliScript, '--list', ...args], {
      cwd: repoRoot,
      encoding: 'utf8',
    });
    assert.equal(res.status, 0, res.stderr);
    return res.stdout.trim().split('\n').filter(Boolean);
  };

  const all = list([]);
  assert.equal(all.length, 77, `expected 77 cad-cli tests, got ${all.length}`);

  const shards4 = [
    list(['--shard=1/4']),
    list(['--shard=2/4']),
    list(['--shard=3/4']),
    list(['--shard=4/4']),
  ];

  // Pairwise intersection === 0 across all 4 shards
  for (let i = 0; i < shards4.length; i++) {
    assert.ok(shards4[i].length > 0, `shard ${i + 1}/4 must be non-empty`);
    const setI = new Set(shards4[i]);
    for (let j = i + 1; j < shards4.length; j++) {
      for (const name of shards4[j]) {
        assert.ok(!setI.has(name), `duplicate test ${name} in shards ${i + 1} and ${j + 1}`);
      }
    }
  }

  // Union === all 77 tests (0 dropped, 0 duplicated)
  const union4 = shards4.flat().sort();
  assert.equal(union4.length, all.length);
  assert.deepEqual(union4, [...all].sort());

  // Top 4 slowest tests must each lead a distinct shard (LPT distribution, never stacked)
  assert.equal(shards4[0][0], 'cli.test.ts');
  assert.equal(shards4[1][0], 'feat-1348-e2e.test.ts');
  assert.equal(shards4[2][0], 'mcp-e2e.test.ts');
  assert.equal(shards4[3][0], 'plugin-cli.test.ts');

  // Balanced estimated load across all 4 shards (max/min <= 1.15)
  const loads4 = shards4.map(s => s.reduce((acc, f) => acc + getCliTestWeight(f), 0));
  const maxLoad = Math.max(...loads4);
  const minLoad = Math.min(...loads4);
  assert.ok(maxLoad / minLoad <= 1.15, `expected balanced 4-shard LPT loads, got ${JSON.stringify(loads4)}`);

  // Direct helper parity + 3-shard partitioning completeness
  assert.deepEqual(partitionCliTestsLpt(all, 4), shards4);
  const shards3 = partitionCliTestsLpt(all, 3);
  assert.deepEqual(shards3.flat().sort(), [...all].sort());
  assert.ok(CLI_TEST_WEIGHTS_SEC['cli.test.ts'] > 30);

  // Invalid shard and concurrency arguments exit 1
  for (const badArgs of [
    ['--shard=0/4'],
    ['--shard=5/4'],
    ['--shard=1/0'],
    ['--shard=abc'],
    ['--shard=1/2/3'],
    ['--test-concurrency=0'],
    ['--test-concurrency=abc'],
  ]) {
    const res = spawnSync(process.execPath, [cliScript, '--list', ...badArgs], {
      cwd: repoRoot,
      encoding: 'utf8',
    });
    assert.notEqual(res.status, 0, `expected non-zero exit for ${badArgs.join(' ')}`);
  }
});

test('barocad test runner --shard=1/2 and 2/2 partition all 10 test files LPT-balanced, disjointly, and completely', () => {
  const repoRoot = resolve(import.meta.dirname, '..');
  const barocadScript = resolve(repoRoot, 'packages/barocss-barocad/scripts/test.mjs');
  const list = args => {
    const res = spawnSync(process.execPath, [barocadScript, '--list', ...args], {
      cwd: repoRoot,
      encoding: 'utf8',
    });
    assert.equal(res.status, 0, res.stderr);
    return res.stdout.trim().split('\n').filter(Boolean);
  };

  const all = list([]);
  assert.equal(all.length, 10, `expected 10 barocad test files, got ${all.length}`);

  const shards2 = [list(['--shard=1/2']), list(['--shard=2/2'])];
  assert.ok(shards2[0].length > 0 && shards2[1].length > 0);

  // Pairwise intersection === 0
  const set0 = new Set(shards2[0]);
  for (const name of shards2[1]) {
    assert.ok(!set0.has(name), `duplicate barocad test ${name} across shards 1 and 2`);
  }

  // Union === all 10 tests (0 dropped, 0 duplicated)
  const union2 = shards2.flat().sort();
  assert.equal(union2.length, all.length);
  assert.deepEqual(union2, [...all].sort());

  // Top 2 heaviest files lead distinct shards with near-equal LPT load (<= 5% skew)
  assert.equal(shards2[0][0], 'barocad-hardware-drive.test.ts');
  assert.equal(shards2[1][0], 'barocad-surface-detail.test.ts');
  const loads2 = shards2.map(s => s.reduce((acc, f) => acc + getBarocadTestWeight(f), 0));
  assert.ok(
    Math.max(...loads2) / Math.min(...loads2) <= 1.05,
    `expected balanced 2-shard barocad LPT loads, got ${JSON.stringify(loads2)}`,
  );
  assert.deepEqual(partitionBarocadTestsLpt(all, 2), shards2);
  assert.ok(BAROCAD_TEST_WEIGHTS_SEC['barocad-hardware-drive.test.ts'] > 60);

  // Invalid shard and concurrency arguments exit 1
  for (const badArgs of [
    ['--shard=0/2'],
    ['--shard=3/2'],
    ['--shard=1/0'],
    ['--shard=abc'],
    ['--test-concurrency=0'],
  ]) {
    const res = spawnSync(process.execPath, [barocadScript, '--list', ...badArgs], {
      cwd: repoRoot,
      encoding: 'utf8',
    });
    assert.notEqual(res.status, 0, `expected non-zero exit for ${badArgs.join(' ')}`);
  }

  // Symlinked entry-point invocation must still execute (never silently no-op on /tmp vs /private/tmp).
  const tmpDir = mkdtempSync(join(tmpdir(), 'ci-symlink-entry-'));
  try {
    const cliLink = join(tmpDir, 'cli-test-link.mjs');
    const barocadLink = join(tmpDir, 'barocad-test-link.mjs');
    symlinkSync(resolve(repoRoot, 'packages/barocss-cad-cli/scripts/test.mjs'), cliLink);
    symlinkSync(barocadScript, barocadLink);
    const cliRes = spawnSync(process.execPath, [cliLink, '--list', '--shard=1/4'], { cwd: repoRoot, encoding: 'utf8' });
    assert.equal(cliRes.status, 0, cliRes.stderr);
    assert.ok(cliRes.stdout.trim().split('\n').filter(Boolean).length > 0, 'symlinked cad-cli runner must emit tests');
    const barocadRes = spawnSync(process.execPath, [barocadLink, '--list', '--shard=1/2'], { cwd: repoRoot, encoding: 'utf8' });
    assert.equal(barocadRes.status, 0, barocadRes.stderr);
    assert.ok(barocadRes.stdout.trim().split('\n').filter(Boolean).length > 0, 'symlinked barocad runner must emit tests');
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
