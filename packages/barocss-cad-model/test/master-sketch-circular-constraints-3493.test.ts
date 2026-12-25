import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyCircularSketchPattern,
  bindMasterSketchFeature,
  bindMasterSketchFeatureAtPoints,
  CIRCULAR_PATTERN_MAX_COUNT,
  computeCircularPatternAngles,
  computePiercePointsOnPlane,
  createMasterSketch,
  cubicBezierEndCurvature,
  evaluateMasterSketchFeatures,
  offsetPlane,
  rotatePointAround,
  solveEverydayConstraints,
  updateMasterSketchShapes,
  validateCircularPattern,
  withIds,
  xyPlane,
  type SketchShape,
} from '../src/sketch';

test('#3493 circular sketch pattern: 360° bolt circle, partial arc, skip-instances, and refusals', () => {
  const seed: SketchShape = { kind: 'circle', c: [20, 0], r: 3 };
  const tagged = withIds([seed]);
  const seedId = tagged[0].ids![0];

  // 1. Full 360° equal-spaced 6-hole bolt pattern
  const full = applyCircularSketchPattern(tagged, {
    id: 'bolt_circle',
    seedIds: [seedId],
    center: [0, 0],
    count: 6,
    totalAngleDeg: 360,
    equalSpacing: true,
  });
  assert.equal(full.ok, true);
  if (!full.ok) return;
  assert.equal(full.instances.length, 5);
  assert.deepEqual(full.anglesDeg, [60, 120, 180, 240, 300]);
  assert.equal(full.shapes.length, 6);

  // Every generated circle lies on radius 20mm and has a unique fresh ID
  const seenIds = new Set<string>([seedId]);
  for (const inst of full.instances) {
    assert.equal(inst.shape.kind, 'circle');
    if (inst.shape.kind !== 'circle') continue;
    const dist = Math.hypot(inst.shape.c[0], inst.shape.c[1]);
    assert.ok(Math.abs(dist - 20) < 1e-9, `expected radius 20, got ${dist}`);
    assert.equal(inst.shape.r, 3);
    const id = inst.shape.ids?.[0];
    assert.ok(id && !seenIds.has(id), `expected unique fresh id, got ${String(id)}`);
    seenIds.add(id!);
  }

  // 2. Partial arc equal spacing (180°, count 4 -> 60°, 120°, 180°) & clockwise step
  const partialAngles = computeCircularPatternAngles({
    seedIds: [seedId],
    center: [0, 0],
    count: 4,
    totalAngleDeg: 180,
    equalSpacing: true,
  });
  assert.deepEqual(partialAngles, [60, 120, 180]);

  const cwStepAngles = computeCircularPatternAngles({
    seedIds: [seedId],
    center: [0, 0],
    count: 4,
    stepAngleDeg: 30,
    equalSpacing: false,
    clockwise: true,
  });
  assert.deepEqual(cwStepAngles, [-30, -60, -90]);

  // 3. Skip instances [2, 4] leaves ordinals [1, 3, 5]
  const skipped = applyCircularSketchPattern(tagged, {
    seedIds: [seedId],
    center: [0, 0],
    count: 6,
    skipOrdinals: [2, 4],
  });
  assert.equal(skipped.ok, true);
  if (!skipped.ok) return;
  assert.deepEqual(skipped.skippedOrdinals, [2, 4]);
  assert.deepEqual(
    skipped.instances.map((i) => i.ordinal),
    [1, 3, 5],
  );

  // 4. Rotated rectangle converts to exact closed 4-vertex polygon
  const rectTagged = withIds([{ kind: 'rectangle', a: [10, 0], b: [20, 4] }]);
  const rectPat = applyCircularSketchPattern(rectTagged, {
    seedIds: [rectTagged[0].ids![0]],
    center: [0, 0],
    count: 4,
  });
  assert.equal(rectPat.ok, true);
  if (!rectPat.ok) return;
  const copy90 = rectPat.instances[0].shape;
  assert.equal(copy90.kind, 'polygon');
  if (copy90.kind === 'polygon') {
    assert.equal(copy90.closed, true);
    assert.equal(copy90.points.length, 4);
    // Corner (10, 0) rotated 90° CCW -> (0, 10)
    assert.ok(Math.hypot(copy90.points[0][0] - 0, copy90.points[0][1] - 10) < 1e-9);
  }

  // 5. Explainable refusals
  const badCount = applyCircularSketchPattern(tagged, {
    seedIds: [seedId],
    center: [0, 0],
    count: 1,
  });
  assert.equal(badCount.ok, false);
  if (!badCount.ok) assert.equal(badCount.code, 'INVALID_COUNT');

  const badAllSkip = applyCircularSketchPattern(tagged, {
    seedIds: [seedId],
    center: [0, 0],
    count: 3,
    skipOrdinals: [1, 2],
  });
  assert.equal(badAllSkip.ok, false);
  if (!badAllSkip.ok) assert.equal(badAllSkip.code, 'ALL_SKIPPED');

  const badSeed = applyCircularSketchPattern(tagged, {
    seedIds: ['missing_id'],
    center: [0, 0],
    count: 4,
  });
  assert.equal(badSeed.ok, false);
  if (!badSeed.ok) assert.equal(badSeed.code, 'NO_SEEDS');
});

test('#3493 everyday constraints: Symmetry, Midpoint, Pierce (3D segment & circle), and G2 curvature', () => {
  const plane = xyPlane();

  // 1. Symmetry across vertical centerline x = 10 + Midpoint on oblique segment
  const symMidRes = solveEverydayConstraints(
    plane,
    {
      points: [
        { id: 'ax0', x: 10, y: 0, fixed: true },
        { id: 'ax1', x: 10, y: 20, fixed: true },
        { id: 'pL', x: 4, y: 8, fixed: true },
        { id: 'pR', x: 19, y: 12 }, // free: should move to (16, 8)
        { id: 'm0', x: 0, y: 0, fixed: true },
        { id: 'm1', x: 20, y: 10, fixed: true },
        { id: 'pMid', x: 3, y: 1 }, // free: should move to (10, 5)
      ],
      lines: [
        { id: 'axis', startPointId: 'ax0', endPointId: 'ax1' },
        { id: 'seg', startPointId: 'm0', endPointId: 'm1' },
      ],
      constraints: [],
    },
    [
      { id: 'c_sym', kind: 'symmetry', pointA: 'pL', pointB: 'pR', axisLineId: 'axis' },
      { id: 'c_mid', kind: 'midpoint', pointId: 'pMid', lineId: 'seg' },
    ],
  );
  assert.equal(symMidRes.ok, true);
  if (!symMidRes.ok) return;
  assert.equal(symMidRes.solved.converged, true);
  const pR = symMidRes.solved.points.find((p) => p.id === 'pR')!;
  const pMid = symMidRes.solved.points.find((p) => p.id === 'pMid')!;
  assert.ok(Math.hypot(pR.x - 16, pR.y - 8) < 1e-6, `expected pR=(16,8), got (${pR.x},${pR.y})`);
  assert.ok(Math.hypot(pMid.x - 10, pMid.y - 5) < 1e-6, `expected pMid=(10,5), got (${pMid.x},${pMid.y})`);

  // 2. Pierce: 3D segment crossing offset XY plane z = 5 at (7, -3, 5)
  const z5Plane = offsetPlane(xyPlane(), 5);
  const pierceSegRes = solveEverydayConstraints(
    z5Plane,
    {
      points: [{ id: 'pPierce', x: 0, y: 0 }],
      constraints: [],
    },
    [
      {
        id: 'c_pierce',
        kind: 'pierce',
        pointId: 'pPierce',
        curve: { kind: 'segment3d', a: [7, -3, 0], b: [7, -3, 10] },
      },
    ],
  );
  assert.equal(pierceSegRes.ok, true);
  if (!pierceSegRes.ok) return;
  assert.equal(pierceSegRes.solved.converged, true);
  assert.ok(Math.hypot(pierceSegRes.pierceHits.c_pierce.local[0] - 7, pierceSegRes.pierceHits.c_pierce.local[1] + 3) < 1e-6);
  const pPierce = pierceSegRes.solved.points.find((p) => p.id === 'pPierce')!;
  assert.ok(Math.hypot(pPierce.x - 7, pPierce.y + 3) < 1e-6);

  // 3. Pierce: 3D circle in XZ plane (center (0,0,0), normal (0,1,0), R=10) piercing XY plane at (-10,0) and (+10,0)
  const circlePierce = computePiercePointsOnPlane(
    xyPlane(),
    { kind: 'circle3d', center: [0, 0, 0], normal: [0, 1, 0], radius: 10 },
    [9, 0],
  );
  assert.equal(circlePierce.ok, true);
  if (circlePierce.ok) {
    assert.equal(circlePierce.hits.length, 2);
    assert.ok(Math.hypot(circlePierce.selected.local[0] - 10, circlePierce.selected.local[1]) < 1e-6);
  }

  // 4. Pierce refusals: coplanar, parallel, miss
  const coplanar = computePiercePointsOnPlane(xyPlane(), {
    kind: 'segment3d',
    a: [0, 0, 0],
    b: [10, 0, 0],
  });
  assert.equal(coplanar.ok, false);
  if (!coplanar.ok) assert.equal(coplanar.code, 'COPLANAR');

  const parallel = computePiercePointsOnPlane(xyPlane(), {
    kind: 'segment3d',
    a: [0, 0, 5],
    b: [10, 0, 5],
  });
  assert.equal(parallel.ok, false);
  if (!parallel.ok) assert.equal(parallel.code, 'PARALLEL_NO_HIT');

  const miss = computePiercePointsOnPlane(xyPlane(), {
    kind: 'segment3d',
    a: [0, 0, 2],
    b: [0, 0, 8],
  });
  assert.equal(miss.ok, false);
  if (!miss.ok) assert.equal(miss.code, 'NO_INTERSECTION');

  // 5. G2 Equal Curvature: circular arc (R=20) joined to cubic Bezier spline at (0, 0)
  const g2ArcRes = solveEverydayConstraints(
    plane,
    {
      points: [
        { id: 'ac', x: 0, y: 20, fixed: true },
        { id: 'as', x: -20, y: 20, fixed: true },
        { id: 'ae', x: 0, y: 0, fixed: true },
        { id: 'p0', x: 0, y: 0, fixed: true },
        { id: 'p1', x: 6, y: 1 }, // free handle 1
        { id: 'p2', x: 12, y: 5 }, // free handle 2
        { id: 'p3', x: 20, y: 12, fixed: true },
      ],
      arcs: [{ id: 'arc1', centerPointId: 'ac', startPointId: 'as', endPointId: 'ae', radius: 20, fixedRadius: true }],
      splines: [{ id: 'sp1', controlPointIds: ['p0', 'p1', 'p2', 'p3'] }],
      constraints: [],
    },
    [{ id: 'c_g2_arc', kind: 'g2-arc-spline', arcId: 'arc1', splineId: 'sp1', end: 'start', sign: 1 }],
  );
  assert.equal(g2ArcRes.ok, true);
  if (!g2ArcRes.ok) return;
  assert.equal(g2ArcRes.solved.converged, true);
  const ptOf = (id: string): [number, number] => {
    const p = g2ArcRes.solved.points.find((q) => q.id === id)!;
    return [p.x, p.y];
  };
  const kappa = cubicBezierEndCurvature(ptOf('p0'), ptOf('p1'), ptOf('p2'), ptOf('p3'), 'start');
  assert.ok(Math.abs(kappa - 1 / 20) < 1e-4, `expected G2 curvature 0.05, got ${kappa}`);
});

test('#3493 shared master-sketch multi-region selective extrude/cut & parametric propagation', () => {
  // Overlapping master sketch: 40x20 outer rectangle split at x=15, with a circular hole at (30,10, r=4)
  const initialShapes: SketchShape[] = withIds([
    { kind: 'rectangle', a: [0, 0], b: [40, 20] },
    { kind: 'polygon', points: [[15, 0], [15, 20]], closed: false },
    { kind: 'circle', c: [30, 10], r: 4 },
  ]);

  const created = createMasterSketch('master_housing', xyPlane(), initialShapes);
  assert.equal(created.regions.length, 3);

  // Bind 3 distinct downstream features to separate contours of the same master sketch
  const b1 = bindMasterSketchFeatureAtPoints(
    created.document,
    { featureId: 'extrude_left_boss', kind: 'extrude', depth: 12, label: 'Left Flange' },
    [[7, 10]],
  );
  assert.equal(b1.ok, true);
  if (!b1.ok) return;

  const b2 = bindMasterSketchFeatureAtPoints(
    b1.document,
    { featureId: 'extrude_right_boss', kind: 'extrude', depth: 25, label: 'Right Housing' },
    [[20, 10]],
  );
  assert.equal(b2.ok, true);
  if (!b2.ok) return;

  const b3 = bindMasterSketchFeatureAtPoints(
    b2.document,
    { featureId: 'cut_center_bore', kind: 'cut', depth: 25, label: 'Center Bore' },
    [[30, 10]],
  );
  assert.equal(b3.ok, true);
  if (!b3.ok) return;

  const eval1 = evaluateMasterSketchFeatures(b3.document);
  assert.equal(eval1.allResolved, true);
  assert.equal(eval1.features.length, 3);

  const fLeft = eval1.features.find((f) => f.featureId === 'extrude_left_boss')!;
  const fRight = eval1.features.find((f) => f.featureId === 'extrude_right_boss')!;
  const fHole = eval1.features.find((f) => f.featureId === 'cut_center_bore')!;
  assert.equal(fLeft.ok, true);
  assert.equal(fRight.ok, true);
  assert.equal(fHole.ok, true);
  if (!fLeft.ok || !fRight.ok || !fHole.ok) return;

  const holeArea = Math.PI * 16;
  assert.ok(Math.abs(fLeft.totalArea - 300) < 1e-2, `expected 300, got ${fLeft.totalArea}`);
  assert.ok(Math.abs(fRight.totalArea - (500 - holeArea)) < 1e-2, `expected ${500 - holeArea}, got ${fRight.totalArea}`);
  assert.ok(Math.abs(fHole.totalArea - holeArea) < 1e-2, `expected ${holeArea}, got ${fHole.totalArea}`);
  assert.equal(fRight.node.holes?.length, 1);

  // Edit the master sketch: move dividing line from x=15 to x=20 while keeping identical entity IDs
  const editedShapes: SketchShape[] = initialShapes.map((s) =>
    s.kind === 'polygon' && !s.closed
      ? { ...s, points: [[20, 0], [20, 20]] as [number, number][] }
      : s,
  );
  const updatedDoc = updateMasterSketchShapes(b3.document, editedShapes);
  const eval2 = evaluateMasterSketchFeatures(updatedDoc);
  assert.equal(eval2.allResolved, true);

  const fLeft2 = eval2.features.find((f) => f.featureId === 'extrude_left_boss')!;
  const fRight2 = eval2.features.find((f) => f.featureId === 'extrude_right_boss')!;
  assert.equal(fLeft2.ok, true);
  assert.equal(fRight2.ok, true);
  if (fLeft2.ok && fRight2.ok) {
    assert.ok(Math.abs(fLeft2.totalArea - 400) < 1e-2, `expected 400 after edit, got ${fLeft2.totalArea}`);
    assert.ok(Math.abs(fRight2.totalArea - (400 - holeArea)) < 1e-2, `expected ${400 - holeArea}, got ${fRight2.totalArea}`);
  }

  // Binding a non-existent region reports explicit missingRegionIds diagnostic
  const badBind = bindMasterSketchFeature(updatedDoc, {
    featureId: 'broken_feature',
    kind: 'extrude',
    regionIds: ['reg[nonexistent]'],
    depth: 10,
  });
  assert.equal(badBind.ok, true);
  if (badBind.ok) {
    const eval3 = evaluateMasterSketchFeatures(badBind.document);
    assert.equal(eval3.allResolved, false);
    const broken = eval3.features.find((f) => f.featureId === 'broken_feature')!;
    assert.equal(broken.ok, false);
    if (!broken.ok) {
      assert.deepEqual(broken.missingRegionIds, ['reg[nonexistent]']);
    }
  }
});

test('#5478 circular pattern helpers reject non-finite (NaN/Infinity/-Infinity) inputs', () => {
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    assert.throws(() => rotatePointAround([bad, 0], [0, 0], Math.PI / 2), RangeError);
    assert.throws(() => rotatePointAround([10, bad], [0, 0], Math.PI / 2), RangeError);
    assert.throws(() => rotatePointAround([10, 0], [bad, 0], Math.PI / 2), RangeError);
    assert.throws(() => rotatePointAround([10, 0], [0, bad], Math.PI / 2), RangeError);
    assert.throws(() => rotatePointAround([10, 0], [0, 0], bad), RangeError);

    assert.throws(
      () => computeCircularPatternAngles({ seedIds: ['e1'], center: [bad, 0], count: 4, totalAngleDeg: 360 }),
      RangeError,
    );
    assert.throws(
      () => computeCircularPatternAngles({ seedIds: ['e1'], center: [0, bad], count: 4, totalAngleDeg: 360 }),
      RangeError,
    );
    assert.throws(
      () => computeCircularPatternAngles({ seedIds: ['e1'], center: [0, 0], count: bad, totalAngleDeg: 360 }),
      RangeError,
    );
    assert.throws(
      () => computeCircularPatternAngles({ seedIds: ['e1'], center: [0, 0], count: 4, totalAngleDeg: bad }),
      RangeError,
    );
    assert.throws(
      () => computeCircularPatternAngles({ seedIds: ['e1'], center: [0, 0], count: 4, equalSpacing: false, stepAngleDeg: bad }),
      RangeError,
    );
  }
});

test('#5359 circularPattern enforces upper bound on count and strict (0, 360] totalAngleDeg', () => {
  const seed: SketchShape = { kind: 'circle', c: [30, 0], r: 5, ids: ['e1'] };

  // Unbounded count must be refused
  const huge = validateCircularPattern([seed], { seedIds: ['e1'], center: [0, 0], count: 1_000_000 });
  assert.equal(huge?.code, 'INVALID_COUNT');
  const overMax = validateCircularPattern([seed], { seedIds: ['e1'], center: [0, 0], count: CIRCULAR_PATTERN_MAX_COUNT + 1 });
  assert.equal(overMax?.code, 'INVALID_COUNT');
  assert.throws(
    () => computeCircularPatternAngles({ seedIds: ['e1'], center: [0, 0], count: 1_000_000 }),
    RangeError,
  );
  assert.throws(
    () => computeCircularPatternAngles({ seedIds: ['e1'], center: [0, 0], count: CIRCULAR_PATTERN_MAX_COUNT + 1 }),
    RangeError,
  );
  // Exact max boundary is accepted
  assert.equal(
    validateCircularPattern([seed], { seedIds: ['e1'], center: [0, 0], count: CIRCULAR_PATTERN_MAX_COUNT }),
    null,
  );

  // Negative, zero, and >360 totalAngleDeg must be refused
  for (const badAngle of [-360, -180, -0.01, 0, 360.1, Number.NaN, Number.POSITIVE_INFINITY]) {
    const err = validateCircularPattern([seed], {
      seedIds: ['e1'],
      center: [0, 0],
      count: 4,
      totalAngleDeg: badAngle,
    });
    assert.equal(err?.code, 'INVALID_ANGLE', `expected INVALID_ANGLE for totalAngleDeg=${String(badAngle)}`);
  }

  // Clockwise direction uses clockwise: true with positive totalAngleDeg in (0, 360]
  assert.equal(
    validateCircularPattern([seed], { seedIds: ['e1'], center: [0, 0], count: 4, totalAngleDeg: 180, clockwise: true }),
    null,
  );
});
