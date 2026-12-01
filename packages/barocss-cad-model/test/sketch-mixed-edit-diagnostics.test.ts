import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, brepMassProperties } from '@barocss/cad';
import { emptyDoc, withNode } from '../src/engine/doc';
import { evaluateDoc, partBreps } from '../src/engine/evaluate';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';
import { SketchHistory } from '../src/sketch/history';
import { profileOf } from '../src/sketch/loops';
import { canDragOutlinePoint, dragOutlinePoint } from '../src/sketch/pointDrag';
import { arcOf, solveOutline, type P2 } from '../src/sketch/profile';
import { sketchShapes } from '../src/sketch/reopen';
import {
  applyConstraint,
  commitDimension,
  constraintDimensionKey,
  constraintEntries,
  constraintSolverResidual,
  editConstraintById,
  redundancy,
  removeConstraint,
  solveShape,
  type Polygon,
  type SketchPick,
} from '../src/sketch/rules';
import { settleShape } from '../src/sketch/settle';

const E = (i: number): SketchPick => ({ kind: 'edge', i });
const C = (i: number): SketchPick => ({ kind: 'circle', i });
const near = (actual: number, expected: number, tol = 1e-5) =>
  assert.ok(Math.abs(actual - expected) <= tol, `${actual} != ${expected} (diff ${Math.abs(actual - expected)})`);

/**
 * Deterministic mixed fixture A:
 * Closed XY plate (60 x 36 mm) with TWO tangent R6 corner arcs (edges 2 and 4) linked by `equalRadii: [[2, 4]]`
 * and TWO attached circles (hole 1 positioned via `cdx`/`cdy`, hole 2 concentric with arc 2 via `carcconc`).
 */
function twoArcMixedPlate(): Polygon {
  const r = 6, b = Math.tan(Math.PI / 8);
  return {
    kind: 'polygon',
    closed: true,
    points: [
      [0, 0],
      [60, 0],
      [60, 36 - r],
      [60 - r, 36],
      [r, 36],
      [0, 36 - r],
    ],
    bulges: [0, 0, b, 0, b, 0],
    hv: { h: [0, 3], v: [1, 5] },
    lengths: { 0: 60 },
    radii: { 2: r },
    tangents: [2, 3, 4, 5],
    equalRadii: [[2, 4]],
    ids: ['e1', 'e2', 'a1', 'e3', 'a2', 'e4'],
    circles: [
      { c: [20, 14], r: 4 },
      { c: [54, 30], r: 2.5 },
    ],
    circleIds: ['c1', 'c2'],
    rules: [
      { kind: 'cdx', a: 0, circle: 0, value: 20 },
      { kind: 'cdy', a: 0, circle: 0, value: 14 },
      { kind: 'carcconc', arc: 2, circle: 1 },
    ],
  };
}

/** Deterministic mixed fixture B: circle-free two-arc tangent plate for finite point drag + equalRadii. */
function twoArcDragPlate(): Polygon {
  const r = 6, b = Math.tan(Math.PI / 8);
  return {
    kind: 'polygon',
    closed: true,
    points: [
      [0, 0],
      [60, 0],
      [60, 30 - r],
      [60 - r, 30],
      [r, 30],
      [0, 30 - r],
    ],
    bulges: [0, 0, b, 0, b, 0],
    hv: { h: [0, 3], v: [1, 5] },
    lengths: { 0: 60 },
    radii: { 2: r },
    tangents: [2, 3, 4, 5],
    equalRadii: [[2, 4]],
    ids: ['e1', 'e2', 'a1', 'e3', 'a2', 'e4'],
  };
}

test('exact selected constraint IDs stay stable in place when editing, targeting, or deleting mixed-profile constraints', () => {
  const s0 = twoArcMixedPlate();
  const entries0 = constraintEntries(s0);
  const ids0 = entries0.map(e => e.id);
  assert.ok(ids0.includes('len:0'));
  assert.ok(ids0.includes('rad:2'));
  assert.ok(ids0.includes('eqr:2_4'));
  assert.ok(ids0.includes('rule:0'));
  assert.ok(ids0.includes('rule:1'));
  assert.ok(ids0.includes('rule:2'));

  // Driving dimension constraints map to exact keys; geometric constraints return null.
  assert.equal(constraintDimensionKey(s0, 'len:0'), 'len0');
  assert.equal(constraintDimensionKey(s0, 'rad:2'), 'rad2');
  assert.equal(constraintDimensionKey(s0, 'rule:0'), 'cdx0_0');
  assert.equal(constraintDimensionKey(s0, 'rule:1'), 'cdy0_0');
  assert.equal(constraintDimensionKey(s0, 'rule:2'), null); // carcconc is geometric
  assert.equal(constraintDimensionKey(s0, 'anchor'), null);
  assert.equal(constraintDimensionKey(s0, 'h:0'), null);
  assert.equal(constraintDimensionKey(s0, 'tan:2'), null);
  assert.equal(constraintDimensionKey(s0, 'eqr:2_4'), null);
  assert.equal(constraintDimensionKey(s0, 'rule:99'), null);

  // Editing `rule:0` (cdx0_0: 20 -> 26) MUST preserve rule:0 at index 0 without shifting rule:1 / rule:2!
  const edited = editConstraintById(s0, 'rule:0', 26);
  assert.equal(edited.ok, true, edited.ok ? '' : edited.reason);
  const s1 = edited.shape;
  assert.deepEqual(constraintEntries(s1).map(e => e.id), ids0);
  assert.equal(s1.rules?.[0].kind, 'cdx');
  assert.equal(s1.rules?.[1].kind, 'cdy');
  assert.equal(s1.rules?.[2].kind, 'carcconc');
  near(s1.circles![0].c[0], 26);
  near(s1.circles![0].c[1], 14);

  // Editing `rad:2` (6 -> 8) updates BOTH arcs (via equalRadii eqr:2_4) and moves concentric circle 2 (via rule:2)!
  const editedRad = editConstraintById(s1, 'rad:2', 8);
  assert.equal(editedRad.ok, true, editedRad.ok ? '' : editedRad.reason);
  const s2 = editedRad.shape;
  assert.deepEqual(constraintEntries(s2).map(e => e.id), ids0);
  const arc1 = arcOf(s2.points[2], s2.points[3], s2.bulges![2]);
  const arc2 = arcOf(s2.points[4], s2.points[5], s2.bulges![4]);
  near(arc1.radius, 8);
  near(arc2.radius, 8);
  near(Math.hypot(s2.circles![1].c[0] - arc1.center[0], s2.circles![1].c[1] - arc1.center[1]), 0);

  // Attempting to edit a non-driving constraint ID refuses cleanly with classification 'invalid'.
  const badEdit = editConstraintById(s2, 'rule:2', 10);
  assert.equal(badEdit.ok, false);
  if (!badEdit.ok) assert.equal(badEdit.classification, 'invalid');

  // Deleting an exact constraint ID (`rule:1`) removes ONLY that rule and increases DOF by 1.
  const solvedBefore = solveShape(s2);
  assert.ok(solvedBefore.ok);
  const removed = removeConstraint(s2, 'rule:1');
  assert.equal(removed.rules?.length, 2);
  assert.equal(removed.rules?.[0].kind, 'cdx');
  assert.equal(removed.rules?.[1].kind, 'carcconc');
  const solvedAfter = solveShape(removed);
  assert.ok(solvedAfter.ok);
  assert.equal(solvedAfter.dof, solvedBefore.dof + 1);
});

test('explicit rank, DOF, profile, tolerance bounds, and per-constraint solver residuals are reported for mixed profiles', () => {
  const s = twoArcMixedPlate();
  const solved = solveShape(s);
  assert.equal(solved.ok, true, solved.ok ? '' : solved.reason);
  assert.ok(solved.diagnostics, 'diagnostics must be populated on solved report');
  const diag = solved.diagnostics;

  // Explicit solver profile and tolerance bounds.
  assert.equal(diag.profile, 'bounded-length-angle-v1');
  assert.deepEqual(diag.tolerances, { linear: 1e-7, angular: 1e-9, rankRelative: 1e-10 });
  assert.equal(diag.redundantRows, 0);
  assert.equal(diag.unknowns - solved.rank, solved.dof);
  assert.equal(solved.dof, 1); // Height of the plate is the sole remaining DOF.
  assert.equal(diag.status, 'under-defined');
  assert.ok(diag.maxLinearResidualMM <= diag.tolerances.linear);
  assert.ok(diag.maxAngularResidualRad <= diag.tolerances.angular);
  assert.ok(diag.rankThreshold > 0 && Number.isFinite(diag.rankThreshold));

  // Every constraint entry ID maps deterministically to its kernel residual within bounds.
  for (const entry of constraintEntries(s)) {
    const res = constraintSolverResidual(solved, entry.id);
    assert.ok(res !== null, `missing residual for constraint ${entry.id}`);
    assert.ok(res.maxAbs <= res.tolerance, `residual exceeded tolerance for ${entry.id}: ${res.maxAbs} > ${res.tolerance}`);
  }

  // Locking plate height via edge 2 length brings DOF to 0 (fully-defined).
  const locked = commitDimension(s, 'len1', 30);
  assert.equal(locked.ok, true, locked.ok ? '' : locked.reason);
  const full = solveShape(locked.shape);
  assert.ok(full.ok && full.diagnostics);
  assert.equal(full.dof, 0);
  assert.equal(full.diagnostics.redundantRows, 0);
  assert.equal(full.diagnostics.status, 'fully-defined');
});

test('clear classification distinguishes redundant (consistent) vs inconsistent (conflicting) vs unsolved constraints', () => {
  const s = twoArcMixedPlate();
  const beforeSnapshot = structuredClone(s);
  const beforeSolved = solveShape(s);
  assert.ok(beforeSolved.ok);

  // 1. REDUNDANT (consistent): locking arc 5 radius to R6 when arc 3 is R6 and equalRadii [2, 4] already implies R6.
  const redundant = commitDimension(s, 'rad4', 6);
  assert.equal(redundant.ok, false);
  if (!redundant.ok) {
    assert.equal(redundant.classification, 'redundant');
    assert.match(redundant.reason, /already implied|over-define/);
    assert.ok(redundant.solverReport?.ok && redundant.solverReport.diagnostics);
    assert.equal(redundancy(redundant.solverReport), 1);
    assert.equal(redundant.solverReport.diagnostics.status, 'redundant');
    assert.ok(redundant.solverReport.diagnostics.maxLinearResidualMM <= 1e-7);
  }
  assert.deepEqual(s, beforeSnapshot, 'redundant refusal must not mutate accepted shape');

  // 2. INCONSISTENT (conflicting): locking arc 5 radius to R10 contradicts equalRadii [2, 4] + rad:2 = R6.
  const conflictArc = commitDimension(s, 'rad4', 10);
  assert.equal(conflictArc.ok, false);
  if (!conflictArc.ok) {
    assert.equal(conflictArc.classification, 'inconsistent');
    assert.match(conflictArc.reason, /Conflict:/);
  }
  assert.deepEqual(s, beforeSnapshot, 'conflicting radius refusal must not mutate accepted shape');

  // 3. INCONSISTENT (conflicting): tangent + perpendicular at the same shared line-arc endpoint.
  const conflictTanPerp = applyConstraint(s, [E(1), E(2)], 'perpendicular');
  assert.equal(conflictTanPerp.ok, false);
  if (!conflictTanPerp.ok) {
    assert.equal(conflictTanPerp.classification, 'inconsistent');
    assert.match(conflictTanPerp.reason, /Conflict:/);
  }

  // 4. INCONSISTENT (conflicting): concentric circles + positive centre distance.
  const twoCircles: Polygon = {
    kind: 'polygon',
    closed: true,
    points: [[0, 0], [60, 0], [60, 30], [0, 30]],
    hv: { h: [0, 2], v: [1, 3] },
    lengths: { 0: 60, 1: 30 },
    circles: [{ c: [20, 15], r: 6 }, { c: [20, 15], r: 3 }],
    rules: [{ kind: 'cconc', a: 0, b: 1 }],
  };
  const conflictConc = commitDimension(twoCircles, 'ccdist0_1', 12);
  assert.equal(conflictConc.ok, false);
  if (!conflictConc.ok) {
    assert.equal(conflictConc.classification, 'inconsistent');
    assert.match(conflictConc.reason, /Conflict:/);
  }

  // Also test the reverse order: existing positive ccdist, then applying Concentric.
  const spacedCircles: Polygon = {
    ...twoCircles,
    circles: [{ c: [18, 15], r: 4 }, { c: [38, 15], r: 4 }],
    rules: [{ kind: 'ccdist', a: 0, b: 1, value: 20 }],
  };
  const conflictConcApply = applyConstraint(spacedCircles, [C(0), C(1)], 'coincident');
  assert.equal(conflictConcApply.ok, false);
  if (!conflictConcApply.ok) assert.equal(conflictConcApply.classification, 'inconsistent');

  // 5. UNSOLVED (nonconvergence without proof): non-rectilinear impossible triangle preserves honest 'unsolved' classification.
  const tri: P2[] = [[0, 0], [10, 0], [5, 8]];
  const unsolved = solveOutline(tri, { lengths: { 0: 10, 1: 10, 2: 30 } });
  assert.equal(unsolved.ok, false);
  if (!unsolved.ok) {
    assert.equal(unsolved.conflict, undefined);
    assert.equal(unsolved.classification, 'unsolved');
  }

  // 6. settleShape propagates classification on refusal and rolls back to exact accepted shape reference.
  const settledRedundant = settleShape({ ...s, radii: { ...s.radii, 4: 6 } }, s);
  assert.equal(settledRedundant.shape, s);
  assert.equal(settledRedundant.classification, 'redundant');
  const settledConflict = settleShape({ ...s, radii: { ...s.radii, 4: 10 } }, s);
  assert.equal(settledConflict.shape, s);
  assert.equal(settledConflict.classification, 'inconsistent');
});

test('mixed two-arc equal-radius tangent outline supports point drag with cohesive arc update and conflict rollback', () => {
  const source = twoArcDragPlate();
  const before = structuredClone(source);
  assert.equal(canDragOutlinePoint(source), true);

  // Dragging point 4 (top-right arc end, 1 DOF vertical) from Y=30 to Y=42 moves both tangent arcs cohesively.
  const moved = dragOutlinePoint(source, 3, [64, 42]);
  assert.ok(moved, 'expected feasible projected vertical drag on equal-radius two-arc plate');
  near(moved.points[3][0], 54);
  near(moved.points[3][1], 42);
  near(moved.points[4][0], 6);
  near(moved.points[4][1], 42);
  near(arcOf(moved.points[2], moved.points[3], moved.bulges![2]).radius, 6);
  near(arcOf(moved.points[4], moved.points[5], moved.bulges![4]).radius, 6);
  assert.deepEqual(moved.equalRadii, source.equalRadii);
  assert.deepEqual(moved.tangents, source.tangents);
  assert.deepEqual(moved.radii, source.radii);
  assert.deepEqual(moved.ids, source.ids);
  assert.deepEqual(source, before);

  // Conflict rollback during drag: collapsing below the R6 fillet height (Y <= 6) refuses cleanly and preserves accepted shape.
  const accepted = structuredClone(moved);
  for (const impossible of [[54, 4], [54, -10], [NaN, 42]] as P2[]) {
    assert.equal(dragOutlinePoint(moved, 3, impossible), null);
  }
  assert.deepEqual(moved, accepted);
});

test('Undo/Redo, conflict rollback, native 3D solid volume, and Save + fresh Open (.bcad) preserve mixed profile deterministically', async () => {
  const s0 = twoArcMixedPlate();
  const locked0 = commitDimension(s0, 'len1', 30); // total height = 36 mm (side 30 + R6)
  assert.equal(locked0.ok, true, locked0.ok ? '' : locked0.reason);
  const stateA = locked0.shape;
  const solvedA = solveShape(stateA);
  assert.ok(solvedA.ok && solvedA.dof === 0);

  // Edit exact constraint ID `rad:2` from R6 -> R8 (also updates arc 5 via equalRadii and concentric hole 2).
  const editedB = editConstraintById(stateA, 'rad:2', 8);
  assert.equal(editedB.ok, true, editedB.ok ? '' : editedB.reason);
  const stateB = editedB.shape;
  const solvedB = solveShape(stateB);
  assert.ok(solvedB.ok && solvedB.dof === 0);
  assert.equal(solvedB.rank, solvedA.rank);

  // Undo/Redo via SketchHistory preserves exact states, constraint IDs, and rank/DOF.
  const history = new SketchHistory();
  history.push(stateA, stateB);
  const undone = history.undo(stateB);
  assert.equal(undone, stateA);
  const redone = history.redo(stateA);
  assert.equal(redone, stateB);

  // Conflicting edit on stateB rolls back cleanly without polluting geometry or history.
  const conflictAttempt = commitDimension(stateB, 'rad4', 12);
  assert.equal(conflictAttempt.ok, false);
  if (!conflictAttempt.ok) assert.equal(conflictAttempt.classification, 'inconsistent');
  const settledRollback = settleShape({ ...stateB, radii: { ...stateB.radii, 4: 12 } }, stateB);
  assert.equal(settledRollback.shape, stateB);
  assert.equal(settledRollback.classification, 'inconsistent');

  // Native 3D Extrude verification on stateB (height = 10 mm).
  // Outer profile: 60 x (30 + 8) = 60 x 38 mm rectangle minus two R8 corner cutouts: 2 * (8^2 - pi*8^2/4)
  // Holes: circle 1 (r = 4) and circle 2 (r = 2.5).
  const extrudeHeight = 10;
  const profB = profileOf([stateB]);
  assert.ok('node' in profB, 'error' in profB ? profB.error : '');
  const docB = withNode(withNode(emptyDoc(), profB.node), { kind: 'extrude', sketch: 0, height: extrudeHeight });
  const evalB = evaluateDoc(docB, 2);
  assert.equal(evalB.ok, true, evalB.ok ? '' : evalB.error.detail);
  const [{ brep: brepB }] = partBreps(docB);
  assert.equal(checkBrep(brepB, { strict: true }).valid, true);
  const actualVolB = brepMassProperties(brepB, 1).volume;
  const expectedAreaB = 60 * 38 - 2 * (64 - 16 * Math.PI) - Math.PI * (16 + 6.25);
  near(actualVolB, expectedAreaB * extrudeHeight, 1e-2);

  // Save (.bcad) + fresh Open round-trip preserves exact outline, constraint IDs, rank/DOF, and native 3D volume.
  const bytes = encodeStudioFile(docB);
  const opened = await readStudioFile(bytes);
  assert.ok('doc' in opened, 'error' in opened ? opened.error : '');
  const reopenedSketch = opened.doc.nodes[0];
  assert.equal(reopenedSketch.kind, 'sketch');
  const reopenedShapes = sketchShapes(reopenedSketch);
  assert.equal(reopenedShapes.shape?.kind, 'polygon');
  if (reopenedShapes.shape?.kind !== 'polygon') return;
  assert.deepEqual(constraintEntries(reopenedShapes.shape).map(e => e.id), constraintEntries(stateB).map(e => e.id));
  const reopenedSolved = solveShape(reopenedShapes.shape);
  assert.ok(reopenedSolved.ok && reopenedSolved.diagnostics);
  assert.equal(reopenedSolved.rank, solvedB.rank);
  assert.equal(reopenedSolved.dof, 0);
  assert.equal(reopenedSolved.diagnostics.redundantRows, 0);
  assert.ok(reopenedSolved.diagnostics.maxLinearResidualMM <= 1e-7);

  const [{ brep: reopenedBrep }] = partBreps(opened.doc);
  assert.equal(checkBrep(reopenedBrep, { strict: true }).valid, true);
  near(brepMassProperties(reopenedBrep, 1).volume, actualVolB, 1e-6);
});
