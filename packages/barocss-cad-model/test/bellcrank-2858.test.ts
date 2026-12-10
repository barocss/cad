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

test('Parts -> Mechanisms -> Bellcrank builds 90° L-bellcrank, 4 3D handles, .bcad round-trip, and live slotted 180° Inspector edit (#2858)', () => {
  const cmd = commands.find(c => c.id === 'bellcrank');
  assert.ok(cmd, 'expected bellcrank command');

  const ctx = emptyCtx();
  assert.equal(cmd.available(ctx).ok, true);

  const defs = cmd.defaults!(ctx);
  assert.equal(defs.armAngle, 90);
  assert.equal(defs.arm1Length, 55);
  assert.equal(defs.arm2Length, 45);

  const handles = cmd.handles!(ctx, defs);
  assert.equal(handles.length, 4, 'expected 4 interactive 3D handles');
  assert.deepEqual(handles.map(h => h.key), ['x', 'arm1Length', 'arm2Length', 'hubHeight']);

  const doc = cmd.build!(ctx, defs);
  assert.equal(doc.nodes.at(-1)?.kind, 'bellcrank');
  const ev1 = evaluateDoc(doc);
  assert.equal(ev1.error, undefined);
  assert.equal(ev1.bodies.length, 1);

  const parsed = readStudioDoc(JSON.stringify(doc));
  assert.ok('doc' in parsed, 'expected valid .bcad round-trip');
  assert.equal(parsed.doc.nodes.at(-1)?.kind, 'bellcrank');

  // Edit live via History Inspector: switch to 180° flush rocker lever with adjustment slot
  const fields = editFields(doc.nodes, 0);
  const angleField = fields.find(f => f.key === 'armAngle');
  assert.ok(angleField && angleField.kind === 'number');
  let nodes = angleField.set(doc.nodes, 180);
  const hubField = editFields(nodes, 0).find(f => f.key === 'hubHeight');
  assert.ok(hubField && hubField.kind === 'number');
  nodes = hubField.set(nodes, 0);
  const slotField = editFields(nodes, 0).find(f => f.key === 'slotLength');
  assert.ok(slotField && slotField.kind === 'number');
  nodes = slotField.set(nodes, 18);

  const ev2 = evaluateDoc({ ...doc, nodes });
  assert.equal(ev2.error, undefined);
  assert.equal(ev2.bodies.length, 1);
});
