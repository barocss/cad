import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applySketchGraphOps,
  createSketchGraph,
  type SketchGraphDimensionConstraint,
} from '../src/sketch/sketchGraphOps';

test('#3838 set_dimension numeric override without expression clears formula binding so solver applies new value', () => {
  const base = createSketchGraph({ variables: { baseW: 30, baseH: 40 } });
  const s1 = applySketchGraphOps(base, [
    { type: 'add_point', id: 'a', x: 0, y: 0, fixed: true },
    { type: 'add_point', id: 'b', x: 25, y: 35 },
    { type: 'add_segment', id: 's_ab', startVertexId: 'a', endVertexId: 'b', kind: 'line' },
    { type: 'add_constraint', constraint: { id: 'c_dx', kind: 'dx', aVertexId: 'a', bVertexId: 'b', value: 1, expression: 'baseW' } },
    { type: 'add_constraint', constraint: { id: 'c_dy', kind: 'dy', aVertexId: 'a', bVertexId: 'b', value: 1, expression: 'baseH' } },
  ]);
  assert.equal(s1.solved, true);
  assert.ok(Math.abs(s1.sketch.vertices.find(v => v.id === 'b')!.x - 30) < 1e-4);

  // Override c_dx with numeric value 60 WITHOUT passing expression: ''
  const edited = applySketchGraphOps(s1.sketch, [
    { type: 'set_dimension', constraintId: 'c_dx', value: 60 },
  ]);
  assert.equal(edited.appliedCount, 1);
  assert.equal(edited.rolledBackCount, 0);
  assert.equal(edited.solved, true);

  const bPt = edited.sketch.vertices.find(v => v.id === 'b')!;
  assert.ok(Math.abs(bPt.x - 60) < 1e-4, `expected b.x === 60 after numeric override, got ${bPt.x}`);
  assert.ok(Math.abs(bPt.y - 40) < 1e-4, `expected b.y === 40 preserved, got ${bPt.y}`);

  const cDx = edited.sketch.constraints.find(c => c.id === 'c_dx') as SketchGraphDimensionConstraint;
  assert.equal(cDx.value, 60);
  assert.equal(cDx.expression, undefined);
  assert.equal('expression' in cDx, false, 'cleared expression property must be omitted from serialized constraint');

  const mDx = edited.measuredDimensions.find(m => m.id === 'c_dx')!;
  assert.ok(Math.abs(mDx.value - 60) < 1e-4);
  assert.equal(mDx.expression, undefined);

  // Changing baseW variable afterwards must NOT pull c_dx back to the old expression
  const afterVarChange = applySketchGraphOps(edited.sketch, [], { variables: { baseW: 999, baseH: 40 } });
  assert.ok(Math.abs(afterVarChange.sketch.vertices.find(v => v.id === 'b')!.x - 60) < 1e-4);
});

test('#3838 set_dimension handles empty expression cleanup, driven toggle preservation, driven->driving promotion, and explicit expression edits', () => {
  const base = createSketchGraph({ variables: { baseW: 30, baseH: 40 } });
  const s1 = applySketchGraphOps(base, [
    { type: 'add_point', id: 'a', x: 0, y: 0, fixed: true },
    { type: 'add_point', id: 'b', x: 30, y: 40 },
    { type: 'add_segment', id: 's_ab', startVertexId: 'a', endVertexId: 'b', kind: 'line' },
    { type: 'add_constraint', constraint: { id: 'c_dx', kind: 'dx', aVertexId: 'a', bVertexId: 'b', value: 1, expression: 'baseW' } },
    { type: 'add_constraint', constraint: { id: 'c_dy', kind: 'dy', aVertexId: 'a', bVertexId: 'b', value: 1, expression: 'baseH' } },
  ]);
  assert.equal(s1.solved, true);

  // 1. Explicit empty / whitespace expression strips expression property cleanly
  const cleared = applySketchGraphOps(s1.sketch, [
    { type: 'set_dimension', constraintId: 'c_dx', value: 45, expression: '   ' },
  ]);
  assert.equal(cleared.solved, true);
  assert.ok(Math.abs(cleared.sketch.vertices.find(v => v.id === 'b')!.x - 45) < 1e-4);
  const cDxCleared = cleared.sketch.constraints.find(c => c.id === 'c_dx') as SketchGraphDimensionConstraint;
  assert.equal('expression' in cDxCleared, false);

  // 2. Pure driven: true toggle with unchanged value preserves existing expression
  const demoted = applySketchGraphOps(cleared.sketch, [
    { type: 'set_dimension', constraintId: 'c_dy', value: 40, driven: true },
  ]);
  assert.equal(demoted.appliedCount, 1);
  assert.equal(demoted.solved, true);
  const cDyDriven = demoted.sketch.constraints.find(c => c.id === 'c_dy') as SketchGraphDimensionConstraint;
  assert.equal(cDyDriven.driven, true);
  assert.equal(cDyDriven.expression, 'baseH');

  // 3. Move b.y to 52 while c_dy is driven, then promote c_dy back to driving WITHOUT expression -> must stay 52, not jump to baseH=40!
  const moved = applySketchGraphOps(demoted.sketch, [
    { type: 'move_point', id: 'b', x: 45, y: 52 },
    { type: 'set_dimension', constraintId: 'c_dy', value: 52, driven: false },
  ]);
  assert.equal(moved.appliedCount, 2);
  assert.equal(moved.solved, true);
  assert.ok(Math.abs(moved.sketch.vertices.find(v => v.id === 'b')!.y - 52) < 1e-4, `expected promoted dim to hold 52, got ${moved.sketch.vertices.find(v => v.id === 'b')!.y}`);
  const cDyPromoted = moved.sketch.constraints.find(c => c.id === 'c_dy') as SketchGraphDimensionConstraint;
  assert.equal(cDyPromoted.driven, false);
  assert.equal('expression' in cDyPromoted, false);

  // 4. Explicit expression update evaluates formula and persists trimmed expression
  const reExpr = applySketchGraphOps(moved.sketch, [
    { type: 'set_dimension', constraintId: 'c_dx', value: 1, expression: ' baseW * 2 ' },
  ]);
  assert.equal(reExpr.solved, true);
  assert.ok(Math.abs(reExpr.sketch.vertices.find(v => v.id === 'b')!.x - 60) < 1e-4);
  const cDxExpr = reExpr.sketch.constraints.find(c => c.id === 'c_dx') as SketchGraphDimensionConstraint;
  assert.equal(cDxExpr.expression, 'baseW * 2');
  assert.equal(cDxExpr.value, 60);
});
