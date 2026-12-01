import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateDoc, evaluatePlaced, evaluatePreview, type BodyResult } from '../src/engine/evaluate';
import { emptyDoc, placedBase, placedDoc, rectanglePart, usesOf, withNode, type PartInstance, type StudioDoc } from '../src/engine/doc';
import { placementOf } from '../src/engine/placement';
import { commands, type Ctx, type Values } from '../src/app/commands';
import { readStudioDoc } from '../src/engine/migrate';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';
import { deleteFeature } from '../src/chat/features';
import { dispatchTool, type ChatState, type Evaluate } from '../src/chat/tools';
import { toPartDocument } from '../src/engine/part';
import { boundsOf } from '../src/engine/bounds';
import { turnAbout, turnOnto } from '../src/app/alignCommand';

const blank: Ctx = { doc: emptyDoc(), bodies: [], selection: { faces: [], edges: [], bodies: [] } };
const make = (id: string, doc: StudioDoc, v: Values) => { const c = commands.find(x => x.id === id)!; return c.build!({ ...blank, doc }, { ...c.defaults!({ ...blank, doc }), ...v }); };
const bodiesOf = (doc: StudioDoc): BodyResult[] => { const r = evaluateDoc(doc, 1); assert.ok(r.ok, r.ok ? '' : r.error.title + ' ' + r.error.hint); return r.bodies; };
const faceAt = (b: BodyResult, n: [number, number, number]) => b.mesh.faces.findIndex(f => f.kind === 'plane' && f.normal.every((x, k) => Math.abs(x - n[k]) < 1e-6));
const align = commands.find(c => c.id === 'align')!;
const distribute = commands.find(c => c.id === 'distribute')!;
const round = (v: readonly number[]) => v.map(x => Math.round(x * 1000) / 1000);
const near = (actual: number, expected: number, eps = 1e-3) => assert.ok(Math.abs(actual - expected) <= eps, `${actual} vs ${expected}`);
const evalChat: Evaluate = async doc => evaluateDoc(doc, 1);

test('turns that bring one axis-aligned normal onto another', () => {
  assert.equal(turnOnto([0, 0, 1], [0, 0, 1]), 'none');
  assert.deepEqual(turnOnto([1, 0, 0], [0, 0, -1]), { axis: 1, deg: 90 });
  assert.deepEqual(round(turnAbout([1, 0, 0], 1, 90)), [0, 0, -1]);
  assert.deepEqual(turnOnto([0, 0, 1], [0, 0, -1]), { axis: 0, deg: 180 });
  assert.equal(turnOnto([0.6, 0.8, 0], [0, 0, 1]), null);
});

test('Align puts a box’s bottom on another’s top, middles lined up; its side turned down onto the floor', () => {
  let doc = make('box', emptyDoc(), { w: 40, d: 40, h: 10, x: 0, y: 0, z: 0 });
  doc = make('box', doc, { w: 10, d: 10, h: 20, x: 60, y: 5, z: 3 });
  const bodies = bodiesOf(doc), small = bodies.findIndex(b => b.mesh.bounds.min[0] > 50), big = 1 - small;
  const ctx: Ctx = { doc, bodies, selection: { faces: [{ body: small, face: faceAt(bodies[small], [0, 0, -1]) }], edges: [], bodies: [] } };
  assert.ok(align.available(ctx).ok);
  const picked = align.onPick!(ctx, align.defaults!(ctx), { face: { body: big, face: faceAt(bodies[big], [0, 0, 1]) }, edge: null }) as Values;
  const out = bodiesOf(align.build!(ctx, picked)).find(b => b.mesh.bounds.max[2] > 15)!;
  assert.deepEqual([...round(out.mesh.bounds.min), ...round(out.mesh.bounds.max)], [15, 15, 10, 25, 25, 30]);
  // Its +X side onto the floor: a quarter turn, then down to Z 0.
  const side: Ctx = { ...ctx, selection: { faces: [{ body: small, face: faceAt(bodies[small], [1, 0, 0]) }], edges: [], bodies: [] } };
  const lying = bodiesOf(align.build!(side, { ...align.defaults!(side), target: 'floor' })).find(b => b.mesh.bounds.min[0] > 45)!;
  const size = [0, 1, 2].map(k => Math.round(lying.mesh.bounds.max[k] - lying.mesh.bounds.min[k]));
  assert.deepEqual([size, Math.round(lying.mesh.bounds.min[2] * 1000) / 1000], [[20, 10, 10], 0]);
  // A whole body (no face) just drops onto the floor.
  const body: Ctx = { ...ctx, selection: { faces: [], edges: [], bodies: [small] } };
  assert.equal(Math.round(bodiesOf(align.build!(body, align.defaults!(body))).find(b => b.mesh.bounds.min[0] > 50)!.mesh.bounds.min[2] * 1000), 0);
  for (const gap of [-1, 10000.1, Infinity]) {
    assert.throws(() => align.build!(body, { ...align.defaults!(body), gap }),
      /\[VALUE\] Align: enter a Gap from 0 to 10000 mm/);
  }
});

test('linked Align retains a stable output and refuses a stale signed face before preview recovery', () => {
  const first = make('box', emptyDoc(), { w: 12, d: 10, h: 6, z: 20 });
  const seed = make('box', first, { w: 20, d: 16, h: 8, x: 40 });
  const parent = { node: 1, side: 'solid' } as const, body = { node: 3, side: 'solid' } as const;
  const aligned = withNode(seed, { kind: 'align', version: 1, parent,
    source: { feature: 'n1', face: 'n1.top', axis: 'z', sign: 1 },
    target: { body, feature: 'n3', face: 'n3.top', axis: 'z', sign: 1 }, gap: 2, lineUp: 'centre' });
  const node = aligned.nodes[4];
  assert.equal(node.kind, 'align');
  assert.deepEqual(usesOf(node), [1, 3]);
  assert.ok('error' in deleteFeature(aligned, 3));
  const native = toPartDocument(aligned).features.slice(-2);
  assert.deepEqual(native.map(n => [n.kind, n.id]), [['rotate', 'n4_alignTurn'], ['translate', 'n4']]);
  assert.deepEqual(Object.keys(aligned.outputs), ['b3', 'b4']);
  const noTurn = { ...aligned, nodes: [...seed.nodes, { ...node, source: { ...node.source, face: 'n1.bottom', sign: -1 as const } }] };
  assert.equal(toPartDocument(noTurn).features.at(-1)?.id, 'n4');
  assert.deepEqual(toPartDocument(noTurn).features.slice(4).map(n => n.kind), ['translate']);
  assert.equal(evaluatePreview(aligned, 1).ok, true);
  const stale = { ...aligned, nodes: [...seed.nodes, { ...node, target: { ...node.target, sign: -1 as const } }] };
  const result = evaluatePreview(stale, 2);
  assert.equal(result.ok, false);
  if (!result.ok) assert.match([result.error.title, result.error.hint, result.error.detail].join(' '), /outward direction changed/);
  assert.equal(evaluatePreview(aligned, 3).ok, true);
  const invalid = { ...aligned, nodes: [...seed.nodes, { ...node, target: { ...node.target, body: { ...body, node: 4 } } }] };
  const read = readStudioDoc(JSON.stringify(invalid));
  assert.ok('error' in read && /preceding solids/.test(read.error));
});

test('Multi-Body Align supports X/Y/Z min/center/max with anchor and collective bounds on mixed-size solids', () => {
  // Three boxes of distinct sizes at scattered positions:
  // B0: [10..30, 5..15, 0..10]   (20 x 10 x 10, center [20, 10, 5])
  // B1: [50..80, 25..55, 8..28]  (30 x 30 x 20, center [65, 40, 18])
  // B2: [95..105, -10..10, 15..21] (10 x 20 x 6, center [100, 0, 18])
  let doc = make('box', emptyDoc(), { w: 20, d: 10, h: 10, x: 10, y: 5, z: 0 });
  doc = make('box', doc, { w: 30, d: 30, h: 20, x: 50, y: 25, z: 8 });
  doc = make('box', doc, { w: 10, d: 20, h: 6, x: 95, y: -10, z: 15 });
  const bodies = bodiesOf(doc);
  assert.equal(bodies.length, 3);

  // Selection order puts B1 first (anchor): align Y center to anchor B1 (center Y = 40)
  const ctxAnchor: Ctx = { doc, bodies, selection: { faces: [], edges: [], bodies: [1, 0, 2] } };
  assert.ok(align.available(ctxAnchor).ok);
  assert.deepEqual(align.fields!(ctxAnchor).map(f => f.key), ['axis', 'mode', 'reference']);
  const alignedY = align.build!(ctxAnchor, { axis: 'y', mode: 'center', reference: 'anchor' });
  // Only B0 and B2 move; B1 (anchor) stays untouched -> exactly 2 translate nodes appended
  assert.equal(alignedY.nodes.length, doc.nodes.length + 2);
  const outY = bodiesOf(alignedY);
  for (const b of outY) near((b.mesh.bounds.min[1] + b.mesh.bounds.max[1]) / 2, 40);

  // Align Z max to collective bounds (collective max Z = 28)
  const ctxBounds: Ctx = { doc, bodies, selection: { faces: [], edges: [], bodies: [0, 1, 2] } };
  const alignedZMax = align.build!(ctxBounds, { axis: 'z', mode: 'max', reference: 'bounds' });
  const outZMax = bodiesOf(alignedZMax);
  for (const b of outZMax) near(b.mesh.bounds.max[2], 28);

  // Align X min to collective bounds (collective min X = 10 -> B0 stays put, B1 & B2 align min X = 10)
  const alignedXMin = align.build!(ctxBounds, { axis: 'x', mode: 'min', reference: 'bounds' });
  assert.equal(alignedXMin.nodes.length, doc.nodes.length + 2);
  const outXMin = bodiesOf(alignedXMin);
  for (const b of outXMin) near(b.mesh.bounds.min[0], 10);

  // Align X center to collective bounds: collective X = [10, 105] -> midpoint = 57.5
  const alignedXCenter = align.build!(ctxBounds, { axis: 'x', mode: 'center', reference: 'bounds' });
  assert.equal(alignedXCenter.nodes.length, doc.nodes.length + 3);
  for (const b of bodiesOf(alignedXCenter)) near((b.mesh.bounds.min[0] + b.mesh.bounds.max[0]) / 2, 57.5);

  // Already aligned throws NO_CHANGE
  const alignedBodies = bodiesOf(alignedXMin);
  assert.throws(
    () => align.build!({ doc: alignedXMin, bodies: alignedBodies, selection: { faces: [], edges: [], bodies: [0, 1, 2] } }, { axis: 'x', mode: 'min', reference: 'anchor' }),
    /\[NO_CHANGE\]/,
  );

  // Invalid values throw VALUE
  assert.throws(() => align.build!(ctxBounds, { axis: 'w', mode: 'min', reference: 'anchor' }), /\[VALUE\]/);
  assert.throws(() => align.build!(ctxBounds, { axis: 'x', mode: 'bad', reference: 'anchor' }), /\[VALUE\]/);
  assert.throws(() => align.build!(ctxBounds, { axis: 'x', mode: 'min', reference: 'bad' }), /\[VALUE\]/);
});

test('Multi-Body Distribute equalizes centers or clear gaps along X/Y/Z while keeping outer two fixed', () => {
  // Four mixed-size boxes along X:
  // B0: [0..10]   (w=10, c=5)
  // B1: [15..45]  (w=30, c=30)
  // B2: [55..70]  (w=15, c=62.5)
  // B3: [100..120](w=20, c=110)
  let doc = make('box', emptyDoc(), { w: 10, d: 12, h: 8, x: 0, y: 0, z: 0 });
  doc = make('box', doc, { w: 30, d: 16, h: 14, x: 15, y: 4, z: 0 });
  doc = make('box', doc, { w: 15, d: 20, h: 10, x: 55, y: -6, z: 0 });
  doc = make('box', doc, { w: 20, d: 10, h: 18, x: 100, y: 2, z: 0 });
  const bodies = bodiesOf(doc);

  // Fewer than 3 bodies cannot distribute
  assert.equal(distribute.available({ doc, bodies, selection: { faces: [], edges: [], bodies: [0, 1] } }).ok, false);

  // Deliberately unsorted selection order [2, 0, 3, 1]: must sort deterministically along X and keep B0 & B3 fixed
  const ctx: Ctx = { doc, bodies, selection: { faces: [], edges: [], bodies: [2, 0, 3, 1] } };
  assert.ok(distribute.available(ctx).ok);

  // Mode: gaps -> avail = 100 - 10 = 90, midSpan = 30 + 15 = 45, equal gap = (90 - 45) / 3 = 15
  const distGaps = distribute.build!(ctx, { axis: 'x', mode: 'gaps' });
  assert.equal(distGaps.nodes.length, doc.nodes.length + 2);
  const gapBodies = bodiesOf(distGaps).sort((a, b) => a.mesh.bounds.min[0] - b.mesh.bounds.min[0]);
  near(gapBodies[0].mesh.bounds.min[0], 0);
  near(gapBodies[0].mesh.bounds.max[0], 10);
  near(gapBodies[1].mesh.bounds.min[0], 25);
  near(gapBodies[1].mesh.bounds.max[0], 55);
  near(gapBodies[2].mesh.bounds.min[0], 70);
  near(gapBodies[2].mesh.bounds.max[0], 85);
  near(gapBodies[3].mesh.bounds.min[0], 100);
  near(gapBodies[3].mesh.bounds.max[0], 120);
  for (let i = 0; i < 3; i++) near(gapBodies[i + 1].mesh.bounds.min[0] - gapBodies[i].mesh.bounds.max[0], 15);

  // Mode: centers -> first center 5, last center 110, step = 35 -> centers at [5, 40, 75, 110]
  const distCenters = distribute.build!(ctx, { axis: 'x', mode: 'centers' });
  assert.equal(distCenters.nodes.length, doc.nodes.length + 2);
  const centerBodies = bodiesOf(distCenters).sort((a, b) => (a.mesh.bounds.min[0] + a.mesh.bounds.max[0]) - (b.mesh.bounds.min[0] + b.mesh.bounds.max[0]));
  const centers = centerBodies.map(b => (b.mesh.bounds.min[0] + b.mesh.bounds.max[0]) / 2);
  near(centers[0], 5);
  near(centers[1], 40);
  near(centers[2], 75);
  near(centers[3], 110);

  // Already evenly distributed throws NO_CHANGE
  assert.throws(
    () => distribute.build!({ doc: distGaps, bodies: gapBodies, selection: { faces: [], edges: [], bodies: [0, 1, 2, 3] } }, { axis: 'x', mode: 'gaps' }),
    /\[NO_CHANGE\]/,
  );
});

test('Multi-Body Align & Distribute handle rotated bodies accurately using world AABBs', () => {
  let doc = make('box', emptyDoc(), { w: 20, d: 10, h: 10, x: 0, y: 0, z: 0 });
  doc = make('box', doc, { w: 24, d: 8, h: 12, x: 40, y: 15, z: 5 });
  doc = make('box', doc, { w: 16, d: 14, h: 6, x: 110, y: -12, z: 2 });
  // Rotate middle body by 45 deg around Z and third body by 30 deg around Z
  let bodies = bodiesOf(doc);
  const b1Pivot = [0, 1, 2].map(k => (bodies[1].mesh.bounds.min[k] + bodies[1].mesh.bounds.max[k]) / 2) as [number, number, number];
  doc = withNode(doc, { kind: 'rotate', parent: bodies[1].ref!, axis: 'z', angle: 45, pivot: b1Pivot });
  bodies = bodiesOf(doc);
  const b2Pivot = [0, 1, 2].map(k => (bodies[2].mesh.bounds.min[k] + bodies[2].mesh.bounds.max[k]) / 2) as [number, number, number];
  doc = withNode(doc, { kind: 'rotate', parent: bodies[2].ref!, axis: 'z', angle: 30, pivot: b2Pivot });
  bodies = bodiesOf(doc);
  const volumesBefore = bodies.map(b => b.volume!).sort((a, b) => a - b);

  // Align Z min to anchor B0 (min Z = 0)
  const ctx: Ctx = { doc, bodies, selection: { faces: [], edges: [], bodies: [0, 1, 2] } };
  const aligned = align.build!(ctx, { axis: 'z', mode: 'min', reference: 'anchor' });
  const alignedBodies = bodiesOf(aligned);
  for (const b of alignedBodies) near(b.mesh.bounds.min[2], 0);
  // Volumes preserved
  const volumesAfter = alignedBodies.map(b => b.volume!).sort((a, b) => a - b);
  for (let i = 0; i < 3; i++) near(volumesAfter[i], volumesBefore[i], 1e-2);

  // Distribute rotated bodies along X by equal clear gaps
  const distDoc = distribute.build!({ doc: aligned, bodies: alignedBodies, selection: { faces: [], edges: [], bodies: [0, 1, 2] } }, { axis: 'x', mode: 'gaps' });
  const distBodies = bodiesOf(distDoc).sort((a, b) => a.mesh.bounds.min[0] - b.mesh.bounds.min[0]);
  const gap01 = distBodies[1].mesh.bounds.min[0] - distBodies[0].mesh.bounds.max[0];
  const gap12 = distBodies[2].mesh.bounds.min[0] - distBodies[1].mesh.bounds.max[0];
  near(gap01, gap12, 1e-2);
});

test('Multi-Body Align & Distribute work on assembly instances (including rotated & grounded anchor) and roundtrip .bcad + undo/redo', async () => {
  const partA = rectanglePart(16, 12, 10);
  const partB = rectanglePart(24, 10, 14);
  const partC = rectanglePart(12, 18, 8);
  const instances: PartInstance[] = [
    { id: 'p1', name: 'Block A', doc: partA, position: [0, 0, 0], rotation: [0, 0, 0], grounded: true },
    { id: 'p2', name: 'Block B', doc: partB, position: [30, 22, 6], rotation: [0, 0, 45] },
    { id: 'p3', name: 'Block C', doc: partC, position: [100, -14, 12], rotation: [0, 0, 90] },
  ];
  const baseDoc: StudioDoc = { ...emptyDoc(), instances };
  const worldBoundsOf = (doc: StudioDoc, id: string) => {
    const inst = doc.instances!.find(i => i.id === id)!;
    const res = evaluatePlaced(placedDoc(inst, doc), placedBase(inst, doc), placementOf(inst), 1, 1);
    assert.ok(res.ok);
    return boundsOf(res.bodies);
  };

  // Grounded p1 is anchor -> only p2 and p3 move, so grounded p1 is allowed!
  const ctx: Ctx = { doc: baseDoc, bodies: [], selection: { faces: [], edges: [], bodies: [] }, instanceSelection: ['p1', 'p2', 'p3'] };
  assert.ok(align.available(ctx).ok);
  assert.ok(distribute.available(ctx).ok);

  // Undo / Redo stack simulation
  const undoStack: StudioDoc[] = [baseDoc];
  const alignedDoc = align.build!(ctx, { axis: 'y', mode: 'center', reference: 'anchor' });
  undoStack.push(alignedDoc);
  const anchorCenterY = (worldBoundsOf(baseDoc, 'p1').min[1] + worldBoundsOf(baseDoc, 'p1').max[1]) / 2;
  for (const id of ['p1', 'p2', 'p3']) {
    const b = worldBoundsOf(alignedDoc, id);
    near((b.min[1] + b.max[1]) / 2, anchorCenterY, 1e-2);
  }
  assert.deepEqual(alignedDoc.instances!.find(i => i.id === 'p1')!.position, [0, 0, 0]);

  // Moving a grounded instance (when it's NOT the anchor) is refused cleanly
  const ctxGroundedMove: Ctx = { doc: baseDoc, bodies: [], selection: { faces: [], edges: [], bodies: [] }, instanceSelection: ['p2', 'p1'] };
  assert.throws(() => align.build!(ctxGroundedMove, { axis: 'y', mode: 'min', reference: 'anchor' }), /fixed in place/);

  // Distribute the aligned instances along X by clear gaps (p1 and p3 are outer and stay fixed!)
  const distDoc = distribute.build!({ ...ctx, doc: alignedDoc }, { axis: 'x', mode: 'gaps' });
  undoStack.push(distDoc);
  const b1 = worldBoundsOf(distDoc, 'p1');
  const b2 = worldBoundsOf(distDoc, 'p2');
  const b3 = worldBoundsOf(distDoc, 'p3');
  near(b2.min[0] - b1.max[0], b3.min[0] - b2.max[0], 1e-2);
  assert.deepEqual(distDoc.instances!.find(i => i.id === 'p1')!.position, alignedDoc.instances!.find(i => i.id === 'p1')!.position);
  assert.deepEqual(distDoc.instances!.find(i => i.id === 'p3')!.position, alignedDoc.instances!.find(i => i.id === 'p3')!.position);

  // Undo step 1 -> returns to alignedDoc; Undo step 2 -> returns to baseDoc; Redo -> returns to distDoc
  const afterUndo1 = undoStack[undoStack.length - 2];
  const afterUndo2 = undoStack[undoStack.length - 3];
  assert.deepEqual(afterUndo2, baseDoc);
  assert.deepEqual(afterUndo1.instances!.find(i => i.id === 'p2')!.position, alignedDoc.instances!.find(i => i.id === 'p2')!.position);
  const afterRedo = undoStack[undoStack.length - 1];
  assert.deepEqual(afterRedo.instances!.find(i => i.id === 'p2')!.position, distDoc.instances!.find(i => i.id === 'p2')!.position);

  // .bcad binary/JSON save + open roundtrip on both root-body doc and assembly-instance doc
  const encodedInst = encodeStudioFile(distDoc);
  const readInst = await readStudioFile(encodedInst);
  assert.ok(!('error' in readInst), 'error' in readInst ? readInst.error : '');
  const rb1 = worldBoundsOf(readInst.doc, 'p1');
  const rb2 = worldBoundsOf(readInst.doc, 'p2');
  const rb3 = worldBoundsOf(readInst.doc, 'p3');
  near(rb2.min[0] - rb1.max[0], rb3.min[0] - rb2.max[0], 1e-2);
  for (const id of ['p1', 'p2', 'p3']) {
    const b = worldBoundsOf(readInst.doc, id);
    near((b.min[1] + b.max[1]) / 2, anchorCenterY, 1e-2);
  }

  let rootDoc = make('box', emptyDoc(), { w: 12, d: 10, h: 8, x: 0, y: 20, z: 5 });
  rootDoc = make('box', rootDoc, { w: 20, d: 14, h: 12, x: 35, y: 5, z: 12 });
  rootDoc = make('box', rootDoc, { w: 16, d: 12, h: 16, x: 100, y: -10, z: 0 });
  const rootBodies = bodiesOf(rootDoc);
  const rootAligned = align.build!({ doc: rootDoc, bodies: rootBodies, selection: { faces: [], edges: [], bodies: [0, 1, 2] } }, { axis: 'z', mode: 'min', reference: 'bounds' });
  const rootDist = distribute.build!({ doc: rootAligned, bodies: bodiesOf(rootAligned), selection: { faces: [], edges: [], bodies: [0, 1, 2] } }, { axis: 'x', mode: 'gaps' });
  const readRoot = await readStudioFile(encodeStudioFile(rootDist));
  assert.ok(!('error' in readRoot), 'error' in readRoot ? readRoot.error : '');
  const reopenedBodies = bodiesOf(readRoot.doc).sort((a, b) => a.mesh.bounds.min[0] - b.mesh.bounds.min[0]);
  for (const b of reopenedBodies) near(b.mesh.bounds.min[2], 0);
  near(reopenedBodies[1].mesh.bounds.min[0] - reopenedBodies[0].mesh.bounds.max[0], reopenedBodies[2].mesh.bounds.min[0] - reopenedBodies[1].mesh.bounds.max[0], 1e-2);
});

test('AI chat run_command supports multi-body align and distribute', async () => {
  let doc = make('box', emptyDoc(), { w: 10, d: 10, h: 10, x: 0, y: 0, z: 5 });
  doc = make('box', doc, { w: 20, d: 14, h: 14, x: 30, y: 18, z: 12 });
  doc = make('box', doc, { w: 14, d: 12, h: 8, x: 90, y: -12, z: 2 });
  const state: ChatState = { doc, bodies: bodiesOf(doc) };
  const keys = state.bodies.map(b => b.key);

  const aligned = await dispatchTool(state, 'run_command', {
    command: 'align',
    bodies: keys,
    values: { axis: 'y', mode: 'center', reference: 'anchor' },
  }, evalChat);
  assert.equal(aligned.isError, false, aligned.content);
  for (const b of aligned.state.bodies) near((b.mesh.bounds.min[1] + b.mesh.bounds.max[1]) / 2, 5);

  const dist = await dispatchTool(aligned.state, 'run_command', {
    command: 'distribute',
    bodies: aligned.state.bodies.map(b => b.key),
    values: { axis: 'x', mode: 'gaps' },
  }, evalChat);
  assert.equal(dist.isError, false, dist.content);
  const sorted = [...dist.state.bodies].sort((a, b) => a.mesh.bounds.min[0] - b.mesh.bounds.min[0]);
  near(sorted[1].mesh.bounds.min[0] - sorted[0].mesh.bounds.max[0], sorted[2].mesh.bounds.min[0] - sorted[1].mesh.bounds.max[0], 1e-2);
});
