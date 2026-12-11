import test from 'node:test';
import assert from 'node:assert/strict';
import { commandById, type Ctx } from '../src/app/commands';
import { editCommand } from '../src/app/editCommand';
import { projectCurveCommand, projectCurvePicksOf } from '../src/app/projectCurveCommand';
import { sweepCurveCommand } from '../src/app/profileCommands';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';
import { emptyDoc, featureLabel, leafBodies, parentsOf, prefixDoc, withNode, type ModelNode, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc } from '../src/engine/evaluate';
import { readStudioDoc } from '../src/engine/migrate';
import { partSnapshot } from '../src/engine/part';
import { projectedCurveDisplayId } from '../src/engine/projectCurve';
import { captureSignatures } from '../src/engine/references';

const solid = (node: number) => ({ node, side: 'solid' as const });

function cylinderWithSketchDoc(): StudioDoc {
  let doc = emptyDoc();
  doc = withNode(doc, { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 25 });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 60 });
  // Sketch on plane y = -40 facing +Y
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'rectangle',
    min: [-12, 14],
    max: [12, 46],
    plane: { origin: [0, -40, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
  });
  return doc;
}

test('project-curve node evaluates to first-class 3D curves with DirectDisplay, leaves target body intact, and round-trips .bcad', async () => {
  const base = cylinderWithSketchDoc();
  const baseEval = evaluateDoc(base, 1);
  assert.ok(baseEval.ok, JSON.stringify(!baseEval.ok && baseEval.error));

  const wallFace = baseEval.bodies[0].mesh.faces.find(f => f.kind === 'curved' && f.name.includes('side0'));
  assert.ok(wallFace, 'cylinder should expose curved side0 wall face');

  const docWithProj = captureSignatures(
    withNode(base, {
      kind: 'project-curve',
      parent: solid(1),
      faces: [wallFace.name.split('+')[0]],
      sketch: 2,
      mode: 'along-direction',
      name: 'Wall loop',
    }),
    baseEval.bodies,
  );

  // Non-consuming: cylinder remains in leafBodies
  assert.equal(leafBodies(docWithProj.nodes).length, 1);
  assert.deepEqual(parentsOf(docWithProj.nodes[3]), [1, 2]);
  assert.match(featureLabel(docWithProj.nodes[3], 3, docWithProj.nodes), /Project curve/);

  const res = evaluateDoc(docWithProj, 2);
  assert.ok(res.ok, JSON.stringify(!res.ok && res.error));
  assert.equal(res.bodies.length, 1, 'target cylinder stays visible');
  assert.ok(res.projectedCurves && res.projectedCurves.length === 1);

  const pc = res.projectedCurves[0];
  assert.equal(pc.node, 3);
  assert.equal(pc.curves.length, 1);
  assert.ok(pc.report.maxSurfaceErrorMM <= 1e-4, `expected <= 1e-4 mm, got ${pc.report.maxSurfaceErrorMM}`);
  assert.equal(pc.display.length, 1);
  assert.ok(pc.display[0].positions.length >= 60, 'display polyline should be populated');

  // .bcad save/open round-trip (JSON & binary container)
  const encoded = encodeStudioFile(docWithProj);
  const loaded = await readStudioFile(encoded);
  assert.ok('doc' in loaded, JSON.stringify('error' in loaded && loaded.error));
  const roundTripped = evaluateDoc(loaded.doc, 3);
  assert.ok(roundTripped.ok, JSON.stringify(!roundTripped.ok && roundTripped.error));
  assert.equal(roundTripped.projectedCurves?.length, 1);
  assert.ok(roundTripped.projectedCurves![0].report.maxSurfaceErrorMM <= 1e-4);

  // Malformed project-curve in saved .bcad is refused
  const bad = JSON.parse(JSON.stringify(docWithProj)) as StudioDoc;
  (bad.nodes[3] as { faces: string[] }).faces = [];
  const badRead = readStudioDoc(JSON.stringify(bad));
  assert.ok('error' in badRead, 'empty faces must be refused on .bcad read');
});

test('Studio UI command: project-curve + interactive onPick + edit + downstream associative sweep-curve (pipe)', async () => {
  const base = cylinderWithSketchDoc();
  const baseEval = evaluateDoc(base, 1);
  assert.ok(baseEval.ok);

  const wallFaceIdx = baseEval.bodies[0].mesh.faces.findIndex(f => f.kind === 'curved' && f.name.includes('side0'));
  assert.ok(wallFaceIdx >= 0);

  assert.equal(commandById('project-curve'), projectCurveCommand);

  // Launch command with sketch selected, then pick wall face interactively via onPick
  const ctx: Ctx = {
    doc: base,
    bodies: baseEval.bodies,
    selection: { faces: [], edges: [], bodies: [], sketches: [2] },
  };
  assert.equal(projectCurveCommand.available(ctx).ok, true);
  const defaults = projectCurveCommand.defaults!(ctx);
  assert.equal(defaults.mode, 'along-direction');
  assert.equal(projectCurvePicksOf(defaults), null);

  const picked = projectCurveCommand.onPick!(ctx, defaults, { face: { body: 0, face: wallFaceIdx }, edge: null });
  assert.ok(picked && !('error' in picked));
  assert.ok(projectCurvePicksOf(picked)?.faces.length);

  const builtDoc = projectCurveCommand.build!(ctx, picked);
  const builtEval = evaluateDoc(builtDoc, 2);
  assert.ok(builtEval.ok, JSON.stringify(!builtEval.ok && builtEval.error));
  assert.equal(builtEval.projectedCurves?.length, 1);

  // Edit saved project-curve node via editCommand (switch to closest-point)
  const editCmd = editCommand(3, builtDoc.nodes, builtDoc);
  assert.ok(editCmd, 'project-curve should provide an editCommand');
  const editCtx: Ctx = { doc: builtDoc, bodies: builtEval.bodies, projectedCurves: builtEval.projectedCurves, selection: { faces: [], edges: [], bodies: [] } };
  const editDefaults = editCmd.defaults!(editCtx);
  const editedDoc = editCmd.build!(editCtx, { ...editDefaults, mode: 'closest-point' });
  const editedEval = evaluateDoc(editedDoc, 3);
  assert.ok(editedEval.ok, JSON.stringify(!editedEval.ok && editedEval.error));
  assert.equal(editedEval.projectedCurves?.[0].report.mode, 'closest-point');

  // Downstream Sweep directly from an open projected wall spline via sweepCurveCommand
  let pipeBase = emptyDoc();
  pipeBase = withNode(pipeBase, { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 25 });
  pipeBase = withNode(pipeBase, { kind: 'extrude', sketch: 0, height: 60 });
  pipeBase = withNode(pipeBase, {
    kind: 'project-curve',
    parent: solid(1),
    faces: ['n1.side0'],
    curves: [{
      degree: 3,
      knots: [0, 0, 0, 0, 1, 1, 1, 1],
      controlPoints: [[-16, -40, 10], [-6, -40, 38], [6, -40, 22], [16, -40, 50]],
      weights: [1, 1, 1, 1],
    }],
    mode: 'along-direction',
    direction: [0, 1, 0],
    name: 'Wall wire',
  });
  pipeBase = withNode(pipeBase, { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 2.2 });

  const pipeEval = evaluateDoc(pipeBase, 4);
  assert.ok(pipeEval.ok, JSON.stringify(!pipeEval.ok && pipeEval.error));
  assert.equal(pipeEval.projectedCurves?.length, 1);

  const projDisplayId = projectedCurveDisplayId(pipeEval.projectedCurves![0].id, 0);
  const sweepCtx: Ctx = {
    doc: pipeBase,
    bodies: pipeEval.bodies,
    projectedCurves: pipeEval.projectedCurves,
    selection: { faces: [], edges: [], bodies: [], sketches: [3] },
    direct: [projDisplayId],
  };
  assert.equal(sweepCurveCommand.available(sweepCtx).ok, true, 'Sweep must accept a selected projected curve directly');
  const sweptDoc = sweepCurveCommand.build!(sweepCtx, sweepCurveCommand.defaults!(sweepCtx));
  const sweepNode = sweptDoc.nodes.at(-1) as Extract<ModelNode, { kind: 'sweep-curve' }>;
  assert.equal(sweepNode.kind, 'sweep-curve');
  assert.equal(sweepNode.pathNode, 2, 'Sweep must link associatively to the project-curve node');

  const sweptEval = evaluateDoc(sweptDoc, 5);
  assert.ok(sweptEval.ok, JSON.stringify(!sweptEval.ok && sweptEval.error));
  assert.equal(sweptEval.bodies.length, 2, 'cylinder + swept pipe along wall curve');
  const pipeBody = sweptEval.bodies.find(b => b.ref?.node === 4);
  assert.ok(pipeBody && (pipeBody.volume ?? 0) > 100, 'swept pipe should have positive solid volume');

  // Round-trip the full cylinder + projected curve + associative pipe through .bcad
  const reloaded = await readStudioFile(encodeStudioFile(sweptDoc));
  assert.ok('doc' in reloaded);
  const reloadedEval = evaluateDoc(reloaded.doc, 6);
  assert.ok(reloadedEval.ok);
  assert.equal(reloadedEval.bodies.length, 2);
  assert.equal(reloadedEval.projectedCurves?.length, 1);

  // Downstream split-face referencing project-curve node directly
  let splitDoc = emptyDoc();
  splitDoc = withNode(splitDoc, { kind: 'sketch', profile: 'rectangle', min: [-20, -20], max: [20, 20] });
  splitDoc = withNode(splitDoc, { kind: 'extrude', sketch: 0, height: 10 });
  splitDoc = withNode(splitDoc, {
    kind: 'project-curve',
    parent: solid(1),
    faces: ['n1.top'],
    curves: [{
      degree: 1,
      knots: [0, 0, 1, 1],
      controlPoints: [[-25, 0, 25], [25, 0, 25]],
      weights: [1, 1],
    }],
    mode: 'along-direction',
    direction: [0, 0, -1],
  });
  splitDoc = withNode(splitDoc, { kind: 'split-face', parent: solid(1), face: 'n1.top', curveNode: 2 });
  const splitEval = evaluateDoc(prefixDoc(splitDoc, splitDoc.nodes.length), 7);
  assert.ok(splitEval.ok, JSON.stringify(!splitEval.ok && splitEval.error));
  const splitSnap = partSnapshot(splitDoc);
  assert.equal(splitSnap.outputs[0].brep.faces.length, 7, 'split-face should split the 6-face box into 7 B-rep faces');
});

test('project-curve maps typed refusals to FriendlyError and projects accurately on curved lofted walls', () => {
  // 1. Out-of-bounds projection produces friendly typed refusal
  const base = cylinderWithSketchDoc();
  const missDoc = withNode(base, {
    kind: 'project-curve',
    parent: solid(1),
    faces: ['n1.side0'],
    curves: [{
      degree: 1,
      knots: [0, 0, 1, 1],
      controlPoints: [[80, -40, 10], [90, -40, 40]],
      weights: [1, 1],
    }],
    mode: 'along-direction',
    direction: [0, 1, 0],
  });
  const missEval = evaluateDoc(missDoc, 8);
  assert.equal(missEval.ok, false);
  assert.equal(missEval.error.code, 'PROJECT_CURVE_MISS');
  assert.match(missEval.error.title, /misses/i);

  // 2. Smooth 3-section lofted curved wall projection + sweep pipe
  let loftDoc = emptyDoc();
  loftDoc = withNode(loftDoc, { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 22 });
  loftDoc = withNode(loftDoc, { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 30 });
  loftDoc = withNode(loftDoc, { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 20 });
  loftDoc = withNode(loftDoc, { kind: 'loft', sections: [{ sketch: 0, z: 0 }, { sketch: 1, z: 30 }, { sketch: 2, z: 60 }], smooth: true });
  const loftEval = evaluateDoc(loftDoc, 9);
  assert.ok(loftEval.ok, JSON.stringify(!loftEval.ok && loftEval.error));
  const loftWall = loftEval.bodies[0].mesh.faces.find(f => f.kind === 'curved');
  assert.ok(loftWall, 'loft should expose curved wall face');

  loftDoc = withNode(loftDoc, {
    kind: 'project-curve',
    parent: solid(3),
    faces: [loftWall.name.split('+')[0]],
    curves: [{
      degree: 3,
      knots: [0, 0, 0, 0, 1, 1, 1, 1],
      controlPoints: [[-10, -50, 10], [-4, -50, 28], [4, -50, 36], [10, -50, 50]],
      weights: [1, 1, 1, 1],
    }],
    mode: 'along-direction',
    direction: [0, 1, 0],
  });
  const loftProjEval = evaluateDoc(loftDoc, 90);
  assert.ok(loftProjEval.ok && loftProjEval.projectedCurves?.length === 1);
  loftDoc = withNode(loftDoc, { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 1.8 });
  loftDoc = withNode(loftDoc, {
    kind: 'sweep-curve',
    sketch: 5,
    name: 'Loft wall pipe',
    path: loftProjEval.projectedCurves[0].curves[0],
    pathNode: 4,
  });

  const finalEval = evaluateDoc(loftDoc, 10);
  assert.ok(finalEval.ok, JSON.stringify(!finalEval.ok && finalEval.error));
  assert.equal(finalEval.projectedCurves?.length, 1);
  assert.ok(finalEval.projectedCurves![0].report.maxSurfaceErrorMM <= 1e-4, `loft error=${finalEval.projectedCurves![0].report.maxSurfaceErrorMM}`);
  assert.equal(finalEval.bodies.length, 2, 'loft solid + swept pipe riding on loft wall');
});
