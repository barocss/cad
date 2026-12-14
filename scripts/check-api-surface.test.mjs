import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  API_SURFACE_SNAPSHOT_VERSION,
  diffApiSurface,
} from './check-api-surface.mjs';

const ROOT = resolve(import.meta.dirname, '..');

test('diffApiSurface detects removed/added symbols, subpaths, and packages deterministically', () => {
  const baseline = {
    version: API_SURFACE_SNAPSHOT_VERSION,
    packages: {
      '@barocss/cad': {
        path: 'packages/barocss-cad',
        subpaths: {
          '.': { values: ['evaluateCadPart', 'part'], types: ['Brep'] },
          './worker': { values: ['createCadWorkerClient'], types: ['CadWorkerClient'] },
        },
      },
    },
  };

  assert.deepEqual(diffApiSurface(baseline, structuredClone(baseline)), []);

  const mutated = structuredClone(baseline);
  mutated.packages['@barocss/cad'].subpaths['.'].values = ['evaluateCadPart', 'newExport'];
  delete mutated.packages['@barocss/cad'].subpaths['./worker'];

  const diffs = diffApiSurface(baseline, mutated);
  assert.ok(diffs.some(d => d.includes('REMOVED [part]')));
  assert.ok(diffs.some(d => d.includes('ADDED [newExport]')));
  assert.ok(diffs.some(d => d.includes('REMOVED subpath "./worker"')));
});

test('checked-in scripts/api-surface-snapshot.json covers all 19 MIT SDK & plugin packages and confirms Stage 2B microkernel removal', () => {
  const snap = JSON.parse(readFileSync(join(ROOT, 'scripts/api-surface-snapshot.json'), 'utf8'));
  assert.equal(snap.version, API_SURFACE_SNAPSHOT_VERSION);
  const pkgNames = Object.keys(snap.packages);
  assert.equal(pkgNames.length, 19);
  assert.ok(snap.packages['@barocss/cad'].subpaths['./worker'].values.includes('createCadWorkerClient'));
  assert.ok(snap.packages['@barocss/cad'].subpaths['./worker'].values.includes('createCadWorkerHandler'));
  assert.ok(snap.packages['@barocss/cad'].subpaths['./plugin'].values.includes('definePartOperation'));
  assert.ok(snap.packages['@barocss/cad'].subpaths['./plugin'].values.includes('PartOperationRegistry'));
  assert.ok(snap.packages['@barocss/cad'].subpaths['./io'].values.includes('sanitizeExportFileStem'));
  assert.equal(snap.packages['@barocss/cad'].subpaths['./io'].values.includes('readPointCloud'), false);
  assert.equal(snap.packages['@barocss/cad'].subpaths['.'].values.includes('PlmVault'), false);
  assert.equal(snap.packages['@barocss/cad'].subpaths['.'].values.includes('buildMoldToolingSplit'), false);
  assert.equal(snap.packages['@barocss/cad'].subpaths['.'].values.includes('generateTpmsLatticeMesh'), false);
  assert.equal(snap.packages['@barocss/cad'].subpaths['.'].values.includes('evaluateWithGradients'), false);
  assert.equal(snap.packages['@barocss/cad'].subpaths['.'].values.includes('meshToBrep'), false);
  assert.equal(snap.packages['@barocss/cad'].subpaths['.'].values.includes('buildMedialAxisVCarve'), false);
  // Shared Layer 0 / core draft primitives remain in @barocss/cad (Option A1)
  assert.ok(snap.packages['@barocss/cad'].subpaths['./mesh'].values.includes('meshClearance'));
  assert.ok(snap.packages['@barocss/cad'].subpaths['./mesh'].values.includes('marchingTetrahedra'));
  assert.ok(snap.packages['@barocss/cad'].subpaths['.'].values.includes('draftFromPartingLine'));
  // All 6 @barocss/plugin-* packages are tracked in the public API surface
  assert.ok(snap.packages['@barocss/plugin-plm-streaming'].subpaths['.'].values.includes('PlmVault'));
  assert.ok(snap.packages['@barocss/plugin-ai-diff'].subpaths['.'].values.includes('evaluateWithGradients'));
  assert.ok(snap.packages['@barocss/plugin-mold-plastics'].subpaths['.'].values.includes('buildMoldToolingSplit'));
  assert.ok(snap.packages['@barocss/plugin-convergent-mesh'].subpaths['.'].values.includes('meshToBrep'));
  assert.ok(snap.packages['@barocss/plugin-lattice-3mf'].subpaths['.'].values.includes('generateTpmsLatticeMesh'));
  assert.ok(snap.packages['@barocss/plugin-vcarve-text'].subpaths['.'].values.includes('buildMedialAxisVCarve'));
  assert.equal('./internal/part-kernel' in snap.packages['@barocss/cad'].subpaths, false);
  const interopSubpaths = Object.keys(snap.packages['@barocss/cad-interop'].subpaths);
  assert.ok(interopSubpaths.length <= 10, `expected <= 10 @barocss/cad-interop subpaths, got ${interopSubpaths.length}`);
  assert.ok(snap.packages['@barocss/cad-projection'].subpaths['./pdf'].values.includes('renderPdf'));
  assert.ok(snap.packages['@barocss/cad-projection'].subpaths['./pdf'].values.includes('renderEngineeringReportPdf'));
  assert.ok(snap.packages['@barocss/cad-projection'].subpaths['./dxf'].values.includes('exportDrawingDxf'));
  assert.ok(snap.packages['@barocss/cad-model'].subpaths['./doc'].values.includes('emptyDoc'));
  assert.ok(snap.packages['@barocss/cad-model'].subpaths['./api'].values.includes('part'));
  assert.ok(snap.packages['@barocss/cad-model'].subpaths['./engine'].values.includes('evaluateDoc'));
  assert.ok(snap.packages['@barocss/cad-cli'].subpaths['.'].values.includes('runCli'));
  assert.ok(snap.packages['@barocss/cad-cli'].subpaths['.'].values.includes('createMcpDispatcher'));
  assert.ok(snap.packages['@barocss/cad-cli'].subpaths['.'].values.includes('analyzeFeaForDoc'));
});
