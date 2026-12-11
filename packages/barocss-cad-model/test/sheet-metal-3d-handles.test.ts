import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc, withNode, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc } from '../src/engine/evaluate';
import { commands, type Ctx } from '../src/app/commands';

test('sheet-plate exposes 3D thickness handle with up/down flipOnZero', () => {
  const doc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] });
  const ev = evaluateDoc(doc, 1);
  assert.ok(ev.ok);

  const cmd = commands.find(c => c.id === 'sheet-plate')!;
  const ctx: Ctx = { doc, bodies: ev.bodies, selection: { bodies: [], faces: [], edges: [], sketches: [0] } };
  assert.equal(cmd.available(ctx).ok, true);

  const up = cmd.handles!(ctx, { t: 2, r: 2, k: 0.5, side: 'up' });
  assert.equal(up.length, 1);
  assert.equal(up[0].key, 't');
  assert.ok(Math.abs(up[0].dir[2] - 1) < 1e-6);
  assert.ok(Math.abs(up[0].at[2] - 2) < 1e-6);
  assert.deepEqual(up[0].flipOnZero, { key: 'side', normal: 'up', flipped: 'down', minAbs: 0.1 });

  const down = cmd.handles!(ctx, { t: 2, r: 2, k: 0.5, side: 'down' });
  assert.ok(Math.abs(down[0].dir[2] + 1) < 1e-6);
  assert.ok(Math.abs(down[0].at[2] + 2) < 1e-6);
});

test('sheet-profile exposes a, b, w, and L-angle arc handles', () => {
  const doc = emptyDoc();
  const ctx: Ctx = { doc, bodies: [], selection: { bodies: [], faces: [], edges: [], sketches: [] } };
  const cmd = commands.find(c => c.id === 'sheet-profile')!;
  const lHandles = cmd.handles!(ctx, { shape: 'l', a: 40, b: 30, c: 12, angle: 90, w: 20, x: 0, y: 0, z: 0 });
  assert.deepEqual(lHandles.map(h => h.key), ['a', 'w', 'b', 'angle']);
  assert.equal(lHandles[3].arc?.worldPlane, true);

  const uHandles = cmd.handles!(ctx, { shape: 'u', a: 40, b: 30, c: 12, angle: 90, w: 20, x: 0, y: 0, z: 0 });
  assert.deepEqual(uHandles.map(h => h.key), ['a', 'w', 'b']);
});

test('sheet-bead and sheet-perforate expose 3D handles on a sheet-metal planar face', () => {
  let doc: StudioDoc = emptyDoc();
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 50] });
  doc = withNode(doc, { kind: 'sheet-base', sketch: 0, thickness: 1.5, bendRadius: 1.5, kFactor: 0.5 });
  const ev = evaluateDoc(doc, 1);
  assert.ok(ev.ok, ev.ok ? '' : ev.error.detail);

  const topFace = ev.bodies[0].mesh.faces.find(f => f.kind === 'plane' && f.normal[2] > 0.9);
  assert.ok(topFace, 'expected top planar sheet face');
  const ctx: Ctx = { doc, bodies: ev.bodies, selection: { bodies: [], faces: [{ body: 0, face: topFace.index }], edges: [], sketches: [] } };

  const bead = commands.find(c => c.id === 'sheet-bead')!;
  assert.equal(bead.available(ctx).ok, true);
  const beadHandles = bead.handles!(ctx, bead.defaults!(ctx));
  assert.deepEqual(beadHandles.map(h => h.key), ['depth', 'width']);
  assert.deepEqual(beadHandles[0].flipOnZero, { key: 'direction', normal: 'up', flipped: 'down', minAbs: 0.2 });
  assert.equal(beadHandles[1].scale, 2);

  const perf = commands.find(c => c.id === 'sheet-perforate')!;
  assert.equal(perf.available(ctx).ok, true);
  const perfHandles = perf.handles!(ctx, perf.defaults!(ctx));
  assert.deepEqual(perfHandles.map(h => h.key), ['holeSize', 'pitch']);
  assert.equal(perfHandles[0].scale, 2);
});
