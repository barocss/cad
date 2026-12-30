import test from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';

import {
  booleanAnalytic,
  evaluateCadPart,
  buildBrep,
  lineCurve,
  evaluateSurface,
  checkBrep,
  brepMassProperties,
  pruneLocalOffsetSelfIntersections,
  shellSolidResilient,
  generalShell,
  regionShell,
  regionShellWithReport,
  loftSolid,
  transformBrep,
  kernelDiagnosticOf,
  BrepError,
} from '../dist/index.js';
import { createBoxBrep } from '../dist/api/index.js';
import {
  detectLoopInversion,
  auditBrepTrimLoopInversions,
} from '../dist/blend/shell-resilient.js';
import {
  makeLShapePolygon2D,
  makeUShapePolygon2D,
  makeSlenderRect2D,
  makeCwPolygon2D,
  makeThroughHolePlate,
  makeNonFiniteValues,
} from './helpers/adversarial-fixtures.mjs';

const doc = features => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features });
const evalLast = features => evaluateCadPart(doc(features)).outputs.at(-1).brep;

function makeBox(w = 40, d = 30, h = 20) {
  return evalLast([
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [w, d] },
    { id: 'e', kind: 'extrude', sketch: 's', height: h },
  ]);
}

function makeFilletedBox(w = 40, d = 30, h = 20, r = 3, edges = ['e.side0|e.side1']) {
  return evalLast([
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [w, d] },
    { id: 'e', kind: 'extrude', sketch: 's', height: h },
    { id: 'f', kind: 'fillet', target: 'e', edges, radius: r },
  ]);
}

/**
 * Invert a single target face's outer trim loop winding relative to its surface sense
 * by flipping `face.sense` without reversing its loop coedges (produces exact `twiceArea * expectedSign < -1e-12`).
 */
function invertFaceTrimLoopOrientation(body, facePredicate) {
  const target = body.faces.find(facePredicate);
  assert.ok(target, 'expected target face to invert');
  const invertedBrep = {
    ...body,
    faces: body.faces.map(f =>
      f.id === target.id
        ? { ...f, sense: f.sense === 'forward' ? 'reversed' : 'forward' }
        : f,
    ),
  };
  return { brep: invertedBrep, face: target };
}

test('1. #3769: detectLoopInversion detects inverted winding (twiceArea < -1e-12), zero-area degeneracy, and honors outer/inner + faceSense contract', () => {
  const ccwSquare = [[0, 0], [1, 0], [1, 1], [0, 1]]; // twiceArea = +2
  const cwSquare = [[0, 0], [0, 1], [1, 1], [1, 0]]; // twiceArea = -2
  const collinear = [[0, 0], [0.5, 0], [1, 0]]; // twiceArea = 0
  const tinyPos = [[0, 0], [1e-7, 0], [1e-7, 1e-7]]; // twiceArea = +1e-14 < 1e-12
  const tinyNeg = [[0, 0], [0, 1e-7], [1e-7, 1e-7]]; // twiceArea = -1e-14

  // Default (outer loop on forward face): CCW valid, CW inverted (< -1e-12) MUST return true!
  assert.equal(detectLoopInversion(ccwSquare), false);
  assert.equal(detectLoopInversion(cwSquare), true, 'inverted CW outer loop (twiceArea = -2) must be detected');
  assert.equal(detectLoopInversion(collinear), true, 'zero-area degenerate loop must be detected');
  assert.equal(detectLoopInversion(tinyPos), true, 'sub-tolerance positive sliver must be detected');
  assert.equal(detectLoopInversion(tinyNeg), true, 'sub-tolerance negative sliver must be detected');

  // Inner hole loop on forward face: CW is valid, CCW is inverted
  assert.equal(detectLoopInversion(cwSquare, 'inner', 'forward'), false);
  assert.equal(detectLoopInversion(ccwSquare, 'inner', 'forward'), true);
  assert.equal(detectLoopInversion(collinear, 'inner', 'forward'), true);

  // Reversed face sense: outer is CW, inner is CCW
  assert.equal(detectLoopInversion(cwSquare, 'outer', 'reversed'), false);
  assert.equal(detectLoopInversion(ccwSquare, 'outer', 'reversed'), true);
  assert.equal(detectLoopInversion(ccwSquare, 'inner', 'reversed'), false);
  assert.equal(detectLoopInversion(cwSquare, 'inner', 'reversed'), true);

  // Degenerate vertex counts & non-finite coordinates
  assert.equal(detectLoopInversion([]), true);
  assert.equal(detectLoopInversion([[0, 0]]), true);
  assert.equal(detectLoopInversion([[0, 0], [1, 0]]), true);
  assert.equal(detectLoopInversion([[0, 0], [Number.NaN, 0], [1, 1]]), true);
  assert.equal(detectLoopInversion([[0, 0], [Number.POSITIVE_INFINITY, 0], [1, 1]]), true);

  // Far-from-origin UV domain shift (catastrophic-cancellation immunity)
  const farCcw = [[1e6, 1e6], [1e6 + 1e-3, 1e6], [1e6 + 1e-3, 1e6 + 1e-3], [1e6, 1e6 + 1e-3]];
  const farCw = [...farCcw].reverse();
  assert.equal(detectLoopInversion(farCcw, 'outer', 'forward'), false);
  assert.equal(detectLoopInversion(farCw, 'outer', 'forward'), true);

  // Non-convex L, non-star U, and 10:1 slender fixtures in CCW vs CW
  const nonConvexFixtures = [
    makeLShapePolygon2D(),
    makeUShapePolygon2D(),
    makeSlenderRect2D(100, 10),
  ];
  for (const ccwPoly of nonConvexFixtures) {
    const cwPoly = makeCwPolygon2D(ccwPoly);
    assert.equal(detectLoopInversion(ccwPoly, 'outer', 'forward'), false);
    assert.equal(detectLoopInversion(cwPoly, 'outer', 'forward'), true);
    assert.equal(detectLoopInversion(cwPoly, 'inner', 'forward'), false);
    assert.equal(detectLoopInversion(ccwPoly, 'inner', 'forward'), true);
  }
});

test('2. #3769: pruneLocalOffsetSelfIntersections genuinely prunes & heals inverted blend face on brep (not diagnostics-only)', () => {
  const filleted = makeFilletedBox(40, 30, 20, 3, ['e.side0|e.side1']);
  assert.equal(filleted.faces.length, 7);
  assert.equal(auditBrepTrimLoopInversions(filleted).length, 0);

  // Invert the cylindrical fillet face's trim loop orientation
  const { brep: corrupted, face: badFillet } = invertFaceTrimLoopOrientation(
    filleted,
    f => (f.name ?? '').includes('f.face'),
  );
  const inversions = auditBrepTrimLoopInversions(corrupted);
  assert.equal(inversions.length, 1);
  assert.equal(inversions[0].faceId, badFillet.id);

  // Standalone call must actually prune the inverted fillet face and return a strictly valid healed B-Rep
  const report = pruneLocalOffsetSelfIntersections(corrupted, 1.5, ['e.top']);
  assert.ok(report.repairedBrep, 'expected repairedBrep with inverted face genuinely pruned');
  assert.equal(report.repairedBrep.faces.length, 6, 'inverted fillet face must be removed from repaired brep');
  assert.ok(report.invertedLoopsPruned >= 1);
  assert.ok(report.prunedFaceNames?.includes(badFillet.name ?? badFillet.id));
  assert.equal(report.closedInnerShellVerified, true);
  assert.equal(checkBrep(report.repairedBrep, { strict: true }).valid, true);
  assert.equal(auditBrepTrimLoopInversions(report.repairedBrep).length, 0);

  const healedVol = brepMassProperties(report.repairedBrep, 1).volume;
  assert.ok(Math.abs(healedVol - 40 * 30 * 20) < 1e-4, `expected 24000 mm^3 healed box, got ${healedVol}`);

  // Explicit `targetBrep` call (as wired from shellSolidResilient) must likewise prune targetBrep cleanly
  const targetReport = pruneLocalOffsetSelfIntersections(filleted, 1.5, ['e.top'], {
    targetBrep: corrupted,
    id: 'prune_target_test',
  });
  assert.ok(targetReport.repairedBrep);
  assert.equal(targetReport.repairedBrep.faces.length, 6);
  assert.equal(checkBrep(targetReport.repairedBrep, { strict: true }).valid, true);
  assert.equal(auditBrepTrimLoopInversions(targetReport.repairedBrep).length, 0);
});

test('3. #3769: shellSolidResilient heals recoverable inverted blend face and preserves exact analytic shelled volume', () => {
  const filleted = makeFilletedBox(40, 30, 20, 3, ['e.side0|e.side1']);
  const { brep: corrupted, face: badFillet } = invertFaceTrimLoopOrientation(
    filleted,
    f => (f.name ?? '').includes('f.face'),
  );
  assert.equal(auditBrepTrimLoopInversions(corrupted).length, 1);

  const res = shellSolidResilient(corrupted, { thicknessMM: 2, openFaces: ['e.top'] });
  assert.equal(res.strictValid, true);
  assert.equal(checkBrep(res.brep, { strict: true }).valid, true);
  assert.equal(auditBrepTrimLoopInversions(res.brep).length, 0, 'resulting brep must contain zero inverted loops');
  assert.equal(res.innerShellClosed, true);
  assert.equal(res.selfIntersectionReport.closedInnerShellVerified, true);
  assert.ok(res.selfIntersectionReport.invertedLoopsPruned >= 1, 'must record actual pruned loop count');
  assert.ok(res.selfIntersectionReport.prunedFaceNames?.includes(badFillet.name ?? badFillet.id));
  assert.ok(
    res.brep.faces.every(f => f.id !== badFillet.id),
    'corrupted fillet face must not survive unpruned in output brep',
  );
  // Exact closed-form volume of top-open 40x30x20 box shelled at t=2mm: 40*30*20 - 36*26*18 = 7152 mm^3
  const expectedVol = 40 * 30 * 20 - 36 * 26 * 18;
  assert.ok(
    Math.abs(res.shelledVolumeMM3 - expectedVol) < 1e-3,
    `expected exact shelled volume ${expectedVol}, got ${res.shelledVolumeMM3}`,
  );
});

test('4. #3769: unrecoverable inverted trim loop refuses explicitly with structured OFFSET_FOLDS diagnostic', () => {
  const box = makeBox(40, 30, 20);
  // Corrupt a primary wall face (`e.side0`) whose removal cannot heal a closed box
  const { brep: corruptedBox, face: badWall } = invertFaceTrimLoopOrientation(
    box,
    f => f.name === 'e.side0',
  );
  assert.equal(auditBrepTrimLoopInversions(corruptedBox).length, 1);

  const report = pruneLocalOffsetSelfIntersections(corruptedBox, 2, ['e.top']);
  assert.equal(report.repairedBrep, undefined, 'unhealable primary wall inversion must not return fake repairedBrep');
  assert.equal(report.invertedLoopsPruned, 0, 'must not claim pruned loops when pruning failed');
  assert.equal(report.closedInnerShellVerified, false, 'must not report verified closed shell when unpruned inversion remains');
  assert.ok(report.invertedFaceNames?.includes(badWall.name ?? badWall.id));

  // Closed hollow shell inherits corrupted outer face -> shellSolidResilient MUST refuse explicitly (never return corrupted brep)
  assert.throws(
    () => shellSolidResilient(corruptedBox, { thicknessMM: 2 }),
    err =>
      err instanceof BrepError
      && kernelDiagnosticOf(err)?.diagnosticCode === 'OFFSET_FOLDS',
  );

  // Even with runSsiTrimDiagnostics: false, shellSolidResilient must still audit and refuse inverted trim loops
  assert.throws(
    () => shellSolidResilient(corruptedBox, { thicknessMM: 2, runSsiTrimDiagnostics: false }),
    err =>
      err instanceof BrepError
      && kernelDiagnosticOf(err)?.diagnosticCode === 'OFFSET_FOLDS',
  );
});

test('5. #3769: valid closed hollow shells & through-hole inner-loop plates preserve exact volume with zero false positives', () => {
  // 5a. Closed hollow shell (2 closed shells: outer + negative-volume inner cavity)
  const box = makeBox(40, 30, 20);
  const hollowRes = shellSolidResilient(box, { thicknessMM: 2 });
  assert.equal(hollowRes.strictValid, true);
  assert.equal(checkBrep(hollowRes.brep, { strict: true }).valid, true);
  assert.equal(hollowRes.brep.shells.length, 2);
  assert.equal(hollowRes.innerShellClosed, true);
  assert.equal(hollowRes.selfIntersectionReport.closedInnerShellVerified, true);
  assert.equal(hollowRes.selfIntersectionReport.invertedLoopsPruned, 0);
  assert.equal(auditBrepTrimLoopInversions(hollowRes.brep).length, 0);
  const expectedHollowVol = 40 * 30 * 20 - 36 * 26 * 16; // 9,024 mm^3
  assert.ok(
    Math.abs(hollowRes.shelledVolumeMM3 - expectedHollowVol) < 1e-3,
    `expected ${expectedHollowVol}, got ${hollowRes.shelledVolumeMM3}`,
  );

  // 5b. Through-hole plate with non-adjacent inner hole loops
  const plate = makeThroughHolePlate(60, 40, 8, 6);
  assert.equal(auditBrepTrimLoopInversions(plate).length, 0, 'valid inner hole loops must not trigger false inversion');
  const plateShell = shellSolidResilient(plate, { thicknessMM: 1.5, openFaces: ['plate.top'] });
  assert.equal(plateShell.strictValid, true);
  assert.equal(checkBrep(plateShell.brep, { strict: true }).valid, true);
  assert.equal(auditBrepTrimLoopInversions(plateShell.brep).length, 0);
  assert.equal(plateShell.selfIntersectionReport.closedInnerShellVerified, true);

  // 5c. Non-finite / non-positive thickness refusal
  for (const badT of makeNonFiniteValues()) {
    assert.throws(
      () => shellSolidResilient(box, { thicknessMM: badT }),
      err => err instanceof BrepError && err.code === 'INPUT',
    );
  }
});

test('6. #3769: auditBrepTrimLoopInversions handles periodic seam-split pcurve loops without false positive while still catching true inversion', () => {
  // Build a 360-degree periodic rational cylinder surface (u in [0, 1] periodic around Z, v in [0, 1] along Z in [0, 20], R = 10)
  const R = 10;
  const H = 20;
  const w = Math.SQRT1_2;
  const ringXY = [
    [R, 0], [R, R], [0, R], [-R, R], [-R, 0], [-R, -R], [0, -R], [R, -R], [R, 0],
  ];
  const ringW = [1, w, 1, w, 1, w, 1, w, 1];
  const cylSurface = {
    kind: 'surface',
    id: 'periodic_cyl_s',
    degreeU: 2,
    degreeV: 1,
    knotsU: [0, 0, 0, 0.25, 0.25, 0.5, 0.5, 0.75, 0.75, 1, 1, 1],
    knotsV: [0, 0, 1, 1],
    controlPoints: ringXY.map(([x, y]) => [[x, y, 0], [x, y, H]]),
    weights: ringW.map(wi => [wi, wi]),
  };

  // Construct exact seam-crossing CCW outer loop split at u = 0/1:
  //   c0_0: [0.95, 0.2] -> [1.0, 0.2]
  //   c0_1: [0.0,  0.2] -> [0.05, 0.2]  (seam jump 1.0 -> 0.0)
  //   c_r:  [0.05, 0.2] -> [0.05, 0.5]
  //   c2_0: [0.05, 0.5] -> [0.0,  0.5]
  //   c2_1: [1.0,  0.5] -> [0.95, 0.5]  (seam jump 0.0 -> 1.0)
  //   c_l:  [0.95, 0.5] -> [0.95, 0.2]
  const segSpecs = [
    { id: 'e0_0', a: [0.95, 0.2], b: [1.0, 0.2], va: 'v0', vb: 'v1' },
    { id: 'e0_1', a: [0.0, 0.2], b: [0.05, 0.2], va: 'v1', vb: 'v2' },
    { id: 'e_r', a: [0.05, 0.2], b: [0.05, 0.5], va: 'v2', vb: 'v3' },
    { id: 'e2_0', a: [0.05, 0.5], b: [0.0, 0.5], va: 'v3', vb: 'v4' },
    { id: 'e2_1', a: [1.0, 0.5], b: [0.95, 0.5], va: 'v4', vb: 'v5' },
    { id: 'e_l', a: [0.95, 0.5], b: [0.95, 0.2], va: 'v5', vb: 'v0' },
  ];
  const vertUv = {
    v0: [0.95, 0.2],
    v1: [0.0, 0.2],
    v2: [0.05, 0.2],
    v3: [0.05, 0.5],
    v4: [0.0, 0.5],
    v5: [0.95, 0.5],
  };
  const vertices = Object.entries(vertUv).map(([id, [u, v]]) => ({
    id,
    point: evaluateSurface(cylSurface, u, v),
  }));
  const edges = segSpecs.map(s => {
    const pA = evaluateSurface(cylSurface, s.a[0], s.a[1]);
    const pMid = evaluateSurface(cylSurface, 0.5 * (s.a[0] + s.b[0]), 0.5 * (s.a[1] + s.b[1]));
    const pB = evaluateSurface(cylSurface, s.b[0], s.b[1]);
    // 2-segment polyline curve lying tightly on the cylinder (zero seam ambiguity in 3D)
    const curve = {
      kind: 'curve',
      id: `${s.id}_c`,
      degree: 1,
      knots: [0, 0, 0.5, 1, 1],
      controlPoints: [pA, pMid, pB],
      weights: [1, 1, 1],
    };
    return { id: s.id, curve, vertices: [s.va, s.vb] };
  });
  const uses = segSpecs.map(s => ({
    edge: s.id,
    sense: 'forward',
    pcurve: lineCurve(`${s.id}_pc`, [s.a[0], s.a[1], 0], [s.b[0], s.b[1], 0]),
  }));

  const validSheet = buildBrep({
    source: { family: 'test', id: 'seam_split_cyl' },
    vertices,
    edges,
    bodies: [{
      id: 'b0',
      kind: 'sheet',
      shells: [{
        id: 's0',
        closed: false,
        faces: [{
          id: 'f0',
          name: 'cyl.patch',
          surface: cylSurface,
          sense: 'forward',
          loops: [{ kind: 'outer', uses }],
        }],
      }],
    }],
  });

  // Valid seam-split periodic cylinder loop MUST NOT be falsely flagged as inverted!
  assert.deepEqual(
    auditBrepTrimLoopInversions(validSheet),
    [],
    'valid periodic seam-split pcurve loop must fall through to loopWindsInDomain with zero false positives',
  );

  // Flipping face.sense without reversing the loop MUST still be caught as inverted via loopWindsInDomain!
  const invertedSheet = {
    ...validSheet,
    faces: validSheet.faces.map(f => ({ ...f, sense: 'reversed' })),
  };
  const invFindings = auditBrepTrimLoopInversions(invertedSheet);
  assert.equal(invFindings.length, 1, 'inverted periodic seam-split loop must still be caught');
  assert.equal(invFindings[0].faceName, 'cyl.patch');
});

test('7. #5035 / #5339: shellSolidResilient & generalShell honour openFaces face.id on both persistent-named createBoxBrep faces and explicitly unnamed faces', () => {
  const box = createBoxBrep(80, 50, 18, { id: 'base', origin: [-40, -25, 0] });
  const bot = box.faces.find(f => f.surface.controlPoints.flat().every(p => Math.abs(p[2]) < 1e-6));
  assert.ok(bot, 'bottom face must exist');
  assert.equal(bot.name, bot.id, 'createBoxBrep assigns persistent face.name === face.id (#5117)');

  const expectedOpenVol = 80 * 50 * 18 - 75 * 45 * 15.5; // 19687.5 mm^3
  const verifyOpenShell = (brep, label) => {
    assert.equal(brep.shells.length, 1, `${label}: open-bottom shell must be a single open-cavity solid shell, not a 2-shell closed cavity`);
    assert.equal(brep.faces.length, 11, `${label}: open-bottom box shell must have 11 faces (5 outer + 5 inner + 1 rim)`);
    assert.equal(checkBrep(brep, { strict: true }).valid, true, `${label}: strict B-rep check must pass`);
    const vol = brepMassProperties(brep, 1).volume;
    assert.ok(
      Math.abs(vol - expectedOpenVol) / expectedOpenVol < 1e-2,
      `${label}: expected open shell volume ${expectedOpenVol}, got ${vol}`,
    );
  };

  // (a) Persistent-named createBoxBrep output (`bot.name === bot.id`)
  const resNamed = shellSolidResilient(box, { thicknessMM: 2.5, openFaces: [bot.id], id: 'sh0_named' });
  assert.equal(resNamed.collapseAnalysis.keptFaceCount, 5);
  assert.equal(resNamed.strictValid, true);
  verifyOpenShell(resNamed.brep, 'shellSolidResilient(named)');
  assert.ok(
    Math.abs(resNamed.shelledVolumeMM3 - expectedOpenVol) / expectedOpenVol < 1e-2,
    `expected open shell volume ${expectedOpenVol}, got ${resNamed.shelledVolumeMM3}`,
  );
  const genNamed = generalShell(box, 2.5, new Set([bot.id]), 'gs0_named');
  verifyOpenShell(genNamed, 'generalShell(named)');

  // (b) Explicitly stripped unnamed faces (`face.name === undefined`) to exercise the `face.name ?? face.id` fallback branch
  const unnamedBox = {
    ...box,
    faces: box.faces.map(({ name: _omit, ...rest }) => rest),
  };
  assert.ok(unnamedBox.faces.every(f => f.name === undefined), 'all stripped faces must have face.name === undefined');
  const botUnnamed = unnamedBox.faces.find(f => f.id === bot.id);
  assert.ok(botUnnamed, 'stripped bottom face must exist');
  assert.equal(botUnnamed.name, undefined);

  const resUnnamed = shellSolidResilient(unnamedBox, { thicknessMM: 2.5, openFaces: [botUnnamed.id], id: 'sh0_unnamed' });
  assert.equal(resUnnamed.collapseAnalysis.keptFaceCount, 5);
  assert.equal(resUnnamed.strictValid, true);
  verifyOpenShell(resUnnamed.brep, 'shellSolidResilient(unnamed)');
  assert.ok(
    Math.abs(resUnnamed.shelledVolumeMM3 - expectedOpenVol) / expectedOpenVol < 1e-2,
    `expected unnamed open shell volume ${expectedOpenVol}, got ${resUnnamed.shelledVolumeMM3}`,
  );
  const genUnnamed = generalShell(unnamedBox, 2.5, new Set([botUnnamed.id]), 'gs0_unnamed');
  verifyOpenShell(genUnnamed, 'generalShell(unnamed)');
});

test('8. #5076: shellSolidResilient on rotated 10-face box minus 2 cylinders (seed=16071) completes well under 5s with strict-valid B-rep', () => {
  const ensureNames = b => ({
    ...b,
    faces: b.faces.map((f, i) => (f.name ? f : { ...f, name: f.id || `F${i}` })),
  });
  const rotMat = (axis, angle) => {
    const l = Math.hypot(...axis);
    const [x, y, z] = axis.map(v => v / l);
    const c = Math.cos(angle), s = Math.sin(angle), t = 1 - c;
    return [
      t * x * x + c, t * x * y - s * z, t * x * z + s * y,
      t * x * y + s * z, t * y * y + c, t * y * z - s * x,
      t * x * z - s * y, t * y * z + s * x, t * z * z + c,
    ];
  };
  let body = evaluateCadPart(doc([
    { id: 's16071_p_sk', kind: 'sketch', profile: 'rectangle', min: [-24.180520549416542 / 2, -26.440223217010498 / 2], max: [24.180520549416542 / 2, 26.440223217010498 / 2] },
    { id: 's16071_p', kind: 'extrude', sketch: 's16071_p_sk', height: 14.402652518358082, from: -14.402652518358082 / 2 },
  ])).outputs[0].brep;
  const sp = 7.850927912862971;
  const d = [-0.18180842185392976, 0.9454690339043736, -0.6081265425309539];
  const dl = Math.hypot(...d);
  const baseTool = evaluateCadPart(doc([
    { id: 's16071_t0_sk', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 2.59335681470111 },
    { id: 's16071_t0', kind: 'extrude', sketch: 's16071_t0_sk', height: 26.665298875421286, from: -26.665298875421286 / 2 },
  ])).outputs[0].brep;
  for (let k = 0; k < 2; k++) {
    const s = ((k - 0.5) * sp) / dl;
    const inst = ensureNames(transformBrep(baseTool, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [s * d[0], s * d[1], s * d[2]] }));
    body = ensureNames(booleanAnalytic(body, inst, 'difference'));
  }
  body = ensureNames(transformBrep(body, { matrix: rotMat([-0.5725564470732525, 0.765745711779195, 0.29293791118021595], 0.5238847322711099), offset: [0, 0, 0] }));
  assert.equal(body.faces.length, 10);

  const t0 = performance.now();
  const shOpen = shellSolidResilient(body, { thicknessMM: 1.5, openFaces: [body.faces[0].name] });
  const openMs = performance.now() - t0;

  assert.ok(openMs < 5000, `seed=16071 open shellSolidResilient took ${openMs.toFixed(0)}ms (expected < 5000ms; previously >26000ms)`);
  assert.equal(shOpen.strictValid, true);
  assert.equal(checkBrep(shOpen.brep, { strict: true }).valid, true);
  assert.equal(shOpen.brep.shells.length, 1);
  assert.equal(shOpen.brep.faces.length, 17);
  assert.ok(shOpen.shelledVolumeMM3 > 3000 && shOpen.shelledVolumeMM3 < 4600, `unexpected open shelled volume ${shOpen.shelledVolumeMM3}`);

  const t1 = performance.now();
  const shClosed = shellSolidResilient(body, { thicknessMM: 1.5 });
  const closedMs = performance.now() - t1;

  assert.ok(closedMs < 5000, `seed=16071 closed shellSolidResilient took ${closedMs.toFixed(0)}ms (expected < 5000ms; previously >26000ms)`);
  assert.equal(shClosed.strictValid, true);
  assert.equal(checkBrep(shClosed.brep, { strict: true }).valid, true);
  assert.equal(shClosed.brep.shells.length, 2);
  assert.equal(shClosed.brep.faces.length, 18);
  assert.ok(Math.abs(shClosed.shelledVolumeMM3 - 4081.2671) < 1e-2, `unexpected closed shelled volume ${shClosed.shelledVolumeMM3}`);
});

// #5295: deterministic fuzz seed 44964 (box − box ∪ loft ∩ cyl − loft → three disjoint lumps, 21 faces / 54 edges)
// used to stall shellSolidResilient for > 60 s. Lumps are now shelled cheapest-first so a lump that cannot be
// shelled refuses before seconds of slab unions on a larger one, and the whole ladder runs under a hard budget.
async function buildFuzzSeed5295(seed) {
  const { createCylinderBrep } = await import('../dist/api/index.js');
  const { loftSolid } = await import('../dist/index.js');
  const rng = (a => () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; })(seed);
  const rr = (lo, hi) => lo + rng() * (hi - lo), ri = (lo, hi) => Math.floor(rr(lo, hi + 1)), pk = a => a[Math.floor(rng() * a.length)];
  const mo = () => (rng() < 0.5 ? -1 : 1) * Math.pow(10, rr(-4, -2));
  const rm = () => { const ax = rr(-1, 1), ay = rr(-1, 1), az = rr(-1, 1), l = Math.hypot(ax, ay, az) || 1, x = ax / l, y = ay / l, z = az / l, a = rr(0.05, Math.PI * 1.95), c = Math.cos(a), s = Math.sin(a), t = 1 - c; return [t * x * x + c, t * x * y - s * z, t * x * z + s * y, t * x * y + s * z, t * y * y + c, t * y * z - s * x, t * x * z - s * y, t * y * z + s * x, t * z * z + c]; };
  const mm = (ax, m) => { const s = [ax === 0 ? -1 : 1, ax === 1 ? -1 : 1, ax === 2 ? -1 : 1]; return m.map((v, i) => v * s[Math.floor(i / 3)]); };
  const mk = (k, id) => {
    if (k === 'box') { const w = rr(10, 28), d = rr(10, 28), h = rr(10, 28); return createBoxBrep(w, d, h, { origin: [-w / 2, -d / 2, -h / 2], id }); }
    if (k === 'cyl') { const r = rr(4, 14), h = rr(10, 30); return createCylinderBrep(r, h, { center: [0, 0, -h / 2], id }); }
    const r0 = rr(5, 11), r1 = rr(3, 9), h = rr(12, 24);
    return loftSolid({ id, sections: [
      { z: -h / 2, profile: [{ kind: 'line', start: [-r0, -r0 * 0.8] }, { kind: 'line', start: [r0, -r0 * 0.8] }, { kind: 'line', start: [r0, r0 * 0.8] }, { kind: 'line', start: [-r0, r0 * 0.8] }] },
      { z: h / 2, profile: [{ kind: 'line', start: [-r1, -r1] }, { kind: 'line', start: [r1, -r1] }, { kind: 'line', start: [r1, r1] }, { kind: 'line', start: [-r1, r1] }] },
    ] }).brep;
  };
  const PRIMS = ['box', 'cyl', 'loft'], OPS = ['union', 'difference', 'intersection'];
  const n = ri(4, 6);
  let acc = mk(pk(PRIMS), `s${seed}_p0`);
  if (rng() < 0.6) { let m = rng() < 0.7 ? rm() : [1, 0, 0, 0, 1, 0, 0, 0, 1]; if (rng() < 0.25) m = mm(ri(0, 2), m); acc = transformBrep(acc, { matrix: m, offset: [mo(), mo(), mo()] }); }
  for (let i = 1; i < n; i++) {
    const op = i === 1 ? (rng() < 0.65 ? 'union' : 'difference') : pk(OPS), k = pk(PRIMS);
    let b = mk(k, `s${seed}_p${i}`), m = rng() < 0.75 ? rm() : [1, 0, 0, 0, 1, 0, 0, 0, 1];
    if (rng() < 0.25) m = mm(ri(0, 2), m);
    b = transformBrep(b, { matrix: m, offset: rng() < 0.45 ? [mo(), mo(), mo()] : [rr(-8, 8), rr(-8, 8), rr(-8, 8)] });
    acc = booleanAnalytic(acc, b, op, { id: `s${seed}_b${i}`, allowEmpty: true });
  }
  return acc;
}

test('#5295: seed 44964 shellSolidResilient finishes in < 3 s with a strict-valid shell or a typed refusal (was > 60 s)', async () => {
  const acc = await buildFuzzSeed5295(44964);
  assert.equal(checkBrep(acc, { strict: true }).valid, true);
  assert.equal(acc.faces.length, 21);
  assert.equal(acc.edges.length, 54);
  assert.equal(acc.bodies.length, 3, 'the seed is three disjoint lumps');
  const t0 = performance.now();
  try {
    const r = shellSolidResilient(acc, { thicknessMM: 0.5, openFaces: [acc.faces[0].id], id: 's44964_sh' });
    assert.equal(checkBrep(r.brep, { strict: true }).valid, true);
    assert.ok(r.shelledVolumeMM3 < r.originalVolumeMM3);
  } catch (err) {
    assert.ok(err instanceof BrepError, `untyped failure: ${err}`);
    assert.match(err.message, /CAPABILITY|PARAMETER/);
  }
  const ms = performance.now() - t0;
  assert.ok(ms < 3_000, `seed 44964 shell took ${ms.toFixed(0)} ms`);
});

test('#5295: multi-lump shell keeps input body order/ids when shelling cheapest-first, and a thin lump refuses fast', () => {
  // Lump 0: an 8-face L prism; lump 1: a 6-face box (cheaper, shelled first). Both shellable at t = 1.
  const L = evalLast([
    { id: 'ls', kind: 'sketch', profile: 'polygon', points: [[0, 0], [30, 0], [30, 10], [10, 10], [10, 25], [0, 25]] },
    { id: 'le', kind: 'extrude', sketch: 'ls', height: 12 },
  ]);
  const box = transformBrep(createBoxBrep(14, 12, 10, { origin: [0, 0, 0], id: 'bx' }), { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [60, 0, 0] });
  const two = booleanAnalytic(L, box, 'union', { id: 'two' });
  assert.equal(two.bodies.length, 2);
  const top = two.faces.find(f => (f.name ?? '').startsWith('le.top'));
  assert.ok(top, 'expected the L prism top face');
  const r = shellSolidResilient(two, { thicknessMM: 1, openFaces: [top.name], id: 'ml' });
  assert.equal(checkBrep(r.brep, { strict: true }).valid, true);
  assert.equal(r.brep.bodies.length, 2);
  assert.ok(r.shelledVolumeMM3 < r.originalVolumeMM3 && r.shelledVolumeMM3 > 0);
  // Input order is preserved: the first output body is the L lump (x < 31), the second the box (x >= 59).
  const bodyMinX = bi => {
    const faceIds = new Set(r.brep.shells.filter(s => r.brep.bodies[bi].shells.includes(s.id)).flatMap(s => s.faces));
    const loops = r.brep.loops.filter(l => faceIds.has(l.face)).map(l => l.id);
    const verts = new Set(r.brep.coedges.filter(c => loops.includes(c.loop)).flatMap(c => r.brep.edges.find(e => e.id === c.edge).vertices));
    return Math.min(...r.brep.vertices.filter(v => verts.has(v.id)).map(v => v.point[0]));
  };
  assert.ok(bodyMinX(0) < 1 && bodyMinX(1) > 59, `body order ${bodyMinX(0)} / ${bodyMinX(1)}`);

  // A 0.8 mm thin 6-face lump beside the L lump (shelled first as the cheaper lump): the call stays bounded and
  // either shells strictly valid or refuses typed — never a stall on the larger lump.
  const thin = transformBrep(createBoxBrep(20, 20, 0.8, { origin: [0, 0, 0], id: 'thin' }), { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [60, 0, 0] });
  const pair = booleanAnalytic(L, thin, 'union', { id: 'pair' });
  assert.equal(pair.bodies.length, 2);
  const t0 = performance.now();
  try {
    const rr = shellSolidResilient(pair, { thicknessMM: 0.5, openFaces: [top.name], id: 'thin_sh' });
    assert.equal(checkBrep(rr.brep, { strict: true }).valid, true);
  } catch (err) {
    assert.ok(err instanceof BrepError, String(err));
  }
  assert.ok(performance.now() - t0 < 3_000);
});

test('#5295: shellSolidResilient hard budget refuses with typed SHELL_WALL_UNION; caller cancel stays an abort; bad budgets rejected', async () => {
  const { withOperationCancel } = await import('../dist/core/cancel.js');
  const { isAbortError } = await import('../dist/index.js');
  const body = makeFilletedBox();
  assert.throws(() => shellSolidResilient(body, { thicknessMM: 1, openFaces: ['e.top'], id: 'tight', budgetMs: 1 }), err => {
    assert.ok(err instanceof BrepError, String(err));
    assert.match(err.message, /\[SHELL_WALL_UNION\].*budget/);
    assert.equal(kernelDiagnosticOf(err)?.diagnosticCode, 'SHELL_WALL_UNION');
    return true;
  });
  const ac = new AbortController();
  ac.abort('user cancelled shell');
  assert.throws(() => withOperationCancel({ signal: ac.signal }, () => shellSolidResilient(body, { thicknessMM: 1, openFaces: ['e.top'] })),
    err => isAbortError(err) && /user cancelled shell/.test(err.message));
  for (const budgetMs of [0, -1, Number.NaN, Number.NEGATIVE_INFINITY]) {
    assert.throws(() => shellSolidResilient(body, { thicknessMM: 1, budgetMs }), err => err instanceof BrepError && err.code === 'INPUT');
  }
  // Default budget: the ordinary filleted-box shell still succeeds.
  const ok = shellSolidResilient(body, { thicknessMM: 1, openFaces: ['e.top'], id: 'ok' });
  assert.equal(ok.strictValid, true);
});

test('#5388: 3-section heterogeneous loft (40x40 -> Ø24 -> 16x16) shells cleanly across all opening modes, tilted frame, and refuses excessive wall', () => {
  const rect = (w, d) => [
    { kind: 'line', start: [-w / 2, -d / 2] },
    { kind: 'line', start: [w / 2, -d / 2] },
    { kind: 'line', start: [w / 2, d / 2] },
    { kind: 'line', start: [-w / 2, d / 2] },
  ];
  const circle = r => [
    { kind: 'arc', start: [r, 0], center: [0, 0], direction: 'ccw' },
    { kind: 'arc', start: [-r, 0], center: [0, 0], direction: 'ccw' },
  ];

  const { brep } = loftSolid({
    id: 'loft1',
    name: 'loft1',
    sections: [
      { profile: rect(40, 40), z: 0 },
      { profile: circle(12), z: 20 },
      { profile: rect(16, 16), z: 45 },
    ],
  });
  // Verify every face of the 3-section loft carries a unique deterministic name.
  assert.equal(brep.faces.length, 10);
  const faceNames = brep.faces.map(f => f.name);
  assert.equal(new Set(faceNames).size, 10, `expected 10 unique face names, got ${JSON.stringify(faceNames)}`);
  const origVol = brepMassProperties(brep, 1).volume;
  assert.ok(Math.abs(origVol - 28311.4) < 5, `unexpected loft volume ${origVol}`);

  // All 4 opening configurations: open top, open bottom, open both (through-tube), closed cavity.
  const t0 = performance.now();
  const openTop = regionShellWithReport(brep, 2, new Set(['loft1.top']), 'sh_top');
  assert.ok(performance.now() - t0 < 2_000, '3-section loft open-top shell must finish fast');
  assert.equal(checkBrep(openTop.brep, { strict: true }).valid, true);
  assert.equal(openTop.brep.shells.length, 1);
  assert.equal(openTop.brep.faces.length, 19);
  const volTop = brepMassProperties(openTop.brep, 1).volume;
  assert.ok(volTop > 9000 && volTop < 12000 && volTop < origVol, `unexpected open-top shell volume ${volTop}`);

  const openBot = regionShell(brep, 2, new Set(['loft1.bottom']), 'sh_bot');
  assert.equal(checkBrep(openBot, { strict: true }).valid, true);
  assert.equal(openBot.shells.length, 1);
  const volBot = brepMassProperties(openBot, 1).volume;

  const openBoth = regionShell(brep, 2, new Set(['loft1.top', 'loft1.bottom']), 'sh_both');
  assert.equal(checkBrep(openBoth, { strict: true }).valid, true);
  assert.equal(openBoth.shells.length, 1);
  assert.equal(openBoth.faces.length, 18);
  const volBoth = brepMassProperties(openBoth, 1).volume;

  const closed = regionShell(brep, 2, new Set(), 'sh_closed');
  assert.equal(checkBrep(closed, { strict: true }).valid, true);
  assert.equal(closed.shells.length, 2);
  assert.equal(closed.faces.length, 20);
  const volClosed = brepMassProperties(closed, 1).volume;

  // Quantitative consistency: removing the top cap from closed vs open-bottom removes the same top-wall volume.
  assert.ok(Math.abs((volClosed - volTop) - (volBot - volBoth)) < 1.0, 'top cap volume delta must be consistent');
  assert.ok(volBoth < volBot && volBot < volTop && volTop < volClosed && volClosed < origVol);

  // shellSolidResilient end-to-end route.
  const res = shellSolidResilient(brep, { thicknessMM: 2, openFaces: ['loft1.top'], id: 'sh_res' });
  assert.equal(res.strictValid, true);
  assert.ok(Math.abs(brepMassProperties(res.brep, 1).volume - volTop) < 1e-2);

  // Pillar 2: tilted & off-origin affine frame must produce invariant volume and strict-valid B-rep.
  const tilted = transformBrep(brep, {
    matrix: [0.6, 0, -0.8, 0, 1, 0, 0.8, 0, 0.6],
    offset: [15, -20, 30],
  });
  const shTilted = regionShell(tilted, 2, new Set(['loft1.top']), 'sh_tilted');
  assert.equal(checkBrep(shTilted, { strict: true }).valid, true);
  assert.ok(Math.abs(brepMassProperties(shTilted, 1).volume - volTop) < 0.5, 'tilted loft shell volume must match');

  // Pure planar 3-section loft and pure conical 3-section loft both shell strictly valid.
  const { brep: rectLoft } = loftSolid({
    id: 'rl', name: 'rl',
    sections: [{ profile: rect(40, 40), z: 0 }, { profile: rect(24, 24), z: 20 }, { profile: rect(16, 16), z: 45 }],
  });
  const shRect = regionShell(rectLoft, 2, new Set(['rl.top']), 'sh_rl');
  assert.equal(checkBrep(shRect, { strict: true }).valid, true);
  assert.ok(Math.abs(brepMassProperties(shRect, 1).volume - 11216.4) < 5);

  const { brep: coneLoft } = loftSolid({
    id: 'cl', name: 'cl',
    sections: [{ profile: circle(20), z: 0 }, { profile: circle(12), z: 20 }, { profile: circle(8), z: 45 }],
  });
  const shCone = regionShell(coneLoft, 2, new Set(['cl.top']), 'sh_cl');
  assert.equal(checkBrep(shCone, { strict: true }).valid, true);
  assert.ok(Math.abs(brepMassProperties(shCone, 1).volume - 8812) < 15);

  // Pillar 3 & 4: excessive wall thickness refuses with typed [WALL_TOO_THIN] (9 mm > 8 mm top half-width),
  // curvature-folding wall (15 mm > 10.688 mm neck radius) refuses with [OFFSET_FOLDS], and non-finite walls refuse cleanly.
  assert.throws(() => regionShell(brep, 9, new Set(['loft1.top']), 'sh_thin'), err => {
    assert.ok(err instanceof BrepError, String(err));
    assert.match(err.message, /\[WALL_TOO_THIN\]/);
    assert.equal(kernelDiagnosticOf(err)?.diagnosticCode, 'WALL_TOO_THIN');
    return true;
  });
  assert.throws(() => regionShell(brep, 15, new Set(['loft1.top']), 'sh_fold'), err => {
    assert.ok(err instanceof BrepError, String(err));
    assert.match(err.message, /\[OFFSET_FOLDS\]/);
    return true;
  });
  for (const badT of [0, -2, ...makeNonFiniteValues().filter(v => typeof v !== 'number' || !(v > 0))]) {
    assert.throws(() => regionShell(brep, badT, new Set(['loft1.top']), 'sh_bad'), err => err instanceof BrepError);
  }
});

test('#5488: both-ends-open shelled loft (60x40 rect <-> Ø30 circle) emits surviving-face TNP edge names and never throws false no-edge-named on rim fillets', () => {
  const baseFeatures = [
    { id: 'sk1', kind: 'sketch', profile: 'rectangle', min: [-30, -20], max: [30, 20] },
    { id: 'sk2', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 15 },
    { id: 'loft1', kind: 'loft', sections: [{ sketch: 'sk1', z: 0 }, { sketch: 'sk2', z: 50 }] },
    { id: 'shell1', kind: 'shell', target: 'loft1', thickness: 2, open: ['loft1.bottom', 'loft1.top'] },
  ];

  const sh = evalLast(baseFeatures);
  assert.equal(checkBrep(sh, { strict: true }).valid, true);
  const shVol = brepMassProperties(sh, 1).volume;
  assert.ok(shVol > 14000 && shVol < 14500, `unexpected shelled loft volume ${shVol}`);

  // Pillar 1: every edge must carry a unique surviving-face canonical TNP name (a|b) matching its exact 2 incident faces.
  const faceById = new Map(sh.faces.map(f => [f.id, f]));
  const loopById = new Map(sh.loops.map(l => [l.id, l]));
  const edgeNames = sh.edges.map(e => e.name);
  assert.equal(edgeNames.filter(n => typeof n === 'string' && n.length > 0).length, sh.edges.length, 'every shelled loft edge must be named');
  assert.equal(new Set(edgeNames).size, sh.edges.length, 'all shelled loft edge names must be unique');
  for (const e of sh.edges) {
    assert.ok(!e.name.includes('loft1.bottom') && !e.name.includes('loft1.top'),
      `edge ${e.name} must not reference removed open cap face`);
    const incident = sh.coedges
      .filter(c => c.edge === e.id)
      .map(c => faceById.get(loopById.get(c.loop).face)?.name)
      .filter(Boolean)
      .sort();
    assert.equal(incident.length, 2, `edge ${e.name} must have 2 incident faces`);
    const baseName = e.name.replace(/#\d+$/, '');
    assert.equal(baseName, incident.join('|'), `edge ${e.name} must match incident faces ${incident.join('|')}`);
  }

  // Exact 4 outer bottom rim edges + 4 inner bottom rim edges exist under surviving face names.
  const expectedOuterBot = [0, 1, 2, 3].map(i => `loft1.side${i}|shell1.open.bottom`);
  const expectedInnerBot = [0, 1, 2, 3].map(i => `shell1.in.s0.side${i}|shell1.open.bottom`);
  for (const nm of [...expectedOuterBot, ...expectedInnerBot]) {
    assert.ok(edgeNames.includes(nm), `missing expected surviving bottom rim edge ${nm}`);
  }

  // Pillar 4 & 5: filleting outer or inner bottom rim edges at R=0.5, 1, 2 must NEVER throw false SELECTION / "no edge named".
  for (const radius of [0.5, 1, 2]) {
    assert.throws(
      () => evalLast([...baseFeatures, { id: 'fil1', kind: 'fillet', target: 'shell1', edges: [expectedOuterBot[0]], radius }]),
      err => {
        assert.doesNotMatch(err.message, /no edge named/i);
        assert.match(err.message, /CONTACT_LEAVES_FACE/);
        return true;
      },
    );
    assert.throws(
      () => evalLast([...baseFeatures, { id: 'fil1', kind: 'fillet', target: 'shell1', edges: [expectedInnerBot[0]], radius }]),
      err => {
        assert.doesNotMatch(err.message, /no edge named/i);
        return true;
      },
    );
  }

  // Filleting outer longitudinal side edge succeeds cleanly with strict B-Rep validity and monotone volume reduction.
  const fil05 = evalLast([...baseFeatures, { id: 'fil05', kind: 'fillet', target: 'shell1', edges: ['loft1.side0|loft1.side1'], radius: 0.5 }]);
  const fil10 = evalLast([...baseFeatures, { id: 'fil10', kind: 'fillet', target: 'shell1', edges: ['loft1.side0|loft1.side1'], radius: 1.0 }]);
  assert.equal(checkBrep(fil05, { strict: true }).valid, true);
  assert.equal(checkBrep(fil10, { strict: true }).valid, true);
  const v05 = brepMassProperties(fil05, 1).volume;
  const v10 = brepMassProperties(fil10, 1).volume;
  assert.ok(v10 < v05 && v05 < shVol, `expected monotone fillet volume reduction: ${v10} < ${v05} < ${shVol}`);

  // Also verify closed shell on the same rect->circle loft (stacked-loft-shell closed branch) and
  // 2-section circle->circle loft both yield 100% unique surviving-face edge names.
  const closedRc = evalLast([
    baseFeatures[0], baseFeatures[1], baseFeatures[2],
    { id: 'shell_closed', kind: 'shell', target: 'loft1', thickness: 2, open: [] },
  ]);
  assert.equal(checkBrep(closedRc, { strict: true }).valid, true);
  assert.equal(closedRc.shells.length, 2);
  const closedFaceSet = new Set(closedRc.faces.map(f => f.name));
  const closedEdgeNames = closedRc.edges.map(e => e.name);
  assert.equal(closedEdgeNames.filter(n => typeof n === 'string' && n.length > 0).length, closedRc.edges.length);
  assert.equal(new Set(closedEdgeNames).size, closedRc.edges.length);
  for (const nm of closedEdgeNames) {
    for (const part of nm.replace(/#\d+$/, '').split('|')) {
      assert.ok(closedFaceSet.has(part), `closed shell edge ${nm} references missing face ${part}`);
    }
  }

  const circle = r => [
    { kind: 'arc', start: [r, 0], center: [0, 0], direction: 'ccw' },
    { kind: 'arc', start: [-r, 0], center: [0, 0], direction: 'ccw' },
  ];
  const { brep: cone } = loftSolid({
    id: 'c2', name: 'c2',
    sections: [{ profile: circle(20), z: 0 }, { profile: circle(12), z: 40 }],
  });
  for (const openSet of [new Set(['c2.bottom', 'c2.top']), new Set()]) {
    const csh = regionShell(cone, 2, openSet, 'csh');
    assert.equal(checkBrep(csh, { strict: true }).valid, true);
    const faceById = new Map(csh.faces.map(f => [f.id, f.name]));
    const loopFace = new Map(csh.loops.map(l => [l.id, l.face]));
    const adjFacesOfEdge = new Map();
    for (const ce of csh.coedges) {
      const fn = faceById.get(loopFace.get(ce.loop));
      const arr = adjFacesOfEdge.get(ce.edge) ?? [];
      arr.push(fn);
      adjFacesOfEdge.set(ce.edge, arr);
    }
    const faceSet = new Set(csh.faces.map(f => f.name));
    const names = csh.edges.map(e => e.name);
    assert.equal(names.filter(n => typeof n === 'string' && n.length > 0).length, csh.edges.length);
    assert.equal(new Set(names).size, csh.edges.length);
    for (const e of csh.edges) {
      const nm = e.name;
      // An edge name is `<faceA>|<faceB>` (where a split face name itself may end with `#2`, e.g. `csh_p0.bottom#2`)
      // optionally followed by an edge-disambiguation `#k` suffix when two edges share the same face pair.
      const directParts = nm.split('|');
      const parts = directParts.length === 2 && directParts.every(p => faceSet.has(p))
        ? directParts
        : nm.replace(/#\d+$/, '').split('|');
      for (const part of parts) {
        assert.ok(faceSet.has(part), `edge ${nm} references non-surviving face ${part}`);
      }
      const actualAdj = [...new Set(adjFacesOfEdge.get(e.id) ?? [])].sort();
      assert.deepEqual([...new Set(parts)].sort(), actualAdj, `edge ${nm} face parts must match incident faces`);
    }
  }
});
