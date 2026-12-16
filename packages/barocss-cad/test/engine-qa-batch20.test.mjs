import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as cad from '../dist/index.js';

describe('Engine QA Batch #20 — GCS2D & GCS3D (#4455, #4456, #4458, #4459, #4460)', () => {
  it('#4455: solveGcs2D parallel/perpendicular exact quotient-rule Jacobian converges from 0/90 deg and diagnoseMinimalConflictGcs2D isolates true IIS', () => {
    const rPerp = cad.solveGcs2D({
      points: [
        { id: 'p0', x: 0, y: 0, fixed: true },
        { id: 'p1', x: 10, y: 0, fixed: true },
        { id: 'p2', x: 0, y: 5, fixed: true },
        { id: 'p3', x: 10, y: 5 },
      ],
      lines: [
        { id: 'L1', startPointId: 'p0', endPointId: 'p1' },
        { id: 'L2', startPointId: 'p2', endPointId: 'p3' },
      ],
      constraints: [
        { id: 'c_perp', kind: 'perpendicular', lineA: 'L1', lineB: 'L2' },
      ],
    });
    assert.equal(rPerp.converged, true, `rPerp failed: ${JSON.stringify(rPerp)}`);
    assert.ok(rPerp.maxResidual < 1e-8);

    const rPar = cad.solveGcs2D({
      points: [
        { id: 'p0', x: 0, y: 0, fixed: true },
        { id: 'p1', x: 10, y: 0, fixed: true },
        { id: 'p2', x: 0, y: 5, fixed: true },
        { id: 'p3', x: 0, y: 15 },
      ],
      lines: [
        { id: 'L1', startPointId: 'p0', endPointId: 'p1' },
        { id: 'L2', startPointId: 'p2', endPointId: 'p3' },
      ],
      constraints: [
        { id: 'c_par', kind: 'parallel', lineA: 'L1', lineB: 'L2' },
      ],
    });
    assert.equal(rPar.converged, true, `rPar failed: ${JSON.stringify(rPar)}`);
    assert.ok(rPar.maxResidual < 1e-8);

    const diag = cad.diagnoseMinimalConflictGcs2D({
      points: [
        { id: 'p0', x: 0, y: 0, fixed: true },
        { id: 'p1', x: 10, y: 0, fixed: true },
        { id: 'p2', x: 0, y: 5, fixed: true },
        { id: 'p3', x: 10, y: 5 },
      ],
      lines: [
        { id: 'L1', startPointId: 'p0', endPointId: 'p1' },
        { id: 'L2', startPointId: 'p2', endPointId: 'p3' },
      ],
      constraints: [
        { id: 'c_len', kind: 'length', lineId: 'L2', value: 10 },
        { id: 'c_par', kind: 'parallel', lineA: 'L1', lineB: 'L2' },
        { id: 'c_perp', kind: 'perpendicular', lineA: 'L1', lineB: 'L2' },
      ],
    });
    assert.deepEqual([...diag.minimalConflictingIds].sort(), ['c_par', 'c_perp']);
    assert.deepEqual([...diag.singleRemovalFixes].sort(), ['c_par', 'c_perp']);
  });

  it('#4456: solveGcs2D tangent-line-spline and tangent-spline-spline refuse q1==q0 cusp instead of false residual=0 convergence', () => {
    const rLineSpline = cad.solveGcs2D({
      points: [
        { id: 'p0', x: 0, y: 0, fixed: true },
        { id: 'p1', x: 10, y: 0, fixed: true },
        { id: 'q0', x: 10, y: 0, fixed: true },
        { id: 'q1', x: 10, y: 0, fixed: true },
        { id: 'q2', x: 10, y: 10, fixed: true },
        { id: 'q3', x: 10, y: 20, fixed: true },
      ],
      lines: [{ id: 'L1', startPointId: 'p0', endPointId: 'p1' }],
      splines: [{ id: 'S1', controlPointIds: ['q0', 'q1', 'q2', 'q3'] }],
      constraints: [
        { id: 'tls', kind: 'tangent-line-spline', lineId: 'L1', splineId: 'S1', end: 'start' },
      ],
    });
    assert.equal(rLineSpline.converged, false);
    assert.equal(rLineSpline.status, 'conflicting');
    assert.ok(rLineSpline.maxResidual >= 0.5);

    const rSplineSpline = cad.solveGcs2D({
      points: [
        { id: 'a0', x: 0, y: 0, fixed: true },
        { id: 'a1', x: 3, y: 0, fixed: true },
        { id: 'a2', x: 7, y: 0, fixed: true },
        { id: 'a3', x: 10, y: 0, fixed: true },
        { id: 'b0', x: 10, y: 0, fixed: true },
        { id: 'b1', x: 10, y: 0, fixed: true },
        { id: 'b2', x: 10, y: 10, fixed: true },
        { id: 'b3', x: 10, y: 20, fixed: true },
      ],
      lines: [],
      splines: [
        { id: 'S1', controlPointIds: ['a0', 'a1', 'a2', 'a3'] },
        { id: 'S2', controlPointIds: ['b0', 'b1', 'b2', 'b3'] },
      ],
      constraints: [
        { id: 'tss', kind: 'tangent-spline-spline', splineA: 'S1', endA: 'end', splineB: 'S2', endB: 'start' },
      ],
    });
    assert.equal(rSplineSpline.converged, false);
    assert.equal(rSplineSpline.status, 'conflicting');
    assert.ok(rSplineSpline.maxResidual >= 0.5);
  });

  it('#4459: solveGcs2D tangent-arc-arc converges when arc centers start coincident at (0, 0)', () => {
    const res = cad.solveGcs2D({
      points: [
        { id: 'c1', x: 0, y: 0, fixed: true },
        { id: 'a1s', x: 10, y: 0, fixed: true },
        { id: 'a1e', x: 0, y: 10, fixed: true },
        { id: 'c2', x: 0, y: 0 },
        { id: 'a2s', x: 6, y: 0 },
        { id: 'a2e', x: 0, y: 6 },
      ],
      lines: [],
      arcs: [
        { id: 'A1', centerPointId: 'c1', startPointId: 'a1s', endPointId: 'a1e', radius: 10, fixedRadius: true },
        { id: 'A2', centerPointId: 'c2', startPointId: 'a2s', endPointId: 'a2e', radius: 6, fixedRadius: true },
      ],
      constraints: [{ id: 't1', kind: 'tangent-arc-arc', arcA: 'A1', arcB: 'A2', mode: 'external' }],
    });
    assert.equal(res.converged, true, `expected converged=true, got ${res.status} (maxResidual=${res.maxResidual})`);
    assert.ok(res.maxResidual < 1e-8);
    const p = new Map(res.points.map(pt => [pt.id, pt]));
    const d = Math.hypot(p.get('c2').x - p.get('c1').x, p.get('c2').y - p.get('c1').y);
    assert.ok(Math.abs(d - 16) < 1e-7, `expected center distance 16, got ${d}`);
  });

  it('#4458: solveGcs3D parallel, perpendicular, and arc3d_radius escape stationary initial states', () => {
    const rPerp = cad.solveGcs3D({
      points: [
        { id: 'p0', x: 0, y: 0, z: 0, fixed: true },
        { id: 'p1', x: 10, y: 0, z: 0, fixed: true },
        { id: 'p2', x: 0, y: 5, z: 0, fixed: true },
        { id: 'p3', x: 10, y: 5, z: 0 },
      ],
      lines: [
        { id: 'L1', startPointId: 'p0', endPointId: 'p1' },
        { id: 'L2', startPointId: 'p2', endPointId: 'p3' },
      ],
      constraints: [
        { id: 'c_len', kind: 'length3d', lineId: 'L2', value: 10 },
        { id: 'c_perp', kind: 'perpendicular', lineA: 'L1', lineB: 'L2' },
      ],
    });
    assert.equal(rPerp.converged, true, `3D rPerp failed: ${rPerp.status} maxR=${rPerp.maxResidual}`);
    assert.ok(rPerp.maxResidual < 1e-8);

    const rPar = cad.solveGcs3D({
      points: [
        { id: 'p0', x: 0, y: 0, z: 0, fixed: true },
        { id: 'p1', x: 10, y: 0, z: 0, fixed: true },
        { id: 'p2', x: 0, y: 5, z: 0, fixed: true },
        { id: 'p3', x: 0, y: 15, z: 0 },
      ],
      lines: [
        { id: 'L1', startPointId: 'p0', endPointId: 'p1' },
        { id: 'L2', startPointId: 'p2', endPointId: 'p3' },
      ],
      constraints: [
        { id: 'c_len', kind: 'length3d', lineId: 'L2', value: 10 },
        { id: 'c_par', kind: 'parallel', lineA: 'L1', lineB: 'L2' },
      ],
    });
    assert.equal(rPar.converged, true, `3D rPar failed: ${rPar.status} maxR=${rPar.maxResidual}`);
    assert.ok(rPar.maxResidual < 1e-8);

    const rArc = cad.solveGcs3D({
      points: [
        { id: 'a0', x: 0, y: 0, z: 0, fixed: true },
        { id: 'a1', x: 5, y: 0, z: 0 },
        { id: 'a2', x: 10, y: 0, z: 0, fixed: true },
      ],
      arcs: [{ id: 'A1', startPointId: 'a0', throughPointId: 'a1', endPointId: 'a2' }],
      constraints: [{ id: 'c_r', kind: 'arc3d_radius', arcId: 'A1', value: 10 }],
    });
    assert.equal(rArc.converged, true, `3D rArc failed: ${rArc.status} maxR=${rArc.maxResidual}`);
    assert.ok(rArc.maxResidual < 1e-8);
  });

  it('#4460: solveGcs3D parallel and tangent(spline) refuse zero-length lines and q1==q0 cusps instead of residual=0', () => {
    const rSpline = cad.solveGcs3D({
      points: [
        { id: 'p0', x: 0, y: 0, z: 0, fixed: true },
        { id: 'p1', x: 10, y: 0, z: 0, fixed: true },
        { id: 'q0', x: 10, y: 0, z: 0, fixed: true },
        { id: 'q1', x: 10, y: 0, z: 0, fixed: true },
        { id: 'q2', x: 10, y: 10, z: 0, fixed: true },
        { id: 'q3', x: 10, y: 20, z: 0, fixed: true },
      ],
      lines: [{ id: 'L1', startPointId: 'p0', endPointId: 'p1' }],
      splines: [{ id: 'S1', controlPointIds: ['q0', 'q1', 'q2', 'q3'] }],
      constraints: [{ id: 't1', kind: 'tangent', lineId: 'L1', splineId: 'S1', end: 'start' }],
    });
    assert.equal(rSpline.converged, false);
    assert.equal(rSpline.status, 'conflicting');
    assert.ok(rSpline.maxResidual >= 0.5);

    const rZeroLine = cad.solveGcs3D({
      points: [
        { id: 'p0', x: 0, y: 0, z: 0, fixed: true },
        { id: 'p1', x: 10, y: 0, z: 0, fixed: true },
        { id: 'q0', x: 5, y: 5, z: 0, fixed: true },
        { id: 'q1', x: 5, y: 5, z: 0, fixed: true },
      ],
      lines: [
        { id: 'L1', startPointId: 'p0', endPointId: 'p1' },
        { id: 'L2', startPointId: 'q0', endPointId: 'q1' },
      ],
      constraints: [{ id: 'par1', kind: 'parallel', lineA: 'L1', lineB: 'L2' }],
    });
    assert.equal(rZeroLine.converged, false);
    assert.equal(rZeroLine.status, 'conflicting');
    assert.ok(rZeroLine.maxResidual >= 0.5);
  });
});
