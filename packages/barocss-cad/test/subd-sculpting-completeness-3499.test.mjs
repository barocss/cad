import test from 'node:test';
import assert from 'node:assert/strict';
import {
  bridgeSubdLoops,
  applySubdMirrorSymmetry,
  sculptSubdWithSymmetry,
  paintSubdCreaseWeights,
  brepFacesToSubdCage,
  buildBrep,
} from '../dist/index.js';

function makeTwoOpenRingsCage() {
  // Two 4-vertex open square rings at z=0 and z=20 (each attached to a base skirt)
  const positions = [
    // Ring A at z=0 (indices 0..3)
    [-5, -5, 0], [5, -5, 0], [5, 5, 0], [-5, 5, 0],
    // Ring B at z=20 (indices 4..7)
    [-5, -5, 20], [5, -5, 20], [5, 5, 20], [-5, 5, 20],
    // Base ring at z=-5 (indices 8..11) to provide tangent context for loopA
    [-5, -5, -5], [5, -5, -5], [5, 5, -5], [-5, 5, -5],
  ];
  const faces = [
    [8, 9, 1, 0],
    [9, 10, 2, 1],
    [10, 11, 3, 2],
    [11, 8, 0, 3],
  ];
  return { id: 'open_rings', positions, faces };
}

function makeHalfPanelCage() {
  // Right half of a symmetric housing on x >= 0, with centerline vertices on x = 0
  return {
    id: 'half_housing',
    positions: [
      [0, 0, 0],   // 0 centerline
      [10, 0, 0],  // 1 right
      [10, 10, 0], // 2 right
      [0, 10, 0],  // 3 centerline
    ],
    faces: [[0, 1, 2, 3]],
  };
}

function makeSimplePlanarBrep() {
  const p0 = [0, 0, 0];
  const p1 = [20, 0, 0];
  const p2 = [20, 20, 0];
  const p3 = [0, 20, 0];
  const line = (id, a, b) => ({ kind: 'curve', id, degree: 1, knots: [0, 0, 1, 1], controlPoints: [a, b], weights: [1, 1] });
  const surf = {
    kind: 'surface',
    id: 's0',
    degreeU: 1,
    degreeV: 1,
    knotsU: [0, 0, 1, 1],
    knotsV: [0, 0, 1, 1],
    controlPoints: [[p0, p3], [p1, p2]],
    weights: [[1, 1], [1, 1]],
  };
  return buildBrep({
    source: { family: 'test-subd', id: 'plate_20x20' },
    vertices: [
      { id: 'v0', point: p0 }, { id: 'v1', point: p1 }, { id: 'v2', point: p2 }, { id: 'v3', point: p3 },
    ],
    edges: [
      { id: 'e0', vertices: ['v0', 'v1'], curve: line('c0', p0, p1) },
      { id: 'e1', vertices: ['v1', 'v2'], curve: line('c1', p1, p2) },
      { id: 'e2', vertices: ['v2', 'v3'], curve: line('c2', p2, p3) },
      { id: 'e3', vertices: ['v3', 'v0'], curve: line('c3', p3, p0) },
    ],
    bodies: [{
      id: 'b0',
      kind: 'sheet',
      shells: [{
        id: 'sh0',
        closed: false,
        faces: [{
          id: 'f0',
          surface: surf,
          sense: 'forward',
          loops: [{
            kind: 'outer',
            uses: [
              { edge: 'e0', sense: 'forward' },
              { edge: 'e1', sense: 'forward' },
              { edge: 'e2', sense: 'forward' },
              { edge: 'e3', sense: 'forward' },
            ],
          }],
        }],
      }],
    }],
  });
}

test('bridgeSubdLoops connects two open loops with segments, auto-alignment, and Hermite tension (#3499)', () => {
  const cage = makeTwoOpenRingsCage();
  // Intentionally pass loopB rotated by 2 indices to verify autoAlign
  const res = bridgeSubdLoops(cage, {
    loopA: [0, 1, 2, 3],
    loopB: [6, 7, 4, 5],
    segments: 3,
    tension: 0.6,
  });

  assert.equal(res.segments, 3);
  assert.deepEqual(res.alignedLoopB, [4, 5, 6, 7]);
  assert.equal(res.addedVertexIds.length, 2 * 4); // 2 interior rings * 4 verts
  assert.equal(res.addedFaceIndices.length, 3 * 4); // 3 segments * 4 quads
  assert.equal(res.cage.faces.length, 4 + 12);
  // Intermediate ring vertices lie strictly between z=0 and z=20
  for (const vid of res.addedVertexIds) {
    const z = res.cage.positions[vid][2];
    assert.ok(z > 0 && z < 20, `Expected z in (0,20), got ${z}`);
  }
});

test('applySubdMirrorSymmetry welds centerline and sculptSubdWithSymmetry mirrors live edits (#3499)', () => {
  const half = makeHalfPanelCage();
  const plane = { origin: [0, 0, 0], normal: [1, 0, 0], weldToleranceMM: 1e-3 };
  const mirrored = applySubdMirrorSymmetry(half, plane);

  assert.equal(mirrored.weldedCount, 2);
  assert.deepEqual(mirrored.centerlineVertexIds, [0, 3]);
  assert.equal(mirrored.mirrorVertexPairs.length, 2);
  assert.equal(mirrored.cage.positions.length, 6);
  assert.equal(mirrored.cage.faces.length, 2);

  // Move right-side vertex 1 by (+2, +1, +5) and centerline vertex 0 by (+3, 0, +4)
  const sculpted = sculptSubdWithSymmetry(
    mirrored.cage,
    plane,
    [
      { vertex: 1, delta: [2, 1, 5] },
      { vertex: 0, delta: [3, 0, 4] }, // X component must be clamped onto x=0 plane!
    ],
    mirrored.mirrorVertexPairs,
  );

  // Right vertex 1 -> (12, 1, 5), mirrored partner 4 -> (-12, 1, 5)
  assert.deepEqual(sculpted.positions[1], [12, 1, 5]);
  const mateOf1 = mirrored.mirrorVertexPairs.find(([a]) => a === 1)[1];
  assert.deepEqual(sculpted.positions[mateOf1], [-12, 1, 5]);
  // Centerline vertex 0 stays on x=0 plane: (0, 0, 4)
  assert.deepEqual(sculpted.positions[0], [0, 0, 4]);
});

test('paintSubdCreaseWeights updates continuous 0..1 edge/vertex creases with shading colors (#3499)', () => {
  const half = makeHalfPanelCage();
  const res = paintSubdCreaseWeights(half, {
    center: [5, 0, 0],
    radiusMM: 4,
    targetSharpness: 0.9,
    strength: 1.0,
    falloff: 'constant',
  });

  assert.ok(res.affectedEdgeCount >= 1);
  assert.ok(res.cage.creases.length >= 1);
  assert.ok(res.cage.creases.some((c) => Math.abs(c.sharpness - 0.9) < 1e-9));
  assert.ok(res.edgeShading.some((e) => e.colorHex === '#ef4444'));
});

test('brepFacesToSubdCage converts B-Rep face to quad SubD cage with locked G1 boundary (#3499)', () => {
  const brep = makeSimplePlanarBrep();
  const res = brepFacesToSubdCage({
    brep,
    subdivisionsU: 2,
    subdivisionsV: 2,
    lockBoundaryEdges: true,
    boundaryCreaseSharpness: 1.0,
  });

  assert.equal(res.quadCount, 4);
  assert.equal(res.cage.positions.length, 9); // 3x3 grid
  assert.equal(res.lockedBoundaryVertexIds.length, 8); // 8 perimeter verts locked, 1 interior free
  assert.equal(res.boundaryEdgeCount, 8);
  assert.equal(res.cage.creases.length, 8);

  // Sculpting locked boundary vertex must have no effect, while interior vertex moves freely
  const interiorId = [0, 1, 2, 3, 4, 5, 6, 7, 8].find((id) => !res.lockedBoundaryVertexIds.includes(id));
  const boundaryId = res.lockedBoundaryVertexIds[0];
  const beforeBound = [...res.cage.positions[boundaryId]];
  const sculpted = sculptSubdWithSymmetry(
    res.cage,
    { origin: [1000, 0, 0], normal: [1, 0, 0] },
    [
      { vertex: boundaryId, delta: [0, 0, 10] },
      { vertex: interiorId, delta: [0, 0, 5] },
    ],
  );
  assert.deepEqual(sculpted.positions[boundaryId], beforeBound);
  assert.equal(sculpted.positions[interiorId][2], 5);

  // Invalid input check
  assert.throws(() => bridgeSubdLoops(res.cage, { loopA: [0, 1], loopB: [2, 3] }), /\[INVALID_INPUT\]/);
});
