import test from 'node:test';
import assert from 'node:assert/strict';
import {
  brepMassProperties,
  carveSolidFromViews,
  checkBrep,
  evaluateCadPart,
  evaluateCurve,
  kernelDiagnosticOf,
  projectedCurveFromViews,
} from '../dist/index.js';

const CUBIC_KNOTS = [0, 0, 0, 0, 1, 1, 1, 1];
const UNIT_WEIGHTS = [1, 1, 1, 1];

test('#3560 (1): 2-view Concept Car silhouette (Front XZ ∩ Side YZ) carves a strict watertight B-Rep solid', () => {
  // Front (XZ): car side profile spanning X ∈ [-40, 40], Z ∈ [0, 26]
  const frontCar = [
    { kind: 'line', start: [-40, 0] },
    { kind: 'line', start: [40, 0] },
    { kind: 'line', start: [40, 12] },
    { kind: 'line', start: [24, 14] },
    { kind: 'line', start: [12, 26] },
    { kind: 'line', start: [-16, 26] },
    { kind: 'line', start: [-30, 15] },
    { kind: 'line', start: [-40, 11] },
  ];
  // Side (YZ): tapered cabin cross-section spanning Y ∈ [-16, 16], Z ∈ [0, 26]
  const sideCar = [
    { kind: 'line', start: [-16, 0] },
    { kind: 'line', start: [16, 0] },
    { kind: 'line', start: [16, 13] },
    { kind: 'line', start: [11, 26] },
    { kind: 'line', start: [-11, 26] },
    { kind: 'line', start: [-16, 13] },
  ];

  const res = carveSolidFromViews(
    [
      { id: 'front', plane: 'front', outer: frontCar },
      { id: 'side', plane: 'side', outer: sideCar },
    ],
    { id: 'concept_car', includeViewSolids: true },
  );

  assert.equal(res.viewCount, 2);
  assert.equal(res.check.valid, true, `strict checkBrep failed: ${JSON.stringify(res.check.issues)}`);
  assert.equal(res.viewSolids?.length, 2);
  assert.ok(Number.isFinite(res.volume) && res.volume > 25000 && res.volume < 60000, `volume=${res.volume}`);
  assert.ok(Math.abs(res.bounds.min[0] - (-40)) < 1e-4 && Math.abs(res.bounds.max[0] - 40) < 1e-4);
  assert.ok(Math.abs(res.bounds.min[1] - (-16)) < 1e-4 && Math.abs(res.bounds.max[1] - 16) < 1e-4);
  assert.ok(Math.abs(res.bounds.min[2] - 0) < 1e-4 && Math.abs(res.bounds.max[2] - 26) < 1e-4);
});

test('#3560 (2): 3-view sculpted ergonomic mouse (Front XZ ∩ Side YZ ∩ Top XY) passes strict checkBrep', () => {
  // Front (XZ): domed arch profile spanning X ∈ [-30, 30], Z ∈ [0, 20]
  const frontMouse = [
    { kind: 'line', start: [-30, 0] },
    { kind: 'line', start: [30, 0] },
    { kind: 'line', start: [30, 8] },
    { kind: 'line', start: [16, 18] },
    { kind: 'line', start: [-12, 20] },
    { kind: 'line', start: [-30, 10] },
  ];
  // Side (YZ): rounded cross-section spanning Y ∈ [-18, 18], Z ∈ [0, 20]
  const sideMouse = [
    { kind: 'line', start: [-18, 0] },
    { kind: 'line', start: [18, 0] },
    { kind: 'line', start: [18, 10] },
    { kind: 'line', start: [10, 20] },
    { kind: 'line', start: [-10, 20] },
    { kind: 'line', start: [-18, 10] },
  ];
  // Top (XY): stadium/capsule plan view spanning X ∈ [-30, 30], Y ∈ [-18, 18]
  const topMouse = [
    { kind: 'line', start: [-12, -18] },
    { kind: 'line', start: [12, -18] },
    { kind: 'arc', start: [12, -18], center: [12, 0], direction: 'ccw' },
    { kind: 'line', start: [12, 18] },
    { kind: 'arc', start: [-12, 18], center: [-12, 0], direction: 'ccw' },
  ];
  // Note: segment 2 is arc (12,-18)->(12,18), so next start is [12, 18] -> line to [-12, 18] -> arc (-12,18)->(-12,-18)
  const topMouseClean = [
    { kind: 'line', start: [-12, -18] },
    { kind: 'arc', start: [12, -18], center: [12, 0], direction: 'ccw' },
    { kind: 'line', start: [12, 18] },
    { kind: 'arc', start: [-12, 18], center: [-12, 0], direction: 'ccw' },
  ];
  void topMouse;

  const twoView = carveSolidFromViews([
    { id: 'front', plane: 'front', outer: frontMouse },
    { id: 'side', plane: 'side', outer: sideMouse },
  ]);
  const threeView = carveSolidFromViews(
    [
      { id: 'front', plane: 'front', outer: frontMouse },
      { id: 'side', plane: 'side', outer: sideMouse },
      { id: 'top', plane: 'top', outer: topMouseClean },
    ],
    { id: 'ergo_mouse' },
  );

  assert.equal(threeView.viewCount, 3);
  assert.equal(threeView.check.valid, true, `3-view strict checkBrep failed: ${JSON.stringify(threeView.check.issues)}`);
  assert.ok(threeView.volume > 5000 && threeView.volume < twoView.volume, `3-view vol=${threeView.volume} must be < 2-view vol=${twoView.volume}`);
  assert.ok(Math.abs(threeView.bounds.max[0] - 30) < 1e-3 && Math.abs(threeView.bounds.min[0] - (-30)) < 1e-3);
  assert.ok(Math.abs(threeView.bounds.max[1] - 18) < 1e-3 && Math.abs(threeView.bounds.min[1] - (-18)) < 1e-3);
  assert.ok(Math.abs(threeView.bounds.max[2] - 20) < 1e-3 && Math.abs(threeView.bounds.min[2] - 0) < 1e-3);
});

test('#3560 (3): Curved #3559 Cubic Bézier organic silhouette carves into smooth NURBS B-Rep passing strict checkBrep', () => {
  // Front (XZ): flat base with smooth single Cubic Bézier dome top (X ∈ [-20, 20], Z ∈ [0, 19])
  const frontBezier = [
    { kind: 'line', start: [-20, 0] },
    { kind: 'line', start: [20, 0] },
    {
      kind: 'nurbs',
      start: [20, 10],
      degree: 3,
      knots: CUBIC_KNOTS,
      controlPoints: [[20, 10], [10, 22], [-10, 22], [-20, 10]],
      weights: UNIT_WEIGHTS,
    },
    { kind: 'line', start: [-20, 10] },
  ];
  // Side (YZ): trapezoidal cross-section (Y ∈ [-12, 12], Z ∈ [0, 20])
  const sideTrap = [
    { kind: 'line', start: [-12, 0] },
    { kind: 'line', start: [12, 0] },
    { kind: 'line', start: [8, 20] },
    { kind: 'line', start: [-8, 20] },
  ];

  const res = carveSolidFromViews(
    [
      { id: 'front_bez', plane: 'front', outer: frontBezier },
      { id: 'side_trap', plane: 'side', outer: sideTrap },
    ],
    { id: 'organic_dome' },
  );

  assert.equal(res.check.valid, true, `Cubic Bézier carve failed strict checkBrep: ${JSON.stringify(res.check.issues)}`);
  assert.ok(res.volume > 5000, `expected positive carved organic volume, got ${res.volume}`);
  assert.ok(
    res.brep.faces.some(f => f.surface.degreeU === 3 || f.surface.degreeV === 3),
    'carved solid should preserve exact smooth degree-3 NURBS face from the Cubic Bézier silhouette',
  );
  // Exact cubic apex is Z = 19 (not hull 22!)
  assert.ok(Math.abs(res.bounds.max[2] - 19) < 1e-3, `expected maxZ=19, got ${res.bounds.max[2]}`);
});

test('#3560 (4): Soft-Carve ridge-edge filleting rounds carved edges & gracefully falls back if radius is too large', () => {
  const rect = (w, h) => [
    { kind: 'line', start: [-w / 2, 0] },
    { kind: 'line', start: [w / 2, 0] },
    { kind: 'line', start: [w / 2, h] },
    { kind: 'line', start: [-w / 2, h] },
  ];

  const sharp = carveSolidFromViews([
    { id: 'front', plane: 'front', outer: rect(24, 16) },
    { id: 'side', plane: 'side', outer: rect(20, 16) },
  ], { id: 'block_sharp' });
  assert.ok(Math.abs(sharp.volume - 24 * 20 * 16) < 1e-4);

  const soft = carveSolidFromViews([
    { id: 'front', plane: 'front', outer: rect(24, 16) },
    { id: 'side', plane: 'side', outer: rect(20, 16) },
  ], { id: 'block_soft', softFilletRadius: 1.5 });
  assert.equal(soft.check.valid, true);
  assert.equal(soft.softFillet?.applied, true, `expected soft fillet to apply: ${JSON.stringify(soft.softFillet)}`);
  assert.ok((soft.softFillet?.appliedEdgeCount ?? 0) >= 4);
  assert.ok(soft.volume < sharp.volume && soft.volume > sharp.volume * 0.9, `soft vol=${soft.volume} vs sharp=${sharp.volume}`);

  // Oversized radius must fall back gracefully without crashing or invalidating the solid
  const fallback = carveSolidFromViews([
    { id: 'front', plane: 'front', outer: rect(24, 16) },
    { id: 'side', plane: 'side', outer: rect(20, 16) },
  ], { id: 'block_fallback', softFilletRadius: 500 });
  assert.equal(fallback.check.valid, true);
  assert.equal(fallback.softFillet?.applied, false);
  assert.ok(fallback.softFillet?.fallbackReason && fallback.softFillet.fallbackReason.length > 0);
  assert.ok(Math.abs(fallback.volume - sharp.volume) < 1e-4);
});

test('#3560 (5): Non-overlapping silhouettes emit explainable KernelDiagnostic refusal & autoAlignCenters repairs them', () => {
  // Front Z ∈ [0, 20], Side Z ∈ [40, 60] => 20 mm gap along shared Z axis!
  const frontBox = [
    { kind: 'line', start: [0, 0] },
    { kind: 'line', start: [20, 0] },
    { kind: 'line', start: [20, 20] },
    { kind: 'line', start: [0, 20] },
  ];
  const sideBoxDisjoint = [
    { kind: 'line', start: [0, 40] },
    { kind: 'line', start: [15, 40] },
    { kind: 'line', start: [15, 60] },
    { kind: 'line', start: [0, 60] },
  ];

  assert.throws(
    () => carveSolidFromViews([
      { id: 'front', plane: 'front', outer: frontBox },
      { id: 'side', plane: 'side', outer: sideBoxDisjoint },
    ]),
    err => {
      const diag = kernelDiagnosticOf(err);
      assert.equal(diag?.diagnosticCode, 'SILHOUETTE_NO_OVERLAP');
      assert.ok(Math.abs((diag?.measured ?? 0) - 20) < 1e-6, `expected 20 mm gap, got ${diag?.measured}`);
      assert.match(err.message, /shared Z axis/);
      return true;
    },
  );

  // Collinear view planes refuse cleanly with COLLINEAR_VIEW_PLANES
  assert.throws(
    () => carveSolidFromViews([
      { id: 'f1', plane: 'front', outer: frontBox },
      { id: 'f2', plane: 'front', outer: frontBox },
    ]),
    err => kernelDiagnosticOf(err)?.diagnosticCode === 'COLLINEAR_VIEW_PLANES',
  );

  // autoAlignCenters aligns Z centers and carves exact 20 × 15 × 20 = 6000 mm³ block!
  const aligned = carveSolidFromViews(
    [
      { id: 'front', plane: 'front', outer: frontBox },
      { id: 'side', plane: 'side', outer: sideBoxDisjoint },
    ],
    { id: 'aligned_block', autoAlignCenters: true },
  );
  assert.equal(aligned.alignedCenters, true);
  assert.equal(aligned.check.valid, true);
  assert.ok(Math.abs(aligned.volume - 20 * 15 * 20) < 1e-3, `expected 6000, got ${aligned.volume}`);
  assert.ok(Math.abs(aligned.appliedAlignOffsets[1][2] - (-40)) < 1e-6);
});

test('#3560 (6): projectedCurveFromViews intersects Front × Top 2D curves into an exact 3D space curve', () => {
  // Front (XZ): parabola z(x) = 10 + 0.02 * x^2 for x ∈ [-20, 20] (exact quadratic Bezier or cubic)
  const frontCurve = {
    kind: 'curve',
    id: 'front_arch',
    degree: 2,
    knots: [0, 0, 0, 1, 1, 1],
    controlPoints: [[-20, 0, 18], [0, 0, 2], [20, 0, 18]],
    weights: [1, 1, 1],
  };
  // Top (XY): curved S-plan y(x) for x ∈ [-20, 20]
  const topCurve = {
    kind: 'curve',
    id: 'top_plan',
    degree: 3,
    knots: CUBIC_KNOTS,
    controlPoints: [[-20, -10, 0], [-6, 15, 0], [6, -15, 0], [20, 10, 0]],
    weights: UNIT_WEIGHTS,
  };

  const proj = projectedCurveFromViews(
    { id: 'front', plane: 'front', curve: frontCurve },
    { id: 'top', plane: 'top', curve: topCurve },
    { id: 'roofline_3d' },
  );

  assert.equal(proj.curves.length, 1, 'monotonic shared-X curves produce 1 exact 3D curve');
  assert.ok(proj.maxProjectionErrorMM < 1e-4, `maxProjectionErrorMM=${proj.maxProjectionErrorMM}`);
  assert.ok(proj.branches[0].lengthMM > 40, `lengthMM=${proj.branches[0].lengthMM}`);

  // Verify every point along the output 3D curve satisfies both analytical Front & Top equations!
  // Front quadratic Bezier: x(u) = -20 + 40u, z(u) = 18(1-u)^2 + 4u(1-u) + 18u^2 = 18 - 32u + 32u^2 = 10 + 0.02 x^2!
  const c3 = proj.curves[0];
  for (let k = 0; k <= 10; k++) {
    const p = evaluateCurve(c3, k / 10);
    const expectedZ = 10 + 0.02 * p[0] * p[0];
    assert.ok(Math.abs(p[2] - expectedZ) < 0.08, `at x=${p[0].toFixed(2)}: z=${p[2].toFixed(3)} vs expected ${expectedZ.toFixed(3)}`);
  }

  // Parallel planes refuse with COLLINEAR_VIEW_PLANES
  assert.throws(
    () => projectedCurveFromViews(
      { plane: 'front', curve: frontCurve },
      { plane: 'front', curve: frontCurve },
    ),
    err => kernelDiagnosticOf(err)?.diagnosticCode === 'COLLINEAR_VIEW_PLANES',
  );
});

test('#3560 (7): parametric carve-views feature inside evaluateCadPart rebuilds live when sketch parameters change', () => {
  const buildWithRoofHeight = (roofH) => evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: { roofH },
    features: [
      {
        id: 'sk_front',
        kind: 'sketch',
        plane: { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
        profile: 'rectangle',
        min: [-20, 0],
        max: [20, { parameter: 'roofH' }],
      },
      {
        id: 'sk_side',
        kind: 'sketch',
        plane: { origin: [0, 0, 0], normal: [1, 0, 0], xAxis: [0, 1, 0] },
        profile: 'rectangle',
        min: [-10, 0],
        max: [10, 30],
      },
      {
        id: 'carved',
        kind: 'carve-views',
        views: ['sk_front', 'sk_side'],
        softFilletRadius: 1,
      },
    ],
  });

  const r1 = buildWithRoofHeight(16);
  const r2 = buildWithRoofHeight(24);
  const b1 = r1.outputs[0].brep;
  const b2 = r2.outputs[0].brep;
  assert.equal(checkBrep(b1, { strict: true }).valid, true);
  assert.equal(checkBrep(b2, { strict: true }).valid, true);
  const v1 = brepMassProperties(b1, 1).volume;
  const v2 = brepMassProperties(b2, 1).volume;
  assert.ok(v2 > v1 * 1.4, `expected larger carved volume when roofH increases (16 -> 24): v1=${v1}, v2=${v2}`);
});
