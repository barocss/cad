import assert from 'node:assert/strict';
import test from 'node:test';
import { blindDrillPointHeight } from '@barocss/cad';
import { commandById, type Ctx } from '../src/app/commands';
import { editFields } from '../src/app/editFields';
import { rectanglePart, withNode, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc } from '../src/engine/evaluate';

const holeCmd = commandById('hole')!;
const linCmd = commandById('linear-pattern')!;
const circCmd = commandById('circular-pattern')!;
const mirCmd = commandById('mirror')!;
const splitCmd = commandById('split')!;

function bodyCtx(doc: StudioDoc, bodyIndex = 0): Ctx {
  const ev = evaluateDoc(doc, 1);
  assert.ok(ev.ok, ev.ok ? '' : `${ev.error.title}: ${ev.error.detail}`);
  return { doc, bodies: ev.bodies, selection: { bodies: [bodyIndex], faces: [], edges: [] } };
}

test('#1173 Hole & Blind-Drill work on tilted planar faces and non-+Z faces', () => {
  // Create a 40x40x30 block and split off a 45° oblique top face (normal [1, 0, 1])
  const base = rectanglePart(40, 40, 30);
  const splitCtx = bodyCtx(base);
  const wedgeDoc = splitCmd.build!(splitCtx, { axis: 'n', nx: 1, ny: 0, nz: 1, at: 45, outputSide: 'negative' });
  const wedgeEv = evaluateDoc(wedgeDoc, 1);
  assert.ok(wedgeEv.ok);
  const wedgeBody = wedgeEv.bodies[0];
  const baseVol = wedgeBody.volume!;

  const tiltedFaceIdx = wedgeBody.mesh.faces.findIndex(
    f => f.kind === 'plane' && Math.abs(f.normal[0]) > 0.5 && Math.abs(f.normal[2]) > 0.5,
  );
  assert.ok(tiltedFaceIdx >= 0, 'found 45° tilted planar face');

  const hCtx: Ctx = {
    doc: wedgeDoc,
    bodies: wedgeEv.bodies,
    selection: { bodies: [], edges: [], faces: [{ body: 0, face: tiltedFaceIdx }] },
  };
  assert.deepEqual(holeCmd.available!(hCtx), { ok: true });

  // 1) Blind hole perpendicular into the 45° tilted planar face
  const defs = holeCmd.defaults!(hCtx);
  const blindDoc = holeCmd.build!(hCtx, { ...defs, type: 'blind', d: 6, depth: 8 });
  const blindEv = evaluateDoc(blindDoc, 1);
  assert.ok(blindEv.ok, blindEv.ok ? '' : blindEv.error.detail);
  const expectedBlindRemoved = Math.PI * 3 * 3 * 8;
  assert.ok(Math.abs((baseVol - blindEv.bodies[0].volume!) - expectedBlindRemoved) < 0.25);

  // 2) Blind with drill point perpendicular into the 45° tilted planar face
  const drillDoc = holeCmd.build!(hCtx, { ...defs, type: 'blind-drill', d: 6, drillDepth: 6, pointAngle: 118 });
  const drillEv = evaluateDoc(drillDoc, 1);
  assert.ok(drillEv.ok, drillEv.ok ? '' : drillEv.error.detail);
  const expectedDrillRemoved = Math.PI * 3 * 3 * (6 + blindDrillPointHeight(3, 118) / 3);
  assert.ok(Math.abs((baseVol - drillEv.bodies[0].volume!) - expectedDrillRemoved) < 0.25);

  // 3) Blind with drill point on a vertical side wall (non-+Z cardinal face)
  const sideIdx = wedgeBody.mesh.faces.findIndex(f => f.kind === 'plane' && Math.abs(f.normal[1] + 1) < 1e-6);
  assert.ok(sideIdx >= 0);
  const sideCtx: Ctx = {
    doc: wedgeDoc,
    bodies: wedgeEv.bodies,
    selection: { bodies: [], edges: [], faces: [{ body: 0, face: sideIdx }] },
  };
  const sideDefs = holeCmd.defaults!(sideCtx);
  const sideDrillDoc = holeCmd.build!(sideCtx, { ...sideDefs, type: 'blind-drill', d: 5, drillDepth: 5, x: 12, y: 10 });
  const sideDrillEv = evaluateDoc(sideDrillDoc, 1);
  assert.ok(sideDrillEv.ok, sideDrillEv.ok ? '' : sideDrillEv.error.detail);
});

test('#1173 Circular Pattern supports X/Y non-90° spreads, custom 3D axis vectors, and History editing', () => {
  const base = withNode(
    withNode(rectanglePart(8, 6, 4), { kind: 'translate', parent: { node: 1, side: 'solid' }, offset: [0, 18, 0] }),
    { kind: 'translate', parent: { node: 2, side: 'solid' }, offset: [0, 0, 0] },
  );
  const ctx = bodyCtx(base);
  const unitVol = ctx.bodies[0].volume!;

  // 1) X-axis 5-copy partial 240° spread (60° steps) with custom Y/Z pivot
  const xDoc = circCmd.build!(ctx, { axis: 'x', count: 5, span: 240, py: -2, pz: 1, result: 'one' });
  const xEv = evaluateDoc(xDoc, 1);
  assert.ok(xEv.ok, xEv.ok ? '' : xEv.error.detail);
  assert.ok(Math.abs(xEv.bodies[0].volume! - 5 * unitVol) < 0.1);

  // Edit span in History on X-axis circular pattern
  const spanField = editFields(xDoc.nodes, xDoc.nodes.length - 1).find(f => f.key === 'span');
  assert.ok(spanField && spanField.kind === 'number');
  const editedDoc = { ...xDoc, nodes: spanField.set(xDoc.nodes, 360) };
  const editedEv = evaluateDoc(editedDoc, 1);
  assert.ok(editedEv.ok);
  assert.ok(Math.abs(editedEv.bodies[0].volume! - 5 * unitVol) < 0.1);

  // 2) Custom 3D axis vector ([1, 1, 0]) circular pattern
  const customDoc = circCmd.build!(ctx, { axis: 'n', ax: 1, ay: 1, az: 0, count: 3, span: 360, px: 0, py: 0, pz: -10, result: 'separate' });
  const customEv = evaluateDoc(customDoc, 1);
  assert.ok(customEv.ok, customEv.ok ? '' : customEv.error.detail);
  assert.equal(customEv.bodies.length, 3);
});

test('#1173 Linear Pattern supports oblique non-cardinal 3D direction vectors in spacing and span modes', () => {
  const base = rectanglePart(6, 6, 5);
  const ctx = bodyCtx(base);
  const unitVol = ctx.bodies[0].volume!;

  // Spacing mode along [3, 4, 0] (unit [0.6, 0.8, 0]) * 20 mm -> [12, 16, 0] step
  const spDoc = linCmd.build!(ctx, { ...linCmd.defaults!(ctx), axis: 'n', dx: 3, dy: 4, dz: 0, spacing: 20, count: 3, result: 'separate' });
  const spEv = evaluateDoc(spDoc, 1);
  assert.ok(spEv.ok, spEv.ok ? '' : spEv.error.detail);
  assert.equal(spEv.bodies.length, 3);

  // Total span mode along [1, 1, 1]
  const spanDoc = linCmd.build!(ctx, { ...linCmd.defaults!(ctx), axis: 'n', dx: 1, dy: 1, dz: 1, distanceMode: 'span', span: 40, count: 3, result: 'one' });
  const spanEv = evaluateDoc(spanDoc, 1);
  assert.ok(spanEv.ok, spanEv.ok ? '' : spanEv.error.detail);
  assert.ok(Math.abs(spanEv.bodies[0].volume! - 3 * unitVol) < 0.1);
});

test('#1173 Mirror supports tilted planar face pick, custom normal plane, and associative face tracking', () => {
  // 1) Custom oblique mirror plane (normal [1, 1, 0], at = 30)
  const base = rectanglePart(12, 10, 8);
  const ctx = bodyCtx(base);
  const unitVol = ctx.bodies[0].volume!;
  const obMirDoc = mirCmd.build!(ctx, { plane: 'n', nx: 1, ny: 1, nz: 0, at: 25, result: 'separate' });
  const obMirEv = evaluateDoc(obMirDoc, 1);
  assert.ok(obMirEv.ok, obMirEv.ok ? '' : obMirEv.error.detail);
  assert.equal(obMirEv.bodies.length, 2);
  assert.ok(Math.abs(obMirEv.bodies[1].volume! - unitVol) < 0.1);

  // 2) Associative face mirror tracks upstream sketch width edits automatically
  const rightFaceIdx = ctx.bodies[0].mesh.faces.findIndex(f => f.nativeAxisPlane?.axis === 'x' && f.nativeAxisPlane.at === 12);
  assert.ok(rightFaceIdx >= 0);
  const pickedVals = mirCmd.onPick!(ctx, mirCmd.defaults!(ctx), { face: { body: 0, face: rightFaceIdx }, edge: null, body: 0 });
  assert.ok(!('error' in pickedVals));
  const assocDoc = mirCmd.build!(ctx, { ...pickedVals, planeMode: 'associative', result: 'combined' });
  const assocEv1 = evaluateDoc(assocDoc, 1);
  assert.ok(assocEv1.ok);
  assert.ok(Math.abs(assocEv1.bodies[0].mesh.bounds.max[0] - 24) < 1e-3);

  // Edit upstream rectangle width from 12 -> 18: associative mirror plane moves to X=18 so combined body spans [0, 36]!
  const sk = assocDoc.nodes[0];
  assert.ok(sk.kind === 'sketch' && sk.profile === 'rectangle');
  const resizedDoc: StudioDoc = {
    ...assocDoc,
    nodes: [{ ...sk, max: [18, 10] }, ...assocDoc.nodes.slice(1)],
  };
  const assocEv2 = evaluateDoc(resizedDoc, 1);
  assert.ok(assocEv2.ok);
  assert.ok(Math.abs(assocEv2.bodies[0].mesh.bounds.max[0] - 36) < 1e-3);
});
