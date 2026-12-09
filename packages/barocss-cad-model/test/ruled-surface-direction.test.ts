import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc } from '../src/engine/doc';
import { evaluatePart } from '../src/engine/evaluate';
import { commandById } from '../src/app/commands';
import { editFields } from '../src/app/editFields';

test('Ruled Surface command supports custom 3D Direction vector mode and History edit', () => {
  const boxCmd = commandById('box')!;
  const baseCtx = { doc: emptyDoc(), bodies: [], selection: { faces: [], edges: [], bodies: [], sketches: [] }, sketches: [], direct: [] };
  const base = boxCmd.build!(baseCtx as never, { ...boxCmd.defaults(baseCtx as never), w: 30, d: 20, h: 10, x: 0, y: 0, z: 0 });
  const ev0 = evaluatePart(base, base.nodes.length - 1);
  assert.equal(ev0.ok, true);
  const topEdgeIdx = ev0.bodies[0].mesh.edges.findIndex(e => Math.abs(e.a[2] - 10) < 1e-4 && Math.abs(e.b[2] - 10) < 1e-4);
  assert.ok(topEdgeIdx >= 0);

  const cmd = commandById('ruled-surface');
  assert.ok(cmd);
  const ctx = {
    doc: base,
    bodies: ev0.bodies,
    selection: { faces: [], edges: [{ body: 0, edge: topEdgeIdx }], bodies: [], sketches: [] },
    sketches: [],
    direct: [],
  };
  assert.equal(cmd.available(ctx as never).ok, true);
  const fields = cmd.fields(ctx as never, { directionMode: 'direction' });
  const modeField = fields.find(f => f.key === 'directionMode');
  assert.ok(modeField && modeField.kind === 'choice');
  assert.ok(modeField.options.some(o => o.value === 'direction'));
  assert.ok(fields.some(f => f.key === 'dx'));
  assert.ok(fields.some(f => f.key === 'dy'));
  assert.ok(fields.some(f => f.key === 'dz'));

  // Handle aligns with custom vector [0, 1, 1]
  const handles = cmd.handles!(ctx as never, { directionMode: 'direction', dx: 0, dy: 1, dz: 1, length: 10, flip: 'no' });
  assert.equal(handles.length, 1);
  assert.ok(Math.abs(handles[0].dir[1] - Math.SQRT1_2) < 1e-5);
  assert.ok(Math.abs(handles[0].dir[2] - Math.SQRT1_2) < 1e-5);

  const next = cmd.build!(ctx as never, {
    directionMode: 'direction',
    dx: 0, dy: 0.5, dz: 1,
    length: 12,
    draftAngle: 0,
    cornerMode: 'miter',
    flip: 'no',
  });
  const node = next.nodes[next.nodes.length - 1];
  assert.equal(node.kind, 'ruled-surface');
  if (node.kind === 'ruled-surface') {
    assert.equal(node.directionMode, 'direction');
    assert.deepEqual(node.direction, [0, 0.5, 1]);
  }
  const ev1 = evaluatePart(next, next.nodes.length - 1);
  assert.equal(ev1.ok, true);

  // History edit exposes dx/dy/dz
  const ef = editFields(next.nodes, next.nodes.length - 1);
  assert.ok(ef.some(f => f.key === 'dx'));
  assert.ok(ef.some(f => f.key === 'dy'));
  assert.ok(ef.some(f => f.key === 'dz'));

  // Zero vector is refused cleanly
  assert.throws(() => cmd.build!(ctx as never, {
    directionMode: 'direction', dx: 0, dy: 0, dz: 0, length: 10, draftAngle: 0, cornerMode: 'miter', flip: 'no',
  }), /non-zero/i);
});
