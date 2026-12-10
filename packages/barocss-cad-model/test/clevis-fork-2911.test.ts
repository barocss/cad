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

test('Parts -> Hardware -> Clevis Fork builds DIN 71752 yoke, 5 handles, .bcad round-trip & male stud edit (#2911)', () => {
  const cmd = commands.find(c => c.id === 'clevis-fork');
  assert.ok(cmd, 'clevis-fork command must be registered');
  const ctx = emptyCtx();
  assert.equal(cmd.available(ctx).ok, true);

  const defaults = cmd.defaults!(ctx);
  const handles = cmd.handles!(ctx, defaults);
  assert.equal(handles.length, 5, 'expected puck + 4 blue drag arrows');
  assert.deepEqual(handles.map(h => h.key), ['x', 'forkLength', 'forkWidth', 'forkHeight', 'shankLength']);

  const doc: StudioDoc = cmd.build!(ctx, defaults);
  assert.equal(doc.nodes[0]?.kind, 'clevis-fork');
  const eval1 = evaluateDoc(doc);
  assert.equal(eval1.ok, true, eval1.ok ? '' : eval1.error.title);
  assert.equal(eval1.bodies.length, 1);
  assert.equal(featureLabel(doc.nodes[0]!, doc.nodes), 'Clevis Fork 10×22 · Ø10');

  const reopened = readStudioDoc(JSON.stringify(doc));
  assert.ok('doc' in reopened, 'expected clean .bcad readback');
  assert.equal(reopened.doc.nodes[0]?.kind, 'clevis-fork');

  const fields = editFields(doc.nodes, 0);
  const rodBoreField = fields.find(f => f.key === 'rodBoreDiameter');
  const pinBoreField = fields.find(f => f.key === 'pinBoreDiameter');
  assert.ok(rodBoreField && rodBoreField.kind === 'number', 'expected rodBoreDiameter number field');
  assert.ok(pinBoreField && pinBoreField.kind === 'number', 'expected pinBoreDiameter number field');

  let editedNodes = rodBoreField.set(doc.nodes, 0);
  editedNodes = pinBoreField.set(editedNodes, 8);
  const editedDoc: StudioDoc = { ...doc, nodes: editedNodes };
  const eval2 = evaluateDoc(editedDoc);
  assert.equal(eval2.ok, true, eval2.ok ? '' : eval2.error.title);
  assert.equal(eval2.bodies.length, 1);
  assert.equal(featureLabel(editedDoc.nodes[0]!, editedDoc.nodes), 'Clevis Fork 10×22 · Ø8');
});
