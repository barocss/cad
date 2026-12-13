import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSketch3DArcCurve,
  buildSketch3DConicCurve,
  buildSketch3DSplineCurve,
  buildCurveOnFace3D,
  buildAssociativeSsiCurve3D,
  solveSketch3D,
  evaluateCurve,
  evaluateSurface,
} from '../dist/index.js';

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

test('3D circular arc, conic arc, and clamped G2 spline curves (#3470)', () => {
  const arc = buildSketch3DArcCurve({
    id: 'arc_180',
    kind: 'arc',
    center: [0, 0, 5],
    normal: [0, 0, 1],
    startPoint: [10, 0, 5],
    sweepAngleDeg: 180,
  });
  assert.equal(arc.degree, 2);
  for (let i = 0; i <= 10; i++) {
    const p = evaluateCurve(arc, i / 10);
    const r = Math.hypot(p[0], p[1]);
    assert.ok(Math.abs(r - 10) < 1e-9, `Expected radius 10, got ${r}`);
    assert.ok(Math.abs(p[2] - 5) < 1e-9);
  }

  const conic = buildSketch3DConicCurve({
    id: 'conic_para',
    kind: 'conic',
    start: [0, 0, 0],
    shoulder: [5, 10, 4],
    end: [10, 0, 0],
    rho: 0.5,
  });
  const midConic = evaluateCurve(conic, 0.5);
  assert.ok(Math.abs(midConic[0] - 5) < 1e-9);
  assert.ok(Math.abs(midConic[1] - 5) < 1e-9);
  assert.ok(Math.abs(midConic[2] - 2) < 1e-9);

  const spline = buildSketch3DSplineCurve({
    id: 'spline_g2',
    kind: 'spline',
    points: [
      [0, 0, 0],
      [5, 3, 2],
      [10, 1, 5],
      [15, 0, 6],
    ],
    startTangent: [1, 0, 0],
    endTangent: [1, 0, 0],
  });
  assert.equal(spline.degree, 3);
  const p0 = evaluateCurve(spline, 0);
  const p1 = evaluateCurve(spline, 1);
  assert.ok(Math.hypot(p0[0], p0[1], p0[2]) < 1e-9);
  assert.ok(Math.hypot(p1[0] - 15, p1[1], p1[2] - 6) < 1e-9);
});

test('UV and Geodesic Curve-on-Face + Associative SSI 3D curve (#3470)', () => {
  const cyl = makeCylinderSurface('cyl_r20', 20, 40);

  const cofUv = buildCurveOnFace3D({
    id: 'cof_uv',
    kind: 'curve-on-face',
    surface: cyl,
    mode: 'uv',
    uvPoints: [[0.1, 0.1], [0.5, 0.5], [0.9, 0.85]],
  });
  assert.ok(cofUv.maxSurfaceDeviationMM < 1e-3, `UV dev too large: ${cofUv.maxSurfaceDeviationMM}`);
  assert.ok(cofUv.arcLengthMM > 30);

  const cofGeo = buildCurveOnFace3D({
    id: 'cof_geo',
    kind: 'curve-on-face',
    surface: cyl,
    mode: 'geodesic',
    startUv: [0.1, 0.1],
    initialDirUv: [0.8, 0.6],
    lengthMM: 25,
    samples: 40,
  });
  assert.ok(cofGeo.maxSurfaceDeviationMM < 1e-2, `Geodesic dev too large: ${cofGeo.maxSurfaceDeviationMM}`);
  assert.ok(cofGeo.maxGeodesicCurvature < 0.02, `Expected near-zero geodesic curvature, got ${cofGeo.maxGeodesicCurvature}`);
  assert.ok(Math.abs(cofGeo.arcLengthMM - 25) < 0.5, `Expected ~25mm geodesic, got ${cofGeo.arcLengthMM}`);

  const plane = makePlaneSurface('plane_z15', 15, 30);
  const ssi = buildAssociativeSsiCurve3D({
    id: 'ssi_cyl_plane',
    kind: 'ssi',
    surfaceA: cyl,
    surfaceB: plane,
  });
  assert.ok(ssi.chainCount >= 1);
  assert.ok(ssi.maxDeviationMM < 1e-2);
  assert.ok(Math.abs(ssi.arcLengthMM - 10 * Math.PI) < 0.5, `Expected ~31.42mm SSI arc, got ${ssi.arcLengthMM}`);
  const midSsi = evaluateCurve(ssi.curve, 0.5);
  assert.ok(Math.abs(midSsi[2] - 15) < 1e-2);
  assert.ok(Math.abs(Math.hypot(midSsi[0], midSsi[1]) - 20) < 1e-2);
});

test('solveSketch3D enforces coincident, on-surface, 3d-tangent, and equal-curvature (G2) (#3470)', () => {
  const cyl = makeCylinderSurface('cyl_target', 20, 40);

  const res = solveSketch3D({
    entities: [
      {
        id: 'base_arc',
        kind: 'arc',
        center: [0, 0, 0],
        normal: [0, 0, 1],
        startPoint: [10, 0, 0],
        sweepAngleDeg: 90,
      },
      {
        id: 'blend_spline',
        kind: 'spline',
        points: [
          [0.5, 10.5, 0.2],
          [-6, 11, 1],
          [-12, 8, 3],
          [-18, 4, 5],
        ],
      },
      {
        id: 'surf_line',
        kind: 'line',
        start: [21, 1, 10],
        end: [1, 21, 30],
      },
    ],
    constraints: [
      { id: 'fix_arc', kind: 'fixed', entityId: 'base_arc' },
      { id: 'join_pt', kind: 'coincident', entityA: 'base_arc', endA: 'end', entityB: 'blend_spline', endB: 'start' },
      { id: 'join_g1', kind: '3d-tangent', entityA: 'base_arc', endA: 'end', entityB: 'blend_spline', endB: 'start' },
      { id: 'join_g2', kind: 'equal-curvature', entityA: 'base_arc', endA: 'end', entityB: 'blend_spline', endB: 'start' },
      { id: 'line_on_cyl', kind: 'on-surface', entityId: 'surf_line', surface: cyl, target: 'all-points' },
    ],
  });

  assert.equal(res.converged, true, `Expected convergence, diagnostics: ${JSON.stringify(res.constraints)}`);
  assert.ok(res.maxResidualMM < 1e-4, `Expected residual < 1e-4, got ${res.maxResidualMM}`);
  assert.ok(res.maxAngleErrorDeg < 0.05, `Expected angle error < 0.05 deg, got ${res.maxAngleErrorDeg}`);
  assert.ok(res.maxCurvatureError < 1e-3, `Expected curvature error < 1e-3, got ${res.maxCurvatureError}`);

  const arcEnt = res.entities.find((e) => e.id === 'base_arc');
  const splEnt = res.entities.find((e) => e.id === 'blend_spline');
  const lineEnt = res.entities.find((e) => e.id === 'surf_line');
  assert.ok(Math.abs(arcEnt.endCurvature - 0.1) < 1e-4);
  assert.ok(Math.abs(splEnt.startCurvature - 0.1) < 1e-3);
  assert.ok(Math.abs(Math.hypot(lineEnt.startPoint[0], lineEnt.startPoint[1]) - 20) < 1e-4);
  assert.ok(Math.abs(Math.hypot(lineEnt.endPoint[0], lineEnt.endPoint[1]) - 20) < 1e-4);
});

test('sketch-3d-solver rejects invalid inputs with [INVALID_INPUT] (#3470)', () => {
  assert.throws(
    () => buildSketch3DConicCurve({ id: 'bad', kind: 'conic', start: [0, 0, 0], shoulder: [1, 1, 0], end: [2, 0, 0], rho: 1.5 }),
    /\[INVALID_INPUT\]/,
  );
  assert.throws(
    () => solveSketch3D({ entities: [] }),
    /\[INVALID_INPUT\]/,
  );
  const p = evaluateSurface(makePlaneSurface('p', 0, 10), 0.5, 0.5);
  assert.equal(p[2], 0);
});
