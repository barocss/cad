import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { build } from 'esbuild';

const require = createRequire(import.meta.url);
const appRoot = fileURLToPath(new URL('../', import.meta.url));
const repoRoot = resolve(appRoot, '../..');

async function loadModule(t, entryPath) {
  const temp = await mkdtemp(join(tmpdir(), 'barocss-cad-viewer-test-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const outfile = join(temp, 'bundle.mjs');
  await build({
    entryPoints: [resolve(repoRoot, entryPath)],
    outfile,
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'es2022',
    logLevel: 'silent',
    plugins: [{
      name: 'workspace-src-resolver',
      setup(b) {
        b.onResolve({ filter: /^@barocss\/cad$/ }, () => ({ path: resolve(repoRoot, 'packages/barocss-cad/src/index.ts') }));
        b.onResolve({ filter: /^@barocss\/cad\/api$/ }, () => ({ path: resolve(repoRoot, 'packages/barocss-cad/src/api/index.ts') }));
        b.onResolve({ filter: /^@barocss\/cad-projection$/ }, () => ({ path: resolve(repoRoot, 'packages/barocss-cad-projection/src/index.ts') }));
        b.onResolve({ filter: /^@barocss\/cad-react\/sdk$/ }, () => ({ path: resolve(repoRoot, 'packages/barocss-cad-react/src/sdk.ts') }));
        b.onResolve({ filter: /^@barocss\/viewer$/ }, () => ({ path: resolve(repoRoot, 'packages/barocss-viewer/src/index.ts') }));
        b.onResolve({ filter: /^react(?:\/.*)?$/ }, args => ({ path: require.resolve(args.path), external: true }));
      },
    }],
  });
  return import(pathToFileURL(outfile).href);
}

test('viewerStateToProjectionItems projects visible CadDocument surfaces and curves via @barocss/cad-react/sdk', async t => {
  const { viewerStateToProjectionItems } = await loadModule(t, 'apps/cad-viewer/src/drawing-projection.ts');
  const cad = await loadModule(t, 'packages/barocss-cad/src/index.ts');
  const sdk = await loadModule(t, 'packages/barocss-cad-react/src/sdk.ts');

  assert.deepEqual(viewerStateToProjectionItems(null), []);
  assert.deepEqual(viewerStateToProjectionItems({ status: 'empty', visibleGeometry: [], document: null, documentBodies: [], displayMeshes: null, packets: [] }), []);

  const sampleJson = await readFile(
    resolve(repoRoot, 'packages/barocss-cad-interop/examples/document-gpu-v2.cad-document.json'),
    'utf8',
  );
  const parsed = cad.parseCadDocument(sampleJson);
  assert.ok(parsed.bodyBindings.length >= 2);

  // Pick one curve body and one surface body; hide the rest via visibleGeometry
  const curveBinding = parsed.bodyBindings.find(b => b.geometryKind === 'curve');
  const surfaceBinding = parsed.bodyBindings.find(b => b.geometryKind === 'surface');
  assert.ok(curveBinding && surfaceBinding);

  const curveRef = { kind: 'curve', modelId: curveBinding.assetId, curveId: curveBinding.geometryId };
  const surfaceRef = { kind: 'surface', modelId: surfaceBinding.assetId, surfaceId: surfaceBinding.geometryId };

  const viewerState = {
    status: 'ready',
    document: parsed,
    documentBodies: [
      { ref: curveRef, binding: curveBinding },
      { ref: surfaceRef, binding: surfaceBinding },
    ],
    visibleGeometry: [surfaceRef],
    displayMeshes: null,
    packets: [],
  };

  // Visibility filter: only the visible surface should be projected
  const visibleOnly = viewerStateToProjectionItems(viewerState);
  assert.equal(visibleOnly.length, 1);
  assert.equal(visibleOnly[0].kind, 'surface');
  assert.equal(visibleOnly[0].id, surfaceBinding.bodyId);

  // Both curve and surface visible -> project through @barocss/cad-react/sdk renderCadDrawingSvg
  const bothItems = viewerStateToProjectionItems({
    ...viewerState,
    visibleGeometry: [curveRef, surfaceRef],
  });
  assert.equal(bothItems.length, 2);

  const iso = sdk.renderCadDrawingSvg({ items: bothItems, view: 'iso', hiddenLines: true, width: 320, height: 240 });
  assert.ok(iso);
  assert.equal(iso.document.complete, true);
  assert.ok(iso.svg.includes('<svg '));
  assert.ok(iso.svg.includes('<path'));

  const sheet = sdk.renderCadDrawingSvg({ items: bothItems, fourViews: true, width: 480, height: 480 });
  assert.ok(sheet);
  assert.equal(sheet.document.views.length, 4);
});

test('viewerStateToProjectionItems supports displayMeshes and surface packet fallbacks', async t => {
  const { viewerStateToProjectionItems } = await loadModule(t, 'apps/cad-viewer/src/drawing-projection.ts');

  const positions = [0, 0, 0, 10, 0, 0, 0, 10, 0];
  const indices = [0, 1, 2];

  const meshItems = viewerStateToProjectionItems({
    status: 'ready',
    document: null,
    documentBodies: [],
    visibleGeometry: [],
    displayMeshes: { bodies: [{ bodyId: 'part1', positions, indices }] },
    packets: [],
  });
  assert.equal(meshItems.length, 1);
  assert.equal(meshItems[0].kind, 'mesh');
  assert.equal(meshItems[0].id, 'part1');

  const packetItems = viewerStateToProjectionItems({
    status: 'ready',
    document: null,
    documentBodies: [],
    visibleGeometry: [{ kind: 'surface', modelId: 'm1', surfaceId: 's1' }],
    displayMeshes: null,
    packets: [{ modelId: 'm1', packet: { surfaceId: 's1', positions, indices } }],
  });
  assert.equal(packetItems.length, 1);
  assert.equal(packetItems[0].kind, 'mesh');
  assert.equal(packetItems[0].id, 'm1:s1');
  assert.equal(packetItems[0].open, true);
});
