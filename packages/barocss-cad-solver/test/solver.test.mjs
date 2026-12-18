import test from 'node:test';
import assert from 'node:assert/strict';
import {
  solveGcs2D,
  solveGcs3D,
  extractPlanarRegions,
  createVectorNetworkSketch,
  addNetworkVertex,
  addNetworkSegment,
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
