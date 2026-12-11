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

test('checked-in scripts/api-surface-snapshot.json covers all 11 MIT SDKs including @barocss/cad/worker and @barocss/cad-projection/{pdf,dxf}', () => {
  const snap = JSON.parse(readFileSync(join(ROOT, 'scripts/api-surface-snapshot.json'), 'utf8'));
  assert.equal(snap.version, API_SURFACE_SNAPSHOT_VERSION);
  const pkgNames = Object.keys(snap.packages);
  assert.equal(pkgNames.length, 11);
  assert.ok(snap.packages['@barocss/cad'].subpaths['./worker'].values.includes('createCadWorkerClient'));
  assert.ok(snap.packages['@barocss/cad'].subpaths['./worker'].values.includes('createCadWorkerHandler'));
  assert.ok(snap.packages['@barocss/cad-projection'].subpaths['./pdf'].values.includes('renderPdf'));
  assert.ok(snap.packages['@barocss/cad-projection'].subpaths['./dxf'].values.includes('exportDrawingDxf'));
});
