import test from 'node:test';
import assert from 'node:assert/strict';

import {
  analyticCone,
  analyticCylinder,
  analyticPlane,
  analyticSphere,
  analyticTorus,
  booleanAnalytic,
  brepFromPrismatic,
  buildInterpolatingSurface,
  makeExactSphereCapSurface,
  makeExactTorusPatchSurface,
  offsetSurface,
  prismaticFromProfile,
  surfacePatch,
  transformBrep,
} from '../dist/index.js';
import {
  bindSymmetricMate,
  classifyUvLoopOrientation,
  computeUnwrappedArcSpan,
  resolveCollapseTolerance,
  resolveDynamicBarrierMargin,
} from '../dist/core/kernel-ssot-utils.js';
import {
  pointOnAnalyticSurfaceDist,
  sameAnalyticCarrier,
} from '../dist/brep/analytic-descriptor.js';
import {
  classifyClosedSolidShells,
  countFullyDeletedShells,
} from '../dist/brep/solid-shell-classify.js';
import { classifySurfaceAndCurvature } from '../dist/blend/offset-surface.js';

const DEG = Math.PI / 180;

function makeBox(x0, y0, z0, x1, y1, z1, tag = 'box') {
  const b = brepFromPrismatic(
    prismaticFromProfile({
      outer: [
        { kind: 'line', start: [x0, y0] },
        { kind: 'line', start: [x1, y0] },
        { kind: 'line', start: [x1, y1] },
        { kind: 'line', start: [x0, y1] },
      ],
      height: z1 - z0,
      id: tag,
    }),
  );
  return z0 === 0 ? b : transformBrep(b, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [0, 0, z0] });
}

test('1. #3775 classifyClosedSolidShells & countFullyDeletedShells classify multi-shell solids independent of shell array order', () => {
  const outer = makeBox(0, 0, 0, 40, 30, 20, 'outer_box');
  const cavity = makeBox(3, 3, 3, 37, 27, 17, 'inner_cavity');
  const hollow = booleanAnalytic(outer, cavity, 'difference', { id: 'hollow_box' });
  assert.equal(hollow.shells.length, 2);

  const normalCls = classifyClosedSolidShells(hollow);
  assert.equal(normalCls.valid, true);
  assert.equal(normalCls.allClosed, true);
  assert.equal(normalCls.outerCount, 1);
  assert.ok(normalCls.outerShell !== null);
  assert.equal(normalCls.voidShells.length, 1);
  // 40*30*20 - 34*24*14 = 24000 - 11424 = 12576 mm^3
  assert.ok(Math.abs(normalCls.netVolume - 12576) < 1e-3, `netVolume=${normalCls.netVolume}`);

  // Reverse shells array ([void, outer]) — classifier must return identical outerShell, voidShells, and netVolume!
  const reversedHollow = {
    ...hollow,
    bodies: [{ ...hollow.bodies[0], shells: [...hollow.bodies[0].shells].reverse() }],
    shells: [...hollow.shells].reverse(),
  };
  const revCls = classifyClosedSolidShells(reversedHollow);
  assert.equal(revCls.valid, true);
  assert.equal(revCls.outerShell?.id, normalCls.outerShell.id);
  assert.deepEqual(revCls.voidShells.map(s => s.id), normalCls.voidShells.map(s => s.id));
  assert.ok(Math.abs(revCls.netVolume - normalCls.netVolume) < 1e-6);

  // countFullyDeletedShells on reversed [void, outer]:
  // Deleting all void faces -> allowed (expectedShellCount = 1, deletesOuterShell = false)
  const voidFaceSet = new Set(revCls.voidShells[0].faces);
  const delVoid = countFullyDeletedShells(reversedHollow, voidFaceSet, { allowOuterDeletion: false });
  assert.equal(delVoid.deletesOuterShell, false);
  assert.deepEqual(delVoid.fullyDeletedVoidShellIds, [revCls.voidShells[0].id]);
  assert.equal(delVoid.expectedShellCount, 1);
  assert.equal(delVoid.facesInDeletedShells, voidFaceSet.size);

  // Deleting all outer faces (even at shells[1]!) -> flagged as outer deletion and refused when allowOuterDeletion=false
  const outerFaceSet = new Set(revCls.outerShell.faces);
  const delOuter = countFullyDeletedShells(reversedHollow, outerFaceSet, { allowOuterDeletion: false });
  assert.equal(delOuter.deletesOuterShell, true);
  assert.equal(delOuter.fullyDeletedVoidShellIds.length, 0);
  assert.equal(delOuter.expectedShellCount, 2);

  // Disconnected multi-lump B-Rep (2 outer shells): deleting the second (non-largest) outer shell must still set deletesOuterShell=true!
  const lumpA = makeBox(0, 0, 0, 20, 20, 20, 'lump_a');
  const lumpB = makeBox(50, 0, 0, 60, 10, 10, 'lump_b');
  const multiLump = booleanAnalytic(lumpA, lumpB, 'union', { id: 'multi_lump' });
  const multiCls = classifyClosedSolidShells(multiLump);
  assert.equal(multiCls.outerCount, 2);
  const smallestOuter = multiCls.shells
    .filter(e => e.role === 'outer')
    .sort((a, b) => a.signedVolume - b.signedVolume)[0].shell;
  const delSecondOuter = countFullyDeletedShells(multiLump, new Set(smallestOuter.faces), { allowOuterDeletion: false });
  assert.equal(delSecondOuter.deletesOuterShell, true);
  assert.equal(delSecondOuter.fullyDeletedVoidShellIds.length, 0);
  assert.equal(delSecondOuter.expectedShellCount, 2);

  // Open sheet body is classified as invalid / open
  const sheet = surfacePatch({
    id: 'open_sheet',
    curves: [
      { kind: 'curve', id: 'e0', degree: 1, knots: [0, 0, 1, 1], controlPoints: [[0, 0, 0], [10, 0, 0]], weights: [1, 1] },
      { kind: 'curve', id: 'e1', degree: 1, knots: [0, 0, 1, 1], controlPoints: [[10, 0, 0], [10, 10, 0]], weights: [1, 1] },
      { kind: 'curve', id: 'e2', degree: 1, knots: [0, 0, 1, 1], controlPoints: [[10, 10, 0], [0, 10, 0]], weights: [1, 1] },
      { kind: 'curve', id: 'e3', degree: 1, knots: [0, 0, 1, 1], controlPoints: [[0, 10, 0], [0, 0, 0]], weights: [1, 1] },
    ],
  }).brep;
  const sheetCls = classifyClosedSolidShells(sheet);
  assert.equal(sheetCls.valid, false);
  assert.equal(sheetCls.allClosed, false);
  assert.equal(sheetCls.openShells.length, 1);
});

test('2. #3775 computeUnwrappedArcSpan handles ±π, 0/2π, major arcs, tiny negative wraps, and degenerate inputs', () => {
  assert.ok(Math.abs(computeUnwrappedArcSpan([-170, -175, 180, -180, 175, 170].map(d => d * DEG)) - 20 * DEG) < 1e-12);
  assert.ok(Math.abs(computeUnwrappedArcSpan([-10, -5, 0, 5, 10].map(d => d * DEG)) - 20 * DEG) < 1e-12);
  assert.ok(Math.abs(computeUnwrappedArcSpan([60, 120, 180, -120, -60].map(d => d * DEG)) - 240 * DEG) < 1e-12);
  assert.equal(computeUnwrappedArcSpan([Math.PI, -Math.PI]), 0);
  assert.equal(computeUnwrappedArcSpan([-1e-17, 0]), 0);
  assert.equal(computeUnwrappedArcSpan([]), 0);
  assert.equal(computeUnwrappedArcSpan([0.5]), 0);
  assert.ok(Math.abs(computeUnwrappedArcSpan([Number.NaN, -170 * DEG, Number.POSITIVE_INFINITY, 170 * DEG]) - 20 * DEG) < 1e-12);
});

test('3. #3775 pointOnAnalyticSurfaceDist & sameAnalyticCarrier cover all 5 analytic surfaces symmetrically', () => {
  // 3a. Plane
  const p1 = analyticPlane([0, 0, 5], [0, 0, 1]);
  const p2 = analyticPlane([25, -10, 5], [0, 0, -1]);
  const pOff = analyticPlane([0, 0, 5.1], [0, 0, 1]);
  assert.equal(sameAnalyticCarrier(p1, p2, 1e-4), true);
  assert.equal(sameAnalyticCarrier(p1, p2, 1e-4, { checkOrientation: true }), false);
  assert.equal(sameAnalyticCarrier(p1, pOff, 1e-4), false);
  assert.ok(Math.abs(pointOnAnalyticSurfaceDist(p1, [12, -3, 8]) - 3) < 1e-12);

  // 3b. Cylinder
  const c1 = analyticCylinder([0, 0, 0], [0, 0, 1], 10, 1);
  const c2 = analyticCylinder([0, 0, 50], [0, 0, -1], 10, 1);
  const cShift = analyticCylinder([0.1, 0, 0], [0, 0, 1], 10, 1);
  assert.equal(sameAnalyticCarrier(c1, c2, 1e-4), true);
  assert.equal(sameAnalyticCarrier(c1, cShift, 1e-4), false);
  assert.ok(Math.abs(pointOnAnalyticSurfaceDist(c1, [13, 0, 20]) - 3) < 1e-12);

  // 3c. Cone (shifted origin along axis with exact radius = r0 + h*tan(alpha), coaxial wrong radius, opposite nappe)
  const alpha = Math.atan(0.5); // tan(alpha) = 0.5
  const k1 = analyticCone([0, 0, 0], [0, 0, 1], 4, alpha, 1);
  const k2 = analyticCone([0, 0, 10], [0, 0, 1], 9, alpha, 1); // r(10) = 4 + 10*0.5 = 9 (EXACT same cone!)
  const kWrongRad = analyticCone([0, 0, 10], [0, 0, 1], 10, alpha, 1); // shifted coaxial cone
  const kWrongAxis = analyticCone([1, 0, 0], [0, 0, 1], 4, alpha, 1);
  assert.equal(sameAnalyticCarrier(k1, k2, 1e-4), true);
  assert.equal(sameAnalyticCarrier(k1, kWrongRad, 1e-4), false);
  assert.equal(sameAnalyticCarrier(k1, kWrongAxis, 1e-4), false);
  // Point on valid cone nappe: z=6 -> r=7
  assert.ok(pointOnAnalyticSurfaceDist(k1, [7, 0, 6]) < 1e-12);
  // Point on invalid opposite nappe: apex at z=-8, opposite nappe point at z=-18, r=5 -> distance > 10 mm!
  assert.ok(pointOnAnalyticSurfaceDist(k1, [5, 0, -18]) > 10);
  // C¹ continuity across zFromApex = 0 (positive-nappe generator projection s = z*cosA + r*sinA):
  // 45° and 80° pointed cones at origin must have zero jump across z = ±1e-9 and exact distance at s = 0!
  const k45 = analyticCone([0, 0, 0], [0, 0, 1], 0, 45 * DEG, 1);
  const d45Pos = pointOnAnalyticSurfaceDist(k45, [10, 0, 1e-9]);
  const d45Neg = pointOnAnalyticSurfaceDist(k45, [10, 0, -1e-9]);
  assert.ok(Math.abs(d45Pos - 10 * Math.cos(45 * DEG)) < 1e-6, `d45Pos=${d45Pos}`);
  assert.ok(Math.abs(d45Neg - d45Pos) < 1e-6, `jump at z=0 for 45° cone: ${Math.abs(d45Neg - d45Pos)}`);
  // At s = 0 boundary (r = 10, z = -10*tan(45°) = -10): both branches give sqrt(200) = 10/cos(45°)
  const d45BoundaryPos = pointOnAnalyticSurfaceDist(k45, [10, 0, -10 + 1e-9]);
  const d45BoundaryNeg = pointOnAnalyticSurfaceDist(k45, [10, 0, -10 - 1e-9]);
  assert.ok(Math.abs(d45BoundaryPos - Math.hypot(10, 10)) < 1e-6);
  assert.ok(Math.abs(d45BoundaryNeg - d45BoundaryPos) < 1e-6);
  const k80 = analyticCone([0, 0, 0], [0, 0, 1], 0, 80 * DEG, 1);
  const d80Pos = pointOnAnalyticSurfaceDist(k80, [10, 0, 1e-9]);
  const d80Neg = pointOnAnalyticSurfaceDist(k80, [10, 0, -1e-9]);
  assert.ok(Math.abs(d80Pos - 10 * Math.cos(80 * DEG)) < 1e-6, `d80Pos=${d80Pos}`);
  assert.ok(Math.abs(d80Neg - d80Pos) < 1e-6, `jump at z=0 for 80° cone: ${Math.abs(d80Neg - d80Pos)}`);
  // Opposite nappe for 80° cone (z = -1, r = tan(80°)): strictly positive 2*|z|*sin(80°)
  const d80Opp = pointOnAnalyticSurfaceDist(k80, [Math.tan(80 * DEG), 0, -1]);
  assert.ok(Math.abs(d80Opp - 2 * Math.sin(80 * DEG)) < 1e-9, `d80Opp=${d80Opp}`);

  // 3d. Sphere
  const s1 = analyticSphere([5, -3, 2], 12, 1);
  const s2 = analyticSphere([5, -3, 2], 12, -1);
  assert.equal(sameAnalyticCarrier(s1, s2, 1e-4), true);
  assert.equal(sameAnalyticCarrier(s1, s2, 1e-4, { checkOrientation: true }), false);
  assert.ok(Math.abs(pointOnAnalyticSurfaceDist(s1, [20, -3, 2]) - 3) < 1e-12);

  // 3e. Torus
  const t1 = analyticTorus([0, 0, 0], [0, 0, 1], 30, 8, 1);
  const t2 = analyticTorus([0, 0, 0], [0, 0, -1], 30, 8, 1);
  const tDiff = analyticTorus([0, 0, 0], [0, 0, 1], 30, 9, 1);
  assert.equal(sameAnalyticCarrier(t1, t2, 1e-4), true);
  assert.equal(sameAnalyticCarrier(t1, tDiff, 1e-4), false);
  assert.ok(pointOnAnalyticSurfaceDist(t1, [38, 0, 0]) < 1e-12); // outer equator
  assert.ok(pointOnAnalyticSurfaceDist(t1, [22, 0, 0]) < 1e-12); // inner equator
  assert.ok(pointOnAnalyticSurfaceDist(t1, [30, 0, 8]) < 1e-12); // top crown
  assert.ok(Math.abs(pointOnAnalyticSurfaceDist(t1, [0, 0, 0]) - 22) < 1e-12); // center on axis

  // Cross-kind mismatch always false
  assert.equal(sameAnalyticCarrier(p1, c1, 1e-4), false);
});

test('4. #3775 bindSymmetricMate pairs manifold edges symmetrically and refuses non-manifold >2-face overwrites', () => {
  const mate = new Int32Array(5).fill(-1);
  assert.equal(bindSymmetricMate(mate, 0, 2), true);
  assert.equal(mate[0], 2);
  assert.equal(mate[2], 0);

  // Attempting to overwrite slot 0 or slot 2 must fail & invoke onNonManifold without mutating mate!
  const calls = [];
  const cb = (slot, existing, attempted) => { calls.push({ slot, existing, attempted }); };
  assert.equal(bindSymmetricMate(mate, 0, 3, cb), false);
  assert.equal(bindSymmetricMate(mate, 4, 2, cb), false);
  assert.equal(bindSymmetricMate(mate, 1, 1, cb), false);
  assert.equal(bindSymmetricMate(mate, -1, 1, cb), false);
  assert.equal(mate[0], 2);
  assert.equal(mate[2], 0);
  assert.equal(mate[3], -1);
  assert.equal(mate[4], -1);
  assert.deepEqual(calls[0], { slot: 0, existing: 2, attempted: 3 });
  assert.deepEqual(calls[1], { slot: 2, existing: 0, attempted: 4 });
});

test('5. #3775 classifyUvLoopOrientation distinguishes valid, inverted, and degenerate loops across outer/inner & forward/reversed', () => {
  const ccwSquare = [[1e6, 1e6], [1e6 + 10, 1e6], [1e6 + 10, 1e6 + 10], [1e6, 1e6 + 10]];
  const cwSquare = [...ccwSquare].reverse();
  const collinear = [[0, 0], [5, 5], [10, 10]];

  assert.equal(classifyUvLoopOrientation(ccwSquare, 'outer', 'forward').orientation, 'valid');
  assert.equal(classifyUvLoopOrientation(cwSquare, 'outer', 'forward').orientation, 'inverted');
  assert.equal(classifyUvLoopOrientation(cwSquare, 'inner', 'forward').orientation, 'valid');
  assert.equal(classifyUvLoopOrientation(ccwSquare, 'inner', 'forward').orientation, 'inverted');
  assert.equal(classifyUvLoopOrientation(cwSquare, 'outer', 'reversed').orientation, 'valid');
  assert.equal(classifyUvLoopOrientation(ccwSquare, 'outer', 'reversed').orientation, 'inverted');
  assert.equal(classifyUvLoopOrientation(ccwSquare, 'inner', 'reversed').orientation, 'valid');
  assert.equal(classifyUvLoopOrientation(cwSquare, 'inner', 'reversed').orientation, 'inverted');

  assert.equal(classifyUvLoopOrientation(collinear, 'outer', 'forward').orientation, 'degenerate');
  assert.equal(classifyUvLoopOrientation([[0, 0], [1, 0]], 'outer', 'forward').orientation, 'degenerate');
  assert.equal(classifyUvLoopOrientation([[0, 0], [Number.NaN, 0], [0, 1]], 'outer', 'forward').orientation, 'degenerate');
});

test('6. #3775 resolveCollapseTolerance & resolveDynamicBarrierMargin propagate caller tolerance and dynamic shrink scale', () => {
  assert.equal(resolveCollapseTolerance(1e-6, 100), 1e-6);
  assert.equal(resolveCollapseTolerance(1e-6, 10_000), 1e-5);
  assert.equal(resolveCollapseTolerance(1e-4, 500), 1e-4);

  const mAreaFull = resolveDynamicBarrierMargin(1000, 1.0, 2);
  const mAreaShrink = resolveDynamicBarrierMargin(1000, 0.1, 2);
  assert.ok(Math.abs(mAreaFull - 15) < 1e-12);
  assert.ok(Math.abs(mAreaShrink - 0.15) < 1e-12, `expected 100x quadratic shrink, got ${mAreaShrink}`);

  const mLinearShrink = resolveDynamicBarrierMargin(100, 0.1, 1);
  assert.ok(Math.abs(mLinearShrink - 0.15) < 1e-12, `expected 10x linear shrink, got ${mLinearShrink}`);
});

test('7. #3775 classifySurfaceAndCurvature unifies zero-offset and directional offset classification', () => {
  const sph = makeExactSphereCapSurface('ssot_sph', 25, 20, 70, 90);
  const c0 = classifySurfaceAndCurvature(sph, 0);
  assert.equal(c0.surfaceKind, 'sphere');
  assert.ok(Math.abs(c0.minCurvatureRadiusMM - 25) < 1e-6);
  assert.equal(offsetSurface(sph, 0).surfaceKind, 'sphere');

  const torFat = makeExactTorusPatchSurface('ssot_tor_fat', 16, 10, 90, -45, 45);
  const t0 = classifySurfaceAndCurvature(torFat, 0);
  assert.equal(t0.surfaceKind, 'torus');
  assert.ok(Math.abs(t0.minCurvatureRadiusMM - 6) < 1e-5);

  const vals = [-4, -1.5, 1.5, 4];
  const saddle = buildInterpolatingSurface(
    vals,
    vals,
    vals.map(x => vals.map(y => [x, y, 0.05 * (x * x - y * y)])),
    {
      surfaceId: 'ssot_saddle',
      degreeU: 3,
      degreeV: 3,
      maximumBasisEvaluations: 4096,
      maximumEliminationSteps: 2048,
      maximumSurfaceEvaluations: 128,
    },
  ).surface;
  const n0 = classifySurfaceAndCurvature(saddle, 0);
  assert.equal(n0.surfaceKind, 'nurbs');
  assert.ok(Math.abs(n0.minCurvatureRadiusMM - 10) < 0.25);
});
