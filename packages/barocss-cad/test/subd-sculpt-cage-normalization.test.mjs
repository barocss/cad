import test from 'node:test';
import assert from 'node:assert/strict';
import {
  brepToSubdCage,
  paintSubdCreaseWeights,
  applySubdMirrorSymmetry,
  sculptSubdWithSymmetry,
  bridgeSubdLoops,
} from '../dist/index.js';
import { createBoxBrep } from '../dist/api/index.js';

test('subd sculpting APIs accept flat-position brepToSubdCage output without crashing or NaN (#4697)', () => {
  const box = createBoxBrep(20, 20, 20);
  const fromBridge = brepToSubdCage(box).cage;
  assert.equal(typeof fromBridge.positions[0], 'number');
  assert.ok(Array.isArray(fromBridge.creases[0]));

  // 1) paintSubdCreaseWeights normalizes flat positions & tuple creases
  const painted = paintSubdCreaseWeights(fromBridge, {
    center: [0, 0, 0],
    radiusMM: 25,
    targetSharpness: 0.8,
  });
  assert.ok(painted.affectedEdgeCount > 0);
  assert.ok(painted.cage.positions.every((p) => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite)));
  assert.ok(painted.cage.creases.every((c) => Array.isArray(c.edge) && Number.isFinite(c.sharpness)));

  // 2) applySubdMirrorSymmetry produces finite 3D coordinates (no [NaN, NaN, NaN] or undefined)
  const mirrored = applySubdMirrorSymmetry(fromBridge, {
    origin: [0, 0, 0],
    normal: [1, 0, 0],
  });
  assert.ok(mirrored.cage.positions.length > fromBridge.positions.length / 3);
  for (const p of mirrored.cage.positions) {
    assert.ok(Array.isArray(p) && p.length === 3);
    assert.ok(p.every(Number.isFinite), `expected finite coords, got ${JSON.stringify(p)}`);
  }

  // 3) sculptSubdWithSymmetry normalizes flat cage input
  const sculpted = sculptSubdWithSymmetry(
    fromBridge,
    { origin: [0, 0, 0], normal: [1, 0, 0] },
    [{ vertex: 0, delta: [1, 0, 0] }],
  );
  assert.ok(sculpted.positions.every((p) => p.every(Number.isFinite)));

  // 4) Malformed flat length and malformed crease throw structured INVALID_INPUT
  assert.throws(
    () => paintSubdCreaseWeights({ positions: [0, 1], faces: [[0, 1, 2]] }, { center: [0, 0, 0], radiusMM: 10, targetSharpness: 0.5 }),
    /\[INVALID_INPUT\]/,
  );
  assert.throws(
    () => paintSubdCreaseWeights({ positions: [[0, 0, 0], [1, 0, 0], [0, 1, 0]], faces: [[0, 1, 2]], creases: [{}] }, { center: [0, 0, 0], radiusMM: 10, targetSharpness: 0.5 }),
    /\[INVALID_INPUT\]/,
  );
  assert.throws(
    () => bridgeSubdLoops({ positions: [0, 1, 2, 3], faces: [] }, { loopA: [0, 0, 0], loopB: [0, 0, 0] }),
    /\[INVALID_INPUT\]/,
  );
});
