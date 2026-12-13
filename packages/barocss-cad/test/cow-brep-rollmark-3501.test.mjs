import test from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';

import {
  buildBrep,
  createSharedGeometryArena,
  allocateArenaFaceTessellation,
  createCowBrepSnapshot,
  commitCowBrepDelta,
  materializeBrepFromCow,
  createCowRollmarkTimeline,
  commitRollmark,
  undoRollmark,
  redoRollmark,
  scrubToRollmark,
  diffRollmarks,
  measureCowMemoryProfile,
  exportArenaTransferDescriptor,
  attachSharedGeometryArena,
} from '../dist/index.js';

function makePlaneSurface(zOffset, xOffset = 0) {
  return {
    degreeU: 1,
    degreeV: 1,
    knotsU: [0, 0, 1, 1],
    knotsV: [0, 0, 1, 1],
    controlPoints: [
      [
        [xOffset, 0, zOffset],
        [xOffset, 10, zOffset],
      ],
      [
        [xOffset + 10, 0, zOffset],
        [xOffset + 10, 10, zOffset],
      ],
    ],
    weights: [
      [1, 1],
      [1, 1],
    ],
  };
}

function makeLineCurve(p0, p1) {
  return {
    degree: 1,
    knots: [0, 0, 1, 1],
    controlPoints: [p0, p1],
    weights: [1, 1],
  };
}

function makeMultiFaceBrep(faceCount) {
  const vertices = [];
  const edges = [];
  const faces = [];
  for (let i = 0; i < faceCount; i++) {
    const x0 = i * 12;
    const x1 = x0 + 10;
    const v0 = `v_${i}_0`;
    const v1 = `v_${i}_1`;
    const v2 = `v_${i}_2`;
    const v3 = `v_${i}_3`;
    const p0 = [x0, 0, 0];
    const p1 = [x1, 0, 0];
    const p2 = [x1, 10, 0];
    const p3 = [x0, 10, 0];
    vertices.push(
      { id: v0, point: p0 },
      { id: v1, point: p1 },
      { id: v2, point: p2 },
      { id: v3, point: p3 },
    );
    const e0 = `e_${i}_0`;
    const e1 = `e_${i}_1`;
    const e2 = `e_${i}_2`;
    const e3 = `e_${i}_3`;
    edges.push(
      { id: e0, curve: makeLineCurve(p0, p1), vertices: [v0, v1] },
      { id: e1, curve: makeLineCurve(p1, p2), vertices: [v1, v2] },
      { id: e2, curve: makeLineCurve(p2, p3), vertices: [v2, v3] },
      { id: e3, curve: makeLineCurve(p3, p0), vertices: [v3, v0] },
    );
    faces.push({
      id: `f_${i}`,
      surface: makePlaneSurface(0, x0),
      sense: 'forward',
      loops: [
        {
          kind: 'outer',
          uses: [
            { edge: e0, sense: 'forward' },
            { edge: e1, sense: 'forward' },
            { edge: e2, sense: 'forward' },
            { edge: e3, sense: 'forward' },
          ],
        },
      ],
    });
  }
  return buildBrep({
    source: { family: 'cow_test', id: 'base_60' },
    vertices,
    edges,
    bodies: [
      {
        id: 'body_0',
        kind: 'sheet',
        shells: [{ id: 'shell_0', closed: false, faces }],
      },
    ],
  });
}

test('CoW structural sharing preserves zero-copy references and reduces memory > 60% across 25 rollmarks (#3501)', () => {
  const faceCount = 60;
  const baseBrep = makeMultiFaceBrep(faceCount);
  const arena = createSharedGeometryArena(4 * 1024 * 1024, 'arena_60');

  const initialTess = baseBrep.faces.map((f, idx) =>
    allocateArenaFaceTessellation(
      arena,
      f.id,
      [idx * 12, 0, 0, idx * 12 + 10, 0, 0, idx * 12 + 10, 10, 0, idx * 12, 10, 0],
      [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
      [0, 1, 2, 0, 2, 3],
    ),
  );

  let timeline = createCowRollmarkTimeline(baseBrep, {
    id: 'tl_60',
    rootFeatureId: 'base_sketch',
    rootLabel: 'Base 60-Face Sheet',
    tessellationHandles: initialTess,
  });

  const rootSnap = timeline.rollmarks[0].snapshot;

  for (let step = 1; step <= 25; step++) {
    const targetIdx = step % faceCount;
    const faceId = baseBrep.faces[targetIdx].id;
    const prevFace = timeline.rollmarks[timeline.cursor].snapshot.faces.get(faceId);
    const updatedFace = {
      ...prevFace,
      surface: makePlaneSurface(step * 0.5, targetIdx * 12),
    };
    const updatedTess = allocateArenaFaceTessellation(
      arena,
      faceId,
      [targetIdx * 12, 0, step * 0.5, targetIdx * 12 + 10, 0, step * 0.5, targetIdx * 12 + 10, 10, step * 0.5],
      [0, 0, 1, 0, 0, 1, 0, 0, 1],
      [0, 1, 2],
    );
    timeline = commitRollmark(timeline, {
      featureId: `feat_${step}`,
      label: `Offset Face ${faceId}`,
      upsertFaces: [updatedFace],
      upsertTessellation: [updatedTess],
    });
  }

  assert.equal(timeline.rollmarks.length, 26);
  assert.equal(timeline.cursor, 25);

  const f50Id = baseBrep.faces[50].id;
  const f1Id = baseBrep.faces[1].id;
  const latestSnap = timeline.rollmarks[timeline.cursor].snapshot;
  assert.equal(latestSnap.faces.get(f50Id), rootSnap.faces.get(f50Id));
  assert.equal(latestSnap.tessellation.get(f50Id), rootSnap.tessellation.get(f50Id));
  assert.equal(latestSnap.edges, rootSnap.edges);
  assert.notEqual(latestSnap.faces.get(f1Id), rootSnap.faces.get(f1Id));

  const materialized = materializeBrepFromCow(latestSnap);
  assert.equal(materialized.faces.length, faceCount);
  assert.equal(materialized.faces.find((f) => f.id === f50Id), rootSnap.faces.get(f50Id));

  const profile = measureCowMemoryProfile(timeline);
  assert.equal(profile.rollmarkCount, 26);
  assert.equal(profile.logicalFaceInstances, 60 * 26);
  assert.equal(profile.uniqueFaceReferences, 60 + 25);
  assert.ok(
    profile.memoryReductionPercent > 60,
    `expected > 60% memory reduction, got ${profile.memoryReductionPercent.toFixed(2)}%`,
  );
});

test('O(1) undo, redo, scrubToRollmark (< 0.1 ms/scrub), diffRollmarks, and branching (#3501)', () => {
  const baseBrep = makeMultiFaceBrep(20);
  let tl = createCowRollmarkTimeline(baseBrep, { id: 'tl_perf' });

  for (let i = 1; i <= 20; i++) {
    const faceId = baseBrep.faces[i - 1].id;
    const prev = tl.rollmarks[tl.cursor].snapshot.faces.get(faceId);
    tl = commitRollmark(tl, {
      featureId: `step_${i}`,
      upsertFaces: [{ ...prev, surface: makePlaneSurface(i, (i - 1) * 12) }],
    });
  }

  const t0 = performance.now();
  let cur = tl;
  for (let i = 0; i < 1000; i++) {
    cur = scrubToRollmark(cur, i % 21);
  }
  const avgMs = (performance.now() - t0) / 1000;
  assert.ok(avgMs < 0.1, `expected < 0.1 ms per scrub, got ${avgMs.toFixed(5)} ms`);

  const at5 = scrubToRollmark(tl, 'step_5');
  assert.equal(at5.cursor, 5);
  const at4 = undoRollmark(at5);
  assert.equal(at4.cursor, 4);
  const backAt5 = redoRollmark(at4);
  assert.equal(backAt5.cursor, 5);

  const diff = diffRollmarks(tl, 0, 5);
  assert.equal(diff.fromVersion, 0);
  assert.equal(diff.toVersion, 5);
  assert.equal(diff.modifiedFaceIds.length, 5);
  assert.equal(diff.unchangedSharedFaceIds.length, 15);
  assert.equal(diff.addedFaceIds.length, 0);
  assert.equal(diff.removedFaceIds.length, 0);
  assert.equal(diff.unchangedSharedEdgeIds.length, baseBrep.edges.length);

  const f18Id = baseBrep.faces[18].id;
  const f19Id = baseBrep.faces[19].id;
  const f19 = at5.rollmarks[5].snapshot.faces.get(f19Id);
  const branched = commitRollmark(at5, {
    featureId: 'branch_edit',
    removeFaceIds: [f18Id],
    upsertFaces: [{ ...f19, surface: makePlaneSurface(99, 19 * 12) }],
  });
  assert.equal(branched.rollmarks.length, 7);
  assert.equal(branched.cursor, 6);
  const bDiff = diffRollmarks(branched, 5, 6);
  assert.deepEqual(bDiff.removedFaceIds, [f18Id]);
  assert.deepEqual(bDiff.modifiedFaceIds, [f19Id]);
});

test('SharedGeometryArena provides 16-byte aligned zero-copy Worker transfer (#3501)', () => {
  const baseBrep = makeMultiFaceBrep(2);
  const f0Id = baseBrep.faces[0].id;
  const f1Id = baseBrep.faces[1].id;
  const arena = createSharedGeometryArena(65536, 'worker_arena');

  const h0 = allocateArenaFaceTessellation(
    arena,
    f0Id,
    [0, 0, 0, 10, 0, 0, 10, 10, 0],
    [0, 0, 1, 0, 0, 1, 0, 0, 1],
    [0, 1, 2],
  );
  const h1 = allocateArenaFaceTessellation(
    arena,
    f1Id,
    [12, 0, 2, 22, 0, 2, 22, 10, 2],
    [0, 0, 1, 0, 0, 1, 0, 0, 1],
    [0, 1, 2],
  );

  assert.equal(arena.isSharedMemory, typeof SharedArrayBuffer === 'function');
  assert.equal(arena.allocationCount, 2);
  assert.equal(h0.positionByteOffset % 16, 0);
  assert.equal(h0.normalByteOffset % 16, 0);
  assert.equal(h0.indexByteOffset % 16, 0);
  assert.equal(h1.positionByteOffset % 16, 0);

  const snap = createCowBrepSnapshot(baseBrep, [h0, h1]);
  const snap2 = commitCowBrepDelta(snap, {
    featureId: 'noop_delta',
  });
  assert.equal(snap2.tessellation, snap.tessellation);

  const descriptor = exportArenaTransferDescriptor(arena, snap2);
  assert.equal(descriptor.arenaId, 'worker_arena');
  assert.equal(descriptor.buffer, arena.buffer);
  assert.equal(descriptor.faceHandles.length, 2);

  const workerViews = attachSharedGeometryArena(descriptor);
  const w1 = workerViews.get(f1Id);
  assert.ok(w1);
  assert.equal(w1.positions.buffer, arena.buffer);
  assert.equal(w1.normals.buffer, arena.buffer);
  assert.equal(w1.indices.buffer, arena.buffer);
  assert.deepEqual([...w1.positions], [12, 0, 2, 22, 0, 2, 22, 10, 2]);
  assert.deepEqual([...w1.indices], [0, 1, 2]);
});

test('CoW rollmark and arena APIs reject invalid inputs with [INVALID_INPUT] (#3501)', () => {
  assert.throws(() => createSharedGeometryArena(64), /\[INVALID_INPUT\]/);

  const arena = createSharedGeometryArena(512, 'small_arena');
  assert.throws(
    () => allocateArenaFaceTessellation(arena, 'bad', [0, 1], [0, 1], [0, 1, 2]),
    /\[INVALID_INPUT\]/,
  );

  const baseBrep = makeMultiFaceBrep(1);
  const tl = createCowRollmarkTimeline(baseBrep);
  assert.throws(() => scrubToRollmark(tl, 99), /\[INVALID_INPUT\]/);
  assert.throws(() => scrubToRollmark(tl, 'nonexistent_feat'), /\[INVALID_INPUT\]/);
  assert.throws(() => diffRollmarks(tl, 0, 5), /\[INVALID_INPUT\]/);
});
