import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc } from '../src/doc';
import { evaluateDoc } from '../src/engine/evaluate';
import { readStudioDoc } from '../src/engine/migrate';
import { commands, type Ctx } from '../src/app/commands';
import { editFields } from '../src/app/editFields';

const EMPTY_SEL = { bodies: [], faces: [], edges: [], sketches: [], planes: [], axes: [], points: [], direct: [] };

function makeCtx(): Ctx {
  const doc = emptyDoc('Ratchet test');
  const ev = evaluateDoc(doc);
  return {
    doc,
    bodies: ev.bodies,
    sketches: [],
    selection: EMPTY_SEL,
  };
}

test('Parts -> Mechanisms -> Ratchet Wheel command builds default CCW hubbed keyed wheel with 4 3D handles (#2828)', () => {
  const cmd = commands.find(c => c.id === 'ratchet-wheel');
  assert.ok(cmd, 'ratchet-wheel command should be registered');
  const ctx = makeCtx();
  assert.equal(cmd.available(ctx).ok, true);

  const vals = cmd.defaults(ctx);
  const handles = cmd.handles?.(ctx, vals) ?? [];
  assert.equal(handles.length, 4, 'ratchet-wheel should expose 4 3D handles (centre puck, outerDiameter, thickness, hubHeight)');
  assert.deepEqual(handles.map(h => h.key), ['x', 'outerDiameter', 'thickness', 'hubHeight']);

  const doc = cmd.build(ctx, vals);
  const node = doc.nodes[doc.nodes.length - 1];
  assert.equal(node.kind, 'ratchet-wheel');

  const roundTripped = readStudioDoc(JSON.stringify(doc));
  assert.ok('doc' in roundTripped, 'round-trip readStudioDoc succeeds');
  if ('doc' in roundTripped) {
    assert.equal(roundTripped.doc.nodes[roundTripped.doc.nodes.length - 1]?.kind, 'ratchet-wheel');
  }

  const ev = evaluateDoc(doc);
  assert.equal(ev.error, undefined, `evaluateDoc failed: ${ev.error?.message}`);
  assert.equal(ev.bodies.length, 1);
  const b = ev.bodies[0].mesh.bounds;
  assert.ok(Math.abs((b.max[2] - b.min[2]) - 16) < 0.25, `expected total Z height 16 mm (8 + 8), got ${b.max[2] - b.min[2]}`);
  assert.ok(Math.abs((b.max[0] - b.min[0]) - 64) < 1.5, `expected outer diameter ~64 mm, got ${b.max[0] - b.min[0]}`);
});

test('Ratchet Wheel History Inspector switches CW hand, 24 teeth, and flat hubless wheel live (#2828)', () => {
  const cmd = commands.find(c => c.id === 'ratchet-wheel')!;
  const ctx = makeCtx();
  const doc = cmd.build(ctx, cmd.defaults(ctx));
  const idx = doc.nodes.length - 1;

  let nodes = doc.nodes;
  const handField = editFields(nodes, idx).find(f => f.key === 'hand');
  assert.ok(handField && handField.kind === 'choice');
  nodes = handField.set(nodes, 'cw');

  const teethField = editFields(nodes, idx).find(f => f.key === 'toothCount');
  assert.ok(teethField && teethField.kind === 'number');
  nodes = teethField.set(nodes, 24);

  const hubHeightField = editFields(nodes, idx).find(f => f.key === 'hubHeight');
  assert.ok(hubHeightField && hubHeightField.kind === 'number');
  nodes = hubHeightField.set(nodes, 0);

  const edited = { ...doc, nodes };
  const ev = evaluateDoc(edited);
  assert.equal(ev.error, undefined, `edited ratchet-wheel failed: ${ev.error?.message}`);
  const b = ev.bodies[0].mesh.bounds;
  assert.ok(Math.abs((b.max[2] - b.min[2]) - 8) < 0.2, `expected flat wheel Z height 8 mm, got ${b.max[2] - b.min[2]}`);

  const handlesFlat = cmd.handles?.(ctx, { ...cmd.defaults(ctx), hubHeight: 0 }) ?? [];
  assert.deepEqual(handlesFlat.map(h => h.key), ['x', 'outerDiameter', 'thickness', 'toothDepth']);
});
