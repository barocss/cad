import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applySketchGraphOps,
  createSketchGraph,
  type SketchGraphDimensionConstraint,
} from '../src/sketch/sketchGraphOps';

function buildFixtureSketch() {
  const base = createSketchGraph({ variables: { baseW: 30, baseR: 12, negVar: -5, zeroVar: 0 } });
  const init = applySketchGraphOps(base, [
    { type: 'add_point', id: 'p0', x: 0, y: 0, fixed: true },
    { type: 'add_point', id: 'p1', x: 25, y: 0 },
    { type: 'add_point', id: 'p2', x: 25, y: 20 },
    { type: 'add_point', id: 'p3', x: 50, y: 10 },
    { type: 'add_segment', id: 'e_line1', startVertexId: 'p0', endVertexId: 'p1', kind: 'line' },
    { type: 'add_segment', id: 'e_line2', startVertexId: 'p1', endVertexId: 'p2', kind: 'line' },
    { type: 'add_segment', id: 'e_arc', startVertexId: 'p2', endVertexId: 'p3', kind: 'arc', bulge: 0.4 },
  ]);
  assert.equal(init.solved, true);
  return init.sketch;
}

test('#3927 add_constraint rejects invalid dimension expressions (undefined var, syntax error, div-by-zero, prototype fn, overflow) with INVALID_EXPRESSION', () => {
  const sketch = buildFixtureSketch();
  const badExpressions = ['unknownVar', '10 +* 2', '10 / 0', 'toString(1)', '10 ^ 400'];

  for (const expr of badExpressions) {
    const res = applySketchGraphOps(sketch, [
      {
        type: 'add_constraint',
        constraint: { id: 'c_bad_expr', kind: 'length', segmentId: 'e_line1', value: 1, expression: expr },
      },
    ]);
    assert.equal(res.appliedCount, 0, `expression '${expr}' must not be applied`);
    assert.equal(res.opResults[0]?.ok, false);
    assert.equal(res.opResults[0]?.code, 'INVALID_EXPRESSION', `expected INVALID_EXPRESSION for '${expr}', got ${res.opResults[0]?.code}`);
    assert.equal(res.sketch.constraints.length, 0, `state.constraints must remain clean for '${expr}'`);
  }
});

test('#3927 add_constraint rejects out-of-domain evaluated expressions and direct non-finite/invalid values with INVALID_PARAMETER', () => {
  const sketch = buildFixtureSketch();

  const badConstraints = [
    // length / distance / radius / diameter require > 0
    { id: 'c_len_neg', kind: 'length' as const, segmentId: 'e_line1', value: 10, expression: '-10' },
    { id: 'c_len_zero', kind: 'length' as const, segmentId: 'e_line1', value: 10, expression: '0' },
    { id: 'c_len_var_neg', kind: 'length' as const, segmentId: 'e_line1', value: 10, expression: 'negVar' },
    { id: 'c_dist_zero', kind: 'distance' as const, aVertexId: 'p0', bVertexId: 'p1', value: 10, expression: 'zeroVar' },
    { id: 'c_rad_neg', kind: 'radius' as const, segmentId: 'e_arc', value: 10, expression: '-3' },
    { id: 'c_dia_zero', kind: 'diameter' as const, segmentId: 'e_arc', value: 20, expression: '0' },
    // dx / dy / point_line_distance require >= 0
    { id: 'c_dx_neg', kind: 'dx' as const, aVertexId: 'p0', bVertexId: 'p1', value: 10, expression: '-1' },
    { id: 'c_dy_neg', kind: 'dy' as const, aVertexId: 'p0', bVertexId: 'p2', value: 10, expression: 'negVar' },
    { id: 'c_pld_neg', kind: 'point_line_distance' as const, vertexId: 'p2', segmentId: 'e_line1', value: 10, expression: '-0.5' },
    // angle requires |v| < 360; arc_angle requires 0 < v < 360
    { id: 'c_ang_360', kind: 'angle' as const, segmentAId: 'e_line1', segmentBId: 'e_line2', value: 90, expression: '360' },
    { id: 'c_ang_neg360', kind: 'angle' as const, segmentAId: 'e_line1', segmentBId: 'e_line2', value: 90, expression: '-360' },
    { id: 'c_arc_ang_0', kind: 'arc_angle' as const, segmentId: 'e_arc', value: 45, expression: '0' },
    { id: 'c_arc_ang_360', kind: 'arc_angle' as const, segmentId: 'e_arc', value: 45, expression: '360' },
    // Direct non-finite values without expression
    { id: 'c_len_nan', kind: 'length' as const, segmentId: 'e_line1', value: Number.NaN },
    { id: 'c_len_inf', kind: 'length' as const, segmentId: 'e_line1', value: Number.POSITIVE_INFINITY },
  ];

  for (const constraint of badConstraints) {
    const res = applySketchGraphOps(sketch, [{ type: 'add_constraint', constraint }]);
    assert.equal(res.appliedCount, 0, `constraint '${constraint.id}' must not be applied`);
    assert.equal(res.opResults[0]?.ok, false);
    assert.equal(res.opResults[0]?.code, 'INVALID_PARAMETER', `expected INVALID_PARAMETER for '${constraint.id}', got ${res.opResults[0]?.code}`);
    assert.equal(res.sketch.constraints.length, 0);
  }
});

test('#3927 set_dimension maintains parity with add_constraint on invalid expressions and out-of-domain values', () => {
  const sketch = buildFixtureSketch();
  const added = applySketchGraphOps(sketch, [
    { type: 'add_constraint', constraint: { id: 'c_len', kind: 'length', segmentId: 'e_line1', value: 1, expression: 'baseW' } },
  ]);
  assert.equal(added.appliedCount, 1);
  assert.equal(added.solved, true);
  assert.equal((added.sketch.constraints[0] as SketchGraphDimensionConstraint).value, 30);

  for (const badExpr of ['unknownVar', '10 / 0', 'toString(1)']) {
    const res = applySketchGraphOps(added.sketch, [
      { type: 'set_dimension', constraintId: 'c_len', value: 10, expression: badExpr },
    ]);
    assert.equal(res.appliedCount, 0);
    assert.equal(res.opResults[0]?.code, 'INVALID_EXPRESSION');
    assert.equal((res.sketch.constraints[0] as SketchGraphDimensionConstraint).value, 30);
  }

  for (const op of [
    { type: 'set_dimension' as const, constraintId: 'c_len', value: 10, expression: '-5' },
    { type: 'set_dimension' as const, constraintId: 'c_len', value: 10, expression: '0' },
    { type: 'set_dimension' as const, constraintId: 'c_len', value: Number.NaN },
    { type: 'set_dimension' as const, constraintId: 'c_len', value: -10 },
  ]) {
    const res = applySketchGraphOps(added.sketch, [op]);
    assert.equal(res.appliedCount, 0);
    assert.equal(res.opResults[0]?.code, 'INVALID_PARAMETER');
    assert.equal((res.sketch.constraints[0] as SketchGraphDimensionConstraint).value, 30);
  }
});

test('#3927 valid expression add/update, zero dx boundary, and driven dimensions round-trip cleanly', () => {
  const sketch = buildFixtureSketch();
  const res = applySketchGraphOps(sketch, [
    { type: 'add_constraint', constraint: { id: 'c_len', kind: 'length', segmentId: 'e_line1', value: 1, expression: ' baseW * 1.5 ' } },
    { type: 'add_constraint', constraint: { id: 'c_dx_zero', kind: 'dx', aVertexId: 'p1', bVertexId: 'p2', value: 99, expression: '0' } },
    { type: 'add_constraint', constraint: { id: 'c_ref', kind: 'distance', aVertexId: 'p0', bVertexId: 'p2', value: 0, driven: true } },
  ]);
  assert.equal(res.appliedCount, 3);
  assert.equal(res.solved, true);

  const cLen = res.sketch.constraints.find(c => c.id === 'c_len') as SketchGraphDimensionConstraint;
  assert.equal(cLen.expression, 'baseW * 1.5');
  assert.equal(cLen.value, 45);

  const cDx = res.sketch.constraints.find(c => c.id === 'c_dx_zero') as SketchGraphDimensionConstraint;
  assert.equal(cDx.value, 0);

  const cRef = res.sketch.constraints.find(c => c.id === 'c_ref') as SketchGraphDimensionConstraint;
  assert.equal(cRef.driven, true);
  assert.ok(Number.isFinite(cRef.value) && cRef.value > 0);
});
