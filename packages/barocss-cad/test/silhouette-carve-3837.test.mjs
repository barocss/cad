import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateCurve,
  curveDomain,
  projectedCurveFromViews,
} from '../dist/index.js';

function dist3(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function sampleCurveLength(curve, samples = 200) {
  const [t0, t1] = curveDomain(curve);
  let total = 0;
  let prev = evaluateCurve(curve, t0);
  for (let i = 1; i <= samples; i++) {
    const cur = evaluateCurve(curve, t0 + ((t1 - t0) * i) / samples);
    total += dist3(cur, prev);
    prev = cur;
  }
  return total;
}

test('#3837 phase-shifted closed circles (Front [10,0] x Top [0,10]) produce 2 closed 3D ellipses across UV seam', () => {
  const R = 10;
  const viewA = {
    id: 'front_circle',
    plane: 'front',
    curve: [{ kind: 'arc', start: [R, 0], center: [0, 0], direction: 'ccw' }],
    closed: true,
  };
  const viewB = {
    id: 'top_circle',
    plane: 'top',
    curve: [{ kind: 'arc', start: [0, R], center: [0, 0], direction: 'ccw' }],
    closed: true,
  };

  const res = projectedCurveFromViews(viewA, viewB, { gridSamples: 96, maxControlPoints: 64 });
  assert.equal(res.branches.length, 2, `expected 2 closed branches, got ${res.branches.length}`);
  assert.ok(res.maxProjectionErrorMM < 1e-3, `maxProjectionErrorMM=${res.maxProjectionErrorMM}`);

  // Each intersection branch of two orthogonal radius-R cylinders is an ellipse with semi-axes (R, R*sqrt(2)),
  // whose perimeter is 4 * R*sqrt(2) * E(1/sqrt(2)) ≈ 7.640395578 * R ≈ 76.404 mm (or for circle-circle check exact cylinder membership!).
  // Exact perimeter of ellipse with semi-axes a = R*sqrt(2), b = R:
  // Ramanujan approximation: pi * [3(a+b) - sqrt((3a+b)(a+3b))] ≈ 76.4039 mm for R=10.
  const a = R * Math.SQRT2;
  const b = R;
  const expectedEllipsePerimeter = Math.PI * (3 * (a + b) - Math.sqrt((3 * a + b) * (a + 3 * b)));

  for (let i = 0; i < res.branches.length; i++) {
    const br = res.branches[i];
    assert.equal(br.closed, true, `branch ${i} must be closed across UV seam`);
    const exactLen = sampleCurveLength(br.curve, 256);
    assert.ok(
      Math.abs(exactLen - expectedEllipsePerimeter) < 0.75,
      `branch ${i} length=${exactLen.toFixed(3)} mm vs expected ellipse perimeter ${expectedEllipsePerimeter.toFixed(3)} mm`,
    );

    const [t0, t1] = curveDomain(br.curve);
    const pStart = evaluateCurve(br.curve, t0);
    const pEnd = evaluateCurve(br.curve, t1);
    assert.ok(dist3(pStart, pEnd) < 1e-4, `branch ${i} endpoints must meet cleanly: gap=${dist3(pStart, pEnd)}`);

    // Every point on each 3D branch must lie on BOTH cylinders: x^2+z^2 = R^2 and x^2+y^2 = R^2
    for (let k = 0; k <= 64; k++) {
      const p = evaluateCurve(br.curve, t0 + ((t1 - t0) * k) / 64);
      const rXZ = Math.hypot(p[0], p[2]);
      const rXY = Math.hypot(p[0], p[1]);
      assert.ok(Math.abs(rXZ - R) < 0.08, `branch ${i} off front cylinder: rXZ=${rXZ}`);
      assert.ok(Math.abs(rXY - R) < 0.08, `branch ${i} off top cylinder: rXY=${rXY}`);
    }
  }
});

test('#3837 arbitrary phase shifts, tilted 3D custom frames (SO(3) invariance), and mixed open+closed views work cleanly', () => {
  const R = 10;
  const a = R * Math.SQRT2;
  const b = R;
  const expectedEllipsePerimeter = Math.PI * (3 * (a + b) - Math.sqrt((3 * a + b) * (a + 3 * b)));

  // 1. Irrational phase shifts (37 deg vs 127 deg) on tilted custom orthogonal planes + translation
  const phA = (37 * Math.PI) / 180;
  const phB = (127 * Math.PI) / 180;
  // Orthogonal rotated basis: ex=[0.6,0.8,0], ey=[-0.8,0.6,0], ez=[0,0,1]
  const origin = [25, -18, 40];
  const viewTiltedA = {
    id: 'tilted_a',
    plane: { origin, xAxis: [0.6, 0.8, 0], normal: [-0.8, 0.6, 0] },
    curve: [{ kind: 'arc', start: [R * Math.cos(phA), R * Math.sin(phA)], center: [0, 0], direction: 'ccw' }],
    closed: true,
  };
  const viewTiltedB = {
    id: 'tilted_b',
    plane: { origin, xAxis: [0.6, 0.8, 0], normal: [0, 0, 1] },
    curve: [{ kind: 'arc', start: [R * Math.cos(phB), R * Math.sin(phB)], center: [0, 0], direction: 'ccw' }],
    closed: true,
  };
  const tiltedRes = projectedCurveFromViews(viewTiltedA, viewTiltedB, { gridSamples: 96, maxControlPoints: 64 });
  assert.equal(tiltedRes.branches.length, 2, `tilted phase-shifted circles should yield 2 closed branches, got ${tiltedRes.branches.length}`);
  for (const br of tiltedRes.branches) {
    assert.equal(br.closed, true);
    const L = sampleCurveLength(br.curve, 256);
    assert.ok(Math.abs(L - expectedEllipsePerimeter) < 0.75, `tilted branch L=${L}`);
  }

  // 2. Unequal-radii orthogonal cylinders (R=10 Front x R=6 Top, phase-shifted, even & odd grids) -> 2 clean closed curves, zero stub branches
  for (const [N, ph1, ph2] of [[96, 0, Math.PI / 2], [97, (37 * Math.PI) / 180, (127 * Math.PI) / 180]]) {
    const unequalRes = projectedCurveFromViews(
      {
        id: 'front_r10',
        plane: 'front',
        curve: [{ kind: 'arc', start: [10 * Math.cos(ph1), 10 * Math.sin(ph1)], center: [0, 0], direction: 'ccw' }],
        closed: true,
      },
      {
        id: 'top_r6',
        plane: 'top',
        curve: [{ kind: 'arc', start: [6 * Math.cos(ph2), 6 * Math.sin(ph2)], center: [0, 0], direction: 'ccw' }],
        closed: true,
      },
      { gridSamples: N, maxControlPoints: 64 },
    );
    assert.equal(unequalRes.branches.length, 2, `unequal R=10x6 (N=${N}) must emit exactly 2 closed branches without orphan stubs`);
    assert.ok(unequalRes.maxProjectionErrorMM < 1e-3);
    for (const br of unequalRes.branches) {
      assert.equal(br.closed, true);
      assert.ok(br.lengthMM > 35 && br.lengthMM < 42, `unexpected unequal branch length=${br.lengthMM}`);
    }
  }

  // 3. Mixed closed (Front circle) x open (Top straight line from (-8, -5) to (8, 5)) -> open branches (closed: false)
  const mixedRes = projectedCurveFromViews(
    {
      id: 'closed_front',
      plane: 'front',
      curve: [{ kind: 'arc', start: [10, 0], center: [0, 0], direction: 'ccw' }],
      closed: true,
    },
    {
      id: 'open_top',
      plane: 'top',
      curve: [[-8, -5], [8, 5]],
      closed: false,
    },
    { gridSamples: 64 },
  );
  assert.equal(mixedRes.branches.length, 2, `expected 2 open upper/lower arch branches, got ${mixedRes.branches.length}`);
  for (const br of mixedRes.branches) {
    assert.equal(br.closed, false, 'open view intersection must not falsely wrap closed');
    assert.ok(br.lengthMM > 15);
  }
});
