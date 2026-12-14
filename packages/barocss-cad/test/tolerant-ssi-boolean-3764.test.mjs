import test from 'node:test';
import assert from 'node:assert/strict';

import {
  BrepError,
  booleanTolerant,
  brepFromPrismatic,
  checkBrep,
  evaluateCadPart,
  prismaticFromProfile,
  quarterTurn,
  revolveProfile,
  solveUnifiedSSI,
  transformBrep,
} from '../dist/index.js';
import { makeNonFiniteValues } from './helpers/adversarial-fixtures.mjs';

function makeBox(id, x0, y0, z0, x1, y1, z1) {
  const prism = prismaticFromProfile({
    outer: [
      { kind: 'line', start: [x0, y0] },
      { kind: 'line', start: [x1, y0] },
      { kind: 'line', start: [x1, y1] },
      { kind: 'line', start: [x0, y1] },
    ],
    from: z0,
    height: z1 - z0,
    tag: id,
  });
  return brepFromPrismatic(prism, { id });
}

function analyticCylinder(id, { radius, height, origin = [0, 0, 0], axis = [0, 0, 1] }) {
  const zCyl = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: `${id}_sk`, kind: 'sketch', profile: 'circle', center: [0, 0], radius },
      { id, kind: 'extrude', sketch: `${id}_sk`, height, from: 0 },
    ],
  }).outputs[0].brep;
  let matrix = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  if (Math.abs(axis[0]) > 0.9) matrix = quarterTurn('y', axis[0] > 0 ? 90 : -90);
  else if (Math.abs(axis[1]) > 0.9) matrix = quarterTurn('x', axis[1] > 0 ? -90 : 90);
  else if (axis[2] < -0.9) matrix = quarterTurn('x', 180);
  return transformBrep(zCyl, { matrix, offset: origin });
}

function makePlanarSurface(id, zOffset, spanX = 12, spanY = spanX, cx = 0, cy = 0) {
  return {
    kind: 'surface',
    id,
    degreeU: 1,
    degreeV: 1,
    knotsU: [0, 0, 1, 1],
    knotsV: [0, 0, 1, 1],
    controlPoints: [
      [[cx - spanX, cy - spanY, zOffset], [cx - spanX, cy + spanY, zOffset]],
      [[cx + spanX, cy - spanY, zOffset], [cx + spanX, cy + spanY, zOffset]],
    ],
    weights: [[1, 1], [1, 1]],
  };
}

/**
 * Exact polynomial tensor-product Bezier surface on [-span, span]^2 representing z(u, v)
 * via exact Bernstein coefficients for quadratic/quartic functions.
 */
function makeDiagonalTangentSheet(id, coeff, span = 10) {
  // Exact Bernstein coefficients for z(u, v) = coeff * (u - v)^2 on [0, 1]^2 (degree 2x2):
  // B_2(u): (1-u)^2, 2u(1-u), u^2.
  // Expand (u - v)^2 = u^2 - 2uv + v^2:
  // u^2 = 0*B0 + 0*B1 + 1*B2; u = 0*B0 + 0.5*B1 + 1*B2
  // So C_ij = coeff * (u2_i - 2 * u1_i * v1_j + v2_j)
  const u1 = [0, 0.5, 1];
  const u2 = [0, 0, 1];
  const controlPoints = [];
  for (let i = 0; i < 3; i++) {
    const row = [];
    const x = -span + 2 * span * (i / 2);
    for (let j = 0; j < 3; j++) {
      const y = -span + 2 * span * (j / 2);
      const z = coeff * (u2[i] - 2 * u1[i] * u1[j] + u2[j]);
      row.push([x, y, z]);
    }
    controlPoints.push(row);
  }
  return {
    kind: 'surface',
    id,
    degreeU: 2,
    degreeV: 2,
    knotsU: [0, 0, 0, 1, 1, 1],
    knotsV: [0, 0, 0, 1, 1, 1],
    controlPoints,
    weights: controlPoints.map(r => r.map(() => 1)),
  };
}

/**
 * Transforms a NURBS surface by an orthogonal rotation + translation.
 */
function transformSurface(surface, matrix, offset) {
  const [m00, m01, m02, m10, m11, m12, m20, m21, m22] = matrix;
  const [tx, ty, tz] = offset;
  return {
    ...surface,
    controlPoints: surface.controlPoints.map(row =>
      row.map(([x, y, z]) => [
        m00 * x + m01 * y + m02 * z + tx,
        m10 * x + m11 * y + m12 * z + ty,
        m20 * x + m21 * y + m22 * z + tz,
      ]),
    ),
  };
}

/**
 * Degree-3 B-spline surface whose z(x, y) has TWO separate grazing tangent ridges at x = -5 and x = +5
 * touching z = 0 (strictly positive everywhere else).
 */
function makeDoubleRidgeSheet(id, spanX = 10, spanY = 10) {
  // Quartic f(s) = ((s - 0.25) * (s - 0.75))^2 * 160 on s in [0, 1] -> zero at s=0.25 (x=-5) and s=0.75 (x=+5).
  // Exact degree-4 Bernstein coefficients for 160 * (s - 1/4)^2 * (s - 3/4)^2:
  // Expand: 160 * (s^4 - 2s^3 + (11/8)s^2 - (3/8)s + 9/256)
  // Power basis a0..a4 -> Bernstein b_k = sum_{j=0..k} a_j * C(k, j) / C(4, j)
  const a = [
    160 * (9 / 256),
    160 * (-3 / 8),
    160 * (11 / 8),
    160 * (-2),
    160 * 1,
  ];
  const binom = (n, k) => {
    let r = 1;
    for (let i = 1; i <= k; i++) r = (r * (n - i + 1)) / i;
    return r;
  };
  const b = [0, 1, 2, 3, 4].map(k => {
    let sum = 0;
    for (let j = 0; j <= k; j++) {
      sum += a[j] * (binom(k, j) / binom(4, j));
    }
    return sum;
  });
  const controlPoints = [];
  for (let i = 0; i < 5; i++) {
    const x = -spanX + (2 * spanX * i) / 4;
    const z = b[i];
    const row = [];
    for (let j = 0; j < 2; j++) {
      const y = -spanY + 2 * spanY * j;
      row.push([x, y, z]);
    }
    controlPoints.push(row);
  }
  return {
    kind: 'surface',
    id,
    degreeU: 4,
    degreeV: 1,
    knotsU: [0, 0, 0, 0, 0, 1, 1, 1, 1, 1],
    knotsV: [0, 0, 1, 1],
    controlPoints,
    weights: controlPoints.map(r => r.map(() => 1)),
  };
}

/**
 * Degree-4x4 surface with two isolated tangent points touching z = 0 at (-5, 0) and (+5, 0).
 */
function makeDoubleDimpleSheet(id, span = 10) {
  // f(u, v) = 160*(u - 0.25)^2*(u - 0.75)^2 + 12*(v - 0.5)^2
  const a = [160 * (9 / 256), 160 * (-3 / 8), 160 * (11 / 8), 160 * (-2), 160];
  const binom = (n, k) => {
    let r = 1;
    for (let i = 1; i <= k; i++) r = (r * (n - i + 1)) / i;
    return r;
  };
  const bu = [0, 1, 2, 3, 4].map(k => {
    let s = 0;
    for (let j = 0; j <= k; j++) s += a[j] * (binom(k, j) / binom(4, j));
    return s;
  });
  // 12 * (v - 0.5)^2 = 3 - 12v + 12v^2 -> degree-2 Bernstein: [3, -3, 3]
  const bv = [3, -3, 3];
  const controlPoints = [];
  for (let i = 0; i < 5; i++) {
    const x = -span + (2 * span * i) / 4;
    const row = [];
    for (let j = 0; j < 3; j++) {
      const y = -span + (2 * span * j) / 2;
      row.push([x, y, bu[i] + bv[j]]);
    }
    controlPoints.push(row);
  }
  return {
    kind: 'surface',
    id,
    degreeU: 4,
    degreeV: 2,
    knotsU: [0, 0, 0, 0, 0, 1, 1, 1, 1, 1],
    knotsV: [0, 0, 0, 1, 1, 1],
    controlPoints,
    weights: controlPoints.map(r => r.map(() => 1)),
  };
}

function makeCircularTorusBrep(id, majorR = 6, minorR = 2) {
  // Revolve circle centered at (majorR, minorR) around Y-axis -> bottom tangent circle lies on y = 0 with radius majorR.
  // Then rotate +90 around X so bottom tangent circle lies on z = 0 with radius majorR in XY!
  const raw = revolveProfile({
    id,
    profile: [
      { kind: 'arc', start: [majorR - minorR, minorR], end: [majorR + minorR, minorR], center: [majorR, minorR], direction: 'ccw' },
      { kind: 'arc', start: [majorR + minorR, minorR], end: [majorR - minorR, minorR], center: [majorR, minorR], direction: 'ccw' },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
  // Rotate so revolution axis Y maps to Z: quarterTurn('x', 90) maps (x, y, z) -> (x, -z, y)
  return transformBrep(raw, { matrix: quarterTurn('x', 90), offset: [0, 0, 0] });
}

// ============================================================================
// 1. 45-degree Diagonal 1D Tangent Curve (NOT coincident-overlap!)
// ============================================================================

test('#3764-1: 45-degree diagonal 1D tangent curve (u = v) classifies as tangent-curve with valid branch, NOT coincident-overlap', () => {
  const sA = makeDiagonalTangentSheet('diag_a', 6, 10);
  const sB = makeDiagonalTangentSheet('diag_b', -6, 10);
  const res = solveUnifiedSSI(sA, sB, { step: 0.8, tolerance: 1e-4, grid: 16 });
  assert.equal(res.contactType, 'tangent-curve', `expected tangent-curve, got ${res.contactType}`);
  assert.equal(res.overlapSampleCount, 0);
  assert.equal(res.branches.length, 1);
  assert.equal(res.branches[0].isTangent, true);
  assert.equal(res.branches[0].closed, false);
  const pts = res.branches[0].chain.points;
  assert.ok(pts.length >= 10, `expected >= 10 diagonal samples, got ${pts.length}`);
  for (const pt of pts) {
    assert.ok(Math.abs(pt[0] - pt[1]) < 1e-2, `point ${JSON.stringify(pt)} must lie on x = y`);
    assert.ok(Math.abs(pt[2]) < 1e-2, `point ${JSON.stringify(pt)} must lie on z = 0`);
  }
  const span = Math.hypot(
    pts[pts.length - 1][0] - pts[0][0],
    pts[pts.length - 1][1] - pts[0][1],
    pts[pts.length - 1][2] - pts[0][2],
  );
  assert.ok(span > 20, `expected full diagonal span ~28.28 mm, got ${span}`);
  assert.ok(res.singularities.length >= 1);
  assert.ok(res.singularities.every(s => s.normalCrossNorm <= 1e-2));
});

test('#3764-2: tilted off-origin 45-degree diagonal 1D tangent curve in skew 3D frame (Pillar 2)', () => {
  // Skew orthonormal frame with normal [-0.8, 0, 0.6], origin [15, -8, 12]
  const matrix = [
    0.6, 0, -0.8,
    0, 1, 0,
    0.8, 0, 0.6,
  ];
  const offset = [15, -8, 12];
  const sA = transformSurface(makeDiagonalTangentSheet('skew_a', 6, 10), matrix, offset);
  const sB = transformSurface(makeDiagonalTangentSheet('skew_b', -6, 10), matrix, offset);
  const res = solveUnifiedSSI(sA, sB, { step: 0.8, tolerance: 1e-4, grid: 16 });
  assert.equal(res.contactType, 'tangent-curve');
  assert.equal(res.branches.length, 1);
  assert.equal(res.branches[0].isTangent, true);
  // Every point must lie on the transformed tangent plane normal=[-0.8, 0, 0.6] passing through offset
  for (const pt of res.branches[0].chain.points) {
    const planeDist = -0.8 * (pt[0] - 15) + 0.6 * (pt[2] - 12);
    assert.ok(Math.abs(planeDist) < 1e-2, `off-plane residual ${planeDist} too large`);
  }
});

// ============================================================================
// 2. Circular 1D Tangent Curve (Torus x Plane in BOTH orders!)
// ============================================================================

test('#3764-3: circular 1D tangent curve (torus tangent to z=0 plane) classifies as tangent-curve in both surface orders', () => {
  const torus = makeCircularTorusBrep('tor_tan', 6, 2);
  const pl = makePlanarSurface('pl_tor', 0, 12);
  // Find the bottom torus face(s) touching z = 0
  const hitting = [];
  for (const face of torus.faces) {
    const resAB = solveUnifiedSSI(face.surface, pl, { step: 0.8, tolerance: 1e-4, grid: 16 }, { faceA: face });
    if (resAB.contactType !== 'disjoint') {
      hitting.push({ face, resAB });
    }
  }
  assert.ok(hitting.length >= 1, 'expected at least one torus face touching z=0');
  for (const { face, resAB } of hitting) {
    assert.equal(resAB.contactType, 'tangent-curve', `torus->plane must be tangent-curve, got ${resAB.contactType}`);
    assert.ok(resAB.branches.length >= 1, 'torus->plane must emit circular tangent branch');
    assert.ok(resAB.branches.every(b => b.isTangent));
    for (const b of resAB.branches) {
      for (const pt of b.chain.points) {
        const r = Math.hypot(pt[0], pt[1]);
        assert.ok(Math.abs(r - 6) < 0.05, `point radius ${r} must lie on circle R=6`);
        assert.ok(Math.abs(pt[2]) < 1e-2, `point z=${pt[2]} must lie on z=0`);
      }
    }

    // Symmetric order: (plane, torus) must ALSO return tangent-curve, never coincident-overlap!
    const resBA = solveUnifiedSSI(pl, face.surface, { step: 0.8, tolerance: 1e-4, grid: 16 }, { faceB: face });
    assert.equal(resBA.contactType, 'tangent-curve', `plane->torus must be tangent-curve, got ${resBA.contactType}`);
    assert.ok(resBA.branches.length >= 1);
    for (const b of resBA.branches) {
      for (const pt of b.chain.points) {
        const r = Math.hypot(pt[0], pt[1]);
        assert.ok(Math.abs(r - 6) < 0.05, `plane->torus point radius ${r} must lie on circle R=6`);
      }
    }
  }
});

// ============================================================================
// 3. Genuine 2D Coincident Overlap (Full, Sub-Patch, Slender 10:1 Strip)
// ============================================================================

test('#3764-4: genuine 2D coincident overlaps (partial sub-patch in both orders & 10:1 slender strip) classify as coincident-overlap', () => {
  const bigPlane = makePlanarSurface('big_pl', 0, 20, 20);
  const smallSubPatch = makePlanarSurface('sub_pl', 0, 4, 4, 3, -2);
  const resAB = solveUnifiedSSI(bigPlane, smallSubPatch, { step: 0.8, tolerance: 1e-4, grid: 16 });
  assert.equal(resAB.contactType, 'coincident-overlap');
  assert.ok(resAB.overlapSampleCount >= 4);

  const resBA = solveUnifiedSSI(smallSubPatch, bigPlane, { step: 0.8, tolerance: 1e-4, grid: 16 });
  assert.equal(resBA.contactType, 'coincident-overlap');
  assert.ok(resBA.overlapSampleCount >= 4);

  // 10:1 slender coincident strip (100 x 10 mm, Pillar 2)
  const slenderA = makePlanarSurface('slender_a', 5, 50, 5);
  const slenderB = makePlanarSurface('slender_b', 5, 50, 5);
  const resSlender = solveUnifiedSSI(slenderA, slenderB, { step: 1.0, tolerance: 1e-4, grid: 14 });
  assert.equal(resSlender.contactType, 'coincident-overlap');
  assert.ok(resSlender.overlapSampleCount >= 4);
});

// ============================================================================
// 4. Fallback normalCrossNorm Verification (Transverse 90-deg NEVER Tangent!)
// ============================================================================

test('#3764-5: 90-degree transverse intersection entering fallback (via low march budget) classifies as transverse, NEVER tangent-curve', () => {
  const horiz = makePlanarSurface('pl_h', 0, 10);
  // Vertical plane at x = 0: z in [-10, 10], y in [-10, 10]
  const vert = {
    kind: 'surface',
    id: 'pl_v',
    degreeU: 1,
    degreeV: 1,
    knotsU: [0, 0, 1, 1],
    knotsV: [0, 0, 1, 1],
    controlPoints: [
      [[0, -10, -10], [0, 10, -10]],
      [[0, -10, 10], [0, 10, 10]],
    ],
    weights: [[1, 1], [1, 1]],
  };
  // budget: 1 forces intersectPatches to hit step budget and drop into the fallback stage!
  const res = solveUnifiedSSI(horiz, vert, { step: 0.5, tolerance: 1e-4, grid: 16, budget: 1 });
  assert.equal(res.contactType, 'transverse', `90-deg fallback must be transverse, got ${res.contactType}`);
  assert.ok(res.branches.length >= 1);
  assert.ok(res.branches.every(b => b.isTangent === false), '90-deg transverse fallback branch must have isTangent=false');
  assert.equal(res.singularities.length, 0, '90-deg transverse fallback must NOT emit tangent-touch singularities');
  for (const pt of res.branches[0].chain.points) {
    assert.ok(Math.abs(pt[0]) < 1e-2 && Math.abs(pt[2]) < 1e-2, `point ${JSON.stringify(pt)} must lie on x=0, z=0`);
  }
});

test('#3764-6: 90-degree single-corner transverse touch does NOT classify as tangent-point or emit tangent-touch singularity', () => {
  // Horizontal square [0, 10] x [0, 10] at z = 0
  const horiz = {
    kind: 'surface', id: 'c_h', degreeU: 1, degreeV: 1,
    knotsU: [0, 0, 1, 1], knotsV: [0, 0, 1, 1],
    controlPoints: [[[0, 0, 0], [0, 10, 0]], [[10, 0, 0], [10, 10, 0]]],
    weights: [[1, 1], [1, 1]],
  };
  // Vertical square meeting horiz ONLY at single corner (10, 10, 0): x in [10, 20], y = 10, z in [0, 10]?
  // That touches along edge? No: x = 10, y in [10, 20], z in [0, 10] touches ONLY at (10, 10, 0)!
  const vertCorner = {
    kind: 'surface', id: 'c_v', degreeU: 1, degreeV: 1,
    knotsU: [0, 0, 1, 1], knotsV: [0, 0, 1, 1],
    controlPoints: [[[10, 10, 0], [10, 20, 0]], [[10, 10, 10], [10, 20, 10]]],
    weights: [[1, 1], [1, 1]],
  };
  const res = solveUnifiedSSI(horiz, vertCorner, { step: 0.5, tolerance: 1e-4, grid: 12 });
  assert.notEqual(res.contactType, 'tangent-point', '90-deg corner touch must NOT be classified as tangent-point');
  assert.equal(res.singularities.length, 0, '90-deg corner touch must NOT emit tangent-touch singularities');
});

// ============================================================================
// 5. Multi-Branch Splitting of Disconnected Tangent Ridges & Dimples
// ============================================================================

test('#3764-7: double parallel tangent ridges split into 2 separate branches without a bogus bridging jump', () => {
  const doubleRidge = makeDoubleRidgeSheet('dbl_ridge', 10, 10);
  const pl = makePlanarSurface('pl_dbl', 0, 12);
  const res = solveUnifiedSSI(doubleRidge, pl, { step: 0.8, tolerance: 1e-4, grid: 16 });
  assert.equal(res.contactType, 'tangent-curve');
  assert.equal(res.branches.length, 2, `expected 2 separate tangent branches, got ${res.branches.length}`);
  assert.ok(res.branches.every(b => b.isTangent === true));

  const meanXs = res.branches.map(b =>
    b.chain.points.reduce((s, p) => s + p[0], 0) / b.chain.points.length,
  ).sort((a, b) => a - b);
  assert.ok(Math.abs(meanXs[0] - (-5)) < 0.05, `left ridge mean x=${meanXs[0]} should be -5`);
  assert.ok(Math.abs(meanXs[1] - 5) < 0.05, `right ridge mean x=${meanXs[1]} should be +5`);

  // Verify no branch bridges across the 10 mm gap between ridges
  for (const b of res.branches) {
    const pts = b.chain.points;
    assert.ok(pts.length >= 10);
    for (let i = 1; i < pts.length; i++) {
      const jump = Math.hypot(
        pts[i][0] - pts[i - 1][0],
        pts[i][1] - pts[i - 1][1],
        pts[i][2] - pts[i - 1][2],
      );
      assert.ok(jump < 4.0, `bogus jump ${jump} mm inside single branch`);
    }
  }
});

test('#3764-8: two isolated tangent dimples stay 2 tangent-point singularities instead of a bogus bridge curve', () => {
  const dimples = makeDoubleDimpleSheet('dbl_dimple', 10);
  const pl = makePlanarSurface('pl_dimple', 0, 12);
  const res = solveUnifiedSSI(dimples, pl, { step: 0.8, tolerance: 1e-4, grid: 16 });
  assert.equal(res.contactType, 'tangent-point', `expected tangent-point, got ${res.contactType}`);
  assert.equal(res.branches.length, 0);
  assert.equal(res.singularities.length, 2, `expected 2 isolated tangent points, got ${res.singularities.length}`);
  const xs = res.singularities.map(s => s.point[0]).sort((a, b) => a - b);
  assert.ok(Math.abs(xs[0] - (-5)) < 0.05 && Math.abs(xs[1] - 5) < 0.05);
});

// ============================================================================
// 6. booleanTolerant Fallback Guards (AABB Coplanar Filter, INPUT Preservation, Flush Guard)
// ============================================================================

test('#3764-9: detectNearCoplanarShift ignores distant disjoint parallel planes and preserves real flush contact', () => {
  // Base A: box [0, 20] x [0, 20] x [0, 10] unioned with distant taller pillar [80, 100] x [0, 20] x [0, 10 + 2e-5]
  // Wait: even simpler, make an L-stepped prism A with a distant top face at z = 10 + 2e-5 via boolean union
  const leftBase = makeBox('left_base', 0, 0, 0, 20, 20, 10);
  const bridge = makeBox('bridge', 20, 0, 0, 80, 20, 5);
  const rightStep = makeBox('right_step', 80, 0, 0, 100, 20, 10 + 2e-5);
  const baseWithBridge = booleanTolerant(leftBase, bridge, 'union').brep;
  const steppedA = booleanTolerant(baseWithBridge, rightStep, 'union').brep;

  // Tool B sits EXACTLY flush on leftBase's z = 10 top face over [4, 16] x [4, 16] x [10, 20]
  // Its bottom face at z = 10 does NOT overlap rightStep's distant z = 10 + 2e-5 face at x in [80, 100]!
  const bossB = makeBox('boss_b', 4, 4, 10, 16, 16, 20);
  const res = booleanTolerant(steppedA, bossB, 'union');
  assert.equal(res.checkReport.valid, true);
  assert.equal(checkBrep(res.brep, { strict: true }).valid, true);
  assert.ok(
    !res.degeneraciesDetected.includes('near-coplanar-drift'),
    `distant non-overlapping parallel face must NOT trigger near-coplanar-drift (got ${JSON.stringify(res.degeneraciesDetected)})`,
  );
  const expectedVol = 20 * 20 * 10 + 60 * 20 * 5 + 20 * 20 * (10 + 2e-5) + 12 * 12 * 10;
  assert.ok(Math.abs(res.volumeMM3 - expectedVol) < 1e-1, `vol=${res.volumeMM3}, expected=${expectedVol}`);
});

test('#3764-10: booleanTolerant never swallows INPUT errors into coplanar or microEps fallbacks', () => {
  const box = makeBox('inp_box', 0, 0, 0, 10, 10, 10);
  const box2 = makeBox('inp_box2', 5, 0, 0, 15, 10, 10);
  // Invalid operation throws BrepError('INPUT') directly from booleanAnalytic — must NOT be swallowed
  assert.throws(
    () => booleanTolerant(box, box2, 'xor'),
    err => err instanceof BrepError && err.code === 'INPUT',
  );
  // Invalid edgeFitTolerance throws BrepError('INPUT') directly from booleanAnalytic — must NOT be swallowed
  assert.throws(
    () => booleanTolerant(box, box2, 'union', { edgeFitTolerance: 0 }),
    err => err instanceof BrepError && err.code === 'INPUT',
  );
  assert.throws(
    () => booleanTolerant(box, box2, 'union', { edgeFitTolerance: Number.NaN }),
    err => err instanceof BrepError && err.code === 'INPUT',
  );
  // Even when a near-coplanar drift IS present, INPUT error must STILL throw immediately without attempting Fallback 1/2
  const driftedBox2 = makeBox('inp_box_drifted', 10 - 1e-5, 0, 0, 20, 10, 10);
  assert.throws(
    () => booleanTolerant(box, driftedBox2, 'union', { edgeFitTolerance: -1e-3 }),
    err => err instanceof BrepError && err.code === 'INPUT',
  );
  // Non-finite options refuse with INPUT (Pillar 3)
  for (const bad of makeNonFiniteValues()) {
    assert.throws(
      () => booleanTolerant(box, box, 'union', { maxToleranceMM: bad }),
      err => err instanceof BrepError && err.code === 'INPUT',
    );
  }
  assert.throws(
    () => booleanTolerant(box, box, 'union', { equalDiameterEpsilonMM: -1 }),
    err => err instanceof BrepError && err.code === 'INPUT',
  );
  assert.throws(
    () => booleanTolerant(box, box, 'union', { nearCoplanarSnapMM: -1e-5 }),
    err => err instanceof BrepError && err.code === 'INPUT',
  );
});

test('#3764-11: non-tangent flush through-cut keeps true genus-1 through-hole without tangent-stabilized shift', () => {
  const plate = makeBox('plate', -15, -15, 0, 15, 15, 10);
  const cyl = analyticCylinder('bore', { radius: 5, height: 10, origin: [0, 0, 0], axis: [0, 0, 1] });
  const res = booleanTolerant(plate, cyl, 'difference');
  assert.equal(res.strategy, 'direct');
  assert.deepEqual(res.degeneraciesDetected, []);
  const strict = checkBrep(res.brep, { strict: true });
  assert.equal(strict.valid, true, `strict check failed: ${JSON.stringify(strict.issues)}`);
  assert.equal(strict.topology[0].genus, 1, 'flush through-cut must remain genus-1 through-hole (no thin membrane)');
  const expected = 30 * 30 * 10 - Math.PI * 25 * 10;
  assert.ok(Math.abs(res.volumeMM3 - expected) < 0.5, `vol=${res.volumeMM3}, expected=${expected}`);
});

test('#3764-12: solveUnifiedSSI refuses non-finite and non-positive options with BrepError INPUT (Pillar 3)', () => {
  const pA = makePlanarSurface('nf_a', 0, 5);
  const pB = makePlanarSurface('nf_b', 1, 5);
  for (const bad of makeNonFiniteValues()) {
    assert.throws(
      () => solveUnifiedSSI(pA, pB, { step: bad }),
      err => err instanceof BrepError && err.code === 'INPUT',
    );
    assert.throws(
      () => solveUnifiedSSI(pA, pB, { tolerance: bad }),
      err => err instanceof BrepError && err.code === 'INPUT',
    );
    assert.throws(
      () => solveUnifiedSSI(pA, pB, { tangentSinTolerance: bad }),
      err => err instanceof BrepError && err.code === 'INPUT',
    );
  }
  assert.throws(
    () => solveUnifiedSSI(pA, pB, { grid: 1 }),
    err => err instanceof BrepError && err.code === 'INPUT',
  );
});

test('#3764-13: full 360-degree non-isoparametric circular tangent ring (quartic NURBS x plane) returns closed tangent-curve', () => {
  // Exact degree-4x4 Bezier surface for z(x, y) = 4 * ((x^2 + y^2 - R^2) / R^2)^2 on [-span, span]^2
  // Touches z = 0 tangentially along the full circle x^2 + y^2 = R^2 (not aligned with any UV isoline!).
  const span = 8;
  const R = 5;
  const R2 = R * R;
  // Expand z(u, v) where x = span*(2u - 1), y = span*(2v - 1) via exact 2D Bernstein conversion from power basis:
  // x^2 = span^2 * (4u^2 - 4u + 1), same for y^2.
  // Let P(u) = (x^2 / R^2) = c0 + c1*u + c2*u^2; Q(v) = (y^2 / R^2) = c0 + c1*v + c2*v^2.
  // Then f(u, v) = 4 * (P(u) + Q(v) - 1)^2 = sum_{p=0..4, q=0..4} A[p][q] * u^p * v^q
  const s2 = (span * span) / R2;
  const pPoly = [s2, -4 * s2, 4 * s2]; // P(u)
  const qPoly = [s2, -4 * s2, 4 * s2]; // Q(v)
  // H(u, v) = P(u) + Q(v) - 1
  const H = Array.from({ length: 3 }, () => [0, 0, 0]);
  H[0][0] = pPoly[0] + qPoly[0] - 1;
  H[1][0] = pPoly[1];
  H[2][0] = pPoly[2];
  H[0][1] = qPoly[1];
  H[0][2] = qPoly[2];
  // A = 4 * H * H (degree 4x4)
  const A = Array.from({ length: 5 }, () => [0, 0, 0, 0, 0]);
  for (let p1 = 0; p1 <= 2; p1++) {
    for (let q1 = 0; q1 <= 2; q1++) {
      for (let p2 = 0; p2 <= 2; p2++) {
        for (let q2 = 0; q2 <= 2; q2++) {
          A[p1 + p2][q1 + q2] += 4 * H[p1][q1] * H[p2][q2];
        }
      }
    }
  }
  const binom = (n, k) => {
    let r = 1;
    for (let i = 1; i <= k; i++) r = (r * (n - i + 1)) / i;
    return r;
  };
  const controlPoints = [];
  for (let i = 0; i <= 4; i++) {
    const x = -span + (2 * span * i) / 4;
    const row = [];
    for (let j = 0; j <= 4; j++) {
      const y = -span + (2 * span * j) / 4;
      let z = 0;
      for (let p = 0; p <= i; p++) {
        const bp = binom(i, p) / binom(4, p);
        for (let q = 0; q <= j; q++) {
          z += A[p][q] * bp * (binom(j, q) / binom(4, q));
        }
      }
      row.push([x, y, z]);
    }
    controlPoints.push(row);
  }
  const ringSurface = {
    kind: 'surface',
    id: 'quartic_ring',
    degreeU: 4,
    degreeV: 4,
    knotsU: [0, 0, 0, 0, 0, 1, 1, 1, 1, 1],
    knotsV: [0, 0, 0, 0, 0, 1, 1, 1, 1, 1],
    controlPoints,
    weights: controlPoints.map(r => r.map(() => 1)),
  };
  const pl = makePlanarSurface('pl_ring', 0, 10);
  const res = solveUnifiedSSI(ringSurface, pl, { step: 0.8, tolerance: 1e-4, grid: 18 });
  assert.equal(res.contactType, 'tangent-curve', `expected tangent-curve, got ${res.contactType}`);
  assert.equal(res.overlapSampleCount, 0);
  assert.equal(res.branches.length, 1, `expected 1 closed circular branch, got ${res.branches.length}`);
  assert.equal(res.branches[0].isTangent, true);
  assert.equal(res.branches[0].closed, true, '360-degree tangent ring must be detected as closed');
  assert.ok(res.branches[0].chain.points.length >= 16);
  for (const pt of res.branches[0].chain.points) {
    const r = Math.hypot(pt[0], pt[1]);
    assert.ok(Math.abs(r - R) < 0.05, `ring point radius ${r} must lie on R=${R}`);
    assert.ok(Math.abs(pt[2]) < 1e-2, `ring point z=${pt[2]} must lie on z=0`);
  }
});
