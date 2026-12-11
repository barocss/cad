import test from 'node:test';
import assert from 'node:assert/strict';
import {
  checkBrep,
  evaluateCadPart,
  revolveProfile,
} from '../dist/index.js';
import {
  part,
  selectBody,
  selectFaces,
  selectEdges,
  BarocssError,
} from '../dist/api/index.js';

function brepOf(p) {
  const res = evaluateCadPart(p.doc);
  assert.equal(res.outputs.length, 1);
  return res.outputs[0].brep;
}

function makeSphereBrep(radius) {
  return revolveProfile({
    profile: [
      { kind: 'line', start: [0, 0], end: [0, radius * 2] },
      { kind: 'arc', start: [0, radius * 2], end: [0, 0], center: [0, radius], direction: 'cw' },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
}

function makeTorusBrep(majorR, minorR) {
  return revolveProfile({
    profile: [
      { kind: 'arc', start: [majorR - minorR, 0], end: [majorR + minorR, 0], center: [majorR, 0], direction: 'ccw' },
      { kind: 'arc', start: [majorR + minorR, 0], end: [majorR - minorR, 0], center: [majorR, 0], direction: 'ccw' },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
}

function makeConeBrep() {
  return revolveProfile({
    profile: [
      { kind: 'line', start: [0, 0], end: [16, 0] },
      { kind: 'line', start: [16, 0], end: [6, 20] },
      { kind: 'line', start: [6, 20], end: [0, 20] },
      { kind: 'line', start: [0, 20], end: [0, 0] },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
}

test('FaceQuery directional, geometric, spatial, topological, lineage & set algebra combinators', () => {
  // Base plate 80x50x12 + centered cylindrical boss (r=14, h=16 on top Z=12..28) + center bore (d=10) + corner bore (d=6)
  const p = part('bracket-base')
    .box({ w: 80, d: 50, h: 12 })
    .union(t => t.cylinder({ r: 14, h: 16, x: 40, y: 25, z: 12 }))
    .hole(b => b.faces().top().atZ(28), { d: 10, x: 40, y: 25 })
    .hole(b => b.faces().top().atZ(12), { d: 6, x: 10, y: 10 });

  const faces = p.faces();

  // Directional shortcuts
  assert.equal(faces.top().count, 2); // plate top (Z=12) + boss top (Z=28)
  assert.equal(faces.bottom().count, 1);
  assert.equal(faces.front().count, 1);
  assert.equal(faces.back().count, 1);
  assert.equal(faces.left().count, 1);
  assert.equal(faces.right().count, 1);
  assert.equal(faces.facing([0, 0, 1], 2).count, 2);
  assert.equal(faces.normalTo('z').count, 3); // 2 tops + 1 bottom
  assert.equal(faces.horizontal().count, 3);
  assert.equal(faces.vertical().planar().count, 4); // 4 vertical box side walls
  assert.ok(faces.vertical().cylindrical().count >= 3); // boss + 2 bores

  // Geometric: bores vs bosses & radius queries
  assert.ok(faces.bores().count >= 2, `expected >=2 bores, got ${faces.bores().count}`);
  assert.ok(faces.bosses().count >= 1, `expected >=1 boss, got ${faces.bosses().count}`);
  assert.ok(faces.bores().withRadius(5, 0.05).count >= 1); // d=10 -> r=5
  assert.ok(faces.bores().withRadius(3, 0.05).count >= 1); // d=6 -> r=3
  assert.ok(faces.bosses().withRadius(14, 0.05).count >= 1);
  assert.ok(faces.cylindrical().radiusBetween(4, 15).count >= 2);

  // Spatial / Size
  const plateTop = faces.top().largest();
  assert.equal(plateTop.count, 1);
  assert.ok(Math.abs(plateTop.list()[0].centroid[2] - 12) < 1e-3);
  const bossTop = faces.top().smallest();
  assert.equal(bossTop.count, 1);
  assert.ok(Math.abs(bossTop.list()[0].centroid[2] - 28) < 1e-3);
  assert.equal(faces.aboveZ(20).top().count, 1);
  assert.equal(faces.belowZ(5).bottom().count, 1);
  assert.ok(faces.areaBetween(3000, 4500).count >= 1); // bottom face ~4000 mm^2
  assert.equal(faces.withinBox([-1, -1, 25], [81, 51, 30]).top().count, 1);
  assert.equal(faces.nearestTo([40, 25, 28]).names()[0], bossTop.names()[0]);

  // Topological / Lineage
  assert.ok(faces.hasHoles().count >= 2); // plate top, boss top, bottom
  const adjToBoss = faces.adjacentTo(faces.bosses());
  assert.ok(adjToBoss.names().includes(plateTop.names()[0]));
  assert.ok(adjToBoss.names().includes(bossTop.names()[0]));
  assert.equal(faces.planar().parallelTo(plateTop).count, 3);
  assert.equal(faces.planar().perpendicularTo(plateTop).count, 4);
  assert.ok(faces.fromFeature('hole1').count >= 1);

  // Set algebra & ordering
  const topAndBottom = faces.top().or(faces.bottom());
  assert.equal(topAndBottom.count, 3);
  assert.equal(topAndBottom.and(faces.top()).count, 2);
  assert.equal(topAndBottom.not(faces.bottom()).count, 2);
  assert.equal(topAndBottom.exclude(faces.top()).count, 1);
  const byArea = faces.top().sortBy('area');
  assert.equal(byArea.first().names()[0], bossTop.names()[0]);
  assert.equal(byArea.last().names()[0], plateTop.names()[0]);
  assert.equal(faces.top().slice(0, 1).count, 1);

  // Analytic surface families via standalone selectFaces(brep)
  assert.ok(selectFaces(makeSphereBrep(15)).spherical().withRadius(15, 0.05).count >= 1);
  assert.ok(selectFaces(makeConeBrep()).conical().count >= 1);
  assert.ok(selectFaces(makeTorusBrep(20, 5)).toroidal().withRadius(5, 0.05).count >= 1);
});

test('EdgeQuery convexity (convex/concave/smooth/sharp), topological loops, tangentChain & boundary', () => {
  const p = part('convex-concave')
    .box({ w: 80, d: 50, h: 12 })
    .union(t => t.cylinder({ r: 14, h: 16, x: 40, y: 25, z: 12 }))
    .hole(b => b.faces().top().atZ(28), { d: 10, x: 40, y: 25 });

  const b = p.select();
  const plateTop = b.faces().top().atZ(12);
  const bossTop = b.faces().top().atZ(28);
  const bossWalls = b.faces().bosses();
  const boreWalls = b.faces().bores();

  // Boss-to-plate intersection circle MUST be CONCAVE
  const bossBaseEdges = b.edges().sharedBy(plateTop, bossWalls);
  assert.ok(bossBaseEdges.count >= 1, 'expected boss-to-plate shared edge(s)');
  assert.equal(bossBaseEdges.concave().count, bossBaseEdges.count, 'boss base edges must be concave');
  assert.equal(bossBaseEdges.convex().count, 0);

  // Plate top outer loop straight edges MUST be CONVEX
  const outerTopEdges = b.edges().outerLoopOf(plateTop);
  assert.equal(outerTopEdges.count, 4);
  assert.equal(outerTopEdges.convex().count, 4, 'plate top outer edges must be convex');
  assert.equal(outerTopEdges.concave().count, 0);

  // Plate top inner loop MUST be the boss base
  const innerTopEdges = b.edges().innerLoopsOf(plateTop);
  assert.equal(innerTopEdges.count, bossBaseEdges.count);

  // Boss top outer rim and bore top rim MUST both be CONVEX circular edges
  const bossTopRim = b.edges().sharedBy(bossTop, bossWalls);
  assert.ok(bossTopRim.count >= 1);
  assert.equal(bossTopRim.convex().count, bossTopRim.count);
  assert.equal(bossTopRim.circular().withRadius(14, 0.05).count, bossTopRim.count);

  const boreTopRim = b.edges().sharedBy(bossTop, boreWalls);
  assert.ok(boreTopRim.count >= 1);
  assert.equal(boreTopRim.convex().count, boreTopRim.count);
  assert.equal(boreTopRim.circular().withRadius(5, 0.05).count, boreTopRim.count);

  // Geometric, spatial, size, and set algebra on EdgeQuery
  assert.equal(b.edges().vertical().count, 4);
  assert.ok(b.edges().horizontal().straight().count === 8);
  assert.equal(b.edges().straight().longest(2).list()[0].length >= 79.9, true);
  assert.equal(b.edges().straight().shortest(4).list()[0].length <= 12.1, true);
  assert.equal(b.edges().straight().lengthBetween(49, 51).count, 4);
  assert.equal(b.edges().onFace(plateTop).atZ(12).straight().count, 4);
  assert.ok(b.edges().aboveZ(20).count >= 2);
  assert.ok(b.edges().belowZ(1).count >= 4);
  assert.equal(b.edges().withinBox([-1, -1, 11], [81, 51, 13]).straight().count, 4);
  assert.equal(b.edges().straight().nearestTo([40, 0, 12]).count, 1);

  const allTopStraight = b.edges().onFace(plateTop).straight();
  const xTop = allTopStraight.parallelTo('x');
  const yTop = allTopStraight.perpendicularTo('x');
  assert.equal(xTop.count, 2);
  assert.equal(yTop.count, 2);
  assert.equal(xTop.or(yTop).count, 4);
  assert.equal(allTopStraight.not(xTop).count, 2);
  assert.equal(allTopStraight.exclude(yTop).and(xTop).count, 2);
  assert.ok(b.edges().fromFeature('hole1').count >= 1);
  assert.ok(b.edges().sharp().count === b.edges().count);

  // Smooth/tangent edges appear after filleting, and tangentChain traverses rounded loops!
  const filleted = part('rounded-plate')
    .box({ w: 60, d: 40, h: 10 })
    .fillet(body => body.edges().vertical(), { radius: 4 });
  assert.ok(filleted.edges().smooth().count >= 4, 'filleted box should expose smooth/tangent transition edges');
  assert.equal(filleted.edges().tangent().count, filleted.edges().smooth().count);
  assert.ok(filleted.edges().onFace(filleted.faces().top()).arc().count === 4);

  const topSeed = filleted.edges().onFace(filleted.faces().top()).straight().first();
  const chain = topSeed.tangentChain();
  assert.equal(chain.count, 8, `expected full 8-edge tangent-continuous top perimeter (4 lines + 4 arcs), got ${chain.count}`);

  // Open sheet boundary edges via standalone selectEdges(openSheet)
  const openSheet = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 'sk1',
        kind: 'sketch',
        profile: 'curve',
        closed: false,
        curves: [{ degree: 1, knots: [0, 0, 1, 1], controlPoints: [[0, 0, 0], [30, 0, 0]], weights: [1, 1] }],
      },
      { id: 'se1', kind: 'surface-extrude', sketch: 'sk1', distance: 20 },
    ],
  }).outputs[0].brep;
  assert.equal(selectEdges(openSheet).boundary().count, 4);
  assert.equal(selectBody(openSheet).edges().boundary().count, 4);
});

test('Realistic multi-feature engineering bracket built 100% via Fluent Selectors + direct Query args on Part', () => {
  // 1. Build a rich bracket using ONLY declarative Fluent Selector queries:
  //    - Base plate 80x50x12 + centered cylindrical boss (r=14, h=16)
  //    - Through bore (d=12) through boss top
  //    - Two mounting holes (d=6) on plate top
  //    - Fillet ONLY the concave boss-to-plate circular junction (r=2.5)
  //    - Chamfer ONLY the convex outer-loop top edges of the base plate (d=1.5)
  const bracket = part('fluent-bracket')
    .box({ w: 80, d: 50, h: 12 })
    .union(t => t.cylinder({ r: 14, h: 16, x: 40, y: 25, z: 12 }))
    .hole(b => b.faces().top().atZ(28), { d: 12, x: 40, y: 25 })
    .hole(b => b.faces().top().atZ(12), { d: 6, x: 10, y: 25 })
    .hole(b => b.faces().top().atZ(12), { d: 6, x: 70, y: 25 })
    .fillet(b => b.edges().concave().sharedBy(b.faces().top(), b.faces().bosses()), { radius: 2.5 })
    .chamfer(b => b.edges().convex().outerLoopOf(b.faces().top().largest()), { distance: 1.5 });

  const brep = brepOf(bracket);
  const report = checkBrep(brep, { strict: true });
  assert.equal(report.valid, true, `bracket strict check failed: ${report.issues.join('; ')}`);
  assert.ok(bracket.faces().toroidal().count >= 1, 'boss-to-plate fillet should emit toroidal fillet face(s)');
  assert.ok(bracket.faces().bores().withRadius(6, 0.05).count >= 1, 'largest center bore r=6 preserved');

  // 2. Direct FaceQuery / EdgeQuery instances (no callback wrapper!) across draft, offsetFace, shell, fillet, chamfer, hole
  const base = part('direct-query-enclosure').box({ w: 60, d: 40, h: 20 });
  const sideWalls = base.faces().vertical().planar();
  assert.equal(sideWalls.count, 4);
  const drafted = base.draft(sideWalls, { angle: 4 });
  assert.equal(checkBrep(brepOf(drafted), { strict: true }).valid, true);

  const extended = drafted.offsetFace(drafted.faces().top(), { distance: 5 });
  assert.equal(checkBrep(brepOf(extended), { strict: true }).valid, true);
  assert.ok(Math.abs(extended.faces().top().list()[0].centroid[2] - 25) < 1e-3);

  const shelled = extended.shell(extended.faces().top(), { t: 2 });
  assert.equal(checkBrep(brepOf(shelled), { strict: true }).valid, true);

  const box2 = part('direct-edge-ops').box({ w: 40, d: 30, h: 14 });
  const filleted2 = box2.fillet(box2.edges().vertical(), { radius: 3 });
  const chamfered2 = filleted2.chamfer(filleted2.edges().convex().onFace(filleted2.faces().bottom()), { distance: 0.5 });
  const holed2 = chamfered2.hole(chamfered2.faces().top(), { d: 8, x: 20, y: 15 });
  assert.equal(checkBrep(brepOf(holed2), { strict: true }).valid, true);

  // 3. Invalid selector values still refuse cleanly with BarocssError('VALUE')
  assert.throws(() => box2.faces().facing([0, 0, 0]), err => err instanceof BarocssError && err.code === 'VALUE');
  assert.throws(() => box2.faces().sortBy('badKey'), err => err instanceof BarocssError && err.code === 'VALUE');
  assert.throws(() => box2.edges().sortBy('badKey'), err => err instanceof BarocssError && err.code === 'VALUE');
});
