import test from 'node:test';
import assert from 'node:assert/strict';
import { brepMassProperties, checkBrep } from '@barocss/cad';
import { emptyDoc, withNode, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc, partBreps, type BodyResult } from '../src/engine/evaluate';
import { commands, type Ctx } from '../src/app/commands';

function bodiesOf(doc: StudioDoc): BodyResult[] {
  const res = evaluateDoc(doc, 1);
  assert.ok(res.ok, res.ok ? '' : `${res.error.title}: ${res.error.detail}`);
  return res.bodies;
}

const sewCmd = commands.find(c => c.id === 'sew')!;

test('Sew unlocks for 2+ parametric open surface sheets and sews a closed 6-sheet box into a watertight Solid', () => {
  // Build a reference 20x15x10 box (index 1) and construct 4 Ruled walls + 2 Surface patches closing a 20x15x10 volume above Z=10..20
  let doc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 15] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 10 });

  // 4 ruled walls rising +Z by 10 mm from the top edges of the box (indices 2..5)
  for (const edge of ['n1.side0|n1.top', 'n1.side1|n1.top', 'n1.side2|n1.top', 'n1.side3|n1.top']) {
    doc = withNode(doc, {
      kind: 'ruled-surface',
      version: 1,
      parent: { node: 1, side: 'solid' },
      edges: [edge],
      directionMode: 'direction',
      direction: [0, 0, 1],
      length: 10,
      draftAngle: 0,
      cornerMode: 'miter',
    });
  }
  // Bottom cap patch at Z=10 (index 6)
  doc = withNode(doc, {
    kind: 'surface-patch',
    version: 1,
    sides: [{
      parent: { node: 1, side: 'solid' },
      edges: ['n1.side0|n1.top', 'n1.side1|n1.top', 'n1.side2|n1.top', 'n1.side3|n1.top'],
    }],
    continuity: 'C0',
    bulge: 0,
  });
  // Top cap patch at Z=20 (index 7) using the top edges of the 4 ruled walls
  const midBodies = bodiesOf(doc);
  const wallBodies = midBodies.filter(b => b.topology?.kind === 'sheet' && b.ref && b.ref.node >= 2 && b.ref.node <= 5);
  assert.equal(wallBodies.length, 4);
  const topSides = wallBodies.map(wb => {
    const topEdge = wb.mesh.edges.find(e => Math.abs((e.a[2] + e.b[2]) / 2 - 20) < 0.1);
    assert.ok(topEdge, `expected top edge at Z=20 on ${wb.key}`);
    return { parent: wb.ref!, edges: [topEdge.names[0]] };
  });
  doc = withNode(doc, {
    kind: 'surface-patch',
    version: 1,
    sides: topSides,
    continuity: 'C0',
    bulge: 0,
  });

  const bodies = bodiesOf(doc);
  const sheetIndices = bodies
    .map((b, i) => (b.topology?.kind === 'sheet' ? i : -1))
    .filter(i => i >= 0);
  assert.equal(sheetIndices.length, 6, 'expected 6 open surface sheets');

  // 1. Selecting only 1 sheet refuses Sew
  const oneCtx: Ctx = { doc, bodies, selection: { bodies: [sheetIndices[0]], faces: [], edges: [] } };
  assert.equal(sewCmd.available(oneCtx).ok, false);

  // 2a. Selecting 2 adjacent open sheets unlocks Sew and sews into a valid open multi-patch sheet by default (#5330)
  const twoCtx: Ctx = { doc, bodies, selection: { bodies: sheetIndices.slice(0, 2), faces: [], edges: [] } };
  assert.equal(sewCmd.available(twoCtx).ok, true);
  const twoDoc = sewCmd.build!(twoCtx, { tol: 0 });
  const twoEval = evaluateDoc(twoDoc, 2);
  assert.ok(twoEval.ok, twoEval.ok ? '' : `${twoEval.error.title}: ${twoEval.error.detail}`);
  const twoSheet = twoEval.bodies.find(b => b.ref?.node === twoDoc.nodes.length - 1);
  assert.ok(twoSheet, 'expected sewn open multi-patch sheet');
  assert.equal(twoSheet.topology?.kind, 'sheet');

  // 2b. Explicitly setting allowOpenShell: 'no' requires a closed solid and reports SEW_UNMATCHED_EDGES
  const strictTwoDoc = sewCmd.build!(twoCtx, { tol: 0, allowOpenShell: 'no' });
  const strictTwoEval = evaluateDoc(strictTwoDoc, 20);
  assert.equal(strictTwoEval.ok, false);
  if (!strictTwoEval.ok) {
    assert.equal(strictTwoEval.error.title, 'Sew leaves unmatched edges');
  }

  // 3. Selecting all 6 closing sheets unlocks Sew and sews into a valid watertight 20x15x10 solid (3000 mm³)!
  const sixCtx: Ctx = { doc, bodies, selection: { bodies: sheetIndices, faces: [], edges: [] } };
  assert.equal(sewCmd.available(sixCtx).ok, true);
  const sewnDoc = sewCmd.build!(sixCtx, { tol: 0 });
  const sewnEval = evaluateDoc(sewnDoc, 3);
  assert.ok(sewnEval.ok, sewnEval.ok ? '' : `${sewnEval.error.title}: ${sewnEval.error.detail}`);
  const sewnSolid = sewnEval.bodies.find(b => b.ref?.node === sewnDoc.nodes.length - 1);
  assert.ok(sewnSolid, 'expected new sewn solid body');
  assert.equal(sewnSolid.topology?.kind, 'solid');
  assert.ok(Math.abs((sewnSolid.volume ?? 0) - 3000) < 1e-2, `expected ~3000 mm³, got ${sewnSolid.volume}`);
});

test('#5317: multi-piece faceted mesh node (e.g. TPMS gyroid) evaluates cleanly in evaluateDoc without explicit pieces count', () => {
  // Two disjoint closed tetrahedra representing a multi-component TPMS lattice mesh added to scene.
  const positions = [
    0, 0, 0,  10, 0, 0,  0, 10, 0,  0, 0, 10,
    20, 0, 0, 30, 0, 0, 20, 10, 0, 20, 0, 10,
  ];
  const indices = [
    0, 2, 1,  0, 1, 3,  1, 2, 3,  0, 3, 2,
    4, 6, 5,  4, 5, 7,  5, 6, 7,  4, 7, 6,
  ];
  const doc = withNode(emptyDoc(), {
    kind: 'mesh',
    name: 'b3 TPMS (gyroid)',
    unit: 'mm',
    positions,
    indices,
    representation: 'facets',
  });
  const res = evaluateDoc(doc, 1);
  assert.ok(res.ok, res.ok ? '' : `${res.error.title}: ${res.error.detail}`);
  assert.equal(res.bodies.length, 2, 'expected both disconnected TPMS components to evaluate as bodies');
});

const filletCmd = commands.find(c => c.id === 'fillet')!;
const chamferCmd = commands.find(c => c.id === 'chamfer')!;

test('#5446: untrimmed stitched solid (40x30x25 surface-extrude + 2 C0 patches -> sew) supports Face-selected boundary expansion and Body-wide Fillet/Chamfer', () => {
  let doc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [-20, -15], max: [20, 15] });
  doc = withNode(doc, { kind: 'surface-extrude', version: 1, sketch: 0, distance: 25, direction: 'one' });
  const seBodies = bodiesOf(doc);
  const seBody = seBodies[0];
  const botEdges = seBody.mesh.edges.filter(e => Math.abs((e.a[2] + e.b[2]) / 2) < 1e-3).flatMap(e => e.names);
  const topEdges = seBody.mesh.edges.filter(e => Math.abs((e.a[2] + e.b[2]) / 2 - 25) < 1e-3).flatMap(e => e.names);
  assert.equal(botEdges.length, 4);
  assert.equal(topEdges.length, 4);

  doc = withNode(doc, { kind: 'surface-patch', version: 1, sides: [{ parent: { node: 1, side: 'solid' }, edges: botEdges }], continuity: 'C0', bulge: 0 });
  doc = withNode(doc, { kind: 'surface-patch', version: 1, sides: [{ parent: { node: 1, side: 'solid' }, edges: topEdges }], continuity: 'C0', bulge: 0 });
  doc = withNode(doc, { kind: 'sew', targets: [{ node: 1, side: 'solid' }, { node: 2, side: 'solid' }, { node: 3, side: 'solid' }] });

  const bodies = bodiesOf(doc);
  const sewnIdx = bodies.findIndex(b => b.ref?.node === 4);
  assert.ok(sewnIdx >= 0);
  const sewn = bodies[sewnIdx];
  assert.equal(sewn.topology?.kind, 'solid');
  assert.ok(Math.abs((sewn.volume ?? 0) - 30000) < 1e-2);
  assert.equal(sewn.mesh.edges.length, 12);
  // Every display edge must carry a canonical faceA|faceB name (not fallback n4_e*).
  assert.ok(sewn.mesh.edges.every(e => e.names.length > 0 && e.names.every(n => n.includes('|'))));

  // 1. Face selection -> Fillet R2 expands all 4 boundary edges (2 vertical + 2 sewn horizontal) and succeeds.
  const frontFaceIdx = sewn.mesh.faces.findIndex(f => Math.abs(f.normal[1] + 1) < 1e-3);
  assert.ok(frontFaceIdx >= 0);
  const faceCtx: Ctx = { doc, bodies, selection: { bodies: [], faces: [{ body: sewnIdx, face: frontFaceIdx }], edges: [] } };
  assert.equal(filletCmd.available(faceCtx).ok, true);
  const faceFilletDoc = filletCmd.build!(faceCtx, { ...filletCmd.defaults!(faceCtx), radius: 2 });
  const faceFilletBodies = bodiesOf(faceFilletDoc);
  const faceFilletBrep = partBreps(faceFilletDoc)[0].brep;
  assert.equal(checkBrep(faceFilletBrep, { strict: true }).valid, true);
  const faceFilletVol = brepMassProperties(faceFilletBrep, 1).volume;
  assert.ok(faceFilletVol > 29700 && faceFilletVol < 29950, `unexpected face-fillet vol ${faceFilletVol}`);
  assert.ok(faceFilletBodies.length === 1);

  // 2. Body selection -> Fillet R2 (all 12 sharp edges) & Chamfer 2 mm both succeed.
  const bodyCtx: Ctx = { doc, bodies, selection: { bodies: [sewnIdx], faces: [], edges: [] } };
  assert.equal(filletCmd.available(bodyCtx).ok, true);
  const bodyFilletDoc = filletCmd.build!(bodyCtx, { ...filletCmd.defaults!(bodyCtx), radius: 2 });
  bodiesOf(bodyFilletDoc);
  assert.equal(checkBrep(partBreps(bodyFilletDoc)[0].brep, { strict: true }).valid, true);

  assert.equal(chamferCmd.available(bodyCtx).ok, true);
  const bodyChamferDoc = chamferCmd.build!(bodyCtx, { ...chamferCmd.defaults!(bodyCtx), distance: 2 });
  bodiesOf(bodyChamferDoc);
  assert.equal(checkBrep(partBreps(bodyChamferDoc)[0].brep, { strict: true }).valid, true);
});

test('#5446: mutual Trim + Patch (C0) + Stitch solid (35,040 mm³) supports Body-wide, Face-expanded, and single-edge Fillet R2 in cad-model', () => {
  let doc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [-20, -20], max: [20, 20] });
  doc = withNode(doc, { kind: 'surface-extrude', version: 1, sketch: 0, distance: 30, direction: 'one' });
  doc = withNode(doc, {
    kind: 'sketch',
    plane: { origin: [0, 30, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
    profile: 'polygon',
    closed: false,
    points: [[-30, 21.9], [30, 21.9]],
  });
  doc = withNode(doc, { kind: 'surface-extrude', version: 1, sketch: 2, distance: 60, direction: 'one' });
  doc = withNode(doc, { kind: 'trim-surface', version: 1, parent: { node: 1, side: 'solid' }, tool: { kind: 'body', target: { node: 3, side: 'solid' } }, keep: 'positive' });
  doc = withNode(doc, { kind: 'trim-surface', version: 1, parent: { node: 3, side: 'solid' }, tool: { kind: 'body', target: { node: 1, side: 'solid' } }, keep: 'inside' });

  const trimmedBodies = bodiesOf(doc);
  const t1Body = trimmedBodies.find(b => b.ref?.node === 4)!;
  assert.ok(t1Body);
  const botEdges = t1Body.mesh.edges.filter(e => Math.abs((e.a[2] + e.b[2]) / 2) < 1e-3).flatMap(e => e.names);
  assert.equal(botEdges.length, 4);
  doc = withNode(doc, { kind: 'surface-patch', version: 1, sides: [{ parent: { node: 4, side: 'solid' }, edges: botEdges }], continuity: 'C0', bulge: 0 });
  doc = withNode(doc, { kind: 'sew', targets: [{ node: 4, side: 'solid' }, { node: 5, side: 'solid' }, { node: 6, side: 'solid' }] });

  const bodies = bodiesOf(doc);
  const sewnIdx = bodies.findIndex(b => b.ref?.node === 7);
  assert.ok(sewnIdx >= 0);
  const sewn = bodies[sewnIdx];
  assert.equal(sewn.topology?.kind, 'solid');
  assert.ok(Math.abs((sewn.volume ?? 0) - 35040) < 1e-2);

  // Body-wide all 12 sharp edges -> Fillet R2
  const bodyCtx: Ctx = { doc, bodies, selection: { bodies: [sewnIdx], faces: [], edges: [] } };
  const bodyFilletDoc = filletCmd.build!(bodyCtx, { ...filletCmd.defaults!(bodyCtx), radius: 2 });
  bodiesOf(bodyFilletDoc);
  assert.equal(checkBrep(partBreps(bodyFilletDoc)[0].brep, { strict: true }).valid, true);

  // Single bottom-patch edge -> Fillet R2
  const botEdgeIdx = sewn.mesh.edges.findIndex(e => Math.abs((e.a[2] + e.b[2]) / 2) < 1e-3);
  assert.ok(botEdgeIdx >= 0);
  const edgeCtx: Ctx = { doc, bodies, selection: { bodies: [], faces: [], edges: [{ body: sewnIdx, edge: botEdgeIdx }] } };
  const edgeFilletDoc = filletCmd.build!(edgeCtx, { ...filletCmd.defaults!(edgeCtx), radius: 2 });
  bodiesOf(edgeFilletDoc);
  const edgeFilletBrep = partBreps(edgeFilletDoc)[0].brep;
  assert.equal(checkBrep(edgeFilletBrep, { strict: true }).valid, true);
  assert.ok(Math.abs(brepMassProperties(edgeFilletBrep, 1).volume - (35040 - 40 * 4 * (1 - Math.PI / 4))) < 1e-2);

  // Face selection -> Fillet R2
  const sideFaceIdx = sewn.mesh.faces.findIndex(f => Math.abs(f.normal[0] - 1) < 1e-3);
  assert.ok(sideFaceIdx >= 0);
  const faceCtx: Ctx = { doc, bodies, selection: { bodies: [], faces: [{ body: sewnIdx, face: sideFaceIdx }], edges: [] } };
  const faceFilletDoc = filletCmd.build!(faceCtx, { ...filletCmd.defaults!(faceCtx), radius: 2 });
  bodiesOf(faceFilletDoc);
  assert.equal(checkBrep(partBreps(faceFilletDoc)[0].brep, { strict: true }).valid, true);
});
