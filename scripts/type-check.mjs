/* eslint-disable no-console */
// Parallel DAG workspace type-checker with declaration boundaries and incremental .tsbuildinfo caching (#1298).
//
// Why this exists:
// - Workspace packages export raw `./src/*.ts` for Vite, esbuild, apps/cad-viewer, and api-inventory.mjs.
// - Running `tsc --noEmit` independently in each package causes downstream packages (especially the 6 consumers
//   of `@barocss/cad-model` and 12 consumers of `@barocss/cad`) to re-parse and re-typecheck upstream `src/**/*.ts`
//   over and over.
// - This orchestrator emits `.d.ts` declarations for workspace libraries into `.tsbuild/types/<pkg>/` with
//   `--incremental` + `.tsbuildinfo` caching (keeping every package.json `exports` and IDE `tsconfig.json`
//   100% untouched), prunes stale `.d.ts` for deleted sources, and checks downstream packages in parallel
//   against the emitted `.d.ts` boundaries.
//
// Usage:
//   node scripts/type-check.mjs [--concurrency=N] [--clean] [--model-tests-bench]
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { availableParallelism } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const TSBUILD_DIR = join(REPO_ROOT, '.tsbuild');
const CONFIGS_DIR = join(TSBUILD_DIR, 'configs');
const TYPES_DIR = join(TSBUILD_DIR, 'types');
const INFO_DIR = join(TSBUILD_DIR, 'info');

const require = createRequire(join(REPO_ROOT, 'package.json'));
const TSC_BIN = require.resolve('typescript/bin/tsc');

const toPosix = p => (sep === '/' ? p : p.split(sep).join('/'));

/**
 * Workspace libraries that emit `.d.ts` declarations into `.tsbuild/types/<id>/`.
 * Ordered roughly by dependency tier; scheduling is driven by `deps` + critical-path priority.
 */
const LIBRARIES = [
  { id: 'barocss-cad', dir: 'packages/barocss-cad', tsconfig: 'tsconfig.json', deps: [] },
  { id: 'barocss-cad-cae', dir: 'packages/barocss-cad-cae', tsconfig: 'tsconfig.json', deps: ['barocss-cad'] },
  { id: 'barocss-cad-frames', dir: 'packages/barocss-cad-frames', tsconfig: 'tsconfig.json', deps: ['barocss-cad'] },
  { id: 'barocss-cad-sheet', dir: 'packages/barocss-cad-sheet', tsconfig: 'tsconfig.json', deps: ['barocss-cad'] },
  { id: 'barocss-cad-parts', dir: 'packages/barocss-cad-parts', tsconfig: 'tsconfig.json', deps: ['barocss-cad'] },
  { id: 'barocss-studio-ui', dir: 'packages/barocss-studio-ui', tsconfig: 'tsconfig.json', deps: [] },
  { id: 'barocss-cad-projection', dir: 'packages/barocss-cad-projection', tsconfig: 'tsconfig.json', deps: ['barocss-cad', 'barocss-cad-frames', 'barocss-cad-sheet', 'barocss-cad-parts'] },
  { id: 'barocss-physics', dir: 'packages/barocss-physics', tsconfig: 'tsconfig.json', deps: ['barocss-cad'] },
  { id: 'barocss-gpu', dir: 'packages/barocss-gpu', tsconfig: 'tsconfig.json', deps: ['barocss-cad'] },
  { id: 'barocss-cad-interop', dir: 'packages/barocss-cad-interop', tsconfig: 'tsconfig.json', deps: ['barocss-cad'] },
  { id: 'barocss-viewer', dir: 'packages/barocss-viewer', tsconfig: 'tsconfig.json', deps: ['barocss-cad', 'barocss-cad-interop', 'barocss-gpu'] },
  { id: 'barocss-cad-model', dir: 'packages/barocss-cad-model', tsconfig: 'tsconfig.src.json', deps: ['barocss-cad', 'barocss-cad-cae', 'barocss-cad-frames', 'barocss-cad-sheet', 'barocss-cad-parts', 'barocss-cad-interop', 'barocss-cad-projection', 'barocss-physics'] },
  { id: 'barocss-cad-worker', dir: 'packages/barocss-cad-worker', tsconfig: 'tsconfig.json', deps: ['barocss-cad', 'barocss-cad-model'] },
  { id: 'barocss-cad-react', dir: 'packages/barocss-cad-react', tsconfig: 'tsconfig.json', deps: ['barocss-cad', 'barocss-cad-model', 'barocss-cad-projection', 'barocss-cad-worker', 'barocss-viewer'] },
];

/**
 * Default leaf/app type-check tasks (`noEmit: true`) that consume emitted `.d.ts` from upstream libraries.
 */
const CHECKS = [
  { id: 'barocss-cad-cli', dir: 'packages/barocss-cad-cli', tsconfig: 'tsconfig.json', deps: ['barocss-cad', 'barocss-cad-model'] },
  { id: 'cad-studio', dir: 'apps/cad-studio', tsconfig: 'tsconfig.json', deps: ['barocss-cad', 'barocss-cad-cae', 'barocss-cad-frames', 'barocss-cad-sheet', 'barocss-cad-parts', 'barocss-cad-interop', 'barocss-cad-model', 'barocss-cad-worker', 'barocss-gpu', 'barocss-studio-ui'] },
  { id: 'casual-studio', dir: 'apps/casual-studio', tsconfig: 'tsconfig.json', deps: ['barocss-cad-model', 'barocss-cad-worker'] },
  { id: 'cad-viewer', dir: 'apps/cad-viewer', tsconfig: 'tsconfig.json', deps: ['barocss-cad', 'barocss-cad-model', 'barocss-cad-projection', 'barocss-cad-react', 'barocss-viewer', 'barocss-cad-interop', 'barocss-gpu', 'barocss-studio-ui'] },
];

const LIB_BY_ID = new Map(LIBRARIES.map(lib => [lib.id, lib]));

// The optional full model project keeps tests, type contracts and benchmarks in one program.
const MODEL_TESTS_BENCH = {
  ...LIB_BY_ID.get('barocss-cad-model'),
  id: 'barocss-cad-model-tests',
  tsconfig: 'tsconfig.json',
  nodeArgs: ['--max-old-space-size=6144'],
};

function parseArgs(argv) {
  let clean = false;
  let modelTestsBench = false;
  let concurrency = process.env.TYPECHECK_CONCURRENCY ? Number(process.env.TYPECHECK_CONCURRENCY) : undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--clean') {
      clean = true;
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
  const effectiveConcurrency = Number.isInteger(concurrency) && concurrency > 0
    ? concurrency
    : Math.max(1, Math.min(4, availableParallelism()));
  return { clean, modelTestsBench, concurrency: effectiveConcurrency };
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
  const ts = require('typescript');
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
      const candidates = [
        `${stem}.ts`,
        `${stem}.tsx`,
        `${stem}.d.ts`,
        `${stem}.mts`,
        `${stem}.d.mts`,
        `${stem}.cts`,
        `${stem}.d.cts`,
      ];
      if (!candidates.some(c => existsSync(join(srcDir, c)))) {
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

function runTsc(task, configPath) {
  return new Promise(resolvePromise => {
    const started = performance.now();
    const child = spawn(process.execPath, [...(task.nodeArgs ?? []), TSC_BIN, '-p', configPath, '--pretty', 'false'], {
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
  const { clean, concurrency, modelTestsBench } = parseArgs(process.argv.slice(2));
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

  const totalStarted = performance.now();
  const completed = new Set();
  const failed = [];
  const running = new Set();
  const pending = new Set(tasks.map(t => t.taskKey));

  const readyQueue = () => [...pending]
    .filter(key => taskByKey.get(key).depKeys.every(dep => completed.has(dep)))
    .sort((a, b) => {
      const diff = (dependentsCount.get(b) ?? 0) - (dependentsCount.get(a) ?? 0);
      return diff !== 0 ? diff : a.localeCompare(b);
    });

  console.log(`type-check: running ${tasks.length} tasks (concurrency=${concurrency})`);

  await new Promise(resolveAll => {
    const schedule = () => {
      if (failed.length === 0) {
        for (const key of readyQueue()) {
          if (running.size >= concurrency) break;
          pending.delete(key);
          running.add(key);
          const task = taskByKey.get(key);
          runTsc(task, configPaths.get(key)).then(result => {
            running.delete(key);
            const secs = (result.durationMs / 1000).toFixed(1);
            if (result.code === 0) {
              completed.add(key);
              console.log(`  ok   ${task.taskKey.padEnd(30)} ${secs}s`);
            } else {
              failed.push(result);
              console.error(`  FAIL ${task.taskKey.padEnd(30)} ${secs}s`);
              if (result.output) console.error(result.output);
            }
            schedule();
          });
        }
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
  console.log(`type-check: all ${tasks.length} tasks passed in ${totalSecs}s`);
}

await main();
