// Wave A (v0.3.1) Kernel Precision & Import Safety conformance tests:
// - #29898: p0-anchored 2D shoelace area & centroid (eliminates 1e6+ mm far-origin cancellation)
// - #30836: Configurable unpack / entity-count safety limits with KernelDiagnostic across STEP/IGES/DXF/STL/3MF
// - #30698: Self-intersecting Sweep paths & Loft guide rails refused with actionable KernelDiagnostic hints
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BarocssError,
  BrepError,
  build3mfModelXml,
  checkBrep,
  evaluateCadPart,
  exportStep,
  importGeneralIGES,
  importStep,
  kernelDiagnosticOf,
  outputOf,
  parseDxf,
  writeDxf,
} from '../dist/index.js';
import { buildProfileSimilarityIndex } from '../dist/analysis/profile-similarity.js';
import { sweepSolid } from '../dist/brep/sweep-solid.js';
import { trySmoothSweepSolid } from '../dist/features/smooth-sweep-solid.js';
import { loftSolid } from '../dist/features/loft.js';
import { encodeAsciiStl, encodeBinaryStl } from '../dist/io/index.js';
import { readStl } from '../dist/mesh/index.js';
import { tessellateBrep } from '../dist/brep/index.js';
import { signedArea } from '../../barocss-cad-model/dist/engine/geom2.js';

function approx(actual, expected, tol = 1e-6, label = '') {
  assert.ok(
    Math.abs(actual - expected) <= tol,
    `${label ? `${label}: ` : ''}expected ${expected} ± ${tol}, got ${actual} (diff=${Math.abs(actual - expected)})`,
  );
}

function makeBoxBrep(dx = 20, dy = 15, dz = 10) {
  const snap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [dx, dy] },
      { id: 'ex', kind: 'extrude', sketch: 'sk', height: dz },
    ],
  });
  return outputOf(snap, 'ex').brep;
}

test('#29898: p0-anchored 2D area & centroid retain full precision at 1e6–1e7 mm off-origin', () => {
  // 1. profile-similarity.ts: 10 x 6 rectangle shifted by (1e6, 1e6) mm
  const ox = 1e6;
  const oy = 1e6;
  const sx = 1e7;
  const sy = -1e7;
  const index = buildProfileSimilarityIndex([
    {
      docId: 'd1',
      profileId: 'rect_far',
      name: 'Far Rect',
      sourceRevision: 'r1',
      units: 'mm',
      outer: [
        { kind: 'line', start: [ox, oy], end: [ox + 10, oy] },
        { kind: 'line', start: [ox + 10, oy], end: [ox + 10, oy + 6] },
        { kind: 'line', start: [ox + 10, oy + 6], end: [ox, oy + 6] },
        { kind: 'line', start: [ox, oy + 6], end: [ox, oy] },
      ],
    },
    {
      docId: 'd2',
      profileId: 'slot_far',
      name: 'Far Slot',
      sourceRevision: 'r1',
      units: 'mm',
      outer: [
        { kind: 'line', start: [sx, sy], end: [sx + 10, sy] },
        { kind: 'arc', start: [sx + 10, sy], end: [sx + 10, sy + 6], center: [sx + 10, sy + 3], direction: 'ccw' },
        { kind: 'line', start: [sx + 10, sy + 6], end: [sx, sy + 6] },
        { kind: 'arc', start: [sx, sy + 6], end: [sx, sy], center: [sx, sy + 3], direction: 'ccw' },
      ],
    },
  ]);
  assert.equal(index.entries.length, 2, `excluded: ${JSON.stringify(index.excluded)}`);
  const rectEntry = index.entries.find((e) => e.profileId === 'rect_far');
  const slotEntry = index.entries.find((e) => e.profileId === 'slot_far');
  assert.ok(rectEntry && slotEntry);
  approx(rectEntry.areaMM2, 60.0, 1e-9, 'far-origin rect area');
  approx(rectEntry._outer.centroid[0], ox + 5.0, 1e-8, 'far-origin rect centroid X');
  approx(rectEntry._outer.centroid[1], oy + 3.0, 1e-8, 'far-origin rect centroid Y');

  const expectedSlotArea = 60 + Math.PI * 9;
  approx(slotEntry.areaMM2, expectedSlotArea, 1e-7, 'far-origin slot area');
  approx(slotEntry._outer.centroid[0], sx + 5.0, 1e-7, 'far-origin slot centroid X');
  approx(slotEntry._outer.centroid[1], sy + 3.0, 1e-7, 'far-origin slot centroid Y');

  // 3. cad-model geom2.ts: signedArea at 1e7 mm off-origin
  const farRing = [
    [1e7, 1e7],
    [1e7 + 10, 1e7],
    [1e7 + 10, 1e7 + 6],
    [1e7, 1e7 + 6],
  ];
  approx(signedArea(farRing), 60.0, 1e-9, 'geom2 signedArea at 1e7 mm');
  approx(signedArea([...farRing].reverse()), -60.0, 1e-9, 'geom2 reversed signedArea at 1e7 mm');
});

test('#30836: STEP, IGES, DXF, STL, and 3MF enforce configurable unpack & entity-count safety limits with KernelDiagnostic', () => {
  const box = makeBoxBrep();

  // 1. STEP maxBytes & maxEntities
  const stepText = exportStep(box, { schema: 'AP242' });
  assert.throws(
    () => importStep(stepText, { maxBytes: 128 }),
    (err) => {
      const diag = kernelDiagnosticOf(err);
      assert.ok(err instanceof BarocssError && err.code === 'BUDGET');
      assert.equal(diag?.diagnosticCode, 'STEP_BUDGET_EXCEEDED');
      assert.equal(diag?.measured, stepText.length);
      assert.equal(diag?.limit, 128);
      assert.ok(typeof diag?.context?.howToRaise === 'string' && diag.context.howToRaise.includes('maxBytes'));
      return true;
    },
  );
  assert.throws(
    () => importStep(stepText, { maxEntities: 5 }),
    (err) => {
      const diag = kernelDiagnosticOf(err);
      assert.ok(err instanceof BarocssError && err.code === 'BUDGET');
      assert.equal(diag?.diagnosticCode, 'STEP_BUDGET_EXCEEDED');
      assert.ok(diag && diag.measured > 5 && diag.limit === 5);
      assert.ok(typeof diag?.context?.howToRaise === 'string' && diag.context.howToRaise.includes('maxEntities'));
      return true;
    },
  );
  // Raising the limits succeeds cleanly
  assert.ok(importStep(stepText, { maxBytes: stepText.length + 1024, maxEntities: 10000 }).faces.length === 6);

  // 2. IGES maxBytes & maxEntities
  const igesText = [
    'Wave A IGES Budget Test                                                 S      1',
    '1H,,1H;,4Htest,8Htest.igs,7HBaroCSS,7HBaroCSS,32,38,6,308,15,4Htest,1., G      1',
    '2,2HMM,1,0.01,15H20261212.000000,1E-5,100.,7HBaroCSS,7HBaroCSS,11,0,    G      2',
    '15H20261212.000000,;                                                    G      3',
    '     110       1       0       0       0       0       0       000000000D      1',
    '     110       0       0       1       0                        L1     0D      2',
    '     110       2       0       0       0       0       0       000000000D      3',
    '     110       0       0       1       0                        L2     0D      4',
    '110,0.0,0.0,0.0,10.0,0.0,0.0;                                          1P      1',
    '110,10.0,0.0,0.0,10.0,10.0,0.0;                                        3P      2',
    'S      1G      3D      4P      2                                        T      1',
  ].join('\n') + '\n';
  assert.throws(
    () => importGeneralIGES(igesText, { maxBytes: 100 }),
    (err) => {
      const diag = kernelDiagnosticOf(err);
      assert.ok(err instanceof BarocssError && err.code === 'BUDGET');
      assert.equal(diag?.diagnosticCode, 'IGES_BUDGET_EXCEEDED');
      assert.equal(diag?.limit, 100);
      assert.ok(typeof diag?.context?.howToRaise === 'string');
      return true;
    },
  );
  assert.throws(
    () => importGeneralIGES(igesText, { maxEntities: 1 }),
    (err) => {
      const diag = kernelDiagnosticOf(err);
      assert.equal(diag?.diagnosticCode, 'IGES_BUDGET_EXCEEDED');
      assert.equal(diag?.measured, 2);
      assert.equal(diag?.limit, 1);
      assert.ok(typeof diag?.context?.howToRaise === 'string');
      return true;
    },
  );

  // 3. DXF maxBytes & maxEntities
  const dxfText = writeDxf({
    units: 'mm',
    entities: [
      { type: 'line', a: [0, 0], b: [10, 0] },
      { type: 'line', a: [10, 0], b: [10, 10] },
    ],
  }).text;
  assert.throws(
    () => parseDxf(dxfText, { maxBytes: 64 }),
    (err) => {
      const diag = kernelDiagnosticOf(err);
      assert.ok(err instanceof BarocssError && err.code === 'BUDGET');
      assert.equal(diag?.diagnosticCode, 'DXF_BUDGET_EXCEEDED');
      assert.equal(diag?.limit, 64);
      assert.ok(typeof diag?.context?.howToRaise === 'string');
      return true;
    },
  );
  assert.throws(
    () => parseDxf(dxfText, { maxEntities: 1 }),
    (err) => {
      const diag = kernelDiagnosticOf(err);
      assert.equal(diag?.diagnosticCode, 'DXF_BUDGET_EXCEEDED');
      assert.equal(diag?.limit, 1);
      assert.ok(typeof diag?.context?.howToRaise === 'string');
      return true;
    },
  );

  // 4. STL (Binary & ASCII) maxBytes & maxTriangles
  const mesh = tessellateBrep(box);
  const binStl = encodeBinaryStl(mesh.positions, mesh.indices, 'budget_box');
  const asciiStl = encodeAsciiStl(mesh.positions, mesh.indices, 'budget_box');
  assert.throws(
    () => readStl(binStl, { maxBytes: 100 }),
    (err) => {
      const diag = kernelDiagnosticOf(err);
      assert.ok(err instanceof BarocssError && err.code === 'BUDGET');
      assert.equal(diag?.diagnosticCode, 'STL_BUDGET_EXCEEDED');
      assert.equal(diag?.measured, binStl.byteLength);
      assert.equal(diag?.limit, 100);
      assert.ok(typeof diag?.context?.howToRaise === 'string');
      return true;
    },
  );
  assert.throws(
    () => readStl(binStl, { maxTriangles: 4 }),
    (err) => {
      const diag = kernelDiagnosticOf(err);
      assert.equal(diag?.diagnosticCode, 'STL_BUDGET_EXCEEDED');
      assert.ok(diag && diag.measured >= 12 && diag.limit === 4);
      return true;
    },
  );
  assert.throws(
    () => readStl(asciiStl, { maxTriangles: 4 }),
    (err) => {
      const diag = kernelDiagnosticOf(err);
      assert.equal(diag?.diagnosticCode, 'STL_BUDGET_EXCEEDED');
      assert.equal(diag?.limit, 4);
      return true;
    },
  );
  assert.ok(readStl(binStl, { maxBytes: binStl.byteLength, maxTriangles: 100 }).length >= 12 * 9);

  // 5. 3MF maxTriangles & maxBytes
  assert.throws(
    () => build3mfModelXml([{ name: 'box', mesh }], { maxTriangles: 4 }),
    (err) => {
      const diag = kernelDiagnosticOf(err);
      assert.ok(err instanceof BarocssError && err.code === 'BUDGET');
      assert.equal(diag?.diagnosticCode, 'THREEMF_BUDGET_EXCEEDED');
      assert.ok(diag && diag.measured >= 12 && diag.limit === 4);
      assert.ok(typeof diag?.context?.howToRaise === 'string');
      return true;
    },
  );
  assert.throws(
    () => build3mfModelXml([{ name: 'box', mesh }], { maxBytes: 120 }),
    (err) => {
      const diag = kernelDiagnosticOf(err);
      assert.equal(diag?.diagnosticCode, 'THREEMF_BUDGET_EXCEEDED');
      assert.equal(diag?.limit, 120);
      return true;
    },
  );
});

test('#30698: Self-intersecting Sweep paths & crossing Loft guide rails are refused with actionable KernelDiagnostic', () => {
  // 1. Self-intersecting loop-back cubic Bezier sweep path crossing itself in XY at t ≈ 0.21 and t ≈ 0.79
  const selfCrossingPath = {
    kind: 'curve',
    id: 'fig8',
    degree: 3,
    knots: [0, 0, 0, 0, 1, 1, 1, 1],
    controlPoints: [
      [-20, 0, 0],
      [60, 40, 0],
      [-60, 40, 0],
      [20, 0, 0],
    ],
    weights: [1, 1, 1, 1],
  };

  // Both sweepSolid and trySmoothSweepSolid must refuse with SELF_INTERSECTING_RAIL
  assert.throws(
    () => sweepSolid({
      id: 'bad_sw',
      outer: [[-1, -1], [1, -1], [1, 1], [-1, 1]],
      xAxis: [1, 0, 0],
      yAxis: [0, 0, 1],
      path: selfCrossingPath,
    }),
    (err) => {
      const diag = kernelDiagnosticOf(err);
      assert.ok(err instanceof BrepError && err.code === 'GEOMETRY');
      assert.equal(diag?.diagnosticCode, 'SELF_INTERSECTING_RAIL');
      assert.ok(Array.isArray(diag?.location) && diag.location.length === 3);
      assert.ok(typeof diag?.recoveryHint === 'string' && diag.recoveryHint.length > 10);
      return true;
    },
  );

  assert.throws(
    () => trySmoothSweepSolid({
      id: 'bad_smooth',
      outer: [
        { kind: 'line', start: [-1, -1], end: [1, -1] },
        { kind: 'line', start: [1, -1], end: [1, 1] },
        { kind: 'line', start: [1, 1], end: [-1, 1] },
        { kind: 'line', start: [-1, 1], end: [-1, -1] },
      ],
      xAxis: [1, 0, 0],
      yAxis: [0, 0, 1],
      path: selfCrossingPath,
    }),
    (err) => {
      const diag = kernelDiagnosticOf(err);
      assert.ok(err instanceof BrepError && err.code === 'GEOMETRY');
      assert.equal(diag?.diagnosticCode, 'SELF_INTERSECTING_RAIL');
      return true;
    },
  );

  // 2. Self-intersecting single Loft guide rail
  const rectProfile = [
    { kind: 'line', start: [0, 0], end: [20, 0] },
    { kind: 'line', start: [20, 0], end: [20, 20] },
    { kind: 'line', start: [20, 20], end: [0, 20] },
    { kind: 'line', start: [0, 20], end: [0, 0] },
  ];
  assert.throws(
    () => loftSolid({
      id: 'bad_loft_self',
      name: 'bad_loft_self',
      sections: [
        { profile: rectProfile, z: 0 },
        { profile: rectProfile, z: 20 },
      ],
      guide: {
        kind: 'cubic-bezier',
        controlPoints: [
          [0, 0, 0],
          [0, 60, 40],
          [0, 60, -20],
          [0, 0, 20],
        ],
      },
    }),
    (err) => {
      const diag = kernelDiagnosticOf(err);
      assert.ok(err instanceof BrepError && err.code === 'GEOMETRY');
      assert.equal(diag?.diagnosticCode, 'SELF_INTERSECTING_RAIL');
      return true;
    },
  );

  // 3. Pairwise crossing Loft guide rails (X-crossing in XZ plane)
  assert.throws(
    () => loftSolid({
      id: 'bad_loft_cross',
      name: 'bad_loft_cross',
      sections: [
        { profile: rectProfile, z: 0 },
        { profile: rectProfile, z: 20 },
      ],
      guides: [
        { kind: 'quadratic-bezier', controlPoints: [[0, 0, 0], [10, 0, 10], [20, 0, 20]] },
        { kind: 'quadratic-bezier', controlPoints: [[20, 0, 0], [10, 0, 10], [0, 0, 20]] },
      ],
    }),
    (err) => {
      const diag = kernelDiagnosticOf(err);
      assert.ok(err instanceof BrepError && err.code === 'GEOMETRY');
      assert.equal(diag?.diagnosticCode, 'CROSSING_GUIDE_RAILS');
      assert.ok(Array.isArray(diag?.location));
      approx(diag.location[0], 10, 0.5, 'crossing X');
      approx(diag.location[2], 10, 0.5, 'crossing Z');
      return true;
    },
  );

  // 4. Control: clean non-crossing sweep still succeeds with strict B-Rep validity
  const cleanSweep = trySmoothSweepSolid({
    id: 'good_sw',
    outer: [
      { kind: 'line', start: [-2, -2], end: [2, -2] },
      { kind: 'line', start: [2, -2], end: [2, 2] },
      { kind: 'line', start: [2, 2], end: [-2, 2] },
      { kind: 'line', start: [-2, 2], end: [-2, -2] },
    ],
    xAxis: [1, 0, 0],
    yAxis: [0, 1, 0],
    path: {
      kind: 'curve',
      id: 'arc_path',
      degree: 2,
      knots: [0, 0, 0, 1, 1, 1],
      controlPoints: [[0, 0, 0], [0, 0, 25], [25, 0, 50]],
      weights: [1, 1, 1],
    },
  });
  assert.ok(cleanSweep, 'clean sweep should succeed');
  assert.equal(checkBrep(cleanSweep, { strict: true }).valid, true);
});
