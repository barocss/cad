import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyConvergentMeshFeature,
  meshToBrep,
} from '../src/index.ts';

function makeBoxMesh() {
  const positions = [
    [0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0],
    [0, 0, 10], [10, 0, 10], [10, 10, 10], [0, 10, 10],
  ];
  const indices = [
    0, 2, 1, 0, 3, 2,
    4, 5, 6, 4, 6, 7,
    0, 1, 5, 0, 5, 4,
    2, 3, 7, 2, 7, 6,
    0, 4, 7, 0, 7, 3,
    1, 2, 6, 1, 6, 5,
  ];
  return { id: 'fuzz_box', positions, indices };
}

test('convergent-mesh sweep: meshToBrep & applyConvergentMeshFeature reject non-finite and out-of-range options', () => {
  const mesh = makeBoxMesh();

  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 0, -0.1]) {
    assert.throws(() => meshToBrep(mesh, { distanceToleranceMM: bad }));
    assert.throws(() => meshToBrep(mesh, { normalAngleDeg: bad }));
  }
  assert.throws(() => meshToBrep(mesh, { normalAngleDeg: 180 }));
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, 0, -1, 1.5]) {
    assert.throws(() => meshToBrep(mesh, { minRegionTriangles: bad }));
  }

  assert.throws(() => applyConvergentMeshFeature(mesh, {
    kind: 'datum-plane-cut', origin: [Number.NaN, 0, 5], normal: [0, 0, 1],
  }));
  assert.throws(() => applyConvergentMeshFeature(mesh, {
    kind: 'datum-plane-cut', origin: [0, 0, 5], normal: [0, 0, 0],
  }));
  assert.throws(() => applyConvergentMeshFeature(mesh, {
    kind: 'datum-plane-cut', origin: [0, 0, 5], normal: [Number.POSITIVE_INFINITY, 0, 0],
  }));

  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, 0, -2]) {
    assert.throws(() => applyConvergentMeshFeature(mesh, {
      kind: 'mounting-boss', origin: [5, 5, 10], axis: [0, 0, 1], radius: bad, height: 5,
    }));
    assert.throws(() => applyConvergentMeshFeature(mesh, {
      kind: 'mounting-boss', origin: [5, 5, 10], axis: [0, 0, 1], radius: 2, height: bad,
    }));
  }
  assert.throws(() => applyConvergentMeshFeature(mesh, {
    kind: 'cylindrical-hole', origin: [5, 5, 10], axis: [0, 0, 0], radius: 2, depth: 5,
  }));
  assert.throws(() => applyConvergentMeshFeature(mesh, {
    kind: 'cylindrical-hole', origin: [5, 5, 10], axis: [0, 0, 1], radius: 2, depth: 5, radialSegments: Number.NaN,
  }));
  assert.throws(() => applyConvergentMeshFeature(mesh, {
    kind: 'cylindrical-hole', origin: [5, 5, 10], axis: [0, 0, 1], radius: 2, depth: 5, radialSegments: 1000,
  }));
  assert.throws(() => applyConvergentMeshFeature(mesh, {
    kind: 'unknown-op', origin: [5, 5, 10], axis: [0, 0, 1],
  }));
});
