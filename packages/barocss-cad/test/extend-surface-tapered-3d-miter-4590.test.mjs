import test from 'node:test';
import assert from 'node:assert/strict';
import {
  booleanAnalytic,
  brepMassProperties,
  capSurfaceSheet,
  checkBrep,
  curveDomain,
  evaluateCurve,
  extendSurfaceSheet,
  sweepSurfaceSheet,
} from '../dist/index.js';
import { createCylinderBrep } from '../dist/api/index.js';

const mkLine = (p0, p1, id) => ({
  kind: 'curve',
  id,
  degree: 1,
  knots: [0, 0, 1, 1],
  controlPoints: [p0, p1],
  weights: [1, 1],
});

test('#4590: extendSurfaceSheet linear 3D corner miter stays exact on tapered tangent planes for solid capping and Boolean difference', () => {
  const profile = [
    mkLine([-10, -10, 0], [10, -10, 0], 'p0'),
    mkLine([10, -10, 0], [10, 10, 0], 'p1'),
    mkLine([10, 10, 0], [-10, 10, 0], 'p2'),
    mkLine([-10, 10, 0], [-10, -10, 0], 'p3'),
  ];
  const path = [mkLine([0, 0, 0], [0, 0, 30], 'sp')];

  const sw = sweepSurfaceSheet({ id: 'sw5', profile, path, endScale: 0.75 });
  const baseEdges = sw.brep.edges
    .filter((e) => e.curve.controlPoints.every((p) => Math.abs(p[2]) < 1e-2))
    .map((e) => e.id);
  assert.equal(baseEdges.length, 4);

  const distance = 8;
  const ext = extendSurfaceSheet({ id: 'sw5_e', brep: sw.brep, edges: baseEdges, distance, mode: 'linear' });

  // Exact analytic extended Z plane for taper slope alpha = atan(2.5 / 30):
  const expectedZ = -distance * Math.cos(Math.atan(2.5 / 30));
  const bottomOuterEdges = ext.brep.edges.filter((e) => {
    const [t0, t1] = curveDomain(e.curve);
    const pMid = evaluateCurve(e.curve, 0.5 * (t0 + t1));
    return pMid[2] < -5;
  });
  assert.equal(bottomOuterEdges.length, 4);
  for (const e of bottomOuterEdges) {
    const [t0, t1] = curveDomain(e.curve);
    for (let i = 0; i <= 8; i++) {
      const pt = evaluateCurve(e.curve, t0 + ((t1 - t0) * i) / 8);
      assert.ok(
        Math.abs(pt[2] - expectedZ) < 1e-6,
        `expected flat extended Z=${expectedZ}, got ${pt[2]} on edge ${e.id}`,
      );
    }
  }

  const cap = capSurfaceSheet({ id: 'sw5_c', brep: ext.brep, mode: 'solid' });
  assert.equal(cap.report.skippedNonPlanarLoops, 0);
  assert.equal(cap.report.closed, true);
  assert.equal(cap.report.solid, true);
  assert.equal(cap.report.faceCount, 10);
  assert.equal(checkBrep(cap.brep, { strict: true }).valid, true);

  const diff = booleanAnalytic(cap.brep, createCylinderBrep(5, 60, { origin: [0, 0, -15] }), 'difference');
  const diffCheck = checkBrep(diff, { strict: true });
  assert.equal(diffCheck.valid, true, JSON.stringify(diffCheck.issues));
  assert.ok(brepMassProperties(diff, 1).volume > 10000);
});
