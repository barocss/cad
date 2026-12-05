// #1543: Adaptive local subdivision seeding, early 2D coincident overlap detection, and curvature-adaptive marching.
import test from 'node:test';
import assert from 'node:assert/strict';
import { intersectPatches, SurfaceIntersectionError } from '../dist/index.js';

test('#1543 adaptiveSeeds catches a small closed dome-plane intersection loop missed by a coarse grid', () => {
  // Large [-10, 10] x [-10, 10] plane at z = 0 vs a localized Gaussian bump of radius ~0.35 mm centered at (0.37, 0.41)
  // that pierces z = 0 completely inside a single coarse 8x8 grid cell (cell width = 2.5 mm).
  const plane = { box: [[-10, -10], [10, 10]], at: ([u, v]) => [u, v, 0] };
  const bump = {
    box: [[-10, -10], [10, 10]],
    at: ([u, v]) => {
      const dx = u - 0.37, dy = v - 0.41;
      const r2 = dx * dx + dy * dy;
      return [u, v, 0.25 * Math.exp(-r2 / 0.08) - 0.08];
    },
  };
  const missedWithoutAdaptive = intersectPatches(plane, bump, { step: 0.05, tolerance: 1e-6, grid: 8, adaptiveSeeds: false });
  assert.equal(missedWithoutAdaptive.length, 0, 'coarse 8x8 grid alone misses the sub-cell loop');

  const caught = intersectPatches(plane, bump, { step: 0.05, tolerance: 1e-6, grid: 8, adaptiveSeeds: true });
  assert.equal(caught.length, 1, 'adaptive local subdivision finds the small closed loop');
  assert.equal(caught[0].closed, true);
  assert.ok(caught[0].points.length >= 12);
});

test('#1543 detectOverlap rejects 2D coincident overlapping patches immediately', () => {
  const a = { box: [[0, 0], [10, 10]], at: ([u, v]) => [u, v, 0] };
  const b = { box: [[2, 2], [12, 12]], at: ([u, v]) => [u, v, 0] };
  assert.throws(
    () => intersectPatches(a, b, { step: 0.5, tolerance: 1e-6, grid: 8, detectOverlap: true }),
    err => err instanceof SurfaceIntersectionError && /overlap over a 2D region/i.test(err.message),
  );
});

test('#1543 adaptiveStep traces a cylinder-plane circle with fewer steps on flat/gentle regions while meeting tolerance', () => {
  const cyl = { box: [[0, -5], [2 * Math.PI, 5]], at: ([u, v]) => [10 * Math.cos(u), 10 * Math.sin(u), v] };
  const pln = { box: [[-12, -12], [12, 12]], at: ([u, v]) => [u, v, 0] };
  const fixed = intersectPatches(cyl, pln, { step: 0.5, tolerance: 1e-6 });
  const adapted = intersectPatches(cyl, pln, { step: 0.5, tolerance: 1e-6, adaptiveStep: true });
  assert.equal(fixed.length, 1);
  assert.equal(adapted.length, 1);
  assert.ok(adapted[0].points.length < fixed[0].points.length, `expected fewer steps (${adapted[0].points.length} < ${fixed[0].points.length})`);
  const p0 = adapted[0].points[0], pN = adapted[0].points[adapted[0].points.length - 1];
  assert.ok(Math.hypot(p0[0] - pN[0], p0[1] - pN[1], p0[2] - pN[2]) <= 1e-5, 'seam endpoints meet cleanly');
  for (const p of adapted[0].points) {
    assert.ok(Math.abs(Math.hypot(p[0], p[1]) - 10) <= 1e-5);
    assert.ok(Math.abs(p[2]) <= 1e-5);
  }
});

test('#1543 detectOverlap does not false-positive on 1D tangent cylinder-plane contact', () => {
  const cyl = { box: [[0, -5], [2 * Math.PI, 5]], at: ([u, v]) => [5 * Math.cos(u), 5 * Math.sin(u), v] };
  const pln = { box: [[-10, -10], [10, 10]], at: ([u, v]) => [5, u, v] };
  assert.doesNotThrow(() => intersectPatches(cyl, pln, { step: 0.5, tolerance: 1e-6, grid: 8, detectOverlap: true }));
});
