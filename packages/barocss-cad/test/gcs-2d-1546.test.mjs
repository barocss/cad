// #1546: 2D Geometric Constraint Solver (GCS) — analytic LM, tangency/symmetry/midpoint,
// connected-component decomposition, soft-drag solving, and DOF / redundant / conflict diagnostics.
import test from 'node:test';
import assert from 'node:assert/strict';
import { solveGcs2D, decomposeGcsComponents } from '../dist/index.js';

const byId = (arr, id) => arr.find(x => x.id === id);

test('#1546 fully-constrained symmetric bracket profile with parallel, perpendicular, midpoint & symmetry', () => {
  const res = solveGcs2D({
    points: [
      { id: 'p0', x: 0, y: 0, fixed: true },
      { id: 'p1', x: 18, y: 1 },
      { id: 'p2', x: 19, y: 11 },
      { id: 'p3', x: -1, y: 9 },
      { id: 'pm', x: 9, y: 0.5 },
      { id: 'a0', x: 10, y: -5, fixed: true },
      { id: 'a1', x: 10, y: 15, fixed: true },
      { id: 's0', x: 3, y: 5 },
      { id: 's1', x: 16, y: 6 },
    ],
    lines: [
      { id: 'bot', startPointId: 'p0', endPointId: 'p1' },
      { id: 'right', startPointId: 'p1', endPointId: 'p2' },
      { id: 'top', startPointId: 'p2', endPointId: 'p3' },
      { id: 'left', startPointId: 'p3', endPointId: 'p0' },
      { id: 'axis', startPointId: 'a0', endPointId: 'a1' },
    ],
    constraints: [
      { id: 'c_bot_h', kind: 'horizontal', lineId: 'bot' },
      { id: 'c_bot_len', kind: 'length', lineId: 'bot', value: 20 },
      { id: 'c_right_perp', kind: 'perpendicular', lineA: 'bot', lineB: 'right' },
      { id: 'c_right_len', kind: 'length', lineId: 'right', value: 10 },
      { id: 'c_top_par', kind: 'parallel', lineA: 'bot', lineB: 'top' },
      { id: 'c_left_par', kind: 'parallel', lineA: 'right', lineB: 'left' },
      { id: 'c_mid', kind: 'midpoint', pointId: 'pm', lineId: 'bot' },
      { id: 'c_s0_fix', kind: 'fixed', pointId: 's0', x: 4, y: 5 },
      { id: 'c_sym', kind: 'symmetric', pointA: 's0', pointB: 's1', axisLineId: 'axis' },
    ],
  });

  assert.equal(res.converged, true);
  assert.equal(res.status, 'fully-constrained');
  assert.equal(res.dof, 0);
  assert.ok(res.maxResidual <= 1e-7);

  const p2 = byId(res.points, 'p2');
  const pm = byId(res.points, 'pm');
  const s1 = byId(res.points, 's1');
  assert.ok(Math.abs(p2.x - 20) < 1e-6 && Math.abs(p2.y - 10) < 1e-6);
  assert.ok(Math.abs(pm.x - 10) < 1e-6 && Math.abs(pm.y - 0) < 1e-6);
  assert.ok(Math.abs(s1.x - 16) < 1e-6 && Math.abs(s1.y - 5) < 1e-6);
});

test('#1546 circle tangency (line-circle + external & internal circle-circle), concentric & equal-radius', () => {
  const res = solveGcs2D({
    points: [
      { id: 'l0', x: 0, y: 0, fixed: true },
      { id: 'l1', x: 30, y: 0, fixed: true },
      { id: 'c1p', x: 10, y: 4 },
      { id: 'c2p', x: 19, y: 4 },
      { id: 'c3p', x: 10.2, y: 5.1 },
    ],
    lines: [{ id: 'base', startPointId: 'l0', endPointId: 'l1' }],
    circles: [
      { id: 'c1', centerPointId: 'c1p', radius: 4.5 },
      { id: 'c2', centerPointId: 'c2p', radius: 4.2 },
      { id: 'c3', centerPointId: 'c3p', radius: 2.0 },
    ],
    constraints: [
      { id: 'r1', kind: 'radius', circleId: 'c1', value: 5 },
      { id: 'eqr', kind: 'equal-radius', circleA: 'c1', circleB: 'c2' },
      { id: 'r3', kind: 'radius', circleId: 'c3', value: 2 },
      { id: 't1', kind: 'tangent-line-circle', lineId: 'base', circleId: 'c1' },
      { id: 't2', kind: 'tangent-line-circle', lineId: 'base', circleId: 'c2' },
      { id: 'tcc', kind: 'tangent-circle-circle', circleA: 'c1', circleB: 'c2', mode: 'external' },
      { id: 'conc', kind: 'concentric', circleA: 'c1', circleB: 'c3' },
      { id: 'fixX1', kind: 'distance', pointA: 'l0', pointB: 'c1p', value: Math.hypot(10, 5) },
    ],
  });

  assert.equal(res.converged, true);
  assert.ok(res.maxResidual <= 1e-7);
  const c1 = byId(res.circles, 'c1'), c2 = byId(res.circles, 'c2');
  const p1 = byId(res.points, 'c1p'), p2 = byId(res.points, 'c2p'), p3 = byId(res.points, 'c3p');
  assert.ok(Math.abs(c1.radius - 5) < 1e-6);
  assert.ok(Math.abs(c2.radius - 5) < 1e-6);
  assert.ok(Math.abs(p1.y - 5) < 1e-6);
  assert.ok(Math.abs(p2.y - 5) < 1e-6);
  assert.ok(Math.abs(Math.hypot(p2.x - p1.x, p2.y - p1.y) - 10) < 1e-6);
  assert.ok(Math.hypot(p3.x - p1.x, p3.y - p1.y) < 1e-6);
});

test('#1546 interactive soft-drag moves under-constrained crank smoothly while preserving hard constraints', () => {
  const res = solveGcs2D(
    {
      points: [
        { id: 'o', x: 0, y: 0, fixed: true },
        { id: 'p', x: 10, y: 0 },
      ],
      constraints: [
        { id: 'arm', kind: 'distance', pointA: 'o', pointB: 'p', value: 10 },
      ],
    },
    { drag: [{ pointId: 'p', x: 0, y: 12, weight: 1e-2 }] },
  );

  assert.equal(res.converged, true);
  assert.equal(res.status, 'under-constrained');
  assert.equal(res.dof, 1);
  assert.deepEqual(res.underConstrainedPointIds, ['p']);
  const p = byId(res.points, 'p');
  assert.ok(Math.abs(Math.hypot(p.x, p.y) - 10) < 1e-6, 'hard radius constraint preserved');
  assert.ok(p.y > 9.9, `dragged smoothly toward +Y (got y=${p.y})`);
});

test('#1546 connected-component decomposition splits independent sketch clusters', () => {
  const sketch = {
    points: [
      { id: 'a0', x: 0, y: 0, fixed: true },
      { id: 'a1', x: 4, y: 1 },
      { id: 'b0', x: 50, y: 0, fixed: true },
      { id: 'b1', x: 54, y: 1 },
    ],
    lines: [
      { id: 'la', startPointId: 'a0', endPointId: 'a1' },
      { id: 'lb', startPointId: 'b0', endPointId: 'b1' },
    ],
    constraints: [
      { id: 'ca_h', kind: 'horizontal', lineId: 'la' },
      { id: 'ca_l', kind: 'length', lineId: 'la', value: 10 },
      { id: 'cb_h', kind: 'horizontal', lineId: 'lb' },
      { id: 'cb_l', kind: 'length', lineId: 'lb', value: 15 },
    ],
  };
  const decomp = decomposeGcsComponents(sketch);
  assert.equal(decomp.componentCount, 2);
  const res = solveGcs2D(sketch);
  assert.equal(res.converged, true);
  assert.equal(res.componentCount, 2);
  assert.equal(res.status, 'fully-constrained');
});

test('#1546 diagnostics distinguish over-constrained (redundant) vs conflicting constraints', () => {
  // 1. Redundant (consistent duplicate constraint)
  const redundant = solveGcs2D({
    points: [
      { id: 'p0', x: 0, y: 0, fixed: true },
      { id: 'p1', x: 9, y: 0.2 },
    ],
    lines: [{ id: 'l0', startPointId: 'p0', endPointId: 'p1' }],
    constraints: [
      { id: 'h1', kind: 'horizontal', lineId: 'l0' },
      { id: 'len1', kind: 'length', lineId: 'l0', value: 10 },
      { id: 'len_dup', kind: 'distance', pointA: 'p0', pointB: 'p1', value: 10 },
    ],
  });
  assert.equal(redundant.converged, true);
  assert.equal(redundant.status, 'over-constrained');
  assert.ok(redundant.redundantConstraintIds.length >= 1);

  // 2. Conflicting (contradictory lengths 10 vs 20)
  const conflicting = solveGcs2D({
    points: [
      { id: 'p0', x: 0, y: 0, fixed: true },
      { id: 'p1', x: 10, y: 0 },
    ],
    lines: [{ id: 'l0', startPointId: 'p0', endPointId: 'p1' }],
    constraints: [
      { id: 'h1', kind: 'horizontal', lineId: 'l0' },
      { id: 'len10', kind: 'length', lineId: 'l0', value: 10 },
      { id: 'len20', kind: 'length', lineId: 'l0', value: 20 },
    ],
  });
  assert.equal(conflicting.converged, false);
  assert.equal(conflicting.status, 'conflicting');
  assert.ok(conflicting.conflictingConstraintIds.includes('len10') || conflicting.conflictingConstraintIds.includes('len20'));
});
