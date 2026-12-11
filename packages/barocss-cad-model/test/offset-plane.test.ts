import test from 'node:test';
import assert from 'node:assert/strict';
import {
  emptyDoc,
  withNode,
  isConstructionPlaneNode,
  isSolidNode,
  type StudioDoc,
} from '../src/engine/doc';
import { featureLabel } from '../src/doc/labels';
import { bodyNodeOf, featureId } from '../src/doc/ids';
import { evaluateDoc, partBreps } from '../src/engine/evaluate';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';
import {
  evaluateConstructionPlaneNode,
  constructionPlaneIndices,
} from '../src/engine/constructionPlanes';
import { commands, type Ctx } from '../src/app/commands';
import { editFields } from '../src/app/editFields';

test('offset-plane command builds, exposes 3D offset handle, supports onPick, and drives downstream sketch+extrude', async () => {
  let doc: StudioDoc = emptyDoc();
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 20] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 10 });

  const ev0 = evaluateDoc(doc, 1);
  assert.ok(ev0.ok);
  const topFace = ev0.bodies[0].mesh.faces.find(f => f.kind === 'plane' && f.normal[2] > 0.9);
  assert.ok(topFace, 'expected top planar face');

  const cmd = commands.find(c => c.id === 'offset-plane');
  assert.ok(cmd, 'offset-plane command should be registered');

  const ctx: Ctx = {
    doc,
    bodies: ev0.bodies,
    selection: { bodies: [], faces: [{ body: 0, face: topFace.index }], edges: [], sketches: [] },
  };
  assert.equal(cmd.available(ctx).ok, true);

  const defaults = cmd.defaults!(ctx);
  assert.ok(String(defaults.source).startsWith('face:0:'));
  assert.equal(defaults.offset, 20);

  // 3D drag handle sits at face centroid + normal * offset along face normal
  const handles = cmd.handles!(ctx, defaults);
  assert.equal(handles.length, 1);
  assert.equal(handles[0].key, 'offset');
  assert.ok(Math.abs(handles[0].dir[2] - 1) < 1e-6);
  assert.ok(Math.abs(handles[0].at[2] - 30) < 1e-6);

  // Flipped normal reverses drag direction
  const flippedHandles = cmd.handles!(ctx, { ...defaults, offset: 15, flip: 'flipped' });
  assert.equal(flippedHandles.length, 1);
  assert.ok(Math.abs(flippedHandles[0].dir[2] + 1) < 1e-6);
  assert.ok(Math.abs(flippedHandles[0].at[2] - (10 - 15)) < 1e-6);

  // onPick updates source when clicking another planar face
  const sideFace = ev0.bodies[0].mesh.faces.find(f => f.kind === 'plane' && Math.abs(f.normal[0]) > 0.9);
  assert.ok(sideFace);
  const picked = cmd.onPick!(ctx, defaults, { face: { body: 0, face: sideFace.index }, edge: null });
  assert.ok(picked && picked.source !== defaults.source);

  // Build offset-plane + downstream sketch + extrude on it
  let built = cmd.build(ctx, { ...defaults, offset: 25 });
  assert.equal(built.nodes.length, 3);
  assert.equal(built.nodes[2].kind, 'offset-plane');
  assert.equal(isConstructionPlaneNode(built.nodes[2]), true);
  assert.equal(isSolidNode(built.nodes[2]), false);
  assert.ok(featureLabel(built.nodes[2], 2, built.nodes).includes('Offset plane'));
  assert.deepEqual(constructionPlaneIndices(built.nodes), [2]);

  built = withNode(built, { kind: 'sketch', profile: 'rectangle', planeRef: 2, min: [-5, -5], max: [5, 5] });
  built = withNode(built, { kind: 'extrude', sketch: 3, height: 8 });

  const ev1 = evaluateDoc(built, 1);
  assert.ok(ev1.ok, ev1.ok ? '' : ev1.error.detail);
  const breps = new Map<string, ReturnType<typeof partBreps>[number]['brep']>();
  for (const b of partBreps(built)) {
    const ref = bodyNodeOf(built.nodes, b.key);
    const fid = ref ? featureId(built.nodes, ref.node) : b.key;
    breps.set(fid, b.brep);
  }
  const planeEval = evaluateConstructionPlaneNode(built, 2, undefined, breps);
  assert.equal(planeEval.kind, 'offset-plane');
  assert.ok(Math.abs(planeEval.plane.origin[2] - 35) < 1e-6);

  // Chained offset-plane referencing plane:2 exposes a 3D drag handle too
  const ctx2: Ctx = { doc: built, bodies: ev1.bodies, selection: { bodies: [], faces: [], edges: [], sketches: [] } };
  const chainedHandles = cmd.handles!(ctx2, { source: 'plane:2', offset: 12, flip: 'forward' });
  assert.equal(chainedHandles.length, 1);
  assert.ok(Math.abs(chainedHandles[0].at[2] - 47) < 1e-6);

  // Edit fields expose Offset and Normal
  const fields = editFields(built.nodes, 2);
  assert.ok(fields.some(f => f.key === 'offset'));
  assert.ok(fields.some(f => f.key === 'flip'));

  // Roundtrip via .bcad container
  const encoded = await encodeStudioFile(built);
  const decoded = await readStudioFile(encoded);
  assert.equal(decoded.doc.nodes[2].kind, 'offset-plane');
});

test('plane-at-angle command exposes a 3D world-plane arc handle', () => {
  let doc: StudioDoc = emptyDoc();
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [30, 20] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 15 });
  const ev = evaluateDoc(doc, 1);
  assert.ok(ev.ok);

  const cmd = commands.find(c => c.id === 'plane-at-angle')!;
  const ctx: Ctx = { doc, bodies: ev.bodies, selection: { bodies: [], faces: [], edges: [], sketches: [] } };
  const defaults = cmd.defaults!(ctx);
  const handles = cmd.handles!(ctx, defaults);
  assert.equal(handles.length, 1);
  assert.equal(handles[0].key, 'angleDeg');
  assert.equal(handles[0].arc?.worldPlane, true);
});
