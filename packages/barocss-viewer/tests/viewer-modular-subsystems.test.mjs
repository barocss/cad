import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const root = new URL('../../../', import.meta.url);
const built = await build({
  stdin: {
    contents: `
export { computeOrbitCamera, computePanCamera, computeZoomCamera } from './packages/barocss-viewer/src/viewer-camera.ts';
export { attachViewerKeyboardControls } from './packages/barocss-viewer/src/viewer-controls.ts';
export { projectNativePointToScreen } from './packages/barocss-viewer/src/viewer-native-measurement.ts';
export { pickViewerSurface, pickViewerGeometry } from './packages/barocss-viewer/src/viewer-picking.ts';
export { Presenter, itemsOf } from './packages/barocss-viewer/src/presenter.ts';
export { projectWorldPointToScreen } from './packages/barocss-viewer/src/review-plugin.ts';
export { prepareViewerReviewCandidate } from './packages/barocss-viewer/src/viewer-review.ts';
export { Camera as GpuCamera, zoom as gpuZoom } from './packages/barocss-gpu/src/viewer/index.ts';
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

const temp = await mkdtemp(tmpdir() + '/viewer-modular-subsystems-');
let api;
try {
  await writeFile(temp + '/subsystems.mjs', built.outputFiles[0].contents);
  api = await import(pathToFileURL(temp + '/subsystems.mjs').href);
} finally {
  await rm(temp, { recursive: true });
}

const {
  computeOrbitCamera,
  computePanCamera,
  computeZoomCamera,
  attachViewerKeyboardControls,
  projectNativePointToScreen,
  pickViewerSurface,
  pickViewerGeometry,
  Presenter,
  itemsOf,
  projectWorldPointToScreen,
  prepareViewerReviewCandidate,
  GpuCamera,
  gpuZoom,
} = api;

const BASE_CAMERA = {
  eye: [0, 0, 10],
  target: [0, 0, 0],
  up: [0, 1, 0],
  fovY: 45,
  near: 0.01,
  far: 1000,
};

test('viewer-camera pure helpers preserve orbit distance, pan translation, and zoom clip scaling', () => {
  const orbited = computeOrbitCamera(BASE_CAMERA, Math.PI / 2, 0);
  const distBefore = Math.hypot(...BASE_CAMERA.eye);
  const distAfter = Math.hypot(...orbited.eye);
  assert.ok(Math.abs(distAfter - distBefore) < 1e-9);
  assert.ok(Math.abs(orbited.eye[0] - 10) < 1e-6);
  assert.ok(Math.abs(orbited.eye[2]) < 1e-6);

  const panned = computePanCamera(BASE_CAMERA, 2, -1);
  assert.deepEqual(panned.target.map(n => Number(n.toFixed(6))), [2, -1, 0]);
  assert.deepEqual(panned.eye.map(n => Number(n.toFixed(6))), [2, -1, 10]);

  const zoomed = computeZoomCamera(BASE_CAMERA, 2);
  assert.ok(Math.abs(zoomed.eye[2] - 5) < 1e-9);
  assert.ok(Math.abs(zoomed.near - 0.005) < 1e-9);
  assert.ok(Math.abs(zoomed.far - 5000) < 1e-6);
});

test('projectNativePointToScreen projects visible native points into CSS coordinates and returns null outside frustum', () => {
  const canvas = {
    width: 800,
    height: 600,
    getBoundingClientRect: () => ({ width: 400, height: 300 }),
  };
  const center = projectNativePointToScreen(
    { kind: 'surface', ref: { modelId: 'm1', surfaceId: 's1' }, u: 0.5, v: 0.5, pointMM: [0, 0, 0] },
    undefined,
    1,
    BASE_CAMERA,
    canvas,
    null,
  );
  assert.ok(center);
  assert.ok(Math.abs(center.xCss - 200) < 1e-6);
  assert.ok(Math.abs(center.yCss - 150) < 1e-6);
  assert.ok(Math.abs(center.depthScene - 10) < 1e-6);

  const behind = projectNativePointToScreen(
    { kind: 'surface', ref: { modelId: 'm1', surfaceId: 's1' }, u: 0.5, v: 0.5, pointMM: [0, 0, 20] },
    undefined,
    1,
    BASE_CAMERA,
    canvas,
    null,
  );
  assert.equal(behind, null);
});

test('prepareViewerReviewCandidate validates scene pins, visibility, and material guards deterministically', () => {
  const scene = { kind: 'document', id: 'doc-1', revision: 1, mmToSceneUnit: 0.001, members: ['["b1"]'] };
  const refA = { kind: 'surface', modelId: 'm1', surfaceId: 's1' };
  const refB = { kind: 'curve', modelId: 'm1', curveId: 'c1' };

  const candidate = prepareViewerReviewCandidate(
    {
      schema: 'barocss-viewer-review',
      version: 1,
      scene,
      camera: BASE_CAMERA,
      visibleGeometry: [refA],
      selectedGeometry: refA,
    },
    {
      scene,
      inventory: [refA, refB],
      hasClothFrame: false,
      hasFluidFrame: false,
      surfaceMaterials: [],
    },
  );
  assert.equal(candidate.visible.length, 1);
  assert.equal(candidate.hidden.length, 1);
  assert.deepEqual(candidate.surface, { modelId: 'm1', surfaceId: 's1' });

  assert.throws(
    () => prepareViewerReviewCandidate(
      {
        schema: 'barocss-viewer-review',
        version: 1,
        scene,
        camera: BASE_CAMERA,
        visibleGeometry: [refB],
        selectedGeometry: refA,
      },
      {
        scene,
        inventory: [refA, refB],
        hasClothFrame: false,
        hasFluidFrame: false,
        surfaceMaterials: [],
      },
    ),
    /Review selection must be visible/,
  );
});

test('attachViewerKeyboardControls ignores Safari/WebKit IME keyCode === 229 events while preserving normal F/Escape shortcuts', () => {
  const listeners = new Map();
  const canvas = {
    addEventListener(type, fn) { listeners.set(type, fn); },
    removeEventListener(type, fn) { if (listeners.get(type) === fn) listeners.delete(type); },
  };
  let fitCount = 0;
  let clearCount = 0;
  const controls = attachViewerKeyboardControls(canvas, {
    isDisposed: () => false,
    fit: () => { fitCount += 1; },
    selectGeometry: (v) => { if (v === null) clearCount += 1; },
  });
  try {
    const keydown = listeners.get('keydown');
    assert.equal(typeof keydown, 'function');

    // Safari/WebKit IME composition end fires isComposing: false with keyCode === 229 -> MUST be ignored!
    let prevented = 0;
    keydown({ target: canvas, repeat: false, isComposing: false, keyCode: 229, key: 'f', altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, preventDefault: () => { prevented += 1; } });
    keydown({ target: canvas, repeat: false, isComposing: false, keyCode: 229, key: 'Escape', altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, preventDefault: () => { prevented += 1; } });
    assert.equal(fitCount, 0);
    assert.equal(clearCount, 0);
    assert.equal(prevented, 0);

    // Normal F and Escape fire as expected.
    keydown({ target: canvas, repeat: false, isComposing: false, keyCode: 70, key: 'f', altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, preventDefault: () => { prevented += 1; } });
    keydown({ target: canvas, repeat: false, isComposing: false, keyCode: 27, key: 'Escape', altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, preventDefault: () => { prevented += 1; } });
    assert.equal(fitCount, 1);
    assert.equal(clearCount, 1);
    assert.equal(prevented, 2);
  } finally {
    controls.dispose();
  }
});

test('#3963 computeOrbitCamera guards zero distance and clamps polar elevation without NaN eye contamination', () => {
  // 1. Coincident eye === target (distance === 0) must throw RangeError instead of producing [NaN, NaN, NaN]
  assert.throws(
    () => computeOrbitCamera({ ...BASE_CAMERA, eye: [0, 0, 0], target: [0, 0, 0] }, 0.25, 0.1),
    RangeError,
  );

  // 2. Polar eye where offset[1] === distance (plus sub-ulp rounding near ±1) remains finite
  const northPole = computeOrbitCamera({ ...BASE_CAMERA, eye: [0, 10, 0], target: [0, 0, 0] }, 0.5, 0.2);
  assert.ok(northPole.eye.every(Number.isFinite), `expected finite eye at north pole, got ${northPole.eye}`);
  assert.ok(Math.abs(Math.hypot(...northPole.eye) - 10) < 1e-6);

  const southPole = computeOrbitCamera({ ...BASE_CAMERA, eye: [0, -10, 0], target: [0, 0, 0] }, -0.5, -0.2);
  assert.ok(southPole.eye.every(Number.isFinite), `expected finite eye at south pole, got ${southPole.eye}`);
  assert.ok(Math.abs(Math.hypot(...southPole.eye) - 10) < 1e-6);
});

test('#3963 computeZoomCamera preserves near < far invariant across extreme repeated zoom-in and zoom-out', () => {
  // Repeated extreme zoom-in (factor = 10 × 12 iterations would push distance <= 1e-11 without clamping)
  let camIn = BASE_CAMERA;
  for (let i = 0; i < 12; i++) {
    camIn = computeZoomCamera(camIn, 10);
    assert.ok(camIn.eye.every(Number.isFinite));
    assert.ok(Number.isFinite(camIn.near) && Number.isFinite(camIn.far) && camIn.near > 0 && camIn.near < camIn.far);
  }

  // Repeated extreme zoom-out (factor = 0.1 × 12 iterations would push distance >= 1e13 without clamping)
  let camOut = BASE_CAMERA;
  for (let i = 0; i < 12; i++) {
    camOut = computeZoomCamera(camOut, 0.1);
    assert.ok(camOut.eye.every(Number.isFinite));
    assert.ok(Number.isFinite(camOut.near) && Number.isFinite(camOut.far) && camOut.near > 0 && camOut.near < camOut.far);
  }
});

test('#3963 projectNativePointToScreen rejects zero-sized backing canvas instead of bypassing frustum check with NaN', () => {
  const pt = { kind: 'surface', ref: { modelId: 'm1', surfaceId: 's1' }, u: 0.5, v: 0.5, pointMM: [0, 0, 0] };
  for (const [w, h] of [[0, 0], [0, 600], [800, 0], [-10, 600], [Number.NaN, 600], [800, Number.POSITIVE_INFINITY]]) {
    const zeroCanvas = {
      width: w,
      height: h,
      getBoundingClientRect: () => ({ width: 400, height: 300 }),
    };
    assert.throws(
      () => projectNativePointToScreen(pt, undefined, 1, BASE_CAMERA, zeroCanvas, null),
      RangeError,
      `expected RangeError for backing canvas ${w}x${h}`,
    );
  }
});

test('#4042 computeZoomCamera expands far clipping plane past distance when zooming out beyond 10000', () => {
  // Large-scene camera at distance = 5000 zoomed out by factor = 0.25 -> distance = 20000
  const largeCam = { ...BASE_CAMERA, eye: [0, 0, 5000], target: [0, 0, 0], near: 5, far: 10000 };
  const z20k = computeZoomCamera(largeCam, 0.25);
  const d20k = Math.hypot(z20k.eye[0] - z20k.target[0], z20k.eye[1] - z20k.target[1], z20k.eye[2] - z20k.target[2]);
  assert.ok(Math.abs(d20k - 20000) < 1e-6);
  assert.ok(z20k.near < d20k && d20k < z20k.far, `expected near (${z20k.near}) < distance (${d20k}) < far (${z20k.far})`);

  // Repeated zoom-out all the way to MAX_ZOOM_DISTANCE (1e6) must always keep near < distance < far
  let cam = largeCam;
  for (let i = 0; i < 10; i++) {
    cam = computeZoomCamera(cam, 0.1);
    const dist = Math.hypot(cam.eye[0] - cam.target[0], cam.eye[1] - cam.target[1], cam.eye[2] - cam.target[2]);
    assert.ok(cam.near > 0 && cam.near < dist && dist < cam.far, `step ${i}: expected near (${cam.near}) < dist (${dist}) < far (${cam.far})`);
  }
  const maxDist = Math.hypot(cam.eye[0] - cam.target[0], cam.eye[1] - cam.target[1], cam.eye[2] - cam.target[2]);
  assert.ok(Math.abs(maxDist - 1e6) < 1e-3);
  assert.ok(cam.far > maxDist, `far (${cam.far}) must exceed MAX_ZOOM_DISTANCE (${maxDist})`);
});

test('#4043 orthographic surface/curve picking and native measurement projection match orthographic viewport math', () => {
  const canvas = {
    width: 800,
    height: 400, // aspect = 2
    getBoundingClientRect: () => ({ width: 800, height: 400 }),
  };
  // Orthographic camera looking down -Z from z=20 with orthoHeight = 10 -> halfH = 5, halfW = 10
  // Viewport maps world X in [-10, +10] to xCss in [0, 800] and world Y in [-5, +5] to yCss in [400, 0]
  // REGARDLESS of depth Z!
  const orthoCam = {
    eye: [0, 0, 20],
    target: [0, 0, 0],
    up: [0, 1, 0],
    fovY: 45,
    near: 0.1,
    far: 100,
    projection: 'orthographic',
    orthoHeight: 10,
  };

  // 1. projectNativePointToScreen matches review-plugin projectWorldPointToScreen in orthographic mode,
  //    and projects two points at the SAME (x=5, y=2.5) with DIFFERENT depths (z=12 vs z=-8) to the EXACT same pixel!
  const nearPt = { kind: 'surface', ref: { modelId: 'm1', surfaceId: 's1' }, u: 0.5, v: 0.5, pointMM: [5, 2.5, 12] };
  const farPt = { kind: 'surface', ref: { modelId: 'm1', surfaceId: 's1' }, u: 0.5, v: 0.5, pointMM: [5, 2.5, -8] };
  const pNear = projectNativePointToScreen(nearPt, undefined, 1, orthoCam, canvas, null);
  const pFar = projectNativePointToScreen(farPt, undefined, 1, orthoCam, canvas, null);
  const pReview = projectWorldPointToScreen([5, 2.5, 12], orthoCam, 800, 400, 1);

  assert.ok(pNear && pFar);
  // ndcX = 5 / 10 = 0.5 -> xCss = 800 * 0.75 = 600; ndcY = 2.5 / 5 = 0.5 -> yCss = 400 * 0.25 = 100
  assert.ok(Math.abs(pNear.xCss - 600) < 1e-6 && Math.abs(pNear.yCss - 100) < 1e-6);
  assert.ok(Math.abs(pFar.xCss - 600) < 1e-6 && Math.abs(pFar.yCss - 100) < 1e-6);
  assert.ok(Math.abs(pNear.xCss - pReview.xCss) < 1e-6 && Math.abs(pNear.yCss - pReview.yCss) < 1e-6);
  assert.ok(Math.abs(pNear.depthScene - 8) < 1e-6);
  assert.ok(Math.abs(pFar.depthScene - 28) < 1e-6);

  // Perspective camera would project nearPt and farPt to very different pixels
  const perspCam = { ...orthoCam, projection: 'perspective' };
  const pNearPersp = projectNativePointToScreen(nearPt, undefined, 1, perspCam, canvas, null);
  const pFarPersp = projectNativePointToScreen(farPt, undefined, 1, perspCam, canvas, null);
  assert.ok(pNearPersp && pFarPersp);
  assert.ok(Math.abs(pNearPersp.xCss - pFarPersp.xCss) > 50, 'perspective projection must diverge across depth');

  // 2. Orthographic surface picking casts a parallel ray along forward (-Z) from (x=5, y=2.5, z=20).
  //    Place a small 2x2 quad centered at (5, 2.5, 12) (depth = 8):
  //    - In ortho mode, pixel (600, 100) hits (5, 2.5, 12) dead-center!
  //    - Under a perspective ray from (0,0,20), pixel (600, 100) has slope dx/dz = 0.5*tan(22.5°)*2 ≈ 0.414 -> at depth=8, x ≈ 3.31 (MISSES [4..6]!)
  const quadPositions = new Float64Array([
    4, 1.5, 12,
    6, 1.5, 12,
    6, 3.5, 12,
    4, 3.5, 12,
  ]);
  const quadIndices = new Uint32Array([0, 1, 2, 0, 2, 3]);
  const quadParams = new Float64Array([0, 0, 1, 0, 1, 1, 0, 1]);
  const pickCtx = {
    canvas,
    camera: orthoCam,
    mmToSceneUnit: 1,
    packets: [{
      modelId: 'm1',
      packet: { surfaceId: 's_quad', positions: quadPositions, indices: quadIndices, parameters: quadParams },
    }],
    curves: [],
    motion: null,
    geometryMotion: null,
    visible: () => true,
    nativeModel: () => null,
  };

  const orthoHit = pickViewerSurface(pickCtx, 600, 100);
  assert.ok(orthoHit, 'orthographic parallel ray at (600, 100) must hit quad centered at (5, 2.5, 12)');
  assert.equal(orthoHit.ref.surfaceId, 's_quad');
  assert.ok(Math.abs(orthoHit.positionScene[0] - 5) < 1e-6);
  assert.ok(Math.abs(orthoHit.positionScene[1] - 2.5) < 1e-6);
  assert.ok(Math.abs(orthoHit.positionScene[2] - 12) < 1e-6);
  assert.ok(Math.abs(orthoHit.distanceScene - 8) < 1e-6);

  // Confirm perspective mode misses at the same pixel (proving the pick genuinely switched to orthographic!)
  const perspMiss = pickViewerSurface({ ...pickCtx, camera: perspCam }, 600, 100);
  assert.equal(perspMiss, null);

  // 3. Orthographic curve picking on a sloped 3D line segment from (-5, 0, 15) to (+5, 0, -5):
  //    At screen center (400, 200) -> world X = 0, Y = 0 -> midpoint parameter t = 0.5, Z = 5 (linear affine interpolation, NOT perspective-warped!).
  const lineCurve = {
    kind: 'curve',
    id: 'c1',
    degree: 1,
    knots: [0, 0, 1, 1],
    controlPoints: [[-5, 0, 15], [5, 0, -5]],
    weights: [1, 1],
  };
  const curvePick = pickViewerGeometry(
    {
      ...pickCtx,
      packets: [],
      curves: [{
        modelId: 'm1',
        sampleVersion: 3,
        sample: {
          curveId: 'c1',
          pointsMM: [[-5, 0, 15], [5, 0, -5]],
          parameters: [0, 1],
        },
      }],
      nativeModel: () => ({ objects: [lineCurve] }),
    },
    { xCss: 400, yCss: 200 },
    { kinds: ['curve'], curveTolerancePx: 4 },
  );
  assert.ok(curvePick && curvePick.kind === 'curve', 'orthographic curve pick must hit sloped line at viewport center');
  assert.ok(Math.abs(curvePick.parameterApprox - 0.5) < 1e-5, `expected affine midpoint t=0.5, got ${curvePick.parameterApprox}`);
  assert.ok(Math.abs(curvePick.displayPositionScene[2] - 5) < 1e-4, `expected linear midpoint z=5, got ${curvePick.displayPositionScene[2]}`);

  // 4. Orthographic without explicit orthoHeight falls back cleanly to 2 * focusDistance * tan(fovY / 2)
  const orthoDefaultCam = { ...orthoCam, orthoHeight: undefined };
  const pDefault = projectNativePointToScreen(nearPt, undefined, 1, orthoDefaultCam, canvas, null);
  const pDefaultReview = projectWorldPointToScreen([5, 2.5, 12], orthoDefaultCam, 800, 400, 1);
  assert.ok(pDefault);
  assert.ok(Math.abs(pDefault.xCss - pDefaultReview.xCss) < 1e-6 && Math.abs(pDefault.yCss - pDefaultReview.yCss) < 1e-6);
});

test('#4079 computeZoomCamera scales explicit orthographic orthoHeight and keeps picking, projection, and Presenter point sizing consistent', () => {
  const canvas = {
    width: 800,
    height: 400, // aspect = 2
    getBoundingClientRect: () => ({ width: 800, height: 400 }),
  };
  const orthoCam = {
    eye: [0, 0, 100],
    target: [0, 0, 0],
    up: [0, 1, 0],
    fovY: 45,
    near: 0.1,
    far: 1000,
    projection: 'orthographic',
    orthoHeight: 100,
  };

  // 1. 2x zoom-in scales distance (100 -> 50) AND explicit orthoHeight (100 -> 50); 0.5x zoom-out restores 100
  const zoomedIn = computeZoomCamera(orthoCam, 2);
  assert.ok(Math.abs(zoomedIn.eye[2] - 50) < 1e-9);
  assert.equal(zoomedIn.projection, 'orthographic');
  assert.ok(Math.abs(zoomedIn.orthoHeight - 50) < 1e-9, `expected orthoHeight=50, got ${zoomedIn.orthoHeight}`);
  const zoomedBack = computeZoomCamera(zoomedIn, 0.5);
  assert.ok(Math.abs(zoomedBack.eye[2] - 100) < 1e-9);
  assert.ok(Math.abs(zoomedBack.orthoHeight - 100) < 1e-9);

  // 2. Projection and picking reflect the 2x zoomed orthographic frustum (halfH = 25, halfW = 50)
  //    World point (25, 12.5, 10):
  //      - Before zoom (halfW=100, halfH=50): ndc = (0.25, 0.25) -> xCss = 500, yCss = 150
  //      - After 2x zoom (halfW=50, halfH=25): ndc = (0.5, 0.5) -> xCss = 600, yCss = 100
  const pt = { kind: 'surface', ref: { modelId: 'm1', surfaceId: 's1' }, u: 0.5, v: 0.5, pointMM: [25, 12.5, 10] };
  const beforeNative = projectNativePointToScreen(pt, undefined, 1, orthoCam, canvas, null);
  const afterNative = projectNativePointToScreen(pt, undefined, 1, zoomedIn, canvas, null);
  const afterReview = projectWorldPointToScreen([25, 12.5, 10], zoomedIn, 800, 400, 1);
  assert.ok(beforeNative && afterNative);
  assert.ok(Math.abs(beforeNative.xCss - 500) < 1e-6 && Math.abs(beforeNative.yCss - 150) < 1e-6);
  assert.ok(Math.abs(afterNative.xCss - 600) < 1e-6 && Math.abs(afterNative.yCss - 100) < 1e-6);
  assert.ok(Math.abs(afterReview.xCss - 600) < 1e-6 && Math.abs(afterReview.yCss - 100) < 1e-6);

  // Quad centered at (25, 12.5, 10) must be hit at pixel (600, 100) ONLY after 2x zoom
  const quadPositions = new Float64Array([
    24, 11.5, 10,
    26, 11.5, 10,
    26, 13.5, 10,
    24, 13.5, 10,
  ]);
  const pickCtx = {
    canvas,
    camera: zoomedIn,
    mmToSceneUnit: 1,
    packets: [{
      modelId: 'm1',
      packet: {
        surfaceId: 's_zoom',
        positions: quadPositions,
        indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
        parameters: new Float64Array([0, 0, 1, 0, 1, 1, 0, 1]),
      },
    }],
    curves: [],
    motion: null,
    geometryMotion: null,
    visible: () => true,
    nativeModel: () => null,
  };
  const hitAfter = pickViewerSurface(pickCtx, 600, 100);
  assert.ok(hitAfter, '2x zoomed orthographic pick at (600, 100) must hit quad at (25, 12.5, 10)');
  assert.ok(Math.abs(hitAfter.positionScene[0] - 25) < 1e-6 && Math.abs(hitAfter.positionScene[1] - 12.5) < 1e-6);
  assert.equal(pickViewerSurface({ ...pickCtx, camera: orthoCam }, 600, 100), null);

  // 3. Extreme repeated zoom-in & zoom-out clamp orthoHeight safely without 0/NaN/Infinity
  let camIn = orthoCam;
  for (let i = 0; i < 16; i++) {
    camIn = computeZoomCamera(camIn, 10);
    assert.ok(Number.isFinite(camIn.orthoHeight) && camIn.orthoHeight >= 1e-4);
  }
  const clampedAtMin = computeZoomCamera(camIn, 10);
  assert.equal(clampedAtMin.orthoHeight, camIn.orthoHeight, 'orthoHeight stays locked once distance hits MIN_ZOOM_DISTANCE');

  let camOut = orthoCam;
  for (let i = 0; i < 16; i++) {
    camOut = computeZoomCamera(camOut, 0.1);
    assert.ok(Number.isFinite(camOut.orthoHeight) && camOut.orthoHeight <= 2e6);
  }
  const clampedAtMax = computeZoomCamera(camOut, 0.1);
  assert.equal(clampedAtMax.orthoHeight, camOut.orthoHeight, 'orthoHeight stays locked once distance hits MAX_ZOOM_DISTANCE');

  // 4. Perspective and orthographic cameras without valid explicit orthoHeight do not synthesize orthoHeight
  const orthoNoHeight = computeZoomCamera({ ...orthoCam, orthoHeight: undefined }, 2);
  assert.equal(orthoNoHeight.orthoHeight, undefined);
  const persp = computeZoomCamera({ ...BASE_CAMERA, projection: 'perspective' }, 2);
  assert.equal(persp.orthoHeight, undefined);

  // 5. Presenter.show sizes point dots using resolveOrthoHalfHeight (explicit orthoHeight / canvas.height)
  const recordedPointRadii = [];
  let recordedProjection = 'perspective';
  const fakeCore = {
    canvas: { width: 800, height: 400 },
    camera: { projection: 'perspective', position: [0, 0, 10], target: [0, 0, 0], up: [0, 1, 0], fovY: 45, near: 0.1, far: 1000, autoClip: false },
    lights: [],
    environment: {},
    setBackground() {},
    createGeometry() { return { dispose() {} }; },
    add(_geom, opts) {
      if (opts?.instances?.transforms) {
        recordedPointRadii.push(opts.instances.transforms[0]);
      }
      recordedProjection = fakeCore.camera.projection;
      return { remove() {}, geometry: { dispose() {} } };
    },
    requestRender() {},
  };
  const presenter = new Presenter(fakeCore);
  const pointItems = [{ kind: 'points', positions: new Float32Array([0, 0, 0]), color: [1, 1, 1], sizePx: 10 }];
  presenter.show({ items: pointItems, camera: orthoCam, lighting: null, background: [0, 0, 0], mmToScene: 1 });
  presenter.show({ items: pointItems, camera: zoomedIn, lighting: null, background: [0, 0, 0], mmToScene: 1 });
  assert.equal(recordedProjection, 'orthographic');
  // Before zoom: orthoHeight=100, height=400 -> pixel=0.25 -> r = (10/2)*0.25 = 1.25
  // After 2x zoom: orthoHeight=50, height=400 -> pixel=0.125 -> r = (10/2)*0.125 = 0.625
  assert.ok(Math.abs(recordedPointRadii[0] - 1.25) < 1e-6, `expected r=1.25 before zoom, got ${recordedPointRadii[0]}`);
  assert.ok(Math.abs(recordedPointRadii[1] - 0.625) < 1e-6, `expected r=0.625 after 2x zoom, got ${recordedPointRadii[1]}`);
});

test('#4103 Presenter.show syncs explicit orthoHeight onto a real @barocss/gpu Camera so GPU projection, ray, unproject, and picking match 1:1', () => {
  const realCamera = new GpuCamera();
  const fakeCore = {
    canvas: { width: 800, height: 400 },
    camera: realCamera,
    lights: [],
    environment: {},
    setBackground() {},
    createGeometry() { return { dispose() {} }; },
    add() { return { remove() {}, geometry: { dispose() {} } }; },
    requestRender() {},
  };
  const presenter = new Presenter(fakeCore);
  const orthoCam = {
    eye: [0, 0, 100],
    target: [0, 0, 0],
    up: [0, 1, 0],
    fovY: 45,
    near: 0.1,
    far: 1000,
    projection: 'orthographic',
    orthoHeight: 100,
  };

  // 1. Explicit orthoHeight=100 overrides distance*tan(fovY/2) (~41.421) on real GpuCamera
  presenter.show({ items: [], camera: orthoCam, lighting: null, background: [0, 0, 0], mmToScene: 1 });
  assert.equal(realCamera.projection, 'orthographic');
  assert.equal(realCamera.orthoHalfHeight, 50);
  assert.equal(realCamera.halfHeight, 50);
  assert.equal(realCamera.state().orthoHalfHeight, 50);

  // Projection matrix (aspect = 2 -> halfW = 100, halfH = 50 -> P[0] = 1/100, P[5] = 1/50)
  const P = realCamera.projectionMatrix(2);
  assert.ok(Math.abs(P[0] - 1 / 100) < 1e-6, `expected P[0]=0.01, got ${P[0]}`);
  assert.ok(Math.abs(P[5] - 1 / 50) < 1e-6, `expected P[5]=0.02, got ${P[5]}`);

  // GPU ray & unproject at NDC (0.5, 0.5) must match world (50, 25, z) and review-plugin projection 1:1
  const ray = realCamera.ray(0.5, 0.5, 2);
  assert.ok(Math.abs(ray.origin[0] - 50) < 1e-5, `expected ray.origin.x=50, got ${ray.origin[0]}`);
  assert.ok(Math.abs(ray.origin[1] - 25) < 1e-5, `expected ray.origin.y=25, got ${ray.origin[1]}`);
  assert.ok(Math.abs(ray.direction[2] + 1) < 1e-6, `expected ray along -Z, got ${ray.direction}`);
  const unprojNear = realCamera.unproject(0.5, 0.5, 1, 2);
  assert.ok(Math.abs(unprojNear[0] - 50) < 1e-4 && Math.abs(unprojNear[1] - 25) < 1e-4);

  const screen = projectWorldPointToScreen([50, 25, 0], orthoCam, 800, 400, 1);
  // NDC (0.5, 0.5) -> xCss = 600, yCss = 100
  assert.ok(Math.abs(screen.xCss - 600) < 1e-5 && Math.abs(screen.yCss - 100) < 1e-5);

  // 2. After computeZoomCamera(orthoCam, 2), Presenter.show updates real GpuCamera to halfHeight=25 (P[5] = 1/25)
  const zoomedIn = computeZoomCamera(orthoCam, 2);
  presenter.show({ items: [], camera: zoomedIn, lighting: null, background: [0, 0, 0], mmToScene: 1 });
  assert.equal(realCamera.orthoHalfHeight, 25);
  assert.equal(realCamera.halfHeight, 25);
  const PZoom = realCamera.projectionMatrix(2);
  assert.ok(Math.abs(PZoom[0] - 1 / 50) < 1e-6, `expected zoomed P[0]=0.02, got ${PZoom[0]}`);
  assert.ok(Math.abs(PZoom[5] - 1 / 25) < 1e-6, `expected zoomed P[5]=0.04, got ${PZoom[5]}`);

  // GPU controls.zoom also scales explicit orthoHalfHeight consistently
  gpuZoom(realCamera, 0.5);
  assert.ok(Math.abs(realCamera.orthoHalfHeight - 12.5) < 1e-6, `expected gpuZoom orthoHalfHeight=12.5, got ${realCamera.orthoHalfHeight}`);
  assert.ok(Math.abs(realCamera.halfHeight - 12.5) < 1e-6);

  // 3. Camera.fit clears explicit orthoHalfHeight so fitted framing matches distance*tan(fovY/2)
  realCamera.fit({ min: [-10, -10, -10], max: [10, 10, 10] }, 2);
  assert.equal(realCamera.orthoHalfHeight, undefined);
  assert.equal(Object.hasOwn(realCamera.state(), 'orthoHalfHeight'), false);

  // 4. Switching back to perspective OR omitting orthoHeight clears orthoHalfHeight and restores distance*tan(fovY/2)
  presenter.show({ items: [], camera: orthoCam, lighting: null, background: [0, 0, 0], mmToScene: 1 });
  assert.equal(realCamera.orthoHalfHeight, 50);

  const expectedFallback = 100 * Math.tan((45 * Math.PI) / 360);
  presenter.show({ items: [], camera: { ...orthoCam, orthoHeight: undefined }, lighting: null, background: [0, 0, 0], mmToScene: 1 });
  assert.equal(realCamera.orthoHalfHeight, undefined);
  assert.ok(Math.abs(realCamera.halfHeight - expectedFallback) < 1e-6);

  presenter.show({ items: [], camera: orthoCam, lighting: null, background: [0, 0, 0], mmToScene: 1 });
  assert.equal(realCamera.orthoHalfHeight, 50);
  presenter.show({ items: [], camera: { ...orthoCam, projection: 'perspective' }, lighting: null, background: [0, 0, 0], mmToScene: 1 });
  assert.equal(realCamera.projection, 'perspective');
  assert.equal(realCamera.orthoHalfHeight, undefined);
  assert.ok(Math.abs(realCamera.halfHeight - expectedFallback) < 1e-6);
});

test('#4147 itemsOf and Presenter.show forward SurfaceMaterialBinding metallic, roughness, and opacity instead of dropping them', () => {
  const entries = [
    {
      kind: 'surface',
      ref: { modelId: 'm1', geometryId: 's_pbr' },
      color: [0.2, 0.3, 0.4],
      packet: {
        positions: new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0]),
        normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
        indices: new Uint32Array([0, 1, 2]),
      },
    },
    {
      kind: 'surface',
      ref: { modelId: 'm1', geometryId: 's_default' },
      color: [0.5, 0.5, 0.5],
      packet: {
        positions: new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0]),
        normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
        indices: new Uint32Array([0, 1, 2]),
      },
    },
  ];
  const materials = [
    {
      ref: { modelId: 'm1', geometryId: 's_pbr' },
      binding: { color: [0.8, 0.85, 0.9], metallic: 0.9, roughness: 0.15, opacity: 0.5 },
    },
  ];
  const drawn = itemsOf(entries, materials);
  assert.equal(drawn.length, 2);
  assert.deepEqual(drawn[0].color, [0.8, 0.85, 0.9]);
  assert.equal(drawn[0].metallic, 0.9);
  assert.equal(drawn[0].roughness, 0.15);
  assert.equal(drawn[0].opacity, 0.5);
  assert.deepEqual(drawn[1].color, [0.5, 0.5, 0.5]);
  assert.equal(drawn[1].metallic, undefined);
  assert.equal(drawn[1].roughness, undefined);
  assert.equal(drawn[1].opacity, undefined);

  const addedMaterials = [];
  const fakeCore = {
    canvas: { width: 400, height: 300 },
    camera: new GpuCamera(),
    lights: [],
    environment: {},
    setBackground() {},
    createGeometry() { return { dispose() {} }; },
    add(_geom, opts) {
      addedMaterials.push(opts.material);
      return { remove() {}, geometry: { dispose() {} } };
    },
    requestRender() {},
  };
  const presenter = new Presenter(fakeCore);
  presenter.show({ items: drawn, camera: BASE_CAMERA, lighting: null, background: [0, 0, 0], mmToScene: 0.01 });
  assert.equal(addedMaterials.length, 2);
  assert.deepEqual(addedMaterials[0].color, [0.8, 0.85, 0.9]);
  assert.equal(addedMaterials[0].metallic, 0.9);
  assert.equal(addedMaterials[0].roughness, 0.15);
  assert.equal(addedMaterials[0].opacity, 0.5);
  assert.equal(addedMaterials[1].metallic, 0);
  assert.equal(addedMaterials[1].roughness, 1);
  assert.equal(Object.hasOwn(addedMaterials[1], 'opacity'), false);
});
