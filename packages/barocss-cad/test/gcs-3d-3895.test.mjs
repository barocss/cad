import test from 'node:test';
import assert from 'node:assert/strict';
import {
  decomposeGcs3DComponents,
  solveGcs3D,
} from '../dist/index.js';

function dist3(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

function byId(result) {
  return new Map(result.points.map(p => [p.id, p]));
}

test('#3895 [1]: along_axis, on_plane, length3d, dx3d/dy3d/dz3d, point_plane_distance, angle_line_plane & angle_line_line converge <= 1e-6', () => {
  const xyPlane = { origin: [0, 0, 0], normal: [0, 0, 1] };
  const sketch = {
    points: [
      { id: 'p0', x: 0, y: 0, z: 0, fixed: true },
      { id: 'p1', x: 12, y: 3, z: -2 }, // should move to (20, 0, 0) via along_axis X + length3d 20
      { id: 'p2', x: 18, y: 12, z: 4 }, // on XY plane, dy3d = 15 from p1, perp to L01 -> (20, 15, 0)
      { id: 'p3', x: 20, y: 15, z: 18 }, // above p2: point_plane_distance 25 from XY, dx3d=0, dy3d=0 -> (20, 15, 25)
      { id: 'p4', x: 35, y: 15, z: 38 }, // from p3: angle_line_plane 30 deg above XY, length 20, dy3d=0
    ],
    lines: [
      { id: 'l01', startPointId: 'p0', endPointId: 'p1' },
      { id: 'l12', startPointId: 'p1', endPointId: 'p2' },
      { id: 'l23', startPointId: 'p2', endPointId: 'p3' },
      { id: 'l34', startPointId: 'p3', endPointId: 'p4' },
    ],
    constraints: [
      { id: 'c_ax', kind: 'along_axis', lineId: 'l01', axis: 'x' },
      { id: 'c_l01', kind: 'length3d', lineId: 'l01', value: 20 },
      { id: 'c_p2_pl', kind: 'on_plane', pointId: 'p2', plane: xyPlane },
      { id: 'c_perp', kind: 'perpendicular', lineA: 'l01', lineB: 'l12' },
      { id: 'c_dy12', kind: 'dy3d', pointA: 'p1', pointB: 'p2', value: 15 },
      { id: 'c_p3_z', kind: 'point_plane_distance', pointId: 'p3', plane: xyPlane, value: 25 },
      { id: 'c_p3_ax', kind: 'along_axis', lineId: 'l23', axis: 'z' },
      { id: 'c_p4_ang', kind: 'angle_line_plane', lineId: 'l34', plane: xyPlane, valueDeg: 30 },
      { id: 'c_p4_len', kind: 'length3d', lineId: 'l34', value: 20 },
      { id: 'c_p4_dy', kind: 'dy3d', pointA: 'p3', pointB: 'p4', value: 0 },
    ],
  };

  const res = solveGcs3D(sketch);
  assert.equal(res.converged, true);
  assert.equal(res.status, 'fully-constrained');
  assert.equal(res.diagnosticCode, 'GCS3D_OK');
  assert.equal(res.dof, 0);
  assert.ok(res.maxResidual <= 1e-6, `maxResidual=${res.maxResidual}`);

  const pts = byId(res);
  assert.ok(Math.abs(pts.get('p1').x - 20) < 1e-6);
  assert.ok(Math.abs(pts.get('p1').y) < 1e-6);
  assert.ok(Math.abs(pts.get('p1').z) < 1e-6);

  assert.ok(Math.abs(pts.get('p2').x - 20) < 1e-6);
  assert.ok(Math.abs(pts.get('p2').y - 15) < 1e-6);
  assert.ok(Math.abs(pts.get('p2').z) < 1e-6);

  assert.ok(Math.abs(pts.get('p3').x - 20) < 1e-6);
  assert.ok(Math.abs(pts.get('p3').y - 15) < 1e-6);
  assert.ok(Math.abs(pts.get('p3').z - 25) < 1e-6);

  // p4 is 20mm from p3 at +30 deg elevation in XZ plane -> dz = +10, dx = +10*sqrt(3)
  assert.ok(Math.abs(pts.get('p4').z - 35) < 1e-6);
  assert.ok(Math.abs(pts.get('p4').x - (20 + 10 * Math.sqrt(3))) < 1e-5);
  assert.ok(Math.abs(pts.get('p4').y - 15) < 1e-6);

  // Also verify angle_line_line (60 deg between two 3D lines in space)
  const angRes = solveGcs3D({
    points: [
      { id: 'a0', x: 0, y: 0, z: 0, fixed: true },
      { id: 'a1', x: 10, y: 0, z: 0, fixed: true },
      { id: 'b1', x: 6, y: 6, z: 3 },
    ],
    lines: [
      { id: 'la', startPointId: 'a0', endPointId: 'a1' },
      { id: 'lb', startPointId: 'a0', endPointId: 'b1' },
    ],
    constraints: [
      { id: 'c_ang', kind: 'angle_line_line', lineA: 'la', lineB: 'lb', valueDeg: 60 },
      { id: 'c_len', kind: 'length3d', lineId: 'lb', value: 10 },
      { id: 'c_z', kind: 'dz3d', pointA: 'a0', pointB: 'b1', value: 0 },
    ],
  });
  assert.equal(angRes.converged, true);
  assert.equal(angRes.dof, 0);
  const b1 = byId(angRes).get('b1');
  assert.ok(Math.abs(b1.x - 5) < 1e-6);
  assert.ok(Math.abs(b1.y - 5 * Math.sqrt(3)) < 1e-5);
  assert.ok(Math.abs(b1.z) < 1e-6);
});

test('#3895 [2]: parallel, equal, collinear, coincident, distance3d, arc3d_radius & tangent converge <= 1e-6', () => {
  // Parallel + equal + collinear + coincident
  const res1 = solveGcs3D({
    points: [
      { id: 'a0', x: 0, y: 0, z: 0, fixed: true },
      { id: 'a1', x: 10, y: 0, z: 10, fixed: true },
      { id: 'b0', x: 0, y: 20, z: 0, fixed: true },
      { id: 'b1', x: 8, y: 22, z: 12 },
      { id: 'c0', x: 11, y: 2, z: 9 },
      { id: 'c1', x: 19, y: 1, z: 21 },
    ],
    lines: [
      { id: 'la', startPointId: 'a0', endPointId: 'a1' },
      { id: 'lb', startPointId: 'b0', endPointId: 'b1' },
      { id: 'lc', startPointId: 'c0', endPointId: 'c1' },
    ],
    constraints: [
      { id: 'par', kind: 'parallel', lineA: 'la', lineB: 'lb' },
      { id: 'eq', kind: 'equal', lineA: 'la', lineB: 'lb' },
      { id: 'coinc', kind: 'coincident', pointA: 'a1', pointB: 'c0' },
      { id: 'coll', kind: 'collinear', lineA: 'la', lineB: 'lc' },
      { id: 'd_c', kind: 'distance3d', pointA: 'c0', pointB: 'c1', value: Math.hypot(10, 0, 10) },
    ],
  });
  assert.equal(res1.converged, true);
  assert.ok(res1.maxResidual <= 1e-6);
  const p1 = byId(res1);
  assert.ok(dist3(p1.get('b1'), { x: 10, y: 20, z: 10 }) < 1e-5);
  assert.ok(dist3(p1.get('c0'), { x: 10, y: 0, z: 10 }) < 1e-6);
  assert.ok(dist3(p1.get('c1'), { x: 20, y: 0, z: 20 }) < 1e-5);

  // 3D Arc radius + line-arc3d tangency in XZ plane (exact 3-4-5 circle: chord 20, R=12.5 -> sagitta z=5, center=(10,0,-7.5))
  const arcRes = solveGcs3D({
    points: [
      { id: 's', x: 0, y: 0, z: 0, fixed: true },
      { id: 'm', x: 10, y: 1, z: 6.5 },
      { id: 'e', x: 20, y: 0, z: 0, fixed: true },
      { id: 't', x: -5, y: 2, z: -9 },
    ],
    lines: [
      { id: 'ltan', startPointId: 't', endPointId: 's' },
    ],
    arcs: [
      { id: 'arc1', startPointId: 's', throughPointId: 'm', endPointId: 'e' },
    ],
    constraints: [
      { id: 'm_pl', kind: 'on_plane', pointId: 'm', plane: { origin: [0, 0, 0], normal: [0, 1, 0] } },
      { id: 'm_dx', kind: 'dx3d', pointA: 's', pointB: 'm', value: 10 },
      { id: 'arc_r', kind: 'arc3d_radius', arcId: 'arc1', value: 12.5 },
      { id: 'tan', kind: 'tangent', lineId: 'ltan', arcId: 'arc1', end: 'start' },
      { id: 't_len', kind: 'length3d', lineId: 'ltan', value: 10 },
    ],
  });
  assert.equal(arcRes.converged, true);
  assert.ok(arcRes.maxResidual <= 1e-6);
  const pa = byId(arcRes);
  // Circle R=12.5 from (0,0,0) to (20,0,0) in XZ plane has apex m = (10, 0, 5), center = (10, 0, -7.5)
  // Radius at s=(0,0,0) is (-10, 0, 7.5), unit tangent is (0.6, 0, 0.8) -> t = (-6, 0, -8)
  assert.ok(Math.abs(pa.get('m').y) < 1e-6);
  assert.ok(Math.abs(pa.get('m').z - 5) < 1e-6);
  assert.ok(Math.abs(pa.get('t').x + 6) < 1e-6);
  assert.ok(Math.abs(pa.get('t').y) < 1e-6);
  assert.ok(Math.abs(pa.get('t').z + 8) < 1e-6);

  // 3D Line-Spline3D tangency (end='start')
  const spRes = solveGcs3D({
    points: [
      { id: 'l0', x: -10, y: 0, z: 0, fixed: true },
      { id: 'l1', x: 0, y: 0, z: 0, fixed: true },
      { id: 'sp1', x: 6, y: 4, z: -3 },
      { id: 'sp2', x: 20, y: 10, z: 10, fixed: true },
    ],
    lines: [{ id: 'lin', startPointId: 'l0', endPointId: 'l1' }],
    splines: [{ id: 'spl', controlPointIds: ['l1', 'sp1', 'sp2'] }],
    constraints: [
      { id: 'sp_tan', kind: 'tangent', lineId: 'lin', splineId: 'spl', end: 'start' },
      { id: 'sp_d', kind: 'distance3d', pointA: 'l1', pointB: 'sp1', value: 8 },
    ],
  });
  assert.equal(spRes.converged, true);
  assert.ok(spRes.maxResidual <= 1e-6);
  const psp = byId(spRes);
  assert.ok(Math.abs(psp.get('sp1').x - 8) < 1e-5);
  assert.ok(Math.abs(psp.get('sp1').y) < 1e-5);
  assert.ok(Math.abs(psp.get('sp1').z) < 1e-5);
});

test('#3895 [3]: over-constrained & conflicting refusal diagnostics + branch keeping + fixed-anchor 0.0 drift', () => {
  // Over-constrained: on_plane(XY) + along_axis(X) share z=0 redundancy
  const overRes = solveGcs3D({
    points: [
      { id: 'p0', x: 0, y: 0, z: 0, fixed: true },
      { id: 'p1', x: 10, y: 1, z: 1 },
    ],
    lines: [{ id: 'l01', startPointId: 'p0', endPointId: 'p1' }],
    constraints: [
      { id: 'c_len', kind: 'length3d', lineId: 'l01', value: 10 },
      { id: 'c_ax', kind: 'along_axis', lineId: 'l01', axis: 'x' },
      { id: 'c_pl', kind: 'on_plane', pointId: 'p1', plane: { origin: [0, 0, 0], normal: [0, 0, 1] } },
    ],
  }, { rejectOverConstrained: true });
  assert.equal(overRes.status, 'over-constrained');
  assert.equal(overRes.diagnosticCode, 'GCS3D_OVER_CONSTRAINED');
  assert.equal(overRes.converged, false);
  assert.ok(overRes.redundantConstraintIds.includes('c_pl'));

  // Conflicting: length3d = 10 and dx3d = 25 on the same line
  const confRes = solveGcs3D({
    points: [
      { id: 'p0', x: 0, y: 0, z: 0, fixed: true },
      { id: 'p1', x: 10, y: 0, z: 0 },
    ],
    lines: [{ id: 'l01', startPointId: 'p0', endPointId: 'p1' }],
    constraints: [
      { id: 'c_len', kind: 'length3d', lineId: 'l01', value: 10 },
      { id: 'c_dx', kind: 'dx3d', pointA: 'p0', pointB: 'p1', value: 25 },
    ],
  });
  assert.equal(confRes.status, 'conflicting');
  assert.equal(confRes.diagnosticCode, 'GCS3D_CONFLICTING');
  assert.equal(confRes.converged, false);
  assert.ok(confRes.conflictingConstraintIds.length >= 1);

  // Branch keeping: line starting below XY plane with unsigned angle_line_plane = 30 deg stays in -Z hemisphere
  const negBranch = solveGcs3D({
    points: [
      { id: 'p0', x: 0, y: 0, z: 0, fixed: true },
      { id: 'p1', x: 15, y: 0, z: -8 },
    ],
    lines: [{ id: 'l01', startPointId: 'p0', endPointId: 'p1' }],
    constraints: [
      { id: 'c_ang', kind: 'angle_line_plane', lineId: 'l01', plane: { origin: [0, 0, 0], normal: [0, 0, 1] }, valueDeg: 30 },
      { id: 'c_len', kind: 'length3d', lineId: 'l01', value: 20 },
      { id: 'c_dy', kind: 'dy3d', pointA: 'p0', pointB: 'p1', value: 0 },
    ],
  });
  assert.equal(negBranch.converged, true);
  assert.ok(byId(negBranch).get('p1').z < -9.99 && byId(negBranch).get('p1').z > -10.01);

  // Component decomposition + fixed anchor 0.0 drift
  const twoCompSketch = {
    points: [
      { id: 'anchor', x: 1.234567890123, y: -9.876543210987, z: 4.5, fixed: true },
      { id: 'a', x: 10, y: 0, z: 0 },
      { id: 'b', x: 50, y: 50, z: 50 },
    ],
    lines: [
      { id: 'la', startPointId: 'anchor', endPointId: 'a' },
    ],
    constraints: [
      { id: 'c1', kind: 'length3d', lineId: 'la', value: 15 },
      { id: 'c2', kind: 'fix', pointId: 'b', x: 60, y: 60, z: 60 },
    ],
  };
  const comps = decomposeGcs3DComponents(twoCompSketch);
  assert.equal(comps.length, 2);
  const compRes = solveGcs3D(twoCompSketch);
  assert.equal(compRes.componentCount, 2);
  const anchorOut = byId(compRes).get('anchor');
  assert.equal(anchorOut.x, 1.234567890123);
  assert.equal(anchorOut.y, -9.876543210987);
  assert.equal(anchorOut.z, 4.5);
});

test('#3895 [4]: upfront finite & domain validation rejects poisoned 3D inputs cleanly', () => {
  const badCases = [
    { points: [{ id: 'p0', x: Number.NaN, y: 0, z: 0 }], constraints: [] },
    { points: [{ id: 'p0', x: 0, y: Number.POSITIVE_INFINITY, z: 0 }], constraints: [] },
    {
      points: [{ id: 'p0', x: 0, y: 0, z: 0 }, { id: 'p1', x: 10, y: 0, z: 0 }],
      lines: [{ id: 'l1', startPointId: 'p0', endPointId: 'p1' }],
      constraints: [{ id: 'c1', kind: 'length3d', lineId: 'l1', value: -5 }],
    },
    {
      points: [{ id: 'p0', x: 0, y: 0, z: 0 }],
      constraints: [{ id: 'c1', kind: 'on_plane', pointId: 'p0', plane: { origin: [0, 0, 0], normal: [0, 0, 0] } }],
    },
    {
      points: [{ id: 'p0', x: 0, y: 0, z: 0 }, { id: 'p1', x: 5, y: 5, z: 0 }, { id: 'p2', x: 10, y: 0, z: 0 }],
      arcs: [{ id: 'a1', startPointId: 'p0', throughPointId: 'p1', endPointId: 'p2' }],
      constraints: [{ id: 'c1', kind: 'arc3d_radius', arcId: 'a1', value: Number.NaN }],
    },
  ];
  for (const sk of badCases) {
    const r = solveGcs3D(sk);
    assert.equal(r.status, 'invalid-input');
    assert.equal(r.diagnosticCode, 'GCS3D_INVALID_INPUT');
    assert.equal(r.converged, false);
  }
  assert.equal(solveGcs3D({ points: [], constraints: [] }, { tolerance: Number.NaN }).diagnosticCode, 'GCS3D_INVALID_INPUT');
  assert.equal(solveGcs3D({ points: [], constraints: [] }, { maxIterations: Number.POSITIVE_INFINITY }).diagnosticCode, 'GCS3D_INVALID_INPUT');
});

test('#3979 [5]: interactive drag converges onto hard-constraint manifold without false GCS3D_CONFLICTING', () => {
  // Exact #3979 Problem 1 repro: p0 fixed, p1 on radius-10 sphere dragged toward (20, 0, 0)
  const dragRes = solveGcs3D({
    points: [
      { id: 'p0', x: 0, y: 0, z: 0, fixed: true },
      { id: 'p1', x: 10, y: 0, z: 0 },
    ],
    lines: [{ id: 'l01', startPointId: 'p0', endPointId: 'p1' }],
    constraints: [{ id: 'c_len', kind: 'length3d', lineId: 'l01', value: 10 }],
  }, {
    drag: [{ pointId: 'p1', x: 20, y: 0, z: 0 }],
  });
  assert.equal(dragRes.converged, true);
  assert.equal(dragRes.status, 'under-constrained');
  assert.notEqual(dragRes.diagnosticCode, 'GCS3D_CONFLICTING');
  assert.ok(dragRes.maxResidual <= 1e-6, `expected maxResidual <= 1e-6, got ${dragRes.maxResidual}`);
  assert.deepEqual(dragRes.conflictingConstraintIds, []);
  const p1 = byId(dragRes).get('p1');
  assert.ok(Math.abs(dist3(p1, { x: 0, y: 0, z: 0 }) - 10) <= 1e-6);
  assert.ok(Math.abs(p1.x - 10) <= 1e-5);

  // Off-axis drag moves p1 around the sphere toward (0, 15, 0) while preserving exact length=10
  const dragY = solveGcs3D({
    points: [
      { id: 'p0', x: 0, y: 0, z: 0, fixed: true },
      { id: 'p1', x: 8, y: 6, z: 0 },
    ],
    lines: [{ id: 'l01', startPointId: 'p0', endPointId: 'p1' }],
    constraints: [{ id: 'c_len', kind: 'length3d', lineId: 'l01', value: 10 }],
  }, {
    drag: [{ pointId: 'p1', x: 0, y: 15, z: 0 }],
  });
  assert.equal(dragY.converged, true);
  assert.equal(dragY.status, 'under-constrained');
  assert.ok(dragY.maxResidual <= 1e-6);
  const p1Y = byId(dragY).get('p1');
  assert.ok(Math.abs(dist3(p1Y, { x: 0, y: 0, z: 0 }) - 10) <= 1e-6);
  assert.ok(p1Y.y > 9.9, `expected p1 dragged toward +Y on sphere, got y=${p1Y.y}`);
});

test('#3979 [6]: angle_line_plane(±90°) avoids Jacobian singularity & tangent(splineId) auto-infers shared endpoint', () => {
  // +90 deg perpendicular to XY plane + length=10 -> fully-constrained (dof=0), zero redundancy!
  const perpPos = solveGcs3D({
    points: [
      { id: 'p0', x: 0, y: 0, z: 0, fixed: true },
      { id: 'p1', x: 2, y: -1, z: 9 },
    ],
    lines: [{ id: 'l01', startPointId: 'p0', endPointId: 'p1' }],
    constraints: [
      { id: 'c_ang', kind: 'angle_line_plane', lineId: 'l01', plane: { origin: [0, 0, 0], normal: [0, 0, 1] }, valueDeg: 90 },
      { id: 'c_len', kind: 'length3d', lineId: 'l01', value: 10 },
    ],
  }, { rejectOverConstrained: true });
  assert.equal(perpPos.converged, true);
  assert.equal(perpPos.status, 'fully-constrained');
  assert.equal(perpPos.dof, 0);
  assert.deepEqual(perpPos.redundantConstraintIds, []);
  assert.notEqual(perpPos.diagnosticCode, 'GCS3D_OVER_CONSTRAINED');
  assert.ok(perpPos.maxResidual <= 1e-6);
  const pp = byId(perpPos).get('p1');
  assert.ok(Math.abs(pp.x) <= 1e-5 && Math.abs(pp.y) <= 1e-5 && Math.abs(pp.z - 10) <= 1e-5);

  // -90 deg perpendicular pointing -Z -> fully-constrained (dof=0), zero redundancy!
  const perpNeg = solveGcs3D({
    points: [
      { id: 'p0', x: 0, y: 0, z: 0, fixed: true },
      { id: 'p1', x: 1, y: 2, z: -8 },
    ],
    lines: [{ id: 'l01', startPointId: 'p0', endPointId: 'p1' }],
    constraints: [
      { id: 'c_ang', kind: 'angle_line_plane', lineId: 'l01', plane: { origin: [0, 0, 0], normal: [0, 0, 1] }, valueDeg: -90 },
      { id: 'c_len', kind: 'length3d', lineId: 'l01', value: 10 },
    ],
  }, { rejectOverConstrained: true });
  assert.equal(perpNeg.converged, true);
  assert.equal(perpNeg.status, 'fully-constrained');
  assert.equal(perpNeg.dof, 0);
  assert.deepEqual(perpNeg.redundantConstraintIds, []);
  const pn = byId(perpNeg).get('p1');
  assert.ok(Math.abs(pn.x) <= 1e-5 && Math.abs(pn.y) <= 1e-5 && Math.abs(pn.z + 10) <= 1e-5);

  // tangent(splineId) with omitted `end` auto-detects shared 'end' endpoint sp[n-1]
  const spEndRes = solveGcs3D({
    points: [
      { id: 'sp0', x: 0, y: 0, z: 0, fixed: true },
      { id: 'sp1', x: 12, y: 4, z: -3 },
      { id: 'sp2', x: 20, y: 0, z: 0, fixed: true },
      { id: 'l1', x: 30, y: 0, z: 0, fixed: true },
    ],
    lines: [{ id: 'lin', startPointId: 'sp2', endPointId: 'l1' }],
    splines: [{ id: 'spl', controlPointIds: ['sp0', 'sp1', 'sp2'] }],
    constraints: [
      { id: 'sp_tan_auto', kind: 'tangent', lineId: 'lin', splineId: 'spl' },
      { id: 'sp_d', kind: 'distance3d', pointA: 'sp1', pointB: 'sp2', value: 8 },
    ],
  });
  assert.equal(spEndRes.converged, true);
  assert.ok(spEndRes.maxResidual <= 1e-6);
  const psp1 = byId(spEndRes).get('sp1');
  assert.ok(Math.abs(psp1.x - 12) <= 1e-5 && Math.abs(psp1.y) <= 1e-5 && Math.abs(psp1.z) <= 1e-5);
});

test('#4100 antipodal stationary-point escape for angle_line_line (0° <-> 180°) and angle_line_plane (+90° <-> -90°)', () => {
  // 1. angle_line_line: initial antiparallel (-10, 0, 0) -> 0 deg with fixed length -> (+10, 0, 0)
  const antiparallelToZero = solveGcs3D({
    points: [
      { id: 'p0', x: 0, y: 0, z: 0, fixed: true },
      { id: 'p1', x: 10, y: 0, z: 0, fixed: true },
      { id: 'p2', x: 0, y: 0, z: 0, fixed: true },
      { id: 'p3', x: -10, y: 0, z: 0 },
    ],
    lines: [
      { id: 'lineA', startPointId: 'p0', endPointId: 'p1' },
      { id: 'lineB', startPointId: 'p2', endPointId: 'p3' },
    ],
    constraints: [
      { id: 'c_ang', kind: 'angle_line_line', lineA: 'lineA', lineB: 'lineB', valueDeg: 0 },
      { id: 'c_len', kind: 'length3d', lineId: 'lineB', value: 10 },
    ],
  }, { rejectOverConstrained: true });
  assert.equal(antiparallelToZero.converged, true);
  assert.equal(antiparallelToZero.status, 'fully-constrained');
  assert.ok(antiparallelToZero.maxResidual <= 1e-8, `maxResidual=${antiparallelToZero.maxResidual}`);
  const p3Zero = byId(antiparallelToZero).get('p3');
  assert.ok(Math.abs(p3Zero.x - 10) <= 1e-6 && Math.abs(p3Zero.y) <= 1e-6 && Math.abs(p3Zero.z) <= 1e-6);

  // 1b. angle_line_line without length constraint (under-constrained, still converges cleanly!)
  const antiparallelUnder = solveGcs3D({
    points: [
      { id: 'p0', x: 0, y: 0, z: 0, fixed: true },
      { id: 'p1', x: 10, y: 0, z: 0, fixed: true },
      { id: 'p2', x: 0, y: 0, z: 0, fixed: true },
      { id: 'p3', x: -10, y: 0, z: 0 },
    ],
    lines: [
      { id: 'lineA', startPointId: 'p0', endPointId: 'p1' },
      { id: 'lineB', startPointId: 'p2', endPointId: 'p3' },
    ],
    constraints: [
      { id: 'c_ang', kind: 'angle_line_line', lineA: 'lineA', lineB: 'lineB', valueDeg: 0 },
    ],
  });
  assert.equal(antiparallelUnder.converged, true);
  assert.equal(antiparallelUnder.status, 'under-constrained');
  assert.ok(antiparallelUnder.maxResidual <= 1e-8);
  const p3Under = byId(antiparallelUnder).get('p3');
  assert.ok(p3Under.x > 0 && Math.abs(p3Under.y) <= 1e-6 && Math.abs(p3Under.z) <= 1e-6);

  // 2. angle_line_line: initial parallel (+10, 0, 0) -> 180 deg -> (-10, 0, 0)
  const parallelToPi = solveGcs3D({
    points: [
      { id: 'p0', x: 0, y: 0, z: 0, fixed: true },
      { id: 'p1', x: 10, y: 0, z: 0, fixed: true },
      { id: 'p2', x: 0, y: 0, z: 0, fixed: true },
      { id: 'p3', x: 10, y: 0, z: 0 },
    ],
    lines: [
      { id: 'lineA', startPointId: 'p0', endPointId: 'p1' },
      { id: 'lineB', startPointId: 'p2', endPointId: 'p3' },
    ],
    constraints: [
      { id: 'c_ang', kind: 'angle_line_line', lineA: 'lineA', lineB: 'lineB', valueDeg: 180 },
      { id: 'c_len', kind: 'length3d', lineId: 'lineB', value: 10 },
    ],
  }, { rejectOverConstrained: true });
  assert.equal(parallelToPi.converged, true);
  assert.equal(parallelToPi.status, 'fully-constrained');
  assert.ok(parallelToPi.maxResidual <= 1e-8);
  const p3Pi = byId(parallelToPi).get('p3');
  assert.ok(Math.abs(p3Pi.x + 10) <= 1e-6 && Math.abs(p3Pi.y) <= 1e-6 && Math.abs(p3Pi.z) <= 1e-6);

  // 3. angle_line_plane: initial (0, 0, -10) -> valueDeg: 90, signed: true -> (0, 0, +10)
  const planeAntipodalPos = solveGcs3D({
    points: [
      { id: 'p0', x: 0, y: 0, z: 0, fixed: true },
      { id: 'p1', x: 0, y: 0, z: -10 },
    ],
    lines: [{ id: 'l01', startPointId: 'p0', endPointId: 'p1' }],
    constraints: [
      { id: 'c_ang', kind: 'angle_line_plane', lineId: 'l01', plane: { origin: [0, 0, 0], normal: [0, 0, 1] }, valueDeg: 90, signed: true },
      { id: 'c_len', kind: 'length3d', lineId: 'l01', value: 10 },
    ],
  }, { rejectOverConstrained: true });
  assert.equal(planeAntipodalPos.converged, true);
  assert.equal(planeAntipodalPos.status, 'fully-constrained');
  assert.ok(planeAntipodalPos.maxResidual <= 1e-8);
  const p1Pos = byId(planeAntipodalPos).get('p1');
  assert.ok(Math.abs(p1Pos.x) <= 1e-6 && Math.abs(p1Pos.y) <= 1e-6 && Math.abs(p1Pos.z - 10) <= 1e-6);

  // 4. angle_line_plane: initial (0, 0, +10) -> valueDeg: -90 -> (0, 0, -10)
  const planeAntipodalNeg = solveGcs3D({
    points: [
      { id: 'p0', x: 0, y: 0, z: 0, fixed: true },
      { id: 'p1', x: 0, y: 0, z: 10 },
    ],
    lines: [{ id: 'l01', startPointId: 'p0', endPointId: 'p1' }],
    constraints: [
      { id: 'c_ang', kind: 'angle_line_plane', lineId: 'l01', plane: { origin: [0, 0, 0], normal: [0, 0, 1] }, valueDeg: -90 },
      { id: 'c_len', kind: 'length3d', lineId: 'l01', value: 10 },
    ],
  }, { rejectOverConstrained: true });
  assert.equal(planeAntipodalNeg.converged, true);
  assert.equal(planeAntipodalNeg.status, 'fully-constrained');
  assert.ok(planeAntipodalNeg.maxResidual <= 1e-8);
  const p1Neg = byId(planeAntipodalNeg).get('p1');
  assert.ok(Math.abs(p1Neg.x) <= 1e-6 && Math.abs(p1Neg.y) <= 1e-6 && Math.abs(p1Neg.z + 10) <= 1e-6);

  // 5. Orthogonal plane fallback (basisIndex=1): antipodal line constrained to XZ plane (y = 0) still escapes via Z
  const antipodalOnXZ = solveGcs3D({
    points: [
      { id: 'p0', x: 0, y: 0, z: 0, fixed: true },
      { id: 'p1', x: 10, y: 0, z: 0, fixed: true },
      { id: 'p2', x: 0, y: 0, z: 0, fixed: true },
      { id: 'p3', x: -10, y: 0, z: 0 },
    ],
    lines: [
      { id: 'lineA', startPointId: 'p0', endPointId: 'p1' },
      { id: 'lineB', startPointId: 'p2', endPointId: 'p3' },
    ],
    constraints: [
      { id: 'c_ang', kind: 'angle_line_line', lineA: 'lineA', lineB: 'lineB', valueDeg: 0 },
      { id: 'c_len', kind: 'length3d', lineId: 'lineB', value: 10 },
      { id: 'c_xz', kind: 'on_plane', pointId: 'p3', plane: { origin: [0, 0, 0], normal: [0, 1, 0] } },
    ],
  });
  assert.equal(antiparallelToZero.converged, true);
  assert.equal(antipodalOnXZ.converged, true);
  assert.ok(antipodalOnXZ.maxResidual <= 1e-8);
  const p3Xz = byId(antipodalOnXZ).get('p3');
  assert.ok(Math.abs(p3Xz.x - 10) <= 1e-6 && Math.abs(p3Xz.y) <= 1e-6 && Math.abs(p3Xz.z) <= 1e-6);

  // 6. Genuine antipodal conflict (both endpoints fixed) MUST still report GCS3D_CONFLICTING
  const genuineConflict = solveGcs3D({
    points: [
      { id: 'p0', x: 0, y: 0, z: 0, fixed: true },
      { id: 'p1', x: 10, y: 0, z: 0, fixed: true },
      { id: 'p2', x: 0, y: 0, z: 0, fixed: true },
      { id: 'p3', x: -10, y: 0, z: 0, fixed: true },
    ],
    lines: [
      { id: 'lineA', startPointId: 'p0', endPointId: 'p1' },
      { id: 'lineB', startPointId: 'p2', endPointId: 'p3' },
    ],
    constraints: [
      { id: 'c_ang', kind: 'angle_line_line', lineA: 'lineA', lineB: 'lineB', valueDeg: 0 },
    ],
  });
  assert.equal(genuineConflict.converged, false);
  assert.equal(genuineConflict.diagnosticCode, 'GCS3D_CONFLICTING');
  assert.deepEqual(genuineConflict.conflictingConstraintIds, ['c_ang']);
});

// #5223: rank / redundancy / under-constrained diagnostics via one incremental row basis instead of O(N^4) repeated QR.
function chain3d5223(nSeg, { dropAxisEvery = 0, dup = false, close = false } = {}) {
  const points = [], lines = [], constraints = [];
  for (let i = 0; i <= nSeg; i++) points.push({ id: `p${i}`, x: i * 10 + 0.5 * Math.sin(i), y: 0.4 * Math.cos(i), z: 0.3 * Math.sin(i * 1.7), fixed: i === 0 });
  for (let i = 0; i < nSeg; i++) {
    lines.push({ id: `l${i}`, startPointId: `p${i}`, endPointId: `p${i + 1}` });
    constraints.push({ id: `len${i}`, kind: 'length3d', lineId: `l${i}`, value: 10 });
    if (dropAxisEvery && i % dropAxisEvery === 0) continue;
    constraints.push({ id: `ax${i}`, kind: 'along_axis', lineId: `l${i}`, axis: 'xyz'[i % 3] });
    if (dup && i % 5 === 0) constraints.push({ id: `dup${i}`, kind: 'length3d', lineId: `l${i}`, value: 10 });
  }
  if (close) { lines.push({ id: 'close', startPointId: `p${nSeg}`, endPointId: 'p0' }); constraints.push({ id: 'closeLen', kind: 'length3d', lineId: 'close', value: 5 }); }
  return { points, lines, constraints };
}

test('#5223 solveGcs3D diagnostics parity: rank, DOF, redundant, conflicting & under-constrained ids unchanged by the incremental rank basis', () => {
  const pIds = n => Array.from({ length: n }, (_, i) => `p${i + 1}`);
  const full = solveGcs3D(chain3d5223(20));
  assert.equal(full.status, 'fully-constrained');
  assert.equal(full.rank, 60);
  assert.equal(full.dof, 0);
  assert.deepEqual(full.redundantConstraintIds, []);
  assert.deepEqual(full.underConstrainedPointIds, []);
  assert.ok(full.maxResidual <= 1e-6);

  // Every 4th axis dropped: 5 missing rank-2 constraints -> DOF 10 spread down the whole chain.
  const under = solveGcs3D(chain3d5223(20, { dropAxisEvery: 4 }));
  assert.equal(under.status, 'under-constrained');
  assert.equal(under.rank, 50);
  assert.equal(under.dof, 10);
  assert.deepEqual(under.redundantConstraintIds, []);
  assert.deepEqual(under.underConstrainedPointIds, pIds(20));

  // Duplicate (consistent) lengths add no rank: flagged redundant, rank stays 60.
  const dup = solveGcs3D(chain3d5223(20, { dup: true }));
  assert.equal(dup.status, 'over-constrained');
  assert.equal(dup.rank, 60);
  assert.deepEqual(dup.redundantConstraintIds, ['dup0', 'dup5', 'dup10', 'dup15']);
  assert.deepEqual(dup.underConstrainedPointIds, []);

  // Closing a fully determined chain with an inconsistent length: redundant + conflicting.
  const frame = solveGcs3D(chain3d5223(12, { close: true }));
  assert.equal(frame.status, 'conflicting');
  assert.equal(frame.rank, 36);
  assert.deepEqual(frame.redundantConstraintIds, ['closeLen']);
  assert.ok(frame.conflictingConstraintIds.includes('closeLen'));
  assert.deepEqual(frame.underConstrainedPointIds, []);

  // Partially fixed point: only one free axis remains on the last point -> it alone is under-constrained.
  const partial = solveGcs3D({
    points: [{ id: 'a', x: 0, y: 0, z: 0, fixed: true }, { id: 'b', x: 3, y: 0.2, z: -0.1 }],
    lines: [{ id: 'l', startPointId: 'a', endPointId: 'b' }],
    constraints: [{ id: 'len', kind: 'length3d', lineId: 'l', value: 5 }, { id: 'pl', kind: 'on_plane', pointId: 'b', plane: { origin: [0, 0, 0], normal: [0, 0, 1] } }],
  });
  assert.equal(partial.dof, 1);
  assert.deepEqual(partial.underConstrainedPointIds, ['b']);
});

test('#5223 solveGcs3D chain3d N=160 diagnostics stay well under 300 ms (was ~1.3 s with repeated O(N^4) qrRank3)', () => {
  solveGcs3D(chain3d5223(20)); // warm up JIT
  const sk = chain3d5223(80);
  const t0 = performance.now();
  const r = solveGcs3D(sk);
  const ms = performance.now() - t0;
  assert.equal(r.status, 'fully-constrained');
  assert.equal(r.rank, 240);
  assert.equal(r.dof, 0);
  assert.deepEqual(r.redundantConstraintIds, []);
  assert.deepEqual(r.underConstrainedPointIds, []);
  assert.ok(r.maxResidual <= 1e-6, `maxResidual ${r.maxResidual}`);
  assert.ok(ms < 300, `chain3d N=160 took ${ms.toFixed(1)} ms`);
});
