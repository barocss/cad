/**
 * Pre-bundles shared @barocss/cad-react test entrypoints once outside the repo
 * and runs Node's built-in test runner against tests/*.test.mjs (or caller args).
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { prebundleTestEntries } from '../tests/compile.mjs';

const root = resolve(import.meta.dirname, '..');

const SHARED_LIVE_ENTRIES = Object.freeze([
  'src/compiler.ts',
  'src/dsl.ts',
  '../barocss-cad/src/index.ts',
  'src/sdk.ts',
  'tests/model-host-entry.ts',
  'src/index.ts',
  'src/adapter.ts',
  '../barocss-viewer/src/display-mesh.ts',
  'examples/connect-host.ts',
]);

const SHARED_STUB_ENTRIES = Object.freeze([
  'src/sdk.ts',
  'src/viewer.ts',
]);

const SHARED_EXAMPLE_RETRY_ENTRIES = Object.freeze([
  'examples/App.tsx',
  'examples/ProfileApp.tsx',
]);

function discoverAllTestFiles() {
  const testsDir = join(root, 'tests');
  return readdirSync(testsDir)
    .filter(name => name.endsWith('.test.mjs'))
    .sort()
    .map(name => join('tests', name));
}

function hasExplicitTestTargets(args) {
  return args.some(arg => !arg.startsWith('-') && (arg.endsWith('.mjs') || existsSync(resolve(root, arg))));
}

const cliArgs = process.argv.slice(2);
const testTargets = hasExplicitTestTargets(cliArgs) ? [] : discoverAllTestFiles();
const nodeArgs = ['--test', ...cliArgs, ...testTargets];

const usePrebundle = !process.env.BAROCSS_CAD_REACT_TEST_SOURCE_OVERLAY;
const cacheDir = usePrebundle ? mkdtempSync(join(tmpdir(), 'barocss-cad-react-prebundle-')) : null;

try {
  if (cacheDir) {
    await prebundleTestEntries(cacheDir, {
      liveEntries: SHARED_LIVE_ENTRIES,
      stubEntries: SHARED_STUB_ENTRIES,
      exampleRetryEntries: SHARED_EXAMPLE_RETRY_ENTRIES,
    });
  }

  const env = cacheDir
    ? { ...process.env, BAROCSS_CAD_REACT_TEST_CACHE_DIR: cacheDir }
    : process.env;

  const result = spawnSync(process.execPath, nodeArgs, {
    cwd: root,
    env,
    stdio: 'inherit',
  });

  if (result.error) {
    throw result.error;
  }
  if (result.signal) {
    process.stderr.write(`Test runner terminated by signal ${result.signal}\n`);
    process.exitCode = 1;
  } else {
    process.exitCode = result.status ?? 1;
  }
} finally {
  if (cacheDir) {
    rmSync(cacheDir, { recursive: true, force: true });
  }
}
