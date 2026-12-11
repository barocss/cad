import assert from 'node:assert/strict';
import test from 'node:test';
import { commands, type Ctx } from '../src/app/commands';
import { editFields } from '../src/app/editFields';
import { checkNode } from '../src/chat/features';
import { starterDoc } from '../src/doc';
import { withNode } from '../src/doc/graph';
import { featureLabel } from '../src/doc/labels';
import { evaluateDoc } from '../src/engine/evaluate';

test('offsetSurfaceCommand creates an open sheet body offset from picked face with live 3D normal handle', () => {
  const doc = starterDoc();
  const ev = evaluateDoc(doc, 1);
  assert.ok(ev.ok && ev.bodies.length === 1);
  const topFace = ev.bodies[0].mesh.faces.find(f => f.kind === 'plane' && f.normal[2] > 0.9);
  assert.ok(topFace, 'expected top face on Bracket-01');

  const cmd = commands.find(c => c.id === 'offset-surface');
  assert.ok(cmd, 'expected offset-surface command registered');

  const emptyCtx: Ctx = { doc, bodies: ev.bodies, selection: { bodies: [0], faces: [], edges: [], sketches: [] } };
  assert.equal(cmd.available(emptyCtx).ok, false, 'should require face selection');

  const ctx: Ctx = { doc, bodies: ev.bodies, selection: { bodies: [], faces: [{ body: 0, face: topFace.index }], edges: [], sketches: [] } };
  assert.equal(cmd.available(ctx).ok, true);

  const defaults = cmd.defaults!(ctx);
  assert.equal(defaults.distance, 5);
  assert.equal(defaults.flip, 'normal');

  const hs = cmd.handles!(ctx, defaults);
  assert.equal(hs.length, 1);
  assert.equal(hs[0].key, 'distance');
  assert.ok(hs[0].dir[2] > 0.99, 'normal handle should point +Z on top face');
  assert.ok(Math.abs(hs[0].at[2] - (topFace.centroid[2] + 5)) < 1e-6);

  const flippedHs = cmd.handles!(ctx, { ...defaults, flip: 'flip' });
  assert.ok(flippedHs[0].dir[2] < -0.99, 'flipped handle should point -Z');

  const nextDoc = cmd.build!(ctx, { distance: 6, flip: 'normal' });
  const nodeIdx = nextDoc.nodes.length - 1;
  const node = nextDoc.nodes[nodeIdx];
  assert.equal(node.kind, 'offset-surface');
  assert.equal(featureLabel(node, nodeIdx, nextDoc.nodes), 'Offset surface 6');

  const ev2 = evaluateDoc(nextDoc, 1);
  assert.ok(ev2.ok, ev2.ok ? '' : ev2.error);
  assert.equal(ev2.bodies.length, 2, 'source solid + new offset sheet body');
  const sheet = ev2.bodies.find(b => b.topology?.kind === 'sheet');
  assert.ok(sheet, 'expected open sheet body from offset-surface');
  assert.ok(Math.abs(sheet.mesh.bounds.min[2] - 14) < 1e-4 && Math.abs(sheet.mesh.bounds.max[2] - 14) < 1e-4);
});

test('offsetSurfaceCommand distance=0 copies multiple adjacent faces and supports Inspector editFields', () => {
  const doc = starterDoc();
  const ev = evaluateDoc(doc, 1);
  assert.ok(ev.ok);
  const topFace = ev.bodies[0].mesh.faces.find(f => f.kind === 'plane' && f.normal[2] > 0.9)!;
  const sideFace = ev.bodies[0].mesh.faces.find(f => f.kind === 'plane' && Math.abs(f.normal[2]) < 0.1)!;
  assert.ok(topFace && sideFace);

  const cmd = commands.find(c => c.id === 'offset-surface')!;
  const ctx: Ctx = {
    doc,
    bodies: ev.bodies,
    selection: { bodies: [], faces: [{ body: 0, face: topFace.index }, { body: 0, face: sideFace.index }], edges: [], sketches: [] },
  };
  assert.equal(cmd.available(ctx).ok, true);

  const copyDoc = cmd.build!(ctx, { distance: 0, flip: 'normal' });
  const idx = copyDoc.nodes.length - 1;
  assert.equal(featureLabel(copyDoc.nodes[idx], idx, copyDoc.nodes), 'Copy surface (2 faces)');

  const evCopy = evaluateDoc(copyDoc, 1);
  assert.ok(evCopy.ok, evCopy.ok ? '' : JSON.stringify(evCopy.error));
  const sheet = evCopy.bodies.find(b => b.topology?.kind === 'sheet');
  assert.ok(sheet && sheet.mesh.faces.length === 2);

  // Edit distance and flip in Inspector editFields
  const fields = editFields(copyDoc.nodes, idx, copyDoc.parameters);
  const distField = fields.find(f => f.key === 'distance');
  const flipField = fields.find(f => f.key === 'flip');
  assert.ok(distField && flipField);
  let edited = { ...copyDoc, nodes: distField.set(copyDoc.nodes, 4) };
  edited = { ...edited, nodes: flipField.set(edited.nodes, 'flip') };
  const editedNode = edited.nodes[idx];
  assert.equal(editedNode.kind, 'offset-surface');
  assert.equal(editedNode.distance, 4);
  assert.equal(editedNode.flip, true);
  assert.equal(featureLabel(editedNode, idx, edited.nodes), 'Offset surface 4 (flipped)');
  assert.equal(evaluateDoc(edited, 1).ok, true);
});

test('offset-surface is admitted via addFeatures / MCP and composes with thicken', () => {
  const doc = starterDoc();
  const ev = evaluateDoc(doc, 1);
  assert.ok(ev.ok);
  const topFace = ev.bodies[0].mesh.faces.find(f => f.kind === 'plane' && f.normal[2] > 0.9)!;
  const body = ev.bodies[0];

  const offsetNode = {
    kind: 'offset-surface' as const,
    version: 1 as const,
    parent: body.ref,
    faces: [topFace.name],
    distance: 3,
  };
  assert.equal(checkNode(offsetNode, doc.nodes, doc.parameters), null);
  const addedDoc = withNode(doc, offsetNode);

  const evSheet = evaluateDoc(addedDoc, 1);
  assert.ok(evSheet.ok, evSheet.ok ? '' : evSheet.error);
  const sheet = evSheet.bodies.find(b => b.topology?.kind === 'sheet');
  assert.ok(sheet);

  const thickenCmd = commands.find(c => c.id === 'thicken')!;
  const sheetIdx = evSheet.bodies.indexOf(sheet);
  const thickenCtx: Ctx = { doc: addedDoc, bodies: evSheet.bodies, selection: { bodies: [sheetIdx], faces: [], edges: [], sketches: [] } };
  assert.equal(thickenCmd.available(thickenCtx).ok, true);
  const thickenedDoc = thickenCmd.build!(thickenCtx, { ...thickenCmd.defaults!(thickenCtx), thickness: 2, side: 'normal' });
  const evThick = evaluateDoc(thickenedDoc, 1);
  assert.ok(evThick.ok, evThick.ok ? '' : evThick.error);
  assert.equal(evThick.bodies.length, 2, 'source solid + thickened offset cover solid');
});
