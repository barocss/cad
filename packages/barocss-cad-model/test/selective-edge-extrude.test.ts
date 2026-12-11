import assert from 'node:assert/strict';
import test from 'node:test';
import { checkBrep } from '@barocss/cad';
import { surfaceExtrudeCommand } from '../src/app/freeformSurfaceCommands';
import { thinExtrudeCommand } from '../src/app/profileCommands';
import { shellCommand } from '../src/app/shellCommand';
import { shellOpenFaces } from '../src/app/shellCorner';
import { cylinderPart, rectanglePart, withNode } from '../src/doc/graph';
import { featureLabel } from '../src/doc/labels';
import { emptyDoc, type StudioDoc } from '../src/doc/types';
import { evaluateDoc } from '../src/engine/evaluate';
import { partSnapshot } from '../src/engine/part';
import { extractSketchEdgeChain, sketchEdgeCount } from '../src/engine/sketchEdgeExtract';

function totalFaceArea(ev: ReturnType<typeof evaluateDoc>, bodyIdx = 0): number {
  assert.equal(ev.ok, true, `evaluation failed: ${!ev.ok ? JSON.stringify(ev.error) : ''}`);
  if (!ev.ok) return 0;
  return ev.bodies[bodyIdx].mesh.faces.reduce((sum, f) => sum + (f.area ?? 0), 0);
}

test('#134 selective 2D sketch edge surface-extrude (single edge, wrap-around chain, arc edge, command & refusal)', () => {
  const rectDoc: StudioDoc = withNode(emptyDoc(), {
    kind: 'sketch',
    profile: 'rectangle',
    min: [0, 0],
    max: [40, 20],
  });
  assert.equal(sketchEdgeCount(rectDoc.nodes[0] as never), 4);

  // 1. Single edge (edge 0: [0,0]->[40,0], length 40) extruded 15 mm -> exact area 600 mm^2
  const single = withNode(rectDoc, {
    kind: 'surface-extrude',
    version: 1,
    sketch: 0,
    edgeIndices: [0],
    distance: 15,
  });
  const singleEv = evaluateDoc(single, 0);
  assert.equal(singleEv.ok, true, `single edge surface-extrude failed: ${!singleEv.ok ? JSON.stringify(singleEv.error) : ''}`);
  assert.ok(singleEv.ok && singleEv.bodies.length === 1);
  const singleArea = totalFaceArea(singleEv);
  assert.ok(Math.abs(singleArea - 600) < 0.5, `expected area 600 mm^2, got ${singleArea}`);
  assert.match(featureLabel(single.nodes[1], 1, single.nodes), /1 edge/);

  // 2. Wrap-around contiguous edges [3, 0] (length 20 + 40 = 60) extruded 12 mm -> exact area 720 mm^2
  const wrap = withNode(rectDoc, {
    kind: 'surface-extrude',
    version: 1,
    sketch: 0,
    edgeIndices: [3, 0],
    distance: 12,
  });
  const wrapEv = evaluateDoc(wrap, 1);
  assert.equal(wrapEv.ok, true, `wrap-around surface-extrude failed: ${!wrapEv.ok ? JSON.stringify(wrapEv.error) : ''}`);
  const wrapArea = totalFaceArea(wrapEv);
  assert.ok(Math.abs(wrapArea - 720) < 0.5, `expected area 720 mm^2, got ${wrapArea}`);

  // 3. Loop sketch with line + quarter-circle arc (R10): extrude ONLY the arc edge (index 1)
  const arcDoc: StudioDoc = withNode(emptyDoc(), {
    kind: 'sketch',
    profile: 'loop',
    segments: [
      { kind: 'line', start: [0, 0] },
      { kind: 'arc', start: [10, 0], center: [0, 0], direction: 'ccw' },
      { kind: 'line', start: [0, 10] },
    ],
  });
  const arcExtrude = withNode(arcDoc, {
    kind: 'surface-extrude',
    version: 1,
    sketch: 0,
    edgeIndices: [1],
    distance: 18,
  });
  const arcEv = evaluateDoc(arcExtrude, 2);
  assert.equal(arcEv.ok, true, `arc edge surface-extrude failed: ${!arcEv.ok ? JSON.stringify(arcEv.error) : ''}`);
  const expectedArcArea = (Math.PI / 2) * 10 * 18;
  const arcArea = totalFaceArea(arcEv);
  assert.ok(Math.abs(arcArea - expectedArcArea) < 2, `expected arc sheet area ~${expectedArcArea.toFixed(1)}, got ${arcArea.toFixed(1)}`);

  // 4. Disconnected edges [0, 2] refuse clearly
  assert.throws(
    () => extractSketchEdgeChain(rectDoc.nodes[0] as never, [0, 2]),
    /single connected chain/,
  );

  // 5. surfaceExtrudeCommand via ctx.selection.sketchEdges
  const ctx = {
    doc: rectDoc,
    bodies: [],
    selection: { faces: [], edges: [], bodies: [], sketchEdges: { sketch: 0, indices: [1, 2] } },
  };
  assert.equal(surfaceExtrudeCommand.available(ctx as never).ok, true);
  assert.equal(surfaceExtrudeCommand.handles!(ctx as never, { distance: 10, direction: 'one', flip: 'normal' }).length, 1);
  const built = surfaceExtrudeCommand.build!(ctx as never, { distance: 10, direction: 'one', flip: 'normal', draftAngle: 0 });
  const builtEv = evaluateDoc(built, 3);
  assert.equal(builtEv.ok, true);
  // Edges 1 (20 mm) + 2 (40 mm) = 60 mm * 10 mm = 600 mm^2
  assert.ok(Math.abs(totalFaceArea(builtEv) - 600) < 0.5);
});

test('#134 selective 2D sketch edge thin-extrude produces exact strict-manifold thin solid walls', () => {
  const rectDoc: StudioDoc = withNode(emptyDoc(), {
    kind: 'sketch',
    profile: 'rectangle',
    min: [0, 0],
    max: [40, 20],
  });

  // 1. Single edge (length 40) -> thin wall thickness 2 mm, height 15 mm, square cap adds t/2 = 1 mm each end -> 42 * 2 * 15 = 1260 mm^3
  const singleWall = withNode(rectDoc, {
    kind: 'thin-extrude',
    sketch: 0,
    edgeIndices: [0],
    wallThickness: 2,
    wallSide: 'symmetric',
    endCap: 'square',
    extent: 'blind',
    height: 15,
  });
  const ev = evaluateDoc(singleWall, 0);
  assert.equal(ev.ok, true, `single edge thin-extrude failed: ${!ev.ok ? JSON.stringify(ev.error) : ''}`);
  assert.ok(ev.ok && Math.abs(ev.bodies[0].volume! - 1260) < 1, `expected volume 1260 mm^3, got ${ev.ok ? ev.bodies[0].volume : 'err'}`);
  const snap = partSnapshot(singleWall);
  const check = checkBrep(snap.outputs[0].brep, { strict: true });
  assert.equal(check.valid, true, `thin-extrude strict checkBrep failed: ${JSON.stringify(check.issues)}`);

  // 2. Contiguous L-chain via thinExtrudeCommand (ctx.selection.sketchEdges)
  const ctx = {
    doc: rectDoc,
    bodies: [],
    selection: { faces: [], edges: [], bodies: [], sketchEdges: { sketch: 0, indices: [0, 1] } },
  };
  assert.equal(thinExtrudeCommand.available(ctx as never).ok, true);
  const fields = thinExtrudeCommand.fields!(ctx as never, { extent: 'blind' });
  assert.ok(fields.some(f => f.key === 'endCap'), 'open selective edge chain must expose endCap field');
  const handles = thinExtrudeCommand.handles!(ctx as never, { h: 12, extent: 'blind', op: 'new' });
  assert.equal(handles.length, 1);
  const built = thinExtrudeCommand.build!(ctx as never, {
    wallThickness: 2,
    wallSide: 'one-side',
    endCap: 'miter',
    extent: 'blind',
    h: 12,
    from: 0,
    draft: 0,
    op: 'new',
  });
  const builtEv = evaluateDoc(built, 1);
  assert.equal(builtEv.ok, true, `L-chain thin-extrude failed: ${!builtEv.ok ? JSON.stringify(builtEv.error) : ''}`);
  const builtSnap = partSnapshot(built);
  assert.equal(checkBrep(builtSnap.outputs[0].brep, { strict: true }).valid, true);
});

test('#134 direct 3D body edge surface-extrude (single edge, symmetric 2-edge chain, and command UX)', () => {
  const box = rectanglePart(60, 30, 10);
  const baseEv = evaluateDoc(box, 0);
  assert.equal(baseEv.ok, true);
  if (!baseEv.ok) return;

  // 1. Direct 3D single edge surface-extrude along +Z by 15 mm -> exact area 60 * 15 = 900 mm^2
  const oneEdge = withNode(box, {
    kind: 'surface-extrude',
    version: 1,
    parent: { node: 1, side: 'solid' },
    edges: ['n1.side0|n1.top'],
    directionAxis: 'z',
    distance: 15,
  });
  const oneEv = evaluateDoc(oneEdge, 1);
  assert.equal(oneEv.ok, true, `3D edge surface-extrude failed: ${!oneEv.ok ? JSON.stringify(oneEv.error) : ''}`);
  assert.ok(oneEv.ok && oneEv.bodies.length === 2);
  const sheetBody = oneEv.ok ? oneEv.bodies.find(b => b.ref?.node === 2) : undefined;
  assert.ok(sheetBody, 'expected new sheet body from node 2 alongside original solid');
  const oneArea = sheetBody!.mesh.faces.reduce((s, f) => s + (f.area ?? 0), 0);
  assert.ok(Math.abs(oneArea - 900) < 0.5, `expected 3D edge sheet area 900 mm^2, got ${oneArea}`);

  // 2. Direct 3D 2-edge symmetric surface-extrude along Z (total 20 mm -> +10/-10) -> exact area (60 + 30) * 20 = 1800 mm^2
  const symEdges = withNode(box, {
    kind: 'surface-extrude',
    version: 1,
    parent: { node: 1, side: 'solid' },
    edges: ['n1.side0|n1.top', 'n1.side1|n1.top'],
    directionAxis: 'z',
    direction: 'symmetric',
    distance: 20,
  });
  const symEv = evaluateDoc(symEdges, 2);
  assert.equal(symEv.ok, true, `symmetric 3D edge surface-extrude failed: ${!symEv.ok ? JSON.stringify(symEv.error) : ''}`);
  const symSheet = symEv.ok ? symEv.bodies.find(b => b.ref?.node === 2) : undefined;
  assert.ok(symSheet, 'expected sewn symmetric sheet body from node 2');
  const symArea = symSheet!.mesh.faces.reduce((s, f) => s + (f.area ?? 0), 0);
  assert.ok(Math.abs(symArea - 1800) < 1, `expected symmetric 2-edge sheet area 1800 mm^2, got ${symArea}`);

  // 3. surfaceExtrudeCommand directly on selected 3D body edge
  const edgeIdx = baseEv.bodies[0].mesh.edges.findIndex(e => e.names.includes('n1.side0|n1.top'));
  assert.ok(edgeIdx >= 0);
  const ctx = {
    doc: box,
    bodies: baseEv.bodies,
    selection: { faces: [], edges: [{ body: 0, edge: edgeIdx }], bodies: [] },
  };
  assert.equal(surfaceExtrudeCommand.available(ctx as never).ok, true);
  const fields = surfaceExtrudeCommand.fields!(ctx as never, { direction: 'one' });
  assert.ok(fields.some(f => f.key === 'axis'), '3D edge surface-extrude command must expose axis selector');
  assert.equal(surfaceExtrudeCommand.handles!(ctx as never, { axis: 'z', distance: 12, direction: 'one', flip: 'normal' }).length, 1);
  const cmdBuilt = surfaceExtrudeCommand.build!(ctx as never, { axis: 'z', distance: 12, direction: 'one', flip: 'normal', draftAngle: 0 });
  const cmdEv = evaluateDoc(cmdBuilt, 3);
  assert.equal(cmdEv.ok, true);
  const cmdSheet = cmdEv.ok ? cmdEv.bodies.find(b => b.ref?.node === 2) : undefined;
  assert.ok(cmdSheet && Math.abs(cmdSheet.mesh.faces.reduce((s, f) => s + (f.area ?? 0), 0) - 720) < 0.5);
});

test('#138 shellOpenFaces expands merged cylindrical side wall nativeFaces so Shell opens cylinder side cleanly', () => {
  const cyl = cylinderPart(12, 24);
  const baseEv = evaluateDoc(cyl, 0);
  assert.equal(baseEv.ok, true);
  if (!baseEv.ok) return;
  const body = baseEv.bodies[0];
  const sideIdx = body.mesh.faces.findIndex(f => f.kind !== 'plane' && f.name.endsWith('.side0'));
  assert.ok(sideIdx >= 0, `cylinder body must expose curved side display face (faces: ${body.mesh.faces.map(f => `${f.name}:${f.kind}`).join(', ')})`);
  const sideFace = body.mesh.faces[sideIdx];
  assert.ok(sideFace.nativeFaces && sideFace.nativeFaces.length >= 2, 'merged cylinder wall must carry nativeFaces');

  const ctx = {
    doc: cyl,
    bodies: baseEv.bodies,
    selection: { faces: [{ body: 0, face: sideIdx }], edges: [], bodies: [] },
  };
  const open = shellOpenFaces(ctx as never, body);
  assert.deepEqual(open, sideFace.nativeFaces!.map(nf => nf.name));
  assert.ok(open.every(name => name.includes('#')), `expected piece names like n1.side0#1, got ${JSON.stringify(open)}`);

  assert.equal(shellCommand.available(ctx as never).ok, true);
  const shelled = shellCommand.build!(ctx as never, { t: 2 });
  const shellNode = shelled.nodes[shelled.nodes.length - 1] as { kind: string; open?: string[] };
  assert.equal(shellNode.kind, 'shell');
  assert.deepEqual(shellNode.open, open);
  const ev = evaluateDoc(shelled, 1);
  assert.equal(ev.ok, true, `cylinder side shell failed: ${!ev.ok ? JSON.stringify(ev.error) : ''}`);
});
