import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  applyApprovedSketchGraphOps,
  applySketchGraphOps,
  createSketchGraph,
  measureSketchGraphDimensionValue,
  previewSketchGraphOps,
  type SketchGraphOp,
} from '../src/sketch/sketchGraphOps';
import { reflectPointAcrossLine } from '../src/sketch/sketchGraphSolverExtras';
import { detectStage3TopologyWarnings, detectStage5IntentWarnings } from '../src/sketch/sketchGraphValidation';

describe('Sketch Graph Local Operations Diff API & 5-Stage Validation Ladder (#3557)', () => {
  it('1. Builds a fully constrained 40x20 rectangle from local ops, validates Stage 4 extrude, and edits via set_dimension', () => {
    const empty = createSketchGraph();
    const ops: SketchGraphOp[] = [
      { type: 'add_point', id: 'p0', x: 0, y: 0, fixed: true },
      { type: 'add_point', id: 'p1', x: 35, y: 1 },
      { type: 'add_point', id: 'p2', x: 38, y: 22 },
      { type: 'add_point', id: 'p3', x: -1, y: 19 },
      { type: 'add_segment', id: 'e_bot', startVertexId: 'p0', endVertexId: 'p1', kind: 'line' },
      { type: 'add_segment', id: 'e_right', startVertexId: 'p1', endVertexId: 'p2', kind: 'line' },
      { type: 'add_segment', id: 'e_top', startVertexId: 'p2', endVertexId: 'p3', kind: 'line' },
      { type: 'add_segment', id: 'e_left', startVertexId: 'p3', endVertexId: 'p0', kind: 'line' },
      { type: 'add_constraint', constraint: { id: 'c_h_bot', kind: 'horizontal', segmentId: 'e_bot' } },
      { type: 'add_constraint', constraint: { id: 'c_h_top', kind: 'horizontal', segmentId: 'e_top' } },
      { type: 'add_constraint', constraint: { id: 'c_v_right', kind: 'vertical', segmentId: 'e_right' } },
      { type: 'add_constraint', constraint: { id: 'c_v_left', kind: 'vertical', segmentId: 'e_left' } },
      { type: 'add_constraint', constraint: { id: 'c_w', kind: 'length', segmentId: 'e_bot', value: 40 } },
      { type: 'add_constraint', constraint: { id: 'c_h', kind: 'length', segmentId: 'e_right', value: 20 } },
    ];

    const res = applySketchGraphOps(empty, ops, { validateExtrude: { depthMm: 10 } });
    assert.equal(res.appliedCount, ops.length);
    assert.equal(res.rolledBackCount, 0);
    assert.equal(res.solved, true);
    assert.equal(res.dof, 0);
    assert.equal(res.conflicts.length, 0);
    assert.equal(res.stages.stage1SyntaxOk, true);
    assert.equal(res.stages.stage2SolverOk, true);
    assert.equal(res.stages.stage3RegionsOk, true);
    assert.equal(res.stages.stage4ExtrudeOk, true);
    assert.equal(res.stages.stage5IntentOk, true);

    // Exact solved coordinates (40 x 20 rectangle anchored at origin)
    const byId = new Map(res.sketch.vertices.map(v => [v.id, v]));
    assert.ok(Math.abs(byId.get('p1')!.x - 40) < 1e-5 && Math.abs(byId.get('p1')!.y) < 1e-5);
    assert.ok(Math.abs(byId.get('p2')!.x - 40) < 1e-5 && Math.abs(byId.get('p2')!.y - 20) < 1e-5);
    assert.ok(Math.abs(byId.get('p3')!.x) < 1e-5 && Math.abs(byId.get('p3')!.y - 20) < 1e-5);

    // Exact Stage 3 region + Stage 4 strict B-Rep extrude volume (40*20*10 = 8000 mm^3)
    assert.equal(res.regions.length, 1);
    assert.ok(Math.abs(res.regions[0].area - 800) < 1e-4);
    assert.ok(res.extrudeValidation?.valid);
    assert.equal(res.extrudeValidation?.bodyCount, 1);
    assert.ok(Math.abs((res.extrudeValidation?.totalVolumeMm3 ?? 0) - 8000) < 1e-3);

    // Exact diff reporting
    assert.equal(res.diff.addedPoints.length, 4);
    assert.equal(res.diff.addedSegments.length, 4);
    assert.equal(res.diff.addedConstraints.length, 6);
    assert.equal(res.diff.gainedRegions.length, 1);

    // Mutate driving dimension 40 -> 55 via stable constraint ID only (zero sketch JSON re-upload)
    const editRes = applySketchGraphOps(
      res.sketch,
      [{ type: 'set_dimension', constraintId: 'c_w', value: 55 }],
      { validateExtrude: { depthMm: 10 } },
    );
    assert.equal(editRes.solved, true);
    assert.equal(editRes.dof, 0);
    assert.deepEqual(editRes.diff.updatedDimensions, [{ constraintId: 'c_w', previousValue: 40, nextValue: 55 }]);
    assert.ok(editRes.diff.movedPoints.some(m => m.id === 'p1' && Math.abs(m.to[0] - 55) < 1e-5));
    assert.ok(editRes.diff.movedPoints.some(m => m.id === 'p2' && Math.abs(m.to[0] - 55) < 1e-5));
    assert.ok(Math.abs(editRes.regions[0].area - 1100) < 1e-4);
    assert.ok(Math.abs((editRes.extrudeValidation?.totalVolumeMm3 ?? 0) - 11000) < 1e-3);
  });

  it('2. Supports 2-vertex curved loops, exact analytic arc/bezier split_segment, and toggle_region hole extrusion', () => {
    // 2a. 2-vertex circular loop (R = 10 mm) -> valid closed region + Stage 4 extrude
    const circleRes = applySketchGraphOps(
      createSketchGraph(),
      [
        { type: 'add_point', id: 'c0', x: 10, y: 0 },
        { type: 'add_point', id: 'c1', x: -10, y: 0 },
        { type: 'add_segment', id: 'arc_top', startVertexId: 'c0', endVertexId: 'c1', kind: 'arc', bulge: 1 },
        { type: 'add_segment', id: 'arc_bot', startVertexId: 'c1', endVertexId: 'c0', kind: 'arc', bulge: 1 },
      ],
      { validateExtrude: { depthMm: 8 } },
    );
    assert.equal(circleRes.solved, true);
    assert.equal(circleRes.regions.length, 1);
    const circleArea = Math.PI * 100;
    assert.ok(Math.abs(circleRes.regions[0].area - circleArea) < 1e-3, `2-vertex curved loop area: ${circleRes.regions[0].area}`);
    assert.ok(circleRes.extrudeValidation?.valid);
    assert.ok(Math.abs((circleRes.extrudeValidation?.totalVolumeMm3 ?? 0) - circleArea * 8) < 1e-2);

    // 2b. Exact analytic arc split_segment at t=0.5 -> bulge must be exact Math.tan(pi/8) and area preserved!
    const splitArcRes = applySketchGraphOps(circleRes.sketch, [
      { type: 'split_segment', segmentId: 'arc_top', at: 0.5, junctionVertexId: 'c_mid', firstSegmentId: 'arc_q1', secondSegmentId: 'arc_q2' },
    ]);
    assert.equal(splitArcRes.appliedCount, 1);
    const midPt = splitArcRes.sketch.vertices.find(v => v.id === 'c_mid');
    assert.ok(midPt && Math.abs(midPt.x) < 1e-6 && Math.abs(midPt.y - 10) < 1e-6);
    const q1 = splitArcRes.sketch.edges.find(e => e.id === 'arc_q1');
    const q2 = splitArcRes.sketch.edges.find(e => e.id === 'arc_q2');
    assert.ok(q1 && Math.abs((q1.bulge ?? 0) - Math.tan(Math.PI / 8)) < 1e-9, 'arc split must use exact tan(sweep/4)');
    assert.ok(q2 && Math.abs((q2.bulge ?? 0) - Math.tan(Math.PI / 8)) < 1e-9, 'arc split must use exact tan(sweep/4)');
    assert.equal(splitArcRes.regions.length, 1);
    assert.ok(Math.abs(splitArcRes.regions[0].area - circleArea) < 1e-3);

    // 2c. Exact De Casteljau split on cubic Bézier + closed Bézier region Stage 4 extrude
    const bezRes = applySketchGraphOps(
      createSketchGraph(),
      [
        { type: 'add_point', id: 'b0', x: 0, y: 0 },
        { type: 'add_point', id: 'b1', x: 20, y: 0 },
        { type: 'add_segment', id: 'e_base', startVertexId: 'b0', endVertexId: 'b1', kind: 'line' },
        { type: 'add_segment', id: 'e_bez', startVertexId: 'b1', endVertexId: 'b0', kind: 'bezier', cp1: [20, 12], cp2: [0, 12] },
        { type: 'split_segment', segmentId: 'e_bez', at: 0.5, junctionVertexId: 'b_mid', firstSegmentId: 'bez_l', secondSegmentId: 'bez_r' },
      ],
      { validateExtrude: { depthMm: 5 } },
    );
    assert.equal(bezRes.appliedCount, 5);
    const bMid = bezRes.sketch.vertices.find(v => v.id === 'b_mid');
    // For symmetric cubic Bezier (20,0),(20,12),(0,12),(0,0) at t=0.5: x=10, y=0.75*12=9.0 exactly!
    assert.ok(bMid && Math.abs(bMid.x - 10) < 1e-6 && Math.abs(bMid.y - 9) < 1e-6);
    assert.equal(bezRes.regions.length, 1);
    assert.ok(bezRes.extrudeValidation?.valid);

    // 2d. Nested region toggle_region ('hole') subtracts inner loop in Stage 4 extrude!
    const nestedRes = applySketchGraphOps(createSketchGraph(), [
      { type: 'add_point', id: 'o0', x: 0, y: 0 },
      { type: 'add_point', id: 'o1', x: 40, y: 0 },
      { type: 'add_point', id: 'o2', x: 40, y: 30 },
      { type: 'add_point', id: 'o3', x: 0, y: 30 },
      { type: 'add_segment', id: 'os0', startVertexId: 'o0', endVertexId: 'o1' },
      { type: 'add_segment', id: 'os1', startVertexId: 'o1', endVertexId: 'o2' },
      { type: 'add_segment', id: 'os2', startVertexId: 'o2', endVertexId: 'o3' },
      { type: 'add_segment', id: 'os3', startVertexId: 'o3', endVertexId: 'o0' },
      { type: 'add_point', id: 'i0', x: 10, y: 10 },
      { type: 'add_point', id: 'i1', x: 20, y: 10 },
      { type: 'add_point', id: 'i2', x: 20, y: 20 },
      { type: 'add_point', id: 'i3', x: 10, y: 20 },
      { type: 'add_segment', id: 'is0', startVertexId: 'i0', endVertexId: 'i1' },
      { type: 'add_segment', id: 'is1', startVertexId: 'i1', endVertexId: 'i2' },
      { type: 'add_segment', id: 'is2', startVertexId: 'i2', endVertexId: 'i3' },
      { type: 'add_segment', id: 'is3', startVertexId: 'i3', endVertexId: 'i0' },
    ]);
    assert.equal(nestedRes.regions.length, 2);
    const innerRegion = nestedRes.regions.find(r => Math.abs(r.area - 100) < 1e-3);
    assert.ok(innerRegion, 'expected 10x10 inner region');

    const holedRes = applySketchGraphOps(
      nestedRes.sketch,
      [{ type: 'toggle_region', regionId: innerRegion.id, role: 'hole' }],
      { validateExtrude: { depthMm: 10 } },
    );
    assert.deepEqual(holedRes.diff.toggledRegions, [{ regionId: innerRegion.id, previousRole: 'active', nextRole: 'hole' }]);
    assert.ok(holedRes.extrudeValidation?.valid);
    assert.equal(holedRes.extrudeValidation?.bodyCount, 1);
    // (40*30 - 10*10) * 10 = 11,000 mm^3!
    assert.ok(Math.abs((holedRes.extrudeValidation?.totalVolumeMm3 ?? 0) - 11000) < 1e-2);
  });

  it('3. Mixed valid + invalid batch performs per-op atomic rollback while preserving all valid ops & surfacing solver conflicts', () => {
    const base = applySketchGraphOps(createSketchGraph(), [
      { type: 'add_point', id: 'p0', x: 0, y: 0, fixed: true },
      { type: 'add_point', id: 'p1', x: 30, y: 0 },
      { type: 'add_segment', id: 'e0', startVertexId: 'p0', endVertexId: 'p1' },
      { type: 'add_constraint', constraint: { id: 'c_h', kind: 'horizontal', segmentId: 'e0' } },
      { type: 'add_constraint', constraint: { id: 'c_l', kind: 'length', segmentId: 'e0', value: 30 } },
    ]).sketch;

    const mixedOps: SketchGraphOp[] = [
      // #0 VALID: add a new point
      { type: 'add_point', id: 'p2', x: 30, y: 20 },
      // #1 INVALID (Stage 1): unknown vertex ID
      { type: 'move_point', id: 'does_not_exist', x: 5, y: 5 },
      // #2 INVALID (Stage 1): zero-length self segment
      { type: 'add_segment', id: 'e_bad', startVertexId: 'p0', endVertexId: 'p0' },
      // #3 INVALID (Stage 1): moving fixed vertex without force
      { type: 'move_point', id: 'p0', x: 10, y: 10 },
      // #4 INVALID (Stage 2): conflicting vertical constraint on horizontal length-30 segment e0!
      { type: 'add_constraint', constraint: { id: 'c_conflict', kind: 'vertical', segmentId: 'e0' } },
      // #5 VALID: update length dimension 30 -> 45
      { type: 'set_dimension', constraintId: 'c_l', value: 45 },
    ];

    const res = applySketchGraphOps(base, mixedOps, { partialRollback: true, rollbackOnConflict: true });
    assert.equal(res.appliedCount, 2, 'only valid ops #0 and #5 should apply');
    assert.equal(res.rolledBackCount, 4, 'invalid ops #1, #2, #3, #4 must roll back atomically');
    assert.equal(res.solved, true, 'surviving sketch after rolling back conflict must remain solved');

    assert.equal(res.opResults[0].ok, true);
    assert.equal(res.opResults[1].ok, false);
    assert.equal(res.opResults[1].code, 'ENTITY_NOT_FOUND');
    assert.equal(res.opResults[2].ok, false);
    assert.equal(res.opResults[2].code, 'ZERO_LENGTH_SEGMENT');
    assert.equal(res.opResults[3].ok, false);
    assert.equal(res.opResults[3].code, 'FIXED_VERTEX');
    assert.equal(res.opResults[4].ok, false);
    assert.equal(res.opResults[4].stage, 2);
    assert.equal(res.opResults[4].code, 'SOLVER_CONFLICT');
    assert.equal(res.opResults[5].ok, true);

    // Stage 2 conflict was explicitly recorded with entity IDs and rolledBack: true
    assert.equal(res.conflicts.length, 1);
    assert.equal(res.conflicts[0].rolledBack, true);
    assert.ok(res.conflicts[0].constraintIds.includes('c_conflict') || res.conflicts[0].constraintIds.includes('c_h'));

    // Valid ops #0 and #5 took effect cleanly!
    assert.ok(res.sketch.vertices.some(v => v.id === 'p2'));
    const p1 = res.sketch.vertices.find(v => v.id === 'p1')!;
    assert.ok(Math.abs(p1.x - 45) < 1e-5 && Math.abs(p1.y) < 1e-5);

    // Also verify rollbackOnConflict: false surfaces active unsolved conflict with singleRemovalFixes
    const activeConflict = applySketchGraphOps(
      base,
      [{ type: 'add_constraint', constraint: { id: 'c_v_bad', kind: 'vertical', segmentId: 'e0' } }],
      { rollbackOnConflict: false },
    );
    assert.equal(activeConflict.solved, false);
    assert.equal(activeConflict.stages.stage2SolverOk, false);
    assert.ok(activeConflict.conflicts.length >= 1);
    assert.equal(activeConflict.conflicts[0].rolledBack, false);
    assert.ok(activeConflict.conflicts[0].minimalConflictingIds.length >= 2);
  });

  it('4. Stage 3 & Stage 5 surface region loss, micro-gap, self-intersection, and duplicate-segment diagnostics with locations', () => {
    // 4a. Region loss + open endpoints after delete_segment
    const rect = applySketchGraphOps(createSketchGraph(), [
      { type: 'add_point', id: 'r0', x: 0, y: 0 },
      { type: 'add_point', id: 'r1', x: 20, y: 0 },
      { type: 'add_point', id: 'r2', x: 20, y: 10 },
      { type: 'add_point', id: 'r3', x: 0, y: 10 },
      { type: 'add_segment', id: 's0', startVertexId: 'r0', endVertexId: 'r1' },
      { type: 'add_segment', id: 's1', startVertexId: 'r1', endVertexId: 'r2' },
      { type: 'add_segment', id: 's2', startVertexId: 'r2', endVertexId: 'r3' },
      { type: 'add_segment', id: 's3', startVertexId: 'r3', endVertexId: 'r0' },
    ]).sketch;

    const broken = applySketchGraphOps(rect, [{ type: 'delete_segment', segmentId: 's3' }]);
    assert.equal(broken.regions.length, 0);
    assert.equal(broken.diff.lostRegions.length, 1);
    assert.ok(broken.warnings.some(w => w.stage === 3 && w.code === 'REGION_LOST'));
    assert.ok(broken.warnings.some(w => w.stage === 3 && w.code === 'OPEN_ENDPOINT'));
    assert.ok(broken.warnings.some(w => w.stage === 5 && w.code === 'NO_CLOSED_REGION'));

    // 4b. Micro-gap (0.4 mm open gap between endpoints)
    const gapRes = applySketchGraphOps(createSketchGraph(), [
      { type: 'add_point', id: 'g0', x: 0, y: 0 },
      { type: 'add_point', id: 'g1', x: 20, y: 0 },
      { type: 'add_point', id: 'g2', x: 20, y: 10 },
      { type: 'add_point', id: 'g3', x: 0, y: 10 },
      { type: 'add_point', id: 'g4', x: 0, y: 0.4 },
      { type: 'add_segment', id: 'gs0', startVertexId: 'g0', endVertexId: 'g1' },
      { type: 'add_segment', id: 'gs1', startVertexId: 'g1', endVertexId: 'g2' },
      { type: 'add_segment', id: 'gs2', startVertexId: 'g2', endVertexId: 'g3' },
      { type: 'add_segment', id: 'gs3', startVertexId: 'g3', endVertexId: 'g4' },
    ]);
    const microGap = gapRes.warnings.find(w => w.code === 'MICRO_GAP');
    assert.ok(microGap, 'expected MICRO_GAP warning');
    assert.ok(Math.abs((microGap.measuredMm ?? 0) - 0.4) < 1e-4);
    assert.deepEqual([...microGap.entityIds].sort(), ['g0', 'g4']);

    // 4c. Self-intersection (crossing diagonals) + duplicate segment
    const crossRes = applySketchGraphOps(createSketchGraph(), [
      { type: 'add_point', id: 'x0', x: 0, y: 0 },
      { type: 'add_point', id: 'x1', x: 10, y: 10 },
      { type: 'add_point', id: 'x2', x: 10, y: 0 },
      { type: 'add_point', id: 'x3', x: 0, y: 10 },
      { type: 'add_segment', id: 'd1', startVertexId: 'x0', endVertexId: 'x1' },
      { type: 'add_segment', id: 'd2', startVertexId: 'x2', endVertexId: 'x3' },
      { type: 'add_segment', id: 'd1_dup', startVertexId: 'x1', endVertexId: 'x0' },
    ]);
    const si = crossRes.warnings.find(w => w.code === 'SELF_INTERSECTION');
    assert.ok(si, 'expected SELF_INTERSECTION warning');
    assert.ok(si.location && Math.abs(si.location[0] - 5) < 1e-5 && Math.abs(si.location[1] - 5) < 1e-5);
    assert.ok(crossRes.warnings.some(w => w.stage === 5 && w.code === 'DUPLICATE_SEGMENT'));
  });

  it('5. Human-in-the-loop previewSketchGraphOps & applyApprovedSketchGraphOps support partial approval without mutating input', () => {
    const start = createSketchGraph();
    const candidateOps: SketchGraphOp[] = [
      { type: 'add_point', id: 'a', x: 0, y: 0 },
      { type: 'add_point', id: 'b', x: 10, y: 0 },
      { type: 'add_point', id: 'c', x: 10, y: 10 },
    ];
    const preview = previewSketchGraphOps(start, candidateOps);
    assert.equal(preview.diff.addedPoints.length, 3);
    assert.equal(start.vertices.length, 0, 'preview must not mutate input sketch');

    const partial = applyApprovedSketchGraphOps(start, candidateOps, [0, 2]);
    assert.equal(partial.appliedCount, 2);
    assert.deepEqual(partial.sketch.vertices.map(v => v.id), ['a', 'c']);
  });

  it('6. (#5419) Vertex with both fixed:true and explicit fixed constraint is not double-counted as over-constrained', () => {
    const g = createSketchGraph({
      vertices: [
        { id: 'v0', x: 0, y: 0, fixed: true },
        { id: 'v1', x: 10, y: 0 },
      ],
      edges: [],
      constraints: [
        { id: 'cf', kind: 'fixed', vertexId: 'v0', x: 0, y: 0 },
      ],
    });
    const r = applySketchGraphOps(g, [{ type: 'move_point', id: 'v1', x: 12, y: 3 }]);
    assert.equal(r.opResults[0].ok, true, `move_point must succeed, got: ${r.opResults[0].message}`);
    assert.equal(r.solved, true);
    assert.equal(r.conflicts.length, 0);
    assert.equal(r.dof, 2, 'only v1 has 2 free DOFs');
    const v1 = r.sketch.vertices.find(v => v.id === 'v1')!;
    assert.ok(Math.abs(v1.x - 12) < 1e-6 && Math.abs(v1.y - 3) < 1e-6);
  });

  it('7. (#5414) reflectPointAcrossLine, detectStage3TopologyWarnings, and detectStage5IntentWarnings guard NaN/Infinity', () => {
    const r1 = reflectPointAcrossLine([3, 4], [Number.NaN, 0], [0, 10]);
    const r2 = reflectPointAcrossLine([3, 4], [0, 0], [Number.POSITIVE_INFINITY, 0]);
    const r3 = reflectPointAcrossLine([Number.NaN, 4], [0, 0], [0, 10]);
    for (const pt of [r1, r2, r3]) {
      assert.ok(Number.isFinite(pt[0]) && Number.isFinite(pt[1]), `reflected point must be finite, got ${JSON.stringify(pt)}`);
    }
    assert.deepEqual(r1, [3, 4]);
    assert.deepEqual(r2, [3, 4]);

    const gNan = createSketchGraph({
      vertices: [{ id: 'v0', x: Number.NaN, y: 0 }, { id: 'v1', x: 10, y: 0 }],
      edges: [{ id: 'e0', startVertexId: 'v0', endVertexId: 'v1', kind: 'line' }],
    });
    const w3 = detectStage3TopologyWarnings(gNan, 2);
    assert.ok(w3.some(w => w.code === 'INVALID_COORDINATE' && w.entityIds.includes('v0')));
    for (const w of w3) {
      if (w.location) {
        assert.ok(Number.isFinite(w.location[0]) && Number.isFinite(w.location[1]), 'Stage 3 warning location must never contain NaN');
      }
    }

    const w5 = detectStage5IntentWarnings(gNan, [], [], 'solved');
    assert.ok(w5.some(w => w.code === 'INVALID_COORDINATE' && w.entityIds.includes('e0')));
  });

  it('8. (#5413) add_segment rejects NaN vertices and measureSketchGraphDimensionValue("length") computes exact cubic Bézier & arc lengths', () => {
    const g1 = createSketchGraph({
      vertices: [
        { id: 'v0', x: 0, y: 0 },
        { id: 'v_nan', x: Number.NaN, y: 0 },
      ],
    });
    const r1 = applySketchGraphOps(g1, [
      { type: 'add_segment', id: 'e_nan_v', startVertexId: 'v0', endVertexId: 'v_nan', kind: 'line' },
    ]);
    assert.equal(r1.opResults[0].ok, false);
    assert.equal(r1.opResults[0].code, 'INVALID_COORDINATE');
    assert.equal(r1.sketch.edges.length, 0);

    // Cubic Bézier arc length for (0,0) -> (0,10) -> (10,10) -> (10,0) is ~20.0029 (strictly > straight chord 10)
    const g2 = createSketchGraph({
      vertices: [{ id: 'v0', x: 0, y: 0 }, { id: 'v1', x: 10, y: 0 }],
      edges: [
        { id: 'b0', startVertexId: 'v0', endVertexId: 'v1', kind: 'bezier', cp1: [0, 10], cp2: [10, 10] },
        { id: 'a0', startVertexId: 'v0', endVertexId: 'v1', kind: 'arc', bulge: 1 }, // semicircle R=5 -> arc length = 5*pi
      ],
      constraints: [
        { id: 'c_len_b', kind: 'length', segmentId: 'b0', value: 10 },
        { id: 'c_len_a', kind: 'length', segmentId: 'a0', value: 10 },
      ],
    });
    const bezLen = measureSketchGraphDimensionValue(g2, g2.constraints[0] as Extract<typeof g2.constraints[number], { kind: 'length' }>);
    assert.ok(bezLen !== null && bezLen > 19.9 && bezLen < 20.1, `expected cubic Bézier arc length ~20.00, got ${bezLen}`);
    const arcLen = measureSketchGraphDimensionValue(g2, g2.constraints[1] as Extract<typeof g2.constraints[number], { kind: 'length' }>);
    assert.ok(arcLen !== null && Math.abs(arcLen - 5 * Math.PI) < 1e-6, `expected semicircle arc length 5π, got ${arcLen}`);

    // Arc with NaN/Infinity bulge must return null (not fall back to straight chord length)
    for (const badBulge of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const gBadArc = createSketchGraph({
        vertices: [{ id: 'v0', x: 0, y: 0 }, { id: 'v1', x: 10, y: 0 }],
        edges: [{ id: 'a_bad', startVertexId: 'v0', endVertexId: 'v1', kind: 'arc', bulge: badBulge }],
        constraints: [{ id: 'c_len_bad', kind: 'length', segmentId: 'a_bad', value: 10 }],
      });
      assert.equal(
        measureSketchGraphDimensionValue(gBadArc, gBadArc.constraints[0] as Extract<typeof gBadArc.constraints[number], { kind: 'length' }>),
        null,
        `arc with bulge=${String(badBulge)} must return null`,
      );
    }
  });
});
