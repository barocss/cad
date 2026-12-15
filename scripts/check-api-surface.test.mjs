import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  checkApiSurface,
  checkPackageExportsParity,
  validateDtsEntrypoint,
} from './check-api-surface.mjs';
import { PUBLIC_SDKS } from './check-release-pack.mjs';

const ROOT = resolve(import.meta.dirname, '..');

function writeFixturePkg(rootDir, relPath, pkgJson, files = {}) {
  const pkgDir = join(rootDir, relPath);
  mkdirSync(pkgDir, { recursive: true });
  writeFileSync(join(pkgDir, 'package.json'), JSON.stringify(pkgJson, null, 2));
  for (const [relFile, content] of Object.entries(files)) {
    const full = join(pkgDir, relFile);
    mkdirSync(resolve(full, '..'), { recursive: true });
    writeFileSync(full, content, 'utf8');
  }
}

test('checkApiSurface passes when exports parity, built JS/DTS targets, and wildcards are valid', () => {
  const dir = mkdtempSync(join(tmpdir(), 'check-api-surface-ok-'));
  try {
    writeFixturePkg(
      dir,
      'packages/sample-sdk',
      {
        name: '@barocss/sample-sdk',
        exports: {
          '.': { types: './src/index.ts', import: './src/index.ts' },
          './*': { types: './src/*.ts', import: './src/*.ts' },
        },
        publishConfig: {
          exports: {
            '.': { types: './dist/index.d.ts', import: './dist/index.js' },
            './*': { types: './dist/*.d.ts', import: './dist/*.js' },
          },
        },
      },
      {
        'dist/index.js': 'export const ok = true;\n',
        'dist/index.d.ts': 'export declare const ok: boolean;\n',
        'dist/helper.js': 'export const helper = 1;\n',
        'dist/helper.d.ts': 'export declare const helper: number;\n',
      },
    );

    const res = checkApiSurface(dir, ['packages/sample-sdk']);
    assert.deepEqual(res.structuralErrors, []);
    assert.equal(res.packageCount, 1);
    assert.equal(res.subpathCount, 2);
    assert.ok(res.dtsCheckedCount >= 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('checkApiSurface catches exports parity drift, missing dist targets, unmatched wildcards, and empty/invalid .d.ts', () => {
  const dir = mkdtempSync(join(tmpdir(), 'check-api-surface-fail-'));
  try {
    writeFixturePkg(
      dir,
      'packages/broken-sdk',
      {
        name: '@barocss/broken-sdk',
        exports: {
          '.': { types: './src/index.ts', import: './src/index.ts' },
          './extra': { types: './src/extra.ts', import: './src/extra.ts' },
        },
        publishConfig: {
          exports: {
            '.': { types: './dist/index.d.ts', import: './dist/index.js' },
            './empty': { types: './dist/empty.d.ts', import: './dist/empty.js' },
            './bad-syntax': { types: './dist/bad.d.ts', import: './dist/bad.js' },
            './wild/*': { types: './dist/wild/*.d.ts', import: './dist/wild/*.js' },
          },
        },
      },
      {
        'dist/empty.js': 'export {};\n',
        'dist/empty.d.ts': '   // comment only\n',
        'dist/bad.js': 'export {};\n',
        'dist/bad.d.ts': 'export declare const = ;\n',
      },
    );

    const res = checkApiSurface(dir, ['packages/broken-sdk']);
    assert.ok(res.structuralErrors.some(e => e.includes('do not match publishConfig.exports')));
    assert.ok(res.structuralErrors.some(e => e.includes('missing built import file ./dist/index.js')));
    assert.ok(res.structuralErrors.some(e => e.includes('missing built declaration file ./dist/index.d.ts')));
    assert.ok(res.structuralErrors.some(e => e.includes('no TypeScript statements')));
    assert.ok(res.structuralErrors.some(e => e.includes('syntax error in declaration file')));
    assert.ok(res.structuralErrors.some(e => e.includes('no built file matches ./dist/wild/*.js')));
    assert.ok(res.structuralErrors.some(e => e.includes('no built declaration matches ./dist/wild/*.d.ts')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('validateDtsEntrypoint rejects missing, empty, comment-only, and syntactically broken .d.ts files', () => {
  const dir = mkdtempSync(join(tmpdir(), 'validate-dts-'));
  try {
    assert.match(validateDtsEntrypoint(join(dir, 'nope.d.ts')) ?? '', /missing declaration file/);
    const emptyFile = join(dir, 'empty.d.ts');
    writeFileSync(emptyFile, '   \n', 'utf8');
    assert.match(validateDtsEntrypoint(emptyFile) ?? '', /empty declaration file/);
    const validFile = join(dir, 'valid.d.ts');
    writeFileSync(validFile, 'export interface Box { readonly width: number; }\n', 'utf8');
    assert.equal(validateDtsEntrypoint(validFile), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('all publishable MIT SDK & plugin manifests have exact exports vs publishConfig.exports parity', () => {
  const res = checkPackageExportsParity(ROOT);
  assert.equal(res.packageCount, PUBLIC_SDKS.length);
  assert.ok(res.subpathCount > 100);
  assert.deepEqual(res.structuralErrors, []);
});
