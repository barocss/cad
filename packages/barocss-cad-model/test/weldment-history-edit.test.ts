import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc, withNode, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc } from '../src/engine/evaluate';
import { editFields } from '../src/app/editFields';

function tableFrameDoc(): StudioDoc {
  const doc = emptyDoc();
  return withNode(doc, {
    kind: 'frame',
    points: [
      [0, 0, 0], [600, 0, 0], [600, 400, 0], [0, 400, 0],
      [0, 0, 700], [600, 0, 700], [600, 400, 700], [0, 400, 700],
    ],
    segments: [
      [0, 4], [1, 5], [2, 6], [3, 7],
      [4, 5], [5, 6], [6, 7], [7, 4],
    ],
    section: { kind: 'rect-tube', width: 40, height: 40, wall: 3, outerRadius: 6, innerRadius: 3 },
  });
}

test('Gusset exposes editable History fields (legs, thickness, clip, offset) and rebuilds valid geometry', () => {
  const base = tableFrameDoc();
  const doc = withNode(base, {
    kind: 'gusset',
    frame: 0,
    point: 4,
    members: [0, 4],
    legs: [100, 100],
    thickness: 5,
    clip: 10,
  });
  const ev0 = evaluateDoc(doc, doc.nodes.length);
  assert.ok(ev0.ok, ev0.ok ? '' : `${ev0.error.title}: ${ev0.error.detail}`);

  const fields = editFields(doc.nodes, 1);
  const keys = fields.map(f => f.key);
  assert.deepEqual(keys, ['l1', 'l2', 'thickness', 'clip', 'offset']);

  const tField = fields.find(f => f.key === 'thickness')!;
  assert.equal(tField.kind, 'number');
  assert.equal(tField.get(doc.nodes), 5);

  const l1Field = fields.find(f => f.key === 'l1')!;
  assert.equal(l1Field.kind, 'number');
  const clipField = fields.find(f => f.key === 'clip')!;
  assert.equal(clipField.kind, 'number');

  let nodes = tField.set(doc.nodes, 8);
  nodes = l1Field.set(nodes, 120);
  nodes = clipField.set(nodes, 0);
  const edited: StudioDoc = { ...doc, nodes };

  const node = edited.nodes[1];
  assert.equal(node.kind, 'gusset');
  assert.equal(node.thickness, 8);
  assert.deepEqual(node.legs, [120, 100]);
  assert.equal(node.clip, undefined);

  const ev1 = evaluateDoc(edited, edited.nodes.length);
  assert.ok(ev1.ok, ev1.ok ? '' : `${ev1.error.title}: ${ev1.error.detail}`);
});

test('End cap exposes editable History fields (end, fit, thickness) and rebuilds valid geometry', () => {
  const base = tableFrameDoc();
  const doc = withNode(base, {
    kind: 'end-cap',
    frame: 0,
    member: 0,
    end: 'start',
    fit: 'over',
    thickness: 4,
  });
  const ev0 = evaluateDoc(doc, doc.nodes.length);
  assert.ok(ev0.ok, ev0.ok ? '' : `${ev0.error.title}: ${ev0.error.detail}`);

  const fields = editFields(doc.nodes, 1);
  assert.deepEqual(fields.map(f => f.key), ['end', 'fit', 'thickness']);

  const fitField = fields.find(f => f.key === 'fit')!;
  assert.equal(fitField.kind, 'choice');
  assert.equal(fitField.get(doc.nodes), 'over');

  const tField = fields.find(f => f.key === 'thickness')!;
  assert.equal(tField.kind, 'number');
  assert.equal(tField.get(doc.nodes), 4);

  let nodes = fitField.set(doc.nodes, 'inset');
  nodes = tField.set(nodes, 6);
  const edited: StudioDoc = { ...doc, nodes };

  const node = edited.nodes[1];
  assert.equal(node.kind, 'end-cap');
  assert.equal(node.fit, 'inset');
  assert.equal(node.thickness, 6);

  const ev1 = evaluateDoc(edited, edited.nodes.length);
  assert.ok(ev1.ok, ev1.ok ? '' : `${ev1.error.title}: ${ev1.error.detail}`);
});
