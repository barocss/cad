import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildPointCloudOctree,
  computePointCloudBounds,
  solveGcs2D,
} from '../dist/index.js';

test('#4264: solveGcs2D rejects degenerate zero-length lines, negative circle radii, and unknown constraint kinds', () => {
  const pol = solveGcs2D({
    points: [{ id: 'p0', x: 0, y: 0 }, { id: 'p1', x: 0, y: 0 }, { id: 'p2', x: 5, y: 5 }],
    lines: [{ id: 'l1', startPointId: 'p0', endPointId: 'p1' }],
    constraints: [
      { id: 'c1', kind: 'fixed', pointId: 'p0', x: 0, y: 0 },
      { id: 'c2', kind: 'fixed', pointId: 'p1', x: 0, y: 0 },
      { id: 'c3', kind: 'fixed', pointId: 'p2', x: 5, y: 5 },
      { id: 'c4', kind: 'point-on-line', pointId: 'p2', lineId: 'l1' },
    ],
  });
  assert.equal(pol.converged, false);
  assert.ok(pol.maxResidual > 0);

  const par = solveGcs2D({
    points: [{ id: 'p0', x: 0, y: 0 }, { id: 'p1', x: 0, y: 0 }, { id: 'p2', x: 5, y: 5 }, { id: 'p3', x: 10, y: 2 }],
    lines: [{ id: 'l1', startPointId: 'p0', endPointId: 'p1' }, { id: 'l2', startPointId: 'p2', endPointId: 'p3' }],
    constraints: [
      { id: 'c1', kind: 'fixed', pointId: 'p0', x: 0, y: 0 },
      { id: 'c2', kind: 'fixed', pointId: 'p1', x: 0, y: 0 },
      { id: 'c3', kind: 'fixed', pointId: 'p2', x: 5, y: 5 },
      { id: 'c4', kind: 'fixed', pointId: 'p3', x: 10, y: 2 },
      { id: 'c5', kind: 'parallel', lineA: 'l1', lineB: 'l2' },
    ],
  });
  assert.equal(par.converged, false);

  const negR = solveGcs2D({
    points: [{ id: 'p0', x: 0, y: 0 }, { id: 'p1', x: 10, y: 0 }, { id: 'pc', x: 5, y: 5 }],
    lines: [{ id: 'l1', startPointId: 'p0', endPointId: 'p1' }],
    circles: [{ id: 'ci1', centerPointId: 'pc', radius: -3 }],
    constraints: [
      { id: 'c1', kind: 'fixed', pointId: 'p0', x: 0, y: 0 },
      { id: 'c2', kind: 'fixed', pointId: 'p1', x: 10, y: 0 },
      { id: 'c3', kind: 'tangent-line-circle', lineId: 'l1', circleId: 'ci1' },
    ],
  });
  assert.equal(negR.converged, false);
  assert.equal(negR.status, 'conflicting');

  const unknownKind = solveGcs2D({
    points: [{ id: 'p0', x: 0, y: 0 }, { id: 'p1', x: 0, y: 0 }],
    lines: [{ id: 'l1', startPointId: 'p0', endPointId: 'p1' }],
    constraints: [
      { id: 'c1', kind: 'fixed', pointId: 'p0', x: 0, y: 0 },
      { id: 'c2', kind: 'fixed', pointId: 'p1', x: 0, y: 0 },
      { id: 'c3', kind: 'collinear', lineA: 'l1', lineB: 'l1' },
    ],
  });
  assert.equal(unknownKind.converged, false);
});

test('#4265: computePointCloudBounds and buildPointCloudOctree reject NaN/Infinity coordinates', () => {
  const bad = new Float64Array([0, 0, 0, Number.NaN, 1, 2, 3, 4, 5]);
  assert.throws(() => computePointCloudBounds(bad), RangeError);
  assert.throws(() => buildPointCloudOctree(bad), RangeError);
  const inf = new Float64Array([0, 0, 0, Number.POSITIVE_INFINITY, 1, 2]);
  assert.throws(() => computePointCloudBounds(inf), RangeError);
  assert.throws(() => buildPointCloudOctree(inf), RangeError);
});
