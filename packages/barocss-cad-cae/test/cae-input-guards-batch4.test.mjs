import assert from 'node:assert/strict';
import test from 'node:test';
import {
  analyzeMoldParting,
  computeMinimumBoundingSphere3D,
  fitPlaneFromPointCloud,
  fitSphereFromPointCloud,
  planSCurveSegment1D,
  runIcpRegistration,
  solveKabschAlignment,
} from '../src/index.ts';

test('#4232, #4233, #4235, #4236, #4237, #4238: CAE/geometry-cam input guards reject NaN/Infinity/zero-vector inputs', () => {
  const tri = { positions: new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0]), indices: new Uint32Array([0, 1, 2]) };
  assert.throws(() => analyzeMoldParting(tri, { minDraftAngleDeg: Number.NaN }), RangeError);
  assert.throws(() => analyzeMoldParting(tri, { pullDirection: [0, 0, 0] }), RangeError);
  assert.throws(() => analyzeMoldParting(tri, { pullDirection: [Number.NaN, 0, 1] }), RangeError);

  assert.throws(
    () => planSCurveSegment1D({ distanceMM: Number.POSITIVE_INFINITY, maxVelocityMMPerSec: 100, maxAccelMMPerSec2: 500, maxJerkMMPerSec3: 2000 }),
    /finite/i,
  );

  assert.throws(() => fitPlaneFromPointCloud([[0, 0, 0], [1, 0, 0], [Number.NaN, 1, 0]]), RangeError);
  assert.throws(() => fitSphereFromPointCloud([[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, 0, Number.POSITIVE_INFINITY]]), RangeError);
  assert.throws(() => computeMinimumBoundingSphere3D([[0, 0, 0], [1, 0, 0], [Number.NaN, 0, 0]]), RangeError);
  assert.throws(() => solveKabschAlignment([[0, 0, 0], [Number.NaN, 0, 0]], [[0, 0, 0], [1, 0, 0]]), RangeError);
  assert.throws(() => runIcpRegistration([[0, 0, 0], [Number.POSITIVE_INFINITY, 0, 0]], [[0, 0, 0], [1, 0, 0]]), RangeError);
});
