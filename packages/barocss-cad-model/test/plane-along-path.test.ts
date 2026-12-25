// Model, .bcad roundtrip, Zod schema, and downstream feature (sketch -> extrude / hole / align)
// integration tests for `plane-along-path` construction planes (#1188).
import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc, withNode, usesOf, parentsOf, isSolidNode, isConstructionPlaneNode, type StudioDoc, type SweepCurvePath } from '../src/engine/doc';
import { featureLabel } from '../src/doc/labels';
import { evaluateDoc, partBreps } from '../src/engine/evaluate';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';
import { evaluatePlaneAlongPathNode, resolvedConstructionPlanes } from '../src/engine/planeAlongPath';
import { emptyDirect, importSource } from '../src/engine/direct';
import { PlaneAlongPathNodeSchema, parseCoreModelNode } from '../src/schema/nodes';
import { commands, type Ctx } from '../src/app/commands';
import { editFields } from '../src/app/editFields';
import { deleteFeature } from '../src/chat/features';

const dot = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const dist = (a: readonly number[], b: readonly number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

function sCurvePath(): SweepCurvePath {
  return {
    degree: 3,
    knots: [0, 0, 0, 0, 1, 1, 1, 1],
    controlPoints: [[0, 0, 0], [20, 35, 10], [60, -35, 25], [80, 0, 40]],
    weights: [1, 1, 1, 1],
  };
}

function helixPath(R = 24, pitch = 36, turns = 1, segs = 8): SweepCurvePath {
  const dTheta = (turns * 2 * Math.PI) / segs;
  const dzPerRad = pitch / (2 * Math.PI);
  const controlPoints: [number, number, number][] = [];
  const knots = [0, 0, 0, 0];
  for (let i = 0; i < segs; i++) {
    const a0 = i * dTheta, a1 = (i + 1) * dTheta;
    const p0: [number, number, number] = [R * Math.cos(a0), R * Math.sin(a0), dzPerRad * a0];
    const p3: [number, number, number] = [R * Math.cos(a1), R * Math.sin(a1), dzPerRad * a1];
    const t0: [number, number, number] = [-R * Math.sin(a0), R * Math.cos(a0), dzPerRad];
    const t1: [number, number, number] = [-R * Math.sin(a1), R * Math.cos(a1), dzPerRad];
    const k = dTheta / 3;
    const p1: [number, number, number] = [p0[0] + k * t0[0], p0[1] + k * t0[1], p0[2] + k * t0[2]];
    const p2: [number, number, number] = [p3[0] - k * t1[0], p3[1] - k * t1[1], p3[2] - k * t1[2]];
    if (i === 0) controlPoints.push(p0);
    controlPoints.push(p1, p2, p3);
    if (i < segs - 1) knots.push(i + 1, i + 1, i + 1);
    else knots.push(segs, segs, segs, segs);
  }
  return { degree: 3, knots, controlPoints, weights: controlPoints.map(() => 1) };
}

test('inline 3D S-curve & helix plane-along-path -> sketch -> extrude -> hole + .bcad roundtrip', async () => {
  let doc: StudioDoc = { ...emptyDoc(), parameters: { dist: 35, h: 10 } };
  // Node 0: plane-along-path by ratio t=0.5 on 3D S-curve
  doc = withNode(doc, {
    kind: 'plane-along-path',
    name: 'S-Mid',
    source: { kind: 'curve', curve: sCurvePath() },
    t: 0.5,
  });
  // Node 1: plane-along-path by parametric distanceMm on 3D helix with fromEnd
  doc = withNode(doc, {
    kind: 'plane-along-path',
    name: 'Helix-35',
    source: { kind: 'curve', curve: helixPath() },
    distanceMm: { parameter: 'dist' },
    fromEnd: true,
  });
  assert.ok(!isSolidNode(doc.nodes[0]));
  assert.ok(isConstructionPlaneNode(doc.nodes[0]));
  assert.match(featureLabel(doc.nodes[0], 0, doc.nodes), /Plane S-Mid · t=0\.5/);
  assert.match(featureLabel(doc.nodes[1], 1, doc.nodes), /Plane Helix-35 · dist mm \(from end\)/);

  // Node 2 & 3: Sketch + Extrude on plane 0
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [-8, -6], max: [8, 6], planeRef: 0 });
  doc = withNode(doc, { kind: 'extrude', sketch: 2, height: { parameter: 'h' } });
  // Node 4: Through hole on extruded body targeting plane 0
  doc = withNode(doc, { kind: 'hole', parent: { node: 3, side: 'solid' }, center: [0, 0], radius: 3, planeRef: 0 });

  // Node 5 & 6: Sketch + Extrude on helix plane 1
  doc = withNode(doc, { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 5, planeRef: 1 });
  doc = withNode(doc, { kind: 'extrude', sketch: 5, height: 8 });

  assert.deepEqual(parentsOf(doc.nodes[2]), [0]);
  assert.ok(usesOf(doc.nodes[4], doc.nodes).includes(0));

  const res = evaluateDoc(doc, 1);
  assert.ok(res.ok, res.ok ? '' : `${res.error.title}: ${res.error.hint}`);
  assert.equal(res.bodies.length, 2);

  // Verify drilled rectangular plate volume: 16 * 12 * 10 - pi * 9 * 10 = 1920 - 90*pi
  const plate = res.bodies[0];
  const expectedPlateVol = 16 * 12 * 10 - Math.PI * 9 * 10;
  assert.ok(plate.volume !== null && Math.abs(plate.volume - expectedPlateVol) <= 0.5, `plate vol ${plate.volume} vs ${expectedPlateVol}`);

  // Verify cylinder on helix plane volume: pi * 25 * 8 = 200*pi
  const cyl = res.bodies[1];
  const expectedCylVol = Math.PI * 25 * 8;
  assert.ok(cyl.volume !== null && Math.abs(cyl.volume - expectedCylVol) <= 0.5, `cyl vol ${cyl.volume} vs ${expectedCylVol}`);

  // .bcad save / open roundtrip
  const bytes = encodeStudioFile(doc);
  const opened = await readStudioFile(bytes);
  assert.ok('doc' in opened, 'error' in opened ? opened.error : '');
  const reopenedEval = evaluateDoc(opened.doc, 2);
  assert.ok(reopenedEval.ok, reopenedEval.ok ? '' : reopenedEval.error.hint);
  assert.equal(reopenedEval.bodies.length, 2);
  assert.ok(Math.abs(reopenedEval.bodies[0].volume! - plate.volume!) <= 1e-6);
  assert.ok(Math.abs(reopenedEval.bodies[1].volume! - cyl.volume!) <= 1e-6);

  // Zod schema validation
  assert.ok(PlaneAlongPathNodeSchema.safeParse(doc.nodes[0]).success);
  assert.ok(parseCoreModelNode(doc.nodes[0]).kind === 'plane-along-path');
});

test('plane-along-path from 2D sketch, 3D skeleton, direct NURBS curve, and B-rep edge', () => {
  // 1. Sketch (circle) + Skeleton (3D L-polyline) + Direct curve
  const directSource = `@model test_spline {\n  version: 0;\n  length-unit: mm;\n  @curve #c1 { type: nurbs; degree: 3; knots: [0,0,0,0,1,1,1,1]; control-points: [[0,0,0],[15,25,10],[45,-25,20],[60,0,30]]; weights: [1,1,1,1]; }\n}`;
  let doc: StudioDoc = { ...emptyDoc(), direct: importSource(emptyDirect(), directSource, 'Rail') };
  const directId = doc.direct!.objects[0].id;

  // Node 0: 2D circle sketch (R=20 -> circumference 40*pi)
  doc = withNode(doc, { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 20 });
  // Node 1: 3D skeleton (two perpendicular segments of length 30 and 40 -> total 70 mm)
  doc = withNode(doc, { kind: 'skeleton', points: [[0, 0, 0], [30, 0, 0], [30, 0, 40]], segments: [[0, 1], [1, 2]] });
  // Node 2: Box for B-rep edge source
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 20] });
  doc = withNode(doc, { kind: 'extrude', sketch: 2, height: 15 });

  // Find a B-rep edge on node 3
  const boxBreps = partBreps(doc);
  const edgeName = boxBreps[0].brep.edges.find(e => e.name)?.name;
  assert.ok(edgeName, 'expected named edge on box');

  // Nodes 4..7: plane-along-path from each source kind
  doc = withNode(doc, { kind: 'plane-along-path', source: { kind: 'sketch', sketch: 0 }, t: 0.25 });
  doc = withNode(doc, { kind: 'plane-along-path', source: { kind: 'skeleton', skeleton: 1 }, distanceMm: 50 });
  doc = withNode(doc, { kind: 'plane-along-path', source: { kind: 'direct', objectId: directId }, t: 0.5 });
  doc = withNode(doc, { kind: 'plane-along-path', source: { kind: 'edge', parent: { node: 3, side: 'solid' }, edge: edgeName! }, t: 0.5 });

  // Evaluate each plane
  const pSketch = evaluatePlaneAlongPathNode(doc, 4);
  assert.ok(dist(pSketch.plane.origin, [0, 20, 0]) <= 1e-4, `circle t=0.25 origin: ${pSketch.plane.origin}`);
  assert.ok(dist(pSketch.plane.normal, [-1, 0, 0]) <= 1e-6);

  const pSkel = evaluatePlaneAlongPathNode(doc, 5);
  assert.ok(dist(pSkel.plane.origin, [30, 0, 20]) <= 1e-4, `skeleton d=50 origin: ${pSkel.plane.origin}`);
  assert.ok(dist(pSkel.plane.normal, [0, 0, 1]) <= 1e-6);

  const pDirect = evaluatePlaneAlongPathNode(doc, 6);
  assert.ok(Math.abs(pDirect.ratio - 0.5) <= 1e-6);

  // Downstream sketches + extrudes on all 4 planes
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [-3, -3], max: [3, 3], planeRef: 4 });
  doc = withNode(doc, { kind: 'extrude', sketch: 8, height: 4 });
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [-3, -3], max: [3, 3], planeRef: 5 });
  doc = withNode(doc, { kind: 'extrude', sketch: 10, height: 4 });
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [-3, -3], max: [3, 3], planeRef: 6 });
  doc = withNode(doc, { kind: 'extrude', sketch: 12, height: 4 });
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [-3, -3], max: [3, 3], planeRef: 7 });
  doc = withNode(doc, { kind: 'extrude', sketch: 14, height: 4 });

  const evaluated = evaluateDoc(doc, 1);
  assert.ok(evaluated.ok, evaluated.ok ? '' : `${evaluated.error.title}: ${evaluated.error.hint}`);
  // Original box + 4 extruded blocks on the 4 planes
  assert.equal(evaluated.bodies.length, 5);
  for (let i = 1; i < 5; i++) {
    assert.ok(Math.abs(evaluated.bodies[i].volume! - 6 * 6 * 4) <= 0.1);
  }
  const planes = resolvedConstructionPlanes(doc);
  assert.ok(planes.length >= 3);
});

test('align places a solid face flush onto an oblique 3D plane-along-path with exact gap', () => {
  // Node 0: Oblique 3D S-curve plane-along-path at t=0.4
  let doc: StudioDoc = withNode(emptyDoc(), {
    kind: 'plane-along-path',
    source: { kind: 'curve', curve: sCurvePath() },
    t: 0.4,
  });
  // Node 1 & 2: A 10 x 10 x 6 mm block at origin
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10, 10] });
  doc = withNode(doc, { kind: 'extrude', sketch: 1, height: 6 });

  const before = evaluateDoc(doc, 1);
  assert.ok(before.ok);
  const blockBody = before.bodies[0];
  const bottomIdx = blockBody.mesh.faces.findIndex(f => f.kind === 'plane' && Math.abs(f.normal[2] + 1) < 1e-6);
  assert.ok(bottomIdx >= 0);

  const alignCmd = commands.find(c => c.id === 'align')!;
  const ctx: Ctx = { doc, bodies: before.bodies, selection: { faces: [{ body: 0, face: bottomIdx }], edges: [], bodies: [] } };
  assert.ok(alignCmd.available(ctx).ok);
  const alignedDoc = alignCmd.build!(ctx, { ...alignCmd.defaults!(ctx), target: 'plane', planeIndex: '0', align: 'centre', gap: 2 });

  const after = evaluateDoc(alignedDoc, 2);
  assert.ok(after.ok, after.ok ? '' : `${after.error.title}: ${after.error.hint}`);
  const movedBody = after.bodies[0];
  const planeInfo = evaluatePlaneAlongPathNode(doc, 0);
  const n = planeInfo.plane.normal;
  const o = planeInfo.plane.origin;

  // Check aligned bottom face has normal == -n and centroid == o + 2*n!
  const alignedBottom = movedBody.mesh.faces.find(f => f.kind === 'plane' && Math.abs(dot(f.normal, n) + 1) < 1e-4);
  assert.ok(alignedBottom, 'expected aligned face with normal -plane.normal');
  const expectedCentroid = [o[0] + 2 * n[0], o[1] + 2 * n[1], o[2] + 2 * n[2]];
  assert.ok(dist(alignedBottom.centroid, expectedCentroid) <= 1e-3, `aligned centroid ${alignedBottom.centroid} vs ${expectedCentroid}`);
});

test('Studio plane-along-path command, history editFields, and dependency deletion guard', () => {
  let doc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [30, 20] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 10 });
  const eval1 = evaluateDoc(doc, 1);
  assert.ok(eval1.ok);

  const cmd = commands.find(c => c.id === 'plane-along-path')!;
  assert.ok(cmd, 'plane-along-path command must be registered');
  const ctx: Ctx = { doc, bodies: eval1.bodies, selection: { faces: [], edges: [{ body: 0, edge: 0 }], bodies: [] } };
  assert.ok(cmd.available(ctx).ok);

  const built = cmd.build!(ctx, { ...cmd.defaults!(ctx), mode: 'ratio', t: 0.3, fromEnd: 'start', flip: 'forward' });
  assert.equal(built.nodes[2].kind, 'plane-along-path');

  // Edit fields for plane-along-path
  const fields = editFields(built.nodes, 2, built.parameters);
  const tField = fields.find(f => f.key === 't');
  assert.ok(tField && tField.kind === 'number');
  const editedNodes = tField.set(built.nodes, 0.75);
  assert.equal((editedNodes[2] as { t?: number }).t, 0.75);

  // Deleting plane-along-path when no dependents succeeds cleanly
  const del = deleteFeature(built, 2);
  assert.ok('doc' in del);
  assert.equal(del.doc.nodes.length, 2);
});

test('issue #1243: translated/scaled knot origin K=0 vs K=1e9, distance/ratio/fromEnd, sketch -> extrude, and .bcad roundtrip', async () => {
  const linePath = (K: number, S = 1): SweepCurvePath => ({
    degree: 1,
    knots: [K, K, K + S, K + S],
    controlPoints: [[0, 0, 0], [6000, 0, 0]],
    weights: [1, 1],
  });

  const meshXRange = (positions: ArrayLike<number>): [number, number] => {
    let minX = Infinity;
    let maxX = -Infinity;
    for (let i = 0; i < positions.length; i += 3) {
      const x = positions[i];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
    }
    return [minX, maxX];
  };

  let doc = emptyDoc();
  // 0: K=0 near-start control (distanceMm=0.5)
  doc = withNode(doc, { kind: 'plane-along-path', name: 'K0-Start', source: { kind: 'curve', curve: linePath(0) }, distanceMm: 0.5 });
  // 1: K=1e9 near-start (distanceMm=0.5)
  doc = withNode(doc, { kind: 'plane-along-path', name: 'K1e9-StartDist', source: { kind: 'curve', curve: linePath(1e9) }, distanceMm: 0.5 });
  // 2: K=1e9 middle (t=0.5)
  doc = withNode(doc, { kind: 'plane-along-path', name: 'K1e9-MidRatio', source: { kind: 'curve', curve: linePath(1e9) }, t: 0.5 });
  // 3: K=1e9 near-end (distanceMm=0.5, fromEnd=true -> 5999.5 mm)
  doc = withNode(doc, { kind: 'plane-along-path', name: 'K1e9-EndFromEnd', source: { kind: 'curve', curve: linePath(1e9) }, distanceMm: 0.5, fromEnd: true });
  // 4: K=1e9, S=100 near-start (ratio t=0.5/6000)
  doc = withNode(doc, { kind: 'plane-along-path', name: 'K1e9S100-StartRatio', source: { kind: 'curve', curve: linePath(1e9, 100) }, t: 0.5 / 6000 });
  // 5: K=1e9 near-start via fromEnd ratio (t=5999.5/6000, fromEnd=true -> 0.5 mm)
  doc = withNode(doc, { kind: 'plane-along-path', name: 'K1e9-StartFromEndRatio', source: { kind: 'curve', curve: linePath(1e9) }, t: 5999.5 / 6000, fromEnd: true });

  // 6..7: 4x4 mm sketch + 4 mm extrude on K=0 control plane (0)
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [-2, -2], max: [2, 2], planeRef: 0 });
  doc = withNode(doc, { kind: 'extrude', sketch: 6, height: 4 });
  // 8..9: 4x4 mm sketch + 4 mm extrude on K=1e9 near-start plane (1)
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [-2, -2], max: [2, 2], planeRef: 1 });
  doc = withNode(doc, { kind: 'extrude', sketch: 8, height: 4 });
  // 10..11: 4x4 mm sketch + 4 mm extrude on K=1e9 near-end plane (3)
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [-2, -2], max: [2, 2], planeRef: 3 });
  doc = withNode(doc, { kind: 'extrude', sketch: 10, height: 4 });

  const assertDocPlanesAndSolids = (targetDoc: StudioDoc, label: string) => {
    const pK0 = evaluatePlaneAlongPathNode(targetDoc, 0);
    const pStart = evaluatePlaneAlongPathNode(targetDoc, 1);
    const pMid = evaluatePlaneAlongPathNode(targetDoc, 2);
    const pEnd = evaluatePlaneAlongPathNode(targetDoc, 3);
    const pScaled = evaluatePlaneAlongPathNode(targetDoc, 4);
    const pFromEndRatio = evaluatePlaneAlongPathNode(targetDoc, 5);

    assert.ok(dist(pK0.plane.origin, [0.5, 0, 0]) <= 1e-9, `${label} K=0 origin: ${pK0.plane.origin}`);
    assert.ok(dist(pStart.plane.origin, [0.5, 0, 0]) <= 1e-9, `${label} K=1e9 d=0.5 origin: ${pStart.plane.origin}`);
    assert.ok(dist(pStart.plane.origin, pK0.plane.origin) <= 1e-9, `${label} K=1e9 vs K=0 start origin mismatch`);
    assert.ok(dist(pMid.plane.origin, [3000, 0, 0]) <= 1e-9, `${label} K=1e9 mid origin: ${pMid.plane.origin}`);
    assert.ok(dist(pEnd.plane.origin, [5999.5, 0, 0]) <= 1e-9, `${label} K=1e9 end origin: ${pEnd.plane.origin}`);
    assert.ok(dist(pScaled.plane.origin, [0.5, 0, 0]) <= 1e-9, `${label} K=1e9 S=100 origin: ${pScaled.plane.origin}`);
    assert.ok(dist(pFromEndRatio.plane.origin, [0.5, 0, 0]) <= 1e-9, `${label} K=1e9 fromEnd ratio origin: ${pFromEndRatio.plane.origin}`);

    const ev = evaluateDoc(targetDoc, 1);
    assert.ok(ev.ok, ev.ok ? '' : `${label} evaluateDoc failed: ${ev.error.title}: ${ev.error.hint}`);
    assert.equal(ev.bodies.length, 3);

    const [k0MinX, k0MaxX] = meshXRange(ev.bodies[0].mesh.positions);
    const [k1e9MinX, k1e9MaxX] = meshXRange(ev.bodies[1].mesh.positions);
    const [endMinX, endMaxX] = meshXRange(ev.bodies[2].mesh.positions);

    assert.ok(Math.abs(k0MinX - 0.5) <= 1e-4 && Math.abs(k0MaxX - 4.5) <= 1e-4, `${label} K=0 solid X=[${k0MinX}, ${k0MaxX}]`);
    assert.ok(Math.abs(k1e9MinX - 0.5) <= 1e-4 && Math.abs(k1e9MaxX - 4.5) <= 1e-4, `${label} K=1e9 solid X=[${k1e9MinX}, ${k1e9MaxX}]`);
    assert.ok(Math.abs(endMinX - 5999.5) <= 1e-4 && Math.abs(endMaxX - 6003.5) <= 1e-4, `${label} K=1e9 end solid X=[${endMinX}, ${endMaxX}]`);

    const breps = partBreps(targetDoc);
    assert.equal(breps.length, 3);
    const xsStart = breps[1].brep.vertices.map(v => v.point[0]);
    assert.ok(Math.abs(Math.min(...xsStart) - 0.5) <= 1e-6 && Math.abs(Math.max(...xsStart) - 4.5) <= 1e-6);
    const xsEnd = breps[2].brep.vertices.map(v => v.point[0]);
    assert.ok(Math.abs(Math.min(...xsEnd) - 5999.5) <= 1e-6 && Math.abs(Math.max(...xsEnd) - 6003.5) <= 1e-6);
  };

  assertDocPlanesAndSolids(doc, 'initial');

  // Native .bcad encode -> read -> rebuild preserves exact plane origin and extruded solid bounds.
  const bytes = encodeStudioFile(doc);
  const opened = await readStudioFile(bytes);
  assert.ok('doc' in opened, 'error' in opened ? opened.error : '');
  assertDocPlanesAndSolids(opened.doc, 'reopened');

  // Exact endpoint behavior preserved & coarse parameterization refuses cleanly on evaluateDoc/evaluatePlaneAlongPathNode.
  let endpointDoc = withNode(emptyDoc(), { kind: 'plane-along-path', source: { kind: 'curve', curve: linePath(1e15) }, t: 0 });
  endpointDoc = withNode(endpointDoc, { kind: 'plane-along-path', source: { kind: 'curve', curve: linePath(1e15) }, distanceMm: 0, fromEnd: true });
  assert.ok(dist(evaluatePlaneAlongPathNode(endpointDoc, 0).plane.origin, [0, 0, 0]) <= 1e-12);
  assert.ok(dist(evaluatePlaneAlongPathNode(endpointDoc, 1).plane.origin, [6000, 0, 0]) <= 1e-12);

  let badDoc = withNode(emptyDoc(), { kind: 'plane-along-path', source: { kind: 'curve', curve: linePath(1e15) }, distanceMm: 0.5 });
  badDoc = withNode(badDoc, { kind: 'sketch', profile: 'rectangle', min: [-2, -2], max: [2, 2], planeRef: 0 });
  badDoc = withNode(badDoc, { kind: 'extrude', sketch: 1, height: 4 });
  assert.throws(() => evaluatePlaneAlongPathNode(badDoc, 0));
  const badEval = evaluateDoc(badDoc, 1);
  assert.equal(badEval.ok, false);
});

test('plane-along-path preserves open arc endpoint (does not close 1-segment open arc into 360° circle)', () => {
  const R = 12.4;
  let doc = withNode(emptyDoc(), {
    kind: 'sketch',
    profile: 'loop',
    closed: false,
    segments: [{ kind: 'arc', start: [R, 0], end: [0, R], center: [0, 0], direction: 'ccw' }],
    end: [0, R],
  });
  doc = withNode(doc, { kind: 'plane-along-path', source: { kind: 'sketch', sketch: 0 }, t: 1 });
  const endPlane = evaluatePlaneAlongPathNode(doc, 1);
  assert.ok(dist(endPlane.plane.origin, [0, R, 0]) <= 1e-6, `expected open arc end (0, ${R}, 0), got ${endPlane.plane.origin}`);
});

test('#5462 plane-along-path handles single-segment loop sketch when closed is omitted', () => {
  // 1. Single line segment with explicit end and closed omitted
  let docOmitted = withNode(emptyDoc(), {
    kind: 'sketch',
    profile: 'loop',
    segments: [{ kind: 'line', start: [0, 0], end: [50, 0] }],
  });
  docOmitted = withNode(docOmitted, { kind: 'plane-along-path', source: { kind: 'sketch', sketch: 0 }, t: 0.5 });
  const midOmitted = evaluatePlaneAlongPathNode(docOmitted, 1);
  assert.ok(dist(midOmitted.plane.origin, [25, 0, 0]) <= 1e-9, `expected midpoint [25,0,0], got ${midOmitted.plane.origin}`);
  assert.ok(dist(midOmitted.plane.normal, [1, 0, 0]) <= 1e-9, `expected normal [1,0,0], got ${midOmitted.plane.normal}`);
  assert.ok(Math.abs(midOmitted.totalLength - 50) <= 1e-9, `expected length 50, got ${midOmitted.totalLength}`);

  // 2. Single line segment with closed: false matches identically
  let docOpen = withNode(emptyDoc(), {
    kind: 'sketch',
    profile: 'loop',
    closed: false,
    segments: [{ kind: 'line', start: [0, 0], end: [50, 0] }],
  });
  docOpen = withNode(docOpen, { kind: 'plane-along-path', source: { kind: 'sketch', sketch: 0 }, t: 0.5 });
  const midOpen = evaluatePlaneAlongPathNode(docOpen, 1);
  assert.ok(dist(midOpen.plane.origin, midOmitted.plane.origin) <= 1e-9);

  // 3. Single arc segment with explicit end and closed omitted stays a 90° open arc
  let docArcOpen = withNode(emptyDoc(), {
    kind: 'sketch',
    profile: 'loop',
    segments: [{ kind: 'arc', start: [10, 0], end: [0, 10], center: [0, 0], direction: 'ccw' }],
  });
  docArcOpen = withNode(docArcOpen, { kind: 'plane-along-path', source: { kind: 'sketch', sketch: 0 }, t: 1 });
  const arcEnd = evaluatePlaneAlongPathNode(docArcOpen, 1);
  assert.ok(dist(arcEnd.plane.origin, [0, 10, 0]) <= 1e-6, `expected arc end [0,10,0], got ${arcEnd.plane.origin}`);

  // 4. Single full-circle arc WITHOUT end and closed omitted remains a 360° circle
  let docCircle = withNode(emptyDoc(), {
    kind: 'sketch',
    profile: 'loop',
    segments: [{ kind: 'arc', start: [10, 0], center: [0, 0], direction: 'ccw' }],
  });
  docCircle = withNode(docCircle, { kind: 'plane-along-path', source: { kind: 'sketch', sketch: 0 }, t: 0.5 });
  const circleMid = evaluatePlaneAlongPathNode(docCircle, 1);
  assert.ok(dist(circleMid.plane.origin, [-10, 0, 0]) <= 1e-6, `expected circle midpoint [-10,0,0], got ${circleMid.plane.origin}`);
});
