import test from 'node:test';
import assert from 'node:assert/strict';
import { commands, type Ctx } from '../src/app/commands';
import { editFields } from '../src/app/editFields';
import { emptyDoc, withNode } from '../src/doc';
import { evaluateDoc } from '../src/engine/evaluate';
import { readStudioDoc } from '../src/engine/migrate';

const EMPTY_SEL = { bodies: [], faces: [], edges: [], sketches: [], planes: [], axes: [], points: [], direct: [] };

test('Sheet -> Form -> Half-Shear builds round dowel, 4 3D handles, .bcad round-trip, and live obround Inspector edit (#2853)', () => {
  const cmd = commands.find(c => c.id === 'sheet-half-shear');
  assert.ok(cmd, 'expected sheet-half-shear command');

  let doc = emptyDoc();
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [-35, -25], max: [35, 25] });
  doc = withNode(doc, { kind: 'sheet-base', sketch: 0, thickness: 2, bendRadius: 2, kFactor: 0.44 });
  const baseEval = evaluateDoc(doc);
  assert.equal(baseEval.error, undefined);
  assert.equal(baseEval.bodies.length, 1);

  const topIdx = baseEval.bodies[0].mesh.faces.findIndex(f => f.kind === 'plane' && f.normal[2] > 0.99);
  assert.ok(topIdx >= 0, 'expected +Z top sheet face');

  const ctx: Ctx = {
    doc,
    bodies: baseEval.bodies,
    sketches: baseEval.sketches,
    selection: { ...EMPTY_SEL, faces: [{ body: 0, face: topIdx }] },
    pick: [0, 0, 2],
  };

  assert.equal(cmd.available(ctx).ok, true);

  const defs = cmd.defaults!(ctx);
  assert.equal(defs.u, 0);
  assert.equal(defs.v, 0);
  assert.equal(defs.shape, 'round');
  assert.equal(defs.diameter, 6);

  const handles = cmd.handles!(ctx, defs);
  assert.equal(handles.length, 4, 'expected 4 interactive 3D handles');
  assert.deepEqual(handles.map(h => h.key), ['u', 'depth', 'diameter', 'chamfer']);

  const nextDoc = cmd.build!(ctx, defs);
  assert.equal(nextDoc.nodes.at(-1)?.kind, 'sheet-half-shear');
  const ev1 = evaluateDoc(nextDoc);
  assert.equal(ev1.error, undefined);
  assert.equal(ev1.bodies.length, 1);

  const parsed = readStudioDoc(JSON.stringify(nextDoc));
  assert.ok('doc' in parsed, 'expected valid .bcad round-trip');
  assert.equal(parsed.doc.nodes.at(-1)?.kind, 'sheet-half-shear');

  // Edit live via History Inspector: switch to obround locator rotated 30° downward
  const fields = editFields(nextDoc.nodes, nextDoc.nodes.length - 1);
  const shapeField = fields.find(f => f.key === 'shape');
  assert.ok(shapeField && shapeField.kind === 'choice');
  const obroundNodes = shapeField.set(nextDoc.nodes, 'obround');
  const dirField = editFields(obroundNodes, obroundNodes.length - 1).find(f => f.key === 'direction');
  assert.ok(dirField && dirField.kind === 'choice');
  const editedDoc = { ...nextDoc, nodes: dirField.set(obroundNodes, 'down') };
  const ev2 = evaluateDoc(editedDoc);
  assert.equal(ev2.error, undefined);
  assert.equal(ev2.bodies.length, 1);
});
