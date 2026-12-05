// G25c (#1550), experimental compute: real-time assembly clearance & interference CPU mirror
// on the packed BVH hierarchy, checked against @barocss/cad's nearestDistance2 oracle.
import test from 'node:test';
import assert from 'node:assert/strict';
import { triangleBvh, nearestDistance2 } from '@barocss/cad';
import { packBvh } from '../dist/compute/bvhPack.js';
import { CLEARANCE_WGSL, clearanceCentroids, cpuClearance, gpuClearance } from '../dist/compute/clearance.js';

const BOX_IDX = [
  0, 2, 1, 1, 2, 3,
  4, 5, 6, 5, 7, 6,
  0, 1, 4, 1, 5, 4,
  2, 6, 3, 3, 6, 7,
  0, 4, 2, 2, 4, 6,
  1, 3, 5, 3, 7, 5,
];

function box(lo, hi) {
  const P = [];
  for (let i = 0; i < 8; i++) {
    P.push(i & 1 ? hi[0] : lo[0], i & 2 ? hi[1] : lo[1], i & 4 ? hi[2] : lo[2]);
  }
  return { positions: P, indices: BOX_IDX };
}

test('#1550 cpuClearance matches kernel nearestDistance2 on separated boxes and tracks threshold violations', () => {
  // Box A: X=[0..10], Box B: X=[14..24] -> exact gap = 4.0 mm
  const a = box([0, 0, 0], [10, 10, 10]);
  const b = box([14, 0, 0], [24, 10, 10]);
  const kbvh = triangleBvh(b.positions, b.indices);
  const pbvh = packBvh(kbvh);
  const pts = clearanceCentroids(a.positions, a.indices);

  const res = cpuClearance(pbvh, pts, 50, 5.0);
  assert.equal(res.distances.length, 12);
  assert.ok(Math.abs(res.minDistance - 4.0) < 1e-4, `expected minDistance 4.0, got ${res.minDistance}`);
  assert.ok(res.minIndex >= 0 && res.minIndex < 12);
  // The two +X triangles on Box A sit at X=10 (distance 4.0 < threshold 5.0)
  assert.equal(res.violationCount, 2);

  for (let i = 0; i < 12; i++) {
    const oracle = Math.sqrt(nearestDistance2(kbvh, pts[3 * i], pts[3 * i + 1], pts[3 * i + 2], 2500));
    assert.ok(Math.abs(res.distances[i] - oracle) < 1e-4, `centroid ${i}: ${res.distances[i]} vs ${oracle}`);
  }
});

test('#1550 cpuClearance respects maxDistance cap and handles zero-query inputs safely', async () => {
  const a = box([0, 0, 0], [10, 10, 10]);
  const b = box([20, 0, 0], [30, 10, 10]); // gap = 10 mm
  const pbvh = packBvh(triangleBvh(b.positions, b.indices));
  const pts = clearanceCentroids(a.positions, a.indices);

  // maxDistance = 5.0 < gap 10.0 -> all distances capped to Infinity
  const capped = cpuClearance(pbvh, pts, 5.0, 2.0);
  assert.equal(capped.minDistance, Infinity);
  assert.equal(capped.minIndex, -1);
  assert.equal(capped.violationCount, 0);
  assert.ok(capped.distances.every(d => d === Infinity));

  // Empty query guard on both CPU and GPU entry points (GPU must return early without touching device)
  const emptyCpu = cpuClearance(pbvh, new Float32Array(0));
  assert.equal(emptyCpu.distances.length, 0);
  assert.equal(emptyCpu.minDistance, Infinity);
  const emptyGpu = await gpuClearance(null, pbvh, new Float32Array(0));
  assert.equal(emptyGpu.distances.length, 0);
  assert.equal(emptyGpu.minIndex, -1);

  assert.match(CLEARANCE_WGSL, /fn main\(@builtin\(global_invocation_id\)/);
  assert.match(CLEARANCE_WGSL, /nearest2\(p, params\.maxD2\)/);
});
