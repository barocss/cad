import assert from 'node:assert/strict';
import test from 'node:test';
import { Geometry, Mesh, Viewer } from '@barocss/gpu/viewer';
import { OrbitCamera } from '../src/viewport/camera';
import { GpuRenderer } from '../src/viewport/gpuRenderer';
import type { ViewState } from '../src/viewport/viewportSceneShared';

function createIdleLoopHarness() {
  const meshes: Mesh[] = [];
  let renderRequests = 0;
  let frameDraws = 0;

  const owner = Object.assign(Object.create(Viewer.prototype), {
    camera: { position: [0, 0, 0], target: [0, 0, 0], up: [0, 0, 1], fovY: 32, projection: 'perspective' },
    environment: {},
    lights: [],
    grid: { visible: true, cell: 10, major: 5, color: '#444444', opacity: 0.2 },
    meshes,
    geometries: new Set<Geometry>(),
    atlas: { font: "500 'IBM Plex Mono', ui-monospace, monospace" },
    orderIndependent: true,
    stats: { cpuTime: 0 },
    alive() {},
    createGeometry(input: Parameters<Viewer['createGeometry']>[0]) {
      return Viewer.prototype.createGeometry.call(owner, input);
    },
    add(input: Geometry | Parameters<Viewer['createGeometry']>[0], options: Record<string, unknown> = {}) {
      const g = input instanceof Geometry ? input : owner.createGeometry(input);
      const m = new Mesh(g, owner, meshes.length + 1, options);
      meshes.push(m);
      owner.requestRender();
      return m;
    },
    setBackground() {},
    resize() {},
    render() { frameDraws++; },
    requestRender() { renderRequests++; },
    sceneMoved() {},
    meshCosts() { return new Map(); },
  });

  const renderer = new (GpuRenderer as unknown as new (canvas: { clientWidth: number; clientHeight: number }, viewer: Viewer) => GpuRenderer)(
    { clientWidth: 1280, clientHeight: 800 },
    owner,
  );
  renderer.setTheme('dark');
  renderRequests = 0;
  frameDraws = 0;

  const view: ViewState = {
    hoverFace: null,
    hoverEdge: null,
    selectedFaces: [],
    selectedEdges: [],
    selectedBodies: [],
    offsets: new Map(),
    ghostBodies: new Set(),
  };

  return {
    renderer,
    viewer: owner,
    meshes,
    view,
    counts: () => ({ renderRequests, frameDraws }),
    resetCounts: () => { renderRequests = 0; frameDraws = 0; },
  };
}

test('#1419: default 3D views keep procedural XY grid active and settle to 0 idle renders', () => {
  const h = createIdleLoopHarness();
  const camera = new OrbitCamera();

  // First frame on default 3D isometric view (pitch = 0.2 * PI, roll = 0).
  h.renderer.render(camera, h.view);
  assert.deepEqual(h.viewer.camera.up, [0, 0, 1], 'normal pitched 3D iso view keeps world Z up');
  assert.equal(h.viewer.grid.visible, true, 'normal 3D iso view preserves Viewer.grid');
  assert.equal(h.meshes.some(m => m.name?.startsWith('free-orbit-grid-')), false);

  // Subsequent idle frames must never call requestRender() or create a 60fps loop.
  h.resetCounts();
  for (let i = 0; i < 10; i++) {
    h.renderer.render(camera, h.view);
  }
  assert.equal(h.counts().frameDraws, 10);
  assert.equal(h.counts().renderRequests, 0, 'idle renders must trigger 0 requestRender calls');

  // All standard unrolled presets keep world Z up and procedural grid with 0 idle render requests.
  for (const preset of ['iso', 'iso-bottom', 'top', 'bottom', 'front', 'back', 'right', 'left'] as const) {
    camera.setView(preset);
    h.resetCounts();
    h.renderer.render(camera, h.view);
    h.renderer.render(camera, h.view);
    assert.deepEqual(h.viewer.camera.up, [0, 0, 1], `preset ${preset} keeps world Z up`);
    assert.equal(h.viewer.grid.visible, true, `preset ${preset} keeps procedural ground grid`);
    assert.equal(h.counts().renderRequests, 0, `preset ${preset} settles to 0 idle render requests`);
  }
});

test('#1419: rolled and upside-down Free Orbit views activate 3D ground grid cleanly and settle to 0 idle renders', () => {
  const h = createIdleLoopHarness();
  const camera = new OrbitCamera();
  camera.freeOrbit = true;
  camera.setView('iso');

  // Rolled Free Orbit activates tilted up + 3D ground grid meshes.
  camera.rotateRoll(0.35);
  h.resetCounts();
  h.renderer.render(camera, h.view);
  assert.notDeepEqual(h.viewer.camera.up, [0, 0, 1], 'rolled camera passes basis.up to viewer');
  assert.equal(h.viewer.grid.visible, false, 'procedural grid hides while camera up is tilted');
  const gridMeshes = h.meshes.filter(m => m.name?.startsWith('free-orbit-grid-'));
  assert.equal(gridMeshes.length, 3);
  assert.ok(gridMeshes.every(m => m.visible === true));

  // Subsequent idle frames in tilted Free Orbit must NOT re-trigger requestRender().
  h.resetCounts();
  for (let i = 0; i < 10; i++) {
    h.renderer.render(camera, h.view);
  }
  assert.equal(h.counts().renderRequests, 0, 'tilted Free Orbit idle frames must trigger 0 requestRender calls');

  // Returning to unrolled iso restores procedural grid, hides 3D ground meshes, and settles to 0 requests.
  camera.setView('iso');
  h.resetCounts();
  h.renderer.render(camera, h.view);
  assert.deepEqual(h.viewer.camera.up, [0, 0, 1]);
  assert.equal(h.viewer.grid.visible, true);
  assert.ok(gridMeshes.every(m => m.visible === false));
  const transitionRequests = h.counts().renderRequests;
  assert.equal(transitionRequests, 3, 'one requestRender per newly hidden free-orbit grid mesh on transition');

  h.resetCounts();
  for (let i = 0; i < 10; i++) {
    h.renderer.render(camera, h.view);
  }
  assert.equal(h.counts().renderRequests, 0, 'idle frames after returning to iso trigger 0 requestRender calls');
});

test('#1419: Free Orbit crossing pole with roll lock activates tilted up when upside down', () => {
  const h = createIdleLoopHarness();
  const camera = new OrbitCamera();
  camera.freeOrbit = true;
  camera.viewAngleLock = { yaw: false, pitch: false, roll: true };
  camera.setView('front');

  // Orbit continuously over north pole until upside down (up.z < 0).
  for (let i = 0; i < 45; i++) camera.orbit(0, 8);
  assert.ok(camera.basis().up[2] < 0, 'camera should be upside down past pole');

  h.renderer.render(camera, h.view);
  assert.notDeepEqual(h.viewer.camera.up, [0, 0, 1]);
  assert.equal(h.viewer.grid.visible, false);

  h.resetCounts();
  h.renderer.render(camera, h.view);
  h.renderer.render(camera, h.view);
  assert.equal(h.counts().renderRequests, 0);
});
