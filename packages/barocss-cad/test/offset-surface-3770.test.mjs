import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildInterpolatingSurface,
  evaluateSurface,
  isOffsetSurfaceError,
  makeExactSphereCapSurface,
  makeExactTorusPatchSurface,
  offsetSurface,
} from '../dist/index.js';

function makePlaneSurface(id = 'flat_3770') {
  return {
    kind: 'surface',
    id,
    degreeU: 1,
    degreeV: 1,
    knotsU: [0, 0, 1, 1],
    knotsV: [0, 0, 1, 1],
    controlPoints: [[[0, 0, 3], [0, 10, 3]], [[20, 0, 3], [20, 10, 3]]],
    weights: [[1, 1], [1, 1]],
  };
}

function makeQuarterCylinderSurface(radius = 20, height = 30, id = 'cyl_3770') {
  const w = Math.SQRT1_2;
  return {
    kind: 'surface',
    id,
    degreeU: 2,
    degreeV: 1,
    knotsU: [0, 0, 0, 1, 1, 1],
    knotsV: [0, 0, 1, 1],
    controlPoints: [
      [[radius, 0, 0], [radius, 0, height]],
      [[radius, radius, 0], [radius, radius, height]],
      [[0, radius, 0], [0, radius, height]],
    ],
    weights: [[1, 1], [w, w], [1, 1]],
  };
}

function makeQuarterConeFrustumSurface(r0 = 6, r1 = 12, height = 8, id = 'cone_3770') {
  const w = Math.SQRT1_2;
  return {
    kind: 'surface',
    id,
    degreeU: 2,
    degreeV: 1,
    knotsU: [0, 0, 0, 1, 1, 1],
    knotsV: [0, 0, 1, 1],
    controlPoints: [
      [[r0, 0, 0], [r1, 0, height]],
      [[r0, r0, 0], [r1, r1, height]],
      [[0, r0, 0], [0, r1, height]],
    ],
    weights: [[1, 1], [w, w], [1, 1]],
  };
}

test('1. #3770: offsetSurface(surface, 0) preserves true surfaceKind & minCurvatureRadiusMM across plane, cylinder, sphere, torus, and freeform NURBS', () => {
  // 1a. Plane -> 'plane', Infinity
  const flat = makePlaneSurface();
  const offFlat = offsetSurface(flat, 0);
  assert.equal(offFlat.surfaceKind, 'plane');
  assert.equal(offFlat.minCurvatureRadiusMM, Infinity);
  assert.equal(offFlat.exact, true);
  assert.equal(offFlat.deviationMM, 0);
  assert.equal(Object.is(offFlat.offsetMM, 0), true);

  // 1b. Cylinder R=20 -> 'cylinder', minCurvatureRadiusMM === 20 (both +0 and -0)
  const cyl = makeQuarterCylinderSurface(20, 30);
  for (const zero of [0, -0]) {
    const offCyl = offsetSurface(cyl, zero);
    assert.equal(offCyl.surfaceKind, 'cylinder', `zero-offset cylinder must not be misclassified as 'plane' (got ${offCyl.surfaceKind})`);
    assert.ok(Math.abs(offCyl.minCurvatureRadiusMM - 20) < 1e-8, `expected R=20, got ${offCyl.minCurvatureRadiusMM}`);
    assert.equal(offCyl.exact, true);
    assert.equal(offCyl.deviationMM, 0);
    assert.equal(Object.is(offCyl.offsetMM, 0), true, 'offsetMM must normalize -0 to +0');
  }
  // Verify returned surface is deep-cloned and geometrically identical
  const offCylClone = offsetSurface(cyl, 0, { id: 'cyl_zero_clone' });
  assert.equal(offCylClone.surface.id, 'cyl_zero_clone');
  offCylClone.surface.controlPoints[0][0][0] = 999;
  assert.equal(cyl.controlPoints[0][0][0], 20, 'mutating zero-offset result must not mutate input surface');

  // 1c. Sphere cap R=25 -> 'sphere', minCurvatureRadiusMM === 25
  const sph = makeExactSphereCapSurface('sph_3770', 25, 20, 70, 90);
  const offSph = offsetSurface(sph, 0);
  assert.equal(offSph.surfaceKind, 'sphere');
  assert.ok(Math.abs(offSph.minCurvatureRadiusMM - 25) < 1e-7, `expected R=25, got ${offSph.minCurvatureRadiusMM}`);
  assert.equal(offSph.exact, true);
  assert.equal(offSph.deviationMM, 0);

  // 1d. Standard torus (R=30, r=10 => min(r, R-r) = 10) AND fat torus (R=16, r=10 => min(r, R-r) = 6)
  const torStd = makeExactTorusPatchSurface('tor_std', 30, 10, 90, -45, 45);
  const offTorStd = offsetSurface(torStd, 0);
  assert.equal(offTorStd.surfaceKind, 'torus');
  assert.ok(Math.abs(offTorStd.minCurvatureRadiusMM - 10) < 1e-5, `expected r=10, got ${offTorStd.minCurvatureRadiusMM}`);
  assert.equal(offTorStd.exact, true);

  const torFat = makeExactTorusPatchSurface('tor_fat', 16, 10, 90, -45, 45);
  const offTorFat = offsetSurface(torFat, 0);
  assert.equal(offTorFat.surfaceKind, 'torus');
  assert.ok(Math.abs(offTorFat.minCurvatureRadiusMM - 6) < 1e-5, `expected R-r=6, got ${offTorFat.minCurvatureRadiusMM}`);
  assert.equal(offTorFat.exact, true);

  // 1e. Freeform NURBS parabolic dome z = -0.02*((x-5)^2 + (y-5)^2) + 4 (exact apex curvature radius = 25 mm)
  const uVals = [0, 3, 7, 10];
  const vVals = [0, 3, 7, 10];
  const domeGrid = uVals.map(x => vVals.map(y => [x, y, -0.02 * ((x - 5) ** 2 + (y - 5) ** 2) + 4]));
  const dome = buildInterpolatingSurface(uVals, vVals, domeGrid, {
    surfaceId: 'nurbs_dome_3770',
    degreeU: 3,
    degreeV: 3,
    maximumBasisEvaluations: 4096,
    maximumEliminationSteps: 2048,
    maximumSurfaceEvaluations: 128,
  }).surface;
  const offDome = offsetSurface(dome, 0);
  assert.equal(offDome.surfaceKind, 'nurbs');
  assert.equal(offDome.exact, true);
  assert.equal(offDome.deviationMM, 0);
  assert.ok(
    Number.isFinite(offDome.minCurvatureRadiusMM) && Math.abs(offDome.minCurvatureRadiusMM - 25) < 0.5,
    `expected ~25 mm dome curvature radius, got ${offDome.minCurvatureRadiusMM}`,
  );
  // Zero-offset points match original surface to machine precision
  const p0 = evaluateSurface(dome, 5, 5);
  const p1 = evaluateSurface(offDome.surface, 5, 5);
  assert.ok(Math.hypot(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]) < 1e-12);

  // 1f. Hyperbolic saddle NURBS patch z = 0.05*(x^2 - y^2) (signed principal curvatures +0.1 and -0.1 => R_min = 10 mm)
  const saddleVals = [-4, -1.5, 1.5, 4];
  const saddleGrid = saddleVals.map(x => saddleVals.map(y => [x, y, 0.05 * (x * x - y * y)]));
  const saddle = buildInterpolatingSurface(saddleVals, saddleVals, saddleGrid, {
    surfaceId: 'nurbs_saddle_3770',
    degreeU: 3,
    degreeV: 3,
    maximumBasisEvaluations: 4096,
    maximumEliminationSteps: 2048,
    maximumSurfaceEvaluations: 128,
  }).surface;
  const offSaddle = offsetSurface(saddle, 0);
  assert.equal(offSaddle.surfaceKind, 'nurbs');
  assert.ok(
    Number.isFinite(offSaddle.minCurvatureRadiusMM) && Math.abs(offSaddle.minCurvatureRadiusMM - 10) < 0.25,
    `expected ~10 mm saddle curvature radius, got ${offSaddle.minCurvatureRadiusMM}`,
  );

  // 1g. Conical frustum (r0=6, r1=12, h=8 => cos(halfAngle) = 8/10 = 0.8 => min radius = 6 / 0.8 = 7.5 mm)
  const cone = makeQuarterConeFrustumSurface(6, 12, 8);
  const offCone = offsetSurface(cone, 0);
  assert.equal(offCone.surfaceKind, 'nurbs');
  assert.ok(
    Number.isFinite(offCone.minCurvatureRadiusMM) && Math.abs(offCone.minCurvatureRadiusMM - 7.5) < 0.1,
    `expected ~7.5 mm cone curvature radius, got ${offCone.minCurvatureRadiusMM}`,
  );
});

test('2. #3770: non-finite offsetMM continues to refuse cleanly with INPUT error', () => {
  const cyl = makeQuarterCylinderSurface(20, 30);
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    assert.throws(
      () => offsetSurface(cyl, bad),
      err => isOffsetSurfaceError(err) && err.code === 'INPUT',
    );
  }
});
