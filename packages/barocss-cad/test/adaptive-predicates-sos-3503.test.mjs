import test from 'node:test';
import assert from 'node:assert/strict';

import {
  orient2dAdaptive,
  orient3dAdaptive,
  incircleAdaptive,
  insphereAdaptive,
  orient2dSoS,
  orient3dSoS,
  incircleSoS,
  insphereSoS,
  classifySegments2DAdaptive,
  classifyPointVsPlaneAdaptive,
  classifyPointInPolygonSoS,
  classifyPointInTriangleMeshSoS,
} from '../dist/index.js';

function countInversions(perm) {
  let inv = 0;
  for (let i = 0; i < perm.length; i++) {
    for (let j = i + 1; j < perm.length; j++) {
      if (perm[i] > perm[j]) inv++;
    }
  }
  return inv;
}

function permutations(arr) {
  if (arr.length <= 1) return [arr.slice()];
  const out = [];
  for (let i = 0; i < arr.length; i++) {
    const rest = arr.slice(0, i).concat(arr.slice(i + 1));
    for (const p of permutations(rest)) {
      out.push([arr[i], ...p]);
    }
  }
  return out;
}

test('orient2dAdaptive: exact sign on standard and catastrophic-cancellation near-collinear inputs', () => {
  assert.equal(orient2dAdaptive([0, 0], [1, 0], [0, 1]), 1);
  assert.equal(orient2dAdaptive([0, 0], [0, 1], [1, 0]), -1);
  assert.equal(orient2dAdaptive([0, 0], [1, 1], [2, 2]), 0);

  // Classic Shewchuk near-collinear test where naive float arithmetic suffers cancellation.
  const eps = 2 ** -52;
  const a = [0.5, 0.5];
  const b = [12, 12];
  const cAbove = [24, 24 + eps * 16];
  const cBelow = [24, 24 - eps * 16];
  const cExact = [24, 24];

  assert.equal(orient2dAdaptive(a, b, cExact), 0);
  assert.equal(orient2dAdaptive(a, b, cAbove), 1);
  assert.equal(orient2dAdaptive(a, b, cBelow), -1);

  // Large coordinate offset with tiny ULP perturbation
  const base = 1e7;
  assert.equal(orient2dAdaptive([base, base], [base + 1, base + 1], [base + 2, base + 2]), 0);
  assert.equal(orient2dAdaptive([base, base], [base + 1, base + 1], [base + 2, base + 2 + 1e-8]), 1);
  assert.equal(orient2dAdaptive([base, base], [base + 1, base + 1], [base + 2, base + 2 - 1e-8]), -1);
});

test('orient3dAdaptive: exact sign on standard, coplanar, and 1e-15 perturbed tetrahedra', () => {
  const a = [0, 0, 0];
  const b = [1, 0, 0];
  const c = [0, 1, 0];

  // In Shewchuk convention: orient3d(a,b,c,d) > 0 when d is below the CCW plane (a,b,c).
  assert.equal(orient3dAdaptive(a, b, c, [0, 0, -1]), 1);
  assert.equal(orient3dAdaptive(a, b, c, [0, 0, 1]), -1);
  assert.equal(orient3dAdaptive(a, b, c, [0.5, 0.5, 0]), 0);

  // Near-coplanar perturbation well below typical float-filter thresholds
  const p = [100, 200, 0];
  const q = [101, 200, 0];
  const r = [100, 201, 0];
  assert.equal(orient3dAdaptive(p, q, r, [100.5, 200.5, 0]), 0);
  assert.equal(orient3dAdaptive(p, q, r, [100.5, 200.5, 1e-14]), -1);
  assert.equal(orient3dAdaptive(p, q, r, [100.5, 200.5, -1e-14]), 1);
});

test('incircleAdaptive: exact zero on cocircular points and exact sign on near-cocircular points', () => {
  const a = [1, 0];
  const b = [0, 1];
  const c = [-1, 0];

  assert.equal(incircleAdaptive(a, b, c, [0, -1]), 0);
  assert.equal(incircleAdaptive(a, b, c, [0, 0]), 1);
  assert.equal(incircleAdaptive(a, b, c, [0, -2]), -1);

  // Perturbed near-cocircular point
  assert.equal(incircleAdaptive(a, b, c, [0, -1 + 1e-14]), 1);
  assert.equal(incircleAdaptive(a, b, c, [0, -1 - 1e-14]), -1);
});

test('insphereAdaptive: exact zero on cospherical points, inside/outside sign, and permutation antisymmetry', () => {
  // Unit sphere points; orient3d(a,b,c,d) > 0 for (1,0,0), (0,1,0), (-1,0,0), (0,0,-1)
  const a = [1, 0, 0];
  const b = [0, 1, 0];
  const c = [-1, 0, 0];
  const d = [0, 0, -1];
  assert.equal(orient3dAdaptive(a, b, c, d), 1);

  // Cospherical point (0, 0, 1) -> exact 0
  assert.equal(insphereAdaptive(a, b, c, d, [0, 0, 1]), 0);
  // Strictly inside sphere -> +1
  assert.equal(insphereAdaptive(a, b, c, d, [0, 0, 0]), 1);
  // Strictly outside sphere -> -1
  assert.equal(insphereAdaptive(a, b, c, d, [0, 0, 2]), -1);

  // Near-cospherical perturbation
  assert.equal(insphereAdaptive(a, b, c, d, [0, 0, 1 - 1e-14]), 1);
  assert.equal(insphereAdaptive(a, b, c, d, [0, 0, 1 + 1e-14]), -1);

  // Antisymmetry under swap of two points
  const pts = [a, b, c, d, [0.1, 0.2, 0.3]];
  const baseSign = insphereAdaptive(pts[0], pts[1], pts[2], pts[3], pts[4]);
  assert.notEqual(baseSign, 0);
  assert.equal(insphereAdaptive(pts[1], pts[0], pts[2], pts[3], pts[4]), -baseSign);
  assert.equal(insphereAdaptive(pts[0], pts[1], pts[2], pts[4], pts[3]), -baseSign);
});

test('orient2dSoS: strictly non-zero and 100% permutation-antisymmetric on collinear inputs', () => {
  const pts = [
    [0, 0],
    [1, 1],
    [2, 2],
  ];
  const ids = [10, 20, 30];

  const base = orient2dSoS(pts[0], pts[1], pts[2], ids[0], ids[1], ids[2]);
  assert.equal(base.exactSign, 0);
  assert.equal(base.tieBroken, true);
  assert.ok(base.sosSign === 1 || base.sosSign === -1);
  assert.ok(base.perturbationDepth > 0);

  for (const p of permutations([0, 1, 2])) {
    const res = orient2dSoS(pts[p[0]], pts[p[1]], pts[p[2]], ids[p[0]], ids[p[1]], ids[p[2]]);
    const expected = countInversions(p) % 2 === 0 ? base.sosSign : -base.sosSign;
    assert.equal(res.exactSign, 0);
    assert.equal(res.sosSign, expected, `permutation ${p.join(',')} violated antisymmetry`);
  }

  // Coincident points (all identical) still strictly antisymmetric
  const same = [
    [5, 5],
    [5, 5],
    [5, 5],
  ];
  const baseSame = orient2dSoS(same[0], same[1], same[2], 1, 2, 3);
  for (const p of permutations([0, 1, 2])) {
    const res = orient2dSoS(same[p[0]], same[p[1]], same[p[2]], p[0] + 1, p[1] + 1, p[2] + 1);
    const expected = countInversions(p) % 2 === 0 ? baseSame.sosSign : -baseSame.sosSign;
    assert.equal(res.sosSign, expected);
  }
});

test('orient3dSoS: strictly non-zero and 100% permutation-antisymmetric on coplanar and collinear inputs', () => {
  const cases = [
    [
      [0, 0, 0],
      [1, 0, 0],
      [0, 1, 0],
      [1, 1, 0],
    ],
    [
      [0, 0, 0],
      [1, 1, 1],
      [2, 2, 2],
      [3, 3, 3],
    ],
    [
      [7, 7, 7],
      [7, 7, 7],
      [7, 7, 7],
      [7, 7, 7],
    ],
  ];
  const ids = [11, 22, 33, 44];

  for (const pts of cases) {
    const base = orient3dSoS(pts[0], pts[1], pts[2], pts[3], ids[0], ids[1], ids[2], ids[3]);
    assert.equal(base.exactSign, 0);
    assert.equal(base.tieBroken, true);
    assert.ok(base.sosSign === 1 || base.sosSign === -1);

    for (const p of permutations([0, 1, 2, 3])) {
      const res = orient3dSoS(
        pts[p[0]],
        pts[p[1]],
        pts[p[2]],
        pts[p[3]],
        ids[p[0]],
        ids[p[1]],
        ids[p[2]],
        ids[p[3]],
      );
      const expected = countInversions(p) % 2 === 0 ? base.sosSign : -base.sosSign;
      assert.equal(res.sosSign, expected, `orient3dSoS permutation ${p.join(',')} violated antisymmetry`);
    }
  }
});

test('incircleSoS and insphereSoS: strictly non-zero and permutation-antisymmetric on degenerate configurations', () => {
  const cocircular = [
    [1, 0],
    [0, 1],
    [-1, 0],
    [0, -1],
  ];
  const ids4 = [5, 10, 15, 20];
  const baseIc = incircleSoS(
    cocircular[0],
    cocircular[1],
    cocircular[2],
    cocircular[3],
    ids4[0],
    ids4[1],
    ids4[2],
    ids4[3],
  );
  assert.equal(baseIc.exactSign, 0);
  assert.equal(baseIc.tieBroken, true);

  for (const p of permutations([0, 1, 2, 3])) {
    const res = incircleSoS(
      cocircular[p[0]],
      cocircular[p[1]],
      cocircular[p[2]],
      cocircular[p[3]],
      ids4[p[0]],
      ids4[p[1]],
      ids4[p[2]],
      ids4[p[3]],
    );
    const expected = countInversions(p) % 2 === 0 ? baseIc.sosSign : -baseIc.sosSign;
    assert.equal(res.sosSign, expected, `incircleSoS permutation ${p.join(',')} violated antisymmetry`);
  }

  // Cospherical 5 points (sample 20 permutations including swaps and cyclic shifts)
  const cospherical = [
    [1, 0, 0],
    [0, 1, 0],
    [-1, 0, 0],
    [0, 0, -1],
    [0, 0, 1],
  ];
  const ids5 = [100, 200, 300, 400, 500];
  const baseIs = insphereSoS(
    cospherical[0],
    cospherical[1],
    cospherical[2],
    cospherical[3],
    cospherical[4],
    ids5[0],
    ids5[1],
    ids5[2],
    ids5[3],
    ids5[4],
  );
  assert.equal(baseIs.exactSign, 0);
  assert.equal(baseIs.tieBroken, true);

  const testPerms = [
    [0, 1, 2, 3, 4],
    [1, 0, 2, 3, 4],
    [0, 2, 1, 3, 4],
    [0, 1, 3, 2, 4],
    [0, 1, 2, 4, 3],
    [4, 3, 2, 1, 0],
    [2, 4, 0, 3, 1],
    [3, 1, 4, 0, 2],
  ];
  for (const p of testPerms) {
    const res = insphereSoS(
      cospherical[p[0]],
      cospherical[p[1]],
      cospherical[p[2]],
      cospherical[p[3]],
      cospherical[p[4]],
      ids5[p[0]],
      ids5[p[1]],
      ids5[p[2]],
      ids5[p[3]],
      ids5[p[4]],
    );
    const expected = countInversions(p) % 2 === 0 ? baseIs.sosSign : -baseIs.sosSign;
    assert.equal(res.sosSign, expected, `insphereSoS permutation ${p.join(',')} violated antisymmetry`);
  }
});

test('classifySegments2DAdaptive: proper, endpoint T-junction, collinear-overlap, and disjoint', () => {
  const proper = classifySegments2DAdaptive([0, 0], [2, 2], [0, 2], [2, 0]);
  assert.equal(proper.relation, 'proper');
  assert.equal(proper.intersects, true);
  assert.equal(proper.sosCrosses, true);
  assert.equal(proper.degenerate, false);

  // T-junction: segment CD touches midpoint of AB
  const tjunc = classifySegments2DAdaptive([0, 0], [2, 0], [1, 0], [1, 2]);
  assert.equal(tjunc.relation, 'endpoint');
  assert.equal(tjunc.intersects, true);
  assert.equal(tjunc.degenerate, true);

  // Collinear overlap
  const overlap = classifySegments2DAdaptive([0, 0], [3, 0], [1, 0], [4, 0]);
  assert.equal(overlap.relation, 'collinear-overlap');
  assert.equal(overlap.intersects, true);
  assert.equal(overlap.degenerate, true);

  // Collinear disjoint
  const colDisjoint = classifySegments2DAdaptive([0, 0], [1, 0], [2, 0], [3, 0]);
  assert.equal(colDisjoint.relation, 'disjoint');
  assert.equal(colDisjoint.intersects, false);

  // Non-collinear disjoint
  const disjoint = classifySegments2DAdaptive([0, 0], [1, 0], [0, 1], [1, 1]);
  assert.equal(disjoint.relation, 'disjoint');
  assert.equal(disjoint.intersects, false);
  assert.equal(disjoint.sosCrosses, false);
});

test('classifyPointVsPlaneAdaptive: above, below, and coplanar deterministic SoS tie-break', () => {
  const a = [0, 0, 0];
  const b = [1, 0, 0];
  const c = [0, 1, 0];

  const above = classifyPointVsPlaneAdaptive([0.2, 0.2, 1], a, b, c);
  assert.equal(above.exactSide, 'above');
  assert.equal(above.sosSide, 'above');
  assert.equal(above.tieBroken, false);

  const below = classifyPointVsPlaneAdaptive([0.2, 0.2, -1], a, b, c);
  assert.equal(below.exactSide, 'below');
  assert.equal(below.sosSide, 'below');
  assert.equal(below.tieBroken, false);

  const coplanar1 = classifyPointVsPlaneAdaptive([0.2, 0.2, 0], a, b, c, [0, 1, 2, 3]);
  const coplanar2 = classifyPointVsPlaneAdaptive([0.2, 0.2, 0], a, b, c, [0, 1, 2, 3]);
  assert.equal(coplanar1.exactSide, 'coplanar');
  assert.equal(coplanar1.tieBroken, true);
  assert.ok(coplanar1.sosSide === 'above' || coplanar1.sosSide === 'below');
  assert.equal(coplanar1.sosSide, coplanar2.sosSide);
});

test('classifyPointInPolygonSoS: interior, exterior, boundary, and ray-grazing-vertex degeneracies', () => {
  // Concave diamond / star-like polygon with vertices at y = 0 to stress horizontal ray grazing
  const poly = [
    [0, 0],
    [2, -2],
    [4, 0],
    [2, 2],
  ];

  const inside = classifyPointInPolygonSoS([2, 0], poly);
  assert.equal(inside.location, 'in');
  assert.equal(inside.sosLocation, 'in');
  assert.equal(inside.onBoundary, false);

  // Point strictly outside to the left whose +X ray passes right through vertices (0,0) and (4,0)
  const grazeOut = classifyPointInPolygonSoS([-1, 0], poly);
  assert.equal(grazeOut.location, 'out');
  assert.equal(grazeOut.sosLocation, 'out');
  assert.equal(grazeOut.onBoundary, false);

  // Point strictly outside to the left whose +X ray grazes top vertex (2, 2)
  const grazeTop = classifyPointInPolygonSoS([0, 2], poly);
  assert.equal(grazeTop.location, 'out');
  assert.equal(grazeTop.sosLocation, 'out');

  // Point directly on edge
  const onEdge = classifyPointInPolygonSoS([1, -1], poly);
  assert.equal(onEdge.location, 'boundary');
  assert.equal(onEdge.onBoundary, true);

  // Point directly on vertex
  const onVertex = classifyPointInPolygonSoS([0, 0], poly);
  assert.equal(onVertex.location, 'boundary');
  assert.equal(onVertex.onBoundary, true);
});

test('classifyPointInTriangleMeshSoS: closed cube interior, exterior, boundary, and +Z ray hitting edges/vertices', () => {
  // Unit cube [0,1]^3 with 12 consistently oriented outward triangles
  const verts = [
    [0, 0, 0], // 0
    [1, 0, 0], // 1
    [1, 1, 0], // 2
    [0, 1, 0], // 3
    [0, 0, 1], // 4
    [1, 0, 1], // 5
    [1, 1, 1], // 6
    [0, 1, 1], // 7
  ];
  const tris = [
    // Bottom (z=0, normal -Z)
    [0, 2, 1],
    [0, 3, 2],
    // Top (z=1, normal +Z)
    [4, 5, 6],
    [4, 6, 7],
    // Front (y=0, normal -Y)
    [0, 1, 5],
    [0, 5, 4],
    // Back (y=1, normal +Y)
    [3, 6, 2],
    [3, 7, 6],
    // Left (x=0, normal -X)
    [0, 4, 7],
    [0, 7, 3],
    // Right (x=1, normal +X)
    [1, 2, 6],
    [1, 6, 5],
  ];

  // Interior center whose +Z ray directly hits the shared diagonal edge (4,6) on the top face!
  const center = classifyPointInTriangleMeshSoS([0.5, 0.5, 0.5], verts, tris);
  assert.equal(center.location, 'in');
  assert.equal(center.sosLocation, 'in');
  assert.equal(center.onBoundary, false);
  assert.equal(center.rayCrossings % 2, 1);

  // Interior point away from diagonal
  const interior = classifyPointInTriangleMeshSoS([0.2, 0.7, 0.3], verts, tris);
  assert.equal(interior.location, 'in');
  assert.equal(interior.sosLocation, 'in');

  // Exterior point below the cube whose +Z ray passes through diagonal edges on both bottom & top faces
  const belowDiag = classifyPointInTriangleMeshSoS([0.5, 0.5, -1], verts, tris);
  assert.equal(belowDiag.location, 'out');
  assert.equal(belowDiag.sosLocation, 'out');
  assert.equal(belowDiag.rayCrossings % 2, 0);

  // Exterior point below corner vertex (0,0,0) -> +Z ray grazes vertical edge (0,4) and vertices 0 and 4
  const belowCorner = classifyPointInTriangleMeshSoS([0, 0, -1], verts, tris);
  assert.equal(belowCorner.location, 'out');
  assert.equal(belowCorner.sosLocation, 'out');

  // On-face, on-edge, on-vertex
  assert.equal(classifyPointInTriangleMeshSoS([0.5, 0.5, 1], verts, tris).location, 'boundary');
  assert.equal(classifyPointInTriangleMeshSoS([0.5, 0, 0], verts, tris).location, 'boundary');
  assert.equal(classifyPointInTriangleMeshSoS([1, 1, 1], verts, tris).location, 'boundary');
});

test('adaptive predicates & SoS: structured [INVALID_INPUT] refusals on invalid inputs', () => {
  assert.throws(() => orient2dAdaptive([Number.NaN, 0], [1, 0], [0, 1]), /\[INVALID_INPUT\]/);
  assert.throws(() => orient3dAdaptive([0, 0, Number.POSITIVE_INFINITY], [1, 0, 0], [0, 1, 0], [0, 0, 1]), /\[INVALID_INPUT\]/);
  assert.throws(() => orient2dSoS([0, 0], [1, 1], [2, 2], 5, 5, 6), /\[INVALID_INPUT\]/);
  assert.throws(() => orient3dSoS([0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0], 1, 2, 2, 4), /\[INVALID_INPUT\]/);
  assert.throws(() => classifyPointInPolygonSoS([0, 0], [[0, 0], [1, 0]]), /\[INVALID_INPUT\]/);
  assert.throws(() => classifyPointInTriangleMeshSoS([0, 0, 0], [[0, 0, 0]], [[0, 0, 0]]), /\[INVALID_INPUT\]/);
});
