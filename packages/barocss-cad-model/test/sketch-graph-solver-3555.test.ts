import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  applySketchGraphOps,
  arcOf,
  convertConstraintToDriven,
  convertConstraintToDriving,
  createSketchGraph,
  evaluateSketchDimensionExpression,
  measureSketchGraphDimensions,
  migrateLegacySketchToGraph,
  mirrorWithSymmetry,
  tryAddDimensionConstraint,
  type SketchGraphOp,
  type SketchGraphState,
} from '../src/sketch';
import { solveSketchGraphWithGcs } from '../src/sketch/sketchGraphGcsSolver';

function buildFullyConstrainedRect(w = 40, h = 20) {
  const ops: SketchGraphOp[] = [
    { type: 'add_point', id: 'p0', x: 0, y: 0, fixed: true },
    { type: 'add_point', id: 'p1', x: w, y: 0 },
    { type: 'add_point', id: 'p2', x: w, y: h },
    { type: 'add_point', id: 'p3', x: 0, y: h },
    { type: 'add_segment', id: 'e_bot', startVertexId: 'p0', endVertexId: 'p1', kind: 'line' },
    { type: 'add_segment', id: 'e_right', startVertexId: 'p1', endVertexId: 'p2', kind: 'line' },
    { type: 'add_segment', id: 'e_top', startVertexId: 'p2', endVertexId: 'p3', kind: 'line' },
    { type: 'add_segment', id: 'e_left', startVertexId: 'p3', endVertexId: 'p0', kind: 'line' },
    { type: 'add_constraint', constraint: { id: 'c_hb', kind: 'horizontal', segmentId: 'e_bot' } },
    { type: 'add_constraint', constraint: { id: 'c_ht', kind: 'horizontal', segmentId: 'e_top' } },
    { type: 'add_constraint', constraint: { id: 'c_vr', kind: 'vertical', segmentId: 'e_right' } },
    { type: 'add_constraint', constraint: { id: 'c_vl', kind: 'vertical', segmentId: 'e_left' } },
    { type: 'add_constraint', constraint: { id: 'c_w', kind: 'length', segmentId: 'e_bot', value: w } },
    { type: 'add_constraint', constraint: { id: 'c_h', kind: 'length', segmentId: 'e_right', value: h } },
  ];
  const res = applySketchGraphOps(createSketchGraph(), ops);
  assert.equal(res.solved, true);
  assert.equal(res.dof, 0);
  return res.sketch;
}

describe('Sketch Graph Constraint Solver Enhancements (#3555)', () => {
  it('1. Driving vs driven dimensions, safe expression variables, dx/dy/point_line_distance/diameter/arc_angle & DOF accuracy', () => {
    // Safe expression evaluator
    const ev = evaluateSketchDimensionExpression('baseW * 1.5 + sqrt(16)', { baseW: 20 });
    assert.equal(ev.ok, true);
    if (ev.ok) assert.ok(Math.abs(ev.value - 34) < 1e-9);
    const bad = evaluateSketchDimensionExpression('unknownVar + 1', { baseW: 20 });
    assert.equal(bad.ok, false);

    // Build open L-segment with dx, dy, expression, and a driven diagonal reference dimension
    const base = createSketchGraph({ variables: { baseW: 30, baseH: 40 } });
    const res1 = applySketchGraphOps(base, [
      { type: 'add_point', id: 'a', x: 0, y: 0, fixed: true },
      { type: 'add_point', id: 'b', x: 25, y: 35 },
      { type: 'add_segment', id: 's_ab', startVertexId: 'a', endVertexId: 'b', kind: 'line' },
    ]);
    assert.equal(res1.solved, true);
    assert.equal(res1.dof, 2); // b has 2 DOF

    // Add driving dx (expression) -> DOF drops 2 -> 1
    const resDx = applySketchGraphOps(res1.sketch, [
      { type: 'add_constraint', constraint: { id: 'c_dx', kind: 'dx', aVertexId: 'a', bVertexId: 'b', value: 1, expression: 'baseW' } },
    ]);
    assert.equal(resDx.solved, true);
    assert.equal(resDx.dof, 1);

    // Add driving dy (expression) -> DOF drops 1 -> 0
    const resDy = applySketchGraphOps(resDx.sketch, [
      { type: 'add_constraint', constraint: { id: 'c_dy', kind: 'dy', aVertexId: 'a', bVertexId: 'b', value: 1, expression: 'baseH' } },
    ]);
    assert.equal(resDy.solved, true);
    assert.equal(resDy.dof, 0);
    const ptB = resDy.sketch.vertices.find(v => v.id === 'b')!;
    assert.ok(Math.abs(ptB.x - 30) < 1e-4, `bx=${ptB.x}`);
    assert.ok(Math.abs(ptB.y - 40) < 1e-4, `by=${ptB.y}`);

    // Add driven/reference diagonal distance -> does NOT over-define, computes exact 50 mm
    const resDriven = applySketchGraphOps(resDy.sketch, [
      { type: 'add_constraint', constraint: { id: 'c_diag_ref', kind: 'distance', aVertexId: 'a', bVertexId: 'b', value: 0, driven: true } },
    ]);
    assert.equal(resDriven.solved, true);
    assert.equal(resDriven.dof, 0);
    const diagMeas = resDriven.measuredDimensions.find(d => d.id === 'c_diag_ref');
    assert.ok(diagMeas && diagMeas.driven === true);
    assert.ok(Math.abs(diagMeas.value - 50) < 1e-4, `diag=${diagMeas.value}`);

    // Editing a driven dimension directly without driven: false is refused with DRIVEN_DIMENSION_READONLY
    const badEdit = applySketchGraphOps(resDriven.sketch, [
      { type: 'set_dimension', constraintId: 'c_diag_ref', value: 99 },
    ]);
    assert.equal(badEdit.opResults[0].ok, false);
    assert.equal(badEdit.opResults[0].code, 'DRIVEN_DIMENSION_READONLY');

    // Editing driving dx from 30 -> 60 updates driven diagonal live to sqrt(60² + 40²)
    const resEditDx = applySketchGraphOps(resDriven.sketch, [
      { type: 'set_dimension', constraintId: 'c_dx', value: 60, expression: '' },
    ]);
    assert.equal(resEditDx.solved, true);
    const diagAfter = measureSketchGraphDimensions(resEditDx.sketch).find(d => d.id === 'c_diag_ref')!;
    assert.ok(Math.abs(diagAfter.value - Math.hypot(60, 40)) < 1e-3, `diagAfter=${diagAfter.value}`);

    // convertConstraintToDriven frees 1 DOF (0 -> 1), convertConstraintToDriving restores (1 -> 0)
    const freed = convertConstraintToDriven(resEditDx.sketch, 'c_dy');
    assert.equal(freed.solved, true);
    assert.equal(freed.dof, 1);
    const reDriven = convertConstraintToDriving(freed.sketch, 'c_dy');
    assert.equal(reDriven.solved, true);
    assert.equal(reDriven.dof, 0);

    // point_line_distance + diameter + arc_angle
    const resPl = applySketchGraphOps(createSketchGraph(), [
      { type: 'add_point', id: 'l0', x: 0, y: 0, fixed: true },
      { type: 'add_point', id: 'l1', x: 40, y: 0, fixed: true },
      { type: 'add_point', id: 'p', x: 20, y: 8 },
      { type: 'add_segment', id: 'base_line', startVertexId: 'l0', endVertexId: 'l1', kind: 'line' },
      { type: 'add_constraint', constraint: { id: 'c_pld', kind: 'point_line_distance', vertexId: 'p', segmentId: 'base_line', value: 15 } },
    ]);
    assert.equal(resPl.solved, true);
    const pSolved = resPl.sketch.vertices.find(v => v.id === 'p')!;
    assert.ok(Math.abs(Math.abs(pSolved.y) - 15) < 1e-4, `py=${pSolved.y}`);

    const resArc = applySketchGraphOps(createSketchGraph(), [
      { type: 'add_point', id: 'a0', x: 10, y: 0, fixed: true },
      { type: 'add_point', id: 'a1', x: 0, y: 10 },
      { type: 'add_segment', id: 'arc0', startVertexId: 'a0', endVertexId: 'a1', kind: 'arc', bulge: Math.tan(Math.PI / 8) },
      { type: 'add_constraint', constraint: { id: 'c_dia', kind: 'diameter', segmentId: 'arc0', value: 24 } },
      { type: 'add_constraint', constraint: { id: 'c_ang', kind: 'arc_angle', segmentId: 'arc0', value: 90 } },
    ]);
    assert.equal(resArc.solved, true);
    const diaM = resArc.measuredDimensions.find(d => d.id === 'c_dia')!;
    const angM = resArc.measuredDimensions.find(d => d.id === 'c_ang')!;
    assert.ok(Math.abs(diaM.value - 24) < 1e-3, `dia=${diaM.value}`);
    assert.ok(Math.abs(angM.value - 90) < 1e-2, `ang=${angM.value}`);
  });

  it('2. Over-define adding a driving dimension proposes driven conversion cleanly without breaking solver state', () => {
    const rect = buildFullyConstrainedRect(40, 20);

    // (a) Consistent redundant diagonal on already fully-constrained 40x20 rect
    const attempt = tryAddDimensionConstraint(rect, {
      id: 'c_diag',
      kind: 'distance',
      aVertexId: 'p0',
      bVertexId: 'p2',
      value: Math.hypot(40, 20),
    });
    assert.equal(attempt.ok, false);
    assert.equal(attempt.overDefined, true);
    assert.equal(attempt.suggestedDriven, true);
    assert.ok(attempt.proposedDrivenConstraint);
    assert.equal(attempt.proposedDrivenConstraint.driven, true);
    assert.ok(Math.abs(attempt.proposedDrivenConstraint.value - Math.hypot(40, 20)) < 1e-4);
    assert.ok(attempt.removableCandidates.length > 0);
    // Solver remains completely intact & healthy
    assert.equal(attempt.response.solved, true);
    assert.equal(attempt.response.dof, 0);

    // Accepting the proposed driven constraint succeeds cleanly
    const accepted = applySketchGraphOps(attempt.sketch, [
      { type: 'add_constraint', constraint: attempt.proposedDrivenConstraint },
    ]);
    assert.equal(accepted.solved, true);
    assert.equal(accepted.dof, 0);
    assert.ok(accepted.sketch.constraints.some(c => c.id === 'c_diag' && c.kind === 'distance' && c.driven === true));

    // (b) Conflicting over-define width on top edge (55 vs bottom 40) also proposes driven & protects solver
    const attemptConflict = tryAddDimensionConstraint(rect, {
      id: 'c_top_w',
      kind: 'length',
      segmentId: 'e_top',
      value: 55,
    });
    assert.equal(attemptConflict.ok, false);
    assert.equal(attemptConflict.overDefined, true);
    assert.equal(attemptConflict.suggestedDriven, true);
    assert.ok(attemptConflict.proposedDrivenConstraint);
    assert.ok(Math.abs(attemptConflict.proposedDrivenConstraint.value - 40) < 1e-4);
    assert.equal(attemptConflict.response.solved, true);

    // (c) autoConvertOverDefinedToDriven: true directly converts to driven with info warning
    const autoConverted = applySketchGraphOps(
      rect,
      [{ type: 'add_constraint', constraint: { id: 'c_auto_diag', kind: 'distance', aVertexId: 'p0', bVertexId: 'p2', value: 99 } }],
      { autoConvertOverDefinedToDriven: true },
    );
    assert.equal(autoConverted.solved, true);
    assert.equal(autoConverted.dof, 0);
    assert.ok(autoConverted.warnings.some(w => w.code === 'DIMENSION_CONVERTED_TO_DRIVEN'));
    const autoMeas = autoConverted.measuredDimensions.find(d => d.id === 'c_auto_diag')!;
    assert.equal(autoMeas.driven, true);
    assert.ok(Math.abs(autoMeas.value - Math.hypot(40, 20)) < 1e-4);
  });

  it('3. split_segment migrates attached length dimension to endpoint distance (zero silent deletion) and stays editable', () => {
    const rect = buildFullyConstrainedRect(40, 20);
    const splitRes = applySketchGraphOps(rect, [
      { type: 'split_segment', segmentId: 'e_bot', at: 0.5, junctionVertexId: 'p_mid', firstSegmentId: 'e_bot_1', secondSegmentId: 'e_bot_2' },
    ]);
    assert.equal(splitRes.solved, true);
    // Original `c_w` was migrated (not deleted!) into `distance(p0, p1) = 40`
    assert.equal(splitRes.migratedDimensions.length, 1);
    assert.equal(splitRes.migratedDimensions[0].constraintId, 'c_w');
    assert.equal(splitRes.migratedDimensions[0].fromKind, 'length');
    assert.equal(splitRes.migratedDimensions[0].toKind, 'distance');
    assert.deepEqual(splitRes.migratedDimensions[0].targetEntityIds, ['p0', 'p1']);
    assert.ok(splitRes.warnings.some(w => w.code === 'DIMENSION_MIGRATED_ON_SPLIT'));

    const migratedC = splitRes.sketch.constraints.find(c => c.id === 'c_w');
    assert.ok(migratedC && migratedC.kind === 'distance');
    assert.equal(migratedC.aVertexId, 'p0');
    assert.equal(migratedC.bVertexId, 'p1');
    assert.equal(migratedC.value, 40);

    // Editing the migrated `c_w` dimension from 40 -> 65 still drives the overall width cleanly!
    const resized = applySketchGraphOps(
      splitRes.sketch,
      [{ type: 'set_dimension', constraintId: 'c_w', value: 65 }],
      { validateExtrude: { depthMm: 10 } },
    );
    assert.equal(resized.solved, true);
    const p1 = resized.sketch.vertices.find(v => v.id === 'p1')!;
    assert.ok(Math.abs(p1.x - 65) < 1e-4, `p1.x=${p1.x}`);
    assert.equal(resized.extrudeValidation?.valid, true);
    assert.ok(Math.abs((resized.extrudeValidation?.totalVolumeMm3 ?? 0) - 65 * 20 * 10) < 1e-1);
  });

  it('4. G1/G2 tangency across Line-Arc, Line-Bezier & Arc-Bezier follows dimension edits & reduces DOF accurately', () => {
    // Line (p0 -> p1 horizontal) tangent to Arc (p1 -> p2)
    const g0 = applySketchGraphOps(createSketchGraph(), [
      { type: 'add_point', id: 'p0', x: 0, y: 0, fixed: true },
      { type: 'add_point', id: 'p1', x: 20, y: 0 },
      { type: 'add_point', id: 'p2', x: 30, y: 10 },
      { type: 'add_segment', id: 'l0', startVertexId: 'p0', endVertexId: 'p1', kind: 'line' },
      { type: 'add_segment', id: 'a0', startVertexId: 'p1', endVertexId: 'p2', kind: 'arc', bulge: Math.tan(Math.PI / 8) },
      { type: 'add_constraint', constraint: { id: 'c_h', kind: 'horizontal', segmentId: 'l0' } },
      { type: 'add_constraint', constraint: { id: 'c_len', kind: 'length', segmentId: 'l0', value: 20 } },
      { type: 'add_constraint', constraint: { id: 'c_r', kind: 'radius', segmentId: 'a0', value: 10 } },
    ]);
    assert.equal(g0.solved, true);
    const dofBeforeTan = g0.dof;

    const gTan = applySketchGraphOps(g0.sketch, [
      { type: 'add_constraint', constraint: { id: 'c_tan', kind: 'tangent', segmentAId: 'l0', segmentBId: 'a0', sharedVertexId: 'p1' } },
    ]);
    assert.equal(gTan.solved, true);
    assert.equal(gTan.dof, dofBeforeTan - 1);

    // Edit line length 20 -> 35: tangent arc follows p1 smoothly and keeps radius = 10
    const gEdited = applySketchGraphOps(gTan.sketch, [
      { type: 'set_dimension', constraintId: 'c_len', value: 35 },
    ]);
    assert.equal(gEdited.solved, true);
    const p1 = gEdited.sketch.vertices.find(v => v.id === 'p1')!;
    assert.ok(Math.abs(p1.x - 35) < 1e-4);
    assert.ok(Math.abs(p1.y) < 1e-4);
    const radM = gEdited.measuredDimensions.find(d => d.id === 'c_r')!;
    assert.ok(Math.abs(radM.value - 10) < 1e-3);

    // Line-Bezier G1 tangency + G2 curvature continuity
    const gBez = applySketchGraphOps(createSketchGraph(), [
      { type: 'add_point', id: 'b0', x: 0, y: 0, fixed: true },
      { type: 'add_point', id: 'b1', x: 20, y: 0, fixed: true },
      { type: 'add_point', id: 'b2', x: 50, y: 20, fixed: true },
      { type: 'add_segment', id: 'bl', startVertexId: 'b0', endVertexId: 'b1', kind: 'line' },
      { type: 'add_segment', id: 'bc', startVertexId: 'b1', endVertexId: 'b2', kind: 'bezier', cp1: [28, 4], cp2: [40, 20] },
      { type: 'add_constraint', constraint: { id: 'c_g1', kind: 'tangent', segmentAId: 'bl', segmentBId: 'bc', sharedVertexId: 'b1' } },
      { type: 'add_constraint', constraint: { id: 'c_g2', kind: 'curvature', segmentAId: 'bl', segmentBId: 'bc', sharedVertexId: 'b1' } },
    ]);
    assert.equal(gBez.solved, true);
    const bc = gBez.sketch.edges.find(e => e.id === 'bc')!;
    assert.ok(bc.cp1 && Math.abs(bc.cp1[1]) < 1e-4, `cp1.y should be horizontal (0), got ${bc.cp1?.[1]}`);
  });

  it('5. mirrorWithSymmetry creates mirrored entities + symmetric constraints in one call & tracks dimension edits', () => {
    const base = applySketchGraphOps(createSketchGraph(), [
      { type: 'add_point', id: 'ax0', x: 0, y: -10, fixed: true },
      { type: 'add_point', id: 'ax1', x: 0, y: 40, fixed: true },
      { type: 'add_segment', id: 'axis', startVertexId: 'ax0', endVertexId: 'ax1', kind: 'line', construction: true },
      { type: 'add_point', id: 'l0', x: -15, y: 0 },
      { type: 'add_point', id: 'l1', x: -15, y: 20 },
      { type: 'add_segment', id: 'left_wall', startVertexId: 'l0', endVertexId: 'l1', kind: 'line' },
      { type: 'add_constraint', constraint: { id: 'c_vl', kind: 'vertical', segmentId: 'left_wall' } },
      { type: 'add_constraint', constraint: { id: 'c_hl', kind: 'length', segmentId: 'left_wall', value: 20 } },
      { type: 'add_constraint', constraint: { id: 'c_y0', kind: 'horizontal', aVertexId: 'l0', bVertexId: 'ax0' } },
      { type: 'add_constraint', constraint: { id: 'c_off', kind: 'point_line_distance', vertexId: 'l0', segmentId: 'axis', value: 15 } },
    ]);
    assert.equal(base.solved, true);
    assert.equal(base.dof, 0);

    // Single-call mirrorWithSymmetry across `axis`
    const mir = mirrorWithSymmetry(base.sketch, ['left_wall'], 'axis');
    assert.equal(mir.ok, true);
    assert.equal(mir.response.solved, true);
    assert.equal(mir.response.dof, 0);
    const r0Id = mir.mirroredVertexMap['l0'];
    const r1Id = mir.mirroredVertexMap['l1'];
    assert.ok(r0Id && r1Id);
    assert.equal(mir.addedConstraintIds.length, 2);

    const r0Before = mir.sketch.vertices.find(v => v.id === r0Id)!;
    assert.ok(Math.abs(r0Before.x - 15) < 1e-4, `r0.x=${r0Before.x}`);

    // Editing left wall offset from 15 -> 25 pulls mirrored right wall symmetrically to +25!
    const edited = applySketchGraphOps(mir.sketch, [
      { type: 'set_dimension', constraintId: 'c_off', value: 25 },
    ]);
    assert.equal(edited.solved, true);
    const l0After = edited.sketch.vertices.find(v => v.id === 'l0')!;
    const r0After = edited.sketch.vertices.find(v => v.id === r0Id)!;
    assert.ok(Math.abs(l0After.x + 25) < 1e-4, `l0.x=${l0After.x}`);
    assert.ok(Math.abs(r0After.x - 25) < 1e-4, `r0.x=${r0After.x}`);
    assert.ok(Math.abs(l0After.y - r0After.y) < 1e-4);
  });

  it('6. Construction segments are excluded from regions & emit REVOLVE_AXIS_CROSSING when a profile crosses a revolve axis', () => {
    // Rectangle [-10, 20] x [0, 20] crosses vertical construction revolve axis at x = 0!
    const crossing = applySketchGraphOps(createSketchGraph(), [
      { type: 'add_point', id: 'p0', x: -10, y: 0 },
      { type: 'add_point', id: 'p1', x: 20, y: 0 },
      { type: 'add_point', id: 'p2', x: 20, y: 20 },
      { type: 'add_point', id: 'p3', x: -10, y: 20 },
      { type: 'add_segment', id: 'e0', startVertexId: 'p0', endVertexId: 'p1', kind: 'line' },
      { type: 'add_segment', id: 'e1', startVertexId: 'p1', endVertexId: 'p2', kind: 'line' },
      { type: 'add_segment', id: 'e2', startVertexId: 'p2', endVertexId: 'p3', kind: 'line' },
      { type: 'add_segment', id: 'e3', startVertexId: 'p3', endVertexId: 'p0', kind: 'line' },
      { type: 'add_point', id: 'ax0', x: 0, y: -5, fixed: true },
      { type: 'add_point', id: 'ax1', x: 0, y: 25, fixed: true },
      { type: 'add_segment', id: 'rev_axis', startVertexId: 'ax0', endVertexId: 'ax1', kind: 'line', construction: true, revolveAxis: true },
    ]);
    // Construction revolve axis does NOT split the rectangle into two regions!
    assert.equal(crossing.regions.length, 1);
    assert.ok(Math.abs(crossing.regions[0].area - 600) < 1e-3);
    const crossWarn = crossing.warnings.find(w => w.code === 'REVOLVE_AXIS_CROSSING');
    assert.ok(crossWarn, 'Expected REVOLVE_AXIS_CROSSING warning');
    assert.equal(crossWarn.stage, 3);
    assert.ok(crossWarn.entityIds.includes('rev_axis'));

    // Profile strictly on the positive side [5, 25] x [0, 20] emits ZERO REVOLVE_AXIS_CROSSING warnings
    const clean = applySketchGraphOps(createSketchGraph(), [
      { type: 'add_point', id: 'p0', x: 5, y: 0 },
      { type: 'add_point', id: 'p1', x: 25, y: 0 },
      { type: 'add_point', id: 'p2', x: 25, y: 20 },
      { type: 'add_point', id: 'p3', x: 5, y: 20 },
      { type: 'add_segment', id: 'e0', startVertexId: 'p0', endVertexId: 'p1', kind: 'line' },
      { type: 'add_segment', id: 'e1', startVertexId: 'p1', endVertexId: 'p2', kind: 'line' },
      { type: 'add_segment', id: 'e2', startVertexId: 'p2', endVertexId: 'p3', kind: 'line' },
      { type: 'add_segment', id: 'e3', startVertexId: 'p3', endVertexId: 'p0', kind: 'line' },
      { type: 'add_point', id: 'ax0', x: 0, y: -5, fixed: true },
      { type: 'add_point', id: 'ax1', x: 0, y: 25, fixed: true },
      { type: 'add_segment', id: 'rev_axis', startVertexId: 'ax0', endVertexId: 'ax1', kind: 'line', construction: true, revolveAxis: true },
    ]);
    assert.equal(clean.regions.length, 1);
    assert.equal(clean.warnings.some(w => w.code === 'REVOLVE_AXIS_CROSSING'), false);
  });

  it('7. Solver conflict returns minimal conflicting set + singleRemovalFixes and refuses application cleanly', () => {
    const base = applySketchGraphOps(createSketchGraph(), [
      { type: 'add_point', id: 'p0', x: 0, y: 0, fixed: true },
      { type: 'add_point', id: 'p1', x: 30, y: 0 },
      { type: 'add_segment', id: 'e0', startVertexId: 'p0', endVertexId: 'p1', kind: 'line' },
      { type: 'add_constraint', constraint: { id: 'c_h', kind: 'horizontal', segmentId: 'e0' } },
      { type: 'add_constraint', constraint: { id: 'c_len', kind: 'length', segmentId: 'e0', value: 30 } },
    ]);
    assert.equal(base.solved, true);
    assert.equal(base.dof, 0);

    // Adding `vertical` to an already horizontal 30mm line is an irreducible geometric conflict
    const conflicted = applySketchGraphOps(base.sketch, [
      { type: 'add_constraint', constraint: { id: 'c_v_bad', kind: 'vertical', segmentId: 'e0' } },
    ]);
    assert.equal(conflicted.opResults[0].ok, false);
    assert.equal(conflicted.opResults[0].code, 'SOLVER_CONFLICT');
    assert.ok(conflicted.conflicts.length >= 1);
    assert.ok(conflicted.conflicts[0].minimalConflictingIds.length >= 2);
    assert.ok(conflicted.conflicts[0].singleRemovalFixes.length >= 1);
    assert.equal(conflicted.conflicts[0].rolledBack, true);
    // Refused cleanly -> sketch stays solved with original constraints
    assert.equal(conflicted.solved, true);
    assert.equal(conflicted.sketch.constraints.some(c => c.id === 'c_v_bad'), false);
  });

  it('8. Exercises Arc-Arc G1 tangency, equal_radius, concentric, collinear, and curved arc belly REVOLVE_AXIS_CROSSING', () => {
    // Shared-vertex Arc-Arc S-curve G1 tangency + equal_radius
    const gArcArc = applySketchGraphOps(createSketchGraph(), [
      { type: 'add_point', id: 'a0', x: 0, y: 0, fixed: true },
      { type: 'add_point', id: 'a1', x: 20, y: 0 },
      { type: 'add_point', id: 'a2', x: 40, y: 0, fixed: true },
      { type: 'add_segment', id: 'arcA', startVertexId: 'a0', endVertexId: 'a1', kind: 'arc', bulge: 0.45 },
      { type: 'add_segment', id: 'arcB', startVertexId: 'a1', endVertexId: 'a2', kind: 'arc', bulge: -0.35 },
      { type: 'add_constraint', constraint: { id: 'c_rA', kind: 'radius', segmentId: 'arcA', value: 15 } },
      { type: 'add_constraint', constraint: { id: 'c_eqr', kind: 'equal_radius', segmentAId: 'arcA', segmentBId: 'arcB' } },
      { type: 'add_constraint', constraint: { id: 'c_tan_aa', kind: 'tangent', segmentAId: 'arcA', segmentBId: 'arcB', sharedVertexId: 'a1' } },
    ]);
    assert.equal(gArcArc.solved, true);

    // Concentric + Collinear constraints
    const gConc = applySketchGraphOps(createSketchGraph(), [
      { type: 'add_point', id: 'c0', x: 10, y: 0, fixed: true },
      { type: 'add_point', id: 'c1', x: 0, y: 10, fixed: true },
      { type: 'add_point', id: 'd0', x: 16, y: 1 },
      { type: 'add_point', id: 'd1', x: 1, y: 16 },
      { type: 'add_segment', id: 'inner_arc', startVertexId: 'c0', endVertexId: 'c1', kind: 'arc', bulge: Math.tan(Math.PI / 8) },
      { type: 'add_segment', id: 'outer_arc', startVertexId: 'd0', endVertexId: 'd1', kind: 'arc', bulge: Math.tan(Math.PI / 8) },
      { type: 'add_constraint', constraint: { id: 'c_conc', kind: 'concentric', segmentAId: 'inner_arc', segmentBId: 'outer_arc' } },
      { type: 'add_constraint', constraint: { id: 'c_or', kind: 'radius', segmentId: 'outer_arc', value: 15 } },
    ]);
    assert.equal(gConc.solved, true);

    // Curved arc belly crossing construction revolve axis x = 0 even though all vertices have x = +2!
    const arcCross = applySketchGraphOps(createSketchGraph(), [
      { type: 'add_point', id: 'v0', x: 2, y: 0 },
      { type: 'add_point', id: 'v1', x: 2, y: 10 },
      // Semicircle from (2,0) to (2,10) bulging LEFT (bulge = -1 => center=(2,5), r=5 => leftmost point x = -3 < 0!)
      { type: 'add_segment', id: 's_arc', startVertexId: 'v0', endVertexId: 'v1', kind: 'arc', bulge: -1 },
      { type: 'add_segment', id: 's_chord', startVertexId: 'v1', endVertexId: 'v0', kind: 'line' },
      { type: 'add_point', id: 'ax0', x: 0, y: -5, fixed: true },
      { type: 'add_point', id: 'ax1', x: 0, y: 15, fixed: true },
      { type: 'add_segment', id: 'rev_axis', startVertexId: 'ax0', endVertexId: 'ax1', kind: 'line', construction: true, revolveAxis: true },
    ]);
    assert.equal(arcCross.regions.length, 1);
    assert.ok(
      arcCross.warnings.some(w => w.code === 'REVOLVE_AXIS_CROSSING'),
      'Analytic arc extremum at x=-3 must trigger REVOLVE_AXIS_CROSSING even though vertices are at x=+2',
    );
  });

  it('9. (#5362) solveSketchGraphWithGcs returns solved:false on NaN/Infinity arc bulge, vertex coords, or Bezier CPs without throwing', () => {
    // 1. NaN arc bulge + radius constraint must NOT return solved:true with dropped radius
    const nanBulgeState: SketchGraphState = {
      vertices: [
        { id: 'v0', x: 0, y: 0, fixed: true },
        { id: 'v1', x: 10, y: 0 },
      ],
      edges: [
        { id: 'a0', kind: 'arc', startVertexId: 'v0', endVertexId: 'v1', bulge: Number.NaN },
      ],
      constraints: [
        { id: 'c_r', kind: 'radius', segmentId: 'a0', value: 10 },
      ],
      regionBindings: [],
    };
    const rBulge = solveSketchGraphWithGcs(nanBulgeState);
    assert.equal(rBulge.solved, false);
    assert.equal(rBulge.status, 'conflicting');
    assert.equal(rBulge.maxResidual, Infinity);

    // Also when no driving constraints exist, NaN bulge must still fail cleanly
    const nanBulgeUnconstrained: SketchGraphState = { ...nanBulgeState, constraints: [] };
    assert.equal(solveSketchGraphWithGcs(nanBulgeUnconstrained).solved, false);

    // 2. NaN / Infinity vertex coordinate must NOT throw uncaught
    const nanVertexState: SketchGraphState = {
      vertices: [
        { id: 'v0', x: 0, y: Number.NaN, fixed: true },
        { id: 'v1', x: 10, y: 0 },
      ],
      edges: [{ id: 'l0', kind: 'line', startVertexId: 'v0', endVertexId: 'v1' }],
      constraints: [{ id: 'c_l', kind: 'length', segmentId: 'l0', value: 10 }],
      regionBindings: [],
    };
    const rVertex = solveSketchGraphWithGcs(nanVertexState);
    assert.equal(rVertex.solved, false);
    assert.equal(rVertex.status, 'conflicting');
    assert.equal(rVertex.maxResidual, Infinity);

    // 3. NaN / -Infinity Bezier cp1/cp2 must NOT throw uncaught
    const nanBezierState: SketchGraphState = {
      vertices: [
        { id: 'v0', x: 0, y: 0, fixed: true },
        { id: 'v1', x: 20, y: 0 },
      ],
      edges: [
        {
          id: 'b0',
          kind: 'bezier',
          startVertexId: 'v0',
          endVertexId: 'v1',
          cp1: [Number.NaN, 5],
          cp2: [15, 5],
        },
      ],
      constraints: [{ id: 'c_d', kind: 'distance', aVertexId: 'v0', bVertexId: 'v1', value: 20 }],
      regionBindings: [],
    };
    const rBez = solveSketchGraphWithGcs(nanBezierState);
    assert.equal(rBez.solved, false);
    assert.equal(rBez.status, 'conflicting');
    assert.equal(rBez.maxResidual, Infinity);
  });

  it('10. (#5477) Concentric + tangent + parallel + perpendicular + equal constraint chain on full circles persists across Ø30 -> Ø5 -> Ø200 -> Ø20 mm sweep', () => {
    const mig = migrateLegacySketchToGraph(
      [
        { kind: 'circle', c: [0, 0], r: 15 },
        { kind: 'circle', c: [27.9, 17.3], r: 8 },
        { kind: 'polygon', closed: false, points: [[-14.65, 25], [14.65, 25]] },
        { kind: 'polygon', closed: false, points: [[-10, -25], [15, -35]] },
        { kind: 'polygon', closed: false, points: [[35, -10], [45, 20]] },
      ],
      { anchorPrimitives: false, allowOpenOnly: true },
    );
    assert.equal(mig.ok, true, mig.diagnostic?.message);
    assert.ok(mig.migrated);
    const g0 = mig.migrated.graph;
    const c1Top = g0.edges[0];
    const c1Bot = g0.edges[1];
    const c2Top = g0.edges[2];
    const c2Bot = g0.edges[3];
    const l1 = g0.edges[4];
    const l2 = g0.edges[5];
    const l3 = g0.edges[6];
    const c1RadId = mig.migrated.entityIdMap.constraints['0:circle:radius'];
    assert.ok(c1RadId);

    const chained = applySketchGraphOps(g0, [
      { type: 'add_constraint', constraint: { id: 'fix_l1a', kind: 'fixed', vertexId: l1.startVertexId } },
      { type: 'add_constraint', constraint: { id: 'h_l1', kind: 'horizontal', segmentId: l1.id } },
      { type: 'add_constraint', constraint: { id: 'len_l1', kind: 'length', segmentId: l1.id, value: 29.3 } },
      { type: 'add_constraint', constraint: { id: 'fix_l2a', kind: 'fixed', vertexId: l2.startVertexId } },
      { type: 'add_constraint', constraint: { id: 'fix_l3a', kind: 'fixed', vertexId: l3.startVertexId } },
      { type: 'add_constraint', constraint: { id: 'h_c1', kind: 'horizontal', aVertexId: c1Top.startVertexId, bVertexId: c1Top.endVertexId } },
      { type: 'add_constraint', constraint: { id: 'h_c2', kind: 'horizontal', aVertexId: c2Top.startVertexId, bVertexId: c2Top.endVertexId } },
      // Apply concentric (using mate semicircle c1Bot to verify canonical coupling) + tangent + parallel + perpendicular + equal
      { type: 'add_constraint', constraint: { id: 'conc_c1_c2', kind: 'concentric', segmentAId: c1Bot.id, segmentBId: c2Top.id } },
      { type: 'add_constraint', constraint: { id: 'tan_c1_l1', kind: 'tangent', segmentAId: c1Top.id, segmentBId: l1.id } },
      { type: 'add_constraint', constraint: { id: 'par_l1_l2', kind: 'parallel', segmentAId: l1.id, segmentBId: l2.id } },
      { type: 'add_constraint', constraint: { id: 'perp_l1_l3', kind: 'perpendicular', segmentAId: l1.id, segmentBId: l3.id } },
      { type: 'add_constraint', constraint: { id: 'eq_l1_l2', kind: 'equal_length', segmentAId: l1.id, segmentBId: l2.id } },
    ]);
    assert.equal(chained.solved, true, `initial chain failed: ${JSON.stringify(chained.conflicts)}`);

    const verifyInvariants = (sk: SketchGraphState, expectedR1: number, label: string) => {
      const vMap = new Map(sk.vertices.map(v => [v.id, v]));
      const eMap = new Map(sk.edges.map(e => [e.id, e]));
      const arcGeom = (id: string) => {
        const e = eMap.get(id)!;
        const a = vMap.get(e.startVertexId)!;
        const b = vMap.get(e.endVertexId)!;
        return { ...arcOf([a.x, a.y], [b.x, b.y], e.bulge!), bulge: e.bulge! };
      };
      const aC1Top = arcGeom(c1Top.id);
      const aC1Bot = arcGeom(c1Bot.id);
      const aC2Top = arcGeom(c2Top.id);
      const aC2Bot = arcGeom(c2Bot.id);

      // Both halves of C1 and C2 stay exact full circles (bulge === 1, identical center & radius)
      assert.ok(Math.abs(aC1Top.bulge - 1) < 1e-4, `${label}: C1 top bulge=${aC1Top.bulge}`);
      assert.ok(Math.abs(aC1Bot.bulge - 1) < 1e-4, `${label}: C1 bot bulge=${aC1Bot.bulge}`);
      assert.ok(Math.abs(aC2Top.bulge - 1) < 1e-4, `${label}: C2 top bulge=${aC2Top.bulge}`);
      assert.ok(Math.abs(aC2Bot.bulge - 1) < 1e-4, `${label}: C2 bot bulge=${aC2Bot.bulge}`);
      assert.ok(Math.abs(aC1Top.radius - expectedR1) < 1e-4, `${label}: C1 r=${aC1Top.radius} expected=${expectedR1}`);
      assert.ok(Math.abs(aC1Bot.radius - expectedR1) < 1e-4, `${label}: C1 bot r=${aC1Bot.radius} expected=${expectedR1}`);
      assert.ok(Math.abs(aC2Top.radius - 8) < 1e-4, `${label}: C2 r=${aC2Top.radius} expected=8`);
      assert.ok(Math.abs(aC2Bot.radius - 8) < 1e-4, `${label}: C2 bot r=${aC2Bot.radius} expected=8`);

      // Concentricity preserved: C1 and C2 share exact center
      const centerDist = Math.hypot(aC1Top.center[0] - aC2Top.center[0], aC1Top.center[1] - aC2Top.center[1]);
      assert.ok(centerDist < 1e-4, `${label}: C1/C2 concentricity broke, dist=${centerDist}`);

      // Tangency preserved: |dist(center(C1), L1) - R1| < 1e-4
      const l1Start = vMap.get(l1.startVertexId)!;
      const l1End = vMap.get(l1.endVertexId)!;
      const l1Dist = Math.abs(aC1Top.center[1] - l1Start.y);
      assert.ok(Math.abs(l1Dist - expectedR1) < 1e-4, `${label}: C1-L1 tangency broke, dist=${l1Dist} expected=${expectedR1}`);
      assert.ok(Math.abs(l1End.y - l1Start.y) < 1e-4, `${label}: L1 horizontal broke`);

      // L1 ∥ L2, L1 ⊥ L3, |L1| == |L2| == 29.3
      const l2Start = vMap.get(l2.startVertexId)!, l2End = vMap.get(l2.endVertexId)!;
      const l3Start = vMap.get(l3.startVertexId)!, l3End = vMap.get(l3.endVertexId)!;
      assert.ok(Math.abs(l2End.y - l2Start.y) < 1e-4, `${label}: L2 parallel to L1 broke`);
      assert.ok(Math.abs(Math.hypot(l2End.x - l2Start.x, l2End.y - l2Start.y) - 29.3) < 1e-4, `${label}: L2 equal length broke`);
      assert.ok(Math.abs(l3End.x - l3Start.x) < 1e-4, `${label}: L3 perpendicular to L1 broke`);
    };

    verifyInvariants(chained.sketch, 15, 'Ø30 (initial)');

    // Sweep C1 diameter Ø30 -> Ø5 -> Ø200 -> Ø20 mm (radii 2.5 -> 100 -> 10)
    let cur = chained.sketch;
    for (const r1 of [2.5, 100, 10]) {
      const next = applySketchGraphOps(cur, [
        { type: 'set_dimension', constraintId: c1RadId, value: r1 },
      ]);
      assert.equal(next.opResults[0]?.ok, true, `r1=${r1} op failed: ${next.opResults[0]?.message}`);
      assert.equal(next.solved, true, `r1=${r1} failed to converge: ${JSON.stringify(next.conflicts)}`);
      cur = next.sketch;
      verifyInvariants(cur, r1, `Ø${r1 * 2}`);
    }
  });
});
