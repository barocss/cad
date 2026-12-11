import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc } from '../src/doc';
import { evaluateDoc } from '../src/engine/evaluate';
import { readStudioDoc } from '../src/engine/migrate';
import { commands, type Ctx } from '../src/app/commands';
import { editFields } from '../src/app/editFields';

const EMPTY_SEL = { bodies: [], faces: [], edges: [], sketches: [], planes: [], axes: [], points: [], direct: [] };

function makeCtx(): Ctx {
  const doc = emptyDoc('Geneva test');
  const ev = evaluateDoc(doc);
  return {
    doc,
    bodies: ev.bodies,
    sketches: [],
    selection: EMPTY_SEL,
  };
}

test('Parts -> Mechanisms -> Geneva Wheel command builds 6-slot Maltese cross with hub, keyed bore & 4 3D handles (#2830)', () => {
  const cmd = commands.find(c => c.id === 'geneva-wheel');
  assert.ok(cmd, 'geneva-wheel command should be registered');
  const ctx = makeCtx();
  assert.equal(cmd.available(ctx).ok, true);

  const vals = cmd.defaults(ctx);
  const handles = cmd.handles?.(ctx, vals) ?? [];
  assert.deepEqual(handles.map(h => h.key), ['x', 'centerDistance', 'thickness', 'hubHeight']);

  const doc = cmd.build(ctx, vals);
  const node = doc.nodes[doc.nodes.length - 1];
  assert.equal(node.kind, 'geneva-wheel');

  const reopened = readStudioDoc(JSON.stringify(doc));
  assert.ok('doc' in reopened, 'round-trip readStudioDoc succeeds');

  const ev = evaluateDoc(doc);
  assert.equal(ev.error, undefined, `evaluateDoc failed: ${ev.error?.message}`);
  assert.equal(ev.bodies.length, 1);
  const b = ev.bodies[0].mesh.bounds;
  assert.ok(Math.abs((b.max[2] - b.min[2]) - 16) < 0.25, `expected total Z height 16 mm (8 + 8), got ${b.max[2] - b.min[2]}`);
});

test('Geneva Wheel History Inspector edits slotCount to 4 and switches to flat hubless wheel live (#2830)', () => {
  const cmd = commands.find(c => c.id === 'geneva-wheel')!;
  const ctx = makeCtx();
  const doc = cmd.build(ctx, cmd.defaults(ctx));
  const idx = doc.nodes.length - 1;

  let nodes = doc.nodes;
  const hubHeightField = editFields(nodes, idx).find(f => f.key === 'hubHeight');
  assert.ok(hubHeightField && hubHeightField.kind === 'number');
  nodes = hubHeightField.set(nodes, 0);

  const slotField = editFields(nodes, idx).find(f => f.key === 'slotCount');
  assert.ok(slotField && slotField.kind === 'number');
  nodes = slotField.set(nodes, 4);

  const edited = { ...doc, nodes };
  const ev = evaluateDoc(edited);
  assert.equal(ev.error, undefined, `edited geneva-wheel failed: ${ev.error?.message}`);
  const b = ev.bodies[0].mesh.bounds;
  assert.ok(Math.abs((b.max[2] - b.min[2]) - 8) < 0.2, `expected flat wheel Z height 8 mm, got ${b.max[2] - b.min[2]}`);

  const flatHandles = cmd.handles?.(ctx, { ...cmd.defaults(ctx), hubHeight: 0 }) ?? [];
  assert.deepEqual(flatHandles.map(h => h.key), ['x', 'centerDistance', 'thickness', 'pinDiameter']);
});
