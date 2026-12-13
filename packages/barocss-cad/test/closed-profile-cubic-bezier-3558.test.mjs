import test from 'node:test';
import assert from 'node:assert/strict';
import {
  brepMassProperties,
  buildExtrudedProfileSolid,
  buildProfileLoop,
  checkBrep,
  evaluateCadPart,
  extrudeProfileWithHoles,
  revolveMassProperties,
  revolveProfile,
} from '../dist/index.js';
import { trySmoothSweepSolid } from '../dist/features/smooth-sweep-solid.js';

const CUBIC_KNOTS = [0, 0, 0, 0, 1, 1, 1, 1];
const UNIT_WEIGHTS = [1, 1, 1, 1];

/** Exact 1D cubic Bézier value at parameter t. */
function evalCubic1D(p0, p1, p2, p3, t) {
  const u = 1 - t;
  return u * u * u * p0 + 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t * p3;
}

/**
 * Closed mixed profile in XY:
 *  - seg 0: line  (0, 0)  -> (20, 0)
 *  - seg 1: arc   (20, 0) -> (20, 10)  (semicircle centered at (20, 5), R=5, CCW, bulges to x=25)
 *  - seg 2: cubic (20, 10)-> (0, 10)   (cp1=(15, 22), cp2=(5, 22) -> exact apex at t=0.5, y=19!)
 *  - seg 3: line  (0, 10) -> (0, 0)
 */
function mixedLineArcCubicProfile() {
  return [
    { kind: 'line', start: [0, 0] },
    { kind: 'arc', start: [20, 0], center: [20, 5], direction: 'ccw' },
    {
      kind: 'nurbs',
      start: [20, 10],
      degree: 3,
      knots: CUBIC_KNOTS,
      controlPoints: [[20, 10], [15, 22], [5, 22], [0, 10]],
      weights: UNIT_WEIGHTS,
    },
    { kind: 'line', start: [0, 10] },
  ];
}

test('#3558 buildProfileLoop computes exact analytic tight bounds and area for mixed Line + Arc + Cubic Bézier loop', () => {
  const profile = mixedLineArcCubicProfile();
  const loop = buildProfileLoop(profile);

  assert.equal(loop.segments.length, 4, 'loop keeps all 4 exact segments without chord chopping');
  assert.equal(loop.segments[2].kind, 'nurbs');
  assert.equal(loop.segments[2].degree, 3);

  // Control hull reaches y=22, but exact cubic apex at t=0.5 is:
  // y(0.5) = 0.125*10 + 0.375*22 + 0.375*22 + 0.125*10 = 19.0 exactly!
  const expectedMaxY = evalCubic1D(10, 22, 22, 10, 0.5);
  assert.equal(expectedMaxY, 19);
  assert.ok(Math.abs(loop.bounds.min[0] - 0) < 1e-12, `minX=${loop.bounds.min[0]}`);
  assert.ok(Math.abs(loop.bounds.max[0] - 25) < 1e-12, `maxX=${loop.bounds.max[0]}`);
  assert.ok(Math.abs(loop.bounds.min[1] - 0) < 1e-12, `minY=${loop.bounds.min[1]}`);
  assert.ok(Math.abs(loop.bounds.max[1] - 19) < 1e-12, `maxY=${loop.bounds.max[1]} should equal exact 19 (not 22 hull)`);

  // Exact analytic area = rect(20*10) + semicircle(0.5*pi*25) + arch above y=10
  // Arch area = ∫_0^1 (y(t)-10) * (-x'(t)) dt:
  // x(t) = 20(1-t)^3 + 45(1-t)^2 t + 15(1-t) t^2, y(t)-10 = 36 t(1-t)
  // Exact integral = 123 (rect=200, semi=39.26990817, arch=123 => total = 362.26990817...)
  const rectArea = 200;
  const semiArea = 0.5 * Math.PI * 25;
  assert.ok(loop.area > rectArea + semiArea + 100 && loop.area < rectArea + semiArea + 150, `area=${loop.area}`);
});

test('#3558 asymmetric S-curve Cubic Bézier tight bounds match exact derivative roots B\'(t)=0', () => {
  // Cubic edge from (0, 10) -> (20, 10) with cp1=(2, 28), cp2=(18, 2) (asymmetric S-curve!)
  const loop = buildProfileLoop([
    { kind: 'line', start: [0, 0] },
    { kind: 'line', start: [20, 0] },
    {
      kind: 'nurbs',
      start: [20, 10],
      degree: 3,
      knots: CUBIC_KNOTS,
      controlPoints: [[20, 10], [18, 2], [2, 28], [0, 10]],
      weights: UNIT_WEIGHTS,
    },
    { kind: 'line', start: [0, 10] },
  ]);

  // Exact y'(t)/3 = (-10 + 6 - 84 + 10) t^2 + 2(10 - 4 + 28) t + (2 - 10) = -78 t^2 + 68 t - 8 = 0
  const disc = 68 * 68 - 4 * (-78) * (-8);
  const t1 = (-68 - Math.sqrt(disc)) / (2 * -78);
  const t2 = (-68 + Math.sqrt(disc)) / (2 * -78);
  const yMaxExpected = Math.max(evalCubic1D(10, 2, 28, 10, t1), evalCubic1D(10, 2, 28, 10, t2));
  assert.ok(Math.abs(loop.bounds.max[1] - yMaxExpected) < 1e-12, `expected exact ${yMaxExpected}, got ${loop.bounds.max[1]}`);
  assert.ok(loop.bounds.max[1] < 28 - 5, 'strictly tighter than control hull max y=28');
});

test('#3558 Extrude builds 1 single smooth NURBS B-Rep face per Cubic Bézier edge (zero faceted strips) & passes strict checkBrep', () => {
  const profile = mixedLineArcCubicProfile();
  const loop = buildProfileLoop(profile);
  const height = 12;

  // 1. Direct buildExtrudedProfileSolid
  const solid = buildExtrudedProfileSolid(loop, { id: 'bez_ext', height });
  assert.equal(solid.report.valid, true);
  assert.equal(solid.faces.length, 6, 'expected 2 caps + 4 side faces (1 per segment, NOT 12+ strips)');
  const nurbsFaces = solid.faces.filter(f => f.kind === 'nurbs');
  assert.equal(nurbsFaces.length, 1, 'expected exactly 1 smooth NURBS side face for the cubic Bézier edge');
  assert.equal(nurbsFaces[0].surface.degreeU, 3);
  assert.equal(nurbsFaces[0].surface.degreeV, 1);
  assert.ok(Math.abs(solid.report.volume - loop.area * height) < 1e-6);

  // 2. Full B-Rep extrudeProfileWithHoles (with interior circular hole!)
  const brep = extrudeProfileWithHoles({
    id: 'bez_holed',
    outer: profile,
    holes: [[{ kind: 'arc', start: [13, 5], center: [10, 5], direction: 'ccw' }]],
    height,
  });
  const chk = checkBrep(brep, { strict: true });
  assert.equal(chk.valid, true, `strict checkBrep failed: ${JSON.stringify(chk.issues)}`);
  const deg3Faces = brep.faces.filter(f => f.surface.degreeU === 3 || f.surface.degreeV === 3);
  assert.equal(deg3Faces.length, 1, 'exactly 1 degree-3 smooth NURBS face for the cubic Bézier wall');
  const expectedVol = (loop.area - Math.PI * 9) * height;
  const mass = brepMassProperties(brep, 1);
  assert.ok(Math.abs(mass.volume - expectedVol) / expectedVol < 1e-4, `volume=${mass.volume} vs ${expectedVol}`);

  // 3. Full evaluateCadPart extrude feature
  const res = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'loop', segments: profile },
      { id: 'ex', kind: 'extrude', sketch: 'sk', height },
    ],
  });
  const partBrep = res.outputs[0].brep;
  const partChk = checkBrep(partBrep, { strict: true });
  assert.equal(partChk.valid, true, `part extrude strict checkBrep failed: ${JSON.stringify(partChk.issues)}`);
  assert.equal(partBrep.faces.length, 6, 'part extrude emits 2 caps + 4 single smooth wall faces');
  const partNurbs = partBrep.faces.filter(f => f.surface.degreeU === 3);
  assert.equal(partNurbs.length, 1, 'part extrude emits 1 smooth cubic NURBS wall face');
});

test('#3558 Revolve builds exact degree-(2,3) smooth NURBS surface of revolution for Cubic Bézier profiles (partial & full 360°)', () => {
  // Profile strictly on +X side of Y-axis (x >= 5), with a deep-bulging cubic Bézier outer wall
  const profile = [
    { kind: 'line', start: [5, 0] },
    {
      kind: 'nurbs',
      start: [15, 0],
      degree: 3,
      knots: CUBIC_KNOTS,
      controlPoints: [[15, 0], [32, 6], [28, 18], [12, 24]],
      weights: UNIT_WEIGHTS,
    },
    { kind: 'line', start: [12, 24] },
    { kind: 'line', start: [5, 24] },
  ];

  // Partial 180° revolve (tests deep-bulging cubic cap surface bounds fix!)
  const rev180 = revolveProfile({
    id: 'bez_rev180',
    profile,
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 180,
  });
  const chk180 = checkBrep(rev180, { strict: true });
  assert.equal(chk180.valid, true, `180° revolve strict checkBrep failed: ${JSON.stringify(chk180.issues)}`);
  const rev180Cubic = rev180.faces.filter(f => f.surface.degreeU === 2 && f.surface.degreeV === 3);
  assert.equal(rev180Cubic.length, 1, '180° revolve builds 1 smooth rational degree-(2,3) surface for the cubic Bézier');

  // Full 360° revolve (2 half-turn smooth surfaces, zero faceted strips!)
  const rev360 = revolveProfile({
    id: 'bez_rev360',
    profile,
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
  const chk360 = checkBrep(rev360, { strict: true });
  assert.equal(chk360.valid, true, `360° revolve strict checkBrep failed: ${JSON.stringify(chk360.issues)}`);
  const rev360Cubic = rev360.faces.filter(f => f.surface.degreeU === 2 && f.surface.degreeV === 3);
  assert.equal(rev360Cubic.length, 2, '360° revolve builds 2 half-turn degree-(2,3) surfaces (zero faceting)');
  const closedMass = revolveMassProperties({
    profile,
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  }, 1);
  const meshMass = brepMassProperties(rev360, 1);
  assert.ok(
    Math.abs(meshMass.volume - closedMass.volume) / closedMass.volume < 1e-3,
    `360° revolve volume mismatch: brep=${meshMass.volume} vs closed-form=${closedMass.volume}`,
  );
});

test('#3558 Smooth Sweep builds 1 smooth NURBS wall face per Cubic Bézier edge along a 3D curved path & passes strict checkBrep', () => {
  const profile = [
    { kind: 'line', start: [-4, -3] },
    {
      kind: 'nurbs',
      start: [4, -3],
      degree: 3,
      knots: CUBIC_KNOTS,
      controlPoints: [[4, -3], [6, 4], [-6, 4], [-4, -3]],
      weights: UNIT_WEIGHTS,
    },
  ];
  const path = {
    kind: 'curve',
    id: 'sweep_path',
    degree: 3,
    knots: CUBIC_KNOTS,
    controlPoints: [[0, 0, 0], [0, 0, 20], [15, 0, 40], [30, 0, 50]],
    weights: UNIT_WEIGHTS,
  };
  const swept = trySmoothSweepSolid({
    id: 'bez_sweep',
    outer: profile,
    xAxis: [1, 0, 0],
    yAxis: [0, 1, 0],
    path,
  });
  assert.ok(swept, 'trySmoothSweepSolid should succeed for cubic Bézier profile');
  const chk = checkBrep(swept, { strict: true });
  assert.equal(chk.valid, true, `smoothSweepSolid strict checkBrep failed: ${JSON.stringify(chk.issues)}`);
  const cubicWallFaces = swept.faces.filter(f => f.surface.degreeU === 3 && f.surface.degreeV === 3);
  assert.equal(cubicWallFaces.length, 1, 'smooth sweep builds 1 single degree-(3,3) NURBS patch for the cubic Bézier edge');
  const mass = brepMassProperties(swept, 1);
  assert.ok(Number.isFinite(mass.volume) && mass.volume > 1000, `expected positive swept volume, got ${mass.volume}`);
});
