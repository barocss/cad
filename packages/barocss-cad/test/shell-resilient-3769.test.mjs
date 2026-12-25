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
