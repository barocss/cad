import test from 'node:test';
import assert from 'node:assert/strict';
import { commands, type Ctx } from '../src/app/commands';
import { editFields } from '../src/app/editFields';
import { starterDoc } from '../src/doc';
import { evaluateDoc } from '../src/engine/evaluate';
import { readStudioDoc } from '../src/engine/migrate';

function ctxForTopFace(doc: ReturnType<typeof starterDoc>): Ctx {
  const ev = evaluateDoc(doc);
  const body = ev.bodies[0];
  assert.ok(body, 'expected starter body');
  const topIdx = body.mesh.faces.findIndex(f => f.kind === 'plane' && f.normal[2] > 0.9);
  assert.ok(topIdx >= 0, 'expected +Z planar top face');
  return {
    doc,
    bodies: ev.bodies,
    selection: { faces: [{ body: 0, face: topIdx }], edges: [], bodies: [] },
  };
}

test('Plastic -> Openings -> Keyhole Slot builds through & stepped undercut with 4 handles, .bcad round-trip, and live Inspector (#2814)', () => {
  const cmd = commands.find(c => c.id === 'keyhole-slot');
  assert.ok(cmd, 'expected keyhole-slot command');

  const base = starterDoc();
  const ctx = ctxForTopFace(base);
  assert.equal(cmd.available(ctx).ok, true);

  const defs = cmd.defaults!(ctx);
  assert.equal(defs.style, 'through');
  assert.equal(defs.headDiameter, 10);
  assert.equal(defs.neckWidth, 5);
  assert.equal(defs.slotLength, 14);

  const handles = cmd.handles!(ctx, defs);
  assert.equal(handles.length, 4, 'expected 4 interactive 3D handles');
  assert.deepEqual(handles.map(h => h.key), ['x', 'slotLength', 'headDiameter', 'neckWidth']);

  // Place keyhole on left side of Bracket-01 away from center Ø8 hole (32, 16)
  const vals = { ...defs, x: 10, y: 16, angle: 0 };
  const nextDoc = cmd.build!(ctx, vals);
  assert.equal(nextDoc.nodes.at(-1)?.kind, 'keyhole-slot');
  const res1 = evaluateDoc(nextDoc);
  assert.equal(res1.ok, true);
  assert.equal(res1.bodies.length, 1);

  // Round-trip through .bcad JSON
  const parsed = readStudioDoc(JSON.stringify(nextDoc));
  assert.ok('doc' in parsed, 'expected valid .bcad round-trip');
  assert.equal(parsed.doc.nodes.at(-1)?.kind, 'keyhole-slot');

  // Live History Inspector edit: switch to stepped locking undercut
  const fields = editFields(nextDoc.nodes, nextDoc.nodes.length - 1);
  const styleField = fields.find(f => f.key === 'style');
  assert.ok(styleField && styleField.kind === 'choice');
  const steppedDoc = { ...nextDoc, nodes: styleField.set(nextDoc.nodes, 'stepped') };
  const steppedFields = editFields(steppedDoc.nodes, steppedDoc.nodes.length - 1);
  assert.ok(steppedFields.some(f => f.key === 'ledgeThickness'), 'stepped style exposes Locking ledge field');

  const res2 = evaluateDoc(steppedDoc);
  assert.equal(res2.ok, true);
  assert.equal(res2.bodies.length, 1);
});
