import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateCableTubeClearance,
  qualifyHingeCableRoute,
  qualifyRoundedCableGuide,
} from '../dist/index.js';

const close = (a, b, tol = 1e-5, label = '') => assert.ok(Math.abs(a - b) <= tol, `${label}: ${a} !== ${b}`);

const BASE_ROUTE = {
  routeId: 'enclosure-display-cable',
  hingeOriginMM: [0, 0, 0],
  hingeAxis: [0, 0, 1],
  fixedAnchor: { occurrenceId: 'housing', anchorId: 'anchor_fixed', pointMM: [30, 0, 0] },
  movingAnchorAtZero: { occurrenceId: 'lid', anchorId: 'anchor_moving', pointMM: [10, 0, 0] },
  cutLengthMM: 32,
  cableRadiusMM: 1,
  minClearanceMM: 0.5,
  minDeg: -90,
  maxDeg: 90,
  sampleCount: 19,
};

test('#1534: XY hinge length fixture matches exact sqrt(1000 - 600 cos theta) span and unusedLengthMM at stops (±90°) and middle (0°)', () => {
  const report = qualifyHingeCableRoute(BASE_ROUTE);
  assert.equal(report.qualified, true);
  assert.equal(report.poses.length, 19);
  assert.equal(report.sampledPoseIds.length, 19);

  const neg90 = report.poses[0];
  const mid0 = report.poses[9];
  const pos90 = report.poses[18];
  assert.equal(neg90.angleDeg, -90);
  assert.equal(mid0.angleDeg, 0);
  assert.equal(pos90.angleDeg, 90);

  // Pin occurrence & anchor ownership + pose IDs.
  assert.equal(neg90.fixedAnchor.occurrenceId, 'housing');
  assert.equal(neg90.fixedAnchor.anchorId, 'anchor_fixed');
  assert.equal(neg90.movingAnchor.occurrenceId, 'lid');
  assert.equal(neg90.movingAnchor.anchorId, 'anchor_moving');
  assert.match(mid0.poseId, /pose_9_0deg/);

  // Exact analytical straight spans & unused lengths (NOT predicted slack-loop depth!).
  close(neg90.straightSpanMM, Math.sqrt(1000), 1e-5, 'span -90°');
  close(pos90.straightSpanMM, Math.sqrt(1000), 1e-5, 'span +90°');
  close(mid0.straightSpanMM, 20.0, 1e-6, 'span 0°');

  close(neg90.unusedLengthMM, 32 - Math.sqrt(1000), 1e-5, 'unused -90° (0.377223)');
  close(pos90.unusedLengthMM, 32 - Math.sqrt(1000), 1e-5, 'unused +90° (0.377223)');
  close(mid0.unusedLengthMM, 12.0, 1e-6, 'unused 0° (12.0)');
  close(report.minUnusedLengthMM, 0.377223, 1e-5, 'minUnusedLengthMM');
  close(report.maxUnusedLengthMM, 12.0, 1e-5, 'maxUnusedLengthMM');
});

test('#1534: independent rounded guide bend check (R=8 fails, R=12 passes vs 10mm min) & tube clearance (1mm clear at 2mm, contact at 1mm)', () => {
  // Independent rounded guide (never inferred from straight span).
  const guide8 = qualifyRoundedCableGuide({ guideId: 'q-turn-8', radiusMM: 8, minBendRadiusMM: 10, sweepAngleDeg: 90 });
  assert.equal(guide8.pass, false);
  assert.equal(guide8.reportedBendRadiusMM, 8);

  const guide12 = qualifyRoundedCableGuide({ guideId: 'q-turn-12', radiusMM: 12, minBendRadiusMM: 10, sweepAngleDeg: 90 });
  assert.equal(guide12.pass, true);
  assert.equal(guide12.reportedBendRadiusMM, 12);

  // Straight cable tube radius 1 mm along X from (10,0,0) to (30,0,0) beside parallel plate.
  // Plate face at y = 2 mm from centerline -> 1.0 mm clearance ('clear').
  const plateAt2mm = { partId: 'parallel-plate', occurrenceId: 'plate_2mm', minMM: [12, 2, -5], maxMM: [28, 4, 5] };
  const clearW = evaluateCableTubeClearance([10, 0, 0], [30, 0, 0], 1, plateAt2mm);
  assert.equal(clearW.status, 'clear');
  close(clearW.centerlineDistanceMM, 2.0, 1e-6);
  close(clearW.clearanceMM, 1.0, 1e-6);

  // Plate face at y = 1 mm from centerline -> contact ('contact', 0 mm, NOT positive clearance).
  const plateAt1mm = { partId: 'parallel-plate', occurrenceId: 'plate_1mm', minMM: [12, 1, -5], maxMM: [28, 3, 5] };
  const contactW = evaluateCableTubeClearance([10, 0, 0], [30, 0, 0], 1, plateAt1mm);
  assert.equal(contactW.status, 'contact');
  assert.equal(contactW.clearanceMM, 0);
});

test('#1534: middle-pose clearance violation with passing end-pose controls & fail-closed guards (missing anchor, obsolete geometry, aborted sampling)', () => {
  // Obstacle sits at X=[18,22], Y=[-0.8, 0.8], Z=[-3, 3]:
  // At ±90°, cable runs from (30,0,0) to (0,±10,0) -> distance to obstacle at x=20 is ~3.16 mm (> 1 + 0.5 mm -> PASS).
  // At 0°, cable runs straight along Y=0 from (30,0,0) to (10,0,0) -> penetrates obstacle (clearance = -1.0 mm -> FAIL!).
  const midPinchObstacle = {
    partId: 'mid_pinch_tab',
    occurrenceId: 'pinch_tab',
    minMM: [19.5, -0.25, -3],
    maxMM: [20.5, 0.25, 3],
  };

  const pinched = qualifyHingeCableRoute({
    ...BASE_ROUTE,
    guide: { guideId: 'q-turn-12', radiusMM: 12, minBendRadiusMM: 10, sweepAngleDeg: 90 },
    obstacles: [midPinchObstacle],
  });
  assert.equal(pinched.qualified, false);
  assert.equal(pinched.poses[0].pass, true, '-90° end stop must pass');
  assert.equal(pinched.poses[18].pass, true, '+90° end stop must pass');
  assert.equal(pinched.poses[9].pass, false, '0° middle pose must fail');
  assert.equal(pinched.limitingAngleDeg, 0);
  assert.equal(pinched.limitingWitness?.occurrenceId, 'pinch_tab');
  assert.equal(pinched.limitingWitness?.status, 'penetration');

  // Fail-closed: missing anchor, obsolete geometry revision, or aborted sampling MUST NOT pass.
  const missingAnchor = qualifyHingeCableRoute({ ...BASE_ROUTE, movingAnchorAtZero: null });
  assert.equal(missingAnchor.qualified, false);
  assert.ok(missingAnchor.failReasons.some(r => /moving anchor/i.test(r)));

  const obsolete = qualifyHingeCableRoute({ ...BASE_ROUTE, expectedGeometryRevision: 'rev-2', actualGeometryRevision: 'rev-1' });
  assert.equal(obsolete.qualified, false);
  assert.ok(obsolete.failReasons.some(r => /Obsolete geometry/i.test(r)));

  const aborted = qualifyHingeCableRoute({ ...BASE_ROUTE, samplingAborted: true });
  assert.equal(aborted.qualified, false);
  assert.ok(aborted.failReasons.some(r => /aborted/i.test(r)));
});
