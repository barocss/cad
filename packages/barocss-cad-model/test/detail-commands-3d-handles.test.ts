import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc, withNode, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc } from '../src/engine/evaluate';
import { commands, type Ctx } from '../src/app/commands';

test('cell-grid exposes depth (with raised/cut flipOnZero), cellSize, and optional region handles', () => {
  let doc: StudioDoc = emptyDoc();
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [50, 30] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 10 });
  const ev = evaluateDoc(doc, 1);
  assert.ok(ev.ok);

  const topFace = ev.bodies[0].mesh.faces.find(f => f.normal[2] > 0.9);
  assert.ok(topFace);
  const ctx: Ctx = { doc, bodies: ev.bodies, selection: { bodies: [], faces: [{ body: 0, face: topFace.index }], edges: [], sketches: [] } };
  const cmd = commands.find(c => c.id === 'cell-grid')!;
  assert.equal(cmd.available(ctx).ok, true);

  const raisedH = cmd.handles!(ctx, { ...cmd.defaults!(ctx), mode: 'raised', depth: 2, boundary: 'rectangle', width: 24, height: 16 });
  assert.deepEqual(raisedH.map(h => h.key), ['depth', 'cellSize', 'width', 'height']);
  assert.ok(Math.abs(raisedH[0].dir[2] - 1) < 1e-6);
  assert.deepEqual(raisedH[0].flipOnZero, { key: 'mode', normal: 'raised', flipped: 'cut', minAbs: 0.1 });

  const cutThroughH = cmd.handles!(ctx, { ...cmd.defaults!(ctx), mode: 'cut', through: 'yes', boundary: 'face' });
  assert.deepEqual(cutThroughH.map(h => h.key), ['cellSize']);
});

test('cylindrical-wrap exposes radial height 3D handle on a cylinder wall', () => {
  let doc: StudioDoc = emptyDoc();
  doc = withNode(doc, { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 15 });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 40 });
  const ev = evaluateDoc(doc, 1);
  assert.ok(ev.ok);

  const cmd = commands.find(c => c.id === 'cylindrical-wrap')!;
  const curvedFaces = ev.bodies[0].mesh.faces.filter(f => f.kind === 'curved');
  const validFace = curvedFaces.find(f => cmd.available({
    doc,
    bodies: ev.bodies,
    selection: { bodies: [], faces: [{ body: 0, face: f.index }], edges: [], sketches: [] },
  }).ok);
  assert.ok(validFace, 'expected a valid cylindrical wrap wall face');

  const ctx: Ctx = { doc, bodies: ev.bodies, selection: { bodies: [], faces: [{ body: 0, face: validFace.index }], edges: [], sketches: [] } };
  const handles = cmd.handles!(ctx, cmd.defaults!(ctx));
  assert.equal(handles.length, 1);
  assert.equal(handles[0].key, 'height');
});

test('text command exposes height (+Z) and size (+Y) 3D drag handles', () => {
  const ctx: Ctx = { doc: emptyDoc(), bodies: [], selection: { bodies: [], faces: [], edges: [], sketches: [] } };
  const cmd = commands.find(c => c.id === 'text')!;
  const handles = cmd.handles!(ctx, { height: 4, size: 12 });
  assert.deepEqual(handles.map(h => h.key), ['height', 'size']);
  assert.deepEqual(handles[0].at, [0, 0, 4]);
  assert.deepEqual(handles[1].at, [0, 12, 0]);
});
