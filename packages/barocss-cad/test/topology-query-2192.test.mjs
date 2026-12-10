// #2192 Item 1: Declarative Topology Query Pipeline (Onshape FeatureScript + Build123d style).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateCadPart,
  queryFaces,
  queryEdges,
  queryVertices,
  evaluateTopologyQuery,
} from '../dist/index.js';

function makeBracketWithBoreAndStep() {
  return evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's_base', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 20] },
      { id: 'base', kind: 'extrude', sketch: 's_base', height: 10 },
      { id: 's_boss', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [15, 20] },
      { id: 'boss', kind: 'extrude', sketch: 's_boss', height: 8, from: 10 },
      { id: 'u1', kind: 'union', target: 'base', tool: 'boss' },
      { id: 'bore', kind: 'hole', target: 'u1', center: [28, 10], radius: 4, from: 10, depth: 10 },
    ],
  }).outputs[0].brep;
}

test('#2192 queryFaces filters by surface, normal, orientation (bore vs boss), area, point, adjacency, and lineage', () => {
  const brep = makeBracketWithBoreAndStep();

  // Top +Z planar faces sorted descending by Z: boss top (z=18), base deck (z=10), and blind bore floor (z=8).
  const topFaces = queryFaces(brep).bySurface('plane').byNormal('+z').sortBy('-z').all();
  assert.equal(topFaces.length, 3, 'three +Z horizontal faces (boss top z=18, base deck z=10, blind bore floor z=8)');
  assert.ok(Math.abs(topFaces[0].centroid[2] - 18) < 1e-4);
  assert.ok(Math.abs(topFaces[1].centroid[2] - 10) < 1e-4);
  assert.ok(Math.abs(topFaces[2].centroid[2] - 8) < 1e-4);

  // Cylindrical bore faces along Z with radius 4 mm.
  const bores = queryFaces(brep).bySurface('cylinder').byAxis('z').byOrientation('bore').byRadius(3.9, 4.1).all();
  assert.ok(bores.length >= 1, 'finds cylindrical bore wall(s)');
  assert.ok(bores.every(f => f.outward === -1 && Math.abs((f.radius ?? 0) - 4) < 1e-5));

  // Onshape qContainsPoint: pick the top deck face containing (28, 2, 10).
  const deck = queryFaces(brep).byContainsPoint([28, 2, 10]).first();
  assert.ok(deck && Math.abs(deck.centroid[2] - 10) < 1e-4);

  // Onshape qAdjacent: faces adjacent to the bore include the deck (z=10) and bore floor (z=8).
  const boreAdj = queryFaces(brep).byAdjacentTo(bores.map(b => b.name)).bySurface('plane').all();
  assert.ok(boreAdj.some(f => Math.abs(f.centroid[2] - 10) < 1e-4), 'deck is adjacent to bore');
  assert.ok(boreAdj.some(f => Math.abs(f.centroid[2] - 8) < 1e-4), 'bore floor is adjacent to bore');

  // Onshape qCreatedBy: faces created by `bore` feature.
  const createdByBore = queryFaces(brep).byCreatedBy('bore').names();
  assert.ok(createdByBore.length >= 1, 'lineage/name tracks faces created by bore');
});

test('#2192 queryEdges classifies convex vs concave step edges, circular bore rims, and tangent chains', () => {
  const brep = makeBracketWithBoreAndStep();

  // The inner corner edge where the boss vertical wall (x=15) meets the base top deck (z=10) MUST be CONCAVE!
  const concaveStep = queryEdges(brep)
    .byCurveKind('line')
    .byAxis('y')
    .byConvexity('concave')
    .all();
  assert.equal(concaveStep.length, 1, 'single concave inner step edge along Y at x=15, z=10');
  assert.ok(Math.abs(concaveStep[0].midpoint[0] - 15) < 1e-4);
  assert.ok(Math.abs(concaveStep[0].midpoint[2] - 10) < 1e-4);

  // Outer convex top edges along Y (x=0 z=18, x=15 z=18, x=40 z=10) are all CONVEX!
  const convexY = queryEdges(brep).byCurveKind('line').byAxis('y').byConvexity('convex').all();
  assert.ok(convexY.length >= 4, `finds outer convex Y edges (${convexY.length})`);

  // Circular/arc rims of the Ø8 mm bore along Z axis!
  const boreRims = queryEdges(brep).byCurveKind(['circle', 'arc']).byAxis('z').byRadius(3.9, 4.1).all();
  assert.ok(boreRims.length >= 2, `finds top & bottom bore rims (${boreRims.length})`);

  // Tangent chain on a filleted box top perimeter connects all 8 tangent segments (4 lines + 4 corner arcs)!
  const filleted = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 14] },
      { id: 'ex', kind: 'extrude', sketch: 'sk', height: 8 },
      {
        id: 'fl',
        kind: 'fillet',
        target: 'ex',
        edges: ['ex.side0|ex.side1', 'ex.side1|ex.side2', 'ex.side2|ex.side3', 'ex.side0|ex.side3'],
        radius: 2,
      },
    ],
  }).outputs[0].brep;

  const topFace = queryFaces(filleted).byNormal('+z').first();
  assert.ok(topFace);
  const topPerimeter = queryEdges(filleted).byAdjacentFace(topFace.name).all();
  assert.equal(topPerimeter.length, 8, 'filleted box top perimeter has 4 straight + 4 arc edges');
  const chain = queryEdges(filleted).byAdjacentFace(topFace.name).byTangentConnected(topPerimeter[0].name).all();
  assert.equal(chain.length, 8, 'qTangentConnected traverses the entire closed G1 tangent top perimeter');
});

test('#2192 evaluateTopologyQuery and queryVertices resolve JSON-serializable semantic queries', () => {
  const brep = makeBracketWithBoreAndStep();
  const topBossFace = evaluateTopologyQuery(brep, {
    kind: 'faces',
    surface: 'plane',
    normal: '+z',
    sortBy: '-z',
  });
  assert.equal(topBossFace.length, 3);
  assert.equal(topBossFace[0], 'boss.top');

  const innerCorner = evaluateTopologyQuery(brep, {
    kind: 'edges',
    curveKind: 'line',
    axis: 'y',
    convexity: 'concave',
  });
  assert.equal(innerCorner.length, 1);

  const originVert = queryVertices(brep).nearestTo([0, 0, 0]);
  assert.ok(originVert && Math.hypot(...originVert.point) < 1e-5);
  assert.ok(originVert.incidentFaceNames.length >= 3);
});
