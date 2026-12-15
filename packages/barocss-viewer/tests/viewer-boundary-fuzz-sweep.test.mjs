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
export { projectNativePointToScreen } from './packages/barocss-viewer/src/viewer-native-measurement.ts';
export { cameraForBounds, unit, rayTriangle } from './packages/barocss-viewer/src/viewer-math.ts';
export { pickViewerSurface, pickViewerGeometry } from './packages/barocss-viewer/src/viewer-picking.ts';
export { createFallbackCore, renderDisplayMeshesSvg } from './packages/barocss-viewer/src/fallback-presenter.ts';
export { lightsOf } from './packages/barocss-viewer/src/presenter.ts';
export { parseSectionPlane } from './packages/barocss-viewer/src/section-plane.ts';
export { projectWorldPointToScreen, formatReviewDistance, computeRevisionDiffSummary } from './packages/barocss-viewer/src/review-plugin.ts';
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

const temp = await mkdtemp(tmpdir() + '/viewer-boundary-fuzz-');
let api;
try {
  await writeFile(temp + '/fuzz.mjs', built.outputFiles[0].contents);
  api = await import(pathToFileURL(temp + '/fuzz.mjs').href);
} finally {
  await rm(temp, { recursive: true });
}

const {
  computeOrbitCamera,
  computePanCamera,
  computeZoomCamera,
  projectNativePointToScreen,
  cameraForBounds,
  unit,
  rayTriangle,
  pickViewerSurface,
  pickViewerGeometry,
  createFallbackCore,
  renderDisplayMeshesSvg,
  lightsOf,
  parseSectionPlane,
  projectWorldPointToScreen,
  formatReviewDistance,
  computeRevisionDiffSummary,
} = api;

const BAD_SCALARS = [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 0, -1];
const NON_FINITE = [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];

const VALID_CAMERA = {
  eye: [0, 0, 10],
  target: [0, 0, 0],
  up: [0, 1, 0],
  fovY: 45,
  near: 0.01,
  far: 1000,
};

const VALID_DISPLAY_MESH = {
  version: 0,
  sourceFrame: 'right-handed-z-up',
  sourceUnit: 'mm',
  revision: 0,
  bodies: [{
    bodyId: 'tri',
    positions: new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: new Uint32Array([0, 1, 2]),
  }],
};

test('#3963 fuzz: viewer-camera & viewer-math reject NaN/Infinity/zero/degenerate vectors and viewport sizes', () => {
  for (const bad of NON_FINITE) {
    assert.throws(() => unit([bad, 0, 0]), RangeError);
    assert.throws(() => computeOrbitCamera(VALID_CAMERA, bad, 0), RangeError);
    assert.throws(() => computeOrbitCamera(VALID_CAMERA, 0, bad), RangeError);
    assert.throws(() => computeOrbitCamera({ ...VALID_CAMERA, eye: [bad, 0, 10] }, 0.1, 0), RangeError);
    assert.throws(() => computePanCamera(VALID_CAMERA, bad, 0), RangeError);
    assert.throws(() => computePanCamera({ ...VALID_CAMERA, up: [0, bad, 0] }, 1, 0), RangeError);
    assert.throws(() => computeZoomCamera(VALID_CAMERA, bad), RangeError);
    assert.throws(() => computeZoomCamera({ ...VALID_CAMERA, target: [0, bad, 0] }, 2), RangeError);
  }
  assert.throws(() => unit([0, 0, 0]), RangeError);
  assert.throws(() => computeZoomCamera({ ...VALID_CAMERA, eye: [0, 0, 0], target: [0, 0, 0] }, 2), RangeError);

  for (const bad of BAD_SCALARS) {
    assert.throws(() => cameraForBounds([-1, -1, -1], [1, 1, 1], bad, 600), RangeError);
    assert.throws(() => cameraForBounds([-1, -1, -1], [1, 1, 1], 800, bad), RangeError);
  }
  for (const bad of NON_FINITE) {
    assert.throws(() => cameraForBounds([bad, -1, -1], [1, 1, 1], 800, 600), RangeError);
    assert.throws(() => cameraForBounds([-1, -1, -1], [1, bad, 1], 800, 600), RangeError);
  }
  assert.throws(() => cameraForBounds([2, 0, 0], [1, 1, 1], 800, 600), RangeError);

  for (const bad of NON_FINITE) {
    const hit = rayTriangle([bad, 0, 5], [0, 0, -1], [0, 0, 0], [1, 0, 0], [0, 1, 0]);
    assert.equal(hit, null);
  }
});

test('#3963 fuzz: picking & native projection guard zero/non-finite backing canvas and invalid camera FOV/clipping', () => {
  const dummyPacket = {
    modelId: 'm1',
    packet: {
      surfaceId: 's1',
      positions: new Float64Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      normals: new Float64Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
      indices: new Uint32Array([0, 1, 2]),
      parameters: new Float64Array([0, 0, 1, 0, 0, 1]),
    },
  };
  const makeContext = (w, h, cssW = 400, cssH = 300, camera = VALID_CAMERA) => ({
    canvas: {
      width: w,
      height: h,
      getBoundingClientRect: () => ({ width: cssW, height: cssH }),
    },
    camera,
    mmToSceneUnit: 1,
    packets: [dummyPacket],
    curves: [],
    motion: null,
    geometryMotion: null,
    visible: () => true,
    nativeModel: () => null,
  });

  for (const bad of BAD_SCALARS) {
    assert.throws(() => pickViewerSurface(makeContext(bad, 600), 100, 100), RangeError);
    assert.throws(() => pickViewerSurface(makeContext(800, bad), 100, 100), RangeError);
    assert.throws(() => pickViewerSurface(makeContext(800, 600, bad, 300), 100, 100), RangeError);
    assert.throws(() => pickViewerGeometry(makeContext(bad, 600), { xCss: 100, yCss: 100 }), RangeError);
    assert.throws(() => pickViewerGeometry(makeContext(800, bad), { xCss: 100, yCss: 100 }), RangeError);
  }

  for (const badFov of [0, -45, 180, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(
      () => pickViewerSurface(makeContext(800, 600, 400, 300, { ...VALID_CAMERA, fovY: badFov }), 100, 100),
      RangeError,
    );
    const pt = { kind: 'surface', ref: { modelId: 'm1', surfaceId: 's1' }, u: 0.5, v: 0.5, pointMM: [0, 0, 0] };
    assert.throws(
      () => projectNativePointToScreen(
        pt,
        undefined,
        1,
        { ...VALID_CAMERA, fovY: badFov },
        { width: 800, height: 600, getBoundingClientRect: () => ({ width: 400, height: 300 }) },
        null,
      ),
      RangeError,
    );
  }
});

test('#3963 fuzz: fallback-presenter SVG & 2D core resist NaN/Infinity/zero sizes, lighting, and dispose cycles', async () => {
  for (const bad of BAD_SCALARS) {
    assert.throws(() => renderDisplayMeshesSvg(VALID_DISPLAY_MESH, { width: bad, height: 300 }), RangeError);
    assert.throws(() => renderDisplayMeshesSvg(VALID_DISPLAY_MESH, { width: 300, height: bad }), RangeError);
  }
  for (const badStroke of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => renderDisplayMeshesSvg(VALID_DISPLAY_MESH, { strokeWidth: badStroke }), RangeError);
  }
  assert.throws(() => renderDisplayMeshesSvg(VALID_DISPLAY_MESH, { background: [Number.NaN, 0, 0] }), RangeError);
  assert.throws(() => renderDisplayMeshesSvg(VALID_DISPLAY_MESH, { camera: { ...VALID_CAMERA, near: 10, far: 5 } }), Error);

  const svg = renderDisplayMeshesSvg(VALID_DISPLAY_MESH, { width: 200, height: 150 });
  assert.ok(svg.startsWith('<svg') && !svg.includes('NaN') && !svg.includes('Infinity'));

  // 2D fallback core setSize with NaN / Infinity / 0 / -5 must remain bounded and safe on capture() & dispose()
  const mockCanvas = {
    width: Number.NaN,
    height: 0,
    getContext(kind) {
      if (kind !== '2d') return null;
      return {
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        fillRect() {},
        beginPath() {},
        moveTo() {},
        lineTo() {},
        closePath() {},
        fill() {},
        stroke() {},
      };
    },
  };
  const { core } = createFallbackCore(mockCanvas, [Number.NaN, 0.5, Number.POSITIVE_INFINITY], '2d-canvas');
  for (const bad of BAD_SCALARS) {
    core.setSize(bad, bad);
  }
  const snap = await core.capture();
  assert.ok(Number.isFinite(snap.width) && snap.width >= 1 && snap.width <= 8192);
  assert.ok(Number.isFinite(snap.height) && snap.height >= 1 && snap.height <= 8192);
  assert.equal(snap.data.length, snap.width * snap.height * 4);
  core.dispose();
  core.dispose(); // idempotent double dispose

  // presenter.lightsOf with non-finite direction/strength never produces NaN light vectors
  const lit = lightsOf({
    ambientStrength: Number.NaN,
    directionalStrength: 0.5,
    direction: [Number.POSITIVE_INFINITY, 0, 0],
  });
  assert.ok(lit.lights[0].direction.every(Number.isFinite));
  assert.ok(Number.isFinite(lit.environment.ambient));
});

test('#3963 fuzz: section-plane and review-plugin reject or safely guard NaN/Infinity/0 inputs', () => {
  for (const bad of BAD_SCALARS) {
    assert.throws(() => parseSectionPlane({ normal: [0, 0, 1], offsetMM: 0 }, bad), RangeError);
  }
  for (const bad of NON_FINITE) {
    assert.throws(() => parseSectionPlane({ normal: [bad, 0, 1], offsetMM: 0 }, 0.001), RangeError);
    assert.throws(() => parseSectionPlane({ normal: [0, 0, 1], offsetMM: bad }, 0.001), RangeError);
  }
  assert.throws(() => parseSectionPlane({ normal: [0, 0, 0], offsetMM: 0 }, 0.001), RangeError);

  for (const bad of BAD_SCALARS) {
    const p1 = projectWorldPointToScreen([0, 0, 0], VALID_CAMERA, bad, 600);
    assert.equal(p1.inFront, false);
    assert.equal(p1.inFrustum, false);
    const p2 = projectWorldPointToScreen([0, 0, 0], { ...VALID_CAMERA, fovY: bad }, 800, 600);
    assert.equal(p2.inFrustum, false);
  }
  for (const bad of NON_FINITE) {
    const p3 = projectWorldPointToScreen([bad, 0, 0], VALID_CAMERA, 800, 600);
    assert.equal(p3.inFront, false);
    assert.equal(p3.inFrustum, false);
    const p4 = projectWorldPointToScreen([0, 0, 0], { ...VALID_CAMERA, eye: [0, 0, bad] }, 800, 600);
    assert.equal(p4.inFront, false);
    assert.equal(p4.inFrustum, false);
    const p5 = projectWorldPointToScreen([0, 0, 0], { ...VALID_CAMERA, projection: 'orthographic', orthoHeight: bad }, 800, 600);
    assert.equal(typeof p5.inFrustum, 'boolean');
  }

  // formatReviewDistance resists NaN/Infinity/negative/huge maxDecimals without throwing
  assert.equal(formatReviewDistance(Number.NaN), '—');
  assert.equal(formatReviewDistance(12.3456, 'mm', Number.NaN), '12.3456');
  assert.equal(formatReviewDistance(12.3456, 'mm', -5), '12');
  assert.equal(formatReviewDistance(12.3456, 'mm', 999), '12.3456');

  // computeRevisionDiffSummary resists NaN/negative toleranceMM
  const summary = computeRevisionDiffSummary(
    [{ id: 'p1', volumeMM3: 100, boundsMM: { min: [0, 0, 0], max: [10, 10, 1] } }],
    [{ id: 'p1', volumeMM3: 100, boundsMM: { min: [0, 0, 0], max: [10, 10, 1] } }],
    Number.NaN,
  );
  assert.equal(summary.unchangedCount, 1);
  assert.equal(summary.modifiedCount, 0);

  // #4005: non-finite (NaN / ±Infinity) volumeMM3 or boundsMM must NEVER silently count toward unchangedCount
  const validPart = { id: 'ok', volumeMM3: 500, boundsMM: { min: [0, 0, 0], max: [10, 10, 5] } };
  const basePart = { id: 'p1', volumeMM3: 1000, boundsMM: { min: [0, 0, 0], max: [10, 10, 10] } };
  for (const bad of NON_FINITE) {
    // Corrupted after.volumeMM3
    const sVolAfter = computeRevisionDiffSummary(
      [basePart, validPart],
      [{ ...basePart, volumeMM3: bad }, validPart],
      0.01,
    );
    assert.equal(sVolAfter.modifiedCount, 1, `after.volumeMM3=${bad} must classify as modified`);
    assert.equal(sVolAfter.unchangedCount, 1, `only valid sibling may be unchanged for after.volumeMM3=${bad}`);
    assert.equal(sVolAfter.parts.find(p => p.id === 'p1')?.kind, 'modified');
    assert.ok(sVolAfter.maxBoundsDeltaMM.every(Number.isFinite), 'maxBoundsDeltaMM must remain finite');
    assert.ok(Number.isFinite(sVolAfter.totalBeforeVolumeMM3) && Number.isFinite(sVolAfter.totalAfterVolumeMM3));

    // Corrupted before.volumeMM3 and both non-finite
    const sVolBoth = computeRevisionDiffSummary(
      [{ ...basePart, volumeMM3: bad }],
      [{ ...basePart, volumeMM3: bad }],
      0.01,
    );
    assert.equal(sVolBoth.modifiedCount, 1, `both non-finite volumeMM3=${bad} must classify as modified`);
    assert.equal(sVolBoth.unchangedCount, 0);

    // Corrupted boundsMM.min / boundsMM.max
    const sBounds = computeRevisionDiffSummary(
      [basePart],
      [{ ...basePart, boundsMM: { min: [0, bad, 0], max: [10, 10, 10] } }],
      0.01,
    );
    assert.equal(sBounds.modifiedCount, 1, `after.boundsMM.min[1]=${bad} must classify as modified`);
    assert.equal(sBounds.unchangedCount, 0);
    assert.equal(sBounds.parts[0].kind, 'modified');
    assert.ok(sBounds.maxBoundsDeltaMM.every(Number.isFinite));

    const sBoundsMax = computeRevisionDiffSummary(
      [{ ...basePart, boundsMM: { min: [0, 0, 0], max: [10, 10, bad] } }],
      [basePart],
      0.01,
    );
    assert.equal(sBoundsMax.modifiedCount, 1, `before.boundsMM.max[2]=${bad} must classify as modified`);
    assert.equal(sBoundsMax.unchangedCount, 0);
  }
});

test('#3975 fallback-presenter: X-axis parallel eye/up produces rank-3 2D projection (never collapses to 1D horizontal line)', async () => {
  // Record all projected 2D triangle vertices drawn by the 2D Canvas fallback core.
  for (const [eye, up] of [
    [[10, 0, 0], [1, 0, 0]],
    [[10, 0, 0], [-1, 0, 0]],
    [[-10, 0, 0], [1, 0, 0]],
    [[-10, 0, 0], [-1, 0, 0]],
  ]) {
    const drawnPoints = [];
    const mockCanvas = {
      width: 400,
      height: 300,
      getContext(kind) {
        if (kind !== '2d') return null;
        return {
          fillStyle: '',
          strokeStyle: '',
          lineWidth: 1,
          fillRect() {},
          beginPath() {},
          moveTo(x, y) { drawnPoints.push([x, y]); },
          lineTo(x, y) { drawnPoints.push([x, y]); },
          closePath() {},
          fill() {},
          stroke() {},
        };
      },
    };
    const { core } = createFallbackCore(mockCanvas, [0.95, 0.95, 0.95], '2d-canvas');
    const geom = core.createGeometry({
      // +X and -X faces of a [-1, 1]^3 cube
      positions: new Float32Array([
        1, -1, -1,  1, 1, -1,  1, 1, 1,  1, -1, 1,
        -1, -1, -1,  -1, -1, 1,  -1, 1, 1,  -1, 1, -1,
      ]),
      indices: new Uint32Array([
        0, 1, 2, 0, 2, 3,
        4, 5, 6, 4, 6, 7,
      ]),
      topology: 'triangles',
    });
    core.add(geom, { material: { color: [0.2, 0.5, 0.8], doubleSided: true } });
    core.camera.position = eye;
    core.camera.target = [0, 0, 0];
    core.camera.up = up;
    core.camera.fovY = 45;
    core.camera.near = 0.1;
    core.camera.far = 100;
    core.render();

    assert.ok(drawnPoints.length >= 6, `expected projected triangles for eye=${eye} up=${up}, got ${drawnPoints.length} vertices`);
    let minX = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (const [sx, sy] of drawnPoints) {
      assert.ok(Number.isFinite(sx) && Number.isFinite(sy), `projected vertex must be finite: [${sx}, ${sy}]`);
      if (sx < minX) minX = sx;
      if (sx > maxX) maxX = sx;
      if (sy < minY) minY = sy;
      if (sy > maxY) maxY = sy;
    }
    assert.ok(maxX - minX > 10, `X span collapsed (${maxX - minX}) for eye=${eye} up=${up}`);
    assert.ok(maxY - minY > 10, `Y span collapsed to 1D line (${maxY - minY}) for eye=${eye} up=${up}`);
    core.dispose();
  }

  // Verify setSize(NaN, 200) keeps previous valid width while applying finite height
  const mockCanvas = {
    width: 320,
    height: 240,
    getContext(kind) {
      if (kind !== '2d') return null;
      return {
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        fillRect() {},
        beginPath() {},
        moveTo() {},
        lineTo() {},
        closePath() {},
        fill() {},
        stroke() {},
      };
    },
  };
  const { core } = createFallbackCore(mockCanvas, [0.9, 0.9, 0.9], '2d-canvas');
  core.setSize(Number.NaN, 200);
  const snap = await core.capture();
  assert.equal(snap.width, 320);
  assert.equal(snap.height, 200);
  assert.equal(snap.data.length, 320 * 200 * 4);
  core.dispose();
});
