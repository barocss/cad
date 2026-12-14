import test from 'node:test';
import assert from 'node:assert/strict';

import { constrainedDelaunayUVTriangulation } from '../dist/index.js';

function minTriAngle(pts, tris) {
  let worst = Infinity;
  for (const [i0, i1, i2] of tris) {
    const a = pts[i0], b = pts[i1], c = pts[i2];
    const ab = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const bc = Math.hypot(c[0] - b[0], c[1] - b[1]);
    const ca = Math.hypot(a[0] - c[0], a[1] - c[1]);
    const cA = Math.max(-1, Math.min(1, (ab * ab + ca * ca - bc * bc) / (2 * ab * ca)));
    const cB = Math.max(-1, Math.min(1, (ab * ab + bc * bc - ca * ca) / (2 * ab * bc)));
    const cC = Math.max(-1, Math.min(1, (bc * bc + ca * ca - ab * ab) / (2 * bc * ca)));
    worst = Math.min(worst, Math.acos(cA), Math.acos(cB), Math.acos(cC));
  }
  return worst;
}

test('watertight-cotessellation (#3771): tiny UV domains (L=1e-3, 1e-4) perform scale-invariant Delaunay edge flips and Steiner insertion', () => {
  for (const L of [1e-3, 1e-4]) {
    // Non-Delaunay rhombus: vertices ordered so ear-clipping picks the LONG horizontal diagonal (0 -- 2),
    // which Lawson Delaunay MUST flip to the SHORT vertical diagonal (1 -- 3)!
    const quad = [
      [0, 0],
      [L, -0.25 * L],
      [2 * L, 0],
      [L, 0.25 * L],
    ];
    const noFlip = constrainedDelaunayUVTriangulation(quad, [], { maxFlipPasses: 0 });
    const delaunay = constrainedDelaunayUVTriangulation(quad, []);

    assert.equal(delaunay.boundaryPreserved, true);
    assert.equal(delaunay.triangles.length, 2);

    const angNoFlip = minTriAngle(noFlip.points, noFlip.triangles);
    const angDelaunay = minTriAngle(delaunay.points, delaunay.triangles);

    // If ear-clipping picked the long diagonal, Delaunay must flip it; either way final min angle must be the short-diagonal optimum (~0.4899 rad > 0.245 rad)
    assert.ok(
      angDelaunay > 0.45,
      `L=${L}: expected Delaunay short-diagonal min angle > 0.45 rad (got ${angDelaunay.toFixed(4)}, noFlip=${angNoFlip.toFixed(4)}, flips=${delaunay.flipCount})`,
    );
    if (angNoFlip < 0.35) {
      assert.ok(delaunay.flipCount >= 1, `L=${L}: expected >= 1 Delaunay flip, got ${delaunay.flipCount}`);
    }

    // Also test a 5-point quad with shifted center at (500, 500) + tiny L=1e-4 offset
    const tinyShifted = [
      [500, 500],
      [500 + L, 500 - 0.25 * L],
      [500 + 2 * L, 500],
      [500 + L, 500 + 0.25 * L],
    ];
    const resShifted = constrainedDelaunayUVTriangulation(tinyShifted, []);
    assert.equal(resShifted.boundaryPreserved, true);
    assert.ok(minTriAngle(resShifted.points, resShifted.triangles) > 0.45);
  }

  // Scale-invariant Steiner point insertion on tiny L=1e-6 square
  const epsL = 1e-6;
  const tinySq = [
    [0, 0],
    [epsL, 0],
    [epsL, epsL],
    [0, epsL],
  ];
  const withSteiner = constrainedDelaunayUVTriangulation(tinySq, [], {
    steinerPoints: [[0.25 * epsL, 0.65 * epsL]],
  });
  assert.equal(withSteiner.steinerPointCount, 1, 'interior Steiner point must be accepted at L=1e-6');
  assert.equal(withSteiner.triangles.length, 4);
  assert.equal(withSteiner.boundaryPreserved, true);
});

test('watertight-cotessellation (#3771): large shifted cocircular quad (base=1000, R=1000) performs zero spurious rounding flips', () => {
  const base = 1000;
  const R = 1000;
  const angles = [0.1, 1.2, 2.7, 4.5];
  const cocircular = angles.map(th => [base + R * Math.cos(th), base + R * Math.sin(th)]);

  const res = constrainedDelaunayUVTriangulation(cocircular, []);
  assert.equal(res.boundaryPreserved, true);
  assert.equal(res.triangles.length, 2);
  assert.equal(
    res.flipCount,
    0,
    `cocircular quad at base=${base}, R=${R} must not trigger spurious rounding flips (got flipCount=${res.flipCount})`,
  );
});
