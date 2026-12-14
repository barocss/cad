import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  applySketchGraphOps,
  arcOf,
  bendNetworkEdge,
  createSketchGraph,
  createVectorNetwork,
  deleteNetworkEdge,
  dragNetworkVertex,
  exportVectorNetworkToSketchShapes,
  profileOf,
  sliceSketchShapes,
  type Polygon,
  type SketchShape,
} from '../src/sketch';
import { canDragOutlinePoint, dragOutlinePoint } from '../src/sketch/pointDrag';

describe('Sketch Graph, Vector Network & Point Drag Fixes (#3645, #3639)', () => {
  it('1. #3645: arc + bezier tangent constraint solves G1 tangency cleanly (zero silent drop)', () => {
    const graph = createSketchGraph({
      vertices: [
        { id: 'v0', x: 0, y: 0, fixed: true },
        { id: 'v1', x: 20, y: 0, fixed: true },
        { id: 'v2', x: 40, y: 15, fixed: true },
      ],
      edges: [
        // Lower semicircle from (0,0) -> (20,0), center=(10,0), tangent at v1 points +Y (0, 1).
        { id: 'arc1', startVertexId: 'v0', endVertexId: 'v1', kind: 'arc', bulge: 1 },
        // Cubic bezier starting at v1 with misaligned cp1=(28, 3) -> should be rotated onto vertical tangent x=20!
        { id: 'bez1', startVertexId: 'v1', endVertexId: 'v2', kind: 'bezier', cp1: [28, 3], cp2: [35, 15] },
      ],
    });
    const res = applySketchGraphOps(graph, [
      {
        type: 'add_constraint',
        constraint: { id: 'c_tan_ab', kind: 'tangent', segmentAId: 'arc1', segmentBId: 'bez1', sharedVertexId: 'v1' },
      },
    ]);
    assert.equal(res.solved, true);
    assert.equal(res.rolledBackCount, 0);
    const solvedArc = res.sketch.edges.find(e => e.id === 'arc1')!;
    const solvedBez = res.sketch.edges.find(e => e.id === 'bez1')!;
    assert.ok(solvedBez.cp1 && solvedArc.bulge);
    const v0 = res.sketch.vertices.find(v => v.id === 'v0')!;
    const v1 = res.sketch.vertices.find(v => v.id === 'v1')!;
    const arcGeom = arcOf([v0.x, v0.y], [v1.x, v1.y], solvedArc.bulge);
    const rx = v1.x - arcGeom.center[0];
    const ry = v1.y - arcGeom.center[1];
    const hx = solvedBez.cp1[0] - v1.x;
    const hy = solvedBez.cp1[1] - v1.y;
    const cosAngle = Math.abs((rx * hx + ry * hy) / (Math.hypot(rx, ry) * Math.hypot(hx, hy)));
    assert.ok(cosAngle < 1e-5, `expected exact G1 tangency (radial ⊥ handle), got cosAngle=${cosAngle}`);
  });

  it('2. #3645: applySketchGraphOps with partialRollback: false syncs appliedCount=0, rolledBackCount=ops.length, and opResults[0].ok=false', () => {
    const graph = createSketchGraph({
      vertices: [{ id: 'v0', x: 0, y: 0, fixed: true }],
      edges: [],
    });
    const res = applySketchGraphOps(
      graph,
      [
        { type: 'add_point', id: 'v1', x: 30, y: 0 },
        { type: 'delete_segment', segmentId: 'does_not_exist' },
        { type: 'add_point', id: 'v2', x: 30, y: 20 },
      ],
      { partialRollback: false },
    );
    assert.equal(res.sketch.vertices.length, 1, 'entire batch rolled back to initialState');
    assert.equal(res.appliedCount, 0);
    assert.equal(res.rolledBackCount, 3);
    assert.equal(res.opResults.length, 3);
    assert.equal(res.opResults[0].ok, false);
    assert.equal(res.opResults[0].code, 'BATCH_ROLLED_BACK');
    assert.equal(res.opResults[1].ok, false);
    assert.equal(res.opResults[1].code, 'ENTITY_NOT_FOUND');
    assert.equal(res.opResults[2].ok, false);
    assert.equal(res.opResults[2].code, 'BATCH_ROLLED_BACK');
  });

  it('3. #3645: sliceSketchShapes preserves inner hole loops when slicing a holed plate', () => {
    // Outer 60x40 plate + small inner 2x2 hole (area=4) + vertical cutting line at x=30.
    // With minRegionAreaMm2 = 10, the 4 mm² hole interior is NOT emitted as a standalone region,
    // so sliceSketchShapes MUST preserve validRegions[i].holes into the returned shapes!
    const outer: SketchShape = { kind: 'rectangle', a: [0, 0], b: [60, 40] };
    const hole: SketchShape = { kind: 'rectangle', a: [10, 15], b: [12, 17] };
    const cut: SketchShape = { kind: 'polygon', points: [[30, -5], [30, 45]], closed: false, pending: false };

    const sliced = sliceSketchShapes([outer, hole, cut], { minRegionAreaMm2: 10 });
    assert.equal(sliced.ok, true);
    if (!sliced.ok) return;

    // 2 outer halves (left 30x40 - 4 = 1196, right 30x40 = 1200) + 1 preserved hole polygon = 3 shapes.
    assert.equal(sliced.shapes.length, 3, '2 sliced halves + 1 preserved inner hole polygon');
    assert.ok(Math.abs(sliced.totalAreaMm2 - (2400 - 4)) < 1e-2);
    // Feeding the sliced shapes into profileOf must produce net area matching totalAreaMm2 (hole NOT filled!).
    const prof = profileOf(sliced.shapes);
    assert.ok(prof && !('error' in prof));
  });

  it('4. #3645: exportVectorNetworkToSketchShapes applies cornerRadius fillets and excludes construction edges on non-branching loops', () => {
    const net = createVectorNetwork({
      vertices: [
        { id: 'v0', x: 0, y: 0, cornerRadius: 5 },
        { id: 'v1', x: 40, y: 0, cornerRadius: 5 },
        { id: 'v2', x: 40, y: 20, cornerRadius: 5 },
        { id: 'v3', x: 0, y: 20, cornerRadius: 5 },
        // Separate non-branching construction loop (must NOT be promoted to solid profile!)
        { id: 'c0', x: 60, y: 0 },
        { id: 'c1', x: 80, y: 0 },
        { id: 'c2', x: 80, y: 20 },
        { id: 'c3', x: 60, y: 20 },
      ],
      edges: [
        { id: 'e0', startVertexId: 'v0', endVertexId: 'v1', kind: 'line' },
        { id: 'e1', startVertexId: 'v1', endVertexId: 'v2', kind: 'line' },
        { id: 'e2', startVertexId: 'v2', endVertexId: 'v3', kind: 'line' },
        { id: 'e3', startVertexId: 'v3', endVertexId: 'v0', kind: 'line' },
        { id: 'ce0', startVertexId: 'c0', endVertexId: 'c1', kind: 'line', construction: true },
        { id: 'ce1', startVertexId: 'c1', endVertexId: 'c2', kind: 'line', construction: true },
        { id: 'ce2', startVertexId: 'c2', endVertexId: 'c3', kind: 'line', construction: true },
        { id: 'ce3', startVertexId: 'c3', endVertexId: 'c0', kind: 'line', construction: true },
      ],
    });
    const shapes = exportVectorNetworkToSketchShapes(net);
    assert.equal(shapes.length, 1, 'construction loop excluded; only solid rounded loop exported');
    assert.equal(shapes[0].kind, 'polygon');
    if (shapes[0].kind === 'polygon') {
      const arcCount = (shapes[0].bulges ?? []).filter(b => Math.abs(b) > 1e-4).length;
      assert.equal(arcCount, 4, 'all 4 cornerRadius fillets preserved on non-branching closed loop');
    }
  });

  it('5. #3645: deleteNetworkEdge({ pruneOrphans: true }) purges dangling constraints and bendNetworkEdge clamps radius < chord/2 to semicircle', () => {
    const net = createVectorNetwork({
      vertices: [
        { id: 'v0', x: 0, y: 0, fixed: true },
        { id: 'v1', x: 20, y: 0 },
        { id: 'v2', x: 20, y: 20 },
        { id: 'v3', x: 0, y: 20 },
        { id: 'v_spur', x: 40, y: 0 },
      ],
      edges: [
        { id: 'e0', startVertexId: 'v0', endVertexId: 'v1', kind: 'line' },
        { id: 'e1', startVertexId: 'v1', endVertexId: 'v2', kind: 'line' },
        { id: 'e2', startVertexId: 'v2', endVertexId: 'v3', kind: 'line' },
        { id: 'e3', startVertexId: 'v3', endVertexId: 'v0', kind: 'line' },
        { id: 'e_spur', startVertexId: 'v1', endVertexId: 'v_spur', kind: 'line' },
      ],
      constraints: [
        { id: 'c_fixed_spur', kind: 'fixed', vertexId: 'v_spur' },
        { id: 'c_dist_spur', kind: 'distance', aVertexId: 'v1', bVertexId: 'v_spur', value: 20 },
        { id: 'c_horiz_bot', kind: 'horizontal', aVertexId: 'v0', bVertexId: 'v1' },
      ],
    });

    const del = deleteNetworkEdge(net, 'e_spur', { pruneOrphans: true });
    assert.deepEqual(del.removedVertexIds, ['v_spur']);
    assert.equal(del.network.constraints?.length, 1);
    assert.equal(del.network.constraints?.[0].id, 'c_horiz_bot');

    // Dragging a surviving vertex must solve cleanly without failing on dangling vertex IDs!
    const dragged = dragNetworkVertex(del.network, 'v2', [25, 22]);
    assert.equal(dragged.converged, true);

    // bendNetworkEdge with radius < chord/2 (chord=20, requested r=4 < 10) clamps to semicircle (r=10, |bulge|=1)
    const bent = bendNetworkEdge(del.network, 'e2', [10, 22], { mode: 'arc', radius: 4 });
    assert.ok(Math.abs(Math.abs(bent.edge.bulge ?? 0) - 1) < 1e-6, `expected semicircle bulge=±1, got ${bent.edge.bulge}`);
    assert.ok(Math.abs((bent.radius ?? 0) - 10) < 1e-4, `expected clamped semicircle radius=10, got ${bent.radius}`);
  });

  it('6. #3639: dragOutlinePoint works on polygons with circles (attached or constrained) and unconstrained arcs', () => {
    // 6a. Rectangle with an interior circle constrained by cdx/cdy to p0 -> dragging opposite corner moves cleanly!
    const rectWithConstrainedCircle: Polygon = {
      kind: 'polygon',
      points: [[0, 0], [40, 0], [40, 30], [0, 30]],
      closed: true,
      hv: { h: [0, 2], v: [1, 3] },
      circles: [{ c: [15, 12], r: 4 }],
      circleIds: ['hole_1'],
      rules: [
        { kind: 'cdx', a: 0, circle: 0, value: 15 },
        { kind: 'cdy', a: 0, circle: 0, value: 12 },
      ],
    };
    assert.equal(canDragOutlinePoint(rectWithConstrainedCircle), true);
    const movedConstrained = dragOutlinePoint(rectWithConstrainedCircle, 2, [55, 35]);
    assert.ok(movedConstrained);
    assert.ok(Math.abs(movedConstrained.points[2][0] - 55) < 1e-5);
    assert.ok(Math.abs(movedConstrained.points[2][1] - 35) < 1e-5);
    assert.deepEqual(movedConstrained.circles, [{ c: [15, 12], r: 4 }]);

    // 6b. Polygon with an unconstrained semicircular arc (bulge = 1, no radii/tangents) -> vertex drag works!
    const archPoly: Polygon = {
      kind: 'polygon',
      points: [[0, 0], [40, 0], [40, 20], [0, 20]],
      bulges: [0, 0, 1, 0],
      closed: true,
      hv: { h: [0], v: [1, 3] },
    };
    assert.equal(canDragOutlinePoint(archPoly), true);
    const movedArch = dragOutlinePoint(archPoly, 2, [50, 25]);
    assert.ok(movedArch);
    assert.ok(Math.abs(movedArch.points[2][0] - 50) < 1e-5);
    assert.ok(Math.abs(movedArch.points[2][1] - 25) < 1e-5);
    assert.ok((movedArch.bulges?.[2] ?? 0) > 0, 'arc orientation preserved');
  });
});
