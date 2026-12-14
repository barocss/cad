import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkMicrokernelBoundary } from './check-microkernel-boundary.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('check-microkernel-boundary passes on the live workspace at hard zero (0 hard violations, 0 legacy edges)', () => {
  const report = checkMicrokernelBoundary();
  assert.equal(report.ok, true, JSON.stringify({ hard: report.hardViolations, added: report.newFeatureEdges }));
  assert.equal(report.hardViolations.length, 0);
  assert.equal(report.legacyFeatureEdges.length, 0);
  assert.equal(report.newFeatureEdges.length, 0);

  const baseline = JSON.parse(readFileSync(join(REPO_ROOT, 'scripts/microkernel-boundary-baseline.json'), 'utf8'));
  assert.deepEqual(baseline.legacyFeatureEdges, []);
});

test('check-microkernel-boundary enforces hard zero across all Layer 0 dirs with no baseline exemptions', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mk-boundary-'));
  try {
    for (const sub of ['core', 'brep', 'nurbs', 'intersect', 'blend', 'mesh', 'features', 'part', 'io']) {
      mkdirSync(join(dir, 'packages/barocss-cad/src', sub), { recursive: true });
    }
    mkdirSync(join(dir, 'scripts'), { recursive: true });
    // Even if a stale baseline lists blend -> features, hard-zero enforcement must still reject it.
    writeFileSync(
      join(dir, 'scripts/microkernel-boundary-baseline.json'),
      JSON.stringify({ version: 1, legacyFeatureEdges: ['blend/stale-legacy.ts -> features/direct-modeling.js'] }),
    );
    writeFileSync(
      join(dir, 'packages/barocss-cad/src/blend/stale-legacy.ts'),
      "import { x } from '../features/direct-modeling.js'; export const a = x;\n",
    );
    writeFileSync(
      join(dir, 'packages/barocss-cad/src/nurbs/bad-nurbs.ts'),
      "import { y } from '../features/piecewise-rational-loft.js'; export const b = y;\n",
    );
    writeFileSync(
      join(dir, 'packages/barocss-cad/src/core/bad-part.ts'),
      "import { p } from '../part/part-model.js'; export const c = p;\n",
    );
    writeFileSync(
      join(dir, 'packages/barocss-cad/src/mesh/bad-io.ts'),
      "import { s } from '../io/step.js'; export const d = s;\n",
    );
    writeFileSync(
      join(dir, 'packages/barocss-cad/src/blend/bad-pkg.ts'),
      "import { g } from '@barocss/cad-parts'; export const e = g;\n",
    );
    writeFileSync(
      join(dir, 'packages/barocss-cad/src/brep/bad-brep.ts'),
      "import { f } from '../features/revolve.js'; export const k = f;\n",
    );

    const report = checkMicrokernelBoundary(dir);
    assert.equal(report.ok, false);
    assert.equal(report.hardViolations.length, 6);
    assert.deepEqual(report.legacyFeatureEdges, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('check-microkernel-boundary blocks @barocss/plugin-* imports from both Layer 0 and higher-layer @barocss/cad files', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mk-plugin-guard-'));
  try {
    for (const sub of ['core', 'brep', 'nurbs', 'intersect', 'blend', 'mesh', 'document', 'features']) {
      mkdirSync(join(dir, 'packages/barocss-cad/src', sub), { recursive: true });
    }
    mkdirSync(join(dir, 'scripts'), { recursive: true });
    writeFileSync(
      join(dir, 'scripts/microkernel-boundary-baseline.json'),
      JSON.stringify({ version: 1, legacyFeatureEdges: [] }),
    );
    writeFileSync(
      join(dir, 'packages/barocss-cad/src/core/bad-plugin.ts'),
      "import { PlmVault } from '@barocss/plugin-plm-streaming'; export const v = PlmVault;\n",
    );
    writeFileSync(
      join(dir, 'packages/barocss-cad/src/document/bad-doc-plugin.ts'),
      "import { plmStreamingPlugin } from '@barocss/plugin-plm-streaming/plugin'; export const p = plmStreamingPlugin;\n",
    );
    writeFileSync(
      join(dir, 'packages/barocss-cad/src/index.ts'),
      "export * from '@barocss/plugin-plm-streaming';\n",
    );

    const report = checkMicrokernelBoundary(dir);
    assert.equal(report.ok, false);
    assert.equal(report.hardViolations.length, 3);
    assert.ok(report.hardViolations.every((v) => v.specifier.startsWith('@barocss/plugin-')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('check-microkernel-boundary forbids re-introducing any Stage 2B extracted plugin module under packages/barocss-cad/src/', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mk-extracted-plugin-guard-'));
  try {
    for (const sub of ['core', 'brep', 'nurbs', 'intersect', 'blend', 'mesh', 'document', 'features', 'analysis', 'io']) {
      mkdirSync(join(dir, 'packages/barocss-cad/src', sub), { recursive: true });
    }
    mkdirSync(join(dir, 'scripts'), { recursive: true });
    writeFileSync(
      join(dir, 'scripts/microkernel-boundary-baseline.json'),
      JSON.stringify({ version: 1, legacyFeatureEdges: [] }),
    );
    writeFileSync(
      join(dir, 'packages/barocss-cad/src/document/plm-revision-graph.ts'),
      'export class PlmVault {}\n',
    );
    writeFileSync(
      join(dir, 'packages/barocss-cad/src/features/mold-tooling-split.ts'),
      'export function buildMoldToolingSplit() { return null; }\n',
    );
    writeFileSync(
      join(dir, 'packages/barocss-cad/src/mesh/tpms-lattice-3mf.ts'),
      'export function evaluateTpmsField() { return 0; }\n',
    );

    const report = checkMicrokernelBoundary(dir);
    assert.equal(report.ok, false);
    assert.equal(report.hardViolations.length, 3);
    assert.deepEqual(
      report.hardViolations.map((v) => v.file).sort(),
      ['document/plm-revision-graph.ts', 'features/mold-tooling-split.ts', 'mesh/tpms-lattice-3mf.ts'],
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
