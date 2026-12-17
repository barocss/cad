import assert from 'node:assert/strict';
import test from 'node:test';
import { emptyDoc, withNode, type StudioDoc } from '@barocss/cad-model/doc';
import {
  OPTIMIZATION_LIFECYCLE_TOOL_NAMES,
  OPTIMIZATION_LIFECYCLE_TOOLS,
  OPTIMIZATION_REFUSAL_CODES,
  handleOptimizationLifecycleTool,
  runGoalSeekWithEvidence,
  runMultivariateOptimizationWithEvidence,
  runParetoSweepWithEvidence,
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
