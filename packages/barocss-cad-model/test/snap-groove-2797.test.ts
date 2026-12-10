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

test('Plastic -> Enclosure -> Snap Groove builds pocket/window/loop with 3D handles & live Inspector (#2797)', () => {
  const cmd = commands.find(c => c.id === 'snap-groove');
  assert.ok(cmd, 'snap-groove command registered');
  const base = starterDoc();
  const ctx = ctxForTopFace(base);
  assert.equal(cmd.available(ctx).ok, true);

  const defs = cmd.defaults(ctx);
  assert.equal(defs.style, 'pocket');
  const handles = cmd.handles?.(ctx, defs) ?? [];
  assert.equal(handles.length, 4, 'pocket mode emits 4 handles: center(x/y), width, height, depth');

  const doc = cmd.build(ctx, { ...defs, style: 'pocket', width: 10, height: 6, depth: 2.5, leadIn: 1.5 });
  const ev = evaluateDoc(doc);
  assert.equal(ev.error, undefined);
  assert.equal(ev.bodies.length, 1);
  assert.equal(ev.bodies[0].topology?.kind, 'solid');

  // Round-trip save/load via schema/migrate.
  const reopened = readStudioDoc(JSON.stringify(doc));
  assert.ok('doc' in reopened, 'round-trip readStudioDoc succeeds');

  // Live History Inspector edits to raised catch loop.
  const idx = doc.nodes.length - 1;
  const fields = editFields(doc.nodes, idx);
  const styleField = fields.find(f => f.key === 'style');
  assert.ok(styleField && styleField.kind === 'choice');
  const nextNodes = styleField.set(doc.nodes, 'loop');
  const loopEv = evaluateDoc({ ...doc, nodes: nextNodes });
  assert.equal(loopEv.error, undefined);
  assert.equal(loopEv.bodies.length, 1);

  // Window mode emits 3 handles (center, width, height — through wall has no blind depth handle).
  const winHandles = cmd.handles?.(ctx, { ...defs, style: 'window' }) ?? [];
  assert.equal(winHandles.length, 3);
});
