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

test('#2120 Vent / Grill defaults adapt to small planar face bounds and off-center picks', () => {
  const cmd = commands.find(c => c.id === 'vent')!;

  // Small 24x16 box: default width/height must shrink to fit inside the face instead of hardcoded 40x24.
  const smallDoc = rectanglePart(24, 16, 10);
  const smallRes = evaluateDoc(smallDoc, 0);
  assert.ok(smallRes.ok);
  const smallTop = smallRes.bodies[0].mesh.faces.findIndex(f => f.normal[2] > 0.9);
  assert.ok(smallTop >= 0);
  const smallCtx: Ctx = { doc: smallDoc, bodies: smallRes.bodies, selection: { faces: [{ body: 0, face: smallTop }], edges: [], bodies: [] } };
  const smallDefaults = cmd.defaults!(smallCtx);
  assert.ok(Number(smallDefaults.width) <= 16, `expected width <= 16 on 24mm face, got ${smallDefaults.width}`);
  assert.ok(Number(smallDefaults.height) <= 12, `expected height <= 12 on 16mm face, got ${smallDefaults.height}`);
  const smallEval = evaluateDoc(cmd.build(smallCtx, smallDefaults), 0);
  assert.ok(smallEval.ok, `small-face default vent should evaluate cleanly: ${smallEval.ok ? '' : smallEval.error.message}`);

  // Off-center pick near left edge on a 64x32 box: width shrinks to stay inside the boundary.
  const plateDoc = rectanglePart(64, 32, 8);
  const plateRes = evaluateDoc(plateDoc, 0);
  assert.ok(plateRes.ok);
  const plateTop = plateRes.bodies[0].mesh.faces.findIndex(f => f.normal[2] > 0.9);
  const pickCtx: Ctx = {
    doc: plateDoc,
    bodies: plateRes.bodies,
    selection: { faces: [{ body: 0, face: plateTop }], edges: [], bodies: [] },
    pick: [14, 16, 8],
  };
  const pickDefaults = cmd.defaults!(pickCtx);
  assert.equal(pickDefaults.x, 14);
  assert.equal(pickDefaults.y, 16);
  assert.ok(Number(pickDefaults.width) <= 24, `expected width <= 24 for pick 14mm from edge, got ${pickDefaults.width}`);
  const pickEval = evaluateDoc(cmd.build(pickCtx, pickDefaults), 0);
  assert.ok(pickEval.ok, `off-center pick default vent should evaluate cleanly: ${pickEval.ok ? '' : pickEval.error.message}`);

  // Large 120x80 face retains the 40x24 cap.
  const largeDoc = rectanglePart(120, 80, 12);
  const largeRes = evaluateDoc(largeDoc, 0);
  assert.ok(largeRes.ok);
  const largeTop = largeRes.bodies[0].mesh.faces.findIndex(f => f.normal[2] > 0.9);
  const largeCtx: Ctx = { doc: largeDoc, bodies: largeRes.bodies, selection: { faces: [{ body: 0, face: largeTop }], edges: [], bodies: [] } };
  const largeDefaults = cmd.defaults!(largeCtx);
  assert.equal(largeDefaults.width, 40);
  assert.equal(largeDefaults.height, 24);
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
