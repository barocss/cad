import test from 'node:test';
import assert from 'node:assert/strict';
import {
  qualifyNurbsSurfaceSeamJoin,
  runNurbsConstructionAndJoinQualification,
} from '../dist/index.js';

test('#838: native NURBS constructions (SURF-03/04/07) and multi-patch G0/G1 seam qualification pass independent analytic oracles', () => {
  const report = runNurbsConstructionAndJoinQualification();
  assert.equal(report.qualified, true, JSON.stringify(report, null, 2));
  assert.equal(report.constructions.length, 3);
  for (const c of report.constructions) {
    assert.equal(c.passed, true, `${c.track} ${c.name}: dev ${c.maxPositionDeviationMM} > tol ${c.toleranceMM}`);
    assert.ok(c.maxPositionDeviationMM < c.toleranceMM);
  }
  assert.equal(report.nativePatchSeam.status, 'qualified');
  assert.ok(report.nativePatchSeam.maxG0GapMM < 1e-12);
  assert.ok(report.nativePatchSeam.maxG1AngleDeg < 1e-9);
  assert.ok(report.nativePatchSeam.maxSeamTangentAngleDeg < 1e-9);
});

test('#838 audit regression: rejects unmatched prefix overhang, empty seams, zero normals, and non-unit scaled 12 deg normals', () => {
  const report = runNurbsConstructionAndJoinQualification();
  const c = report.auditControls;

  // Positive full seam control
  assert.equal(c.fullSeamPositive.status, 'qualified');
  assert.equal(c.fullSeamPositive.completeCoverage, true);
  assert.equal(c.fullSeamPositive.maxG0GapMM, 0);
  assert.equal(c.fullSeamPositive.maxG1AngleDeg, 0);

  // X=[0,5,10] vs X=[0,5,10,12] MUST refuse with 2.0 mm unmatched overhang (never pass as 0 mm prefix!)
  assert.equal(c.prefixOverhangRefusal.status, 'refused');
  assert.equal(c.prefixOverhangRefusal.refusalCode, 'INCOMPLETE_SEAM_COVERAGE');
  assert.equal(c.prefixOverhangRefusal.completeCoverage, false);
  assert.ok(Math.abs(c.prefixOverhangRefusal.unmatchedEndpointOverhangMM - 2.0) < 1e-9);

  // Empty side MUST refuse (never pass!)
  assert.equal(c.emptySeamRefusal.status, 'refused');
  assert.equal(c.emptySeamRefusal.refusalCode, 'EMPTY_SEAM');

  // Doubled-length normal at 12 deg MUST still report exact 12.0 deg and FAIL 1 deg G1 gate!
  assert.equal(c.scaledNormal12DegFailure.status, 'failed-gate');
  assert.equal(c.scaledNormal12DegFailure.g0Passed, true);
  assert.equal(c.scaledNormal12DegFailure.g1Passed, false);
  assert.ok(Math.abs(c.scaledNormal12DegFailure.maxG1AngleDeg - 12.0) < 1e-6);

  // Zero-length normal MUST refuse cleanly
  assert.equal(c.zeroNormalRefusal.status, 'refused');
  assert.equal(c.zeroNormalRefusal.refusalCode, 'INVALID_NORMAL');

  // Mid-seam normal kink (aligned at endpoints, 8 deg kink at interior sample) MUST fail G1!
  const rad8 = (8 * Math.PI) / 180;
  const seamA = [
    { point: [0, 0, 0], normal: [0, 0, 1] },
    { point: [5, 0, 0], normal: [0, 0, 1] },
    { point: [10, 0, 0], normal: [0, 0, 1] },
  ];
  const seamBKink = [
    { point: [0, 0, 0], normal: [0, 0, 1] },
    { point: [5, 0, 0], normal: [3 * Math.sin(rad8), 0, 3 * Math.cos(rad8)] },
    { point: [10, 0, 0], normal: [0, 0, 1] },
  ];
  const kinkRes = qualifyNurbsSurfaceSeamJoin(seamA, seamBKink, { g0ToleranceMM: 0.001, g1ToleranceDeg: 1.0 });
  assert.equal(kinkRes.status, 'failed-gate');
  assert.equal(kinkRes.g1Passed, false);
  assert.ok(Math.abs(kinkRes.maxG1AngleDeg - 8.0) < 1e-6);
});
