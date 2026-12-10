import test from 'node:test';
import assert from 'node:assert/strict';
import { commands, type Ctx } from '../src/app/commands';
import { editFields } from '../src/app/editFields';
import { emptyDoc } from '../src/doc';
import { evaluateDoc } from '../src/engine/evaluate';
import { readStudioDoc } from '../src/engine/migrate';

function emptyCtx(): Ctx {
  return {
    doc: emptyDoc(),
    bodies: [],
    selection: { bodies: [], faces: [], edges: [] },
  };
}

test('Parts -> Hardware -> Star Knob builds 5-lobe DIN 6336 grip, 3D handles, .bcad round-trip, and live Inspector (#2820)', () => {
  const cmd = commands.find(c => c.id === 'lobed-knob');
  assert.ok(cmd, 'expected lobed-knob command');

  const ctx = emptyCtx();
  assert.equal(cmd.available(ctx).ok, true);

  const defs = cmd.defaults!(ctx);
  assert.equal(defs.outerDiameter, 48);
  assert.equal(defs.lobeCount, 5);
  assert.equal(defs.pocketSide, 'top');

  const handles = cmd.handles!(ctx, defs);
  assert.equal(handles.length, 4, 'expected 4 interactive 3D handles');
  assert.deepEqual(handles.map(h => h.key), ['x', 'outerDiameter', 'gripHeight', 'hubDiameter']);

  const doc = cmd.build!(ctx, defs);
  assert.equal(doc.nodes.at(-1)?.kind, 'lobed-knob');
  const ev1 = evaluateDoc(doc);
  assert.equal(ev1.ok, true);
  assert.equal(ev1.bodies.length, 1);

  const parsed = readStudioDoc(JSON.stringify(doc));
  assert.ok('doc' in parsed, 'expected valid .bcad round-trip');
  assert.equal(parsed.doc.nodes.at(-1)?.kind, 'lobed-knob');

  // Edit live via History Inspector: switch to 6-lobe bottom-pocket knob
  const fields = editFields(doc.nodes, 0);
  const lobeField = fields.find(f => f.key === 'lobeCount');
  assert.ok(lobeField && lobeField.kind === 'number');
  const nextNodes = lobeField.set(doc.nodes, 6);
  const pocketField = editFields(nextNodes, 0).find(f => f.key === 'pocketSide');
  assert.ok(pocketField && pocketField.kind === 'choice');
  const editedDoc = { ...doc, nodes: pocketField.set(nextNodes, 'bottom') };

  const ev2 = evaluateDoc(editedDoc);
  assert.equal(ev2.ok, true);
  assert.equal(ev2.bodies.length, 1);
});
