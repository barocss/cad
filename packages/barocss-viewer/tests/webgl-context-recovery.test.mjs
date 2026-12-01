import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const root = new URL('../../../', import.meta.url);
const built = await build({
  stdin: { contents: `export { Presenter } from './packages/barocss-viewer/src/presenter.ts';`, resolveDir: root.pathname },
  bundle: true,
  platform: 'node',
  format: 'esm',
  write: false,
  plugins: [{
    name: 'sources',
    setup(builder) {
      builder.onResolve({ filter: /^@barocss\// }, async ({ path }) => {
        if (path === '@barocss/gpu/viewer') return { path: 'core', namespace: 'fake-core' };
        const parts = path.split('/'), directory = new URL('packages/barocss-' + parts[1] + '/', root);
        const manifest = JSON.parse(await readFile(new URL('package.json', directory), 'utf8'));
        const entry = manifest.exports[parts.length === 2 ? '.' : './' + parts.slice(2).join('/')];
        return { path: new URL(typeof entry === 'string' ? entry : entry.import, directory).pathname };
      });
      builder.onLoad({ filter: /.*/, namespace: 'fake-core' }, () => ({
        contents: `
          export const createViewer = (...args) => globalThis.__webglEventCoreCreate(...args);
          export class ImageTexture {}
          export class Mesh {}
          export function multiply(a) { return a; }
          export function packColorMap(c) { return c; }
        `,
        loader: 'js',
      }));
    },
  }],
});

const temp = await mkdtemp(tmpdir() + '/presenter-webgl-recovery-');
let Presenter;
try {
  await writeFile(temp + '/presenter.mjs', built.outputFiles[0].contents);
  ({ Presenter } = await import(pathToFileURL(temp + '/presenter.mjs').href));
} finally {
  await rm(temp, { recursive: true });
}

class MockCanvas extends EventTarget {
  width = 640;
  height = 480;
  counts = new Map();
  addEventListener(type, fn, opts) {
    super.addEventListener(type, fn, opts);
    this.counts.set(type, (this.counts.get(type) ?? 0) + 1);
  }
  removeEventListener(type, fn, opts) {
    super.removeEventListener(type, fn, opts);
    this.counts.set(type, Math.max(0, (this.counts.get(type) ?? 0) - 1));
  }
}

test('Presenter handles webglcontextlost and webglcontextrestored in place without dropping scene geometries and cleans up on dispose', async () => {
  const canvas = new MockCanvas();
  const events = [];
  let renders = 0;
  let coreDisposed = false;
  const geom = {
    gpu: { stale: true },
    scalarGpu: { stale: true },
    disposed: false,
    dispose() { this.disposed = true; },
  };
  const mesh = {
    geometry: geom,
    dirty: false,
    materialState: { stale: true },
    mapState: { stale: true },
    remove() {},
  };
  const core = {
    canvas,
    camera: {},
    lights: [],
    environment: {},
    stats: { deviceLosses: 0 },
    computeDevice: null,
    recovery: null,
    onRecover: null,
    onRecoverError: null,
    setSize() {},
    setBackground() {},
    requestRender() {},
    createGeometry() { return geom; },
    add() { return mesh; },
    render() { renders++; },
    dispose() { coreDisposed = true; },
  };
  globalThis.__webglEventCoreCreate = async () => core;

  const presenter = await Presenter.create(canvas, [0, 0, 0], e => events.push(e));
  presenter.show({ items: [{ kind: 'triangles', positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 2], color: [1, 1, 1] }], camera: { eye: [0, -5, 0], target: [0, 0, 0], up: [0, 0, 1], fovY: 45, near: 0.01, far: 100 }, lighting: null, background: [0, 0, 0], mmToScene: 0.1 });

  const lostEvt = new Event('webglcontextlost', { cancelable: true });
  canvas.dispatchEvent(lostEvt);
  assert.equal(lostEvt.defaultPrevented, true);
  assert.deepEqual(events, [{ type: 'lost' }]);
  assert.equal(geom.disposed, false);

  canvas.dispatchEvent(new Event('webglcontextrestored'));
  assert.deepEqual(events, [{ type: 'lost' }, { type: 'recreated' }]);
  assert.equal(renders, 1);
  assert.equal(geom.gpu, null);
  assert.equal(geom.scalarGpu, null);
  assert.equal(mesh.dirty, true);
  assert.equal(mesh.materialState, null);
  assert.equal(mesh.mapState, null);
  assert.equal(coreDisposed, false);

  presenter.dispose();
  assert.equal(canvas.counts.get('webglcontextlost') ?? 0, 0);
  assert.equal(canvas.counts.get('webglcontextrestored') ?? 0, 0);
  assert.equal(coreDisposed, true);
});
