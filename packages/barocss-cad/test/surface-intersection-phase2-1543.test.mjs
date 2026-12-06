// #1543 Phase 2: MarchScratch re-entrancy isolation, synchronized 3D+UV NURBS pcurve fitting,
// and curved-arrangement NURBS convex-hull pruning + analytic 1st/2nd derivatives.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  intersectPatches,
  fitSynchronizedIntersectionCurve,
  evaluateNurbs3,
  acquireMarchScratch,
  releaseMarchScratch,
  evaluateNurbs2D2,
} from '../dist/index.js';
import { evaluateNurbs2 } from '../dist/nurbs/curves/nurbs-subcurve-2d.js';
import {
  intersectSegments,
  booleanCurveRegions,
  regionArea,
  segDistance,
} from '../dist/brep/curved-arrangement.js';

test('#1543 Phase 2: MarchScratch pool isolates re-entrant nested intersectPatches calls without corruption', () => {
  const s1 = acquireMarchScratch();
  const s2 = acquireMarchScratch();
  assert.notEqual(s1, s2, 'concurrent acquisitions must return distinct scratch contexts');
  releaseMarchScratch(s2);
  releaseMarchScratch(s1);
  const s3 = acquireMarchScratch();
  assert.equal(s3, s1, 'released scratch context is pooled and reused');
  releaseMarchScratch(s3);

  const outerA = { box: [[0, -5], [2 * Math.PI, 5]], at: ([u, v]) => [8 * Math.cos(u), 8 * Math.sin(u), v] };
  const outerB = { box: [[-10, -10], [10, 10]], at: ([u, v]) => [u, v, 0.2 * u] };
  const baseline = intersectPatches(outerA, outerB, { step: 0.5, tolerance: 1e-6, grid: 16 });
  assert.equal(baseline.length, 1);

  // Trigger a nested intersectPatches call from inside Patch.at during marching.
  const innerA = { box: [[-5, -5], [5, 5]], at: ([u, v]) => [u, v, 0] };
  const innerB = { box: [[-5, -5], [5, 5]], at: ([u, v]) => [u, 0, v] };
  let nestedCalls = 0;
  let evalCount = 0;
  const reentrantOuterA = {
    box: outerA.box,
    at: ([u, v]) => {
      evalCount++;
      if (evalCount === 15 || evalCount === 120) {
        nestedCalls++;
        const inner = intersectPatches(innerA, innerB, { step: 0.5, tolerance: 1e-6, grid: 8 });
        assert.equal(inner.length, 1);
      }
      return outerA.at([u, v]);
    },
  };
  const reentrant = intersectPatches(reentrantOuterA, outerB, { step: 0.5, tolerance: 1e-6, grid: 16 });
  assert.equal(nestedCalls, 2);
  assert.equal(reentrant.length, baseline.length);
  assert.equal(reentrant[0].points.length, baseline[0].points.length);
  for (let i = 0; i < baseline[0].points.length; i++) {
    const a = baseline[0].points[i], b = reentrant[0].points[i];
    assert.ok(Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) <= 1e-12, `point ${i} corrupted by re-entrant call`);
  }
});

test('#1543 Phase 2: fitSynchronizedIntersectionCurve produces shared-knot 3D + UV pcurves certified within tolerance (closed loop & cylinder-plane ellipse)', () => {
  // 1) Closed interior loop (dome-plane intersection): closed === true
  const plane = { box: [[-5, -5], [5, 5]], at: ([u, v]) => [u, v, 0] };
  const dome = {
    box: [[-5, -5], [5, 5]],
    at: ([u, v]) => [u, v, 1.5 * Math.exp(-(u * u + v * v) / 4) - 0.5],
  };
  const closedChains = intersectPatches(plane, dome, { step: 0.4, tolerance: 1e-6, grid: 16, adaptiveStep: true });
  assert.equal(closedChains.length, 1);
  assert.equal(closedChains[0].closed, true);

  const tol = 1e-4;
  const syncedClosed = fitSynchronizedIntersectionCurve(closedChains[0], plane, dome, { tolerance: tol });
  assert.deepEqual(syncedClosed.curve3d.knots, syncedClosed.knots);
  assert.deepEqual(syncedClosed.pcurveA.knots, syncedClosed.knots);
  assert.deepEqual(syncedClosed.pcurveB.knots, syncedClosed.knots);
  assert.equal(syncedClosed.closed, true);
  assert.equal(syncedClosed.certification.certified, true, `expected certified <= ${tol}, got ${syncedClosed.certification.maxDeviation}`);
  assert.ok(syncedClosed.certification.maxDeviation <= tol);
  assert.ok(syncedClosed.certification.sampleCount >= 12);

  // Independent dense verification across 200 parameters.
  let indepMax = 0;
  for (let i = 0; i <= 200; i++) {
    const t = i / 200;
    const p3 = evaluateNurbs3(syncedClosed.curve3d, t);
    const pa = evaluateNurbs2(syncedClosed.pcurveA, t);
    const pb = evaluateNurbs2(syncedClosed.pcurveB, t);
    const qa = plane.at(pa);
    const qb = dome.at(pb);
    const dA = Math.hypot(p3[0] - qa[0], p3[1] - qa[1], p3[2] - qa[2]);
    const dB = Math.hypot(p3[0] - qb[0], p3[1] - qb[1], p3[2] - qb[2]);
    indepMax = Math.max(indepMax, dA, dB);
  }
  assert.ok(indepMax <= tol, `independent dense deviation ${indepMax} exceeded ${tol}`);

  // 2) Tilted cylinder-plane ellipse (spans full [0, 2π] cylinder UV domain)
  const cyl = { box: [[0, -6], [2 * Math.PI, 6]], at: ([u, v]) => [10 * Math.cos(u), 10 * Math.sin(u), v] };
  const tiltPlane = { box: [[-14, -14], [14, 14]], at: ([u, v]) => [u, v, 0.25 * u + 0.1 * v] };
  const ellChains = intersectPatches(cyl, tiltPlane, { step: 0.8, tolerance: 1e-6, grid: 16, adaptiveStep: true });
  assert.equal(ellChains.length, 1);
  const syncedEll = fitSynchronizedIntersectionCurve(ellChains[0], cyl, tiltPlane, { tolerance: tol });
  assert.deepEqual(syncedEll.curve3d.knots, syncedEll.pcurveA.knots);
  assert.deepEqual(syncedEll.curve3d.knots, syncedEll.pcurveB.knots);
  assert.equal(syncedEll.certification.certified, true, `ellipse maxDeviation=${syncedEll.certification.maxDeviation}`);
  assert.ok(syncedEll.certification.maxDeviation <= tol);
});

test('#1543 Phase 2: fitSynchronizedIntersectionCurve certifies open non-planar sphere-cylinder intersection', () => {
  const R = 10;
  const sphere = {
    box: [[-Math.PI / 2 + 0.1, -Math.PI / 3], [Math.PI / 2 - 0.1, Math.PI / 3]],
    at: ([u, v]) => [R * Math.cos(v) * Math.cos(u), R * Math.cos(v) * Math.sin(u), R * Math.sin(v)],
  };
  const cyl = {
    box: [[-Math.PI / 2, -6], [Math.PI / 2, 6]],
    at: ([u, v]) => [4 + 6 * Math.cos(u), 6 * Math.sin(u), v],
  };
  const chains = intersectPatches(sphere, cyl, { step: 0.6, tolerance: 1e-6, grid: 20 });
  assert.ok(chains.length >= 1);

  const tol = 1e-4;
  const synced = fitSynchronizedIntersectionCurve(chains[0], sphere, cyl, { tolerance: tol });
  assert.deepEqual(synced.curve3d.knots, synced.pcurveA.knots);
  assert.deepEqual(synced.curve3d.knots, synced.pcurveB.knots);
  assert.equal(synced.certification.certified, true, `maxDeviation=${synced.certification.maxDeviation}`);
  assert.ok(synced.certification.maxDeviation <= tol);
});

test('#1543 Phase 2: evaluateNurbs2D2 computes exact analytic 1st and 2nd derivatives on a rational quarter-circle', () => {
  const r = 5;
  const w = Math.SQRT1_2;
  const arcNurbs = {
    degree: 2,
    knots: [0, 0, 0, 1, 1, 1],
    controlPoints: [[r, 0], [r, r], [0, r]],
    weights: [1, w, 1],
  };
  for (const u of [0, 0.25, 0.5, 0.75, 1]) {
    const { point, d1, d2 } = evaluateNurbs2D2(arcNurbs, u);
    assert.ok(Math.abs(Math.hypot(point[0], point[1]) - r) < 1e-12);
    const speed = Math.hypot(d1[0], d1[1]);
    const kappa = (d1[0] * d2[1] - d1[1] * d2[0]) / (speed * speed * speed);
    assert.ok(Math.abs(kappa - 1 / r) < 1e-12, `at u=${u} expected curvature ${1 / r}, got ${kappa}`);
  }
});

test('#1543 Phase 2: curved-arrangement NURBS convex-hull pruning avoids polyline sampling on separated segments and preserves exact Boolean area', () => {
  const nurbsA = {
    degree: 2,
    knots: [0, 0, 0, 1, 1, 1],
    controlPoints: [[0, 0], [5, 2], [10, 0]],
    weights: [1, 1, 1],
  };
  const nurbsB = {
    degree: 2,
    knots: [0, 0, 0, 1, 1, 1],
    controlPoints: [[0, 5], [5, 3], [10, 5]],
    weights: [1, 1, 1],
  };
  let evalsA = 0, evalsB = 0;
  const segA = { kind: 'curve', t0: 0, t1: 1, nurbs: nurbsA, f: t => { evalsA++; return evaluateNurbs2(nurbsA, t); } };
  const segB = { kind: 'curve', t0: 0, t1: 1, nurbs: nurbsB, f: t => { evalsB++; return evaluateNurbs2(nurbsB, t); } };

  const hits = intersectSegments(segA, segB, 1e-6);
  assert.equal(hits.length, 0);
  assert.equal(evalsA, 0, 'convex-hull SAT pruning should reject separated NURBS curves without sampling f');
  assert.equal(evalsB, 0, 'convex-hull SAT pruning should reject separated NURBS curves without sampling f');

  // Verify Boolean of a NURBS quarter-circle wedge vs a rectangle uses analytic derivatives cleanly.
  const r = 4, w = Math.SQRT1_2;
  const qArc = {
    degree: 2,
    knots: [0, 0, 0, 1, 1, 1],
    controlPoints: [[r, 0], [r, r], [0, r]],
    weights: [1, w, 1],
  };
  const wedge = {
    outer: [
      { kind: 'line', a: [0, 0], b: [r, 0] },
      { kind: 'curve', t0: 0, t1: 1, nurbs: qArc, f: t => evaluateNurbs2(qArc, t) },
      { kind: 'line', a: [0, r], b: [0, 0] },
    ],
    holes: [],
  };
  const box = {
    outer: [
      { kind: 'line', a: [0, 0], b: [2, 0] },
      { kind: 'line', a: [2, 0], b: [2, 5] },
      { kind: 'line', a: [2, 5], b: [0, 5] },
      { kind: 'line', a: [0, 5], b: [0, 0] },
    ],
    holes: [],
  };
  const inter = booleanCurveRegions([wedge.outer], [box.outer], 'intersection');
  assert.equal(inter.length, 1);
  // Exact area of intersection of x^2+y^2<=16 (x>=0,y>=0) with 0<=x<=2:
  // integral_0^2 sqrt(16 - x^2) dx = 0.5*(2*sqrt(12) + 16*asin(0.5)) = 2*sqrt(3) + 4*pi/3
  const expectedArea = 2 * Math.sqrt(3) + (4 * Math.PI) / 3;
  const actualArea = regionArea(inter[0]);
  assert.ok(Math.abs(actualArea - expectedArea) < 1e-6, `expected area ${expectedArea}, got ${actualArea}`);
  // Distance check on a NURBS curve still works accurately
  assert.ok(segDistance(wedge.outer[1], [r * Math.SQRT1_2, r * Math.SQRT1_2]) < 1e-10);
});
