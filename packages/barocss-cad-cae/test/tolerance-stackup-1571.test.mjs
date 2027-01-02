// #1571: 3D Tolerance Stack-Up & Statistical Process Capability (Worst-Case, RSS, Monte Carlo, Cp/Cpk) tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalCdf,
  computeProcessCapability,
  analyzeToleranceStackUp1D,
  analyzeToleranceStackUp3D,
  analyzeKinematicChainStackUp3D,
  optimizeToleranceAllocation,
  renderToleranceHistogramSvg,
} from '../src/index.ts';

test('#1571 1D stack-up computes exact Worst-Case, RSS, Modified RSS, and Pareto contributor ranking', () => {
  // Housing bore (50.0 ±0.10) minus shaft + two washers (20.0 ±0.05, 14.5 ±0.03, 14.5 ±0.03)
  // Nominal gap = 50 - (20 + 14.5 + 14.5) = 1.00 mm
  const res = analyzeToleranceStackUp1D(
    [
      { id: 'housing', nominal: 50.0, plusTol: 0.10, minusTol: 0.10, sensitivity: +1 },
      { id: 'shaft', nominal: 20.0, plusTol: 0.05, minusTol: 0.05, sensitivity: -1 },
      { id: 'washerA', nominal: 14.5, plusTol: 0.03, minusTol: 0.03, sensitivity: -1 },
      { id: 'washerB', nominal: 14.5, plusTol: 0.03, minusTol: 0.03, sensitivity: -1 },
    ],
    {
      spec: { lsl: 0.70, usl: 1.30 },
      samples: 20_000,
      seed: 42,
    },
  );

  assert.ok(Math.abs(res.nominal - 1.0) < 1e-12);
  assert.ok(Math.abs(res.worstCase.halfBand - 0.21) < 1e-12);
  assert.ok(Math.abs(res.worstCase.min - 0.79) < 1e-12);
  assert.ok(Math.abs(res.worstCase.max - 1.21) < 1e-12);
  assert.equal(res.worstCase.passesSpec, true);
  assert.equal(res.worstCase.coverage, 'exact-linear');

  // RSS 3-sigma half-band = sqrt(0.10^2 + 0.05^2 + 0.03^2 + 0.03^2) = sqrt(0.0143) ≈ 0.1195826
  const expectedRss = Math.sqrt(0.10 ** 2 + 0.05 ** 2 + 0.03 ** 2 + 0.03 ** 2);
  assert.ok(Math.abs(res.rss.threeSigmaHalfBand - expectedRss) < 1e-9);
  assert.ok(Math.abs(res.rss.modifiedHalfBand - 1.5 * expectedRss) < 1e-9);

  // Cp = (1.30 - 0.70) / (2 * expectedRss) ≈ 2.5087
  assert.ok(res.rss.capability.cp !== null && Math.abs(res.rss.capability.cp - 0.60 / (2 * expectedRss)) < 1e-6);
  assert.ok(res.rss.capability.cpk !== null && Math.abs(res.rss.capability.cpk - res.rss.capability.cp) < 1e-6);
  assert.equal(res.rss.capability.passesSpec, true);

  // Pareto ranking: housing (0.10^2 / 0.0143 ≈ 69.93%) must be #1 contributor
  assert.equal(res.contributors[0].id, 'housing');
  assert.ok(Math.abs(res.contributors[0].percentContribution - (0.01 / 0.0143) * 100) < 1e-6);
  const pctSum = res.contributors.reduce((s, c) => s + c.percentContribution, 0);
  assert.ok(Math.abs(pctSum - 100) < 1e-9);

  // Monte Carlo agrees closely with analytical mean and sigma
  assert.ok(res.monteCarlo !== null);
  assert.equal(res.monteCarlo.sampleCount, 20_000);
  assert.ok(Math.abs(res.monteCarlo.mean - 1.0) < 0.005);
  assert.ok(Math.abs(res.monteCarlo.stdDev - res.rss.sigma) < 0.003);
  assert.ok(res.monteCarlo.empiricalYieldRate > 0.999);
});

test('#1571 asymmetric tolerances and mean shift produce accurate Cpk < Cp and DPMO', () => {
  const cap = computeProcessCapability(10.06, 0.02, { lsl: 9.90, usl: 10.10 });
  // Cp = 0.20 / (6 * 0.02) = 1.6667, Cpu = (10.10 - 10.06) / 0.06 = 0.6667 (2 sigma)
  assert.ok(cap.cp !== null && Math.abs(cap.cp - 1.6666667) < 1e-5);
  assert.ok(cap.cpk !== null && Math.abs(cap.cpk - 0.6666667) < 1e-5);
  assert.equal(cap.passesSpec, false);
  // Tail beyond +2 sigma is ~2.275% -> ~22,750 PPM
  assert.ok(Math.abs(cap.outOfSpecHighRate - (1 - normalCdf(2))) < 1e-6);
  assert.ok(cap.defectRatePPM > 20_000 && cap.defectRatePPM < 25_000);
});

test('#1571 3D nonlinear stack-up computes central-difference Jacobian sensitivities and seeded Monte Carlo', () => {
  // Right triangle hypotenuse: L = sqrt(a^2 + b^2), a = 30 ±0.3, b = 40 ±0.4 -> nominal = 50
  // Exact partials: dL/da = 30/50 = 0.6, dL/db = 40/50 = 0.8
  const res = analyzeToleranceStackUp3D(
    [
      { id: 'a', nominal: 30, plusTol: 0.3, minusTol: 0.3 },
      { id: 'b', nominal: 40, plusTol: 0.4, minusTol: 0.4 },
    ],
    v => Math.hypot(v.a, v.b),
    { spec: { lsl: 49.5, usl: 50.5 }, samples: 10_000, seed: 12345 },
  );

  assert.ok(Math.abs(res.nominal - 50) < 1e-12);
  const bReport = res.contributors.find(c => c.id === 'b');
  const aReport = res.contributors.find(c => c.id === 'a');
  assert.ok(Math.abs(aReport.sensitivity - 0.6) < 1e-6);
  assert.ok(Math.abs(bReport.sensitivity - 0.8) < 1e-6);
  assert.equal(res.contributors[0].id, 'b', 'b dominates variance (0.8*0.4 > 0.6*0.3)');

  // Exact worst-case: sqrt(30.3^2 + 40.4^2) = 50.5, sqrt(29.7^2 + 39.6^2) = 49.5
  assert.ok(Math.abs(res.worstCase.max - 50.5) < 1e-9);
  assert.ok(Math.abs(res.worstCase.min - 49.5) < 1e-9);
  assert.equal(res.worstCase.passesSpec, null);
  assert.equal(res.worstCase.coverage, 'sampled-nonlinear');

  // Determinism check: re-running with same seed produces bit-identical Monte Carlo mean
  const res2 = analyzeToleranceStackUp3D(
    [
      { id: 'a', nominal: 30, plusTol: 0.3, minusTol: 0.3 },
      { id: 'b', nominal: 40, plusTol: 0.4, minusTol: 0.4 },
    ],
    v => Math.hypot(v.a, v.b),
    { spec: { lsl: 49.5, usl: 50.5 }, samples: 10_000, seed: 12345 },
  );
  assert.equal(res.monteCarlo.mean, res2.monteCarlo.mean);
  assert.equal(res.monteCarlo.stdDev, res2.monteCarlo.stdDev);
});

test('#1571 3D kinematic chain stack-up captures angular tilt lever-arm amplification', () => {
  // Base bracket with a 0.005 rad (±0.286°) angular tilt tolerance on Y-axis, followed by a 100 mm arm along +X.
  // Vertical Z-deflection at tip due to Y-rotation ry is -100 * sin(ry) ≈ -100 * ry -> sensitivity ≈ -100 mm/rad!
  const res = analyzeKinematicChainStackUp3D(
    {
      links: [
        {
          id: 'base',
          translation: [0, 0, 10],
          translationTol: { z: [0.05, 0.05] },
          rotationTolRad: { y: [0.005, 0.005] },
        },
        {
          id: 'arm',
          translation: [100, 0, 0],
          translationTol: { z: [0.05, 0.05] },
        },
      ],
      measureAxis: [0, 0, 1],
    },
    { spec: { lsl: 9.2, usl: 10.8 }, samples: 10_000, seed: 99 },
  );

  assert.ok(Math.abs(res.nominal - 10.0) < 1e-12);
  // Angular tilt lever arm (±0.5 mm) must completely dominate the ±0.05 mm linear Z tolerances (> 95% of variance)
  assert.equal(res.contributors[0].id, 'base.ry');
  assert.ok(Math.abs(Math.abs(res.contributors[0].sensitivity) - 100) < 1e-3);
  assert.ok(res.contributors[0].percentContribution > 95);
  assert.ok(res.worstCase.halfBand > 0.59 && res.worstCase.halfBand < 0.61);
});

test('#1571 uniform and triangular distributions scale variance accurately vs normal', () => {
  const halfTol = 0.30;
  const norm = analyzeToleranceStackUp1D(
    [{ id: 'd', nominal: 10, plusTol: halfTol, minusTol: halfTol, distribution: 'normal' }],
    { samples: 15_000, seed: 7 },
  );
  const tri = analyzeToleranceStackUp1D(
    [{ id: 'd', nominal: 10, plusTol: halfTol, minusTol: halfTol, distribution: 'triangular' }],
    { samples: 15_000, seed: 7 },
  );
  const unif = analyzeToleranceStackUp1D(
    [{ id: 'd', nominal: 10, plusTol: halfTol, minusTol: halfTol, distribution: 'uniform' }],
    { samples: 15_000, seed: 7 },
  );

  // sigma_normal (t/3) < sigma_triangular (t/sqrt(6)) < sigma_uniform (t/sqrt(3))
  assert.ok(norm.rss.sigma < tri.rss.sigma && tri.rss.sigma < unif.rss.sigma);
  assert.ok(Math.abs(unif.monteCarlo.stdDev - halfTol / Math.sqrt(3)) < 0.005);
  assert.ok(Math.abs(tri.monteCarlo.stdDev - halfTol / Math.sqrt(6)) < 0.005);
});

test('#1571 endpoints cannot certify a nonlinear arm clearance', () => {
  const tolerance = Math.PI / 12;
  const input = {
    links: [
      { id: 'joint', translation: [0, 0, 0], rotationTolRad: { z: [tolerance, tolerance] } },
      { id: 'arm', translation: [100, 0, 0] },
    ],
    measureAxis: [1, 0, 0],
  };
  // Both 15-degree endpoints fit, while the nominal pose crosses the limit.
  const fail = analyzeKinematicChainStackUp3D(input, { spec: { usl: 98.5 }, samples: 0 }).worstCase;
  assert.ok(Math.abs(fail.min - 100 * Math.cos(tolerance)) < 1e-9);
  assert.equal(fail.max, 100);
  assert.equal(fail.coverage, 'sampled-nonlinear');
  assert.equal(fail.passesSpec, false);
  const unproven = analyzeKinematicChainStackUp3D(input, { spec: { usl: 101 }, samples: 0 }).worstCase;
  assert.equal(unproven.passesSpec, null);
});

const seededDisplacement1606 = [{
  id: 'x', nominal: 0, minusTol: 1, plusTol: 1, distribution: 'uniform',
}];
const seededOptions1606 = { samples: 1000, seed: 1571, spec: { lsl: -1, usl: 1 } };

test('#1606 rejects a seeded run with an unmeasurable interior pose instead of reporting 100% yield', () => {
  assert.throws(
    () => analyzeToleranceStackUp3D(seededDisplacement1606, ({ x }) => (
      x > 0.25 && x < 0.75 ? NaN : x
    ), seededOptions1606),
    { name: 'RangeError', message: /non-finite measurement at Monte Carlo trial \d+ of 1000/ },
  );
});

test('#1606 rejects an entirely unmeasurable model and infinite sampled values', () => {
  assert.throws(
    () => analyzeToleranceStackUp3D(seededDisplacement1606, () => NaN, seededOptions1606),
    { name: 'RangeError', message: /non-finite measurement at nominal pose/ },
  );
  assert.throws(
    () => analyzeToleranceStackUp3D(seededDisplacement1606, ({ x }) => (
      x > 0.25 && x < 0.75 ? Infinity : x
    ), seededOptions1606),
    { name: 'RangeError', message: /non-finite measurement at Monte Carlo trial/ },
  );
});

test('#1606 complete finite runs still distinguish real out-of-spec samples', () => {
  const measured = [];
  const measure = ({ x }) => { measured.push(x); return x; };
  const complete = analyzeToleranceStackUp3D(seededDisplacement1606, measure, seededOptions1606).monteCarlo;
  assert.equal(complete.empiricalYieldRate, 1);
  assert.equal(complete.empiricalDefectRatePPM, 0);
  assert.equal(complete.histogram.reduce((sum, bin) => sum + bin.count, 0), 1000);

  measured.length = 0;
  const narrowed = analyzeToleranceStackUp3D(
    seededDisplacement1606, measure, { ...seededOptions1606, spec: { lsl: -1, usl: 0.75 } },
  ).monteCarlo;
  const outOfSpec = measured.slice(-1000).filter(x => x > 0.75).length;
  assert.ok(outOfSpec > 0);
  assert.equal(narrowed.empiricalYieldRate, 1 - outOfSpec / 1000);
  assert.equal(narrowed.empiricalDefectRatePPM, outOfSpec / 1000 * 1_000_000);
  assert.equal(narrowed.histogram.reduce((sum, bin) => sum + bin.count, 0), 1000);
});

test('#1571 100k Monte Carlo (<200ms, <0.5% vs analytical RSS), Cost-Optimal Tolerance Allocation & Histogram SVG', () => {
  const stack = [
    { id: 'housing_bore_len', name: 'Housing Cavity', nominal: 60.0, plusTol: 0.08, minusTol: 0.08, sensitivity: +1, costWeight: 1.8 },
    { id: 'bearing_l', name: '6204 Bearing L', nominal: 14.0, plusTol: 0.025, minusTol: 0.025, sensitivity: -1, costWeight: 3.5 },
    { id: 'bearing_r', name: '6204 Bearing R', nominal: 14.0, plusTol: 0.025, minusTol: 0.025, sensitivity: -1, costWeight: 3.5 },
    { id: 'shaft_shoulder', name: 'Shaft Spacer', nominal: 30.0, plusTol: 0.06, minusTol: 0.06, sensitivity: -1, costWeight: 1.0 },
    { id: 'snap_ring', name: 'Retaining Ring', nominal: 1.75, plusTol: 0.03, minusTol: 0.03, sensitivity: -1, costWeight: 0.6 },
  ];
  const spec = { lsl: 0.05, usl: 0.45 };
  const t0 = performance.now();
  const res = analyzeToleranceStackUp1D(stack, { spec, samples: 100_000, seed: 1571 });
  const elapsedMs = performance.now() - t0;

  assert.ok(elapsedMs < 200, `100k Monte Carlo took ${elapsedMs.toFixed(1)} ms (> 200 ms)`);
  assert.ok(res.monteCarlo);
  const meanErrPct = Math.abs(res.monteCarlo.mean - res.mean) / Math.max(0.05, Math.abs(res.mean)) * 100;
  const sigmaErrPct = Math.abs(res.monteCarlo.stdDev - res.rss.sigma) / res.rss.sigma * 100;
  assert.ok(meanErrPct < 0.5, `meanErrPct=${meanErrPct}`);
  assert.ok(sigmaErrPct < 0.5, `sigmaErrPct=${sigmaErrPct}`);

  const opt = optimizeToleranceAllocation(stack, spec, 1.67);
  assert.ok(opt.achievedCpk >= 1.65, `achievedCpk=${opt.achievedCpk}`);
  assert.ok(opt.totalCostAfter < opt.totalCostBefore, `expected lower cost: ${opt.totalCostAfter} vs ${opt.totalCostBefore}`);

  const svg = renderToleranceHistogramSvg(res, spec, 'SHAFT-BEARING-HOUSING');
  assert.ok(svg.startsWith('<svg') && svg.includes('PARETO VARIANCE CONTRIBUTION'));
});

test('#5174 optimizeToleranceAllocation preserves asymmetric midpoints & uniform/triangular variance; 3D stack-up handles stationary points', () => {
  // 1) Asymmetric bilateral tolerance (+0.4/-0.0 around 10.0 -> midpoint 10.20 inside [10.05, 10.35])
  const asym = optimizeToleranceAllocation(
    [{ id: 'a1', nominal: 10.0, plusTol: 0.4, minusTol: 0.0, costWeight: 1 }],
    { lsl: 10.05, usl: 10.35 },
    1.67,
  );
  assert.ok(asym.achievedCpk >= 1.65 && asym.achievedCpk <= 1.69, `asymmetric achievedCpk=${asym.achievedCpk}`);
  const a1 = asym.allocatedContributors[0];
  assert.ok(a1.plusTol >= 0 && a1.minusTol >= 0);
  const a1Mid = a1.nominal + 0.5 * (a1.plusTol - a1.minusTol);
  assert.ok(Math.abs(a1Mid - 10.2) < 1e-5, `expected preserved midpoint 10.2, got ${a1Mid}`);

  // 2) Uniform and triangular distributions achieve targetCpk = 1.67
  const unif = optimizeToleranceAllocation(
    [
      { id: 'u1', nominal: 10, plusTol: 0.2, minusTol: 0.2, distribution: 'uniform' },
      { id: 'u2', nominal: 10, plusTol: 0.2, minusTol: 0.2, distribution: 'uniform' },
    ],
    { lsl: 19.7, usl: 20.3 },
    1.67,
  );
  assert.ok(unif.achievedCpk >= 1.65 && unif.achievedCpk <= 1.70, `uniform achievedCpk=${unif.achievedCpk}`);

  const tri = optimizeToleranceAllocation(
    [
      { id: 't1', nominal: 10, plusTol: 0.2, minusTol: 0.2, distribution: 'triangular', minHalfTolMM: 0.09 },
      { id: 't2', nominal: 10, plusTol: 0.2, minusTol: 0.2, distribution: 'triangular' },
    ],
    { lsl: 19.7, usl: 20.3 },
    1.67,
  );
  // Active-set Lagrange renormalization absorbs clamped t1 into t2
  assert.ok(tri.achievedCpk >= 1.65 && tri.achievedCpk <= 1.70, `triangular active-set achievedCpk=${tri.achievedCpk}`);

  // 3) 3D stationary cusp: radial eccentricity Math.hypot(dx, dy) around (0, 0)
  const rad = analyzeToleranceStackUp3D(
    [
      { id: 'dx', nominal: 0, plusTol: 0.1, minusTol: 0.1 },
      { id: 'dy', nominal: 0, plusTol: 0.1, minusTol: 0.1 },
    ],
    v => Math.hypot(v.dx, v.dy),
    { spec: { usl: 0.10 }, samples: 10_000, seed: 5174 },
  );
  assert.ok(rad.rss.sigma > 0.015 && rad.rss.sigma < 0.05, `expected non-zero cusp rss.sigma, got ${rad.rss.sigma}`);
  assert.ok(rad.rss.capability.yieldRate < 0.999, `expected <100% RSS yield, got ${rad.rss.capability.yieldRate}`);
  assert.equal(rad.rss.capability.passesSpec, false);
  assert.ok(Math.abs(rad.contributors[0].percentContribution - 50) < 1e-6);
  assert.ok(Math.abs(rad.contributors[1].percentContribution - 50) < 1e-6);

  // 4) 3D smooth stationary quadratic: f(x) = x^2 at x = 0 matches closed-form E[X^2]=sigma^2, Std[X^2]=sqrt(2)*sigma^2
  const sigX = 0.1 / 3;
  const quad = analyzeToleranceStackUp3D(
    [{ id: 'x', nominal: 0, plusTol: 0.1, minusTol: 0.1 }],
    v => v.x * v.x,
    { samples: 0 },
  );
  assert.ok(Math.abs(quad.mean - sigX * sigX) < 1e-8, `quad mean=${quad.mean} vs ${sigX * sigX}`);
  assert.ok(Math.abs(quad.rss.sigma - Math.SQRT2 * sigX * sigX) < 1e-8, `quad sigma=${quad.rss.sigma}`);
});

test('#6614 analyzeToleranceStackUp1D returns worstCase.passesSpec === null when spec limits (lsl/usl) are omitted', () => {
  const contributors = [
    { id: 'A', name: 'a', nominal: 100, plusTol: 5, minusTol: 5, sensitivity: 1 },
  ];
  const noSpec = analyzeToleranceStackUp1D(contributors, { samples: 0 });
  assert.equal(noSpec.worstCase.min, 95);
  assert.equal(noSpec.worstCase.max, 105);
  assert.equal(noSpec.worstCase.passesSpec, null);

  const emptySpec = analyzeToleranceStackUp1D(contributors, { spec: {}, samples: 0 });
  assert.equal(emptySpec.worstCase.passesSpec, null);

  const targetOnlySpec = analyzeToleranceStackUp1D(contributors, { spec: { target: 100 }, samples: 0 });
  assert.equal(targetOnlySpec.worstCase.passesSpec, null);

  const oneSidedPass = analyzeToleranceStackUp1D(contributors, { spec: { lsl: 94 }, samples: 0 });
  assert.equal(oneSidedPass.worstCase.passesSpec, true);

  const oneSidedFail = analyzeToleranceStackUp1D(contributors, { spec: { usl: 104 }, samples: 0 });
  assert.equal(oneSidedFail.worstCase.passesSpec, false);

  // 3D nonlinear stack-up: omitted/empty/target-only spec must stay null (never false!),
  // while an actual sampled pose violation still reports false.
  const vars3d = [
    { id: 'x', nominal: 10, plusTol: 0.5, minusTol: 0.5 },
    { id: 'y', nominal: 20, plusTol: 0.5, minusTol: 0.5 },
  ];
  const hypotMeasure = (v) => Math.hypot(v.x, v.y);
  assert.equal(analyzeToleranceStackUp3D(vars3d, hypotMeasure, { samples: 0 }).worstCase.passesSpec, null);
  assert.equal(analyzeToleranceStackUp3D(vars3d, hypotMeasure, { spec: {}, samples: 0 }).worstCase.passesSpec, null);
  assert.equal(
    analyzeToleranceStackUp3D(vars3d, hypotMeasure, { spec: { target: 22.36 }, samples: 0 }).worstCase.passesSpec,
    null,
  );
  assert.equal(
    analyzeToleranceStackUp3D(vars3d, hypotMeasure, { spec: { lsl: 20, usl: 25 }, samples: 0 }).worstCase.passesSpec,
    null,
  );
  assert.equal(
    analyzeToleranceStackUp3D(vars3d, hypotMeasure, { spec: { usl: 22 }, samples: 0 }).worstCase.passesSpec,
    false,
  );
});
