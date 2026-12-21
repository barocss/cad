import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateDoc, type BodyResult } from '../src/engine/evaluate';
import { emptyDoc, rectanglePart, withNode, type StudioDoc } from '../src/engine/doc';
import { bodyName, lastFeature, lookKey, lookOf, rootOf, withLook } from '../src/app/bodies';
import { deleteFeature } from '../src/chat/features';
import { withSampleRows } from './person-file';

const bodiesOf = (doc: StudioDoc): BodyResult[] => { const r = evaluateDoc(doc, 1); assert.ok(r.ok); return r.bodies; };

test('a body’s look stays with it as features are added, and as features before it are deleted (A1.1b)', () => {
  let doc = rectanglePart(40, 20, 8);
  const [plate] = bodiesOf(doc);
  doc = withLook(doc, plate, { color: '#4a90d9', name: 'Base plate' });
  assert.deepEqual(doc.bodies, { b1: { color: '#4a90d9', name: 'Base plate' } });
  doc = withNode(doc, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [10, 10], radius: 3 });
  const [holed] = bodiesOf(doc);
  assert.equal(holed.key, 'b2');
  assert.equal(rootOf(doc.nodes, 2), 1);
  assert.equal(lookKey(doc.nodes, holed), 'b1');
  assert.deepEqual([lookOf(doc, holed).color, bodyName(doc, holed), lastFeature(doc, holed)], ['#4a90d9', 'Base plate', 'Hole Ø6']);
  // A box before the plate, then deleted: the look stays keyed by the plate's stable id (A1.1b), with the plate.
  let two = withNode(withNode(emptyDoc(), { kind: 'sketch', profile: 'circle', center: [80, 0], radius: 4 }), { kind: 'extrude', sketch: 0, height: 4 });
  two = withNode(withNode(two, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 20] }), { kind: 'extrude', sketch: 2, height: 8 });
  two = withLook(two, bodiesOf(two).find(b => b.key === 'b3')!, { color: '#4a90d9', name: 'Base plate' });
  const r = deleteFeature(two, 1);
  assert.ok(!('error' in r));
  assert.deepEqual(r.doc.bodies, { b3: { color: '#4a90d9', name: 'Base plate' } });
  const [kept] = bodiesOf(r.doc);
  assert.deepEqual([kept.key, bodyName(r.doc, kept)], ['b3', 'Base plate']);
  // Cleared fields go; an empty look leaves no entry.
  const plain = withLook(withLook(doc, holed, { color: undefined }), holed, { name: '' });
  assert.equal(plain.bodies, undefined);
});

test('a body’s steps: its features from first to last, a several-step shape as one', async () => {
  const { bodySteps } = await import('../src/app/bodies');
  const { commands } = await import('../src/app/commands');
  let doc = withNode(withNode(rectanglePart(40, 20, 8), { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [10, 10], radius: 3 }), { kind: 'translate', parent: { node: 2, side: 'solid' }, offset: [1, 0, 0] });
  assert.deepEqual(bodySteps(doc.nodes, 3), [1, 2, 3]);
  const f = commands.find(c => c.id === 'fastener')!, blank = { doc: { ...withSampleRows(doc), nodes: [] }, bodies: [], selection: { faces: [], edges: [], bodies: [] } };
  doc = f.build!(blank, { ...f.defaults!(blank), x: 0, y: 0, z: 0 });
  assert.deepEqual(bodySteps(doc.nodes, doc.nodes.length - 1), [doc.nodes.length - 1], 'a bolt is one step');

  // Joined boss extrude (union right-hand branch) appears in bodySteps and reflects edited height immediately.
  const { featureLabel } = await import('../src/doc/labels');
  let bossDoc = rectanglePart(40, 20, 8);
  bossDoc = withNode(bossDoc, { kind: 'sketch', profile: 'circle', center: [20, 10], radius: 6, plane: { origin: [0, 0, 8], normal: [0, 0, 1], xAxis: [1, 0, 0] } });
  bossDoc = withNode(bossDoc, { kind: 'extrude', sketch: 2, height: 14 });
  bossDoc = withNode(bossDoc, { kind: 'union', left: { node: 1, side: 'solid' }, right: { node: 3, side: 'solid' } });
  assert.deepEqual(bodySteps(bossDoc.nodes, 4), [1, 3, 4]);
  assert.deepEqual(bodySteps(bossDoc.nodes, 4).map(k => featureLabel(bossDoc.nodes[k], k, bossDoc.nodes)), ['Extrude 8', 'Cylinder 14', 'Union']);

  const editedNodes = bossDoc.nodes.map((n, k) => (k === 3 && n.kind === 'extrude' ? { ...n, height: 18 } : n));
  assert.deepEqual(bodySteps(editedNodes, 4).map(k => featureLabel(editedNodes[k], k, editedNodes)), ['Extrude 8', 'Cylinder 18', 'Union']);

  // Boolean subtract with keepTool: true leaves the separate tool solid out of the target body's step chain.
  const keepToolDoc = withNode(
    withNode(
      withNode(rectanglePart(40, 20, 8), { kind: 'sketch', profile: 'circle', center: [20, 10], radius: 4 }),
      { kind: 'extrude', sketch: 2, height: 12 },
    ),
    { kind: 'difference', parent: { node: 1, side: 'solid' }, tool: { node: 3, side: 'solid' }, keepTool: true },
  );
  assert.deepEqual(bodySteps(keepToolDoc.nodes, 4), [1, 4]);
});
