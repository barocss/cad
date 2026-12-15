import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyChangedFiles } from './ci-affected.mjs';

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
