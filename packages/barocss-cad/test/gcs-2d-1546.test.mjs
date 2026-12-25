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

test('#1546 Phase 2: trimmed arc tangency (tangent-line-arc, tangent-arc-arc, arc-radius)', () => {
  // Horizontal line from (0, 0) to (10, 0) tangent to a trimmed arc of radius 5 centered at (10, 5)
  const res = solveGcs2D({
    points: [
      { id: 'p0', x: 0, y: 0, fixed: true },
      { id: 'p1', x: 10, y: 0.4 },
      { id: 'p2', x: 14.5, y: 5.5 },
      { id: 'ac0', x: 9.8, y: 4.7 },
    ],
    lines: [{ id: 'l0', startPointId: 'p0', endPointId: 'p1' }],
    arcs: [{ id: 'a0', centerPointId: 'ac0', startPointId: 'p1', endPointId: 'p2', radius: 4.5 }],
    constraints: [
      { id: 'h0', kind: 'horizontal', lineId: 'l0' },
      { id: 'len0', kind: 'length', lineId: 'l0', value: 10 },
      { id: 'ar0', kind: 'arc-radius', arcId: 'a0', value: 5 },
      { id: 'tla', kind: 'tangent-line-arc', lineId: 'l0', arcId: 'a0' },
    ],
  });
  assert.equal(res.converged, true, `maxResidual=${res.maxResidual}`);
  const p = Object.fromEntries(res.points.map(pt => [pt.id, pt]));
  assert.ok(Math.abs(p.p1.x - 10) < 1e-6 && Math.abs(p.p1.y) < 1e-6);
  assert.ok(Math.abs(Math.hypot(p.p1.x - p.ac0.x, p.p1.y - p.ac0.y) - 5) < 1e-6);
  assert.ok(Math.abs(Math.hypot(p.p2.x - p.ac0.x, p.p2.y - p.ac0.y) - 5) < 1e-6);
  assert.ok(Math.abs(Math.abs(p.ac0.y) - 5) < 1e-6);
  assert.ok(Math.abs(res.arcs[0].radius - 5) < 1e-6);

  // Two externally tangent trimmed arcs (R1=4, R2=6 -> center distance = 10)
  const arcPair = solveGcs2D({
    points: [
      { id: 'c1', x: 0, y: 0, fixed: true },
      { id: 's1', x: 0, y: 4, fixed: true },
      { id: 'e1', x: 3.8, y: 0.3 },
      { id: 'c2', x: 11, y: 0.2 },
      { id: 'e2', x: 16.5, y: 0.5 },
    ],
    arcs: [
      { id: 'a1', centerPointId: 'c1', startPointId: 's1', endPointId: 'e1', radius: 4, fixedRadius: true },
      { id: 'a2', centerPointId: 'c2', startPointId: 'e1', endPointId: 'e2', radius: 6, fixedRadius: true },
    ],
    constraints: [
      { id: 'taa', kind: 'tangent-arc-arc', arcA: 'a1', arcB: 'a2', mode: 'external' },
    ],
  });
  assert.equal(arcPair.converged, true, `arcPair maxResidual=${arcPair.maxResidual}`);
  const ap = Object.fromEntries(arcPair.points.map(pt => [pt.id, pt]));
  assert.ok(Math.abs(Math.hypot(ap.c2.x - ap.c1.x, ap.c2.y - ap.c1.y) - 10) < 1e-6);
});

test('#1546 Phase 2: cubic spline tangency (tangent-line-spline & tangent-spline-spline)', () => {
  const res = solveGcs2D({
    points: [
      { id: 'l0', x: 0, y: 0, fixed: true },
      { id: 'l1', x: 10, y: 0, fixed: true },
      { id: 's1_p1', x: 15, y: 2.5 },
      { id: 's1_p2', x: 20, y: 8 },
      { id: 's1_p3', x: 25, y: 10, fixed: true },
      { id: 's2_p1', x: 30, y: 14 },
      { id: 's2_p2', x: 35, y: 12, fixed: true },
      { id: 's2_p3', x: 40, y: 10, fixed: true },
    ],
    lines: [{ id: 'base', startPointId: 'l0', endPointId: 'l1' }],
    splines: [
      { id: 'sp1', controlPointIds: ['l1', 's1_p1', 's1_p2', 's1_p3'] },
      { id: 'sp2', controlPointIds: ['s1_p3', 's2_p1', 's2_p2', 's2_p3'] },
    ],
    constraints: [
      { id: 'tls', kind: 'tangent-line-spline', lineId: 'base', splineId: 'sp1', end: 'start' },
      { id: 'tss', kind: 'tangent-spline-spline', splineA: 'sp1', endA: 'end', splineB: 'sp2', endB: 'start' },
    ],
  });
  assert.equal(res.converged, true, `spline maxResidual=${res.maxResidual}`);
  const p = Object.fromEntries(res.points.map(pt => [pt.id, pt]));
  // Start handle of sp1 must be collinear with horizontal base line (y === 0)
  assert.ok(Math.abs(p.s1_p1.y) < 1e-6, `expected s1_p1.y ~ 0, got ${p.s1_p1.y}`);
  // Joint tangents at s1_p3 must be collinear
  const t1x = p.s1_p3.x - p.s1_p2.x, t1y = p.s1_p3.y - p.s1_p2.y;
  const t2x = p.s2_p1.x - p.s1_p3.x, t2y = p.s2_p1.y - p.s1_p3.y;
  const crossNorm = Math.abs(t1x * t2y - t1y * t2x) / (Math.hypot(t1x, t1y) * Math.hypot(t2x, t2y));
  assert.ok(crossNorm < 1e-6, `expected G1 spline-spline tangency, got cross=${crossNorm}`);
});

test('#1546 Phase 2: 60fps interactive soft-drag performance budget (<16.6ms/frame across 60 frames)', () => {
  let sketch = {
    points: [
      { id: 'p0', x: 0, y: 0, fixed: true },
      { id: 'p1', x: 20, y: 0 },
      { id: 'p2', x: 20, y: 12 },
      { id: 'p3', x: 0, y: 12 },
      { id: 'ac', x: 20, y: 6 },
      { id: 'sp1', x: 5, y: 15 },
      { id: 'sp2', x: 15, y: 15 },
    ],
    lines: [
      { id: 'bot', startPointId: 'p0', endPointId: 'p1' },
      { id: 'left', startPointId: 'p3', endPointId: 'p0' },
    ],
    arcs: [
      { id: 'rightArc', centerPointId: 'ac', startPointId: 'p1', endPointId: 'p2', radius: 6 },
    ],
    splines: [
      { id: 'topSp', controlPointIds: ['p3', 'sp1', 'sp2', 'p2'] },
    ],
    constraints: [
      { id: 'h_bot', kind: 'horizontal', lineId: 'bot' },
      { id: 'v_left', kind: 'vertical', lineId: 'left' },
      { id: 't_bot_arc', kind: 'tangent-line-arc', lineId: 'bot', arcId: 'rightArc' },
      { id: 'r_arc', kind: 'arc-radius', arcId: 'rightArc', value: 6 },
    ],
  };

  const t0 = performance.now();
  for (let frame = 0; frame < 60; frame++) {
    const targetX = 20 + 6 * Math.sin((frame / 60) * Math.PI * 2);
    const res = solveGcs2D(sketch, {
      drag: [{ pointId: 'p1', x: targetX, y: 0, weight: 1e-2 }],
    });
    assert.equal(res.converged, true, `frame ${frame} failed: maxResidual=${res.maxResidual}`);
    sketch = { ...sketch, points: res.points, arcs: res.arcs };
  }
  const avgMs = (performance.now() - t0) / 60;
  assert.ok(avgMs < 16.6, `expected 60fps interactive drag (<16.6ms/frame), got ${avgMs.toFixed(2)}ms/frame`);
});

test('#5341 solveGcs2D recovers constrained 40x25 rectangle across large drag perturbations (±30mm & ±100mm)', () => {
  const makeRect = (dx, dy) => ({
    points: [
      { id: 'p0', x: 0, y: 0, fixed: true },
      { id: 'p1', x: 40 + dx, y: dy },
      { id: 'p2', x: 40 - dy, y: 25 + dx * 0.5 },
      { id: 'p3', x: dx * 0.3, y: 25 + dy },
    ],
    lines: [
      { id: 'l0', startPointId: 'p0', endPointId: 'p1' },
      { id: 'l1', startPointId: 'p1', endPointId: 'p2' },
      { id: 'l2', startPointId: 'p2', endPointId: 'p3' },
      { id: 'l3', startPointId: 'p3', endPointId: 'p0' },
    ],
    constraints: [
      { id: 'c0', kind: 'horizontal', lineId: 'l0' },
      { id: 'c1', kind: 'horizontal', lineId: 'l2' },
      { id: 'c2', kind: 'vertical', lineId: 'l1' },
      { id: 'c3', kind: 'vertical', lineId: 'l3' },
      { id: 'c4', kind: 'length', lineId: 'l0', value: 40 },
      { id: 'c5', kind: 'length', lineId: 'l1', value: 25 },
    ],
  });

  // Exact issue repro
  const exact = solveGcs2D(makeRect(-9.1, 25.6));
  assert.equal(exact.converged, true);
  assert.equal(exact.status, 'fully-constrained');
  assert.equal(exact.dof, 0);
  assert.ok(exact.maxResidual < 1e-7, `maxResidual=${exact.maxResidual}`);

  // 25/25 at ±30mm and 25/25 at ±100mm
  for (const amp of [30, 100]) {
    for (let i = 0; i < 25; i++) {
      const dx = Math.sin(i * 1.7 + 0.3) * amp;
      const dy = Math.cos(i * 2.3 + 0.7) * amp;
      const r = solveGcs2D(makeRect(dx, dy));
      assert.equal(r.converged, true, `amp=${amp} i=${i} failed: status=${r.status} maxRes=${r.maxResidual}`);
      assert.equal(r.status, 'fully-constrained');
      assert.equal(r.dof, 0);
      assert.ok(r.maxResidual < 1e-7);
    }
  }

  // Genuine geometric conflict still reports status='conflicting'
  const conflict = solveGcs2D({
    ...makeRect(-9.1, 25.6),
    constraints: [
      ...makeRect(-9.1, 25.6).constraints,
      { id: 'c_bad', kind: 'length', lineId: 'l2', value: 55 },
    ],
  });
  assert.equal(conflict.converged, false);
  assert.equal(conflict.status, 'conflicting');
});

test('#5323 solveGcs2D DOF accuracy for 2 radius-constrained circles and duplicate horizontal constraints', () => {
  // Case A: 2 circles with only radii constrained -> centers (x1,y1),(x2,y2) are free => DOF = 4
  const twoCircles = solveGcs2D({
    points: [
      { id: 'c0', x: -20, y: 20 },
      { id: 'c1', x: -10, y: 20 },
    ],
    circles: [
      { id: 'cir0', centerPointId: 'c0', radius: 10 },
      { id: 'cir1', centerPointId: 'c1', radius: 10 },
    ],
    constraints: [
      { id: 'r0', kind: 'radius', circleId: 'cir0', value: 10 },
      { id: 'r1', kind: 'radius', circleId: 'cir1', value: 10 },
    ],
  });
  assert.equal(twoCircles.converged, true);
  assert.equal(twoCircles.unknownCount, 6);
  assert.equal(twoCircles.rank, 2);
  assert.equal(twoCircles.dof, 4);
  assert.equal(twoCircles.status, 'under-constrained');
  assert.deepEqual(twoCircles.redundantConstraintIds, []);

  // Case B: duplicate horizontal constraint must NOT double-subtract DOF (stays 3, not 2) and reports redundant
  const baseLine = {
    points: [
      { id: 'p0', x: 0, y: 0 },
      { id: 'p1', x: 20, y: 0 },
    ],
    lines: [{ id: 'l0', startPointId: 'p0', endPointId: 'p1' }],
  };
  const singleH = solveGcs2D({ ...baseLine, constraints: [{ id: 'h0', kind: 'horizontal', lineId: 'l0' }] });
  assert.equal(singleH.dof, 3);
  assert.equal(singleH.rank, 1);
  assert.deepEqual(singleH.redundantConstraintIds, []);

  const dupH = solveGcs2D({
    ...baseLine,
    constraints: [
      { id: 'h0', kind: 'horizontal', lineId: 'l0' },
      { id: 'h1', kind: 'horizontal', lineId: 'l0' },
    ],
  });
  assert.equal(dupH.converged, true);
  assert.equal(dupH.dof, 3, 'duplicate horizontal must not double-subtract DOF');
  assert.equal(dupH.rank, 1);
  assert.equal(dupH.status, 'over-constrained');
  assert.equal(dupH.redundantConstraintIds.length, 1);

  // Case C: fully-fixed line (0 free vars) + horizontal constraint reports redundant
  const fixedLine = solveGcs2D({
    points: [
      { id: 'p0', x: 0, y: 0, fixed: true },
      { id: 'p1', x: 20, y: 0, fixed: true },
    ],
    lines: [{ id: 'l0', startPointId: 'p0', endPointId: 'p1' }],
    constraints: [{ id: 'h0', kind: 'horizontal', lineId: 'l0' }],
  });
  assert.equal(fixedLine.dof, 0);
  assert.equal(fixedLine.status, 'over-constrained');
  assert.deepEqual(fixedLine.redundantConstraintIds, ['h0']);
});

test('#5477 solveGcs2D preserves concentric + tangent-line-circle + parallel + perpendicular + equal-length across Ø30 -> Ø5 -> Ø200 -> Ø20 mm sweep', () => {
  const fixedIds = new Set(['l1_a', 'l2_a', 'l3_a']);
  const makeSketch = (r1, prev) => ({
    points: prev
      ? prev.points.map(p => (fixedIds.has(p.id) ? { ...p, fixed: true } : { ...p }))
      : [
          { id: 'c1_c', x: 0, y: 0 },
          { id: 'c2_c', x: 27.9, y: 17.3 },
          { id: 'l1_a', x: -14.65, y: 25, fixed: true },
          { id: 'l1_b', x: 14.65, y: 25 },
          { id: 'l2_a', x: -10, y: -25, fixed: true },
          { id: 'l2_b', x: 15, y: -35 },
          { id: 'l3_a', x: 35, y: -10, fixed: true },
          { id: 'l3_b', x: 45, y: 20 },
        ],
    lines: [
      { id: 'l1', startPointId: 'l1_a', endPointId: 'l1_b' },
      { id: 'l2', startPointId: 'l2_a', endPointId: 'l2_b' },
      { id: 'l3', startPointId: 'l3_a', endPointId: 'l3_b' },
    ],
    circles: prev
      ? prev.circles.map(c => ({ ...c }))
      : [
          { id: 'c1', centerPointId: 'c1_c', radius: 15 },
          { id: 'c2', centerPointId: 'c2_c', radius: 8 },
        ],
    constraints: [
      { id: 'h1', kind: 'horizontal', lineId: 'l1' },
      { id: 'len1', kind: 'length', lineId: 'l1', value: 29.3 },
      { id: 'conc', kind: 'concentric', circleA: 'c1', circleB: 'c2' },
      { id: 'tan', kind: 'tangent-line-circle', lineId: 'l1', circleId: 'c1' },
      { id: 'par', kind: 'parallel', lineA: 'l1', lineB: 'l2' },
      { id: 'perp', kind: 'perpendicular', lineA: 'l1', lineB: 'l3' },
      { id: 'eq', kind: 'equal-length', lineA: 'l1', lineB: 'l2' },
      { id: 'r1', kind: 'radius', circleId: 'c1', value: r1 },
      { id: 'r2', kind: 'radius', circleId: 'c2', value: 8 },
    ],
  });

  let prev = null;
  for (const r1 of [15, 2.5, 100, 10]) {
    const res = solveGcs2D(makeSketch(r1, prev));
    assert.equal(res.converged, true, `r1=${r1} failed: status=${res.status} maxRes=${res.maxResidual}`);
    assert.ok(res.maxResidual < 1e-6, `r1=${r1} maxRes=${res.maxResidual}`);
    const pt = id => res.points.find(p => p.id === id);
    const c1c = pt('c1_c');
    const c2c = pt('c2_c');
    const l1a = pt('l1_a');
    const l2a = pt('l2_a');
    const l2b = pt('l2_b');
    const l3a = pt('l3_a');
    const l3b = pt('l3_b');
    const c1 = res.circles.find(c => c.id === 'c1');
    const c2 = res.circles.find(c => c.id === 'c2');

    assert.ok(Math.hypot(c1c.x - c2c.x, c1c.y - c2c.y) < 1e-5, `r1=${r1}: concentricity broke`);
    assert.ok(Math.abs(Math.abs(c1c.y - l1a.y) - r1) < 1e-5, `r1=${r1}: tangency broke`);
    assert.ok(Math.abs(c1.radius - r1) < 1e-5, `r1=${r1}: c1 radius=${c1.radius}`);
    assert.ok(Math.abs(c2.radius - 8) < 1e-5, `r1=${r1}: c2 radius=${c2.radius}`);
    assert.ok(Math.abs(l2b.y - l2a.y) < 1e-5, `r1=${r1}: L1 || L2 broke (dy=${l2b.y - l2a.y})`);
    assert.ok(Math.abs(Math.hypot(l2b.x - l2a.x, l2b.y - l2a.y) - 29.3) < 1e-5, `r1=${r1}: |L1| == |L2| broke`);
    assert.ok(Math.abs(l3b.x - l3a.x) < 1e-5, `r1=${r1}: L1 ⊥ L3 broke (dx=${l3b.x - l3a.x})`);

    prev = res;
  }
});
