import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const SOURCE_TEXT = `@model cfd_interchange { version:0; length-unit:mm;
  @surface #inlet_patch { type:nurbs; degree-u:1; degree-v:1; knots-u:[0,0,1,1]; knots-v:[0,0,1,1]; control-points:[[[0,0,0],[0,20,0]],[[40,0,0],[40,20,0]]]; weights:[[1,1],[1,1]]; }
  @surface #outlet_patch { type:nurbs; degree-u:1; degree-v:1; knots-u:[0,0,1,1]; knots-v:[0,0,1,1]; control-points:[[[0,0,10],[0,20,10]],[[40,0,10],[40,20,10]]]; weights:[[1,1],[1,1]]; }
}`;

async function loadBundledModules() {
  const pkgRoot = resolve(import.meta.dirname, '..');
  const tmpDir = mkdtempSync(join(tmpdir(), 'cad-interop-stl-'));
  const entry = join(tmpDir, 'entry.mjs');
  const reportTs = resolve(pkgRoot, 'src/interchange-report.ts');
  const cadTs = resolve(pkgRoot, '../barocss-cad/src/index.ts');
  await build({
    stdin: {
      contents: `export { createCadDocument, readStl } from ${JSON.stringify(cadTs)};\nexport { exportCadDocumentInterchange } from ${JSON.stringify(reportTs)};\n`,
      resolveDir: pkgRoot,
      loader: 'ts',
    },
    bundle: true,
    format: 'esm',
    platform: 'node',
    outfile: entry,
  });
  return {
    mod: await import(pathToFileURL(entry).href),
    cleanup: () => rmSync(tmpDir, { recursive: true, force: true }),
  };
}

test('interchange STL supports ascii-named-faces with unit propagation and source preservation report', async () => {
  const { mod, cleanup } = await loadBundledModules();
  try {
    const doc = mod.createCadDocument({
      schema: 'barocss-cad-document',
      version: 1,
      profile: 'direct-geometry',
      documentId: 'cfd_doc',
      revision: 2,
      units: { length: 'mm', angle: 'rad' },
      nativeFrame: 'authored-xyz-no-axis-conversion',
      assets: [{
        id: 'asset_1',
        revision: 1,
        role: 'authored-native-source',
        sourceVersion: 0,
        sourceFrame: 'authored-xyz-no-axis-conversion',
        source: SOURCE_TEXT,
      }],
      bodies: [
        { id: 'inlet', name: 'Inlet', kind: 'direct-geometry-object', assetId: 'asset_1', geometryId: 'inlet_patch' },
        { id: 'outlet', name: 'Outlet', kind: 'direct-geometry-object', assetId: 'asset_1', geometryId: 'outlet_patch' },
      ],
      features: [],
      parameters: [],
      constraints: [],
      placements: [],
      derivedCaches: [],
    });

    const res = mod.exportCadDocumentInterchange(doc, {
      format: 'stl',
      stlVariant: 'ascii-named-faces',
      outputUnit: 'm',
    });
    assert.equal(res.format, 'stl');
    const text = new TextDecoder().decode(res.bytes);
    const solids = [...text.matchAll(/^solid\s+(\S+)$/gm)].map(m => m[1]);
    const endsolids = [...text.matchAll(/^endsolid\s+(\S+)$/gm)].map(m => m[1]);
    assert.deepEqual(solids, ['inlet_inlet_patch', 'outlet_outlet_patch']);
    assert.deepEqual(endsolids, solids);
    assert.equal(res.report.outputLengthUnit, 'm');
    assert.ok(res.report.preserved.includes('named-solid-per-surface'));
    assert.ok(res.report.sourceIdentity.mappings.every(m => m.preserved));
    const tris = mod.readStl(res.bytes);
    assert.ok(tris.length / 9 >= 4);
  } finally {
    cleanup();
  }
});
