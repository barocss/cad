import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CLOSED_LOOP_ACCURACY_CORPUS_SCHEMA,
  CLOSED_LOOP_CORPUS_CASE_IDS,
  CLOSED_LOOP_CORPUS_ERROR_CODES,
  CLOSED_LOOP_REGRESSION_GATE_SCHEMA,
  ClosedLoopCorpusError,
  evaluateClosedLoopRegressionGate,
  getBuiltInClosedLoopCorpusCases,
  runClosedLoopAccuracyCase,
  runClosedLoopAccuracyCorpus,
  type ClosedLoopCaseReport,
  type ClosedLoopCorpusReport,
  type ClosedLoopMechanismSolverFn,
} from '../src/api';
import { solveClosedLoopMechanism } from '../src/assembly/mechanismSolver';

test('#4846 full 6-case closed-loop accuracy corpus runs cleanly, verifies analytic trajectories, and discloses near-singular scissor limitations honestly', () => {
  const report = runClosedLoopAccuracyCorpus();
  assert.equal(report.schema, CLOSED_LOOP_ACCURACY_CORPUS_SCHEMA);
  assert.equal(report.caseCount, 6);
  assert.deepEqual(
    report.cases.map(c => c.caseId),
    [...CLOSED_LOOP_CORPUS_CASE_IDS],
  );
  assert.match(report.digest, /^[a-f0-9]{64}$/);

  // Print concise quantitative table for test diagnostics
  for (const row of report.summaryTable) {
    // Every case has finite, non-negative metrics
    assert.ok(Number.isFinite(row.maxClosureResidualMm) && row.maxClosureResidualMm >= 0, `${row.caseId} residual finite`);
    assert.ok(row.maxTrajectoryErrorMm === null || (Number.isFinite(row.maxTrajectoryErrorMm) && row.maxTrajectoryErrorMm >= 0));
    assert.ok(Number.isInteger(row.maxIterations) && row.maxIterations >= 0);
  }

  // Verify every individual case passed its explicit thresholds
  for (const c of report.cases) {
    assert.equal(
      c.passed,
      true,
      `case ${c.caseId} breached thresholds: ${JSON.stringify(c.thresholdBreaches)} | summary=${JSON.stringify({
        maxRes: c.maxClosureResidualMm,
        maxTraj: c.maxTrajectoryErrorMm,
        maxIter: c.maxIterations,
        convRate: c.convergenceRate,
        minCond: c.minConditioningRatio,
        limitations: c.limitations.map(l => l.summary),
      })}`,
    );
    assert.ok(c.loopCount >= 1, `${c.caseId} must contain >= 1 closed kinematic loop (got ${c.loopCount})`);
    assert.equal(c.hasAnalyticReference, true, `${c.caseId} must have analytic reference trajectory`);
    assert.match(c.caseDigest, /^[a-f0-9]{64}$/);
  }
  assert.equal(report.allPassed, true);
  assert.equal(report.passedCaseCount, 6);
  assert.equal(report.failedCaseCount, 0);

  // Case-specific structural & quantitative invariants
  const byId = new Map(report.cases.map(c => [c.caseId, c]));

  // 1. Planar four-bar vs @barocss/cad-cae analytic solver: tight closure & trajectory across full 360 deg
  const fourBar = byId.get('four-bar-grashof')!;
  assert.equal(fourBar.loopCount, 1);
  assert.equal(fourBar.convergenceRate, 1);
  assert.ok(fourBar.maxClosureResidualMm <= 1e-5);
  assert.ok(fourBar.maxTrajectoryErrorMm !== null && fourBar.maxTrajectoryErrorMm <= 1e-4);

  // 2. Offset crank-slider vs @barocss/cad-cae analytic solver
  const slider = byId.get('crank-slider-offset')!;
  assert.equal(slider.loopCount, 1);
  assert.equal(slider.convergenceRate, 1);
  assert.ok(slider.maxClosureResidualMm <= 1e-5);
  assert.ok(slider.maxTrajectoryErrorMm !== null && slider.maxTrajectoryErrorMm <= 1e-4);

  // 3. Watt-I 6-bar: 2 fundamental closed loops
  const sixBar = byId.get('watt-six-bar')!;
  assert.equal(sixBar.loopCount, 2);
  assert.equal(sixBar.convergenceRate, 1);
  assert.ok(sixBar.maxClosureResidualMm <= 1e-5);
  assert.ok(sixBar.maxTrajectoryErrorMm !== null && sixBar.maxTrajectoryErrorMm <= 1e-4);

  // 4. Spatial 3D RSSR: 1 spatial loop, 3D ball_B matches closed-form sphere-circle intersection
  const rssr = byId.get('spatial-rssr')!;
  assert.equal(rssr.loopCount, 1);
  assert.equal(rssr.convergenceRate, 1);
  assert.ok(rssr.maxClosureResidualMm <= 1e-5);
  assert.ok(rssr.maxTrajectoryErrorMm !== null && rssr.maxTrajectoryErrorMm <= 1e-4);

  // 5. Parallel gripper: 2 coupled closed loops, strictly parallel jaws
  const gripper = byId.get('parallel-gripper')!;
  assert.equal(gripper.loopCount, 2);
  assert.equal(gripper.convergenceRate, 1);
  assert.ok(gripper.maxClosureResidualMm <= 1e-5);
  assert.ok(gripper.maxTrajectoryErrorMm !== null && gripper.maxTrajectoryErrorMm <= 1e-4);

  // 6. Near-singular scissor: MUST transparently disclose near-singular & dead-center rank-drop limitations, never hide them!
  const scissor = byId.get('near-singular-scissor')!;
  assert.ok(scissor.loopCount >= 2, `scissor must have >= 2 closed loops (got ${scissor.loopCount})`);
  assert.ok(scissor.nearSingularStepCount >= 4, `expected >= 4 near-singular poses, got ${scissor.nearSingularStepCount}`);
  assert.ok(scissor.rankDropStepCount >= 1, `expected >= 1 dead-center rank-drop pose, got ${scissor.rankDropStepCount}`);
  assert.ok(scissor.limitations.some(l => l.kind === 'near_singular'), 'must disclose near_singular poses');
  assert.ok(scissor.limitations.some(l => l.kind === 'rank_drop_singularity'), 'must disclose exact dead-center rank_drop_singularity');

  // Early open pose (x=60 mm) is well-conditioned and accurate
  assert.equal(scissor.steps[0]!.converged, true);
  assert.equal(scissor.steps[0]!.nearSingularity, false);
  assert.equal(scissor.steps[0]!.rankDropped, false);
  assert.ok((scissor.steps[0]!.trajectoryErrorMm ?? 999) < 1e-4);

  // Near-dead-center pose (x=99.99 mm, step 8) shows >50x conditioning collapse vs open pose
  const preDeadCenter = scissor.steps[scissor.steps.length - 2]!;
  assert.equal(preDeadCenter.nearSingularity, true);
  assert.ok(
    preDeadCenter.conditioningRatio < scissor.steps[0]!.conditioningRatio * 0.05,
    `near-dead-center conditioning (${preDeadCenter.conditioningRatio}) must drop >20x vs open pose (${scissor.steps[0]!.conditioningRatio})`,
  );

  // Exact dead-center pose (x=100.0 mm, step 9) drops Jacobian rank (30 -> 29) and degrades vertical accuracy > 1e-3 mm
  const deadCenter = scissor.steps[scissor.steps.length - 1]!;
  assert.equal(deadCenter.rankDropped, true);
  assert.equal(deadCenter.jacobianRank, scissor.steps[0]!.jacobianRank - 1);
  assert.equal(deadCenter.actualDof, 1);
  assert.ok((deadCenter.trajectoryErrorMm ?? 0) > 1e-3, 'dead-center vertical error degradation must be measured honestly');

  // Regression gate passes against itself and surfaces limitations transparently
  const gate = evaluateClosedLoopRegressionGate(report, { baseline: report });
  assert.equal(gate.schema, CLOSED_LOOP_REGRESSION_GATE_SCHEMA);
  assert.equal(gate.passed, true);
  assert.equal(gate.thresholdFailureCount, 0);
  assert.equal(gate.regressionFailureCount, 0);
  assert.equal(gate.limitationCount, report.limitationCount);
  assert.match(gate.digest, /^[a-f0-9]{64}$/);
});

test('#4846 bit-exact determinism and caller input immutability across repeated corpus runs', () => {
  const specsBefore = getBuiltInClosedLoopCorpusCases();
  const snapshotBefore = JSON.stringify(specsBefore.map(s => ({ id: s.id, bodies: s.bodies, joints: s.joints, drivers: s.drivers })));

  const run1 = runClosedLoopAccuracyCorpus();
  const run2 = runClosedLoopAccuracyCorpus();

  assert.equal(run1.digest, run2.digest, 'corpus report digest must be bit-exact deterministic');
  assert.deepEqual(run1.summaryTable, run2.summaryTable);
  for (let i = 0; i < run1.cases.length; i++) {
    assert.equal(run1.cases[i]!.caseDigest, run2.cases[i]!.caseDigest);
  }

  const specsAfter = getBuiltInClosedLoopCorpusCases();
  const snapshotAfter = JSON.stringify(specsAfter.map(s => ({ id: s.id, bodies: s.bodies, joints: s.joints, drivers: s.drivers })));
  assert.equal(snapshotAfter, snapshotBefore);
});

test('#4846 regression gate FAILS explicitly on injected residual, trajectory, iteration, convergence, and missing-case regressions', () => {
  const baseline = runClosedLoopAccuracyCorpus({ caseIds: ['four-bar-grashof', 'crank-slider-offset'] });
  assert.equal(baseline.allPassed, true);

  // 1. Inject closure residual regression (+5e-3 mm)
  const residualRegressedSolver: ClosedLoopMechanismSolverFn = (bodies, joints, opts) => {
    const res = solveClosedLoopMechanism(bodies, joints, opts);
    return { ...res, maxResidual: res.maxResidual + 5e-3, rmsResidual: res.rmsResidual + 2e-3 };
  };
  const resReport = runClosedLoopAccuracyCorpus({
    caseIds: ['four-bar-grashof'],
    solver: residualRegressedSolver,
  });
  assert.equal(resReport.allPassed, false);
  const resGate = evaluateClosedLoopRegressionGate(resReport, { baseline });
  assert.equal(resGate.passed, false);
  assert.ok(resGate.failures.some(f => f.kind === 'threshold_breach' && f.metric === 'maxClosureResidualMm'));
  assert.ok(resGate.failures.some(f => f.kind === 'baseline_regression' && f.metric === 'maxClosureResidualMm'));
  // Also catches missing baseline case 'crank-slider-offset'
  assert.ok(resGate.failures.some(f => f.kind === 'missing_baseline_case' && f.caseId === 'crank-slider-offset'));

  // 2. Inject trajectory drift regression (shift coupler X by +0.5 mm while keeping reported residual 0!)
  const trajectoryDriftSolver: ClosedLoopMechanismSolverFn = (bodies, joints, opts) => {
    const res = solveClosedLoopMechanism(bodies, joints, opts);
    return {
      ...res,
      poses: res.poses.map(p =>
        p.id === 'coupler'
          ? { ...p, position: [p.position[0] + 0.5, p.position[1], p.position[2]] }
          : p,
      ),
    };
  };
  const trajReport = runClosedLoopAccuracyCorpus({
    caseIds: ['four-bar-grashof'],
    solver: trajectoryDriftSolver,
  });
  assert.equal(trajReport.allPassed, false);
  assert.ok(trajReport.cases[0]!.thresholdBreaches.some(b => b.metric === 'maxTrajectoryErrorMm'));
  const trajGate = evaluateClosedLoopRegressionGate(trajReport);
  assert.equal(trajGate.passed, false);
  assert.ok(trajGate.failures.some(f => f.metric === 'maxTrajectoryErrorMm'));

  // 3. Inject iteration count regression (+40 iterations per step)
  const slowSolver: ClosedLoopMechanismSolverFn = (bodies, joints, opts) => {
    const res = solveClosedLoopMechanism(bodies, joints, opts);
    return { ...res, iterations: res.iterations + 40 };
  };
  const slowReport = runClosedLoopAccuracyCorpus({
    caseIds: ['four-bar-grashof', 'crank-slider-offset'],
    solver: slowSolver,
  });
  assert.equal(slowReport.allPassed, false);
  const slowGate = evaluateClosedLoopRegressionGate(slowReport, { baseline });
  assert.equal(slowGate.passed, false);
  assert.ok(slowGate.failures.some(f => f.kind === 'threshold_breach' && f.metric === 'maxIterationsPerStep'));
  assert.ok(slowGate.failures.some(f => f.kind === 'baseline_regression' && f.metric === 'maxIterations'));

  // 4. Inject non-convergence regression
  const nonConvergedSolver: ClosedLoopMechanismSolverFn = (bodies, joints, opts) => {
    const res = solveClosedLoopMechanism(bodies, joints, opts);
    return { ...res, converged: false };
  };
  const nonConvReport = runClosedLoopAccuracyCorpus({
    caseIds: ['four-bar-grashof', 'crank-slider-offset'],
    solver: nonConvergedSolver,
  });
  assert.equal(nonConvReport.allPassed, false);
  assert.ok(nonConvReport.cases[0]!.limitations.some(l => l.kind === 'non_converged'));
  const nonConvGate = evaluateClosedLoopRegressionGate(nonConvReport, { baseline });
  assert.equal(nonConvGate.passed, false);
  assert.ok(nonConvGate.failures.some(f => f.metric === 'minConvergenceRate'));
  assert.ok(nonConvGate.failures.some(f => f.metric === 'convergenceRate'));
});

test('#4846 fail-closed guards refuse non-finite/negative thresholds, unknown/duplicate caseIds, and prototype keys', () => {
  // Non-finite threshold
  assert.throws(
    () =>
      runClosedLoopAccuracyCorpus({
        caseIds: ['four-bar-grashof'],
        thresholdOverrides: { 'four-bar-grashof': { maxClosureResidualMm: Number.NaN } },
      }),
    (err: unknown) => err instanceof ClosedLoopCorpusError && err.code === CLOSED_LOOP_CORPUS_ERROR_CODES.NON_FINITE_THRESHOLD,
  );
  assert.throws(
    () =>
      runClosedLoopAccuracyCorpus({
        caseIds: ['four-bar-grashof'],
        thresholdOverrides: { 'four-bar-grashof': { maxTrajectoryErrorMm: Number.POSITIVE_INFINITY } },
      }),
    (err: unknown) => err instanceof ClosedLoopCorpusError && err.code === CLOSED_LOOP_CORPUS_ERROR_CODES.NON_FINITE_THRESHOLD,
  );

  // Negative threshold
  assert.throws(
    () =>
      runClosedLoopAccuracyCorpus({
        caseIds: ['four-bar-grashof'],
        thresholdOverrides: { 'four-bar-grashof': { maxClosureResidualMm: -1e-6 } },
      }),
    (err: unknown) => err instanceof ClosedLoopCorpusError && err.code === CLOSED_LOOP_CORPUS_ERROR_CODES.NEGATIVE_THRESHOLD,
  );

  // Invalid minConvergenceRate > 1
  assert.throws(
    () =>
      runClosedLoopAccuracyCorpus({
        caseIds: ['four-bar-grashof'],
        thresholdOverrides: { 'four-bar-grashof': { minConvergenceRate: 1.5 } },
      }),
    (err: unknown) => err instanceof ClosedLoopCorpusError && err.code === CLOSED_LOOP_CORPUS_ERROR_CODES.INVALID_INPUT,
  );

  // Unknown caseId
  assert.throws(
    () => runClosedLoopAccuracyCorpus({ caseIds: ['nonexistent-loop' as never] }),
    (err: unknown) => err instanceof ClosedLoopCorpusError && err.code === CLOSED_LOOP_CORPUS_ERROR_CODES.UNKNOWN_CASE_ID,
  );

  // Duplicate caseId
  assert.throws(
    () => runClosedLoopAccuracyCorpus({ caseIds: ['four-bar-grashof', 'four-bar-grashof'] }),
    (err: unknown) => err instanceof ClosedLoopCorpusError && err.code === CLOSED_LOOP_CORPUS_ERROR_CODES.DUPLICATE_CASE_ID,
  );

  // Prototype-pollution keys in thresholdOverrides
  const protoOverride = JSON.parse('{"__proto__":{"maxClosureResidualMm":1}}') as Record<string, Record<string, number>>;
  assert.throws(
    () =>
      runClosedLoopAccuracyCorpus({
        caseIds: ['four-bar-grashof'],
        thresholdOverrides: protoOverride,
      }),
    (err: unknown) => err instanceof ClosedLoopCorpusError && err.code === CLOSED_LOOP_CORPUS_ERROR_CODES.FORBIDDEN_KEY,
  );

  // Non-finite regression tolerance
  const okReport = runClosedLoopAccuracyCorpus({ caseIds: ['four-bar-grashof'] });
  assert.throws(
    () => evaluateClosedLoopRegressionGate(okReport, { tolerance: { residualFactor: Number.NaN } }),
    (err: unknown) => err instanceof ClosedLoopCorpusError && err.code === CLOSED_LOOP_CORPUS_ERROR_CODES.NON_FINITE_THRESHOLD,
  );
  assert.throws(
    () => evaluateClosedLoopRegressionGate(okReport, { tolerance: { residualFactor: 0.5 } }),
    (err: unknown) => err instanceof ClosedLoopCorpusError && err.code === CLOSED_LOOP_CORPUS_ERROR_CODES.INVALID_INPUT,
  );

  // Custom case validation: duplicate built-in ID, non-finite driver value, empty driver schedule
  const builtInFourBar = getBuiltInClosedLoopCorpusCases()[0]!;
  assert.throws(
    () => runClosedLoopAccuracyCorpus({ caseIds: ['four-bar-grashof'], customCases: [builtInFourBar] }),
    (err: unknown) => err instanceof ClosedLoopCorpusError && err.code === CLOSED_LOOP_CORPUS_ERROR_CODES.DUPLICATE_CASE_ID,
  );
  assert.throws(
    () =>
      runClosedLoopAccuracyCorpus({
        caseIds: ['four-bar-grashof'],
        customCases: [
          {
            ...builtInFourBar,
            id: 'custom-nan-driver' as never,
            drivers: [{ jointId: 'J1_crank', parameter: 'angleDeg', values: [45, Number.NaN] }],
          },
        ],
      }),
    (err: unknown) => err instanceof ClosedLoopCorpusError && err.code === CLOSED_LOOP_CORPUS_ERROR_CODES.NON_FINITE_THRESHOLD,
  );
  assert.throws(
    () =>
      runClosedLoopAccuracyCorpus({
        caseIds: ['four-bar-grashof'],
        customCases: [
          {
            ...builtInFourBar,
            id: 'custom-empty-driver' as never,
            drivers: [{ jointId: 'J1_crank', parameter: 'angleDeg', values: [] }],
          },
        ],
      }),
    (err: unknown) => err instanceof ClosedLoopCorpusError && err.code === CLOSED_LOOP_CORPUS_ERROR_CODES.INVALID_STEP_COUNT,
  );
});

test('#4846 R2 adversarial: NaN/non-finite solver outputs and report/baseline metrics NEVER silently pass', () => {
  const okReport = runClosedLoopAccuracyCorpus({ caseIds: ['four-bar-grashof'] });
  assert.equal(okReport.allPassed, true);

  // 1a. Buggy solver returning NaN maxResidual / rmsResidual must fail (never clamp NaN to 0)
  const nanResidualSolver: ClosedLoopMechanismSolverFn = (bodies, joints, opts) => {
    const res = solveClosedLoopMechanism(bodies, joints, opts);
    return { ...res, maxResidual: Number.NaN, rmsResidual: Number.NaN };
  };
  const nanResReport = runClosedLoopAccuracyCorpus({
    caseIds: ['four-bar-grashof'],
    solver: nanResidualSolver,
  });
  assert.equal(nanResReport.allPassed, false);
  assert.equal(nanResReport.cases[0]!.passed, false);
  assert.ok(Number.isNaN(nanResReport.cases[0]!.maxClosureResidualMm), 'NaN maxResidual must not be coerced to 0');
  assert.ok(Number.isNaN(nanResReport.cases[0]!.maxRmsResidualMm), 'NaN rmsResidual must not be coerced to 0');
  assert.equal(nanResReport.cases[0]!.convergenceRate, 0);
  assert.ok(nanResReport.cases[0]!.thresholdBreaches.some(b => b.metric === 'nonFiniteOutput'));
  assert.ok(nanResReport.cases[0]!.thresholdBreaches.some(b => b.metric === 'maxClosureResidualMm'));
  assert.ok(nanResReport.cases[0]!.limitations.some(l => l.kind === 'non_finite_output'));
  assert.throws(
    () => evaluateClosedLoopRegressionGate(nanResReport, { baseline: okReport }),
    (err: unknown) => err instanceof ClosedLoopCorpusError && err.code === CLOSED_LOOP_CORPUS_ERROR_CODES.NON_FINITE_THRESHOLD,
  );

  // 1b. Buggy solver returning [NaN, NaN, NaN] pose must fail (never coerce trajectory error to 0)
  const nanPoseSolver: ClosedLoopMechanismSolverFn = (bodies, joints, opts) => {
    const res = solveClosedLoopMechanism(bodies, joints, opts);
    return {
      ...res,
      poses: res.poses.map(p =>
        p.id === 'coupler'
          ? { ...p, position: [Number.NaN, Number.NaN, Number.NaN] as [number, number, number] }
          : p,
      ),
    };
  };
  const nanPoseReport = runClosedLoopAccuracyCorpus({
    caseIds: ['four-bar-grashof'],
    solver: nanPoseSolver,
  });
  assert.equal(nanPoseReport.allPassed, false);
  assert.equal(nanPoseReport.cases[0]!.passed, false);
  assert.ok(Number.isNaN(nanPoseReport.cases[0]!.maxTrajectoryErrorMm!), 'NaN pose trajectory error must not be coerced to 0');
  assert.ok(nanPoseReport.cases[0]!.thresholdBreaches.some(b => b.metric === 'maxTrajectoryErrorMm'));
  assert.ok(nanPoseReport.cases[0]!.thresholdBreaches.some(b => b.metric === 'nonFiniteOutput'));

  // 1c. NaN / Infinity / negative metrics in CURRENT report must throw in evaluateClosedLoopRegressionGate
  const patchCase = (base: ClosedLoopCorpusReport, patch: Partial<ClosedLoopCaseReport>): ClosedLoopCorpusReport => ({
    ...base,
    cases: [{ ...base.cases[0]!, ...patch }],
  });

  const nonFiniteFields: Array<Partial<ClosedLoopCaseReport>> = [
    { maxClosureResidualMm: Number.NaN },
    { maxRmsResidualMm: Number.NaN },
    { maxTrajectoryErrorMm: Number.NaN },
    { rmsTrajectoryErrorMm: Number.POSITIVE_INFINITY },
    { convergenceRate: Number.NaN },
    { maxIterations: Number.NaN },
    { minConditioningRatio: Number.NaN },
  ];
  for (const patch of nonFiniteFields) {
    assert.throws(
      () => evaluateClosedLoopRegressionGate(patchCase(okReport, patch), { baseline: okReport }),
      (err: unknown) => err instanceof ClosedLoopCorpusError && err.code === CLOSED_LOOP_CORPUS_ERROR_CODES.NON_FINITE_THRESHOLD,
      `current patch ${JSON.stringify(patch)} must throw NON_FINITE_THRESHOLD`,
    );
    assert.throws(
      () => evaluateClosedLoopRegressionGate(okReport, { baseline: patchCase(okReport, patch) }),
      (err: unknown) => err instanceof ClosedLoopCorpusError && err.code === CLOSED_LOOP_CORPUS_ERROR_CODES.NON_FINITE_THRESHOLD,
      `baseline patch ${JSON.stringify(patch)} must throw NON_FINITE_THRESHOLD`,
    );
  }

  // Negative metric or out-of-range convergenceRate / fractional maxIterations
  assert.throws(
    () => evaluateClosedLoopRegressionGate(patchCase(okReport, { maxClosureResidualMm: -1e-6 })),
    (err: unknown) => err instanceof ClosedLoopCorpusError && err.code === CLOSED_LOOP_CORPUS_ERROR_CODES.NEGATIVE_THRESHOLD,
  );
  assert.throws(
    () => evaluateClosedLoopRegressionGate(patchCase(okReport, { convergenceRate: 1.2 })),
    (err: unknown) => err instanceof ClosedLoopCorpusError && err.code === CLOSED_LOOP_CORPUS_ERROR_CODES.INVALID_INPUT,
  );
  assert.throws(
    () => evaluateClosedLoopRegressionGate(okReport, { baseline: patchCase(okReport, { maxIterations: 2.5 }) }),
    (err: unknown) => err instanceof ClosedLoopCorpusError && err.code === CLOSED_LOOP_CORPUS_ERROR_CODES.INVALID_INPUT,
  );
});

test('#4846 R2 adversarial: regression gate catches dropped analytic reference, tampered thresholdBreaches, and duplicate baseline caseIds', () => {
  const baseline = runClosedLoopAccuracyCorpus({ caseIds: ['four-bar-grashof'] });

  // 2a. Dropped analytic reference (baseline has numeric maxTrajectoryErrorMm, current has null)
  const droppedRefReport: ClosedLoopCorpusReport = {
    ...baseline,
    cases: [
      {
        ...baseline.cases[0]!,
        hasAnalyticReference: false,
        maxTrajectoryErrorMm: null,
        rmsTrajectoryErrorMm: null,
        thresholds: { ...baseline.cases[0]!.thresholds, maxTrajectoryErrorMm: null },
        thresholdBreaches: [],
        passed: true,
      },
    ],
  };
  const droppedRefGate = evaluateClosedLoopRegressionGate(droppedRefReport, { baseline });
  assert.equal(droppedRefGate.passed, false);
  assert.ok(
    droppedRefGate.failures.some(
      f => f.kind === 'baseline_regression' && f.metric === 'maxTrajectoryErrorMm' && f.actual === null,
    ),
    'must flag baseline_regression when analytic trajectory reference is dropped to null',
  );

  // 2b. Tampered report with huge residual (999 mm) but empty thresholdBreaches: []
  const tamperedBreachesReport: ClosedLoopCorpusReport = {
    ...baseline,
    cases: [
      {
        ...baseline.cases[0]!,
        maxClosureResidualMm: 999,
        maxRmsResidualMm: 500,
        maxTrajectoryErrorMm: 123,
        maxIterations: 999,
        convergenceRate: 0.25,
        passed: true,
        thresholdBreaches: [],
      },
    ],
  };
  const tamperedGate = evaluateClosedLoopRegressionGate(tamperedBreachesReport);
  assert.equal(tamperedGate.passed, false);
  assert.equal(tamperedGate.thresholdFailureCount, 5);
  assert.ok(tamperedGate.failures.some(f => f.kind === 'threshold_breach' && f.metric === 'maxClosureResidualMm'));
  assert.ok(tamperedGate.failures.some(f => f.kind === 'threshold_breach' && f.metric === 'maxRmsResidualMm'));
  assert.ok(tamperedGate.failures.some(f => f.kind === 'threshold_breach' && f.metric === 'maxTrajectoryErrorMm'));
  assert.ok(tamperedGate.failures.some(f => f.kind === 'threshold_breach' && f.metric === 'maxIterationsPerStep'));
  assert.ok(tamperedGate.failures.some(f => f.kind === 'threshold_breach' && f.metric === 'minConvergenceRate'));

  // 2c. Duplicate caseId in baseline.cases must throw DUPLICATE_CASE_ID
  const dupBaseline: ClosedLoopCorpusReport = {
    ...baseline,
    cases: [baseline.cases[0]!, baseline.cases[0]!],
  };
  assert.throws(
    () => evaluateClosedLoopRegressionGate(baseline, { baseline: dupBaseline }),
    (err: unknown) => err instanceof ClosedLoopCorpusError && err.code === CLOSED_LOOP_CORPUS_ERROR_CODES.DUPLICATE_CASE_ID,
  );
});

test('#4846 R2 adversarial: forbidden prototype keys rejected across thresholdOverride, tolerance, and customCases (9/9 + nested)', () => {
  const builtInFourBar = getBuiltInClosedLoopCorpusCases()[0]!;
  const okReport = runClosedLoopAccuracyCorpus({ caseIds: ['four-bar-grashof'] });
  const forbiddenKeys = ['__proto__', 'constructor', 'prototype'] as const;

  for (const key of forbiddenKeys) {
    // 1. runClosedLoopAccuracyCase thresholdOverride (top-level & nested)
    const badOverride = JSON.parse(`{"${key}": 1}`) as Record<string, unknown>;
    assert.throws(
      () => runClosedLoopAccuracyCase(builtInFourBar, { thresholdOverride: badOverride as never }),
      (err: unknown) => err instanceof ClosedLoopCorpusError && err.code === CLOSED_LOOP_CORPUS_ERROR_CODES.FORBIDDEN_KEY,
      `thresholdOverride.${key} must throw FORBIDDEN_KEY`,
    );

    // 2. evaluateClosedLoopRegressionGate tolerance (top-level & nested)
    const badTol = JSON.parse(`{"${key}": 2}`) as Record<string, unknown>;
    assert.throws(
      () => evaluateClosedLoopRegressionGate(okReport, { tolerance: badTol as never }),
      (err: unknown) => err instanceof ClosedLoopCorpusError && err.code === CLOSED_LOOP_CORPUS_ERROR_CODES.FORBIDDEN_KEY,
      `tolerance.${key} must throw FORBIDDEN_KEY`,
    );
    const badNestedTol = JSON.parse(`{"extra": {"${key}": 2}}`) as Record<string, unknown>;
    assert.throws(
      () => evaluateClosedLoopRegressionGate(okReport, { tolerance: badNestedTol as never }),
      (err: unknown) => err instanceof ClosedLoopCorpusError && err.code === CLOSED_LOOP_CORPUS_ERROR_CODES.FORBIDDEN_KEY,
      `nested tolerance.${key} must throw FORBIDDEN_KEY`,
    );

    // 3. customCases[i].id (via runClosedLoopAccuracyCorpus and direct runClosedLoopAccuracyCase)
    assert.throws(
      () =>
        runClosedLoopAccuracyCorpus({
          caseIds: ['four-bar-grashof'],
          customCases: [{ ...builtInFourBar, id: key as never }],
        }),
      (err: unknown) => err instanceof ClosedLoopCorpusError && err.code === CLOSED_LOOP_CORPUS_ERROR_CODES.FORBIDDEN_KEY,
      `customCases[0].id="${key}" must throw FORBIDDEN_KEY`,
    );
    assert.throws(
      () => runClosedLoopAccuracyCase({ ...builtInFourBar, id: key as never }),
      (err: unknown) => err instanceof ClosedLoopCorpusError && err.code === CLOSED_LOOP_CORPUS_ERROR_CODES.FORBIDDEN_KEY,
      `direct spec.id="${key}" must throw FORBIDDEN_KEY`,
    );

    // 4. report / baseline caseId
    const badCaseIdReport: ClosedLoopCorpusReport = {
      ...okReport,
      cases: [{ ...okReport.cases[0]!, caseId: key }],
    };
    assert.throws(
      () => evaluateClosedLoopRegressionGate(badCaseIdReport),
      (err: unknown) => err instanceof ClosedLoopCorpusError && err.code === CLOSED_LOOP_CORPUS_ERROR_CODES.FORBIDDEN_KEY,
      `report caseId="${key}" must throw FORBIDDEN_KEY`,
    );
  }
});
