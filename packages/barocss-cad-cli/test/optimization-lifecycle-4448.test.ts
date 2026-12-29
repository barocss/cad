import assert from 'node:assert/strict';
import test from 'node:test';
import { emptyDoc, withNode, type StudioDoc } from '@barocss/cad-model/doc';
import { verifyOutcomeLedgerRecord } from '@barocss/cad-model/analysis/outcomeLedger';
import {
  MAX_PARETO_SWEEP_SAMPLES,
  OPTIMIZATION_LIFECYCLE_TOOL_NAMES,
  OPTIMIZATION_LIFECYCLE_TOOLS,
  OPTIMIZATION_REFUSAL_CODES,
  createFeaMetricProvider,
  handleOptimizationLifecycleTool,
  measureOptimizationMetric,
  runGoalSeekWithEvidence,
  runMultivariateOptimizationWithEvidence,
  runParetoSweepWithEvidence,
  type OptimizationMetricProvider,
} from '../src/optimizationLifecycle.ts';

function makeBoxDoc(height = 20): StudioDoc {
  let doc: StudioDoc = {
    ...emptyDoc(),
    parameters: { h: height, w: 30 },
  };
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'rectangle',
    min: [0, 0],
    max: [{ parameter: 'w' }, 20],
  });
  doc = withNode(doc, {
    kind: 'extrude',
    sketch: 0,
    height: { parameter: 'h' },
  });
  doc = {
    ...doc,
    requirements: [
      {
        id: 'REQ-H-MIN',
        source: 'Box height must be at least 10 mm',
        hard: true,
        check: {
          op: '>=',
          query: { fn: 'bbox', axis: 'z' },
          value: 10,
        },
      },
    ],
  };
  return doc;
}

const mockEvaluator = async () => ({
  ok: true as const,
  bodies: [
    {
      key: 'body_0',
      mesh: {
        bounds: { min: [0, 0, 0], max: [30, 20, 12] },
        faces: [],
        edges: [],
      },
      volume: 7200,
    },
  ],
});

test('optimization tool descriptors expose goal-seek, multivariate, and pareto sweep', () => {
  assert.deepEqual(OPTIMIZATION_LIFECYCLE_TOOL_NAMES, [
    'optimize_goal_seek',
    'optimize_multivariate',
    'optimize_pareto_sweep',
  ]);
  assert.equal(OPTIMIZATION_LIFECYCLE_TOOLS.length, 3);
});

test('runMultivariateOptimizationWithEvidence minimizes mass and attaches evidence hash and delta', async () => {
  const doc = makeBoxDoc(20);
  const res = await runMultivariateOptimizationWithEvidence(doc, {
    variables: [{ parameter: 'h', min: 10, max: 30, initial: 20 }],
    objective: { kind: 'mass' },
    goal: 'minimize',
    maxEvaluations: 30,
    evaluate: mockEvaluator as never,
  });

  assert.equal(res.ok, true);
  if (!res.ok) return;

  assert.equal(typeof res.evidence.hash, 'string');
  assert.equal(res.evidence.hash.length, 64);
  assert.equal(res.evidence.requirementCheck.ran, true);
  assert.equal(res.evidence.requirementCheck.summary?.pass, 1);
  assert.ok(res.delta.baseline !== null);
  assert.ok(res.delta.optimized !== null);
  assert.ok((res.delta.absolute ?? 0) <= 0, 'mass minimization delta should be <= 0');
});

test('runGoalSeekWithEvidence and runParetoSweepWithEvidence return deltas and evidence hashes', async () => {
  const doc = makeBoxDoc(20);
  const gs = await runGoalSeekWithEvidence(doc, {
    parameter: 'h',
    min: 5,
    max: 40,
    metric: { kind: 'volume' },
    target: 9000,
    evaluate: mockEvaluator as never,
  });
  assert.equal(gs.ok, true);
  if (gs.ok) {
    assert.equal(gs.evidence.hash.length, 64);
    assert.ok(gs.delta.absolute !== null);
  }

  const sweep = await runParetoSweepWithEvidence({
    doc,
    variables: [{ parameter: 'h', min: 10, max: 20 }],
    objectives: [
      { id: 'min-mass', metric: { kind: 'mass' }, goal: 'minimize' },
      { id: 'max-volume', metric: { kind: 'volume' }, goal: 'maximize' },
    ],
    stepsPerVariable: 3,
    evaluate: mockEvaluator as never,
  });
  assert.equal(sweep.ok, true);
  if (sweep.ok) {
    assert.ok(sweep.totalSamples >= 2);
    assert.ok(sweep.frontier.length >= 1);
    assert.equal(sweep.evidence.hash.length, 64);
    assert.equal(sweep.deltas.length, 2);
  }

  const unknown = await handleOptimizationLifecycleTool('unknown_opt_tool', {});
  assert.equal(unknown.ok, false);
  if (!unknown.ok) {
    assert.equal(unknown.refusal.code, OPTIMIZATION_REFUSAL_CODES.TOOL_UNKNOWN);
  }
});

test('runParetoSweepWithEvidence connects design-sweep.ts LHS, Utopia knee-point, FEA & custom OptimizationMetricProvider, and verified outcome ledger (#4787)', async () => {
  const doc = makeBoxDoc(20);
  const originalParams = { ...(doc.parameters ?? {}) };

  // 1. Live structural FEA metric provider on cantilever beam
  const feaProvider = createFeaMetricProvider();
  const feaMeasured = await measureOptimizationMetric(doc, {
    kind: 'analysis',
    metric: 'fea_max_von_mises_mpa',
    options: {
      material: 'aluminum-6061',
      voxelSizeMM: 10,
      fixedFace: '-x',
      loadFace: '+x',
      loadForceN: [0, 0, -50],
    },
  }, { metricProviders: [feaProvider] });
  assert.equal(feaMeasured.ok, true, feaMeasured.error ?? '');
  assert.ok(feaMeasured.value > 0 && Number.isFinite(feaMeasured.value));
  assert.equal(feaMeasured.providerId, 'fea-structural');

  // 2. Pareto sweep with FEA objective + mass objective + safety-factor constraint via design-sweep.ts
  const feaSweep = await runParetoSweepWithEvidence({
    doc,
    strategy: 'grid',
    stepsPerVariable: 2,
    variables: [{ parameter: 'h', min: 15, max: 30 }],
    objectives: [
      { id: 'mass', metric: { kind: 'mass' }, goal: 'minimize' },
      {
        id: 'max-stress',
        metric: {
          kind: 'analysis',
          metric: 'fea_max_von_mises_mpa',
          options: { material: 'aluminum-6061', voxelSizeMM: 10, fixedFace: '-x', loadFace: '+x', loadForceN: [0, 0, -50] },
        },
        goal: 'minimize',
      },
    ],
    constraints: [
      {
        metric: {
          kind: 'analysis',
          metric: 'fea_min_safety_factor',
          options: { material: 'aluminum-6061', voxelSizeMM: 10, fixedFace: '-x', loadFace: '+x', loadForceN: [0, 0, -50] },
        },
        op: '>=',
        value: 1.0,
      },
    ],
    evaluate: mockEvaluator as never,
  });
  assert.equal(feaSweep.ok, true, !feaSweep.ok ? feaSweep.refusal.message : '');
  if (!feaSweep.ok) return;
  assert.equal(feaSweep.strategy, 'grid');
  assert.equal(feaSweep.totalSamples, 2);
  assert.ok(feaSweep.frontier.length >= 1);
  assert.ok(feaSweep.recommended !== null);
  assert.equal(verifyOutcomeLedgerRecord(feaSweep.outcomeLedgerEntry).valid, true);
  assert.match(feaSweep.sweepLedgerEntry.evidenceHash, /^fnv1a-[0-9a-f]{8}$/);
  assert.deepEqual(doc.parameters, originalParams, 'caller doc parameters must never be mutated');

  // 3. Deterministic LHS sweep with custom aero provider + applyCandidateIndex
  const customAero: OptimizationMetricProvider = {
    id: 'aero-cfd',
    metrics: ['drag_coeff'],
    supports: spec => spec.metric === 'drag_coeff',
    measure: (candDoc) => ({
      ok: true,
      value: Number(candDoc.parameters?.h ?? 20) * 0.02 + Number(candDoc.parameters?.w ?? 30) * 0.01,
      unit: 'Cd',
      providerId: 'aero-cfd',
    }),
  };

  const lhs1 = await runParetoSweepWithEvidence({
    doc,
    strategy: 'lhs',
    sampleCount: 5,
    seed: 1337,
    variables: [
      { parameter: 'h', min: 10, max: 30 },
      { parameter: 'w', min: 20, max: 40 },
    ],
    objectives: [
      { id: 'drag', metric: { kind: 'analysis', metric: 'drag_coeff' }, goal: 'minimize' },
      { id: 'vol', metric: { kind: 'volume' }, goal: 'maximize' },
    ],
    applyCandidateIndex: 2,
    metricProviders: [customAero],
  });
  const lhs2 = await runParetoSweepWithEvidence({
    doc,
    strategy: 'lhs',
    sampleCount: 5,
    seed: 1337,
    variables: [
      { parameter: 'h', min: 10, max: 30 },
      { parameter: 'w', min: 20, max: 40 },
    ],
    objectives: [
      { id: 'drag', metric: { kind: 'analysis', metric: 'drag_coeff' }, goal: 'minimize' },
      { id: 'vol', metric: { kind: 'volume' }, goal: 'maximize' },
    ],
    applyCandidateIndex: 2,
    metricProviders: [customAero],
  });
  assert.equal(lhs1.ok, true);
  assert.equal(lhs2.ok, true);
  if (lhs1.ok && lhs2.ok) {
    assert.equal(lhs1.selectedCandidateIndex, 2);
    assert.deepEqual(lhs1.samples, lhs2.samples, 'LHS with identical seed must be 100% deterministic');
    assert.equal(verifyOutcomeLedgerRecord(lhs1.outcomeLedgerEntry).valid, true);
  }

  // 4. Adversarial input guards
  const tooMany = await runParetoSweepWithEvidence({
    doc,
    strategy: 'lhs',
    sampleCount: MAX_PARETO_SWEEP_SAMPLES + 1,
    variables: [{ parameter: 'h', min: 10, max: 20 }],
    objectives: [
      { metric: { kind: 'mass' }, goal: 'minimize' },
      { metric: { kind: 'volume' }, goal: 'maximize' },
    ],
  });
  assert.equal(tooMany.ok, false);
  if (!tooMany.ok) assert.equal(tooMany.refusal.code, OPTIMIZATION_REFUSAL_CODES.INVALID_INPUT);

  const badStrategy = await handleOptimizationLifecycleTool('optimize_pareto_sweep', {
    doc,
    strategy: 'random_walk',
    variables: [{ parameter: 'h', min: 10, max: 20 }],
    objectives: [
      { metric: { kind: 'mass' }, goal: 'minimize' },
      { metric: { kind: 'volume' }, goal: 'maximize' },
    ],
  });
  assert.equal(badStrategy.ok, false);
  if (!badStrategy.ok) assert.equal(badStrategy.refusal.code, OPTIMIZATION_REFUSAL_CODES.INVALID_INPUT);

  const badGoal = await handleOptimizationLifecycleTool('optimize_multivariate', {
    doc,
    variables: [{ parameter: 'h', min: 10, max: 20 }],
    objective: { kind: 'mass' },
    goal: 'explode',
  });
  assert.equal(badGoal.ok, false);
  if (!badGoal.ok) assert.equal(badGoal.refusal.code, OPTIMIZATION_REFUSAL_CODES.INVALID_INPUT);

  const protoParam = await runGoalSeekWithEvidence(doc, {
    parameter: 'constructor',
    min: 5,
    max: 20,
    metric: { kind: 'mass' },
    target: 10,
  });
  assert.equal(protoParam.ok, false);
  if (!protoParam.ok) assert.equal(protoParam.refusal.code, OPTIMIZATION_REFUSAL_CODES.INVALID_INPUT);

  const unknownAnalysis = await measureOptimizationMetric(doc, { kind: 'analysis', metric: 'nonexistent_metric' });
  assert.equal(unknownAnalysis.ok, false);

  // R2 security & robustness regressions (#4787)
  const evilIdx = await handleOptimizationLifecycleTool('optimize_pareto_sweep', {
    doc,
    variables: [{ parameter: 'h', min: 10, max: 20 }],
    objectives: [
      { metric: { kind: 'mass' }, goal: 'minimize' },
      { metric: { kind: 'volume' }, goal: 'maximize' },
    ],
    applyCandidateIndex: 'evil',
  });
  assert.equal(evilIdx.ok, false);
  if (!evilIdx.ok) assert.equal(evilIdx.refusal.code, OPTIMIZATION_REFUSAL_CODES.INVALID_INPUT);

  const badBoolApply = await handleOptimizationLifecycleTool('optimize_pareto_sweep', {
    doc,
    variables: [{ parameter: 'h', min: 10, max: 20 }],
    objectives: [
      { metric: { kind: 'mass' }, goal: 'minimize' },
      { metric: { kind: 'volume' }, goal: 'maximize' },
    ],
    applyRecommended: 'true',
  });
  assert.equal(badBoolApply.ok, false);
  if (!badBoolApply.ok) assert.equal(badBoolApply.refusal.code, OPTIMIZATION_REFUSAL_CODES.INVALID_INPUT);

  const protoObj = await runParetoSweepWithEvidence({
    doc,
    variables: [{ parameter: 'h', min: 10, max: 20 }],
    objectives: [
      { id: '__proto__', metric: { kind: 'mass' }, goal: 'minimize' },
      { id: 'vol', metric: { kind: 'volume' }, goal: 'maximize' },
    ],
  });
  assert.equal(protoObj.ok, false);
  if (!protoObj.ok) assert.equal(protoObj.refusal.code, OPTIMIZATION_REFUSAL_CODES.INVALID_INPUT);

  const protoKind = await runGoalSeekWithEvidence(doc, {
    parameter: 'h',
    min: 5,
    max: 20,
    metric: { kind: 'constructor' as never },
    target: 10,
  });
  assert.equal(protoKind.ok, false);
  if (!protoKind.ok) assert.equal(protoKind.refusal.code, OPTIMIZATION_REFUSAL_CODES.INVALID_INPUT);

  const throwingProvider: OptimizationMetricProvider = {
    id: 'crash-provider',
    metrics: ['crash_metric'],
    supports: spec => spec.metric === 'crash_metric',
    measure: () => {
      throw new Error('boom inside custom provider');
    },
  };
  const providerFailure = await measureOptimizationMetric(
    doc,
    { kind: 'analysis', metric: 'crash_metric' },
    { metricProviders: [throwingProvider] },
  );
  assert.equal(providerFailure.ok, false);
  assert.equal(providerFailure.providerError, true);
  assert.match(providerFailure.error ?? '', /boom inside custom provider/);

  const sweepProviderFailure = await runParetoSweepWithEvidence({
    doc,
    variables: [{ parameter: 'h', min: 10, max: 20 }],
    objectives: [
      { id: 'crash', metric: { kind: 'analysis', metric: 'crash_metric' }, goal: 'minimize' },
      { id: 'vol', metric: { kind: 'volume' }, goal: 'maximize' },
    ],
    metricProviders: [throwingProvider],
  });
  assert.equal(sweepProviderFailure.ok, false);
  if (!sweepProviderFailure.ok) {
    assert.equal(sweepProviderFailure.refusal.code, OPTIMIZATION_REFUSAL_CODES.METRIC_PROVIDER_FAILED);
  }
});
