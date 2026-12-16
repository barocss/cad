import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBoxBrep } from '@barocss/cad/api';
import { voxelizeBrepToHexFeaMesh } from '../src/index.ts';

test('#4548: voxelizeBrepToHexFeaMesh refuses excessive voxel grids (Case A 100mm@0.4mm, Case B 500mm@0.5mm) before allocation', () => {
  const boxA = createBoxBrep(100, 100, 100);
  const tA = performance.now();
  assert.throws(
    () => voxelizeBrepToHexFeaMesh(boxA, 0.4),
    (err) => err instanceof RangeError && /exceeds budget/i.test(err.message),
  );
  assert.ok(performance.now() - tA < 200, 'Case A should reject immediately');

  const boxB = createBoxBrep(500, 500, 500);
  const tB = performance.now();
  assert.throws(
    () => voxelizeBrepToHexFeaMesh(boxB, 0.5),
    (err) => err instanceof RangeError && /exceeds budget/i.test(err.message),
  );
  assert.ok(performance.now() - tB < 200, 'Case B should reject immediately');

  // Normal coarse voxel mesh still succeeds cleanly
  const ok = voxelizeBrepToHexFeaMesh(boxA, 25);
  assert.deepEqual(ok.gridDivisions, [4, 4, 4]);
  assert.equal(ok.occupiedCount, 64);
});
