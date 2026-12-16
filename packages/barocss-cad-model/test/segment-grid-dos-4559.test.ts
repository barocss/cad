import test from 'node:test';
import assert from 'node:assert/strict';
import { SegmentGrid } from '../src/drawing/collision2d';

test('#4559: SegmentGrid handles huge diagonal segments without OOM and preserves exact hit/cross queries', () => {
  const t0 = performance.now();
  const grid = new SegmentGrid([[[0, 0], [50000, 50000]]], 10);
  const elapsed = performance.now() - t0;
  assert.ok(elapsed < 500, `SegmentGrid construction took too long (${elapsed.toFixed(1)} ms)`);

  assert.equal(grid.crosses([0, 50000], [50000, 0]), true);
  assert.equal(grid.crosses([100, 0], [200, 50]), false);
  assert.equal(
    grid.hits([
      [24990, 24990],
      [25010, 24990],
      [25010, 25010],
      [24990, 25010],
    ]),
    true,
  );
  assert.equal(
    grid.hits([
      [0, 1000],
      [100, 1000],
      [100, 1100],
      [0, 1100],
    ]),
    false,
  );

  // Oversized query AABB also completes immediately without rasterizing millions of cells
  assert.equal(
    grid.hits([
      [-10000, -10000],
      [60000, -10000],
      [60000, 60000],
      [-10000, 60000],
    ]),
    true,
  );

  // Invalid cell sizes / non-finite coordinates throw RangeError cleanly
  assert.throws(() => new SegmentGrid([], 0), RangeError);
  assert.throws(() => new SegmentGrid([], -5), RangeError);
  assert.throws(() => new SegmentGrid([], Number.NaN), RangeError);
  assert.throws(() => new SegmentGrid([[[Number.NaN, 0], [10, 10]]], 10), RangeError);
});
