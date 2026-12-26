import test from 'node:test';
import assert from 'node:assert/strict';
import { BarocssError, meshClearance, triangleBvh, voxelInsideFlags } from '../dist/index.js';

function unitCubeMesh() {
  const positions = new Float64Array([
    0, 0, 0,  10, 0, 0,  10, 10, 0,  0, 10, 0,
    0, 0, 10, 10, 0, 10, 10, 10, 10, 0, 10, 10,
  ]);
  const indices = new Uint32Array([
    0, 2, 1, 0, 3, 2,
    4, 5, 6, 4, 6, 7,
    0, 1, 5, 0, 5, 4,
    2, 3, 7, 2, 7, 6,
    1, 2, 6, 1, 6, 5,
    3, 0, 4, 3, 4, 7,
  ]);
  return { positions, indices };
}

test('#3875 meshClearance never leaks stale module BEST coordinates on NaN meshes or empty prebuilt BVHs', () => {
  // 1. Seed module-global BEST buffer with a valid non-zero clearance call
  const pA = [0, 0, 0,  2, 0, 0,  0, 2, 0];
  const iA = [0, 1, 2];
  const pB = [10, 20, 30,  12, 20, 30,  10, 22, 30];
  const iB = [0, 1, 2];
  const valid = meshClearance(pA, iA, pB, iB);
  assert.ok(Number.isFinite(valid.distance) && valid.distance > 0);
  assert.ok(valid.pointA && valid.pointB);
  assert.equal(valid.triangleA, 0);
  assert.equal(valid.triangleB, 0);

  // 2. Call with NaN mesh coordinates -> refused upfront with BarocssError('INPUT'); empty mesh never leaks prior BEST coordinates
  const pNaN = [Number.NaN, 0, 0,  1, 0, 0,  0, 1, 0];
  assert.throws(
    () => meshClearance(pNaN, iA, pB, iB),
    err => err instanceof BarocssError && !(err instanceof TypeError) && err.code === 'INPUT',
  );
  const emptyMeshRes = meshClearance([], [], pB, iB);
  assert.equal(emptyMeshRes.distance, Infinity);
  assert.equal(emptyMeshRes.pointA, null);
  assert.equal(emptyMeshRes.pointB, null);
  assert.equal(emptyMeshRes.triangleA, -1);
  assert.equal(emptyMeshRes.triangleB, -1);

  // 3. Call with empty prebuilt BVH -> must NOT leak prior BEST coordinates or hang
  const emptyBvh = triangleBvh([], []);
  const emptyBvhRes = meshClearance(pA, iA, pB, iB, { bvhA: emptyBvh });
  assert.equal(emptyBvhRes.distance, Infinity);
  assert.equal(emptyBvhRes.pointA, null);
  assert.equal(emptyBvhRes.pointB, null);
  assert.equal(emptyBvhRes.triangleA, -1);
  assert.equal(emptyBvhRes.triangleB, -1);
});

test('#3875 meshClearance handles collinear and zero-area degenerate triangles without NaN/Infinity division', () => {
  // Collinear triangle along X in z=0 plane: (0,0,0), (5,0,0), (10,0,0)
  const pCollinear = [0, 0, 0,  5, 0, 0,  10, 0, 0];
  // Nearly-collinear sliver triangle with tiny perpendicular perturbation
  const pSliver = [0, 0, 0,  5, 1e-18, 0,  10, 0, 0];
  // Point-collapsed triangle at (5, 0, 0)
  const pCollapsed = [5, 0, 0,  5, 0, 0,  5, 0, 0];
  // Reference triangle directly above (5, 0, 3) at exact distance 3.0 mm
  const pAbove = [5, 0, 3,  6, 0, 3,  5, 1, 3];
  const tri = [0, 1, 2];

  for (const [label, pts] of [
    ['collinear', pCollinear],
    ['sliver', pSliver],
    ['collapsed', pCollapsed],
  ]) {
    const r = meshClearance(pts, tri, pAbove, tri);
    assert.ok(Number.isFinite(r.distance), `${label}: distance must be finite`);
    assert.ok(Math.abs(r.distance - 3.0) < 1e-9, `${label}: expected distance 3.0, got ${r.distance}`);
    assert.ok(r.pointA && r.pointA.every(Number.isFinite), `${label}: pointA must be finite`);
    assert.ok(r.pointB && r.pointB.every(Number.isFinite), `${label}: pointB must be finite`);
  }
});

test('#3875 voxelInsideFlags rejects invalid spacing/grid dimensions and truncates trailing partial indices', () => {
  const { positions, indices } = unitCubeMesh();

  for (const badH of [0, -1, -0.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    assert.throws(
      () => voxelInsideFlags(positions, indices, [0.1, 0.1, 0.1], badH, [4, 4, 4]),
      RangeError,
      `h=${String(badH)} must throw RangeError`,
    );
  }
  for (const badN of [[-1, 4, 4], [4, -2, 4], [4, 4, 2.5], [Number.NaN, 4, 4], [4, 4]]) {
    assert.throws(
      () => voxelInsideFlags(positions, indices, [0.1, 0.1, 0.1], 2, badN),
      RangeError,
      `n=${JSON.stringify(badN)} must throw RangeError`,
    );
  }
  assert.throws(
    () => voxelInsideFlags(positions, indices, [Number.NaN, 0, 0], 2, [4, 4, 4]),
    RangeError,
  );

  // Zero-sized grid axis returns empty Uint8Array cleanly
  const emptyFlags = voxelInsideFlags(positions, indices, [0.1, 0.1, 0.1], 2, [0, 4, 4]);
  assert.equal(emptyFlags.length, 0);

  // Trailing non-multiple-of-3 indices (e.g., +2 stray vertices) are ignored without corrupting parity
  const origin = [-1.13, -1.17, -1.23];
  const expected = voxelInsideFlags(positions, indices, origin, 2.5, [6, 6, 6]);
  const trailing = new Uint32Array(indices.length + 2);
  trailing.set(indices);
  trailing[indices.length] = 0;
  trailing[indices.length + 1] = 1;
  const actual = voxelInsideFlags(positions, trailing, origin, 2.5, [6, 6, 6]);
  assert.deepEqual(actual, expected);
  assert.ok(actual.some(v => v === 1), 'interior cube voxels must be flagged inside');
});

test('meshClearance admission guard rejects non-array arguments, DataView, non-multiple-of-3 buffers, and malformed options with BarocssError', () => {
  const { positions, indices } = unitCubeMesh();
  const isMeshClearanceInputError = err =>
    err instanceof BarocssError && !(err instanceof TypeError) && err.code === 'INPUT';
  const dv = new DataView(new ArrayBuffer(24));

  assert.throws(() => meshClearance({ positions, indices }, { positions, indices }), isMeshClearanceInputError);
  assert.throws(() => meshClearance(null, indices, positions, indices), isMeshClearanceInputError);
  assert.throws(() => meshClearance(positions, undefined, positions, indices), isMeshClearanceInputError);
  assert.throws(() => meshClearance(positions, indices, 'bad', indices), isMeshClearanceInputError);
  assert.throws(() => meshClearance(positions, indices, positions, { length: 3 }), isMeshClearanceInputError);
  assert.throws(() => meshClearance(dv, indices, positions, indices), isMeshClearanceInputError);
  assert.throws(() => meshClearance([0, 0], [0, 1, 2], positions, indices), isMeshClearanceInputError);
  assert.throws(() => meshClearance(positions, [0, 1], positions, indices), isMeshClearanceInputError);
  assert.throws(() => meshClearance(positions, indices, [0, 0, 0, 1], indices), isMeshClearanceInputError);
  assert.throws(() => meshClearance(positions, indices, positions, [0, 1, 2, 0]), isMeshClearanceInputError);
  assert.throws(() => meshClearance([], [0, 1, 2], positions, indices), isMeshClearanceInputError);
  assert.throws(() => meshClearance(positions, indices, [], [0, 1, 2]), isMeshClearanceInputError);
  assert.throws(() => meshClearance(positions, indices, positions, indices, null), isMeshClearanceInputError);
  assert.throws(() => meshClearance(positions, indices, positions, indices, []), isMeshClearanceInputError);

  const nullProto = () => Object.create(null);
  assert.throws(() => meshClearance([Infinity, 0, 0, 1, 0, 0, 0, 1, 0], [0, 1, 2], positions, indices), isMeshClearanceInputError);
  assert.throws(() => meshClearance([nullProto(), 0, 0, 1, 0, 0, 0, 1, 0], [0, 1, 2], positions, indices), isMeshClearanceInputError);
  for (const badTri of [[-1, 1, 2], [0, 1.7, 2], [0, Number.NaN, 2], [0, 1, 999], [0, nullProto(), 2]]) {
    assert.throws(() => meshClearance(positions, badTri, positions, indices), isMeshClearanceInputError);
    assert.throws(() => meshClearance(positions, indices, positions, badTri), isMeshClearanceInputError);
  }
  for (const badBvh of [
    null,
    42,
    nullProto(),
    { order: [], box: [] },
    { positions, indices, order: new Uint32Array([0]), box: new Float64Array(3), left: new Int32Array([-1]), start: new Int32Array([0]), count: new Int32Array([1]) },
  ]) {
    assert.throws(() => meshClearance(positions, indices, positions, indices, { bvhA: badBvh }), isMeshClearanceInputError);
    assert.throws(() => meshClearance(positions, indices, positions, indices, { bvhB: badBvh }), isMeshClearanceInputError);
  }
});
