import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FaceTable } from '@barocss/cad-model/assembly/mates';
import { emptyDoc, type StudioDoc } from '@barocss/cad-model/engine/doc';
import { evaluateDoc, type BodyResult } from '@barocss/cad-model/engine/evaluate';
import { dispatchTool, type ChatState } from '@barocss/cad-model/chat/tools';
import { CLEARANCE_MAP_VERSION } from '@barocss/cad-model/team/clearanceMap';
import type { DrawingSettings } from '@barocss/cad-model/drawing/types';
import { GpuRenderer } from '../src/viewport/gpuRenderer';
import type { CanvasVisual, ViewState } from '../src/viewport/viewportSceneShared';
import { sameJsonValue, toleranceStackKey } from '../src/ui/drawing/workspaceTypes';
import type { ClearanceDisplay } from '../src/viewport/clearanceDisplay';
import {
  collectClearanceTransferables,
  packFaceTable,
  unpackFaceTable,
} from '../src/workers/transferables';

// ---- Minimal recording viewer harness (mirrors mesh-reuse-ownership.test.ts, no GPU/browser needed) ----

type Input = Record<string, unknown>;
class RecordedGeometry {
  readonly input: Input;
  colors: number[] = [];
  disposed = 0;
  setColorsCalls = 0;
  fillColorsCalls = 0;
  constructor(input: Input) {
    this.input = input;
  }
  setColors(colors: ArrayLike<number>) {
    this.setColorsCalls++;
    this.colors = Array.from(colors);
  }
  fillColors(first: number, count: number, color: ArrayLike<number>) {
    this.fillColorsCalls++;
    for (let v = first; v < first + count; v++) this.colors.splice(v * 3, 3, color[0], color[1], color[2]);
  }
  setUVs() {}
  dispose() { this.disposed++; }
}
class RecordedMesh {
  private _material: Record<string, unknown> = {};
  materialWrites = 0;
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
  constructor(readonly geometry: RecordedGeometry, readonly name?: string) {}
  get material() { return this._material; }
  set material(v: Record<string, unknown>) {
    this.materialWrites++;
    this._material = { ...this._material, ...v };
  }
  remove() { this.removed++; }
}

function createHarness() {
  const meshes: RecordedMesh[] = [], geometries: RecordedGeometry[] = [];
  const geometry = (input: Input) => { const g = new RecordedGeometry(input); geometries.push(g); return g; };
  const viewer = {
    meshList: meshes,
    createGeometry: geometry,
    add(input: Input | RecordedGeometry, options: { name?: string; material?: Record<string, unknown> } = {}) {
      const m = new RecordedMesh(input instanceof RecordedGeometry ? input : geometry(input), options.name);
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
  type BodyInternal = { surface: RecordedMesh; edges: RecordedMesh | null; highlights: RecordedMesh[]; geometries: RecordedGeometry[] };
  type CanvasInternal = { id: string; mesh: RecordedMesh; outline: RecordedMesh };
  const internal = api as unknown as { bodies: BodyInternal[]; canvasEntries: CanvasInternal[]; updateSilhouettes(): void };
  return { api, meshes, geometries, internal };
}

function makeTestBody(key = 'body', curved = false): BodyResult {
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
  ]);
  const edgeOfSegment = new Float32Array([0, 0, 1, 1]);
  return {
    key,
    family: 'faceted',
    volume: 1000,
    mass: 1,
    mesh: {
      positions, normals, indices, faceOfVertex, edgeLines, edgeOfSegment,
      bounds: { min: [0, 0, 0], max: [10, 10, 10] },
      faces: [
        { index: 0, id: 'f0', name: 'front', kind: curved ? 'curved' : 'plane', normal: [0, 0, 1], centroid: [5, 5, 0], area: 50 },
        { index: 1, id: 'f1', name: 'top', kind: 'plane', normal: [0, 0, 1], centroid: [5, 5, 10], area: 50 },
      ],
      edges: [],
    },
  };
}

function baseView(extra: Partial<ViewState> = {}): ViewState {
  return {
    hoverFace: null,
    hoverEdge: null,
    selectedFaces: [],
    selectedEdges: [],
    selectedBodies: [],
    offsets: new Map(),
    ghostBodies: new Set(),
    ...extra,
  };
}

function withNoJsonStringify<T>(fn: () => T): T {
  const original = JSON.stringify;
  JSON.stringify = () => { throw new Error('JSON.stringify must not be called on hot path'); };
  try { return fn(); }
  finally { JSON.stringify = original; }
}

// ---- 1. Static & runtime zero JSON.stringify checks ----

test('perf #898: gpuRenderer.ts and DrawingWorkspace.tsx contain zero JSON.stringify calls', () => {
  const root = process.cwd();
  const gpuSrc = readFileSync(join(root, 'src/viewport/gpuRenderer.ts'), 'utf8');
  const sharedSrc = readFileSync(join(root, 'src/viewport/viewportSceneShared.ts'), 'utf8');
  const drawingSrc = readFileSync(join(root, 'src/ui/DrawingWorkspace.tsx'), 'utf8');
  assert.equal(/\bJSON\.stringify\b/.test(gpuSrc), false, 'gpuRenderer.ts must not call JSON.stringify');
  assert.equal(/\bJSON\.stringify\s*\(/.test(sharedSrc), false, 'viewportSceneShared.ts must not call JSON.stringify');
  assert.equal(/\bJSON\.stringify\b/.test(drawingSrc), false, 'DrawingWorkspace.tsx must not call JSON.stringify');
});

test('perf #898: GpuRenderer hover, selection, theme, instances, and silhouettes run with zero JSON.stringify', () => {
  const h = createHarness();
  const b0 = makeTestBody('b0', true), b1 = makeTestBody('b1', false);
  const placement = new Float64Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 20, 0, 0, 1]);

  withNoJsonStringify(() => {
    h.api.setBodies([b0, b1]);
    h.api.setInstances([{ id: 'inst1', bodies: [structuredClone(b1)], placement }], ['inst1']);
    h.api.setInstanceFaces([{ id: 'inst1', body: 0, face: 0 }]);

    // Hover across faces, edges, bodies, isolation changes, display modes, and theme switches.
    h.api.setState(baseView({ hoverFace: { body: 0, face: 0 } }));
    h.api.setState(baseView({ hoverFace: { body: 0, face: 1 }, selectedEdges: [{ body: 0, edge: 0 }] }));
    h.api.setState(baseView({ hoverEdge: { body: 0, edge: 1 }, selectedEdges: [{ body: 0, edge: 0 }] }));
    h.api.setState(baseView({ isolatedInstances: ['inst1'] }));
    h.api.setState(baseView({ isolatedInstances: ['inst1'] }));
    h.api.setState(baseView({ displayMode: 'wireframe' }));
    h.api.setState(baseView({ displayMode: 'shaded-with-edges', faceColors: new Map([[0, new Map([[0, [1, 0, 0]]])]]) }));
    h.api.setTheme('light');
    h.api.setTheme('dark');
    h.internal.updateSilhouettes();
    h.internal.updateSilhouettes();
  });
});

test('perf #898: GpuRenderer reuses edge highlight GPU buffers across face hovers and mode changes', () => {
  const h = createHarness();
  h.api.setBodies([makeTestBody('b0')]);

  // Select edge 0 -> creates 1 highlight mesh.
  h.api.setState(baseView({ selectedEdges: [{ body: 0, edge: 0 }] }));
  assert.equal(h.internal.bodies[0].highlights.length, 1);
  const firstHighlight = h.internal.bodies[0].highlights[0];
  const firstGeo = firstHighlight.geometry;
  assert.equal(firstGeo.disposed, 0);

  // Hover faces, toggle display mode, and move offset while edgeState is unchanged -> ZERO highlight rebuilds.
  h.api.setState(baseView({ selectedEdges: [{ body: 0, edge: 0 }], hoverFace: { body: 0, face: 0 } }));
  h.api.setState(baseView({ selectedEdges: [{ body: 0, edge: 0 }], hoverFace: { body: 0, face: 1 } }));
  h.api.setState(baseView({ selectedEdges: [{ body: 0, edge: 0 }], displayMode: 'wireframe' }));
  h.api.setState(baseView({ selectedEdges: [{ body: 0, edge: 0 }], displayMode: 'shaded-with-edges', offsets: new Map([[0, [5, 0, 0]]]) }));
  assert.equal(h.internal.bodies[0].highlights.length, 1);
  assert.equal(h.internal.bodies[0].highlights[0], firstHighlight, 'highlight mesh must be reused when edgeState did not change');
  assert.equal(firstGeo.disposed, 0, 'highlight GPU geometry must not be disposed on unrelated state changes');
  assert.equal(firstHighlight.transform[12], 5, 'reused highlight must still receive updated transform');

  // Repeating an identical ViewState does not repaint body or touch highlights.
  const fillsBefore = h.internal.bodies[0].surface.geometry.fillColorsCalls;
  const setsBefore = h.internal.bodies[0].surface.geometry.setColorsCalls;
  h.api.setState(baseView({ selectedEdges: [{ body: 0, edge: 0 }], displayMode: 'shaded-with-edges', offsets: new Map([[0, [5, 0, 0]]]) }));
  assert.equal(h.internal.bodies[0].surface.geometry.fillColorsCalls, fillsBefore);
  assert.equal(h.internal.bodies[0].surface.geometry.setColorsCalls, setsBefore);

  // Hovering a different edge adds the hover highlight without disposing the unchanged picked highlight (#915).
  h.api.setState(baseView({ selectedEdges: [{ body: 0, edge: 0 }], hoverEdge: { body: 0, edge: 1 } }));
  assert.equal(firstGeo.disposed, 0, 'unchanged picked highlight geometry retained when only hoverEdge changes');
  assert.equal(h.internal.bodies[0].highlights.length, 2, 'hovered + picked highlights present');

  // Theme switch rebuilds highlight with updated theme colors.
  const preThemeGeos = h.internal.bodies[0].highlights.map(m => m.geometry);
  h.api.setTheme('light');
  assert.ok(preThemeGeos.every(g => g.disposed === 1), 'theme switch refreshes highlight meshes');
  assert.equal(h.internal.bodies[0].highlights.length, 2);

  // Clearing all edge picks disposes highlights cleanly.
  const preClearGeos = h.internal.bodies[0].highlights.map(m => m.geometry);
  h.api.setState(baseView());
  assert.ok(preClearGeos.every(g => g.disposed === 1));
  assert.equal(h.internal.bodies[0].highlights.length, 0);
});

test('perf #898 / #1420: GpuRenderer.setCanvases reuses quad geometry without JSON.stringify and invalidates on any geometry change', () => {
  const h = createHarness();
  const makeCanvas = (overrides: Partial<CanvasVisual> = {}): CanvasVisual => ({
    id: 'canvas-1',
    blob: 'missing-in-test-blob',
    mimeType: 'image/png',
    widthPx: 400,
    heightPx: 240,
    resolvedPlane: {
      origin: [0, 0, 0],
      normal: [0, 0, 1],
      xAxis: [1, 0, 0],
    },
    offsetX: 10,
    offsetY: -5,
    rotationDeg: 15,
    scale: 0.25,
    opacity: 0.75,
    ...overrides,
  });

  withNoJsonStringify(() => {
    const initial = makeCanvas();
    h.api.setCanvases([initial]);
    assert.equal(h.internal.canvasEntries.length, 1);
    const firstEntry = h.internal.canvasEntries[0];
    const firstMesh = firstEntry.mesh;
    const firstOutline = firstEntry.outline;

    // Non-geometry updates (opacity, selected, fresh resolvedPlane arrays, undefined vs false flip flags) reuse geometry.
    h.api.setCanvases([
      makeCanvas({
        opacity: 0.4,
        selected: true,
        flipX: false,
        flipY: false,
        resolvedPlane: { origin: [-0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
      }),
    ]);
    assert.equal(h.internal.canvasEntries.length, 1);
    assert.equal(h.internal.canvasEntries[0].mesh, firstMesh);
    assert.equal(h.internal.canvasEntries[0].outline, firstOutline);
    assert.equal(firstMesh.removed, 0);
    assert.equal(firstMesh.geometry.disposed, 0);
    assert.equal(firstOutline.removed, 0);
    assert.equal(firstOutline.geometry.disposed, 0);
    assert.equal(firstOutline.material.color, '#4ea6ff');

    // Mutating the caller's resolvedPlane tuple in place still invalidates because snapshots store scalars by value.
    initial.resolvedPlane.origin[0] = 5;
    h.api.setCanvases([initial]);
    assert.equal(firstMesh.removed, 1);
    assert.equal(firstMesh.geometry.disposed, 1);
    assert.equal(firstOutline.removed, 1);
    assert.equal(firstOutline.geometry.disposed, 1);
    assert.notEqual(h.internal.canvasEntries[0].mesh, firstMesh);

    // Every individual geometry field delta from a known baseline invalidates and disposes the previous quad cleanly.
    const baseline = makeCanvas();
    const singleFieldDeltas: CanvasVisual[] = [
      makeCanvas({ resolvedPlane: { origin: [1, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] } }),
      makeCanvas({ resolvedPlane: { origin: [0, 1, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] } }),
      makeCanvas({ resolvedPlane: { origin: [0, 0, 1], normal: [0, 0, 1], xAxis: [1, 0, 0] } }),
      makeCanvas({ resolvedPlane: { origin: [0, 0, 0], normal: [1, 0, 1], xAxis: [1, 0, 0] } }),
      makeCanvas({ resolvedPlane: { origin: [0, 0, 0], normal: [0, 1, 0], xAxis: [1, 0, 0] } }),
      makeCanvas({ resolvedPlane: { origin: [0, 0, 0], normal: [0, 0, 2], xAxis: [1, 0, 0] } }),
      makeCanvas({ resolvedPlane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [2, 0, 0] } }),
      makeCanvas({ resolvedPlane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [0, 1, 0] } }),
      makeCanvas({ resolvedPlane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 1] } }),
      makeCanvas({ widthPx: 401 }),
      makeCanvas({ heightPx: 241 }),
      makeCanvas({ offsetX: 11 }),
      makeCanvas({ offsetY: -4 }),
      makeCanvas({ rotationDeg: 16 }),
      makeCanvas({ scale: 0.3 }),
      makeCanvas({ flipX: true }),
      makeCanvas({ flipY: true }),
    ];
    for (const mutated of singleFieldDeltas) {
      h.api.setCanvases([baseline]);
      const prev = h.internal.canvasEntries[0];
      h.api.setCanvases([mutated]);
      const curr = h.internal.canvasEntries[0];
      assert.notEqual(curr.mesh, prev.mesh, 'geometry delta must rebuild canvas mesh');
      assert.notEqual(curr.outline, prev.outline, 'geometry delta must rebuild canvas outline');
      assert.equal(prev.mesh.removed, 1);
      assert.equal(prev.mesh.geometry.disposed, 1);
      assert.equal(prev.outline.removed, 1);
      assert.equal(prev.outline.geometry.disposed, 1);
    }

    // Clearing removes and disposes active canvas meshes cleanly.
    const active = h.internal.canvasEntries[0];
    h.api.setCanvases(null);
    assert.equal(h.internal.canvasEntries.length, 0);
    assert.equal(active.mesh.removed, 1);
    assert.equal(active.mesh.geometry.disposed, 1);
    assert.equal(active.outline.removed, 1);
    assert.equal(active.outline.geometry.disposed, 1);
  });
});

// ---- 2. DrawingWorkspace structural equality & stable key tests ----

test('perf #898: sameJsonValue matches JSON semantics without calling JSON.stringify', () => {
  const sample = {
    sheet: { size: 'A3', orientation: 'landscape' },
    dimensions: [
      { id: 'd1', kind: 'linear', view: 'front', text: '40', offset: [10, 20], extra: undefined },
    ],
    frames: [{ id: 'f1', view: 'front', place: [0, 0], datums: ['A', 'B'] }],
    notes: [],
  };
  const sameDifferentOrder = {
    notes: [],
    frames: [{ datums: ['A', 'B'], place: [0, 0], view: 'front', id: 'f1' }],
    dimensions: [
      { offset: [10, 20], text: '40', view: 'front', kind: 'linear', id: 'd1' },
    ],
    sheet: { orientation: 'landscape', size: 'A3' },
  };
  const differentValue = structuredClone(sample);
  differentValue.dimensions[0].offset[1] = 21;
  const extraField = { ...sample, hidden: true };

  withNoJsonStringify(() => {
    assert.equal(sameJsonValue(sample, sample), true);
    assert.equal(sameJsonValue(sample, sameDifferentOrder), true);
    assert.equal(sameJsonValue(sample, differentValue), false);
    assert.equal(sameJsonValue(sample, extraField), false);
    assert.equal(sameJsonValue([1, undefined, NaN], [1, null, null]), true);
    assert.equal(sameJsonValue({ a: 1 }, [1]), false);
    assert.equal(sameJsonValue({ a: 1, b: undefined }, { a: 1 }), true);
    assert.equal(sameJsonValue({ a: 1 }, { a: 1, b: 2 }), false);
  });
});

test('perf #898: toleranceStackKey is injective and avoids JSON.stringify', () => {
  const s1 = { sheets: [{ id: 'a:b' }, { id: '2' }] } as unknown as DrawingSettings;
  const s2 = { sheets: [{ id: 'a' }] } as unknown as DrawingSettings;
  const keys = withNoJsonStringify(() => [
    toleranceStackKey(s1, 0, 'part:base'),
    toleranceStackKey(s1, 1, 'part:base'),
    toleranceStackKey(s1, 2, 'part:base'),
    toleranceStackKey(s2, 1, 'b:part:base'),
    toleranceStackKey({} as unknown as DrawingSettings, 2, 'part:base'),
  ]);
  assert.equal(new Set(keys).size, keys.length, 'every distinct (sheet, scope) pair must yield a distinct key');
});

// ---- 3. Worker Transferable[] round-trip & cache-safety tests ----

async function waitFor<T>(fn: () => T | undefined, timeoutMs = 10000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const v = fn();
    if (v !== undefined) return v;
    await new Promise(r => setTimeout(r, 10));
  }
  throw new Error('Timed out waiting for worker message');
}

function withMockWorkerSelf<T>(name: string, onPost: (data: unknown, transfer?: Transferable[]) => void, fn: () => Promise<T>): Promise<T> {
  const hadSelf = 'self' in globalThis;
  const prevSelf = (globalThis as Record<string, unknown>).self;
  (globalThis as Record<string, unknown>).self = {
    name,
    postMessage(data: unknown, transfer?: Transferable[]) { onPost(data, transfer); },
  };
  return fn().finally(() => {
    if (hadSelf) (globalThis as Record<string, unknown>).self = prevSelf;
    else delete (globalThis as Record<string, unknown>).self;
  });
}

test('perf #898: packFaceTable / unpackFaceTable round-trips all MateFace kinds with transferable buffers', () => {
  const table: FaceTable = {
    'origin:xy': { kind: 'plane', point: [0, 0, 0], normal: [0, 0, 1] },
    'p1.top': { kind: 'plane', point: [1, 2, 3], normal: [0, 0, 1], centre: [4, 5, 6], x: [1, 0, 0] },
    'h1.wall': { kind: 'cylinder', point: [10, 20, 0], axis: [0, 0, 1], radius: 4.5, outer: false, span: [0, 20] },
    'cyl2': { kind: 'cylinder', point: [0, 0, 0], axis: [1, 0, 0], radius: 8, outer: true },
    's1': { kind: 'sphere', point: [-1, -2, -3], radius: 5, outer: true },
    'c1': { kind: 'cone', point: [0, 0, 10], axis: [0, 0, -1], half: 0.25, outer: false, span: [2, 8] },
    'e1': { kind: 'line', point: [0, 0, 0], axis: [1, 0, 0], length: 50 },
    'arc1': { kind: 'circle', point: [5, 5, 0], axis: [0, 0, 1], radius: 3, ends: [[8, 5, 0], [5, 8, 0]] },
    'circ1': { kind: 'circle', point: [5, 5, 0], axis: [0, 0, 1], radius: 3 },
  };
  const { packed, transfer } = packFaceTable(table);
  assert.equal(transfer.length, 2, 'meta and numbers ArrayBuffers must be transferred');
  assert.ok(transfer.includes(packed.meta.buffer));
  assert.ok(transfer.includes(packed.numbers.buffer));

  // Real structuredClone with transfer detaches sender buffers and moves them to receiver.
  const received = structuredClone(packed, { transfer });
  assert.equal(packed.meta.byteLength, 0, 'sender meta buffer must be detached after transfer');
  assert.equal(packed.numbers.byteLength, 0, 'sender numbers buffer must be detached after transfer');
  assert.deepEqual(unpackFaceTable(received), table);
});

const evalPart = async (doc: StudioDoc) => evaluateDoc(doc, 1);
const cmd = (command: string, values: Record<string, unknown>, sel: Record<string, unknown> = {}): [string, Record<string, unknown>] => ['run_command', { command, values, ...sel }];
async function buildPart(calls: [string, Record<string, unknown>][]): Promise<ChatState> {
  let s = { doc: emptyDoc(), bodies: [], turnBase: emptyDoc() } as never as ChatState;
  for (const [tool, args] of calls) {
    const r = await dispatchTool(s, tool, args, evalPart);
    assert.ok(!r.isError, `${tool}: ${r.content}`);
    s = r.state;
  }
  return s;
}
const withCamStock = (doc: StudioDoc): StudioDoc => ({
  ...doc,
  machining: { version: 1, stock: [{ id: 'B1', kind: 'block', size: [125, 85, 25], source: 'test' }] },
}) as StudioDoc;

test('perf #898: faces.worker transfers TypedArray buffers without corrupting cached FaceTable', async () => {
  const { doc } = await buildPart([cmd('box', { w: 40, d: 30, h: 20, x: 0, y: 0, z: 0 })]);
  const posted: { received: { id: number; packed: ReturnType<typeof packFaceTable>['packed'] }; transferCount: number }[] = [];

  await withMockWorkerSelf('faces', (data, transfer = []) => {
    const cloned = structuredClone(data, { transfer }) as { id: number; packed: ReturnType<typeof packFaceTable>['packed'] };
    posted.push({ received: cloned, transferCount: transfer.length });
  }, async () => {
    const { handleMessage } = await import('../src/assembly/faces.worker');
    handleMessage({ data: { id: 1, doc } } as MessageEvent<{ id: number; doc: StudioDoc }>);
    handleMessage({ data: { id: 2, doc } } as MessageEvent<{ id: number; doc: StudioDoc }>);
  });

  assert.equal(posted.length, 2);
  assert.equal(posted[0].transferCount, 2);
  assert.equal(posted[1].transferCount, 2);
  const first = unpackFaceTable(posted[0].received.packed);
  const second = unpackFaceTable(posted[1].received.packed);
  assert.ok(Object.keys(first).length > 3, 'evaluated box must have mate faces');
  assert.deepEqual(second, first, 'second call hitting faceTableOf cache must remain intact after first transfer');
});

test('perf #898: cam.worker transfers fresh removal TypedArrays and preserves worker cache across scrubs', async () => {
  const built = await buildPart([
    cmd('box', { w: 120, d: 80, h: 20, x: 0, y: 0, z: 0 }),
    cmd('box', { w: 50, d: 30, h: 20, x: 35, y: 25, z: 12 }),
    ['run_command', { command: 'difference', values: {}, bodies: ['b1', 'b3'] }],
  ]);
  const doc = withCamStock(built.doc);
  const bodies = built.bodies;

  const replies: { data: { request: number; display?: { removal: { geometry: { positions: Float32Array; normals?: Float32Array } } }; error?: string }; transferCount: number }[] = [];

  await withMockWorkerSelf('cam', (data, transfer = []) => {
    const reply = data as { display?: { removal: { geometry: { positions: Float32Array } } } };
    const senderBuf = reply.display?.removal.geometry.positions.buffer;
    const cloned = structuredClone(data, { transfer }) as typeof replies[number]['data'];
    if (senderBuf && transfer.length > 0) {
      assert.equal(senderBuf.byteLength, 0, 'cam removal positions buffer must be detached on sender');
    }
    replies.push({ data: cloned, transferCount: transfer.length });
  }, async () => {
    const { handleMessage } = await import('../src/viewport/cam.worker');
    handleMessage({ data: { request: 1, sourceKey: 1, source: { doc, bodies }, setup: 0, progress: 2, cellPitch: 4 } } as MessageEvent);
    await waitFor(() => replies.find(r => r.data.request === 1));

    // Second scrub without resending source reuses cached package & heightfield cleanly.
    handleMessage({ data: { request: 2, sourceKey: 1, setup: 0, progress: 5, cellPitch: 4 } } as MessageEvent);
    await waitFor(() => replies.find(r => r.data.request === 2));
  });

  assert.equal(replies.length, 2);
  for (const r of replies) {
    assert.equal(r.data.error, undefined);
    assert.ok(r.transferCount >= 2, 'cam.worker must transfer removal positions & normals buffers');
    assert.ok((r.data.display?.removal.geometry.positions.length ?? 0) > 0);
  }
});

test('perf #898: print.worker transfers cloned TypedArrays without detaching cached layers or supportMesh', async () => {
  // L-shaped overhang part so both contours and supportColumns are non-empty.
  const built = await buildPart([
    cmd('box', { w: 20, d: 20, h: 10, x: 0, y: 0, z: 0 }),
    cmd('box', { w: 40, d: 20, h: 6, x: 0, y: 0, z: 10 }),
    ['run_command', { command: 'union', values: {}, bodies: ['b1', 'b3'] }],
  ]);
  const meshes = built.bodies.map(b => b.mesh);

  const replies: {
    data: {
      request: number;
      error?: string;
      display?: {
        summaryKey: number;
        summary?: { count: number; supportColumns: { footprint: Float64Array }[] };
        supportMesh?: { positions: Float32Array | Float64Array };
        layer: { k: number; contours: { points: Float64Array }[] };
      };
    };
    transferCount: number;
  }[] = [];

  await withMockWorkerSelf('print', (data, transfer = []) => {
    const cloned = structuredClone(data, { transfer }) as typeof replies[number]['data'];
    replies.push({ data: cloned, transferCount: transfer.length });
  }, async () => {
    const { handleMessage } = await import('../src/viewport/print.worker');
    // Request 1: initial layer 0 with meshes (receives summary + supportMesh + layer).
    handleMessage({ data: { request: 1, sourceKey: 1, meshes, layer: 0, layerHeight: 2 } } as MessageEvent);
    const r1 = await waitFor(() => replies.find(r => r.data.request === 1));
    assert.equal(r1.data.error, undefined);
    assert.ok(r1.transferCount > 0, 'initial print reply must transfer buffers');
    assert.ok(r1.data.display?.summary && r1.data.display?.supportMesh);
    assert.ok(r1.data.display.layer.contours.length > 0);
    assert.ok(r1.data.display.layer.contours[0].points.length > 0);
    const summaryKey = r1.data.display.summaryKey;

    // Request 2: scrub to layer 1 with knownSummaryKey (no meshes resent, summary & supportMesh omitted).
    handleMessage({ data: { request: 2, sourceKey: 1, layer: 1, layerHeight: 2, knownSummaryKey: summaryKey } } as MessageEvent);
    const r2 = await waitFor(() => replies.find(r => r.data.request === 2));
    assert.equal(r2.data.error, undefined);
    assert.equal(r2.data.display?.summary, undefined, 'summary omitted when client already holds summaryKey');
    assert.equal(r2.data.display?.supportMesh, undefined, 'supportMesh omitted when client already holds summaryKey');
    assert.ok(r2.transferCount > 0, 'layer scrub must still transfer layer loop buffers');
    assert.ok((r2.data.display?.layer.contours[0]?.points.length ?? 0) > 0);

    // Request 3: scrub BACK to layer 0 (hits model.layer(0) internal cache!) -> must NOT be detached!
    handleMessage({ data: { request: 3, sourceKey: 1, layer: 0, layerHeight: 2, knownSummaryKey: summaryKey } } as MessageEvent);
    const r3 = await waitFor(() => replies.find(r => r.data.request === 3));
    assert.equal(r3.data.error, undefined);
    assert.deepEqual(
      Array.from(r3.data.display!.layer.contours[0].points),
      Array.from(r1.data.display!.layer.contours[0].points),
      'scrubbing back to cached layer 0 must return identical non-detached contour data',
    );
  });
});

test('perf #898: collectClearanceTransferables protects pair buffers on intermediate stages and transfers all on ready', () => {
  const sharedBandPositions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const sharedBandIndices = new Uint32Array([0, 1, 2]);
  const sharedBandField = new Float32Array([0.1, 0.2, 0.3]);
  const makeDisplay = (stage: ClearanceDisplay['stage']): ClearanceDisplay => ({
    version: CLEARANCE_MAP_VERSION,
    request: 1,
    revision: 'rev1',
    near: 1,
    stage,
    pairs: [{
      a: 'b1', b: 'b2', state: 'near', minGap: 0.1,
      closest: { a: [0, 0, 0], b: [0, 0, 0.1], faceA: 'f0', faceB: 'f1' },
      pose: 'p1.p2',
      band: {
        a: { positions: sharedBandPositions, indices: sharedBandIndices, field: sharedBandField },
        b: { positions: new Float32Array([0, 0, 1, 1, 0, 1, 0, 1, 1]), indices: new Uint32Array([0, 1, 2]), field: new Float32Array([0.1, 0.1, 0.1]) },
      },
    }],
    overlays: [{
      id: 'b1|b2|band-a', bodyKey: 'b1',
      positions: sharedBandPositions,
      normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
      indices: sharedBandIndices,
      colors: new Float32Array([1, 0, 0, 1, 0, 0, 1, 0, 0]),
      field: sharedBandField,
      model: new Float64Array(16),
      state: 'near', hatched: false, opacity: 0.65,
    }],
  });

  // Intermediate stage ('bands'): fresh overlay buffers transfer, shared pair buffers stay intact!
  const mid = makeDisplay('bands');
  const midTransfer = collectClearanceTransferables(mid, false);
  assert.equal(midTransfer.length, 3, 'intermediate stage transfers fresh normals, colors, model only');
  assert.equal(midTransfer.includes(sharedBandPositions.buffer), false);
  assert.equal(midTransfer.includes(sharedBandIndices.buffer), false);
  assert.equal(midTransfer.includes(sharedBandField.buffer), false);
  const midReceived = structuredClone(mid, { transfer: midTransfer });
  assert.equal(mid.overlays[0].normals.byteLength, 0, 'fresh overlay normals detached');
  assert.equal(sharedBandPositions.byteLength, 36, 'shared pair band positions remain intact for later stages');
  assert.equal(midReceived.overlays[0].positions.length, 9);

  // Final stage ('ready'): ALL unique buffers across overlays & pairs transfer without DataCloneError!
  const finalDisplay = makeDisplay('ready');
  const finalTransfer = collectClearanceTransferables(finalDisplay, true);
  assert.ok(finalTransfer.includes(sharedBandPositions.buffer));
  assert.ok(finalTransfer.includes(sharedBandIndices.buffer));
  assert.ok(finalTransfer.includes(sharedBandField.buffer));
  const finalReceived = structuredClone(finalDisplay, { transfer: finalTransfer });
  assert.equal(sharedBandPositions.byteLength, 0, 'pair band positions detached on final ready transfer');
  assert.equal(finalReceived.overlays[0].positions.length, 9);
  assert.equal(finalReceived.pairs[0].band!.a.positions.length, 9);
});

test('perf #898: clearance.worker progressive stages round-trip cleanly with Transferable[]', async () => {
  const built = await buildPart([
    cmd('box', { w: 20, d: 20, h: 20, x: 0, y: 0, z: 0 }),
    cmd('box', { w: 20, d: 20, h: 20, x: 20.5, y: 0, z: 0 }),
  ]);
  const doc = built.doc;
  const visibleKeys = built.bodies.map(b => b.key);
  const stages: { stage: ClearanceDisplay['stage']; transferCount: number; overlays: number; overlayVerts: number }[] = [];

  await withMockWorkerSelf('clearance', (data, transfer = []) => {
    const cloned = structuredClone(data, { transfer }) as ClearanceDisplay;
    stages.push({
      stage: cloned.stage,
      transferCount: transfer.length,
      overlays: cloned.overlays.length,
      overlayVerts: cloned.overlays.reduce((n, o) => n + o.positions.length, 0),
    });
  }, async () => {
    const { handleMessage } = await import('../src/viewport/clearance.worker');
    handleMessage({
      data: {
        request: 1,
        documentKey: 1,
        doc,
        near: 2,
        motions: [],
        visibleKeys,
        visibleInstances: [],
      },
    } as MessageEvent);
    await waitFor(() => stages.find(s => s.stage === 'ready' || s.stage === 'error'));
  });

  assert.equal(stages.some(s => s.stage === 'error'), false, `unexpected error stage: ${JSON.stringify(stages)}`);
  const ready = stages.find(s => s.stage === 'ready');
  assert.ok(ready, 'clearance worker must reach ready stage');
  assert.ok(ready.overlays > 0 && ready.overlayVerts > 0, 'near boxes must produce non-empty band overlays');
  assert.ok(ready.transferCount > 0, 'ready stage must transfer overlay & band buffers');
});
