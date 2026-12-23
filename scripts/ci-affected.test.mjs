import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ALL_TEST_SUITES,
  classifyChangedFiles,
  isAnTTOnlyChange,
  isPureReleaseBumpCommit,
  isReleaseBumpAllowedFile,
  parsePureSemverBumpFileDiff,
  resolveCiLanes,
  selectAffectedTestSuites,
  shouldRunInteropWorldReader,
} from './ci-affected.mjs';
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
    ['cad-react', 'viewer', 'ci-scripts'],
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
