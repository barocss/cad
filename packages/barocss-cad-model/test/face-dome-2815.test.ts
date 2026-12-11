import assert from 'node:assert/strict';
import test from 'node:test';
import { commands, editFields, type Ctx } from '../src/app';
import { withNode } from '../src/doc/graph';
import { emptyDoc } from '../src/doc/types';
import { evaluateDoc } from '../src/engine/evaluate';
import { featureLabel } from '../src/doc/labels';

function makeCylinderDoc() {
  let doc = emptyDoc();
  doc = withNode(doc, { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 15 });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 16 });
  return doc;
}

function makeCtx(doc: ReturnType<typeof emptyDoc>, faceFilter: (f: { name: string }) => boolean): Ctx {
  const evaluated = evaluateDoc(doc);
  assert.equal(evaluated.error, undefined, evaluated.error?.message);
  const bodyIdx = 0;
  const body = evaluated.bodies[bodyIdx];
  assert.ok(body, 'expected evaluated body');
  const faceIdx = body.mesh.faces.findIndex(faceFilter);
  assert.ok(faceIdx >= 0, 'expected matching face');
  return {
    doc,
    bodies: evaluated.bodies,
    selection: {
      bodies: [],
      faces: [{ body: bodyIdx, face: faceIdx }],
      edges: [],
      vertices: [],
      sketches: [],
    },
  } as unknown as Ctx;
}

test('face-dome command raises convex elliptical dome on cylinder top, exposes 3D height handle, and edits to concave spherical dish in Inspector', () => {
  const domeCmd = commands.find(c => c.id === 'face-dome');
  assert.ok(domeCmd, 'face-dome command must be registered');

  const baseDoc = makeCylinderDoc();
  const ctx = makeCtx(baseDoc, f => f.name.includes('top'));
  assert.equal(domeCmd.available(ctx).ok, true);

  const defaults = domeCmd.defaults!(ctx);
  assert.equal(defaults.height, 5);
  assert.equal(defaults.shape, 'elliptical');
  assert.equal(defaults.direction, 'convex');

  const handles = domeCmd.handles!(ctx, { ...defaults, height: 7 });
  assert.equal(handles.length, 1);
  assert.equal(handles[0].key, 'height');
  assert.ok(Math.abs(handles[0].at[2] - 23) < 1e-6, `expected handle apex at z=23, got ${handles[0].at[2]}`);
  assert.deepEqual(handles[0].flipOnZero, { key: 'direction', normal: 'convex', flipped: 'concave', minAbs: 0.5 });

  const domedDoc = domeCmd.build(ctx, { ...defaults, height: 7 });
  const evalConvex = evaluateDoc(domedDoc);
  assert.equal(evalConvex.error, undefined, evalConvex.error?.message);
  assert.equal(evalConvex.bodies.length, 1);
  const boundsConvex = evalConvex.bodies[0].mesh.bounds;
  assert.ok(boundsConvex.max[2] > 22.4, `expected convex dome Z > 22.4, got ${boundsConvex.max[2]}`);

  const domeIdx = domedDoc.nodes.length - 1;
  assert.equal(featureLabel(domedDoc.nodes[domeIdx], domeIdx, domedDoc.nodes), 'Dome 7');

  // Edit via Inspector fields -> switch to concave spherical dish with 3 mm rim inset
  const fields = editFields(domedDoc.nodes, domeIdx, undefined, domedDoc.parameters);
  const byKey = new Map(fields.map(f => [f.key, f]));
  assert.ok(byKey.has('height'));
  assert.ok(byKey.has('shape'));
  assert.ok(byKey.has('direction'));
  assert.ok(byKey.has('inset'));
  assert.ok(byKey.has('style'));

  let editedNodes = byKey.get('direction')!.set(domedDoc.nodes, 'concave');
  editedNodes = editFields(editedNodes, domeIdx, undefined, domedDoc.parameters).find(f => f.key === 'shape')!.set(editedNodes, 'spherical');
  editedNodes = editFields(editedNodes, domeIdx, undefined, domedDoc.parameters).find(f => f.key === 'inset')!.set(editedNodes, 3);
  editedNodes = editFields(editedNodes, domeIdx, undefined, domedDoc.parameters).find(f => f.key === 'height')!.set(editedNodes, 4);

  assert.equal(featureLabel(editedNodes[domeIdx], domeIdx, editedNodes), 'Dish 4 · sph');
  const evalConcave = evaluateDoc({ ...domedDoc, nodes: editedNodes });
  assert.equal(evalConcave.error, undefined, evalConcave.error?.message);
  assert.ok(evalConcave.bodies[0].mesh.bounds.max[2] <= 16.05, `expected concave dish top <= 16.05, got ${evalConcave.bodies[0].mesh.bounds.max[2]}`);
});

test('face-dome rejects curved cylindrical side faces', () => {
  const domeCmd = commands.find(c => c.id === 'face-dome')!;
  const baseDoc = makeCylinderDoc();
  const ctx = makeCtx(baseDoc, f => f.name.includes('side'));
  const avail = domeCmd.available(ctx);
  assert.equal(avail.ok, false);
});
