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

test('Parts -> Mechanisms -> Jaw Coupling builds 3-jaw hub, 5 handles, .bcad round-trip & 4-jaw History edit (#2925)', () => {
  const cmd = commands.find(c => c.id === 'jaw-coupling');
  assert.ok(cmd, 'jaw-coupling command must be registered');
  const ctx = emptyCtx();
  assert.equal(cmd.available(ctx).ok, true);

  const defaults = cmd.defaults!(ctx);
  const handles = cmd.handles!(ctx, defaults);
  assert.equal(handles.length, 5, 'expected puck + 4 blue drag arrows');
  assert.deepEqual(handles.map(h => h.key), ['x', 'outerDiameter', 'hubLength', 'jawHeight', 'boreDiameter']);

  const doc: StudioDoc = cmd.build!(ctx, defaults);
  assert.equal(doc.nodes[0]?.kind, 'jaw-coupling');
  const eval1 = evaluateDoc(doc);
  assert.equal(eval1.ok, true, eval1.ok ? '' : eval1.error.title);
  assert.equal(eval1.bodies.length, 1);
  assert.equal(featureLabel(doc.nodes[0]!, doc.nodes), 'Jaw Coupling 3J · Ø40');

  const reopened = readStudioDoc(JSON.stringify(doc));
  assert.ok('doc' in reopened, 'expected clean .bcad readback');
  assert.equal(reopened.doc.nodes[0]?.kind, 'jaw-coupling');

  const fields = editFields(doc.nodes, 0);
  const countField = fields.find(f => f.key === 'jawCount');
  assert.ok(countField && countField.kind === 'number', 'expected jawCount number field');
  assert.deepEqual(countField.integerRange, { min: 2, max: 6 });
  const fillRatioField = fields.find(f => f.key === 'jawFillRatio');
  assert.ok(fillRatioField && fillRatioField.kind === 'number', 'expected jawFillRatio number field');
  assert.equal(fillRatioField.integerRange, undefined, 'decimal jawFillRatio must not show whole-number integerRange');

  const editedNodes = countField.set(doc.nodes, 4);
  const editedDoc: StudioDoc = { ...doc, nodes: editedNodes };
  const eval2 = evaluateDoc(editedDoc);
  assert.equal(eval2.ok, true, eval2.ok ? '' : eval2.error.title);
  assert.equal(eval2.bodies.length, 1);
  assert.equal(featureLabel(editedDoc.nodes[0]!, editedDoc.nodes), 'Jaw Coupling 4J · Ø40');
});
