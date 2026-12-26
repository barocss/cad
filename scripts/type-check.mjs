/* eslint-disable no-console */
// Parallel DAG workspace type-checker with declaration boundaries, incremental .tsbuildinfo,
// and deterministic SHA-256 content-hash task caching (#1298, #2990).
//
// Why this exists:
// - Workspace packages export raw `./src/*.ts` for Vite, esbuild, apps/cad-viewer, and api-inventory.mjs.
// - Running `tsc --noEmit` independently in each package causes downstream packages (especially the 6 consumers
//   of `@barocss/cad-model` and 12 consumers of `@barocss/cad`) to re-parse and re-typecheck upstream `src/**/*.ts`
//   over and over.
// - This orchestrator emits `.d.ts` declarations for workspace libraries into `.tsbuild/types/<pkg>/` with
//   `--incremental` + `.tsbuildinfo` caching (keeping every package.json `exports` and IDE `tsconfig.json`
//   100% untouched), prunes stale `.d.ts` for deleted sources, skips spawning `tsc` when a task's content digest
//   (own source files + tsconfig + pnpm-lock + upstream emitted `.d.ts` bytes) is unchanged, and checks downstream
//   packages in parallel against the emitted `.d.ts` boundaries.
//
// Usage:
//   node scripts/type-check.mjs [--concurrency=N] [--clean] [--no-cache] [--tsc|--tsgo] [--model-tests-bench]
// Env:
//   BAROCSS_TYPECHECK_BIN=tsgo|tsc (default: tsgo; overridden by --tsc / --tsgo)
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { availableParallelism } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const TSBUILD_DIR = join(REPO_ROOT, '.tsbuild');
const CONFIGS_DIR = join(TSBUILD_DIR, 'configs');
const TYPES_DIR = join(TSBUILD_DIR, 'types');
const INFO_DIR = join(TSBUILD_DIR, 'info');

const DIGEST_VERSION = 'v1';
const SKIP_WALK_DIRS = new Set(['node_modules', 'dist', '.tsbuild', '.git']);
const PRUNE_CANDIDATE_EXTS = Object.freeze(['.ts', '.tsx', '.d.ts', '.mts', '.d.mts', '.cts', '.d.cts']);

const require = createRequire(join(REPO_ROOT, 'package.json'));
const TSC_BIN = require.resolve('typescript/bin/tsc');
const ts = require('typescript');

function resolveTsgoInfo() {
  try {
    const pkgPath = require.resolve('@typescript/native-preview/package.json');
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
    const relBin = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin?.tsgo;
    if (typeof relBin !== 'string') return null;
    const binPath = resolve(dirname(pkgPath), relBin);
    if (!existsSync(binPath)) return null;
    return { bin: binPath, version: String(pkg.version ?? 'unknown') };
  } catch {
    return null;
  }
}

const TSGO_INFO = resolveTsgoInfo();

const toPosix = p => (sep === '/' ? p : p.split(sep).join('/'));

/**
 * Workspace libraries that emit `.d.ts` declarations into `.tsbuild/types/<id>/`.
 * Ordered roughly by dependency tier; scheduling is driven by `deps` + critical-path priority.
 */
const LIBRARIES = Object.freeze([
  { id: 'barocss-cad', dir: 'packages/barocss-cad', tsconfig: 'tsconfig.json', deps: [] },
  { id: 'barocss-cad-solver', dir: 'packages/barocss-cad-solver', tsconfig: 'tsconfig.json', deps: ['barocss-cad'] },
  { id: 'barocss-cad-cae', dir: 'packages/barocss-cad-cae', tsconfig: 'tsconfig.json', deps: ['barocss-cad'] },
  { id: 'barocss-cad-frames', dir: 'packages/barocss-cad-frames', tsconfig: 'tsconfig.json', deps: ['barocss-cad'] },
  { id: 'barocss-cad-sheet', dir: 'packages/barocss-cad-sheet', tsconfig: 'tsconfig.json', deps: ['barocss-cad'] },
  { id: 'barocss-cad-parts', dir: 'packages/barocss-cad-parts', tsconfig: 'tsconfig.json', deps: ['barocss-cad'] },
  { id: 'barocss-cad-projection', dir: 'packages/barocss-cad-projection', tsconfig: 'tsconfig.json', deps: ['barocss-cad', 'barocss-cad-frames', 'barocss-cad-sheet', 'barocss-cad-parts', 'barocss-plugin-vcarve-text'] },
  { id: 'barocss-physics', dir: 'packages/barocss-physics', tsconfig: 'tsconfig.json', deps: ['barocss-cad'] },
  { id: 'barocss-gpu', dir: 'packages/barocss-gpu', tsconfig: 'tsconfig.json', deps: ['barocss-cad'] },
  { id: 'barocss-cad-interop', dir: 'packages/barocss-cad-interop', tsconfig: 'tsconfig.json', deps: ['barocss-cad', 'barocss-plugin-convergent-mesh'] },
  { id: 'barocss-viewer', dir: 'packages/barocss-viewer', tsconfig: 'tsconfig.json', deps: ['barocss-cad', 'barocss-cad-interop', 'barocss-gpu'] },
  { id: 'barocss-cad-react', dir: 'packages/barocss-cad-react', tsconfig: 'tsconfig.json', deps: ['barocss-cad', 'barocss-cad-projection', 'barocss-viewer'] },
  { id: 'barocss-cad-model', dir: 'packages/barocss-cad-model', tsconfig: 'tsconfig.src.json', deps: ['barocss-cad', 'barocss-cad-solver', 'barocss-cad-cae', 'barocss-cad-frames', 'barocss-cad-sheet', 'barocss-cad-parts', 'barocss-cad-interop', 'barocss-cad-projection', 'barocss-physics'] },
  { id: 'barocss-cad-drawing', dir: 'packages/barocss-cad-drawing', tsconfig: 'tsconfig.json', deps: ['barocss-cad', 'barocss-cad-interop', 'barocss-cad-projection', 'barocss-cad-model'] },
  { id: 'barocss-cad-agent', dir: 'packages/barocss-cad-agent', tsconfig: 'tsconfig.json', deps: ['barocss-cad', 'barocss-cad-model', 'barocss-cad-drawing'] },
  { id: 'barocss-barocad', dir: 'packages/barocss-barocad', tsconfig: 'tsconfig.json', deps: ['barocss-cad-model'] },
  { id: 'barocss-plugin-plm-streaming', dir: 'packages/barocss-plugin-plm-streaming', tsconfig: 'tsconfig.json', deps: ['barocss-cad'] },
  { id: 'barocss-plugin-ai-diff', dir: 'packages/barocss-plugin-ai-diff', tsconfig: 'tsconfig.json', deps: ['barocss-cad'] },
  { id: 'barocss-plugin-mold-plastics', dir: 'packages/barocss-plugin-mold-plastics', tsconfig: 'tsconfig.json', deps: ['barocss-cad'] },
  { id: 'barocss-plugin-convergent-mesh', dir: 'packages/barocss-plugin-convergent-mesh', tsconfig: 'tsconfig.json', deps: ['barocss-cad'] },
  { id: 'barocss-plugin-lattice-3mf', dir: 'packages/barocss-plugin-lattice-3mf', tsconfig: 'tsconfig.json', deps: ['barocss-cad'] },
  { id: 'barocss-plugin-vcarve-text', dir: 'packages/barocss-plugin-vcarve-text', tsconfig: 'tsconfig.json', deps: ['barocss-cad'] },
  { id: 'barocss-plugin-runtime', dir: 'packages/barocss-plugin-runtime', tsconfig: 'tsconfig.json', deps: ['barocss-cad-model'] },
]);

/**
 * Default leaf type-check tasks (`noEmit: true`) that consume emitted `.d.ts` from upstream libraries.
 */
const CHECKS = Object.freeze([
  { id: 'barocss-cad-cli', dir: 'packages/barocss-cad-cli', tsconfig: 'tsconfig.json', deps: ['barocss-cad', 'barocss-cad-solver', 'barocss-cad-cae', 'barocss-cad-projection', 'barocss-cad-model', 'barocss-cad-drawing', 'barocss-cad-agent', 'barocss-plugin-runtime', 'barocss-plugin-ai-diff', 'barocss-plugin-convergent-mesh', 'barocss-plugin-lattice-3mf', 'barocss-plugin-vcarve-text'] },
]);

const LIB_BY_ID = new Map(LIBRARIES.map(lib => [lib.id, lib]));

// Optional full model project covering tests, type contracts, and benchmarks.
const MODEL_TESTS_BENCH = Object.freeze({
  ...LIB_BY_ID.get('barocss-cad-model'),
  id: 'barocss-cad-model-tests',
  tsconfig: 'tsconfig.json',
  deps: [...LIB_BY_ID.get('barocss-cad-model').deps, 'barocss-plugin-convergent-mesh'],
  nodeArgs: Object.freeze(['--max-old-space-size=6144']),
});

function parseArgs(argv) {
  let clean = false;
  let noCache = false;
  let modelTestsBench = false;
  let compiler = (process.env.BAROCSS_TYPECHECK_BIN ?? '').trim().toLowerCase() || 'tsgo';
  let concurrency = process.env.TYPECHECK_CONCURRENCY ? Number(process.env.TYPECHECK_CONCURRENCY) : undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--clean') {
      clean = true;
    } else if (arg === '--no-cache') {
      noCache = true;
    } else if (arg === '--tsc') {
      compiler = 'tsc';
    } else if (arg === '--tsgo') {
      compiler = 'tsgo';
    } else if (arg === '--model-tests-bench') {
      modelTestsBench = true;
    } else if (arg.startsWith('--concurrency=')) {
      concurrency = Number(arg.slice('--concurrency='.length));
    } else if ((arg === '--concurrency' || arg === '-j') && i + 1 < argv.length) {
      concurrency = Number(argv[++i]);
    } else {
      console.error(`type-check: unknown argument "${arg}"`);
      process.exit(2);
    }
  }
  if (compiler !== 'tsgo' && compiler !== 'tsc') {
    console.error(`type-check: unsupported compiler "${compiler}" (expected "tsgo" or "tsc")`);
    process.exit(2);
  }
  if (compiler === 'tsgo' && !TSGO_INFO) {
    console.warn('type-check: @typescript/native-preview (tsgo) not found; falling back to tsc');
    compiler = 'tsc';
  }
  const effectiveConcurrency = Number.isInteger(concurrency) && concurrency > 0
    ? concurrency
    : Math.max(1, Math.min(4, availableParallelism()));
  return { clean, noCache, modelTestsBench, compiler, concurrency: effectiveConcurrency };
}

/** Recursively collect transitive upstream library IDs (excluding self). */
function transitiveDeps(deps) {
  const seen = new Set();
  const visit = id => {
    if (seen.has(id)) return;
    seen.add(id);
    const lib = LIB_BY_ID.get(id);
    if (lib) for (const d of lib.deps) visit(d);
  };
  for (const d of deps) visit(d);
  return [...seen].sort();
}

/** Strip JSON comments/trailing commas minimally using TypeScript's own config parser. */
function readTsConfigObject(filePath) {
  const raw = readFileSync(filePath, 'utf8');
  const parsed = ts.parseConfigFileTextToJson(filePath, raw);
  if (parsed.error) {
    throw new Error(`Failed to parse ${filePath}: ${ts.flattenDiagnosticMessageText(parsed.error.messageText, '\n')}`);
  }
  const cfg = parsed.config ?? {};
  if (typeof cfg.extends === 'string') {
    const parentPath = resolve(dirname(filePath), cfg.extends);
    const parent = readTsConfigObject(parentPath);
    return {
      ...parent,
      ...cfg,
      compilerOptions: {
        ...(parent.compilerOptions ?? {}),
        ...(cfg.compilerOptions ?? {}),
      },
    };
  }
  return cfg;
}

function collectTsConfigChain(filePath, out = []) {
  const abs = resolve(filePath);
  if (!existsSync(abs) || out.includes(abs)) return out;
  out.push(abs);
  const raw = readFileSync(abs, 'utf8');
  const parsed = ts.parseConfigFileTextToJson(abs, raw);
  const cfg = parsed.config ?? {};
  if (typeof cfg.extends === 'string') {
    collectTsConfigChain(resolve(dirname(abs), cfg.extends), out);
  }
  return out;
}

function relativePosix(fromDir, toPath) {
  const rel = toPosix(relative(fromDir, toPath));
  return rel.startsWith('.') ? rel : `./${rel}`;
}

/**
 * Build TypeScript `paths` entries mapping a library's `package.json` `exports` to its
 * emitted `.tsbuild/types/<id>/*.d.ts` files (while preserving JSON/sample asset exports).
 */
function buildLibraryPaths(lib, pathBaseDir) {
  const pkgRoot = join(REPO_ROOT, lib.dir);
  const manifest = JSON.parse(readFileSync(join(pkgRoot, 'package.json'), 'utf8'));
  const pkgName = manifest.name;
  const exportsField = manifest.exports ?? {};
  const typesRoot = join(TYPES_DIR, lib.id);
  const paths = {};

  for (const [subpath, entry] of Object.entries(exportsField)) {
    const rawTarget = typeof entry === 'string'
      ? entry
      : (entry?.types ?? entry?.import ?? entry?.default ?? null);
    if (typeof rawTarget !== 'string' || !rawTarget.startsWith('./')) continue;

    const spec = subpath === '.' ? pkgName : `${pkgName}/${subpath.slice(2)}`;
    if (rawTarget.startsWith('./src/')) {
      const inner = rawTarget.slice('./src/'.length);
      if (/\.(?:tsx?|mts|cts)$/.test(inner)) {
        const dtsInner = inner
          .replace(/\.mts$/, '.d.mts')
          .replace(/\.cts$/, '.d.cts')
          .replace(/\.tsx?$/, '.d.ts');
        if (subpath === './*' && dtsInner === '*.d.ts') {
          paths[spec] = [
            relativePosix(pathBaseDir, join(typesRoot, '*.d.ts')),
            relativePosix(pathBaseDir, join(typesRoot, '*/index.d.ts')),
          ];
        } else {
          paths[spec] = [relativePosix(pathBaseDir, join(typesRoot, dtsInner))];
        }
      } else {
        // Non-TS assets under src/ (e.g. `./*.json` -> `./src/*.json`).
        paths[spec] = [relativePosix(pathBaseDir, join(pkgRoot, rawTarget))];
      }
    } else {
      // Non-src assets (e.g. `./samples/*` -> `./samples/*`).
      paths[spec] = [relativePosix(pathBaseDir, join(pkgRoot, rawTarget))];
    }
  }
  return paths;
}

/** Remove emitted `.d.ts` files whose corresponding source file was deleted or renamed. */
function pruneStaleDeclarations(srcDir, typesDir) {
  if (!existsSync(typesDir)) return;
  const walk = dir => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (!entry.isFile()) continue;
      const rel = relative(typesDir, full);
      let stem = null;
      if (rel.endsWith('.d.ts')) stem = rel.slice(0, -'.d.ts'.length);
      else if (rel.endsWith('.d.mts')) stem = rel.slice(0, -'.d.mts'.length);
      else if (rel.endsWith('.d.cts')) stem = rel.slice(0, -'.d.cts'.length);
      if (stem === null) continue;
      if (!PRUNE_CANDIDATE_EXTS.some(ext => existsSync(join(srcDir, `${stem}${ext}`)))) {
        rmSync(full, { force: true });
      }
    }
  };
  walk(typesDir);
}

/** Write file only when contents changed so mtimes stay warm for incremental tsc. */
function writeIfChanged(filePath, content) {
  if (existsSync(filePath) && readFileSync(filePath, 'utf8') === content) return;
  writeFileSync(filePath, content, 'utf8');
}

function collectFilesRecursively(dir, filterFn = null, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_WALK_DIRS.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      collectFilesRecursively(full, filterFn, out);
    } else if (entry.isFile() && (!filterFn || filterFn(full, entry.name))) {
      out.push(full);
    }
  }
  return out;
}

function computeGlobalEnvHash(compiler) {
  const hash = createHash('sha256');
  const compilerVersion = compiler === 'tsgo' ? (TSGO_INFO?.version ?? 'unknown') : ts.version;
  hash.update(`version:${DIGEST_VERSION}\0compiler:${compiler}\0compilerVersion:${compilerVersion}\0ts:${ts.version}\0`);
  const lockPath = join(REPO_ROOT, 'pnpm-lock.yaml');
  if (existsSync(lockPath)) {
    hash.update('pnpm-lock.yaml\0');
    hash.update(readFileSync(lockPath));
    hash.update('\0');
  }
  return hash.digest('hex');
}

function computeLibraryOutputDigest(lib) {
  const typesDir = join(TYPES_DIR, lib.id);
  const files = collectFilesRecursively(typesDir).sort();
  if (files.length === 0) return null;
  const hash = createHash('sha256');
  for (const full of files) {
    hash.update(toPosix(relative(typesDir, full)));
    hash.update('\0');
    hash.update(readFileSync(full));
    hash.update('\0');
  }
  // Also include non-TS assets (e.g. JSON exports under src/) that downstream packages resolve directly.
  const srcJsonFiles = collectFilesRecursively(join(REPO_ROOT, lib.dir, 'src'), (_, name) => name.endsWith('.json')).sort();
  for (const full of srcJsonFiles) {
    hash.update(`asset:${toPosix(relative(REPO_ROOT, full))}\0`);
    hash.update(readFileSync(full));
    hash.update('\0');
  }
  return hash.digest('hex');
}

function computeTaskInputDigest(task, configPath, globalEnvHash, depOutputDigests) {
  const pkgRoot = join(REPO_ROOT, task.dir);
  const baseTsconfigPath = join(pkgRoot, task.tsconfig);
  const hash = createHash('sha256');
  hash.update(`env:${globalEnvHash}\0task:${task.taskKey}\0kind:${task.kind}\0`);

  // Config files (generated tsconfig, base tsconfig + extends chain, package.json)
  const configFiles = [
    configPath,
    join(pkgRoot, 'package.json'),
    ...collectTsConfigChain(baseTsconfigPath),
  ];
  for (const file of configFiles) {
    if (!existsSync(file)) continue;
    hash.update(`cfg:${toPosix(relative(REPO_ROOT, file))}\0`);
    hash.update(readFileSync(file));
    hash.update('\0');
  }

  // Exact TypeScript-resolved source file set for this project + any JSON assets in src/
  const rawBase = ts.parseConfigFileTextToJson(baseTsconfigPath, readFileSync(baseTsconfigPath, 'utf8'));
  const parsed = ts.parseJsonConfigFileContent(rawBase.config ?? {}, ts.sys, pkgRoot, undefined, baseTsconfigPath);
  const inputSet = new Set();
  for (const f of parsed.fileNames) {
    const abs = resolve(f);
    const rel = toPosix(relative(REPO_ROOT, abs));
    if (rel.includes('/node_modules/') || rel.startsWith('.tsbuild/')) continue;
    inputSet.add(abs);
  }
  for (const jsonFile of collectFilesRecursively(join(pkgRoot, 'src'), (_, name) => name.endsWith('.json'))) {
    inputSet.add(resolve(jsonFile));
  }

  const sortedInputs = [...inputSet].sort((a, b) => toPosix(relative(REPO_ROOT, a)).localeCompare(toPosix(relative(REPO_ROOT, b))));
  for (const file of sortedInputs) {
    if (!existsSync(file)) continue;
    hash.update(`src:${toPosix(relative(REPO_ROOT, file))}\0`);
    hash.update(readFileSync(file));
    hash.update('\0');
  }

  // Upstream transitive library declaration digests
  for (const depId of transitiveDeps(task.deps)) {
    const depDigest = depOutputDigests.get(depId);
    if (!depDigest) return null;
    hash.update(`dep:${depId}:${depDigest}\0`);
  }

  return hash.digest('hex');
}

function digestFilePath(taskKey) {
  return join(INFO_DIR, `${taskKey}.digest.json`);
}

function readSavedDigest(taskKey) {
  const path = digestFilePath(taskKey);
  if (!existsSync(path)) return null;
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8'));
    if (parsed?.version !== DIGEST_VERSION || typeof parsed.inputHash !== 'string') return null;
    return parsed;
  } catch {
    return null;
  }
}

function generateTaskConfig(task) {
  const pkgRoot = join(REPO_ROOT, task.dir);
  const baseTsconfigPath = join(pkgRoot, task.tsconfig);
  const baseCfg = readTsConfigObject(baseTsconfigPath);
  const baseOpts = baseCfg.compilerOptions ?? {};

  const hasBaseUrl = typeof baseOpts.baseUrl === 'string';
  const pathBaseDir = hasBaseUrl ? resolve(pkgRoot, baseOpts.baseUrl) : CONFIGS_DIR;

  const mergedPaths = {};
  if (baseOpts.paths && typeof baseOpts.paths === 'object') {
    for (const [key, targets] of Object.entries(baseOpts.paths)) {
      if (key === '@barocss' || key.startsWith('@barocss/')) continue;
      mergedPaths[key] = targets.map(t => relativePosix(pathBaseDir, resolve(hasBaseUrl ? pathBaseDir : pkgRoot, t)));
    }
  }

  for (const depId of transitiveDeps(task.deps)) {
    const depLib = LIB_BY_ID.get(depId);
    Object.assign(mergedPaths, buildLibraryPaths(depLib, pathBaseDir));
  }

  const compilerOptions = {
    incremental: true,
    tsBuildInfoFile: relativePosix(CONFIGS_DIR, join(INFO_DIR, `${task.taskKey}.tsbuildinfo`)),
  };

  if (hasBaseUrl) {
    compilerOptions.baseUrl = relativePosix(CONFIGS_DIR, pathBaseDir);
  }
  if (Object.keys(mergedPaths).length > 0) {
    compilerOptions.paths = mergedPaths;
  }

  if (task.kind === 'emit') {
    compilerOptions.noEmit = false;
    compilerOptions.declaration = true;
    compilerOptions.emitDeclarationOnly = true;
    compilerOptions.rootDir = relativePosix(CONFIGS_DIR, join(pkgRoot, 'src'));
    compilerOptions.outDir = relativePosix(CONFIGS_DIR, join(TYPES_DIR, task.id));
  } else {
    compilerOptions.noEmit = true;
    compilerOptions.declaration = false;
    compilerOptions.emitDeclarationOnly = false;
  }

  const config = {
    extends: relativePosix(CONFIGS_DIR, baseTsconfigPath),
    compilerOptions,
  };

  const configPath = join(CONFIGS_DIR, `${task.taskKey}.tsconfig.json`);
  writeIfChanged(configPath, JSON.stringify(config, null, 2) + '\n');
  return configPath;
}

function runCompiler(task, configPath, compiler) {
  return new Promise(resolvePromise => {
    const started = performance.now();
    const bin = compiler === 'tsgo' ? TSGO_INFO.bin : TSC_BIN;
    const nodeArgs = compiler === 'tsc' ? [...(task.nodeArgs ?? [])] : [];
    const child = spawn(process.execPath, [...nodeArgs, bin, '-p', configPath, '--pretty', 'false'], {
      cwd: REPO_ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', chunk => { output += chunk.toString(); });
    child.stderr.on('data', chunk => { output += chunk.toString(); });
    child.on('close', code => {
      resolvePromise({
        task,
        code: code ?? 1,
        durationMs: performance.now() - started,
        output: output.trim(),
      });
    });
  });
}

async function main() {
  const { clean, noCache, modelTestsBench, compiler, concurrency } = parseArgs(process.argv.slice(2));
  if (clean) {
    rmSync(TSBUILD_DIR, { recursive: true, force: true });
  }
  mkdirSync(CONFIGS_DIR, { recursive: true });
  mkdirSync(TYPES_DIR, { recursive: true });
  mkdirSync(INFO_DIR, { recursive: true });

  const checks = modelTestsBench ? [MODEL_TESTS_BENCH] : CHECKS;
  const libraries = modelTestsBench
    ? transitiveDeps(MODEL_TESTS_BENCH.deps).map(id => LIB_BY_ID.get(id))
    : LIBRARIES;
  const tasks = [
    ...libraries.map(lib => ({ ...lib, kind: 'emit', taskKey: `emit-${lib.id}`, depKeys: lib.deps.map(d => `emit-${d}`) })),
    ...checks.map(chk => ({ ...chk, kind: 'check', taskKey: `check-${chk.id}`, depKeys: chk.deps.map(d => `emit-${d}`) })),
  ];

  // Compute critical-path priority: tasks with more downstream dependents run first.
  const dependentsCount = new Map(tasks.map(t => [t.taskKey, 0]));
  const taskByKey = new Map(tasks.map(t => [t.taskKey, t]));
  for (const t of tasks) {
    const visited = new Set();
    const markAncestors = key => {
      for (const dep of taskByKey.get(key).depKeys) {
        if (visited.has(dep)) continue;
        visited.add(dep);
        dependentsCount.set(dep, (dependentsCount.get(dep) ?? 0) + 1);
        markAncestors(dep);
      }
    };
    markAncestors(t.taskKey);
  }

  for (const lib of libraries) {
    pruneStaleDeclarations(join(REPO_ROOT, lib.dir, 'src'), join(TYPES_DIR, lib.id));
  }

  const configPaths = new Map();
  for (const task of tasks) {
    configPaths.set(task.taskKey, generateTaskConfig(task));
  }

  const globalEnvHash = computeGlobalEnvHash(compiler);
  const depOutputDigests = new Map();

  const totalStarted = performance.now();
  const completed = new Set();
  const failed = [];
  const running = new Set();
  const pending = new Set(tasks.map(t => t.taskKey));
  let cacheHits = 0;

  const readyQueue = () => [...pending]
    .filter(key => taskByKey.get(key).depKeys.every(dep => completed.has(dep)))
    .sort((a, b) => {
      const diff = (dependentsCount.get(b) ?? 0) - (dependentsCount.get(a) ?? 0);
      return diff !== 0 ? diff : a.localeCompare(b);
    });

  console.log(`type-check: running ${tasks.length} tasks (compiler=${compiler}, concurrency=${concurrency}${noCache ? ', no-cache' : ''})`);

  await new Promise(resolveAll => {
    const schedule = () => {
      while (failed.length === 0) {
        let progressedSynchronously = false;
        for (const key of readyQueue()) {
          const task = taskByKey.get(key);
          const configPath = configPaths.get(key);
          const inputHash = computeTaskInputDigest(task, configPath, globalEnvHash, depOutputDigests);

          if (!noCache && inputHash) {
            const saved = readSavedDigest(task.taskKey);
            const buildInfoExists = existsSync(join(INFO_DIR, `${task.taskKey}.tsbuildinfo`));
            if (saved && saved.inputHash === inputHash && buildInfoExists) {
              if (task.kind === 'emit') {
                const currentOutputHash = computeLibraryOutputDigest(task);
                if (currentOutputHash && currentOutputHash === saved.outputHash) {
                  pending.delete(key);
                  completed.add(key);
                  depOutputDigests.set(task.id, currentOutputHash);
                  cacheHits++;
                  console.log(`  hit  ${task.taskKey.padEnd(30)} 0.0s`);
                  progressedSynchronously = true;
                  continue;
                }
              } else {
                pending.delete(key);
                completed.add(key);
                cacheHits++;
                console.log(`  hit  ${task.taskKey.padEnd(30)} 0.0s`);
                progressedSynchronously = true;
                continue;
              }
            }
          }

          if (running.size >= concurrency) continue;
          pending.delete(key);
          running.add(key);
          runCompiler(task, configPath, compiler).then(result => {
            running.delete(key);
            const secs = (result.durationMs / 1000).toFixed(1);
            if (result.code === 0) {
              completed.add(key);
              const outputHash = task.kind === 'emit' ? computeLibraryOutputDigest(task) : null;
              if (outputHash) {
                depOutputDigests.set(task.id, outputHash);
              }
              if (inputHash) {
                writeIfChanged(
                  digestFilePath(task.taskKey),
                  JSON.stringify({ version: DIGEST_VERSION, inputHash, outputHash }, null, 2) + '\n',
                );
              }
              console.log(`  ok   ${task.taskKey.padEnd(30)} ${secs}s`);
            } else {
              failed.push(result);
              console.error(`  FAIL ${task.taskKey.padEnd(30)} ${secs}s`);
              if (result.output) console.error(result.output);
            }
            schedule();
          });
        }
        if (!progressedSynchronously) break;
      }
      if (running.size === 0) resolveAll();
    };
    schedule();
  });

  const totalSecs = ((performance.now() - totalStarted) / 1000).toFixed(1);
  if (failed.length > 0) {
    console.error(`type-check: ${failed.length} task(s) failed in ${totalSecs}s`);
    process.exit(1);
  }
  if (completed.size !== tasks.length) {
    console.error(`type-check: completed ${completed.size}/${tasks.length} tasks (check DAG for cycles)`);
    process.exit(1);
  }
  console.log(`type-check: all ${tasks.length} tasks passed in ${totalSecs}s (${cacheHits} cached)`);
}

await main();
