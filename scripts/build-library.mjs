/* eslint-disable no-console */
// Parallel DAG workspace library builder with deterministic SHA-256 content-hash caching (#2993).
//
// Why this exists:
// - `pnpm -r run build:library` rebuilds all 11 workspace libraries from scratch on every CI run (~60s),
//   even when a PR only changes apps/, barocss-cad-model/, docs/, tests/, or 1 leaf library.
// - This orchestrator hashes each library's inputs (TS/esbuild versions, pnpm-lock.yaml, build scripts,
//   package.json, tsconfig*.json, src/**, and transitive upstream dist/**/*.d.ts bytes) and verifies
//   its current dist/ contents against `.libbuild/<id>.digest.json`. Unchanged libraries skip in 0.0s.
//
// Usage:
//   node scripts/build-library.mjs [--concurrency=N] [--clean] [--no-cache]
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { availableParallelism } from 'node:os';
import { join, relative, resolve, sep } from 'node:path';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const CACHE_DIR = join(REPO_ROOT, '.libbuild');
const DIGEST_VERSION = 'v1';

const SKIP_WALK_DIRS = new Set(['node_modules', 'dist', '.tsbuild', '.libbuild', '.git']);
const GENERATED_SOURCE_BASENAMES = new Set(['provider-manifest.generated.ts']);
const SHARED_BUILD_SCRIPTS = Object.freeze([
  'scripts/build-library.mjs',
  'scripts/build-workspace-tsc.mjs',
]);

const LIBRARIES = Object.freeze([
  { id: 'barocss-cad', dir: 'packages/barocss-cad', deps: [] },
  { id: 'barocss-cad-solver', dir: 'packages/barocss-cad-solver', deps: ['barocss-cad'] },
  { id: 'barocss-cad-cae', dir: 'packages/barocss-cad-cae', deps: ['barocss-cad'] },
  { id: 'barocss-cad-frames', dir: 'packages/barocss-cad-frames', deps: ['barocss-cad'] },
  { id: 'barocss-cad-sheet', dir: 'packages/barocss-cad-sheet', deps: ['barocss-cad'] },
  { id: 'barocss-cad-parts', dir: 'packages/barocss-cad-parts', deps: ['barocss-cad'] },
  { id: 'barocss-cad-interop', dir: 'packages/barocss-cad-interop', deps: ['barocss-cad', 'barocss-plugin-convergent-mesh'] },
  { id: 'barocss-gpu', dir: 'packages/barocss-gpu', deps: ['barocss-cad'] },
  { id: 'barocss-physics', dir: 'packages/barocss-physics', deps: ['barocss-cad'] },
  { id: 'barocss-cad-projection', dir: 'packages/barocss-cad-projection', deps: ['barocss-cad', 'barocss-cad-frames', 'barocss-cad-sheet', 'barocss-cad-parts', 'barocss-plugin-vcarve-text'] },
  { id: 'barocss-viewer', dir: 'packages/barocss-viewer', deps: ['barocss-cad', 'barocss-cad-interop', 'barocss-gpu'] },
  { id: 'barocss-cad-react', dir: 'packages/barocss-cad-react', deps: ['barocss-cad', 'barocss-cad-projection', 'barocss-viewer'] },
  { id: 'barocss-cad-model', dir: 'packages/barocss-cad-model', deps: ['barocss-cad', 'barocss-cad-solver', 'barocss-cad-cae', 'barocss-cad-frames', 'barocss-cad-sheet', 'barocss-cad-parts', 'barocss-cad-interop', 'barocss-cad-projection', 'barocss-physics'] },
  { id: 'barocss-cad-drawing', dir: 'packages/barocss-cad-drawing', deps: ['barocss-cad', 'barocss-cad-interop', 'barocss-cad-projection', 'barocss-cad-model'] },
  { id: 'barocss-cad-agent', dir: 'packages/barocss-cad-agent', deps: ['barocss-cad', 'barocss-cad-model', 'barocss-cad-drawing'] },
  { id: 'barocss-plugin-runtime', dir: 'packages/barocss-plugin-runtime', deps: ['barocss-cad-model'] },
  { id: 'barocss-cad-cli', dir: 'packages/barocss-cad-cli', deps: ['barocss-cad', 'barocss-cad-solver', 'barocss-cad-cae', 'barocss-cad-projection', 'barocss-cad-model', 'barocss-cad-drawing', 'barocss-cad-agent', 'barocss-plugin-runtime', 'barocss-plugin-ai-diff', 'barocss-plugin-convergent-mesh', 'barocss-plugin-lattice-3mf', 'barocss-plugin-vcarve-text'] },
  { id: 'barocss-plugin-plm-streaming', dir: 'packages/barocss-plugin-plm-streaming', deps: ['barocss-cad'] },
  { id: 'barocss-plugin-ai-diff', dir: 'packages/barocss-plugin-ai-diff', deps: ['barocss-cad'] },
  { id: 'barocss-plugin-mold-plastics', dir: 'packages/barocss-plugin-mold-plastics', deps: ['barocss-cad'] },
  { id: 'barocss-plugin-convergent-mesh', dir: 'packages/barocss-plugin-convergent-mesh', deps: ['barocss-cad'] },
  { id: 'barocss-plugin-lattice-3mf', dir: 'packages/barocss-plugin-lattice-3mf', deps: ['barocss-cad'] },
  { id: 'barocss-plugin-vcarve-text', dir: 'packages/barocss-plugin-vcarve-text', deps: ['barocss-cad'] },
]);

const LIB_BY_ID = new Map(LIBRARIES.map(lib => [lib.id, lib]));

const require = createRequire(join(REPO_ROOT, 'package.json'));
const tsVersion = require('typescript/package.json').version;
const esbuildVersion = require('esbuild/package.json').version;

const toPosix = p => (sep === '/' ? p : p.split(sep).join('/'));

function parseArgs(argv) {
  let clean = false;
  let noCache = false;
  let concurrency = process.env.BUILD_LIBRARY_CONCURRENCY
    ? Number(process.env.BUILD_LIBRARY_CONCURRENCY)
    : undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--clean') {
      clean = true;
    } else if (arg === '--no-cache') {
      noCache = true;
    } else if (arg.startsWith('--concurrency=')) {
      concurrency = Number(arg.slice('--concurrency='.length));
    } else if ((arg === '--concurrency' || arg === '-j') && i + 1 < argv.length) {
      concurrency = Number(argv[++i]);
    } else {
      console.error(`build-library: unknown argument "${arg}"`);
      process.exit(2);
    }
  }
  const effectiveConcurrency = Number.isInteger(concurrency) && concurrency > 0
    ? concurrency
    : Math.max(1, Math.min(4, availableParallelism()));
  return { clean, noCache, concurrency: effectiveConcurrency };
}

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

function computeGlobalEnvHash() {
  const hash = createHash('sha256');
  hash.update(`version:${DIGEST_VERSION}\0ts:${tsVersion}\0esbuild:${esbuildVersion}\0`);
  for (const rel of ['pnpm-lock.yaml', ...SHARED_BUILD_SCRIPTS]) {
    const full = join(REPO_ROOT, rel);
    if (!existsSync(full)) continue;
    hash.update(`shared:${rel}\0`);
    hash.update(readFileSync(full));
    hash.update('\0');
  }
  return hash.digest('hex');
}

function computeDistDigests(lib) {
  const distDir = join(REPO_ROOT, lib.dir, 'dist');
  const allDistFiles = collectFilesRecursively(distDir).sort();
  if (allDistFiles.length === 0) return null;

  const distHash = createHash('sha256');
  const dtsHash = createHash('sha256');
  let dtsCount = 0;

  for (const full of allDistFiles) {
    const rel = toPosix(relative(distDir, full));
    const bytes = readFileSync(full);
    distHash.update(rel);
    distHash.update('\0');
    distHash.update(bytes);
    distHash.update('\0');
    if (rel.endsWith('.d.ts') || rel.endsWith('.d.mts') || rel.endsWith('.d.cts')) {
      dtsCount++;
      dtsHash.update(rel);
      dtsHash.update('\0');
      dtsHash.update(bytes);
      dtsHash.update('\0');
    }
  }

  return {
    distHash: distHash.digest('hex'),
    dtsHash: dtsCount > 0 ? dtsHash.digest('hex') : 'none',
  };
}

function computeLibraryInputHash(lib, globalEnvHash, depDtsDigests) {
  const pkgRoot = join(REPO_ROOT, lib.dir);
  const hash = createHash('sha256');
  hash.update(`env:${globalEnvHash}\0lib:${lib.id}\0`);

  const files = new Set();
  for (const entry of readdirSync(pkgRoot, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    if (
      entry.name === 'package.json'
      || (entry.name.startsWith('tsconfig') && entry.name.endsWith('.json'))
      || (entry.name.startsWith('build-') && entry.name.endsWith('.mjs'))
    ) {
      files.add(join(pkgRoot, entry.name));
    }
  }
  for (const full of collectFilesRecursively(join(pkgRoot, 'src'), (_, name) => !GENERATED_SOURCE_BASENAMES.has(name))) {
    files.add(full);
  }
  for (const full of collectFilesRecursively(join(pkgRoot, 'scripts'))) {
    files.add(full);
  }

  const sortedFiles = [...files].sort((a, b) => toPosix(relative(pkgRoot, a)).localeCompare(toPosix(relative(pkgRoot, b))));
  for (const full of sortedFiles) {
    hash.update(`file:${toPosix(relative(pkgRoot, full))}\0`);
    hash.update(readFileSync(full));
    hash.update('\0');
  }

  for (const depId of transitiveDeps(lib.deps)) {
    const depDts = depDtsDigests.get(depId);
    if (!depDts) return null;
    hash.update(`dep-dts:${depId}:${depDts}\0`);
  }

  return hash.digest('hex');
}

function digestPath(libId) {
  return join(CACHE_DIR, `${libId}.digest.json`);
}

function readSavedDigest(libId) {
  const file = digestPath(libId);
  if (!existsSync(file)) return null;
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    if (parsed?.version !== DIGEST_VERSION || typeof parsed.inputHash !== 'string' || typeof parsed.distHash !== 'string') {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function runPackageBuild(lib) {
  return new Promise(resolvePromise => {
    const started = performance.now();
    const child = spawn('pnpm', ['--dir', join(REPO_ROOT, lib.dir), 'run', 'build:library'], {
      cwd: REPO_ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: process.platform === 'win32',
    });
    let output = '';
    child.stdout.on('data', chunk => { output += chunk.toString(); });
    child.stderr.on('data', chunk => { output += chunk.toString(); });
    child.on('close', code => {
      resolvePromise({
        lib,
        code: code ?? 1,
        durationMs: performance.now() - started,
        output: output.trim(),
      });
    });
  });
}

async function main() {
  const { clean, noCache, concurrency } = parseArgs(process.argv.slice(2));
  if (clean) {
    rmSync(CACHE_DIR, { recursive: true, force: true });
    for (const lib of LIBRARIES) {
      rmSync(join(REPO_ROOT, lib.dir, 'dist'), { recursive: true, force: true });
    }
  }
  mkdirSync(CACHE_DIR, { recursive: true });

  const dependentsCount = new Map(LIBRARIES.map(lib => [lib.id, 0]));
  for (const lib of LIBRARIES) {
    for (const dep of transitiveDeps(lib.deps)) {
      dependentsCount.set(dep, (dependentsCount.get(dep) ?? 0) + 1);
    }
  }

  const globalEnvHash = computeGlobalEnvHash();
  const depDtsDigests = new Map();
  const completed = new Set();
  const running = new Set();
  const pending = new Set(LIBRARIES.map(lib => lib.id));
  const failed = [];
  let cacheHits = 0;

  const readyQueue = () => [...pending]
    .filter(id => LIB_BY_ID.get(id).deps.every(dep => completed.has(dep)))
    .sort((a, b) => {
      const diff = (dependentsCount.get(b) ?? 0) - (dependentsCount.get(a) ?? 0);
      return diff !== 0 ? diff : a.localeCompare(b);
    });

  const totalStarted = performance.now();
  console.log(`build-library: building ${LIBRARIES.length} libraries (concurrency=${concurrency}${noCache ? ', no-cache' : ''})`);

  await new Promise(resolveAll => {
    const schedule = () => {
      while (failed.length === 0) {
        let progressedSynchronously = false;
        for (const id of readyQueue()) {
          const lib = LIB_BY_ID.get(id);
          const inputHash = computeLibraryInputHash(lib, globalEnvHash, depDtsDigests);

          if (!noCache && inputHash) {
            const saved = readSavedDigest(id);
            if (saved && saved.inputHash === inputHash) {
              const currentDist = computeDistDigests(lib);
              if (currentDist && currentDist.distHash === saved.distHash) {
                pending.delete(id);
                completed.add(id);
                depDtsDigests.set(id, currentDist.dtsHash);
                cacheHits++;
                console.log(`  hit  ${id.padEnd(26)} 0.0s`);
                progressedSynchronously = true;
                continue;
              }
            }
          }

          if (running.size >= concurrency) continue;
          pending.delete(id);
          running.add(id);
          runPackageBuild(lib).then(result => {
            running.delete(id);
            const secs = (result.durationMs / 1000).toFixed(1);
            if (result.code === 0) {
              const distDigests = computeDistDigests(lib);
              if (!distDigests) {
                failed.push({
                  ...result,
                  code: 1,
                  output: `build:library succeeded for ${id} but produced an empty dist/ directory`,
                });
                console.error(`  FAIL ${id.padEnd(26)} ${secs}s (empty dist/)`);
              } else {
                completed.add(id);
                depDtsDigests.set(id, distDigests.dtsHash);
                if (inputHash) {
                  const content = JSON.stringify({
                    version: DIGEST_VERSION,
                    inputHash,
                    distHash: distDigests.distHash,
                    dtsHash: distDigests.dtsHash,
                  }, null, 2) + '\n';
                  const file = digestPath(id);
                  if (!existsSync(file) || readFileSync(file, 'utf8') !== content) {
                    writeFileSync(file, content, 'utf8');
                  }
                }
                console.log(`  ok   ${id.padEnd(26)} ${secs}s`);
              }
            } else {
              failed.push(result);
              console.error(`  FAIL ${id.padEnd(26)} ${secs}s`);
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
    console.error(`build-library: ${failed.length} library build(s) failed in ${totalSecs}s`);
    process.exit(1);
  }
  console.log(`build-library: all ${LIBRARIES.length} libraries ready in ${totalSecs}s (${cacheHits} cached)`);
}

await main();
