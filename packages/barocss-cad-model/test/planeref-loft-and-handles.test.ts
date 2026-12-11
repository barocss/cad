import test from 'node:test';
import assert from 'node:assert/strict';
import { starterDoc } from '../src/doc';
import { withNode } from '../src/doc/graph';
import { evaluateDoc } from '../src/engine/evaluate';
import { commands, type Ctx } from '../src/app/commands';
import { editCommand } from '../src/app/editCommand';

test('#2148 Loft between a top-face sketch (Z=8) and an Offset-plane sketch (planeRef Z=20) rises to Z=20', () => {
  let doc = starterDoc();
  // Sketch on top face (Z = 8)
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'rectangle',
    min: [9, 9],
    max: [23, 23],
    plane: { origin: [0, 0, 8], normal: [0, 0, 1], xAxis: [1, 0, 0] },
  });
  const baseSketchIdx = doc.nodes.length - 1;

  // Offset plane at Z = 20 via the real offset-plane Studio command
  const ev0 = evaluateDoc(doc, 0);
  assert.ok(ev0.ok);
  const opCmd = commands.find(c => c.id === 'offset-plane')!;
  const opCtx: Ctx = { doc, bodies: ev0.bodies, selection: { bodies: [], faces: [], edges: [], sketches: [] } };
  doc = opCmd.build!(opCtx, { ...opCmd.defaults!(opCtx), source: 'datum:xy', offset: 20 });
  const offsetPlaneIdx = doc.nodes.length - 1;

  // Sketch linked to Offset plane via planeRef (no inline plane)
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'circle',
    radius: 5,
    center: [16, 16],
    planeRef: offsetPlaneIdx,
  });
  const topSketchIdx = doc.nodes.length - 1;

  const ev = evaluateDoc(doc, 0);
  assert.ok(ev.ok);

  const loftCtx: Ctx = {
    doc,
    bodies: ev.bodies,
    selection: { bodies: [], faces: [], edges: [], sketches: [baseSketchIdx, topSketchIdx] },
  };
  const loftCmd = commands.find(c => c.id === 'loft')!;
  assert.ok(loftCmd.available(loftCtx).ok, 'Loft should be available for face sketch + planeRef offset sketch');

  const loftDoc = loftCmd.build!(loftCtx, loftCmd.defaults!(loftCtx));
  const loftEv = evaluateDoc(loftDoc, 0);
  assert.ok(loftEv.ok, 'Evaluated Loft should succeed');
  const loftBody = loftEv.bodies[loftEv.bodies.length - 1];
  assert.ok(Math.abs(loftBody.mesh.bounds.min[2] - 8) < 0.1, `expected loft min Z ≈ 8, got ${loftBody.mesh.bounds.min[2]}`);
  assert.ok(Math.abs(loftBody.mesh.bounds.max[2] - 20) < 0.1, `expected loft max Z ≈ 20, got ${loftBody.mesh.bounds.max[2]}`);

  // Also verify Extrude and Pipe 3D handles on the planeRef sketch anchor at Z = 20 (not Z = 0)
  const singleCtx: Ctx = {
    doc,
    bodies: ev.bodies,
    selection: { bodies: [], faces: [], edges: [], sketches: [topSketchIdx] },
  };
  const extrudeCmd = commands.find(c => c.id === 'extrude')!;
  const extDefaults = extrudeCmd.defaults!(singleCtx);
  const extHandles = extrudeCmd.handles!(singleCtx, extDefaults);
  assert.ok(extHandles.length >= 1);
  assert.ok(extHandles[0].at[2] > 20, `expected Extrude handle Z > 20 on Offset plane, got ${extHandles[0].at[2]}`);

  const pipeCmd = commands.find(c => c.id === 'pipe')!;
  const pipeHandles = pipeCmd.handles!(singleCtx, pipeCmd.defaults!(singleCtx));
  assert.ok(pipeHandles.length >= 1);
  assert.ok(pipeHandles[0].at[2] > 20, `expected Pipe handle Z > 20 on Offset plane, got ${pipeHandles[0].at[2]}`);
});

test('#2152 re-editing Extrude/Revolve on a planeRef sketch keeps 3D edit handles on the Offset plane (Z=20)', () => {
  let doc = starterDoc();
  const ev0 = evaluateDoc(doc, 0);
  assert.ok(ev0.ok);
  const opCmd = commands.find(c => c.id === 'offset-plane')!;
  const opCtx: Ctx = { doc, bodies: ev0.bodies, selection: { bodies: [], faces: [], edges: [], sketches: [] } };
  doc = opCmd.build!(opCtx, { ...opCmd.defaults!(opCtx), source: 'datum:xy', offset: 20 });
  const offsetPlaneIdx = doc.nodes.length - 1;

  // Circle sketch on Offset plane Z = 20 via planeRef
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'circle',
    radius: 5,
    center: [16, 16],
    planeRef: offsetPlaneIdx,
  });
  const sketchIdx = doc.nodes.length - 1;

  // Build Extrude height 10 from the planeRef sketch
  const ev1 = evaluateDoc(doc, 0);
  assert.ok(ev1.ok);
  const extCmd = commands.find(c => c.id === 'extrude')!;
  const extCtx: Ctx = { doc, bodies: ev1.bodies, selection: { bodies: [], faces: [], edges: [], sketches: [sketchIdx] } };
  const extDoc = extCmd.build!(extCtx, { ...extCmd.defaults!(extCtx), h: 10, op: 'new' });
  const extNodeIdx = extDoc.nodes.length - 1;
  const ev2 = evaluateDoc(extDoc, 0);
  assert.ok(ev2.ok);

  const editExt = editCommand(extNodeIdx, extDoc.nodes, { parameters: extDoc.parameters })!;
  assert.ok(editExt, 'Extrude edit command should exist');
  const editCtx: Ctx = { doc: extDoc, bodies: ev2.bodies, selection: { bodies: [], faces: [], edges: [], sketches: [] } };
  const handles = editExt.handles!(editCtx, editExt.defaults!(editCtx));
  const hHandle = handles.find(h => h.key === 'h');
  const diaHandle = handles.find(h => h.key === 'dia');
  assert.ok(hHandle, 'expected height handle on Extrude edit');
  assert.ok(diaHandle, 'expected diameter handle on Extrude edit');
  assert.ok(Math.abs(hHandle.at[2] - 30) < 0.1, `expected Extrude edit h handle at Z=30 (20+10), got ${hHandle.at[2]}`);
  assert.ok(Math.abs(diaHandle.at[2] - 25) < 0.1, `expected Extrude edit dia handle at Z=25 (20+5), got ${diaHandle.at[2]}`);

  // Also test Revolve edit arc handle sits at Z = 20
  const revCmd = commands.find(c => c.id === 'revolve')!;
  const revDoc = revCmd.build!(extCtx, { ...revCmd.defaults!(extCtx), deg: 180, op: 'new' });
  const revNodeIdx = revDoc.nodes.length - 1;
  const ev3 = evaluateDoc(revDoc, 0);
  assert.ok(ev3.ok);
  const editRev = editCommand(revNodeIdx, revDoc.nodes, { parameters: revDoc.parameters })!;
  assert.ok(editRev, 'Revolve edit command should exist');
  const revEditCtx: Ctx = { doc: revDoc, bodies: ev3.bodies, selection: { bodies: [], faces: [], edges: [], sketches: [] } };
  const revHandles = editRev.handles!(revEditCtx, editRev.defaults!(revEditCtx));
  const degHandle = revHandles.find(h => h.key === 'deg');
  assert.ok(degHandle, 'expected deg arc handle on Revolve edit');
  assert.ok(Math.abs(degHandle.at[2] - 20) < 0.1, `expected Revolve edit deg handle at Z=20, got ${degHandle.at[2]}`);
});

test('#2152 face-to-sketch Loft from top face (Z=8) to Offset-plane planeRef sketch (Z=20) spans Z=8..20', () => {
  // Use a clean Box (0..32 x 0..32 x 0..8) so its flat top face has no holes
  const boxCmd = commands.find(c => c.id === 'box')!;
  const emptyDoc = { ...starterDoc(), nodes: [] };
  const emptyCtx: Ctx = { doc: emptyDoc, bodies: [], selection: { bodies: [], faces: [], edges: [], sketches: [] } };
  let doc = boxCmd.build!(emptyCtx, { ...boxCmd.defaults!(emptyCtx), w: 32, d: 32, h: 8, x: 0, y: 0, z: 0 });
  const ev0 = evaluateDoc(doc, 0);
  assert.ok(ev0.ok);
  const opCmd = commands.find(c => c.id === 'offset-plane')!;
  const opCtx: Ctx = { doc, bodies: ev0.bodies, selection: { bodies: [], faces: [], edges: [], sketches: [] } };
  doc = opCmd.build!(opCtx, { ...opCmd.defaults!(opCtx), source: 'datum:xy', offset: 20 });
  const offsetPlaneIdx = doc.nodes.length - 1;

  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'circle',
    radius: 5,
    center: [16, 16],
    planeRef: offsetPlaneIdx,
  });
  const topSketchIdx = doc.nodes.length - 1;

  const ev = evaluateDoc(doc, 0);
  assert.ok(ev.ok);
  const body = ev.bodies[0];
  const topFaceIdx = body.mesh.faces.findIndex(f => f.kind === 'plane' && f.normal[2] > 0.99 && Math.abs(f.centroid[2] - 8) < 0.2);
  assert.ok(topFaceIdx >= 0, 'expected flat top face at Z=8 on box');

  const loftCtx: Ctx = {
    doc,
    bodies: ev.bodies,
    selection: { bodies: [], faces: [{ body: 0, face: topFaceIdx }], edges: [], sketches: [topSketchIdx] },
  };
  const loftCmd = commands.find(c => c.id === 'loft')!;
  assert.ok(loftCmd.available(loftCtx).ok, 'Face-to-sketch Loft should be available');
  const loftDoc = loftCmd.build!(loftCtx, loftCmd.defaults!(loftCtx));
  const loftEv = evaluateDoc(loftDoc, 0);
  assert.ok(loftEv.ok, 'Evaluated face-to-sketch Loft should succeed');
  const loftBody = loftEv.bodies[loftEv.bodies.length - 1];
  assert.ok(Math.abs(loftBody.mesh.bounds.min[2] - 8) < 0.2, `expected face-to-sketch Loft min Z ≈ 8, got ${loftBody.mesh.bounds.min[2]}`);
  assert.ok(Math.abs(loftBody.mesh.bounds.max[2] - 20) < 0.2, `expected face-to-sketch Loft max Z ≈ 20, got ${loftBody.mesh.bounds.max[2]}`);
});
