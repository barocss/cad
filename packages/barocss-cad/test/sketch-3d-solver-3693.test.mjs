import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSketch3DSplineCurve,
  buildCurveOnFace3D,
  solveSketch3D,
  evaluateCurve,
  evaluateCurveD1,
  evaluateSurface,
} from '../dist/index.js';

function vDist(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function vNorm(a) {
  const len = Math.hypot(a[0], a[1], a[2]);
  return len > 1e-15 ? [a[0] / len, a[1] / len, a[2] / len] : [0, 0, 0];
}

function vDot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function makePlaneSurface(id, zHeight, halfSize) {
  return {
    kind: 'surface',
    id,
    degreeU: 1,
    degreeV: 1,
    knotsU: [0, 0, 1, 1],
    knotsV: [0, 0, 1, 1],
    controlPoints: [
      [[-halfSize, -halfSize, zHeight], [-halfSize, halfSize, zHeight]],
      [[halfSize, -halfSize, zHeight], [halfSize, halfSize, zHeight]],
    ],
    weights: [
      [1, 1],
      [1, 1],
    ],
  };
}

function makeCylinderSurface(id, radius, height) {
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
    weights: [
      [1, 1],
      [w, w],
      [1, 1],
    ],
  };
}

function assertValidNurbsCurve(curve, label) {
  assert.ok(curve.degree >= 1, `${label}: degree >= 1`);
  assert.ok(
    curve.controlPoints.length >= curve.degree + 1,
    `${label}: nCtrl (${curve.controlPoints.length}) >= degree + 1 (${curve.degree + 1})`,
  );
  assert.equal(
    curve.knots.length,
    curve.controlPoints.length + curve.degree + 1,
    `${label}: knots.length === nCtrl + degree + 1`,
  );
  assert.equal(curve.weights.length, curve.controlPoints.length, `${label}: weights length matches controlPoints`);
  for (let i = 1; i < curve.knots.length; i++) {
    assert.ok(curve.knots[i] >= curve.knots[i - 1], `${label}: non-decreasing knots`);
  }
  for (const cp of curve.controlPoints) {
    assert.ok(cp.every((c) => Number.isFinite(c)), `${label}: finite control points`);
  }
}

test('Fix 1: 2-point spline with single endpoint tangent produces valid NURBS and exact tangent (#3693)', () => {
  // startTangent only (unit vector)
  const spStart = buildSketch3DSplineCurve({
    id: 'sp_2pt_t0',
    kind: 'spline',
    points: [
      [0, 0, 0],
      [10, 5, 2],
    ],
    startTangent: [1, 0, 0],
  });
  assertValidNurbsCurve(spStart, 'sp_2pt_t0');
  assert.ok(vDist(evaluateCurve(spStart, 0), [0, 0, 0]) < 1e-9);
  assert.ok(vDist(evaluateCurve(spStart, 1), [10, 5, 2]) < 1e-9);
  const d1Start = evaluateCurveD1(spStart, 0);
  const tStart = vNorm(d1Start.derivative);
  assert.ok(vDot(tStart, [1, 0, 0]) > 1 - 1e-9, `Expected start tangent [1,0,0], got ${tStart}`);

  // endTangent only (non-unit explicit derivative vector)
  const endTan = [0, 8, 6];
  const spEnd = buildSketch3DSplineCurve({
    id: 'sp_2pt_t1',
    kind: 'spline',
    points: [
      [1, 2, 3],
      [11, 7, 5],
    ],
    endTangent: endTan,
  });
  assertValidNurbsCurve(spEnd, 'sp_2pt_t1');
  assert.ok(vDist(evaluateCurve(spEnd, 0), [1, 2, 3]) < 1e-9);
  assert.ok(vDist(evaluateCurve(spEnd, 1), [11, 7, 5]) < 1e-9);
  const d1End = evaluateCurveD1(spEnd, 1);
  assert.ok(
    vDist(d1End.derivative, endTan) < 1e-7,
    `Expected exact end derivative ${endTan}, got ${d1End.derivative}`,
  );
});

test('Fix 2a: equal-curvature (G2) persists across multi-iteration constraint rebuilds (#3693)', () => {
  const planeZ0 = makePlaneSurface('plane_z0', 0, 50);

  const res = solveSketch3D({
    entities: [
      {
        id: 'arc_ref',
        kind: 'arc',
        center: [0, 0, 0],
        normal: [0, 0, 1],
        startPoint: [10, 0, 0],
        sweepAngleDeg: 90,
      },
      {
        id: 'spl_g2',
        kind: 'spline',
        points: [
          [0.5, 10.5, 1.5],
          [-6, 11, 2],
          [-12, 8, 1],
          [-18, 4, 2.5],
        ],
      },
      {
        id: 'line_link',
        kind: 'line',
        start: [-19, 3, 1],
        end: [-28, 0, 0],
      },
    ],
    constraints: [
      { id: 'fix_arc', kind: 'fixed', entityId: 'arc_ref' },
      { id: 'spl_on_plane', kind: 'on-surface', entityId: 'spl_g2', surface: planeZ0, target: 'all-points' },
      { id: 'line_on_plane', kind: 'on-surface', entityId: 'line_link', surface: planeZ0, target: 'all-points' },
      { id: 'join_arc_spl', kind: 'coincident', entityA: 'arc_ref', endA: 'end', entityB: 'spl_g2', endB: 'start' },
      { id: 'join_spl_line', kind: 'coincident', entityA: 'spl_g2', endA: 'end', entityB: 'line_link', endB: 'start' },
      { id: 'g1_arc_spl', kind: '3d-tangent', entityA: 'arc_ref', endA: 'end', entityB: 'spl_g2', endB: 'start' },
      { id: 'g2_arc_spl', kind: 'equal-curvature', entityA: 'arc_ref', endA: 'end', entityB: 'spl_g2', endB: 'start' },
    ],
  });

  assert.equal(res.converged, true, `Expected convergence: ${JSON.stringify(res.constraints)}`);
  const arcEnt = res.entities.find((e) => e.id === 'arc_ref');
  const splEnt = res.entities.find((e) => e.id === 'spl_g2');
  assertValidNurbsCurve(splEnt.curve, 'spl_g2');
  assert.ok(vDist(arcEnt.endPoint, splEnt.startPoint) < 1e-6);
  assert.ok(vDist(arcEnt.endCurvatureVec, splEnt.startCurvatureVec) < 1e-5,
    `G2 curvature vector mismatch: arc=${arcEnt.endCurvatureVec} spl=${splEnt.startCurvatureVec}`);
  assert.ok(Math.abs(splEnt.startPoint[2]) < 1e-6);
  assert.ok(Math.abs(splEnt.endPoint[2]) < 1e-6);
});

test('Fix 2b: 4-CP cubic spline inserts knots so G2 at both ends never clobbers opposite G1 handles (#3693)', () => {
  const res = solveSketch3D({
    entities: [
      {
        id: 'arc_left',
        kind: 'arc',
        center: [0, 0, 0],
        normal: [0, 0, 1],
        startPoint: [10, 0, 0],
        sweepAngleDeg: 90,
      },
      {
        id: 'arc_right',
        kind: 'arc',
        center: [-20, 0, 0],
        normal: [0, 0, 1],
        startPoint: [-20, 10, 0],
        sweepAngleDeg: 90,
      },
      {
        id: 'bridge_4cp',
        kind: 'spline',
        points: [
          [0, 10, 0],
          [-20, 10, 0],
        ],
        startTangent: [-1, 0, 0],
        endTangent: [-1, 0, 0],
      },
    ],
    constraints: [
      { id: 'fix_l', kind: 'fixed', entityId: 'arc_left' },
      { id: 'fix_r', kind: 'fixed', entityId: 'arc_right' },
      { id: 'c_l', kind: 'coincident', entityA: 'arc_left', endA: 'end', entityB: 'bridge_4cp', endB: 'start' },
      { id: 'c_r', kind: 'coincident', entityA: 'bridge_4cp', endA: 'end', entityB: 'arc_right', endB: 'start' },
      { id: 't_l', kind: '3d-tangent', entityA: 'arc_left', endA: 'end', entityB: 'bridge_4cp', endB: 'start' },
      { id: 't_r', kind: '3d-tangent', entityA: 'bridge_4cp', endA: 'end', entityB: 'arc_right', endB: 'start' },
      { id: 'k_l', kind: 'equal-curvature', entityA: 'arc_left', endA: 'end', entityB: 'bridge_4cp', endB: 'start' },
      { id: 'k_r', kind: 'equal-curvature', entityA: 'bridge_4cp', endA: 'end', entityB: 'arc_right', endB: 'start' },
    ],
  });

  assert.equal(res.converged, true, `Expected 4-CP dual-G2 convergence: ${JSON.stringify(res.constraints)}`);
  assert.ok(res.maxResidualMM < 1e-6);
  assert.ok(res.maxAngleErrorDeg < 1e-3, `Expected G1 preserved at both ends, got ${res.maxAngleErrorDeg} deg`);
  assert.ok(res.maxCurvatureError < 1e-5, `Expected G2 at both ends, got ${res.maxCurvatureError}`);

  const leftEnt = res.entities.find((e) => e.id === 'arc_left');
  const rightEnt = res.entities.find((e) => e.id === 'arc_right');
  const bridgeEnt = res.entities.find((e) => e.id === 'bridge_4cp');
  assertValidNurbsCurve(bridgeEnt.curve, 'bridge_4cp');
  assert.ok(bridgeEnt.curve.controlPoints.length >= 6, 'Boehm knot insertion must ensure >= 6 CPs');
  assert.ok(vDist(leftEnt.endCurvatureVec, bridgeEnt.startCurvatureVec) < 1e-5);
  assert.ok(vDist(rightEnt.startCurvatureVec, bridgeEnt.endCurvatureVec) < 1e-5);
});

test('Fix 2c: equal-curvature diagnostic rejects opposite-direction S-inflection & 3D plane-twisted curvature (#3693)', () => {
  // Opposite-direction S-inflection: same |kappa| = 0.1, opposite curvature vectors [0,-0.1,0] vs [0,+0.1,0]
  const resInflection = solveSketch3D({
    entities: [
      {
        id: 'arc_down',
        kind: 'arc',
        center: [0, 0, 0],
        normal: [0, 0, 1],
        startPoint: [10, 0, 0],
        sweepAngleDeg: 90,
      },
      {
        id: 'arc_up',
        kind: 'arc',
        center: [0, 20, 0],
        normal: [0, 0, -1],
        startPoint: [0, 10, 0],
        sweepAngleDeg: 90,
      },
    ],
    constraints: [
      { id: 'fix_a', kind: 'fixed', entityId: 'arc_down' },
      { id: 'fix_b', kind: 'fixed', entityId: 'arc_up' },
      { id: 'g2_s', kind: 'equal-curvature', entityA: 'arc_down', endA: 'end', entityB: 'arc_up', endB: 'start' },
    ],
  });

  assert.equal(resInflection.converged, false);
  const g2Diag = resInflection.constraints.find((c) => c.id === 'g2_s');
  assert.equal(g2Diag.satisfied, false, 'S-inflection must NOT be reported as satisfied');
  assert.ok(
    Math.abs(g2Diag.curvatureError - 0.2) < 1e-4,
    `Expected curvature vector error ~0.2 for S-inflection, got ${g2Diag.curvatureError}`,
  );

  // Orthogonal osculating planes: |kappa| = 0.1 in XY vs |kappa| = 0.1 in XZ -> error = 0.1 * sqrt(2)
  const resTwisted = solveSketch3D({
    entities: [
      {
        id: 'arc_xy',
        kind: 'arc',
        center: [0, 0, 0],
        normal: [0, 0, 1],
        startPoint: [10, 0, 0],
        sweepAngleDeg: 90,
      },
      {
        id: 'arc_xz',
        kind: 'arc',
        center: [0, 10, 10],
        normal: [0, 1, 0],
        startPoint: [0, 10, 0],
        sweepAngleDeg: 90,
      },
    ],
    constraints: [
      { id: 'fix_xy', kind: 'fixed', entityId: 'arc_xy' },
      { id: 'fix_xz', kind: 'fixed', entityId: 'arc_xz' },
      { id: 'g2_twist', kind: 'equal-curvature', entityA: 'arc_xy', endA: 'end', entityB: 'arc_xz', endB: 'start' },
    ],
  });

  assert.equal(resTwisted.converged, false);
  const twistDiag = resTwisted.constraints.find((c) => c.id === 'g2_twist');
  assert.equal(twistDiag.satisfied, false);
  assert.ok(
    Math.abs(twistDiag.curvatureError - 0.1 * Math.SQRT2) < 1e-4,
    `Expected 3D orthogonal curvature vector error ~0.1414, got ${twistDiag.curvatureError}`,
  );

  // Free spline initially curving in the OPPOSITE direction gets corrected to match vector direction
  const resFlipFix = solveSketch3D({
    entities: [
      {
        id: 'arc_ref',
        kind: 'arc',
        center: [0, 0, 0],
        normal: [0, 0, 1],
        startPoint: [10, 0, 0],
        sweepAngleDeg: 90,
      },
      {
        id: 'spl_s_initial',
        kind: 'spline',
        points: [
          [0, 10, 0],
          [-5, 13, 0],
          [-10, 20, 0],
        ],
        startTangent: [-1, 0, 0],
      },
    ],
    constraints: [
      { id: 'fix_ref', kind: 'fixed', entityId: 'arc_ref' },
      { id: 'c_j', kind: 'coincident', entityA: 'arc_ref', endA: 'end', entityB: 'spl_s_initial', endB: 'start' },
      { id: 't_j', kind: '3d-tangent', entityA: 'arc_ref', endA: 'end', entityB: 'spl_s_initial', endB: 'start' },
      { id: 'k_j', kind: 'equal-curvature', entityA: 'arc_ref', endA: 'end', entityB: 'spl_s_initial', endB: 'start' },
    ],
  });
  assert.equal(resFlipFix.converged, true, `Expected S-inflection spline to converge: ${JSON.stringify(resFlipFix.constraints)}`);
  const refEnt = resFlipFix.entities.find((e) => e.id === 'arc_ref');
  const splFix = resFlipFix.entities.find((e) => e.id === 'spl_s_initial');
  assert.ok(vDist(refEnt.endCurvatureVec, splFix.startCurvatureVec) < 1e-5);
});

test('Fix 3: 360-degree full-circle arc survives coincident, on-surface, and G2 constraints without crash (#3693)', () => {
  const planeZ5 = makePlaneSurface('plane_z5', 5, 50);

  const res = solveSketch3D({
    entities: [
      {
        id: 'anchor_line',
        kind: 'line',
        start: [22, 0, 5],
        end: [12, 0, 5],
      },
      {
        id: 'full_circle',
        kind: 'arc',
        center: [0, 0, 2],
        normal: [0, 0, 1],
        startPoint: [10, 0, 2],
        sweepAngleDeg: 360,
      },
      {
        id: 'full_circle_neg',
        kind: 'arc',
        center: [0, 25, 2],
        normal: [0, 0, 1],
        startPoint: [8, 25, 2],
        sweepAngleDeg: -360,
      },
      {
        id: 'tangent_spline',
        kind: 'spline',
        points: [
          [12.5, 0.5, 5.5],
          [12, 6, 5],
          [8, 12, 5],
        ],
      },
    ],
    constraints: [
      { id: 'fix_anchor', kind: 'fixed', entityId: 'anchor_line' },
      { id: 'circ_on_z5', kind: 'on-surface', entityId: 'full_circle', surface: planeZ5, target: 'all-points' },
      { id: 'circ_neg_on_z5', kind: 'on-surface', entityId: 'full_circle_neg', surface: planeZ5, target: 'all-points' },
      { id: 'circ_join_start', kind: 'coincident', entityA: 'anchor_line', endA: 'end', entityB: 'full_circle', endB: 'start' },
      { id: 'spl_join_end', kind: 'coincident', entityA: 'full_circle', endA: 'end', entityB: 'tangent_spline', endB: 'start' },
      { id: 'spl_g1', kind: '3d-tangent', entityA: 'full_circle', endA: 'end', entityB: 'tangent_spline', endB: 'start' },
      { id: 'spl_g2', kind: 'equal-curvature', entityA: 'full_circle', endA: 'end', entityB: 'tangent_spline', endB: 'start' },
    ],
  });

  assert.equal(res.converged, true, `Expected full-circle sketch convergence: ${JSON.stringify(res.constraints)}`);
  const circEnt = res.entities.find((e) => e.id === 'full_circle');
  const circNegEnt = res.entities.find((e) => e.id === 'full_circle_neg');
  const splEnt = res.entities.find((e) => e.id === 'tangent_spline');

  assert.ok(vDist(circEnt.startPoint, [12, 0, 5]) < 1e-4);
  assert.ok(vDist(circEnt.endPoint, [12, 0, 5]) < 1e-4);
  assert.ok(vDist(circEnt.startPoint, circEnt.endPoint) < 1e-9, 'Full circle seam must be closed');
  assert.ok(Math.abs(circEnt.arcLengthMM - 20 * Math.PI) < 0.05, `Expected ~20*pi, got ${circEnt.arcLengthMM}`);
  assert.ok(Math.abs(circNegEnt.arcLengthMM - 16 * Math.PI) < 0.05, `Expected ~16*pi, got ${circNegEnt.arcLengthMM}`);

  // Verify every sample on full_circle lies on z=5 with exact radius 10
  const cx = circEnt.startPoint[0] - 10;
  const cy = circEnt.startPoint[1];
  const cz = circEnt.startPoint[2];
  for (let i = 0; i <= 16; i++) {
    const p = evaluateCurve(circEnt.curve, i / 16);
    assert.ok(Math.abs(p[2] - cz) < 1e-6, `Expected coplanar z=${cz}, got ${p[2]}`);
    assert.ok(Math.abs(p[2] - 5) < 1e-4, `Expected z~5, got ${p[2]}`);
    const r = Math.hypot(p[0] - cx, p[1] - cy);
    assert.ok(Math.abs(r - 10) < 1e-6, `Expected exact radius 10, got ${r}`);
  }
  assert.ok(vDist(circEnt.endCurvatureVec, splEnt.startCurvatureVec) < 1e-5);
});

test('Fix 4: traceGeodesicUv clips cleanly at surface boundary without duplicate points or boundary sliding (#3693)', () => {
  // Flat plane [-10, 10] x [-10, 10] at z = 0; UV domain [0, 1] x [0, 1]
  // Starting at (0.5, 0.5) -> (0, 0, 0) in direction (1, 0.5) hits u = 1 at v = 0.75 -> (10, 5, 0)
  // Exact geodesic distance to boundary = hypot(10, 5) = 5 * sqrt(5) ~= 11.180339887
  const plane = makePlaneSurface('plane_geo', 0, 10);
  const resPlane = buildCurveOnFace3D({
    id: 'geo_clip_plane',
    kind: 'curve-on-face',
    surface: plane,
    mode: 'geodesic',
    startUv: [0.5, 0.5],
    initialDirUv: [1, 0.5],
    lengthMM: 50,
    samples: 40,
  });

  const endUv = evaluateCurve(resPlane.pcurve, 1);
  const endPt = evaluateCurve(resPlane.curve, 1);
  const expectedLen = Math.hypot(10, 5);

  assert.ok(Math.abs(endUv[0] - 1) < 1e-6, `Expected boundary exit u=1, got ${endUv[0]}`);
  assert.ok(Math.abs(endUv[1] - 0.75) < 1e-6, `Expected exact boundary exit v=0.75 (no sliding), got ${endUv[1]}`);
  assert.ok(vDist(endPt, [10, 5, 0]) < 1e-5, `Expected exit point [10,5,0], got ${endPt}`);
  assert.ok(
    Math.abs(resPlane.arcLengthMM - expectedLen) < 1e-3,
    `Expected clipped arcLength ~${expectedLen}, got ${resPlane.arcLengthMM}`,
  );
  assert.ok(
    resPlane.maxGeodesicCurvature < 1e-5,
    `Expected zero geodesic curvature on plane (no boundary kink), got ${resPlane.maxGeodesicCurvature}`,
  );

  // Verify no collapsed/duplicate trailing points on pcurve
  const pCps = resPlane.pcurve.controlPoints;
  assert.ok(pCps.length < 41, `Expected early termination before 40 steps, got ${pCps.length} CPs`);
  for (let i = 1; i < pCps.length; i++) {
    assert.ok(
      Math.hypot(pCps[i][0] - pCps[i - 1][0], pCps[i][1] - pCps[i - 1][1]) > 1e-5,
      `Duplicate/collapsed pcurve control point at index ${i}`,
    );
  }

  // Curved cylinder surface: geodesic exiting u = 1 or v = 1 boundary cleanly
  const cyl = makeCylinderSurface('cyl_geo_clip', 20, 40);
  const resCyl = buildCurveOnFace3D({
    id: 'geo_clip_cyl',
    kind: 'curve-on-face',
    surface: cyl,
    mode: 'geodesic',
    startUv: [0.5, 0.5],
    initialDirUv: [1, 0.25],
    lengthMM: 120,
    samples: 48,
  });
  const cylEndUv = evaluateCurve(resCyl.pcurve, 1);
  assert.ok(
    Math.abs(cylEndUv[0] - 1) < 1e-4 || Math.abs(cylEndUv[1] - 1) < 1e-4,
    `Expected cylinder geodesic to terminate on boundary, got uv=${cylEndUv}`,
  );
  assert.ok(resCyl.arcLengthMM < 30, `Expected clipped cylinder geodesic < 30mm (not 120mm sliding), got ${resCyl.arcLengthMM}`);
  assert.ok(resCyl.maxSurfaceDeviationMM < 1e-2);
  assert.ok(resCyl.maxGeodesicCurvature < 0.02, `Expected low geodesic curvature, got ${resCyl.maxGeodesicCurvature}`);

  // Verify the final sample on cylinder matches evaluateSurface(cyl, endUv)
  const cylEnd3 = evaluateCurve(resCyl.curve, 1);
  const cylSurf3 = evaluateSurface(cyl, cylEndUv[0], cylEndUv[1]);
  assert.ok(vDist(cylEnd3, cylSurf3) < 1e-5);

  // Starting on boundary heading strictly outward throws [INVALID_INPUT]
  assert.throws(
    () =>
      buildCurveOnFace3D({
        id: 'geo_outward',
        kind: 'curve-on-face',
        surface: plane,
        mode: 'geodesic',
        startUv: [1, 0.5],
        initialDirUv: [1, 0],
        lengthMM: 10,
      }),
    /\[INVALID_INPUT\]/,
  );
});

test('#5275: 3d-tangent enforces topological polarity (no 180 deg hairpin), closed spline has 0 deg seam kink, and equal-curvature stays on-surface', () => {
  const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const norm3 = (v) => {
    const l = Math.hypot(v[0], v[1], v[2]);
    return [v[0] / l, v[1] / l, v[2] / l];
  };

  // 1. 3d-tangent end->start must align +T_A = +T_B even when initial angle > 90 deg (no 180 deg hairpin)
  const hairpinRes = solveSketch3D({
    entities: [
      { id: 'L1', kind: 'line', start: [0, 0, 0], end: [25, 0, 0] },
      { id: 'S2', kind: 'spline', points: [[25, 0, 0], [18, 5, 1], [8, 11, 1.5]] },
    ],
    constraints: [
      { id: 'fix_L1', kind: 'fixed', entityId: 'L1' },
      { id: 'c_join', kind: 'coincident', entityA: 'L1', endA: 'end', entityB: 'S2', endB: 'start' },
      { id: 't_join', kind: '3d-tangent', entityA: 'L1', endA: 'end', entityB: 'S2', endB: 'start' },
    ],
  });
  assert.equal(hairpinRes.converged, true, `hairpin solve failed: ${JSON.stringify(hairpinRes.constraints)}`);
  const l1 = hairpinRes.entities.find(e => e.id === 'L1');
  const s2 = hairpinRes.entities.find(e => e.id === 'S2');
  const signedCos = dot3(l1.endTangent, s2.startTangent);
  assert.ok(signedCos > 0.9999, `expected +1 tangent alignment (0 deg turn), got dot=${signedCos}`);

  // Opposite-polarity (end->end) must enforce opposing tangents (T_A = -T_B)
  const endToEndRes = solveSketch3D({
    entities: [
      { id: 'LA', kind: 'line', start: [0, 0, 0], end: [25, 0, 0] },
      { id: 'SB', kind: 'spline', points: [[8, 11, 1.5], [18, 5, 1], [25, 0, 0]] },
    ],
    constraints: [
      { id: 'fix_LA', kind: 'fixed', entityId: 'LA' },
      { id: 'c_ee', kind: 'coincident', entityA: 'LA', endA: 'end', entityB: 'SB', endB: 'end' },
      { id: 't_ee', kind: '3d-tangent', entityA: 'LA', endA: 'end', entityB: 'SB', endB: 'end' },
    ],
  });
  assert.equal(endToEndRes.converged, true);
  const la = endToEndRes.entities.find(e => e.id === 'LA');
  const sb = endToEndRes.entities.find(e => e.id === 'SB');
  assert.ok(dot3(la.endTangent, sb.endTangent) < -0.9999, `expected opposing end->end tangents, got dot=${dot3(la.endTangent, sb.endTangent)}`);

  // 2. Closed 3D spline must have C1/C2 seam continuity (0 deg seam tangent kink) for 3, 4, and 5 points
  const closedLoops = [
    [[10, 0, 0], [0, 12, 4], [-10, -4, -3]],
    [[12, 0, 0], [2, 14, 5], [-12, 2, -2], [-1, -11, 3]],
    [[15, 0, 0], [5, 12, 4], [-8, 9, -2], [-14, -5, 3], [2, -13, -4]],
  ];
  for (let idx = 0; idx < closedLoops.length; idx++) {
    const curve = buildSketch3DSplineCurve({ id: `loop_${idx}`, kind: 'spline', points: closedLoops[idx], closed: true });
    const [u0, u1] = [curve.knots[curve.degree], curve.knots[curve.controlPoints.length]];
    const p0 = evaluateCurve(curve, u0);
    const p1 = evaluateCurve(curve, u1);
    assert.ok(vDist(p0, p1) < 1e-8, `closed loop ${idx} seam G0 gap=${vDist(p0, p1)}`);
    const eps = 1e-6 * (u1 - u0);
    const tStart = norm3(evaluateCurve(curve, u0 + eps).map((v, k) => v - p0[k]));
    const tEnd = norm3(p1.map((v, k) => v - evaluateCurve(curve, u1 - eps)[k]));
    const seamKinkDeg = (Math.acos(Math.max(-1, Math.min(1, dot3(tStart, tEnd)))) * 180) / Math.PI;
    assert.ok(seamKinkDeg < 0.05, `closed loop ${idx} seam tangent kink=${seamKinkDeg.toFixed(4)} deg (expected < 0.05 deg)`);
  }

  // 3. on-surface + coincident + 3d-tangent + equal-curvature on R=25mm cylinder stays on surface (<= 1e-4 mm)
  const cyl = makeCylinderSurface('cyl_5275', 25, 40);
  const surfRes = solveSketch3D({
    entities: [
      {
        id: 'A1',
        kind: 'arc',
        center: [0, 0, 10],
        normal: [0, 0, 1],
        startPoint: [25, 0, 10],
        sweepAngleDeg: 45,
      },
      {
        id: 'S1',
        kind: 'spline',
        points: [
          [25 * Math.cos(Math.PI / 4), 25 * Math.sin(Math.PI / 4), 10],
          [25 * Math.cos(Math.PI / 3), 25 * Math.sin(Math.PI / 3), 13],
          [25 * Math.cos((5 * Math.PI) / 12), 25 * Math.sin((5 * Math.PI) / 12), 18],
          [0, 25, 24],
        ],
      },
    ],
    constraints: [
      { id: 'fix_a1', kind: 'fixed', entityId: 'A1' },
      { id: 's1_on_cyl', kind: 'on-surface', entityId: 'S1', surface: cyl, target: 'all-points' },
      { id: 'c_a1_s1', kind: 'coincident', entityA: 'A1', endA: 'end', entityB: 'S1', endB: 'start' },
      { id: 't_a1_s1', kind: '3d-tangent', entityA: 'A1', endA: 'end', entityB: 'S1', endB: 'start' },
      { id: 'k_a1_s1', kind: 'equal-curvature', entityA: 'A1', endA: 'end', entityB: 'S1', endB: 'start' },
    ],
  });
  assert.equal(surfRes.converged, true, `cylinder G2 solve failed: ${JSON.stringify(surfRes.constraints)}`);
  const s1Ent = surfRes.entities.find(e => e.id === 'S1');
  const [su0, su1] = [s1Ent.curve.knots[s1Ent.curve.degree], s1Ent.curve.knots[s1Ent.curve.controlPoints.length]];
  let maxRadialDrift = 0;
  for (let k = 0; k <= 40; k++) {
    const p = evaluateCurve(s1Ent.curve, su0 + ((su1 - su0) * k) / 40);
    const drift = Math.abs(Math.hypot(p[0], p[1]) - 25);
    if (drift > maxRadialDrift) maxRadialDrift = drift;
  }
  assert.ok(maxRadialDrift <= 1e-4, `expected spline to stay on R=25 cylinder (<= 1e-4 mm), got maxRadialDrift=${maxRadialDrift.toFixed(6)} mm`);
  const onSurfDiag = surfRes.constraints.find(c => c.id === 's1_on_cyl');
  assert.ok(onSurfDiag.satisfied);
  assert.ok(onSurfDiag.residualMM <= 1e-4);
});
