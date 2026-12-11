import test from 'node:test';
import assert from 'node:assert/strict';
import {
  booleanAnalytic,
  brepFromPrismatic,
  brepMassProperties,
  checkBrep,
  convertMeshToCad,
  emptyCadPart,
  evaluateCadPart,
  exportStep,
  finishBrepEdges,
  importStep,
  offsetCavity,
  offsetShell,
  prismaticFromProfile,
  revolveProfile,
  tessellateBrep,
} from '../dist/index.js';

function assertStrictValid(brep, label) {
  const report = checkBrep(brep, { strict: true });
  assert.equal(report.valid, true, `${label}: strict B-Rep check failed: ${JSON.stringify(report.issues)}`);
  return report;
}

const SQRT1_2 = Math.SQRT1_2;

function roundedRectPath(L = 30, W = 20, r = 8) {
  return {
    kind: 'curve',
    id: 'rr_path',
    degree: 2,
    knots: [0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 8],
    controlPoints: [
      [0, 0, 0], [L / 2, 0, 0], [L, 0, 0],
      [L + r, 0, 0], [L + r, r, 0],
      [L + r, r + W / 2, 0], [L + r, r + W, 0],
      [L + r, 2 * r + W, 0], [L, 2 * r + W, 0],
      [L / 2, 2 * r + W, 0], [0, 2 * r + W, 0],
      [-r, 2 * r + W, 0], [-r, r + W, 0],
      [-r, r + W / 2, 0], [-r, r, 0],
      [-r, 0, 0], [0, 0, 0],
    ],
    weights: [1, 1, 1, SQRT1_2, 1, 1, 1, SQRT1_2, 1, 1, 1, SQRT1_2, 1, 1, 1, SQRT1_2, 1],
  };
}

function lLoopPath() {
  return {
    kind: 'curve',
    id: 'lloop_path',
    degree: 2,
    knots: [0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 12],
    controlPoints: [
      [0, 0, 0], [20, 0, 0], [40, 0, 0],
      [46, 0, 0], [46, 6, 0],
      [46, 13, 0], [46, 20, 0],
      [46, 26, 0], [40, 26, 0],
      [33, 26, 0], [26, 26, 0],
      [20, 26, 0], [20, 32, 0],
      [20, 36, 0], [20, 40, 0],
      [20, 46, 0], [14, 46, 0],
      [7, 46, 0], [0, 46, 0],
      [-6, 46, 0], [-6, 40, 0],
      [-6, 23, 0], [-6, 6, 0],
      [-6, 0, 0], [0, 0, 0],
    ],
    weights: [1, 1, 1, SQRT1_2, 1, 1, 1, SQRT1_2, 1, 1, 1, SQRT1_2, 1, 1, 1, SQRT1_2, 1, 1, 1, SQRT1_2, 1, 1, 1, SQRT1_2, 1],
  };
}

function analyticKindCounts(brep) {
  const counts = {};
  for (const f of brep.faces) {
    const k = f.analytic?.kind ?? 'nurbs';
    counts[k] = (counts[k] ?? 0) + 1;
  }
  return counts;
}

// ===========================================================================
// 1. Exact Analytic Closed-Path Sweeps along Lines & Arcs (#30761)
// ===========================================================================

test('Wave 13 (#30761): closed rounded-rectangle and L-loop sweeps emit exact analytic planes/cylinders/tori and support downstream analytic Booleans', () => {
  const rr = roundedRectPath(30, 20, 8);
  const pathLength = 2 * 30 + 2 * 20 + 2 * Math.PI * 8;

  // A) Circular section along rounded rectangle (both default and mode: 'exact').
  for (const mode of [undefined, 'exact']) {
    const doc = evaluateCadPart({
      ...emptyCadPart(),
      features: [
        { id: 'sk', kind: 'sketch', profile: 'circle', radius: 2, center: [0, 0] },
        { id: 'sw', kind: 'sweep-curve', sketch: 'sk', path: rr, ...(mode ? { mode } : {}) },
      ],
    });
    const b = doc.outputs[0].brep;
    assertStrictValid(b, `rounded-rect-circle-${mode ?? 'default'}`);
    const counts = analyticKindCounts(b);
    assert.equal(counts.nurbs ?? 0, 0, 'zero cubic NURBS walls expected');
    assert.equal(counts.cylinder, 16);
    assert.equal(counts.torus, 16);
    const vol = brepMassProperties(b, 1).volume;
    const expectedVol = Math.PI * 4 * pathLength;
    assert.ok(Math.abs(vol - expectedVol) / expectedVol < 1e-3, `volume ${vol} vs exact ${expectedVol}`);
  }

  // B) Rectangular section along rounded rectangle -> exact planes & cylinders (zero NURBS).
  const rectDoc = evaluateCadPart({
    ...emptyCadPart(),
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [-2, -1.5], max: [2, 1.5] },
      { id: 'sw', kind: 'sweep-curve', sketch: 'sk', path: rr },
    ],
  });
  const rectBrep = rectDoc.outputs[0].brep;
  assertStrictValid(rectBrep, 'rounded-rect-rectangular');
  const rectCounts = analyticKindCounts(rectBrep);
  assert.equal(rectCounts.nurbs ?? 0, 0);
  assert.equal(rectCounts.plane, 24);
  assert.equal(rectCounts.cylinder, 8);
  const rectVol = brepMassProperties(rectBrep, 1).volume;
  const expectedRectVol = 4 * 3 * pathLength;
  assert.ok(Math.abs(rectVol - expectedRectVol) / expectedRectVol < 1e-3, `rect volume ${rectVol} vs ${expectedRectVol}`);

  // C) Hollow annular circular tube along rounded rectangle -> 2 closed shells (genus 2), 100% analytic.
  const hollowDoc = evaluateCadPart({
    ...emptyCadPart(),
    features: [
      {
        id: 'sk',
        kind: 'sketch',
        profile: 'circle',
        radius: 2.5,
        center: [0, 0],
        holes: [[{ kind: 'arc', start: [1.5, 0], center: [0, 0], direction: 'ccw' }]],
      },
      { id: 'sw', kind: 'sweep-curve', sketch: 'sk', path: rr },
    ],
  });
  const hollowBrep = hollowDoc.outputs[0].brep;
  assertStrictValid(hollowBrep, 'rounded-rect-hollow-tube');
  assert.equal(hollowBrep.shells.length, 2);
  const hollowCounts = analyticKindCounts(hollowBrep);
  assert.equal(hollowCounts.nurbs ?? 0, 0);
  assert.equal(hollowCounts.cylinder, 32);
  assert.equal(hollowCounts.torus, 32);

  // D) Non-convex L-loop (5 CCW turns + 1 CW inner turn) + downstream analytic Boolean difference + STEP roundtrip.
  const lDoc = evaluateCadPart({
    ...emptyCadPart(),
    features: [
      { id: 'sk', kind: 'sketch', profile: 'circle', radius: 2, center: [0, 0] },
      { id: 'sw', kind: 'sweep-curve', sketch: 'sk', path: lLoopPath() },
    ],
  });
  const lBrep = lDoc.outputs[0].brep;
  assertStrictValid(lBrep, 'l-loop-analytic-sweep');
  const lCounts = analyticKindCounts(lBrep);
  assert.equal(lCounts.nurbs ?? 0, 0);
  assert.equal(lCounts.cylinder, 24);
  assert.equal(lCounts.torus, 24);

  const cutBox = brepFromPrismatic(
    prismaticFromProfile({
      outer: [[10, -5], [20, -5], [20, 5], [10, 5]].map(start => ({ kind: 'line', start })),
      height: 10,
      from: -5,
      tag: 'cut',
    }),
    { id: 'cut' },
  );
  const cutBrep = booleanAnalytic(lBrep, cutBox, 'difference', { id: 'l_cut' });
  assertStrictValid(cutBrep, 'l-loop-downstream-boolean');
  assert.ok(brepMassProperties(cutBrep, 1).volume < brepMassProperties(lBrep, 1).volume - 100);

  const stepRoundtrip = importStep(exportStep(lBrep));
  assertStrictValid(stepRoundtrip, 'l-loop-step-roundtrip');
});

// ===========================================================================
// 2. Non-Uniformly Scaled Ellipsoid / Sphere Offset & Shell (#30660)
// ===========================================================================

test('Wave 13 (#30660): non-uniformly scaled (1, 1, 2) bi-polar NURBS ellipsoid offsets and shells cleanly into watertight solids', () => {
  // Full evaluateCadPart pipeline: revolve sphere -> non-uniform scale (1,1,2) -> hollow shell!
  const hollowDoc = evaluateCadPart({
    ...emptyCadPart(),
    features: [
      {
        id: 'sk',
        kind: 'sketch',
        profile: 'loop',
        segments: [
          { kind: 'line', start: [0, -10] },
          { kind: 'arc', start: [0, 10], center: [0, 0], direction: 'cw' },
        ],
      },
      { id: 'sp', kind: 'revolve', sketch: 'sk', axis: { origin: [0, 0], direction: [0, 1] }, angle: 360 },
      { id: 'sc', kind: 'scale', target: 'sp', factor: 1, scaleX: 1, scaleY: 1, scaleZ: 2 },
      { id: 'sh', kind: 'shell', target: 'sc', thickness: 1.5, open: [] },
    ],
  });
  const hollowEll = hollowDoc.outputs[0].brep;
  assertStrictValid(hollowEll, 'scaled-ellipsoid-hollow-shell');
  assert.equal(hollowEll.shells.length, 2, 'hollow ellipsoid must have outer + inner offset shells');

  const outerEll = evaluateCadPart({
    ...emptyCadPart(),
    features: [
      {
        id: 'sk',
        kind: 'sketch',
        profile: 'loop',
        segments: [
          { kind: 'line', start: [0, -10] },
          { kind: 'arc', start: [0, 10], center: [0, 0], direction: 'cw' },
        ],
      },
      { id: 'sp', kind: 'revolve', sketch: 'sk', axis: { origin: [0, 0], direction: [0, 1] }, angle: 360 },
      { id: 'sc', kind: 'scale', target: 'sp', factor: 1, scaleX: 1, scaleY: 1, scaleZ: 2 },
    ],
  }).outputs[0].brep;

  const outerVol = brepMassProperties(outerEll, 1).volume;
  const exactOuterVol = (4 / 3) * Math.PI * 10 * 10 * 20;
  assert.ok(Math.abs(outerVol - exactOuterVol) / exactOuterVol < 1e-4);

  const oc = offsetCavity(outerEll, 1.5, 'oc_ell');
  assertStrictValid(oc.cavity, 'scaled-ellipsoid-offset-cavity');
  // Analytical minimum principal curvature radius at north/south poles of (10,10,20) ellipsoid is a^2/c = 5.0 mm!
  assert.ok(Math.abs(oc.report.minRadiusMM - 5.0) < 0.05, `pole minRadiusMM=${oc.report.minRadiusMM} expected ~5.0 mm`);
  assert.ok(oc.report.deviationMM <= oc.report.targetMM);

  const hollowVol = brepMassProperties(hollowEll, 1).volume;
  const cavVol = brepMassProperties(oc.cavity, 1).volume;
  assert.ok(Math.abs(hollowVol - (outerVol - cavVol)) < 1.0, `hollowVol=${hollowVol} vs outer-cav=${outerVol - cavVol}`);

  // Open half-ellipsoid bowl shell (removing one hemisphere face).
  const openShell = offsetShell(outerEll, 1.5, new Set(['sp.side0#1']), 'open_ell');
  assertStrictValid(openShell.shell, 'scaled-ellipsoid-open-shell');
  const openVol = brepMassProperties(openShell.shell, 1).volume;
  assert.ok(Math.abs(openVol - hollowVol * 0.5) < 2.0, `open half-shell vol=${openVol} expected ~${hollowVol * 0.5}`);

  // Genuine fold-over past the pole radius (t >= 5.0 mm) must still refuse with [OFFSET_FOLDS].
  assert.throws(() => offsetCavity(outerEll, 5.5, 'oc_fold'), /OFFSET_FOLDS/);
});

// ===========================================================================
// 3. 3D Pipe Corners after Circular Arcs (#30680)
// ===========================================================================

test('Wave 13 (#30680): 3D pipe corners after circular arcs succeed cleanly across diameters and hollow tubes', () => {
  const R = 12;
  // 90-degree arc in XY from (R,0,0) to (0,R,0), followed by a 90-degree 3D corner along +Z to (0,R,20).
  const arcCorner3D = {
    kind: 'curve',
    id: 'pipe_arc_corner',
    degree: 2,
    knots: [0, 0, 0, 1, 1, 2, 2, 2],
    controlPoints: [[R, 0, 0], [R, R, 0], [0, R, 0], [0, R, 10], [0, R, 20]],
    weights: [1, SQRT1_2, 1, 1, 1],
  };
  const centerLen = (Math.PI / 2) * R + 20;

  for (const rad of [1, 2, 4]) {
    const doc = evaluateCadPart({
      ...emptyCadPart(),
      features: [
        { id: 'sk', kind: 'sketch', profile: 'circle', radius: rad, center: [0, 0] },
        { id: 'sw', kind: 'sweep-curve', sketch: 'sk', path: arcCorner3D },
      ],
    });
    const b = doc.outputs[0].brep;
    assertStrictValid(b, `3d-pipe-arc-corner-r${rad}`);
    const vol = brepMassProperties(b, 1).volume;
    const expectedVol = Math.PI * rad * rad * centerLen;
    assert.ok(Math.abs(vol - expectedVol) / expectedVol < 0.03, `r=${rad} vol=${vol} vs ~${expectedVol}`);
  }

  // Hollow 3D pipe (annulus) with corner after circular arc.
  const hollowDoc = evaluateCadPart({
    ...emptyCadPart(),
    features: [
      {
        id: 'sk',
        kind: 'sketch',
        profile: 'circle',
        radius: 3,
        center: [0, 0],
        holes: [[{ kind: 'arc', start: [2, 0], center: [0, 0], direction: 'ccw' }]],
      },
      { id: 'sw', kind: 'sweep-curve', sketch: 'sk', path: arcCorner3D },
    ],
  });
  const hb = hollowDoc.outputs[0].brep;
  assertStrictValid(hb, '3d-pipe-hollow-arc-corner');
  const hVol = brepMassProperties(hb, 1).volume;
  const expectedHVol = Math.PI * (9 - 4) * centerLen;
  assert.ok(Math.abs(hVol - expectedHVol) / expectedHVol < 0.04, `hollow vol=${hVol} vs ~${expectedHVol}`);
});

// ===========================================================================
// 4. Chamfer Beside Cone past 0.008 mm & Pointed Cone Base Rim (#30778)
// ===========================================================================

test('Wave 13 (#30778): pointed cone base-rim chamfer and sequential chamfer beside a cone wall succeed past 0.008 mm', () => {
  // A) Pointed cone (prim:cone) bottom-rim chamfer at 0.02, 0.5, 1.5 mm.
  const conePart = {
    ...emptyCadPart(),
    features: [
      {
        id: 'sk',
        kind: 'sketch',
        profile: 'loop',
        segments: [
          { kind: 'line', start: [0, 0] },
          { kind: 'line', start: [10, 0] },
          { kind: 'line', start: [0, 20] },
        ],
      },
      { id: 'c1', kind: 'revolve', sketch: 'sk', axis: { origin: [0, 0], direction: [0, 1] }, angle: 360 },
    ],
  };
  const coneBrep = evaluateCadPart(conePart).outputs[0].brep;
  const baseVol = brepMassProperties(coneBrep, 1).volume;
  const rimEdge = coneBrep.edges.find(e => e.name && e.name.includes('side0') && e.name.includes('side1'));
  assert.ok(rimEdge);

  let prevVol = baseVol;
  for (const d of [0.02, 0.5, 1.5]) {
    const res = evaluateCadPart({
      ...conePart,
      features: [...conePart.features, { id: 'ch', kind: 'chamfer', target: 'c1', edges: [rimEdge.name], distance: d }],
    });
    const out = res.outputs[0].brep;
    assertStrictValid(out, `pointed-cone-base-chamfer-${d}`);
    const v = brepMassProperties(out, 1).volume;
    assert.ok(v < prevVol, `chamfer d=${d} volume ${v} must strictly decrease from ${prevVol}`);
    prevVol = v;
  }

  // B) Sequential chamfer ending on an earlier chamfer beside a cone wall past 0.008 mm.
  const frustum = revolveProfile({
    id: 'cone',
    profile: [[0, 0], [10, 0], [5, 10], [0, 10]].map(start => ({ kind: 'line', start })),
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
  const bar = brepFromPrismatic(
    prismaticFromProfile({
      outer: [[-12, -4], [12, -4], [12, 4], [-12, 4]].map(start => ({ kind: 'line', start })),
      height: 10,
      from: 0,
      tag: 'bx',
    }),
    { id: 'bx' },
  );
  const united = booleanAnalytic(bar, frustum, 'union', { id: 'u' });
  assertStrictValid(united, 'bar-union-cone');
  const e1 = united.edges.find(e => e.name && e.name.includes('bx.top') && e.name.includes('bx.side0'));
  const e2 = united.edges.find(e => e.name && e.name.includes('bx.side0') && e.name.includes('bx.side1'));
  assert.ok(e1 && e2);
  const ch1 = finishBrepEdges(united, [e1.name], 1.0, 'chamfer', 'ch1');
  assertStrictValid(ch1, 'chamfer-1-beside-cone');
  const ch2 = finishBrepEdges(ch1, [e2.name], 1.0, 'chamfer', 'ch2');
  assertStrictValid(ch2, 'chamfer-2-ending-on-chamfer-beside-cone');
  assert.ok(brepMassProperties(ch2, 1).volume < brepMassProperties(ch1, 1).volume);
});

// ===========================================================================
// 5. Convert Mesh Sliver-to-Facet Fallback (#30276)
// ===========================================================================

test('Wave 13 (#30276): convertMeshToCad preserves strict validity via sliver-to-facet fallback on thin conical bevels/slivers', () => {
  // Build a cylinder with a very thin 0.08 mm conical chamfer sliver at the top rim and tessellate it.
  const body = revolveProfile({
    id: 'sliver_cone',
    profile: [
      [0, 0],
      [10, 0],
      [10, 19.92],
      [9.92, 20],
      [0, 20],
    ].map(start => ({ kind: 'line', start })),
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
  const mesh = tessellateBrep(body, { segmentsPerQuarter: 8 });
  const converted = convertMeshToCad(
    { positions: mesh.positions, indices: mesh.indices },
    { id: 'conv_sliver', keepUnrecognizedFacets: true },
  );
  assert.equal(converted.report.strictValid, true);
  assert.equal(converted.report.watertight, true);
  assertStrictValid(converted.brep, 'convertMeshToCad-thin-conic-sliver');
  assert.ok(converted.report.analyticFaces >= 2, `expected recognized analytic planes/cylinder, got ${converted.report.analyticFaces}`);

  // Also test a slightly perturbed (non-exact) conic sliver belt where conic fit fails strict check -> graceful facet fallback.
  const perturbedPos = new Float64Array(mesh.positions);
  for (let i = 0; i < perturbedPos.length; i += 3) {
    const y = perturbedPos[i + 1];
    if (y > 19.85 && y < 19.99) {
      // Perturb thin bevel ring vertices radially by 0.015 mm so conic fit would squeeze degenerate
      perturbedPos[i] *= 1.0015;
      perturbedPos[i + 2] *= 0.9985;
    }
  }
  const convPerturbed = convertMeshToCad(
    { positions: perturbedPos, indices: mesh.indices },
    { id: 'conv_perturbed_sliver', keepUnrecognizedFacets: true },
  );
  assert.equal(convPerturbed.report.strictValid, true);
  assert.equal(convPerturbed.report.watertight, true);
  assertStrictValid(convPerturbed.brep, 'convertMeshToCad-perturbed-sliver');
});
