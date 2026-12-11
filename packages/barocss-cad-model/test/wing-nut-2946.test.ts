import test from 'node:test';
import assert from 'node:assert/strict';
import { commands, type Ctx } from '../src/app/commands';
import { editFields } from '../src/app/editFields';
import { emptyDoc } from '../src/doc';
import { evaluateDoc } from '../src/engine/evaluate';
import { readStudioDoc } from '../src/engine/migrate';

const EMPTY_SEL = { bodies: [], faces: [], edges: [], sketches: [], planes: [], axes: [], points: [], direct: [] };

test('Parts -> Hardware -> Wing Nut builds flanged M8 butterfly nut, 5 handles, .bcad round-trip & blind-bore edit (#2946)', () => {
  const cmd = commands.find(c => c.id === 'wing-nut');
  assert.ok(cmd, 'expected wing-nut command');

  const doc = emptyDoc();
  const ctx: Ctx = { doc, bodies: [], sketches: [], selection: EMPTY_SEL };
  assert.equal(cmd.available(ctx).ok, true);

  const defs = cmd.defaults!(ctx);
  assert.equal(defs.boreDiameter, 8);
  assert.equal(defs.wingSpan, 42);
  assert.equal(defs.wingHeight, 22);

  const handles = cmd.handles!(ctx, defs);
  assert.equal(handles.length, 5, 'expected 5 interactive 3D handles');
  assert.deepEqual(handles.map(h => h.key), ['x', 'wingSpan', 'wingHeight', 'hubDiameter', 'hubHeight']);

  const nextDoc = cmd.build!(ctx, defs);
  assert.equal(nextDoc.nodes.at(-1)?.kind, 'wing-nut');
  const ev1 = evaluateDoc(nextDoc);
  assert.equal(ev1.error, undefined);
  assert.equal(ev1.bodies.length, 1);

  const parsed = readStudioDoc(JSON.stringify(nextDoc));
  assert.ok('doc' in parsed, 'expected valid .bcad round-trip');
  assert.equal(parsed.doc.nodes.at(-1)?.kind, 'wing-nut');

  // Edit live via History Inspector: switch to blind cap nut (boreDepth = 10, flangeHeight = 0, wingSpan = 50)
  const fields = editFields(nextDoc.nodes, nextDoc.nodes.length - 1);
  const depthField = fields.find(f => f.key === 'boreDepth');
  assert.ok(depthField && depthField.kind === 'number');
  const n1 = depthField.set(nextDoc.nodes, 10);
  const flangeField = editFields(n1, n1.length - 1).find(f => f.key === 'flangeHeight');
  assert.ok(flangeField && flangeField.kind === 'number');
  const n2 = flangeField.set(n1, 0);
  const spanField = editFields(n2, n2.length - 1).find(f => f.key === 'wingSpan');
  assert.ok(spanField && spanField.kind === 'number');
  const editedDoc = { ...nextDoc, nodes: spanField.set(n2, 50) };

  const ev2 = evaluateDoc(editedDoc);
  assert.equal(ev2.error, undefined);
  assert.equal(ev2.bodies.length, 1);
});
