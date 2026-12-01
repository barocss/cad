import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { loadLifetimeSource, setup } from './fixtures/presenter-lifetime-harness.mjs';

const lifetimeApi = await loadLifetimeSource();
const root = new URL('../../../', import.meta.url);
const built = await build({
  stdin: {
    contents: `
export { Viewer, prepareViewerIgesDocument } from './packages/barocss-viewer/src/index.ts';
export { parseBaroCadDocument } from './packages/barocss-cad-interop/src/document.ts';
export { parseBaroCadAssembly } from './packages/barocss-cad-interop/src/assembly.ts';
export { exportIGES } from '@barocss/cad';
`,
    resolveDir: root.pathname,
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  write: false,
  plugins: [{
    name: 'own-source',
    setup(builder) {
      builder.onResolve({ filter: /^@barocss\// }, async ({ path }) => {
        const parts = path.split('/');
        const directory = new URL('packages/barocss-' + parts[1] + '/', root);
        const manifest = JSON.parse(await readFile(new URL('package.json', directory), 'utf8'));
        const entry = manifest.exports[parts.length === 2 ? '.' : './' + parts.slice(2).join('/')];
        return { path: new URL(typeof entry === 'string' ? entry : entry.import, directory).pathname };
      });
    },
  }],
});

const temp = await mkdtemp(tmpdir() + '/viewer-dispose-cleanup-');
let extraApi;
try {
  await writeFile(temp + '/dispose-cleanup.mjs', built.outputFiles[0].contents);
  extraApi = await import(pathToFileURL(temp + '/dispose-cleanup.mjs').href);
} finally {
  await rm(temp, { recursive: true });
}

const docWire = await readFile(new URL('packages/barocss-cad-interop/examples/document-gpu-v2.cad-document.json', root), 'utf8');
const assemblyWire = await readFile(new URL('examples/gpu-scene/fixtures/assembly-revision0.json', root), 'utf8');
const faceRequest = JSON.parse(await readFile(new URL('examples/viewer-qualified-face-scene/fixtures/warped.authentic-request.json', root), 'utf8'));

class MockCanvas extends EventTarget {
  width = 640;
  height = 480;
  listeners = new Map();
  getBoundingClientRect() { return { left: 0, top: 0, width: 640, height: 480 }; }
  addEventListener(type, fn, opts) {
    super.addEventListener(type, fn, opts);
    this.listeners.set(type, (this.listeners.get(type) ?? 0) + 1);
  }
  removeEventListener(type, fn, opts) {
    super.removeEventListener(type, fn, opts);
    this.listeners.set(type, Math.max(0, (this.listeners.get(type) ?? 0) - 1));
  }
  hasPointerCapture() { return false; }
  setPointerCapture() {}
  releasePointerCapture() {}
}
globalThis.HTMLCanvasElement = MockCanvas;

function makeLiveViewer(mmToSceneUnit = 0.15) {
  const f = setup(lifetimeApi);
  const canvas = new MockCanvas();
  const viewer = new extraApi.Viewer(canvas, { mmToSceneUnit, background: [0, 0, 0] }, f.presenter);
  return { ...f, canvas, viewer };
}

function assertFullyReleased(state, core) {
  assert.equal(state.status, 'disposed');
  assert.equal(core.geometries.size, 0);
  assert.equal(core.meshList.length, 0);
  assert.deepEqual(state.packets, []);
  assert.deepEqual(state.surfaces, []);
  assert.deepEqual(state.curves, []);
  assert.deepEqual(state.visibleGeometry, []);
  assert.equal(state.selected, null);
  assert.equal(state.selectedGeometry, null);
  assert.equal(state.native, null);
  assert.equal(state.modelSet, null);
  assert.equal(state.document, null);
  assert.deepEqual(state.documentBodies, []);
  assert.equal(state.assembly, null);
  assert.deepEqual(state.assemblyInstances, []);
  assert.equal(state.displayMeshes, null);
  assert.equal(state.qualifiedFaceScene, null);
  assert.equal(state.mixedDepth, null);
  assert.equal(state.shell, null);
  assert.equal(state.uniformCurve, null);
  assert.equal(state.selectedUniformCurve, null);
  assert.equal(state.motion, null);
  assert.equal(state.geometryMotion, null);
  assert.equal(state.measurement, null);
  assert.equal(state.curveMeasurement, null);
  assert.equal(state.surfaceCurveMeasurement, null);
  assert.equal(state.nativeMeasurement, null);
  assert.equal(state.fluidFrame, null);
  assert.equal(state.clothFrame, null);
  assert.deepEqual(state.surfaceMaterials, []);
  assert.equal(state.lighting, null);
}

test('Viewer.dispose releases all GPU geometries and CPU scene references across every supported scene mode', () => {
  // 1. Document mode (with selection, lighting override and native measurement cache).
  {
    const f = makeLiveViewer(0.15);
    const parsed = extraApi.parseBaroCadDocument(docWire);
    f.viewer.loadDocument(parsed, {
      native: { sourceVersion: 0, countU: 4, countV: 4, unitsPerMillimeter: 1,
        curveDisplay: { version: 1, chordToleranceMM: 0.02, maxSegments: 512, maxDepth: 16 } },
      basis: 'authored-xyz-matches-rhyup',
      bodyIds: ['body_0_surface', 'body_0_curve'],
    });
    const st = f.viewer.getState();
    f.viewer.selectGeometry(st.visibleGeometry[0]);
    f.viewer.setLighting({ ambientStrength: 0.25, directionalStrength: 0.75, direction: [0, 1, 1] });
    f.viewer.measureNativePoints(
      { kind: 'surface', modelId: st.surfaces[0].modelId, surfaceId: st.surfaces[0].surfaceId, u: 0.25, v: 0.25 },
      { kind: 'curve', modelId: st.curves[0].modelId, curveId: st.curves[0].curveId, t: 2 },
    );
    assert.ok(f.core.geometries.size > 0);
    f.viewer.dispose();
    f.viewer.dispose(); // idempotent
    assertFullyReleased(f.viewer.getState(), f.core);
  }

  // 2. Native Source0 mode.
  {
    const f = makeLiveViewer(0.1);
    f.viewer.loadNative('@model plain { version:0; length-unit:mm; @surface #s { type:nurbs; degree-u:1; degree-v:1; knots-u:[0,0,1,1]; knots-v:[0,0,1,1]; control-points:[[[0,0,0],[0,5,0]],[[5,0,0],[5,5,0]]]; weights:[[1,1],[1,1]]; } }', {
      sourceVersion: 0, countU: 3, countV: 3,
    });
    assert.ok(f.core.geometries.size > 0);
    f.viewer.dispose();
    assertFullyReleased(f.viewer.getState(), f.core);
  }

  // 3. IGES-prepared document mode.
  {
    const f = makeLiveViewer(0.15);
    const parsed = extraApi.parseBaroCadDocument(docWire);
    const iges = extraApi.exportIGES(parsed.compiledAssets[0].model, ['guide_path_native', 'support_patch_native']).iges;
    const prepared = extraApi.prepareViewerIgesDocument(iges);
    f.viewer.loadDocument(prepared.document, {
      native: { sourceVersion: 0, countU: 4, countV: 4, unitsPerMillimeter: 1,
        curveDisplay: { version: 1, chordToleranceMM: 0.02, maxSegments: 512, maxDepth: 16 } },
      basis: 'authored-xyz-matches-rhyup',
      bodyIds: ['iges_body_d1', 'iges_body_d3'],
    });
    assert.ok(f.core.geometries.size > 0);
    f.viewer.dispose();
    assertFullyReleased(f.viewer.getState(), f.core);
  }

  // 4. Assembly mode.
  {
    const f = makeLiveViewer(0.15);
    f.viewer.loadAssembly(extraApi.parseBaroCadAssembly(assemblyWire), {
      native: { sourceVersion: 0, countU: 3, countV: 3,
        curveDisplay: { version: 1, chordToleranceMM: 0.02, maxSegments: 512, maxDepth: 16 } },
      basis: 'authored-xyz-matches-rhyup',
      instanceIds: ['child', 'surface_grandchild'],
    });
    assert.ok(f.core.geometries.size > 0);
    f.viewer.dispose();
    assertFullyReleased(f.viewer.getState(), f.core);
  }

  // 5. Display-mesh mode.
  {
    const f = makeLiveViewer(0.1);
    f.viewer.loadDisplayMeshes({
      version: 0,
      revision: 1,
      sourceFrame: 'right-handed-z-up',
      sourceUnit: 'mm',
      bodies: [{
        bodyId: 'tri',
        positions: new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0]),
        normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
        indices: new Uint32Array([0, 1, 2]),
      }],
    });
    assert.ok(f.core.geometries.size > 0);
    f.viewer.dispose();
    assertFullyReleased(f.viewer.getState(), f.core);
  }

  // 6. Qualified-face mode.
  {
    const f = makeLiveViewer(1);
    f.viewer.loadQualifiedFaceScene({
      version: 0,
      basis: 'authored-xyz-matches-rhyup',
      countU: 5,
      countV: 5,
      assets: [
        { ...structuredClone(faceRequest.assets[0]), color: [0.4, 0.7, 0.9] },
        { ...structuredClone(faceRequest.assets[1]), color: [0.9, 0.5, 0.3] },
      ],
      camera: { eye: [20, 15, 25], target: [5, 5, 5], up: [0, 1, 0], fovY: 45, near: 0.1, far: 200 },
      translateScene: [0, 0, 0],
    });
    assert.ok(f.core.geometries.size > 0);
    f.viewer.dispose();
    assertFullyReleased(f.viewer.getState(), f.core);
  }
});

test('Viewer.dispose clears CPU state even if presenter.dispose throws and rejects all post-dispose mutations', () => {
  let disposeCalls = 0;
  const presenter = {
    show() {},
    setLighting() {},
    setSize() {},
    dispose() { disposeCalls++; throw new Error('presenter dispose fault'); },
  };
  const canvas = new MockCanvas();
  const viewer = new extraApi.Viewer(canvas, { mmToSceneUnit: 0.15, background: [0, 0, 0] }, presenter);
  const parsed = extraApi.parseBaroCadDocument(docWire);
  viewer.loadDocument(parsed, {
    native: { sourceVersion: 0, countU: 3, countV: 3, unitsPerMillimeter: 1,
      curveDisplay: { version: 1, chordToleranceMM: 0.02, maxSegments: 512, maxDepth: 16 } },
    basis: 'authored-xyz-matches-rhyup',
    bodyIds: ['body_0_surface'],
  });
  const pointer = viewer.attachPointerControls();
  const keyboard = viewer.attachKeyboardControls();
  assert.ok([...canvas.listeners.values()].some(count => count > 0));

  assert.throws(() => viewer.dispose(), /presenter dispose fault/);
  // Second dispose is a no-op and does not invoke presenter.dispose again.
  viewer.dispose();
  assert.equal(disposeCalls, 1);

  const st = viewer.getState();
  assert.equal(st.status, 'disposed');
  assert.equal(st.document, null);
  assert.deepEqual(st.packets, []);
  assert.deepEqual(st.documentBodies, []);

  // Every post-dispose API call is explicitly rejected.
  const calls = [
    () => viewer.clear(),
    () => viewer.fit(),
    () => viewer.orbit(0.1, 0.1),
    () => viewer.pan(0.1, 0.1),
    () => viewer.zoom(1.1),
    () => viewer.resize(320, 240),
    () => viewer.pick(10, 10),
    () => viewer.pickGeometry({ xCss: 10, yCss: 10 }),
    () => viewer.select(null),
    () => viewer.selectGeometry(null),
    () => viewer.setVisibleGeometry([]),
    () => viewer.setLighting(null),
    () => viewer.captureReviewState(),
    () => viewer.applyReviewState({}),
    () => viewer.readPixels(),
    () => viewer.attachPointerControls(),
    () => viewer.attachKeyboardControls(),
  ];
  for (const call of calls) {
    assert.throws(call, /Viewer is disposed/);
  }

  // Disposing controls detaches all canvas listeners cleanly.
  pointer.dispose();
  keyboard.dispose();
  for (const [eventType, count] of canvas.listeners.entries()) {
    assert.equal(count, 0, `listener leaked for ${eventType}`);
  }
});

test('in-flight async loadDocumentUrl rejects cleanly if Viewer is disposed before fetch resolves', async () => {
  const f = makeLiveViewer(0.15);
  const previousFetch = globalThis.fetch;
  let resolveFetch;
  const pendingFetch = new Promise(resolve => { resolveFetch = resolve; });
  globalThis.fetch = () => pendingFetch;
  try {
    const loadPromise = f.viewer.loadDocumentUrl(
      'https://example.invalid/doc.json',
      {
        native: { sourceVersion: 0, countU: 3, countV: 3, unitsPerMillimeter: 1,
          curveDisplay: { version: 1, chordToleranceMM: 0.02, maxSegments: 512, maxDepth: 16 } },
        basis: 'authored-xyz-matches-rhyup',
        bodyIds: ['body_0_surface'],
      },
    );
    f.viewer.dispose();
    resolveFetch(new Response(docWire, {
      status: 200,
      headers: { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(docWire)) },
    }));
    await assert.rejects(loadPromise, /Viewer is disposed/);
    assertFullyReleased(f.viewer.getState(), f.core);
  } finally {
    globalThis.fetch = previousFetch;
  }
});
