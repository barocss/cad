import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extrudeProfileWithHoles,
  brepToSubdCage,
  applySubdSculptBrush,
  paintSubdCreaseWeights,
  applySubdMirrorSymmetry,
  sculptSubdWithSymmetry,
  bridgeSubdLoops,
} from '../dist/index.js';

function makeBoxBrep(w = 20, d = 20, h = 20) {
  return extrudeProfileWithHoles({
    id: 'box_4697',
    outer: [
      { kind: 'line', start: [0, 0] },
      { kind: 'line', start: [w, 0] },
      { kind: 'line', start: [w, d] },
      { kind: 'line', start: [0, d] },
    ],
    height: h,
  });
}

function assertAllFinitePoints(positions) {
  assert.ok(Array.isArray(positions) && positions.length > 0, 'positions should be a non-empty array');
  for (let i = 0; i < positions.length; i++) {
    const p = positions[i];
    assert.ok(
      Array.isArray(p) && p.length === 3 && p.every((c) => typeof c === 'number' && Number.isFinite(c)),
      `positions[${i}] must be a finite [x, y, z] tuple, got ${JSON.stringify(p)}`,
    );
  }
}

test('paintSubdCreaseWeights normalizes brepToSubdCage flat positions and tuple creases (#4697)', () => {
  const box = makeBoxBrep(20, 20, 20);
  const { cage } = brepToSubdCage(box);
  assert.equal(typeof cage.positions[0], 'number', 'brepToSubdCage produces flat numeric positions');
  assert.ok(
    Array.isArray(cage.creases) && cage.creases.length > 0 && Array.isArray(cage.creases[0]),
    'brepToSubdCage produces tuple creases',
  );

  const res = paintSubdCreaseWeights(cage, {
    center: [10, 10, 10],
    radiusMM: 25,
    targetSharpness: 0.75,
    strength: 1.0,
    falloff: 'smooth',
  });

  assertAllFinitePoints(res.cage.positions);
  assert.equal(res.cage.positions.length, cage.positions.length / 3);
  assert.ok(res.affectedEdgeCount >= 1);
  assert.ok(res.cage.creases.length >= 1);
  for (const c of res.cage.creases) {
    assert.ok(Array.isArray(c.edge) && c.edge.length === 2);
    assert.ok(Number.isFinite(c.sharpness) && c.sharpness >= 0 && c.sharpness <= 1);
  }
});

test('applySubdMirrorSymmetry normalizes brepToSubdCage flat positions without NaN corruption (#4697)', () => {
  const box = makeBoxBrep(20, 20, 20);
  const { cage } = brepToSubdCage(box);
  const plane = { origin: [0, 0, 0], normal: [1, 0, 0], weldToleranceMM: 1e-3 };

  const mirrored = applySubdMirrorSymmetry(cage, plane);
  assertAllFinitePoints(mirrored.cage.positions);
  assert.equal(mirrored.cage.faces.length, cage.faces.length * 2);
  assert.ok(mirrored.cage.creases.length >= cage.creases.length);

  // Also test flat positions with empty creases (the exact silent-NaN repro in #4697)
  const flatNoCreases = { positions: cage.positions, faces: cage.faces, creases: [] };
  const mirroredNoCreases = applySubdMirrorSymmetry(flatNoCreases, plane);
  assertAllFinitePoints(mirroredNoCreases.cage.positions);
});

test('sculptSubdWithSymmetry and bridgeSubdLoops normalize flat-position cages (#4697)', () => {
  const flatHalf = {
    id: 'flat_half',
    positions: new Float64Array([
      0, 0, 0,
      10, 0, 0,
      10, 10, 0,
      0, 10, 0,
    ]),
    faces: [[0, 1, 2, 3]],
    creases: [[0, 3], [1, 2, 0.5]],
  };
  const plane = { origin: [0, 0, 0], normal: [1, 0, 0], weldToleranceMM: 1e-3 };
  const mirrored = applySubdMirrorSymmetry(flatHalf, plane);
  assert.equal(mirrored.weldedCount, 2);
  assert.equal(mirrored.cage.positions.length, 6);

  // Sculpt directly from flat cage too
  const sculptedFlat = sculptSubdWithSymmetry(
    flatHalf,
    plane,
    [{ vertex: 1, delta: [2, 1, 3] }],
  );
  assertAllFinitePoints(sculptedFlat.positions);
  assert.deepEqual(sculptedFlat.positions[1], [12, 1, 3]);

  // bridgeSubdLoops with flat positions
  const flatRings = {
    positions: [
      -5, -5, 0, 5, -5, 0, 5, 5, 0, -5, 5, 0,
      -5, -5, 20, 5, -5, 20, 5, 5, 20, -5, 5, 20,
    ],
    faces: [[0, 1, 2, 3]],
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

test('applySubdSculptBrush output (weightedCreases + flat positions) flows into paintSubdCreaseWeights (#4697)', () => {
  const box = makeBoxBrep(20, 20, 20);
  const { cage } = brepToSubdCage(box);
  const brushed = applySubdSculptBrush(cage, {
    mode: 'crease',
    center: [10, 10, 10],
    radiusMM: 25,
    strength: 0.8,
    creaseSharpness: 1.5,
  });
  const painted = paintSubdCreaseWeights(brushed.cage, {
    center: [10, 10, 10],
    radiusMM: 25,
    targetSharpness: 0.6,
    strength: 0.5,
  });
  assertAllFinitePoints(painted.cage.positions);
  assert.ok(painted.affectedEdgeCount >= 1);
});

test('SubD sculpting APIs throw [INVALID_INPUT] on malformed cages instead of TypeError or NaN (#4697)', () => {
  // Flat positions length not divisible by 3
  assert.throws(
    () => applySubdMirrorSymmetry({ positions: [0, 0, 0, 1, 2], faces: [[0]] }, { origin: [0, 0, 0], normal: [1, 0, 0] }),
    /\[INVALID_INPUT\]/,
  );

  // NaN coordinate in flat positions
  assert.throws(
    () => paintSubdCreaseWeights(
      { positions: [0, 0, 0, 10, NaN, 0, 10, 10, 0], faces: [[0, 1, 2]] },
      { center: [0, 0, 0], radiusMM: 10, targetSharpness: 0.5 },
    ),
    /\[INVALID_INPUT\]/,
  );

  // Out-of-range face vertex index
  assert.throws(
    () => paintSubdCreaseWeights(
      { positions: [[0, 0, 0], [10, 0, 0], [10, 10, 0]], faces: [[0, 1, 9]] },
      { center: [0, 0, 0], radiusMM: 10, targetSharpness: 0.5 },
    ),
    /\[INVALID_INPUT\]/,
  );

  // Malformed crease entry
  assert.throws(
    () => paintSubdCreaseWeights(
      { positions: [[0, 0, 0], [10, 0, 0], [10, 10, 0]], faces: [[0, 1, 2]], creases: [{ bad: true }] },
      { center: [0, 0, 0], radiusMM: 10, targetSharpness: 0.5 },
    ),
    /\[INVALID_INPUT\]/,
  );

  // Out-of-range crease vertex index
  assert.throws(
    () => applySubdMirrorSymmetry(
      { positions: [[0, 0, 0], [10, 0, 0], [10, 10, 0]], faces: [[0, 1, 2]], creases: [[0, 99]] },
      { origin: [0, 0, 0], normal: [1, 0, 0] },
    ),
    /\[INVALID_INPUT\]/,
  );
});
