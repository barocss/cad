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

test('Parts -> Hardware -> Handwheel builds DIN 950 3-spoke wheel, 3D handles, .bcad round-trip, and live Inspector (#2838)', () => {
  const cmd = commands.find(c => c.id === 'handwheel');
  assert.ok(cmd, 'expected handwheel command');

  const ctx = emptyCtx();
  assert.equal(cmd.available(ctx).ok, true);

  const defs = cmd.defaults!(ctx);
  assert.equal(defs.outerDiameter, 100);
  assert.equal(defs.spokeCount, 3);
  assert.equal(defs.handleHeight, 36);

  const handles = cmd.handles!(ctx, defs);
  assert.equal(handles.length, 4, 'expected 4 interactive 3D handles');
  assert.deepEqual(handles.map(h => h.key), ['x', 'outerDiameter', 'hubHeight', 'handleHeight']);

  const doc = cmd.build!(ctx, defs);
  assert.equal(doc.nodes.at(-1)?.kind, 'handwheel');
  const ev1 = evaluateDoc(doc);
  assert.equal(ev1.ok, true);
  assert.equal(ev1.bodies.length, 1);

  const parsed = readStudioDoc(JSON.stringify(doc));
  assert.ok('doc' in parsed, 'expected valid .bcad round-trip');
  assert.equal(parsed.doc.nodes.at(-1)?.kind, 'handwheel');

  // Edit live via History Inspector: switch to 5-spoke plain wheel without revolving crank handle
  const fields = editFields(doc.nodes, 0);
  const spokeField = fields.find(f => f.key === 'spokeCount');
  assert.ok(spokeField && spokeField.kind === 'number');
  const nextNodes = spokeField.set(doc.nodes, 5);
  const handleField = editFields(nextNodes, 0).find(f => f.key === 'handleHeight');
  assert.ok(handleField && handleField.kind === 'number');
  const editedDoc = { ...doc, nodes: handleField.set(nextNodes, 0) };

  const ev2 = evaluateDoc(editedDoc);
  assert.equal(ev2.ok, true);
  assert.equal(ev2.bodies.length, 1);
});
