import test from 'node:test';
import assert from 'node:assert/strict';
import { commands, type Ctx } from '../src/app/commands';
import { editFields } from '../src/app/editFields';
import { emptyDoc, withNode } from '../src/doc';
import { evaluateDoc } from '../src/engine/evaluate';
import { readStudioDoc } from '../src/engine/migrate';

const EMPTY_SEL = { bodies: [], faces: [], edges: [], sketches: [], planes: [], axes: [], points: [], direct: [] };

test('Plastic -> Openings -> Cable Grommet builds round flanged collar, 4 handles, .bcad round-trip & twin-cable edit (#2947)', () => {
  const cmd = commands.find(c => c.id === 'cable-grommet');
  assert.ok(cmd, 'expected cable-grommet command');

  let doc = emptyDoc();
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [-35, -25], max: [35, 25] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 6 });
  const baseEval = evaluateDoc(doc);
  assert.equal(baseEval.error, undefined);
  assert.equal(baseEval.bodies.length, 1);

  const topIdx = baseEval.bodies[0].mesh.faces.findIndex(f => f.kind === 'plane' && f.normal[2] > 0.99);
  assert.ok(topIdx >= 0, 'expected +Z top plate face');

  const ctx: Ctx = {
    doc,
    bodies: baseEval.bodies,
    sketches: baseEval.sketches,
    selection: { ...EMPTY_SEL, faces: [{ body: 0, face: topIdx }] },
    pick: [0, 0, 6],
  };

  assert.equal(cmd.available(ctx).ok, true);

  const defs = cmd.defaults!(ctx);
  assert.equal(defs.style, 'round');
  assert.equal(defs.boreDiameter, 10);
  assert.equal(defs.collarHeight, 6);

  const handles = cmd.handles!(ctx, defs);
  assert.equal(handles.length, 4, 'expected 4 interactive 3D handles');
  assert.deepEqual(handles.map(h => h.key), ['x', 'boreDiameter', 'collarHeight', 'flangeDiameter']);

  const nextDoc = cmd.build!(ctx, defs);
  assert.equal(nextDoc.nodes.at(-1)?.kind, 'cable-grommet');
  const ev1 = evaluateDoc(nextDoc);
  assert.equal(ev1.error, undefined);
  assert.equal(ev1.bodies.length, 1);

  const parsed = readStudioDoc(JSON.stringify(nextDoc));
  assert.ok('doc' in parsed, 'expected valid .bcad round-trip');
  assert.equal(parsed.doc.nodes.at(-1)?.kind, 'cable-grommet');

  // Edit live via History Inspector: switch to twin-cable style with boreDiameter = 7, span = 14
  const fields = editFields(nextDoc.nodes, nextDoc.nodes.length - 1);
  const styleField = fields.find(f => f.key === 'style');
  assert.ok(styleField && styleField.kind === 'choice');
  const n1 = styleField.set(nextDoc.nodes, 'twin');
  const boreField = editFields(n1, n1.length - 1).find(f => f.key === 'boreDiameter');
  assert.ok(boreField && boreField.kind === 'number');
  const editedDoc = { ...nextDoc, nodes: boreField.set(n1, 7) };
  const ev2 = evaluateDoc(editedDoc);
  assert.equal(ev2.error, undefined);
  assert.equal(ev2.bodies.length, 1);
});
