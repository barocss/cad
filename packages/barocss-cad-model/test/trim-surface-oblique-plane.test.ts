import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc } from '../src/engine/doc';
import { evaluatePart } from '../src/engine/evaluate';
import { commandById } from '../src/app/commands';

test('Trim Surface command supports custom oblique plane normal vector and 3D offset handle', () => {
  const boxCmd = commandById('box')!;
  const baseCtx = { doc: emptyDoc(), bodies: [], selection: { faces: [], edges: [], bodies: [], sketches: [] }, sketches: [], direct: [] };
  const boxDoc = boxCmd.build!(baseCtx as never, { ...boxCmd.defaults(baseCtx as never), w: 30, d: 20, h: 10, x: 0, y: 0, z: 0 });
  const ev0 = evaluatePart(boxDoc, boxDoc.nodes.length - 1);
  assert.equal(ev0.ok, true);
  const topEdgeIdx = ev0.bodies[0].mesh.edges.findIndex(e => Math.abs(e.a[2] - 10) < 1e-4 && Math.abs(e.b[2] - 10) < 1e-4);
  assert.ok(topEdgeIdx >= 0);

  // Create a ruled surface sheet to trim
  const ruledCmd = commandById('ruled-surface')!;
  const ruledCtx = { doc: boxDoc, bodies: ev0.bodies, selection: { faces: [], edges: [{ body: 0, edge: topEdgeIdx }], bodies: [], sketches: [] }, sketches: [], direct: [] };
  const sheetDoc = ruledCmd.build!(ruledCtx as never, { directionMode: 'normal', length: 20, draftAngle: 0, cornerMode: 'miter', flip: 'no' });
  const ev1 = evaluatePart(sheetDoc, sheetDoc.nodes.length - 1);
  assert.equal(ev1.ok, true);
  const sheetIdx = ev1.bodies.findIndex(b => b.ref?.node === sheetDoc.nodes.length - 1);
  assert.ok(sheetIdx >= 0);

  const trimCmd = commandById('trim-surface')!;
  const trimCtx = { doc: sheetDoc, bodies: ev1.bodies, selection: { faces: [], edges: [], bodies: [sheetIdx], sketches: [] }, sketches: [], direct: [] };
  assert.equal(trimCmd.available(trimCtx as never).ok, true);
  const fields = trimCmd.fields(trimCtx as never, { axis: 'custom' });
  assert.ok(fields.some(f => f.key === 'nx'));
  assert.ok(fields.some(f => f.key === 'ny'));
  assert.ok(fields.some(f => f.key === 'nz'));

  const handles = trimCmd.handles!(trimCtx as never, { axis: 'custom', nx: 1, ny: 0, nz: 1, offset: 15 });
  assert.equal(handles.length, 1);
  assert.ok(Math.abs(handles[0].dir[0] - Math.SQRT1_2) < 1e-5);
  assert.ok(Math.abs(handles[0].dir[2] - Math.SQRT1_2) < 1e-5);

  const next = trimCmd.build!(trimCtx as never, { keep: 'positive', axis: 'custom', nx: 1, ny: 0, nz: 1, offset: 15 });
  const node = next.nodes[next.nodes.length - 1];
  assert.equal(node.kind, 'trim-surface');
  if (node.kind === 'trim-surface' && node.tool.kind === 'plane') {
    assert.ok(Math.abs(node.tool.normal[0] - Math.SQRT1_2) < 1e-5);
    assert.ok(Math.abs(node.tool.normal[2] - Math.SQRT1_2) < 1e-5);
  }
  const ev2 = evaluatePart(next, next.nodes.length - 1);
  assert.equal(ev2.ok, true);

  assert.throws(() => trimCmd.build!(trimCtx as never, { keep: 'positive', axis: 'custom', nx: 0, ny: 0, nz: 0, offset: 0 }), /non-zero/i);
});
