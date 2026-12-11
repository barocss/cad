import test from 'node:test';
import assert from 'node:assert/strict';
import { prefixDoc, rectanglePart, spliceRolledBackSuffix, withNode, type StudioDoc } from '../src/engine/doc';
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
