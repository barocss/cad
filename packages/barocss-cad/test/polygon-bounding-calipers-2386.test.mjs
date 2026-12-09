import test from 'node:test';
import assert from 'node:assert/strict';

import {
  computeConvexHull2D,
  analyzePolygonBoundingCalipers2D,
  computeMinimumEnclosingCircle2D,
} from '../dist/index.js';

test('Wave 22 Item 3 (#2386) — 2D Convex Hull, Rotating-Calipers OBB & Minimum Enclosing Circle', async (t) => {
  await t.test('recovers exact rotated rectangle area, perimeter, width, and diameter regardless of rotation', () => {
    // 20 x 8 rectangle rotated by 37 degrees with interior clutter points
    const angle = (37 * Math.PI) / 180;
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    const localPts = [
      [-10, -4],
      [10, -4],
      [10, 4],
      [-10, 4],
      [0, 0],
      [3, 1.5],
      [-4, -2],
    ];
    const rotated = localPts.map(([x, y]) => [x * c - y * s + 15, x * s + y * c - 7]);

    const hull = computeConvexHull2D(rotated);
    assert.equal(hull.length, 4);

    const res = analyzePolygonBoundingCalipers2D(rotated);
    assert.ok(Math.abs(res.minAreaBox.area - 160) < 1e-9);
    assert.ok(Math.abs(res.minPerimeterBox.perimeter - 56) < 1e-9);
    assert.ok(Math.abs(res.minimumWidth - 8) < 1e-9);
    assert.ok(Math.abs(res.diameter - Math.hypot(20, 8)) < 1e-9);
    assert.ok(Math.abs(res.minAreaBox.center[0] - 15) < 1e-9);
    assert.ok(Math.abs(res.minAreaBox.center[1] + 7) < 1e-9);
  });

  await t.test('computes exact Minimum Enclosing Circle for 2-point obtuse and 3-point acute triangles', () => {
    // Equilateral triangle of side 10 -> circumradius R = 10 / sqrt(3) = 5.7735027
    const eq = [
      [0, 0],
      [10, 0],
      [5, 5 * Math.sqrt(3)],
      [5, 2],
    ];
    const mecEq = computeMinimumEnclosingCircle2D(eq);
    assert.ok(Math.abs(mecEq.radius - 10 / Math.sqrt(3)) < 1e-9);
    assert.equal(mecEq.supportPoints.length, 3);

    // Obtuse triangle (-10, 0), (10, 0), (0, 2) -> MEC is 2-point diameter circle R = 10 centered at (0, 0)
    const obtuse = [
      [-10, 0],
      [10, 0],
      [0, 2],
    ];
    const mecObt = computeMinimumEnclosingCircle2D(obtuse);
    assert.ok(Math.abs(mecObt.radius - 10) < 1e-9);
    assert.ok(Math.abs(mecObt.center[0]) < 1e-9);
    assert.ok(Math.abs(mecObt.center[1]) < 1e-9);
    assert.equal(mecObt.supportPoints.length, 2);
  });
});
