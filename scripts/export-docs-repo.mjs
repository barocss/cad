#!/usr/bin/env node
/**
 * Stage B standalone repository exporter for `barocss/cad-docs`.
 *
 * Materializes a self-contained, npm-consuming documentation + starter-kit repository
 * from `apps/library-docs/`, `examples/starters/`, and release governance docs so the
 * Docs / DevRel agent lane can operate on its own release cadence (triggered by SDK tags
 * via `repository_dispatch`) without blocking or burning kernel/studio CI runners.
 *
 * Usage:
 *   node scripts/export-docs-repo.mjs --out /tmp/barocss-cad-docs [--sdk-version 0.1.0]
 */
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const IGNORED_DOC_SEGMENTS = Object.freeze([
  '.vitepress/cache',
  '.vitepress/dist',
  'node_modules',
]);

const STANDALONE_COPY_FILES = Object.freeze([
  Object.freeze({ from: 'packages/barocss-cad/BENCHMARKS.md', to: 'BENCHMARKS.md' }),
  Object.freeze({ from: 'VERSIONING.md', to: 'VERSIONING.md' }),
  Object.freeze({ from: 'CHANGELOG.md', to: 'CHANGELOG.md' }),
  Object.freeze({ from: 'LICENSE', to: 'LICENSE' }),
]);

const STANDALONE_GITIGNORE = `node_modules/
docs/.vitepress/cache/
docs/.vitepress/dist/
dist/
.DS_Store
`;

function shouldCopyDocEntry(srcPath) {
  const norm = srcPath.replace(/\\/g, '/');
  return !IGNORED_DOC_SEGMENTS.some(seg => norm.includes(`/${seg}`) || norm.endsWith(seg));
}

const MIT_SDK_PACKAGES = Object.freeze([
  '@barocss/cad',
  '@barocss/cad-frames',
  '@barocss/cad-sheet',
  '@barocss/cad-parts',
  '@barocss/cad-cae',
  '@barocss/cad-interop',
  '@barocss/cad-projection',
  '@barocss/physics',
  '@barocss/gpu',
  '@barocss/viewer',
  '@barocss/cad-react',
]);

function sdkTarballUrl(baseUrl, pkgName, sdkVersion) {
  const cleanBase = baseUrl.replace(/\/+$/, '');
  const file = `${pkgName.replace(/^@/, '').replace(/\//g, '-')}-${sdkVersion}.tgz`;
  return `${cleanBase}/${file}`;
}

function buildSdkTarballOverrides(baseUrl, sdkVersion) {
  if (!baseUrl) return null;
  const overrides = {};
  for (const name of MIT_SDK_PACKAGES) {
    overrides[name] = sdkTarballUrl(baseUrl, name, sdkVersion);
  }
  return overrides;
}

function buildStandalonePackageJson(docsPkg, sdkVersion, sdkTarballsBaseUrl) {
  const overrides = buildSdkTarballOverrides(sdkTarballsBaseUrl, sdkVersion);
  const depSpec = name => (overrides ? overrides[name] : `^${sdkVersion}`);
  return {
    name: '@barocss/cad-docs',
    version: sdkVersion,
    private: true,
    type: 'module',
    license: 'MIT',
    description: 'Standalone documentation, 77 interactive visualizers, and starter kits for BaroCSS CAD SDKs',
    engines: { node: '>=22.0.0' },
    scripts: {
      dev: 'vitepress dev docs',
      build: 'vitepress build docs',
      preview: 'vitepress preview docs',
      'check:docs': 'node scripts/check-docs.mjs --standalone && node --test scripts/llms-links.test.mjs',
      'generate:llms': 'node scripts/generate-llms.mjs',
    },
    dependencies: {
      '@barocss/cad': depSpec('@barocss/cad'),
      '@barocss/cad-projection': depSpec('@barocss/cad-projection'),
      '@barocss/cad-react': depSpec('@barocss/cad-react'),
    },
    devDependencies: {
      ...(docsPkg.devDependencies ?? {}),
    },
    ...(overrides ? { pnpm: { overrides } } : {}),
  };
}

function buildStandaloneWorkflow() {
  return `name: Docs CI & SDK Release Sync

on:
  push:
    branches: [main]
  pull_request:
  repository_dispatch:
    types: [sdk-released]
  workflow_dispatch:
    inputs:
      sdk_version:
        description: 'Optional @barocss/* SDK version to verify against (e.g. 0.1.0)'
        required: false
        type: string

permissions:
  contents: read
  pages: write
  id-token: write

jobs:
  verify-and-build:
    runs-on: ubuntu-latest
    timeout-minutes: 15
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4
        with:
          version: 9.15.4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: pnpm
      - run: pnpm install
      - name: Verify docs links, standalone snapshots & /llms*.txt
        run: pnpm check:docs
      - name: Build VitePress documentation site
        run: pnpm build
`;
}

function buildStandaloneReadme(sdkVersion) {
  return `# BaroCSS CAD Documentation & Starter Kits (\`barocss/cad-docs\`)

Standalone MIT documentation site, AI-ready \`/llms*.txt\` corpus, and 3 killer reference starter kits consuming published npm \`@barocss/*@^${sdkVersion}\` packages.

## Quickstart

\`\`\`sh
pnpm install
pnpm check:docs
pnpm dev
\`\`\`

## Contents

- \`docs/\` — VitePress documentation, guides, and interactive algorithm visualizers
- \`starters/\` — 3 copy-pasteable starter kits (React 3D Product Configurator, DXF CNC Quoter, AI Code-to-STEP Agent Loop)
- \`BENCHMARKS.md\`, \`VERSIONING.md\`, \`CHANGELOG.md\` — Synchronized SDK release snapshots

## Release Sync

Automatically triggered via \`repository_dispatch\` (\`event_type: sdk-released\`) whenever [\`barocss/cad\`](https://github.com/barocss/cad) publishes a new SemVer release tag.
`;
}

export function exportDocsRepo({ rootDir = ROOT, outDir, sdkVersion, sdkTarballsBaseUrl } = {}) {
  if (!outDir) throw new Error('exportDocsRepo requires an explicit outDir');
  const absOut = resolve(outDir);
  const cadPkg = JSON.parse(readFileSync(join(rootDir, 'packages/barocss-cad/package.json'), 'utf8'));
  const docsPkg = JSON.parse(readFileSync(join(rootDir, 'apps/library-docs/package.json'), 'utf8'));
  const resolvedVersion = sdkVersion || cadPkg.version;
  if (!resolvedVersion || resolvedVersion === '0.0.0') {
    throw new Error(`Refusing to export standalone docs repo against invalid SDK version "${resolvedVersion}"`);
  }

  rmSync(absOut, { recursive: true, force: true });
  mkdirSync(absOut, { recursive: true });

  cpSync(join(rootDir, 'apps/library-docs/docs'), join(absOut, 'docs'), {
    recursive: true,
    filter: shouldCopyDocEntry,
  });
  cpSync(join(rootDir, 'apps/library-docs/scripts'), join(absOut, 'scripts'), { recursive: true });
  cpSync(join(rootDir, 'apps/library-docs/samples'), join(absOut, 'samples'), { recursive: true });

  const startersSrc = join(rootDir, 'examples/starters');
  if (existsSync(startersSrc)) {
    cpSync(startersSrc, join(absOut, 'starters'), { recursive: true });
  }

  for (const item of STANDALONE_COPY_FILES) {
    const src = join(rootDir, item.from);
    if (existsSync(src)) cpSync(src, join(absOut, item.to));
  }

  const pkgJsonPath = join(absOut, 'package.json');
  writeFileSync(
    pkgJsonPath,
    JSON.stringify(buildStandalonePackageJson(docsPkg, resolvedVersion, sdkTarballsBaseUrl), null, 2) + '\n',
    'utf8',
  );
  writeFileSync(join(absOut, '.gitignore'), STANDALONE_GITIGNORE, 'utf8');
  writeFileSync(join(absOut, 'README.md'), buildStandaloneReadme(resolvedVersion), 'utf8');

  const workflowDir = join(absOut, '.github/workflows');
  mkdirSync(workflowDir, { recursive: true });
  const workflowPath = join(workflowDir, 'docs-ci.yml');
  writeFileSync(workflowPath, buildStandaloneWorkflow(), 'utf8');

  return {
    outDir: absOut,
    sdkVersion: resolvedVersion,
    pkgJsonPath,
    workflowPath,
  };
}

function main() {
  const args = process.argv.slice(2);
  const outIdx = args.indexOf('--out');
  const verIdx = args.indexOf('--sdk-version');
  const urlIdx = args.indexOf('--sdk-tarballs-base-url');
  const outDir = outIdx >= 0 && args[outIdx + 1] ? args[outIdx + 1] : '';
  const sdkVersion = verIdx >= 0 && args[verIdx + 1] ? args[verIdx + 1] : undefined;
  const sdkTarballsBaseUrl = urlIdx >= 0 && args[urlIdx + 1] ? args[urlIdx + 1] : undefined;

  if (!outDir) {
    console.error('Usage: node scripts/export-docs-repo.mjs --out <dir> [--sdk-version 0.1.0] [--sdk-tarballs-base-url <url>]');
    process.exit(1);
  }

  const receipt = exportDocsRepo({ rootDir: ROOT, outDir, sdkVersion, sdkTarballsBaseUrl });
  console.log(JSON.stringify({ status: 'OK', ...receipt }, null, 2));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
