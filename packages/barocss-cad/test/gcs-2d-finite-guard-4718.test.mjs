import test from 'node:test';
import assert from 'node:assert/strict';
import { solveGcs2D } from '../dist/index.js';

test('solveGcs2D throws RangeError when any input point has NaN or Infinity coordinates (#4718)', () => {
  assert.throws(
    () =>
      solveGcs2D({
        points: [
          { id: 'p0', x: 0, y: 0, fixed: true },
          { id: 'p1', x: Number.NaN, y: 0 },
        ],
        lines: [],
        constraints: [{ id: 'c1', kind: 'distance', pointA: 'p0', pointB: 'p1', value: 10 }],
      }),
    /GCS2D: point 'p1' coordinates must be finite numbers/,
  );

  assert.throws(
    () =>
      solveGcs2D({
        points: [
          { id: 'p0', x: 0, y: Number.POSITIVE_INFINITY, fixed: true },
        ],
        lines: [],
        constraints: [],
      }),
    /GCS2D: point 'p0' coordinates must be finite numbers/,
  );
});

test('solveGcs2D continues to solve valid finite sketches cleanly (#4718)', () => {
  const res = solveGcs2D({
    points: [
      { id: 'p0', x: 0, y: 0, fixed: true },
      { id: 'p1', x: 6, y: 0 },
    ],
    lines: [],
    constraints: [{ id: 'c1', kind: 'distance', pointA: 'p0', pointB: 'p1', value: 10 }],
  });
  assert.equal(res.converged, true);
  assert.ok(Math.abs(Math.hypot(res.points[1].x, res.points[1].y) - 10) < 1e-6);
});

test('solveGcs2D throws RangeError on null or malformed sketch input (#5170)', () => {
  assert.throws(() => solveGcs2D(null), RangeError);
  assert.throws(() => solveGcs2D(undefined), RangeError);
  assert.throws(() => solveGcs2D({}), RangeError);
});
