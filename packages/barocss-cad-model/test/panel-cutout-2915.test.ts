import test from 'node:test';
import assert from 'node:assert/strict';
import { commands, type Ctx } from '../src/app/commands';
import { editFields } from '../src/app/editFields';
import { emptyDoc } from '../src/doc';
import { withNode } from '../src/doc/graph';
import { featureLabel } from '../src/doc/labels';
import { evaluateDoc } from '../src/engine/evaluate';
import { readStudioDoc } from '../src/engine/migrate';

function plateTopCtx(): Ctx {
  let doc = emptyDoc();
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [64, 36] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 6 });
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

test('Plastic -> Openings -> Panel Cutout builds Double-D + ears, 4 handles, .bcad round-trip & Keyed History edit (#2915)', () => {
  const cmd = commands.find(c => c.id === 'panel-cutout');
  assert.ok(cmd, 'expected panel-cutout command');

  const ctx = plateTopCtx();
  assert.equal(cmd.available(ctx).ok, true);

  const defs = cmd.defaults!(ctx);
  assert.equal(defs.style, 'double-d');
  assert.equal(defs.diameter, 16);
  assert.equal(defs.mountHoleDiameter, 3.2);

  const handles = cmd.handles!(ctx, defs);
  assert.equal(handles.length, 4, 'expected 4 interactive 3D handles');
  assert.deepEqual(handles.map(h => h.key), ['x', 'diameter', 'flatSpan', 'mountHoleSpacing']);

  const doc = cmd.build!(ctx, defs);
  assert.equal(doc.nodes.at(-1)?.kind, 'panel-cutout');
  const ev1 = evaluateDoc(doc);
  assert.equal(ev1.ok, true, ev1.ok ? '' : ev1.error.title);
  assert.equal(ev1.bodies.length, 1);
  assert.equal(featureLabel(doc.nodes.at(-1)!, doc.nodes), 'Panel cutout (Double-D) Ø16 mm');

  const parsed = readStudioDoc(JSON.stringify(doc));
  assert.ok('doc' in parsed, 'expected valid .bcad round-trip');
  assert.equal(parsed.doc.nodes.at(-1)?.kind, 'panel-cutout');

  // Switch live via History Inspector to keyed style with blind depth and disabled mounting ears
  const idx = doc.nodes.length - 1;
  const styleField = editFields(doc.nodes, idx).find(f => f.key === 'style');
  assert.ok(styleField && styleField.kind === 'choice');
  let nextNodes = styleField.set(doc.nodes, 'keyed');
  const earField = editFields(nextNodes, idx).find(f => f.key === 'mountHoleDiameter');
  assert.ok(earField && earField.kind === 'number');
  nextNodes = earField.set(nextNodes, 0);

  const ev2 = evaluateDoc({ ...doc, nodes: nextNodes });
  assert.equal(ev2.ok, true, ev2.ok ? '' : ev2.error.title);
  assert.equal(ev2.bodies.length, 1);
  assert.equal(featureLabel(nextNodes.at(-1)!, nextNodes), 'Panel cutout (keyed) Ø16 mm');
});
