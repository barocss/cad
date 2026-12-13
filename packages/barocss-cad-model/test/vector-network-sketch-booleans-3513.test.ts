import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addNetworkEdge,
  addNetworkVertex,
  bendNetworkEdge,
  branchFromNetworkEdge,
  buildRegionFeaturePlan,
  createSketchBooleanGroup,
  createVectorNetwork,
  deleteNetworkEdge,
  detectSketchRegions,
  detectVectorNetworkRegions,
  dragNetworkVertex,
  evaluateSketchBoolean2D,
  evaluateSketchBooleanGroup,
  flattenSketchBooleanGroup,
  healDeleteNetworkVertex,
  setNetworkRegionBinding,
  setVertexCornerRadius,
  splitNetworkEdge,
  updateSketchBooleanOperand,
  vertexDegree,
  type SketchShape,
  type VectorNetwork,
} from '../dist/sketch.js';

function makeRectNetwork(w: number, h: number): VectorNetwork {
  return createVectorNetwork({
    vertices: [
      { id: 'v1', x: 0, y: 0 },
      { id: 'v2', x: w, y: 0 },
      { id: 'v3', x: w, y: h },
      { id: 'v4', x: 0, y: h },
    ],
    edges: [
      { id: 'e1', startVertexId: 'v1', endVertexId: 'v2', kind: 'line' },
      { id: 'e2', startVertexId: 'v2', endVertexId: 'v3', kind: 'line' },
      { id: 'e3', startVertexId: 'v3', endVertexId: 'v4', kind: 'line' },
      { id: 'e4', startVertexId: 'v4', endVertexId: 'v1', kind: 'line' },
    ],
  });
}

test('#3513 (1): Bézier planar arrangement splits intersecting cubic Bézier against rectangle into exact minimal regions without Trim', () => {
  const shapes: SketchShape[] = [
    { kind: 'rectangle', a: [0, 0], b: [40, 20] },
    // S-curve cubic Bézier crossing completely through the rectangle from bottom to top
    { kind: 'bezier', poles: [[20, -5], [10, 7], [30, 13], [20, 25]] },
  ];

  const regions = detectSketchRegions(shapes);
  assert.equal(regions.length, 2, 'Expected rectangle split by cubic Bézier into 2 minimal regions');
  const totalArea = regions.reduce((s, r) => s + r.area, 0);
  assert.ok(Math.abs(totalArea - 800) < 1e-2, `Expected total area ~800, got ${totalArea}`);
  // By odd symmetry about (20, 10), both halves have exact area 400.
  assert.ok(Math.abs(regions[0].area - 400) < 1e-2, `Expected half area ~400, got ${regions[0].area}`);
  assert.ok(Math.abs(regions[1].area - 400) < 1e-2, `Expected half area ~400, got ${regions[1].area}`);
  // #3558: Bézier boundary is preserved as 1 exact smooth cubic NURBS LoopSegment (not 16 straight chords).
  assert.equal(regions[0].outer.length, 4, 'Expected 3 straight rectangle sides + 1 exact cubic NURBS Bézier edge');
  assert.ok(
    regions[0].outer.some(s => s.kind === 'nurbs' && s.degree === 3),
    'Bézier boundary should be preserved as an exact degree-3 NURBS LoopSegment',
  );
});

test('#3513 (2): arbitrary-degree branching vertices, Coincident-on-Edge splitting (line & Bézier), and live rubber-band drag with gcs-2d constraints', () => {
  // Start with a 40x20 rectangle and branch a vertical rib from bottom midpoint to top midpoint.
  let net = makeRectNetwork(40, 20);
  const splitTop = splitNetworkEdge(net, 'e3', [20, 20]);
  net = splitTop.network;
  const branched = branchFromNetworkEdge(net, 'e1', [20, 0], [20, 20]);
  net = branched.network;

  // Both junction vertices now have degree 3 (T-junctions).
  assert.equal(branched.junctionDegree, 3);
  assert.equal(vertexDegree(net, splitTop.junctionVertexId), 3);

  // Add a second branch off the same junction to create a degree-4 vertex.
  const extraV = addNetworkVertex(net, [30, 10]);
  const extraE = addNetworkEdge(extraV.network, branched.junctionVertexId, extraV.vertexId);
  assert.equal(vertexDegree(extraE.network, branched.junctionVertexId), 4);

  // Also verify exact de Casteljau splitting on a cubic Bézier edge.
  const bezNet = bendNetworkEdge(makeRectNetwork(40, 20), 'e3', [20, 28], { mode: 'bezier' }).network;
  const bezSplit = splitNetworkEdge(bezNet, 'e3', 0.5);
  const jv = bezSplit.network.vertices.find(v => v.id === bezSplit.junctionVertexId)!;
  assert.ok(Math.abs(jv.x - 20) < 1e-6 && Math.abs(jv.y - 28) < 1e-6, 'Cubic Bézier split at t=0.5 must land at midpoint');

  // Lock v1 fixed, lock v1-v2 horizontal & distance 40, and drag the branching rib hub horizontally.
  const constrainedNet: VectorNetwork = {
    ...net,
    constraints: [
      { id: 'c_fix1', kind: 'fixed', vertexId: 'v1', x: 0, y: 0 },
      { id: 'c_fix4', kind: 'fixed', vertexId: 'v4', x: 0, y: 20 },
      { id: 'c_h1', kind: 'horizontal', aVertexId: 'v1', bVertexId: branched.junctionVertexId },
      { id: 'c_h2', kind: 'horizontal', aVertexId: branched.junctionVertexId, bVertexId: 'v2' },
      { id: 'c_dist', kind: 'distance', aVertexId: 'v1', bVertexId: 'v2', value: 40 },
      { id: 'c_vert_rib', kind: 'vertical', aVertexId: branched.junctionVertexId, bVertexId: splitTop.junctionVertexId },
    ],
  };

  // Drag the bottom rib junction from x=20 toward x=12, y=5 (y should stay 0 due to horizontal lock!).
  const dragged = dragNetworkVertex(constrainedNet, branched.junctionVertexId, [12, 5]);
  assert.equal(dragged.converged, true);
  assert.ok(dragged.maxResidual < 1e-4, `Expected tight GCS residual, got ${dragged.maxResidual}`);

  const jBot = dragged.network.vertices.find(v => v.id === branched.junctionVertexId)!;
  const jTop = dragged.network.vertices.find(v => v.id === splitTop.junctionVertexId)!;
  const v2 = dragged.network.vertices.find(v => v.id === 'v2')!;
  assert.ok(Math.abs(jBot.y) < 1e-4, `Horizontal lock must keep jBot.y == 0, got ${jBot.y}`);
  assert.ok(Math.abs(jBot.x - jTop.x) < 1e-4, 'Vertical rib lock must move top junction with bottom junction');
  assert.ok(Math.abs(Math.hypot(v2.x, v2.y) - 40) < 1e-4, 'Locked distance v1-v2 == 40 must be preserved');
  assert.equal(dragged.regions.length, 2, 'Live drag must update both adjacent enclosed regions');
  const sumAfterDrag = dragged.regions.reduce((s, r) => s + r.area, 0);
  assert.ok(Math.abs(sumAfterDrag - 800) < 1e-1, `Expected total area preserved ~800, got ${sumAfterDrag}`);
});

test('#3513 (3): Bend Segment primitives convert straight edges to exact circular Arc (CAD default) or Cubic Bézier', () => {
  const rect = makeRectNetwork(20, 10);

  // Default CAD mode ('arc'): bend top edge (from (20,10) to (0,10)) upward through (10, 20) -> exact semicircle R=10!
  const arcBent = bendNetworkEdge(rect, 'e3', [10, 20]);
  assert.equal(arcBent.mode, 'arc');
  assert.equal(arcBent.edge.kind, 'arc');
  assert.ok(arcBent.radius !== undefined && Math.abs(arcBent.radius - 10) < 1e-6, `Expected R=10, got ${arcBent.radius}`);
  assert.equal(arcBent.regions.length, 1);
  const expectedArcArea = 20 * 10 + 0.5 * Math.PI * 10 * 10;
  assert.ok(
    Math.abs(arcBent.regions[0].area - expectedArcArea) < 1e-2,
    `Expected rect + semicircle area ${expectedArcArea}, got ${arcBent.regions[0].area}`,
  );

  // Organic mode ('bezier'): bend top edge through (10, 18) and verify exact midpoint interpolation B(0.5) === (10, 18).
  const bezBent = bendNetworkEdge(rect, 'e3', [10, 18], { mode: 'bezier' });
  assert.equal(bezBent.mode, 'bezier');
  assert.equal(bezBent.edge.kind, 'bezier');
  const v3 = bezBent.network.vertices.find(v => v.id === 'v3')!;
  const v4 = bezBent.network.vertices.find(v => v.id === 'v4')!;
  const cp1 = bezBent.edge.cp1!, cp2 = bezBent.edge.cp2!; const mid: [number, number] = [(v3.x + 3 * cp1[0] + 3 * cp2[0] + v4.x) / 8, (v3.y + 3 * cp1[1] + 3 * cp2[1] + v4.y) / 8];
  assert.ok(Math.abs(mid[0] - 10) < 1e-9 && Math.abs(mid[1] - 18) < 1e-9, `Expected B(0.5)=(10,18), got (${mid[0]},${mid[1]})`);
  assert.equal(bezBent.regions.length, 1);
  assert.ok(bezBent.regions[0].area > 200, 'Outward Bézier bend must increase enclosed area');
});

test('#3513 (4): non-destructive per-vertex cornerRadius, Smart Edge Delete (region merge), and Heal Vertex Delete', () => {
  const rect = makeRectNetwork(40, 20);

  // Apply non-destructive R=5 fillet to all 4 corners.
  const filleted = setVertexCornerRadius(rect, ['v1', 'v2', 'v3', 'v4'], 5);
  const filletedRegions = detectVectorNetworkRegions(filleted);
  assert.equal(filletedRegions.length, 1);
  const expectedFilletArea = 40 * 20 - (4 - Math.PI) * 5 * 5;
  assert.ok(
    Math.abs(filletedRegions[0].area - expectedFilletArea) < 1e-2,
    `Expected filleted area ${expectedFilletArea}, got ${filletedRegions[0].area}`,
  );

  // Reversible: setting cornerRadius back to 0 restores exact 800 area and original 4-vertex topology.
  const restored = setVertexCornerRadius(filleted, ['v1', 'v2', 'v3', 'v4'], 0);
  const restoredRegions = detectVectorNetworkRegions(restored);
  assert.equal(restoredRegions.length, 1);
  assert.ok(Math.abs(restoredRegions[0].area - 800) < 1e-3);

  // Smart Edge Delete: deleting internal dividing rib merges 2 regions cleanly into 1.
  let divided = splitNetworkEdge(rect, 'e3', [20, 20]).network;
  const rib = branchFromNetworkEdge(divided, 'e1', [20, 0], [20, 20]);
  divided = rib.network;
  assert.equal(detectVectorNetworkRegions(divided).length, 2);
  const afterSmartDelete = deleteNetworkEdge(divided, rib.branchEdgeId);
  assert.equal(afterSmartDelete.regions.length, 1, 'Deleting internal rib must merge 2 adjacent regions into 1');
  assert.ok(Math.abs(afterSmartDelete.regions[0].area - 800) < 1e-2);

  // Heal Delete (Shift+Delete): removing vertex v3 reconnects v2-v4 into a closed triangle without opening a gap.
  const healed = healDeleteNetworkVertex(rect, 'v3');
  assert.deepEqual(healed.removedVertexIds, ['v3']);
  assert.equal(healed.createdEdgeIds.length, 1);
  assert.equal(healed.regions.length, 1, 'Heal Delete must preserve closed contour without opening a gap');
  assert.ok(Math.abs(healed.regions[0].area - 400) < 1e-2, `Expected triangle area 400, got ${healed.regions[0].area}`);
});

test('#3513 (5): 2D Sketch Booleans (Union, Subtract, Intersect, Exclude), Live Boolean Group, and destructive Flatten', () => {
  const opA = { id: 'sqA', kind: 'shapes' as const, shapes: [{ kind: 'rectangle' as const, a: [0, 0] as [number, number], b: [20, 20] as [number, number] }] };
  const opB = { id: 'sqB', kind: 'shapes' as const, shapes: [{ kind: 'rectangle' as const, a: [10, 0] as [number, number], b: [30, 20] as [number, number] }] };

  const unionRes = evaluateSketchBoolean2D([opA, opB], 'union');
  const subRes = evaluateSketchBoolean2D([opA, opB], 'subtract');
  const intRes = evaluateSketchBoolean2D([opA, opB], 'intersect');
  const xorRes = evaluateSketchBoolean2D([opA, opB], 'exclude');

  assert.equal(unionRes.regions.length, 1);
  assert.ok(Math.abs(unionRes.area - 600) < 1e-2, `Expected union area 600, got ${unionRes.area}`);
  assert.ok(Math.abs(subRes.area - 200) < 1e-2, `Expected subtract area 200, got ${subRes.area}`);
  assert.ok(Math.abs(intRes.area - 200) < 1e-2, `Expected intersect area 200, got ${intRes.area}`);
  assert.equal(xorRes.regions.length, 2, 'XOR of overlapping squares produces 2 disjoint regions');
  assert.ok(Math.abs(xorRes.area - 400) < 1e-2, `Expected exclude/XOR area 400, got ${xorRes.area}`);

  // Non-destructive Live Boolean Group: move operand B from x=[10,30] to x=[15,35] -> union area becomes 700.
  let group = createSketchBooleanGroup('bg1', 'union', [opA, opB]);
  assert.ok(Math.abs(evaluateSketchBooleanGroup(group).area - 600) < 1e-2);
  group = updateSketchBooleanOperand(group, 'sqB', () => ({
    id: 'sqB',
    kind: 'shapes',
    shapes: [{ kind: 'rectangle', a: [15, 0], b: [35, 20] }],
  }));
  const liveUpdated = evaluateSketchBooleanGroup(group);
  assert.ok(Math.abs(liveUpdated.area - 700) < 1e-2, `Expected live-updated union area 700, got ${liveUpdated.area}`);

  // Destructive Flatten into a single clean Vector Network ready for per-vertex cornerRadius filleting.
  const flattened = flattenSketchBooleanGroup(group);
  const flatRegions = detectVectorNetworkRegions(flattened.network);
  assert.equal(flatRegions.length, 1, 'Flattened union must have 1 clean contour with zero internal seams');
  assert.ok(Math.abs(flatRegions[0].area - 700) < 1e-2);
  const cornerIds = flattened.network.vertices.map(v => v.id);
  const filletedFlat = setVertexCornerRadius(flattened.network, cornerIds, 2);
  const filletedFlatRegions = detectVectorNetworkRegions(filletedFlat);
  assert.equal(filletedFlatRegions.length, 1);
  assert.ok(filletedFlatRegions[0].area < 700, 'Flattened Vector Network supports per-vertex cornerRadius filleting');
});

test('#3513 (6): per-region independent feature binding supports active/hole/inactive roles and independent depths', () => {
  // Build a 40x20 rectangle split into Left (20x20) and Right (20x20), plus a 6x6 inner cutout inside Left.
  let net = splitNetworkEdge(makeRectNetwork(40, 20), 'e3', [20, 20]).network;
  net = branchFromNetworkEdge(net, 'e1', [20, 0], [20, 20]).network;
  // Add inner 6x6 square inside the left half: [7, 7] -> [13, 13]
  const h1 = addNetworkVertex(net, [7, 7]);
  const h2 = addNetworkVertex(h1.network, [13, 7]);
  const h3 = addNetworkVertex(h2.network, [13, 13]);
  const h4 = addNetworkVertex(h3.network, [7, 13]);
  let n = addNetworkEdge(h4.network, h1.vertexId, h2.vertexId).network;
  n = addNetworkEdge(n, h2.vertexId, h3.vertexId).network;
  n = addNetworkEdge(n, h3.vertexId, h4.vertexId).network;
  n = addNetworkEdge(n, h4.vertexId, h1.vertexId).network;

  const detected = detectVectorNetworkRegions(n);
  assert.equal(detected.length, 3, 'Expected Right (400), Left-with-hole (364), and Inner square (36)');

  const rightRegion = detected.find(r => r.centroid[0] > 25)!;
  const innerHole = detected.find(r => Math.abs(r.area - 36) < 1)!;
  const leftRegion = detected.find(r => r.id !== rightRegion.id && r.id !== innerHole.id)!;

  n = setNetworkRegionBinding(n, { regionId: leftRegion.id, role: 'active', operation: 'extrude', depth: 25, label: 'Boss' });
  n = setNetworkRegionBinding(n, { regionId: rightRegion.id, role: 'active', operation: 'cut', depth: 8, label: 'Pocket' });
  n = setNetworkRegionBinding(n, { regionId: innerHole.id, role: 'hole' });

  const plan = buildRegionFeaturePlan(n);
  assert.equal(plan.entries.length, 2);
  assert.deepEqual(plan.holeRegionIds, [innerHole.id]);
  const boss = plan.entries.find(e => e.label === 'Boss')!;
  const pocket = plan.entries.find(e => e.label === 'Pocket')!;
  assert.equal(boss.operation, 'extrude');
  assert.equal(boss.depth, 25);
  assert.ok(Math.abs(boss.area - 364) < 1e-2, `Expected boss area 364, got ${boss.area}`);
  assert.equal(pocket.operation, 'cut');
  assert.equal(pocket.depth, 8);
  assert.ok(Math.abs(pocket.area - 400) < 1e-2, `Expected pocket area 400, got ${pocket.area}`);
});
