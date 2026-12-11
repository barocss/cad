#!/usr/bin/env node
/**
 * Stage B standalone SDK-only repository exporter for `barocss/cad` (11 publishable MIT SDKs).
 *
 * Materializes a clean SDK-only workspace containing strictly the 11 MIT SDK packages
 * (zero `apps/`, zero private Studio packages: `barocss-cad-model`, `barocss-cad-worker`,
 * `barocss-cad-cli`, `barocss-studio-ui`), plus starter kits, release/build tooling, and
 * standalone SDK CI. Optionally packs all 11 MIT SDK `.tgz` tarballs for offline consumption
 * by `barocss/cad-studio` and `barocss/cad-cloud`.
 *
 * Usage:
 *   node scripts/export-sdk-repo.mjs --out /tmp/barocss-cad-sdk [--pack-tarballs /tmp/sdk-tarballs]
 */
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PUBLIC_SDKS } from './check-release-pack.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const IGNORED_SEGMENTS = Object.freeze([
  'node_modules',
  'dist',
  '.tsbuild',
  '.libbuild',
  '.turbo',
]);

const PRIVATE_STUDIO_DEV_DEPS = Object.freeze([
  '@barocss/cad-model',
  '@barocss/cad-worker',
  '@barocss/cad-cli',
  '@barocss/studio-ui',
]);

const SDK_SCRIPTS = Object.freeze([
  'scripts/build-library.mjs',
  'scripts/build-workspace-tsc.mjs',
  'scripts/check-deps.mjs',
  'scripts/check-deps-baseline.json',
  'scripts/check-release-pack.mjs',
  'scripts/check-release-pack.test.mjs',
  'scripts/release-notes.mjs',
  'scripts/release-notes.test.mjs',
  'scripts/ci-parallel.mjs',
]);

const SDK_ROOT_FILES = Object.freeze([
  'README.md',
  'LICENSE',
  'VERSIONING.md',
  'CHANGELOG.md',
  '.node-version',
  '.npmrc',
  'eslint.config.mjs',
]);

const SDK_GITIGNORE = `node_modules/
.tsbuild/
.libbuild/
packages/*/dist/
dist/
*.tgz
.DS_Store
`;

function shouldCopyEntry(srcPath) {
  const norm = srcPath.replace(/\\/g, '/');
  return !IGNORED_SEGMENTS.some(seg => norm.includes(`/${seg}/`) || norm.endsWith(`/${seg}`));
}

function buildSdkRootPackageJson(rootPkg) {
  const filteredDevDeps = {};
  for (const [name, spec] of Object.entries(rootPkg.devDependencies ?? {})) {
    if (PRIVATE_STUDIO_DEV_DEPS.includes(name)) continue;
    filteredDevDeps[name] = spec;
  }
  return {
    name: 'barocss-cad-sdk-workspace',
    private: true,
    packageManager: rootPkg.packageManager ?? 'pnpm@9.15.4',
    engines: rootPkg.engines ?? { node: '22.19.0' },
    scripts: {
      'build:library': 'node scripts/build-library.mjs',
      'type-check': 'pnpm -r --workspace-concurrency=4 run type-check',
      'check:deps': 'node scripts/check-deps.mjs --check --pkg @barocss/cad',
      'check:release': 'node scripts/check-release-pack.mjs',
      'check:release:pack': 'node scripts/check-release-pack.mjs --pack',
      'test:release-guards': 'node --test scripts/check-release-pack.test.mjs scripts/release-notes.test.mjs',
      'test:starters': 'node examples/starters/verify-starters.mjs',
    },
    devDependencies: filteredDevDeps,
    ...(rootPkg.pnpm ? { pnpm: rootPkg.pnpm } : {}),
  };
}

function buildSdkWorkflow() {
  return `name: BaroCSS CAD SDK CI

on:
  push:
    branches: [main]
  pull_request:
  workflow_dispatch:

permissions:
  contents: read

jobs:
  sdk-verify:
    runs-on: ubuntu-latest
    timeout-minutes: 20
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4
        with:
          version: 9.15.4
      - uses: actions/setup-node@v4
        with:
          node-version-file: .node-version
          cache: pnpm
      - run: pnpm install
      - run: pnpm test:release-guards
      - run: pnpm check:deps
      - run: pnpm build:library
      - run: pnpm check:release:pack
      - run: pnpm test:starters
      - run: pnpm --filter @barocss/cad test:api-smoke
      - run: pnpm --filter @barocss/cad-react test
      - run: pnpm --filter @barocss/physics test
`;
}

function sanitizePackageManifestForSdkOnly(pkgPath) {
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
  let changed = false;
  for (const field of ['devDependencies', 'optionalDependencies']) {
    if (!pkg[field]) continue;
    for (const dep of PRIVATE_STUDIO_DEV_DEPS) {
      if (dep in pkg[field]) {
        delete pkg[field][dep];
        changed = true;
      }
    }
  }
  if (changed) {
    writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf8');
  }
}

export function packPublicSdkTarballs(rootDir = ROOT, tarballDir) {
  if (!tarballDir) throw new Error('packPublicSdkTarballs requires tarballDir');
  const absTarballDir = resolve(tarballDir);
  mkdirSync(absTarballDir, { recursive: true });
  const packed = [];
  for (const relPath of PUBLIC_SDKS) {
    const pkgDir = resolve(rootDir, relPath);
    const out = execFileSync('pnpm', ['pack', '--pack-destination', absTarballDir], {
      cwd: pkgDir,
      encoding: 'utf8',
    }).trim();
    const tgzPath = out.split('\n').at(-1).trim();
    const pkg = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'));
    packed.push({ name: pkg.name, version: pkg.version, tarball: tgzPath });
  }
  return packed;
}

export function exportSdkRepo({ rootDir = ROOT, outDir, packTarballsDir } = {}) {
  if (!outDir) throw new Error('exportSdkRepo requires an explicit outDir');
  const absOut = resolve(outDir);
  const rootPkg = JSON.parse(readFileSync(join(rootDir, 'package.json'), 'utf8'));
  const cadPkg = JSON.parse(readFileSync(join(rootDir, 'packages/barocss-cad/package.json'), 'utf8'));

  rmSync(absOut, { recursive: true, force: true });
  mkdirSync(absOut, { recursive: true });

  for (const relPath of PUBLIC_SDKS) {
    const dst = join(absOut, relPath);
    cpSync(join(rootDir, relPath), dst, { recursive: true, filter: shouldCopyEntry });
    sanitizePackageManifestForSdkOnly(join(dst, 'package.json'));
  }

  const startersSrc = join(rootDir, 'examples/starters');
  if (existsSync(startersSrc)) {
    cpSync(startersSrc, join(absOut, 'examples/starters'), { recursive: true, filter: shouldCopyEntry });
  }

  for (const rel of SDK_SCRIPTS) {
    const src = join(rootDir, rel);
    if (!existsSync(src)) continue;
    mkdirSync(dirname(join(absOut, rel)), { recursive: true });
    cpSync(src, join(absOut, rel));
  }

  for (const rel of SDK_ROOT_FILES) {
    const src = join(rootDir, rel);
    if (existsSync(src)) cpSync(src, join(absOut, rel));
  }

  writeFileSync(join(absOut, 'package.json'), JSON.stringify(buildSdkRootPackageJson(rootPkg), null, 2) + '\n', 'utf8');
  writeFileSync(join(absOut, 'pnpm-workspace.yaml'), "packages:\n  - 'packages/*'\n", 'utf8');
  writeFileSync(join(absOut, '.gitignore'), SDK_GITIGNORE, 'utf8');

  const wfDir = join(absOut, '.github/workflows');
  mkdirSync(wfDir, { recursive: true });
  writeFileSync(join(wfDir, 'sdk-ci.yml'), buildSdkWorkflow(), 'utf8');
  const releaseWf = join(rootDir, '.github/workflows/release.yml');
  if (existsSync(releaseWf)) cpSync(releaseWf, join(wfDir, 'release.yml'));

  const tarballs = packTarballsDir ? packPublicSdkTarballs(rootDir, packTarballsDir) : [];

  return {
    outDir: absOut,
    sdkVersion: cadPkg.version,
    packageCount: PUBLIC_SDKS.length,
    tarballs,
  };
}

function main() {
  const args = process.argv.slice(2);
  const outIdx = args.indexOf('--out');
  const packIdx = args.indexOf('--pack-tarballs');
  const outDir = outIdx >= 0 && args[outIdx + 1] ? args[outIdx + 1] : '';
  const packTarballsDir = packIdx >= 0 && args[packIdx + 1] ? args[packIdx + 1] : undefined;

  if (!outDir) {
    console.error('Usage: node scripts/export-sdk-repo.mjs --out <dir> [--pack-tarballs <tarball-dir>]');
    process.exit(1);
  }

  const receipt = exportSdkRepo({ rootDir: ROOT, outDir, packTarballsDir });
  console.log(JSON.stringify({ status: 'OK', ...receipt }, null, 2));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
