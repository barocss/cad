import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  exportStudioRepo,
  MIT_SDK_PACKAGES,
  STUDIO_WORKSPACE_APPS,
  STUDIO_WORKSPACE_PACKAGES,
} from './export-studio-repo.mjs';

const REQUIRED_ROOT_FILES = Object.freeze([
  'package.json',
  'pnpm-workspace.yaml',
  'README.md',
  '.gitignore',
  'LICENSE',
  'VERSIONING.md',
  'eslint.config.mjs',
  'scripts/check-studio-ui.mjs',
  '.github/workflows/studio-ci.yml',
]);

const FORBIDDEN_MONOREPO_DIRS = Object.freeze([
  'packages/barocss-cad',
  'packages/barocss-cad-projection',
  'packages/barocss-cad-interop',
  'packages/barocss-cad-react',
  'packages/barocss-viewer',
  'packages/barocss-gpu',
  'packages/barocss-cad-frames',
  'packages/barocss-cad-sheet',
  'packages/barocss-cad-parts',
  'packages/barocss-cad-cae',
  'packages/barocss-physics',
  'apps/library-docs',
]);

const STUDIO_INTERNAL_NAMES = new Set([
  '@barocss/studio-ui',
  '@barocss/cad-model',
  '@barocss/cad-worker',
  '@barocss/cad-cli',
]);

const MIT_SDK_SET = new Set(MIT_SDK_PACKAGES);

test('Stage B exportStudioRepo materializes a standalone barocss/cad-studio repo with rewritten MIT SDK deps and passing UI guard', () => {
  const outDir = mkdtempSync(join(tmpdir(), 'barocss-cad-studio-export-'));
  try {
    const receipt = exportStudioRepo({ outDir });
    assert.notEqual(receipt.sdkVersion, '0.0.0');
    assert.equal(receipt.mode, 'npm');
    assert.ok(receipt.rewrittenSdkDepsCount >= 20, `Expected >=20 rewritten MIT SDK workspace deps, got ${receipt.rewrittenSdkDepsCount}`);

    for (const rel of REQUIRED_ROOT_FILES) {
      assert.equal(existsSync(join(outDir, rel)), true, `Missing exported root file: ${rel}`);
    }
    for (const rel of [...STUDIO_WORKSPACE_APPS, ...STUDIO_WORKSPACE_PACKAGES]) {
      assert.equal(existsSync(join(outDir, rel, 'package.json')), true, `Missing Studio workspace: ${rel}`);
    }
    for (const rel of FORBIDDEN_MONOREPO_DIRS) {
      assert.equal(existsSync(join(outDir, rel)), false, `MIT SDK or docs dir must not be copied into cad-studio: ${rel}`);
    }

    // Verify zero MIT SDK workspace:* leaks while keeping Studio-internal packages as workspace:*
    for (const rel of [...STUDIO_WORKSPACE_APPS, ...STUDIO_WORKSPACE_PACKAGES]) {
      const pkg = JSON.parse(readFileSync(join(outDir, rel, 'package.json'), 'utf8'));
      for (const section of ['dependencies', 'devDependencies', 'peerDependencies']) {
        const deps = pkg[section] ?? {};
        for (const [dep, spec] of Object.entries(deps)) {
          if (MIT_SDK_SET.has(dep)) {
            assert.equal(spec, `^${receipt.sdkVersion}`, `${rel} ${section}.${dep} must target ^${receipt.sdkVersion}, got ${spec}`);
          }
          if (STUDIO_INTERNAL_NAMES.has(dep)) {
            assert.equal(spec, 'workspace:*', `${rel} ${section}.${dep} must remain workspace:*, got ${spec}`);
          }
        }
      }
    }

    // Verify self-contained cad-viewer fixtures were copied cleanly.
    assert.equal(existsSync(join(outDir, 'apps/cad-viewer/fixtures/document-gpu-v2.cad-document.json')), true);
    assert.equal(existsSync(join(outDir, 'apps/cad-viewer/fixtures/assembly-revision0.json')), true);

    // Run check-studio-ui.mjs directly inside the exported standalone repo (zero sibling monorepo paths!).
    const guardOut = execFileSync(process.execPath, [join(outDir, 'scripts/check-studio-ui.mjs')], {
      cwd: outDir,
      encoding: 'utf8',
    });
    assert.match(guardOut, /\[check-studio-ui\] OK/);
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});

test('Stage B exportStudioRepo supports --sdk-tarballs-dir for offline pre-publish verification', () => {
  const outDir = mkdtempSync(join(tmpdir(), 'barocss-cad-studio-tarball-export-'));
  const tarballDir = mkdtempSync(join(tmpdir(), 'barocss-sdk-tarballs-'));
  try {
    for (const pkgName of MIT_SDK_PACKAGES) {
      const fileName = `${pkgName.replace(/^@/, '').replace(/\//g, '-')}-0.1.0.tgz`;
      writeFileSync(join(tarballDir, fileName), 'stub-tarball', 'utf8');
    }

    const receipt = exportStudioRepo({ outDir, sdkVersion: '0.1.0', sdkTarballsDir: tarballDir });
    assert.equal(receipt.mode, 'tarballs');

    const rootPkg = JSON.parse(readFileSync(join(outDir, 'package.json'), 'utf8'));
    for (const pkgName of MIT_SDK_PACKAGES) {
      assert.match(rootPkg.pnpm.overrides[pkgName], /^file:.*\.tgz$/);
    }

    const studioPkg = JSON.parse(readFileSync(join(outDir, 'apps/cad-studio/package.json'), 'utf8'));
    assert.match(studioPkg.dependencies['@barocss/cad'], /^file:.*barocss-cad-0\.1\.0\.tgz$/);
    assert.equal(studioPkg.dependencies['@barocss/cad-model'], 'workspace:*');
    assert.equal(studioPkg.dependencies['@barocss/studio-ui'], 'workspace:*');
  } finally {
    rmSync(outDir, { recursive: true, force: true });
    rmSync(tarballDir, { recursive: true, force: true });
  }
});
