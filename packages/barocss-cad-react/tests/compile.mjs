import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
} from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL('../', import.meta.url));
const repo = realpathSync(resolve(root, '../..'));

const OVERLAY_ALLOWED_SOURCES = Object.freeze(
  ['src/model-host.ts', 'src/viewer.ts'].map(path => realpathSync(resolve(root, path))),
);
const LIVE_SUBDIR = 'live';
const STUB_SUBDIR = 'stub';
const EXAMPLE_RETRY_SUBDIR = 'example-retry';
const STUB_VIEWER_LOAD_RESULT = Object.freeze({
  contents: [
    'export function createViewer(){throw new Error("No GPU calls in this controlled sink test");}',
    'export function createUniversalViewer(){throw new Error("No GPU calls in this controlled sink test");}',
    'export function renderDisplayMeshesSvg(input, opts = {}){const w = opts.width ?? 480; const h = opts.height ?? 360; const id = input?.bodies?.[0]?.bodyId ?? "body"; return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" data-viewer-fallback="svg"><g data-body-id="${id}"></g></svg>`;}',
    'export { createDefaultSixDofConfig, mergeSixDofConfig, resetSixDofAxes, restoreDefaultSixDofConfig } from "./viewer-navigation.ts";',
    'export { createSixDofNavigationController } from "./six-dof-input.ts";',
    'export { resolvePreferredRendererBackend } from "./cpu-renderer.ts";',
  ].join('\n'),
  loader: 'js',
  resolveDir: resolve(root, '../barocss-viewer/src'),
});
const EXAMPLE_RETRY_VIEWER_LOAD_RESULT = Object.freeze({
  contents: 'export const ExistingViewerHost={create:canvas=>globalThis.__cadExampleRetrySink.create(canvas)};',
  loader: 'js',
});
const EXAMPLE_RETRY_LOADERS = Object.freeze({ '.css': 'empty' });

const moduleCache = new Map();
let processCacheDir = null;

function outsideWorktree(path) {
  const value = resolve(path);
  if (value === repo || value.startsWith(`${repo}/`)) {
    throw new Error('Test source overlays and receipts must stay outside the worktree');
  }
  return value;
}

function sourceOverlay() {
  const manifest = process.env.BAROCSS_CAD_REACT_TEST_SOURCE_OVERLAY;
  if (!manifest) return null;
  const input = JSON.parse(readFileSync(outsideWorktree(realpathSync(manifest)), 'utf8'));
  const source = realpathSync(input.source);
  const file = outsideWorktree(realpathSync(input.file));
  if (!OVERLAY_ALLOWED_SOURCES.includes(source)) {
    throw new Error('Only ModelHost or ExistingViewerHost source can be overlaid');
  }
  const trace = process.env.BAROCSS_CAD_REACT_TEST_SOURCE_OVERLAY_TRACE;
  return {
    source,
    file,
    contents: readFileSync(file, 'utf8'),
    trace: trace
      ? outsideWorktree(resolve(realpathSync(resolve(trace, '..')), trace.split('/').at(-1)))
      : null,
  };
}

function createSourcePlugin({ overlay = null, stubViewer = false } = {}) {
  return {
    name: 'existing-react-singleton',
    setup(pluginBuild) {
      if (overlay) {
        pluginBuild.onLoad({ filter: /[\\/](?:model-host|viewer)\.ts$/ }, args => {
          if (realpathSync(args.path) !== overlay.source) return;
          if (overlay.trace) {
            appendFileSync(
              overlay.trace,
              JSON.stringify({ source: overlay.source, file: overlay.file }) + '\n',
            );
          }
          return { contents: overlay.contents, loader: 'ts', resolveDir: resolve(overlay.source, '..') };
        });
      }
      pluginBuild.onResolve({ filter: /^@barocss\/cad$/ }, () => ({
        path: resolve(root, '../barocss-cad/src/index.ts'),
      }));
      pluginBuild.onResolve({ filter: /^@barocss\/cad\/api$/ }, () => ({
        path: resolve(root, '../barocss-cad/src/api/index.ts'),
      }));
      pluginBuild.onResolve({ filter: /^@barocss\/cad-projection$/ }, () => ({
        path: resolve(root, '../barocss-cad-projection/src/index.ts'),
      }));
      pluginBuild.onResolve({ filter: /^@barocss\/cad-projection\/pdf$/ }, () => ({
        path: resolve(root, '../barocss-cad-projection/src/pdf.ts'),
      }));
      pluginBuild.onResolve({ filter: /^@barocss\/cad-projection\/dxf$/ }, () => ({
        path: resolve(root, '../barocss-cad-projection/src/dxf.ts'),
      }));
      pluginBuild.onResolve({ filter: /^@barocss\/cad-model\/(.+)$/ }, args => ({
        path: resolve(root, '../barocss-cad-model/src', `${args.path.slice('@barocss/cad-model/'.length)}.ts`),
      }));
      pluginBuild.onResolve({ filter: /^react(?:\/.*)?$/ }, args => ({
        path: require.resolve(args.path),
        external: true,
      }));
      if (stubViewer) {
        pluginBuild.onResolve({ filter: /^@barocss\/viewer$/ }, () => ({
          path: 'viewer-factory',
          namespace: 'test',
        }));
        pluginBuild.onLoad({ filter: /.*/, namespace: 'test' }, () => STUB_VIEWER_LOAD_RESULT);
      }
    },
  };
}

function createExampleRetryPlugin() {
  return {
    name: 'actual-example-controlled-viewer',
    setup(builder) {
      builder.onResolve({ filter: /^@barocss\/cad-model\/(.+)$/ }, args => ({
        path: resolve(root, '../barocss-cad-model/src', `${args.path.slice('@barocss/cad-model/'.length)}.ts`),
      }));
      builder.onResolve({ filter: /^react(?:\/.*)?$/ }, args => ({
        path: require.resolve(args.path),
        external: true,
      }));
      builder.onResolve({ filter: /^\.\.\/src\/viewer\.js$/ }, () => ({
        path: 'controlled-existing-viewer',
        namespace: 'test',
      }));
      builder.onLoad({ filter: /.*/, namespace: 'test' }, () => EXAMPLE_RETRY_VIEWER_LOAD_RESULT);
    },
  };
}

function bundleStem(entry) {
  const resolved = resolve(root, entry);
  return createHash('sha256').update(resolved).digest('hex').slice(0, 16);
}

function entryPointsMap(entries) {
  const map = {};
  for (const entry of entries) {
    map[bundleStem(entry)] = resolve(root, entry);
  }
  return map;
}

function ensureProcessCacheDir() {
  if (!processCacheDir) {
    processCacheDir = mkdtempSync(join(tmpdir(), 'barocss-cad-react-test-cache-'));
    const dir = processCacheDir;
    process.once('exit', () => {
      rmSync(dir, { recursive: true, force: true });
    });
  }
  return processCacheDir;
}

function findPrebundledFile(subdir, entry) {
  const envDir = process.env.BAROCSS_CAD_REACT_TEST_CACHE_DIR;
  if (!envDir) return null;
  const safeDir = outsideWorktree(realpathSync(envDir));
  const candidate = join(safeDir, subdir, `${bundleStem(entry)}.mjs`);
  return existsSync(candidate) ? candidate : null;
}

/**
 * Pre-bundle shared test entrypoints once per test run into a temporary directory
 * outside the repository, using esbuild code-splitting so shared workspace chunks
 * (such as @barocss/cad) are bundled and parsed only once per process.
 */
export async function prebundleTestEntries(
  cacheDir,
  { liveEntries = [], stubEntries = [], exampleRetryEntries = [] } = {},
) {
  const safeDir = outsideWorktree(realpathSync(cacheDir));
  const tasks = [];
  if (liveEntries.length > 0) {
    tasks.push(
      build({
        entryPoints: entryPointsMap(liveEntries),
        outdir: join(safeDir, LIVE_SUBDIR),
        outExtension: { '.js': '.mjs' },
        bundle: true,
        splitting: true,
        format: 'esm',
        platform: 'node',
        target: 'es2022',
        logLevel: 'silent',
        plugins: [createSourcePlugin({ stubViewer: false })],
      }),
    );
  }
  if (stubEntries.length > 0) {
    tasks.push(
      build({
        entryPoints: entryPointsMap(stubEntries),
        outdir: join(safeDir, STUB_SUBDIR),
        outExtension: { '.js': '.mjs' },
        bundle: true,
        splitting: true,
        format: 'esm',
        platform: 'node',
        target: 'es2022',
        logLevel: 'silent',
        plugins: [createSourcePlugin({ stubViewer: true })],
      }),
    );
  }
  if (exampleRetryEntries.length > 0) {
    tasks.push(
      build({
        entryPoints: entryPointsMap(exampleRetryEntries),
        outdir: join(safeDir, EXAMPLE_RETRY_SUBDIR),
        outExtension: { '.js': '.mjs' },
        bundle: true,
        splitting: true,
        format: 'esm',
        platform: 'node',
        target: 'es2022',
        logLevel: 'silent',
        loader: EXAMPLE_RETRY_LOADERS,
        plugins: [createExampleRetryPlugin()],
      }),
    );
  }
  await Promise.all(tasks);
}

/** Build only on an explicit test run; generated bytes stay outside the repository. */
export async function loadSource(t, entry, { stubViewer = false } = {}) {
  const overlay = sourceOverlay();
  if (overlay) {
    const temp = await mkdtemp(join(tmpdir(), 'barocss-cad-react-test-'));
    t.after(() => rm(temp, { recursive: true, force: true }));
    const out = join(temp, 'entry.mjs');
    await build({
      entryPoints: [resolve(root, entry)],
      outfile: out,
      bundle: true,
      format: 'esm',
      platform: 'node',
      target: 'es2022',
      logLevel: 'silent',
      plugins: [createSourcePlugin({ overlay, stubViewer })],
    });
    return import(pathToFileURL(out).href);
  }

  const subdir = stubViewer ? STUB_SUBDIR : LIVE_SUBDIR;
  const cacheKey = `${subdir}:${resolve(root, entry)}`;
  const cached = moduleCache.get(cacheKey);
  if (cached) return cached;

  const promise = (async () => {
    const prebundled = findPrebundledFile(subdir, entry);
    if (prebundled) {
      return import(pathToFileURL(prebundled).href);
    }
    const out = join(ensureProcessCacheDir(), `${subdir}-${bundleStem(entry)}.mjs`);
    await build({
      entryPoints: [resolve(root, entry)],
      outfile: out,
      bundle: true,
      format: 'esm',
      platform: 'node',
      target: 'es2022',
      logLevel: 'silent',
      plugins: [createSourcePlugin({ stubViewer })],
    });
    return import(pathToFileURL(out).href);
  })();

  moduleCache.set(cacheKey, promise);
  promise.catch(() => {
    if (moduleCache.get(cacheKey) === promise) {
      moduleCache.delete(cacheKey);
    }
  });
  return promise;
}

/** Load compiled example App/ProfileApp with controlled viewer stub, reusing pre-bundled cache. */
export async function loadExampleRetryApp(profile = false) {
  const entry = profile ? 'examples/ProfileApp.tsx' : 'examples/App.tsx';
  const cacheKey = `${EXAMPLE_RETRY_SUBDIR}:${resolve(root, entry)}`;
  const cached = moduleCache.get(cacheKey);
  if (cached) return cached;

  const promise = (async () => {
    const prebundled = findPrebundledFile(EXAMPLE_RETRY_SUBDIR, entry);
    if (prebundled) {
      return import(pathToFileURL(prebundled).href);
    }
    const out = join(ensureProcessCacheDir(), `${EXAMPLE_RETRY_SUBDIR}-${bundleStem(entry)}.mjs`);
    await build({
      entryPoints: [resolve(root, entry)],
      outfile: out,
      bundle: true,
      format: 'esm',
      platform: 'node',
      target: 'es2022',
      logLevel: 'silent',
      loader: EXAMPLE_RETRY_LOADERS,
      plugins: [createExampleRetryPlugin()],
    });
    return import(pathToFileURL(out).href);
  })();

  moduleCache.set(cacheKey, promise);
  promise.catch(() => {
    if (moduleCache.get(cacheKey) === promise) {
      moduleCache.delete(cacheKey);
    }
  });
  return promise;
}
