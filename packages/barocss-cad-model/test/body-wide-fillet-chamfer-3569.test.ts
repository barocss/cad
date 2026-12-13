import test from 'node:test';
import assert from 'node:assert/strict';
import { brepMassProperties, checkBrep } from '@barocss/cad';
import { commands, type Ctx } from '../src/app/commands';
import { emptyDoc, rectanglePart, withNode, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc, partBreps, type BodyResult } from '../src/engine/evaluate';

const filletCmd = commands.find(c => c.id === 'fillet')!;
const chamferCmd = commands.find(c => c.id === 'chamfer')!;

function bodiesOf(doc: StudioDoc): BodyResult[] {
  const r = evaluateDoc(doc, 1);
  assert.ok(r.ok, r.ok ? '' : `${r.error.title}: ${r.error.detail ?? ''}`);
  return r.bodies;
}

function makeCylinderDoc(radius: number, height: number): StudioDoc {
  let doc = emptyDoc();
  doc = withNode(doc, { kind: 'sketch', profile: 'circle', center: [0, 0], radius });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height });
  return doc;
}

test('#3569 (1): Single-body Box selection resolves all 12 sharp edges for Fillet & Chamfer and builds valid closed B-Rep solids', () => {
  const boxDoc = rectanglePart(40, 30, 20);
  const bodies = bodiesOf(boxDoc);
  const baseVol = brepMassProperties(partBreps(boxDoc)[0].brep, 1).volume;
  assert.ok(Math.abs(baseVol - 24000) < 1e-3);

  const ctx: Ctx = { doc: boxDoc, bodies, selection: { faces: [], edges: [], bodies: [0] } };

  // Fillet all 12 box edges via single-body selection
  assert.equal(filletCmd.available(ctx).ok, true);
  assert.deepEqual(filletCmd.steps!(ctx, {}).map(s => s.text), ['12 edges on the picked body']);
  const filletDefaults = filletCmd.defaults!(ctx);
  assert.equal(filletDefaults.radius, 3);
  const filletedDoc = filletCmd.build!(ctx, filletDefaults);
  const filletNode = filletedDoc.nodes[filletedDoc.nodes.length - 1];
  assert.equal(filletNode.kind, 'fillet');
  if (filletNode.kind === 'fillet') {
    assert.equal(filletNode.edges.length, 12, 'Box single-body Fillet must include all 12 sharp edges');
  }
  bodiesOf(filletedDoc);
  const filletedBrep = partBreps(filletedDoc)[0].brep;
  assert.equal(checkBrep(filletedBrep, { strict: true }).valid, true);
  const filletedVol = brepMassProperties(filletedBrep, 1).volume;
  assert.ok(filletedVol > 0 && filletedVol < baseVol - 50, `Expected reduced filleted volume, got ${filletedVol}`);

  // Chamfer all 12 box edges via single-body selection
  assert.equal(chamferCmd.available(ctx).ok, true);
  assert.deepEqual(chamferCmd.steps!(ctx, {}).map(s => s.text), ['12 edges on the picked body']);
  const chamferDefaults = chamferCmd.defaults!(ctx);
  assert.equal(chamferDefaults.distance, 2);
  const chamferedDoc = chamferCmd.build!(ctx, chamferDefaults);
  const chamferNode = chamferedDoc.nodes[chamferedDoc.nodes.length - 1];
  assert.equal(chamferNode.kind, 'chamfer');
  if (chamferNode.kind === 'chamfer') {
    assert.equal(chamferNode.edges.length, 12, 'Box single-body Chamfer must include all 12 sharp edges');
  }
  bodiesOf(chamferedDoc);
  const chamferedBrep = partBreps(chamferedDoc)[0].brep;
  assert.equal(checkBrep(chamferedBrep, { strict: true }).valid, true);
  const chamferedVol = brepMassProperties(chamferedBrep, 1).volume;
  assert.ok(chamferedVol > 0 && chamferedVol < baseVol - 50, `Expected reduced chamfered volume, got ${chamferedVol}`);
});

test('#3569 (2): Small body safely clamps default Fillet radius & Chamfer distance via minEdgeLen * 0.25 (floor 0.5 mm)', () => {
  // 4 x 4 x 4 cube -> minEdgeLen = 4 -> 4 * 0.25 = 1.0 mm (< default 2 mm)
  const smallCube = rectanglePart(4, 4, 4);
  const smallBodies = bodiesOf(smallCube);
  const smallCtx: Ctx = { doc: smallCube, bodies: smallBodies, selection: { faces: [], edges: [], bodies: [0] } };

  const fDefs = filletCmd.defaults!(smallCtx);
  const cDefs = chamferCmd.defaults!(smallCtx);
  assert.equal(fDefs.radius, 1, '4mm cube body-wide fillet default must clamp to 1.0 mm');
  assert.equal(cDefs.distance, 1, '4mm cube body-wide chamfer default must clamp to 1.0 mm');

  // Building with the safe clamped defaults must succeed cleanly without failing preview!
  const filletedSmall = filletCmd.build!(smallCtx, fDefs);
  bodiesOf(filletedSmall);
  assert.equal(checkBrep(partBreps(filletedSmall)[0].brep, { strict: true }).valid, true);

  const chamferedSmall = chamferCmd.build!(smallCtx, cDefs);
  bodiesOf(chamferedSmall);
  assert.equal(checkBrep(partBreps(chamferedSmall)[0].brep, { strict: true }).valid, true);

  // Tiny 1.5 x 1.5 x 1.5 cube -> floor 0.5 mm respected
  const tinyCube = rectanglePart(1.5, 1.5, 1.5);
  const tinyBodies = bodiesOf(tinyCube);
  const tinyCtx: Ctx = { doc: tinyCube, bodies: tinyBodies, selection: { faces: [], edges: [], bodies: [0] } };
  assert.equal(filletCmd.defaults!(tinyCtx).radius, 0.5);
  assert.equal(chamferCmd.defaults!(tinyCtx).distance, 0.5);
});

test('#3569 (3): Single-body Cylinder selection resolves top & bottom rims cleanly (excluding smooth/seam edges)', () => {
  const cylDoc = makeCylinderDoc(12, 30);
  const bodies = bodiesOf(cylDoc);
  const baseVol = brepMassProperties(partBreps(cylDoc)[0].brep, 1).volume;
  const ctx: Ctx = { doc: cylDoc, bodies, selection: { faces: [], edges: [], bodies: [0] } };

  assert.equal(filletCmd.available(ctx).ok, true);
  assert.equal(chamferCmd.available(ctx).ok, true);

  const fDoc = filletCmd.build!(ctx, filletCmd.defaults!(ctx));
  const fNode = fDoc.nodes[fDoc.nodes.length - 1];
  assert.equal(fNode.kind, 'fillet');
  bodiesOf(fDoc);
  const fBrep = partBreps(fDoc)[0].brep;
  assert.equal(checkBrep(fBrep, { strict: true }).valid, true);
  const fVol = brepMassProperties(fBrep, 1).volume;
  assert.ok(fVol > 0 && fVol < baseVol - 20, `Cylinder rim fillet must reduce volume cleanly (got ${fVol} vs ${baseVol})`);

  const cDoc = chamferCmd.build!(ctx, chamferCmd.defaults!(ctx));
  bodiesOf(cDoc);
  const cBrep = partBreps(cDoc)[0].brep;
  assert.equal(checkBrep(cBrep, { strict: true }).valid, true);
  const cVol = brepMassProperties(cBrep, 1).volume;
  assert.ok(cVol > 0 && cVol < baseVol - 20, `Cylinder rim chamfer must reduce volume cleanly (got ${cVol} vs ${baseVol})`);
});

test('#3569 (4): Multi-body selection remains refused and edge/face selection precedence is preserved', () => {
  let twoBoxDoc = rectanglePart(20, 20, 10);
  twoBoxDoc = withNode(twoBoxDoc, { kind: 'sketch', profile: 'rectangle', min: [40, 0], max: [60, 20] });
  twoBoxDoc = withNode(twoBoxDoc, { kind: 'extrude', sketch: 2, height: 10 });
  const bodies = bodiesOf(twoBoxDoc);
  assert.equal(bodies.length, 2);

  // Multi-body selection -> strictly refused
  const multiCtx: Ctx = { doc: twoBoxDoc, bodies, selection: { faces: [], edges: [], bodies: [0, 1] } };
  assert.equal(filletCmd.available(multiCtx).ok, false);
  assert.equal(chamferCmd.available(multiCtx).ok, false);

  // Edge selection takes precedence over body selection
  const edgeAndBodyCtx: Ctx = {
    doc: twoBoxDoc,
    bodies,
    selection: { faces: [], edges: [{ body: 0, edge: 0 }], bodies: [0] },
  };
  const edgeFilletDoc = filletCmd.build!(edgeAndBodyCtx, filletCmd.defaults!(edgeAndBodyCtx));
  const edgeFilletNode = edgeFilletDoc.nodes[edgeFilletDoc.nodes.length - 1];
  assert.equal(edgeFilletNode.kind, 'fillet');
  if (edgeFilletNode.kind === 'fillet') {
    assert.equal(edgeFilletNode.edges.length, 1, 'Explicit edge pick must take precedence over body selection');
  }
});
