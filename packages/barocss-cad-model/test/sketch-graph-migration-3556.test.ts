import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  SKETCH_SCHEMA_VERSION_GRAPH,
  SKETCH_SCHEMA_VERSION_LEGACY,
  applySketchGraphOps,
  detectSketchRegions,
  migrateLegacySketchToGraph,
  openSketchForEditing,
  revertSketchGraphMigration,
  type LegacySketchDocument,
  type SketchShape,
} from '../src/sketch';

describe('Lossless Legacy Loop Sketch -> Sketch Graph Migration (#3556)', () => {
  it('1. Migrates Rectangle with exact analytic area (800 mm²), extrude volume (8000 mm³), and driving dimension constraints', () => {
    const rect: SketchShape = {
      kind: 'rectangle',
      a: [0, 0],
      b: [40, 20],
      ids: ['r_bot', 'r_right', 'r_top', 'r_left'],
    };

    const res = migrateLegacySketchToGraph(rect, { verifyExtrudeDepthMm: 10 });
    assert.equal(res.ok, true, res.diagnostic?.message);
    assert.ok(res.migrated);
    assert.equal(res.migrated.schemaVersion, SKETCH_SCHEMA_VERSION_GRAPH);
    assert.equal(res.report.passed, true);
    assert.equal(res.report.extrudeValid, true);
    assert.equal(res.report.solverConverged, true);
    assert.ok(Math.abs(res.report.beforeAreaMm2 - 800) < 1e-4, `beforeArea=${res.report.beforeAreaMm2}`);
    assert.ok(Math.abs(res.report.afterAreaMm2 - 800) < 1e-4, `afterArea=${res.report.afterAreaMm2}`);
    assert.ok(res.report.areaRelError <= 1e-4, `areaRelError=${res.report.areaRelError}`);
    assert.ok(Math.abs(res.report.beforeVolumeMm3 - 8000) < 1e-2, `beforeVol=${res.report.beforeVolumeMm3}`);
    assert.ok(Math.abs(res.report.afterVolumeMm3 - 8000) < 1e-2, `afterVol=${res.report.afterVolumeMm3}`);
    assert.ok(res.report.volumeRelError <= 1e-4, `volumeRelError=${res.report.volumeRelError}`);

    // Shared welded vertices (4 corners, 4 edges, 1 include region)
    assert.equal(res.migrated.graph.vertices.length, 4);
    assert.equal(res.migrated.graph.edges.length, 4);
    assert.equal(res.migrated.regionRefs.length, 1);
    assert.equal(res.migrated.regionRefs[0].intent, 'include');
    assert.ok(res.migrated.entityIdMap.segments['r_bot']);
    assert.ok(res.migrated.entityIdMap.constraints['0:rect:width']);
    assert.ok(res.migrated.entityIdMap.constraints['0:rect:height']);
  });

  it('2. Migrates Circle analytically (two exact semicircular arcs, zero polyline approximation) with πR² area & πR²H volume', () => {
    const r = 12;
    const expectedArea = Math.PI * r * r;
    const expectedVol = expectedArea * 10;
    const circle: SketchShape = { kind: 'circle', c: [5, -3], r, ids: ['circ_0'] };

    const res = migrateLegacySketchToGraph(circle, { verifyExtrudeDepthMm: 10 });
    assert.equal(res.ok, true, res.diagnostic?.message);
    assert.ok(res.migrated);
    assert.equal(res.migrated.graph.vertices.length, 2);
    assert.equal(res.migrated.graph.edges.length, 2);
    assert.ok(res.migrated.graph.edges.every(e => e.kind === 'arc' && Math.abs((e.bulge ?? 0) - 1) < 1e-6));
    assert.ok(Math.abs(res.report.afterAreaMm2 - expectedArea) < 1e-3, `area=${res.report.afterAreaMm2} vs ${expectedArea}`);
    assert.ok(Math.abs(res.report.afterVolumeMm3 - expectedVol) < 1e-1, `vol=${res.report.afterVolumeMm3} vs ${expectedVol}`);
    assert.ok(res.report.areaRelError <= 1e-4);
    assert.ok(res.report.volumeRelError <= 1e-4);
  });

  it('3. Migrates Slot analytically (2 exact lines + 2 exact semicircular arcs) with exact stadium area & volume', () => {
    const slot: SketchShape = { kind: 'slot', a: [0, 0], b: [20, 0], r: 5 };
    const expectedArea = 20 * 10 + Math.PI * 25;
    const expectedVol = expectedArea * 10;

    const res = migrateLegacySketchToGraph(slot, { verifyExtrudeDepthMm: 10 });
    assert.equal(res.ok, true, res.diagnostic?.message);
    assert.ok(res.migrated);
    assert.equal(res.migrated.graph.vertices.length, 4);
    assert.equal(res.migrated.graph.edges.length, 4);
    assert.equal(res.migrated.graph.edges.filter(e => e.kind === 'line').length, 2);
    assert.equal(res.migrated.graph.edges.filter(e => e.kind === 'arc').length, 2);
    assert.ok(Math.abs(res.report.afterAreaMm2 - expectedArea) < 1e-3);
    assert.ok(Math.abs(res.report.afterVolumeMm3 - expectedVol) < 1e-1);
    assert.ok(res.report.areaRelError <= 1e-4);
    assert.ok(res.report.volumeRelError <= 1e-4);
  });

  it('4. Migrates 2-Vertex Curved Loop (half-moon / lens with bulge) without dropping 2-vertex closed polygons', () => {
    const r = 10;
    const halfMoon: SketchShape = {
      kind: 'polygon',
      closed: true,
      points: [[-r, 0], [r, 0]],
      bulges: [1, 0],
      ids: ['hm_arc', 'hm_chord'],
    };
    const expectedArea = 0.5 * Math.PI * r * r;
    const expectedVol = expectedArea * 10;

    const res = migrateLegacySketchToGraph(halfMoon, { verifyExtrudeDepthMm: 10 });
    assert.equal(res.ok, true, res.diagnostic?.message);
    assert.ok(res.migrated);
    assert.equal(res.migrated.graph.vertices.length, 2);
    assert.equal(res.migrated.graph.edges.length, 2);
    assert.equal(res.migrated.graph.edges[0].kind, 'arc');
    assert.equal(res.migrated.graph.edges[0].bulge, 1);
    assert.equal(res.migrated.graph.edges[1].kind, 'line');
    assert.equal(res.migrated.regionRefs.length, 1);
    assert.ok(Math.abs(res.report.afterAreaMm2 - expectedArea) < 1e-3, `area=${res.report.afterAreaMm2}`);
    assert.ok(Math.abs(res.report.afterVolumeMm3 - expectedVol) < 1e-1, `vol=${res.report.afterVolumeMm3}`);
  });

  it('5. Migrates Holed Multi-Loop Plate (outer rectangle + inner hole circle) with include/exclude intent & exact net volume', () => {
    const rHole = 6;
    const expectedNetArea = 50 * 30 - Math.PI * rHole * rHole;
    const expectedNetVol = expectedNetArea * 10;

    const shapes: SketchShape[] = [
      { kind: 'rectangle', a: [0, 0], b: [50, 30] },
      { kind: 'circle', c: [25, 15], r: rHole },
    ];

    const res = migrateLegacySketchToGraph(shapes, { verifyExtrudeDepthMm: 10 });
    assert.equal(res.ok, true, res.diagnostic?.message);
    assert.ok(res.migrated);
    assert.equal(res.migrated.regionRefs.length, 2);
    const includes = res.migrated.regionRefs.filter(r => r.intent === 'include');
    const excludes = res.migrated.regionRefs.filter(r => r.intent === 'exclude');
    assert.equal(includes.length, 1);
    assert.equal(excludes.length, 1);
    assert.ok(Math.abs(res.report.beforeAreaMm2 - expectedNetArea) < 1e-2, `before=${res.report.beforeAreaMm2}`);
    assert.ok(Math.abs(res.report.afterAreaMm2 - expectedNetArea) < 1e-2, `after=${res.report.afterAreaMm2}`);
    assert.ok(Math.abs(res.report.afterVolumeMm3 - expectedNetVol) < 1e-1, `vol=${res.report.afterVolumeMm3}`);
    assert.ok(res.report.areaRelError <= 1e-4);
    assert.ok(res.report.volumeRelError <= 1e-4);

    // Also verify legacy polygon with attached `circles` produces identical net plate area & volume
    const polyWithBore: SketchShape = {
      kind: 'polygon',
      closed: true,
      points: [[0, 0], [50, 0], [50, 30], [0, 30]],
      circles: [{ c: [25, 15], r: rHole }],
      circleIds: ['bore_1'],
    };
    const resPoly = migrateLegacySketchToGraph(polyWithBore, { verifyExtrudeDepthMm: 10 });
    assert.equal(resPoly.ok, true, resPoly.diagnostic?.message);
    assert.ok(Math.abs(resPoly.report.afterAreaMm2 - expectedNetArea) < 1e-2);
    assert.ok(Math.abs(resPoly.report.afterVolumeMm3 - expectedNetVol) < 1e-1);
    assert.ok(resPoly.migrated?.entityIdMap.segments['bore_1']);
  });

  it('6. Migrates Arc-Bulge + Cubic Bézier closed polygon preserving exact analytic arc bulge & Bézier handles', () => {
    const curvedPoly: SketchShape = {
      kind: 'polygon',
      closed: true,
      points: [[0, 0], [30, 0], [30, 20], [0, 20]],
      bulges: [0, 0.35, 0, 0],
      beziers: [null, null, { cp1: [20, 28], cp2: [10, 28] }, null],
      ids: ['bot', 'right_arc', 'top_bez', 'left'],
    };

    const res = migrateLegacySketchToGraph(curvedPoly, { verifyExtrudeDepthMm: 10 });
    assert.equal(res.ok, true, res.diagnostic?.message);
    assert.ok(res.migrated);
    const rightArc = res.migrated.graph.edges.find(e => e.id === res.migrated!.entityIdMap.segments['right_arc']);
    const topBez = res.migrated.graph.edges.find(e => e.id === res.migrated!.entityIdMap.segments['top_bez']);
    assert.ok(rightArc && rightArc.kind === 'arc' && Math.abs((rightArc.bulge ?? 0) - 0.35) < 1e-9);
    assert.ok(topBez && topBez.kind === 'bezier' && topBez.cp1 && topBez.cp2);
    assert.deepEqual(topBez.cp1, [20, 28]);
    assert.deepEqual(topBez.cp2, [10, 28]);
    assert.ok(res.report.areaRelError <= 1e-4, `areaRelError=${res.report.areaRelError}`);
    assert.ok(res.report.volumeRelError <= 1e-4, `volumeRelError=${res.report.volumeRelError}`);
  });

  it('7. Migrates Construction geometry alongside solid loops without corrupting region detection or area', () => {
    const shapes: SketchShape[] = [
      { kind: 'rectangle', a: [0, 0], b: [30, 20] },
      { kind: 'polygon', closed: false, points: [[-10, 10], [40, 10]], construction: true },
    ];

    const res = migrateLegacySketchToGraph(shapes, { verifyExtrudeDepthMm: 10 });
    assert.equal(res.ok, true, res.diagnostic?.message);
    assert.ok(res.migrated);
    assert.equal(res.migrated.graph.edges.filter(e => e.construction).length, 1);
    assert.equal(res.migrated.regionRefs.length, 1);
    assert.ok(Math.abs(res.report.afterAreaMm2 - 600) < 1e-4);
    assert.ok(Math.abs(res.report.afterVolumeMm3 - 6000) < 1e-2);
  });

  it('8. Preserves Paint Bucket selectedRegionIds via ID + centroid/area fallback on multi-cell sketches', () => {
    const shapes: SketchShape[] = [
      { kind: 'rectangle', a: [0, 0], b: [40, 20] },
      { kind: 'polygon', closed: false, points: [[20, 0], [20, 20]] },
    ];
    const legacyRegions = detectSketchRegions(shapes);
    assert.equal(legacyRegions.length, 2);
    // Select only the left half cell (20x20 = 400 mm²)
    const leftCell = legacyRegions.find(r => r.centroid[0] < 20)!;
    assert.ok(leftCell);

    const doc: LegacySketchDocument = {
      schemaVersion: SKETCH_SCHEMA_VERSION_LEGACY,
      shapes,
      selectedRegionIds: [leftCell.id],
    };
    const res = migrateLegacySketchToGraph(doc, { verifyExtrudeDepthMm: 10 });
    assert.equal(res.ok, true, res.diagnostic?.message);
    assert.ok(res.migrated);
    assert.equal(res.migrated.regionRefs.filter(r => r.intent === 'include').length, 1);
    assert.equal(res.migrated.regionRefs.filter(r => r.intent === 'exclude').length, 1);
    assert.ok(Math.abs(res.report.beforeAreaMm2 - 400) < 1e-3);
    assert.ok(Math.abs(res.report.afterAreaMm2 - 400) < 1e-3);
    assert.ok(Math.abs(res.report.afterVolumeMm3 - 4000) < 1e-1);
  });

  it('9. Dimension-edit rebuild equivalence: editing migrated driving dimension matches editing legacy loop directly', () => {
    // (a) Rectangle 40x20 -> edit width to 60 => 60x20x10 = 12,000 mm³
    const rectLegacy: SketchShape = { kind: 'rectangle', a: [0, 0], b: [40, 20] };
    const rectMig = migrateLegacySketchToGraph(rectLegacy, { verifyExtrudeDepthMm: 10 });
    assert.equal(rectMig.ok, true, rectMig.diagnostic?.message);
    const widthCid = rectMig.migrated!.entityIdMap.constraints['0:rect:width'];
    assert.ok(widthCid);

    const editedRect = applySketchGraphOps(
      rectMig.migrated!.graph,
      [{ type: 'set_dimension', constraintId: widthCid, value: 60 }],
      { validateExtrude: { depthMm: 10 } },
    );
    assert.equal(editedRect.solved, true);
    assert.equal(editedRect.extrudeValidation?.valid, true);
    assert.ok(Math.abs((editedRect.extrudeValidation?.totalVolumeMm3 ?? 0) - 12000) < 1e-1);

    // (b) Constrained legacy Polygon (40x20 with hv + lengths) -> edit width length to 55 => 55x20x10 = 11,000 mm³
    const polyLegacy: SketchShape = {
      kind: 'polygon',
      closed: true,
      points: [[0, 0], [40, 0], [40, 20], [0, 20]],
      hv: { h: [0, 2], v: [1, 3] },
      lengths: { 0: 40, 1: 20 },
    };
    const polyMig = migrateLegacySketchToGraph(polyLegacy, { verifyExtrudeDepthMm: 10 });
    assert.equal(polyMig.ok, true, polyMig.diagnostic?.message);
    const polyWidthCid = polyMig.migrated!.entityIdMap.constraints['0:len:0'];
    assert.ok(polyWidthCid);

    const editedPoly = applySketchGraphOps(
      polyMig.migrated!.graph,
      [{ type: 'set_dimension', constraintId: polyWidthCid, value: 55 }],
      { validateExtrude: { depthMm: 10 } },
    );
    assert.equal(editedPoly.solved, true);
    assert.equal(editedPoly.extrudeValidation?.valid, true);
    assert.ok(Math.abs((editedPoly.extrudeValidation?.totalVolumeMm3 ?? 0) - 11000) < 1e-1);

    // (c) Circle R=12 -> edit driving radius to R=15 => π * 15² * 10 mm³
    const circLegacy: SketchShape = { kind: 'circle', c: [0, 0], r: 12 };
    const circMig = migrateLegacySketchToGraph(circLegacy, { verifyExtrudeDepthMm: 10 });
    assert.equal(circMig.ok, true, circMig.diagnostic?.message);
    const radCid = circMig.migrated!.entityIdMap.constraints['0:circle:radius'];
    assert.ok(radCid);

    const editedCirc = applySketchGraphOps(
      circMig.migrated!.graph,
      [{ type: 'set_dimension', constraintId: radCid, value: 15 }],
      { validateExtrude: { depthMm: 10 } },
    );
    assert.equal(editedCirc.solved, true);
    assert.equal(editedCirc.extrudeValidation?.valid, true);
    const expectedCircVol = Math.PI * 15 * 15 * 10;
    assert.ok(
      Math.abs((editedCirc.extrudeValidation?.totalVolumeMm3 ?? 0) - expectedCircVol) < 1e-1,
      `vol=${editedCirc.extrudeValidation?.totalVolumeMm3} vs ${expectedCircVol}`,
    );
  });

  it('10. Aborts cleanly with structured MIGRATION_AREA_MISMATCH diagnostic when post-migration geometry diverges', () => {
    const rect: SketchShape = { kind: 'rectangle', a: [0, 0], b: [40, 20] };
    const res = migrateLegacySketchToGraph(rect, {
      verifyExtrudeDepthMm: 10,
      maxRelError: 1e-4,
      beforeVerifyHook: graph => ({
        ...graph,
        // Drop constraints and perturb X scale by +25% so area becomes 1000 mm² vs 800 mm²
        constraints: [],
        vertices: graph.vertices.map(v => ({ ...v, x: v.x * 1.25 })),
      }),
    });

    assert.equal(res.ok, false);
    assert.equal(res.migrated, null);
    assert.equal(res.report.passed, false);
    assert.ok(res.diagnostic);
    assert.equal(res.diagnostic.code, 'MIGRATION_AREA_MISMATCH');
    assert.ok(res.diagnostic.areaRelError > 0.2, `areaRelError=${res.diagnostic.areaRelError}`);
    assert.ok(Math.abs(res.diagnostic.beforeAreaMm2 - 800) < 1e-3);
    assert.ok(Math.abs(res.diagnostic.afterAreaMm2 - 1000) < 1e-3);
  });

  it('11. Coexistence reader (`openSketchForEditing`) + bit-exact `revertSketchGraphMigration` snapshot restoration', () => {
    const legacyDoc: LegacySketchDocument = {
      schemaVersion: SKETCH_SCHEMA_VERSION_LEGACY,
      shapes: [
        {
          kind: 'polygon',
          closed: true,
          points: [[0, 0], [35, 0], [35, 25], [0, 25]],
          bulges: [0, 0.2, 0, 0],
          hv: { h: [0, 2], v: [3] },
          lengths: { 0: 35 },
          ids: ['s0', 's1', 's2', 's3'],
        },
      ],
      metadata: { author: 'qa', partName: 'plate_v1' },
    };

    // (a) Default auto-migrate v1 -> opens in v2 graph mode with revert available
    const openedGraph = openSketchForEditing(legacyDoc, { autoMigrateLegacy: true });
    assert.equal(openedGraph.mode, 'graph');
    assert.equal(openedGraph.schemaVersion, SKETCH_SCHEMA_VERSION_GRAPH);
    assert.equal(openedGraph.autoMigrated, true);
    assert.equal(openedGraph.canRevertToLegacy, true);

    // Re-opening an already migrated v2 document opens directly without re-migrating
    const reopened = openSketchForEditing(openedGraph.document);
    assert.equal(reopened.mode, 'graph');
    assert.equal(reopened.autoMigrated, false);
    assert.equal(reopened.canRevertToLegacy, true);

    // (b) Revert restores bit-exact original legacy document & metadata
    const reverted = revertSketchGraphMigration(openedGraph.document);
    assert.equal(reverted.schemaVersion, SKETCH_SCHEMA_VERSION_LEGACY);
    assert.deepEqual(reverted.shapes, legacyDoc.shapes);
    assert.deepEqual(reverted.metadata, legacyDoc.metadata);

    // (c) Staged rollout flag `autoMigrateLegacy: false` keeps legacy v1 untouched
    const openedLegacy = openSketchForEditing(legacyDoc, { autoMigrateLegacy: false });
    assert.equal(openedLegacy.mode, 'legacy');
    assert.equal(openedLegacy.schemaVersion, SKETCH_SCHEMA_VERSION_LEGACY);
    assert.deepEqual(openedLegacy.document.shapes, legacyDoc.shapes);

    // (d) Failed auto-migration falls back safely to legacy mode with diagnostic & zero data loss
    const fallback = openSketchForEditing(legacyDoc, {
      autoMigrateLegacy: true,
      migrationOptions: {
        beforeVerifyHook: g => ({
          ...g,
          constraints: [],
          vertices: g.vertices.map(v => ({ ...v, x: v.x * 1.5 })),
        }),
      },
    });
    assert.equal(fallback.mode, 'legacy');
    assert.equal(fallback.schemaVersion, SKETCH_SCHEMA_VERSION_LEGACY);
    assert.equal(fallback.migrationDiagnostic?.code, 'MIGRATION_AREA_MISMATCH');
    assert.deepEqual(fallback.document.shapes, legacyDoc.shapes);

    // (e) New sketch (`null`) starts directly in v2 graph mode by default
    const freshGraph = openSketchForEditing(null);
    assert.equal(freshGraph.mode, 'graph');
    assert.equal(freshGraph.schemaVersion, SKETCH_SCHEMA_VERSION_GRAPH);
    assert.equal(freshGraph.autoMigrated, false);
  });

  it('12. (#3657) Migrates 4-level concentric profile (outer -> recess -> inner boss -> center bore) without double-subtracting bore area', () => {
    const shapes: SketchShape[] = [
      { kind: 'rectangle', a: [0, 0], b: [100, 100] }, // depth 0 (include): 10,000 mm^2
      { kind: 'circle', c: [50, 50], r: 40 },          // depth 1 (exclude): -1600*pi
      { kind: 'circle', c: [50, 50], r: 20 },          // depth 2 (include): +400*pi
      { kind: 'circle', c: [50, 50], r: 5 },           // depth 3 (exclude): -25*pi
    ];
    const expectedNetArea = 10000 - Math.PI * (40 * 40 - 20 * 20 + 5 * 5); // 10000 - 1225*pi ≈ 6151.55 mm^2
    const expectedNetVol = expectedNetArea * 10;

    const res = migrateLegacySketchToGraph(shapes, { verifyExtrudeDepthMm: 10 });
    assert.equal(res.ok, true, `4-level concentric migration failed: ${JSON.stringify(res.diagnostic)} report=${JSON.stringify(res.report)}`);
    assert.ok(res.migrated);
    assert.equal(res.report.passed, true);
    assert.equal(res.report.extrudeValid, true);
    assert.equal(res.migrated.regionRefs.length, 4);
    assert.equal(res.migrated.regionRefs.filter(r => r.intent === 'include').length, 2);
    assert.equal(res.migrated.regionRefs.filter(r => r.intent === 'exclude').length, 2);
    assert.ok(
      Math.abs(res.report.beforeAreaMm2 - expectedNetArea) < 1e-1,
      `beforeArea=${res.report.beforeAreaMm2} expected=${expectedNetArea}`,
    );
    assert.ok(
      Math.abs(res.report.afterAreaMm2 - expectedNetArea) < 1e-1,
      `afterArea=${res.report.afterAreaMm2} expected=${expectedNetArea} (must not double-subtract inner bore)`,
    );
    assert.ok(res.report.areaRelError <= 1e-4, `areaRelError=${res.report.areaRelError}`);
    assert.ok(
      Math.abs(res.report.afterVolumeMm3 - expectedNetVol) < 1.0,
      `afterVol=${res.report.afterVolumeMm3} expected=${expectedNetVol}`,
    );
    assert.ok(res.report.volumeRelError <= 1e-4, `volumeRelError=${res.report.volumeRelError}`);
  });

  it('13. (#3657) Anchors migrated circles by center so editing circle:radius preserves center (cx, cy) without eccentric drift', () => {
    const shapes: SketchShape[] = [
      { kind: 'rectangle', a: [0, 0], b: [50, 30] },
      { kind: 'circle', c: [25, 15], r: 6 },
    ];
    const res = migrateLegacySketchToGraph(shapes, { verifyExtrudeDepthMm: 10 });
    assert.equal(res.ok, true, res.diagnostic?.message);
    assert.ok(res.migrated);

    const radConstraintId = res.migrated.entityIdMap.constraints['1:circle:radius'];
    const v0Id = res.migrated.entityIdMap.vertices['1:0'];
    const v1Id = res.migrated.entityIdMap.vertices['1:1'];
    assert.ok(radConstraintId && v0Id && v1Id);

    const edited = applySketchGraphOps(res.migrated.graph, [
      { type: 'set_dimension', constraintId: radConstraintId, value: 10 },
    ]);
    assert.equal(edited.opResults[0]?.ok, true, `set_dimension op failed: ${JSON.stringify(edited.opResults)} conflicts=${JSON.stringify(edited.conflicts)}`);
    assert.equal(edited.solved, true, `edit failed: ${JSON.stringify(edited.conflicts)}`);

    const v0 = edited.sketch.vertices.find(v => v.id === v0Id);
    const v1 = edited.sketch.vertices.find(v => v.id === v1Id);
    assert.ok(v0 && v1);
    const cx = 0.5 * (v0.x + v1.x);
    const cy = 0.5 * (v0.y + v1.y);
    const rSolved = 0.5 * Math.hypot(v0.x - v1.x, v0.y - v1.y);
    assert.ok(Math.abs(cx - 25) < 1e-4, `expected circle center X=25 invariant, got ${cx}`);
    assert.ok(Math.abs(cy - 15) < 1e-4, `expected circle center Y=15 invariant, got ${cy}`);
    assert.ok(Math.abs(rSolved - 10) < 1e-4, `expected circle radius 10, got ${rSolved}`);
  });

  it('14. (#3657) Migrates polygon equal rule between two arc segments to equal_radius constraint', () => {
    const polyWithEqualArcs: SketchShape = {
      kind: 'polygon',
      closed: true,
      points: [[0, 0], [30, 0], [30, 20], [0, 20]],
      bulges: [0, 0.35, 0, 0.35],
      rules: [{ kind: 'equal', a: 1, b: 3 }],
      ids: ['bot', 'right_arc', 'top', 'left_arc'],
    };

    const res = migrateLegacySketchToGraph(polyWithEqualArcs, { verifyExtrudeDepthMm: 10 });
    assert.equal(res.ok, true, res.diagnostic?.message);
    assert.ok(res.migrated);
    assert.equal(
      res.report.skippedConstraintKeys.some(k => k.includes(':equal')),
      false,
      `arc equal rule must migrate rather than be skipped: ${JSON.stringify(res.report.skippedConstraintKeys)}`,
    );
    const migratedCid = res.migrated.entityIdMap.constraints['0:rule:0'];
    assert.ok(migratedCid, 'expected migrated constraint id for 0:rule:0');
    const c = res.migrated.graph.constraints.find(item => item.id === migratedCid);
    assert.ok(c && c.kind === 'equal_radius', `expected equal_radius constraint, got ${JSON.stringify(c)}`);
    assert.equal(c.segmentAId, res.migrated.entityIdMap.segments['right_arc']);
    assert.equal(c.segmentBId, res.migrated.entityIdMap.segments['left_arc']);
  });

  it('15. (#5381) Migrates Polygon.equalRadii and Polygon.concentric to graph constraints and records invalid pairs in skippedConstraintKeys', () => {
    // (a) Valid equalRadii + concentric on an annular sector (arcs 0 and 2 share center (0, 0), radii 10 & 20)
    const concentricSector: SketchShape = {
      kind: 'polygon',
      closed: true,
      points: [
        [10, 0],
        [0, 10],
        [0, 20],
        [20, 0],
      ],
      bulges: [Math.tan(Math.PI / 8), 0, -Math.tan(Math.PI / 8), 0],
      concentric: [[0, 2]],
      ids: ['inner_arc', 'top_rad', 'outer_arc', 'bot_rad'],
    };
    const resConc = migrateLegacySketchToGraph(concentricSector, { verifyExtrudeDepthMm: 10 });
    assert.equal(resConc.ok, true, resConc.diagnostic?.message);
    assert.ok(resConc.migrated);
    const concCid = resConc.migrated.entityIdMap.constraints['0:conc:0'];
    assert.ok(concCid, 'expected migrated constraint id for 0:conc:0');
    const concConstraint = resConc.migrated.graph.constraints.find(c => c.id === concCid);
    assert.ok(concConstraint && concConstraint.kind === 'concentric');
    assert.equal(concConstraint.segmentAId, resConc.migrated.entityIdMap.segments['inner_arc']);
    assert.equal(concConstraint.segmentBId, resConc.migrated.entityIdMap.segments['outer_arc']);

    // (b) Valid equalRadii on two equal-radius arcs + invalid out-of-bounds/non-arc concentric entry
    const equalArcPoly: SketchShape = {
      kind: 'polygon',
      closed: true,
      points: [[0, 0], [30, 0], [30, 20], [0, 20]],
      bulges: [0, 0.35, 0, 0.35],
      equalRadii: [[1, 3]],
      concentric: [[0, 2]], // indices 0 and 2 are straight lines, NOT arcs -> must be recorded in skippedConstraintKeys
      ids: ['bot', 'right_arc', 'top', 'left_arc'],
    };
    const resEq = migrateLegacySketchToGraph(equalArcPoly, { verifyExtrudeDepthMm: 10 });
    assert.equal(resEq.ok, true, resEq.diagnostic?.message);
    assert.ok(resEq.migrated);
    assert.ok(
      resEq.migrated.graph.constraints.some(c => c.kind === 'equal_radius'),
      'expected equalRadii to migrate to equal_radius constraint',
    );
    assert.ok(
      resEq.report.skippedConstraintKeys.includes('0:conc:0:concentric'),
      `expected invalid concentric pair to be recorded in skippedConstraintKeys, got ${JSON.stringify(resEq.report.skippedConstraintKeys)}`,
    );
    assert.ok(resEq.report.warnings.length > 0, 'expected warning when a legacy constraint is skipped');
    assert.ok(resEq.report.remappedConstraintCount >= 1);
  });
});
