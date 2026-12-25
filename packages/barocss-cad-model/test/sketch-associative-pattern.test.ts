// Associative 2D Sketch Pattern subsystem tests (`@barocss/cad-model/sketch`).
// Covers linear 1D/2D grids, circular polar patterns (rotateInstances true/false, partial arcs,
// explicit stepAngleDeg, skipIndices), all 7 sketch shape kinds (including 2-vertex curved loops
// and Polygon.beziers), constraint/ellipse/hv preservation, chained topological sync, source
// deletion cleanup, cycle rejection, non-finite input refusal, zero input mutation, and
// end-to-end 3D extrusion volume verification after associative source edits.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  checkOutput,
  evaluateCadPart,
  massPropertiesOf,
  outputOf,
} from '@barocss/cad';
import { checkNode } from '../src/chat/features';
import { emptyDoc, withNode, type SketchNode } from '../src/doc';
import { evaluateDoc, toPartDocument } from '../src/engine';
import { safeParseCoreModelNode } from '../src/schema';
import {
  associativePatternInstanceId,
  createAssociativeSketchPattern,
  deleteAssociativeSketchPattern,
  explodeAssociativeSketchPattern,
  profileOf,
  syncAssociativeSketchPatterns,
  translateSketchShape,
  updateAssociativeSketchPattern,
  withIds,
  type SketchPatternGroup,
  type SketchShape,
} from '../src/sketch';
import { ellipseShape } from '../src/sketch/ellipse';

type Polygon = Extract<SketchShape, { kind: 'polygon' }>;

function expectClose(actual: number, expected: number, tol = 1e-6, label = ''): void {
  assert.ok(
    Math.abs(actual - expected) <= tol,
    `${label ? `${label}: ` : ''}expected ${expected} ± ${tol}, got ${actual}`,
  );
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value as Record<string, unknown>)) {
      deepFreeze(v);
    }
  }
  return value;
}

function assertAllCoordsFinite(shape: SketchShape, label: string): void {
  const checkPt = (p: readonly [number, number], ctx: string) => {
    assert.ok(
      Number.isFinite(p[0]) && Number.isFinite(p[1]),
      `${label} ${ctx} must be finite, got [${p[0]}, ${p[1]}]`,
    );
  };
  switch (shape.kind) {
    case 'rectangle':
      checkPt(shape.a, 'a');
      checkPt(shape.b, 'b');
      break;
    case 'circle':
      checkPt(shape.c, 'c');
      assert.ok(Number.isFinite(shape.r) && shape.r > 0, `${label} r must be > 0`);
      break;
    case 'slot':
      checkPt(shape.a, 'a');
      checkPt(shape.b, 'b');
      assert.ok(Number.isFinite(shape.r) && shape.r > 0, `${label} r must be > 0`);
      break;
    case 'polygon':
      shape.points.forEach((p, idx) => checkPt(p, `points[${idx}]`));
      shape.bulges?.forEach((b, idx) =>
        assert.ok(Number.isFinite(b), `${label} bulges[${idx}] must be finite`),
      );
      shape.beziers?.forEach((bz, idx) => {
        if (bz) {
          checkPt(bz.cp1, `beziers[${idx}].cp1`);
          checkPt(bz.cp2, `beziers[${idx}].cp2`);
        }
      });
      break;
    case 'bezier':
      shape.poles.forEach((p, idx) => checkPt(p, `poles[${idx}]`));
      break;
    case 'text':
      checkPt(shape.at, 'at');
      break;
    case 'equation-curve':
      break;
  }
}

// ---------------------------------------------------------------------------
// 1. Linear 1D & 2D Grid Associative Lifecycle
// ---------------------------------------------------------------------------

test('linear 1D & 2D associative patterns: create -> edit source -> sync -> update -> explode -> delete', () => {
  const initialShapes = withIds([
    { kind: 'rectangle', a: [0, 0], b: [100, 60] },
    { kind: 'circle', c: [15, 15], r: 3 },
  ]);
  const plateId = initialShapes[0].ids![0];
  const seedId = initialShapes[1].ids![0];

  // Create 2D grid: 3 columns (spacing 25 along 0°) × 2 rows (spacing 20 along 90°)
  const created = createAssociativeSketchPattern(initialShapes, [], {
    id: 'grid1',
    kind: 'linear',
    sourceShapeIds: [seedId],
    count1: 3,
    spacing1: 25,
    angle1Deg: 0,
    count2: 2,
    spacing2: 20,
    angle2Deg: 90,
  });
  assert.equal(created.ok, true);
  if (!created.ok) return;

  assert.equal(created.patternId, 'grid1');
  assert.equal(created.patterns.length, 1);
  // 2 initial shapes + (3*2 - 1) = 5 generated circles = 7 total shapes
  assert.equal(created.shapes.length, 7);
  assert.deepEqual(created.patterns[0].generatedShapeIds, [
    associativePatternInstanceId('grid1', 1, 0),
    associativePatternInstanceId('grid1', 2, 0),
    associativePatternInstanceId('grid1', 3, 0),
    associativePatternInstanceId('grid1', 4, 0),
    associativePatternInstanceId('grid1', 5, 0),
  ]);

  // Verify exact (i, j) positions for index = i * count2 + j
  const byId = new Map(created.shapes.map((s) => [s.ids![0], s]));
  const expectedCenters: Record<string, [number, number]> = {
    [associativePatternInstanceId('grid1', 1, 0)]: [15, 35], // (0, 1)
    [associativePatternInstanceId('grid1', 2, 0)]: [40, 15], // (1, 0)
    [associativePatternInstanceId('grid1', 3, 0)]: [40, 35], // (1, 1)
    [associativePatternInstanceId('grid1', 4, 0)]: [65, 15], // (2, 0)
    [associativePatternInstanceId('grid1', 5, 0)]: [65, 35], // (2, 1)
  };
  for (const [id, [ex, ey]] of Object.entries(expectedCenters)) {
    const c = byId.get(id);
    assert.ok(c && c.kind === 'circle', `expected circle ${id}`);
    expectClose(c.c[0], ex, 1e-9, `${id}.x`);
    expectClose(c.c[1], ey, 1e-9, `${id}.y`);
    expectClose(c.r, 3, 1e-9, `${id}.r`);
  }

  // Edit source circle: move center [15, 15] -> [20, 18] and change radius 3 -> 5
  const editedShapes = created.shapes.map((s) =>
    s.ids?.[0] === seedId && s.kind === 'circle'
      ? { ...s, c: [20, 18] as [number, number], r: 5 }
      : s,
  );
  const synced = syncAssociativeSketchPatterns(editedShapes, created.patterns);
  assert.deepEqual(synced.prunedPatternIds, []);
  assert.equal(synced.shapes.length, 7);
  // Unrelated plate preserved verbatim with exact same ID
  assert.equal(synced.shapes[0].ids![0], plateId);
  const syncedById = new Map(synced.shapes.map((s) => [s.ids![0], s]));
  const inst5 = syncedById.get(associativePatternInstanceId('grid1', 5, 0));
  assert.ok(inst5 && inst5.kind === 'circle');
  expectClose(inst5.c[0], 20 + 50, 1e-9, 'synced inst5.x');
  expectClose(inst5.c[1], 18 + 20, 1e-9, 'synced inst5.y');
  expectClose(inst5.r, 5, 1e-9, 'synced inst5.r');

  // Update pattern: change spacing1 -> 30, skipIndices -> [1, 4], skewed angle1Deg -> 30°
  const updated = updateAssociativeSketchPattern(synced.shapes, synced.patterns, 'grid1', {
    spacing1: 30,
    angle1Deg: 30,
    skipIndices: [1, 4],
  });
  assert.equal(updated.ok, true);
  if (!updated.ok) return;
  // 5 slots minus 2 skipped = 3 generated instances (indices 2, 3, 5)
  assert.equal(updated.patterns[0].generatedShapeIds.length, 3);
  assert.deepEqual(updated.patterns[0].generatedShapeIds, [
    associativePatternInstanceId('grid1', 2, 0),
    associativePatternInstanceId('grid1', 3, 0),
    associativePatternInstanceId('grid1', 5, 0),
  ]);
  const updById = new Map(updated.shapes.map((s) => [s.ids![0], s]));
  const inst3 = updById.get(associativePatternInstanceId('grid1', 3, 0)); // (i=1, j=1)
  assert.ok(inst3 && inst3.kind === 'circle');
  expectClose(inst3.c[0], 20 + 30 * Math.cos(Math.PI / 6), 1e-9, 'skewed inst3.x');
  expectClose(inst3.c[1], 18 + 30 * Math.sin(Math.PI / 6) + 20, 1e-9, 'skewed inst3.y');

  // Explode pattern: keeps all 5 shapes independent, removes pattern metadata
  const exploded = explodeAssociativeSketchPattern(updated.shapes, updated.patterns, 'grid1');
  assert.equal(exploded.exploded, true);
  assert.equal(exploded.patterns.length, 0);
  assert.equal(exploded.shapes.length, updated.shapes.length);

  // Editing source after explode + sync leaves former instances untouched
  const postExplodeEdit = exploded.shapes.map((s) =>
    s.ids?.[0] === seedId && s.kind === 'circle' ? { ...s, r: 9 } : s,
  );
  const postExplodeSync = syncAssociativeSketchPatterns(postExplodeEdit, exploded.patterns);
  const formerInst3 = postExplodeSync.shapes.find(
    (s) => s.ids?.[0] === associativePatternInstanceId('grid1', 3, 0),
  );
  assert.ok(formerInst3 && formerInst3.kind === 'circle');
  expectClose(formerInst3.r, 5, 1e-9, 'exploded copy remains independent');

  // Delete pattern: deleteInstances = true removes generated copies, preserves source
  const delWithInstances = deleteAssociativeSketchPattern(updated.shapes, updated.patterns, 'grid1', true);
  assert.equal(delWithInstances.deleted, true);
  assert.equal(delWithInstances.patterns.length, 0);
  assert.equal(delWithInstances.shapes.length, 2);
  assert.ok(delWithInstances.shapes.some((s) => s.ids?.[0] === seedId));

  // Delete pattern: deleteInstances = false preserves generated copies
  const delMetaOnly = deleteAssociativeSketchPattern(updated.shapes, updated.patterns, 'grid1', false);
  assert.equal(delMetaOnly.deleted, true);
  assert.equal(delMetaOnly.patterns.length, 0);
  assert.equal(delMetaOnly.shapes.length, updated.shapes.length);
});

// ---------------------------------------------------------------------------
// 2. Circular Associative Patterns (Bolt Circle, rotateInstances, Partial Arc, Step Angle)
// ---------------------------------------------------------------------------

test('circular associative patterns: bolt circle, rotateInstances true/false, partial 180° arc, stepAngleDeg & skipIndices', () => {
  // Off-origin center [10, -5], bolt circle radius 20 -> seed circle at [30, -5]
  const baseShapes = withIds([
    { kind: 'circle', c: [30, -5], r: 3 },
    { kind: 'slot', a: [25, -5], b: [35, -5], r: 2 },
  ]);
  const circleId = baseShapes[0].ids![0];
  const slotId = baseShapes[1].ids![0];

  // 2a. Full-circle 6-bolt pattern with skipIndices: [3] (180° slot skipped)
  const boltRes = createAssociativeSketchPattern(baseShapes, [], {
    id: 'bolts',
    kind: 'circular',
    sourceShapeIds: [circleId],
    center: [10, -5],
    count: 6,
    totalAngleDeg: 360,
    equalSpacing: true,
    rotateInstances: true,
    skipIndices: [3],
  });
  assert.equal(boltRes.ok, true);
  if (!boltRes.ok) return;
  assert.equal(boltRes.patterns[0].generatedShapeIds.length, 4); // ordinals 1, 2, 4, 5
  const boltById = new Map(boltRes.shapes.map((s) => [s.ids![0], s]));
  // Ordinal 1 = 60° around [10, -5] at radius 20 -> [10 + 10, -5 + 10*sqrt(3)]
  const b1 = boltById.get(associativePatternInstanceId('bolts', 1, 0));
  assert.ok(b1 && b1.kind === 'circle');
  expectClose(b1.c[0], 20, 1e-9, 'bolt1.x');
  expectClose(b1.c[1], -5 + 20 * Math.sin(Math.PI / 3), 1e-9, 'bolt1.y');
  assert.equal(boltById.has(associativePatternInstanceId('bolts', 3, 0)), false);

  // 2b. Rotated slot (rotateInstances: true) vs Translated-only slot (rotateInstances: false)
  const rotSlot = createAssociativeSketchPattern(baseShapes, [], {
    id: 'slotRot',
    kind: 'circular',
    sourceShapeIds: [slotId],
    center: [10, -5],
    count: 4,
    totalAngleDeg: 360,
    rotateInstances: true,
  });
  assert.equal(rotSlot.ok, true);
  if (!rotSlot.ok) return;
  const s1Rot = rotSlot.shapes.find(
    (s) => s.ids?.[0] === associativePatternInstanceId('slotRot', 1, 0),
  );
  assert.ok(s1Rot && s1Rot.kind === 'slot');
  // 90° CCW around [10, -5]: a=[25,-5] -> [10, 10], b=[35,-5] -> [10, 20] (vertical slot!)
  expectClose(s1Rot.a[0], 10, 1e-9, 'rotated slot a.x');
  expectClose(s1Rot.a[1], 10, 1e-9, 'rotated slot a.y');
  expectClose(s1Rot.b[0], 10, 1e-9, 'rotated slot b.x');
  expectClose(s1Rot.b[1], 20, 1e-9, 'rotated slot b.y');

  // Switch rotateInstances -> false via updateAssociativeSketchPattern
  const transSlot = updateAssociativeSketchPattern(rotSlot.shapes, rotSlot.patterns, 'slotRot', {
    rotateInstances: false,
  });
  assert.equal(transSlot.ok, true);
  if (!transSlot.ok) return;
  const s1Trans = transSlot.shapes.find(
    (s) => s.ids?.[0] === associativePatternInstanceId('slotRot', 1, 0),
  );
  assert.ok(s1Trans && s1Trans.kind === 'slot');
  // Anchor [30, -5] rotated 90° around [10, -5] -> [10, 15], delta = [-20, +20] -> horizontal slot!
  expectClose(s1Trans.a[0], 5, 1e-9, 'translated slot a.x');
  expectClose(s1Trans.a[1], 15, 1e-9, 'translated slot a.y');
  expectClose(s1Trans.b[0], 15, 1e-9, 'translated slot b.x');
  expectClose(s1Trans.b[1], 15, 1e-9, 'translated slot b.y');

  // 2c. Partial arc 180° with count = 4 -> angles 60°, 120°, 180°
  const partialRes = createAssociativeSketchPattern(baseShapes, [], {
    id: 'arc180',
    kind: 'circular',
    sourceShapeIds: [circleId],
    center: [10, -5],
    count: 4,
    totalAngleDeg: 180,
    equalSpacing: true,
  });
  assert.equal(partialRes.ok, true);
  if (!partialRes.ok) return;
  const lastArc = partialRes.shapes.find(
    (s) => s.ids?.[0] === associativePatternInstanceId('arc180', 3, 0),
  );
  assert.ok(lastArc && lastArc.kind === 'circle');
  // 180° around [10, -5] from [30, -5] -> [-10, -5]
  expectClose(lastArc.c[0], -10, 1e-9, 'partial 180 last.x');
  expectClose(lastArc.c[1], -5, 1e-9, 'partial 180 last.y');

  // 2d. Explicit stepAngleDeg (equalSpacing: false, stepAngleDeg: -45, count: 3 -> -45°, -90°)
  const stepRes = createAssociativeSketchPattern(baseShapes, [], {
    id: 'stepCW',
    kind: 'circular',
    sourceShapeIds: [circleId],
    center: [10, -5],
    count: 3,
    equalSpacing: false,
    stepAngleDeg: -45,
  });
  assert.equal(stepRes.ok, true);
  if (!stepRes.ok) return;
  const step2 = stepRes.shapes.find(
    (s) => s.ids?.[0] === associativePatternInstanceId('stepCW', 2, 0),
  );
  assert.ok(step2 && step2.kind === 'circle');
  // -90° around [10, -5] from [30, -5] -> [10, -25]
  expectClose(step2.c[0], 10, 1e-9, 'stepCW -90 x');
  expectClose(step2.c[1], -25, 1e-9, 'stepCW -90 y');
});

// ---------------------------------------------------------------------------
// 3. Full 7-Shape Matrix + Constraints + Zero Input Mutation
// ---------------------------------------------------------------------------

test('all 7 sketch shape types transform cleanly under linear & circular patterns with zero input mutation', () => {
  const closedPolyWithConstraints: Polygon = {
    kind: 'polygon',
    points: [[20, 0], [35, 0], [35, 12], [20, 12]],
    closed: true,
    hv: { h: [0, 2], v: [1, 3] },
    rules: [
      { kind: 'fix', point: 0, at: [20, 0] },
      { kind: 'dx', a: 0, b: 1, value: 15 },
    ],
    lengths: { 0: 15 },
  };
  const twoVertexCurvedLoop: Polygon = {
    kind: 'polygon',
    points: [[20, 0], [34, 0]],
    bulges: [0.55, 0.55],
    closed: true,
  };
  const openPolyline: Polygon = {
    kind: 'polygon',
    points: [[20, 0], [30, 0], [40, 5]],
    bulges: [0, 0.4, 0],
    closed: false,
  };
  const cubicBezierPoly: Polygon = {
    kind: 'polygon',
    points: [[20, 0], [36, 0], [36, 12], [20, 12]],
    bulges: [0, 0, 0, 0],
    beziers: [{ cp1: [24, -10], cp2: [32, -10] }, null, null, null],
    closed: true,
  };
  const ellipsePoly: Polygon = ellipseShape({ center: [25, 0], rx: 8, ry: 4, angle: 15 });

  const matrixShapes = withIds([
    { kind: 'rectangle', a: [20, 0], b: [30, 8] },
    { kind: 'circle', c: [25, 0], r: 4 },
    { kind: 'slot', a: [20, 0], b: [30, 0], r: 3 },
    closedPolyWithConstraints,
    twoVertexCurvedLoop,
    openPolyline,
    cubicBezierPoly,
    { kind: 'bezier', poles: [[20, 0], [25, 10], [30, -10], [35, 0]] },
    ellipsePoly,
  ]);

  // Deep-freeze all inputs to prove zero mutation!
  const frozenShapes = deepFreeze(structuredClone(matrixShapes));
  const frozenPatterns = deepFreeze([] as SketchPatternGroup[]);
  const allIds = frozenShapes.map((s) => s.ids![0]);

  const linRes = createAssociativeSketchPattern(frozenShapes, frozenPatterns, {
    id: 'matLin',
    kind: 'linear',
    sourceShapeIds: allIds,
    count1: 2,
    spacing1: 50,
    angle1Deg: 0,
  });
  assert.equal(linRes.ok, true);
  if (!linRes.ok) return;
  assert.equal(linRes.shapes.length, frozenShapes.length * 2);
  for (const s of linRes.shapes) assertAllCoordsFinite(s, `linear ${s.ids?.[0]}`);

  // Verify Polygon.beziers translated cleanly
  const linBezier = linRes.shapes.find(
    (s) => s.ids?.[0] === associativePatternInstanceId('matLin', 1, 6),
  );
  assert.ok(linBezier && linBezier.kind === 'polygon' && linBezier.beziers?.[0]);
  expectClose(linBezier.beziers[0].cp1[0], 74, 1e-9, 'linear bezier cp1.x');
  expectClose(linBezier.beziers[0].cp1[1], -10, 1e-9, 'linear bezier cp1.y');

  // Verify 2-vertex curved loop preserved intact
  const linTwoVert = linRes.shapes.find(
    (s) => s.ids?.[0] === associativePatternInstanceId('matLin', 1, 4),
  );
  assert.ok(linTwoVert && linTwoVert.kind === 'polygon');
  assert.equal(linTwoVert.points.length, 2);
  assert.equal(linTwoVert.closed, true);
  assert.deepEqual(linTwoVert.bulges, [0.55, 0.55]);

  // Circular 90° pattern across all 9 shapes
  const circRes = createAssociativeSketchPattern(frozenShapes, frozenPatterns, {
    id: 'matCirc',
    kind: 'circular',
    sourceShapeIds: allIds,
    center: [0, 0],
    count: 4,
    totalAngleDeg: 360,
    rotateInstances: true,
  });
  assert.equal(circRes.ok, true);
  if (!circRes.ok) return;
  assert.equal(circRes.shapes.length, frozenShapes.length * 4);
  for (const s of circRes.shapes) assertAllCoordsFinite(s, `circular ${s.ids?.[0]}`);

  // At 90° CCW (instance 1):
  // - closedPoly hv swaps h <-> v and rules dx -> dy, fix.at [20,0] -> [0,20]
  const circPoly = circRes.shapes.find(
    (s) => s.ids?.[0] === associativePatternInstanceId('matCirc', 1, 3),
  );
  assert.ok(circPoly && circPoly.kind === 'polygon');
  assert.deepEqual(circPoly.hv, { h: [1, 3], v: [0, 2] });
  const fixRule = circPoly.rules?.find((r) => r.kind === 'fix');
  assert.ok(fixRule && fixRule.kind === 'fix');
  expectClose(fixRule.at[0], 0, 1e-9, '90° fix.at.x');
  expectClose(fixRule.at[1], 20, 1e-9, '90° fix.at.y');
  assert.ok(circPoly.rules?.some((r) => r.kind === 'dy'));

  // - cubicBezierPoly cp1 [24, -10] rotated 90° CCW around origin -> [10, 24]
  const circBezier = circRes.shapes.find(
    (s) => s.ids?.[0] === associativePatternInstanceId('matCirc', 1, 6),
  );
  assert.ok(circBezier && circBezier.kind === 'polygon' && circBezier.beziers?.[0]);
  expectClose(circBezier.beziers[0].cp1[0], 10, 1e-9, '90° bezier cp1.x');
  expectClose(circBezier.beziers[0].cp1[1], 24, 1e-9, '90° bezier cp1.y');

  // - ellipsePoly angle 15° + 90° = 105°
  const circEllipse = circRes.shapes.find(
    (s) => s.ids?.[0] === associativePatternInstanceId('matCirc', 1, 8),
  );
  assert.ok(circEllipse && circEllipse.kind === 'polygon' && circEllipse.ellipse);
  expectClose(circEllipse.ellipse.angle, 105, 1e-9, '90° ellipse.angle');

  // - 2-vertex curved loop preserved at 90°
  const circTwoVert = circRes.shapes.find(
    (s) => s.ids?.[0] === associativePatternInstanceId('matCirc', 1, 4),
  );
  assert.ok(circTwoVert && circTwoVert.kind === 'polygon');
  assert.equal(circTwoVert.points.length, 2);
  assert.deepEqual(circTwoVert.bulges, [0.55, 0.55]);
  expectClose(circTwoVert.points[0][0], 0, 1e-9);
  expectClose(circTwoVert.points[0][1], 20, 1e-9);

  // Confirm translateSketchShape ignores non-finite offsets safely without mutating
  assert.equal(translateSketchShape(frozenShapes[0], Number.NaN, 0), frozenShapes[0]);
});

// ---------------------------------------------------------------------------
// 4. Chained Topological Sync, Source Deletion, Cycle Rejection & Refusal Guards
// ---------------------------------------------------------------------------

test('chained topological sync, source deletion pruning, cycle rejection, and non-finite input refusal', () => {
  const base = withIds([
    { kind: 'circle', c: [20, 0], r: 2 },
    { kind: 'circle', c: [20, 5], r: 1.5 },
  ]);
  const c0 = base[0].ids![0];
  const c1 = base[1].ids![0];

  // Pattern 1: linear along +X (2 instances -> generates pat_p1_1_0 at [30, 0])
  const step1 = createAssociativeSketchPattern(base, [], {
    id: 'p1',
    kind: 'linear',
    sourceShapeIds: [c0],
    count1: 2,
    spacing1: 10,
  });
  assert.equal(step1.ok, true);
  if (!step1.ok) return;
  const p1GenId = step1.patterns[0].generatedShapeIds[0];

  // Pattern 2 (chained): circular around [0, 0] sourcing BOTH c0 AND p1's generated copy!
  const step2 = createAssociativeSketchPattern(step1.shapes, step1.patterns, {
    id: 'p2',
    kind: 'circular',
    sourceShapeIds: [c0, p1GenId],
    center: [0, 0],
    count: 2,
    totalAngleDeg: 180,
  });
  assert.equal(step2.ok, true);
  if (!step2.ok) return;
  assert.equal(step2.patterns.length, 2);

  // Edit c0 radius 2 -> 4: chained sync must update BOTH p1 AND p2!
  const edited = step2.shapes.map((s) =>
    s.ids?.[0] === c0 && s.kind === 'circle' ? { ...s, r: 4 } : s,
  );
  const synced = syncAssociativeSketchPatterns(edited, step2.patterns);
  const p2CopyOfP1 = synced.shapes.find(
    (s) => s.ids?.[0] === associativePatternInstanceId('p2', 1, 1),
  );
  assert.ok(p2CopyOfP1 && p2CopyOfP1.kind === 'circle');
  expectClose(p2CopyOfP1.c[0], -30, 1e-9, 'chained p2 copy x');
  expectClose(p2CopyOfP1.c[1], 0, 1e-9, 'chained p2 copy y');
  expectClose(p2CopyOfP1.r, 4, 1e-9, 'chained p2 copy updated radius');

  // Cycle rejection: updating p1 to reference p2's generated instance creates p1 -> p2 -> p1 cycle!
  const p2GenId = synced.patterns[1].generatedShapeIds[0];
  const cyclicUpdate = updateAssociativeSketchPattern(synced.shapes, synced.patterns, 'p1', {
    sourceShapeIds: [p2GenId],
  });
  assert.equal(cyclicUpdate.ok, false);
  if (!cyclicUpdate.ok) assert.equal(cyclicUpdate.code, 'CYCLE_DETECTED');

  // Direct self-cycle rejection: updating p1 to reference its own generated instance
  const selfCycle = updateAssociativeSketchPattern(synced.shapes, synced.patterns, 'p1', {
    sourceShapeIds: [p1GenId],
  });
  assert.equal(selfCycle.ok, false);
  if (!selfCycle.ok) assert.equal(selfCycle.code, 'CYCLE_DETECTED');

  // Corrupted cyclic pattern array passed directly to syncAssociativeSketchPatterns terminates safely
  const corruptedPatterns: SketchPatternGroup[] = [
    { ...synced.patterns[0], sourceShapeIds: [p2GenId] },
    { ...synced.patterns[1], sourceShapeIds: [p1GenId] },
  ];
  const safeSync = syncAssociativeSketchPatterns(synced.shapes, corruptedPatterns);
  assert.equal(safeSync.patterns.length, 0);
  assert.equal(safeSync.prunedPatternIds.length, 2);

  // Source deletion: deleting c0 prunes BOTH p1 and chained p2 and removes all orphaned generated shapes!
  const withoutC0 = synced.shapes.filter((s) => s.ids?.[0] !== c0);
  const pruned = syncAssociativeSketchPatterns(withoutC0, synced.patterns);
  assert.equal(pruned.patterns.length, 0);
  assert.deepEqual(pruned.prunedPatternIds.sort(), ['p1', 'p2']);
  assert.equal(pruned.shapes.length, 1);
  assert.equal(pruned.shapes[0].ids![0], c1);

  // Non-finite & out-of-bounds refusals
  const badCases: Array<{ label: string; res: ReturnType<typeof createAssociativeSketchPattern>; code: string }> = [
    {
      label: 'NaN spacing1',
      res: createAssociativeSketchPattern(base, [], {
        kind: 'linear',
        sourceShapeIds: [c0],
        count1: 3,
        spacing1: Number.NaN,
      }),
      code: 'INVALID_SPACING',
    },
    {
      label: 'Infinity angle1Deg',
      res: createAssociativeSketchPattern(base, [], {
        kind: 'linear',
        sourceShapeIds: [c0],
        count1: 3,
        spacing1: 10,
        angle1Deg: Number.POSITIVE_INFINITY,
      }),
      code: 'INVALID_ANGLE',
    },
    {
      label: 'count1 > 64',
      res: createAssociativeSketchPattern(base, [], {
        kind: 'linear',
        sourceShapeIds: [c0],
        count1: 65,
        spacing1: 10,
      }),
      code: 'INVALID_COUNT',
    },
    {
      label: 'count1=1 && count2=1',
      res: createAssociativeSketchPattern(base, [], {
        kind: 'linear',
        sourceShapeIds: [c0],
        count1: 1,
        spacing1: 10,
        count2: 1,
        spacing2: 10,
      }),
      code: 'INVALID_COUNT',
    },
    {
      label: 'circular NaN center',
      res: createAssociativeSketchPattern(base, [], {
        kind: 'circular',
        sourceShapeIds: [c0],
        center: [Number.NaN, 0],
        count: 4,
      }),
      code: 'INVALID_CENTER',
    },
    {
      label: 'circular totalAngleDeg = 0',
      res: createAssociativeSketchPattern(base, [], {
        kind: 'circular',
        sourceShapeIds: [c0],
        center: [0, 0],
        count: 4,
        totalAngleDeg: 0,
      }),
      code: 'INVALID_ANGLE',
    },
    {
      label: 'all skipped',
      res: createAssociativeSketchPattern(base, [], {
        kind: 'circular',
        sourceShapeIds: [c0],
        center: [0, 0],
        count: 3,
        skipIndices: [1, 2],
      }),
      code: 'ALL_SKIPPED',
    },
    {
      label: 'NaN skipIndices',
      res: createAssociativeSketchPattern(base, [], {
        kind: 'circular',
        sourceShapeIds: [c0],
        center: [0, 0],
        count: 3,
        skipIndices: [Number.NaN],
      }),
      code: 'INVALID_SKIP_INDICES',
    },
    {
      label: 'unknown sourceShapeId',
      res: createAssociativeSketchPattern(base, [], {
        kind: 'linear',
        sourceShapeIds: ['does_not_exist'],
        count1: 2,
        spacing1: 10,
      }),
      code: 'NO_SOURCES',
    },
    {
      label: 'duplicate pattern id',
      res: createAssociativeSketchPattern(step1.shapes, step1.patterns, {
        id: 'p1',
        kind: 'linear',
        sourceShapeIds: [c1],
        count1: 2,
        spacing1: 10,
      }),
      code: 'DUPLICATE_PATTERN_ID',
    },
  ];

  for (const tc of badCases) {
    assert.equal(tc.res.ok, false, `${tc.label} must fail`);
    if (!tc.res.ok) assert.equal(tc.res.code, tc.code, `${tc.label} refusal code`);
  }
});

// ---------------------------------------------------------------------------
// 5. End-to-End 3D Extrude Volume Verification After Associative Sync (r: 3 -> 5 mm)
// ---------------------------------------------------------------------------

test('end-to-end 3D extrude after syncAssociativeSketchPatterns reflects exact volume change when hole radius changes 3 -> 5 mm', () => {
  const plateW = 100;
  const plateH = 100;
  const extrudeH = 10;

  const initialShapes = withIds([
    { kind: 'rectangle', a: [0, 0], b: [plateW, plateH] },
    { kind: 'circle', c: [75, 50], r: 3 },
  ]);
  const holeSeedId = initialShapes[1].ids![0];

  // Create 4-hole bolt circle around plate center [50, 50]
  const pat = createAssociativeSketchPattern(initialShapes, [], {
    id: 'holes4',
    kind: 'circular',
    sourceShapeIds: [holeSeedId],
    center: [50, 50],
    count: 4,
    totalAngleDeg: 360,
    equalSpacing: true,
    rotateInstances: true,
  });
  assert.equal(pat.ok, true);
  if (!pat.ok) return;

  const extrudeVolume = (shapes: readonly SketchShape[], patterns: readonly SketchPatternGroup[]) => {
    const prof = profileOf([...shapes], {});
    assert.ok('node' in prof, `profileOf failed: ${JSON.stringify(prof)}`);
    const sketchNode: SketchNode = { ...prof.node, patterns } as SketchNode;
    let doc = withNode(emptyDoc(), sketchNode);
    doc = withNode(doc, { kind: 'extrude', sketch: 0, height: extrudeH });
    const ev = evaluateDoc(doc, 1);
    assert.equal(ev.ok, true, `evaluateDoc failed: ${JSON.stringify(!ev.ok && ev.error)}`);
    const evaluated = evaluateCadPart(toPartDocument(doc));
    const body = outputOf(evaluated, 'n1');
    assert.equal(checkOutput(body).valid, true, 'extruded B-Rep must pass strict validity');
    return massPropertiesOf(body).volume;
  };

  // Initial volume with 4 holes of radius 3 mm
  const volR3 = extrudeVolume(pat.shapes, pat.patterns);
  const expectedVolR3 = (plateW * plateH - 4 * Math.PI * 3 * 3) * extrudeH;
  expectClose(volR3, expectedVolR3, 1e-3, 'extrude volume with 4 × r=3mm holes');

  // Edit source hole radius 3 -> 5 mm and sync associative pattern
  const resizedShapes = pat.shapes.map((s) =>
    s.ids?.[0] === holeSeedId && s.kind === 'circle' ? { ...s, r: 5 } : s,
  );
  const synced = syncAssociativeSketchPatterns(resizedShapes, pat.patterns);
  assert.equal(synced.prunedPatternIds.length, 0);

  // Updated volume with 4 holes of radius 5 mm
  const volR5 = extrudeVolume(synced.shapes, synced.patterns);
  const expectedVolR5 = (plateW * plateH - 4 * Math.PI * 5 * 5) * extrudeH;
  expectClose(volR5, expectedVolR5, 1e-3, 'extrude volume with 4 × r=5mm holes');

  // Exact volume delta = 4 * pi * (5^2 - 3^2) * 10 = 640 * pi mm^3
  expectClose(volR3 - volR5, 4 * Math.PI * (25 - 9) * extrudeH, 1e-3, 'exact 3 -> 5 mm hole volume delta');
});

// ---------------------------------------------------------------------------
// 6. Critic Regression Guards: CoreModelNodeSchema/checkNode Parity & Prefix Collision
// ---------------------------------------------------------------------------

test('SketchNode.patterns is preserved by CoreModelNodeSchema and accepted by checkNode', () => {
  const shapes = withIds([
    { kind: 'rectangle', a: [0, 0], b: [100, 100] },
    { kind: 'circle', c: [75, 50], r: 3 },
  ]);
  const holeId = shapes[1].ids![0];

  const circ = createAssociativeSketchPattern(shapes, [], {
    id: 'bolts4',
    kind: 'circular',
    sourceShapeIds: [holeId],
    center: [50, 50],
    count: 4,
    totalAngleDeg: 360,
  });
  assert.equal(circ.ok, true);
  if (!circ.ok) return;

  const lin = createAssociativeSketchPattern(circ.shapes, circ.patterns, {
    id: 'row2',
    kind: 'linear',
    sourceShapeIds: [holeId],
    count1: 2,
    spacing1: 12,
    angle1Deg: 90,
  });
  assert.equal(lin.ok, true);
  if (!lin.ok) return;

  const sketchNode: SketchNode = {
    kind: 'sketch',
    profile: 'rectangle',
    min: [0, 0],
    max: [100, 100],
    patterns: lin.patterns,
  };

  const parsed = safeParseCoreModelNode(sketchNode);
  assert.equal(parsed.success, true, `safeParseCoreModelNode failed: ${!parsed.success ? parsed.error.message : ''}`);
  if (!parsed.success) return;
  const parsedSketch = parsed.data as SketchNode;
  assert.equal(parsedSketch.patterns?.length, 2, 'CoreModelNodeSchema must preserve SketchNode.patterns');
  assert.deepEqual(parsedSketch.patterns, lin.patterns);

  assert.equal(checkNode(sketchNode, [], {}), null, 'checkNode must accept SketchNode with patterns');
});

test('pattern ID underscore prefix collision: p1 does not misattribute exploded p1_2 instance (pat_p1_2_1_0)', () => {
  const base = withIds([
    { kind: 'circle', c: [0, 0], r: 4 },
  ]);
  const seedId = base[0].ids![0];

  // Create p1_2 -> generates pat_p1_2_1_0 at [20, 0], then explode p1_2 so pat_p1_2_1_0 is independent.
  const created = createAssociativeSketchPattern(base, [], {
    id: 'p1_2',
    kind: 'linear',
    sourceShapeIds: [seedId],
    count1: 2,
    spacing1: 20,
  });
  assert.equal(created.ok, true);
  if (!created.ok) return;

  const explodedId = associativePatternInstanceId('p1_2', 1, 0);
  assert.equal(explodedId, 'pat_p1_2_1_0');

  const exploded = explodeAssociativeSketchPattern(created.shapes, created.patterns, 'p1_2');
  assert.equal(exploded.exploded, true);
  assert.equal(exploded.patterns.length, 0);

  // Creating pattern "p1" sourcing exploded "pat_p1_2_1_0" MUST NOT falsely trigger CYCLE_DETECTED!
  const p1 = createAssociativeSketchPattern(exploded.shapes, exploded.patterns, {
    id: 'p1',
    kind: 'linear',
    sourceShapeIds: [explodedId],
    count1: 3,
    spacing1: 15,
    angle1Deg: 90,
  });
  assert.equal(p1.ok, true, !p1.ok ? `unexpected refusal: ${p1.code} ${p1.reason}` : '');
  if (!p1.ok) return;
  assert.equal(p1.patterns.length, 1);
  assert.deepEqual(p1.patterns[0].sourceShapeIds, [explodedId]);
  assert.deepEqual(p1.patterns[0].generatedShapeIds, ['pat_p1_1_0', 'pat_p1_2_0']);

  // Sync keeps p1 alive and accurately positioned
  const synced = syncAssociativeSketchPatterns(p1.shapes, p1.patterns);
  assert.deepEqual(synced.prunedPatternIds, []);
  assert.equal(synced.patterns.length, 1);
  const inst2 = synced.shapes.find((s) => s.ids?.[0] === 'pat_p1_2_0');
  assert.ok(inst2 && inst2.kind === 'circle');
  expectClose(inst2.c[0], 20, 1e-9);
  expectClose(inst2.c[1], 30, 1e-9);

  // Updating p1 to keep referencing pat_p1_2_1_0 succeeds, while referencing its own pat_p1_1_0 is still rejected!
  const okUpdate = updateAssociativeSketchPattern(synced.shapes, synced.patterns, 'p1', {
    sourceShapeIds: [explodedId],
    count1: 2,
  });
  assert.equal(okUpdate.ok, true);

  const selfCycle = updateAssociativeSketchPattern(synced.shapes, synced.patterns, 'p1', {
    sourceShapeIds: ['pat_p1_1_0'],
  });
  assert.equal(selfCycle.ok, false);
  if (!selfCycle.ok) assert.equal(selfCycle.code, 'CYCLE_DETECTED');
});
