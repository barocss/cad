/**
 * Runs `tsc` for a workspace package's `build:library` while mapping already-built
 * workspace dependencies (`@barocss/*`) to their emitted `dist/*.d.ts` boundaries.
 *
 * This avoids re-parsing and re-type-checking upstream `src/*.ts` graphs (such as
 * `@barocss/cad`) over and over during `pnpm -r run build:library`, while preserving
 * bare `@barocss/*` specifiers in emitted declarations and falling back gracefully
 * if an upstream `dist/` has not been built yet.
 *
 * Usage (from a package directory):
 *   node ../../scripts/build-workspace-tsc.mjs [--tsconfig tsconfig.json] [--clean-dist] [--tsc|--tsgo]
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve, sep } from 'node:path';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const PACKAGES_DIR = join(REPO_ROOT, 'packages');
const require = createRequire(join(REPO_ROOT, 'package.json'));
const TSC_BIN = require.resolve('typescript/bin/tsc');
const ts = require('typescript');

function resolveTsgoBin() {
  try {
    const pkgPath = require.resolve('@typescript/native-preview/package.json');
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
    const relBin = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin?.tsgo;
    if (typeof relBin !== 'string') return null;
    const binPath = resolve(dirname(pkgPath), relBin);
    return existsSync(binPath) ? binPath : null;
  } catch {
    return null;
  }
}

const TSGO_BIN = resolveTsgoBin();

const toPosix = p => (sep === '/' ? p : p.split(sep).join('/'));

function relativePosix(fromDir, toPath) {
  const rel = toPosix(relative(fromDir, toPath));
  return rel.startsWith('.') ? rel : `./${rel}`;
}

function parseArgs(argv) {
  let tsconfig = 'tsconfig.json';
  let cleanDist = false;
  let compiler = (process.env.BAROCSS_TYPECHECK_BIN ?? '').trim().toLowerCase() || 'tsgo';
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--tsconfig' && i + 1 < argv.length) {
      tsconfig = argv[++i];
    } else if (arg.startsWith('--tsconfig=')) {
      tsconfig = arg.slice('--tsconfig='.length);
    } else if (arg === '--clean-dist') {
      cleanDist = true;
    } else if (arg === '--tsc') {
      compiler = 'tsc';
    } else if (arg === '--tsgo') {
      compiler = 'tsgo';
    } else {
      throw new Error(`build-workspace-tsc: unknown argument "${arg}"`);
    }
  }
  if (compiler !== 'tsgo' && compiler !== 'tsc') {
    throw new Error(`build-workspace-tsc: unsupported compiler "${compiler}" (expected "tsgo" or "tsc")`);
  }
  if (compiler === 'tsgo' && !TSGO_BIN) {
    compiler = 'tsc';
  }
  return { tsconfig, cleanDist, compiler };
}

function readTsConfigMerged(filePath) {
  const raw = readFileSync(filePath, 'utf8');
  const parsed = ts.parseConfigFileTextToJson(filePath, raw);
  if (parsed.error) {
    throw new Error(`Failed to parse ${filePath}: ${ts.flattenDiagnosticMessageText(parsed.error.messageText, '\n')}`);
  }
  const cfg = parsed.config ?? {};
  if (typeof cfg.extends === 'string') {
    const parentPath = resolve(dirname(filePath), cfg.extends);
    const parent = readTsConfigMerged(parentPath);
    const merged = {
      ...parent,
      ...cfg,
      compilerOptions: {
        ...(parent.compilerOptions ?? {}),
        ...(cfg.compilerOptions ?? {}),
      },
    };
    delete merged.extends;
    return merged;
  }
  return cfg;
}

function discoverWorkspacePackages() {
  const map = new Map();
  for (const entry of readdirSync(PACKAGES_DIR, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const pkgDir = join(PACKAGES_DIR, entry.name);
    const manifestPath = join(pkgDir, 'package.json');
    if (!existsSync(manifestPath)) continue;
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    if (typeof manifest.name === 'string') {
      map.set(manifest.name, { dir: pkgDir, manifest });
    }
  }
  return map;
}

function collectTransitiveWorkspaceDeps(pkgName, workspacePackages) {
  const seen = new Set();
  const visit = name => {
    const entry = workspacePackages.get(name);
    if (!entry) return;
    const depGroups = [entry.manifest.dependencies, entry.manifest.peerDependencies];
    for (const group of depGroups) {
      if (!group || typeof group !== 'object') continue;
      for (const depName of Object.keys(group)) {
        if (depName === pkgName || seen.has(depName) || !workspacePackages.has(depName)) continue;
        seen.add(depName);
        visit(depName);
      }
    }
  };
  visit(pkgName);
  return [...seen].sort();
}

function buildDistDeclarationPaths(pkgEntry, baseDir) {
  const { dir, manifest } = pkgEntry;
  const pkgName = manifest.name;
  const exportsField = manifest.publishConfig?.exports ?? manifest.exports ?? {};
  const paths = {};

  for (const [subpath, target] of Object.entries(exportsField)) {
    const rawTypes = typeof target === 'string'
      ? target
      : (target?.types ?? null);
    if (typeof rawTypes !== 'string' || !rawTypes.startsWith('./dist/')) continue;
    const spec = subpath === '.' ? pkgName : `${pkgName}/${subpath.slice(2)}`;
    if (rawTypes.includes('*')) {
      if (subpath === './*' && rawTypes === './dist/*.d.ts') {
        const distDir = resolve(dir, 'dist');
        if (existsSync(distDir)) {
          paths[spec] = [
            relativePosix(baseDir, join(distDir, '*.d.ts')),
            relativePosix(baseDir, join(distDir, '*/index.d.ts')),
          ];
        }
      }
      continue;
    }
    const absTarget = resolve(dir, rawTypes);
    if (!existsSync(absTarget)) continue;
    paths[spec] = [relativePosix(baseDir, absTarget)];
  }
  return paths;
}

function main() {
  const { tsconfig, cleanDist, compiler } = parseArgs(process.argv.slice(2));
  const pkgRoot = process.cwd();
  const manifest = JSON.parse(readFileSync(join(pkgRoot, 'package.json'), 'utf8'));
  const workspacePackages = discoverWorkspacePackages();
  const depNames = collectTransitiveWorkspaceDeps(manifest.name, workspacePackages);

  const configPath = resolve(pkgRoot, tsconfig);
  const config = readTsConfigMerged(configPath);
  config.compilerOptions = { ...(config.compilerOptions ?? {}) };

  const baseDir = typeof config.compilerOptions.baseUrl === 'string'
    ? resolve(pkgRoot, config.compilerOptions.baseUrl)
    : pkgRoot;

  const mergedPaths = { ...(config.compilerOptions.paths ?? {}) };
  for (const depName of depNames) {
    Object.assign(mergedPaths, buildDistDeclarationPaths(workspacePackages.get(depName), baseDir));
  }

  if (Object.keys(mergedPaths).length > 0) {
    config.compilerOptions.paths = mergedPaths;
  }

  if (cleanDist) {
    rmSync(resolve(pkgRoot, config.compilerOptions.outDir ?? 'dist'), { recursive: true, force: true });
  }

  const tempConfig = resolve(pkgRoot, '.build-tsconfig.json');
  writeFileSync(tempConfig, JSON.stringify(config, null, 2));

  const hasHeapLimit = /--max-old-space-size(?:=|\s)/.test(process.env.NODE_OPTIONS ?? '')
    || process.execArgv.some(arg => arg.startsWith('--max-old-space-size'));
  const compilerArgs = compiler === 'tsgo'
    ? [TSGO_BIN, '-p', tempConfig]
    : (hasHeapLimit
      ? [TSC_BIN, '-p', tempConfig]
      : ['--max-old-space-size=4096', TSC_BIN, '-p', tempConfig]);

  try {
    const result = spawnSync(process.execPath, compilerArgs, {
      cwd: pkgRoot,
      stdio: 'inherit',
    });
    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1;
  } finally {
    rmSync(tempConfig, { force: true });
  }
}

main();
