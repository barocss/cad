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
import { makeNonFiniteValues, makeSlenderRect2D } from './helpers/adversarial-fixtures.mjs';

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

test('#5210: fairSurface descends 4th-order biharmonic + twist gradient without increasing bending energy on quadratic Class-A domes', () => {
  // Constant-curvature quadratic Class-A dome z = 100 - 0.02*(x^2 + y^2) over [-30, 30]^2 (both centered and off-origin tilted)
  for (const offset of [[0, 0, 0], [2400, -1750, 900]]) {
    const dome = makeBicubicPatch('quad_dome', (u, v) => {
      const x = -30 + 60 * u;
      const y = -30 + 60 * v;
      const z = 100 - 0.02 * (x * x + y * y);
      return [offset[0] + x, offset[1] + y + 0.15 * z, offset[2] + z - 0.15 * y];
    }, 7, 7);

    const g1 = fairSurface(dome, {
      preserveContinuity: 'G1',
      fidelityWeight: 0,
      iterations: 80,
    });
    assert.ok(
      g1.energyAfter <= g1.energyBefore + 1e-9,
      `quadratic dome G1 fairing must never increase discreteBendingEnergy: ${g1.energyBefore} -> ${g1.energyAfter}`,
    );
    assert.ok(
      g1.maxDisplacementMM < 1e-9,
      `already-fair quadratic dome must stay stationary under biharmonic G1 fairing, moved ${g1.maxDisplacementMM} mm`,
    );

    // G0 and G2 boundary locks also strictly preserve energyAfter <= energyBefore
    for (const mode of ['G0', 'G2']) {
      const res = fairSurface(dome, { preserveContinuity: mode, fidelityWeight: 0, iterations: 40 });
      assert.ok(res.energyAfter <= res.energyBefore + 1e-9, `${mode} fairing increased energy: ${res.energyBefore} -> ${res.energyAfter}`);
    }
  }

  // High-aspect 10:1 slender patch (makeSlenderRect2D) with mixed twist ripple decreases energy monotonically
  const slender = makeSlenderRect2D(120, 12);
  const wSpan = slender[1][0] - slender[0][0];
  const hSpan = slender[2][1] - slender[1][1];
  const twistedSlender = makeBicubicPatch('slender_twist', (u, v) => {
    const x = wSpan * u;
    const y = hSpan * v;
    const noise = ((Math.round(u * 6) + Math.round(v * 6)) % 2 === 0 ? 1 : -1) * (u > 0.2 && u < 0.8 && v > 0.2 && v < 0.8 ? 1.8 : 0);
    return [x, y, 0.01 * x * y + noise];
  }, 7, 7);
  const slenderRes = fairSurface(twistedSlender, { preserveContinuity: 'G1', fidelityWeight: 0, stepFactor: 0.45, iterations: 50 });
  assert.ok(slenderRes.energyAfter < slenderRes.energyBefore * 0.25, `expected strong biharmonic damping on 10:1 checkerboard twist, got ${slenderRes.energyReductionPct}%`);
});

test('#5210: sampleCurvatureComb and evaluateZebraField handle C1/C0 interior multi-knots cleanly and validate options', () => {
  // 1. Valid C1-continuous two-span cubic B-spline with multiplicity-2 interior knot at t = 0.5
  const c1Curve = {
    kind: 'curve',
    id: 'c1_multispan',
    degree: 3,
    knots: [0, 0, 0, 0, 0.5, 0.5, 1, 1, 1, 1],
    controlPoints: [
      [0, 0, 0],
      [10, 12, 0],
      [20, 12, 0],
      [30, 0, 0],
      [40, -12, 0],
      [50, 0, 0],
    ],
    weights: [1, 1, 1, 1, 1, 1],
  };
  // Default samples = 41 lands directly on t = 0.5 at index i = 20!
  const comb = sampleCurvatureComb(c1Curve);
  assert.equal(comb.samples.length, 41);
  assert.equal(comb.samples[20].t, 0.5);
  assert.ok(comb.samples.every(s => Number.isFinite(s.curvaturePerMM) && s.combTip.every(Number.isFinite)));
  assert.ok(comb.inflectionCount >= 1);

  // 2. Rational quadratic 4-span circle (R = 20, interior multiplicity-2 knots at 0.25, 0.5, 0.75 -> C1 parametric, G^inf geometric)
  const w = Math.SQRT1_2;
  const R = 20;
  const ratCircle = {
    kind: 'curve',
    id: 'rat_circle',
    degree: 2,
    knots: [0, 0, 0, 0.25, 0.25, 0.5, 0.5, 0.75, 0.75, 1, 1, 1],
    controlPoints: [
      [R, 0, 0], [R, R, 0], [0, R, 0], [-R, R, 0], [-R, 0, 0], [-R, -R, 0], [0, -R, 0], [R, -R, 0], [R, 0, 0],
    ],
    weights: [1, w, 1, w, 1, w, 1, w, 1],
  };
  const circleComb = sampleCurvatureComb(ratCircle, { samples: 41, combScale: 8 });
  for (const s of circleComb.samples) {
    assert.ok(Math.abs(s.curvaturePerMM - 1 / R) < 1e-8, `expected exact 1/20 curvature at t=${s.t}, got ${s.curvaturePerMM}`);
  }

  // 3. Valid C1-continuous bicubic multi-span surface with multiplicity-2 interior knots in both U and V at 0.5
  const c1Knots = [0, 0, 0, 0, 0.5, 0.5, 1, 1, 1, 1];
  const c1Surf = {
    kind: 'surface',
    id: 'c1_surf',
    degreeU: 3,
    degreeV: 3,
    knotsU: c1Knots,
    knotsV: c1Knots,
    controlPoints: Array.from({ length: 6 }, (_, i) =>
      Array.from({ length: 6 }, (_, j) => {
        const u = i / 5, v = j / 5;
        return [50 * u, 40 * v, 6 * Math.sin(Math.PI * u) * Math.cos(0.5 * Math.PI * v)];
      }),
    ),
    weights: Array.from({ length: 6 }, () => new Array(6).fill(1)),
  };
  // samplesU = 17, samplesV = 17 lands directly on u = 0.5 (i = 8) and v = 0.5 (j = 8)!
  const zebra = evaluateZebraField(c1Surf, { samplesU: 17, samplesV: 17, stripeCount: 10 });
  assert.equal(zebra.samples.length, 289);
  assert.ok(zebra.samples.every(s => Number.isFinite(s.stripePhase) && Number.isFinite(s.meanCurvaturePerMM)));
  assert.ok(zebra.bendingEnergy > 0);

  // 4. Admission guards against non-finite & non-positive combScale, stripeCount, stepFactor, fidelityWeight, viewDirection, stripeAxis
  for (const bad of makeNonFiniteValues()) {
    assert.throws(() => sampleCurvatureComb(c1Curve, { combScale: bad }), /combScale/);
    assert.throws(() => evaluateZebraField(c1Surf, { stripeCount: bad }), /stripeCount/);
    assert.throws(() => fairSurface(c1Surf, { stepFactor: bad }), /stepFactor/);
    if (!Number.isFinite(bad) || bad < 0) {
      assert.throws(() => fairSurface(c1Surf, { fidelityWeight: bad }), /fidelityWeight/);
    }
  }
  assert.throws(() => evaluateZebraField(c1Surf, { viewDirection: [0, 0, 0] }), /viewDirection/);
  assert.throws(() => evaluateZebraField(c1Surf, { stripeAxis: [0, NaN, 1] }), /stripeAxis/);
});

test('#5210: matchSurfaceBoundary reaches G2 and G3 across fan/trapezoidal non-orthogonal sheared patches', () => {
  // Exact fan-shaped patch with nonzero mixed twist S_uv = [40, 0, 0] and variable cross-seam speed (50 -> 85.44)
  const fanRef = makeBicubicPatch('fan_ref', (u, v) => [
    u * (40 + 40 * v),
    60 * v,
    15 * u * u + 10 * v * v,
  ], 4, 4);

  // Displaced rectangular target patch with uniform cross-seam leg length 40 (previously failed with 'got G0'!)
  const rectTgt = makeBicubicPatch('rect_tgt', (u, v) => [
    45 + 40 * u,
    60 * v,
    12 + 8 * u - 4 * u * u + 5 * v,
  ], 5, 4);

  const g2 = matchSurfaceBoundary(fanRef, rectTgt, {
    refEdge: 'u1',
    targetEdge: 'u0',
    continuity: 'G2',
  });
  assert.ok(
    g2.continuityAfter.achievedOrder === 'G2' || g2.continuityAfter.achievedOrder === 'G3',
    `expected G2+ on fan patch, got ${g2.continuityAfter.achievedOrder}`,
  );
  assert.equal(g2.continuityAfter.opposedPatchSides, true);
  assert.ok(g2.continuityAfter.maxPositionGapMM < 1e-9);
  assert.ok(g2.continuityAfter.maxNormalAngleDeg < 1e-5, `normal angle=${g2.continuityAfter.maxNormalAngleDeg}`);
  assert.ok(g2.continuityAfter.maxNormalCurvatureDiffPerMM < 1e-6, `dKn=${g2.continuityAfter.maxNormalCurvatureDiffPerMM}`);

  const g3 = matchSurfaceBoundary(fanRef, rectTgt, {
    refEdge: 'u1',
    targetEdge: 'u0',
    continuity: 'G3',
  });
  assert.equal(g3.continuityAfter.achievedOrder, 'G3');
  assert.ok(g3.continuityAfter.maxCurvatureDerivativeDiffPerMM2 < 1e-4);

  // Cross-axis reversed pairing: refEdge 'u1' matched to targetEdge 'v1' with reverseTarget: true and explicit tangentScale
  const crossTgt = makeBicubicPatch('cross_tgt', (u, v) => [
    45 + 35 * (1 - v),
    60 * (1 - u),
    10 + 6 * v + 3 * u,
  ], 4, 5);
  const crossG2 = matchSurfaceBoundary(fanRef, crossTgt, {
    refEdge: 'u1',
    targetEdge: 'v1',
    reverseTarget: true,
    tangentScale: 0.75,
    continuity: 'G2',
  });
  assert.ok(crossG2.continuityAfter.achievedOrder === 'G2' || crossG2.continuityAfter.achievedOrder === 'G3');
  assert.equal(crossG2.continuityAfter.opposedPatchSides, true);
  assert.ok(crossG2.continuityAfter.maxNormalAngleDeg < 1e-5);
  assert.ok(crossG2.continuityAfter.maxNormalCurvatureDiffPerMM < 1e-6);

  for (const badScale of makeNonFiniteValues()) {
    assert.throws(
      () => matchSurfaceBoundary(fanRef, rectTgt, { refEdge: 'u1', targetEdge: 'u0', continuity: 'G1', tangentScale: badScale }),
      /tangentScale/,
    );
  }
});
