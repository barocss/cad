import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applySubdMirrorSymmetry,
  brepToSubdCage,
  bridgeSubdLoops,
  checkBrep,
  convertSubdToMinimalNurbsBrep,
  emptyCadPart,
  evaluateCadPart,
  outputOf,
  paintSubdCreaseWeights,
  sculptSubdWithSymmetry,
} from '../dist/index.js';

function makeBoxBrep() {
  const snap = evaluateCadPart({
    ...emptyCadPart(),
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] },
      { id: 'b', kind: 'extrude', sketch: 'sk', height: 20 },
    ],
  });
  return outputOf(snap, 'b').brep;
}

function assertAllFinitePoints(positions) {
  assert.ok(Array.isArray(positions) && positions.length > 0);
  for (let i = 0; i < positions.length; i++) {
    const p = positions[i];
    assert.ok(Array.isArray(p) && p.length === 3, `positions[${i}] must be a 3D Point tuple`);
    assert.ok(
      Number.isFinite(p[0]) && Number.isFinite(p[1]) && Number.isFinite(p[2]),
      `positions[${i}] contains non-finite coordinate: ${JSON.stringify(p)}`,
    );
  }
}

test('paintSubdCreaseWeights accepts brepToSubdCage flat-position and tuple-crease output directly', () => {
  const box = makeBoxBrep();
  const { cage } = brepToSubdCage(box, { spansPerFace: 2, creaseAngleDeg: 30 });
  assert.ok(typeof cage.positions[0] === 'number', 'brepToSubdCage outputs flat number[] positions');
  assert.ok(Array.isArray(cage.creases?.[0]), 'brepToSubdCage outputs [v0, v1] tuple creases');

  const res = paintSubdCreaseWeights(cage, {
    center: [10, 10, 20],
    radiusMM: 15,
    targetSharpness: 0.65,
    strength: 0.8,
    mode: 'set',
    falloff: 'smooth',
  });

  assert.equal(res.cage.positions.length, cage.positions.length / 3);
  assertAllFinitePoints(res.cage.positions);
  assert.ok(res.affectedEdgeCount > 0, 'Expected edges within brush radius to be affected');
  assert.ok(res.affectedVertexCount > 0, 'Expected vertices within brush radius to be affected');
  assert.ok(res.cage.creases.length > 0);
  for (const c of res.cage.creases) {
    assert.ok(Array.isArray(c.edge) && c.edge.length === 2);
    assert.ok(Number.isFinite(c.sharpness) && c.sharpness >= 0 && c.sharpness <= 1);
  }

  // Output cage round-trips directly into convertSubdToMinimalNurbsBrep
  const nurbs = convertSubdToMinimalNurbsBrep(res.cage);
  assert.equal(checkBrep(nurbs.brep, { strict: true }).valid, true);
});

test('applySubdMirrorSymmetry accepts brepToSubdCage output without NaN corruption (with and without creases)', () => {
  const box = makeBoxBrep();
  const { cage } = brepToSubdCage(box, { spansPerFace: 2, creaseAngleDeg: 30 });
  const plane = { origin: [0, 0, 0], normal: [1, 0, 0], weldToleranceMM: 1e-3 };

  // 1. Direct brepToSubdCage output with tuple creases intact
  const mirroredWithCreases = applySubdMirrorSymmetry(cage, plane);
  assertAllFinitePoints(mirroredWithCreases.cage.positions);
  assert.ok(mirroredWithCreases.weldedCount > 0, 'Vertices on x=0 plane must weld');
  assert.ok(mirroredWithCreases.mirrorVertexPairs.length > 0, 'Off-plane vertices must mirror');
  const coplanarFaces = cage.faces.filter((f) => f.every((vid) => Math.abs(cage.positions[vid * 3]) <= plane.weldToleranceMM));
  assert.ok(coplanarFaces.length > 0, 'Expected x=0 coplanar faces on [0, 20]^3 box cage');
  assert.equal(mirroredWithCreases.cage.faces.length, (cage.faces.length - coplanarFaces.length) * 2);
  assert.ok(mirroredWithCreases.cage.creases.length >= cage.creases.length - coplanarFaces.length * 4);
  for (const f of mirroredWithCreases.cage.faces) {
    assert.ok(!f.every((vid) => Math.abs(mirroredWithCreases.cage.positions[vid][0]) <= plane.weldToleranceMM), 'Coplanar symmetry-plane face must be omitted');
  }
  // Mirrored closed half-solid must convert cleanly to a strict valid NURBS B-Rep
  const mirroredNurbs = convertSubdToMinimalNurbsBrep(mirroredWithCreases.cage);
  assert.equal(checkBrep(mirroredNurbs.brep, { strict: true }).valid, true);

  // 2. Flat positions with creases cleared (previously caused silent [NaN, NaN, NaN] corruption)
  const mirroredNoCreases = applySubdMirrorSymmetry({ ...cage, creases: [] }, plane);
  assertAllFinitePoints(mirroredNoCreases.cage.positions);
  assert.equal(mirroredNoCreases.weldedCount, mirroredWithCreases.weldedCount);
  assert.equal(mirroredNoCreases.cage.positions.length, mirroredWithCreases.cage.positions.length);
  assert.equal(mirroredNoCreases.cage.faces.length, mirroredWithCreases.cage.faces.length);
});

test('sculptSubdWithSymmetry and bridgeSubdLoops accept flat Float64Array / number[] cages', () => {
  const flatHalf = {
    id: 'flat_half',
    positions: new Float64Array([
      0, 0, 0,
      10, 0, 0,
      10, 10, 0,
      0, 10, 0,
    ]),
    faces: [[0, 1, 2, 3]],
    creases: [[0, 1], [1, 2, 0.5]],
  };
  const plane = { origin: [0, 0, 0], normal: [1, 0, 0], weldToleranceMM: 1e-3 };
  const mirrored = applySubdMirrorSymmetry(flatHalf, plane);
  assertAllFinitePoints(mirrored.cage.positions);
  assert.equal(mirrored.weldedCount, 2);

  // Pass flat positions directly into sculptSubdWithSymmetry
  const flatMirrored = {
    positions: mirrored.cage.positions.flat(),
    faces: mirrored.cage.faces,
    creases: [[0, 1]],
  };
  const sculpted = sculptSubdWithSymmetry(
    flatMirrored,
    plane,
    [{ vertex: 1, delta: [2, 1, 5] }],
    mirrored.mirrorVertexPairs,
  );
  assertAllFinitePoints(sculpted.positions);
  assert.deepEqual(sculpted.positions[1], [12, 1, 5]);
  const mate = mirrored.mirrorVertexPairs.find(([a]) => a === 1)[1];
  assert.deepEqual(sculpted.positions[mate], [-12, 1, 5]);

  // Pass flat positions into bridgeSubdLoops
  const flatRings = {
    positions: [
      -5, -5, 0, 5, -5, 0, 5, 5, 0, -5, 5, 0,
      -5, -5, 20, 5, -5, 20, 5, 5, 20, -5, 5, 20,
    ],
    faces: [],
  };
  const bridged = bridgeSubdLoops(flatRings, {
    loopA: [0, 1, 2, 3],
    loopB: [4, 5, 6, 7],
    segments: 2,
  });
  assertAllFinitePoints(bridged.cage.positions);
  assert.equal(bridged.addedVertexIds.length, 4);
  assert.equal(bridged.addedFaceIndices.length, 8);
});

test('SubD sculpting APIs reject malformed or non-finite cages with [INVALID_INPUT]', () => {
  const plane = { origin: [0, 0, 0], normal: [1, 0, 0] };
  const brush = { center: [0, 0, 0], radiusMM: 5, targetSharpness: 0.5 };

  // Flat positions not a multiple of 3
  assert.throws(
    () => applySubdMirrorSymmetry({ positions: [0, 0, 0, 1, 2], faces: [] }, plane),
    /\[INVALID_INPUT\]/,
  );

  // Non-finite flat coordinate
  assert.throws(
    () => paintSubdCreaseWeights({ positions: [0, NaN, 0, 1, 0, 0, 1, 1, 0], faces: [[0, 1, 2]] }, brush),
    /\[INVALID_INPUT\]/,
  );

  // Non-finite Point[] coordinate
  assert.throws(
    () => applySubdMirrorSymmetry({ positions: [[0, 0, 0], [Infinity, 0, 0], [0, 1, 0]], faces: [[0, 1, 2]] }, plane),
    /\[INVALID_INPUT\]/,
  );

  // Out-of-range face vertex index
  assert.throws(
    () => paintSubdCreaseWeights({ positions: [[0, 0, 0], [1, 0, 0], [0, 1, 0]], faces: [[0, 1, 9]] }, brush),
    /\[INVALID_INPUT\]/,
  );

  // Malformed crease entry
  assert.throws(
    () => paintSubdCreaseWeights({
      positions: [[0, 0, 0], [1, 0, 0], [0, 1, 0]],
      faces: [[0, 1, 2]],
      creases: [{ invalid: true }],
    }, brush),
    /\[INVALID_INPUT\]/,
  );

  // Negative / NaN crease sharpness
  assert.throws(
    () => paintSubdCreaseWeights({
      positions: [[0, 0, 0], [1, 0, 0], [0, 1, 0]],
      faces: [[0, 1, 2]],
      creases: [{ edge: [0, 1], sharpness: -0.2 }],
    }, brush),
    /\[INVALID_INPUT\]/,
  );

  // Non-finite brush center or symmetry plane origin
  assert.throws(
    () => paintSubdCreaseWeights(
      { positions: [[0, 0, 0], [1, 0, 0], [0, 1, 0]], faces: [[0, 1, 2]] },
      { center: [NaN, 0, 0], radiusMM: 5, targetSharpness: 0.5 },
    ),
    /\[INVALID_INPUT\]/,
  );
  assert.throws(
    () => applySubdMirrorSymmetry(
      { positions: [[0, 0, 0], [1, 0, 0], [0, 1, 0]], faces: [[0, 1, 2]] },
      { origin: [0, Infinity, 0], normal: [1, 0, 0] },
    ),
    /\[INVALID_INPUT\]/,
  );
});
