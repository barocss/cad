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

test('Frames -> Connections -> Corner Bracket builds twin-side 4040 bracket, 5 handles, .bcad round-trip & center-rib edit (#2936)', () => {
  const cmd = commands.find(c => c.id === 'frame-corner-bracket');
  assert.ok(cmd, 'frame-corner-bracket command must be registered');
  const ctx = emptyCtx();
  assert.equal(cmd.available(ctx).ok, true);

  const defaults = cmd.defaults!(ctx);
  const handles = cmd.handles!(ctx, defaults);
  assert.equal(handles.length, 5, 'expected puck + 4 blue drag arrows');
  assert.deepEqual(handles.map(h => h.key), ['x', 'legLength', 'legHeight', 'width', 'wallThickness']);

  const doc: StudioDoc = cmd.build!(ctx, defaults);
  assert.equal(doc.nodes[0]?.kind, 'frame-corner-bracket');
  const eval1 = evaluateDoc(doc);
  assert.equal(eval1.ok, true, eval1.ok ? '' : eval1.error.title);
  assert.equal(eval1.bodies.length, 1);
  assert.equal(featureLabel(doc.nodes[0]!, doc.nodes), 'Corner Bracket 40×40 · W36');

  const reopened = readStudioDoc(JSON.stringify(doc));
  assert.ok('doc' in reopened, 'expected clean .bcad readback');
  assert.equal(reopened.doc.nodes[0]?.kind, 'frame-corner-bracket');

  const fields = editFields(doc.nodes, 0);
  const styleField = fields.find(f => f.key === 'gussetStyle');
  const widthField = fields.find(f => f.key === 'width');
  const boltField = fields.find(f => f.key === 'boltDiameter');
  assert.ok(styleField && styleField.kind === 'choice', 'expected gussetStyle choice field');
  assert.ok(widthField && widthField.kind === 'number', 'expected width number field');
  assert.ok(boltField && boltField.kind === 'number', 'expected boltDiameter number field');

  let editedNodes = styleField.set(doc.nodes, 'center');
  editedNodes = widthField.set(editedNodes, 44);
  editedNodes = boltField.set(editedNodes, 6.6);
  const editedDoc: StudioDoc = { ...doc, nodes: editedNodes };
  const eval2 = evaluateDoc(editedDoc);
  assert.equal(eval2.ok, true, eval2.ok ? '' : eval2.error.title);
  assert.equal(eval2.bodies.length, 1);
  assert.equal(featureLabel(editedDoc.nodes[0]!, editedDoc.nodes), 'Corner Bracket 40×40 · W44');
});
