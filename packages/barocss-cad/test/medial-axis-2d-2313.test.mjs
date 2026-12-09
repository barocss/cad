import test from 'node:test';
import assert from 'node:assert/strict';

import { computePolygonMedialAxis2D } from '../dist/index.js';

test('2D Polygon Medial Axis: exact rectangle centerline, maximal inscribed circle & L-bracket non-convex skeleton', () => {
  // 1. 100 x 20 mm rectangle -> exact centerline y = 10, exact max inscribed radius = 10 mm
  const rect = [[0, 0], [100, 0], [100, 20], [0, 20]];
  const rectSkel = computePolygonMedialAxis2D(rect, [], { sampleSpacingMM: 4 });

  assert.ok(rectSkel.nodes.length >= 10);
  assert.ok(rectSkel.branches.length >= 1);
  assert.ok(
    Math.abs(rectSkel.maxInscribedCircle.radiusMM - 10.0) < 0.2,
    `expected max inscribed radius ~10 mm, got ${rectSkel.maxInscribedCircle.radiusMM}`,
  );
  assert.ok(Math.abs(rectSkel.maxLocalThicknessMM - 20.0) < 0.4);

  // Mid-span spine nodes (x in [20, 80]) must all lie along y = 10 mm
  const midNodes = rectSkel.nodes.filter(n => n.position[0] >= 20 && n.position[0] <= 80);
  assert.ok(midNodes.length >= 8);
  for (const n of midNodes) {
    assert.ok(Math.abs(n.position[1] - 10.0) < 0.5, `spine drifted off y=10: y=${n.position[1]}`);
    assert.ok(Math.abs(n.radiusMM - 10.0) < 0.5, `spine radius drifted off 10: r=${n.radiusMM}`);
  }

  // 2. Non-convex L-bracket (80 x 80 outer, 20 mm arm width)
  const lBracket = [
    [0, 0],
    [80, 0],
    [80, 20],
    [20, 20],
    [20, 80],
    [0, 80],
  ];
  const lSkel = computePolygonMedialAxis2D(lBracket, [], { sampleSpacingMM: 4 });
  assert.ok(lSkel.nodes.length >= 15);
  assert.ok(lSkel.totalSkeletonLengthMM > 100, 'L-bracket skeleton should span both 80 mm arms');
  // At the L-corner, max inscribed disk sits around (11.7, 11.7) with radius ~11.7 mm (exact = 20 / (1 + 1/sqrt(2)) = 11.716 mm!)
  const exactCornerMaxR = 20 / (1 + Math.SQRT1_2);
  assert.ok(
    Math.abs(lSkel.maxInscribedCircle.radiusMM - exactCornerMaxR) < 0.8,
    `expected L-corner pole radius ~${exactCornerMaxR.toFixed(2)}, got ${lSkel.maxInscribedCircle.radiusMM.toFixed(2)}`,
  );
  // Every skeleton node must remain strictly outside the concave cutout (x > 20 && y > 20)
  for (const n of lSkel.nodes) {
    assert.ok(!(n.position[0] > 20 && n.position[1] > 20), `node leaked into concave cutout: ${n.position}`);
  }
});

test('2D Polygon Medial Axis with Interior Hole: wraps closed loop around hole with exact wall thickness', () => {
  // 60 x 60 mm outer square centered at (0,0) with 24 x 24 mm square hole -> uniform wall thickness = 18 mm (r = 9 mm)
  const outer = [[-30, -30], [30, -30], [30, 30], [-30, 30]];
  const hole = [[-12, -12], [-12, 12], [12, 12], [12, -12]];

  const ringSkel = computePolygonMedialAxis2D(outer, [hole], { sampleSpacingMM: 3.5 });
  assert.ok(ringSkel.nodes.length >= 20);
  assert.ok(ringSkel.edges.length >= 20);

  // Zero medial nodes may lie inside the [-12, 12]^2 hole!
  for (const n of ringSkel.nodes) {
    const insideHole = Math.abs(n.position[0]) < 12 && Math.abs(n.position[1]) < 12;
    assert.equal(insideHole, false, `medial node fell inside hole: ${n.position}`);
  }

  // Exact corner diagonal inscribed circle radius between outer corner (30,30) and hole corner (12,12):
  // Center at (21, 21) -> distance to outer wall = 9, distance to hole corner (12,12) = 9*sqrt(2) = 12.73;
  // Wait: exact max inscribed disk touches outer top & right walls (x=30-r, y=30-r) and hole corner (12,12):
  // (30 - r - 12)^2 * 2 = r^2 -> (18 - r)*sqrt(2) = r -> r = 18*sqrt(2)/(1+sqrt(2)) = 10.544 mm!
  const exactCornerR = (18 * Math.SQRT2) / (1 + Math.SQRT2);
  assert.ok(
    Math.abs(ringSkel.maxInscribedCircle.radiusMM - exactCornerR) < 0.8,
    `expected ring corner max inscribed radius ~${exactCornerR.toFixed(2)}, got ${ringSkel.maxInscribedCircle.radiusMM.toFixed(2)}`,
  );
  // Wall mid-region nodes (e.g. near x=21, |y| < 8) must have radius ~9.0 mm (thickness 18 mm)
  const wallNodes = ringSkel.nodes.filter(n => n.position[0] > 15 && Math.abs(n.position[1]) < 8);
  assert.ok(wallNodes.length >= 2);
  for (const wn of wallNodes) {
    assert.ok(Math.abs(wn.radiusMM - 9.0) < 0.5, `expected wall half-thickness ~9.0, got ${wn.radiusMM}`);
  }
});
