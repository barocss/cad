import assert from 'node:assert/strict';
import test from 'node:test';
import { commands, type Ctx } from '../src/app/commands';
import { editFields } from '../src/app/editFields';
import { emptyDoc, type StudioDoc } from '../src/doc';
import { featureLabel } from '../src/doc/labels';
import { evaluateDoc } from '../src/engine/evaluate';
import { readStudioDoc } from '../src/engine/migrate';

function emptyCtx(): Ctx {
  return {
    doc: emptyDoc(),
    bodies: [],
    selection: { bodies: [], faces: [], edges: [] },
  };
}

test('Parts -> Hardware -> Pillow Block builds UCP housing, 5 handles, .bcad round-trip & History edit (#2930)', () => {
  const cmd = commands.find(c => c.id === 'pillow-block');
  assert.ok(cmd, 'pillow-block command must be registered');
  const ctx = emptyCtx();
  assert.equal(cmd.available(ctx).ok, true);

  const defaults = cmd.defaults!(ctx);
  const handles = cmd.handles!(ctx, defaults);
  assert.equal(handles.length, 5, 'expected puck + 4 blue drag arrows');
  assert.deepEqual(handles.map(h => h.key), ['x', 'baseLength', 'centerHeight', 'housingWidth', 'boreDiameter']);

  const doc: StudioDoc = cmd.build!(ctx, defaults);
  assert.equal(doc.nodes[0]?.kind, 'pillow-block');
  const eval1 = evaluateDoc(doc);
  assert.equal(eval1.ok, true, eval1.ok ? '' : eval1.error.title);
  assert.equal(eval1.bodies.length, 1);
  assert.equal(featureLabel(doc.nodes[0]!, doc.nodes), 'Pillow Block Ø20 · H33');

  const reopened = readStudioDoc(JSON.stringify(doc));
  assert.ok('doc' in reopened, 'expected clean .bcad readback');
  assert.equal(reopened.doc.nodes[0]?.kind, 'pillow-block');

  const fields = editFields(doc.nodes, 0);
  const boreField = fields.find(f => f.key === 'boreDiameter');
  const slotField = fields.find(f => f.key === 'boltSlotLength');
  const bossField = fields.find(f => f.key === 'greaseBossHeight');
  assert.ok(boreField && boreField.kind === 'number', 'expected boreDiameter number field');
  assert.ok(slotField && slotField.kind === 'number', 'expected boltSlotLength number field');
  assert.ok(bossField && bossField.kind === 'number', 'expected greaseBossHeight number field');

  let editedNodes = boreField.set(doc.nodes, 24);
  editedNodes = slotField.set(editedNodes, 0);
  editedNodes = bossField.set(editedNodes, 0);
  const editedDoc: StudioDoc = { ...doc, nodes: editedNodes };
  const eval2 = evaluateDoc(editedDoc);
  assert.equal(eval2.ok, true, eval2.ok ? '' : eval2.error.title);
  assert.equal(eval2.bodies.length, 1);
  assert.equal(featureLabel(editedDoc.nodes[0]!, editedDoc.nodes), 'Pillow Block Ø24 · H33');
});
