// Integration & conformance tests for extended construction planes (#1193):
// `tangent-plane`, `plane-at-angle`, `three-point-plane`, `midplane`.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  emptyDoc,
  withNode,
  usesOf,
  isSolidNode,
  isConstructionPlaneNode,
  type StudioDoc,
} from '../src/engine/doc';
import { bodyNodeOf, featureId } from '../src/doc/ids';
import { featureLabel } from '../src/doc/labels';
import { evaluateDoc, partBreps } from '../src/engine/evaluate';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';
import {
  constructionPlaneIndices,
  evaluateConstructionPlaneNode,
  resolvedConstructionPlanes,
} from '../src/engine/constructionPlanes';
import {
  MidplaneNodeSchema,
  PlaneAtAngleNodeSchema,
  TangentPlaneNodeSchema,
  ThreePointPlaneNodeSchema,
  parseCoreModelNode,
} from '../src/schema/nodes';
import { commands, type Ctx } from '../src/app/commands';
import { editFields } from '../src/app/editFields';
import { checkNode, deleteFeature } from '../src/chat/features';

const dot3 = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub3 = (a: readonly number[], b: readonly number[]) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const len3 = (a: readonly number[]) => Math.hypot(a[0], a[1], a[2]);
const distToPlane = (p: readonly number[], pl: { origin: readonly number[]; normal: readonly number[] }) =>
  Math.abs(dot3(sub3(p, pl.origin), pl.normal));

function assertOrthonormal(pl: { origin: readonly number[]; normal: readonly number[]; xAxis: readonly number[] }, tol = 1e-9) {
  assert.ok(Math.abs(len3(pl.normal) - 1) <= tol);
  assert.ok(Math.abs(len3(pl.xAxis) - 1) <= tol);
  assert.ok(Math.abs(dot3(pl.normal, pl.xAxis)) <= tol);
}

test('4 construction plane modes evaluate accurately, roundtrip via .bcad, and drive downstream sketch->extrude->hole->align', async () => {
  let doc: StudioDoc = emptyDoc();
  doc = { ...doc, parameters: { CylR: 20, BoxW: 40, TiltDeg: 35 } };

  // 0: cylinder sketch, 1: cylinder (R=20, H=50)
  doc = withNode(doc, { kind: 'sketch', profile: 'circle', center: [0, 0], radius: { parameter: 'CylR' } });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 50 });

  // 2: tangent-plane on cylinder side0 at 0 deg (+X)
  doc = withNode(doc, {
    kind: 'tangent-plane',
    name: 'CylTan',
    source: { parent: { node: 1, side: 'solid' }, faces: ['n1.side0'] },
    angleDeg: 0,
  });

  // 3: box sketch, 4: box (X: [50..50+BoxW], Y: [0..20], Z: [0..30])
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [50, 0], max: [{ parameter: 'BoxW', offset: 50 }, 20] });
  doc = withNode(doc, { kind: 'extrude', sketch: 3, height: 30 });

  // 5: midplane between box X=50 face (side3) and X=50+BoxW face (side1)
  doc = withNode(doc, {
    kind: 'midplane',
    name: 'BoxMid',
    a: { kind: 'face', parent: { node: 4, side: 'solid' }, faces: ['n4.side3'] },
    b: { kind: 'face', parent: { node: 4, side: 'solid' }, faces: ['n4.side1'] },
  });

  // 6: plane-at-angle rotated 35 deg about box top edge along X (n4.top_e0 or datum Y)
  doc = withNode(doc, {
    kind: 'plane-at-angle',
    name: 'AngTilt',
    axis: { kind: 'datum', axis: 'y' },
    angleDeg: { parameter: 'TiltDeg' },
  });

  // 7: three-point-plane using sketch-point and 3D points
  doc = withNode(doc, {
    kind: 'three-point-plane',
    name: 'TriDatum',
    points: [
      { kind: 'point', point: [50, 0, 30] },
      { kind: 'sketch-point', sketch: 3, point: 1 },
      { kind: 'point', point: [50, 20, 0] },
    ],
  });

  // 8-10: downstream sketch -> extrude boss -> hole on tangent plane (node 2)
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', planeRef: 2, min: [-5, -5], max: [5, 5] });
  doc = withNode(doc, { kind: 'extrude', sketch: 8, height: 12 });
  doc = withNode(doc, { kind: 'hole', parent: { node: 9, side: 'solid' }, planeRef: 2, center: [0, 0], radius: 2, depth: 12 });

  // 11-12: align a small block onto midplane (node 5)
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [8, 8] });
  doc = withNode(doc, { kind: 'extrude', sketch: 11, height: 6 });

  const brepMapFor = (d: StudioDoc) => {
    const map = new Map<string, ReturnType<typeof partBreps>[number]['brep']>();
    for (const b of partBreps(d)) {
      const ref = bodyNodeOf(d.nodes, b.key);
      const fid = ref ? featureId(d.nodes, ref.node) : b.key;
      map.set(fid, b.brep);
    }
    return map;
  };
  const evalInitial = evaluateDoc(doc, 1);
  assert.ok(evalInitial.ok, evalInitial.ok ? '' : evalInitial.error.detail);
  const breps = brepMapFor(doc);

  const indices = constructionPlaneIndices(doc.nodes);
  assert.deepEqual(indices, [2, 5, 6, 7]);
  for (const idx of indices) {
    assert.equal(isConstructionPlaneNode(doc.nodes[idx]), true);
    assert.equal(isSolidNode(doc.nodes[idx]), false);
    assert.ok(featureLabel(doc.nodes[idx], idx, doc.nodes).includes('Plane'));
  }

  const allPlanes = resolvedConstructionPlanes(doc, breps);
  assert.equal(allPlanes.length, 4);
  for (const p of allPlanes) assertOrthonormal(p.plane);

  const tp = evaluateConstructionPlaneNode(doc, 2, undefined, breps);
  assert.ok(Math.abs(tp.plane.origin[0] - 20) <= 1e-6);

  const mid = evaluateConstructionPlaneNode(doc, 5, undefined, breps);
  assert.ok(Math.abs(mid.plane.origin[0] - 70) <= 1e-6);

  const ang = evaluateConstructionPlaneNode(doc, 6, undefined, breps);
  assert.ok(Math.abs(Math.abs(ang.plane.normal[2]) - Math.cos((35 * Math.PI) / 180)) <= 1e-6);

  const tri = evaluateConstructionPlaneNode(doc, 7, undefined, breps);
  assert.ok(distToPlane([50, 0, 30], tri.plane) <= 1e-6);
  assert.ok(distToPlane([90, 0, 0], tri.plane) <= 1e-6);
  assert.ok(distToPlane([50, 20, 0], tri.plane) <= 1e-6);

  // Align onto oblique/construction midplane (node 5)
  const docAligned = withNode(doc, {
    kind: 'align',
    version: 1,
    parent: { node: 12, side: 'solid' },
    source: { feature: 'n12', face: 'n12.bottom', axis: 'z', sign: -1 },
    target: { plane: 5 },
    gap: 0,
    lineUp: 'centre',
  });
  const evalAligned = evaluateDoc(docAligned, 2);
  assert.ok(evalAligned.ok, evalAligned.ok ? '' : evalAligned.error.detail);

  // Associativity check: update parameters CylR=28, BoxW=60, TiltDeg=50
  const editedDoc: StudioDoc = {
    ...doc,
    parameters: { CylR: 28, BoxW: 60, TiltDeg: 50 },
  };
  const evalEdited = evaluateDoc(editedDoc, 3);
  assert.ok(evalEdited.ok, evalEdited.ok ? '' : evalEdited.error.detail);
  const editedBreps = brepMapFor(editedDoc);
  assert.ok(Math.abs(evaluateConstructionPlaneNode(editedDoc, 2, undefined, editedBreps).plane.origin[0] - 28) <= 1e-6);
  assert.ok(Math.abs(evaluateConstructionPlaneNode(editedDoc, 5, undefined, editedBreps).plane.origin[0] - 80) <= 1e-6);
  assert.ok(Math.abs(Math.abs(evaluateConstructionPlaneNode(editedDoc, 6, undefined, editedBreps).plane.normal[2]) - Math.cos((50 * Math.PI) / 180)) <= 1e-6);

  // Zod schemas + .bcad container roundtrip
  assert.equal(TangentPlaneNodeSchema.safeParse(doc.nodes[2]).success, true);
  assert.equal(MidplaneNodeSchema.safeParse(doc.nodes[5]).success, true);
  assert.equal(PlaneAtAngleNodeSchema.safeParse(doc.nodes[6]).success, true);
  assert.equal(ThreePointPlaneNodeSchema.safeParse(doc.nodes[7]).success, true);
  for (const idx of indices) assert.equal(parseCoreModelNode(doc.nodes[idx]).kind, doc.nodes[idx].kind);

  const encoded = encodeStudioFile(docAligned);
  const opened = await readStudioFile(encoded);
  assert.ok('doc' in opened, 'error' in opened ? opened.error : '');
  assert.equal(opened.doc.nodes[2].kind, 'tangent-plane');
  assert.equal(opened.doc.nodes[5].kind, 'midplane');
  assert.equal(opened.doc.nodes[6].kind, 'plane-at-angle');
  assert.equal(opened.doc.nodes[7].kind, 'three-point-plane');
});

test('typed degenerate refusals across all 4 construction planes in cad-model', () => {
  let base = emptyDoc();
  base = withNode(base, { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 12 });
  base = withNode(base, { kind: 'extrude', sketch: 0, height: 25 });
  base = withNode(base, { kind: 'sketch', profile: 'rectangle', min: [20, 0], max: [40, 15] });
  base = withNode(base, { kind: 'extrude', sketch: 2, height: 10 });

  // 1. Collinear 3 points
  const colDoc = withNode(base, {
    kind: 'three-point-plane',
    points: [
      { kind: 'point', point: [0, 0, 0] },
      { kind: 'point', point: [5, 5, 0] },
      { kind: 'point', point: [10, 10, 0] },
    ],
  });
  const colRes = evaluateDoc(colDoc, 1);
  assert.equal(colRes.ok, false);
  if (!colRes.ok) assert.match(colRes.error.detail + colRes.error.hint, /collinear|THREE_POINT_PLANE_COLLINEAR/i);

  // 2. Coincident midplane faces
  const coincDoc = withNode(base, {
    kind: 'midplane',
    a: { kind: 'face', parent: { node: 3, side: 'solid' }, faces: ['n3.top'] },
    b: { kind: 'plane', plane: { origin: [25, 5, 10], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
  });
  const coincRes = evaluateDoc(coincDoc, 2);
  assert.equal(coincRes.ok, false);
  if (!coincRes.ok) assert.match(coincRes.error.detail + coincRes.error.hint, /coincident|MIDPLANE_COINCIDENT/i);

  // 3. Planar face passed to tangent-plane
  const tanPlanarDoc = withNode(base, {
    kind: 'tangent-plane',
    source: { parent: { node: 3, side: 'solid' }, faces: ['n3.top'] },
    angleDeg: 0,
  });
  const tanPlanarRes = evaluateDoc(tanPlanarDoc, 3);
  assert.equal(tanPlanarRes.ok, false);
  if (!tanPlanarRes.ok) assert.match(tanPlanarRes.error.detail + tanPlanarRes.error.hint, /cylindrical|TANGENT_PLANE_SURFACE/i);

  // 4. Perpendicular ref plane on plane-at-angle
  const angPerpDoc = withNode(base, {
    kind: 'plane-at-angle',
    axis: { kind: 'datum', axis: 'z' },
    angleDeg: 30,
    referencePlane: { kind: 'face', parent: { node: 3, side: 'solid' }, faces: ['n3.top'] },
  });
  const angPerpRes = evaluateDoc(angPerpDoc, 4);
  assert.equal(angPerpRes.ok, false);
  if (!angPerpRes.ok) assert.match(angPerpRes.error.detail + angPerpRes.error.hint, /perpendicular|PLANE_AT_ANGLE_PERPENDICULAR/i);
});

test('Studio commands, editFields, checkNode, usesOf, and deleteFeature guards for all 4 modes', () => {
  let doc = emptyDoc();
  doc = withNode(doc, { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 15 });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 30 });
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [25, 0], max: [55, 20] });
  doc = withNode(doc, { kind: 'extrude', sketch: 2, height: 20 });

  const ev = evaluateDoc(doc, 1);
  assert.ok(ev.ok);

  const ctx: Ctx = {
    doc,
    bodies: ev.bodies,
    selection: { bodies: [], faces: [], edges: [], sketches: [] },
  };

  for (const id of ['tangent-plane', 'plane-at-angle', 'three-point-plane', 'midplane'] as const) {
    const cmd = commands.find(c => c.id === id);
    assert.ok(cmd, `${id} command must be registered`);
    assert.equal(cmd.available(ctx).ok, true);
    const defs = cmd.defaults!(ctx);
    assert.ok(cmd.fields!(ctx, defs).length > 0);
    doc = cmd.build!({ ...ctx, doc }, defs);
  }

  // Verify nodes 4..7 were appended
  assert.deepEqual(doc.nodes.slice(4).map(n => n.kind), [
    'tangent-plane',
    'plane-at-angle',
    'three-point-plane',
    'midplane',
  ]);

  // Verify checkNode & editFields
  for (let i = 4; i <= 7; i++) {
    assert.equal(checkNode(doc.nodes[i], doc.nodes, doc.parameters), null);
    assert.ok(editFields(doc.nodes, i, doc.parameters).length >= 1);
  }

  // Downstream sketch referencing tangent-plane (node 4) blocks deleting node 4
  const withDep = withNode(doc, { kind: 'sketch', profile: 'rectangle', planeRef: 4, min: [-2, -2], max: [2, 2] });
  assert.deepEqual(usesOf(withDep.nodes[8], withDep.nodes), [4]);
  const delBlocked = deleteFeature(withDep, 4);
  assert.equal('error' in delBlocked, true);

  // Deleting unreferenced construction plane (node 7) succeeds
  const delOk = deleteFeature(doc, 7);
  assert.equal('error' in delOk, false);
});
