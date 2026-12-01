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
export { Viewer } from './packages/barocss-viewer/src/index.ts';
export { parseBaroCadAssembly } from './packages/barocss-cad-interop/src/assembly.ts';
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

const temp = await mkdtemp(tmpdir() + '/viewer-stability-');
let api;
try {
  await writeFile(temp + '/stability.mjs', built.outputFiles[0].contents);
  api = await import(pathToFileURL(temp + '/stability.mjs').href);
} finally {
  await rm(temp, { recursive: true });
}

const assemblyWire = await readFile(new URL('examples/gpu-scene/fixtures/assembly-revision0.json', root), 'utf8');
const faceRequest = JSON.parse(await readFile(new URL('examples/viewer-qualified-face-scene/fixtures/warped.authentic-request.json', root), 'utf8'));

globalThis.HTMLCanvasElement = class {
  width = 800;
  height = 600;
  getBoundingClientRect() { return { left: 0, top: 0, width: 800, height: 600 }; }
};

function makeViewer(mmToSceneUnit = 0.15) {
  const presenter = {
    drawings: [],
    show(d) { this.drawings.push(structuredClone(d)); },
    setLighting() {},
    setSize() {},
    dispose() {},
  };
  const viewer = new api.Viewer(new HTMLCanvasElement(), { mmToSceneUnit, background: [0, 0, 0] }, presenter);
  return { viewer, presenter };
}

function loadDefaultAssembly(viewer) {
  viewer.loadAssembly(api.parseBaroCadAssembly(assemblyWire), {
    native: {
      sourceVersion: 0,
      countU: 5,
      countV: 5,
      curveDisplay: { version: 1, chordToleranceMM: 0.02, maxSegments: 512, maxDepth: 16 },
    },
    basis: 'authored-xyz-matches-rhyup',
    instanceIds: ['child', 'surface_grandchild', 'shared_root', 'asset_b_instance'],
  });
}

function scanPick(viewer, fn, width = 800, height = 600, step = 16) {
  for (let y = step; y < height; y += step) {
    for (let x = step; x < width; x += step) {
      const hit = fn(x, y);
      if (hit) return { x, y, hit };
    }
  }
  return null;
}

test('assembly picking honors transforms, visibility, kind filters and rejects malformed pick inputs', () => {
  const { viewer } = makeViewer(0.15);
  loadDefaultAssembly(viewer);

  // Pick a surface instance in assembly space.
  const surfaceFound = scanPick(viewer, (x, y) => viewer.pickGeometry({ xCss: x, yCss: y }, { kinds: ['surface'] }));
  assert.ok(surfaceFound, 'should pick a visible transformed assembly surface');
  assert.equal(surfaceFound.hit.kind, 'surface');
  assert.equal(surfaceFound.hit.approximate, true);

  // Pick a curve instance in assembly space with curve filter.
  const curveFound = scanPick(viewer, (x, y) => viewer.pickGeometry({ xCss: x, yCss: y }, { kinds: ['curve'], curveTolerancePx: 12 }));
  assert.ok(curveFound, 'should pick a visible transformed assembly curve');
  assert.equal(curveFound.hit.kind, 'curve');
  assert.ok(curveFound.hit.nativePointMM.every(Number.isFinite));

  // Hiding the picked surface removes it from picking and clears selection.
  const pickedRef = { kind: 'surface', ...surfaceFound.hit.ref };
  viewer.selectGeometry(pickedRef);
  assert.deepEqual(viewer.getState().selectedGeometry, pickedRef);
  const remaining = viewer.getState().visibleGeometry.filter(
    ref => !(ref.kind === 'surface' && ref.modelId === pickedRef.modelId && ref.surfaceId === pickedRef.surfaceId),
  );
  viewer.setVisibleGeometry(remaining);
  assert.equal(viewer.getState().selectedGeometry, null);
  const afterHide = viewer.pickGeometry({ xCss: surfaceFound.x, yCss: surfaceFound.y }, { kinds: ['surface'] });
  assert.ok(
    afterHide === null || afterHide.ref.modelId !== pickedRef.modelId || afterHide.ref.surfaceId !== pickedRef.surfaceId,
    'hidden surface must not be picked again',
  );

  // Empty kinds returns null; invalid pick coordinates/options refuse without mutating state.
  assert.equal(viewer.pickGeometry({ xCss: 100, yCss: 100 }, { kinds: [] }), null);
  const stateBefore = viewer.getState();
  assert.throws(() => viewer.pickGeometry({ xCss: -1, yCss: 10 }), /finite/);
  assert.throws(() => viewer.pickGeometry({ xCss: 801, yCss: 10 }), /outside canvas/);
  assert.throws(() => viewer.pickGeometry({ xCss: 10, yCss: NaN }), /finite/);
  assert.throws(() => viewer.pickGeometry({ xCss: 10, yCss: 10 }, { kinds: ['surface', 'surface'] }), /Duplicate/);
  assert.throws(() => viewer.pickGeometry({ xCss: 10, yCss: 10 }, { curveTolerancePx: 0.1 }), /tolerance/);
  assert.throws(() => viewer.pickGeometry({ xCss: 10, yCss: 10 }, { extra: 1 }), /unsupported/);
  let reads = 0;
  const getterPoint = Object.defineProperty({ yCss: 10 }, 'xCss', { enumerable: true, get() { reads++; return 10; } });
  assert.throws(() => viewer.pickGeometry(getterPoint), /must be data/);
  assert.equal(reads, 0);
  assert.deepEqual(viewer.getState(), stateBefore);
  viewer.dispose();
});

test('assembly review-state round-trip, member pinning and non-admitted query refusal stay atomic', () => {
  const { viewer, presenter } = makeViewer(0.15);
  loadDefaultAssembly(viewer);
  const refs = viewer.getState().visibleGeometry;
  viewer.selectGeometry(refs[0]);
  viewer.setVisibleGeometry([refs[0], refs[1]]);
  viewer.orbit(0.25, 0.1);
  const savedReview = viewer.captureReviewState();
  const savedState = viewer.getState();

  // Mutate camera, visibility and selection, then restore via applyReviewState.
  viewer.setVisibleGeometry(refs);
  viewer.selectGeometry(refs[2]);
  viewer.orbit(-0.4, -0.2);
  viewer.applyReviewState(savedReview);
  assert.deepEqual(viewer.getState(), savedState);

  // Assembly refuses native measurement reviews and tampered scene members without drawing.
  const drawCount = presenter.drawings.length;
  assert.throws(() => viewer.applyMeasuredReviewState({
    schema: 'barocss-viewer-measured-review',
    version: 1,
    review: savedReview,
    measurement: {
      first: { kind: 'curve', modelId: refs[0].modelId, curveId: 'shared_curve', t: 2 },
      second: { kind: 'curve', modelId: refs[0].modelId, curveId: 'shared_curve', t: 3 },
      distanceMM: 1,
      metric: 'straight-line',
      space: 'native-authored',
      certification: 'not-certified',
    },
  }), /native CAD document/);
  const tamperedMembers = structuredClone(savedReview);
  tamperedMembers.scene.members = tamperedMembers.scene.members.slice().reverse();
  assert.throws(() => viewer.applyReviewState(tamperedMembers), /inventory differs/);

  // Querying a non-admitted instance ('parent') refuses without mutating state.
  const child = viewer.getState().assemblyInstances.find(item => item.instanceId === 'child');
  assert.throws(() => viewer.queryAssemblyInstancePoint({
    assemblyId: child.assemblyId,
    assemblyRevision: child.assemblyRevision,
    instanceId: 'parent',
    reference: child.reference,
    query: { kind: 'curve', parameter: 2 },
  }), /admitted instance/);
  assert.deepEqual(viewer.getState(), savedState);
  assert.equal(presenter.drawings.length, drawCount);
  viewer.dispose();
});

test('qualified-face picking, projection, fit, measurement and ambiguity tie-breaking stay stable', () => {
  const { viewer } = makeViewer(1);
  const palette = [[0.9, 0.3, 0.2], [0.2, 0.7, 0.3], [0.2, 0.4, 0.9], [0.9, 0.8, 0.2], [0.7, 0.3, 0.8], [0.3, 0.8, 0.8]];
  const assets = faceRequest.assets.map((asset, index) => ({ ...structuredClone(asset), color: palette[index] }));
  const camera = { eye: [22, 18, 30], target: [5, 5, 5], up: [0, 1, 0], fovY: 45, near: 0.1, far: 200 };
  viewer.loadQualifiedFaceScene({
    version: 0,
    basis: 'authored-xyz-matches-rhyup',
    countU: 7,
    countV: 7,
    assets,
    camera,
    translateScene: [0, 0, 0],
  });

  // Picking hits a qualified face deterministically and returns detached output.
  const hitScan = scanPick(viewer, (x, y) => viewer.pickQualifiedFace({ xCss: x, yCss: y }), 800, 600, 20);
  assert.ok(hitScan, 'should pick a qualified face');
  assert.equal(hitScan.hit.approximate, true);
  assert.ok(hitScan.hit.depthScene > 0);
  const repeat = viewer.pickQualifiedFace({ xCss: hitScan.x, yCss: hitScan.y });
  assert.deepEqual(repeat, hitScan.hit);
  repeat.ref.sourceId = 'mutated';
  assert.notEqual(viewer.pickQualifiedFace({ xCss: hitScan.x, yCss: hitScan.y }).ref.sourceId, 'mutated');

  // Corner miss returns null.
  assert.equal(viewer.pickQualifiedFace({ xCss: 0, yCss: 0 }), null);

  // Sample, project, measure and fitQualifiedFace operate consistently on qualified face assets.
  const sample = viewer.sampleQualifiedFace({ xCss: hitScan.x, yCss: hitScan.y });
  assert.ok(sample && sample.nativePoint.pointMM.every(Number.isFinite));
  assert.equal(sample.parameters.approximate, true);
  assert.equal(sample.certification, 'not-certified');
  const assetA = assets[0];
  const pointPin = (u, v) => ({
    kind: 'surface',
    sourceId: assetA.sourceId,
    expectedSource: assetA.source,
    faceId: assetA.face.topology.face.id,
    modelId: assetA.face.geometry.name,
    geometryId: assetA.face.topology.face.surfaceId,
    u,
    v,
  });
  const dist = viewer.measureQualifiedFacePoints(pointPin(0, 0), pointPin(1, 1));
  assert.ok(Math.abs(dist.distanceMM - Math.hypot(0, 10, 10)) < 1e-9);
  assert.equal(dist.metric, 'straight-chord');
  const projected = viewer.projectQualifiedFacePoint(pointPin(0.5, 0.5));
  assert.ok(projected && Number.isFinite(projected.xCss) && Number.isFinite(projected.yCss));

  viewer.fitQualifiedFace({
    sourceId: assetA.sourceId,
    expectedSource: assetA.source,
    faceId: assetA.face.topology.face.id,
    modelId: assetA.face.geometry.name,
    surfaceId: assetA.face.topology.face.surfaceId,
  });
  viewer.fit();

  // Invalid pick inputs and incompatible primitive methods are refused without mutating qualified-face state.
  const before = viewer.getState();
  assert.throws(() => viewer.pickQualifiedFace({ xCss: -1, yCss: 10 }), /finite data/);
  assert.throws(() => viewer.pickQualifiedFace({ xCss: 801, yCss: 10 }), /outside/);
  assert.throws(() => viewer.pickQualifiedFace({ xCss: 10, yCss: 10, extra: true }), /exact xCss\/yCss/);
  let getterCalls = 0;
  const getterInput = Object.defineProperty({ yCss: 10 }, 'xCss', { enumerable: true, get() { getterCalls++; return 10; } });
  assert.throws(() => viewer.pickQualifiedFace(getterInput), /finite data/);
  assert.equal(getterCalls, 0);
  assert.throws(() => viewer.pick(100, 100), /qualified Face/);
  assert.throws(() => viewer.select(null), /Qualified Face selection/);
  assert.throws(() => viewer.selectGeometry(null), /Qualified Face selection/);
  assert.throws(() => viewer.setVisibleGeometry([]), /qualified Face/);
  assert.throws(() => viewer.captureReviewState(), /qualified Face/);
  assert.deepEqual(viewer.getState(), before);

  // Overlapping identical coplanar faces yield deterministic ambiguous: true sorted by sourceId ('A' before 'Z').
  const overlapping = [
    { ...structuredClone(faceRequest.assets[0]), sourceId: 'Z', color: [0.9, 0.2, 0.2] },
    { ...structuredClone(faceRequest.assets[0]), sourceId: 'A', color: [0.2, 0.8, 0.4] },
  ];
  viewer.loadQualifiedFaceScene({
    version: 0,
    basis: 'authored-xyz-matches-rhyup',
    countU: 5,
    countV: 5,
    assets: overlapping,
    camera: { eye: [20, 5, 5], target: [0, 5, 5], up: [0, 1, 0], fovY: 45, near: 0.1, far: 100 },
    translateScene: [0, 0, 0],
  });
  const tie = viewer.pickQualifiedFace({ xCss: 400, yCss: 300 });
  assert.ok(tie, 'ray through center should hit overlapping coplanar faces');
  assert.equal(tie.ambiguous, true);
  assert.equal(tie.ref.sourceId, 'A');
  viewer.dispose();
});
