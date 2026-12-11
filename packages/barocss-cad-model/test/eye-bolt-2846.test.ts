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

test('Parts -> Hardware -> Eye Bolt builds DIN 580 bolt, 4 handles, .bcad round-trip & DIN 582 Eye Nut live edit (#2846)', () => {
  const cmd = commands.find(c => c.id === 'eye-bolt');
  assert.ok(cmd, 'expected eye-bolt command');

  const ctx = emptyCtx();
  assert.equal(cmd.available(ctx).ok, true);

  const defs = cmd.defaults!(ctx);
  assert.equal(defs.style, 'bolt');
  assert.equal(defs.eyeInnerDiameter, 28);
  assert.equal(defs.shankLength, 22);

  const handles = cmd.handles!(ctx, defs);
  assert.equal(handles.length, 4, 'expected 4 interactive 3D handles');
  assert.deepEqual(handles.map(h => h.key), ['x', 'eyeInnerDiameter', 'ringDiameter', 'shankLength']);

  const doc = cmd.build!(ctx, defs);
  assert.equal(doc.nodes.at(-1)?.kind, 'eye-bolt');
  const ev1 = evaluateDoc(doc);
  assert.equal(ev1.ok, true);
  assert.equal(ev1.bodies.length, 1);

  const parsed = readStudioDoc(JSON.stringify(doc));
  assert.ok('doc' in parsed, 'expected valid .bcad round-trip');
  assert.equal(parsed.doc.nodes.at(-1)?.kind, 'eye-bolt');

  // Switch live via History Inspector from DIN 580 Eye Bolt to DIN 582 Eye Nut
  const styleField = editFields(doc.nodes, 0).find(f => f.key === 'style');
  assert.ok(styleField && styleField.kind === 'choice');
  const nextNodes = styleField.set(doc.nodes, 'nut');
  const ev2 = evaluateDoc({ ...doc, nodes: nextNodes });
  assert.equal(ev2.ok, true);
  assert.equal(ev2.bodies.length, 1);
});
