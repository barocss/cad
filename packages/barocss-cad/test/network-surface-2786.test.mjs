import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildParametricGordonCurves,
  checkBrep,
  evaluateCadPart,
  evaluateSurface,
  networkSurfaceSheet,
  NetworkSurfaceError,
} from '../dist/index.js';

function makeParabolaCurve(id, pts) {
  const n = pts.length;
  const degree = Math.min(3, n - 1);
  // Clamped uniform knots for degree 2 with 3 points or degree 3 with 4 points
  const knots = [];
  for (let i = 0; i <= degree; i++) knots.push(0);
  const interior = n - degree - 1;
  for (let i = 1; i <= interior; i++) knots.push(i / (interior + 1));
  for (let i = 0; i <= degree; i++) knots.push(1);
  return {
    kind: 'curve',
    id,
    degree,
    knots,
    controlPoints: pts,
    weights: new Array(n).fill(1),
  };
}

test('networkSurfaceSheet builds exact strict B-rep for parametric Gordon dome, saddle & twist (#2786)', () => {
  // 1. Sculpted dome
  const dome = networkSurfaceSheet({
    id: 'dome',
    width: 100,
    depth: 80,
    uCrown: 10,
    vCrown: 6,
    centerHeight: 22,
    twist: 0,
    mode: 'smooth',
  });
  assert.equal(checkBrep(dome.brep, { strict: true }).valid, true);
  assert.equal(dome.report.parametric, true);
  assert.equal(dome.report.uCurveCount, 3);
  assert.equal(dome.report.vCurveCount, 3);
  assert.equal(dome.report.degreeU, 3);
  assert.equal(dome.report.degreeV, 3);
  assert.equal(dome.report.faceCount, 1);
  assert.equal(dome.report.edgeCount, 4);
  assert.ok(dome.report.maxIntersectionGap < 1e-6, `gap=${dome.report.maxIntersectionGap}`);
  assert.ok(dome.report.maxCurveError < 1e-3, `err=${dome.report.maxCurveError}`);

  // Exact peak at (u=0.5, v=0.5) must hit centerHeight = 22 mm
  const pMid = evaluateSurface(dome.surface, 0.5, 0.5);
  assert.ok(Math.abs(pMid[0]) < 1e-3 && Math.abs(pMid[1]) < 1e-3 && Math.abs(pMid[2] - 22) < 1e-2, `pMid=${pMid}`);
  // Boundary midpoints must hit uCrown = 10 and vCrown = 6
  const pUmid = evaluateSurface(dome.surface, 0.5, 0);
  const pVmid = evaluateSurface(dome.surface, 0, 0.5);
  assert.ok(Math.abs(pUmid[2] - 10) < 1e-2, `pUmid=${pUmid}`);
  assert.ok(Math.abs(pVmid[2] - 6) < 1e-2, `pVmid=${pVmid}`);

  // 2. Hyperbolic saddle with corner twist
  const saddle = networkSurfaceSheet({
    id: 'saddle',
    width: 80,
    depth: 60,
    uCrown: 12,
    vCrown: -10,
    centerHeight: 2,
    twist: 12,
    mode: 'smooth',
    flip: true,
  });
  assert.equal(checkBrep(saddle.brep, { strict: true }).valid, true);
  assert.equal(saddle.brep.faces[0].sense, 'reversed');
  const pSaddle = evaluateSurface(saddle.surface, 0.5, 0.5);
  assert.ok(Math.abs(pSaddle[2] - 2) < 1e-2, `saddle center=${pSaddle}`);
  const pCorner00 = evaluateSurface(saddle.surface, 0, 0);
  const pCorner10 = evaluateSurface(saddle.surface, 1, 0);
  assert.ok(Math.abs(pCorner00[2] + pCorner10[2]) < 1e-3 && Math.abs(pCorner00[2]) > 1, 'twist tilts corners antisymmetrically');
});

test('networkSurfaceSheet auto-orders and auto-orients arbitrary explicit 3x3 NURBS curve networks (#2786)', () => {
  // Build compatible 3x3 curves, shuffle their order, and reverse one U-curve and one V-curve
  const { uCurves, vCurves } = buildParametricGordonCurves({
    width: 90, depth: 70, uCrown: 14, vCrown: -6, centerHeight: 18,
  });
  const revCurve = (c) => ({
    ...c,
    controlPoints: [...c.controlPoints].reverse(),
    weights: c.weights ? [...c.weights].reverse() : undefined,
  });

  const shuffledU = [uCurves[2], revCurve(uCurves[0]), uCurves[1]];
  const shuffledV = [vCurves[1], revCurve(vCurves[2]), vCurves[0]];

  const res = networkSurfaceSheet({
    id: 'explicit_net',
    uCurves: shuffledU,
    vCurves: shuffledV,
    mode: 'smooth',
  });
  assert.equal(checkBrep(res.brep, { strict: true }).valid, true);
  assert.equal(res.report.parametric, false);
  assert.ok(res.report.maxIntersectionGap < 1e-5);
  assert.ok(res.report.maxCurveError < 1e-3);
  const pMid = evaluateSurface(res.surface, 0.5, 0.5);
  assert.ok(Math.abs(pMid[2] - 18) < 1e-2, `explicit center=${pMid}`);

  // Ruled mode produces linear degree 1 surface
  const ruled = networkSurfaceSheet({
    id: 'ruled_net',
    uCurves,
    vCurves,
    mode: 'ruled',
  });
  assert.equal(checkBrep(ruled.brep, { strict: true }).valid, true);
  assert.equal(ruled.report.degreeU, 1);
  assert.equal(ruled.report.degreeV, 1);
});

test('networkSurfaceSheet rejects disjoint curves and integrates with evaluatePart (#2786)', () => {
  const u0 = makeParabolaCurve('u0', [[0, 0, 0], [20, 0, 0], [40, 0, 0]]);
  const u1 = makeParabolaCurve('u1', [[0, 30, 0], [20, 30, 0], [40, 30, 0]]);
  const v0 = makeParabolaCurve('v0', [[0, 0, 15], [0, 15, 15], [0, 30, 15]]); // 15 mm floating gap!
  const v1 = makeParabolaCurve('v1', [[40, 0, 15], [40, 15, 15], [40, 30, 15]]);

  assert.throws(
    () => networkSurfaceSheet({ uCurves: [u0, u1], vCurves: [v0, v1], intersectionTolerance: 1.0 }),
    (err) => err instanceof NetworkSurfaceError && err.refusal === 'GEOMETRY',
  );

  // Part-model evaluation
  const part = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: { W: 80, H: 15 },
    features: [
      {
        id: 'net1',
        kind: 'network-surface',
        width: { expr: 'W' },
        depth: 60,
        uCrown: 10,
        vCrown: 8,
        centerHeight: { expr: 'H' },
        twist: 5,
        mode: 'smooth',
      },
    ],
  });
  assert.equal(part.outputs.length, 1);
  assert.ok(part.outputs[0].networkSurface);
  assert.equal(part.outputs[0].networkSurface.uCurveCount, 3);
  assert.equal(part.outputs[0].networkSurface.vCurveCount, 3);
  assert.equal(part.outputs[0].networkSurface.faceCount, 1);
});
