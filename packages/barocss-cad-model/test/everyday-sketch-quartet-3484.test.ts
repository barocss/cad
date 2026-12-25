// #3484: Everyday Sketch Quartet — Extend-to-Next, Associative Mirror,
// Project/Convert 3D Face & Edge, Copy/Paste, and Construction (`X`) Toggle.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  convertEntitiesIntoSketch,
  copySketchEntities,
  extendToNext,
  mirrorSketchShapes,
  pasteSketchEntities,
  previewExtendToNext,
  project3DEdgeToSketch,
  project3DFaceToSketch,
  recomputeAssociativeMirror,
  reflectPointAcrossAxis,
  standardPlane,
  toggleConstructionEntities,
  withIds,
  xyPlane,
  type SketchShape,
} from '../src/sketch';

test('#3484 Extend-to-Next extends open line start, end, and both ends to boundary walls', () => {
  const shapes: SketchShape[] = withIds([
    { kind: 'polygon', points: [[0, -10], [0, 30]], closed: false }, // left wall x=0
    { kind: 'polygon', points: [[40, -10], [40, 30]], closed: false }, // right wall x=40
    { kind: 'polygon', points: [[10, 10], [25, 10]], closed: false }, // middle horizontal line
  ]);

  const preview = previewExtendToNext(shapes, 2, 'end');
  assert.ok(preview && preview.length === 2);
  assert.ok(Math.abs(preview[1][0] - 40) < 1e-5 && Math.abs(preview[1][1] - 10) < 1e-5);

  const extBoth = extendToNext(shapes, { shapeIndex: 2, end: 'both' });
  assert.ok(!('error' in extBoth), `expected success, got ${'error' in extBoth ? extBoth.error : ''}`);
  assert.deepEqual(extBoth.extendedEnds, ['start', 'end']);
  const extended = extBoth.shapes[2];
  assert.equal(extended.kind, 'polygon');
  assert.ok(Math.abs(extended.points[0][0] - 0) < 1e-5);
  assert.ok(Math.abs(extended.points[extended.points.length - 1][0] - 40) < 1e-5);

  // Refusal on closed rectangle
  const rectOnly: SketchShape[] = [{ kind: 'rectangle', a: [0, 0], b: [20, 10] }];
  const bad = extendToNext(rectOnly, { shapeIndex: 0, end: 'end' });
  assert.ok('error' in bad);
});

test('#3484 Associative Mirror reflects shapes, negates arc bulges, and recomputes preserving IDs', () => {
  const shapes: SketchShape[] = withIds([
    { kind: 'rectangle', a: [10, 5], b: [30, 25] },
    { kind: 'circle', c: [20, 15], r: 4 },
    { kind: 'polygon', points: [[10, 0], [30, 0], [30, 10]], bulges: [0.5, 0, 0], closed: false },
  ]);
  const axis = { a: [50, 0] as [number, number], b: [50, 100] as [number, number] };

  const res = mirrorSketchShapes(shapes, { axis, shapeIndices: [0, 1, 2], copy: true });
  assert.ok(!('error' in res));
  assert.equal(res.shapes.length, 6);
  assert.deepEqual(res.mirroredIndices, [3, 4, 5]);
  assert.equal(res.relations.length, 3);

  const mCircle = res.shapes[4];
  assert.equal(mCircle.kind, 'circle');
  assert.ok(Math.abs(mCircle.c[0] - 80) < 1e-6 && Math.abs(mCircle.c[1] - 15) < 1e-6);
  assert.equal(mCircle.r, 4);

  const mPoly = res.shapes[5];
  assert.equal(mPoly.kind, 'polygon');
  assert.equal(mPoly.bulges?.[0], -0.5, 'reflected arc bulge must negate');

  // Ensure fresh non-colliding IDs
  const srcIds = new Set(res.shapes.slice(0, 3).flatMap(s => s.ids ?? []));
  const dstIds = res.shapes.slice(3).flatMap(s => s.ids ?? []);
  assert.ok(dstIds.length > 0);
  for (const id of dstIds) assert.ok(!srcIds.has(id), `mirrored id ${id} collided with source`);

  // Associative recompute after moving source circle
  const edited = res.shapes.map((s, i) => (i === 1 && s.kind === 'circle' ? { ...s, c: [15, 22] as [number, number], r: 6 } : s));
  const updated = recomputeAssociativeMirror(edited, res.relations[1]);
  assert.ok(!('error' in updated));
  const updatedCircle = updated.shapes[4];
  assert.equal(updatedCircle.kind, 'circle');
  assert.ok(Math.abs(updatedCircle.c[0] - 85) < 1e-6 && Math.abs(updatedCircle.c[1] - 22) < 1e-6);
  assert.equal(updatedCircle.r, 6);
  assert.deepEqual(updatedCircle.ids, res.shapes[4].ids, 'associative recompute must preserve mirrored IDs');

  // Oblique axis converts rectangle to exact 4-point polygon
  const oblique = mirrorSketchShapes(
    [{ kind: 'rectangle', a: [0, 0], b: [10, 5] }],
    { axis: { a: [0, 0], b: [2, 1] }, copy: true },
  );
  assert.ok(!('error' in oblique));
  assert.equal(oblique.shapes[1].kind, 'polygon');
  assert.equal(oblique.shapes[1].points.length, 4);

  // Degenerate zero-length axis refusal
  const zeroAxis = mirrorSketchShapes(shapes, { axis: { a: [5, 5], b: [5, 5] } });
  assert.ok('error' in zeroAxis);
  const unchanged = reflectPointAcrossAxis([3, 4], { a: [5, 5], b: [5, 5] });
  assert.deepEqual(unchanged, [3, 4]);
});

test('#3484 Project 3D Face/Edge projects loops, analytic parallel circles, and prunes edge-on segments', () => {
  const plane = xyPlane(10);
  const faceResult = project3DFaceToSketch(
    {
      outerLoop: [[0, 0, 25], [40, 0, 25], [40, 20, 25], [0, 20, 25]],
      innerLoops: [
        [[10, 5, 25], [20, 5, 25], [20, 15, 25], [10, 15, 25]],
        [[5, 5, 0], [5, 5, 10], [5, 5, 20]], // degenerate vertical edge-on loop
      ],
    },
    plane,
    { construction: true },
  );
  assert.equal(faceResult.projectedLoopCount, 2);
  assert.equal(faceResult.skippedDegenerateCount, 1);
  assert.equal(faceResult.shapes[0].construction, true);

  // Analytic parallel 3D circle stays an exact 2D circle
  const circ = project3DEdgeToSketch(
    { kind: 'circle', center: [15, 10, 30], normal: [0, 0, 1], radius: 7.5 },
    plane,
  );
  assert.ok(circ && circ.kind === 'circle');
  assert.ok(Math.abs(circ.c[0] - 15) < 1e-6 && Math.abs(circ.c[1] - 10) < 1e-6);
  assert.equal(circ.r, 7.5);

  // Tilted 3D circle projects onto XZ plane as a closed polygon
  const tilted = project3DEdgeToSketch(
    { kind: 'circle', center: [0, 0, 0], normal: [0, 1, 1], radius: 10 },
    standardPlane('xz'),
    { circleSegments: 24 },
  );
  assert.ok(tilted && tilted.kind === 'polygon' && tilted.closed);
  assert.equal(tilted.points.length, 24);

  // Edge-on segment perpendicular to XY plane returns null
  const verticalSeg = project3DEdgeToSketch(
    { kind: 'segment', start: [5, 5, 0], end: [5, 5, 20] },
    plane,
  );
  assert.equal(verticalSeg, null);

  // Merge projected entities with fresh IDs
  const existing: SketchShape[] = withIds([{ kind: 'circle', c: [0, 0], r: 2 }]);
  const merged = convertEntitiesIntoSketch(existing, [...faceResult.shapes, circ]);
  assert.equal(merged.length, 4);
  const allIds = merged.flatMap(s => s.ids ?? []);
  assert.equal(new Set(allIds).size, allIds.length, 'all merged entity IDs must be unique');
});

test('#3484 Copy/Paste translates entities with fresh IDs and X toggle flips construction cleanly', () => {
  const initial: SketchShape[] = withIds([
    { kind: 'rectangle', a: [0, 0], b: [20, 10] },
    { kind: 'polygon', points: [[0, 20], [20, 20], [20, 30]], bulges: [0.25, 0, 0], closed: false },
  ]);

  const clip = copySketchEntities(initial, [0, 1]);
  assert.equal(clip.version, 1);
  assert.equal(clip.shapes.length, 2);
  assert.ok(Math.abs(clip.anchor[0] - 10) < 1e-6 && Math.abs(clip.anchor[1] - 15) < 1e-6);

  const pastedOffset = pasteSketchEntities(initial, clip, { offset: [30, 15] });
  assert.equal(pastedOffset.shapes.length, 4);
  assert.deepEqual(pastedOffset.pastedIndices, [2, 3]);
  const pRect = pastedOffset.shapes[2];
  assert.equal(pRect.kind, 'rectangle');
  assert.deepEqual(pRect.a, [30, 15]);
  assert.deepEqual(pRect.b, [50, 25]);
  const allIds = pastedOffset.shapes.flatMap(s => s.ids ?? []);
  assert.equal(new Set(allIds).size, allIds.length, 'pasted IDs must never collide');

  const pastedAnchor = pasteSketchEntities(initial, clip, { targetAnchor: [100, 100] });
  const aRect = pastedAnchor.shapes[2];
  assert.equal(aRect.kind, 'rectangle');
  assert.deepEqual(aRect.a, [90, 85]);

  // X construction toggle: mixed/profile -> all construction -> all profile
  const t1 = toggleConstructionEntities(pastedOffset.shapes, [0, 2]);
  assert.equal(t1.constructionCount, 2);
  assert.equal(t1.shapes[0].construction, true);
  assert.equal(t1.shapes[2].construction, true);
  assert.equal(t1.shapes[1].construction, undefined);

  const t2 = toggleConstructionEntities(t1.shapes, [0, 2]);
  assert.equal(t2.constructionCount, 0);
  assert.equal(t2.profileCount, 4);
  assert.equal(t2.shapes[0].construction, undefined);
});

test('#5340 project3DEdgeToSketch returns null for non-finite segment, polyline, and circle inputs', () => {
  const plane = standardPlane('xy');

  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    assert.equal(
      project3DEdgeToSketch({ kind: 'segment', start: [bad, 0, 0], end: [10, 0, 0] }, plane),
      null,
      `segment with start[0]=${String(bad)} must return null`,
    );
    assert.equal(
      project3DEdgeToSketch({ kind: 'segment', start: [0, 0, 0], end: [10, bad, 0] }, plane),
      null,
      `segment with end[1]=${String(bad)} must return null`,
    );
    assert.equal(
      project3DEdgeToSketch({ kind: 'polyline', points: [[0, 0, 0], [bad, 5, 0], [10, 0, 0]], closed: true }, plane),
      null,
      `closed polyline with non-finite point=${String(bad)} must return null`,
    );
    assert.equal(
      project3DEdgeToSketch({ kind: 'circle', center: [bad, 0, 0], normal: [0, 0, 1], radius: 5 }, plane),
      null,
      `circle with non-finite center=${String(bad)} must return null`,
    );
    assert.equal(
      project3DEdgeToSketch({ kind: 'circle', center: [0, 0, 0], normal: [0, 0, bad], radius: 5 }, plane),
      null,
      `circle with non-finite normal=${String(bad)} must return null`,
    );
    assert.equal(
      project3DEdgeToSketch({ kind: 'circle', center: [0, 0, 0], normal: [0, 0, 1], radius: bad }, plane),
      null,
      `circle with non-finite radius=${String(bad)} must return null`,
    );
  }

  // Zero normal circle and invalid tolerance must also return null
  assert.equal(
    project3DEdgeToSketch({ kind: 'circle', center: [0, 0, 0], normal: [0, 0, 0], radius: 5 }, plane),
    null,
  );
  assert.equal(
    project3DEdgeToSketch({ kind: 'segment', start: [0, 0, 0], end: [10, 0, 0] }, plane, { deduplicateTolerance: Number.NaN }),
    null,
  );

  // project3DFaceToSketch skips non-finite loops cleanly while keeping valid loops
  const faceRes = project3DFaceToSketch(
    {
      outerLoop: [[0, 0, 0], [20, 0, 0], [20, 10, 0], [0, 10, 0]],
      innerLoops: [[[Number.NaN, 2, 0], [5, 2, 0], [5, 5, 0]]],
    },
    plane,
  );
  assert.equal(faceRes.projectedLoopCount, 1);
  assert.equal(faceRes.skippedDegenerateCount, 1);
});

test('#5400 mirrorSketchShapes preserves Polygon.rules/metadata and rejects ±Infinity axis endpoints', () => {
  const poly: SketchShape = {
    kind: 'polygon',
    points: [[10, 0], [30, 0], [30, 20]],
    closed: true,
    ids: ['p0', 'p1', 'p2'],
    rules: [{ kind: 'equal', a: 0, b: 1 }, { kind: 'fix', point: 0, at: [10, 0] }],
    expressions: { len0: 'W' },
    dimHints: { len0: 'W' },
    pendingParams: { W: { value: 20, expr: null } },
  };
  const res = mirrorSketchShapes([poly], {
    axis: { a: [0, 0], b: [0, 100] },
    shapeIndices: [0],
    copy: true,
  });
  assert.ok(!('error' in res), 'error' in res ? res.error : '');
  const mirrored = res.shapes[1];
  assert.equal(mirrored.kind, 'polygon');
  assert.deepEqual(mirrored.rules, [{ kind: 'equal', a: 0, b: 1 }, { kind: 'fix', point: 0, at: [-10, 0] }]);
  assert.deepEqual(mirrored.expressions, { len0: 'W' });
  assert.deepEqual(mirrored.dimHints, { len0: 'W' });
  assert.deepEqual(mirrored.pendingParams, { W: { value: 20, expr: null } });

  // Non-finite axis endpoints (±Infinity, NaN, and finite-difference overflow) must return { error }
  const circle: SketchShape = { kind: 'circle', c: [10, 0], r: 5, ids: ['c0'] };
  for (const axis of [
    { a: [0, 0] as [number, number], b: [Number.POSITIVE_INFINITY, 0] as [number, number] },
    { a: [Number.NEGATIVE_INFINITY, 0] as [number, number], b: [0, 0] as [number, number] },
    { a: [0, Number.NaN] as [number, number], b: [10, 0] as [number, number] },
    { a: [-1e308, 0] as [number, number], b: [1e308, 0] as [number, number] },
  ]) {
    const errRes = mirrorSketchShapes([circle], { axis, shapeIndices: [0], copy: true });
    assert.ok('error' in errRes, `expected error for axis=${JSON.stringify(axis)}`);
  }
});

test('#5408 pasteSketchEntities refuses NaN/Infinity offset and targetAnchor without emitting non-finite coordinates', () => {
  const rect: SketchShape = { kind: 'rectangle', a: [0, 0], b: [10, 10] };
  const clip = copySketchEntities([rect], [0]);

  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    const rOffsetX = pasteSketchEntities([rect], clip, { offset: [bad, 5] });
    assert.equal(rOffsetX.shapes.length, 1);
    assert.deepEqual(rOffsetX.pastedIndices, []);

    const rOffsetY = pasteSketchEntities([rect], clip, { offset: [5, bad] });
    assert.equal(rOffsetY.shapes.length, 1);
    assert.deepEqual(rOffsetY.pastedIndices, []);

    const rAnchorX = pasteSketchEntities([rect], clip, { targetAnchor: [bad, 10] });
    assert.equal(rAnchorX.shapes.length, 1);
    assert.deepEqual(rAnchorX.pastedIndices, []);

    const rAnchorY = pasteSketchEntities([rect], clip, { targetAnchor: [10, bad] });
    assert.equal(rAnchorY.shapes.length, 1);
    assert.deepEqual(rAnchorY.pastedIndices, []);
  }
});
