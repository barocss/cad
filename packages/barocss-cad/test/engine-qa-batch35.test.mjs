import test from 'node:test';
import assert from 'node:assert/strict';
import { voxelInsideFlags, marchingTetrahedra, voxelDepth } from '../dist/mesh/index.js';

test('#4536 voxelInsideFlags, marchingTetrahedra, and voxelDepth enforce grid bounds and buffer length checks', () => {
  const P = new Float64Array([0, 0, 0, 0, 1000, 0, 0, 0, 1000]);
  const I = new Uint32Array([0, 1, 2]);

  // (A) Oversized YZ grid -> RangeError immediately (no OOM)
  assert.throws(() => voxelInsideFlags(P, I, [0, 0, 0], 0.1, [1, 10000, 10000]), RangeError);

  // (B) Short phi array / oversized grid -> RangeError immediately (no CPU hang)
  assert.throws(
    () => marchingTetrahedra({ o: [0, 0, 0], h: 1, n: [1000, 1000, 1000], phi: new Float64Array(8) }),
    RangeError,
  );
  assert.throws(
    () => marchingTetrahedra({ o: [0, 0, 0], h: 1, n: [4, 4, 4], phi: new Float64Array(8) }),
    RangeError,
  );

  // (C) Oversized grid / short inside buffer / negative cap in voxelDepth -> RangeError
  assert.throws(
    () => voxelDepth(P, I, [0, 0, 0], 1, [10000, 10000, 10000], 10, new Uint8Array(1)),
    RangeError,
  );
  assert.throws(
    () => voxelDepth(P, I, [0, 0, 0], 1, [4, 4, 4], 10, new Uint8Array(4)),
    RangeError,
  );
  assert.throws(
    () => voxelDepth(P, I, [0, 0, 0], 1, [2, 2, 2], -1, new Uint8Array(8)),
    RangeError,
  );

  // Normal small voxel grid succeeds cleanly
  const phi = new Float64Array(27).fill(-1);
  phi[13] = 1;
  const mt = marchingTetrahedra({ o: [0, 0, 0], h: 1, n: [3, 3, 3], phi });
  assert.ok(mt.indices.length > 0);
});
