import assert from 'node:assert/strict';
import test from 'node:test';
import {
  KERNEL_OP_LIFECYCLE_TOOL_NAMES,
  KernelOpLifecycleManager,
  captureRefusalCaseBundle,
  executeCandidateInWorkerSandbox,
  handleKernelOpLifecycleTool,
  parseRefusalCaseBundle,
  replayRefusalCaseBundle,
  serializeRefusalCaseBundle,
  type KernelOpRunReport,
  type RegisteredCandidateRecord,
} from '../src/kernelOpLifecycle.ts';
import type { ShadowCandidateSummary, ShadowDiffReport, ShadowPromotionDecision } from '@barocss/cad/plugin';

test('#4601: MCP lifecycle loop registers candidate, runs rescue in sandbox, and queries reports + promotion gate', async () => {
  assert.ok(KERNEL_OP_LIFECYCLE_TOOL_NAMES.includes('kernel_op_register_candidate'));
  assert.ok(KERNEL_OP_LIFECYCLE_TOOL_NAMES.includes('kernel_op_run'));
  assert.ok(KERNEL_OP_LIFECYCLE_TOOL_NAMES.includes('kernel_op_get_reports'));

  const manager = new KernelOpLifecycleManager();
  const resolveBaseline = () => () => {
    const err = new Error('[RADIUS_EXCEEDS_FACE] fillet radius exceeds adjacent face') as Error & { code?: string };
    err.code = 'INPUT';
    throw err;
  };

  // 1. Register candidate
  const reg = (await handleKernelOpLifecycleTool(
    manager,
    'kernel_op_register_candidate',
    {
      id: 'cand-fillet-r1',
      op: 'fillet',
      targetRefusalCodes: ['RADIUS_EXCEEDS_FACE'],
      code: 'return { rescued: true, radius: 1, edge: input.edge };',
      description: 'Clamped analytic fallback for oversized fillet radius',
    },
    resolveBaseline,
  )) as RegisteredCandidateRecord;
  assert.equal(reg.id, 'cand-fillet-r1');

  // 2. Run in rescue mode
  const runOutcome = (await handleKernelOpLifecycleTool(
    manager,
    'kernel_op_run',
    {
      op: 'fillet',
      mode: 'rescue',
      input: { edge: 'b.bottom|b.side0', radius: 50 },
      timeoutMs: 1000,
    },
    resolveBaseline,
  )) as KernelOpRunReport<{ rescued: boolean; radius: number; edge: string }>;
  assert.equal(runOutcome.ok, true);
  assert.equal(runOutcome.usedCandidate, true);
  assert.equal(runOutcome.baselineErrorCode, 'RADIUS_EXCEEDS_FACE');
  assert.deepEqual(runOutcome.result, { rescued: true, radius: 1, edge: 'b.bottom|b.side0' });
  assert.equal(runOutcome.report?.verdict, 'RESCUED');

  // 3. Query reports & summary
  const reportRes = (await handleKernelOpLifecycleTool(
    manager,
    'kernel_op_get_reports',
    { candidateId: 'cand-fillet-r1' },
    resolveBaseline,
  )) as { reports: readonly ShadowDiffReport[]; summary?: ShadowCandidateSummary };
  assert.equal(reportRes.reports.length, 1);
  assert.equal(reportRes.summary?.rescueAttemptCount, 1);
  assert.equal(reportRes.summary?.rescuedCount, 1);
  assert.equal(reportRes.summary?.rescueSuccessRate, 1);

  // 4. Evaluate promotion gate
  const gate = (await handleKernelOpLifecycleTool(
    manager,
    'kernel_op_evaluate_promotion',
    { candidateId: 'cand-fillet-r1', policy: { minRuns: 1 } },
    resolveBaseline,
  )) as ShadowPromotionDecision;
  assert.equal(gate.candidateId, 'cand-fillet-r1');
  assert.equal(typeof gate.promoted, 'boolean');
});

test('#4601: sandbox blocks forbidden APIs and terminates timeout loops without killing host', async () => {
  // 1. Forbidden filesystem / network APIs rejected statically
  const policyRes = await executeCandidateInWorkerSandbox('return require("node:fs").readFileSync("/etc/passwd");', {});
  assert.equal(policyRes.ok, false);
  assert.equal(policyRes.errorCode, 'SANDBOX_POLICY_VIOLATION');

  const fetchRes = await executeCandidateInWorkerSandbox('return fetch("https://example.com");', {});
  assert.equal(fetchRes.ok, false);
  assert.equal(fetchRes.errorCode, 'SANDBOX_POLICY_VIOLATION');

  // 2. Infinite loop terminated cleanly by worker timeout
  const timeoutRes = await executeCandidateInWorkerSandbox('while (true) {}', {}, { timeoutMs: 120 });
  assert.equal(timeoutRes.ok, false);
  assert.equal(timeoutRes.errorCode, 'SANDBOX_TIMEOUT');

  // 3. Manager records BLOCKED_RESCUE_INVALID when sandbox fails
  const manager = new KernelOpLifecycleManager();
  manager.registerCandidate({
    id: 'bad-timeout-cand',
    op: 'fillet',
    targetRefusalCodes: ['RADIUS_EXCEEDS_FACE'],
    code: 'while (true) {}',
  });
  const outcome = await manager.runWithSandbox({
    op: 'fillet',
    mode: 'rescue',
    input: { edge: 'e0' },
    baseline: () => {
      throw new Error('[RADIUS_EXCEEDS_FACE] too big');
    },
    sandbox: { timeoutMs: 120 },
  });
  assert.equal(outcome.ok, false);
  assert.equal(outcome.usedCandidate, false);
  assert.equal(outcome.sandboxErrorCode, 'SANDBOX_TIMEOUT');
  assert.equal(outcome.report?.verdict, 'BLOCKED_RESCUE_INVALID');
});

test('#4601: refusal-case bundle serializes and replays the exact refusal code', () => {
  const input = { brepId: 'box_20x20x10', edges: ['b.bottom|b.side0'], radius: 50 };
  const err = new Error('[RADIUS_EXCEEDS_FACE] edge b.bottom|b.side0: fillet 50 mm exceeds wall');

  const bundle = captureRefusalCaseBundle('fillet', input, err, 'case-oversize-r50');
  const reopened = parseRefusalCaseBundle<typeof input>(serializeRefusalCaseBundle(bundle));

  assert.equal(reopened.id, 'case-oversize-r50');
  assert.equal(reopened.op, 'fillet');
  assert.equal(reopened.refusalCode, 'RADIUS_EXCEEDS_FACE');
  assert.deepEqual(reopened.input, input);

  const replay = replayRefusalCaseBundle(reopened, (inp) => {
    if (inp.radius > 10) throw new Error('[RADIUS_EXCEEDS_FACE] exceeds wall');
    return { ok: true };
  });
  assert.equal(replay.reproduced, true);
  assert.equal(replay.expectedCode, 'RADIUS_EXCEEDS_FACE');
  assert.equal(replay.actualCode, 'RADIUS_EXCEEDS_FACE');
});
