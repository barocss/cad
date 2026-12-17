import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cylinderPart,
  emptyDoc,
  rectanglePart,
  withNode,
  type StudioDoc,
} from '../src/engine/doc';
import {
  addMate,
  addPart,
  matchHomogeneousCylindricalHoles,
  replicateComponentOnHolePattern,
  tablesFor,
} from '../src/assembly';

function buildFlangeWithFourM6PatternAndOutliers(): StudioDoc {
  // 100 x 100 x 12 flange plate with:
  //   - 4 homogeneous M6 through holes (radius = 3, depth = 12) at corners [20,20], [80,20], [20,80], [80,80]
  //   - 1 center M12 through bore (radius = 6, depth = 12) -> must NOT match radius=3
  //   - 1 shallow blind hole (radius = 3, depth = 4) at [50, 20] -> must NOT match depth=12
  let doc = rectanglePart(100, 100, 12);
  let parentNode = 1;

  const throughSpecs: [number, number, number][] = [
    [20, 20, 3],
    [80, 20, 3],
    [20, 80, 3],
    [80, 80, 3],
    [50, 50, 6], // non-matching radius
  ];

  for (const [cx, cy, r] of throughSpecs) {
    const sIdx = doc.nodes.length;
    doc = withNode(doc, {
      kind: 'sketch',
      profile: 'circle',
      center: [cx, cy],
      radius: r,
      plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
    });
    const eIdx = doc.nodes.length;
    doc = withNode(doc, { kind: 'extrude', sketch: sIdx, height: 12 });
    const dIdx = doc.nodes.length;
    doc = withNode(doc, {
      kind: 'difference',
      parent: { node: parentNode, side: 'solid' },
      tool: { node: eIdx, side: 'solid' },
    });
    parentNode = dIdx;
  }

  // Shallow blind pocket (radius=3, depth=4 from top z=12 downward)
  const sBlind = doc.nodes.length;
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'circle',
    center: [50, 20],
    radius: 3,
    plane: { origin: [0, 0, 12], normal: [0, 0, -1], xAxis: [1, 0, 0] },
  });
  const eBlind = doc.nodes.length;
  doc = withNode(doc, { kind: 'extrude', sketch: sBlind, height: 4 });
  doc = withNode(doc, {
    kind: 'difference',
    parent: { node: parentNode, side: 'solid' },
    tool: { node: eBlind, side: 'solid' },
  });

  return doc;
}

test('#4416 4-hole pattern homogeneous cylindrical hole matching and automatic concentric+coincident mate generation', () => {
  let doc = emptyDoc();
  const flange = addPart(doc, {
    name: 'Mounting Flange',
    doc: buildFlangeWithFourM6PatternAndOutliers(),
    grounded: true,
  });
  doc = flange.doc;
  const flangeId = flange.id;

  const tbl = tablesFor(doc)(flangeId)!;
  const seedHoleKey = Object.keys(tbl).find(k => {
    const f = tbl[k];
    return (
      f.kind === 'cylinder'
      && !f.outer
      && Math.abs(f.radius - 3) < 1e-6
      && Math.abs(f.point[0] - 20) < 1e-4
      && Math.abs(f.point[1] - 20) < 1e-4
    );
  })!;
  assert.ok(seedHoleKey, 'found seed M6 hole at [20, 20]');

  // 1. Verify `matchHomogeneousCylindricalHoles` with `includeSeedHole: true` finds all 4 M6 holes and rejects M12 + blind hole
  const scanAll = matchHomogeneousCylindricalHoles(doc, {
    targetPartId: flangeId,
    seedHoleFaceKey: seedHoleKey,
    seedSeatingFaceKey: 'n1.top',
    includeSeedHole: true,
  });
  assert.equal(scanAll.matchedHoles.length, 4, 'exactly 4 homogeneous through holes matched');
  for (const h of scanAll.matchedHoles) {
    assert.ok(Math.abs(h.radiusMM - 3) < 1e-6);
    assert.ok(Math.abs(h.depthMM - 12) < 1e-3);
  }

  // 2. Place seed M6 fastener on hole #1 and run `replicateComponentOnHolePattern` for the remaining 3 holes
  const seedBolt = addPart(doc, {
    name: 'M6 Fastener',
    doc: cylinderPart(3, 20),
    position: [20, 20, 12],
  });
  doc = seedBolt.doc;

  doc = addMate(doc, {
    kind: 'concentric',
    a: { part: flangeId, face: seedHoleKey },
    b: { part: seedBolt.id, face: 'n1.side0' },
  }).doc;
  doc = addMate(doc, {
    kind: 'coincident',
    a: { part: flangeId, face: 'n1.top' },
    b: { part: seedBolt.id, face: 'n1.bottom' },
  }).doc;

  const rep = replicateComponentOnHolePattern(doc, {
    targetPartId: flangeId,
    seedHoleFaceKey: seedHoleKey,
    seedComponentPartId: seedBolt.id,
  });

  assert.equal(rep.problems.length, 0);
  assert.equal(rep.matchedHoles.length, 3, 'replicated onto remaining 3 holes');
  assert.equal(rep.createdPartIds.length, 3);
  assert.equal(rep.createdMateIds.length, 6, '3 concentric + 3 coincident mates created');
  assert.equal(rep.doc.mates?.length, 8, 'total 8 mates across all 4 fasteners');

  const expectedXY = [
    [20, 20],
    [20, 80],
    [80, 20],
    [80, 80],
  ];
  const boltInstances = rep.doc.instances!.filter(i => i.id !== flangeId);
  assert.equal(boltInstances.length, 4);

  const actualXY = boltInstances
    .map(b => [Math.round(b.position[0]), Math.round(b.position[1])])
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  assert.deepEqual(actualXY, expectedXY);
});
