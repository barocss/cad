import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

// CPU contract verification for apps/cad-viewer/SECTIONING.md (#2914).
const root = new URL('../../../', import.meta.url);
const built = await build({
  stdin: {
    contents: `
export {
  Viewer,
  parseSectionPlane,
  isPointMMKeptBySectionPlane,
} from './packages/barocss-viewer/src/index.ts';
export { Presenter } from './packages/barocss-viewer/src/presenter.ts';
export { parseBaroCadDocument } from './packages/barocss-cad-interop/src/document.ts';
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

const temp = await mkdtemp(tmpdir() + '/viewer-section-plane-');
let api;
try {
  await writeFile(temp + '/viewer.mjs', built.outputFiles[0].contents);
  api = await import(pathToFileURL(temp + '/viewer.mjs').href);
} finally {
  await rm(temp, { recursive: true });
}

const sampleDocJson = await readFile(new URL('packages/barocss-cad-interop/examples/document-gpu-v2.cad-document.json', root), 'utf8');
const sampleAssemblyJson = await readFile(new URL('examples/gpu-scene/fixtures/assembly-revision0.json', root), 'utf8');

class StubCanvas {
  width = 800;
  height = 600;
  getBoundingClientRect() {
    return { left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600 };
  }
}
globalThis.HTMLCanvasElement = StubCanvas;

function makePresenter() {
  return {
    drawings: [],
    clipUpdates: [],
    failNextShow: false,
    failNextClip: false,
    show(drawing) {
      if (this.failNextShow) {
        this.failNextShow = false;
        throw new Error('presenter show fault');
      }
      this.drawings.push(structuredClone(drawing));
    },
    setClipPlane(clip) {
      if (this.failNextClip) {
        this.failNextClip = false;
        throw new Error('presenter clip fault');
      }
      this.clipUpdates.push(structuredClone(clip));
    },
    dispose() {},
  };
}

function makeQuadPacket(surfaceId, zMM) {
  return {
    version: 0,
    surfaceId,
    revision: 0,
    lengthUnit: 'mm',
    coordinateSystem: 'right-handed-z-up',
    winding: 'ccw',
    positions: [
      -10, -10, zMM,
       10, -10, zMM,
       10,  10, zMM,
      -10,  10, zMM,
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
    bounds: { min: [-10, -10, zMM], max: [10, 10, zMM] },
  };
}

test('parseSectionPlane normalizes axis/oblique normals, scales offsetMM, validates bounds, and refuses getters/invalid inputs', () => {
  // Non-unit axis normal: [0, 0, 4], offsetMM: 20 -> [0, 0, 1], offsetMM: 5
  const axis = api.parseSectionPlane({ normal: [0, 0, 4], offsetMM: 20 }, 0.1);
  assert.deepEqual(axis.normal, [0, 0, 1]);
  assert.equal(axis.offsetMM, 5);
  assert.equal(api.isPointMMKeptBySectionPlane([0, 0, 5], axis), true, 'on-plane point is kept');
  assert.equal(api.isPointMMKeptBySectionPlane([0, 0, 5.01], axis), true);
  assert.equal(api.isPointMMKeptBySectionPlane([0, 0, 4.99], axis), false);

  // Opposite normal flips kept side while keeping exact plane boundary
  const flipped = api.parseSectionPlane({ normal: [0, 0, -4], offsetMM: -20 }, 0.1);
  assert.deepEqual(flipped.normal, [0, 0, -1]);
  assert.equal(flipped.offsetMM, -5);
  assert.equal(api.isPointMMKeptBySectionPlane([0, 0, 5], flipped), true, 'on-plane point kept for flipped normal');
  assert.equal(api.isPointMMKeptBySectionPlane([0, 0, 4], flipped), true);
  assert.equal(api.isPointMMKeptBySectionPlane([0, 0, 6], flipped), false);

  // Oblique normal: [3, 4, 0], offsetMM: 25 -> [0.6, 0.8, 0], offsetMM: 5
  const oblique = api.parseSectionPlane({ normal: [3, 4, 0], offsetMM: 25 }, 0.05);
  assert.ok(Math.abs(oblique.normal[0] - 0.6) < 1e-12);
  assert.ok(Math.abs(oblique.normal[1] - 0.8) < 1e-12);
  assert.equal(oblique.normal[2], 0);
  assert.equal(oblique.offsetMM, 5);
  assert.equal(api.isPointMMKeptBySectionPlane([3, 4, 0], oblique), true);
  assert.equal(api.isPointMMKeptBySectionPlane([2, 4, 0], oblique), false);

  // Rejects zero normal, NaN, Infinity, extra fields, scene-bounds overflow, and getters without calling them
  assert.throws(() => api.parseSectionPlane({ normal: [0, 0, 0], offsetMM: 0 }, 0.1), /non-zero/);
  assert.throws(() => api.parseSectionPlane({ normal: [NaN, 1, 0], offsetMM: 0 }, 0.1), /finite/);
  assert.throws(() => api.parseSectionPlane({ normal: [1, 0, 0], offsetMM: Infinity }, 0.1), /finite/);
  assert.throws(() => api.parseSectionPlane({ normal: [1, 0, 0], offsetMM: 0, extra: 1 }, 0.1), /unsupported/);
  assert.throws(() => api.parseSectionPlane({ normal: [1, 0, 0], offsetMM: 20000 }, 0.1), /scene bounds/);

  let getterCalls = 0;
  const getterObj = { normal: [1, 0, 0] };
  Object.defineProperty(getterObj, 'offsetMM', { enumerable: true, get() { getterCalls++; return 0; } });
  assert.throws(() => api.parseSectionPlane(getterObj, 0.1), /must be data/);
  assert.equal(getterCalls, 0);
});

test('CPU surface picking skips clipped front surfaces and hits kept surfaces behind them', () => {
  const presenter = makePresenter();
  const viewer = new api.Viewer(new StubCanvas(), { mmToSceneUnit: 0.1, background: [0, 0, 0] }, presenter);
  // Two stacked quads along Z: front at z=10mm (scene 1.0), rear at z=0mm (scene 0.0)
  viewer.setPackets([
    { modelId: 'm', packet: makeQuadPacket('front_face', 10) },
    { modelId: 'm', packet: makeQuadPacket('rear_face', 0) },
  ]);
  viewer.setView({ eye: [0, 0, 5], target: [0, 0, 0], up: [0, 1, 0], fovY: 45, near: 0.01, far: 100 });

  // Without section plane: center ray hits front_face
  const unclipped = viewer.pickGeometry({ xCss: 400, yCss: 300 });
  assert.equal(unclipped?.kind, 'surface');
  assert.equal(unclipped?.ref.surfaceId, 'front_face');

  // Keep z <= 5mm (normal [0, 0, -1], offsetMM -5): front_face at z=10mm is cut, rear_face at z=0mm is kept!
  viewer.setSectionPlane({ normal: [0, 0, -1], offsetMM: -5 });
  assert.deepEqual(presenter.clipUpdates.at(-1), { normal: [0, 0, -1], offset: -0.5 });

  const behindCut = viewer.pickGeometry({ xCss: 400, yCss: 300 });
  assert.equal(behindCut?.kind, 'surface');
  assert.equal(behindCut?.ref.surfaceId, 'rear_face', 'ray must continue past clipped front surface to kept rear surface');

  // Keep z <= -5mm (normal [0, 0, -1], offsetMM 5): both surfaces are cut -> null
  viewer.setSectionPlane({ normal: [0, 0, -1], offsetMM: 5 });
  assert.equal(viewer.pickGeometry({ xCss: 400, yCss: 300 }), null);

  // Detached input/output copies
  const input = { normal: [0, 0, -2], offsetMM: -10 };
  viewer.setSectionPlane(input);
  input.normal[0] = 99;
  const read = viewer.getSectionPlane();
  assert.deepEqual(read, { normal: [0, 0, -1], offsetMM: -5 });
  read.normal[0] = 42;
  assert.deepEqual(viewer.getSectionPlane(), { normal: [0, 0, -1], offsetMM: -5 });

  viewer.dispose();
  assert.throws(() => viewer.getSectionPlane(), /disposed/);
  assert.throws(() => viewer.setSectionPlane(null), /disposed/);
});

test('Curve crossing section plane clips only the cut sub-segment; projection hides cut points while native measurements stay invariant', () => {
  const presenter = makePresenter();
  const viewer = new api.Viewer(new StubCanvas(), { mmToSceneUnit: 0.1, background: [0, 0, 0] }, presenter);
  const doc = api.parseBaroCadDocument(sampleDocJson);
  viewer.loadDocument(doc, {
    native: {
      sourceVersion: 0,
      unitsPerMillimeter: 1,
      countU: 4,
      countV: 4,
      curveDisplay: { version: 1, chordToleranceMM: 0.02, maxSegments: 512, maxDepth: 16 },
    },
    basis: 'authored-xyz-matches-rhyup',
    bodyIds: ['body_0_surface', 'body_0_curve'],
  });

  const refs = viewer.getState().visibleGeometry;
  const curveRef = refs.find(r => r.kind === 'curve');
  assert.ok(curveRef, 'sample document includes a curve');

  // Measure two native endpoints on the curve before sectioning
  const ptStartInput = { kind: 'curve', modelId: curveRef.modelId, curveId: curveRef.curveId, t: 0 };
  const ptEndInput = { kind: 'curve', modelId: curveRef.modelId, curveId: curveRef.curveId, t: 1 };
  const baselineDistance = viewer.measureNativePoints(ptStartInput, ptEndInput);

  // Project both endpoints unclipped
  const projStartBefore = viewer.projectNativePoint(ptStartInput);
  const projEndBefore = viewer.projectNativePoint(ptEndInput);
  assert.ok(projStartBefore && projEndBefore, 'both curve endpoints project on screen when unclipped');

  // Compute midpoint plane orthogonal to segment from start -> end so end is kept and start is cut
  const a = projStartBefore.point.pointMM;
  const b = projEndBefore.point.pointMM;
  const dir = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const len = Math.hypot(...dir);
  const n = [dir[0] / len, dir[1] / len, dir[2] / len];
  const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
  const offsetMM = n[0] * mid[0] + n[1] * mid[1] + n[2] * mid[2];

  viewer.setSectionPlane({ normal: n, offsetMM });

  // Clipped endpoint does not project; kept endpoint still projects
  assert.equal(viewer.projectNativePoint(ptStartInput), null, 'clipped native point must not project');
  assert.ok(viewer.projectNativePoint(ptEndInput) !== null, 'kept native point must still project');

  // Picking at the clipped start pixel cannot pick the curve, while picking near the kept end pixel still picks it
  const pickAtClippedEnd = viewer.pickGeometry(
    { xCss: projStartBefore.xCss, yCss: projStartBefore.yCss },
    { kinds: ['curve'], curveTolerancePx: 10 },
  );
  assert.equal(pickAtClippedEnd, null, 'clipped half of crossing curve segment must not be pickable');

  const pickAtKeptEnd = viewer.pickGeometry(
    { xCss: projEndBefore.xCss, yCss: projEndBefore.yCss },
    { kinds: ['curve'], curveTolerancePx: 10 },
  );
  assert.equal(pickAtKeptEnd?.kind, 'curve', 'kept half of crossing curve segment remains pickable');

  // Native measurement is completely invariant under sectioning
  const sectionedDistance = viewer.measureNativePoints(ptStartInput, ptEndInput);
  assert.equal(sectionedDistance.distanceMM, baselineDistance.distanceMM);

  // Review save/restore keeps compatibility and preserves active session section plane
  const savedReview = viewer.captureReviewState();
  assert.equal('sectionPlane' in savedReview, false, 'review file stays compatible without storing section plane');
  viewer.orbit(0.2, 0.1);
  viewer.applyReviewState(savedReview);
  assert.deepEqual(viewer.getSectionPlane(), { normal: n, offsetMM }, 'review restore preserves active session section plane');
  assert.ok(presenter.drawings.at(-1)?.clipPlane !== null, 'review redraw keeps active clipPlane');

  // Presenter failure rolls back atomically without mutating accepted sectionPlane
  presenter.failNextClip = true;
  assert.throws(() => viewer.setSectionPlane({ normal: [1, 0, 0], offsetMM: 0 }), /presenter clip fault/);
  assert.deepEqual(viewer.getSectionPlane(), { normal: n, offsetMM });

  // Failed new document load preserves existing section plane
  presenter.failNextShow = true;
  assert.throws(() => viewer.loadDocument(doc, {
    native: { sourceVersion: 0, unitsPerMillimeter: 1, countU: 3, countV: 3, curveDisplay: { version: 1, chordToleranceMM: 0.02, maxSegments: 512, maxDepth: 16 } },
    basis: 'authored-xyz-matches-rhyup',
    bodyIds: ['body_0_surface'],
  }), /presenter show fault/);
  assert.deepEqual(viewer.getSectionPlane(), { normal: n, offsetMM });

  // Clear turns off section plane
  viewer.clear();
  assert.equal(viewer.getSectionPlane(), null);
  assert.equal(presenter.drawings.at(-1)?.clipPlane, undefined);
});

test('Assembly instances sharing one part are cut independently in assembly coordinates, and reload resets section plane', () => {
  const presenter = makePresenter();
  const viewer = new api.Viewer(new StubCanvas(), { mmToSceneUnit: 0.05, background: [0, 0, 0] }, presenter);
  const assembly = api.parseBaroCadAssembly(sampleAssemblyJson);
  const instanceIds = ['child', 'shared_root'];
  viewer.loadAssembly(assembly, {
    native: { sourceVersion: 0, countU: 3, countV: 3, curveDisplay: { version: 1, chordToleranceMM: 0.02, maxSegments: 512, maxDepth: 16 } },
    basis: 'authored-xyz-matches-rhyup',
    instanceIds,
  });

  // Query two instances of the SAME shared curve at distinct assembly placements
  const bindings = viewer.getState().assemblyInstances;
  const bA = bindings.find(item => item.instanceId === 'child');
  const bB = bindings.find(item => item.instanceId === 'shared_root');
  assert.ok(bA && bB);

  const qA = viewer.queryAssemblyInstancePoint({
    assemblyId: bA.assemblyId,
    assemblyRevision: bA.assemblyRevision,
    instanceId: bA.instanceId,
    reference: bA.reference,
    query: { kind: 'curve', parameter: 2 },
  });
  const qB = viewer.queryAssemblyInstancePoint({
    assemblyId: bB.assemblyId,
    assemblyRevision: bB.assemblyRevision,
    instanceId: bB.instanceId,
    reference: bB.reference,
    query: { kind: 'curve', parameter: 2 },
  });

  // Cut plane halfway between child and shared_root in assembly space -> keeps shared_root, cuts child
  const d = [
    qB.assemblyPointMM[0] - qA.assemblyPointMM[0],
    qB.assemblyPointMM[1] - qA.assemblyPointMM[1],
    qB.assemblyPointMM[2] - qA.assemblyPointMM[2],
  ];
  const len = Math.hypot(...d);
  assert.ok(len > 1e-3, 'shared-part instances occupy distinct assembly positions');
  const n = [d[0] / len, d[1] / len, d[2] / len];
  const mid = [
    (qA.assemblyPointMM[0] + qB.assemblyPointMM[0]) / 2,
    (qA.assemblyPointMM[1] + qB.assemblyPointMM[1]) / 2,
    (qA.assemblyPointMM[2] + qB.assemblyPointMM[2]) / 2,
  ];
  const offsetMM = n[0] * mid[0] + n[1] * mid[1] + n[2] * mid[2];

  viewer.setSectionPlane({ normal: n, offsetMM });
  const activePlane = viewer.getSectionPlane();
  assert.equal(api.isPointMMKeptBySectionPlane(qA.assemblyPointMM, activePlane), false, 'first instance is on cut side');
  assert.equal(api.isPointMMKeptBySectionPlane(qB.assemblyPointMM, activePlane), true, 'second instance is on kept side');

  // Assembly straight-line measurement stays unchanged under sectioning
  const dist = viewer.measureAssemblyPoints(
    { assemblyId: bA.assemblyId, assemblyRevision: bA.assemblyRevision, instanceId: bA.instanceId, reference: bA.reference, query: { kind: 'curve', parameter: 2 } },
    { assemblyId: bB.assemblyId, assemblyRevision: bB.assemblyRevision, instanceId: bB.instanceId, reference: bB.reference, query: { kind: 'curve', parameter: 2 } },
  );
  assert.ok(Math.abs(dist.distanceMM - len) < 1e-9);

  // Successful reload resets section plane to null
  viewer.loadAssembly(assembly, {
    native: { sourceVersion: 0, countU: 3, countV: 3, curveDisplay: { version: 1, chordToleranceMM: 0.02, maxSegments: 512, maxDepth: 16 } },
    basis: 'authored-xyz-matches-rhyup',
    instanceIds,
  });
  assert.equal(viewer.getSectionPlane(), null, 'successful scene load resets section plane');
});

test('Presenter.setClipPlane updates core.clipPlane without rebuilding meshes and rolls back on fault', () => {
  let clip = null;
  let renders = 0;
  let failRender = false;
  const fakeCore = {
    canvas: new StubCanvas(),
    camera: {},
    lights: [],
    environment: {},
    get clipPlane() { return clip; },
    set clipPlane(v) { clip = v; },
    requestRender() {
      if (failRender) {
        failRender = false;
        throw new Error('gpu render fault');
      }
      renders++;
    },
    setBackground() {},
    dispose() {},
  };
  const presenter = new api.Presenter(fakeCore);
  presenter.setClipPlane({ normal: [1, 0, 0], offset: 0.25 });
  assert.deepEqual(clip, { normal: [1, 0, 0], offset: 0.25 });
  assert.equal(renders, 1);

  failRender = true;
  assert.throws(() => presenter.setClipPlane({ normal: [0, 1, 0], offset: 0.5 }), /gpu render fault/);
  assert.deepEqual(clip, { normal: [1, 0, 0], offset: 0.25, cap: undefined }, 'rollback restores previous clipPlane');
  assert.equal(renders, 2);

  presenter.setClipPlane(null);
  assert.equal(clip, null);
});
