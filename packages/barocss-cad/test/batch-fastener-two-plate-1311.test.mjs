import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildTwoPlateBatchFastenerPreview,
  selectApprovedTwoPlateFasteners,
} from '../dist/index.js';

function hole(id, occ, dia, x, y, zTop, zBot, opts = {}) {
  return {
    holeId: id,
    occurrenceId: occ,
    diameterMM: dia,
    entryPointMM: [x, y, zTop],
    exitPointMM: [opts.exitX ?? x, opts.exitY ?? y, zBot],
    axis: opts.axis ?? [0, 0, 1],
    ...(opts.occupied ? { occupiedByInstanceId: opts.occupied } : {}),
  };
}

test('#1311: 5-hole two-plate assembly separates 2 ready, 1 occupied, 1 misaligned, 1 unsupported-spec and keeps positions invariant when unchecking a row', () => {
  const plateAHoles = [
    hole('h1', 'plate_top', 5.5, 15, 15, 12, 6),                          // empty aligned M5 -> READY
    hole('h2', 'plate_top', 5.5, 45, 15, 12, 6),                          // empty aligned M5 -> READY
    hole('h3', 'plate_top', 5.5, 75, 15, 12, 6, { occupied: 'bolt_0' }),  // already occupied -> OCCUPIED
    hole('h4', 'plate_top', 5.5, 15, 40, 12, 6),                          // misaligned by 0.6 mm -> MISALIGNED
    hole('h5', 'plate_top', 7.3, 45, 40, 12, 6),                          // non-standard Ø7.3 -> UNSUPPORTED-SPEC
  ];
  const plateBHoles = [
    hole('b1', 'plate_bottom', 5.5, 15, 15, 6, 0),
    hole('b2', 'plate_bottom', 5.5, 45, 15, 6, 0),
    hole('b3', 'plate_bottom', 5.5, 75, 15, 6, 0),
    hole('b4', 'plate_bottom', 5.5, 15.6, 40, 6, 0),                      // offset 0.6 mm (> 0.05 mm tol)
    hole('b5', 'plate_bottom', 7.3, 45, 40, 6, 0),
  ];

  const preview = buildTwoPlateBatchFastenerPreview({
    scopeId: 'plate_top::plate_bottom',
    plateAOccurrenceId: 'plate_top',
    plateBOccurrenceId: 'plate_bottom',
    plateAHoles,
    plateBHoles,
    sourceRevisionKey: 'rev-1',
  });

  assert.equal(preview.readyCount, 2);
  assert.equal(preview.occupiedCount, 1);
  assert.equal(preview.misalignedCount, 1);
  assert.equal(preview.unsupportedSpecCount, 1);
  assert.equal(preview.ambiguousCount, 0);

  const byHole = Object.fromEntries(preview.rows.map(r => [r.holeAId, r]));
  assert.equal(byHole.h1.status, 'ready');
  assert.equal(byHole.h2.status, 'ready');
  assert.equal(byHole.h3.status, 'occupied');
  assert.equal(byHole.h4.status, 'misaligned');
  assert.equal(byHole.h5.status, 'unsupported-spec');
  assert.equal(byHole.h1.recommendedSize, 'M5');

  // Unchecking h2 leaves h1's position and axis 100% invariant.
  const both = selectApprovedTwoPlateFasteners(preview, [byHole.h1.rowId, byHole.h2.rowId]);
  const onlyFirst = selectApprovedTwoPlateFasteners(preview, [byHole.h1.rowId]);
  assert.equal(both.length, 2);
  assert.equal(onlyFirst.length, 1);
  assert.deepEqual(onlyFirst[0].placementOriginMM, both[0].placementOriginMM);
  assert.deepEqual(onlyFirst[0].placementAxis, both[0].placementAxis);
});

test('#1311 / #1320 QA: rejects 0.05° tilted hole sharing exact 0 mm entry point and marks contested 2-to-1 hole ownership ambiguous', () => {
  // (1) Exact 0 mm entry match at (20, 20, 12), but tilted by 0.05° across the clamping stack!
  const tiltRad = (0.05 * Math.PI) / 180;
  const tiltedAxis = [Math.sin(tiltRad), 0, Math.cos(tiltRad)];
  const exitShiftX = 12 * Math.tan(tiltRad);

  const tiltedPreview = buildTwoPlateBatchFastenerPreview({
    scopeId: 'tilt-check',
    plateAOccurrenceId: 'plate_top',
    plateBOccurrenceId: 'plate_bottom',
    plateAHoles: [hole('h_tilt', 'plate_top', 5.5, 20, 20, 12, 6)],
    plateBHoles: [hole('b_tilt', 'plate_bottom', 5.5, 20, 20, 12, 0, { exitX: 20 + exitShiftX, axis: tiltedAxis })],
    sourceRevisionKey: 'rev-tilt',
  });
  assert.equal(tiltedPreview.readyCount, 0, '0.05° tilted hole must NOT pass as ready');
  assert.equal(tiltedPreview.misalignedCount, 1);
  assert.equal(tiltedPreview.rows[0].status, 'misaligned');
  assert.ok((tiltedPreview.rows[0].angleErrorDeg ?? 0) >= 0.049);

  // (2) Contested 1-to-1 ownership: two holes in plate A within search radius of the SAME hole in plate B -> BOTH marked ambiguous!
  const contestedPreview = buildTwoPlateBatchFastenerPreview({
    scopeId: 'contested-check',
    plateAOccurrenceId: 'plate_top',
    plateBOccurrenceId: 'plate_bottom',
    plateAHoles: [
      hole('h_left', 'plate_top', 5.5, 19.6, 20, 12, 6),
      hole('h_right', 'plate_top', 5.5, 20.4, 20, 12, 6),
    ],
    plateBHoles: [
      hole('b_shared', 'plate_bottom', 5.5, 20.0, 20, 6, 0),
    ],
    sourceRevisionKey: 'rev-contested',
  });
  assert.equal(contestedPreview.readyCount, 0, 'contested hole must NEVER be assigned to two fasteners');
  assert.equal(contestedPreview.ambiguousCount, 2);
  assert.ok(contestedPreview.rows.every(r => r.status === 'ambiguous'));
});
