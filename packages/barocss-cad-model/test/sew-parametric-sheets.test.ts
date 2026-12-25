import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc, withNode, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc, type BodyResult } from '../src/engine/evaluate';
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
