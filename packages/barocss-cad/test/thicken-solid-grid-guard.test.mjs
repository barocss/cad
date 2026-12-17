import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BrepError,
  emptyCadPart,
  evaluateCadPart,
  outputOf,
  solveGcs2D,
  thickenSolid,
} from '../dist/index.js';

function sampleCylinderSurface() {
  const snap = evaluateCadPart({
    ...emptyCadPart(),
    features: [
      { id: 'sk', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 20 },
      { id: 'c', kind: 'extrude', sketch: 'sk', height: 30 },
    ],
  });
  return outputOf(snap, 'c').brep.faces[0].surface;
}

test('thickenSolid refuses non-integer, non-finite, non-positive, and oversized grid values with BrepError INPUT', () => {
  const surf = sampleCylinderSurface();
  for (const grid of [1.5, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NaN, 0, -2, 301]) {
    assert.throws(
      () => thickenSolid({ surface: surf, thickness: 2, grid }),
      (err) => err instanceof BrepError && err.code === 'INPUT',
      `expected BrepError(INPUT) for grid=${String(grid)}`,
    );
  }
  const ok = thickenSolid({ surface: surf, thickness: 2, grid: 8 });
  assert.ok(ok.faces.length > 0);
});

test('solveGcs2D reports conflicting status with infinite residual for non-finite initial point coordinates', () => {
  const res = solveGcs2D({
    points: [
      { id: 'p0', x: 0, y: 0, fixed: true },
      { id: 'p1', x: Number.NaN, y: 0 },
    ],
    lines: [],
    constraints: [{ id: 'c1', kind: 'distance', pointA: 'p0', pointB: 'p1', value: 10 }],
  });
  assert.equal(res.converged, false);
  assert.equal(res.status, 'conflicting');
  assert.equal(res.maxResidual, Number.POSITIVE_INFINITY);
  assert.ok(res.conflictingConstraintIds.includes('c1'));
});
