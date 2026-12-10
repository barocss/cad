// #2173 Part 4: Hybrid Constructive+LM GCS Solver, G2 Curvature Continuity & Minimal Conflict IIS Diagnosis.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  solveGcs2D,
  diagnoseMinimalConflictGcs2D,
} from '../dist/index.js';

const close = (a, b, tol = 1e-4) => Math.abs(a - b) <= tol * Math.max(1, Math.abs(b));

test('#2173 hybrid constructive pre-solver places rigid 3-4-5 triangle and H/V chain in 0 LM iterations', () => {
  const sketch = {
    points: [
      { id: 'A', x: 0, y: 0, fixed: true },
      { id: 'B', x: 1, y: 0.5 },       // intentionally poor initial guess
      { id: 'C', x: 1.2, y: 5.5 },     // hint in +Y half-plane
    ],
    lines: [
      { id: 'ab', startPointId: 'A', endPointId: 'B' },
      { id: 'bc', startPointId: 'B', endPointId: 'C' },
      { id: 'ca', startPointId: 'C', endPointId: 'A' },
    ],
    constraints: [
      { id: 'h_ab', kind: 'horizontal', lineId: 'ab' },
      { id: 'len_ab', kind: 'length', lineId: 'ab', value: 4 },
      { id: 'len_ca', kind: 'length', lineId: 'ca', value: 5 },
      { id: 'len_bc', kind: 'length', lineId: 'bc', value: 3 },
    ],
  };

  const res = solveGcs2D(sketch);
  assert.equal(res.converged, true);
  assert.equal(res.status, 'fully-constrained');
  assert.ok((res.constructiveSteps ?? 0) >= 2, `constructive pre-pass placed points (${res.constructiveSteps})`);
  assert.equal(res.iterations, 0, 'solved completely analytically with 0 LM iterations!');

  const B = res.points.find(p => p.id === 'B');
  const C = res.points.find(p => p.id === 'C');
  assert.ok(close(B.x, 4) && close(B.y, 0));
  assert.ok(close(C.x, 4) && close(C.y, 3));
});

test('#2173 G2 curvature-line-spline and curvature-spline-spline constraints converge to exact G2 continuity', () => {
  // Cubic spline [p0, p1, p2, p3] joined to horizontal line (0,0)->(10,0) with G2 zero curvature at start.
  const lineSplineSketch = {
    points: [
      { id: 'l0', x: 0, y: 0, fixed: true },
      { id: 'p0', x: 10, y: 0, fixed: true },
      { id: 'p1', x: 15, y: 2 },   // off-axis -> should snap onto y=0
      { id: 'p2', x: 20, y: -3 },  // off-axis -> should snap onto y=0 for κ(0)=0
      { id: 'p3', x: 30, y: 10, fixed: true },
    ],
    lines: [{ id: 'L1', startPointId: 'l0', endPointId: 'p0' }],
    splines: [{ id: 'S1', controlPointIds: ['p0', 'p1', 'p2', 'p3'] }],
    constraints: [
      { id: 'g2_ls', kind: 'curvature-line-spline', lineId: 'L1', splineId: 'S1', end: 'start' },
    ],
  };

  const r1 = solveGcs2D(lineSplineSketch);
  assert.equal(r1.converged, true);
  const p1 = r1.points.find(p => p.id === 'p1');
  const p2 = r1.points.find(p => p.id === 'p2');
  assert.ok(Math.abs(p1.y) < 1e-5, `p1.y=${p1.y} aligned with horizontal line (G1)`);
  assert.ok(Math.abs(p2.y) < 1e-5, `p2.y=${p2.y} collinear for zero curvature (G2)`);

  // Two cubic splines joined end-to-start at (10, 5) with G2 curvature match.
  const splineSplineSketch = {
    points: [
      { id: 'a0', x: 0, y: 0, fixed: true },
      { id: 'a1', x: 3, y: 4, fixed: true },
      { id: 'a2', x: 7, y: 5, fixed: true },
      { id: 'join', x: 10, y: 5, fixed: true },
      { id: 'b1', x: 13, y: 6.5 },
      { id: 'b2', x: 16, y: 1.5 },
      { id: 'b3', x: 20, y: 0, fixed: true },
    ],
    splines: [
      { id: 'SA', controlPointIds: ['a0', 'a1', 'a2', 'join'] },
      { id: 'SB', controlPointIds: ['join', 'b1', 'b2', 'b3'] },
    ],
    constraints: [
      { id: 'g2_ss', kind: 'curvature-spline-spline', splineA: 'SA', endA: 'end', splineB: 'SB', endB: 'start' },
    ],
  };
  const r2 = solveGcs2D(splineSplineSketch);
  assert.equal(r2.converged, true);
  const get = id => r2.points.find(p => p.id === id);
  const kappa = (q0, q1, q2, sgn) => {
    const d1x = q1.x - q0.x, d1y = q1.y - q0.y;
    const d2x = q2.x - q1.x, d2y = q2.y - q1.y;
    return sgn * (2 / 3) * (d1x * d2y - d1y * d2x) / Math.hypot(d1x, d1y) ** 3;
  };
  const kA = kappa(get('join'), get('a2'), get('a1'), -1);
  const kB = kappa(get('join'), get('b1'), get('b2'), 1);
  assert.ok(close(kA, kB, 1e-4), `G2 curvature match: kA=${kA}, kB=${kB}`);
});

test('#2173 diagnoseMinimalConflictGcs2D isolates the exact Irreducible Inconsistent Subsystem (IIS)', () => {
  // Valid box + one extra innocent length constraint + one direct conflict on line ab (len 10 vs len 20).
  const sketch = {
    points: [
      { id: 'p0', x: 0, y: 0, fixed: true },
      { id: 'p1', x: 10, y: 0 },
      { id: 'p2', x: 10, y: 8 },
      { id: 'p3', x: 0, y: 8 },
    ],
    lines: [
      { id: 'l0', startPointId: 'p0', endPointId: 'p1' },
      { id: 'l1', startPointId: 'p1', endPointId: 'p2' },
      { id: 'l2', startPointId: 'p2', endPointId: 'p3' },
    ],
    constraints: [
      { id: 'h0', kind: 'horizontal', lineId: 'l0' },
      { id: 'v1', kind: 'vertical', lineId: 'l1' },
      { id: 'h2', kind: 'horizontal', lineId: 'l2' },
      { id: 'len_l1', kind: 'length', lineId: 'l1', value: 8 },
      { id: 'len_l0_a', kind: 'length', lineId: 'l0', value: 10 },
      { id: 'len_l0_b', kind: 'length', lineId: 'l0', value: 20 },
    ],
  };

  const report = diagnoseMinimalConflictGcs2D(sketch);
  assert.equal(report.status, 'conflicting');
  assert.deepEqual([...report.minimalConflictingIds].sort(), ['len_l0_a', 'len_l0_b']);
  assert.deepEqual([...report.singleRemovalFixes].sort(), ['len_l0_a', 'len_l0_b']);
});
