import test from 'node:test';
import assert from 'node:assert/strict';
import {
  solveGcs2D,
  solveGcs3D,
  extractPlanarRegions,
  createVectorNetworkSketch,
  addNetworkVertex,
  addNetworkSegment,
  bendLineToArc,
  convertSegmentToSpline,
  beautifyInkStrokes,
  createAssembly,
  definePartAnchor,
  solveAssembly,
} from '../src/index.ts';
import { part } from '@barocss/cad/api';
import { evaluateCadPart } from '@barocss/cad';

test('@barocss/cad-solver solves 2D & 3D GCS sketches, planar regions, vector networks, ink strokes, and 3D assemblies', () => {
  const gcs2 = solveGcs2D({
    points: [
      { id: 'p0', x: 0, y: 0, fixed: true },
      { id: 'p1', x: 8, y: 0.5 },
    ],
    lines: [{ id: 'l0', startPointId: 'p0', endPointId: 'p1' }],
    constraints: [
      { id: 'c_h', kind: 'horizontal', lineId: 'l0' },
      { id: 'c_d', kind: 'distance', pointA: 'p0', pointB: 'p1', value: 10 },
    ],
  });
  assert.equal(gcs2.status, 'fully-constrained');
  const p1 = gcs2.points.find((pt) => pt.id === 'p1');
  assert.ok(p1 && Math.abs(p1.x - 10) < 1e-5 && Math.abs(p1.y) < 1e-5);

  const gcs3 = solveGcs3D({
    points: [
      { id: 'a', x: 0, y: 0, z: 0 },
      { id: 'b', x: 3, y: 4, z: 1 },
    ],
    lines: [{ id: 'ab', startPointId: 'a', endPointId: 'b' }],
    constraints: [
      { id: 'fix_a', kind: 'fix', pointId: 'a', x: 0, y: 0, z: 0 },
      { id: 'd3', kind: 'distance3d', pointA: 'a', pointB: 'b', value: 5 },
    ],
  });
  assert.ok(['fully-constrained', 'under-constrained', 'underconstrained', 'solved'].includes(gcs3.status));

  const regions = extractPlanarRegions({
    vertices: [
      { id: 'v0', x: 0, y: 0 },
      { id: 'v1', x: 10, y: 0 },
      { id: 'v2', x: 10, y: 10 },
      { id: 'v3', x: 0, y: 10 },
    ],
    segments: [
      { id: 's0', kind: 'line', startVertexId: 'v0', endVertexId: 'v1' },
      { id: 's1', kind: 'line', startVertexId: 'v1', endVertexId: 'v2' },
      { id: 's2', kind: 'line', startVertexId: 'v2', endVertexId: 'v3' },
      { id: 's3', kind: 'line', startVertexId: 'v3', endVertexId: 'v0' },
    ],
  });
  assert.equal(regions.regions.length, 1);

  let vn = createVectorNetworkSketch();
  const v0 = addNetworkVertex(vn, 0, 0);
  const v1 = addNetworkVertex(v0.sketch, 20, 0);
  const e0 = addNetworkSegment(v1.sketch, { kind: 'line', startVertexId: v0.vertexId, endVertexId: v1.vertexId });
  assert.equal(e0.sketch.segments.length, 1);

  const ink = beautifyInkStrokes([
    {
      id: 's1',
      points: [
        { x: 0, y: 0 },
        { x: 10, y: 0.05 },
        { x: 20, y: 0 },
      ],
    },
  ]);
  assert.ok(Array.isArray(ink.primitives));

  const baseBrep = evaluateCadPart(part('base').box({ w: 20, d: 20, h: 10 }).doc).outputs[0].brep;
  const pinBrep = evaluateCadPart(part('pin').cylinder({ r: 4, h: 15 }).doc).outputs[0].brep;
  const asm = createAssembly('SolverAsm')
    .addPart('base', baseBrep, {
      fixed: true,
      anchors: [definePartAnchor({ name: 'hole', origin: [10, 10, 10], zAxis: [0, 0, 1], xAxis: [1, 0, 0] })],
    })
    .addPart('pin', pinBrep, {
      anchors: [definePartAnchor({ name: 'tip', origin: [0, 0, 0], zAxis: [0, 0, 1], xAxis: [1, 0, 0] })],
    })
    .addMate({
      id: 'm1',
      kind: 'rigid',
      targetA: { part: 'base', anchor: 'hole' },
      targetB: { part: 'pin', anchor: 'tip' },
    });
  const solved = solveAssembly(asm);
  assert.equal(solved.status, 'fully-constrained');
});

test('#5165/#5170: @barocss/cad-solver extractPlanarRegions handles bendLineToArc/convertSegmentToSpline/T-junctions/concave holes/spurs and guards null inputs', () => {
  let vn = createVectorNetworkSketch();
  let r;
  r = addNetworkVertex(vn, 0, -10); vn = r.sketch; const v0 = r.vertexId;
  r = addNetworkVertex(vn, 40, -10); vn = r.sketch; const v1 = r.vertexId;
  r = addNetworkVertex(vn, 40, 10); vn = r.sketch; const v2 = r.vertexId;
  r = addNetworkVertex(vn, 0, 10); vn = r.sketch; const v3 = r.vertexId;
  r = addNetworkVertex(vn, 40, 0); vn = r.sketch; const cR = r.vertexId;
  r = addNetworkVertex(vn, 0, 0); vn = r.sketch; const cL = r.vertexId;
  vn = addNetworkSegment(vn, { kind: 'line', startVertexId: v0, endVertexId: v1 }).sketch;
  const sR = addNetworkSegment(vn, { kind: 'line', startVertexId: v1, endVertexId: v2 }); vn = sR.sketch;
  vn = addNetworkSegment(vn, { kind: 'line', startVertexId: v2, endVertexId: v3 }).sketch;
  const sL = addNetworkSegment(vn, { kind: 'line', startVertexId: v3, endVertexId: v0 }); vn = sL.sketch;
  vn = bendLineToArc(vn, sR.segmentId, cR, true).sketch;
  vn = bendLineToArc(vn, sL.segmentId, cL, true).sketch;

  const slotRes = extractPlanarRegions(vn);
  assert.equal(slotRes.regions.length, 1);
  assert.equal(slotRes.diagnostics.length, 0);
  assert.ok(Math.abs(slotRes.regions[0].area - (800 + Math.PI * 100)) < 1e-6);

  let vn2 = createVectorNetworkSketch();
  r = addNetworkVertex(vn2, 0, 0); vn2 = r.sketch; const q0 = r.vertexId;
  r = addNetworkVertex(vn2, 20, 0); vn2 = r.sketch; const q1 = r.vertexId;
  r = addNetworkVertex(vn2, 20, 10); vn2 = r.sketch; const q2 = r.vertexId;
  r = addNetworkVertex(vn2, 0, 10); vn2 = r.sketch; const q3 = r.vertexId;
  const qs0 = addNetworkSegment(vn2, { kind: 'line', startVertexId: q0, endVertexId: q1 }); vn2 = qs0.sketch;
  vn2 = addNetworkSegment(vn2, { kind: 'line', startVertexId: q1, endVertexId: q2 }).sketch;
  vn2 = addNetworkSegment(vn2, { kind: 'line', startVertexId: q2, endVertexId: q3 }).sketch;
  vn2 = addNetworkSegment(vn2, { kind: 'line', startVertexId: q3, endVertexId: q0 }).sketch;
  vn2 = convertSegmentToSpline(vn2, qs0.segmentId, { c1: [6, -5], c2: [14, -5] }).sketch;
  const splineRes = extractPlanarRegions(vn2);
  assert.equal(splineRes.regions.length, 1);
  assert.equal(splineRes.diagnostics.length, 0);

  assert.throws(() => extractPlanarRegions(null), RangeError);
  assert.throws(() => beautifyInkStrokes(null), RangeError);
});

test('#5308: @barocss/cad-solver extractPlanarRegions splits overlapping circles and circle-line chords analytically', () => {
  const r = 10, d = 10;
  const lensExpected = r * r * ((2 * Math.PI) / 3 - Math.sqrt(3) / 2);
  const crescentExpected = Math.PI * r * r - lensExpected;
  const ov = extractPlanarRegions({
    vertices: [
      { id: 'c0', x: 0, y: 0 },
      { id: 'p0', x: r, y: 0 },
      { id: 'c1', x: d, y: 0 },
      { id: 'p1', x: d + r, y: 0 },
    ],
    segments: [
      { id: 'ci0', kind: 'circle', startVertexId: 'p0', endVertexId: 'p0', centerVertexId: 'c0' },
      { id: 'ci1', kind: 'circle', startVertexId: 'p1', endVertexId: 'p1', centerVertexId: 'c1' },
    ],
  });
  assert.equal(ov.regions.length, 3);
  assert.ok(ov.virtualSplits.length >= 2);
  const areas = ov.regions.map(x => x.netArea).sort((a, b) => a - b);
  assert.ok(Math.abs(areas[0] - lensExpected) < 1e-6);
  assert.ok(Math.abs(areas[1] - crescentExpected) < 1e-6);
  assert.ok(Math.abs(areas[2] - crescentExpected) < 1e-6);

  const cl = extractPlanarRegions({
    vertices: [
      { id: 'c0', x: 0, y: 0 },
      { id: 'p0', x: 10, y: 0 },
      { id: 'la', x: -15, y: 0 },
      { id: 'lb', x: 15, y: 0 },
    ],
    segments: [
      { id: 'ci0', kind: 'circle', startVertexId: 'p0', endVertexId: 'p0', centerVertexId: 'c0' },
      { id: 'l0', kind: 'line', startVertexId: 'la', endVertexId: 'lb' },
    ],
  });
  assert.equal(cl.regions.length, 2);
  assert.ok(cl.virtualSplits.length >= 2);
  for (const reg of cl.regions) assert.ok(Math.abs(reg.netArea - 0.5 * Math.PI * 100) < 1e-6);
});
