import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';
import { emptyDoc, withNode, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc } from '../src/engine/evaluate';
import {
  applyRigidBlockTransform,
  circleHoleLoop,
  groupSketchCirclesAsRigidBlock,
  previewRigidBlockTransform,
  ungroupSketchRigidBlock,
} from '../src/sketch';

const PLATE_AREA = 60 * 40 - 3 * Math.PI * 2 * 2; // 2400 - 12π ≈ 2362.300888 mm²
const THICKNESS = 8;
const EXPECTED_VOLUME = PLATE_AREA * THICKNESS; // ≈ 18898.407105 mm³

function makePlateWithThreeHoles(): StudioDoc {
  const circles = [
    { c: [10, 10] as [number, number], r: 2 },
    { c: [28, 10] as [number, number], r: 2 },
    { c: [10, 20] as [number, number], r: 2 },
  ];
  let doc = emptyDoc();
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'polygon',
    plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
    points: [[0, 0], [60, 0], [60, 40], [0, 40]],
    holes: circles.map(c => circleHoleLoop(c.c[0], c.c[1], c.r)),
    outline: {
      points: [[0, 0], [60, 0], [60, 40], [0, 40]],
      circles,
    },
  });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: THICKNESS });
  return doc;
}

test('#1533 Studio end-to-end: 60x40 plate + 3 Ø4 holes grouped, Preview/Cancel/Apply (+7,+3,+90°), native 3D B-Rep, .bcad reopen + second move, reflection refusal & atomic ungroup', async () => {
  const baseDoc = makePlateWithThreeHoles();
  const baseEval = evaluateDoc(baseDoc, 1);
  assert.ok(baseEval.ok, baseEval.ok ? '' : baseEval.error.detail);
  assert.equal(baseEval.bodies.length, 1);
  assert.ok(Math.abs((baseEval.bodies[0].volume ?? 0) - EXPECTED_VOLUME) < 1e-2, `base volume ${baseEval.bodies[0].volume} vs ${EXPECTED_VOLUME}`);

  // Group all three Ø4 holes into a persisted rigid sketch block.
  const grouped = groupSketchCirclesAsRigidBlock(baseDoc, 0, [0, 1, 2], {
    blockId: 'bolt-triad',
    circleIds: ['A', 'B', 'C'],
  });
  assert.equal(grouped.ok, true);
  if (!grouped.ok) return;
  assert.equal(grouped.dof.remainingDof, 3);
  const groupedBeforeJson = JSON.stringify(grouped.doc);

  // Preview (+7, +3, +90°) does NOT mutate grouped.doc (Cancel contract).
  const preview = previewRigidBlockTransform(grouped.doc, 0, 'bolt-triad', {
    deltaX: 7,
    deltaY: 3,
    deltaRotationDeg: 90,
  });
  assert.equal(preview.ok, true);
  if (!preview.ok) return;
  assert.equal(JSON.stringify(grouped.doc), groupedBeforeJson, 'Preview/Cancel must leave original document byte-identical');
  assert.deepEqual(
    preview.centersAfter.map(c => [c.id, Number(c.center[0].toFixed(6)), Number(c.center[1].toFixed(6)), c.radius]),
    [['A', 17, 13, 2], ['B', 17, 31, 2], ['C', 7, 13, 2]],
  );
  assert.equal(preview.verification.determinant, 1);
  assert.ok(Math.abs(preview.evaluated.signedDoubleAreaMM2 - 180) < 1e-9);

  // Apply (+7, +3, +90°) and verify native 3D through-cut B-Rep preserves stationary 60x40 plate & exact volume.
  const applied = applyRigidBlockTransform(grouped.doc, 0, 'bolt-triad', {
    deltaX: 7,
    deltaY: 3,
    deltaRotationDeg: 90,
  });
  assert.equal(applied.ok, true);
  if (!applied.ok) return;
  const movedEval = evaluateDoc(applied.previewDoc, 2);
  assert.ok(movedEval.ok, movedEval.ok ? '' : movedEval.error.detail);
  assert.ok(Math.abs((movedEval.bodies[0].volume ?? 0) - EXPECTED_VOLUME) < 1e-2, `moved volume ${movedEval.bodies[0].volume} vs ${EXPECTED_VOLUME}`);

  // Fresh .bcad save + reopen, then perform a second rigid move (+5, +2, 0°) -> (22,15), (22,33), (12,15).
  const opened = await readStudioFile(encodeStudioFile(applied.previewDoc));
  assert.ok('doc' in opened, `reopen failed: ${JSON.stringify(opened)}`);
  const secondMove = applyRigidBlockTransform(opened.doc, 0, 'bolt-triad', {
    deltaX: 5,
    deltaY: 2,
    deltaRotationDeg: 0,
  });
  assert.equal(secondMove.ok, true);
  if (!secondMove.ok) return;
  assert.deepEqual(
    secondMove.centersAfter.map(c => [c.id, Number(c.center[0].toFixed(6)), Number(c.center[1].toFixed(6))]),
    [['A', 22, 15], ['B', 22, 33], ['C', 12, 15]],
  );
  const secondEval = evaluateDoc(secondMove.previewDoc, 3);
  assert.ok(secondEval.ok, secondEval.ok ? '' : secondEval.error.detail);
  assert.ok(Math.abs((secondEval.bodies[0].volume ?? 0) - EXPECTED_VOLUME) < 1e-2);

  // Independent reflection control: demanding reflected C=(27,13) with A=(17,13) & B=(17,31) refuses atomically.
  const reflectRefusal = applyRigidBlockTransform(applied.previewDoc, 0, 'bolt-triad', {
    deltaX: 0,
    deltaY: 0,
    deltaRotationDeg: 0,
    extraAttachments: [
      { id: 'ext_A', entityId: 'A', kind: 'point-coincident', targetX: 17, targetY: 13 },
      { id: 'ext_B', entityId: 'B', kind: 'point-coincident', targetX: 17, targetY: 31 },
      { id: 'ext_C_ref', entityId: 'C', kind: 'point-coincident', targetX: 27, targetY: 13 },
    ],
  });
  assert.equal(reflectRefusal.ok, false);
  if (!reflectRefusal.ok) assert.equal(reflectRefusal.code, 'RIGID_BLOCK_REFLECTION_CONFLICT');

  // Out-of-plate move refuses atomically.
  const outRefusal = applyRigidBlockTransform(applied.previewDoc, 0, 'bolt-triad', {
    deltaX: 50,
    deltaY: 0,
    deltaRotationDeg: 0,
  });
  assert.equal(outRefusal.ok, false);
  if (!outRefusal.ok) assert.equal(outRefusal.code, 'RIGID_BLOCK_OUTSIDE_PLATE');

  // Conflicting ungroup refuses atomically leaving block intact; clean ungroup restores all 6 internal constraint IDs.
  const badUngroup = ungroupSketchRigidBlock(applied.previewDoc, 0, 'bolt-triad', [
    { id: 'bolt-triad:dist:A:B', kind: 'distance', entities: ['A', 'B'], value: 18 },
  ]);
  assert.equal(badUngroup.ok, false);
  assert.equal(badUngroup.doc, applied.previewDoc);

  const okUngroup = ungroupSketchRigidBlock(applied.previewDoc, 0, 'bolt-triad');
  assert.equal(okUngroup.ok, true);
  if (okUngroup.ok) {
    assert.equal(okUngroup.restoredConstraintIds.length, 6);
    assert.ok(okUngroup.restoredConstraintIds.includes('bolt-triad:dist:A:B'));
  }
});

test('#5478 circleHoleLoop rejects non-finite coordinates and non-positive or non-finite radii', () => {
  const valid = circleHoleLoop(10, 20, 3);
  assert.deepEqual(valid, [{ kind: 'arc', start: [13, 20], center: [10, 20], direction: 'ccw' }]);

  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    assert.throws(() => circleHoleLoop(bad, 20, 3), RangeError);
    assert.throws(() => circleHoleLoop(10, bad, 3), RangeError);
    assert.throws(() => circleHoleLoop(10, 20, bad), RangeError);
  }
  assert.throws(() => circleHoleLoop(10, 20, 0), RangeError);
  assert.throws(() => circleHoleLoop(10, 20, -5), RangeError);
});
