import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { solveGcs2D } from '../src/sketch/gcs-2d.ts';

describe('solveGcs2D finite point coordinate guards (#4718)', () => {
  it('throws RangeError when any input point has NaN or Infinity coordinates', () => {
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

  it('continues to solve valid finite sketches cleanly', () => {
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
});
