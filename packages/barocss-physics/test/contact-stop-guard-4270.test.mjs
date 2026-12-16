import test from 'node:test';
import assert from 'node:assert/strict';
import { buildContactStopBvh, querySweptContact } from '../src/index.ts';

test('#4270: querySweptContact rejects NaN/Infinity startOffset/delta/direction and negative/non-finite clearanceMm', () => {
  const bvh = buildContactStopBvh({
    positions: new Float32Array([-1, 0, -1, 1, 0, -1, 1, 0, 1, -1, 0, 1]),
    indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
  });

  assert.throws(
    () => querySweptContact({ movingBvh: bvh, staticBvh: bvh, startOffset: [0, NaN, 0], delta: [0, -2, 0] }),
    RangeError,
  );
  assert.throws(
    () => querySweptContact({ movingBvh: bvh, staticBvh: bvh, startOffset: [0, 2, 0], delta: [0, Infinity, 0] }),
    RangeError,
  );
  assert.throws(
    () => querySweptContact({ movingBvh: bvh, staticBvh: bvh, startOffset: [0, 2, 0], delta: [0, -2, 0], clearanceMm: -5 }),
    RangeError,
  );
  assert.throws(
    () => querySweptContact({ movingBvh: bvh, staticBvh: bvh, startOffset: [0, 2, 0], delta: [0, -2, 0], clearanceMm: NaN }),
    RangeError,
  );
  assert.throws(
    () => querySweptContact({ movingBvh: bvh, staticBvh: bvh, startOffset: [0, 2, 0], direction: [0, -1, 0], requestedDistance: -1 }),
    RangeError,
  );
});
