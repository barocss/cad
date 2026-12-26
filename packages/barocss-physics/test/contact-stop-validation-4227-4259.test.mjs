import assert from 'node:assert/strict';
import test from 'node:test';
import { buildContactStopBvh, minDistanceBetweenBvhs } from '../src/index.ts';

test('#4227 & #4259: buildContactStopBvh and minDistanceBetweenBvhs reject NaN/OOB/empty mesh and invalid offsetA/upperBound', () => {
  assert.throws(() => buildContactStopBvh({ positions: new Float64Array([]), indices: new Uint32Array([]) }), RangeError);
  assert.throws(
    () => buildContactStopBvh({ positions: new Float64Array([0, 0, 0, Number.NaN, 1, 0, 0, 1, 0]), indices: new Uint32Array([0, 1, 2]) }),
    RangeError,
  );
  assert.throws(
    () => buildContactStopBvh({ positions: new Float64Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), indices: new Uint32Array([0, 1, 99]) }),
    RangeError,
  );

  const bvh = buildContactStopBvh({
    positions: new Float64Array([0, 0, 0, 10, 0, 0, 0, 10, 0]),
    indices: new Uint32Array([0, 1, 2]),
  });
  assert.throws(() => minDistanceBetweenBvhs(bvh, [Number.NaN, 0, 0], bvh), RangeError);
  assert.throws(() => minDistanceBetweenBvhs(bvh, [Number.POSITIVE_INFINITY, 0, 0], bvh), RangeError);
  assert.throws(() => minDistanceBetweenBvhs(bvh, [0, 0, 0], bvh, -1), RangeError);
  assert.throws(() => minDistanceBetweenBvhs(bvh, [0, 0, 0], bvh, Number.NaN), RangeError);
  // #5163: non-number upperBound (e.g. mistakenly passed 3-vector [0, 0, 0]) must throw RangeError
  assert.throws(() => minDistanceBetweenBvhs(bvh, [0, 0, 0], bvh, [0, 0, 0]), RangeError);
  assert.throws(() => minDistanceBetweenBvhs(bvh, [0, 0, 0], bvh, '10'), RangeError);
});
