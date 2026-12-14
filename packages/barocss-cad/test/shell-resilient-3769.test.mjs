import test from 'node:test';
import assert from 'node:assert/strict';

import {
  evaluateCadPart,
  checkBrep,
  brepMassProperties,
  pruneLocalOffsetSelfIntersections,
  shellSolidResilient,
  kernelDiagnosticOf,
  BrepError,
} from '../dist/index.js';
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

test('4. #3769: unrecoverable inverted trim loop refuses explicitly with structured OFFSET_SELF_INTERSECTION diagnostic', () => {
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
      && kernelDiagnosticOf(err)?.diagnosticCode === 'OFFSET_SELF_INTERSECTION',
  );

  // Even with runSsiTrimDiagnostics: false, shellSolidResilient must still audit and refuse inverted trim loops
  assert.throws(
    () => shellSolidResilient(corruptedBox, { thicknessMM: 2, runSsiTrimDiagnostics: false }),
    err =>
      err instanceof BrepError
      && kernelDiagnosticOf(err)?.diagnosticCode === 'OFFSET_SELF_INTERSECTION',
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
