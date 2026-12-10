import test from 'node:test';
import assert from 'node:assert/strict';
import { commands, type Ctx } from '../src/app/commands';
import { editFields } from '../src/app/editFields';
import { emptyDoc } from '../src/doc';
import { withNode } from '../src/doc/graph';
import { evaluateDoc } from '../src/engine/evaluate';
import { readStudioDoc } from '../src/engine/migrate';

function plateTopCtx(): Ctx {
  let doc = emptyDoc();
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 12 });
  const ev = evaluateDoc(doc);
  assert.equal(ev.ok, true);
  const topIdx = ev.bodies[0].mesh.faces.findIndex(f => f.kind === 'plane' && f.normal[2] > 0.9);
  assert.ok(topIdx >= 0, 'expected top planar face');
  return {
    doc,
    bodies: ev.bodies,
    selection: { bodies: [], faces: [{ body: 0, face: topIdx }], edges: [] },
  };
}

test('Plastic -> Openings -> Captive Nut Trap builds drop-in hex pocket, 4 handles, .bcad round-trip & side-entry History edit (#2843)', () => {
  const cmd = commands.find(c => c.id === 'captive-nut-slot');
  assert.ok(cmd, 'expected captive-nut-slot command');

  const ctx = plateTopCtx();
  assert.equal(cmd.available(ctx).ok, true);

  const defs = cmd.defaults!(ctx);
  assert.equal(defs.entry, 'top');
  assert.equal(defs.acrossFlats, 8.2);
  assert.equal(defs.boltDiameter, 5.4);

  const handles = cmd.handles!(ctx, defs);
  assert.equal(handles.length, 4, 'expected 4 interactive 3D handles');
  assert.deepEqual(handles.map(h => h.key), ['x', 'acrossFlats', 'boltDiameter', 'nutDepth']);

  const doc = cmd.build!(ctx, defs);
  assert.equal(doc.nodes.at(-1)?.kind, 'captive-nut-slot');
  const ev1 = evaluateDoc(doc);
  assert.equal(ev1.ok, true);
  assert.equal(ev1.bodies.length, 1);

  const parsed = readStudioDoc(JSON.stringify(doc));
  assert.ok('doc' in parsed, 'expected valid .bcad round-trip');
  assert.equal(parsed.doc.nodes.at(-1)?.kind, 'captive-nut-slot');

  // Switch live via History Inspector to side-entry captive nut slide trap exiting right wall
  const idx = doc.nodes.length - 1;
  const entryField = editFields(doc.nodes, idx).find(f => f.key === 'entry');
  assert.ok(entryField && entryField.kind === 'choice');
  let nextNodes = entryField.set(doc.nodes, 'side');
  const lenField = editFields(nextNodes, idx).find(f => f.key === 'slotLength');
  assert.ok(lenField && lenField.kind === 'number');
  nextNodes = lenField.set(nextNodes, 32);

  const ev2 = evaluateDoc({ ...doc, nodes: nextNodes });
  assert.equal(ev2.ok, true);
  assert.equal(ev2.bodies.length, 1);
});
