import assert from 'node:assert/strict';
import test from 'node:test';
import { commandById, type Ctx } from '../src/app/commands';
import { editFields } from '../src/app/editFields';
import { featureLabel } from '../src/doc/labels';
import { emptyDoc, rectanglePart, withNode, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc } from '../src/engine/evaluate';

function picked(doc: StudioDoc): Ctx {
  const res = evaluateDoc(doc, doc.nodes.length - 1);
  assert.ok(res.ok, res.ok ? '' : res.error.title);
  return { doc, bodies: res.bodies, selection: { bodies: [0], faces: [], edges: [] } };
}

const scaleCmd = commandById('scale')!;

test('scale uniform mode remains backward compatible', () => {
  const ctx = picked(rectanglePart(20, 10, 8));
  const baseVol = ctx.bodies[0].volume;
  const defs = scaleCmd.defaults!(ctx);
  assert.equal(defs.mode, 'uniform');
  assert.deepEqual(scaleCmd.handles!(ctx, defs), []);

  const built = scaleCmd.build!(ctx, { ...defs, factor: 2 });
  const nodeIdx = built.nodes.length - 1;
  assert.equal(featureLabel(built.nodes[nodeIdx], nodeIdx, built.nodes), 'Scale ×2');
  const ev = evaluateDoc(built, nodeIdx);
  assert.ok(ev.ok, ev.ok ? '' : ev.error.title);
  assert.ok(Math.abs(ev.bodies[0].volume - baseVol * 8) < 1e-2);
});

test('scale non-uniform mode scales X/Y/Z independently about pivot, exposes 3D handles & History edit', () => {
  const ctx = picked(rectanglePart(20, 10, 8)); // [0..20] x [0..10] x [0..8]
  const baseVol = ctx.bodies[0].volume;
  const v = {
    ...scaleCmd.defaults!(ctx),
    mode: 'non-uniform',
    sx: 2,
    sy: 0.5,
    sz: 1.5,
    px: 0,
    py: 0,
    pz: 0,
  };

  const handles = scaleCmd.handles!(ctx, v);
  assert.deepEqual(handles.map(h => h.key), ['sx', 'sy', 'sz']);
  assert.deepEqual(handles.map(h => h.dir), [[1, 0, 0], [0, 1, 0], [0, 0, 1]]);

  const built = scaleCmd.build!(ctx, v);
  const nodeIdx = built.nodes.length - 1;
  assert.equal(featureLabel(built.nodes[nodeIdx], nodeIdx, built.nodes), 'Scale 2 × 0.5 × 1.5');

  const ev = evaluateDoc(built, nodeIdx);
  assert.ok(ev.ok, ev.ok ? '' : ev.error.title);
  assert.ok(Math.abs(ev.bodies[0].volume - baseVol * 2 * 0.5 * 1.5) < 1e-2);
  const { min, max } = ev.bodies[0].mesh.bounds;
  assert.ok(Math.abs(min[0] - 0) < 1e-3 && Math.abs(max[0] - 40) < 1e-3);
  assert.ok(Math.abs(min[1] - 0) < 1e-3 && Math.abs(max[1] - 5) < 1e-3);
  assert.ok(Math.abs(min[2] - 0) < 1e-3 && Math.abs(max[2] - 12) < 1e-3);

  // History edit fields expose Scale X / Y / Z
  const fields = editFields(built.nodes, nodeIdx, built.parameters);
  const szField = fields.find(f => f.key === 'sz');
  assert.ok(szField && szField.kind === 'number');
  assert.equal(szField.get(built.nodes), 1.5);
  const editedNodes = szField.set(built.nodes, 2);
  const evEdited = evaluateDoc({ ...built, nodes: editedNodes }, nodeIdx);
  assert.ok(evEdited.ok, evEdited.ok ? '' : evEdited.error.title);
  assert.ok(Math.abs(evEdited.bodies[0].mesh.bounds.max[2] - 16) < 1e-3);
});

test('scale non-uniform transforms cylinder cleanly into exact elliptic cylinder NURBS B-rep', () => {
  const cylDoc = withNode(
    withNode(emptyDoc(), { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 10 }),
    { kind: 'extrude', sketch: 0, height: 20 },
  );
  const ctx = picked(cylDoc);
  const baseVol = ctx.bodies[0].volume;

  const built = scaleCmd.build!(ctx, {
    mode: 'non-uniform',
    sx: 2,
    sy: 1,
    sz: 0.5,
    px: 0,
    py: 0,
    pz: 0,
  });
  const ev = evaluateDoc(built, built.nodes.length - 1);
  assert.ok(ev.ok, ev.ok ? '' : ev.error.title);
  assert.ok(Math.abs(ev.bodies[0].volume - baseVol) / baseVol < 1e-3);
  const { min, max } = ev.bodies[0].mesh.bounds;
  assert.ok(Math.abs((max[0] - min[0]) - 40) < 0.2);
  assert.ok(Math.abs((max[1] - min[1]) - 20) < 0.2);
  assert.ok(Math.abs((max[2] - min[2]) - 10) < 0.2);
});

test('scale non-uniform refuses non-positive or >1000 axis factors', () => {
  const ctx = picked(rectanglePart(10, 10, 10));
  assert.throws(
    () => scaleCmd.build!(ctx, { mode: 'non-uniform', sx: 0, sy: 1, sz: 1, px: 0, py: 0, pz: 0 }),
    /Scale X/i,
  );
  assert.throws(
    () => scaleCmd.build!(ctx, { mode: 'non-uniform', sx: 1, sy: -2, sz: 1, px: 0, py: 0, pz: 0 }),
    /Scale Y/i,
  );
  assert.throws(
    () => scaleCmd.build!(ctx, { mode: 'non-uniform', sx: 1, sy: 1, sz: 1001, px: 0, py: 0, pz: 0 }),
    /Scale Z/i,
  );
});
