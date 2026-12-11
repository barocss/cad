import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc, withNode, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc } from '../src/engine/evaluate';
import { commands, type Ctx } from '../src/app/commands';

test('ruled-surface exposes 3D length handle with flipOnZero', () => {
  let doc: StudioDoc = emptyDoc();
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 20] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 10 });
  const ev = evaluateDoc(doc, 1);
  assert.ok(ev.ok);

  const edgeIdx = ev.bodies[0].mesh.edges.findIndex(e => e.names.some(n => n.includes('top')));
  assert.ok(edgeIdx >= 0);

  const cmd = commands.find(c => c.id === 'ruled-surface')!;
  const ctx: Ctx = { doc, bodies: ev.bodies, selection: { bodies: [], faces: [], edges: [{ body: 0, edge: edgeIdx }], sketches: [] } };
  assert.equal(cmd.available(ctx).ok, true);

  const normalH = cmd.handles!(ctx, { directionMode: 'normal', length: 12, draftAngle: 0, cornerMode: 'miter', flip: 'no' });
  assert.equal(normalH.length, 1);
  assert.equal(normalH[0].key, 'length');
  assert.deepEqual(normalH[0].flipOnZero, { key: 'flip', normal: 'no', flipped: 'yes', minAbs: 0.1 });

  const flippedH = cmd.handles!(ctx, { directionMode: 'normal', length: 12, draftAngle: 0, cornerMode: 'miter', flip: 'yes' });
  assert.equal(flippedH.length, 1);
  const dot = normalH[0].dir[0] * flippedH[0].dir[0] + normalH[0].dir[1] * flippedH[0].dir[1] + normalH[0].dir[2] * flippedH[0].dir[2];
  assert.ok(dot < -0.99);
});

test('tab-and-slot and dogbone expose 3D drag handles', () => {
  let doc: StudioDoc = emptyDoc();
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 20] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 4 });
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [40, 0], max: [44, 20] });
  doc = withNode(doc, { kind: 'extrude', sketch: 2, height: 20 });
  const ev = evaluateDoc(doc, 1);
  assert.ok(ev.ok);
  assert.equal(ev.bodies.length, 2);

  const edgeA = ev.bodies[0].mesh.edges.findIndex(e => e.straight && e.names.length > 0);
  const faceB = ev.bodies[1].mesh.faces.findIndex(f => f.kind === 'plane' && f.name);
  assert.ok(edgeA >= 0 && faceB >= 0);

  const tabCmd = commands.find(c => c.id === 'tab-and-slot')!;
  const tabCtx: Ctx = { doc, bodies: ev.bodies, selection: { bodies: [], faces: [{ body: 1, face: faceB }], edges: [{ body: 0, edge: edgeA }], sketches: [] } };
  assert.equal(tabCmd.available(tabCtx).ok, true);
  const tabH = tabCmd.handles!(tabCtx, tabCmd.defaults!(tabCtx));
  assert.deepEqual(tabH.map(h => h.key), ['height', 'length']);
  assert.equal(tabH[1].scale, 2);

  const dogCmd = commands.find(c => c.id === 'dogbone')!;
  const dogCtx: Ctx = { doc, bodies: ev.bodies, selection: { bodies: [], faces: [], edges: [{ body: 0, edge: edgeA }], sketches: [] } };
  assert.equal(dogCmd.available(dogCtx).ok, true);
  const dogH = dogCmd.handles!(dogCtx, dogCmd.defaults!(dogCtx));
  assert.equal(dogH.length, 1);
  assert.equal(dogH[0].key, 'bitDiameter');
  assert.equal(dogH[0].scale, 2);
});

test('end-cap and weld-bead expose 3D thickness and leg handles on frame members', () => {
  const doc: StudioDoc = withNode(emptyDoc(), {
    kind: 'frame',
    points: [[0, 0, 0], [100, 0, 0]],
    segments: [[0, 1]],
    section: { kind: 'rect-tube', width: 20, height: 20, wall: 2, outerRadius: 0 },
  });
  const ev = evaluateDoc(doc, 1);
  assert.ok(ev.ok, ev.ok ? '' : ev.error.detail);
  assert.ok(ev.bodies.length >= 1);

  const ctx: Ctx = { doc, bodies: ev.bodies, selection: { bodies: [0], faces: [], edges: [], sketches: [] } };

  const capCmd = commands.find(c => c.id === 'end-cap')!;
  assert.equal(capCmd.available(ctx).ok, true);
  const capH = capCmd.handles!(ctx, { end: 'end', fit: 'over', t: 5 });
  assert.equal(capH.length, 1);
  assert.equal(capH[0].key, 't');
  assert.ok(Math.abs(capH[0].dir[0] - 1) < 1e-6);
  assert.ok(Math.abs(capH[0].at[0] - 105) < 1e-6);

  const weldCmd = commands.find(c => c.id === 'weld-bead')!;
  assert.equal(weldCmd.available(ctx).ok, true);
  const weldH = weldCmd.handles!(ctx, { end: 'end', leg: 4, inner: 'no' });
  assert.equal(weldH.length, 1);
  assert.equal(weldH[0].key, 'leg');
  assert.ok(Math.abs(weldH[0].dir[0] + 1) < 1e-6);
  assert.ok(Math.abs(weldH[0].at[0] - 96) < 1e-6);
});
