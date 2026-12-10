import test from 'node:test';
import assert from 'node:assert/strict';
import { commands, type Ctx } from '../src/app/commands';
import { editFields } from '../src/app/editFields';
import { emptyDoc, withNode } from '../src/doc';
import { evaluateDoc } from '../src/engine/evaluate';
import { readStudioDoc } from '../src/engine/migrate';

const EMPTY_SEL = { bodies: [], faces: [], edges: [], sketches: [], planes: [], axes: [], points: [], direct: [] };

test('Sheet -> Form -> Card Guide builds lanced & embossed twin rails with world-UV handles & live Inspector (#2824)', () => {
  const cmd = commands.find(c => c.id === 'sheet-card-guide');
  assert.ok(cmd, 'expected sheet-card-guide command');

  let doc = emptyDoc();
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [-40, -25], max: [40, 25] });
  doc = withNode(doc, { kind: 'sheet-base', sketch: 0, thickness: 1.5, bendRadius: 1.5, kFactor: 0.4 });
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
    pick: [0, 0, 1.5],
  };

  assert.equal(cmd.available(ctx).ok, true);

  const defs = cmd.defaults!(ctx);
  assert.equal(defs.u, 0, 'centered plate should default to world-UV u=0');
  assert.equal(defs.v, 0, 'centered plate should default to world-UV v=0');
  assert.equal(defs.style, 'lanced');

  const handles = cmd.handles!(ctx, defs);
  assert.equal(handles.length, 4, 'expected 4 interactive 3D handles');
  assert.deepEqual(handles.map(h => h.key), ['u', 'length', 'slotWidth', 'railHeight']);

  const nextDoc = cmd.build!(ctx, defs);
  assert.equal(nextDoc.nodes.at(-1)?.kind, 'sheet-card-guide');
  const ev1 = evaluateDoc(nextDoc);
  assert.equal(ev1.error, undefined);
  assert.equal(ev1.bodies.length, 1);

  const parsed = readStudioDoc(JSON.stringify(nextDoc));
  assert.ok('doc' in parsed, 'expected valid .bcad round-trip');
  assert.equal(parsed.doc.nodes.at(-1)?.kind, 'sheet-card-guide');

  // Edit live via History Inspector: switch to embossed sealed rails
  const fields = editFields(nextDoc.nodes, nextDoc.nodes.length - 1);
  const styleField = fields.find(f => f.key === 'style');
  assert.ok(styleField && styleField.kind === 'choice');
  const editedDoc = { ...nextDoc, nodes: styleField.set(nextDoc.nodes, 'embossed') };
  const ev2 = evaluateDoc(editedDoc);
  assert.equal(ev2.error, undefined);
  assert.equal(ev2.bodies.length, 1);
});
