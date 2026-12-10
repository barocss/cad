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

test('Parts -> Hardware -> T-Slot Nut builds DIN 508 nut, 5 handles, .bcad round-trip & Extrusion live edit (#2868)', () => {
  const cmd = commands.find(c => c.id === 't-slot-nut');
  assert.ok(cmd, 't-slot-nut command must be registered');
  const ctx = emptyCtx();
  assert.equal(cmd.available(ctx).ok, true);

  const defaults = cmd.defaults!(ctx);
  const handles = cmd.handles!(ctx, defaults);
  assert.equal(handles.length, 5, 'expected puck + 4 blue drag arrows');
  assert.deepEqual(handles.map(h => h.key), ['x', 'flangeWidth', 'length', 'neckHeight', 'boreDiameter']);

  const doc: StudioDoc = cmd.build!(ctx, defaults);
  assert.equal(doc.nodes[0]?.kind, 't-slot-nut');
  const eval1 = evaluateDoc(doc);
  assert.equal(eval1.ok, true, eval1.ok ? '' : eval1.error.title);
  assert.equal(eval1.bodies.length, 1);
  assert.match(featureLabel(doc.nodes[0]!, doc.nodes), /^DIN 508 T-nut 28×28$/);

  const reopened = readStudioDoc(JSON.stringify(doc));
  assert.ok('doc' in reopened, 'expected clean .bcad readback');
  assert.equal(reopened.doc.nodes[0]?.kind, 't-slot-nut');

  const fields = editFields(doc.nodes, 0);
  const styleField = fields.find(f => f.key === 'style');
  const depthField = fields.find(f => f.key === 'boreDepth');
  assert.ok(styleField && styleField.kind === 'choice', 'expected style choice field');
  assert.ok(depthField && depthField.kind === 'number', 'expected boreDepth number field');

  let editedNodes = styleField.set(doc.nodes, 'extrusion');
  editedNodes = depthField.set(editedNodes, 9);
  const editedDoc: StudioDoc = { ...doc, nodes: editedNodes };
  const eval2 = evaluateDoc(editedDoc);
  assert.equal(eval2.ok, true, eval2.ok ? '' : eval2.error.title);
  assert.equal(eval2.bodies.length, 1);
  assert.match(featureLabel(editedDoc.nodes[0]!, editedDoc.nodes), /^Extrusion T-nut 28×28$/);
});
