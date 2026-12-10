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
export { Viewer, DISPLAY_MESH_LIMITS, DISPLAY_MESH_PRODUCTION_LIMITS } from './packages/barocss-viewer/src/index.ts';
export { prepareViewerDisplayMeshes } from './packages/barocss-viewer/src/display-mesh.ts';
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

const temp = await mkdtemp(tmpdir() + '/viewer-display-mesh-');
let api;
try {
  await writeFile(temp + '/display-mesh.mjs', built.outputFiles[0].contents);
  api = await import(pathToFileURL(temp + '/display-mesh.mjs').href);
} finally {
  await rm(temp, { recursive: true });
}

globalThis.HTMLCanvasElement = class { width = 640; height = 480; };

function makeBody(bodyId = 'body_a', useFloat64 = false) {
  const Ctor = useFloat64 ? Float64Array : Float32Array;
  return {
    bodyId,
    positions: new Ctor([0, 2, 5, 10, 2, 5, 0, 8, 5]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: new Uint32Array([0, 1, 2]),
  };
}

function makeInput(overrides = {}) {
  return {
    version: 0,
    sourceFrame: 'right-handed-z-up',
    sourceUnit: 'mm',
    revision: 0,
    bodies: [makeBody()],
    ...overrides,
  };
}

test('prepareViewerDisplayMeshes rotates Z-up to Y-up, copies Float32/Float64 buffers and computes scaled bounds', () => {
  const input = makeInput({
    revision: 3,
    bodies: [makeBody('part_f32', false), makeBody('part_f64', true)],
  });
  const state = api.prepareViewerDisplayMeshes(input, 0.1);
  assert.equal(state.version, 0);
  assert.equal(state.revision, 3);
  assert.equal(state.authority, 'approximate-display-only');
  assert.equal(state.sourceFrame, 'right-handed-z-up');
  assert.equal(state.displayFrame, 'right-handed-y-up');
  assert.equal(state.bodies.length, 2);

  // Proper rotation: [x, y, z] -> [x, z, -y]
  assert.deepEqual(state.bodies[0].positions, [0, 5, -2, 10, 5, -2, 0, 5, -8]);
  assert.deepEqual(state.bodies[0].normals, [0, 1, -0, 0, 1, -0, 0, 1, -0]);
  assert.deepEqual(state.bodies[0].indices, [0, 1, 2]);
  assert.deepEqual(state.boundsScene, { min: [0, 0.5, -0.8], max: [1, 0.5, -0.2] });

  // Mutating caller arrays does not affect prepared state.
  input.bodies[0].positions[0] = 999;
  input.bodies[0].indices[0] = 2;
  assert.equal(state.bodies[0].positions[0], 0);
  assert.equal(state.bodies[0].indices[0], 0);
});

test('prepareViewerDisplayMeshes enforces exact body, vertex, index and scene coordinate limits', () => {
  assert.equal(api.DISPLAY_MESH_LIMITS.bodies, 4);
  assert.equal(api.DISPLAY_MESH_LIMITS.vertices, 4096);
  assert.equal(api.DISPLAY_MESH_LIMITS.indices, 24576);

  // 4 bodies accepted; 5 bodies refused.
  const fourBodies = Array.from({ length: 4 }, (_, i) => makeBody(`b_${i}`));
  assert.equal(api.prepareViewerDisplayMeshes(makeInput({ bodies: fourBodies }), 0.1).bodies.length, 4);
  const fiveBodies = Array.from({ length: 5 }, (_, i) => makeBody(`b_${i}`));
  assert.throws(() => api.prepareViewerDisplayMeshes(makeInput({ bodies: fiveBodies }), 0.1), /body count/);

  // Exact vertex budget (4096) passes; 4097 across two bodies refuses.
  const bigPositions = new Float32Array(4096 * 3);
  const bigNormals = new Float32Array(4096 * 3);
  for (let i = 0; i < 4096; i++) {
    bigPositions[i * 3] = i * 0.01;
    bigNormals[i * 3 + 2] = 1;
  }
  const exactVerts = { bodyId: 'v4096', positions: bigPositions, normals: bigNormals, indices: new Uint32Array([0, 1, 2]) };
  assert.equal(api.prepareViewerDisplayMeshes(makeInput({ bodies: [exactVerts] }), 0.1).bodies[0].positions.length, 4096 * 3);
  assert.throws(
    () => api.prepareViewerDisplayMeshes(makeInput({ bodies: [exactVerts, makeBody('overflow')] }), 0.1),
    /exceeds separate profile budget/,
  );

  // Exact index budget (24576) passes; 24579 refuses.
  const exactIndices = new Uint32Array(24576);
  for (let i = 0; i < 24576; i += 3) { exactIndices[i] = 0; exactIndices[i + 1] = 1; exactIndices[i + 2] = 2; }
  const okIndexBody = { ...makeBody('idx_ok'), indices: exactIndices };
  assert.equal(api.prepareViewerDisplayMeshes(makeInput({ bodies: [okIndexBody] }), 0.1).bodies[0].indices.length, 24576);
  const tooManyIndices = { ...makeBody('idx_over'), indices: new Uint32Array(24579) };
  assert.throws(() => api.prepareViewerDisplayMeshes(makeInput({ bodies: [tooManyIndices] }), 0.1), /exceeds separate profile budget/);

  // Scaled coordinate > 1000 scene units refused.
  const farBody = {
    bodyId: 'far',
    positions: new Float32Array([10001, 0, 0, 10002, 0, 0, 10001, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: new Uint32Array([0, 1, 2]),
  };
  assert.throws(() => api.prepareViewerDisplayMeshes(makeInput({ bodies: [farBody] }), 0.1), /scene bounds/);
});

test('prepareViewerDisplayMeshes refuses malformed profiles, revisions, prototypes, getters, buffers and triangles', () => {
  assert.throws(() => api.prepareViewerDisplayMeshes(null, 0.1), /plain data/);
  assert.throws(() => api.prepareViewerDisplayMeshes(makeInput({ version: 1 }), 0.1), /profile/);
  assert.throws(() => api.prepareViewerDisplayMeshes(makeInput({ sourceFrame: 'right-handed-y-up' }), 0.1), /profile/);
  assert.throws(() => api.prepareViewerDisplayMeshes(makeInput({ sourceUnit: 'in' }), 0.1), /profile/);
  assert.throws(() => api.prepareViewerDisplayMeshes(makeInput({ extra: 1 }), 0.1), /exact own data/);

  for (const revision of [-1, -0, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => api.prepareViewerDisplayMeshes(makeInput({ revision }), 0.1), /revision/);
  }
  for (const scale of [0, -0.1, NaN, Infinity]) {
    assert.throws(() => api.prepareViewerDisplayMeshes(makeInput(), scale), /scale/);
  }

  // Empty, sparse, extra-property bodies array.
  assert.throws(() => api.prepareViewerDisplayMeshes(makeInput({ bodies: [] }), 0.1), /body count/);
  const sparse = new Array(1);
  assert.throws(() => api.prepareViewerDisplayMeshes(makeInput({ bodies: sparse }), 0.1), /dense/);
  const extraBodies = [makeBody()];
  extraBodies.extra = true;
  assert.throws(() => api.prepareViewerDisplayMeshes(makeInput({ bodies: extraBodies }), 0.1), /dense/);

  // Body ID validation: empty, >256 chars, duplicate.
  assert.throws(() => api.prepareViewerDisplayMeshes(makeInput({ bodies: [makeBody('')] }), 0.1), /body ID/);
  assert.throws(() => api.prepareViewerDisplayMeshes(makeInput({ bodies: [makeBody('a'.repeat(257))] }), 0.1), /body ID/);
  assert.throws(() => api.prepareViewerDisplayMeshes(makeInput({ bodies: [makeBody('dup'), makeBody('dup')] }), 0.1), /body ID/);

  // Subclassed typed arrays and plain arrays refused.
  class SubFloat32 extends Float32Array {}
  assert.throws(
    () => api.prepareViewerDisplayMeshes(makeInput({ bodies: [{ ...makeBody(), positions: new SubFloat32([0, 0, 0, 1, 0, 0, 0, 1, 0]) }] }), 0.1),
    /typed-array prototypes/,
  );
  assert.throws(
    () => api.prepareViewerDisplayMeshes(makeInput({ bodies: [{ ...makeBody(), indices: [0, 1, 2] }] }), 0.1),
    /typed-array prototypes/,
  );

  // Own typed-array property overrides refused before iterating.
  const spoofedPositions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  Object.defineProperty(spoofedPositions, 'length', { value: 9 });
  assert.throws(
    () => api.prepareViewerDisplayMeshes(makeInput({ bodies: [{ ...makeBody(), positions: spoofedPositions }] }), 0.1),
    /own typed-array/,
  );

  // SharedArrayBuffer refused.
  if (typeof SharedArrayBuffer !== 'undefined') {
    const shared = new Float32Array(new SharedArrayBuffer(9 * 4));
    shared.set([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    assert.throws(
      () => api.prepareViewerDisplayMeshes(makeInput({ bodies: [{ ...makeBody(), positions: shared }] }), 0.1),
      /Shared display buffers/,
    );
  }

  // Bad lengths, non-unit / zero / NaN normals, out-of-range indices.
  assert.throws(
    () => api.prepareViewerDisplayMeshes(makeInput({ bodies: [{ ...makeBody(), positions: new Float32Array([0, 0, 0, 1, 0, 0]) }] }), 0.1),
    /array lengths/,
  );
  assert.throws(
    () => api.prepareViewerDisplayMeshes(makeInput({ bodies: [{ ...makeBody(), indices: new Uint32Array([0, 1]) }] }), 0.1),
    /array lengths/,
  );
  assert.throws(
    () => api.prepareViewerDisplayMeshes(makeInput({ bodies: [{ ...makeBody(), normals: new Float32Array([0, 0, 0, 0, 0, 1, 0, 0, 1]) }] }), 0.1),
    /vertex\/normal/,
  );
  assert.throws(
    () => api.prepareViewerDisplayMeshes(makeInput({ bodies: [{ ...makeBody(), normals: new Float32Array([0, 0, 2, 0, 0, 1, 0, 0, 1]) }] }), 0.1),
    /vertex\/normal/,
  );
  assert.throws(
    () => api.prepareViewerDisplayMeshes(makeInput({ bodies: [{ ...makeBody(), positions: new Float32Array([NaN, 0, 0, 1, 0, 0, 0, 1, 0]) }] }), 0.1),
    /vertex\/normal/,
  );
  assert.throws(
    () => api.prepareViewerDisplayMeshes(makeInput({ bodies: [{ ...makeBody(), indices: new Uint32Array([0, 1, 3]) }] }), 0.1),
    /triangle index/,
  );

  // Getters on input or body are never executed.
  let getterCalls = 0;
  const bodyWithGetter = makeBody();
  Object.defineProperty(bodyWithGetter, 'bodyId', { enumerable: true, get() { getterCalls++; return 'g'; } });
  assert.throws(() => api.prepareViewerDisplayMeshes(makeInput({ bodies: [bodyWithGetter] }), 0.1), /exact own data/);
  assert.equal(getterCalls, 0);
});

test('Viewer.loadDisplayMeshes preserves accepted display state when a replacement candidate fails validation', () => {
  const presenter = { drawings: [], show(d) { this.drawings.push(structuredClone(d)); }, dispose() {} };
  const viewer = new api.Viewer(new HTMLCanvasElement(), { mmToSceneUnit: 0.1, background: [0, 0, 0] }, presenter);
  viewer.loadDisplayMeshes(makeInput({ revision: 1 }));
  const accepted = viewer.getState();
  const drawCalls = presenter.drawings.length;

  assert.throws(() => viewer.loadDisplayMeshes(makeInput({ revision: 2, bodies: [{ ...makeBody(), indices: new Uint32Array([0, 1, 99]) }] })), /triangle index/);
  assert.deepEqual(viewer.getState(), accepted);
  assert.equal(presenter.drawings.length, drawCalls);
  viewer.dispose();
});

test('prepareViewerDisplayMeshes supports opt-in production budget while keeping bounded default strict', () => {
  assert.deepEqual(api.DISPLAY_MESH_LIMITS, { bodies: 4, vertices: 4096, indices: 24576 });
  assert.deepEqual(api.DISPLAY_MESH_PRODUCTION_LIMITS, { bodies: 256, vertices: 524288, indices: 1572864 });

  // 8 bodies exceed default 'bounded' (4 bodies), pass under 'production' (256 bodies).
  const eightBodies = Array.from({ length: 8 }, (_, idx) => makeBody(`body-${idx}`));
  assert.throws(() => api.prepareViewerDisplayMeshes(makeInput({ bodies: eightBodies }), 0.1), /Display body count exceeds profile/);

  const prodMultiBody = api.prepareViewerDisplayMeshes(makeInput({ budget: 'production', bodies: eightBodies }), 0.1);
  assert.equal(prodMultiBody.bodies.length, 8);

  // 6,000 vertices (2,000 triangles) exceed default 'bounded' (4,096 vertices), pass under 'production' (524,288 vertices).
  const vertexCount = 6000;
  const positions = new Float32Array(vertexCount * 3);
  const normals = new Float32Array(vertexCount * 3);
  const indices = new Uint32Array(vertexCount);
  for (let i = 0; i < vertexCount; i += 3) {
    positions[i * 3] = 0; positions[i * 3 + 1] = 0; positions[i * 3 + 2] = 0;
    positions[(i + 1) * 3] = 1; positions[(i + 1) * 3 + 1] = 0; positions[(i + 1) * 3 + 2] = 0;
    positions[(i + 2) * 3] = 0; positions[(i + 2) * 3 + 1] = 1; positions[(i + 2) * 3 + 2] = 0;
    normals[i * 3 + 2] = 1; normals[(i + 1) * 3 + 2] = 1; normals[(i + 2) * 3 + 2] = 1;
    indices[i] = i; indices[i + 1] = i + 1; indices[i + 2] = i + 2;
  }
  const largeBody = { bodyId: 'dense-part', positions, normals, indices };
  assert.throws(() => api.prepareViewerDisplayMeshes(makeInput({ bodies: [largeBody] }), 0.1), /separate profile budget/);
  const prodDense = api.prepareViewerDisplayMeshes(makeInput({ budget: 'production', bodies: [largeBody] }), 0.1);
  assert.equal(prodDense.bodies[0].positions.length / 3, vertexCount);
  assert.equal(prodDense.bodies[0].indices.length / 3, vertexCount / 3);

  // Unknown budget profiles are rejected.
  assert.throws(() => api.prepareViewerDisplayMeshes(makeInput({ budget: 'unlimited' }), 0.1), /budget/);
});
