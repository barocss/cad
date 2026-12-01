import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateDoc, evaluatePlaced, evaluatePreview, type BodyResult } from '../src/engine/evaluate';
import { emptyDoc, placedBase, placedDoc, rectanglePart, usesOf, withNode, type PartInstance, type StudioDoc } from '../src/engine/doc';
import { defaultRender } from '../src/engine/render';
import { placementOf } from '../src/engine/placement';
import { commands, type Ctx, type Values } from '../src/app/commands';
import { readStudioDoc } from '../src/engine/migrate';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';
import { deleteFeature } from '../src/chat/features';
import { dispatchTool, type ChatState, type Evaluate } from '../src/chat/tools';
import { toPartDocument } from '../src/engine/part';
import { boundsOf } from '../src/engine/bounds';
import { applyTurn, awaitingSnapTarget, composeAlignRotation, edgeAnchorPoint, snapTargetEndpoints, turnAbout, turnOnto } from '../src/app/alignCommand';
import { measureBetween } from '../src/app/measure';
import { applyMat3, axisAngle, DEG, IDENTITY_MAT3, matMul, rotationMatrixToSteps } from '../src/util/rotation';
import { cross, dot, len, sub, unit } from '../src/engine/vec3';
import { isRefusal } from '../src/engine/refusal';

const blank: Ctx = { doc: emptyDoc(), bodies: [], selection: { faces: [], edges: [], bodies: [] } };
const make = (id: string, doc: StudioDoc, v: Values) => { const c = commands.find(x => x.id === id)!; return c.build!({ ...blank, doc }, { ...c.defaults!({ ...blank, doc }), ...v }); };
const bodiesOf = (doc: StudioDoc): BodyResult[] => { const r = evaluateDoc(doc, 1); assert.ok(r.ok, r.ok ? '' : r.error.title + ' ' + r.error.hint); return r.bodies; };
const faceAt = (b: BodyResult, n: [number, number, number]) => b.mesh.faces.findIndex(f => f.kind === 'plane' && f.normal.every((x, k) => Math.abs(x - n[k]) < 1e-6));
const align = commands.find(c => c.id === 'align')!;
const distribute = commands.find(c => c.id === 'distribute')!;
const snapMove = commands.find(c => c.id === 'snap-move')!;
const round = (v: readonly number[]) => v.map(x => Math.round(x * 1000) / 1000);
const near = (actual: number, expected: number, eps = 1e-3) => assert.ok(Math.abs(actual - expected) <= eps, `${actual} vs ${expected}`);
const evalChat: Evaluate = async doc => evaluateDoc(doc, 1);

test('turns that bring one normal onto another (cardinal exact + arbitrary 3D minimal rotation)', () => {
  assert.equal(turnOnto([0, 0, 1], [0, 0, 1]), 'none');
  assert.deepEqual(turnOnto([1, 0, 0], [0, 0, -1]), { axis: 1, deg: 90 });
  assert.deepEqual(round(turnAbout([1, 0, 0], 1, 90)), [0, 0, -1]);
  assert.deepEqual(turnOnto([0, 0, 1], [0, 0, -1]), { axis: 0, deg: 180 });
  // Arbitrary 3D normals now compute minimal quaternion/axis-angle rotation instead of returning null.
  const oblique = turnOnto([0.6, 0.8, 0], [0, 0, 1]);
  assert.ok(oblique && oblique !== 'none' && 'quat' in oblique && Array.isArray(oblique.axis));
  assert.deepEqual(round(applyTurn([0.6, 0.8, 0], oblique)), [0, 0, 1]);
  near(Math.hypot(...oblique.quat), 1, 1e-9);
  near(oblique.deg, 90, 1e-6);
  // Antipodal arbitrary normal (180 deg)
  const anti = turnOnto([0.6, 0.8, 0], [-0.6, -0.8, 0]);
  assert.ok(anti && anti !== 'none' && 'quat' in anti && Array.isArray(anti.axis));
  assert.deepEqual(round(applyTurn([0.6, 0.8, 0], anti)), [-0.6, -0.8, 0]);
  near(anti.deg, 180, 1e-6);
  // Zero vector still returns null
  assert.equal(turnOnto([0, 0, 0], [0, 0, 1]), null);
  // Composed align + spin rotation
  const composed = composeAlignRotation([0, 0, -1], [-Math.SQRT1_2, 0, -Math.SQRT1_2], [Math.SQRT1_2, 0, Math.SQRT1_2], 90);
  assert.ok(composed && composed.steps.length >= 1 && composed.steps.length <= 3);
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
  // Negative gap is now allowed (signed embed), while out-of-range gaps still throw VALUE.
  const embedded = bodiesOf(align.build!(body, { ...align.defaults!(body), gap: -2 })).find(b => b.mesh.bounds.min[0] > 50)!;
  near(embedded.mesh.bounds.min[2], -2);
  for (const gap of [-10000.1, 10000.1, Infinity]) {
    assert.throws(() => align.build!(body, { ...align.defaults!(body), gap }),
      /\[VALUE\] Align: enter a Gap from −10000 to 10000 mm/);
  }
  for (const spinDeg of [-361, 361, NaN]) {
    assert.throws(() => align.build!(ctx, { ...picked, spinDeg }),
      /\[VALUE\] Align: enter a Spin angle from −360° to 360°/);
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

test('Arbitrary-Normal Face Align mates onto 30° drafted wall and 45° oblique split wall (flush & coplanar, spinDeg, signed gap)', () => {
  // 1) 30° drafted extrusion wall: sketch 40x30 extruded 24 mm with 30° draft
  let draftDoc: StudioDoc = withNode(
    withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] }),
    { kind: 'extrude', sketch: 0, height: 24, draft: 30 },
  );
  // Add an asymmetric rectangular lug to align onto the 30° drafted wall
  draftDoc = make('box', draftDoc, { w: 14, d: 8, h: 6, x: 70, y: 10, z: 0 });
  const draftBodies = bodiesOf(draftDoc);
  const draftedIdx = 0, lugIdx = 1;
  const slopedWallIdx = draftBodies[draftedIdx].mesh.faces.findIndex(f => {
    const n = f.exact?.kind === 'plane' ? f.exact.n : f.kind === 'plane' ? f.normal : null;
    return n !== null && n[0] > 0.7 && n[2] > 0.3;
  });
  assert.ok(slopedWallIdx >= 0, '30 deg drafted wall should be found');
  const wallFace = draftBodies[draftedIdx].mesh.faces[slopedWallIdx];
  const wallNormal = wallFace.exact?.kind === 'plane' ? wallFace.exact.n : wallFace.normal;
  near(wallNormal[2], 0.5, 1e-2); // sin(30°) = 0.5
  const lugBottom = faceAt(draftBodies[lugIdx], [0, 0, -1]);
  const lugVolBefore = draftBodies[lugIdx].volume!;

  const draftCtx: Ctx = { doc: draftDoc, bodies: draftBodies, selection: { faces: [{ body: lugIdx, face: lugBottom }], edges: [], bodies: [] } };
  const picked30 = align.onPick!(draftCtx, align.defaults!(draftCtx), { face: { body: draftedIdx, face: slopedWallIdx }, edge: null }) as Values;
  assert.ok(!('error' in picked30), String((picked30 as { error?: string }).error));

  // Flush align onto 30° wall
  const flush30Bodies = bodiesOf(align.build!(draftCtx, { ...picked30, orientation: 'flush', gap: 0 }));
  const lug30 = flush30Bodies[lugIdx];
  near(lug30.volume!, lugVolBefore, 1e-2);
  // Find lug's mated face: normal should equal -wallNormal and sit on wall plane
  const mated30 = lug30.mesh.faces.find(f => (f.kind === 'plane' || f.exact?.kind === 'plane')
    && dot(f.exact?.kind === 'plane' ? f.exact.n : f.normal, wallNormal) < -0.9999);
  assert.ok(mated30, 'aligned lug should have a face opposing the 30 deg wall normal');
  const wallD = dot(wallFace.exact?.kind === 'plane' ? wallFace.exact.o : wallFace.centroid, wallNormal);
  const lugD = dot(mated30.exact?.kind === 'plane' ? mated30.exact.o : mated30.centroid, wallNormal);
  near(lugD - wallD, 0, 1e-3);

  // Coplanar align onto 30° wall (normals point same way!)
  const coplanar30Bodies = bodiesOf(align.build!(draftCtx, { ...picked30, orientation: 'coplanar', gap: 0 }));
  const lug30Cop = coplanar30Bodies[lugIdx];
  const copFace = lug30Cop.mesh.faces.find(f => (f.kind === 'plane' || f.exact?.kind === 'plane')
    && dot(f.exact?.kind === 'plane' ? f.exact.n : f.normal, wallNormal) > 0.9999
    && Math.abs(dot(f.exact?.kind === 'plane' ? f.exact.o : f.centroid, wallNormal) - wallD) < 1e-3);
  assert.ok(copFace, 'coplanar aligned lug should have its mated face coplanar with the 30 deg wall');

  // 2) 45° oblique split wall: box [0..40, 0..30, 0..40] split by plane x + z = 40 (normal [1, 0, 1]/sqrt(2))
  let splitDoc = make('box', emptyDoc(), { w: 40, d: 30, h: 40, x: 0, y: 0, z: 0 });
  splitDoc = withNode(splitDoc, { kind: 'split', parent: { node: 1, side: 'solid' }, axis: 'x', at: 40 / Math.SQRT2, normal: [1, 0, 1], outputSide: 'negative' });
  splitDoc = make('box', splitDoc, { w: 20, d: 8, h: 6, x: 70, y: 10, z: 0 });
  const splitBodies = bodiesOf(splitDoc);
  const rampIdx = 0, blockIdx = 1;
  const rampFaceIdx = splitBodies[rampIdx].mesh.faces.findIndex(f => {
    const n = f.exact?.kind === 'plane' ? f.exact.n : f.kind === 'plane' ? f.normal : null;
    return n !== null && Math.abs(n[0] - Math.SQRT1_2) < 1e-3 && Math.abs(n[2] - Math.SQRT1_2) < 1e-3;
  });
  assert.ok(rampFaceIdx >= 0, '45 deg split ramp face should be found');
  const rampFace = splitBodies[rampIdx].mesh.faces[rampFaceIdx];
  const rampN = rampFace.exact?.kind === 'plane' ? rampFace.exact.n : rampFace.normal;
  const rampD = dot(rampFace.exact?.kind === 'plane' ? rampFace.exact.o : rampFace.centroid, rampN);
  const blockBottom = faceAt(splitBodies[blockIdx], [0, 0, -1]);

  // Pre-selected 2-face align workflow!
  const twoFaceCtx: Ctx = {
    doc: splitDoc,
    bodies: splitBodies,
    selection: { faces: [{ body: blockIdx, face: blockBottom }, { body: rampIdx, face: rampFaceIdx }], edges: [], bodies: [] },
  };
  assert.ok(align.available(twoFaceCtx).ok);
  const defaults45 = align.defaults!(twoFaceCtx);
  assert.equal(defaults45.target, 'face');
  assert.equal(defaults45.orientation, 'flush');

  // Positive clearance gap = +4 mm, spinDeg = 0°
  const clearBodies = bodiesOf(align.build!(twoFaceCtx, { ...defaults45, gap: 4, spinDeg: 0 }));
  const clearBlock = clearBodies[blockIdx];
  const clearMated = clearBlock.mesh.faces.find(f => dot(f.exact?.kind === 'plane' ? f.exact.n : f.normal, rampN) < -0.9999)!;
  assert.ok(clearMated);
  near(dot(clearMated.exact?.kind === 'plane' ? clearMated.exact.o : clearMated.centroid, rampN) - rampD, 4, 1e-3);

  // Negative embed gap = -2.5 mm, spinDeg = 90° around the 45° ramp normal!
  // Before spin, the 20x8x6 block has its 20mm long side along the slope and 8mm side along Y.
  // After spinDeg = 90° around rampN, the 20mm long side turns to lie along Y (Y span = 20 mm instead of 8 mm)!
  const spin0Y = clearBlock.mesh.bounds.max[1] - clearBlock.mesh.bounds.min[1];
  near(spin0Y, 8, 1e-2);

  const spunBodies = bodiesOf(align.build!(twoFaceCtx, { ...defaults45, gap: -2.5, spinDeg: 90 }));
  const spunBlock = spunBodies[blockIdx];
  const spunMated = spunBlock.mesh.faces.find(f => dot(f.exact?.kind === 'plane' ? f.exact.n : f.normal, rampN) < -0.9999)!;
  assert.ok(spunMated);
  near(dot(spunMated.exact?.kind === 'plane' ? spunMated.exact.o : spunMated.centroid, rampN) - rampD, -2.5, 1e-3);
  const spin90Y = spunBlock.mesh.bounds.max[1] - spunBlock.mesh.bounds.min[1];
  near(spin90Y, 20, 1e-2);
});

test('Arbitrary-Normal Align supports cylindrical and conical concentric (coaxial) alignment', () => {
  // 1) Cylinder-to-Cylinder concentric align onto a 35° tilted cylinder
  let doc = make('cylinder', emptyDoc(), { r: 10, h: 30, x: 0, y: 0, z: 0 });
  doc = withNode(doc, { kind: 'rotate', parent: { node: 1, side: 'solid' }, axis: 'y', angle: 35, pivot: [0, 0, 15] });
  doc = make('cylinder', doc, { r: 5, h: 16, x: 50, y: 20, z: 5 });
  const bodies = bodiesOf(doc);
  const hostIdx = 0, pinIdx = 1;
  const hostCylFace = bodies[hostIdx].mesh.faces.findIndex(f => f.exact?.kind === 'cylinder');
  const pinCylFace = bodies[pinIdx].mesh.faces.findIndex(f => f.exact?.kind === 'cylinder');
  assert.ok(hostCylFace >= 0 && pinCylFace >= 0);

  const cylCtx: Ctx = { doc, bodies, selection: { faces: [{ body: pinIdx, face: pinCylFace }], edges: [], bodies: [] } };
  assert.ok(align.available(cylCtx).ok);
  const pickedCyl = align.onPick!(cylCtx, align.defaults!(cylCtx), { face: { body: hostIdx, face: hostCylFace }, edge: null }) as Values;
  assert.equal(pickedCyl.orientation, 'coplanar');
  const alignedCylDoc = align.build!(cylCtx, { ...pickedCyl, spinDeg: 45, gap: 3 });
  const alignedCylBodies = bodiesOf(alignedCylDoc);
  const hostCylAfter = alignedCylBodies[hostIdx].mesh.faces.findIndex(f => f.exact?.kind === 'cylinder');
  const pinCylAfter = alignedCylBodies[pinIdx].mesh.faces.findIndex(f => f.exact?.kind === 'cylinder');
  const mCyl = measureBetween(alignedCylBodies[hostIdx].mesh, { body: hostIdx, face: hostCylAfter }, alignedCylBodies[pinIdx].mesh, { body: pinIdx, face: pinCylAfter });
  assert.ok(mCyl.axes?.coaxial, `cylinders should be coaxial: ${JSON.stringify(mCyl.axes)}`);

  // 2) Cone-to-Cone coaxial align onto a 40° tilted cone frustum
  let coneDoc = make('cone', emptyDoc(), { r: 12, rt: 6, h: 24, x: 0, y: 0, z: 0 });
  const coneSolidRef = bodiesOf(coneDoc)[0].ref!;
  coneDoc = withNode(coneDoc, { kind: 'rotate', parent: coneSolidRef, axis: 'x', angle: 40, pivot: [0, 0, 12] });
  coneDoc = make('cone', coneDoc, { r: 8, rt: 4, h: 16, x: 45, y: -15, z: 0 });
  const coneBodies = bodiesOf(coneDoc);
  const hostConeFace = coneBodies[0].mesh.faces.findIndex(f => !!f.revolutionAxis);
  const pinConeFace = coneBodies[1].mesh.faces.findIndex(f => !!f.revolutionAxis);
  assert.ok(hostConeFace >= 0 && pinConeFace >= 0, 'both cones should expose revolutionAxis');

  const coneCtx: Ctx = {
    doc: coneDoc,
    bodies: coneBodies,
    selection: { faces: [{ body: 1, face: pinConeFace }, { body: 0, face: hostConeFace }], edges: [], bodies: [] },
  };
  assert.ok(align.available(coneCtx).ok);
  const alignedConeBodies = bodiesOf(align.build!(coneCtx, align.defaults!(coneCtx)));
  const hostAxis = alignedConeBodies[0].mesh.faces.find(f => !!f.revolutionAxis)!.revolutionAxis!;
  const pinAxis = alignedConeBodies[1].mesh.faces.find(f => !!f.revolutionAxis)!.revolutionAxis!;
  // Axes must be parallel and collinear (perpendicular distance ~ 0)
  near(Math.abs(dot(hostAxis.a, pinAxis.a)), 1, 1e-4);
  const diff = sub(pinAxis.c, hostAxis.c);
  const perpDist = len(sub(diff, hostAxis.a.map(v => v * dot(diff, hostAxis.a)) as [number, number, number]));
  near(perpDist, 0, 1e-3);
});

test('Point-to-Point & Edge-to-Edge Snap Move snaps vertices and edge midpoints with optional axis lock', async () => {
  let doc = make('box', emptyDoc(), { w: 20, d: 10, h: 10, x: 0, y: 0, z: 0 });
  doc = make('box', doc, { w: 12, d: 8, h: 6, x: 45, y: 22, z: 14 });
  const bodies = bodiesOf(doc);

  // 1) Point-to-Point vertex snap (pre-selected pair: B1 min corner [45,22,14] -> B0 max corner [20,10,10])
  const vSrc = { body: 1, at: [45, 22, 14] as [number, number, number] };
  const vDst = { body: 0, at: [20, 10, 10] as [number, number, number] };
  const vCtx: Ctx = { doc, bodies, selection: { faces: [], edges: [], bodies: [], vertices: [vSrc, vDst] } };
  assert.ok(snapMove.available(vCtx).ok);
  const vSnapped = bodiesOf(snapMove.build!(vCtx, snapMove.defaults!(vCtx)));
  assert.deepEqual(round(vSnapped[1].mesh.bounds.min), [20, 10, 10]);

  // 2) Point-to-Point with X-only axis lock (only X moves from 45 -> 20; Y stays 22, Z stays 14)
  const vLockedX = bodiesOf(snapMove.build!(vCtx, { ...snapMove.defaults!(vCtx), axisLock: 'x' }));
  assert.deepEqual(round(vLockedX[1].mesh.bounds.min), [20, 22, 14]);

  // 3) Point-to-Point via interactive onPick (1 vertex selected -> click target vertex)
  const vOneCtx: Ctx = { doc, bodies, selection: { faces: [], edges: [], bodies: [], vertices: [vSrc] } };
  const pickedVertex = snapMove.onPick!(vOneCtx, snapMove.defaults!(vOneCtx), { face: null, edge: null, vertex: vDst }) as Values;
  assert.ok(!('error' in pickedVertex));
  const vPickedOut = bodiesOf(snapMove.build!(vOneCtx, { ...pickedVertex, axisLock: 'xy' }));
  assert.deepEqual(round(vPickedOut[1].mesh.bounds.min), [20, 10, 14]);

  // 4) Edge-to-Edge midpoint snap (B1 edge 0 midpoint -> B0 edge 0 midpoint)
  const eSrc = { body: 1, edge: 0 }, eDst = { body: 0, edge: 0 };
  const srcMidBefore = edgeAnchorPoint(bodies[1].mesh, 0, 'midpoint')!;
  const dstMid = edgeAnchorPoint(bodies[0].mesh, 0, 'midpoint')!;
  const eCtx: Ctx = { doc, bodies, selection: { faces: [], edges: [eSrc, eDst], bodies: [] } };
  assert.ok(snapMove.available(eCtx).ok);
  const eSnappedDoc = snapMove.build!(eCtx, snapMove.defaults!(eCtx));
  const eSnappedBodies = bodiesOf(eSnappedDoc);
  const expectedOffset = [dstMid[0] - srcMidBefore[0], dstMid[1] - srcMidBefore[1], dstMid[2] - srcMidBefore[2]];
  assert.deepEqual(round(eSnappedBodies[1].mesh.bounds.min), round([45 + expectedOffset[0], 22 + expectedOffset[1], 14 + expectedOffset[2]]));

  // 5) AI chat run_command supports snap-move with two named edges
  const srcEdgeName = bodies[1].mesh.edges[0].names[0];
  const dstEdgeName = bodies[0].mesh.edges[0].names[0];
  const chatRes = await dispatchTool({ doc, bodies }, 'run_command', {
    command: 'snap-move',
    edges: [srcEdgeName, dstEdgeName],
    values: { sourceAnchor: 'midpoint', targetAnchor: 'midpoint', axisLock: 'z' },
  }, evalChat);
  assert.equal(chatRes.isError, false, chatRes.content);
  near(chatRes.state.bodies[1].mesh.bounds.min[0], 45, 1e-3);
  near(chatRes.state.bodies[1].mesh.bounds.min[1], 22, 1e-3);
  near(chatRes.state.bodies[1].mesh.bounds.min[2], 14 + expectedOffset[2], 1e-3);
});

test('Oblique Face Align (spin + negative gap), linked AlignNode (spin + coplanar + negative gap), and Snap Move roundtrip .bcad', async () => {
  // Part A: 45° split ramp + block aligned with spinDeg=90, gap=-2 + block snapped via snap-move
  let doc = make('box', emptyDoc(), { w: 40, d: 30, h: 40, x: 0, y: 0, z: 0 });
  doc = withNode(doc, { kind: 'split', parent: { node: 1, side: 'solid' }, axis: 'x', at: 40 / Math.SQRT2, normal: [1, 0, 1], outputSide: 'negative' });
  doc = make('box', doc, { w: 20, d: 8, h: 6, x: 70, y: 10, z: 0 });
  let bodies = bodiesOf(doc);
  const rampFaceIdx = bodies[0].mesh.faces.findIndex(f => {
    const n = f.exact?.kind === 'plane' ? f.exact.n : f.normal;
    return Math.abs(n[0] - Math.SQRT1_2) < 1e-3 && Math.abs(n[2] - Math.SQRT1_2) < 1e-3;
  });
  const blockBottom = faceAt(bodies[1], [0, 0, -1]);
  const alignCtx: Ctx = { doc, bodies, selection: { faces: [{ body: 1, face: blockBottom }, { body: 0, face: rampFaceIdx }], edges: [], bodies: [] } };
  doc = align.build!(alignCtx, { ...align.defaults!(alignCtx), spinDeg: 90, gap: -2 });

  // Also add a third box and Snap-Move it onto the ramp's bottom-back corner
  doc = make('box', doc, { w: 10, d: 10, h: 10, x: 90, y: 50, z: 25 });
  bodies = bodiesOf(doc);
  const snapCtx: Ctx = {
    doc,
    bodies,
    selection: {
      faces: [],
      edges: [],
      bodies: [],
      vertices: [{ body: 2, at: [90, 50, 25] }, { body: 0, at: [0, 30, 0] }],
    },
  };
  doc = snapMove.build!(snapCtx, snapMove.defaults!(snapCtx));

  const beforeBodies = bodiesOf(doc);
  const reopened = await readStudioFile(encodeStudioFile(doc));
  assert.ok(!('error' in reopened), 'error' in reopened ? reopened.error : '');
  const afterBodies = bodiesOf(reopened.doc);
  assert.equal(afterBodies.length, beforeBodies.length);
  for (let i = 0; i < beforeBodies.length; i++) {
    assert.deepEqual(round(afterBodies[i].mesh.bounds.min), round(beforeBodies[i].mesh.bounds.min));
    assert.deepEqual(round(afterBodies[i].mesh.bounds.max), round(beforeBodies[i].mesh.bounds.max));
    near(afterBodies[i].volume!, beforeBodies[i].volume!, 1e-2);
  }

  // Part B: Linked cardinal AlignNode with orientation='coplanar', spinDeg=90, negative gap=-1.5 roundtrips .bcad
  let linkedDoc = make('box', emptyDoc(), { w: 20, d: 10, h: 8, x: 0, y: 0, z: 0 });
  linkedDoc = make('box', linkedDoc, { w: 16, d: 6, h: 6, x: 50, y: 20, z: 12 });
  const lb = bodiesOf(linkedDoc);
  const lCtx: Ctx = {
    doc: linkedDoc,
    bodies: lb,
    selection: { faces: [{ body: 1, face: faceAt(lb[1], [0, 0, 1]) }, { body: 0, face: faceAt(lb[0], [0, 0, 1]) }], edges: [], bodies: [] },
  };
  const linkedAligned = align.build!(lCtx, { ...align.defaults!(lCtx), orientation: 'coplanar', spinDeg: 90, gap: -1.5 });
  assert.equal(linkedAligned.nodes.at(-1)?.kind, 'align');
  const linkedReopened = await readStudioFile(encodeStudioFile(linkedAligned));
  assert.ok(!('error' in linkedReopened), 'error' in linkedReopened ? linkedReopened.error : '');
  const linkedBefore = bodiesOf(linkedAligned);
  const linkedAfter = bodiesOf(linkedReopened.doc);
  // Top face of box 1 is coplanar with top of box 0 (Z=8) shifted by gap -1.5 -> max Z = 6.5; spun 90° -> X span 6, Y span 16!
  near(linkedAfter[1].mesh.bounds.max[2], 6.5, 1e-3);
  near(linkedAfter[1].mesh.bounds.max[0] - linkedAfter[1].mesh.bounds.min[0], 6, 1e-3);
  near(linkedAfter[1].mesh.bounds.max[1] - linkedAfter[1].mesh.bounds.min[1], 16, 1e-3);
  assert.deepEqual(round(linkedAfter[1].mesh.bounds.min), round(linkedBefore[1].mesh.bounds.min));
});

test('Center Between Two Faces places body on exact midpoint plane (<= 1e-6 mm) for single housing, separate oblique walls, and PartInstance', async () => {
  const centerCmd = commands.find(c => c.id === 'center-between-faces')!;
  assert.ok(centerCmd);

  // 1) Single U-channel / notched housing (box [0..80] x [0..40] x [0..30] with open-front/back/top trough [15..65])
  let doc = make('box', emptyDoc(), { w: 80, d: 40, h: 30, x: 0, y: 0, z: 0 });
  doc = make('box', doc, { w: 50, d: 44, h: 24, x: 15, y: -2, z: 10 });
  doc = withNode(doc, { kind: 'difference', parent: { node: 1, side: 'solid' }, tool: { node: 3, side: 'solid' } });
  // Part to center inside pocket: width 14 (off-center at X=[2, 16], Y=[5, 25], Z=[12, 22])
  doc = make('box', doc, { w: 14, d: 20, h: 10, x: 2, y: 5, z: 12 });
  let bodies = bodiesOf(doc);
  assert.equal(bodies.length, 2);
  // Inner opposing walls of the pocket are at x=15 (normal +X) and x=65 (normal -X)
  const leftInnerFace = bodies[0].mesh.faces.findIndex(f =>
    f.kind === 'plane' && Math.abs(f.normal[0] - 1) < 1e-6 && Math.abs(f.centroid[0] - 15) < 1e-4);
  const rightInnerFace = bodies[0].mesh.faces.findIndex(f =>
    f.kind === 'plane' && Math.abs(f.normal[0] + 1) < 1e-6 && Math.abs(f.centroid[0] - 65) < 1e-4);
  assert.ok(leftInnerFace >= 0 && rightInnerFace >= 0);

  // Interactive pick flow: select body 1, pick Face 1 then Face 2
  const baseCtx: Ctx = { doc, bodies, selection: { faces: [], edges: [], bodies: [1] } };
  assert.ok(centerCmd.available(baseCtx).ok);
  const v0 = centerCmd.defaults!(baseCtx);
  const v1 = centerCmd.onPick!(baseCtx, v0, { face: { body: 0, face: leftInnerFace }, edge: null }) as Values;
  assert.ok(!('error' in v1));
  // Non-opposing perpendicular face must be rejected cleanly
  const topFace = faceAt(bodies[0], [0, 0, 1]);
  const badPick = centerCmd.onPick!(baseCtx, v1, { face: { body: 0, face: topFace }, edge: null }) as { error?: string };
  assert.ok(badPick?.error);
  const v2 = centerCmd.onPick!(baseCtx, v1, { face: { body: 0, face: rightInnerFace }, edge: null }) as Values;
  assert.ok(!('error' in v2));
  const centeredDoc = centerCmd.build!(baseCtx, v2);
  const centeredBodies = bodiesOf(centeredDoc);
  // Exact midpoint of [15, 65] is 40.0 -> width-14 box must span [33, 47], midpoint = 40 <= 1e-6 mm error!
  const midX = (centeredBodies[1].mesh.bounds.min[0] + centeredBodies[1].mesh.bounds.max[0]) / 2;
  near(midX, 40, 1e-6);
  near(centeredBodies[1].mesh.bounds.min[1], 5, 1e-6); // 'plane' mode keeps Y & Z unchanged
  near(centeredBodies[1].mesh.bounds.min[2], 12, 1e-6);

  // 2) Oblique rotated walls (37.25 deg about Z) + rotated off-center block + lineUp='plane' vs 'center'
  const angleDeg = 37.25;
  let obDoc = make('box', emptyDoc(), { w: 10, d: 60, h: 30, x: 0, y: -30, z: 0 });
  obDoc = withNode(obDoc, { kind: 'rotate', parent: { node: obDoc.nodes.length - 1, side: 'solid' }, axis: 'z', angle: angleDeg });
  obDoc = make('box', obDoc, { w: 10, d: 60, h: 30, x: 53.7, y: -30, z: 0 });
  obDoc = withNode(obDoc, { kind: 'rotate', parent: { node: obDoc.nodes.length - 1, side: 'solid' }, axis: 'z', angle: angleDeg });
  obDoc = make('box', obDoc, { w: 12.4, d: 18.6, h: 9.5, x: 25, y: 18, z: 4 });
  obDoc = withNode(obDoc, { kind: 'rotate', parent: { node: obDoc.nodes.length - 1, side: 'solid' }, axis: 'z', angle: angleDeg + 15 });
  const obBodies = bodiesOf(obDoc);
  const rad = angleDeg * Math.PI / 180;
  const uExpected: [number, number, number] = [Math.cos(rad), Math.sin(rad), 0];
  // Wall 0 inner right face has normal +uExpected; Wall 1 inner left face has normal -uExpected
  const w0Inner = obBodies[0].mesh.faces.findIndex(f => f.kind === 'plane' && dot(f.normal, uExpected) > 0.999);
  const w1Inner = obBodies[1].mesh.faces.findIndex(f => f.kind === 'plane' && dot(f.normal, uExpected) < -0.999);
  assert.ok(w0Inner >= 0 && w1Inner >= 0);
  const f1 = obBodies[0].mesh.faces[w0Inner], f2 = obBodies[1].mesh.faces[w1Inner];
  const expectedMidU = (dot(f1.centroid, uExpected) + dot(f2.centroid, uExpected)) / 2;
  const obCtx: Ctx = { doc: obDoc, bodies: obBodies, selection: { faces: [{ body: 0, face: w0Inner }, { body: 1, face: w1Inner }], edges: [], bodies: [2] } };
  const obOutPlane = bodiesOf(centerCmd.build!(obCtx, centerCmd.defaults!(obCtx)));
  const projectMinMax = (b: BodyResult, ax: [number, number, number]) => {
    let mn = Infinity, mx = -Infinity;
    for (let i = 0; i < b.mesh.positions.length; i += 3) {
      const p = b.mesh.positions[i] * ax[0] + b.mesh.positions[i + 1] * ax[1] + b.mesh.positions[i + 2] * ax[2];
      mn = Math.min(mn, p); mx = Math.max(mx, p);
    }
    return (mn + mx) / 2;
  };
  near(projectMinMax(obOutPlane[2], uExpected), expectedMidU, 1e-6);

  // 'center' mode also centers transversely onto face midpoint (f1.centroid + f2.centroid)/2 while maintaining u-midpoint <= 1e-6 mm
  const obOutCenter = bodiesOf(centerCmd.build!(obCtx, { ...centerCmd.defaults!(obCtx), lineUp: 'center' }));
  near(projectMinMax(obOutCenter[2], uExpected), expectedMidU, 1e-6);

  // 3) Assembly PartInstance centering between two root walls + .bcad roundtrip + grounded refusal
  let asmDoc = make('box', emptyDoc(), { w: 10, d: 40, h: 30, x: 0, y: 0, z: 0 });
  asmDoc = make('box', asmDoc, { w: 10, d: 40, h: 30, x: 70, y: 0, z: 0 });
  const pinPart = make('box', emptyDoc(), { w: 12, d: 12, h: 10, x: 0, y: 0, z: 0 });
  asmDoc = {
    ...asmDoc,
    instances: [{ id: 'p1', name: 'Block', doc: pinPart, position: [12, 5, 8], rotation: [0, 0, 0] }],
  };
  const asmBodies = bodiesOf(asmDoc);
  const wall0Right = faceAt(asmBodies[0], [1, 0, 0]); // x = 10
  const wall1Left = faceAt(asmBodies[1], [-1, 0, 0]); // x = 70 -> midpoint = 40 -> x position = 40 - 6 = 34
  const instCtx: Ctx = {
    doc: asmDoc,
    bodies: asmBodies,
    selection: { faces: [{ body: 0, face: wall0Right }, { body: 1, face: wall1Left }], edges: [], bodies: [] },
    instanceSelection: ['p1'],
  };
  assert.ok(centerCmd.available(instCtx).ok);
  const centeredInstDoc = centerCmd.build!(instCtx, centerCmd.defaults!(instCtx));
  assert.equal(centeredInstDoc.nodes.length, asmDoc.nodes.length);
  near(centeredInstDoc.instances![0].position[0], 34, 1e-6);
  const reopenedInst = await readStudioFile(encodeStudioFile(centeredInstDoc));
  assert.ok(!('error' in reopenedInst), 'error' in reopenedInst ? reopenedInst.error : '');
  near(reopenedInst.doc.instances![0].position[0], 34, 1e-6);

  // Grounded instance refuses cleanly
  const groundedDoc = { ...asmDoc, instances: [{ ...asmDoc.instances![0], grounded: true }] };
  assert.throws(() => centerCmd.build!({ ...instCtx, doc: groundedDoc }, centerCmd.defaults!({ ...instCtx, doc: groundedDoc })), /fixed in place/);

  // 4) AI chat run_command supports center-between-faces
  const wallLeftName = asmBodies[0].mesh.faces[wall0Right].name;
  const wallRightName = asmBodies[1].mesh.faces[wall1Left].name;
  const chatRes = await dispatchTool({ doc, bodies }, 'run_command', {
    command: 'center-between-faces',
    bodies: [bodies[1].key],
    faces: [bodies[0].mesh.faces[leftInnerFace].name, bodies[0].mesh.faces[rightInnerFace].name],
    values: { lineUp: 'plane' },
  }, evalChat);
  assert.equal(chatRes.isError, false, chatRes.content);
  near((chatRes.state.bodies[1].mesh.bounds.min[0] + chatRes.state.bodies[1].mesh.bounds.max[0]) / 2, 40, 1e-6);
  void wallLeftName; void wallRightName;
});

test('Multi-Target Point-to-Point Copy creates exact copies at multiple vertices/edges in one command and roundtrips .bcad', async () => {
  // Base plate with distinct corner targets + a source peg box with custom render color
  let doc = make('box', emptyDoc(), { w: 100, d: 60, h: 10, x: 0, y: 0, z: 0 });
  doc = make('box', doc, { w: 8, d: 8, h: 12, x: -20, y: 0, z: 0 });
  let bodies = bodiesOf(doc);
  const srcKey = bodies[1].key;
  doc = {
    ...doc,
    bodies: { [srcKey]: { color: '#e67e22' } },
    render: {
      ...defaultRender(),
      appearances: {
        [srcKey]: { color: '#e67e22', roughness: 0.25, metallic: 0.5, opacity: 1 },
      },
    },
  };
  bodies = bodiesOf(doc);

  // 1) Interactive multi-target pick: start with source vertex [-20, 0, 0], Shift-click 3 top corners of plate
  const srcV = { body: 1, at: [-20, 0, 0] as [number, number, number] };
  const t1 = { body: 0, at: [10, 10, 10] as [number, number, number] };
  const t2 = { body: 0, at: [90, 10, 10] as [number, number, number] };
  const t3 = { body: 0, at: [90, 50, 10] as [number, number, number] };
  const pickCtx: Ctx = { doc, bodies, selection: { faces: [], edges: [], bodies: [], vertices: [srcV] } };
  assert.ok(snapMove.available(pickCtx).ok);
  let vals = snapMove.defaults!(pickCtx);
  assert.equal(vals.mode, 'move');
  assert.equal(awaitingSnapTarget(vals), true);
  // Shift-clicking first target transitions to copy mode cleanly
  vals = snapMove.onPick!(pickCtx, vals, { face: null, edge: null, vertex: t1, additive: true }) as Values;
  assert.equal(vals.mode, 'copy');
  assert.equal(awaitingSnapTarget(vals), false);
  vals = snapMove.onPick!(pickCtx, vals, { face: null, edge: null, vertex: t2 }) as Values;
  vals = snapMove.onPick!(pickCtx, vals, { face: null, edge: null, vertex: t3 }) as Values;
  assert.equal(snapTargetEndpoints(pickCtx, vals).length, 3);

  const copiedDoc = snapMove.build!(pickCtx, vals);
  const copiedBodies = bodiesOf(copiedDoc);
  // Original base plate + original source peg + 3 newly placed copies = 5 bodies total!
  assert.equal(copiedBodies.length, 5);
  assert.deepEqual(round(copiedBodies[1].mesh.bounds.min), [-20, 0, 0]); // Source stays put!
  assert.deepEqual(round(copiedBodies[2].mesh.bounds.min), [10, 10, 10]);
  assert.deepEqual(round(copiedBodies[3].mesh.bounds.min), [90, 10, 10]);
  assert.deepEqual(round(copiedBodies[4].mesh.bounds.min), [90, 50, 10]);
  // Render appearances cloned onto copy output keys
  for (const copyBody of copiedBodies.slice(2)) {
    assert.equal(copiedDoc.render?.appearances[copyBody.key]?.color, '#e67e22');
  }
  assert.equal(copiedDoc.render?.appearances[srcKey]?.color, '#e67e22');

  // 2) Pre-selected multi-target array defaults directly to mode='copy' and supports axisLock
  const multiCtx: Ctx = { doc, bodies, selection: { faces: [], edges: [], bodies: [], vertices: [srcV, t1, t2] } };
  const multiDefaults = snapMove.defaults!(multiCtx);
  assert.equal(multiDefaults.mode, 'copy');
  const zLockedDoc = snapMove.build!(multiCtx, { ...multiDefaults, axisLock: 'xy' });
  const zLockedBodies = bodiesOf(zLockedDoc);
  assert.deepEqual(round(zLockedBodies[2].mesh.bounds.min), [10, 10, 0]);
  assert.deepEqual(round(zLockedBodies[3].mesh.bounds.min), [90, 10, 0]);

  // 3) AI chat run_command supports multi-target edge-to-edge Copy
  const eSrcName = bodies[1].mesh.edges[0].names[0];
  const eDst1Name = bodies[0].mesh.edges[0].names[0];
  const eDst2Name = bodies[0].mesh.edges[2].names[0];
  const chatCopyRes = await dispatchTool({ doc, bodies }, 'run_command', {
    command: 'snap-move',
    edges: [eSrcName, eDst1Name, eDst2Name],
    values: { mode: 'copy', sourceAnchor: 'start', targetAnchor: 'midpoint' },
  }, evalChat);
  assert.equal(chatCopyRes.isError, false, chatCopyRes.content);
  assert.equal(chatCopyRes.state.bodies.length, 4);

  // 4) .bcad container roundtrip preserves all multi-target copies
  const reopened = await readStudioFile(encodeStudioFile(copiedDoc));
  assert.ok(!('error' in reopened), 'error' in reopened ? reopened.error : '');
  const reopenedBodies = bodiesOf(reopened.doc);
  assert.equal(reopenedBodies.length, 5);
  assert.deepEqual(round(reopenedBodies[4].mesh.bounds.min), [90, 50, 10]);
});

function facePlaneMetrics(
  targetBody: BodyResult,
  targetFaceIdx: number,
  sourceBody: BodyResult,
  expectedSourceNormal: readonly [number, number, number],
) {
  const tf = targetBody.mesh.faces[targetFaceIdx];
  const tn = tf.exact?.kind === 'plane' ? tf.exact.n : tf.normal;
  const to = tf.exact?.kind === 'plane' ? tf.exact.o : tf.centroid;
  const sfIdx = sourceBody.mesh.faces.findIndex(f => {
    const n = f.exact?.kind === 'plane' ? f.exact.n : f.kind === 'plane' ? f.normal : null;
    return n !== null && dot(n, expectedSourceNormal) > 0.9999;
  });
  assert.ok(sfIdx >= 0, 'aligned source face not found');
  const sf = sourceBody.mesh.faces[sfIdx];
  const sn = sf.exact?.kind === 'plane' ? sf.exact.n : sf.normal;
  const P = sourceBody.mesh.positions, F = sourceBody.mesh.faceOfVertex, I = sourceBody.mesh.indices;
  const seen = new Set<number>();
  const vertices: { y: number; dist: number; point: [number, number, number] }[] = [];
  for (let i = 0; i < I.length; i++) {
    const vi = I[i];
    if (F[vi] !== sfIdx || seen.has(vi)) continue;
    seen.add(vi);
    const point: [number, number, number] = [P[3 * vi], P[3 * vi + 1], P[3 * vi + 2]];
    vertices.push({ y: point[1], dist: dot(sub(point, to), tn), point });
  }
  assert.ok(vertices.length >= 4, 'source face should expose corner vertices');
  let lowEnd = vertices[0], highEnd = vertices[0];
  for (const v of vertices) {
    if (v.y < lowEnd.y) lowEnd = v;
    if (v.y > highEnd.y) highEnd = v;
  }
  assert.ok(len(sub(highEnd.point, lowEnd.point)) > 4000, 'ends must span the long 6000 mm face');
  const maxAbsDist = Math.max(...vertices.map(v => Math.abs(v.dist)));
  return { tn, sn, lowEndDist: lowEnd.dist, highEndDist: highEnd.dist, maxAbsDist, vertexCount: vertices.length };
}

async function assertFlushAgreementAcrossPreviewApplyReopen(
  alignedDoc: StudioDoc,
  targetFaceIdx: number,
  expectedNormalSign: -1 | 1,
  label: string,
) {
  const prevRes = evaluatePreview(alignedDoc, 2);
  assert.ok(prevRes.ok, prevRes.ok ? '' : `${label} preview failed: ${prevRes.error.title}`);
  const applyRes = evaluateDoc(alignedDoc, 3);
  assert.ok(applyRes.ok, applyRes.ok ? '' : `${label} apply failed: ${applyRes.error.title}`);
  const reopened = await readStudioFile(encodeStudioFile(alignedDoc));
  assert.ok(!('error' in reopened), 'error' in reopened ? reopened.error : '');
  const reopenRes = evaluateDoc(reopened.doc, 4);
  assert.ok(reopenRes.ok, reopenRes.ok ? '' : `${label} reopen failed: ${reopenRes.error.title}`);

  const results = [
    ['preview', prevRes.bodies],
    ['apply', applyRes.bodies],
    ['reopen', reopenRes.bodies],
  ] as const;

  const summaries = results.map(([stage, bs]) => {
    const tf = bs[0].mesh.faces[targetFaceIdx];
    const tn = tf.exact?.kind === 'plane' ? tf.exact.n : tf.normal;
    const expectedSrcNormal: [number, number, number] = [
      tn[0] * expectedNormalSign,
      tn[1] * expectedNormalSign,
      tn[2] * expectedNormalSign,
    ];
    const m = facePlaneMetrics(bs[0], targetFaceIdx, bs[1], expectedSrcNormal);
    assert.ok(
      Math.abs(dot(m.sn, tn) - expectedNormalSign) < 1e-12,
      `${label} (${stage}): normal dot mismatch ${dot(m.sn, tn)} vs ${expectedNormalSign}`,
    );
    assert.ok(
      Math.abs(m.lowEndDist) < 1e-5 && Math.abs(m.highEndDist) < 1e-5 && m.maxAbsDist < 1e-5,
      `${label} (${stage}): end plane distances too large low=${m.lowEndDist} high=${m.highEndDist} max=${m.maxAbsDist}`,
    );
    return { stage, m, bounds: bs[1].mesh.bounds };
  });

  const base = summaries[0];
  for (const { stage, m, bounds } of summaries.slice(1)) {
    near(m.lowEndDist, base.m.lowEndDist, 1e-9);
    near(m.highEndDist, base.m.highEndDist, 1e-9);
    near(m.maxAbsDist, base.m.maxAbsDist, 1e-9);
    for (let k = 0; k < 3; k++) {
      near(bounds.min[k], base.bounds.min[k], 1e-7);
      near(bounds.max[k], base.bounds.max[k], 1e-7);
    }
    void stage;
  }
}

test('turnOnto and rotationMatrixToSteps preserve sub-0.003 deg near-parallel and near-antiparallel tilts without losing exact cardinal/oblique behavior', () => {
  // Exact cardinal and ordinary oblique checks remain unchanged
  assert.equal(turnOnto([0, 0, 1], [0, 0, 1]), 'none');
  assert.deepEqual(turnOnto([1, 0, 0], [0, 0, -1]), { axis: 1, deg: 90 });
  assert.deepEqual(turnOnto([0, 0, 1], [0, 0, -1]), { axis: 0, deg: 180 });
  const exactObliqueAnti = turnOnto([0.6, 0.8, 0], [-0.6, -0.8, 0]);
  assert.ok(exactObliqueAnti && exactObliqueAnti !== 'none' && 'deg' in exactObliqueAnti);
  near(exactObliqueAnti.deg, 180, 1e-9);

  // Near-parallel tilts on both sides of the old ~0.00256° (dot = 1 - 1e-9) and 1e-6 axial thresholds
  const cardinalFrom: [number, number, number] = [0, 0, -1];
  const obliqueFrom = unit([0.6, 0.8, 0.3]);
  const obliqueAxis = unit(cross(obliqueFrom, [1, 0, 0]));
  for (const deg of [0.00005, -0.00005, 0.002, -0.002, 0.003, -0.003, 0.03, -0.03]) {
    // Cardinal -> near-parallel
    const toCard = applyMat3(axisAngle([1, 0, 0], deg * DEG), cardinalFrom);
    const tCard = turnOnto(cardinalFrom, toCard);
    assert.ok(tCard && tCard !== 'none' && 'steps' in tCard && tCard.steps.length >= 1, `expected rotation for deg=${deg}`);
    assert.ok(len(sub(applyTurn(cardinalFrom, tCard), toCard)) < 1e-12);
    const cCard = composeAlignRotation(cardinalFrom, toCard, toCard, 0);
    assert.ok(cCard && cCard.steps.length >= 1);
    assert.ok(len(sub(applyMat3(cCard.matrix, cardinalFrom), toCard)) < 1e-12);

    // Oblique -> near-parallel
    const toObl = applyMat3(axisAngle(obliqueAxis, deg * DEG), obliqueFrom);
    const tObl = turnOnto(obliqueFrom, toObl);
    assert.ok(tObl && tObl !== 'none' && 'steps' in tObl && tObl.steps.length >= 1, `expected oblique rotation for deg=${deg}`);
    assert.ok(len(sub(applyTurn(obliqueFrom, tObl), toObl)) < 1e-12);

    // Near-antiparallel (180° + deg) from both cardinal and oblique directions
    const toCardAnti = applyMat3(axisAngle([1, 0, 0], (180 + deg) * DEG), cardinalFrom);
    const tCardAnti = turnOnto(cardinalFrom, toCardAnti);
    assert.ok(tCardAnti && tCardAnti !== 'none' && 'steps' in tCardAnti && tCardAnti.steps.length >= 1);
    assert.ok(len(sub(applyTurn(cardinalFrom, tCardAnti), toCardAnti)) < 1e-12);
    assert.ok(Math.abs(tCardAnti.deg - 180) > 1e-6, `near-antiparallel deg=${180 + deg} must preserve tilt`);

    const toOblAnti = applyMat3(axisAngle(obliqueAxis, (180 + deg) * DEG), obliqueFrom);
    const tOblAnti = turnOnto(obliqueFrom, toOblAnti);
    assert.ok(tOblAnti && tOblAnti !== 'none' && 'steps' in tOblAnti && tOblAnti.steps.length >= 1);
    assert.ok(len(sub(applyTurn(obliqueFrom, tOblAnti), toOblAnti)) < 1e-12);
  }

  // rotationMatrixToSteps must preserve sub-0.0001° rotations while keeping true identity empty
  assert.deepEqual(rotationMatrixToSteps(IDENTITY_MAT3), []);
  for (const tinyDeg of [0.00001, 0.00005, -0.00005, 0.002]) {
    const m = axisAngle([1, 0, 0], tinyDeg * DEG);
    const steps = rotationMatrixToSteps(m);
    assert.equal(steps.length, 1);
    near(steps[0].angle, tinyDeg, 1e-11);
    const rebuilt = steps.reduce((acc, s) => matMul(axisAngle([1, 0, 0], s.angle * DEG), acc), IDENTITY_MAT3);
    assert.ok(len(sub(applyMat3(rebuilt, [0, 0, -1]), applyMat3(m, [0, 0, -1]))) < 1e-12);
  }
});

test('Face Align Flush onto 6000 mm tilted target preserves ±0.002°/±0.003°/±0.03° near-parallel tilts with < 1e-5 mm end plane distance across preview, Apply, and .bcad reopen', async () => {
  for (const deg of [0, 0.00005, -0.00005, 0.002, -0.002, 0.003, -0.003, 0.03, -0.03]) {
    let doc = make('box', emptyDoc(), { w: 100, d: 6000, h: 20, x: 0, y: 0, z: 0 });
    if (deg !== 0) {
      doc = withNode(doc, { kind: 'rotate', parent: { node: 1, side: 'solid' }, axis: 'x', angle: deg, pivot: [50, 3000, 20] });
    }
    doc = make('box', doc, { w: 40, d: 6000, h: 10, x: 200, y: 0, z: 40 });
    const bodies = bodiesOf(doc);
    const targetTop = bodies[0].mesh.faces.findIndex(f => {
      const n = f.exact?.kind === 'plane' ? f.exact.n : f.kind === 'plane' ? f.normal : null;
      return n !== null && n[2] > 0.9;
    });
    const srcBottom = faceAt(bodies[1], [0, 0, -1]);
    assert.ok(targetTop >= 0 && srcBottom >= 0);

    const ctx: Ctx = { doc, bodies, selection: { faces: [{ body: 1, face: srcBottom }, { body: 0, face: targetTop }], edges: [], bodies: [] } };
    const aligned = align.build!(ctx, { ...align.defaults!(ctx), orientation: 'flush', align: 'centre', gap: 0, spinDeg: 0 });
    const added = aligned.nodes.slice(doc.nodes.length);
    if (deg === 0) {
      assert.equal(added.length, 1);
      assert.equal(added[0].kind, 'align');
    } else {
      assert.ok(added.some(n => n.kind === 'rotate'), `deg=${deg} must emit a rotate node`);
    }
    await assertFlushAgreementAcrossPreviewApplyReopen(aligned, targetTop, -1, `near-parallel(${deg}°)`);

    if (Math.abs(deg) === 0.002) {
      const pickCtx: Ctx = { doc, bodies, selection: { faces: [{ body: 1, face: srcBottom }], edges: [], bodies: [] } };
      const picked = align.onPick!(pickCtx, align.defaults!(pickCtx), { face: { body: 0, face: targetTop }, edge: null }) as Values;
      assert.ok(!('error' in picked));
      const pickAligned = align.build!(pickCtx, { ...picked, orientation: 'flush', align: 'centre', gap: 0, spinDeg: 0 });
      await assertFlushAgreementAcrossPreviewApplyReopen(pickAligned, targetTop, -1, `near-parallel-onPick(${deg}°)`);
    }
  }
});

test('Face Align Flush handles near-antiparallel targets (±0.002°, ±0.003°, ±0.03°, and oblique rotated targets) with < 1e-5 mm end plane distance across preview, Apply, and .bcad reopen', async () => {
  // 1) Target box rotated 180° + delta around X: its originally-top face points near [0, 0, -1];
  //    source bottom [0, 0, -1] requires a ~180° Flush turn that preserves the residual delta tilt.
  for (const delta of [0, 0.00005, -0.00005, 0.002, -0.002, 0.003, -0.003, 0.03, -0.03]) {
    let doc = make('box', emptyDoc(), { w: 100, d: 6000, h: 20, x: 0, y: 0, z: 0 });
    doc = withNode(doc, { kind: 'rotate', parent: { node: 1, side: 'solid' }, axis: 'x', angle: 180 + delta, pivot: [50, 3000, 10] });
    doc = make('box', doc, { w: 40, d: 6000, h: 10, x: 200, y: 0, z: 40 });
    const bodies = bodiesOf(doc);
    const targetFace = bodies[0].mesh.faces.findIndex(f => {
      const n = f.exact?.kind === 'plane' ? f.exact.n : f.kind === 'plane' ? f.normal : null;
      return n !== null && n[2] < -0.9;
    });
    const srcBottom = faceAt(bodies[1], [0, 0, -1]);
    assert.ok(targetFace >= 0 && srcBottom >= 0);

    const ctx: Ctx = { doc, bodies, selection: { faces: [{ body: 1, face: srcBottom }, { body: 0, face: targetFace }], edges: [], bodies: [] } };
    const aligned = align.build!(ctx, { ...align.defaults!(ctx), orientation: 'flush', align: 'centre', gap: 0, spinDeg: 0 });
    const added = aligned.nodes.slice(doc.nodes.length);
    if (delta !== 0) {
      const rot = added.find(n => n.kind === 'rotate');
      assert.ok(rot && rot.kind === 'rotate', `near-antiparallel delta=${delta} must emit rotate`);
      assert.ok(Math.abs(Math.abs(rot.angle) - 180) > 1e-6, `near-antiparallel delta=${delta} must not snap to exact 180°`);
    }
    await assertFlushAgreementAcrossPreviewApplyReopen(aligned, targetFace, -1, `near-antiparallel(${180 + delta}°)`);
  }

  // 2) Oblique 37° yaw + 180° ± 0.002°/0.003° tilt (forces arbitrary 3D path without nativeAlignFace)
  for (const delta of [0, 0.002, -0.002, 0.003, -0.003]) {
    let doc = make('box', emptyDoc(), { w: 100, d: 6000, h: 20, x: 0, y: 0, z: 0 });
    doc = withNode(doc, { kind: 'rotate', parent: { node: doc.nodes.length - 1, side: 'solid' }, axis: 'z', angle: 37, pivot: [50, 3000, 10] });
    doc = withNode(doc, { kind: 'rotate', parent: { node: doc.nodes.length - 1, side: 'solid' }, axis: 'x', angle: 180 + delta, pivot: [50, 3000, 10] });
    doc = make('box', doc, { w: 40, d: 6000, h: 10, x: 200, y: 0, z: 40 });
    doc = withNode(doc, { kind: 'rotate', parent: { node: doc.nodes.length - 1, side: 'solid' }, axis: 'z', angle: 37, pivot: [220, 3000, 45] });
    const bodies = bodiesOf(doc);
    const targetFace = bodies[0].mesh.faces.findIndex(f => {
      const n = f.exact?.kind === 'plane' ? f.exact.n : f.kind === 'plane' ? f.normal : null;
      return n !== null && n[2] < -0.9;
    });
    const srcBottom = faceAt(bodies[1], [0, 0, -1]);
    assert.ok(targetFace >= 0 && srcBottom >= 0);

    const ctx: Ctx = { doc, bodies, selection: { faces: [{ body: 1, face: srcBottom }, { body: 0, face: targetFace }], edges: [], bodies: [] } };
    const aligned = align.build!(ctx, { ...align.defaults!(ctx), orientation: 'flush', align: 'touch', gap: 0, spinDeg: 0 });
    await assertFlushAgreementAcrossPreviewApplyReopen(aligned, targetFace, -1, `oblique-antiparallel(${delta}°)`);
  }

  // 3) Top-to-top Flush onto a ±0.002°/±0.003°/±0.03° tilted target (want = -targetTop is near-antiparallel to sourceTop +Z)
  for (const delta of [0, 0.002, -0.002, 0.003, -0.003, 0.03, -0.03]) {
    let doc = make('box', emptyDoc(), { w: 100, d: 6000, h: 20, x: 0, y: 0, z: 0 });
    if (delta !== 0) {
      doc = withNode(doc, { kind: 'rotate', parent: { node: doc.nodes.length - 1, side: 'solid' }, axis: 'x', angle: delta, pivot: [50, 3000, 20] });
    }
    doc = make('box', doc, { w: 40, d: 6000, h: 10, x: 200, y: 0, z: 40 });
    const bodies = bodiesOf(doc);
    const targetTop = bodies[0].mesh.faces.findIndex(f => {
      const n = f.exact?.kind === 'plane' ? f.exact.n : f.kind === 'plane' ? f.normal : null;
      return n !== null && n[2] > 0.9;
    });
    const srcTop = faceAt(bodies[1], [0, 0, 1]);
    assert.ok(targetTop >= 0 && srcTop >= 0);

    const ctx: Ctx = { doc, bodies, selection: { faces: [{ body: 1, face: srcTop }, { body: 0, face: targetTop }], edges: [], bodies: [] } };
    const aligned = align.build!(ctx, { ...align.defaults!(ctx), orientation: 'flush', align: 'centre', gap: 0, spinDeg: 0 });
    await assertFlushAgreementAcrossPreviewApplyReopen(aligned, targetTop, -1, `top-to-top-antiparallel(${delta}°)`);
  }
});

test('Distribute Equal gaps refuses infeasible fixed-end spans without overlap and preserves Equal centers (#1221)', async () => {
  // Exact #1221 reproduction: three disjoint axis-aligned root boxes:
  // Left [0..20] at y=0, Middle [13..43] (width 30) at y=20, Right [45..55] at y=20 -> avail 25 < required 30
  const makeReproDoc = (rightX: number) => {
    let d = make('box', emptyDoc(), { w: 20, d: 10, h: 10, x: 0, y: 0, z: 0 });
    d = make('box', d, { w: 30, d: 10, h: 10, x: 13, y: 20, z: 0 });
    d = make('box', d, { w: 10, d: 10, h: 10, x: rightX, y: 20, z: 0 });
    return d;
  };
  const infeasibleDoc = makeReproDoc(45);
  const infeasibleSnapshot = structuredClone(infeasibleDoc);
  const infeasibleBodies = bodiesOf(infeasibleDoc);
  const ctx: Ctx = { doc: infeasibleDoc, bodies: infeasibleBodies, selection: { faces: [], edges: [], bodies: [0, 1, 2] } };

  assert.throws(
    () => distribute.build!(ctx, { axis: 'x', mode: 'gaps' }),
    err => {
      assert.ok(isRefusal(err, 'NO_ROOM'), String(err));
      assert.match(err.message, /along X/i);
      assert.match(err.message, /25 mm available span vs\. 30 mm required/);
      return true;
    },
  );
  // Complete document and endpoints remain unchanged and .bcad round-trips cleanly
  assert.deepEqual(infeasibleDoc, infeasibleSnapshot);
  const readUnchanged = await readStudioFile(encodeStudioFile(infeasibleDoc));
  assert.ok(!('error' in readUnchanged), 'error' in readUnchanged ? readUnchanged.error : '');
  const reopenedUnchanged = bodiesOf(readUnchanged.doc).sort((a, b) => a.mesh.bounds.min[0] - b.mesh.bounds.min[0]);
  near(reopenedUnchanged[0].mesh.bounds.min[0], 0);
  near(reopenedUnchanged[0].mesh.bounds.max[0], 20);
  near(reopenedUnchanged[1].mesh.bounds.min[0], 13);
  near(reopenedUnchanged[1].mesh.bounds.max[0], 43);
  near(reopenedUnchanged[2].mesh.bounds.min[0], 45);
  near(reopenedUnchanged[2].mesh.bounds.max[0], 55);

  // Equal centers semantics remain untouched on the same geometry: centers [10, 30, 50] -> Middle [15..45]
  const centersDoc = distribute.build!(ctx, { axis: 'x', mode: 'centers' });
  const centerBodies = bodiesOf(centersDoc).sort((a, b) => (a.mesh.bounds.min[0] + a.mesh.bounds.max[0]) - (b.mesh.bounds.min[0] + b.mesh.bounds.max[0]));
  near((centerBodies[0].mesh.bounds.min[0] + centerBodies[0].mesh.bounds.max[0]) / 2, 10);
  near((centerBodies[1].mesh.bounds.min[0] + centerBodies[1].mesh.bounds.max[0]) / 2, 30);
  near((centerBodies[2].mesh.bounds.min[0] + centerBodies[2].mesh.bounds.max[0]) / 2, 50);

  // Exact-touch (right start = 50 -> avail 30 == required 30 -> zero gap, no penetration)
  const touchDoc = makeReproDoc(50);
  const touchOut = distribute.build!({ doc: touchDoc, bodies: bodiesOf(touchDoc), selection: { faces: [], edges: [], bodies: [0, 1, 2] } }, { axis: 'x', mode: 'gaps' });
  const readTouch = await readStudioFile(encodeStudioFile(touchOut));
  assert.ok(!('error' in readTouch), 'error' in readTouch ? readTouch.error : '');
  const touchBodies = bodiesOf(readTouch.doc).sort((a, b) => a.mesh.bounds.min[0] - b.mesh.bounds.min[0]);
  near(touchBodies[0].mesh.bounds.min[0], 0);
  near(touchBodies[0].mesh.bounds.max[0], 20);
  near(touchBodies[1].mesh.bounds.min[0], 20);
  near(touchBodies[1].mesh.bounds.max[0], 50);
  near(touchBodies[2].mesh.bounds.min[0], 50);
  near(touchBodies[2].mesh.bounds.max[0], 60);

  // Tiny floating-point tolerance (within 1e-6 mm) is treated as exact-touch with non-negative zero gap
  const tolDoc = makeReproDoc(50 - 1e-9);
  const tolOut = distribute.build!({ doc: tolDoc, bodies: bodiesOf(tolDoc), selection: { faces: [], edges: [], bodies: [0, 1, 2] } }, { axis: 'x', mode: 'gaps' });
  const tolBodies = bodiesOf(tolOut).sort((a, b) => a.mesh.bounds.min[0] - b.mesh.bounds.min[0]);
  near(tolBodies[1].mesh.bounds.min[0], 20);
  near(tolBodies[1].mesh.bounds.max[0], 50);

  // Small genuine shortfall (29.999 mm < 30 mm) is still refused
  const nearMissDoc = makeReproDoc(49.999);
  assert.throws(
    () => distribute.build!({ doc: nearMissDoc, bodies: bodiesOf(nearMissDoc), selection: { faces: [], edges: [], bodies: [0, 1, 2] } }, { axis: 'x', mode: 'gaps' }),
    err => isRefusal(err, 'NO_ROOM') && /29\.999 mm available span vs\. 30 mm required/.test(err.message),
  );

  // Positive gaps (right start = 55 -> avail 35 -> two +2.5 mm clear gaps)
  const posDoc = makeReproDoc(55);
  const posOut = distribute.build!({ doc: posDoc, bodies: bodiesOf(posDoc), selection: { faces: [], edges: [], bodies: [0, 1, 2] } }, { axis: 'x', mode: 'gaps' });
  const posBodies = bodiesOf(posOut).sort((a, b) => a.mesh.bounds.min[0] - b.mesh.bounds.min[0]);
  near(posBodies[1].mesh.bounds.min[0] - posBodies[0].mesh.bounds.max[0], 2.5);
  near(posBodies[2].mesh.bounds.min[0] - posBodies[1].mesh.bounds.max[0], 2.5);

  // Four unequal-width boxes: positive gaps vs insufficient span + Y/Z axes + overlapping outer ends (avail < 0)
  let fourDoc = make('box', emptyDoc(), { w: 10, d: 10, h: 10, x: 0, y: 0, z: 0 });
  fourDoc = make('box', fourDoc, { w: 22, d: 10, h: 10, x: 12, y: 20, z: 0 });
  fourDoc = make('box', fourDoc, { w: 14, d: 10, h: 10, x: 38, y: 40, z: 0 });
  fourDoc = make('box', fourDoc, { w: 12, d: 10, h: 10, x: 55, y: 60, z: 0 }); // avail = 55 - 10 = 45, midSpan = 22 + 14 = 36 -> gap = 3
  const fourOut = distribute.build!({ doc: fourDoc, bodies: bodiesOf(fourDoc), selection: { faces: [], edges: [], bodies: [0, 1, 2, 3] } }, { axis: 'x', mode: 'gaps' });
  const fourBodies = bodiesOf(fourOut).sort((a, b) => a.mesh.bounds.min[0] - b.mesh.bounds.min[0]);
  for (let i = 0; i < 3; i++) near(fourBodies[i + 1].mesh.bounds.min[0] - fourBodies[i].mesh.bounds.max[0], 3);

  let fourTight = make('box', emptyDoc(), { w: 10, d: 10, h: 10, x: 0, y: 0, z: 0 });
  fourTight = make('box', fourTight, { w: 22, d: 10, h: 10, x: 12, y: 20, z: 0 });
  fourTight = make('box', fourTight, { w: 14, d: 10, h: 10, x: 35, y: 40, z: 0 });
  fourTight = make('box', fourTight, { w: 12, d: 10, h: 10, x: 40, y: 60, z: 0 }); // avail = 40 - 10 = 30 < 36
  assert.throws(
    () => distribute.build!({ doc: fourTight, bodies: bodiesOf(fourTight), selection: { faces: [], edges: [], bodies: [0, 1, 2, 3] } }, { axis: 'x', mode: 'gaps' }),
    err => isRefusal(err, 'NO_ROOM') && /30 mm available span vs\. 36 mm required/.test(err.message),
  );

  // Y and Z axes also refuse when fixed outer spans are too narrow
  let yDoc = make('box', emptyDoc(), { w: 10, d: 10, h: 10, x: 0, y: 0, z: 0 });
  yDoc = make('box', yDoc, { w: 10, d: 20, h: 10, x: 20, y: 5, z: 0 });
  yDoc = make('box', yDoc, { w: 10, d: 10, h: 10, x: 40, y: 22, z: 0 }); // avail Y = 22 - 10 = 12 < 20
  assert.throws(
    () => distribute.build!({ doc: yDoc, bodies: bodiesOf(yDoc), selection: { faces: [], edges: [], bodies: [0, 1, 2] } }, { axis: 'y', mode: 'gaps' }),
    err => isRefusal(err, 'NO_ROOM') && /along Y/.test(err.message) && /12 mm available span vs\. 20 mm required/.test(err.message),
  );

  let zOverlapDoc = make('box', emptyDoc(), { w: 10, d: 10, h: 30, x: 0, y: 0, z: 0 });
  zOverlapDoc = make('box', zOverlapDoc, { w: 10, d: 10, h: 12, x: 20, y: 0, z: 10 });
  zOverlapDoc = make('box', zOverlapDoc, { w: 10, d: 10, h: 20, x: 40, y: 0, z: 25 }); // avail Z = 25 - 30 = -5 < 12
  assert.throws(
    () => distribute.build!({ doc: zOverlapDoc, bodies: bodiesOf(zOverlapDoc), selection: { faces: [], edges: [], bodies: [0, 1, 2] } }, { axis: 'z', mode: 'gaps' }),
    err => isRefusal(err, 'NO_ROOM') && /along Z/.test(err.message) && /-5 mm available span vs\. 12 mm required/.test(err.message),
  );
});

test('Distribute Equal gaps handles static placed instances (with grounded end) and AI run_command cleanly (#1221)', async () => {
  const partLeft = rectanglePart(20, 10, 10);
  const partMid = rectanglePart(30, 10, 10);
  const partRight = rectanglePart(10, 10, 10);
  const makeInstDoc = (rightX: number): StudioDoc => ({
    ...emptyDoc(),
    instances: [
      { id: 'left', name: 'Left End', doc: partLeft, position: [0, 0, 0], rotation: [0, 0, 0], grounded: true },
      { id: 'mid', name: 'Middle', doc: partMid, position: [13, 20, 0], rotation: [0, 0, 0] },
      { id: 'right', name: 'Right End', doc: partRight, position: [rightX, 20, 0], rotation: [0, 0, 0] },
    ],
  });
  const worldBoundsOf = (doc: StudioDoc, id: string) => {
    const inst = doc.instances!.find(i => i.id === id)!;
    const res = evaluatePlaced(placedDoc(inst, doc), placedBase(inst, doc), placementOf(inst), 1, 1);
    assert.ok(res.ok);
    return boundsOf(res.bodies);
  };

  // Infeasible placed instances with grounded left end -> refuses and leaves grounded end + doc unchanged
  const instInfeasible = makeInstDoc(45);
  const instSnapshot = structuredClone(instInfeasible);
  const instCtx: Ctx = { doc: instInfeasible, bodies: [], selection: { faces: [], edges: [], bodies: [] }, instanceSelection: ['left', 'mid', 'right'] };
  assert.throws(
    () => distribute.build!(instCtx, { axis: 'x', mode: 'gaps' }),
    err => isRefusal(err, 'NO_ROOM') && /25 mm available span vs\. 30 mm required/.test(err.message),
  );
  assert.deepEqual(instInfeasible, instSnapshot);

  // Equal centers still succeeds on the same grounded-end instances
  const instCenters = distribute.build!(instCtx, { axis: 'x', mode: 'centers' });
  assert.deepEqual(instCenters.instances!.find(i => i.id === 'left')!.position, [0, 0, 0]);
  assert.deepEqual(instCenters.instances!.find(i => i.id === 'mid')!.position, [15, 20, 0]);
  assert.deepEqual(instCenters.instances!.find(i => i.id === 'right')!.position, [45, 20, 0]);

  // Exact-touch on grounded-end instances succeeds and round-trips .bcad cleanly
  const instTouch = makeInstDoc(50);
  const instTouchOut = distribute.build!({ ...instCtx, doc: instTouch }, { axis: 'x', mode: 'gaps' });
  const readInstTouch = await readStudioFile(encodeStudioFile(instTouchOut));
  assert.ok(!('error' in readInstTouch), 'error' in readInstTouch ? readInstTouch.error : '');
  const bL = worldBoundsOf(readInstTouch.doc, 'left');
  const bM = worldBoundsOf(readInstTouch.doc, 'mid');
  const bR = worldBoundsOf(readInstTouch.doc, 'right');
  near(bM.min[0] - bL.max[0], 0);
  near(bR.min[0] - bM.max[0], 0);
  assert.equal(readInstTouch.doc.instances!.find(i => i.id === 'left')!.grounded, true);

  // AI run_command on root boxes: infeasible Equal gaps refuses without changing state; Equal centers & exact-touch succeed
  let rootDoc = make('box', emptyDoc(), { w: 20, d: 10, h: 10, x: 0, y: 0, z: 0 });
  rootDoc = make('box', rootDoc, { w: 30, d: 10, h: 10, x: 13, y: 20, z: 0 });
  rootDoc = make('box', rootDoc, { w: 10, d: 10, h: 10, x: 45, y: 20, z: 0 });
  const rootState: ChatState = { doc: rootDoc, bodies: bodiesOf(rootDoc) };
  const rootKeys = rootState.bodies.map(b => b.key);

  const aiRefused = await dispatchTool(rootState, 'run_command', {
    command: 'distribute',
    bodies: rootKeys,
    values: { axis: 'x', mode: 'gaps' },
  }, evalChat);
  assert.equal(aiRefused.isError, true);
  assert.equal(aiRefused.changed, false);
  assert.match(aiRefused.content, /\[NO_ROOM\]/);
  assert.match(aiRefused.content, /25 mm available span vs\. 30 mm required/);
  assert.deepEqual(aiRefused.state.doc, rootDoc);
  assert.deepEqual(aiRefused.state.bodies, rootState.bodies);

  const aiCenters = await dispatchTool(rootState, 'run_command', {
    command: 'distribute',
    bodies: rootKeys,
    values: { axis: 'x', mode: 'centers' },
  }, evalChat);
  assert.equal(aiCenters.isError, false, aiCenters.content);
  assert.equal(aiCenters.changed, true);

  // AI run_command on placed instances: infeasible Equal gaps refuses cleanly; Equal centers succeeds
  const instState: ChatState = { doc: instInfeasible, bodies: [] };
  const aiInstRefused = await dispatchTool(instState, 'run_command', {
    command: 'distribute',
    bodies: ['left', 'mid', 'right'],
    values: { axis: 'x', mode: 'gaps' },
  }, evalChat);
  assert.equal(aiInstRefused.isError, true);
  assert.equal(aiInstRefused.changed, false);
  assert.match(aiInstRefused.content, /\[NO_ROOM\]/);
  assert.match(aiInstRefused.content, /25 mm available span vs\. 30 mm required/);
  assert.deepEqual(aiInstRefused.state.doc, instInfeasible);

  const aiInstCenters = await dispatchTool(instState, 'run_command', {
    command: 'distribute',
    bodies: ['left', 'mid', 'right'],
    values: { axis: 'x', mode: 'centers' },
  }, evalChat);
  assert.equal(aiInstCenters.isError, false, aiInstCenters.content);
  assert.equal(aiInstCenters.changed, true);
  assert.deepEqual(aiInstCenters.state.doc.instances!.find(i => i.id === 'mid')!.position, [15, 20, 0]);
});
