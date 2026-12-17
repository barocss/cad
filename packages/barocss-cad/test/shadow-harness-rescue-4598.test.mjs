import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BarocssError,
  KernelOpShadowHarness,
  runShadowFillet,
} from '../dist/plugin/index.js';
import { evaluateCadPart, outputOf } from '../dist/index.js';
import { finishBrepEdges } from '../dist/blend/edge-finish.js';

function makeBox(dx = 20, dy = 20, dz = 10) {
  const snap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [dx, dy] },
      { id: 'b', kind: 'extrude', sketch: 'sk', height: dz },
    ],
  });
  return outputOf(snap, 'b').brep;
}

function firstEdgeName(brep) {
  const edge = brep.edges.find((e) => e.name);
  assert.ok(edge?.name, 'expected a named edge on box B-Rep');
  return edge.name;
}

test('#4598: rescue mode catches RADIUS_EXCEEDS_FACE refusal, validates candidate B-Rep, and records RESCUED report', () => {
  const harness = new KernelOpShadowHarness({ mode: 'rescue' });
  const box = makeBox(20, 20, 10);
  const edge = firstEdgeName(box);

  harness.registerCandidate({
    id: 'fillet-rescue-r1',
    op: 'fillet',
    targetRefusalCodes: ['RADIUS_EXCEEDS_FACE'],
    execute: (input) => finishBrepEdges(input.brep, input.edges, 1, 'fillet', 'rescued_fillet'),
  });

  const outcome = runShadowFillet(
    { brep: box, op: 'fillet', edges: [edge], radius: 50, id: 'too_big_fillet' },
    {
      harness,
      mode: 'rescue',
      rescueValidation: {
        inputBrep: box,
        expectedVolumeChange: 'decrease',
        maxVolumeChangeMm3: 200,
        requestedEdges: [edge],
        validateRescue: ({ candidateBrep }) => ({
          tangentContinuityOk: Boolean(candidateBrep && candidateBrep.faces.length > box.faces.length),
          selfIntersectionFree: true,
        }),
      },
    },
  );

  assert.equal(outcome.usedCandidate, true);
  assert.ok(outcome.report, 'expected ShadowDiffReport');
  assert.equal(outcome.report.verdict, 'RESCUED');
  assert.equal(outcome.report.baseValid, false);
  assert.equal(outcome.report.expValid, true);
  assert.equal(outcome.report.baselineError?.code, 'RADIUS_EXCEEDS_FACE');
  assert.ok(outcome.report.volumeDeltaMm3 !== null && outcome.report.volumeDeltaMm3 < 0);
  assert.equal(outcome.report.rescueValidation?.passed, true);
  assert.equal(outcome.report.rescueValidation?.strictValid, true);
  assert.equal(outcome.report.rescueValidation?.volumeDirectionOk, true);
  assert.equal(outcome.report.rescueValidation?.edgeCoverageOk, true);
  assert.equal(outcome.report.rescueValidation?.tangentContinuityOk, true);

  const summary = harness.summarizeCandidate('fillet-rescue-r1');
  assert.equal(summary.rescueAttemptCount, 1);
  assert.equal(summary.rescuedCount, 1);
  assert.equal(summary.rescueBlockedCount, 0);
  assert.equal(summary.rescueSuccessRate, 1);
});

test('#4598: rescue mode re-throws original baseline error and records BLOCKED_RESCUE_INVALID when candidate is invalid or no-op', () => {
  const harness = new KernelOpShadowHarness({ mode: 'rescue' });
  const box = makeBox(20, 20, 10);
  const edge = firstEdgeName(box);
  const originalErr = new BarocssError('RADIUS_EXCEEDS_FACE', 'fillet radius exceeds adjacent face');

  // Case 1: strict-invalid candidate output
  const invalidCandidate = {
    id: 'bad-rescue',
    op: 'fillet',
    targetRefusalCodes: ['RADIUS_EXCEEDS_FACE'],
    execute: () => ({
      ...box,
      bodies: [],
      faces: [],
    }),
  };

  assert.throws(
    () =>
      harness.run({
        op: 'fillet',
        mode: 'rescue',
        input: { brep: box, edges: [edge] },
        baseline: () => {
          throw originalErr;
        },
        candidate: invalidCandidate,
        rescueValidation: { inputBrep: box, expectedVolumeChange: 'decrease' },
      }),
    (err) => err === originalErr,
  );

  // Case 2: untouched no-op candidate violates fillet volume-decrease & edge-coverage checks
  assert.throws(
    () =>
      harness.run({
        op: 'fillet',
        mode: 'rescue',
        input: { brep: box, edges: [edge] },
        baseline: () => {
          throw originalErr;
        },
        candidate: {
          id: 'bad-rescue',
          op: 'fillet',
          execute: (inp) => inp.brep,
        },
        rescueValidation: { inputBrep: box, expectedVolumeChange: 'decrease', requestedEdges: [edge] },
      }),
    (err) => err === originalErr,
  );

  const reports = harness.getReports('bad-rescue');
  assert.equal(reports.length, 2);
  assert.equal(reports[0].verdict, 'BLOCKED_RESCUE_INVALID');
  assert.equal(reports[0].baselineError?.code, 'RADIUS_EXCEEDS_FACE');
  assert.equal(reports[0].rescueValidation?.strictValid, false);
  assert.equal(reports[1].verdict, 'BLOCKED_RESCUE_INVALID');
  assert.equal(reports[1].rescueValidation?.volumeDirectionOk, false);
  assert.equal(reports[1].rescueValidation?.edgeCoverageOk, false);

  const summary = harness.summarizeCandidate('bad-rescue');
  assert.equal(summary.rescueAttemptCount, 2);
  assert.equal(summary.rescuedCount, 0);
  assert.equal(summary.rescueBlockedCount, 2);
  assert.equal(summary.rescueSuccessRate, 0);
});

test('#4598: refusal-code routing prefers exact targetRefusalCodes match and preserves shadow-compare when baseline succeeds', () => {
  const harness = new KernelOpShadowHarness({ mode: 'rescue' });
  const box = makeBox(20, 20, 10);
  const edge = firstEdgeName(box);

  harness.registerCandidate({
    id: 'wildcard-rescue',
    op: 'fillet',
    execute: () => {
      throw new Error('wildcard should not run when exact refusal code matches');
    },
  });
  harness.registerCandidate({
    id: 'exact-rescue',
    op: 'fillet',
    targetRefusalCodes: ['RADIUS_EXCEEDS_FACE'],
    execute: (inp) => finishBrepEdges(inp.brep, inp.edges, 1, 'fillet', 'exact_rescued'),
  });

  // 1. Exact refusal code routing
  const rescued = harness.route(
    'fillet',
    { brep: box, edges: [edge] },
    () => {
      throw new BarocssError('RADIUS_EXCEEDS_FACE', 'too big');
    },
    { rescueValidation: { inputBrep: box, expectedVolumeChange: 'decrease' } },
  );
  assert.equal(rescued.usedCandidate, true);
  assert.equal(rescued.report?.candidateId, 'exact-rescue');
  assert.equal(rescued.report?.verdict, 'RESCUED');

  // 2. Unmatched refusal code with only a non-matching targeted candidate re-throws cleanly
  const strictHarness = new KernelOpShadowHarness({ mode: 'rescue' });
  strictHarness.registerCandidate({
    id: 'tangent-only',
    op: 'fillet',
    targetRefusalCodes: ['TANGENT_FACES'],
    execute: (inp) => inp.brep,
  });
  const unmatchedErr = new BarocssError('RADIUS_EXCEEDS_FACE', 'unmatched');
  assert.throws(
    () =>
      strictHarness.route('fillet', { brep: box, edges: [edge] }, () => {
        throw unmatchedErr;
      }),
    (err) => err === unmatchedErr,
  );
  assert.equal(strictHarness.getReports().length, 0);

  // 3. Baseline succeeds in rescue mode -> behaves like shadow-compare (returns baseline)
  const parityHarness = new KernelOpShadowHarness({ mode: 'rescue' });
  const baseFillet = finishBrepEdges(box, [edge], 1, 'fillet', 'base_fillet');
  const shadowOutcome = parityHarness.run({
    op: 'fillet',
    mode: 'rescue',
    input: { brep: box, edges: [edge] },
    baseline: () => baseFillet,
    candidate: {
      id: 'parity-cand',
      op: 'fillet',
      execute: () => baseFillet,
    },
  });
  assert.equal(shadowOutcome.usedCandidate, false);
  assert.equal(shadowOutcome.result, baseFillet);
  assert.equal(shadowOutcome.report?.verdict, 'PROMOTE_CANDIDATE');
});
