import assert from 'node:assert/strict';
import test from 'node:test';
import { brepMassProperties, checkBrep } from '@barocss/cad';
import { editFields } from '../src/app/editFields';
import { deleteFeature } from '../src/chat/features';
import { emptyDoc, withNode, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc, partBreps } from '../src/engine/evaluate';

function slotSegments(length: number, height: number) {
  const r = height / 2;
  const half = length / 2 - r;
  return [
    { kind: 'line' as const, start: [-half, -r] as [number, number] },
    { kind: 'arc' as const, start: [half, -r] as [number, number], center: [half, 0] as [number, number], direction: 'ccw' as const },
    { kind: 'line' as const, start: [half, r] as [number, number] },
    { kind: 'arc' as const, start: [-half, r] as [number, number], center: [-half, 0] as [number, number], direction: 'ccw' as const },
  ];
}

function buildCarveWithEarlierBox(): StudioDoc {
  // Nodes:
  // 0: unrelated sketch (box)
  // 1: unrelated extrude (box)
  // 2: Front XZ slot (60x24)
  // 3: Side YZ rect (30x24)
  // 4: Top XY slot (60x30)
  // 5: carve-views referencing [2, 3, 4]
  let doc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [80, 0], max: [90, 10] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 10 });
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'loop',
    plane: { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
    segments: slotSegments(60, 24),
  });
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'rectangle',
    plane: { origin: [0, 0, 0], normal: [1, 0, 0], xAxis: [0, 1, 0] },
    min: [-15, -12],
    max: [15, 12],
  });
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'loop',
    plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
    segments: slotSegments(60, 30),
  });
  doc = withNode(doc, {
    kind: 'carve-views',
    views: [2, 3, 4],
  });
  return doc;
}

test('#3573 (1): deleteFeature remaps carve-views.views[] cleanly when an earlier node is deleted', () => {
  const doc = buildCarveWithEarlierBox();
  const initialEval = evaluateDoc(doc, 1);
  assert.equal(initialEval.ok, true, initialEval.ok ? '' : initialEval.error.detail);
  assert.equal(initialEval.bodies.length, 2);

  // Deleting node 1 (the unrelated box extrude) also removes its exclusive sketch (node 0),
  // shifting carve-views from index 5 → 3 and remapping views [2, 3, 4] → [0, 1, 2]!
  const deleted = deleteFeature(doc, 1);
  assert.ok(!('error' in deleted), 'error' in deleted ? deleted.error : '');
  const nextDoc = deleted.doc;
  assert.equal(nextDoc.nodes.length, 4);
  const carveNode = nextDoc.nodes[3];
  assert.equal(carveNode.kind, 'carve-views');
  if (carveNode.kind !== 'carve-views') throw new Error('expected carve-views');
  assert.deepEqual(carveNode.views, [0, 1, 2], 'views[] indices must shift accurately after earlier deletion');

  const afterEval = evaluateDoc(nextDoc, 2);
  assert.equal(afterEval.ok, true, afterEval.ok ? '' : `${afterEval.error.title}: ${afterEval.error.detail ?? ''}`);
  assert.equal(afterEval.bodies.length, 1);
  const breps = partBreps(nextDoc);
  assert.equal(breps.length, 1);
  assert.equal(checkBrep(breps[0].brep, { strict: true }).valid, true);

  // Deleting a sketch referenced by carve-views is cleanly refused
  const refused = deleteFeature(nextDoc, 0);
  assert.ok('error' in refused, 'must refuse deleting a sketch still used by carve-views');
});

test('#3573 (2): editFields on carve-views accepts decimal softFilletRadius (0.8, 1.5, 2.5) and rebuilds filleted solid', () => {
  let doc = withNode(emptyDoc(), {
    kind: 'sketch',
    profile: 'loop',
    plane: { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
    segments: slotSegments(60, 24),
  });
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'rectangle',
    plane: { origin: [0, 0, 0], normal: [1, 0, 0], xAxis: [0, 1, 0] },
    min: [-15, -12],
    max: [15, 12],
  });
  doc = withNode(doc, {
    kind: 'carve-views',
    views: [0, 1],
  });

  const crispBreps = partBreps(doc);
  assert.equal(crispBreps.length, 1);
  const crispVol = brepMassProperties(crispBreps[0].brep, 1).volume;
  const crispFaces = crispBreps[0].brep.faces.length;

  const fields = editFields(doc.nodes, 2);
  const radiusField = fields.find(f => f.key === 'softFilletRadius');
  assert.ok(radiusField && radiusField.kind === 'number', 'expected numeric softFilletRadius edit field');
  assert.equal(radiusField.get(doc.nodes), 0);

  // Decimal values (0.8, 1.5, 2.5) must be accepted (previously silently ignored by integerRange!)
  let prevVol = crispVol;
  for (const r of [0.8, 1.5, 2.5]) {
    const updatedNodes = radiusField.set(doc.nodes, r);
    const updatedNode = updatedNodes[2];
    assert.equal(updatedNode.kind, 'carve-views');
    if (updatedNode.kind !== 'carve-views') throw new Error('expected carve-views');
    assert.equal(updatedNode.softFilletRadius, r, `decimal softFilletRadius ${r} must be stored`);

    const updatedDoc: StudioDoc = { ...doc, nodes: updatedNodes };
    const ev = evaluateDoc(updatedDoc, 3);
    assert.equal(ev.ok, true, ev.ok ? '' : ev.error.detail);
    const breps = partBreps(updatedDoc);
    assert.equal(checkBrep(breps[0].brep, { strict: true }).valid, true);
    const vol = brepMassProperties(breps[0].brep, 1).volume;
    assert.ok(breps[0].brep.faces.length > crispFaces, `R=${r} must increase face count`);
    assert.ok(vol < prevVol - 1, `R=${r} must strictly reduce volume (${vol.toFixed(2)} < ${prevVol.toFixed(2)})`);
    prevVol = vol;
  }

  // Setting back to 0 deletes softFilletRadius cleanly; out-of-range values are rejected
  const cleared = radiusField.set(radiusField.set(doc.nodes, 1.5), 0);
  assert.equal((cleared[2] as Extract<typeof cleared[2], { kind: 'carve-views' }>).softFilletRadius, undefined);
  const negIgnored = radiusField.set(doc.nodes, -1);
  assert.equal((negIgnored[2] as Extract<typeof negIgnored[2], { kind: 'carve-views' }>).softFilletRadius, undefined);
});
