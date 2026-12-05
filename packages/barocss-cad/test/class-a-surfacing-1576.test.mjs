// #1576: Class-A Surfacing — G2/G3 Curve & Surface Continuity Analysis, Beta-Constraint Matching,
// Curvature Comb, Zebra Highlight Diagnostics, and Energy-Minimizing Surface Fairing tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeCurveContinuity,
  matchCurveContinuity,
  analyzeSurfaceContinuity,
  matchSurfaceBoundary,
  sampleCurvatureComb,
  evaluateZebraField,
  fairSurface,
} from '../dist/index.js';

function makeCubicBezierCurve(id, pts) {
  return {
    kind: 'curve',
    id,
    degree: 3,
    knots: [0, 0, 0, 0, 1, 1, 1, 1],
    controlPoints: pts,
    weights: [1, 1, 1, 1],
  };
}

function makeBicubicPatch(id, fn, nU = 4, nV = 4) {
  const clampedKnots = (n, deg) => {
    const internal = n - deg - 1;
    const k = [];
    for (let i = 0; i <= deg; i++) k.push(0);
    for (let i = 1; i <= internal; i++) k.push(i / (internal + 1));
    for (let i = 0; i <= deg; i++) k.push(1);
    return k;
  };
  const controlPoints = Array.from({ length: nU }, (_, i) =>
    Array.from({ length: nV }, (_, j) => fn(i / (nU - 1), j / (nV - 1))),
  );
  const weights = Array.from({ length: nU }, () => new Array(nV).fill(1));
  return {
    kind: 'surface',
    id,
    degreeU: 3,
    degreeV: 3,
    knotsU: clampedKnots(nU, 3),
    knotsV: clampedKnots(nV, 3),
    controlPoints,
    weights,
  };
}

test('#1576 matchCurveContinuity upgrades discontinuous cubic curves to exact G1, G2, and G3 continuity', () => {
  const ref = makeCubicBezierCurve('ref', [
    [0, 0, 0],
    [10, 4, 0],
    [20, 6, 2],
    [30, 2, 0],
  ]);
  const roughTarget = makeCubicBezierCurve('tgt', [
    [32, 3, 1],
    [40, 8, -2],
    [52, 5, 3],
    [65, 0, 0],
  ]);

  const g1 = matchCurveContinuity(ref, roughTarget, { continuity: 'G1' });
  assert.equal(g1.continuityBefore.achievedOrder, 'discontinuous');
  assert.ok(g1.continuityAfter.positionGapMM < 1e-10);
  assert.ok(g1.continuityAfter.tangentAngleDeg < 1e-6);
  assert.ok(g1.continuityAfter.achievedOrder === 'G1' || g1.continuityAfter.achievedOrder === 'G2' || g1.continuityAfter.achievedOrder === 'G3');

  const g2 = matchCurveContinuity(ref, roughTarget, { continuity: 'G2' });
  assert.ok(g2.continuityAfter.positionGapMM < 1e-10);
  assert.ok(g2.continuityAfter.tangentAngleDeg < 1e-6);
  assert.ok(g2.continuityAfter.curvatureVectorDiffPerMM < 1e-9, `G2 curv diff=${g2.continuityAfter.curvatureVectorDiffPerMM}`);

  // Degree-4 target curve has 5 poles (P0..P3 constrained by G3, P4 free for endpoint!)
  const quarticTarget = {
    kind: 'curve',
    id: 'tgt4',
    degree: 4,
    knots: [0, 0, 0, 0, 0, 1, 1, 1, 1, 1],
    controlPoints: [
      [32, 3, 1],
      [38, 6, -1],
      [46, 8, 2],
      [56, 3, 1],
      [65, 0, 0],
    ],
    weights: [1, 1, 1, 1, 1],
  };
  const g3 = matchCurveContinuity(ref, quarticTarget, { continuity: 'G3' });
  assert.equal(g3.continuityAfter.achievedOrder, 'G3');
  assert.ok(g3.continuityAfter.positionGapMM < 1e-10);
  assert.ok(g3.continuityAfter.tangentAngleDeg < 1e-6);
  assert.ok(g3.continuityAfter.curvatureVectorDiffPerMM < 1e-9);
  assert.ok(g3.continuityAfter.curvatureDerivativeDiffPerMM2 < 1e-8, `G3 dKappa/ds diff=${g3.continuityAfter.curvatureDerivativeDiffPerMM2}`);
  // Independent endpoint P4 preserved verbatim
  assert.deepEqual(g3.curve.controlPoints[4], [65, 0, 0]);
});

test('#1576 matchSurfaceBoundary upgrades two bicubic Class-A hood patches to G2 and G3 continuity', () => {
  // Left patch: x in [0, 40], y in [0, 30], gentle dome z = 6 * sin(pi * u / 2) * (1 - 0.3 * (v - 0.5)^2)
  const surfA = makeBicubicPatch('hood_L', (u, v) => [
    40 * u,
    30 * v,
    6 * Math.sin(0.5 * Math.PI * u) * (1 - 0.4 * (v - 0.5) * (v - 0.5)),
  ]);
  // Right patch starts displaced and kinked across u = 0
  const surfB = makeBicubicPatch('hood_R', (u, v) => [
    42 + 40 * u,
    30 * v,
    4 + 5 * (1 - u) - 3 * u * u + 0.5 * Math.sin(Math.PI * v),
  ], 5, 4);

  const before = analyzeSurfaceContinuity(surfA, surfB, { edgeA: 'u1', edgeB: 'u0' });
  assert.equal(before.achievedOrder, 'discontinuous');
  assert.ok(before.maxPositionGapMM > 1.0);

  const matchedG2 = matchSurfaceBoundary(surfA, surfB, {
    refEdge: 'u1',
    targetEdge: 'u0',
    continuity: 'G2',
  });
  assert.ok(
    matchedG2.continuityAfter.achievedOrder === 'G2' || matchedG2.continuityAfter.achievedOrder === 'G3',
    `expected G2+, got ${matchedG2.continuityAfter.achievedOrder} (gap=${matchedG2.continuityAfter.maxPositionGapMM}, ang=${matchedG2.continuityAfter.maxNormalAngleDeg}, dKn=${matchedG2.continuityAfter.maxNormalCurvatureDiffPerMM})`,
  );
  assert.ok(matchedG2.continuityAfter.maxPositionGapMM < 1e-9);
  assert.ok(matchedG2.continuityAfter.maxNormalAngleDeg < 1e-4);
  assert.ok(matchedG2.continuityAfter.maxNormalCurvatureDiffPerMM < 1e-5);

  const matchedG3 = matchSurfaceBoundary(surfA, surfB, {
    refEdge: 'u1',
    targetEdge: 'u0',
    continuity: 'G3',
  });
  assert.equal(
    matchedG3.continuityAfter.achievedOrder,
    'G3',
    `G3 dKn/ds=${matchedG3.continuityAfter.maxCurvatureDerivativeDiffPerMM2}`,
  );
  assert.ok(matchedG3.continuityAfter.maxCurvatureDerivativeDiffPerMM2 < 1e-3);
});

test('#1576 sampleCurvatureComb detects S-curve inflection and evaluateZebraField computes reflection bands & energy', () => {
  // S-shaped planar cubic Bezier has exactly 1 inflection point
  const sCurve = makeCubicBezierCurve('s_curve', [
    [0, 0, 0],
    [10, 15, 0],
    [20, -15, 0],
    [30, 0, 0],
  ]);
  const comb = sampleCurvatureComb(sCurve, { samples: 51, combScale: 5 });
  assert.equal(comb.samples.length, 51);
  assert.equal(comb.inflectionCount, 1, `expected 1 inflection on S-curve, got ${comb.inflectionCount}`);
  assert.ok(comb.maxCurvaturePerMM > 0.01);
  assert.ok(comb.bendingEnergy > 0);

  const dome = makeBicubicPatch('dome', (u, v) => [
    40 * u,
    40 * v,
    8 * Math.sin(Math.PI * u) * Math.sin(Math.PI * v),
  ]);
  const zebra = evaluateZebraField(dome, { samplesU: 10, samplesV: 10, stripeCount: 8 });
  assert.equal(zebra.samples.length, 100);
  assert.ok(zebra.maxMeanCurvaturePerMM > 0);
  assert.ok(zebra.maxAbsGaussianCurvaturePerMM2 > 0);
  assert.ok(zebra.bendingEnergy > 0);
  // Both light and dark zebra reflection bands appear on a curved dome
  assert.ok(zebra.samples.some(s => s.isLightBand) && zebra.samples.some(s => !s.isLightBand));
});

test('#1576 fairSurface reduces bending energy of noisy surface while strictly preserving G1 boundary rings', () => {
  // 7x7 bicubic B-spline surface with an interior bump/ripple at (3,3)
  const bumpy = makeBicubicPatch('bumpy', (u, v) => {
    const baseZ = 4 * Math.sin(Math.PI * u) * Math.sin(Math.PI * v);
    const ripple = (Math.abs(u - 0.5) < 0.1 && Math.abs(v - 0.5) < 0.1) ? 3.5 : 0;
    return [60 * u, 60 * v, baseZ + ripple];
  }, 7, 7);

  const res = fairSurface(bumpy, {
    iterations: 25,
    stepFactor: 0.25,
    fidelityWeight: 0.02,
    preserveContinuity: 'G1',
  });

  assert.ok(res.energyAfter < res.energyBefore, `energy ${res.energyAfter} < ${res.energyBefore}`);
  assert.ok(res.energyReductionPct > 15, `expected > 15% energy reduction, got ${res.energyReductionPct.toFixed(1)}%`);
  assert.ok(res.maxDisplacementMM > 0.5);

  // Verify outer 2 control-point rings (G1 boundary) are bit-identical!
  for (let i = 0; i < 7; i++) {
    for (let j = 0; j < 7; j++) {
      if (i < 2 || i >= 5 || j < 2 || j >= 5) {
        assert.deepEqual(res.surface.controlPoints[i][j], bumpy.controlPoints[i][j]);
      }
    }
  }
});

test('#1576 refuses equal pole counts with different along-seam knot distributions', () => {
  const ref = makeBicubicPatch('reference', (u, v) => [40 * u, 30 * v, 3 * v * v], 4, 5);
  const target = makeBicubicPatch('target', (u, v) => [42 + 40 * u, 30 * v, 5 + v * v], 4, 5);
  const bad = { ...target, knotsV: [0, 0, 0, 0, 0.2, 1, 1, 1, 1] };
  const snap = JSON.stringify(bad);
  assert.throws(() => matchSurfaceBoundary(ref, bad, { refEdge: 'u1', targetEdge: 'u0', continuity: 'G0' }), /boundary knot basis/);
  assert.equal(JSON.stringify(bad), snap);
  const shifted = { ...target, knotsV: target.knotsV.map(k => 5 + 3 * k) };
  const good = matchSurfaceBoundary(ref, shifted, { refEdge: 'u1', targetEdge: 'u0', continuity: 'G0' });
  assert.ok(good.continuityAfter.maxPositionGapMM < 1e-9);
});

test('#1576 aligns normalized knots in the reversed boundary direction', () => {
  const ref = { ...makeBicubicPatch('a', (u, v) => [40 * u, 30 * v, 3 * v * v], 4, 5), knotsV: [0,0,0,0,0.2,1,1,1,1] };
  const target = { ...makeBicubicPatch('b', (u, v) => [42 + 40 * u, 30 * (1 - v), 2 + v], 4, 5), knotsV: [2,2,2,2,6,7,7,7,7] };
  const report = matchSurfaceBoundary(ref, target, { refEdge:'u1',targetEdge:'u0',reverseTarget:true,continuity:'G0' });
  assert.ok(report.continuityAfter.maxPositionGapMM < 1e-9);
  assert.throws(() => matchSurfaceBoundary(ref, target, { refEdge:'u1',targetEdge:'u0',continuity:'G0' }), /boundary knot basis/);
});

test('#1576 rejects non-finite diagnostics and never rates a zero-speed endpoint G1+', () => {
  const a = makeCubicBezierCurve('a', [[-1,0,0],[0,0,0],[0,0,0],[0,0,0]]);
  const b = makeCubicBezierCurve('b', [[0,0,0],[0,0,0],[0,0,0],[1,0,0]]);
  assert.equal(analyzeCurveContinuity(a,b).achievedOrder, 'G0');
  const patch = makeBicubicPatch('s', (u,v) => [10*u,10*v,0]);
  assert.throws(() => analyzeSurfaceContinuity(patch,patch,{edgeA:'u0', edgeB:'u0', samples:NaN}), /seam sample count/);
  assert.throws(() => analyzeCurveContinuity(a,b,{tolerances:{positionTolMM:NaN}}), /tolerances/);
  assert.throws(() => fairSurface(patch,{iterations:Infinity}), /fairing iteration count/);
  const rational = {...patch, weights:patch.weights.map((row,i)=>row.map((w,j)=>i===3&&j===1?2:w))};
  assert.throws(() => matchSurfaceBoundary(rational,patch,{refEdge:'u1',targetEdge:'u0',continuity:'G0'}), /non-rational reference and target/);
});

test('#1576 coincident patches on the same side of a seam are not a smooth join', () => {
  const left = makeBicubicPatch('left', (u,v) => [40*u,30*v,0]);
  const duplicate = makeBicubicPatch('duplicate', (u,v) => [40*u,30*v,0]);
  const trueRight = makeBicubicPatch('right', (u,v) => [40+40*u,30*v,0]);
  const overlap = analyzeSurfaceContinuity(left,duplicate,{edgeA:'u1',edgeB:'u1'});
  assert.ok(overlap.maxPositionGapMM<1e-9);
  assert.equal(overlap.achievedOrder,'G0');
  assert.equal(overlap.opposedPatchSides,false);
  const valid = analyzeSurfaceContinuity(left,trueRight,{edgeA:'u1',edgeB:'u0'});
  assert.equal(valid.achievedOrder,'G3');
  assert.equal(valid.opposedPatchSides,true);
});
