import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

interface GuardModule {
  BASELINE_PATH: string;
  CURATED_ENTRYPOINTS: readonly string[];
  CURATED_SUBPATHS: readonly string[];
  REPO_ROOT: string;
  isCadModelDeepImport(specifier: string): boolean;
  loadBaseline(baselinePath?: string): { schemaVersion: number; curatedEntrypoints: string[]; files: Record<string, string[]> };
  extractDeepImportsFromSource(filePath: string, sourceText: string, repoRoot?: string): { specifier: string; line: number }[];
  scanAppsDeepImports(repoRoot?: string): { files: Record<string, string[]>; occurrences: { file: string; specifier: string; line: number }[] };
  checkRatchet(
    scanned: { files: Record<string, string[]>; occurrences: { file: string; specifier: string; line: number }[] },
    baseline: { files: Record<string, string[]> },
  ): { ok: boolean; violations: { file: string; line: number; specifier: string; message: string }[]; fileCount: number; distinctSpecifiers: number };
}

const pkgRoot = resolve(import.meta.dirname, '..');
const loadGuard = async (): Promise<GuardModule> => {
  const url = pathToFileURL(join(pkgRoot, 'scripts/cad-model-imports-guard.mjs')).href;
  return import(url) as Promise<GuardModule>;
};

test('rb9 benchmark harness is relocated out of production src/ into bench/rb9/', () => {
  assert.equal(existsSync(join(pkgRoot, 'src/rb9')), false, 'packages/barocss-cad-model/src/rb9 must not exist');
  assert.equal(existsSync(join(pkgRoot, 'bench/rb9/main.ts')), true, 'packages/barocss-cad-model/bench/rb9/main.ts must exist');
});

test('curated domain barrel exports are declared in package.json and resolve to existing source files', async () => {
  const guard = await loadGuard();
  const pkg = JSON.parse(readFileSync(join(pkgRoot, 'package.json'), 'utf8')) as { exports: Record<string, string> };
  for (const subpath of guard.CURATED_SUBPATHS) {
    const target = pkg.exports[subpath];
    assert.equal(typeof target, 'string', `missing export entry for ${subpath}`);
    assert.equal(existsSync(join(pkgRoot, target)), true, `missing target file ${target} for ${subpath}`);
  }
  assert.equal('./rb9' in pkg.exports, false, './rb9 must not be exported');
});

test('apps/* deep internal import ratchet passes with zero new violations and rejects new deep imports', async () => {
  const guard = await loadGuard();
  const baseline = guard.loadBaseline(guard.BASELINE_PATH);
  const scanned = guard.scanAppsDeepImports(guard.REPO_ROOT);
  const result = guard.checkRatchet(scanned, baseline);
  assert.equal(
    result.ok,
    true,
    result.violations.map(v => `${v.file}:${v.line}: ${v.message}`).join('\n'),
  );
  assert.equal(
    Object.values(baseline.files).flat().some(spec => spec.startsWith('@barocss/cad-model/rb9')),
    false,
    'rb9 must not appear in the deep-imports ratchet baseline',
  );

  // Curated entrypoints, samples, and JSON data files are allowed everywhere.
  for (const allowed of [
    ...guard.CURATED_ENTRYPOINTS,
    '@barocss/cad-model/samples/rows/fasteners.json',
    '@barocss/cad-model/library/builtin/materials.json',
  ]) {
    assert.equal(guard.isCadModelDeepImport(allowed), false, `${allowed} should be allowed`);
  }

  // Deep internal imports outside curated entrypoints are flagged.
  assert.equal(guard.isCadModelDeepImport('@barocss/cad-model/engine/doc'), true);
  assert.equal(guard.isCadModelDeepImport('@barocss/cad-model/sketch/types'), true);

  // Negative check: a new file importing a deep internal path fails the ratchet.
  const syntheticNewFile = guard.extractDeepImportsFromSource(
    'apps/cad-studio/src/new-feature.ts',
    `import { emptyDoc } from '@barocss/cad-model/engine/doc';\nimport { part } from '@barocss/cad-model/api';\nimport { evaluateDoc } from '@barocss/cad-model/engine';\n`,
    guard.REPO_ROOT,
  );
  assert.deepEqual(syntheticNewFile.map(x => x.specifier), ['@barocss/cad-model/engine/doc']);
  const failNew = guard.checkRatchet(
    {
      files: { 'apps/cad-studio/src/new-feature.ts': ['@barocss/cad-model/engine/doc'] },
      occurrences: [{ file: 'apps/cad-studio/src/new-feature.ts', ...syntheticNewFile[0] }],
    },
    baseline,
  );
  assert.equal(failNew.ok, false);
  assert.equal(failNew.violations.length, 1);
  assert.match(failNew.violations[0].message, /@barocss\/cad-model\/doc/);

  // Negative check: an existing grandfathered file adding a new deep import fails the ratchet.
  const existingFile = Object.keys(baseline.files)[0];
  const failAdded = guard.checkRatchet(
    {
      files: { [existingFile]: [...baseline.files[existingFile], '@barocss/cad-model/engine/nonexistent-deep-internal'] },
      occurrences: [{ file: existingFile, line: 1, specifier: '@barocss/cad-model/engine/nonexistent-deep-internal' }],
    },
    baseline,
  );
  assert.equal(failAdded.ok, false);
  assert.equal(failAdded.violations.length, 1);

  // Positive check: shrinking an existing file's deep imports passes the ratchet.
  const passShrunk = guard.checkRatchet({ files: {}, occurrences: [] }, baseline);
  assert.equal(passShrunk.ok, true);
});
