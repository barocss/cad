import test from 'node:test';
import assert from 'node:assert/strict';
import { starterDoc } from '../src/doc';
import { withNode } from '../src/doc/graph';
import { evaluateDoc } from '../src/engine/evaluate';
import { commands, type Ctx } from '../src/app/commands';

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
