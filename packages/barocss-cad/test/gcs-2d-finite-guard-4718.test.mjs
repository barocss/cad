import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeGcsSketch2, solveGcs2D } from '../dist/index.js';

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

test('normalizeGcsSketch2 & solveGcs2D canonicalize entity/constraint aliases and reject conflicts or prototype pollution', () => {
  const aliasedSketch = {
    points: [
      { id: 'p0', x: 0, y: 0, fixed: true },
      { id: 'p1', x: 7, y: 2 },
      { id: 'p2', x: 7, y: 9 },
    ],
    lines: [
      { id: 'l0', p1: 'p0', p2: 'p1' },
      { id: 'l1', start: 'p1', end: 'p2' },
    ],
    constraints: [
      { id: 'c_h', kind: 'horizontal', entityId: 'l0' },
      { id: 'c_len', kind: 'length', line: 'l0', length: 12 },
      { id: 'c_perp', kind: 'perpendicular', line1: 'l0', line2: 'l1' },
      { id: 'c_dist', kind: 'distance', point1: 'p1', point2: 'p2', distance: 5 },
    ],
  };

  const normalized = normalizeGcsSketch2(aliasedSketch);
  assert.equal(normalized.lines[0].startPointId, 'p0');
  assert.equal(normalized.lines[0].endPointId, 'p1');
  assert.equal(normalized.constraints[0].lineId, 'l0');
  assert.equal(normalized.constraints[1].value, 12);
  assert.equal(normalized.constraints[2].lineA, 'l0');
  assert.equal(normalized.constraints[3].pointA, 'p1');

  const solved = solveGcs2D(aliasedSketch);
  assert.equal(solved.converged, true);
  const p1 = solved.points.find(p => p.id === 'p1');
  const p2 = solved.points.find(p => p.id === 'p2');
  assert.ok(Math.abs(p1.x - 12) < 1e-5 && Math.abs(p1.y) < 1e-5);
  assert.ok(Math.abs(p2.x - 12) < 1e-5 && Math.abs(Math.abs(p2.y) - 5) < 1e-5);

  // Conflicting canonical vs alias fields must throw RangeError
  assert.throws(
    () => solveGcs2D({
      points: [{ id: 'p0', x: 0, y: 0, fixed: true }, { id: 'p1', x: 5, y: 0 }],
      lines: [{ id: 'l0', startPointId: 'p0', p1: 'p1', endPointId: 'p1' }],
      constraints: [],
    }),
    /conflicting/,
  );

  // Missing required reference field must throw descriptive RangeError
  assert.throws(
    () => solveGcs2D({
      points: [{ id: 'p0', x: 0, y: 0, fixed: true }],
      constraints: [{ id: 'c1', kind: 'horizontal' }],
    }),
    /requires string field "lineId"/,
  );

  // Own prototype-pollution key must be rejected
  const poisoned = JSON.parse(
    '{"points":[{"id":"p0","x":0,"y":0,"fixed":true}],"constraints":[{"id":"c1","kind":"fixed","pointId":"p0","x":0,"y":0,"__proto__":{"polluted":true}}]}',
  );
  assert.throws(() => solveGcs2D(poisoned), /forbidden property key/);

  // Non-array optional entity collections must throw RangeError (never raw TypeError or silent skip)
  for (const field of ['lines', 'circles', 'arcs', 'splines']) {
    assert.throws(
      () => normalizeGcsSketch2({
        points: [{ id: 'p0', x: 0, y: 0, fixed: true }],
        [field]: {},
        constraints: [],
      }),
      RangeError,
    );
  }
});
