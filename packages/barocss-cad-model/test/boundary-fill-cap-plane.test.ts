import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc } from '../src/engine/doc';
import { evaluatePart } from '../src/engine/evaluate';
import { commandById } from '../src/app/commands';

test('Boundary Fill command supports single body + Cap plane tool with 3D offset handle', () => {
  const boxCmd = commandById('box')!;
  const baseCtx = { doc: emptyDoc(), bodies: [], selection: { faces: [], edges: [], bodies: [], sketches: [] }, sketches: [], direct: [] };
  const doc = boxCmd.build!(baseCtx as never, { ...boxCmd.defaults(baseCtx as never), w: 20, d: 20, h: 20, x: 0, y: 0, z: 0 });
  const ev = evaluatePart(doc, doc.nodes.length - 1);
  assert.equal(ev.ok, true);

  const cmd = commandById('boundary-fill')!;
  const ctx = {
    doc,
    bodies: ev.bodies,
    selection: { faces: [], edges: [], bodies: [0], sketches: [] },
    sketches: [],
    direct: [],
  };
  assert.equal(cmd.available(ctx as never).ok, true);
  const defs = cmd.defaults(ctx as never);
  assert.equal(defs.capPlane, 'z');
  const fields = cmd.fields(ctx as never, defs);
  assert.ok(fields.some(f => f.key === 'capPlane'));
  assert.ok(fields.some(f => f.key === 'planeOffset'));

  // 3D handle tracks cap plane normal
  const handles = cmd.handles!(ctx as never, { capPlane: 'z', planeOffset: 10 });
  assert.equal(handles.length, 1);
  assert.deepEqual(handles[0].dir, [0, 0, 1]);
  assert.equal(handles[0].at[2], 10);

  // Builds boundary-fill node with body + plane tool
  const next = cmd.build!(ctx as never, { select: 'largest', capPlane: 'z', planeOffset: 10, consume: 'no' });
  const node = next.nodes[next.nodes.length - 1];
  assert.equal(node.kind, 'boundary-fill');
  if (node.kind === 'boundary-fill') {
    assert.equal(node.tools.length, 2);
    assert.equal(node.tools[0].kind, 'body');
    assert.deepEqual(node.tools[1], { kind: 'plane', origin: [0, 0, 10], normal: [0, 0, 1] });
  }
  const ev1 = evaluatePart(next, next.nodes.length - 1);
  assert.equal(ev1.ok, true);

  // Refuses 1 body with capPlane = 'none'
  assert.throws(() => cmd.build!(ctx as never, { select: 'largest', capPlane: 'none', planeOffset: 0, consume: 'no' }), /at least 2 tools/i);
});
