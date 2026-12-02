import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc, rectanglePart, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc, partBreps, type BodyResult } from '../src/engine/evaluate';
import { bodyMesh } from '../src/engine/mesh';
import { commands, type Ctx, type Values } from '../src/app/commands';
import {
  DEFAULT_SHARP_EDGE_ANGLE_DEG,
  applySelectCommand,
  boundaryEdgesOf,
  edgeDihedralAngleDeg,
  edgeLoop,
  invertSelection,
  selectBoundaryEdges,
  selectEdgeLoop,
  selectSharpEdges,
  sharpEdgesOf,
} from '../src/app/selectionTools';

const blank: Ctx = { doc: emptyDoc(), bodies: [], selection: { faces: [], edges: [], bodies: [] } };
const make = (id: string, doc: StudioDoc, v: Values) => {
  const c = commands.find(x => x.id === id)!;
  return c.build!({ ...blank, doc }, { ...c.defaults!({ ...blank, doc }), ...v });
};
const bodiesOf = (doc: StudioDoc): BodyResult[] => {
  const r = evaluateDoc(doc, 1);
  assert.ok(r.ok, r.ok ? '' : r.error.title + ' ' + r.error.hint);
  return r.bodies;
};
function openSheetResult(): { doc: StudioDoc; body: BodyResult } {
  const doc = rectanglePart(20, 15, 10);
  const [{ brep }] = partBreps(doc);
  const topFace = brep.faces.find(f => f.name?.endsWith('.top')) ?? brep.faces[brep.faces.length - 1];
  const droppedLoops = new Set(topFace.loops);
  const keptLoops = brep.loops.filter(l => !droppedLoops.has(l.id));
  const keptCoedges = brep.coedges.filter(c => !droppedLoops.has(c.loop));
  const openBrep = {
    ...brep,
    bodies: brep.bodies.map(b => ({ ...b, closed: false })),
    shells: brep.shells.map(s => ({ ...s, closed: false, faces: s.faces.filter(id => id !== topFace.id) })),
    faces: brep.faces.filter(f => f.id !== topFace.id),
    loops: keptLoops,
    coedges: keptCoedges,
  };
  const mesh = bodyMesh(openBrep, 1);
  return {
    doc,
    body: { key: 'b1', family: 'upright', mesh, volume: null, mass: null },
  };
}

test('Select Edge Loop handles tangent rounded rims, sharp box face loops, cylinder rims, and open sheet boundaries', async () => {
  // 1) Filleted top plate rim -> tangent-continuous 8-edge loop
  let plateDoc = make('box', emptyDoc(), { w: 40, d: 24, h: 8, x: 0, y: 0, z: 0 });
  const boxBodies = bodiesOf(plateDoc);
  const vEdges = boxBodies[0].mesh.edges
    .map((e, i) => ({ e, i }))
    .filter(({ e }) => e.axis === 'z')
    .map(({ i }) => ({ body: 0, edge: i }));
  plateDoc = commands.find(c => c.id === 'fillet')!.build!(
    { doc: plateDoc, bodies: boxBodies, selection: { faces: [], edges: vEdges, bodies: [] } },
    { radius: 3 },
  );
  const filleted = bodiesOf(plateDoc)[0];
  const topRimSeed = filleted.mesh.edges.findIndex(e => Math.abs(e.a[2] - 8) < 1e-4 && Math.abs(e.b[2] - 8) < 1e-4);
  assert.ok(topRimSeed >= 0);
  const filletedLoop = edgeLoop(filleted.mesh, topRimSeed);
  assert.equal(filletedLoop.length, 8);

  // 2) Sharp rectangular box -> closed 4-edge face perimeter loop
  const sharpBox = boxBodies[0];
  const sharpLoop = edgeLoop(sharpBox.mesh, 0);
  assert.equal(sharpLoop.length, 4);

  // 3) Cylinder circular rim -> closed single rim edge
  const cylDoc = make('cylinder', emptyDoc(), { r: 10, h: 12, x: 0, y: 0, z: 0 });
  const cylBody = bodiesOf(cylDoc)[0];
  const cylLoop = edgeLoop(cylBody.mesh, 0);
  assert.deepEqual(cylLoop, [0]);

  // 4) Open sheet (open B-rep shell -> 4 open boundary edges emitted with boundary: true)
  const { body: openBody } = openSheetResult();
  const openEdges = openBody.mesh.edges.filter(e => e.boundary === true);
  assert.equal(openEdges.length, 4, `expected 4 open boundary edges on open shell, got ${openEdges.length}`);
  const openLoop = edgeLoop(openBody.mesh, openEdges[0].index);
  assert.equal(openLoop.length, 4);

  // 5) Command availability and selection application
  const loopCmd = commands.find(c => c.id === 'select-edge-loop')!;
  assert.equal(loopCmd.shortcut, 'L');
  assert.equal(loopCmd.action, 'select');
  assert.equal(loopCmd.available(blank).ok, false);
  const loopCtx: Ctx = { doc: plateDoc, bodies: [filleted], selection: { faces: [], edges: [{ body: 0, edge: topRimSeed }], bodies: [] } };
  assert.equal(loopCmd.available(loopCtx).ok, true);
  const loopSel = selectEdgeLoop(loopCtx)!;
  assert.equal(loopSel.edges.length, 8);
  assert.deepEqual(applySelectCommand('select-edge-loop', loopCtx)?.selection, loopSel);
});

test('Select Boundary Edges extracts single-face, merged multi-face patch perimeters, hole loops, and open sheets', async () => {
  // 1) Box + through hole on top face -> top face boundary includes 4 outer + circular hole rim (>= 5)
  let doc = make('box', emptyDoc(), { w: 40, d: 30, h: 10, x: 0, y: 0, z: 0 });
  let bodies = bodiesOf(doc);
  const topIdx = bodies[0].mesh.faces.findIndex(f => f.kind === 'plane' && f.normal[2] > 0.9);
  const holeCmd = commands.find(c => c.id === 'hole')!;
  const holeCtx: Ctx = { doc, bodies, selection: { faces: [{ body: 0, face: topIdx }], edges: [], bodies: [] } };
  doc = holeCmd.build!(holeCtx, { ...holeCmd.defaults!(holeCtx), type: 'through', d: 8, x: 20, y: 15 });
  bodies = bodiesOf(doc);
  const drilledTop = bodies[0].mesh.faces.findIndex(f => f.kind === 'plane' && f.normal[2] > 0.9);
  const topBoundary = boundaryEdgesOf(bodies[0].mesh, [drilledTop]);
  assert.ok(topBoundary.length >= 5, `expected outer 4 + hole bore rim, got ${topBoundary.length}`);

  // 2) Two adjacent faces on plain box -> shared edge excluded, 6 perimeter edges kept (4 + 4 - 2 = 6)
  const plainDoc = rectanglePart(20, 20, 10);
  const plainBodies = bodiesOf(plainDoc);
  const plainTop = plainBodies[0].mesh.faces.findIndex(f => f.kind === 'plane' && f.normal[2] > 0.9);
  const plainRight = plainBodies[0].mesh.faces.findIndex(f => f.kind === 'plane' && f.normal[0] > 0.9);
  const patchBoundary = boundaryEdgesOf(plainBodies[0].mesh, [plainTop, plainRight]);
  assert.equal(patchBoundary.length, 6);

  // 3) Open sheet body (no face picked) -> open boundary edges
  const { doc: sheetDoc, body: sheetBody } = openSheetResult();
  const openCtx: Ctx = { doc: sheetDoc, bodies: [sheetBody], selection: { faces: [], edges: [], bodies: [0] } };
  const boundaryCmd = commands.find(c => c.id === 'select-boundary-edges')!;
  assert.equal(boundaryCmd.shortcut, 'Shift B');
  assert.equal(boundaryCmd.available(openCtx).ok, true);
  const openBoundarySel = selectBoundaryEdges(openCtx)!;
  assert.equal(openBoundarySel.edges.length, 4);
  assert.deepEqual(applySelectCommand('select-boundary-edges', openCtx)?.selection, openBoundarySel);
});

test('Invert Selection inverts faces, edges, visible bodies, empty selection, and assembly instances', () => {
  let doc = make('box', emptyDoc(), { w: 10, d: 10, h: 10, x: 0, y: 0, z: 0 });
  doc = make('box', doc, { w: 10, d: 10, h: 10, x: 20, y: 0, z: 0 });
  doc = make('box', doc, { w: 10, d: 10, h: 10, x: 40, y: 0, z: 0 });
  const bodies = bodiesOf(doc);

  // 1) Invert faces within owning body (6 faces - 1 = 5 faces)
  const faceRes = invertSelection({ doc, bodies, selection: { faces: [{ body: 1, face: 0 }], edges: [], bodies: [] } });
  assert.equal(faceRes.selection.faces.length, 5);
  assert.ok(faceRes.selection.faces.every(f => f.body === 1 && f.face !== 0));

  // 2) Invert edges within owning body (12 edges - 3 = 9 edges)
  const edgeRes = invertSelection({
    doc,
    bodies,
    selection: { faces: [], edges: [{ body: 0, edge: 0 }, { body: 0, edge: 4 }, { body: 0, edge: 8 }], bodies: [] },
  });
  assert.equal(edgeRes.selection.edges.length, 9);
  assert.ok(edgeRes.selection.edges.every(e => e.body === 0 && ![0, 4, 8].includes(e.edge)));

  // 3) Invert bodies respecting hidden flag
  const hiddenThird: StudioDoc = { ...doc, bodies: { [bodies[2].key]: { hidden: true } } };
  const bodyRes = invertSelection({ doc: hiddenThird, bodies, selection: { faces: [], edges: [], bodies: [0] } });
  assert.deepEqual(bodyRes.selection.bodies, [1]);

  // 4) Empty selection selects all visible bodies
  const emptyInvert = invertSelection({ doc: hiddenThird, bodies, selection: { faces: [], edges: [], bodies: [] } });
  assert.deepEqual(emptyInvert.selection.bodies, [0, 1]);

  // 5) Assembly instance inversion
  const part = rectanglePart(8, 8, 8);
  const asmDoc: StudioDoc = {
    ...emptyDoc(),
    instances: [
      { id: 'i1', name: 'A', doc: part, position: [0, 0, 0], rotation: [0, 0, 0] },
      { id: 'i2', name: 'B', doc: part, position: [20, 0, 0], rotation: [0, 0, 0] },
      { id: 'i3', name: 'C', doc: part, position: [40, 0, 0], rotation: [0, 0, 0], hidden: true },
    ],
  };
  const invInst = applySelectCommand('invert-selection', {
    doc: asmDoc,
    bodies: [],
    selection: { faces: [], edges: [], bodies: [] },
    instanceSelection: ['i1'],
  });
  assert.deepEqual(invInst?.instanceSelection, ['i2']);
  assert.equal(commands.find(c => c.id === 'invert-selection')?.shortcut, 'Shift I');
});

test('Select Sharp Edges filters by dihedral angle across planar, chamfered, filleted, cylindrical, and open-sheet meshes', () => {
  assert.equal(DEFAULT_SHARP_EDGE_ANGLE_DEG, 30);

  // 1) Plain box: all 12 edges meet at 90 deg.
  const boxDoc = rectanglePart(20, 20, 10);
  const boxBodies = bodiesOf(boxDoc);
  const boxMesh = boxBodies[0].mesh;
  assert.equal(sharpEdgesOf(boxMesh).length, 12);
  assert.equal(sharpEdgesOf(boxMesh, 89).length, 12);
  assert.equal(sharpEdgesOf(boxMesh, 90).length, 0);
  const topFaceIdx = boxMesh.faces.findIndex(f => f.kind === 'plane' && f.normal[2] > 0.9);
  assert.equal(sharpEdgesOf(boxMesh, 30, [topFaceIdx]).length, 4);
  const firstBoxEdgeDeg = edgeDihedralAngleDeg(boxMesh, boxMesh.edges[0].index);
  assert.ok(firstBoxEdgeDeg !== null && Math.abs(firstBoxEdgeDeg - 90) < 1e-4);

  // 2) Equal 45 deg chamfer + asymmetric 20 deg chamfer: proves sharp threshold filtering at 15 / 30 / 60 / 80 deg.
  let mixedDoc = rectanglePart(30, 20, 14);
  let mixedBodies = bodiesOf(mixedDoc);
  const topEdgeFront = mixedBodies[0].mesh.edges.find(e =>
    Math.abs((e.a[2] + e.b[2]) * 0.5 - 14) < 1e-3 && Math.abs((e.a[1] + e.b[1]) * 0.5 - 0) < 1e-3
  )!;
  const chamferCmd = commands.find(c => c.id === 'chamfer')!;
  const chamferCtx: Ctx = { doc: mixedDoc, bodies: mixedBodies, selection: { faces: [], edges: [{ body: 0, edge: topEdgeFront.index }], bodies: [] } };
  mixedDoc = chamferCmd.build!(chamferCtx, { ...chamferCmd.defaults!(chamferCtx), profile: 'equal', distance: 2 });
  mixedBodies = bodiesOf(mixedDoc);

  const topEdgeBack = mixedBodies[0].mesh.edges.find(e =>
    Math.abs((e.a[2] + e.b[2]) * 0.5 - 14) < 1e-3 && Math.abs((e.a[1] + e.b[1]) * 0.5 - 20) < 1e-3
  )!;
  const asymCtx: Ctx = { doc: mixedDoc, bodies: mixedBodies, selection: { faces: [], edges: [{ body: 0, edge: topEdgeBack.index }], bodies: [] } };
  mixedDoc = chamferCmd.build!(asymCtx, { ...chamferCmd.defaults!(asymCtx), profile: 'distance-angle', distance: 2, angle: 20, flip: 'no' });
  mixedBodies = bodiesOf(mixedDoc);

  const mixedMesh = mixedBodies[0].mesh;
  const sharp15 = new Set(sharpEdgesOf(mixedMesh, 15));
  const sharp30 = new Set(sharpEdgesOf(mixedMesh, 30));
  const sharp60 = new Set(sharpEdgesOf(mixedMesh, 60));
  const sharp80 = new Set(sharpEdgesOf(mixedMesh, 80));

  const chamfer20Edges = mixedMesh.edges.filter(e => {
    const deg = edgeDihedralAngleDeg(mixedMesh, e.index);
    return deg !== null && deg > 18 && deg < 22;
  });
  const chamfer45Edges = mixedMesh.edges.filter(e => {
    const deg = edgeDihedralAngleDeg(mixedMesh, e.index);
    return deg !== null && deg > 40 && deg < 50;
  });
  const chamfer70Edges = mixedMesh.edges.filter(e => {
    const deg = edgeDihedralAngleDeg(mixedMesh, e.index);
    return deg !== null && deg > 68 && deg < 72;
  });
  assert.ok(chamfer20Edges.length >= 1, `expected ~20 deg chamfer seam, got ${chamfer20Edges.length}`);
  assert.ok(chamfer45Edges.length >= 2, `expected ~45 deg chamfer seams, got ${chamfer45Edges.length}`);
  assert.ok(chamfer70Edges.length >= 1, `expected ~70 deg chamfer seam, got ${chamfer70Edges.length}`);
  for (const e of chamfer20Edges) {
    assert.equal(sharp15.has(e.index), true);
    assert.equal(sharp30.has(e.index), false);
  }
  for (const e of chamfer45Edges) {
    assert.equal(sharp30.has(e.index), true);
    assert.equal(sharp60.has(e.index), false);
  }
  for (const e of chamfer70Edges) {
    assert.equal(sharp60.has(e.index), true);
    assert.equal(sharp80.has(e.index), false);
  }
  assert.ok(sharp80.size < sharp60.size && sharp60.size < sharp30.size && sharp30.size < sharp15.size);

  // 2b) Curved face with tangent vertex normals along seam (local 0 deg vs average curved normal 45 deg) is excluded at 30 deg.
  const curvedTangentMesh = {
    positions: new Float32Array([
      0, 0, 0,  10, 0, 0,  10, 10, 0, // face 0 (plane, n=(0,0,1))
      0, 0, 0,  10, 0, 0,  10, -5, -5, // face 1 (curved: seam vertices tangent n=(0,0,1), far vertex angled)
    ]),
    normals: new Float32Array([
      0, 0, 1,  0, 0, 1,  0, 0, 1,
      0, 0, 1,  0, 0, 1,  0, -1, 0,
    ]),
    faceOfVertex: new Float32Array([0, 0, 0, 1, 1, 1]),
    indices: new Uint32Array([0, 1, 2, 3, 4, 5]),
    faces: [
      { index: 0, id: 'f0', name: 'top', kind: 'plane' as const, normal: [0, 0, 1] as [number, number, number], centroid: [5, 5, 0] as [number, number, number], area: 50 },
      { index: 1, id: 'f1', name: 'fillet', kind: 'curved' as const, normal: [0, -Math.SQRT1_2, Math.SQRT1_2] as [number, number, number], centroid: [5, -2, -2] as [number, number, number], area: 50 },
    ],
    edgeLines: new Float32Array([0, 0, 0, 10, 0, 0]),
    edgeOfSegment: new Float32Array([0, 0]),
    edges: [{
      index: 0,
      faces: [0, 1] as [number, number],
      a: [0, 0, 0] as [number, number, number],
      b: [10, 0, 0] as [number, number, number],
      straight: true,
      axis: 'x' as const,
      names: ['top', 'fillet'] as [string, string],
    }],
    bounds: { min: [0, -5, -5] as [number, number, number], max: [10, 10, 0] as [number, number, number] },
  };
  assert.ok((edgeDihedralAngleDeg(curvedTangentMesh, 0) ?? 99) < 1e-3);
  assert.deepEqual(sharpEdgesOf(curvedTangentMesh, 30), []);

  // 3) Cylinder: top & bottom circular rims are 90 deg edges.
  const cylDoc = make('cylinder', emptyDoc(), { r: 8, h: 12, x: 0, y: 0, z: 0 });
  const cylMesh = bodiesOf(cylDoc)[0].mesh;
  assert.equal(sharpEdgesOf(cylMesh, 30).length, 2);

  // 4) Open sheet: boundary edges have only 1 face and are excluded from sharp edges (keeping the 8 interior 90 deg seams).
  const { body: openSheet } = openSheetResult();
  const openSharp = sharpEdgesOf(openSheet.mesh, 30);
  for (const idx of openSharp) assert.notEqual(openSheet.mesh.edges[idx].boundary, true);
  assert.equal(openSharp.length, 8);
});

test('selectSharpEdges & select-sharp-edges command scope to selected faces, bodies, or visible bodies', () => {
  let doc = make('box', emptyDoc(), { w: 10, d: 10, h: 10, x: 0, y: 0, z: 0 });
  doc = make('box', doc, { w: 10, d: 10, h: 10, x: 25, y: 0, z: 0 });
  const bodies = bodiesOf(doc);

  // Face scope -> incident sharp edges only
  const topFace = bodies[1].mesh.faces.findIndex(f => f.kind === 'plane' && f.normal[2] > 0.9);
  const faceScoped = selectSharpEdges({ doc, bodies, selection: { faces: [{ body: 1, face: topFace }], edges: [], bodies: [] } }, 30);
  assert.ok(faceScoped);
  assert.equal(faceScoped.edges.length, 4);
  assert.ok(faceScoped.edges.every(e => e.body === 1));

  // Body scope -> body 0 only (12 edges)
  const bodyScoped = applySelectCommand('select-sharp-edges', { doc, bodies, selection: { faces: [], edges: [], bodies: [0] } }, { sharpEdgeAngleDeg: 30 });
  assert.ok(bodyScoped);
  assert.equal(bodyScoped.selection.edges.length, 12);
  assert.ok(bodyScoped.selection.edges.every(e => e.body === 0));

  // Empty selection with body 1 hidden -> only visible body 0 (12 edges)
  const hiddenSecond: StudioDoc = { ...doc, bodies: { [bodies[1].key]: { hidden: true } } };
  const visibleScoped = selectSharpEdges({ doc: hiddenSecond, bodies, selection: { faces: [], edges: [], bodies: [] } }, 30);
  assert.deepEqual(visibleScoped?.edges.length, 12);
  assert.ok(visibleScoped?.edges.every(e => e.body === 0));

  // Command availability & high-threshold empty edge result
  const cmd = commands.find(c => c.id === 'select-sharp-edges')!;
  assert.equal(cmd.action, 'select');
  assert.equal(cmd.available({ doc: hiddenSecond, bodies, selection: { faces: [], edges: [], bodies: [] } }).ok, true);
  assert.deepEqual(applySelectCommand('select-sharp-edges', { doc, bodies, selection: { faces: [], edges: [], bodies: [0] } }, { sharpEdgeAngleDeg: 120 })?.selection.edges, []);
  const allHidden: StudioDoc = { ...doc, bodies: { [bodies[0].key]: { hidden: true }, [bodies[1].key]: { hidden: true } } };
  assert.equal(cmd.available({ doc: allHidden, bodies, selection: { faces: [], edges: [], bodies: [] } }).ok, false);
});
