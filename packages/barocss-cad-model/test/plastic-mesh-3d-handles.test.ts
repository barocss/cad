import test from 'node:test';
import assert from 'node:assert/strict';
import { commands, type Ctx } from '../src/app/commands';
import { rectanglePart } from '../src/doc';
import { evaluateDoc } from '../src/engine/evaluate';

function topFaceCtx(): Ctx {
  const doc = rectanglePart(60, 40, 20);
  const res = evaluateDoc(doc, 0);
  assert.ok(res.ok);
  const topIndex = res.bodies[0].mesh.faces.findIndex(f => f.normal[2] > 0.9);
  assert.ok(topIndex >= 0);
  return { doc, bodies: res.bodies, selection: { faces: [{ body: 0, face: topIndex }], edges: [], bodies: [] } };
}

test('Lip & Groove exposes lipHeight (flips direction for groove) and lipThickness handles', () => {
  const ctx = topFaceCtx();
  const cmd = commands.find(c => c.id === 'lip-groove')!;
  const lipHandles = cmd.handles!(ctx, { ...cmd.defaults!(ctx), mode: 'lip', lipHeight: 3, lipThickness: 1.5 });
  assert.equal(lipHandles.length, 2);
  assert.equal(lipHandles[0].key, 'lipHeight');
  assert.deepEqual(lipHandles[0].dir, [0, 0, 1]);
  assert.equal(lipHandles[0].at[2], 23);
  assert.equal(lipHandles[1].key, 'lipThickness');

  const grooveHandles = cmd.handles!(ctx, { ...cmd.defaults!(ctx), mode: 'groove', lipHeight: 3, lipThickness: 1.5 });
  assert.deepEqual(grooveHandles[0].dir, [0, 0, -1]);
  assert.equal(grooveHandles[0].at[2], 17);
});

test('Vent / Grill exposes face-plane x+y puck, width, and height handles', () => {
  const ctx = topFaceCtx();
  const cmd = commands.find(c => c.id === 'vent')!;
  const rectHandles = cmd.handles!(ctx, { ...cmd.defaults!(ctx), boundary: 'rectangle', width: 40, height: 24 });
  assert.deepEqual(rectHandles.map(h => h.key), ['x', 'width', 'height']);
  assert.equal(rectHandles[0].pair?.key, 'y');
  assert.equal(rectHandles[1].scale, 2);
  assert.equal(rectHandles[2].scale, 2);

  const circleHandles = cmd.handles!(ctx, { ...cmd.defaults!(ctx), boundary: 'circle', width: 30, height: 30 });
  assert.deepEqual(circleHandles.map(h => h.key), ['x', 'width']);
});

test('Hollow, Lattice, and Split Bed expose 3D viewport drag handles', () => {
  const ctx = topFaceCtx();
  const hollow = commands.find(c => c.id === 'hollow')!;
  const hHandles = hollow.handles!(ctx, hollow.defaults!(ctx));
  assert.deepEqual(hHandles.map(h => h.key), ['t', 'drain']);
  assert.equal(hHandles[1].scale, 2);

  const lattice = commands.find(c => c.id === 'lattice')!;
  const lHandles = lattice.handles!(ctx, lattice.defaults!(ctx));
  assert.deepEqual(lHandles.map(h => h.key), ['cell']);

  const splitBed = commands.find(c => c.id === 'split-bed')!;
  const sHandles = splitBed.handles!(ctx, splitBed.defaults!(ctx));
  assert.deepEqual(sHandles.map(h => h.key), ['length', 'd']);
  assert.equal(sHandles[1].scale, 2);
});
