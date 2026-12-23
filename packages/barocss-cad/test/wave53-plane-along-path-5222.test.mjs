import assert from 'node:assert/strict';
import test from 'node:test';
import {
  evaluatePlaneAlongPath,
  measureCurveArcLength,
  PlaneAlongPathError,
} from '../dist/index.js';

function dist(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function dot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

test('#5222 (1/3): high-weight rational NURBS arch (w=1e6) resolves exact boundary-layer arc length and interior station', () => {
  const arch = {
    kind: 'curve',
    id: 'hw_1e6',
    degree: 2,
    knots: [0, 0, 0, 1, 1, 1],
    controlPoints: [
      [0, 0, 0],
      [50, 100, 0],
      [100, 0, 0],
    ],
    weights: [1, 1_000_000, 1],
  };

  // Asymptotic two-leg triangle perimeter = 2 * hypot(50, 100) = 223.60679775 mm
  const expectedAsymptoticLen = 2 * Math.hypot(50, 100);
  const table = measureCurveArcLength(arch, 1e-8);
  assert.ok(
    Math.abs(table.totalLength - expectedAsymptoticLen) < 1e-2,
    `expected ~${expectedAsymptoticLen} mm, got ${table.totalLength} mm`,
  );

  const q1 = evaluatePlaneAlongPath(arch, { t: 0.25 });
  assert.ok(
    dist(q1.origin, [25, 50, 0]) < 1e-2,
    `t=0.25 origin should be near [25, 50, 0], got ${JSON.stringify(q1.origin)}`,
  );
  const q2 = evaluatePlaneAlongPath(arch, { t: 0.5 });
  assert.ok(
    dist(q2.origin, [50, 100, 0]) < 1e-2,
    `t=0.50 apex origin should be near [50, 100, 0], got ${JSON.stringify(q2.origin)}`,
  );
});

test('#5222 (2/3): closed G1 3D spatial loop eliminates spherical holonomy seam jump between t=0 and t=1', () => {
  // 7-point clamped cubic C1 closed 3D loop (11 knots) with matching start/end point & tangent:
  // P0 = P6 = [80, 0, 0], P1 - P0 = P6 - P5 = [0, 45, 30] with equal end knot spans 0.25 => exact C1 closure!
  const closedSpatialLoop = {
    kind: 'curve',
    id: 'closed_3d_loop',
    degree: 3,
    knots: [0, 0, 0, 0, 0.25, 0.5, 0.75, 1, 1, 1, 1],
    controlPoints: [
      [80, 0, 0],
      [80, 45, 30],
      [-70, 85, -35],
      [-90, -10, 40],
      [-40, -85, -30],
      [80, -45, -30],
      [80, 0, 0],
    ],
    weights: [1, 1, 1, 1, 1, 1, 1],
  };

  // Raw open-chain RMF has non-zero spherical holonomy twist at the seam when closePeriodicLoop: false
  const openStart = evaluatePlaneAlongPath(closedSpatialLoop, { t: 0, closePeriodicLoop: false });
  const openEnd = evaluatePlaneAlongPath(closedSpatialLoop, { t: 1, closePeriodicLoop: false });
  assert.ok(dist(openStart.origin, openEnd.origin) < 1e-9);
  assert.ok(dot(openStart.normal, openEnd.normal) > 1 - 1e-9);
  const rawHolonomyCos = Math.max(-1, Math.min(1, dot(openStart.xAxis, openEnd.xAxis)));
  const rawHolonomyDeg = (Math.acos(rawHolonomyCos) * 180) / Math.PI;
  assert.ok(rawHolonomyDeg > 5, `expected measurable 3D loop holonomy > 5 deg, got ${rawHolonomyDeg} deg`);

  // Default periodic closure eliminates seam twist completely (t=0 and t=1 frames match to machine precision)
  const closedStart = evaluatePlaneAlongPath(closedSpatialLoop, { t: 0 });
  const closedEnd = evaluatePlaneAlongPath(closedSpatialLoop, { t: 1 });
  assert.ok(dist(closedStart.xAxis, closedEnd.xAxis) < 1e-10, 'xAxis must close seamlessly at t=0 vs t=1');
  assert.ok(dist(closedStart.yAxis, closedEnd.yAxis) < 1e-10, 'yAxis must close seamlessly at t=0 vs t=1');

  // Near-seam stations approach start frame smoothly
  const nearEnd = evaluatePlaneAlongPath(closedSpatialLoop, { t: 0.999 });
  assert.ok(dot(closedStart.xAxis, nearEnd.xAxis) > 0.999, 'frame must approach t=0 continuously as t -> 1');
});

test('#5222 (3/3): rejects zero referenceDirection [0,0,0] and non-positive or non-finite toleranceMm', () => {
  const line = {
    kind: 'curve',
    id: 'line_guard',
    degree: 1,
    knots: [0, 0, 1, 1],
    controlPoints: [
      [0, 0, 0],
      [50, 0, 0],
    ],
    weights: [1, 1],
  };

  assert.throws(
    () => evaluatePlaneAlongPath(line, { t: 0, referenceDirection: [0, 0, 0] }),
    (e) => e instanceof PlaneAlongPathError && e.code === 'INPUT',
  );
  assert.throws(
    () => evaluatePlaneAlongPath(line, { t: 0.5, referenceDirection: [1e-15, 0, 0] }),
    (e) => e instanceof PlaneAlongPathError && e.code === 'INPUT',
  );

  for (const badTol of [0, -1e-8, -999, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    assert.throws(
      () => measureCurveArcLength(line, badTol),
      (e) => e instanceof PlaneAlongPathError && e.code === 'RANGE',
      `measureCurveArcLength must reject toleranceMm=${String(badTol)}`,
    );
    assert.throws(
      () => evaluatePlaneAlongPath(line, { t: 0.5, toleranceMm: badTol }),
      (e) => e instanceof PlaneAlongPathError && e.code === 'RANGE',
      `evaluatePlaneAlongPath must reject toleranceMm=${String(badTol)}`,
    );
  }
});
