import test from 'node:test';
import assert from 'node:assert/strict';
import {
  add3,
  sub3,
  scale3,
  dot3,
  cross3,
  len3,
  dist3,
  lerp3,
  norm3,
  clamp,
  roundTo,
  angleBetweenDeg,
  orthonormalBasis3,
  pointToSegmentDistance3,
  pointToAabbDistanceMM,
  signedPointToAabbDistance,
  aabbDistanceMM,
  signedAabbDistance,
  segmentToAabbDistanceMM,
  rayIntersectAabbMM,
  symmetricEigenvaluesDesc,
} from '../dist/index.js';

test('core/vec3 canonical 3D vector, basis, angle & rounding primitives', () => {
  assert.deepEqual(add3([1, 2, 3], [4, 5, 6]), [5, 7, 9]);
  assert.deepEqual(sub3([5, 7, 9], [1, 2, 3]), [4, 5, 6]);
  assert.deepEqual(scale3([1, -2, 3], 2), [2, -4, 6]);
  assert.equal(dot3([1, 2, 3], [4, -5, 6]), 12);
  assert.deepEqual(cross3([1, 0, 0], [0, 1, 0]), [0, 0, 1]);
  assert.equal(len3([3, 4, 0]), 5);
  assert.equal(dist3([1, 1, 1], [4, 5, 1]), 5);
  assert.deepEqual(lerp3([0, 0, 0], [10, 20, 30], 0.25), [2.5, 5, 7.5]);
  assert.deepEqual(norm3([0, 0, 0], [0, 1, 0]), [0, 1, 0]);
  assert.equal(clamp(15, 0, 10), 10);
  assert.equal(roundTo(3.14159, 3), 3.142);
  assert.ok(Math.abs(angleBetweenDeg([1, 0, 0], [0, 1, 0]) - 90) < 1e-6);

  const basis = orthonormalBasis3([0.3, 0.4, 0.866]);
  assert.ok(Math.abs(dot3(basis.u, basis.v)) < 1e-9);
  assert.ok(Math.abs(dot3(basis.u, basis.n)) < 1e-9);
  assert.ok(Math.abs(dot3(basis.v, basis.n)) < 1e-9);
  assert.ok(Math.abs(len3(basis.u) - 1) < 1e-9);
});

test('core/vec3 canonical AABB, segment, ray-slab & symmetric Jacobi eigensolver primitives', () => {
  const boxA = { minMM: [0, 0, 0], maxMM: [10, 10, 10] };
  const boxB = { minMM: [13, 0, 0], maxMM: [20, 10, 10] };
  const boxOverlap = { minMM: [8, 0, 0], maxMM: [20, 10, 10] };

  assert.equal(pointToSegmentDistance3([5, 3, 0], [0, 0, 0], [10, 0, 0]), 3);
  assert.equal(pointToAabbDistanceMM([14, 5, 5], boxA), 4);
  assert.equal(signedPointToAabbDistance([2, 5, 5], boxA.minMM, boxA.maxMM), -2);
  assert.equal(aabbDistanceMM(boxA, boxB), 3);
  assert.equal(signedAabbDistance(boxA.minMM, boxA.maxMM, boxOverlap.minMM, boxOverlap.maxMM), -2);
  assert.equal(segmentToAabbDistanceMM([-5, 5, 5], [15, 5, 5], boxA), 0);

  const hit = rayIntersectAabbMM([-5, 5, 5], [1, 0, 0], 20, boxA);
  assert.equal(hit, 5);
  assert.equal(rayIntersectAabbMM([-5, 25, 5], [1, 0, 0], 20, boxA), null);

  // Symmetric 3x3 matrix with known eigenvalues [5, 3, 1]
  const eigs = symmetricEigenvaluesDesc([
    [3, 0, 0],
    [0, 3, 2],
    [0, 2, 3],
  ]);
  assert.ok(Math.abs(eigs[0] - 5) < 1e-6);
  assert.ok(Math.abs(eigs[1] - 3) < 1e-6);
  assert.ok(Math.abs(eigs[2] - 1) < 1e-6);
});
