import assert from 'node:assert/strict';
import test from 'node:test';
import {
  evaluateCadPart,
  loftSolid,
  measureCurveArcLength,
  type Brep,
  type CadPartSnapshot,
  type Curve,
} from '@barocss/cad';
import { encodeStudioFile, readStudioFile, readStudioFileWithCache } from '../src/engine/container';
import { emptyDoc, withNode, type StudioDoc } from '../src/engine/doc';
import {
  evaluateDrivenDimensionsFromBodies,
  evaluateModelDrivenFromSnapshot,
  measureEdgeLengthFromMesh,
  planDrivenDimensions,
} from '../src/engine/drivenDimensions';
import { evaluateDoc } from '../src/engine/evaluate';
import { bodyMesh, type DisplayMesh } from '../src/engine/mesh';
import { readStudioDoc } from '../src/engine/migrate';
import { setDrivenDimension } from '../src/engine/parameters';
import { toPartDocument } from '../src/engine/part';
import { isRefusal } from '../src/engine/refusal';
import { resolveSketchDims } from '../src/sketch/reopen';

const near = (a: number, b: number, eps = 1e-9) =>
  assert.ok(Math.abs(a - b) <= eps, `${a} !≈ ${b} (diff=${Math.abs(a - b)})`);

function meshZSpan(mesh: DisplayMesh): number {
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 2; i < mesh.positions.length; i += 3) {
    const z = mesh.positions[i];
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  return maxZ - minZ;
}

function buildQuarterDiskDoc(radius = 10, height = 5): StudioDoc {
  let doc: StudioDoc = emptyDoc();
  // Segment 0 starts at (R, 0) with CCW arc around (0, 0) to (0, R) -> side0 is the curved arc (`n1.side0|n1.top`).
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'loop',
    segments: [
      { kind: 'arc', start: [radius, 0], center: [0, 0], direction: 'ccw' },
      { kind: 'line', start: [0, radius] },
      { kind: 'line', start: [0, 0] },
    ],
  });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height });
  doc = setDrivenDimension(doc, 'arc_len', {
    kind: 'edge-length',
    target: { body: { node: 1, side: 'solid' }, edge: 'n1.side0|n1.top' },
  });
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [25, 0], max: [35, 10] });
  doc = withNode(doc, { kind: 'extrude', sketch: 2, height: { expr: 'arc_len' } });
  return doc;
}

function buildHalfDiskDoc(radius: number, height = 5): StudioDoc {
  let doc: StudioDoc = emptyDoc();
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'loop',
    segments: [
      { kind: 'arc', start: [radius, 0], center: [0, 0], direction: 'ccw' },
      { kind: 'line', start: [-radius, 0] },
    ],
  });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height });
  doc = setDrivenDimension(doc, 'half_arc_len', {
    kind: 'edge-length',
    target: { body: { node: 1, side: 'solid' }, edge: 'n1.side0|n1.top' },
  });
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [30, 0], max: [40, 10] });
  doc = withNode(doc, { kind: 'extrude', sketch: 2, height: { expr: 'half_arc_len' } });
  return doc;
}

function syntheticSnapshotForCurve(edgeName: string, curve: Curve | undefined): {
  doc: StudioDoc;
  entry: ReturnType<typeof planDrivenDimensions>['entries'][number];
  snapshot: CadPartSnapshot;
} {
  let doc: StudioDoc = emptyDoc();
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10, 10] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 5 });
  doc = setDrivenDimension(doc, 'test_len', {
    kind: 'edge-length',
    target: { body: { node: 1, side: 'solid' }, edge: edgeName },
  });
  const plan = planDrivenDimensions(doc);
  const part = toPartDocument({ ...doc, drivenDimensions: undefined });
  const baseSnap = evaluateCadPart(part);
  const baseOut = baseSnap.outputs[0];
  assert.ok(baseOut);
  const srcEdge = baseOut.brep.edges[0];
  const patchedEdge = {
    ...srcEdge,
    name: edgeName,
    curve: curve as Curve,
  };
  const patchedBrep: Brep = {
    ...baseOut.brep,
    edges: [patchedEdge, ...baseOut.brep.edges.slice(1)],
  };
  const snapshot: CadPartSnapshot = {
    ...baseSnap,
    outputs: [{ ...baseOut, brep: patchedBrep }, ...baseSnap.outputs.slice(1)],
  };
  return { doc, entry: plan.entries[0], snapshot };
}

test('#1247 reproduction: quarter-circle arc_len evaluates to exact pi*R/2 (15.707963... mm) and drives dependent extrude without chord shortening', () => {
  const doc = buildQuarterDiskDoc(10, 5);
  const expectedArc = (Math.PI * 10) / 2;
  const chord = 10 * Math.SQRT2;

  const part = toPartDocument(doc);
  near(part.parameters?.arc_len ?? NaN, expectedArc, 1e-12);
  assert.ok(Math.abs((part.parameters?.arc_len ?? 0) - chord) > 1.5, 'must never fall back to endpoint chord');

  const evaluated = evaluateDoc(doc, 1, 8);
  assert.equal(evaluated.ok, true);
  if (!evaluated.ok) return;

  const pad = evaluated.bodies.find(b => b.ref?.node === 3 && b.ref?.side === 'solid');
  assert.ok(pad);
  near(meshZSpan(pad.mesh), expectedArc, 1e-9);
  near(pad.volume ?? NaN, 100 * expectedArc, 1e-6);

  const readout = evaluateDrivenDimensionsFromBodies(doc, evaluated.bodies, resolveSketchDims);
  assert.deepEqual(readout.unresolved, {});
  near(readout.values.arc_len, expectedArc, 1e-12);
});

test('#1247 quarter-circle (R5, R10, R40) and half-circle (pi*R) arc lengths match analytic exact values independently of display tessellation quality', () => {
  for (const radius of [5, 10, 40]) {
    const expectedQuarter = (Math.PI * radius) / 2;
    const quarterDoc = buildQuarterDiskDoc(radius, 5);
    const quarterPart = toPartDocument(quarterDoc);
    near(quarterPart.parameters?.arc_len ?? NaN, expectedQuarter, 1e-12);

    for (const quality of [1, 4, 8, 32]) {
      const ev = evaluateDoc(quarterDoc, quality, quality);
      assert.equal(ev.ok, true);
      if (!ev.ok) continue;
      const pad = ev.bodies.find(b => b.ref?.node === 3);
      assert.ok(pad);
      near(meshZSpan(pad.mesh), expectedQuarter, 1e-9);
      near(pad.volume ?? NaN, 100 * expectedQuarter, 1e-6);
      const readout = evaluateDrivenDimensionsFromBodies(quarterDoc, ev.bodies, resolveSketchDims);
      near(readout.values.arc_len, expectedQuarter, 1e-12);
    }

    const expectedHalf = Math.PI * radius;
    const halfDoc = buildHalfDiskDoc(radius, 5);
    const halfPart = toPartDocument(halfDoc);
    near(halfPart.parameters?.half_arc_len ?? NaN, expectedHalf, 1e-12);

    for (const quality of [1, 8, 32]) {
      const ev = evaluateDoc(halfDoc, quality, quality);
      assert.equal(ev.ok, true);
      if (!ev.ok) continue;
      const pad = ev.bodies.find(b => b.ref?.node === 3);
      assert.ok(pad);
      near(meshZSpan(pad.mesh), expectedHalf, 1e-9);
      near(pad.volume ?? NaN, 100 * expectedHalf, 1e-6);
      const readout = evaluateDrivenDimensionsFromBodies(halfDoc, ev.bodies, resolveSketchDims);
      near(readout.values.half_arc_len, expectedHalf, 1e-12);
    }
  }
});

test('#1247 straight-edge control and full-circle edge control (2*pi*R) agree between formula consumer and display readout', () => {
  // Straight radial edge on quarter disk (len = 10) + full circle rim edge (2*pi*10)
  let doc: StudioDoc = buildQuarterDiskDoc(10, 5);
  doc = setDrivenDimension(doc, 'radial_len', {
    kind: 'edge-length',
    target: { body: { node: 1, side: 'solid' }, edge: 'n1.side1|n1.top' },
  });
  doc = withNode(doc, { kind: 'sketch', profile: 'circle', center: [0, 40], radius: 10 });
  const circleSketchIdx = doc.nodes.length - 1;
  doc = withNode(doc, { kind: 'extrude', sketch: circleSketchIdx, height: 6 });
  const circleBodyIdx = doc.nodes.length - 1;

  const baseEval = evaluateDoc(doc, 1, 1);
  assert.equal(baseEval.ok, true);
  if (!baseEval.ok) return;
  const circleBody = baseEval.bodies.find(b => b.ref?.node === circleBodyIdx && b.ref?.side === 'solid');
  assert.ok(circleBody);
  const topRimEdge = circleBody.mesh.edges.find(e => !e.straight && Math.abs(e.a[2] - 6) < 1e-6);
  assert.ok(topRimEdge && topRimEdge.names.length === 2, 'circle rim merges both B-rep half-circle edges in DisplayMesh');

  doc = setDrivenDimension(doc, 'circle_circ', {
    kind: 'edge-length',
    target: { body: { node: circleBodyIdx, side: 'solid' }, edge: topRimEdge.names[0] },
  });
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [50, 0], max: [60, 10] });
  const padSketchIdx = doc.nodes.length - 1;
  doc = withNode(doc, { kind: 'extrude', sketch: padSketchIdx, height: { expr: 'circle_circ' } });
  const padBodyIdx = doc.nodes.length - 1;

  const part = toPartDocument(doc);
  near(part.parameters?.radial_len ?? NaN, 10, 1e-12);
  near(part.parameters?.circle_circ ?? NaN, 2 * Math.PI * 10, 1e-12);

  const evLow = evaluateDoc(doc, 2, 1);
  const evHigh = evaluateDoc(doc, 3, 32);
  assert.equal(evLow.ok, true);
  assert.equal(evHigh.ok, true);
  if (!evLow.ok || !evHigh.ok) return;

  for (const ev of [evLow, evHigh]) {
    const pad = ev.bodies.find(b => b.ref?.node === padBodyIdx);
    assert.ok(pad);
    near(meshZSpan(pad.mesh), 2 * Math.PI * 10, 1e-9);
    const readout = evaluateDrivenDimensionsFromBodies(doc, ev.bodies, resolveSketchDims);
    assert.deepEqual(readout.unresolved, {});
    near(readout.values.radial_len, 10, 1e-12);
    near(readout.values.circle_circ, 2 * Math.PI * 10, 1e-12);
  }
});

test('#1247 supported non-circular curves (quadratic/cubic B-spline loft guides and ellipse edge) use exact integration, never endpoint chord', () => {
  // 1) Quadratic B-spline loft guide in full StudioDoc driving an extrude pad
  let doc: StudioDoc = emptyDoc();
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10, 6] });
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10, 6] });
  doc = withNode(doc, {
    kind: 'loft',
    sections: [{ sketch: 0, z: 0 }, { sketch: 1, z: 30 }],
    guides: [
      { kind: 'quadratic-bezier', controlPoints: [[0, 0, 0], [18, 0, 15], [0, 0, 30]] },
      { kind: 'quadratic-bezier', controlPoints: [[10, 0, 0], [28, 0, 15], [10, 0, 30]] },
    ],
  });

  const baseEval = evaluateDoc(doc, 1, 1);
  assert.equal(baseEval.ok, true);
  if (!baseEval.ok) return;
  const loftBody = baseEval.bodies.find(b => b.ref?.node === 2);
  assert.ok(loftBody);
  const guideDisplayEdge = loftBody.mesh.edges.find(e => !e.straight && Math.abs(e.b[2] - e.a[2]) > 25);
  assert.ok(guideDisplayEdge);

  const guideCurve: Curve = {
    id: 'guide_curve',
    kind: 'curve',
    degree: 2,
    knots: [0, 0, 0, 1, 1, 1],
    controlPoints: [[0, 0, 0], [18, 0, 15], [0, 0, 30]],
    weights: [1, 1, 1],
  };
  const expectedGuideLen = measureCurveArcLength(guideCurve, 1e-11).totalLength;
  assert.ok(expectedGuideLen > 30 + 6, `curved spline length ${expectedGuideLen} must exceed 30 mm chord`);

  doc = setDrivenDimension(doc, 'spline_len', {
    kind: 'edge-length',
    target: { body: { node: 2, side: 'solid' }, edge: guideDisplayEdge.names[0] },
  });
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [40, 0], max: [50, 10] });
  doc = withNode(doc, { kind: 'extrude', sketch: 3, height: { expr: 'spline_len' } });

  const part = toPartDocument(doc);
  near(part.parameters?.spline_len ?? NaN, expectedGuideLen, 1e-9);

  for (const quality of [1, 16]) {
    const ev = evaluateDoc(doc, quality, quality);
    assert.equal(ev.ok, true);
    if (!ev.ok) continue;
    const pad = ev.bodies.find(b => b.ref?.node === 4);
    assert.ok(pad);
    near(meshZSpan(pad.mesh), expectedGuideLen, 1e-9);
    const readout = evaluateDrivenDimensionsFromBodies(doc, ev.bodies, resolveSketchDims);
    assert.deepEqual(readout.unresolved, {});
    near(readout.values.spline_len, expectedGuideLen, 1e-9);
  }

  // 2) Non-circular conic ellipse edge via loftSolid -> evaluateModelDrivenFromSnapshot + DisplayMesh readout
  const { brep: ellipseBrep } = loftSolid({
    id: 'ellipse_loft',
    name: 'ellipse',
    sections: [
      {
        profile: { kind: 'ellipse', center: [0, 0], radii: [20, 10], direction: 'ccw' },
        frame: { origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0] },
      },
      {
        profile: { kind: 'ellipse', center: [0, 0], radii: [20, 10], direction: 'ccw' },
        frame: { origin: [0, 0, 8], xAxis: [1, 0, 0], yAxis: [0, 1, 0] },
      },
    ],
  });
  const bottomEllipseEdges = ellipseBrep.edges.filter(e => e.curve.degree === 2 && Math.abs(e.curve.controlPoints[0][2]) < 1e-9);
  assert.ok(bottomEllipseEdges.length >= 1);
  const ellipseMesh = bodyMesh(ellipseBrep, 1);
  const rimDisplayEdge = ellipseMesh.edges.find(e => !e.straight && Math.abs(e.a[2]) < 1e-9);
  assert.ok(rimDisplayEdge);
  const ellipseEdgeName = rimDisplayEdge.names[0];
  const expectedEllipseLen = bottomEllipseEdges.reduce(
    (sum, e) => sum + (rimDisplayEdge.names.includes(e.name ?? e.id) ? measureCurveArcLength(e.curve, 1e-11).totalLength : 0),
    0,
  );
  const fullEllipsePerimeter = bottomEllipseEdges.reduce((sum, e) => sum + measureCurveArcLength(e.curve, 1e-11).totalLength, 0);
  near(fullEllipsePerimeter, 96.8844822054769, 1e-6);
  near(expectedEllipseLen, 96.8844822054769 / 4, 1e-6);
  assert.ok(expectedEllipseLen > Math.hypot(20, 10) + 1.5, 'quarter-ellipse arc must exceed endpoint chord');

  let ellDoc: StudioDoc = emptyDoc();
  ellDoc = withNode(ellDoc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [1, 1] });
  ellDoc = withNode(ellDoc, { kind: 'extrude', sketch: 0, height: 1 });
  ellDoc = setDrivenDimension(ellDoc, 'ell_len', {
    kind: 'edge-length',
    target: { body: { node: 1, side: 'solid' }, edge: ellipseEdgeName },
  });
  const ellPlan = planDrivenDimensions(ellDoc);
  const baseEllSnap = evaluateCadPart(toPartDocument({ ...ellDoc, drivenDimensions: undefined }));
  const baseEllOut = baseEllSnap.outputs[0];
  assert.ok(baseEllOut);
  const ellSnap: CadPartSnapshot = {
    ...baseEllSnap,
    outputs: [{
      ...baseEllOut,
      brep: ellipseBrep,
    }],
  };
  near(evaluateModelDrivenFromSnapshot(ellDoc, ellPlan.entries[0], ellSnap) ?? NaN, expectedEllipseLen, 1e-9);

  const ellReadout = evaluateDrivenDimensionsFromBodies(ellDoc, [{ ref: { node: 1, side: 'solid' }, mesh: ellipseMesh }]);
  assert.deepEqual(ellReadout.unresolved, {});
  near(ellReadout.values.ell_len, expectedEllipseLen, 1e-9);
});

test('#1247 explicit refusal on missing or unsupported curves and removal of silent endpoint chord fallback', () => {
  // Missing native curve -> typed VALUE refusal
  const missing = syntheticSnapshotForCurve('missing_edge', undefined);
  assert.throws(
    () => evaluateModelDrivenFromSnapshot(missing.doc, missing.entry, missing.snapshot),
    err => isRefusal(err) && err.code === 'VALUE',
  );

  // Degree > 5 unsupported curve -> typed LIMIT refusal
  const highDegreeCurve: Curve = {
    id: 'deg6_curve',
    kind: 'curve',
    degree: 6,
    knots: [0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1],
    controlPoints: [[0, 0, 0], [2, 3, 0], [4, 5, 0], [5, 5, 0], [6, 5, 0], [8, 3, 0], [10, 0, 0]],
    weights: [1, 1, 1, 1, 1, 1, 1],
  };
  const unsupportedDegree = syntheticSnapshotForCurve('deg6_edge', highDegreeCurve);
  assert.throws(
    () => evaluateModelDrivenFromSnapshot(unsupportedDegree.doc, unsupportedDegree.entry, unsupportedDegree.snapshot),
    err => isRefusal(err) && err.code === 'LIMIT',
  );

  // Over-64 poles unsupported curve -> typed LIMIT refusal
  const poles65 = Array.from({ length: 65 }, (_, i): [number, number, number] => [i, Math.sin(i * 0.1), 0]);
  const weights65 = Array.from({ length: 65 }, () => 1);
  const internalCount = 65 - 3 - 1;
  const knots65 = [
    0, 0, 0, 0,
    ...Array.from({ length: internalCount }, (_, i) => (i + 1) / (internalCount + 1)),
    1, 1, 1, 1,
  ];
  const overPoleCurve: Curve = { id: 'poles65_curve', kind: 'curve', degree: 3, knots: knots65, controlPoints: poles65, weights: weights65 };
  const unsupportedPoles = syntheticSnapshotForCurve('poles65_edge', overPoleCurve);
  assert.throws(
    () => evaluateModelDrivenFromSnapshot(unsupportedPoles.doc, unsupportedPoles.entry, unsupportedPoles.snapshot),
    err => isRefusal(err) && err.code === 'LIMIT',
  );

  // DisplayMesh with non-straight single-chord edge and no nativeLength/nativeCircle must refuse (null), NEVER chord 14.142136
  const chordOnlyMesh: DisplayMesh = {
    positions: Float64Array.from([0, 0, 0]),
    normals: new Float32Array([0, 0, 1]),
    faceOfVertex: new Float32Array([0]),
    indices: new Uint32Array(0),
    faces: [],
    edgeLines: new Float32Array([10, 0, 0, 0, 10, 0]),
    edgeOfSegment: new Float32Array([0, 0]),
    edges: [{
      index: 0,
      names: ['n1.side0|n1.top'],
      a: [10, 0, 0],
      b: [0, 10, 0],
      straight: false,
      axis: null,
      faces: [0, 1],
    }],
    bounds: { min: [0, 0, 0], max: [10, 10, 0] },
  };
  assert.equal(measureEdgeLengthFromMesh(chordOnlyMesh, 'n1.side0|n1.top'), null);
});

test('#1247 measureEdgeLengthFromMesh indexes edgeOfSegment by 2*s matching mesh.ts two-entries-per-segment layout', () => {
  // Layout matches packages/barocss-cad-model/src/engine/mesh.ts:
  // each line segment writes 6 floats in edgeLines and 2 copies of edgeIndex in edgeOfSegment.
  // Edge 0: 1 straight segment from (0,0,0)->(5,0,0)  [s=0, edgeOfSegment=[0,0]]
  // Edge 1: 2 polyline segments from (0,0,0)->(3,4,0)->(6,0,0) [s=1,2, edgeOfSegment=[1,1,1,1]]
  //         True polyline length = 5 + 5 = 10; endpoint chord = 6!
  // Edge 2: 1 non-straight single-chord segment (corrupted/missing native info) [s=3, edgeOfSegment=[2,2]]
  // Previous buggy code used edgeOfSegment[i] with i += 6 and read out-of-bounds indices!
  const mesh: DisplayMesh = {
    positions: Float64Array.from([0, 0, 0]),
    normals: new Float32Array([0, 0, 1]),
    faceOfVertex: new Float32Array([0]),
    indices: new Uint32Array(0),
    faces: [],
    edgeLines: new Float32Array([
      0, 0, 0, 5, 0, 0,   // s=0 -> edge 0
      0, 0, 0, 3, 4, 0,   // s=1 -> edge 1 seg 1 (len 5)
      3, 4, 0, 6, 0, 0,   // s=2 -> edge 1 seg 2 (len 5)
      0, 0, 0, 0, 10, 0,  // s=3 -> edge 2 single-chord (must refuse -> null)
    ]),
    edgeOfSegment: new Float32Array([
      0, 0,
      1, 1,
      1, 1,
      2, 2,
    ]),
    edges: [
      { index: 0, names: ['edge0'], a: [0, 0, 0], b: [5, 0, 0], straight: true, axis: null, faces: [0, 1] },
      { index: 1, names: ['edge1'], a: [0, 0, 0], b: [6, 0, 0], straight: false, axis: null, faces: [0, 1] },
      { index: 2, names: ['edge2'], a: [0, 0, 0], b: [0, 10, 0], straight: false, axis: null, faces: [0, 1] },
    ],
    bounds: { min: [0, 0, 0], max: [6, 10, 0] },
  };

  near(measureEdgeLengthFromMesh(mesh, 'edge0') ?? NaN, 5, 1e-12);
  near(measureEdgeLengthFromMesh(mesh, 'edge1') ?? NaN, 10, 1e-12);
  assert.equal(measureEdgeLengthFromMesh(mesh, 'edge2'), null);
});

test('#1247 agreement across display readout, formula consumer, and native .bcad encode/open/cache/rebuild', async () => {
  const doc = buildQuarterDiskDoc(10, 5);
  const expectedArc = (Math.PI * 10) / 2;
  const evaluated = evaluateDoc(doc, 1, 4);
  assert.equal(evaluated.ok, true);
  if (!evaluated.ok) return;

  // 1. Studio JSON document round-trip
  const jsonRead = readStudioDoc(JSON.stringify(doc));
  assert.ok('doc' in jsonRead, JSON.stringify(jsonRead));

  // 2. Native .bcad encode + reopen without cache
  const bytesPlain = encodeStudioFile(doc);
  const openedPlain = await readStudioFile(bytesPlain);
  assert.ok('doc' in openedPlain, JSON.stringify(openedPlain));

  // 3. Native .bcad encode + reopen with cached bodies (even at coarse display quality=4)
  const bytesCached = encodeStudioFile(doc, { cachedBodies: evaluated.bodies });
  const openedCached = await readStudioFileWithCache(bytesCached);
  assert.ok('doc' in openedCached, JSON.stringify(openedCached));
  assert.equal(openedCached.cachedBodies?.length, evaluated.bodies.length);

  const readoutFromCache = evaluateDrivenDimensionsFromBodies(
    openedCached.doc,
    openedCached.cachedBodies!,
    resolveSketchDims,
  );
  assert.deepEqual(readoutFromCache.unresolved, {});
  near(readoutFromCache.values.arc_len, expectedArc, 1e-12);

  for (const rebuiltDoc of [jsonRead.doc, openedPlain.doc, openedCached.doc]) {
    const partAfter = toPartDocument(rebuiltDoc);
    near(partAfter.parameters?.arc_len ?? NaN, expectedArc, 1e-12);
    const rebuilt = evaluateDoc(rebuiltDoc, 2, 16);
    assert.equal(rebuilt.ok, true);
    if (!rebuilt.ok) continue;
    const pad = rebuilt.bodies.find(b => b.ref?.node === 3);
    assert.ok(pad);
    near(meshZSpan(pad.mesh), expectedArc, 1e-9);
    near(pad.volume ?? NaN, 100 * expectedArc, 1e-6);
    const readout = evaluateDrivenDimensionsFromBodies(rebuiltDoc, rebuilt.bodies, resolveSketchDims);
    assert.deepEqual(readout.unresolved, {});
    near(readout.values.arc_len, expectedArc, 1e-12);
  }
});
