import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  applySketchGraphOps,
  convertConstraintToDriving,
  createRegionRefFromRegion,
  createSketchGraph,
  detectVectorNetworkRegions,
  rematchRegionRef,
  rematchSketchGraphFeatureRefs,
  type RegionRematchCandidateInput,
  type RegionRef,
  type SketchGraphState,
} from '../src/sketch';

function makeFullyConstrained40x20Rect(): SketchGraphState {
  const base = createSketchGraph({
    vertices: [
      { id: 'v0', x: 0, y: 0, fixed: true },
      { id: 'v1', x: 40, y: 0 },
      { id: 'v2', x: 40, y: 20 },
      { id: 'v3', x: 0, y: 20 },
    ],
    edges: [
      { id: 'e0', startVertexId: 'v0', endVertexId: 'v1', kind: 'line' },
      { id: 'e1', startVertexId: 'v1', endVertexId: 'v2', kind: 'line' },
      { id: 'e2', startVertexId: 'v2', endVertexId: 'v3', kind: 'line' },
      { id: 'e3', startVertexId: 'v3', endVertexId: 'v0', kind: 'line' },
    ],
    constraints: [
      { id: 'c_h0', kind: 'horizontal', segmentId: 'e0' },
      { id: 'c_h2', kind: 'horizontal', segmentId: 'e2' },
      { id: 'c_v1', kind: 'vertical', segmentId: 'e1' },
      { id: 'c_v3', kind: 'vertical', segmentId: 'e3' },
      { id: 'c_w', kind: 'length', segmentId: 'e0', value: 40 },
      { id: 'c_h', kind: 'length', segmentId: 'e1', value: 20 },
    ],
  });
  return base;
}

describe('Driven Dimension Guards & Outer/Hole RegionRef Rematching (#3649, #3650)', () => {
  it('1. #3649: convertConstraintToDriving refuses over-defining driven diagonal on dof===0 40x20 rect with OVER_DEFINED_SUGGESTED_DRIVEN', () => {
    const rect = makeFullyConstrained40x20Rect();
    const withDiag = applySketchGraphOps(rect, [
      {
        type: 'add_constraint',
        constraint: {
          id: 'c_diag',
          kind: 'distance',
          aVertexId: 'v0',
          bVertexId: 'v2',
          value: Math.hypot(40, 20),
          driven: true,
        },
      },
    ]);
    assert.equal(withDiag.dof, 0);
    assert.equal(withDiag.rolledBackCount, 0);

    const promote = convertConstraintToDriving(withDiag.sketch, 'c_diag');
    assert.equal(promote.rolledBackCount, 1);
    assert.equal(promote.appliedCount, 0);
    assert.equal(promote.opResults[0].ok, false);
    assert.equal(promote.opResults[0].code, 'OVER_DEFINED_SUGGESTED_DRIVEN');
    assert.equal(promote.overDefineProposals.length, 1);
    assert.equal(promote.overDefineProposals[0].constraintId, 'c_diag');
    assert.equal(promote.overDefineProposals[0].overDefined, true);
    assert.equal(promote.overDefineProposals[0].suggestedDriven, true);
    assert.ok(promote.overDefineProposals[0].removableCandidates.length > 0);
    // Constraint remains driven: true (solver state uncorrupted!).
    const cDiag = promote.sketch.constraints.find(c => c.id === 'c_diag');
    assert.ok(cDiag && 'driven' in cDiag && cDiag.driven === true);
  });

  it('2. #3649: split_segment on an arc with driven radius/diameter does NOT inject driving equal_radius or consume DOF', () => {
    const arcGraph = createSketchGraph({
      vertices: [
        { id: 'v0', x: 0, y: 0, fixed: true },
        { id: 'v1', x: 20, y: 0, fixed: true },
      ],
      edges: [
        { id: 'arc1', startVertexId: 'v0', endVertexId: 'v1', kind: 'arc', bulge: 1 },
      ],
      constraints: [
        { id: 'c_ref_r', kind: 'radius', segmentId: 'arc1', value: 10, driven: true },
        { id: 'c_ref_d', kind: 'diameter', segmentId: 'arc1', value: 20, driven: true },
      ],
    });
    const before = applySketchGraphOps(arcGraph, []);
    const split = applySketchGraphOps(arcGraph, [
      {
        type: 'split_segment',
        segmentId: 'arc1',
        at: 0.5,
        junctionVertexId: 'v_mid',
        firstSegmentId: 'arc1_a',
        secondSegmentId: 'arc1_b',
      },
    ]);
    assert.equal(split.rolledBackCount, 0);
    assert.equal(split.solved, true);
    // Must NOT inject any driving equal_radius constraint!
    assert.equal(split.sketch.constraints.some(c => c.kind === 'equal_radius'), false);
    // Driven radius & diameter migrated cleanly onto arc1_a, both still driven: true.
    const rMigrated = split.sketch.constraints.find(c => c.id === 'c_ref_r');
    const dMigrated = split.sketch.constraints.find(c => c.id === 'c_ref_d');
    assert.ok(rMigrated && rMigrated.kind === 'radius' && rMigrated.segmentId === 'arc1_a' && rMigrated.driven === true);
    assert.ok(dMigrated && dMigrated.kind === 'diameter' && dMigrated.segmentId === 'arc1_a' && dMigrated.driven === true);
    // Splitting a free arc adds a free junction vertex (+2 DOF) + extra arc center (+1 DOF) — never reduced by an unwanted equal_radius!
    assert.ok(split.dof >= before.dof, `expected dof >= ${before.dof}, got ${split.dof}`);
  });

  it('3. #3649: set_dimension rejects expression change on driven: true dimension with DRIVEN_DIMENSION_READONLY', () => {
    const rect = makeFullyConstrained40x20Rect();
    const withRef = applySketchGraphOps(
      { ...rect, variables: { baseW: 20 } },
      [
        {
          type: 'add_constraint',
          constraint: {
            id: 'c_diag',
            kind: 'distance',
            aVertexId: 'v0',
            bVertexId: 'v2',
            value: Math.hypot(40, 20),
            driven: true,
          },
        },
      ],
    );
    const diagVal = Math.hypot(40, 20);
    const editExpr = applySketchGraphOps(withRef.sketch, [
      {
        type: 'set_dimension',
        constraintId: 'c_diag',
        value: diagVal,
        expression: 'baseW * 2',
      },
    ]);
    assert.equal(editExpr.rolledBackCount, 1);
    assert.equal(editExpr.opResults[0].ok, false);
    assert.equal(editExpr.opResults[0].code, 'DRIVEN_DIMENSION_READONLY');
  });

  it('4. #3650: 4-edge outer plate survives adding 2 rectangular holes (8 edges) AND deleting both holes symmetrically', () => {
    const plateOnly = createSketchGraph({
      vertices: [
        { id: 'o0', x: 0, y: 0, fixed: true },
        { id: 'o1', x: 100, y: 0, fixed: true },
        { id: 'o2', x: 100, y: 60, fixed: true },
        { id: 'o3', x: 0, y: 60, fixed: true },
      ],
      edges: [
        { id: 'o_bot', startVertexId: 'o0', endVertexId: 'o1', kind: 'line' },
        { id: 'o_right', startVertexId: 'o1', endVertexId: 'o2', kind: 'line' },
        { id: 'o_top', startVertexId: 'o2', endVertexId: 'o3', kind: 'line' },
        { id: 'o_left', startVertexId: 'o3', endVertexId: 'o0', kind: 'line' },
      ],
    });
    const baseRegions = detectVectorNetworkRegions({ vertices: plateOnly.vertices, edges: plateOnly.edges });
    assert.equal(baseRegions.length, 1);
    const plateRefFromClean = createRegionRefFromRegion('sk-plate', baseRegions[0], {
      intent: 'include',
      seedPoint: [50, 5],
      label: 'outer-plate',
    });

    // Add TWO 4-edge rectangular holes (8 new edges -> 12 total edges on outer region!)
    const withTwoHoles = applySketchGraphOps(plateOnly, [
      { type: 'add_point', id: 'a0', x: 10, y: 15, fixed: true },
      { type: 'add_point', id: 'a1', x: 30, y: 15, fixed: true },
      { type: 'add_point', id: 'a2', x: 30, y: 45, fixed: true },
      { type: 'add_point', id: 'a3', x: 10, y: 45, fixed: true },
      { type: 'add_segment', id: 'ha0', startVertexId: 'a0', endVertexId: 'a1', kind: 'line' },
      { type: 'add_segment', id: 'ha1', startVertexId: 'a1', endVertexId: 'a2', kind: 'line' },
      { type: 'add_segment', id: 'ha2', startVertexId: 'a2', endVertexId: 'a3', kind: 'line' },
      { type: 'add_segment', id: 'ha3', startVertexId: 'a3', endVertexId: 'a0', kind: 'line' },
      { type: 'add_point', id: 'b0', x: 60, y: 15, fixed: true },
      { type: 'add_point', id: 'b1', x: 85, y: 15, fixed: true },
      { type: 'add_point', id: 'b2', x: 85, y: 45, fixed: true },
      { type: 'add_point', id: 'b3', x: 60, y: 45, fixed: true },
      { type: 'add_segment', id: 'hb0', startVertexId: 'b0', endVertexId: 'b1', kind: 'line' },
      { type: 'add_segment', id: 'hb1', startVertexId: 'b1', endVertexId: 'b2', kind: 'line' },
      { type: 'add_segment', id: 'hb2', startVertexId: 'b2', endVertexId: 'b3', kind: 'line' },
      { type: 'add_segment', id: 'hb3', startVertexId: 'b3', endVertexId: 'b0', kind: 'line' },
    ]);
    assert.equal(withTwoHoles.rolledBackCount, 0);

    // Adding 2 holes (8 edges) MUST NOT break the 4-edge outer plate RegionRef!
    const afterAddingTwoHoles = rematchSketchGraphFeatureRefs(
      'extrude-plate',
      [plateRefFromClean],
      withTwoHoles.sketch,
    );
    assert.equal(afterAddingTwoHoles.summary.valid, true);
    assert.equal(afterAddingTwoHoles.summary.status, 'valid');
    assert.equal(afterAddingTwoHoles.summary.includeRegionIds.length, 1);
    assert.equal(afterAddingTwoHoles.summary.results[0].strategy, 'exact-boundary');
    assert.equal(afterAddingTwoHoles.summary.results[0].telemetry.overlapRatio, 1);

    // Symmetric case: capture outer RegionRef WITH 2 holes (12 total edges), then delete BOTH holes!
    const holedOuterRegion = afterAddingTwoHoles.regions.find(r => r.outerSideTags.includes('o_bot'))!;
    assert.ok(holedOuterRegion);
    assert.equal(holedOuterRegion.sourceEntityIds.length, 12);
    assert.equal(holedOuterRegion.outerSideTags.length, 4);
    const plateRefFromHoled = createRegionRefFromRegion('sk-plate', holedOuterRegion, {
      intent: 'include',
      seedPoint: [50, 5],
      label: 'outer-plate-holed',
    });

    const afterDeletingBothHoles = rematchSketchGraphFeatureRefs(
      'extrude-plate',
      [plateRefFromHoled],
      plateOnly,
    );
    assert.equal(afterDeletingBothHoles.summary.valid, true);
    assert.equal(afterDeletingBothHoles.summary.status, 'valid');
    assert.equal(afterDeletingBothHoles.summary.includeRegionIds.length, 1);
    assert.equal(afterDeletingBothHoles.summary.results[0].strategy, 'exact-boundary');
    assert.equal(afterDeletingBothHoles.summary.results[0].telemetry.overlapRatio, 1);
  });

  it('5. #3650: multiple lineageExactMatch ties with seed outside all regions reports AMBIGUOUS_CANDIDATES', () => {
    const ref: RegionRef = {
      sketchId: 'sk-lin-tie',
      seedPoint: [500, 500],
      boundarySignature: ['e1', 'e2', 'e3'],
      intent: 'include',
    };
    const candA: RegionRematchCandidateInput = {
      id: 'reg_a',
      sourceEntityIds: ['e1_a', 'e2', 'e3'],
      area: 100,
      centroid: [10, 10],
      interiorPoint: [10, 10],
      containsPoint: () => 'out',
    };
    const candB: RegionRematchCandidateInput = {
      id: 'reg_b',
      sourceEntityIds: ['e1_b', 'e2', 'e3'],
      area: 100,
      centroid: [50, 10],
      interiorPoint: [50, 10],
      containsPoint: () => 'out',
    };
    const res = rematchRegionRef(ref, [candA, candB], {
      segmentLineageMap: { e1_a: 'e1', e1_b: 'e1' },
    });
    assert.equal(res.status, 'needs-reselection');
    assert.equal(res.matchedRegionId, null);
    assert.equal(res.diagnostic.code, 'AMBIGUOUS_CANDIDATES');
    assert.equal(res.diagnostic.severity, 'warning');
  });
});
