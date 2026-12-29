import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_EXCLUDED_SOLVER_BENCHMARK_CASES,
  FIXED_SOLVER_BENCHMARK_CASES,
  SOLVER_BENCHMARK_SCHEMA,
  SOLVER_BENCHMARK_SUITE_VERSION,
  SolverBenchmarkError,
  calibrateSolverCostModel,
  computeSha256Hex,
  estimateSolverExecutionCost,
  formatSolverBenchmarkReport,
  isSolverBenchmarkError,
  runSolverBenchmarkSuite,
  type SolverBenchmarkCustomCase,
} from '../src/index.js';

test('computeSha256Hex matches exact NIST FIPS 180-4 test vectors', () => {
  assert.equal(
    computeSha256Hex(''),
    'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
  );
  assert.equal(
    computeSha256Hex('abc'),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
  );
});

test('runSolverBenchmarkSuite executes all 5 live fixed CAE cases within analytical tolerance & calibrates pre-execution cost intervals', () => {
  assert.equal(FIXED_SOLVER_BENCHMARK_CASES.length, 5);
  assert.equal(DEFAULT_EXCLUDED_SOLVER_BENCHMARK_CASES.length, 2);

  // 1. Live baseline benchmark run across structural FEA, thermal FVM, and modal FEA.
  const baseline = runSolverBenchmarkSuite({
    trials: 3,
    warmupTrials: 1,
    releaseTag: 'v0.5.145-test',
  });

  assert.equal(baseline.schema, SOLVER_BENCHMARK_SCHEMA);
  assert.equal(baseline.suiteVersion, SOLVER_BENCHMARK_SUITE_VERSION);
  assert.equal(baseline.summary.executedCount, 5);
  assert.equal(baseline.summary.passedCount, 5, JSON.stringify(baseline.results.filter(r => !r.passed)));
  assert.equal(baseline.summary.failedCount, 0);
  assert.equal(baseline.summary.allPassed, true);
  assert.equal(baseline.summary.excludedCount, 2);
  assert.match(baseline.suiteSpecDigestSha256, /^[0-9a-f]{64}$/);
  assert.match(baseline.reportDigestSha256, /^[0-9a-f]{64}$/);

  for (const r of baseline.results) {
    assert.equal(r.converged, true, `${r.caseId} failed to converge`);
    assert.equal(r.passed, true, `${r.caseId} error ${r.relativeErrorPct}% > tol ${r.relativeTolerancePct}%`);
    assert.ok(r.relativeErrorPct <= r.relativeTolerancePct);
    assert.equal(r.timing.trials.length, 3);
    assert.ok(r.timing.medianMeshGenerationMs >= 0);
    assert.ok(r.timing.medianSolveOnlyMs >= 0);
    assert.ok(r.timing.medianTotalMs >= 0);
    assert.ok(r.preExecutionEstimate.runtimeMs.min <= r.preExecutionEstimate.runtimeMs.median);
    assert.ok(r.preExecutionEstimate.runtimeMs.median <= r.preExecutionEstimate.runtimeMs.max);
    assert.ok(r.preExecutionEstimate.costUsd.min <= r.preExecutionEstimate.costUsd.expected);
    assert.ok(r.preExecutionEstimate.costUsd.expected <= r.preExecutionEstimate.costUsd.max);
  }

  // 2. Calibrate cost model from live baseline and confirm 100% of measured runtimes & costs fall inside predicted intervals!
  const calibrated = calibrateSolverCostModel(baseline);
  const verified = runSolverBenchmarkSuite({
    trials: 3,
    warmupTrials: 1,
    calibration: calibrated,
    uncertaintyFactor: 3.0,
    releaseTag: 'v0.5.145-calibrated',
  });
  assert.equal(verified.summary.allPassed, true);
  assert.equal(verified.suiteSpecDigestSha256, baseline.suiteSpecDigestSha256, 'Spec digest must be invariant across runs');
  assert.equal(verified.summary.inRuntimeIntervalCount, 5, JSON.stringify(verified.results.map(r => ({
    id: r.caseId,
    med: r.timing.medianTotalMs,
    est: r.preExecutionEstimate.runtimeMs,
    ok: r.withinEstimatedRuntimeInterval,
  }))));
  assert.equal(verified.summary.inCostIntervalCount, 5);
  assert.equal(verified.summary.intervalHitRatePct, 100);

  // 3. Verify Markdown report contains accuracy table, cost transparency table, digests, and excluded unfavorable cases.
  const md = formatSolverBenchmarkReport(verified);
  assert.match(md, /structural-cantilever-bending-v1/);
  assert.match(md, /thermal-convective-wall-v1/);
  assert.match(md, /modal-cantilever-f1-v1/);
  assert.match(md, /Pre-Execution Cost & Runtime Interval Transparency/);
  assert.match(md, /Explicitly Disclosed Excluded & Unfavorable Cases/);
  assert.match(md, /structural-hyperelastic-large-strain-v1/);
  assert.match(md, /cfd-high-re-turbulent-3d-v1/);
  assert.match(md, new RegExp(verified.reportDigestSha256));
});

test('mesh-included vs mesh-excluded timing split, exact median aggregation & deterministic digest under injectable clock', () => {
  // Synthetic timestamps for 3 trials of 1 case:
  // Trial 0: mesh=10ms, solve=20ms (total=30ms)
  // Trial 1: mesh=50ms, solve=100ms (total=150ms)  <-- outlier spike
  // Trial 2: mesh=12ms, solve=24ms (total=36ms)    <-- exact median!
  const makeClock = () => {
    const stamps = [0, 10, 30, 100, 150, 250, 300, 312, 336];
    let idx = 0;
    return () => stamps[idx++] ?? 336;
  };
  const fixedHw = { runtime: 'node-22', platform: 'darwin', arch: 'arm64', cpuCount: 8 };

  const runOnce = () => runSolverBenchmarkSuite({
    caseIds: ['thermal-1d-conduction-wall-v1'],
    trials: 3,
    warmupTrials: 0,
    hardware: fixedHw,
    releaseTag: 'v1.0.0-det',
    clock: makeClock(),
  });

  const r1 = runOnce();
  const r2 = runOnce();
  assert.deepEqual(r1, r2, 'Benchmark report and SHA-256 digests must be bit-exact deterministic under fixed clock');

  const res = r1.results[0];
  assert.equal(res.timing.medianMeshGenerationMs, 12);
  assert.equal(res.timing.medianSolveOnlyMs, 24);
  assert.equal(res.timing.medianTotalMs, 36);
  assert.equal(res.timing.minTotalMs, 30);
  assert.equal(res.timing.maxTotalMs, 150);

  // Omitting 4 fixed cases via caseIds still discloses them explicitly in excludedCases (zero silent drops!).
  assert.equal(r1.excludedCases.length, DEFAULT_EXCLUDED_SOLVER_BENCHMARK_CASES.length + 4);
});

test('estimateSolverExecutionCost: monotonic scaling, mesh toggle, pricing transparency & caller exclusions with rationale', () => {
  const withMesh = estimateSolverExecutionCost({
    solverKind: 'structural-fea-hex8',
    cellCount: 500,
    dofCount: 2400,
    iterations: 200,
    loadSteps: 1,
    includeMeshGeneration: true,
    pricing: { usdPerCpuSecond: 0.001, fixedRequestFeeUsd: 0.002, source: 'test-rate-card', asOfDate: '2026-12-29' },
  });
  const withoutMesh = estimateSolverExecutionCost({
    solverKind: 'structural-fea-hex8',
    cellCount: 500,
    dofCount: 2400,
    iterations: 200,
    loadSteps: 1,
    includeMeshGeneration: false,
    pricing: { usdPerCpuSecond: 0.001, fixedRequestFeeUsd: 0.002, source: 'test-rate-card', asOfDate: '2026-12-29' },
  });
  const twoSteps = estimateSolverExecutionCost({
    solverKind: 'structural-fea-hex8',
    cellCount: 500,
    dofCount: 2400,
    iterations: 200,
    loadSteps: 2,
    includeMeshGeneration: true,
    pricing: { usdPerCpuSecond: 0.001, fixedRequestFeeUsd: 0.002, source: 'test-rate-card', asOfDate: '2026-12-29' },
  });

  assert.equal(withoutMesh.estimatedMeshMs, 0);
  assert.ok(withMesh.estimatedMeshMs > 0);
  assert.ok(withMesh.runtimeMs.median > withoutMesh.runtimeMs.median);
  assert.ok(withMesh.costUsd.expected > withoutMesh.costUsd.expected);
  assert.ok(twoSteps.runtimeMs.median > withMesh.runtimeMs.median);
  assert.ok(withMesh.costUsd.min >= 0.002); // includes fixedRequestFeeUsd

  // Caller exclusion surfaces with explicit rationale in report & Markdown.
  const excludedReport = runSolverBenchmarkSuite({
    trials: 1,
    warmupTrials: 0,
    excludeCaseReasons: {
      'modal-cantilever-f1-v1': 'Skipped in fast PR smoke tier; runs in nightly full suite.',
    },
  });
  assert.equal(excludedReport.results.length, 4);
  const callerEx = excludedReport.excludedCases.find(e => e.caseId === 'modal-cantilever-f1-v1');
  assert.ok(callerEx);
  assert.equal(callerEx.category, 'caller_excluded');
  assert.match(callerEx.reason, /nightly full suite/);
});

test('fail-closed guards: reject NaN/negative inputs, duplicate/empty case IDs, silent exclusion, and prototype-polluting keys', () => {
  // Invalid estimator inputs
  for (const badInput of [
    { solverKind: 'unknown', cellCount: 10, iterations: 10 },
    { solverKind: 'structural-fea-hex8', cellCount: 0, iterations: 10 },
    { solverKind: 'structural-fea-hex8', cellCount: -5, iterations: 10 },
    { solverKind: 'structural-fea-hex8', cellCount: Number.NaN, iterations: 10 },
    { solverKind: 'structural-fea-hex8', cellCount: 10, iterations: Number.POSITIVE_INFINITY },
    { solverKind: 'structural-fea-hex8', cellCount: 10, iterations: 10, uncertaintyFactor: 0.5 },
    { solverKind: 'structural-fea-hex8', cellCount: 10, iterations: 10, pricing: { usdPerCpuSecond: -0.01 } },
    { solverKind: 'structural-fea-hex8', cellCount: 10, iterations: 10, pricing: { usdPerCpuSecond: Number.NaN } },
  ]) {
    assert.throws(
      () => estimateSolverExecutionCost(badInput as never),
      err => err instanceof SolverBenchmarkError && isSolverBenchmarkError(err, 'SOLVER_BENCHMARK_INVALID_INPUT'),
    );
  }

  // Prototype pollution keys rejected fail-closed
  const pollutedCal = JSON.parse('{"__proto__":{"baseOverheadMs":1,"usPerMeshCell":1,"usPerCellIter":1,"usPerDofPow15":0,"baseSlackMs":1}}');
  assert.throws(
    () => estimateSolverExecutionCost({ solverKind: 'structural-fea-hex8', cellCount: 10, iterations: 10, calibration: pollutedCal }),
    err => isSolverBenchmarkError(err, 'SOLVER_BENCHMARK_PROTOTYPE_POLLUTION'),
  );
  assert.equal(({} as Record<string, unknown>).usPerCellIter, undefined);

  const pollutedExclude = JSON.parse('{"__proto__":"sneaky"}');
  assert.throws(
    () => runSolverBenchmarkSuite({ excludeCaseReasons: pollutedExclude }),
    err => isSolverBenchmarkError(err, 'SOLVER_BENCHMARK_PROTOTYPE_POLLUTION'),
  );

  // Silent exclusion (empty reason) rejected fail-closed
  assert.throws(
    () => runSolverBenchmarkSuite({ excludeCaseReasons: { 'structural-axial-bar-v1': '   ' } }),
    err => isSolverBenchmarkError(err, 'SOLVER_BENCHMARK_INVALID_INPUT'),
  );

  // Duplicate & empty custom case IDs rejected fail-closed
  const dummyCustom: SolverBenchmarkCustomCase = {
    id: 'structural-axial-bar-v1', // collides with built-in!
    version: '1.0.0',
    title: 'Dup',
    solverKind: 'structural-fea-hex8',
    geometrySummary: 'g',
    boundaryConditionsSummary: 'bc',
    metricName: 'm',
    metricUnit: 'mm',
    referenceFormula: 'f',
    referenceValue: 1,
    relativeTolerancePct: 1,
    cellCount: 10,
    dofCount: 30,
    expectedIterations: 10,
    buildMesh: () => ({}),
    solve: () => ({ measuredValue: 1, converged: true, iterations: 10 }),
  };
  assert.throws(
    () => runSolverBenchmarkSuite({ customCases: [dummyCustom] }),
    err => isSolverBenchmarkError(err, 'SOLVER_BENCHMARK_INVALID_CASE'),
  );
  assert.throws(
    () => runSolverBenchmarkSuite({ customCases: [{ ...dummyCustom, id: '   ' }] }),
    err => isSolverBenchmarkError(err, 'SOLVER_BENCHMARK_INVALID_CASE'),
  );
  assert.throws(
    () => runSolverBenchmarkSuite({ customCases: [{ ...dummyCustom, id: 'constructor' }] }),
    err => isSolverBenchmarkError(err, 'SOLVER_BENCHMARK_PROTOTYPE_POLLUTION'),
  );
  assert.throws(
    () => runSolverBenchmarkSuite({ customCases: [{ ...dummyCustom, id: 'ok-id', relativeTolerancePct: -1 }] }),
    err => isSolverBenchmarkError(err, 'SOLVER_BENCHMARK_INVALID_INPUT'),
  );

  // R2 regression #1: tiny/fast calibrated profile must still guarantee min <= median <= max on BOTH runtimeMs and costUsd.
  const tinyEst = estimateSolverExecutionCost({
    solverKind: 'thermal-conduction-3d',
    cellCount: 1,
    dofCount: 1,
    iterations: 1,
    uncertaintyFactor: 5.0,
    calibration: {
      'thermal-conduction-3d': {
        baseOverheadMs: 0,
        usPerMeshCell: 0,
        usPerCellIter: 0.001,
        usPerDofPow15: 0,
        baseSlackMs: 0,
      },
    },
  });
  assert.ok(tinyEst.runtimeMs.min <= tinyEst.runtimeMs.median, `Expected min (${tinyEst.runtimeMs.min}) <= median (${tinyEst.runtimeMs.median})`);
  assert.ok(tinyEst.runtimeMs.median <= tinyEst.runtimeMs.max, `Expected median (${tinyEst.runtimeMs.median}) <= max (${tinyEst.runtimeMs.max})`);
  assert.ok(tinyEst.costUsd.min <= tinyEst.costUsd.expected);
  assert.ok(tinyEst.costUsd.expected <= tinyEst.costUsd.max);

  // R2 regression #2: malformed public-entrypoint inputs throw typed SolverBenchmarkError (never raw TypeError).
  const validRep = runSolverBenchmarkSuite({ caseIds: ['thermal-1d-conduction-wall-v1'], trials: 1, warmupTrials: 0 });
  for (const badReport of [
    null,
    { ...validRep, results: [null] },
    { ...validRep, results: [{ ...validRep.results[0], solverKind: 'bogus' }] },
    { ...validRep, hardware: undefined },
  ]) {
    assert.throws(
      () => calibrateSolverCostModel(badReport as never),
      err => err instanceof SolverBenchmarkError && isSolverBenchmarkError(err, 'SOLVER_BENCHMARK_INVALID_INPUT'),
    );
  }
  assert.throws(
    () => formatSolverBenchmarkReport(null as never),
    err => err instanceof SolverBenchmarkError && isSolverBenchmarkError(err, 'SOLVER_BENCHMARK_INVALID_INPUT'),
  );
  assert.throws(
    () => runSolverBenchmarkSuite({ clock: 'not-a-fn' as never }),
    err => err instanceof SolverBenchmarkError && isSolverBenchmarkError(err, 'SOLVER_BENCHMARK_INVALID_INPUT'),
  );
});
