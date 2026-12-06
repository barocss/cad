import test from 'node:test';
import assert from 'node:assert/strict';
import {
  serializeSelectionSets,
  resolveSelectionSetOnReload,
  generateFitTestCoupon,
  qualifyHingeCableAcrossPoses,
  transformRigidSketchBlock,
  evaluateRigidSketchBlock,
  buildBatchFastenerPreview,
  selectApprovedFastenerPlacements,
} from '../dist/index.js';

test('#1638 Named body selection sets round-trip cleanly and report missing bodies safely on reload', () => {
  const saved = serializeSelectionSets([
    { id: 'brackets', name: 'Mounting Brackets', bodyKeys: ['b1', 'b2', 'b1', ''] },
  ]);
  assert.deepEqual(saved[0].bodyKeys, ['b1', 'b2']);

  const full = resolveSelectionSetOnReload(saved[0], ['b0', 'b1', 'b2']);
  assert.equal(full.complete, true);
  assert.deepEqual(full.resolvedBodyKeys, ['b1', 'b2']);

  const partial = resolveSelectionSetOnReload(saved[0], ['b0', 'b1']);
  assert.equal(partial.complete, false);
  assert.deepEqual(partial.resolvedBodyKeys, ['b1']);
  assert.deepEqual(partial.missingBodyKeys, ['b2']);
});

test('#1610 Fit-test coupon generator creates stepped-clearance printable coupon linked to parent feature', () => {
  const coupon = generateFitTestCoupon({
    parentFeatureId: 'bearing_bore_01',
    nominalDiameterMM: 10.0,
    depthMM: 8.0,
    clearanceStepsMM: [-0.1, 0, 0.1, 0.2],
  });
  assert.equal(coupon.parentFeatureId, 'bearing_bore_01');
  assert.equal(coupon.variants.length, 4);
  assert.equal(coupon.variants[2].actualDiameterMM, 10.1);
  assert.ok(coupon.estimatedVolumeMM3 > 0 && coupon.couponWidthMM < 80);
});

test('#1534 Hinge cable qualification detects mid-stroke pinch invisible at open/closed endpoints', () => {
  // Hinge at origin along Y; fixed anchor at (-20, 0, 10); moving anchor at (20, 0, 10) at 0 deg.
  // Pinch obstacle at (0, 0, 10): clear when open/closed? At 0 deg segment passes right through (0,0,10)!
  const pinched = qualifyHingeCableAcrossPoses({
    hingeOriginMM: [0, 0, 0],
    hingeAxis: [0, 1, 0],
    fixedAnchorMM: [-20, 0, 0],
    movingAnchorAtZeroMM: [20, 0, 0],
    cableLengthMM: 55,
    minClearanceMM: 3.0,
    pinchPointMM: [0, 0, 0],
  }, 0, 90, 19);
  assert.equal(pinched.qualified, false);
  assert.ok(pinched.minPinchClearanceMM < 3.0);

  const clear = qualifyHingeCableAcrossPoses({
    hingeOriginMM: [0, 0, 0],
    hingeAxis: [0, 1, 0],
    fixedAnchorMM: [-20, 0, 10],
    movingAnchorAtZeroMM: [20, 0, 10],
    cableLengthMM: 55,
    minClearanceMM: 3.0,
    pinchPointMM: [0, 0, -15],
  }, 0, 90, 19);
  assert.equal(clear.qualified, true);
  assert.ok(clear.minSlackMM >= 0);
});

test('#1533 Rigid sketch block preserves exact hole-to-hole spacing and internal constraints across move & rotate', () => {
  const block = {
    blockId: 'usb_connector_mounts',
    originX: 0,
    originY: 0,
    rotationDeg: 0,
    localEntities: [
      { id: 'h1', x: -10, y: 0, radiusMM: 1.6 },
      { id: 'h2', x: 10, y: 0, radiusMM: 1.6 },
      { id: 'h3', x: 0, y: 12, radiusMM: 1.6 },
    ],
    internalConstraintIds: ['c_dist_12', 'c_dist_13', 'c_dist_23'],
  };
  const moved = transformRigidSketchBlock(block, 42.5, -18.2, 37.0);
  const evaluated = evaluateRigidSketchBlock(moved);
  assert.ok(evaluated.maxSpacingDriftMM < 1e-12);
  assert.deepEqual(evaluated.internalConstraintIds, block.internalConstraintIds);
});

test('#1311 Batch fastener preview separates ready, occupied, and ambiguous holes and commits only approved rows', () => {
  const preview = buildBatchFastenerPreview([
    { holeId: 'h_m3_1', diameterMM: 3.4, depthMM: 8, through: true, centerMM: [10, 10, 0], axis: [0, 0, 1] },
    { holeId: 'h_m3_2', diameterMM: 3.4, depthMM: 8, through: true, centerMM: [30, 10, 0], axis: [0, 0, 1], occupiedByInstanceId: 'bolt_1' },
    { holeId: 'h_odd', diameterMM: 3.9, depthMM: 8, through: false, centerMM: [50, 10, 0], axis: [0, 0, 1] },
  ]);
  assert.equal(preview.readyCount, 1);
  assert.equal(preview.occupiedCount, 1);
  assert.equal(preview.ambiguousCount, 1);
  assert.equal(preview.rows[0].recommendedSpec, 'M3x12');

  const approved = selectApprovedFastenerPlacements(preview, ['h_m3_1', 'h_m3_2', 'h_odd']);
  assert.equal(approved.length, 1);
  assert.equal(approved[0].holeId, 'h_m3_1');
});
