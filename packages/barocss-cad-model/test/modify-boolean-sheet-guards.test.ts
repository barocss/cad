import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateDoc, type BodyResult } from '../src/engine/evaluate';
import { emptyDoc, withNode, type StudioDoc } from '../src/engine/doc';
import { commands, type Ctx } from '../src/app/commands';

function bodiesOf(doc: StudioDoc): BodyResult[] {
  const res = evaluateDoc(doc, 1);
  assert.ok(res.ok, res.ok ? '' : `${res.error.title}: ${res.error.hint}`);
  return res.bodies;
}

function cmd(id: string) {
  const found = commands.find(c => c.id === id);
  assert.ok(found, `expected command ${id}`);
  return found;
}

function docWithSolidAndRuledSheet() {
  let doc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 10 });
  doc = withNode(doc, {
    kind: 'ruled-surface',
    version: 1,
    parent: { node: 1, side: 'solid' },
    edges: ['n1.side0|n1.top'],
    length: 12,
    draftAngle: 0,
  });
  const bodies = bodiesOf(doc);
  const solidIndex = bodies.findIndex(b => b.topology?.kind !== 'sheet');
  const sheetIndex = bodies.findIndex(b => b.topology?.kind === 'sheet');
  assert.ok(solidIndex >= 0 && sheetIndex >= 0, 'expected both solid and open surface sheet bodies');
  return { doc, bodies, solidIndex, sheetIndex };
}

test('Fillet, Chamfer, Shell, Draft, and Split refuse open surface sheets cleanly', () => {
  const { doc, bodies, solidIndex, sheetIndex } = docWithSolidAndRuledSheet();
  const sheet = bodies[sheetIndex];
  const sheetFace = sheet.mesh.faces[0];
  assert.ok(sheetFace, 'expected at least one face on open sheet');
  const solid = bodies[solidIndex];
  const solidSideFace = solid.mesh.faces.find(f => f.name.includes('side0'))!;
  const solidTopEdge = solid.mesh.edges[0];
  assert.ok(solidSideFace && solidTopEdge);

  const sheetFaceCtx: Ctx = {
    doc,
    bodies,
    selection: { faces: [{ body: sheetIndex, face: sheetFace.index }], edges: [], bodies: [] },
  };
  const sheetBodyCtx: Ctx = {
    doc,
    bodies,
    selection: { faces: [], edges: [], bodies: [sheetIndex] },
  };
  const sheetEdgeCtx: Ctx = {
    doc,
    bodies,
    selection: {
      faces: [],
      edges: sheet.mesh.edges.length ? [{ body: sheetIndex, edge: 0 }] : [],
      bodies: [],
    },
  };

  // Fillet & Chamfer (via face or edge on open sheet)
  for (const id of ['fillet', 'chamfer'] as const) {
    const c = cmd(id);
    const faceAvail = c.available(sheetFaceCtx);
    assert.equal(faceAvail.ok, false, `${id} should refuse sheet face`);
    if (sheet.mesh.edges.length) {
      const edgeAvail = c.available(sheetEdgeCtx);
      assert.equal(edgeAvail.ok, false, `${id} should refuse sheet edge`);
      assert.match(edgeAvail.reason, /open surfaces/i);
    }
    // Solid still works
    const solidEdgeCtx: Ctx = { doc, bodies, selection: { faces: [], edges: [{ body: solidIndex, edge: 0 }], bodies: [] } };
    assert.equal(c.available(solidEdgeCtx).ok, true, `${id} should remain available on solid edge`);
  }

  // Shell
  const shellAvail = cmd('shell').available(sheetBodyCtx);
  assert.equal(shellAvail.ok, false);
  assert.match(shellAvail.reason, /open surfaces cannot be hollowed/i);
  assert.equal(cmd('shell').available({ doc, bodies, selection: { faces: [], edges: [], bodies: [solidIndex] } }).ok, true);

  // Draft
  const draftAvail = cmd('draft').available(sheetFaceCtx);
  assert.equal(draftAvail.ok, false);
  assert.match(draftAvail.reason, /open surfaces cannot be drafted/i);
  assert.equal(
    cmd('draft').available({ doc, bodies, selection: { faces: [{ body: solidIndex, face: solidSideFace.index }], edges: [], bodies: [] } }).ok,
    true,
  );

  // Split
  const splitAvail = cmd('split').available(sheetBodyCtx);
  assert.equal(splitAvail.ok, false);
  assert.match(splitAvail.reason, /open surfaces/i);
  assert.equal(cmd('split').available({ doc, bodies, selection: { faces: [], edges: [], bodies: [solidIndex] } }).ok, true);
});

test('Combine (Union, Subtract, Intersect) refuses selections containing open surface sheets', () => {
  const { doc, bodies, solidIndex, sheetIndex } = docWithSolidAndRuledSheet();
  const mixedCtx: Ctx = {
    doc,
    bodies,
    selection: { faces: [], edges: [], bodies: [solidIndex, sheetIndex] },
  };
  for (const id of ['union', 'difference', 'intersect'] as const) {
    const c = cmd(id);
    const avail = c.available(mixedCtx);
    assert.equal(avail.ok, false, `${id} must refuse open surface sheet`);
    assert.match(avail.reason, /open surfaces cannot use solid booleans/i);
    assert.throws(() => c.build!(mixedCtx, {}), /open surfaces cannot use solid booleans/i);
  }

  // Two solid bodies remain available for Combine
  let twoSolids = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] });
  twoSolids = withNode(twoSolids, { kind: 'extrude', sketch: 0, height: 10 });
  twoSolids = withNode(twoSolids, { kind: 'sketch', profile: 'rectangle', min: [10, 0], max: [30, 20] });
  twoSolids = withNode(twoSolids, { kind: 'extrude', sketch: 2, height: 10 });
  const solidBodies = bodiesOf(twoSolids);
  const twoSolidCtx: Ctx = {
    doc: twoSolids,
    bodies: solidBodies,
    selection: { faces: [], edges: [], bodies: [0, 1] },
  };
  for (const id of ['union', 'difference', 'intersect'] as const) {
    assert.equal(cmd(id).available(twoSolidCtx).ok, true, `${id} should remain available for two solid bodies`);
  }
});
