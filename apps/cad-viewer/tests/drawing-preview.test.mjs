import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { build } from 'esbuild';

const require = createRequire(import.meta.url);
const appRoot = fileURLToPath(new URL('../', import.meta.url));
const repoRoot = resolve(appRoot, '../..');
const cadReactRequire = createRequire(resolve(repoRoot, 'packages/barocss-cad-react/package.json'));
const { JSDOM } = cadReactRequire('jsdom');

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
    jsx: 'automatic',
    logLevel: 'silent',
    plugins: [{
      name: 'workspace-src-resolver',
      setup(b) {
        b.onResolve({ filter: /^@barocss\// }, async ({ path }) => {
          const parts = path.split('/');
          const directory = resolve(repoRoot, `packages/barocss-${parts[1]}`);
          const manifest = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8'));
          const subpath = parts.length === 2 ? '.' : `./${parts.slice(2).join('/')}`;
          const entry = manifest.exports?.[subpath];
          const target = typeof entry === 'string' ? entry : entry?.import;
          if (!target) {
            throw new Error(`Unable to resolve workspace export ${path}`);
          }
          return { path: resolve(directory, target) };
        });
        b.onResolve({ filter: /^react(?:-dom)?(?:\/.*)?$/ }, args => ({ path: require.resolve(args.path), external: true }));
      },
    }],
  });
  return import(pathToFileURL(outfile).href);
}

function makeSurfacePacket(surfaceId, x0, y0, x1, y1, z = 0) {
  return {
    version: 0,
    surfaceId,
    revision: 0,
    lengthUnit: 'mm',
    coordinateSystem: 'right-handed-z-up',
    winding: 'ccw',
    positions: [
      x0, y0, z,
      x1, y0, z,
      x1, y1, z,
      x0, y1, z,
    ],
    normals: [
      0, 0, 1,
      0, 0, 1,
      0, 0, 1,
      0, 0, 1,
    ],
    parameters: [
      0, 0,
      1, 0,
      1, 1,
      0, 1,
    ],
    indices: [0, 1, 2, 0, 2, 3],
    bounds: {
      min: [Math.min(x0, x1), Math.min(y0, y1), z],
      max: [Math.max(x0, x1), Math.max(y0, y1), z],
    },
  };
}

function createFakeViewer(Viewer) {
  if (typeof globalThis.HTMLCanvasElement === 'undefined') {
    globalThis.HTMLCanvasElement = class {
      width = 800;
      height = 480;
    };
  }
  const presenter = {
    drawings: [],
    show(drawing) {
      this.drawings.push(structuredClone(drawing));
    },
    setLighting() {},
    dispose() {},
  };
  const canvas = typeof globalThis.document?.createElement === 'function'
    ? globalThis.document.createElement('canvas')
    : new globalThis.HTMLCanvasElement();
  canvas.width = 800;
  canvas.height = 480;
  const viewer = new Viewer(canvas, { mmToSceneUnit: 0.15, background: [0, 0, 0] }, presenter);
  return { viewer, presenter };
}

function setupDom(t) {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' });
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevNavigatorDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const prevHtmlElement = globalThis.HTMLElement;
  const prevHtmlCanvasElement = globalThis.HTMLCanvasElement;
  const prevActEnv = globalThis.IS_REACT_ACT_ENVIRONMENT;
  const prevCreateObjectURL = URL.createObjectURL;
  const prevRevokeObjectURL = URL.revokeObjectURL;
  const prevAnchorClick = dom.window.HTMLAnchorElement.prototype.click;

  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true });
  globalThis.HTMLElement = dom.window.HTMLElement;
  globalThis.HTMLCanvasElement = dom.window.HTMLCanvasElement;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;

  const downloads = [];
  const blobsByUrl = new Map();
  let nextBlobId = 0;

  URL.createObjectURL = blob => {
    const url = `blob:cad-viewer-test-${++nextBlobId}`;
    blobsByUrl.set(url, blob);
    return url;
  };
  URL.revokeObjectURL = url => {
    blobsByUrl.delete(url);
  };
  dom.window.HTMLAnchorElement.prototype.click = function click() {
    downloads.push({
      href: this.href,
      download: this.download,
      blob: blobsByUrl.get(this.href) ?? null,
    });
  };

  const container = dom.window.document.createElement('div');
  dom.window.document.body.append(container);
  const root = createRoot(container);

  t.after(async () => {
    await React.act(async () => root.unmount());
    container.remove();
    dom.window.HTMLAnchorElement.prototype.click = prevAnchorClick;
    URL.createObjectURL = prevCreateObjectURL;
    URL.revokeObjectURL = prevRevokeObjectURL;
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
    if (prevNavigatorDesc) {
      Object.defineProperty(globalThis, 'navigator', prevNavigatorDesc);
    }
    globalThis.HTMLElement = prevHtmlElement;
    globalThis.HTMLCanvasElement = prevHtmlCanvasElement;
    globalThis.IS_REACT_ACT_ENVIRONMENT = prevActEnv;
    dom.window.close();
  });

  return {
    dom,
    container,
    downloads,
    render: element => React.act(async () => root.render(element)),
  };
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

test('viewerStateToProjectionItems handles retained surface packet shown -> all hidden -> shown via real Viewer', async t => {
  const { viewerStateToProjectionItems } = await loadModule(t, 'apps/cad-viewer/src/drawing-projection.ts');
  const { Viewer } = await loadModule(t, 'packages/barocss-viewer/src/index.ts');
  const sdk = await loadModule(t, 'packages/barocss-cad-react/src/sdk.ts');

  const { viewer } = createFakeViewer(Viewer);
  const squareRef = { kind: 'surface', modelId: 'model_a', surfaceId: 'square_0' };
  viewer.setPackets([{ modelId: 'model_a', packet: makeSurfacePacket('square_0', 0, 0, 20, 20) }]);

  // 1. Shown
  const shownState = viewer.getState();
  assert.equal(shownState.visibleGeometry.length, 1);
  assert.equal(shownState.packets.length, 1);
  const shownItems = viewerStateToProjectionItems(shownState);
  assert.equal(shownItems.length, 1);
  assert.equal(shownItems[0].id, 'model_a:square_0');
  const shownSvg = sdk.renderCadDrawingSvg({ items: shownItems, view: 'iso', hiddenLines: true, width: 320, height: 240 });
  assert.ok(shownSvg && shownSvg.svg.includes('<path'));

  // 2. All hidden while packet remains retained
  viewer.setVisibleGeometry([]);
  const hiddenState = viewer.getState();
  assert.equal(hiddenState.visibleGeometry.length, 0);
  assert.equal(hiddenState.packets.length, 1);
  const hiddenItems = viewerStateToProjectionItems(hiddenState);
  assert.deepEqual(hiddenItems, []);
  assert.equal(sdk.renderCadDrawingSvg({ items: hiddenItems, view: 'iso', hiddenLines: true, width: 320, height: 240 }), null);

  // 3. Restored
  viewer.setVisibleGeometry([squareRef]);
  const restoredState = viewer.getState();
  assert.equal(restoredState.visibleGeometry.length, 1);
  assert.equal(restoredState.packets.length, 1);
  const restoredItems = viewerStateToProjectionItems(restoredState);
  assert.equal(restoredItems.length, 1);
  assert.equal(restoredItems[0].id, 'model_a:square_0');
  const restoredSvg = sdk.renderCadDrawingSvg({ items: restoredItems, view: 'iso', hiddenLines: true, width: 320, height: 240 });
  assert.ok(restoredSvg);
  assert.equal(restoredSvg.svg, shownSvg.svg);
});

test('viewerStateToProjectionItems with two retained packets projects only the visible packet', async t => {
  const { viewerStateToProjectionItems } = await loadModule(t, 'apps/cad-viewer/src/drawing-projection.ts');
  const { Viewer } = await loadModule(t, 'packages/barocss-viewer/src/index.ts');
  const sdk = await loadModule(t, 'packages/barocss-cad-react/src/sdk.ts');

  const { viewer } = createFakeViewer(Viewer);
  const refA = { kind: 'surface', modelId: 'model_a', surfaceId: 'plate_a' };
  const refB = { kind: 'surface', modelId: 'model_a', surfaceId: 'plate_b' };
  viewer.setPackets([
    { modelId: 'model_a', packet: makeSurfacePacket('plate_a', 0, 0, 10, 10, 0) },
    { modelId: 'model_a', packet: makeSurfacePacket('plate_b', 20, 0, 50, 25, 10) },
  ]);

  const bothState = viewer.getState();
  const bothItems = viewerStateToProjectionItems(bothState);
  assert.equal(bothItems.length, 2);
  const bothSvg = sdk.renderCadDrawingSvg({ items: bothItems, view: 'iso', hiddenLines: true, width: 320, height: 240 });
  assert.ok(bothSvg);

  // Hide plate_b -> only plate_a projects
  viewer.setVisibleGeometry([refA]);
  const onlyAState = viewer.getState();
  assert.equal(onlyAState.packets.length, 2);
  assert.equal(onlyAState.visibleGeometry.length, 1);
  const onlyAItems = viewerStateToProjectionItems(onlyAState);
  assert.equal(onlyAItems.length, 1);
  assert.equal(onlyAItems[0].id, 'model_a:plate_a');
  const onlyASvg = sdk.renderCadDrawingSvg({ items: onlyAItems, view: 'iso', hiddenLines: true, width: 320, height: 240 });
  assert.ok(onlyASvg && onlyASvg.svg.includes('<path'));
  assert.notEqual(onlyASvg.svg, bothSvg.svg);

  // Hide plate_a, show plate_b -> only plate_b projects
  viewer.setVisibleGeometry([refB]);
  const onlyBState = viewer.getState();
  assert.equal(onlyBState.packets.length, 2);
  assert.equal(onlyBState.visibleGeometry.length, 1);
  const onlyBItems = viewerStateToProjectionItems(onlyBState);
  assert.equal(onlyBItems.length, 1);
  assert.equal(onlyBItems[0].id, 'model_a:plate_b');
  const onlyBSvg = sdk.renderCadDrawingSvg({ items: onlyBItems, view: 'iso', hiddenLines: true, width: 320, height: 240 });
  assert.ok(onlyBSvg && onlyBSvg.svg.includes('<path'));
  assert.notEqual(onlyBSvg.svg, onlyASvg.svg);
  assert.notEqual(onlyBSvg.svg, bothSvg.svg);

  // Hide both -> zero items
  viewer.setVisibleGeometry([]);
  assert.deepEqual(viewerStateToProjectionItems(viewer.getState()), []);
});

test('DrawingPreviewPanel clears stale SVG, disables export when zero packets are visible, and regenerates when restored', async t => {
  const domEnv = setupDom(t);
  const { DrawingPreviewPanel } = await loadModule(t, 'apps/cad-viewer/src/DrawingPreviewPanel.tsx');
  const { Viewer } = await loadModule(t, 'packages/barocss-viewer/src/index.ts');

  const { viewer } = createFakeViewer(Viewer);
  const refA = { kind: 'surface', modelId: 'model_a', surfaceId: 'plate_a' };
  const refB = { kind: 'surface', modelId: 'model_a', surfaceId: 'plate_b' };
  viewer.setPackets([
    { modelId: 'model_a', packet: makeSurfacePacket('plate_a', 0, 0, 12, 12, 0) },
    { modelId: 'model_a', packet: makeSurfacePacket('plate_b', 24, 0, 60, 30, 8) },
  ]);

  const renderPanel = state =>
    domEnv.render(React.createElement(DrawingPreviewPanel, { state, disabled: false, label: 'Retained Packets' }));

  // 1. Both packets visible
  await renderPanel(viewer.getState());
  assert.ok(domEnv.container.querySelector('[data-cad-drawing="ready"] svg'));
  assert.equal(domEnv.container.querySelector('.lighting-mode')?.textContent, '2 items');
  const exportBtn = domEnv.container.querySelector('#download-drawing-svg');
  assert.ok(exportBtn);
  assert.equal(exportBtn.disabled, false);

  await React.act(async () => exportBtn.click());
  assert.equal(domEnv.downloads.length, 1);
  const bothExportedSvg = await domEnv.downloads[0].blob.text();
  assert.ok(bothExportedSvg.includes('<svg ') && bothExportedSvg.includes('<path'));

  // 2. Hide plate_b -> only plate_a projects and exports
  viewer.setVisibleGeometry([refA]);
  await renderPanel(viewer.getState());
  assert.ok(domEnv.container.querySelector('[data-cad-drawing="ready"] svg'));
  assert.equal(domEnv.container.querySelector('.lighting-mode')?.textContent, '1 item');
  assert.equal(exportBtn.disabled, false);

  await React.act(async () => exportBtn.click());
  assert.equal(domEnv.downloads.length, 2);
  const plateAExportedSvg = await domEnv.downloads[1].blob.text();
  assert.ok(plateAExportedSvg.includes('<svg ') && plateAExportedSvg.includes('<path'));
  assert.notEqual(plateAExportedSvg, bothExportedSvg);

  // 3. Hide all packets -> stale SVG cleared, preview unmounted, export disabled, no download possible
  viewer.setVisibleGeometry([]);
  const allHiddenState = viewer.getState();
  assert.equal(allHiddenState.packets.length, 2);
  assert.equal(allHiddenState.visibleGeometry.length, 0);
  await renderPanel(allHiddenState);

  assert.equal(domEnv.container.querySelector('[data-cad-drawing="ready"]'), null);
  assert.equal(domEnv.container.querySelector('svg'), null);
  assert.match(domEnv.container.textContent ?? '', /Load visible geometry to generate a 2D HLR drawing\./);
  assert.equal(domEnv.container.querySelector('.lighting-mode')?.textContent, 'HLR');
  assert.equal(domEnv.container.querySelector('#drawing-view-mode')?.disabled, true);
  assert.equal(domEnv.container.querySelector('#drawing-hidden-lines')?.disabled, true);
  assert.equal(exportBtn.disabled, true);

  // Even if clicked programmatically while disabled (or with disabled temporarily cleared), no stale SVG downloads
  exportBtn.click();
  exportBtn.disabled = false;
  await React.act(async () => exportBtn.click());
  assert.equal(domEnv.downloads.length, 2);

  // 4. Restore only plate_b -> regenerates fresh SVG for plate_b (not stale plate_a or both)
  viewer.setVisibleGeometry([refB]);
  await renderPanel(viewer.getState());
  assert.ok(domEnv.container.querySelector('[data-cad-drawing="ready"] svg'));
  assert.equal(domEnv.container.querySelector('.lighting-mode')?.textContent, '1 item');
  assert.equal(exportBtn.disabled, false);

  await React.act(async () => exportBtn.click());
  assert.equal(domEnv.downloads.length, 3);
  const plateBExportedSvg = await domEnv.downloads[2].blob.text();
  assert.ok(plateBExportedSvg.includes('<svg ') && plateBExportedSvg.includes('<path'));
  assert.notEqual(plateBExportedSvg, plateAExportedSvg);
  assert.notEqual(plateBExportedSvg, bothExportedSvg);
});

test('DrawingPreviewPanel honors assembly packet visibility flow in real Viewer', async t => {
  const domEnv = setupDom(t);
  const { DrawingPreviewPanel } = await loadModule(t, 'apps/cad-viewer/src/DrawingPreviewPanel.tsx');
  const { viewerStateToProjectionItems } = await loadModule(t, 'apps/cad-viewer/src/drawing-projection.ts');
  const { Viewer } = await loadModule(t, 'packages/barocss-viewer/src/index.ts');
  const { parseBaroCadAssembly } = await loadModule(t, 'packages/barocss-cad-interop/src/assembly.ts');

  const assemblyJson = await readFile(
    resolve(repoRoot, 'examples/gpu-scene/fixtures/assembly-revision0.json'),
    'utf8',
  );
  const { viewer } = createFakeViewer(Viewer);
  viewer.loadAssembly(parseBaroCadAssembly(assemblyJson), {
    native: {
      sourceVersion: 0,
      countU: 3,
      countV: 3,
      curveDisplay: { version: 1, chordToleranceMM: 0.02, maxSegments: 512, maxDepth: 16 },
    },
    basis: 'authored-xyz-matches-rhyup',
    instanceIds: ['parent', 'surface_grandchild'],
  });

  const initialState = viewer.getState();
  assert.equal(initialState.document, null);
  assert.equal(initialState.documentBodies.length, 0);
  assert.ok(initialState.packets.length >= 2);

  const visibleSurfaceRefs = initialState.visibleGeometry.filter(ref => ref.kind === 'surface');
  assert.ok(visibleSurfaceRefs.length >= 2);
  assert.equal(viewerStateToProjectionItems(initialState).length, visibleSurfaceRefs.length);

  const renderPanel = state =>
    domEnv.render(React.createElement(DrawingPreviewPanel, { state, disabled: false, label: 'Assembly Fixture' }));

  // Shown
  await renderPanel(initialState);
  const exportBtn = domEnv.container.querySelector('#download-drawing-svg');
  assert.equal(exportBtn.disabled, false);
  await React.act(async () => exportBtn.click());
  assert.equal(domEnv.downloads.length, 1);
  const initialSvg = await domEnv.downloads[0].blob.text();
  assert.ok(initialSvg.includes('<svg ') && initialSvg.includes('<path'));

  // All hidden (packets retained)
  viewer.setVisibleGeometry([]);
  const hiddenState = viewer.getState();
  assert.ok(hiddenState.packets.length >= 2);
  assert.equal(hiddenState.visibleGeometry.length, 0);
  assert.deepEqual(viewerStateToProjectionItems(hiddenState), []);
  await renderPanel(hiddenState);
  assert.equal(domEnv.container.querySelector('svg'), null);
  assert.equal(exportBtn.disabled, true);

  // Restore a single surface instance
  viewer.setVisibleGeometry([visibleSurfaceRefs[0]]);
  const singleState = viewer.getState();
  assert.equal(viewerStateToProjectionItems(singleState).length, 1);
  await renderPanel(singleState);
  assert.ok(domEnv.container.querySelector('[data-cad-drawing="ready"] svg'));
  assert.equal(exportBtn.disabled, false);
  await React.act(async () => exportBtn.click());
  assert.equal(domEnv.downloads.length, 2);
  const restoredSingleSvg = await domEnv.downloads[1].blob.text();
  assert.ok(restoredSingleSvg.includes('<svg ') && restoredSingleSvg.includes('<path'));
});
