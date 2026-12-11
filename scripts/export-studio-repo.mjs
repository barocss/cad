#!/usr/bin/env node
/**
 * Stage B standalone repository exporter for `barocss/cad-studio`.
 *
 * Materializes a self-contained, MIT-SDK-consuming Studio product monorepo containing:
 *   - Apps: `apps/cad-studio`, `apps/cad-viewer`, `apps/casual-studio`, `apps/cad-desktop`
 *   - Studio-domain packages: `packages/barocss-studio-ui`, `packages/barocss-cad-model`,
 *     `packages/barocss-cad-worker`, `packages/barocss-cad-cli`
 *   - Tooling & CI: `eslint.config.mjs`, `scripts/check-studio-ui.mjs`, `.github/workflows/studio-ci.yml`
 *
 * All 11 publishable MIT SDK packages (`@barocss/cad`, `@barocss/viewer`, `@barocss/gpu`, etc.)
 * are rewritten from `workspace:*` to `^<sdk-version>` (or local `file:<tarball>` when
 * `--sdk-tarballs-dir` is supplied for pre-publish offline end-to-end verification).
 *
 * Usage:
 *   node scripts/export-studio-repo.mjs --out /tmp/barocss-cad-studio [--sdk-version 0.1.0] [--sdk-tarballs-dir /tmp/sdk-tarballs]
 */
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export const MIT_SDK_PACKAGES = Object.freeze([
  '@barocss/cad',
  '@barocss/cad-projection',
  '@barocss/cad-interop',
  '@barocss/cad-react',
  '@barocss/viewer',
  '@barocss/gpu',
  '@barocss/cad-frames',
  '@barocss/cad-sheet',
  '@barocss/cad-parts',
  '@barocss/cad-cae',
  '@barocss/physics',
]);

const MIT_SDK_SET = new Set(MIT_SDK_PACKAGES);

export const STUDIO_WORKSPACE_APPS = Object.freeze([
  'apps/cad-studio',
  'apps/cad-viewer',
  'apps/casual-studio',
  'apps/cad-desktop',
]);

export const STUDIO_WORKSPACE_PACKAGES = Object.freeze([
  'packages/barocss-studio-ui',
  'packages/barocss-cad-model',
  'packages/barocss-cad-worker',
  'packages/barocss-cad-cli',
]);

const STUDIO_ROOT_COPY_FILES = Object.freeze([
  Object.freeze({ from: 'eslint.config.mjs', to: 'eslint.config.mjs' }),
  Object.freeze({ from: 'scripts/check-studio-ui.mjs', to: 'scripts/check-studio-ui.mjs' }),
  Object.freeze({ from: 'LICENSE', to: 'LICENSE' }),
  Object.freeze({ from: 'VERSIONING.md', to: 'VERSIONING.md' }),
]);

const IGNORED_SEGMENTS = Object.freeze([
  'node_modules',
  'dist',
  '.tsbuild',
  '.vite',
  'target',
  'handover',
]);

const DEP_SECTIONS = Object.freeze(['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']);

const STANDALONE_PNPM_WORKSPACE = `packages:
  - 'apps/*'
  - 'packages/*'
`;

const STANDALONE_GITIGNORE = `node_modules/
dist/
.tsbuild/
.vite/
apps/cad-desktop/src-tauri/target/
apps/cad-desktop/src-tauri/binaries/
*.tsbuildinfo
.DS_Store
`;

function shouldCopyEntry(srcPath) {
  const norm = srcPath.replace(/\\/g, '/');
  const parts = norm.split('/');
  return !parts.some(part => IGNORED_SEGMENTS.includes(part));
}

function sdkTarballPrefix(pkgName) {
  return pkgName.replace(/^@/, '').replace(/\//g, '-') + '-';
}

function resolveSdkTarballs(sdkTarballsDir, sdkTarballsBaseUrl, sdkVersion) {
  if (sdkTarballsBaseUrl) {
    const cleanBase = sdkTarballsBaseUrl.replace(/\/+$/, '');
    const map = new Map();
    for (const pkgName of MIT_SDK_PACKAGES) {
      map.set(pkgName, `${cleanBase}/${sdkTarballPrefix(pkgName)}${sdkVersion}.tgz`);
    }
    return map;
  }
  if (!sdkTarballsDir) return null;
  const absDir = resolve(sdkTarballsDir);
  if (!existsSync(absDir)) {
    throw new Error(`SDK tarballs directory does not exist: ${absDir}`);
  }
  const files = readdirSync(absDir).filter(f => f.endsWith('.tgz')).sort();
  const map = new Map();
  for (const pkgName of MIT_SDK_PACKAGES) {
    const prefix = sdkTarballPrefix(pkgName);
    const match = files.find(f => f.startsWith(prefix));
    if (match) {
      map.set(pkgName, `file:${join(absDir, match)}`);
    }
  }
  return map;
}

function rewriteManifestForStandalone(manifest, sdkVersion, tarballMap) {
  const next = structuredClone(manifest);
  let rewrittenCount = 0;

  for (const section of DEP_SECTIONS) {
    const table = next[section];
    if (!table || typeof table !== 'object') continue;
    for (const [depName, spec] of Object.entries(table)) {
      if (!MIT_SDK_SET.has(depName)) continue;
      if (typeof spec === 'string' && spec.startsWith('workspace:')) {
        table[depName] = tarballMap?.get(depName) ?? `^${sdkVersion}`;
        rewrittenCount += 1;
      }
    }
  }

  if (next.repository && typeof next.repository === 'object' && typeof next.repository.url === 'string') {
    next.repository.url = next.repository.url.replace('github.com/barocss/cad.git', 'github.com/barocss/cad-studio.git');
  }

  return { manifest: next, rewrittenCount };
}

function buildStandaloneRootPackageJson(rootPkg, sdkVersion, tarballMap) {
  const rootOverrides = { ...(rootPkg.pnpm?.overrides ?? {}) };
  if (tarballMap) {
    for (const [pkgName, fileSpec] of tarballMap.entries()) {
      rootOverrides[pkgName] = fileSpec;
    }
  }

  return {
    name: 'barocss-cad-studio-workspace',
    private: true,
    version: sdkVersion,
    packageManager: rootPkg.packageManager ?? 'pnpm@9.15.4',
    engines: rootPkg.engines ?? { node: '22.19.0' },
    scripts: {
      dev: 'pnpm --filter @barocss/cad-studio-app dev',
      'dev:casual': 'pnpm --filter @barocss/casual-studio-app dev',
      'dev:viewer': 'pnpm --filter @barocss/cad-viewer-app dev',
      build: 'pnpm --filter @barocss/cad-studio-app build',
      'build:casual': 'pnpm --filter @barocss/casual-studio-app build',
      'build:viewer': 'pnpm --filter @barocss/cad-viewer-app check:build',
      'build:viewer:static': 'pnpm --filter @barocss/cad-viewer-app build',
      'type-check': 'pnpm -r --workspace-concurrency=4 run type-check',
      lint: 'pnpm -r run lint',
      'check:ui': 'node scripts/check-studio-ui.mjs',
      'barocss-cad': 'node packages/barocss-cad-cli/bin/barocss-cad.mjs',
    },
    devDependencies: {
      ...(rootPkg.devDependencies ?? {}),
    },
    pnpm: {
      overrides: rootOverrides,
    },
  };
}

function buildStandaloneWorkflow() {
  return `name: Studio CI & SDK Release Sync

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

jobs:
  verify-and-build:
    runs-on: ubuntu-latest
    timeout-minutes: 20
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
      - name: Check Precision Graphite & Cobalt UI guardrails
        run: pnpm check:ui
      - name: Type-check Studio apps & packages
        env:
          NODE_OPTIONS: --max-old-space-size=6144
        run: pnpm type-check
      - name: Build CAD Studio production bundle
        run: pnpm --filter @barocss/cad-studio-app exec vite build
      - name: Build CAD Viewer & Casual Studio
        run: pnpm build:viewer && pnpm build:casual
`;
}

function buildStandaloneReadme(sdkVersion) {
  return `# BaroCSS CAD Studio (\`barocss/cad-studio\`)

Standalone product application monorepo for BaroCSS CAD Studio, CAD Viewer, Casual Studio, and CAD Desktop consuming published MIT SDK packages (\`@barocss/*@^${sdkVersion}\`) from [\`barocss/cad\`](https://github.com/barocss/cad).

## Quickstart

\`\`\`sh
pnpm install
pnpm check:ui
pnpm dev
\`\`\`

## Workspace Layout

- \`apps/cad-studio\` — Flagship web CAD Studio (\`@barocss/cad-studio-app\`)
- \`apps/cad-viewer\` — Lightweight 3D/drawing review viewer (\`@barocss/cad-viewer-app\`)
- \`apps/casual-studio\` — Guided parametric studio (\`@barocss/casual-studio-app\`)
- \`apps/cad-desktop\` — Tauri v2 desktop wrapper + sidecar (\`@barocss/cad-desktop\`)
- \`packages/barocss-studio-ui\` — Precision Graphite & Cobalt UI component library
- \`packages/barocss-cad-model\` — Parametric document graph, history, commands, and domain models
- \`packages/barocss-cad-worker\` — Web Worker CAD evaluation & analysis lanes
- \`packages/barocss-cad-cli\` — Headless CLI & stdio MCP server (\`barocss-cad\`)

## Release Sync

Automatically notified via \`repository_dispatch\` (\`event_type: sdk-released\`) whenever [\`barocss/cad\`](https://github.com/barocss/cad) publishes a new lockstep SemVer SDK release.
`;
}

export function exportStudioRepo({ rootDir = ROOT, outDir, sdkVersion, sdkTarballsDir, sdkTarballsBaseUrl } = {}) {
  if (!outDir) throw new Error('exportStudioRepo requires an explicit outDir');
  const absOut = resolve(outDir);
  const cadPkg = JSON.parse(readFileSync(join(rootDir, 'packages/barocss-cad/package.json'), 'utf8'));
  const rootPkg = JSON.parse(readFileSync(join(rootDir, 'package.json'), 'utf8'));
  const resolvedVersion = sdkVersion || cadPkg.version;
  if (!resolvedVersion || resolvedVersion === '0.0.0') {
    throw new Error(`Refusing to export standalone Studio repo against invalid SDK version "${resolvedVersion}"`);
  }

  const tarballMap = resolveSdkTarballs(sdkTarballsDir, sdkTarballsBaseUrl, resolvedVersion);

  rmSync(absOut, { recursive: true, force: true });
  mkdirSync(absOut, { recursive: true });

  const workspaces = [...STUDIO_WORKSPACE_APPS, ...STUDIO_WORKSPACE_PACKAGES];
  let rewrittenSdkDepsCount = 0;

  for (const rel of workspaces) {
    const src = join(rootDir, rel);
    if (!existsSync(src)) {
      throw new Error(`Missing Studio workspace directory: ${rel}`);
    }
    const dest = join(absOut, rel);
    mkdirSync(dirname(dest), { recursive: true });
    cpSync(src, dest, { recursive: true, filter: shouldCopyEntry });

    const manifestPath = join(dest, 'package.json');
    if (existsSync(manifestPath)) {
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
      const { manifest: rewritten, rewrittenCount } = rewriteManifestForStandalone(manifest, resolvedVersion, tarballMap);
      rewrittenSdkDepsCount += rewrittenCount;
      writeFileSync(manifestPath, JSON.stringify(rewritten, null, 2) + '\n', 'utf8');
    }
  }

  for (const item of STUDIO_ROOT_COPY_FILES) {
    const src = join(rootDir, item.from);
    if (!existsSync(src)) continue;
    const dest = join(absOut, item.to);
    mkdirSync(dirname(dest), { recursive: true });
    cpSync(src, dest);
  }

  const pkgJsonPath = join(absOut, 'package.json');
  writeFileSync(
    pkgJsonPath,
    JSON.stringify(buildStandaloneRootPackageJson(rootPkg, resolvedVersion, tarballMap), null, 2) + '\n',
    'utf8',
  );
  writeFileSync(join(absOut, 'pnpm-workspace.yaml'), STANDALONE_PNPM_WORKSPACE, 'utf8');
  writeFileSync(join(absOut, '.gitignore'), STANDALONE_GITIGNORE, 'utf8');
  writeFileSync(join(absOut, 'README.md'), buildStandaloneReadme(resolvedVersion), 'utf8');

  const workflowDir = join(absOut, '.github/workflows');
  mkdirSync(workflowDir, { recursive: true });
  const workflowPath = join(workflowDir, 'studio-ci.yml');
  writeFileSync(workflowPath, buildStandaloneWorkflow(), 'utf8');

  return {
    outDir: absOut,
    sdkVersion: resolvedVersion,
    mode: tarballMap ? 'tarballs' : 'npm',
    apps: [...STUDIO_WORKSPACE_APPS],
    packages: [...STUDIO_WORKSPACE_PACKAGES],
    rewrittenSdkDepsCount,
    pkgJsonPath,
    workflowPath,
  };
}

function main() {
  const args = process.argv.slice(2);
  const readFlag = (flag) => {
    const idx = args.indexOf(flag);
    return idx >= 0 && args[idx + 1] ? args[idx + 1] : undefined;
  };
  const outDir = readFlag('--out');
  const sdkVersion = readFlag('--sdk-version');
  const sdkTarballsDir = readFlag('--sdk-tarballs-dir');
  const sdkTarballsBaseUrl = readFlag('--sdk-tarballs-base-url');

  if (!outDir) {
    console.error('Usage: node scripts/export-studio-repo.mjs --out <dir> [--sdk-version 0.1.0] [--sdk-tarballs-dir <dir> | --sdk-tarballs-base-url <url>]');
    process.exit(1);
  }

  const receipt = exportStudioRepo({ rootDir: ROOT, outDir, sdkVersion, sdkTarballsDir, sdkTarballsBaseUrl });
  console.log(JSON.stringify({ status: 'OK', ...receipt }, null, 2));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
