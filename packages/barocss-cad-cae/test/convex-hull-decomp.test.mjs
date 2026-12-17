import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeBoundingBoxVolume,
  computePointCloudBounds,
  decomposePointsToConvexBoxes,
} from '../src/analysis/convex-hull-decomp.ts';

test('computePointCloudBounds computes exact AABB and rejects empty or non-finite inputs', () => {
  const b = computePointCloudBounds([
    [-2, 1, 0],
    [4, 5, 3],
  ]);
  assert.deepEqual(b.min, [-2, 1, 0]);
  assert.deepEqual(b.max, [4, 5, 3]);
  assert.equal(computeBoundingBoxVolume(b), 72);
  assert.throws(() => computePointCloudBounds([]));
  assert.throws(() => computePointCloudBounds([[NaN, 0, 0]]));
});

test('decomposePointsToConvexBoxes splits an L-shaped concave cloud to cut proxy volume', () => {
  // L-shape in XY extruded in Z: horizontal bar + vertical leg leaves large empty corner.
  const pts = [
    // Bottom horizontal bar (x: 0..100, y: 0..20, z: 0..10)
    [0, 0, 0], [50, 0, 0], [100, 0, 0], [100, 20, 10], [50, 20, 10], [0, 20, 10],
    // Right vertical leg (x: 80..100, y: 20..100, z: 0..10)
    [80, 40, 0], [100, 40, 10], [80, 100, 0], [100, 100, 10],
  ];
  const fullVol = computeBoundingBoxVolume(computePointCloudBounds(pts));
  const proxies = decomposePointsToConvexBoxes(pts, {
    maxParts: 4,
    maxDepth: 3,
    minPointsPerPart: 2,
    minVolumeGainRatio: 0.1,
    idPrefix: 'link_col',
  });
  assert.ok(proxies.length >= 2 && proxies.length <= 4);
  const decompVol = proxies.reduce((acc, p) => acc + p.volume, 0);
  assert.ok(decompVol < fullVol);
  assert.ok(proxies.every(p => p.id.startsWith('link_col_')));
  assert.throws(() => decomposePointsToConvexBoxes(pts, { maxParts: 0 }));
});
