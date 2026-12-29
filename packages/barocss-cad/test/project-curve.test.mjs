// Issue #1191: Project Curve onto Surface (3D wall-riding NURBS curves).
// Tests point-on-surface tolerance (<= 1e-4 mm) across planar, inclined, cylindrical, conical,
// spherical, and lofted NURBS faces; along-direction & closest-point modes; boundary trimming;
// multi-face tangent chaining; typed refusals; and downstream sweep-curve / split-face compatibility.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openChainToCurve } from '../dist/part/part-project-curve.js';
import {
  CAD_ERROR_CODES,
  CAD_REFUSAL_CODES,
  CadPartError,
  brepMassProperties,
  checkBrep,
  checkOutput,
  closestPointOnSurface,
  curveDomain,
  evaluateCadPart,
  evaluateCurve,
  outputOf,
  ProjectCurveError,
  projectCurvesOntoFaces,
  refusalCodeOf,
  revolveProfile,
  splitFaceAlongCurve,
  tessellateBrep,
  transformBrep,
  validateCurve,
} from '../dist/index.js';

const docOf = (features, parameters = {}) => ({
  format: 'barocss-cad-part',
  version: 1,
  units: 'mm',
  parameters,
  features,
});

const lineCurve = (id, a, b) => ({
  kind: 'curve',
  id,
  degree: 1,
  knots: [0, 0, 1, 1],
  controlPoints: [a, b],
  weights: [1, 1],
});

const cubicSpline = (id, pts) => {
  // Clamped cubic Bezier for 4 points
  assert.equal(pts.length, 4);
  return {
    kind: 'curve',
    id,
    degree: 3,
    knots: [0, 0, 0, 0, 1, 1, 1, 1],
    controlPoints: pts,
    weights: [1, 1, 1, 1],
  };
};

const quarterArcCurve = (id, center, radius, z, plane = 'xy') => {
  const [cx, cy] = center;
  const p = (u, v) => plane === 'xz' ? [cx + u, z, cy + v] : [cx + u, cy + v, z];
  return {
    kind: 'curve',
    id,
    degree: 2,
    knots: [0, 0, 0, 1, 1, 1],
    controlPoints: [p(radius, 0), p(radius, radius), p(0, radius)],
    weights: [1, Math.SQRT1_2, 1],
  };
};

function sampleCurvePoints(curve, n = 100) {
  const [t0, t1] = curveDomain(curve);
  const pts = [];
  for (let i = 0; i <= n; i++) {
    pts.push(evaluateCurve(curve, i === n ? t1 : t0 + (t1 - t0) * i / n));
  }
  return pts;
}

test('cylinder wall: along-direction & closest-point projection of line, arc, spline, and closed loop (error <= 1e-4 mm)', () => {
  const R = 25;
  const H = 60;
  const snap = evaluateCadPart(docOf([
    { id: 'c0', kind: 'sketch', profile: 'circle', center: [0, 0], radius: R },
    { id: 'cyl', kind: 'extrude', sketch: 'c0', height: H },
  ]));
  const cylBrep = outputOf(snap, 'cyl').brep;
  const wallFaces = cylBrep.faces.filter(f => f.name?.includes('side0')).map(f => f.name);
  assert.ok(wallFaces.length >= 1, 'cylinder should have side0 wall face(s)');

  // 1. Diagonal line on y = -40 plane projected along +Y onto cylinder wall
  const diag = lineCurve('diag', [-16, -40, 10], [16, -40, 50]);
  const resDir = projectCurvesOntoFaces({
    id: 'p_dir',
    brep: cylBrep,
    faces: ['cyl.side0'],
    curves: [diag],
    mode: 'along-direction',
    direction: [0, 1, 0],
  });
  assert.equal(resDir.curves.length, 1);
  assert.ok(resDir.report.maxSurfaceErrorMM <= 1e-4, `expected <= 1e-4 mm, got ${resDir.report.maxSurfaceErrorMM}`);
  const ptsDir = sampleCurvePoints(resDir.curves[0], 128);
  let maxRadialErr = 0;
  for (const [x, y, z] of ptsDir) {
    const rErr = Math.abs(Math.hypot(x, y) - R);
    if (rErr > maxRadialErr) maxRadialErr = rErr;
    assert.ok(y < 0, 'front wall hit should lie on -Y side');
    assert.ok(z >= 10 - 1e-3 && z <= 50 + 1e-3);
  }
  assert.ok(maxRadialErr <= 1e-4, `independent cylinder radial error ${maxRadialErr} > 1e-4 mm`);

  // 2. Cubic S-spline projected onto cylinder wall via closest-point
  const spline = cubicSpline('s_wave', [
    [-18, -35, 10],
    [-6, -35, 38],
    [6, -35, 22],
    [18, -35, 50],
  ]);
  const resClosest = projectCurvesOntoFaces({
    id: 'p_closest',
    brep: cylBrep,
    faces: ['cyl.side0'],
    curves: [spline],
    mode: 'closest-point',
  });
  assert.equal(resClosest.curves.length, 1);
  assert.ok(resClosest.report.maxSurfaceErrorMM <= 1e-4, `spline closest-point error ${resClosest.report.maxSurfaceErrorMM}`);
  for (const [x, y] of sampleCurvePoints(resClosest.curves[0], 128)) {
    assert.ok(Math.abs(Math.hypot(x, y) - R) <= 1e-4, 'spline point must ride on cylinder radius');
  }

  // 3. Circular arc on XZ plane projected along +Y onto cylinder wall
  const arc = quarterArcCurve('arc_xz', [0, 20], 12, -40, 'xz');
  const resArc = projectCurvesOntoFaces({
    id: 'p_arc',
    brep: cylBrep,
    faces: ['cyl.side0'],
    curves: [arc],
    mode: 'along-direction',
    direction: [0, 1, 0],
  });
  assert.equal(resArc.curves.length, 1);
  assert.ok(resArc.report.maxSurfaceErrorMM <= 1e-4);
  for (const [x, y] of sampleCurvePoints(resArc.curves[0], 100)) {
    assert.ok(Math.abs(Math.hypot(x, y) - R) <= 1e-4);
  }

  // 4. Closed 2D sketch rectangle projected along its sketch plane normal onto cylinder wall
  const closedSnap = evaluateCadPart(docOf([
    { id: 'c0', kind: 'sketch', profile: 'circle', center: [0, 0], radius: R },
    { id: 'cyl', kind: 'extrude', sketch: 'c0', height: H },
    {
      id: 'sk_loop',
      kind: 'sketch',
      profile: 'rectangle',
      min: [-10, 15],
      max: [10, 45],
      plane: { origin: [0, -40, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
    },
    {
      id: 'proj_loop',
      kind: 'project-curve',
      target: 'cyl',
      faces: ['cyl.side0'],
      sketch: 'sk_loop',
      mode: 'along-direction',
    },
  ]));
  assert.ok(closedSnap.curves && closedSnap.curves.length === 1);
  const loopOut = closedSnap.curves[0];
  assert.equal(loopOut.curves.length, 1);
  assert.equal(loopOut.report.pieces[0].closed, true, 'closed sketch projected fully inside cylinder should stay closed');
  assert.ok(loopOut.report.maxSurfaceErrorMM <= 1e-4);
  for (const [x, y] of sampleCurvePoints(loopOut.curves[0], 128)) {
    assert.ok(Math.abs(Math.hypot(x, y) - R) <= 1e-4);
  }
});

test('sphere wall: along-direction & closest-point projection (error <= 1e-4 mm)', () => {
  const R = 20;
  // Build an exact sphere by revolving a semicircle about the Y axis in sketch plane (Z = 0)
  const snap = evaluateCadPart(docOf([
    {
      id: 'semi',
      kind: 'sketch',
      profile: 'loop',
      segments: [
        { kind: 'line', start: [0, -R] },
        { kind: 'arc', start: [0, R], center: [0, 0], direction: 'cw' },
      ],
    },
    { id: 'sph', kind: 'revolve', sketch: 'semi', axis: { origin: [0, 0], direction: 'y' }, angle: 360 },
  ]));
  const sphBrep = outputOf(snap, 'sph').brep;
  const sphFaces = sphBrep.faces.map(f => f.name ?? f.id);
  assert.ok(sphFaces.length >= 1);

  // Open curved spline in front of the sphere (z = 35), projecting along -Z onto sphere
  const spline = cubicSpline('sph_wave', [
    [-10, -8, 35],
    [-3, 6, 35],
    [4, -5, 35],
    [10, 8, 35],
  ]);

  const resDir = projectCurvesOntoFaces({
    id: 'sph_dir',
    brep: sphBrep,
    faces: sphFaces,
    curves: [spline],
    mode: 'along-direction',
    direction: [0, 0, -1],
  });
  assert.equal(resDir.curves.length, 1);
  assert.ok(resDir.report.maxSurfaceErrorMM <= 1e-4, `sphere along-direction error ${resDir.report.maxSurfaceErrorMM}`);
  for (const [x, y, z] of sampleCurvePoints(resDir.curves[0], 128)) {
    const rErr = Math.abs(Math.hypot(x, y, z) - R);
    assert.ok(rErr <= 1e-4, `independent sphere radius error ${rErr} > 1e-4 mm`);
    assert.ok(z > 0, 'front hemisphere hit should have z > 0');
  }

  // Closest-point projection onto sphere
  const resClosest = projectCurvesOntoFaces({
    id: 'sph_closest',
    brep: sphBrep,
    faces: sphFaces,
    curves: [spline],
    mode: 'closest-point',
  });
  assert.equal(resClosest.curves.length, 1);
  assert.ok(resClosest.report.maxSurfaceErrorMM <= 1e-4, `sphere closest-point error ${resClosest.report.maxSurfaceErrorMM}`);
  for (const [x, y, z] of sampleCurvePoints(resClosest.curves[0], 128)) {
    assert.ok(Math.abs(Math.hypot(x, y, z) - R) <= 1e-4);
  }
});

test('conical wall: along-direction & closest-point projection (error <= 1e-4 mm)', () => {
  // Frustum cone: bottom radius 24 at y = 0, top radius 12 at y = 40 (revolved about Y axis)
  const snap = evaluateCadPart(docOf([
    {
      id: 'trap',
      kind: 'sketch',
      profile: 'polygon',
      points: [[0, 0], [24, 0], [12, 40], [0, 40]],
    },
    { id: 'cone', kind: 'revolve', sketch: 'trap', axis: { origin: [0, 0], direction: 'y' }, angle: 360 },
  ]));
  const coneBrep = outputOf(snap, 'cone').brep;
  const slopedFaces = coneBrep.faces.filter(f => f.name?.includes('side1')).map(f => f.name);
  assert.ok(slopedFaces.length >= 1, 'cone should have sloped side1 wall face(s)');

  const curve = lineCurve('cone_line', [-8, 8, 35], [8, 32, 35]);
  const res = projectCurvesOntoFaces({
    id: 'cone_proj',
    brep: coneBrep,
    faces: slopedFaces,
    curves: [curve],
    mode: 'along-direction',
    direction: [0, 0, -1],
  });
  assert.equal(res.curves.length, 1);
  assert.ok(res.report.maxSurfaceErrorMM <= 1e-4, `cone error ${res.report.maxSurfaceErrorMM}`);
  for (const [x, y, z] of sampleCurvePoints(res.curves[0], 100)) {
    const expectedR = 24 - 12 * (y / 40);
    const err = Math.abs(Math.hypot(x, z) - expectedR);
    assert.ok(err <= 1e-4, `cone radius error ${err} at y=${y}`);
  }
});

test('lofted NURBS wall: along-direction & closest-point projection (error <= 1e-4 mm)', () => {
  // Smooth 3-section loft with a bulged waist so its side walls are genuine doubly-curved NURBS surfaces
  const snap = evaluateCadPart(docOf([
    { id: 's0', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 22 },
    { id: 's1', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 30 },
    { id: 's2', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 18 },
    {
      id: 'loft1',
      kind: 'loft',
      smooth: true,
      sections: [
        { sketch: 's0', z: 0 },
        { sketch: 's1', z: 25 },
        { sketch: 's2', z: 50 },
      ],
    },
  ]));
  const loftBrep = outputOf(snap, 'loft1').brep;
  const sideFaces = loftBrep.faces.filter(f => f.name && !f.name.endsWith('.bottom') && !f.name.endsWith('.top'));
  assert.ok(sideFaces.length >= 1, 'loft should have curved side faces');
  const faceNames = sideFaces.map(f => f.name);

  const wave = cubicSpline('loft_wave', [
    [-12, -45, 6],
    [-4, -45, 20],
    [4, -45, 32],
    [12, -45, 44],
  ]);

  for (const mode of ['along-direction', 'closest-point']) {
    const res = projectCurvesOntoFaces({
      id: `loft_${mode}`,
      brep: loftBrep,
      faces: faceNames,
      curves: [wave],
      mode,
      ...(mode === 'along-direction' ? { direction: [0, 1, 0] } : {}),
    });
    assert.equal(res.curves.length, 1);
    assert.ok(res.report.maxSurfaceErrorMM <= 1e-4, `loft ${mode} error ${res.report.maxSurfaceErrorMM}`);
    // Independently check every sampled point against the actual B-rep NURBS surfaces
    for (const pt of sampleCurvePoints(res.curves[0], 100)) {
      let best = Infinity;
      for (const f of sideFaces) {
        const d = closestPointOnSurface(f.surface, pt).distance;
        if (d < best) best = d;
      }
      assert.ok(best <= 1e-4, `independent loft ${mode} NURBS surface distance ${best} > 1e-4 mm`);
    }
  }
});

test('planar & inclined faces, boundary trimming, and trimToFace:false refusal', () => {
  // Drafted box gives inclined planar side faces
  const snap = evaluateCadPart(docOf([
    { id: 'r0', kind: 'sketch', profile: 'rectangle', min: [-20, -20], max: [20, 20] },
    { id: 'b0', kind: 'extrude', sketch: 'r0', height: 30, draft: 15 },
  ]));
  const brep = outputOf(snap, 'b0').brep;
  const sideFace = brep.faces.find(f => f.name?.includes('side0'));
  assert.ok(sideFace?.name);

  // Oversized line that extends beyond the inclined face boundaries -> cleanly trimmed
  const longLine = lineCurve('long', [-35, -40, 15], [35, -40, 15]);
  const trimmed = projectCurvesOntoFaces({
    id: 'trim_test',
    brep,
    faces: [sideFace.name],
    curves: [longLine],
    mode: 'along-direction',
    direction: [0, 1, 0],
  });
  assert.equal(trimmed.curves.length, 1);
  assert.equal(trimmed.report.trimmed, true);
  assert.ok(trimmed.report.maxSurfaceErrorMM <= 1e-4);
  const startPt = evaluateCurve(trimmed.curves[0], curveDomain(trimmed.curves[0])[0]);
  const endPt = evaluateCurve(trimmed.curves[0], curveDomain(trimmed.curves[0])[1]);
  // At z=15 with 15° draft on 20mm half-width, half-width is 20 - 15*tan(15°) ≈ 15.98076 mm
  const expectedHalf = 20 - 15 * Math.tan(15 * Math.PI / 180);
  assert.ok(Math.abs(Math.abs(startPt[0]) - expectedHalf) <= 0.05, `start trimmed at ${startPt[0]} vs ±${expectedHalf}`);
  assert.ok(Math.abs(Math.abs(endPt[0]) - expectedHalf) <= 0.05, `end trimmed at ${endPt[0]} vs ±${expectedHalf}`);

  // Same oversized line with trimToFace: false -> typed refusal PROJECT_CURVE_OFF_FACE
  assert.throws(
    () => projectCurvesOntoFaces({
      id: 'strict_test',
      brep,
      faces: [sideFace.name],
      curves: [longLine],
      mode: 'along-direction',
      direction: [0, 1, 0],
      trimToFace: false,
    }),
    e => e instanceof ProjectCurveError && e.code === 'PROJECT_CURVE_OFF_FACE',
  );
});

test('multi-face tangent chaining across cylinder seam halves and filleted box walls', () => {
  // 1. Cylinder wall across the X = +R seam between -Y and +Y halves using closest-point
  const R = 25;
  const cylSnap = evaluateCadPart(docOf([
    { id: 'c0', kind: 'sketch', profile: 'circle', center: [0, 0], radius: R },
    { id: 'cyl', kind: 'extrude', sketch: 'c0', height: 50 },
  ]));
  const cylBrep = outputOf(cylSnap, 'cyl').brep;
  const seamLine = lineCurve('across_seam', [35, -18, 12], [35, 18, 38]);
  const chained = projectCurvesOntoFaces({
    id: 'chain_cyl',
    brep: cylBrep,
    faces: ['cyl.side0'],
    curves: [seamLine],
    mode: 'closest-point',
  });
  assert.equal(chained.curves.length, 1, 'tangent-adjacent cylinder halves should chain into one continuous 3D curve');
  assert.ok(chained.report.maxSurfaceErrorMM <= 1e-4);
  if (cylBrep.faces.filter(f => f.name?.includes('side0')).length > 1) {
    assert.ok(chained.report.chainedFaceTransitions >= 1, 'should record tangent face transition across seam');
  }
  const pts = sampleCurvePoints(chained.curves[0], 100);
  assert.ok(pts[0][1] < -5 && pts.at(-1)[1] > 5, 'curve should cross continuously from -Y to +Y side');
  for (const [x, y] of pts) {
    assert.ok(Math.abs(Math.hypot(x, y) - R) <= 1e-4);
  }

  // 2. Box with filleted vertical corner: flat wall + tangent fillet + adjacent flat wall
  const boxSnap = evaluateCadPart(docOf([
    { id: 'r0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 40] },
    { id: 'b0', kind: 'extrude', sketch: 'r0', height: 30 },
    { id: 'f0', kind: 'fillet', target: 'b0', edges: ['b0.side0|b0.side1'], radius: 8 },
  ]));
  const filletedBrep = outputOf(boxSnap, 'f0').brep;
  const chainFaceNames = filletedBrep.faces
    .filter(f => f.name && (f.name.includes('side0') || f.name.includes('side1') || f.name.includes('f0.')))
    .map(f => f.name);
  assert.ok(chainFaceNames.length >= 3, 'filleted box should have two flat walls and a tangent fillet face');

  // Diagonal line outside the filleted corner projected toward the corner
  const cornerLine = lineCurve('corner_chain', [20, -15, 10], [55, 20, 20]);
  const chainFillet = projectCurvesOntoFaces({
    id: 'chain_fillet',
    brep: filletedBrep,
    faces: chainFaceNames,
    curves: [cornerLine],
    mode: 'closest-point',
  });
  assert.equal(chainFillet.curves.length, 1, 'flat + tangent fillet + flat should chain into one continuous curve');
  assert.ok(chainFillet.report.chainedFaceTransitions >= 2, `expected >= 2 tangent transitions, got ${chainFillet.report.chainedFaceTransitions}`);
  assert.ok(chainFillet.report.maxSurfaceErrorMM <= 1e-4);
});

test('typed refusals: miss, invalid direction, unknown face, degenerate curve', () => {
  const snap = evaluateCadPart(docOf([
    { id: 'c0', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 20 },
    { id: 'cyl', kind: 'extrude', sketch: 'c0', height: 40 },
  ]));
  const brep = outputOf(snap, 'cyl').brep;

  // Complete miss -> PROJECT_CURVE_MISS
  assert.throws(
    () => projectCurvesOntoFaces({
      brep,
      faces: ['cyl.side0'],
      curves: [lineCurve('miss', [100, -40, 10], [120, -40, 30])],
      mode: 'along-direction',
      direction: [0, 1, 0],
    }),
    e => e instanceof ProjectCurveError && e.code === 'PROJECT_CURVE_MISS',
  );

  // Zero direction -> PROJECT_CURVE_DIRECTION
  assert.throws(
    () => projectCurvesOntoFaces({
      brep,
      faces: ['cyl.side0'],
      curves: [lineCurve('ok', [-5, -40, 10], [5, -40, 30])],
      mode: 'along-direction',
      direction: [0, 0, 0],
    }),
    e => e instanceof ProjectCurveError && e.code === 'PROJECT_CURVE_DIRECTION',
  );

  // Unknown face -> PROJECT_CURVE_FACES
  assert.throws(
    () => projectCurvesOntoFaces({
      brep,
      faces: ['cyl.nonexistent'],
      curves: [lineCurve('ok', [-5, -40, 10], [5, -40, 30])],
      mode: 'closest-point',
    }),
    e => e instanceof ProjectCurveError && e.code === 'PROJECT_CURVE_FACES',
  );

  // Zero-length degenerate curve -> PROJECT_CURVE_CURVE
  assert.throws(
    () => projectCurvesOntoFaces({
      brep,
      faces: ['cyl.side0'],
      curves: [lineCurve('zero', [0, -40, 20], [0, -40, 20])],
      mode: 'along-direction',
      direction: [0, 1, 0],
    }),
    e => e instanceof ProjectCurveError && e.code === 'PROJECT_CURVE_CURVE',
  );

  // Part-level refusal wraps cleanly as CadPartError with specific refusal code & category
  assert.throws(
    () => evaluateCadPart(docOf([
      { id: 'c0', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 20 },
      { id: 'cyl', kind: 'extrude', sketch: 'c0', height: 40 },
      {
        id: 'proj_miss',
        kind: 'project-curve',
        target: 'cyl',
        faces: ['cyl.side0'],
        curves: [lineCurve('miss', [80, -40, 10], [90, -40, 30])],
        mode: 'along-direction',
        direction: [0, 1, 0],
      },
    ])),
    e => e instanceof CadPartError && e.code === 'PROJECT_CURVE_MISS' && e.details.category === 'GEOMETRY' && /\[PROJECT_CURVE_MISS\]/.test(e.message),
  );
});

test('Issue #1306: all Project Curve refusal codes are in public catalogs, resolved by refusalCodeOf, and preserved on CadPartError while retaining valid projection', () => {
  const baseFeatures = [
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10, 10] },
    { id: 'e', kind: 'extrude', sketch: 's', height: 5 },
  ];
  const baseSnap = evaluateCadPart(docOf(baseFeatures));
  const brep = outputOf(baseSnap, 'e').brep;
  const controlLine = lineCurve('diag', [2, 2, 8], [8, 8, 8]);

  // Control: valid projection onto e.top returns curves, pieces, and report (both direct and part-document)
  const control = projectCurvesOntoFaces({
    id: 'ctrl',
    brep,
    faces: ['e.top'],
    curves: [controlLine],
    mode: 'along-direction',
    direction: [0, 0, -1],
  });
  assert.equal(control.curves.length, 1);
  assert.equal(control.pieces.length, 1);
  assert.equal(control.report.outputCurveCount, 1);
  assert.ok(control.report.maxSurfaceErrorMM <= 1e-4);
  const ctrlStart = evaluateCurve(control.curves[0], curveDomain(control.curves[0])[0]);
  const ctrlEnd = evaluateCurve(control.curves[0], curveDomain(control.curves[0])[1]);
  assert.ok(Math.hypot(ctrlStart[0] - 2, ctrlStart[1] - 2, ctrlStart[2] - 5) <= 1e-4);
  assert.ok(Math.hypot(ctrlEnd[0] - 8, ctrlEnd[1] - 8, ctrlEnd[2] - 5) <= 1e-4);

  const partControl = evaluateCadPart(docOf([
    ...baseFeatures,
    {
      id: 'p_ctrl',
      kind: 'project-curve',
      target: 'e',
      faces: ['e.top'],
      curves: [controlLine],
      mode: 'along-direction',
      direction: [0, 0, -1],
    },
  ]));
  assert.equal(partControl.curves?.length, 1);
  assert.equal(partControl.curves[0].curves.length, 1);
  assert.ok(partControl.curves[0].report.maxSurfaceErrorMM <= 1e-4);

  const checkPublished = (err, expectedCode) => {
    assert.equal(err.code, expectedCode);
    assert.equal(CAD_ERROR_CODES.includes(err.code), true, `${expectedCode} missing from CAD_ERROR_CODES`);
    assert.equal(CAD_REFUSAL_CODES.includes(err.code), true, `${expectedCode} missing from CAD_REFUSAL_CODES`);
    assert.equal(refusalCodeOf(err.message), expectedCode, `refusalCodeOf failed for ${expectedCode}`);
  };

  // Faceted solid for PROJECT_CURVE_UNSUPPORTED_FACE
  const tess = tessellateBrep(brep);
  const facetDocBase = [
    { id: 'm', kind: 'mesh', positions: tess.positions, indices: tess.indices, representation: 'facets' },
  ];
  const facetBrep = outputOf(evaluateCadPart(docOf(facetDocBase)), 'm').brep;
  const facetFace = facetBrep.faces[0].name ?? facetBrep.faces[0].id;

  const cases = [
    {
      code: 'PROJECT_CURVE_CURVE',
      category: 'INPUT',
      direct: () => projectCurvesOntoFaces({ brep, faces: ['e.top'], curves: [], mode: 'along-direction', direction: [0, 0, -1] }),
      part: () => evaluateCadPart(docOf([...baseFeatures, { id: 'p', kind: 'project-curve', target: 'e', faces: ['e.top'], curves: [], mode: 'along-direction', direction: [0, 0, -1] }])),
    },
    {
      code: 'PROJECT_CURVE_FACES',
      category: 'INPUT',
      direct: () => projectCurvesOntoFaces({ brep, faces: [], curves: [controlLine], mode: 'along-direction', direction: [0, 0, -1] }),
      part: () => evaluateCadPart(docOf([...baseFeatures, { id: 'p', kind: 'project-curve', target: 'e', faces: [], curves: [controlLine], mode: 'along-direction', direction: [0, 0, -1] }])),
    },
    {
      code: 'PROJECT_CURVE_FACES',
      category: 'REFERENCE',
      direct: () => projectCurvesOntoFaces({ brep, faces: ['e.missing'], curves: [controlLine], mode: 'along-direction', direction: [0, 0, -1] }),
      part: () => evaluateCadPart(docOf([...baseFeatures, { id: 'p', kind: 'project-curve', target: 'e', faces: ['e.missing'], curves: [controlLine], mode: 'along-direction', direction: [0, 0, -1] }])),
    },
    {
      code: 'PROJECT_CURVE_DIRECTION',
      category: 'INPUT',
      direct: () => projectCurvesOntoFaces({ brep, faces: ['e.top'], curves: [controlLine], mode: 'along-direction', direction: [0, 0, 0] }),
      part: () => evaluateCadPart(docOf([...baseFeatures, { id: 'p', kind: 'project-curve', target: 'e', faces: ['e.top'], curves: [controlLine], mode: 'along-direction', direction: [0, 0, 0] }])),
    },
    {
      code: 'PROJECT_CURVE_UNSUPPORTED_FACE',
      category: 'CAPABILITY',
      direct: () => projectCurvesOntoFaces({ brep: facetBrep, faces: [facetFace], curves: [controlLine], mode: 'along-direction', direction: [0, 0, -1] }),
      part: () => evaluateCadPart(docOf([...facetDocBase, { id: 'p', kind: 'project-curve', target: 'm', faces: [facetFace], curves: [controlLine], mode: 'along-direction', direction: [0, 0, -1] }])),
    },
    {
      code: 'PROJECT_CURVE_MISS',
      category: 'GEOMETRY',
      direct: () => projectCurvesOntoFaces({ brep, faces: ['e.top'], curves: [lineCurve('miss', [20, 20, 8], [25, 25, 8])], mode: 'along-direction', direction: [0, 0, -1] }),
      part: () => evaluateCadPart(docOf([...baseFeatures, { id: 'p', kind: 'project-curve', target: 'e', faces: ['e.top'], curves: [lineCurve('miss', [20, 20, 8], [25, 25, 8])], mode: 'along-direction', direction: [0, 0, -1] }])),
    },
    {
      code: 'PROJECT_CURVE_OFF_FACE',
      category: 'GEOMETRY',
      direct: () => projectCurvesOntoFaces({ brep, faces: ['e.top'], curves: [lineCurve('off', [2, 2, 8], [15, 15, 8])], mode: 'along-direction', direction: [0, 0, -1], trimToFace: false }),
      part: () => evaluateCadPart(docOf([...baseFeatures, { id: 'p', kind: 'project-curve', target: 'e', faces: ['e.top'], curves: [lineCurve('off', [2, 2, 8], [15, 15, 8])], mode: 'along-direction', direction: [0, 0, -1], trimToFace: false }])),
    },
  ];

  for (const c of cases) {
    assert.throws(c.direct, err => {
      assert.ok(err instanceof ProjectCurveError);
      assert.equal(err.refusal, c.category);
      checkPublished(err, c.code);
      return true;
    });
    assert.throws(c.part, err => {
      assert.ok(err instanceof CadPartError);
      assert.equal(err.details.category, c.category);
      checkPublished(err, c.code);
      return true;
    });
  }
});

test('downstream compatibility: associative project-curve -> sweep-curve (pipe) and split-face in CadPartDocument', () => {
  // 1. Pipe swept along a projected 3D spline riding on a parametric cylinder wall
  const buildDoc = radius => docOf([
    { id: 'cyl_sk', kind: 'sketch', profile: 'circle', center: [0, 0], radius: { parameter: 'R' } },
    { id: 'cyl', kind: 'extrude', sketch: 'cyl_sk', height: 60 },
    {
      id: 'proj',
      kind: 'project-curve',
      target: 'cyl',
      faces: ['cyl.side0'],
      curves: [cubicSpline('path_2d', [
        [-15, -45, 10],
        [-5, -45, 34],
        [5, -45, 24],
        [15, -45, 50],
      ])],
      mode: 'along-direction',
      direction: [0, 1, 0],
    },
    { id: 'pipe_sec', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 2.5 },
    { id: 'pipe', kind: 'sweep-curve', sketch: 'pipe_sec', pathCurve: 'proj' },
  ], { R: radius });

  const snap1 = evaluateCadPart(buildDoc(25));
  // Target cylinder stays unconsumed AND pipe is produced alongside it
  assert.ok(outputOf(snap1, 'cyl'), 'target cylinder must remain unconsumed');
  const pipe1 = outputOf(snap1, 'pipe');
  assert.equal(checkOutput(pipe1).valid, true, 'swept pipe along projected wall curve must be a valid solid');
  assert.equal(snap1.curves?.length, 1);
  assert.ok(snap1.curves[0].report.maxSurfaceErrorMM <= 1e-4);
  validateCurve(snap1.curves[0].curves[0]);

  // Parametric associativity: change cylinder radius R from 25 -> 30 and verify both curve & pipe follow
  const snap2 = evaluateCadPart(buildDoc(30));
  const pts2 = sampleCurvePoints(snap2.curves[0].curves[0], 64);
  for (const [x, y] of pts2) {
    assert.ok(Math.abs(Math.hypot(x, y) - 30) <= 1e-4, 'projected curve must associatively track updated R=30');
  }
  assert.equal(checkOutput(outputOf(snap2, 'pipe')).valid, true);

  // 2. Downstream split-face using projectedCurve directly on a planar face
  const splitSnap = evaluateCadPart(docOf([
    { id: 'r0', kind: 'sketch', profile: 'rectangle', min: [-20, -20], max: [20, 20] },
    { id: 'plate', kind: 'extrude', sketch: 'r0', height: 10 },
    {
      id: 'proj_cut',
      kind: 'project-curve',
      target: 'plate',
      faces: ['plate.top'],
      curves: [cubicSpline('s_cut', [
        [-25, -5, 30],
        [-8, 8, 30],
        [8, -8, 30],
        [25, 5, 30],
      ])],
      mode: 'along-direction',
      direction: [0, 0, -1],
    },
    {
      id: 'split_top',
      kind: 'split-face',
      target: 'plate',
      face: 'plate.top',
      projectedCurve: 'proj_cut',
    },
  ]));
  const splitOut = outputOf(splitSnap, 'split_top');
  assert.equal(checkOutput(splitOut).valid, true, 'split-face along projected curve must stay a valid closed solid');
  const topPieces = splitOut.brep.faces.filter(f => f.name?.startsWith('plate.top#'));
  assert.equal(topPieces.length, 2, 'projected curve should split top face cleanly into 2 faces');
});

test('#5835: project-curve + split-face accuracy (<= 1e-7 mm) on analytic cylinder (straight, S-curve, tilted), cone, and sphere + open NURBS sketch', () => {
  const expectedCylVol = Math.PI * 30 * 30 * 60;
  // 1. Horizontal line onto upright analytic cylinder -> exact rational quadratic arc (<= 1e-12 mm) + clean split into 2 curved faces per half
  const cylSnap = evaluateCadPart(docOf([
    { id: 'c_sk', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 30 },
    { id: 'cyl', kind: 'extrude', sketch: 'c_sk', height: 60 },
  ]));
  const cylBrep = outputOf(cylSnap, 'cyl').brep;
  for (const halfFace of ['cyl.side0#1', 'cyl.side0#2']) {
    const straightProj = projectCurvesOntoFaces({
      id: 'p_cyl_line',
      brep: cylBrep,
      faces: [halfFace],
      curves: [lineCurve('hcut', [-40, 0, 24], [40, 0, 24])],
      mode: 'along-direction',
      direction: [0, 1, 0],
    });
    assert.ok(straightProj.report.maxSurfaceErrorMM <= 1e-11, `expected exact arc error <= 1e-11 mm on ${halfFace}, got ${straightProj.report.maxSurfaceErrorMM}`);
    assert.equal(straightProj.curves[0].degree, 2, 'horizontal cylinder projection should use exact rational quadratic arc');
    const split = splitFaceAlongCurve(cylBrep, halfFace, straightProj.curves);
    assert.equal(checkBrep(split.brep, { strict: true }).valid, true);
    assert.equal(split.pieces.length, 2);
    assert.ok(Math.abs(brepMassProperties(split.brep, 1).volume - expectedCylVol) / expectedCylVol < 1e-8);

    // 2. S-curve onto upright analytic cylinder -> adaptive cubic B-spline <= 1e-7 mm + clean split
    const sCurve = cubicSpline('scurve', [[-40, 0, 20], [-15, 0, 28], [15, 0, 16], [40, 0, 24]]);
    const sProj = projectCurvesOntoFaces({
      id: 'p_cyl_s',
      brep: cylBrep,
      faces: [halfFace],
      curves: [sCurve],
      mode: 'along-direction',
      direction: [0, 1, 0],
    });
    assert.ok(sProj.report.maxSurfaceErrorMM <= 1e-7, `expected S-curve surface error <= 1e-7 mm on ${halfFace}, got ${sProj.report.maxSurfaceErrorMM}`);
    const sSplit = splitFaceAlongCurve(cylBrep, halfFace, sProj.curves);
    assert.equal(checkBrep(sSplit.brep, { strict: true }).valid, true);
    assert.equal(sSplit.pieces.length, 2);
    assert.ok(Math.abs(brepMassProperties(sSplit.brep, 1).volume - expectedCylVol) / expectedCylVol < 1e-6);
  }

  // 3. Analytic cone frustum (r1=30 -> r2=12, h=60) split at z=25: boundary edge snap eliminates silhouette [OPEN_END]
  const coneBrep = revolveProfile({
    id: 'cn',
    profile: [
      { kind: 'line', start: [0, 0] },
      { kind: 'line', start: [30, 0] },
      { kind: 'line', start: [12, 60] },
      { kind: 'line', start: [0, 60] },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
  const coneVol = (Math.PI * 60 / 3) * (30 * 30 + 30 * 12 + 12 * 12);
  const coneProj = projectCurvesOntoFaces({
    id: 'p_cone',
    brep: coneBrep,
    faces: ['cn.side1#1'],
    curves: [lineCurve('cone_cut', [-40, 25, 0], [40, 25, 0])],
    mode: 'along-direction',
    direction: [0, 0, 1],
  });
  assert.ok(coneProj.report.maxSurfaceErrorMM <= 1e-7, `cone proj err=${coneProj.report.maxSurfaceErrorMM}`);
  const coneSplit = splitFaceAlongCurve(coneBrep, 'cn.side1#1', coneProj.curves);
  assert.equal(checkBrep(coneSplit.brep, { strict: true }).valid, true);
  assert.equal(coneSplit.pieces.length, 2);
  assert.ok(Math.abs(brepMassProperties(coneSplit.brep, 1).volume - coneVol) / coneVol < 1e-6);

  // 4. Analytic sphere (r=30) split along latitude plane y=5: boundary snap + <= 1e-7 mm accuracy
  const sphBrep = revolveProfile({
    id: 'sp',
    profile: [
      { kind: 'arc', start: [0, -30], center: [0, 0], direction: 'ccw' },
      { kind: 'line', start: [0, 30] },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
  const sphVol = (4 / 3) * Math.PI * 30 ** 3;
  const sphProj = projectCurvesOntoFaces({
    id: 'p_sph',
    brep: sphBrep,
    faces: ['sp.side0#1'],
    curves: [lineCurve('sph_cut', [-40, 5, 0], [40, 5, 0])],
    mode: 'along-direction',
    direction: [0, 0, 1],
  });
  assert.ok(sphProj.report.maxSurfaceErrorMM <= 1e-7, `sphere proj err=${sphProj.report.maxSurfaceErrorMM}`);
  const sphSplit = splitFaceAlongCurve(sphBrep, 'sp.side0#1', sphProj.curves);
  assert.equal(checkBrep(sphSplit.brep, { strict: true }).valid, true);
  assert.equal(sphSplit.pieces.length, 2);
  assert.ok(Math.abs(brepMassProperties(sphSplit.brep, 1).volume - sphVol) / sphVol < 1e-6);

  // 5. Pillar 2: Off-origin tilted cylinder projection + split
  const ang = 0.6;
  const c = Math.cos(ang), s = Math.sin(ang);
  const offset = [15, -12, 7];
  const baseCyl = revolveProfile({
    id: 'tc',
    profile: [
      { kind: 'line', start: [0, 0] },
      { kind: 'line', start: [30, 0] },
      { kind: 'line', start: [30, 60] },
      { kind: 'line', start: [0, 60] },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
  const tiltedCyl = transformBrep(baseCyl, { matrix: [c, -s, 0, s, c, 0, 0, 0, 1], offset });
  const axisPt = [offset[0] - s * 25, offset[1] + c * 25, offset[2]];
  const pA = [axisPt[0] - 40 * c, axisPt[1] - 40 * s, axisPt[2]];
  const pB = [axisPt[0] + 40 * c, axisPt[1] + 40 * s, axisPt[2]];
  const tiltProj = projectCurvesOntoFaces({
    id: 'p_tilt',
    brep: tiltedCyl,
    faces: ['tc.side1#1'],
    curves: [lineCurve('tcut', pA, pB)],
    mode: 'along-direction',
    direction: [0, 0, 1],
  });
  assert.ok(tiltProj.report.maxSurfaceErrorMM <= 1e-11);
  const tiltSplit = splitFaceAlongCurve(tiltedCyl, 'tc.side1#1', tiltProj.curves);
  assert.equal(checkBrep(tiltSplit.brep, { strict: true }).valid, true);
  assert.equal(tiltSplit.pieces.length, 2);

  // 6. #5836: open loop sketch containing a NURBS segment projects onto a cylinder via openChainToCurve
  const openNurbsSnap = evaluateCadPart(docOf([
    { id: 'c_sk', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 30 },
    { id: 'cyl', kind: 'extrude', sketch: 'c_sk', height: 60 },
    {
      id: 'open_sp',
      kind: 'sketch',
      profile: 'loop',
      closed: false,
      plane: { origin: [0, -40, 0], xAxis: [1, 0, 0], normal: [0, -1, 0] },
      segments: [
        {
          kind: 'nurbs',
          start: [-20, 20],
          degree: 3,
          knots: [0, 0, 0, 0, 1, 1, 1, 1],
          controlPoints: [[-20, 20], [-8, 30], [8, 16], [20, 26]],
          weights: [1, 1, 1, 1],
        },
      ],
    },
    {
      id: 'proj_open_nurbs',
      kind: 'project-curve',
      target: 'cyl',
      faces: ['cyl.side0'],
      sketch: 'open_sp',
      mode: 'along-direction',
      direction: [0, 1, 0],
    },
  ]));
  assert.equal(openNurbsSnap.curves?.length, 1);
  assert.ok(openNurbsSnap.curves[0].report.maxSurfaceErrorMM <= 1e-7);

  // 7. Off-seam rotated upright cylinders (35 deg and 1 deg near-seam sliver):
  //    each half-face straddles a silhouette where rays intersect the face twice; branch separation
  //    and silhouette stitching must produce exact boundary-to-boundary arcs with <= 1e-11 mm error.
  for (const deg of [35, 1]) {
    const rad = (deg * Math.PI) / 180;
    const rc = Math.cos(rad), rs = Math.sin(rad);
    const rotCyl = transformBrep(cylBrep, { matrix: [rc, -rs, 0, rs, rc, 0, 0, 0, 1], offset: [0, 0, 0] });
    for (const halfFace of ['cyl.side0#1', 'cyl.side0#2']) {
      const proj = projectCurvesOntoFaces({
        id: `p_rot_${deg}`,
        brep: rotCyl,
        faces: [halfFace],
        curves: [lineCurve('rot_hcut', [-50, 0, 24], [50, 0, 24])],
        mode: 'along-direction',
        direction: [0, 1, 0],
      });
      assert.equal(proj.curves.length, 1);
      assert.ok(proj.report.maxSurfaceErrorMM <= 1e-11, `rot=${deg} ${halfFace} err=${proj.report.maxSurfaceErrorMM}`);
      const sp = splitFaceAlongCurve(rotCyl, halfFace, proj.curves);
      assert.equal(checkBrep(sp.brep, { strict: true }).valid, true);
      assert.equal(sp.pieces.length, 2);
      assert.ok(Math.abs(brepMassProperties(sp.brep, 1).volume - expectedCylVol) / expectedCylVol < 1e-8);
    }
  }

  // 8. Doubly-tilted off-origin cylinder (rot=[25,-15,40] at=[15,-20,30]) with straight & S-curve
  //    projected along unaligned global +Y across interior silhouettes.
  const mul3 = (A, B) => [
    A[0] * B[0] + A[1] * B[3] + A[2] * B[6], A[0] * B[1] + A[1] * B[4] + A[2] * B[7], A[0] * B[2] + A[1] * B[5] + A[2] * B[8],
    A[3] * B[0] + A[4] * B[3] + A[5] * B[6], A[3] * B[1] + A[4] * B[4] + A[5] * B[7], A[3] * B[2] + A[4] * B[5] + A[5] * B[8],
    A[6] * B[0] + A[7] * B[3] + A[8] * B[6], A[6] * B[1] + A[7] * B[4] + A[8] * B[7], A[6] * B[2] + A[7] * B[5] + A[8] * B[8],
  ];
  const rx = (25 * Math.PI) / 180, ry = (-15 * Math.PI) / 180, rz = (40 * Math.PI) / 180;
  const Rx = [1, 0, 0, 0, Math.cos(rx), -Math.sin(rx), 0, Math.sin(rx), Math.cos(rx)];
  const Ry = [Math.cos(ry), 0, Math.sin(ry), 0, 1, 0, -Math.sin(ry), 0, Math.cos(ry)];
  const Rz = [Math.cos(rz), -Math.sin(rz), 0, Math.sin(rz), Math.cos(rz), 0, 0, 0, 1];
  const centeredCyl = transformBrep(cylBrep, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [0, 0, -30] });
  const offTiltCyl = transformBrep(centeredCyl, { matrix: mul3(Rz, mul3(Ry, Rx)), offset: [15, -20, 30] });
  for (const [label, srcCv] of [
    ['line', lineCurve('tilt_l', [-40, -20, 30], [70, -20, 30])],
    ['scurve', cubicSpline('tilt_s', [[-40, -20, 26], [0, -20, 34], [30, -20, 26], [70, -20, 34]])],
  ]) {
    for (const halfFace of ['cyl.side0#1', 'cyl.side0#2']) {
      const proj = projectCurvesOntoFaces({
        id: `p_offtilt_${label}`,
        brep: offTiltCyl,
        faces: [halfFace],
        curves: [srcCv],
        mode: 'along-direction',
        direction: [0, 1, 0],
      });
      assert.ok(proj.report.maxSurfaceErrorMM <= 5e-7, `off-tilt ${label} ${halfFace} err=${proj.report.maxSurfaceErrorMM}`);
      const sp = splitFaceAlongCurve(offTiltCyl, halfFace, proj.curves);
      assert.equal(checkBrep(sp.brep, { strict: true }).valid, true);
      assert.equal(sp.pieces.length, 2);
      assert.ok(Math.abs(brepMassProperties(sp.brep, 1).volume - expectedCylVol) / expectedCylVol < 1e-6);
    }
  }

  // 9. #5836: openChainToCurve exact multi-span deg-2, deg-4 Bezier, >64-pole wave cap, and constant-knot refusal
  const deg2Seg = {
    kind: 'nurbs',
    start: [0, 0],
    degree: 2,
    knots: [0, 0, 0, 0.5, 1, 1, 1],
    controlPoints: [[0, 0], [10, 20], [30, 20], [40, 0]],
    weights: [1, 1, 1, 1],
  };
  for (const [label, chain] of [
    ['single', [deg2Seg]],
    ['multi', [deg2Seg, { kind: 'line', start: [40, 0], end: [50, 0] }]],
  ]) {
    const cv = openChainToCurve(chain, undefined, `deg2_${label}`);
    validateCurve(cv);
    const [u0, u1] = curveDomain(cv);
    let lo = u0, hi = u1;
    for (let k = 0; k < 50; k++) {
      const mid = 0.5 * (lo + hi);
      if (evaluateCurve(cv, mid)[0] < 10) lo = mid;
      else hi = mid;
    }
    const yAt10 = evaluateCurve(cv, 0.5 * (lo + hi))[1];
    assert.ok(Math.abs(yAt10 - 15) < 1e-11, `deg-2 ${label} y(x=10) expected 15.0, got ${yAt10}`);
  }

  const deg4Seg = {
    kind: 'nurbs',
    start: [0, 0],
    degree: 4,
    knots: [0, 0, 0, 0, 0, 1, 1, 1, 1, 1],
    controlPoints: [[0, 0], [0, 30], [20, 30], [40, 30], [40, 0]],
    weights: [1, 1, 1, 1, 1],
  };
  for (const [label, chain] of [
    ['single', [deg4Seg]],
    ['multi', [deg4Seg, { kind: 'line', start: [40, 0], end: [50, 0] }]],
  ]) {
    const cv = openChainToCurve(chain, undefined, `deg4_${label}`);
    validateCurve(cv);
    const [u0, u1] = curveDomain(cv);
    let lo = u0, hi = u1;
    for (let k = 0; k < 50; k++) {
      const mid = 0.5 * (lo + hi);
      if (evaluateCurve(cv, mid)[0] < 20) lo = mid;
      else hi = mid;
    }
    const yAt20 = evaluateCurve(cv, 0.5 * (lo + hi))[1];
    assert.ok(Math.abs(yAt20 - 26.25) < 1e-11, `deg-4 ${label} y(x=20) expected 26.25, got ${yAt20}`);
  }

  for (const spanCount of [25, 70]) {
    const waveChain = Array.from({ length: spanCount }, (_, i) => {
      const x0 = i * 4, x3 = (i + 1) * 4;
      return {
        kind: 'nurbs',
        start: [x0, 0],
        degree: 3,
        knots: [0, 0, 0, 0, 1, 1, 1, 1],
        controlPoints: [[x0, 0], [x0 + 1.33, 10], [x3 - 1.33, -10], [x3, 0]],
        weights: [1, 1, 1, 1],
      };
    });
    const waveCv = openChainToCurve(waveChain, undefined, `wave_${spanCount}`);
    validateCurve(waveCv);
    assert.ok(waveCv.controlPoints.length <= 64, `${spanCount}-span curve exceeded 64-pole cap: ${waveCv.controlPoints.length}`);
    if (spanCount === 25) {
      const pts = sampleCurvePoints(waveCv, 500);
      const maxAbsY = Math.max(...pts.map(p => Math.abs(p[1])));
      assert.ok(maxAbsY > 2.0, `25-span wave must preserve curvature amplitude, got maxAbsY=${maxAbsY}`);
    }
  }

  assert.throws(
    () => evaluateCadPart(docOf([{
      id: 'const_knots',
      kind: 'sketch',
      profile: 'loop',
      closed: false,
      segments: [{
        kind: 'nurbs',
        start: [0, 0],
        degree: 3,
        knots: [0, 0, 0, 0, 0, 0, 0, 0],
        controlPoints: [[0, 0], [10, 10], [20, 10], [30, 0]],
      }],
    }])),
    e => e instanceof CadPartError && /positive parameter range/i.test(e.message),
  );
});

test('#5995: adaptive run subdivision converges <= 1e-4 mm on 5-station smooth elliptical NURBS loft split_face', () => {
  // 45-deg rotated quarter-ellipses so side0 (+Y) and side2 (-Y) span the S-curve seamlessly
  const ellipseNurbsSeg = (rx, ry, cy) => {
    const w = Math.SQRT1_2;
    const pt = th => [rx * Math.cos(th), cy + ry * Math.sin(th)];
    const tan = th => [-rx * Math.sin(th), ry * Math.cos(th)];
    const corner = (a, b) => {
      const p0 = pt(a), t0 = tan(a), p1 = pt(b), t1 = tan(b);
      const det = t0[0] * (-t1[1]) - t0[1] * (-t1[0]);
      const s = ((p1[0] - p0[0]) * (-t1[1]) - (p1[1] - p0[1]) * (-t1[0])) / det;
      return [p0[0] + s * t0[0], p0[1] + s * t0[1]];
    };
    const angs = [-Math.PI / 4, Math.PI / 4, 3 * Math.PI / 4, 5 * Math.PI / 4, 7 * Math.PI / 4];
    return [0, 1, 2, 3].map(i => ({
      kind: 'nurbs',
      start: pt(angs[i]),
      degree: 2,
      knots: [0, 0, 0, 1, 1, 1],
      controlPoints: [pt(angs[i]), corner(angs[i], angs[i + 1]), pt(angs[i + 1])],
      weights: [1, w, 1],
    }));
  };
  const stations = [
    ['s0', -76, 10, 7, 34],
    ['s1', -42, 24, 17, 36],
    ['s2', 0, 34, 22, 37],
    ['s3', 44, 26, 18, 35],
    ['s4', 72, 11, 8, 33],
  ];
  const hullDoc = docOf([
    ...stations.map(([id, , rx, ry, cy]) => ({
      id,
      kind: 'sketch',
      profile: 'loop',
      segments: ellipseNurbsSeg(rx, ry, cy),
    })),
    {
      id: 'hull',
      kind: 'loft',
      sections: stations.map(([id, z]) => ({ sketch: id, z })),
      smooth: true,
    },
  ]);
  // Rotate Z-axis loft onto X-axis (matching the YZ-station fuselage orientation)
  const zToX = [0, 0, 1, 1, 0, 0, 0, 1, 0];
  const hullBrep = transformBrep(outputOf(evaluateCadPart(hullDoc), 'hull').brep, { matrix: zToX, offset: [0, 0, 0] });
  assert.equal(checkBrep(hullBrep, { strict: true }).valid, true);
  const volBefore = brepMassProperties(hullBrep, 1).volume;

  // S-curve projected along +Y onto the 5-station smooth NURBS loft
  const sCurve = {
    kind: 'curve',
    id: 's_split',
    degree: 3,
    knots: [0, 0, 0, 0, 1, 1, 1, 1],
    controlPoints: [[-80, -40, 35], [-25, -40, 41], [25, -40, 33], [78, -40, 37]],
    weights: [1, 1, 1, 1],
  };
  const sideFaces = hullBrep.faces.filter(f => f.name?.includes('.side')).map(f => f.name);
  const proj = projectCurvesOntoFaces({
    brep: hullBrep,
    faces: sideFaces,
    curves: [sCurve],
    mode: 'along-direction',
    direction: [0, 1, 0],
    tolerance: 1e-4,
    id: 'proj_5995',
  });
  assert.ok(proj.pieces.length >= 2, `expected multi-piece adaptive projection, got ${proj.pieces.length}`);
  assert.ok(proj.report.maxSurfaceErrorMM <= 1e-4, `maxSurfaceErrorMM ${proj.report.maxSurfaceErrorMM} > 1e-4`);
  for (const piece of proj.pieces) {
    assert.ok(piece.curve.controlPoints.length <= 64, 'every adaptive piece respects <= 64 kernel pole cap');
    assert.doesNotThrow(() => validateCurve(piece.curve));
  }

  // Split every hit curved side face cleanly using per-face adaptive projection without [OFF_SURFACE]
  let splitBrep = hullBrep;
  let splitCount = 0;
  for (const faceName of ['hull.side0', 'hull.side2']) {
    const faceProj = projectCurvesOntoFaces({
      brep: splitBrep,
      faces: [faceName],
      curves: [sCurve],
      mode: 'along-direction',
      direction: [0, 1, 0],
      tolerance: 1e-4,
      id: `proj_${faceName.replace(/[^a-zA-Z0-9_]/g, '_')}`,
    });
    assert.ok(faceProj.report.maxSurfaceErrorMM <= 1e-4, `${faceName} maxSurfaceErrorMM ${faceProj.report.maxSurfaceErrorMM} > 1e-4`);
    const splitRes = splitFaceAlongCurve(splitBrep, faceName, faceProj.curves);
    assert.equal(splitRes.pieces.length, 2, `${faceName} must split into 2 faces`);
    splitBrep = splitRes.brep;
    splitCount++;
  }
  assert.equal(splitCount, 2);
  assert.equal(checkBrep(splitBrep, { strict: true }).valid, true);
  assert.equal(splitBrep.faces.length, hullBrep.faces.length + 2, 'splitting 2 side faces adds 2 faces');
  const volAfter = brepMassProperties(splitBrep, 1).volume;
  assert.ok(Math.abs(volAfter - volBefore) / volBefore < 1e-6, `volume drifted: ${volAfter} vs ${volBefore}`);

  // Rotated / off-origin SE(3) invariance check
  const th = 22 * Math.PI / 180;
  const rotM = [Math.cos(th), -Math.sin(th), 0, Math.sin(th), Math.cos(th), 0, 0, 0, 1];
  const shift = [12, -18, 9];
  const xformPt = p => [
    rotM[0] * p[0] + rotM[1] * p[1] + rotM[2] * p[2] + shift[0],
    rotM[3] * p[0] + rotM[4] * p[1] + rotM[5] * p[2] + shift[1],
    rotM[6] * p[0] + rotM[7] * p[1] + rotM[8] * p[2] + shift[2],
  ];
  const rotHull = transformBrep(hullBrep, { matrix: rotM, offset: shift });
  const rotCurve = { ...sCurve, id: 's_split_rot', controlPoints: sCurve.controlPoints.map(xformPt) };
  const rotDir = [rotM[1], rotM[4], rotM[7]];
  const rotProj = projectCurvesOntoFaces({
    brep: rotHull,
    faces: rotHull.faces.filter(f => f.name?.includes('.side')).map(f => f.name),
    curves: [rotCurve],
    mode: 'along-direction',
    direction: rotDir,
    tolerance: 1e-4,
    id: 'proj_5995_rot',
  });
  assert.ok(rotProj.report.maxSurfaceErrorMM <= 1e-4, `rotated maxSurfaceErrorMM ${rotProj.report.maxSurfaceErrorMM} > 1e-4`);
});
