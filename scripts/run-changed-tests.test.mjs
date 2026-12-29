import assert from 'node:assert/strict';
import test from 'node:test';
import { resolve } from 'node:path';
import { detectChangedFilesFromGitEnv, planChangedTestRuns, resolveCoveredPackagesFromEnv } from './run-changed-tests.mjs';

const FAKE_ROOT = '/repo';

function makeExists(existingPaths) {
  const normalized = new Set(existingPaths.map(p => resolve(FAKE_ROOT, p)));
  return p => normalized.has(resolve(p));
}

test('planChangedTestRuns returns empty array when no package test files changed or all were deleted', () => {
  assert.deepEqual(planChangedTestRuns([]), []);
  assert.deepEqual(
    planChangedTestRuns(
      [
        'AGENTS.md',
        'packages/barocss-cad/src/index.ts',
        'packages/barocss-cad/test/deleted-suite.test.mjs',
      ],
      { repoRoot: FAKE_ROOT, exists: makeExists(['packages/barocss-cad/scripts/test.mjs']) },
    ),
    [],
  );
});

test('planChangedTestRuns groups package tests by native runner (scripts/test.mjs, cad-react, gpu, viewer, interop, cad/tests)', () => {
  const existing = [
    'packages/barocss-cad/scripts/test.mjs',
    'packages/barocss-cad/test/rollover-fillet.test.mjs',
    'packages/barocss-cad/test/shell-resilient.test.mjs',
    'packages/barocss-cad/tests/step-healing-stress.test.mjs',
    'packages/barocss-cad-model/scripts/test.mjs',
    'packages/barocss-cad-model/test/flat-pattern-drawing-view-3859.test.ts',
    'packages/barocss-cad-react/scripts/test.mjs',
    'packages/barocss-cad-react/tests/sdk-controls.test.mjs',
    'packages/barocss-gpu/tests/viewer-core.test.mjs',
    'packages/barocss-viewer/tests/viewer-modular-subsystems.test.mjs',
    'packages/barocss-cad-interop/test/interop.test.mjs',
  ];

  const plans = planChangedTestRuns(
    [
      'packages/barocss-cad/test/shell-resilient.test.mjs',
      'packages/barocss-cad/test/rollover-fillet.test.mjs',
      'packages/barocss-cad/test/rollover-fillet.test.mjs', // duplicate
      'packages/barocss-cad/test/removed-test.test.mjs', // deleted
      'packages/barocss-cad/tests/step-healing-stress.test.mjs',
      'packages/barocss-cad-model/test/flat-pattern-drawing-view-3859.test.ts',
      'packages/barocss-cad-react/tests/sdk-controls.test.mjs',
      'packages/barocss-gpu/tests/viewer-core.test.mjs',
      'packages/barocss-viewer/tests/viewer-modular-subsystems.test.mjs',
      'packages/barocss-cad-interop/test/interop.test.mjs',
      'packages/barocss-cad/test/helpers/adversarial-fixtures.mjs', // helper, not a test file
    ],
    { repoRoot: FAKE_ROOT, exists: makeExists(existing), nodeBin: 'node' },
  );

  assert.equal(plans.length, 7);

  const byKey = new Map(plans.map(p => [`${p.pkgDir}:${p.files[0].split('/')[0]}`, p]));

  assert.deepEqual(byKey.get('barocss-cad:test')?.args, [
    'scripts/test.mjs',
    'rollover-fillet.test.mjs',
    'shell-resilient.test.mjs',
  ]);
  assert.deepEqual(byKey.get('barocss-cad:tests')?.args, [
    '--test',
    'tests/step-healing-stress.test.mjs',
  ]);
  assert.deepEqual(byKey.get('barocss-cad-model:test')?.args, [
    'scripts/test.mjs',
    'flat-pattern-drawing-view-3859.test.ts',
  ]);
  assert.deepEqual(byKey.get('barocss-cad-react:tests')?.args, [
    'scripts/test.mjs',
    'tests/sdk-controls.test.mjs',
  ]);
  assert.deepEqual(byKey.get('barocss-gpu:tests')?.args, [
    '--import',
    './tests/cad-dist.mjs',
    '--test',
    'tests/viewer-core.test.mjs',
  ]);
  assert.deepEqual(byKey.get('barocss-viewer:tests')?.args, [
    '--test',
    'tests/viewer-modular-subsystems.test.mjs',
  ]);
  const interopPlan = byKey.get('barocss-cad-interop:test');
  assert.deepEqual(interopPlan?.args, ['--test', 'test/interop.test.mjs']);
  assert.equal(interopPlan?.ensureDist?.filter, '@barocss/cad-interop');
});

test('detectChangedFilesFromGitEnv cleanly skips workflow_dispatch and zero-SHA pushes', () => {
  assert.deepEqual(detectChangedFilesFromGitEnv({ EVENT_NAME: 'workflow_dispatch' }), {
    files: [],
    skippedReason: 'workflow_dispatch',
  });
  assert.deepEqual(
    detectChangedFilesFromGitEnv({ EVENT_NAME: 'push', PUSH_BEFORE_SHA: '0000000000000000000000000000000000000000' }),
    { files: [], skippedReason: 'no-base-sha' },
  );
  assert.deepEqual(
    detectChangedFilesFromGitEnv({ EVENT_NAME: 'pull_request', PR_BASE_SHA: '' }),
    { files: [], skippedReason: 'no-base-sha' },
  );
});

test('planChangedTestRuns includes downstream barocss-cad-cli CAE tests when barocss-cad-cae changes (#5333)', () => {
  const existing = [
    'packages/barocss-cad-cli/scripts/test.mjs',
    'packages/barocss-cad-cli/test/fea-mesh-convergence.test.ts',
    'packages/barocss-cad-cli/test/mcp-cae-tools.test.ts',
  ];
  const plans = planChangedTestRuns(
    ['packages/barocss-cad-cae/src/fea/hex8-solver.ts'],
    { repoRoot: FAKE_ROOT, exists: makeExists(existing), nodeBin: 'node' },
  );
  assert.equal(plans.length, 1);
  assert.equal(plans[0].pkgDir, 'barocss-cad-cli');
  assert.deepEqual(plans[0].args, [
    'scripts/test.mjs',
    'fea-mesh-convergence.test.ts',
    'mcp-cae-tools.test.ts',
  ]);
});

test('planChangedTestRuns always includes sketch-operation-matrix.test.ts when barocss-cad-model/src/sketch/ changes', () => {
  const existing = [
    'packages/barocss-cad-model/scripts/test.mjs',
    'packages/barocss-cad-model/test/sketch-operation-matrix.test.ts',
  ];
  const plans = planChangedTestRuns(
    ['packages/barocss-cad-model/src/sketch/corner.ts'],
    { repoRoot: FAKE_ROOT, exists: makeExists(existing), nodeBin: 'node' },
  );
  assert.equal(plans.length, 1);
  assert.equal(plans[0].pkgDir, 'barocss-cad-model');
  assert.deepEqual(plans[0].args, [
    'scripts/test.mjs',
    'sketch-operation-matrix.test.ts',
  ]);
});

test('planChangedTestRuns skips packages already covered in full by AFFECTED_TEST_SUITES while keeping subset packages', () => {
  const existing = [
    'packages/barocss-barocad/scripts/test.mjs',
    'packages/barocss-barocad/test/barocad-compiler.test.ts',
    'packages/barocss-cad/scripts/test.mjs',
    'packages/barocss-cad/test/oriented-loft.test.mjs',
    'packages/barocss-cad-react/scripts/test.mjs',
    'packages/barocss-cad-react/test/assembly-dsl-4419.test.ts',
    'packages/barocss-viewer/tests/viewer-browser.test.mjs',
  ];
  const skipPackages = resolveCoveredPackagesFromEnv({
    EVENT_NAME: 'pull_request',
    AFFECTED_TEST_SUITES: 'cad-api-and-step,barocad,cad-react,viewer,ci-scripts',
  });
  assert.equal(skipPackages.has('barocss-barocad'), true);
  assert.equal(skipPackages.has('barocss-cad'), false);
  assert.equal(skipPackages.has('barocss-cad-react'), false);
  assert.equal(skipPackages.has('barocss-viewer'), false);

  const plans = planChangedTestRuns(
    [
      'packages/barocss-barocad/test/barocad-compiler.test.ts',
      'packages/barocss-cad/test/oriented-loft.test.mjs',
      'packages/barocss-cad-react/test/assembly-dsl-4419.test.ts',
      'packages/barocss-viewer/tests/viewer-browser.test.mjs',
    ],
    { repoRoot: FAKE_ROOT, exists: makeExists(existing), nodeBin: 'node', skipPackages },
  );
  assert.equal(plans.length, 3);
  assert.deepEqual(plans.map(p => p.pkgDir).sort(), ['barocss-cad', 'barocss-cad-react', 'barocss-viewer']);
});

test('resolveCoveredPackagesFromEnv marks barocss-cad-cli covered only when all 4 shards are active (preserves CAE reverse-dep tests)', () => {
  const fullCli = resolveCoveredPackagesFromEnv({
    EVENT_NAME: 'pull_request',
    AFFECTED_TEST_SUITES: 'cad-cli-1,cad-cli-2,cad-cli-3,cad-cli-4,ci-scripts',
  });
  assert.equal(fullCli.has('barocss-cad-cli'), true);

  const partialCli = resolveCoveredPackagesFromEnv({
    EVENT_NAME: 'pull_request',
    AFFECTED_TEST_SUITES: 'cad-cli-1,cad-cli-2,ci-scripts',
  });
  assert.equal(partialCli.has('barocss-cad-cli'), false);

  const caeOnly = resolveCoveredPackagesFromEnv({
    EVENT_NAME: 'pull_request',
    AFFECTED_TEST_SUITES: 'cad-separated-packages,ci-scripts',
  });
  assert.equal(caeOnly.has('barocss-cad-cli'), false);
});
