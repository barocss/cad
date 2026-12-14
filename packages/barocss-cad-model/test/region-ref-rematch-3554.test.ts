import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  DEFAULT_REGION_REMATCH_THRESHOLDS,
  applySketchGraphOps,
  createRegionRefFromRegion,
  createSegmentLineageTracker,
  createSketchGraph,
  detectVectorNetworkRegions,
  isEntityIdRetired,
  migrateLegacySketchToGraph,
  recordEntityRetirement,
  recordSegmentSplit,
  regionRefFromSketchGraphRegionRef,
  rematchFeatureRegionRefs,
  rematchRegionRef,
  rematchSketchGraphFeatureRefs,
  resolveSegmentAncestors,
  type RegionRematchCandidateInput,
  type RegionRef,
  type SketchGraphState,
  type SketchShape,
} from '../src/sketch';

function buildRectangleGraph(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  prefix: string,
): SketchGraphState {
  return createSketchGraph({
    vertices: [
      { id: `${prefix}_v0`, x: x0, y: y0, fixed: true },
      { id: `${prefix}_v1`, x: x1, y: y0, fixed: true },
      { id: `${prefix}_v2`, x: x1, y: y1, fixed: true },
      { id: `${prefix}_v3`, x: x0, y: y1, fixed: true },
    ],
    edges: [
      { id: `${prefix}_bot`, startVertexId: `${prefix}_v0`, endVertexId: `${prefix}_v1`, kind: 'line' },
      { id: `${prefix}_right`, startVertexId: `${prefix}_v1`, endVertexId: `${prefix}_v2`, kind: 'line' },
      { id: `${prefix}_top`, startVertexId: `${prefix}_v2`, endVertexId: `${prefix}_v3`, kind: 'line' },
      { id: `${prefix}_left`, startVertexId: `${prefix}_v3`, endVertexId: `${prefix}_v0`, kind: 'line' },
    ],
  });
}

describe('Sketch RegionRef & History Rematching (#3554)', () => {
  it('1. Segment splits (multi-generation derivedFrom) + added sibling wing preserve exact Extrude RegionRef identity without ID reuse', () => {
    const initialGraph = buildRectangleGraph(0, 0, 60, 40, 'r');
    const initialRegions = detectVectorNetworkRegions(initialGraph);
    assert.equal(initialRegions.length, 1);

    const bossRef = createRegionRefFromRegion('sk-main', initialRegions[0], {
      intent: 'include',
      seedPoint: [30, 20],
      label: 'main-boss',
    });

    // Baseline rematch hits exact-boundary.
    const baseline = rematchRegionRef(bossRef, initialRegions, { previousAreaMm2: 2400 });
    assert.equal(baseline.status, 'matched');
    assert.equal(baseline.strategy, 'exact-boundary');
    assert.equal(baseline.matchedRegionId, initialRegions[0].id);
    assert.equal(baseline.telemetry.overlapRatio, 1);
    assert.equal(baseline.telemetry.areaDeltaRatio, 0);

    // Split top edge once (`r_top` -> `r_top_a`, `r_top_b`), then split `r_top_a` again (`r_top_a1`, `r_top_a2`),
    // and add an adjacent sibling wing on the right (`[60..90] x [0..40]`).
    let tracker = createSegmentLineageTracker();
    const step1 = applySketchGraphOps(initialGraph, [
      {
        type: 'split_segment',
        segmentId: 'r_top',
        at: 0.5,
        junctionVertexId: 'r_vtop_mid',
        firstSegmentId: 'r_top_a',
        secondSegmentId: 'r_top_b',
      },
      {
        type: 'split_segment',
        segmentId: 'r_top_a',
        at: 0.5,
        junctionVertexId: 'r_vtop_q',
        firstSegmentId: 'r_top_a1',
        secondSegmentId: 'r_top_a2',
      },
      { type: 'add_point', id: 'w_v1', x: 90, y: 0, fixed: true },
      { type: 'add_point', id: 'w_v2', x: 90, y: 40, fixed: true },
      { type: 'add_segment', id: 'w_bot', startVertexId: 'r_v1', endVertexId: 'w_v1', kind: 'line' },
      { type: 'add_segment', id: 'w_right', startVertexId: 'w_v1', endVertexId: 'w_v2', kind: 'line' },
      { type: 'add_segment', id: 'w_top', startVertexId: 'w_v2', endVertexId: 'r_v2', kind: 'line' },
    ]);
    assert.equal(step1.rolledBackCount, 0);

    tracker = recordSegmentSplit(tracker, 'r_top', ['r_top_a', 'r_top_b']);
    tracker = recordSegmentSplit(tracker, 'r_top_a', ['r_top_a1', 'r_top_a2']);

    // Retired IDs cannot be reused and transitive ancestry resolves back to `r_top`.
    assert.equal(isEntityIdRetired(tracker, 'segment', 'r_top'), true);
    assert.equal(isEntityIdRetired(tracker, 'segment', 'r_top_a'), true);
    assert.throws(() => recordSegmentSplit(tracker, 'r_bot', ['r_top', 'r_bot_2']));
    assert.deepEqual(resolveSegmentAncestors('r_top_a1', tracker.derivedFrom), ['r_top_a1', 'r_top_a', 'r_top']);

    const { regions: afterRegions, summary } = rematchSketchGraphFeatureRefs(
      'extrude-boss',
      [bossRef],
      step1.sketch,
      { lineageTracker: tracker, previousAreaMm2: 2400 },
    );
    assert.equal(afterRegions.length, 2, `expected 2 regions, got ${afterRegions.length}: ops=${JSON.stringify(step1.opResults)}, verts=${JSON.stringify(step1.sketch.vertices)}, edges=${JSON.stringify(step1.sketch.edges)}`);
    assert.equal(summary.status, 'valid');
    assert.equal(summary.valid, true);
    assert.equal(summary.includeRegionIds.length, 1);
    assert.equal(summary.results[0].strategy, 'lineage-exact');
    assert.equal(summary.results[0].telemetry.overlapRatio, 1);
    assert.equal(summary.results[0].telemetry.seedContained, true);
    assert.ok(Math.abs((summary.results[0].matchedRegion?.area ?? 0) - 2400) < 1e-4);
  });

  it('2. Internal divider uses Tier 2 (seed-and-overlap) to stay on seed-containing half without stealing sibling, and refuses ambiguous divider-boundary seed', () => {
    const base = buildRectangleGraph(0, 0, 80, 40, 'p');
    const baseRegions = detectVectorNetworkRegions(base);
    assert.equal(baseRegions.length, 1);

    const leftSeedRef = createRegionRefFromRegion('sk-split', baseRegions[0], {
      intent: 'include',
      seedPoint: [20, 20],
    });
    const onDividerSeedRef = createRegionRefFromRegion('sk-split', baseRegions[0], {
      intent: 'include',
      seedPoint: [40, 20],
    });

    const splitRes = applySketchGraphOps(base, [
      {
        type: 'split_segment',
        segmentId: 'p_bot',
        at: 0.5,
        junctionVertexId: 'p_mid_bot',
        firstSegmentId: 'p_bot_l',
        secondSegmentId: 'p_bot_r',
      },
      {
        type: 'split_segment',
        segmentId: 'p_top',
        at: 0.5,
        junctionVertexId: 'p_mid_top',
        firstSegmentId: 'p_top_r',
        secondSegmentId: 'p_top_l',
      },
      { type: 'add_segment', id: 'p_div', startVertexId: 'p_mid_bot', endVertexId: 'p_mid_top', kind: 'line' },
    ]);
    assert.equal(splitRes.rolledBackCount, 0);

    let tracker = createSegmentLineageTracker();
    tracker = recordSegmentSplit(tracker, 'p_bot', ['p_bot_l', 'p_bot_r']);
    tracker = recordSegmentSplit(tracker, 'p_top', ['p_top_r', 'p_top_l']);

    const regions = detectVectorNetworkRegions(splitRes.sketch);
    assert.equal(regions.length, 2);

    const leftMatch = rematchRegionRef(leftSeedRef, regions, { lineageTracker: tracker });
    assert.equal(leftMatch.status, 'matched');
    assert.equal(leftMatch.strategy, 'seed-and-overlap');
    assert.equal(leftMatch.telemetry.seedContained, true);
    assert.ok(leftMatch.telemetry.overlapRatio >= DEFAULT_REGION_REMATCH_THRESHOLDS.minBoundaryOverlapRatio);
    assert.ok((leftMatch.matchedRegion?.centroid[0] ?? 999) < 40, 'matched strictly the left half containing seedPoint');

    // A seed point lying directly on the shared divider edge must NOT arbitrarily steal either sibling.
    const dividerRes = rematchRegionRef(onDividerSeedRef, regions, { lineageTracker: tracker });
    assert.equal(dividerRes.status, 'needs-reselection');
    assert.equal(dividerRes.matchedRegionId, null);
    assert.equal(dividerRes.diagnostic.severity, 'warning');
    assert.equal(dividerRes.diagnostic.highlightCandidateRegionIds.length, 2);
  });

  it('3. Deleting/opening an extruded region degrades cleanly to needs-reselection with ranked candidates and ZERO silent substitution onto sibling', () => {
    // Two adjacent regions sharing center divider `c_div`: Left [0..40] and Right [40..80].
    const twoRegionGraph = createSketchGraph({
      vertices: [
        { id: 'v0', x: 0, y: 0, fixed: true },
        { id: 'v1', x: 40, y: 0, fixed: true },
        { id: 'v2', x: 80, y: 0, fixed: true },
        { id: 'v3', x: 80, y: 40, fixed: true },
        { id: 'v4', x: 40, y: 40, fixed: true },
        { id: 'v5', x: 0, y: 40, fixed: true },
      ],
      edges: [
        { id: 'l_bot', startVertexId: 'v0', endVertexId: 'v1', kind: 'line' },
        { id: 'r_bot', startVertexId: 'v1', endVertexId: 'v2', kind: 'line' },
        { id: 'r_right', startVertexId: 'v2', endVertexId: 'v3', kind: 'line' },
        { id: 'r_top', startVertexId: 'v3', endVertexId: 'v4', kind: 'line' },
        { id: 'l_top', startVertexId: 'v4', endVertexId: 'v5', kind: 'line' },
        { id: 'l_left', startVertexId: 'v5', endVertexId: 'v0', kind: 'line' },
        { id: 'c_div', startVertexId: 'v1', endVertexId: 'v4', kind: 'line' },
      ],
    });
    const before = detectVectorNetworkRegions(twoRegionGraph);
    assert.equal(before.length, 2);
    const leftRegion = before.find(r => r.centroid[0] < 40)!;
    const rightRegion = before.find(r => r.centroid[0] > 40)!;
    assert.ok(leftRegion && rightRegion);

    const leftRef = createRegionRefFromRegion('sk-two', leftRegion, {
      intent: 'include',
      seedPoint: [20, 20],
      label: 'left-pocket',
    });

    // Delete `l_left` -> Left region opens & vanishes; ONLY Right region survives.
    const deleted = applySketchGraphOps(twoRegionGraph, [
      { type: 'delete_segment', segmentId: 'l_left' },
    ]);
    assert.equal(deleted.rolledBackCount, 0);
    const tracker = recordEntityRetirement(createSegmentLineageTracker(), { segmentIds: ['l_left'] });

    const { regions: after, summary } = rematchSketchGraphFeatureRefs(
      'extrude-left',
      [leftRef],
      deleted.sketch,
      { lineageTracker: tracker },
    );
    assert.equal(after.length, 1);
    assert.equal(after[0].id, rightRegion.id);

    // Must degrade cleanly to needs-reselection and NEVER silently substitute Right!
    assert.equal(summary.status, 'needs-reselection');
    assert.equal(summary.valid, false);
    assert.deepEqual(summary.includeRegionIds, []);
    assert.equal(summary.unresolvedRefs.length, 1);
    assert.equal(summary.results[0].matchedRegionId, null);
    assert.equal(summary.results[0].diagnostic.code, 'SEED_OUTSIDE_ALL_REGIONS');
    assert.equal(summary.results[0].diagnostic.severity, 'warning');
    assert.deepEqual(summary.highlightCandidateRegionIds, [rightRegion.id]);
    assert.equal(summary.results[0].candidates.length, 1);
    assert.equal(summary.results[0].candidates[0].regionId, rightRegion.id);
    assert.equal(summary.results[0].candidates[0].seedContained, false);
  });

  it('4. Exclude hole regions (rectangular + 2-vertex curved circular hole) rematch across analytic splits and never silently steal outer plate or sibling hole when deleted', () => {
    const plateWithTwoHoles = createSketchGraph({
      vertices: [
        // Outer plate [0..100] x [0..60]
        { id: 'o0', x: 0, y: 0, fixed: true },
        { id: 'o1', x: 100, y: 0, fixed: true },
        { id: 'o2', x: 100, y: 60, fixed: true },
        { id: 'o3', x: 0, y: 60, fixed: true },
        // Hole A (rect [10..30] x [15..45])
        { id: 'a0', x: 10, y: 15, fixed: true },
        { id: 'a1', x: 30, y: 15, fixed: true },
        { id: 'a2', x: 30, y: 45, fixed: true },
        { id: 'a3', x: 10, y: 45, fixed: true },
        // Hole B (2-vertex analytic circle centered at (70, 30), radius 10)
        { id: 'b0', x: 60, y: 30, fixed: true },
        { id: 'b1', x: 80, y: 30, fixed: true },
      ],
      edges: [
        { id: 'o_bot', startVertexId: 'o0', endVertexId: 'o1', kind: 'line' },
        { id: 'o_right', startVertexId: 'o1', endVertexId: 'o2', kind: 'line' },
        { id: 'o_top', startVertexId: 'o2', endVertexId: 'o3', kind: 'line' },
        { id: 'o_left', startVertexId: 'o3', endVertexId: 'o0', kind: 'line' },
        { id: 'ha_bot', startVertexId: 'a0', endVertexId: 'a1', kind: 'line' },
        { id: 'ha_right', startVertexId: 'a1', endVertexId: 'a2', kind: 'line' },
        { id: 'ha_top', startVertexId: 'a2', endVertexId: 'a3', kind: 'line' },
        { id: 'ha_left', startVertexId: 'a3', endVertexId: 'a0', kind: 'line' },
        { id: 'hb_bot', startVertexId: 'b0', endVertexId: 'b1', kind: 'arc', bulge: 1 },
        { id: 'hb_top', startVertexId: 'b1', endVertexId: 'b0', kind: 'arc', bulge: 1 },
      ],
    });

    const initialRegions = detectVectorNetworkRegions(plateWithTwoHoles);
    assert.equal(initialRegions.length, 3, 'outer plate + rect hole A + circular hole B');

    const outerRegion = initialRegions.find(r => r.sourceEntityIds.includes('o_bot'))!;
    const holeARegion = initialRegions.find(
      r => !r.sourceEntityIds.includes('o_bot') && r.sourceEntityIds.includes('ha_bot'),
    )!;
    const holeBRegion = initialRegions.find(
      r => !r.sourceEntityIds.includes('o_bot') && r.sourceEntityIds.includes('hb_bot'),
    )!;
    assert.ok(outerRegion && holeARegion && holeBRegion);
    assert.notEqual(outerRegion.id, holeARegion.id);
    assert.notEqual(outerRegion.id, holeBRegion.id);
    assert.notEqual(holeARegion.id, holeBRegion.id);

    const refs: RegionRef[] = [
      createRegionRefFromRegion('sk-plate', outerRegion, { intent: 'include', seedPoint: [50, 5], label: 'plate' }),
      createRegionRefFromRegion('sk-plate', holeARegion, { intent: 'exclude', seedPoint: [20, 30], label: 'hole-a' }),
      createRegionRefFromRegion('sk-plate', holeBRegion, { intent: 'exclude', seedPoint: [70, 30], label: 'hole-b-circle' }),
    ];

    // Split one straight edge of Hole A AND split the curved semicircle arc of Hole B!
    const splitHoles = applySketchGraphOps(plateWithTwoHoles, [
      {
        type: 'split_segment',
        segmentId: 'ha_top',
        at: 0.5,
        junctionVertexId: 'a_top_mid',
        firstSegmentId: 'ha_top_1',
        secondSegmentId: 'ha_top_2',
      },
      {
        type: 'split_segment',
        segmentId: 'hb_top',
        at: 0.5,
        junctionVertexId: 'b_top_apex',
        firstSegmentId: 'hb_top_1',
        secondSegmentId: 'hb_top_2',
      },
    ]);
    assert.equal(splitHoles.rolledBackCount, 0);

    let tracker = createSegmentLineageTracker();
    tracker = recordSegmentSplit(tracker, 'ha_top', ['ha_top_1', 'ha_top_2']);
    tracker = recordSegmentSplit(tracker, 'hb_top', ['hb_top_1', 'hb_top_2']);

    const afterSplit = rematchSketchGraphFeatureRefs('extrude-plate', refs, splitHoles.sketch, {
      lineageTracker: tracker,
    });
    assert.equal(afterSplit.summary.valid, true, `afterSplit=${JSON.stringify(afterSplit.summary.warnings)} results=${JSON.stringify(afterSplit.summary.results.map(r => ({ status: r.status, strategy: r.strategy, code: r.diagnostic.code, msg: r.diagnostic.message })))}`);
    assert.equal(afterSplit.summary.includeRegionIds.length, 1);
    assert.equal(afterSplit.summary.excludeRegionIds.length, 2);
    assert.equal(afterSplit.summary.results[1].strategy, 'lineage-exact');
    assert.equal(afterSplit.summary.results[2].strategy, 'lineage-exact');
    assert.ok(Math.abs((afterSplit.summary.results[2].matchedRegion?.area ?? 0) - Math.PI * 100) < 1e-2);

    // Now delete Hole A's right edge -> Hole A opens and vanishes!
    // Crucially, Hole A's old seedPoint [20, 30] now lies INSIDE the Outer Plate!
    // Hole A MUST degrade to `needs-reselection` (OVERLAP_BELOW_THRESHOLD) and NEVER claim the Outer Plate or Hole B!
    const deleteHoleA = applySketchGraphOps(splitHoles.sketch, [
      { type: 'delete_segment', segmentId: 'ha_right' },
    ]);
    assert.equal(deleteHoleA.rolledBackCount, 0);

    const afterDeleteHoleA = rematchSketchGraphFeatureRefs('extrude-plate', refs, deleteHoleA.sketch, {
      lineageTracker: tracker,
    });
    assert.equal(afterDeleteHoleA.summary.status, 'needs-reselection');
    assert.equal(afterDeleteHoleA.summary.valid, false);
    // Outer plate and circular Hole B STILL match cleanly (note: outer plate lost Hole A boundary edges,
    // while keeping all 4 outer boundary edges + Hole B boundary edges -> seed [50, 5] + high overlap)!
    assert.equal(afterDeleteHoleA.summary.includeRegionIds.length, 1);
    assert.equal(afterDeleteHoleA.summary.excludeRegionIds.length, 1);
    assert.equal(afterDeleteHoleA.summary.results[2].status, 'matched');
    assert.equal(afterDeleteHoleA.summary.results[2].matchedRegionId, afterDeleteHoleA.summary.excludeRegionIds[0]);

    // Hole A MUST NOT match Outer Plate or Hole B!
    const holeAResult = afterDeleteHoleA.summary.results[1];
    assert.equal(holeAResult.status, 'needs-reselection');
    assert.equal(holeAResult.matchedRegionId, null);
    assert.equal(holeAResult.telemetry.seedContained, true, 'old hole seed falls inside outer plate');
    assert.equal(holeAResult.telemetry.overlapRatio, 0, 'zero boundary overlap with outer plate');
    assert.equal(holeAResult.diagnostic.code, 'OVERLAP_BELOW_THRESHOLD');
    assert.equal(holeAResult.diagnostic.intent, 'exclude');
  });

  it('5. Measurable configurable thresholds, ambiguity margin guard, duplicate collision guard, and #3556 migration interop', () => {
    // 5a. Configurable threshold calibration on a merged-region scenario (3/7 ≈ 0.4286 overlap).
    const mergedCandidate: RegionRematchCandidateInput = {
      id: 'reg_merged',
      sourceEntityIds: ['e1_a', 'e1_b', 'e2', 'e3_a', 'e3_b', 'e4'],
      area: 3200,
      centroid: [40, 20],
      interiorPoint: [40, 20],
      containsPoint: () => 'in',
    };
    const leftRef: RegionRef = {
      sketchId: 'sk-cal',
      seedPoint: [20, 20],
      boundarySignature: ['e1_a', 'e3_a', 'e4', 'e5'],
      intent: 'include',
    };

    const strictRes = rematchRegionRef(leftRef, [mergedCandidate], {
      minBoundaryOverlapRatio: 0.5,
      previousAreaMm2: 1600,
    });
    assert.equal(strictRes.status, 'needs-reselection');
    assert.equal(strictRes.diagnostic.code, 'OVERLAP_BELOW_THRESHOLD');
    assert.ok(Math.abs(strictRes.telemetry.overlapRatio - 3 / 7) < 1e-9);
    assert.equal(strictRes.telemetry.refBoundaryCoverage, 0.75);
    assert.equal(strictRes.telemetry.thresholds.minBoundaryOverlapRatio, 0.5);

    const relaxedRes = rematchRegionRef(leftRef, [mergedCandidate], {
      minBoundaryOverlapRatio: 0.4,
      previousAreaMm2: 1600,
    });
    assert.equal(relaxedRes.status, 'matched');
    assert.equal(relaxedRes.strategy, 'seed-and-overlap');
    assert.equal(relaxedRes.telemetry.areaDeltaRatio, 1);

    // 5b. Ambiguity margin guard prevents arbitrary choice between two close seed-containing candidates.
    const cand1: RegionRematchCandidateInput = {
      id: 'cand_1',
      sourceEntityIds: ['e1', 'e2', 'e3', 'x1'],
      area: 100,
      centroid: [10, 10],
      interiorPoint: [10, 10],
      containsPoint: () => 'in',
    };
    const cand2: RegionRematchCandidateInput = {
      id: 'cand_2',
      sourceEntityIds: ['e1', 'e2', 'e3', 'x2', 'x3'],
      area: 105,
      centroid: [11, 10],
      interiorPoint: [11, 10],
      containsPoint: () => 'in',
    };
    const ambigRef: RegionRef = {
      sketchId: 'sk-ambig',
      seedPoint: [10, 10],
      boundarySignature: ['e1', 'e2', 'e3', 'e4'],
      intent: 'include',
    };
    // cand1 overlap = 3/5 = 0.60, cand2 overlap = 3/6 = 0.50 -> margin = 0.10.
    // With ambiguityMargin = 0.15, MUST degrade to AMBIGUOUS_CANDIDATES!
    const ambigRes = rematchRegionRef(ambigRef, [cand1, cand2], {
      minBoundaryOverlapRatio: 0.45,
      ambiguityMargin: 0.15,
    });
    assert.equal(ambigRes.status, 'needs-reselection');
    assert.equal(ambigRes.diagnostic.code, 'AMBIGUOUS_CANDIDATES');
    assert.ok(Math.abs(ambigRes.telemetry.margin - 0.1) < 1e-9);

    // 5c. Duplicate target collision guard prevents two distinct refs from silently collapsing onto one region.
    const dupSummary = rematchFeatureRegionRefs(
      'extrude-dup',
      [
        { sketchId: 'sk-cal', seedPoint: [15, 20], boundarySignature: ['e1_a', 'e3_a', 'e4', 'e5'], intent: 'include' },
        { sketchId: 'sk-cal', seedPoint: [65, 20], boundarySignature: ['e1_b', 'e2', 'e3_b', 'e5'], intent: 'include' },
      ],
      [mergedCandidate],
      { minBoundaryOverlapRatio: 0.4 },
    );
    assert.equal(dupSummary.status, 'needs-reselection');
    assert.equal(dupSummary.valid, false);
    assert.equal(dupSummary.results[0].diagnostic.code, 'DUPLICATE_REGION_COLLISION');
    assert.equal(dupSummary.results[1].diagnostic.code, 'DUPLICATE_REGION_COLLISION');
    assert.deepEqual(dupSummary.includeRegionIds, []);

    // 5d. Interop with #3556 migrateLegacySketchToGraph -> regionRefFromSketchGraphRegionRef.
    const legacyRect: SketchShape = { kind: 'rectangle', a: [0, 0], b: [50, 30], ids: ['s0', 's1', 's2', 's3'] };
    const migrated = migrateLegacySketchToGraph(legacyRect);
    assert.equal(migrated.ok, true, `migrated.diagnostic=${JSON.stringify(migrated.diagnostic)}`);
    assert.ok(migrated.migrated);
    const convertedRef = regionRefFromSketchGraphRegionRef('sk-migrated', migrated.migrated.regionRefs[0], 'migrated-boss');
    const migRematch = rematchSketchGraphFeatureRefs('extrude-migrated', [convertedRef], migrated.migrated.graph);
    assert.equal(migRematch.summary.valid, true, `migRematch=${JSON.stringify(migRematch.summary.warnings)}`);
    assert.equal(migRematch.summary.results[0].strategy, 'exact-boundary');
  });
});
