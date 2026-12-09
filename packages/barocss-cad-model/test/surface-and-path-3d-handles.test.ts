import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc, withNode, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc } from '../src/engine/evaluate';
import { commands, type Ctx } from '../src/app/commands';

test('plane-along-path exposes tangent 3D slider handle in ratio and distance modes and supports onPick', () => {
  let doc: StudioDoc = emptyDoc();
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 20] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 10 });
  const ev = evaluateDoc(doc, 1);
  assert.ok(ev.ok);

  // Pick a horizontal edge of length 40 along X
  const edgeIdx = ev.bodies[0].mesh.edges.findIndex(
    e => Math.abs(Math.abs(e.b[0] - e.a[0]) - 40) < 1e-4 && Math.abs(e.b[1] - e.a[1]) < 1e-4 && Math.abs(e.b[2] - e.a[2]) < 1e-4,
  );
  assert.ok(edgeIdx >= 0, 'expected 40mm X edge');

  const cmd = commands.find(c => c.id === 'plane-along-path')!;
  const ctx: Ctx = { doc, bodies: ev.bodies, selection: { bodies: [], faces: [], edges: [{ body: 0, edge: edgeIdx }], sketches: [] } };
  const defaults = cmd.defaults!(ctx);
  assert.ok(String(defaults.path).startsWith('edge:0:'));

  // Ratio mode: scale = 1 / 40 = 0.025, positioned at midpoint X = 20
  const ratioHandles = cmd.handles!(ctx, defaults);
  assert.equal(ratioHandles.length, 1);
  assert.equal(ratioHandles[0].key, 't');
  assert.ok(Math.abs((ratioHandles[0].scale ?? 0) - 1 / 40) < 1e-4);
  assert.ok(Math.abs(ratioHandles[0].at[0] - 20) < 1e-4);
  assert.ok(Math.abs(Math.abs(ratioHandles[0].dir[0]) - 1) < 1e-4);

  // Distance mode: key = distanceMm, max = 40
  const distHandles = cmd.handles!(ctx, { ...defaults, mode: 'distance', distanceMm: 10 });
  assert.equal(distHandles.length, 1);
  assert.equal(distHandles[0].key, 'distanceMm');
  assert.ok(Math.abs((distHandles[0].max ?? 0) - 40) < 1e-3);

  // fromEnd reverses handle direction so dragging inward increases distance from end
  const endHandles = cmd.handles!(ctx, { ...defaults, mode: 'distance', distanceMm: 10, fromEnd: 'end' });
  assert.equal(endHandles.length, 1);
  assert.ok(Math.abs(endHandles[0].dir[0] + distHandles[0].dir[0]) < 1e-4);

  // onPick switches path to another picked edge
  const otherEdgeIdx = ev.bodies[0].mesh.edges.findIndex((e, i) => i !== edgeIdx && e.names.some(n => n && !n.includes('+')));
  assert.ok(otherEdgeIdx >= 0);
  const picked = cmd.onPick!(ctx, defaults, { face: null, edge: { body: 0, edge: otherEdgeIdx } });
  assert.ok(picked && picked.path !== defaults.path);
});

test('trim-surface and extend-surface expose 3D drag handles on open sheet bodies', () => {
  let doc: StudioDoc = emptyDoc();
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 10 });
  doc = withNode(doc, {
    kind: 'ruled-surface',
    version: 1,
    parent: { node: 1, side: 'solid' },
    edges: ['n1.side0|n1.top'],
    directionMode: 'normal',
    length: 12,
    draftAngle: 0,
    cornerMode: 'miter',
  });
  const ev = evaluateDoc(doc, 1);
  assert.ok(ev.ok, ev.ok ? '' : ev.error.detail);
  const sheetIdx = ev.bodies.findIndex(b => b.ref?.node === 2);
  assert.ok(sheetIdx >= 0, 'expected open sheet body');

  const ctx: Ctx = { doc, bodies: ev.bodies, selection: { bodies: [sheetIdx], faces: [], edges: [], sketches: [] } };

  const trimCmd = commands.find(c => c.id === 'trim-surface')!;
  assert.equal(trimCmd.available(ctx).ok, true);
  const trimDefaults = trimCmd.defaults!(ctx);
  const trimHandles = trimCmd.handles!(ctx, trimDefaults);
  assert.equal(trimHandles.length, 1);
  assert.equal(trimHandles[0].key, 'offset');

  const extCmd = commands.find(c => c.id === 'extend-surface')!;
  assert.equal(extCmd.available(ctx).ok, true);
  const extHandles = extCmd.handles!(ctx, { mode: 'linear', distance: 12, side: 'u-max' });
  assert.equal(extHandles.length, 1);
  assert.equal(extHandles[0].key, 'distance');
  assert.deepEqual(extHandles[0].dir, [1, 0, 0]);
  assert.ok(extHandles[0].at[0] > 40);
});

test('surface-emboss exposes depth handle with emboss/deboss flipOnZero and hides in split-face mode', () => {
  let doc: StudioDoc = emptyDoc();
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 20] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 10 });
  doc = withNode(doc, { kind: 'sketch', profile: 'circle', center: [20, 10], radius: 4 });
  const ev = evaluateDoc(doc, 1);
  assert.ok(ev.ok);

  const topFace = ev.bodies[0].mesh.faces.find(f => f.normal[2] > 0.9);
  assert.ok(topFace);
  const ctx: Ctx = { doc, bodies: ev.bodies, selection: { bodies: [], faces: [{ body: 0, face: topFace.index }], edges: [], sketches: [2] } };

  const cmd = commands.find(c => c.id === 'surface-emboss')!;
  assert.equal(cmd.available(ctx).ok, true);

  const embossHandles = cmd.handles!(ctx, { mode: 'emboss', depth: 3, dx: 0, dy: 0, dz: 0 });
  assert.equal(embossHandles.length, 1);
  assert.equal(embossHandles[0].key, 'depth');
  assert.ok(Math.abs(embossHandles[0].dir[2] - 1) < 1e-4);
  assert.ok(Math.abs(embossHandles[0].at[2] - 13) < 1e-4);
  assert.deepEqual(embossHandles[0].flipOnZero, { key: 'mode', normal: 'emboss', flipped: 'deboss', minAbs: 0.05 });

  const debossHandles = cmd.handles!(ctx, { mode: 'deboss', depth: 2, dx: 0, dy: 0, dz: 0 });
  assert.equal(debossHandles.length, 1);
  assert.ok(Math.abs(debossHandles[0].dir[2] + 1) < 1e-4);
  assert.ok(Math.abs(debossHandles[0].at[2] - 8) < 1e-4);

  assert.equal(cmd.handles!(ctx, { mode: 'split-face', depth: 2, dx: 0, dy: 0, dz: 0 }).length, 0);
});
