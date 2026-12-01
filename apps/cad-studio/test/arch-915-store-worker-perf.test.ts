import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { FaceTable } from '@barocss/cad-model/assembly/mates';
import { emptyDoc, type StudioDoc } from '@barocss/cad-model/engine/doc';
import type { BodyResult } from '@barocss/cad-model/engine/evaluate';
import { tagWorkerMesh, workerMeshVersion } from '@barocss/cad-model/engine/meshWire';
import { fieldRef } from '../src/state/store/createSlice';
import { createStudioStore } from '../src/state/store/studioStore';
import { GpuRenderer } from '../src/viewport/gpuRenderer';
import type { ViewState } from '../src/viewport/viewportSceneShared';
import { FaceClient } from '../src/assembly/faceClient';

// ---- Helpers ----

type Input = Record<string, unknown>;

class ReusableGeometry {
  readonly input: Input;
  colors: number[] = [];
  linePositions: number[] = [];
  disposed = 0;
  setLinePositionsCalls = 0;
  constructor(input: Input) {
    this.input = input;
    if (Array.isArray(input.positions)) this.linePositions = input.positions.slice();
  }
  setColors(colors: ArrayLike<number>) { this.colors = Array.from(colors); }
  fillColors(first: number, count: number, color: ArrayLike<number>) {
    for (let v = first; v < first + count; v++) this.colors.splice(v * 3, 3, color[0], color[1], color[2]);
  }
  setLinePositions(positions: ArrayLike<number>) {
    this.setLinePositionsCalls++;
    this.linePositions = Array.from(positions);
  }
  setUVs() {}
  dispose() { this.disposed++; }
}

class ReusableMesh {
  private _material: Record<string, unknown> = {};
  outline: unknown = null;
  visible = true;
  pickable = true;
  clipped = false;
  cap = false;
  capColor: unknown = null;
  capHatch: unknown = null;
  pickTransparent = false;
  removed = 0;
  transform = new Float64Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  constructor(readonly geometry: ReusableGeometry, readonly name?: string) {}
  get material() { return this._material; }
  set material(v: Record<string, unknown>) { this._material = { ...this._material, ...v }; }
  remove() { this.removed++; }
}

function createGpuHarness() {
  const meshes: ReusableMesh[] = [];
  const geometries: ReusableGeometry[] = [];
  const createGeometry = (input: Input) => {
    const g = new ReusableGeometry(input);
    geometries.push(g);
    return g;
  };
  const viewer = {
    meshList: meshes,
    createGeometry,
    add(input: Input | ReusableGeometry, options: { name?: string; material?: Record<string, unknown> } = {}) {
      const m = new ReusableMesh(input instanceof ReusableGeometry ? input : createGeometry(input), options.name);
      if (options.material) m.material = options.material;
      meshes.push(m);
      return m;
    },
    requestRender() {},
    setBackground() {},
    grid: {},
    dispose() {},
  };
  const api = new (GpuRenderer as unknown as new (canvas: unknown, viewer: unknown) => GpuRenderer)({}, viewer);
  type BodyInternal = {
    sig: { version?: number; mesh?: unknown };
    surface: ReusableMesh;
    edges: ReusableMesh | null;
    highlights: ReusableMesh[];
    hoverHighlight: ReusableMesh | null;
    pickedHighlight: ReusableMesh | null;
  };
  const internal = api as unknown as { bodies: BodyInternal[] };
  return { api, meshes, geometries, internal };
}

function makeBody(key = 'box'): BodyResult {
  const positions = new Float64Array([
    0, 0, 0, 10, 0, 0, 10, 10, 0,
    0, 0, 10, 10, 0, 10, 10, 10, 10,
  ]);
  const normals = new Float32Array([
    0, 0, 1, 0, 0, 1, 0, 0, 1,
    0, 0, 1, 0, 0, 1, 0, 0, 1,
  ]);
  const indices = new Uint32Array([0, 1, 2, 3, 4, 5]);
  const faceOfVertex = new Float32Array([0, 0, 0, 1, 1, 1]);
  const edgeLines = new Float64Array([
    0, 0, 0, 10, 0, 0,
    10, 0, 0, 10, 10, 0,
    10, 10, 0, 0, 0, 0,
  ]);
  const edgeOfSegment = new Float32Array([0, 0, 1, 1, 2, 2]);
  return {
    key,
    name: key,
    featureId: 1,
    mesh: {
      positions,
      normals,
      indices,
      faceOfVertex,
      edgeLines,
      edgeOfSegment,
      bounds: { min: [0, 0, 0], max: [10, 10, 10] },
      faces: [
        { id: 0, kind: 'plane', name: 'f0', normal: [0, 0, 1], center: [5, 5, 0], area: 50, key: 'k0' },
        { id: 1, kind: 'plane', name: 'f1', normal: [0, 0, 1], center: [5, 5, 10], area: 50, key: 'k1' },
      ],
      edges: [
        { id: 0, kind: 'line', length: 10, key: 'e0' },
        { id: 1, kind: 'line', length: 10, key: 'e1' },
        { id: 2, kind: 'line', length: 14.14, key: 'e2' },
      ],
    } as unknown as BodyResult['mesh'],
  } as unknown as BodyResult;
}

function baseView(overrides: Partial<ViewState> = {}): ViewState {
  return {
    selectedBodies: [],
    selectedFaces: [],
    selectedEdges: [],
    hoverBody: undefined,
    hoverFace: null,
    hoverEdge: null,
    ghostBodies: new Set(),
    hiddenBodies: new Set(),
    bodyColors: new Map(),
    faceColors: new Map(),
    offsets: new Map(),
    displayMode: 'shaded-with-edges',
    ...overrides,
  };
}

// ---- 1. Unified StudioStore slice isolation & reset ----

test('arch #915: StudioStore isolates slices, supports fieldRef, and bails out on identical patches', () => {
  const store = createStudioStore();
  let docNotifications = 0;
  let selectionNotifications = 0;
  let viewportNotifications = 0;
  let commandNotifications = 0;
  let aiNotifications = 0;

  const u1 = store.document.store.subscribe(() => docNotifications++);
  const u2 = store.selection.store.subscribe(() => selectionNotifications++);
  const u3 = store.viewport.store.subscribe(() => viewportNotifications++);
  const u4 = store.command.store.subscribe(() => commandNotifications++);
  const u5 = store.ai.store.subscribe(() => aiNotifications++);

  // Updating viewport does not notify document/selection/command/ai.
  store.viewport.store.patch({ ortho: true, palette: true });
  assert.equal(viewportNotifications, 1);
  assert.equal(docNotifications, 0);
  assert.equal(selectionNotifications, 0);
  assert.equal(commandNotifications, 0);
  assert.equal(aiNotifications, 0);

  // Identical Object.is patch is a no-op.
  store.viewport.store.patch({ ortho: true, palette: true });
  assert.equal(viewportNotifications, 1);

  // fieldRef stays live against the backing slice without shadow useRefs.
  const orthoRef = fieldRef(store.viewport.store, 'ortho');
  assert.equal(orthoRef.current, true);
  orthoRef.current = false;
  assert.equal(store.viewport.store.get().ortho, false);
  assert.equal(viewportNotifications, 2);

  // Command & AI slices update independently.
  store.command.store.patch({ previewBodies: [] });
  store.ai.store.patch({ chatRunning: true });
  assert.equal(commandNotifications, 1);
  assert.equal(aiNotifications, 1);
  assert.equal(docNotifications, 0);

  u1(); u2(); u3(); u4(); u5();
});

// ---- 2. GpuRenderer worker mesh version token & highlight GPU buffer reuse ----

test('arch #915: GpuRenderer uses O(1) workerMeshVersion without copying owned TypedArrays', () => {
  const h = createGpuHarness();
  const b1 = makeBody('b0');
  tagWorkerMesh(b1.mesh, 42);
  assert.equal(workerMeshVersion(b1.mesh), 42);

  h.api.setBodies([b1]);
  assert.equal(h.internal.bodies.length, 1);
  assert.equal(h.internal.bodies[0].sig.version, 42);
  assert.equal(h.internal.bodies[0].sig.mesh, undefined, 'worker-tagged meshes skip copyMesh cloning');
  const firstSurface = h.internal.bodies[0].surface;

  // Same key + same workerVersion reuses GPU mesh without rebuilding.
  const b1Same = makeBody('b0');
  tagWorkerMesh(b1Same.mesh, 42);
  h.api.setBodies([b1Same]);
  assert.equal(h.internal.bodies[0].surface, firstSurface, 'same workerVersion keeps GPU surface mesh');
  assert.equal(firstSurface.removed, 0);

  // New workerVersion triggers clean rebuild.
  const b1Next = makeBody('b0');
  tagWorkerMesh(b1Next.mesh, 43);
  h.api.setBodies([b1Next]);
  assert.notEqual(h.internal.bodies[0].surface, firstSurface, 'new workerVersion rebuilds GPU surface mesh');
  assert.equal(firstSurface.removed, 1);
});

test('arch #915: GpuRenderer reuses hover & picked edge highlight GPU buffers in-place via setLinePositions', () => {
  const h = createGpuHarness();
  h.api.setBodies([makeBody('b0')]);
  const geoCountAfterBody = h.geometries.length;

  // Hover edge 0 -> allocates hover highlight geometry once.
  h.api.setState(baseView({ hoverEdge: { body: 0, edge: 0 } }));
  const hoverMesh = h.internal.bodies[0].hoverHighlight;
  assert.ok(hoverMesh, 'hover highlight slot created');
  assert.equal(h.geometries.length, geoCountAfterBody + 1);

  // Hover edge 1 -> edge 2 -> off -> edge 0: ZERO new geometries, ZERO disposes, all via setLinePositions.
  h.api.setState(baseView({ hoverEdge: { body: 0, edge: 1 } }));
  h.api.setState(baseView({ hoverEdge: { body: 0, edge: 2 } }));
  h.api.setState(baseView({ hoverEdge: null }));
  assert.equal(hoverMesh.visible, false, 'hover highlight hidden when cleared');
  h.api.setState(baseView({ hoverEdge: { body: 0, edge: 0 } }));
  assert.equal(hoverMesh.visible, true, 'hover highlight shown again when re-hovered');

  assert.equal(h.geometries.length, geoCountAfterBody + 1, 'no extra GPU geometries allocated across edge hovers');
  assert.equal(hoverMesh.geometry.disposed, 0, 'hover highlight geometry never disposed during hover transitions');
  assert.equal(hoverMesh.geometry.setLinePositionsCalls, 4, 'setLinePositions updated GPU buffer in-place');

  // Selecting edge 0 allocates picked slot once; switching theme reuses both slots without disposing.
  h.api.setState(baseView({ hoverEdge: { body: 0, edge: 1 }, selectedEdges: [{ body: 0, edge: 0 }] }));
  const pickedMesh = h.internal.bodies[0].pickedHighlight;
  assert.ok(pickedMesh, 'picked highlight slot created');
  const geoCountWithBoth = h.geometries.length;
  h.api.setTheme('light');
  assert.equal(h.geometries.length, geoCountWithBoth, 'theme switch reuses highlight GPU buffers');
  assert.equal(hoverMesh.geometry.disposed, 0);
  assert.equal(pickedMesh.geometry.disposed, 0);

  // Removing the body disposes both slots cleanly.
  h.api.setBodies([]);
  assert.equal(hoverMesh.geometry.disposed, 1);
  assert.equal(pickedMesh.geometry.disposed, 1);
});

// ---- 3. FaceClient cancellation, error recovery, and bounded LRU ----

class FakeFaceWorker {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  onmessageerror: ((event: MessageEvent) => void) | null = null;
  posted: Array<{ id: number; doc: StudioDoc }> = [];
  terminated = 0;

  postMessage(msg: { id: number; doc: StudioDoc }) {
    this.posted.push(msg);
  }
  reply(id: number, table: FaceTable) {
    this.onmessage?.({ data: { id, table } } as MessageEvent);
  }
  replyError(id: number, error: string) {
    this.onmessage?.({ data: { id, error } } as MessageEvent);
  }
  crash(message: string) {
    this.onerror?.({ message, preventDefault() {} } as ErrorEvent);
  }
  terminate() { this.terminated++; }
}

function docWithParam(name: string, value: number): StudioDoc {
  const doc = emptyDoc();
  doc.parameters[name] = value;
  return doc;
}

test('arch #915: FaceClient supports AbortSignal cancellation, worker error recovery, and bounded LRU', async () => {
  const workers: FakeFaceWorker[] = [];
  const client = new FaceClient({
    maxEntries: 2,
    createWorker: () => {
      const w = new FakeFaceWorker();
      workers.push(w);
      return w as unknown as Worker;
    },
  });

  // 1. AbortSignal cancels an in-flight request cleanly and evicts its cache entry.
  const dAbort = docWithParam('abort', 1);
  const ac = new AbortController();
  const pAbort = client.table(dAbort, ac.signal);
  assert.equal(workers.length, 1);
  ac.abort();
  await assert.rejects(pAbort, /cancelled/i);

  // 2. Worker error rejects and evicts entry so retry succeeds.
  const dErr = docWithParam('err', 2);
  const pErr = client.table(dErr);
  const errReq = workers[0].posted.at(-1)!;
  workers[0].replyError(errReq.id, 'bad mesh');
  await assert.rejects(pErr, /bad mesh/);

  const pRetry = client.table(dErr);
  const retryReq = workers[0].posted.at(-1)!;
  workers[0].reply(retryReq.id, { faces: [] } as unknown as FaceTable);
  const retryResult = await pRetry;
  assert.deepEqual(retryResult, { faces: [] });

  // 3. Bounded LRU (maxEntries = 2): inserting A, B, touching A, inserting C evicts B (not A!).
  const dA = docWithParam('A', 10);
  const dB = docWithParam('B', 20);
  const dC = docWithParam('C', 30);

  const pA = client.table(dA);
  workers[0].reply(workers[0].posted.at(-1)!.id, { faces: [{ name: 'A' }] } as unknown as FaceTable);
  await pA;

  const pB = client.table(dB);
  workers[0].reply(workers[0].posted.at(-1)!.id, { faces: [{ name: 'B' }] } as unknown as FaceTable);
  await pB;

  const postedBeforeTouchA = workers[0].posted.length;
  await client.table(dA); // cache hit -> refreshes A as most-recently-used
  assert.equal(workers[0].posted.length, postedBeforeTouchA, 'A served from cache');

  const pC = client.table(dC);
  workers[0].reply(workers[0].posted.at(-1)!.id, { faces: [{ name: 'C' }] } as unknown as FaceTable);
  await pC;

  // A must still be cached; B must have been evicted.
  const postedAfterC = workers[0].posted.length;
  await client.table(dA);
  assert.equal(workers[0].posted.length, postedAfterC, 'A remained in LRU cache after C evicted B');

  const pB2 = client.table(dB);
  assert.equal(workers[0].posted.length, postedAfterC + 1, 'B was evicted as least-recently-used');
  workers[0].reply(workers[0].posted.at(-1)!.id, { faces: [{ name: 'B2' }] } as unknown as FaceTable);
  await pB2;

  // 4. Worker crash terminates dead worker and next call respawns cleanly.
  const pCrash = client.table(docWithParam('crash', 99));
  workers[0].crash('worker OOM');
  await assert.rejects(pCrash, /worker OOM/);
  assert.equal(workers[0].terminated, 1);

  const pAfterCrash = client.table(docWithParam('fresh', 100));
  assert.equal(workers.length, 2, 'new worker spawned after crash');
  workers[1].reply(workers[1].posted.at(-1)!.id, { faces: [] } as unknown as FaceTable);
  await pAfterCrash;

  client.dispose();
  assert.equal(workers[1].terminated, 1);
});

// ---- 4. Architectural guardrails (#915 & #898) ----

test('arch #915: App.tsx < 500 LOC, shared @barocss/studio-ui shims, and zero JSON.stringify in hot paths', () => {
  const studioRoot = join(import.meta.dirname, '..');
  const repoRoot = join(studioRoot, '..', '..');

  const appLines = readFileSync(join(studioRoot, 'src/App.tsx'), 'utf8').split('\n').length;
  assert.ok(appLines < 500, `App.tsx should stay a thin shell (<500 LOC), got ${appLines}`);

  const gpuSource = readFileSync(join(studioRoot, 'src/viewport/gpuRenderer.ts'), 'utf8');
  assert.ok(!gpuSource.includes('JSON.stringify'), 'gpuRenderer.ts must not call JSON.stringify');

  const drawingSource = readFileSync(join(studioRoot, 'src/ui/DrawingWorkspace.tsx'), 'utf8');
  assert.ok(!drawingSource.includes('JSON.stringify'), 'DrawingWorkspace.tsx must not call JSON.stringify');

  const drawingDir = join(studioRoot, 'src/ui/drawing');
  for (const name of readdirSync(drawingDir)) {
    if (!name.startsWith('useDrawing') || !name.endsWith('.ts')) continue;
    const src = readFileSync(join(drawingDir, name), 'utf8');
    assert.ok(!src.includes('JSON.stringify'), `${name} must not call JSON.stringify`);
  }

  // Both apps re-export UI primitives from @barocss/studio-ui.
  const studioBtn = readFileSync(join(studioRoot, 'src/components/ui/button.tsx'), 'utf8');
  const viewerBtn = readFileSync(join(repoRoot, 'apps/cad-viewer/src/components/ui/button.tsx'), 'utf8');
  assert.ok(studioBtn.includes('@barocss/studio-ui'), 'cad-studio button.tsx must re-export from @barocss/studio-ui');
  assert.ok(viewerBtn.includes('@barocss/studio-ui'), 'cad-viewer button.tsx must re-export from @barocss/studio-ui');
});
