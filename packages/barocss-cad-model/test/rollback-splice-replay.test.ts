import test from 'node:test';
import assert from 'node:assert/strict';
import { leafBodies, prefixDoc, rectanglePart, spliceRolledBackSuffix, withNode, type ModelNode, type StudioDoc } from '../src/engine/doc';
import { renumber } from '../src/doc/renumber';
import { evaluateDoc } from '../src/engine/evaluate';

test('spliceRolledBackSuffix inserts a modifier while rolled back and replays downstream features on the updated body', () => {
  // Base doc: Sketch(0) -> Extrude(1) -> Hole Ø6 at (15,15)(2) -> Hole Ø6 at (45,15)(3)
  let doc: StudioDoc = rectanglePart(60, 30, 10);
  doc = withNode(doc, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [15, 15], radius: 3 });
  doc = withNode(doc, { kind: 'hole', parent: { node: 2, side: 'solid' }, center: [45, 15], radius: 3 });
  const baseEv = evaluateDoc(doc, 1);
  assert.ok(baseEv.ok, baseEv.ok ? '' : baseEv.error.detail);

  // Roll back to marker = 2 (after Extrude, before the 2 holes) and insert a third Hole Ø4 at (30, 15)
  const rolled = prefixDoc(doc, 2);
  const insertedPrefix = withNode(rolled, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [30, 15], radius: 2 });

  const spliced = spliceRolledBackSuffix(doc, insertedPrefix, 2);
  assert.ok(spliced);
  assert.equal(spliced.nodes.length, 5);
  // Inserted hole is at index 2; downstream holes shifted to 3 and 4, and hole 3 rebound to parent node 2
  const insertedHole = spliced.nodes[2];
  const replayedHole1 = spliced.nodes[3];
  const replayedHole2 = spliced.nodes[4];
  assert.equal(insertedHole.kind, 'hole');
  assert.equal(replayedHole1.kind, 'hole');
  assert.equal(replayedHole2.kind, 'hole');
  assert.equal(replayedHole1.parent.node, 2);
  assert.equal(replayedHole2.parent.node, 3);
  // Unique feature IDs across all nodes
  assert.equal(new Set(spliced.nodes.map(n => n.id)).size, 5);

  // Replayed solid evaluates cleanly with all 3 holes subtracted
  const ev = evaluateDoc(spliced, 2);
  assert.ok(ev.ok, ev.ok ? '' : ev.error.detail);
  assert.equal(ev.bodies.length, 1);
  const expectedVol = 60 * 30 * 10 - (Math.PI * 3 * 3 + Math.PI * 3 * 3 + Math.PI * 2 * 2) * 10;
  assert.ok(Math.abs(ev.bodies[0].volume - expectedVol) < 1, `expected ~${expectedVol.toFixed(1)}, got ${ev.bodies[0].volume}`);
});

test('spliceRolledBackSuffix inserts an independent new body without rebinding downstream features of body 1', () => {
  // Base doc: Sketch1(0) -> Extrude1(1) -> Hole on Extrude1(2)
  let doc: StudioDoc = rectanglePart(40, 20, 10);
  doc = withNode(doc, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [20, 10], radius: 3 });

  // Roll back to marker = 2 and add an independent 2nd box (Sketch2 + Extrude2)
  const rolled = prefixDoc(doc, 2);
  let insertedPrefix = withNode(rolled, { kind: 'sketch', profile: 'rectangle', min: [60, 0], max: [80, 20] });
  insertedPrefix = withNode(insertedPrefix, { kind: 'extrude', sketch: 2, height: 10 });

  const spliced = spliceRolledBackSuffix(doc, insertedPrefix, 2);
  assert.ok(spliced);
  assert.equal(spliced.nodes.length, 5);
  // Downstream hole shifted to index 4, still targeting original Extrude1 at index 1
  const hole = spliced.nodes[4];
  assert.equal(hole.kind, 'hole');
  assert.equal(hole.parent.node, 1);

  const ev = evaluateDoc(spliced, 1);
  assert.ok(ev.ok, ev.ok ? '' : ev.error.detail);
  assert.equal(ev.bodies.length, 2);
});

test('#5461 leafBodies consumes target body for boolean revolve (cut, join, intersect) without duplicate outputs', () => {
  // Base 40x30x20 box: nodes[0]=sketch, nodes[1]=extrude (vol = 24000)
  for (const op of ['cut', 'join', 'intersect'] as const) {
    let doc: StudioDoc = rectanglePart(40, 30, 20);
    // Sketch on XZ plane at y=15 with small 6x6 rectangle at x in [5, 11], z in [7, 13] (revolved about Y-like local axis)
    doc = withNode(doc, {
      kind: 'sketch',
      profile: 'rectangle',
      min: [5, 7],
      max: [11, 13],
      plane: { origin: [20, 15, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
    });
    doc = withNode(doc, {
      kind: 'revolve',
      sketch: 2,
      axis: 'y',
      origin: [0, 0],
      angle: 360,
      op,
      target: { node: 1, side: 'solid' },
    });

    const leaves = leafBodies(doc.nodes);
    assert.deepEqual(leaves, [{ node: 3, side: 'solid' }], `op=${op}: expected only revolve leaf body`);

    const ev = evaluateDoc(doc, 1);
    assert.ok(ev.ok, ev.ok ? '' : `op=${op}: ${ev.error.detail}`);
    assert.equal(ev.bodies.length, 1, `op=${op}: expected 1 output body, got ${ev.bodies.length}`);
    // Ring volume: 2*pi * r_c * A = 2*pi * 8 * 36 = 576*pi ≈ 1809.557
    const ringVol = 2 * Math.PI * 8 * 36;
    const expectedVol = op === 'cut' ? 24000 - ringVol : op === 'join' ? 24000 : ringVol;
    assert.ok(
      Math.abs(ev.bodies[0].volume - expectedVol) < 15,
      `op=${op}: expected vol ~${expectedVol.toFixed(1)}, got ${ev.bodies[0].volume.toFixed(1)}`,
    );
  }
});

test('#5461 spliceRolledBackSuffix & renumber remap mirror.planeRef, curve-body-pattern.path, revolve.target, and bearing.housingRef.body', () => {
  // 1. mirror.planeRef shifts when inserting a hole before the offset-plane and mirror
  let docMirror: StudioDoc = rectanglePart(20, 20, 10);
  docMirror = withNode(docMirror, {
    kind: 'offset-plane',
    source: { kind: 'plane', plane: { origin: [0, 0, 0], normal: [1, 0, 0], xAxis: [0, 1, 0] } },
    offset: 25,
  });
  docMirror = withNode(docMirror, { kind: 'mirror', parent: { node: 1, side: 'solid' }, planeRef: 2, keep: true });
  const rolledM = prefixDoc(docMirror, 2);
  const insertedM = withNode(rolledM, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [10, 10], radius: 3 });
  const splicedM = spliceRolledBackSuffix(docMirror, insertedM, 2);
  assert.ok(splicedM);
  const mirrorNode = splicedM.nodes[4];
  assert.equal(mirrorNode.kind, 'mirror');
  assert.equal(mirrorNode.planeRef, 3);
  assert.equal(mirrorNode.parent.node, 2);
  const evM = evaluateDoc(splicedM, 1);
  assert.ok(evM.ok, evM.ok ? '' : `mirror splice failed: ${evM.error.detail}`);

  // 2. revolve.target shifts when inserting an offset-plane before a boolean revolve
  let docRev: StudioDoc = rectanglePart(40, 30, 20);
  docRev = withNode(docRev, {
    kind: 'sketch',
    profile: 'rectangle',
    min: [5, 7],
    max: [11, 13],
    plane: { origin: [20, 15, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
  });
  docRev = withNode(docRev, {
    kind: 'revolve',
    sketch: 2,
    axis: 'y',
    origin: [0, 0],
    angle: 360,
    op: 'cut',
    target: { node: 1, side: 'solid' },
  });
  // Insert offset-plane at marker = 1 (after sketch 0, before extrude 1)
  const rolledR = prefixDoc(docRev, 1);
  const insertedR = withNode(rolledR, {
    kind: 'offset-plane',
    source: { kind: 'plane', plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
    offset: 5,
  });
  const splicedR = spliceRolledBackSuffix(docRev, insertedR, 1);
  assert.ok(splicedR);
  const revNode = splicedR.nodes[4];
  assert.equal(revNode.kind, 'revolve');
  assert.equal(revNode.sketch, 3);
  assert.deepEqual(revNode.target, { node: 2, side: 'solid' });
  const evR = evaluateDoc(splicedR, 1);
  assert.ok(evR.ok, evR.ok ? '' : `revolve splice failed: ${evR.error.detail}`);

  // 3. curve-body-pattern.path (sketch, skeleton, body.node) remapped cleanly
  const shift = (i: number) => i + 1;
  const cbpSketch = renumber({
    kind: 'curve-body-pattern',
    parent: { node: 1, side: 'solid' },
    path: { sketch: 2 },
    spacingMode: 'count',
    count: 3,
    orientation: 'keep-orientation',
  }, shift);
  assert.equal(cbpSketch.kind, 'curve-body-pattern');
  assert.deepEqual(cbpSketch.path, { sketch: 3 });
  assert.equal(cbpSketch.parent.node, 2);

  const cbpSkel = renumber({
    kind: 'curve-body-pattern',
    parent: { node: 1, side: 'solid' },
    path: { skeleton: 2 },
    spacingMode: 'count',
    count: 3,
    orientation: 'keep-orientation',
  }, shift);
  assert.equal(cbpSkel.kind, 'curve-body-pattern');
  assert.deepEqual(cbpSkel.path, { skeleton: 3 });

  const cbpBody = renumber({
    kind: 'curve-body-pattern',
    parent: { node: 1, side: 'solid' },
    path: { body: { node: 3, side: 'solid' }, edges: ['e0'] },
    spacingMode: 'count',
    count: 3,
    orientation: 'keep-orientation',
  }, shift);
  assert.equal(cbpBody.kind, 'curve-body-pattern');
  assert.deepEqual(cbpBody.path, { body: { node: 4, side: 'solid' }, edges: ['e0'] });

  // 4. bearing.housingRef.body.node remapped when BodyRef-shaped, while string body key is preserved
  const bearingObjRef = renumber({
    kind: 'bearing',
    row: '6204',
    shaft: 0,
    step: 1,
    against: 'start',
    housingRef: { part: 'p1', body: { node: 2, side: 'solid' } } as unknown as { part: string; body: string },
  } as ModelNode, shift);
  assert.equal(bearingObjRef.kind, 'bearing');
  assert.equal(bearingObjRef.shaft, 1);
  assert.deepEqual(
    (bearingObjRef.housingRef as unknown as { part: string; body: { node: number; side: string } }).body,
    { node: 3, side: 'solid' },
  );

  const bearingStrRef = renumber({
    kind: 'bearing',
    row: '6204',
    shaft: 0,
    step: 1,
    against: 'start',
    housingRef: { part: 'p1', body: 'b2' },
  } as ModelNode, shift);
  assert.equal(bearingStrRef.kind, 'bearing');
  assert.equal(bearingStrRef.housingRef?.body, 'b2');
});
