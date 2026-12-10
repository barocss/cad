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

test('Parts -> Hardware -> Shaft Collar builds split-clamp collar, 4 handles, .bcad round-trip & DIN 705 live edit (#2850)', () => {
  const cmd = commands.find(c => c.id === 'shaft-collar');
  assert.ok(cmd, 'expected shaft-collar command');

  const ctx = emptyCtx();
  assert.equal(cmd.available(ctx).ok, true);

  const defs = cmd.defaults!(ctx);
  assert.equal(defs.style, 'split-clamp');
  assert.equal(defs.boreDiameter, 20);
  assert.equal(defs.outerDiameter, 40);

  const handles = cmd.handles!(ctx, defs);
  assert.equal(handles.length, 4, 'expected 4 interactive 3D handles');
  assert.deepEqual(handles.map(h => h.key), ['x', 'outerDiameter', 'boreDiameter', 'width']);

  const doc = cmd.build!(ctx, defs);
  assert.equal(doc.nodes.at(-1)?.kind, 'shaft-collar');
  const ev1 = evaluateDoc(doc);
  assert.equal(ev1.ok, true);
  assert.equal(ev1.bodies.length, 1);

  const parsed = readStudioDoc(JSON.stringify(doc));
  assert.ok('doc' in parsed, 'expected valid .bcad round-trip');
  assert.equal(parsed.doc.nodes.at(-1)?.kind, 'shaft-collar');

  // Switch live via History Inspector to DIN 705 dual set-screw collar
  const styleField = editFields(doc.nodes, 0).find(f => f.key === 'style');
  assert.ok(styleField && styleField.kind === 'choice');
  let nextNodes = styleField.set(doc.nodes, 'set-screw');
  const countField = editFields(nextNodes, 0).find(f => f.key === 'screwCount');
  assert.ok(countField && countField.kind === 'number');
  nextNodes = countField.set(nextNodes, 2);

  const ev2 = evaluateDoc({ ...doc, nodes: nextNodes });
  assert.equal(ev2.ok, true);
  assert.equal(ev2.bodies.length, 1);
});
