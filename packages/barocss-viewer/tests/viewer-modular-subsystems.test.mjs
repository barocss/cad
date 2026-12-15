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
export { prepareViewerReviewCandidate } from './packages/barocss-viewer/src/viewer-review.ts';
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

const { computeOrbitCamera, computePanCamera, computeZoomCamera, attachViewerKeyboardControls, projectNativePointToScreen, prepareViewerReviewCandidate } = api;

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
