import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, massPropertiesOf } from '@barocss/cad';
import { emptyDoc, featureLabel, withNode, type StudioDoc } from '../src/engine/doc';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';
import { readStudioDoc } from '../src/engine/migrate';
import { evaluateDoc } from '../src/engine/evaluate';
import { partSnapshot } from '../src/engine/part';
import { flattenAssembly } from '../src/engine/flatten';

function splitFaceDoc(): StudioDoc {
  let doc = emptyDoc();
  doc = withNode(doc, { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 10 });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 22 });
  doc = withNode(doc, { kind: 'split-face', parent: { node: 1, side: 'solid' }, face: 'n1.side0#1', pull: [1, 0, 0] });
  return doc;
}

test('split-face survives Save/Open (.bcad), Undo/Redo, strict B-Rep check, label, and assembly flatten', async () => {
  const original = splitFaceDoc();
  const eval1 = evaluateDoc(original, 1);
  assert.equal(eval1.ok, true);
  assert.equal(eval1.bodies.length, 1);
  const snap1 = partSnapshot(original);
  assert.equal(checkBrep(snap1.outputs[0].brep, { strict: true }).valid, true);
  assert.equal(snap1.outputs[0].brep.faces.length, 5);
  const vol1 = massPropertiesOf(snap1.outputs[0]).volume;
  assert.equal(featureLabel(original.nodes[2], 2, original.nodes), 'Split face');

  // Direct JSON readStudioDoc + binary/container Save/Open round-trip
  const parsed = readStudioDoc(JSON.stringify(original));
  assert.ok('doc' in parsed, 'error' in parsed ? parsed.error : '');
  const opened = await readStudioFile(encodeStudioFile(original));
  assert.ok('doc' in opened, 'error' in opened ? opened.error : '');
  assert.deepEqual(opened.doc.nodes, original.nodes);

  const evalOpened = evaluateDoc(opened.doc, 2);
  assert.equal(evalOpened.ok, true);
  const snapOpened = partSnapshot(opened.doc);
  assert.equal(checkBrep(snapOpened.outputs[0].brep, { strict: true }).valid, true);
  assert.equal(massPropertiesOf(snapOpened.outputs[0]).volume, vol1);

  // Undo (remove split-face) and Redo (restore split-face)
  const undone: StudioDoc = { ...original, nodes: original.nodes.slice(0, 2), outputs: { b1: { node: 1, side: 'solid' } } };
  const snapUndone = partSnapshot(undone);
  assert.equal(snapUndone.outputs[0].brep.faces.length, 4);
  const redone = withNode(undone, original.nodes[2]);
  const snapRedone = partSnapshot(redone);
  assert.equal(checkBrep(snapRedone.outputs[0].brep, { strict: true }).valid, true);
  assert.equal(snapRedone.outputs[0].brep.faces.length, 5);
  assert.equal(massPropertiesOf(snapRedone.outputs[0]).volume, vol1);

  // Assembly flatten preserves shifted parent and renamed face reference
  const host = withNode(withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10, 10] }), { kind: 'extrude', sketch: 0, height: 5 });
  const flat = flattenAssembly({ ...host, instances: [{ id: 'p1', name: 'splitCyl', doc: original, position: [30, 0, 0], rotation: [0, 0, 0] }] });
  const flatSplit = flat.nodes.find(n => n.kind === 'split-face');
  assert.ok(flatSplit && flatSplit.kind === 'split-face');
  assert.equal(flatSplit.parent.node, 3);
  assert.equal(flatSplit.face, 'n3.side0#1');
  const flatEval = evaluateDoc(flat, 3);
  assert.equal(flatEval.ok, true);
});

test('readStudioDoc refuses malformed split-face nodes cleanly', () => {
  const base = splitFaceDoc();
  const badFace = { ...base, nodes: base.nodes.map((n, i) => i === 2 ? { ...n, face: '' } : n) };
  assert.ok('error' in readStudioDoc(JSON.stringify(badFace)));
  const zeroPull = { ...base, nodes: base.nodes.map((n, i) => i === 2 ? { ...n, pull: [0, 0, 0] } : n) };
  assert.ok('error' in readStudioDoc(JSON.stringify(zeroPull)));
  const badNames = { ...base, nodes: base.nodes.map((n, i) => i === 2 ? { ...n, names: ['ok', ''] } : n) };
  assert.ok('error' in readStudioDoc(JSON.stringify(badNames)));
});
