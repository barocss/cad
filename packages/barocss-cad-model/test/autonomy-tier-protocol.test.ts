import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AutonomyPolicyError,
  AutonomyToolRegistry,
  BUILT_IN_MCP_TOOL_RISK_DESCRIPTORS,
  DEFAULT_APPROVAL_TTL_MS,
  DEFAULT_SESSION_AUTONOMY_TIER,
  SESSION_AUTONOMY_TIERS,
  TOOL_RISK_TIERS,
  approvePendingCall,
  createAutonomySession,
  createDefaultAutonomyToolRegistry,
  deescalateSessionTier,
  escalateSessionTier,
  executeApprovedCall,
  executeApprovedCallAsync,
  expirePendingApprovals,
  getAuditLog,
  getPendingApproval,
  getSessionTier,
  invokeToolWithAutonomy,
  invokeToolWithAutonomyAsync,
  isToolAllowedInSessionTier,
  listPendingApprovals,
  maxRiskTierForSession,
  rejectPendingCall,
  requiredSessionTierForRisk,
  type ToolRiskDescriptor,
} from '../src/commands/autonomyPolicy';

test('tool risk registry enforces explicit valid riskTier and classifies built-in manufacturing/export tools as consequential', () => {
  const reg = new AutonomyToolRegistry();

  // Unclassified / invalid riskTier registrations are strictly refused
  for (const bad of [
    { name: 'mystery_tool' },
    { name: 'bad_tier_tool', riskTier: 'admin' },
    { name: 'null_tier_tool', riskTier: null },
    { name: '   ', riskTier: 'read' },
  ] as unknown as ToolRiskDescriptor[]) {
    assert.throws(
      () => reg.registerTool(bad),
      (err: unknown) =>
        err instanceof AutonomyPolicyError
        && (err.code === 'UNCLASSIFIED_TOOL' || err.code === 'INVALID_TOOL_NAME'),
    );
  }

  // Valid registration freezes descriptor against post-registration downgrade tampering
  const registered = reg.registerTool({
    name: 'export_manufacturing_pack',
    riskTier: 'consequential',
    consequentialKind: 'manufacturing_export',
    description: 'Export STEP + 3MF + BOM manufacturing package',
  });
  assert.equal(registered.riskTier, 'consequential');
  assert.throws(() => {
    (registered as { riskTier: string }).riskTier = 'read';
  }, TypeError);

  // Duplicate tool registration refused unless allowOverride=true
  assert.throws(
    () => reg.registerTool({ name: 'export_manufacturing_pack', riskTier: 'read' }),
    (err: unknown) => err instanceof AutonomyPolicyError && err.code === 'DUPLICATE_TOOL',
  );

  // Default registry covers all 10 core MCP tools and classifies manufacturing/export/delete/transfer as consequential
  const defaults = createDefaultAutonomyToolRegistry();
  const coreMcpTools = [
    'doc_create', 'doc_open', 'doc_save', 'feature_add', 'feature_modify',
    'parameter_set', 'check', 'export_snapshot', 'export_step', 'batch',
  ];
  for (const name of coreMcpTools) {
    assert.ok(defaults.hasTool(name), `default registry missing core MCP tool "${name}"`);
  }
  assert.equal(defaults.getTool('check')?.riskTier, 'read');
  assert.equal(defaults.getTool('export_snapshot')?.riskTier, 'read');
  assert.equal(defaults.getTool('manufacturing_validate')?.riskTier, 'read');
  assert.equal(defaults.getTool('proposals')?.riskTier, 'propose');
  assert.equal(defaults.getTool('feature_add')?.riskTier, 'mutate_doc');
  assert.equal(defaults.getTool('manufacturing_generate')?.riskTier, 'mutate_doc');
  assert.equal(defaults.getTool('export_step')?.riskTier, 'consequential');
  assert.equal(defaults.getTool('export_3mf')?.riskTier, 'consequential');
  assert.equal(defaults.getTool('export_manufacturing_pack')?.riskTier, 'consequential');
  assert.equal(defaults.getTool('manufacturing_export')?.riskTier, 'consequential');
  assert.equal(defaults.getTool('delete_document')?.riskTier, 'consequential');
  assert.equal(defaults.getTool('external_transfer')?.riskTier, 'consequential');
  assert.ok(BUILT_IN_MCP_TOOL_RISK_DESCRIPTORS.length >= 25);
});

test('end-to-end #4973 flow: observe_only session queues manufacturing export for human approval, executes once after approval, and writes immutable audit trail', () => {
  const t0 = 1_700_000_000_000;
  const session = createAutonomySession({
    sessionId: 'sess-mfg-01',
    actor: 'agent:cad-assistant',
    now: t0,
  });

  // 1. Default session autonomy tier is strictly lowest ('observe_only')
  assert.equal(DEFAULT_SESSION_AUTONOMY_TIER, 'observe_only');
  assert.equal(session.tier, 'observe_only');
  assert.equal(getSessionTier(session), 'observe_only');
  assert.equal(session.defaultApprovalTtlMs, DEFAULT_APPROVAL_TTL_MS);

  // 2. Read-only tool runs immediately inside observe_only
  let checkCalls = 0;
  const readRes = invokeToolWithAutonomy(session, {
    toolName: 'manufacturing_validate',
    args: { partId: 'bracket_01', minWallMm: 1.2 },
    actor: 'agent:cad-assistant',
    now: t0 + 1000,
    execute: (args) => {
      checkCalls += 1;
      return { printable: true, partId: args.partId };
    },
  });
  assert.equal(readRes.status, 'executed');
  assert.equal(checkCalls, 1);
  assert.equal(readRes.riskTier, 'read');
  assert.deepEqual(readRes.result, { printable: true, partId: 'bracket_01' });

  // 3. Consequential manufacturing export in observe_only MUST NOT execute; creates pending approval
  let exportExecutions = 0;
  const mutableArgs: Record<string, unknown> = {
    format: '3mf',
    outputPath: 'out/bracket_01.3mf',
    apiKey: 'super-secret-key-123',
  };
  const callRes = invokeToolWithAutonomy(session, {
    toolName: 'export_manufacturing_pack',
    args: mutableArgs,
    actor: 'agent:cad-assistant',
    expectedEffect: 'Write fabrication 3MF + STEP package to out/bracket_01.3mf',
    approvalTtlMs: 60_000,
    now: t0 + 2000,
    execute: () => {
      exportExecutions += 1;
      return { exported: true };
    },
  });
  assert.equal(exportExecutions, 0, 'above-tier consequential call must NOT execute before human approval');
  assert.equal(callRes.status, 'approval_required');
  assert.equal(callRes.toolName, 'export_manufacturing_pack');
  assert.equal(callRes.riskTier, 'consequential');
  assert.equal(callRes.requiredSessionTier, 'autonomous_sim');
  assert.equal(callRes.currentSessionTier, 'observe_only');
  assert.equal(callRes.expiresAt, t0 + 62_000);
  assert.match(callRes.argSummary, /bracket_01\.3mf/);
  assert.ok(!callRes.argSummary.includes('super-secret-key-123'), 'secret values must be redacted in argSummary');
  assert.match(callRes.argSummary, /\[REDACTED\]/);
  assert.equal(callRes.expectedEffect, 'Write fabrication 3MF + STEP package to out/bracket_01.3mf');
  assert.equal(listPendingApprovals(session).length, 1);

  // Tamper caller's original args object after queueing: approved execution must still see frozen snapshot
  mutableArgs.outputPath = '/etc/passwd';

  // 4. Attempting to execute BEFORE approval is strictly refused (APPROVAL_REQUIRED)
  const unapprovedExec = executeApprovedCall(
    session,
    callRes.approvalId,
    () => {
      exportExecutions += 1;
      return { exported: true };
    },
    { actor: 'agent:cad-assistant', now: t0 + 3000 },
  );
  assert.equal(unapprovedExec.status, 'refused');
  assert.equal(unapprovedExec.code, 'APPROVAL_REQUIRED');
  assert.equal(exportExecutions, 0);

  // 5. Human reviews pending approval and approves
  const approved = approvePendingCall(
    session,
    callRes.approvalId,
    'human:jinho',
    t0 + 10_000,
    'Verified wall thickness and STEP tolerances',
  );
  assert.equal(approved.ok, true);
  if (approved.ok) {
    assert.equal(approved.approval.status, 'approved');
    assert.equal(approved.approval.decidedBy, 'human:jinho');
  }
  assert.equal(listPendingApprovals(session).length, 0);

  // 6. Execute approved call ONCE with frozen args (re-entrancy attempt inside execute must fail!)
  let reentrantOutcome: ReturnType<typeof executeApprovedCall> | undefined;
  let observedPath = '';
  const execRes = executeApprovedCall(
    session,
    callRes.approvalId,
    (frozenArgs) => {
      exportExecutions += 1;
      observedPath = String(frozenArgs.outputPath);
      reentrantOutcome = executeApprovedCall(
        session,
        callRes.approvalId,
        () => {
          exportExecutions += 1;
          return { reentered: true };
        },
        { actor: 'agent:cad-assistant', now: t0 + 11_000 },
      );
      return { file: observedPath, bytes: 42_000 };
    },
    { actor: 'agent:cad-assistant', now: t0 + 11_000 },
  );
  assert.equal(execRes.status, 'executed');
  assert.equal(exportExecutions, 1);
  assert.equal(observedPath, 'out/bracket_01.3mf', 'must use frozen snapshot immune to caller arg mutation');
  assert.equal(execRes.approvedBy, 'human:jinho');
  assert.deepEqual(execRes.result, { file: 'out/bracket_01.3mf', bytes: 42_000 });
  assert.equal(reentrantOutcome?.status, 'refused');
  assert.equal(reentrantOutcome?.status === 'refused' ? reentrantOutcome.code : null, 'APPROVAL_ALREADY_USED');

  // 7. Replay attempt after execution is strictly refused (single-use token)
  const replay = executeApprovedCall(
    session,
    callRes.approvalId,
    () => {
      exportExecutions += 1;
      return { replayed: true };
    },
    { actor: 'agent:cad-assistant', now: t0 + 12_000 },
  );
  assert.equal(replay.status, 'refused');
  assert.equal(replay.code, 'APPROVAL_ALREADY_USED');
  assert.equal(exportExecutions, 1);

  // 8. Audit trail records entire lifecycle in order and is immutable
  const audit = getAuditLog(session);
  assert.deepEqual(
    audit.map((e) => e.event),
    [
      'session_started',
      'tool_executed',
      'approval_requested',
      'tool_refused',
      'approval_granted',
      'tool_refused',
      'tool_executed',
      'tool_refused',
    ],
  );
  assert.equal(audit[0].actor, 'agent:cad-assistant');
  assert.equal(audit[0].sessionTier, 'observe_only');
  assert.equal(audit[4].actor, 'human:jinho');
  assert.equal(audit[6].approvedBy, 'human:jinho');
  assert.equal(audit[6].toolName, 'export_manufacturing_pack');
  assert.equal(audit[6].riskTier, 'consequential');
  assert.equal(audit[6].outcome, 'executed');
  assert.ok(audit.every((e, i) => e.seq === i + 1 && e.isoTimestamp.endsWith('Z')));
  assert.throws(() => {
    (audit as unknown as unknown[]).push({});
  }, TypeError);
  assert.throws(() => {
    (audit[0] as { actor: string }).actor = 'tampered';
  }, TypeError);
});

test('expired and rejected approvals are strictly refused and NEVER auto-executed', async () => {
  const t0 = 1_700_000_100_000;
  const session = createAutonomySession({
    sessionId: 'sess-exp-01',
    actor: 'agent:planner',
    now: t0,
    defaultApprovalTtlMs: 30_000,
  });

  // Case A: Pending call expires BEFORE human approves -> approve & execute both refuse APPROVAL_EXPIRED
  let ranA = 0;
  const reqA = invokeToolWithAutonomy(session, {
    toolName: 'export_step',
    args: { out: 'part.step' },
    actor: 'agent:planner',
    now: t0 + 1000,
    execute: () => { ranA += 1; return 'step'; },
  });
  assert.equal(reqA.status, 'approval_required');
  if (reqA.status !== 'approval_required') return;

  const lateApprove = approvePendingCall(session, reqA.approvalId, 'human:alice', t0 + 31_001);
  assert.equal(lateApprove.ok, false);
  if (!lateApprove.ok) assert.equal(lateApprove.code, 'APPROVAL_EXPIRED');

  const lateExecA = executeApprovedCall(
    session,
    reqA.approvalId,
    () => { ranA += 1; return 'step'; },
    { now: t0 + 31_002 },
  );
  assert.equal(lateExecA.status, 'refused');
  assert.equal(lateExecA.code, 'APPROVAL_EXPIRED');
  assert.equal(ranA, 0);

  // Case B: Pending call is approved, then expires BEFORE execution -> still refused APPROVAL_EXPIRED (never auto-executes)
  let ranB = 0;
  const reqB = await invokeToolWithAutonomyAsync(session, {
    toolName: 'manufacturing_export',
    args: { out: 'job.3mf' },
    actor: 'agent:planner',
    approvalTtlMs: 10_000,
    now: t0 + 40_000,
    execute: async () => { ranB += 1; return '3mf'; },
  });
  assert.equal(reqB.status, 'approval_required');
  if (reqB.status !== 'approval_required') return;
  const okB = approvePendingCall(session, reqB.approvalId, 'human:alice', t0 + 42_000);
  assert.equal(okB.ok, true);

  const expiredIds = expirePendingApprovals(session, t0 + 50_001);
  assert.deepEqual(expiredIds, [reqB.approvalId]);
  assert.equal(getPendingApproval(session, reqB.approvalId)?.status, 'expired');

  const lateExecB = await executeApprovedCallAsync(
    session,
    reqB.approvalId,
    async () => { ranB += 1; return '3mf'; },
    { now: t0 + 50_002 },
  );
  assert.equal(lateExecB.status, 'refused');
  assert.equal(lateExecB.code, 'APPROVAL_EXPIRED');
  assert.equal(ranB, 0);

  // Case C: Human rejects pending call -> cannot approve or execute afterward
  let ranC = 0;
  const reqC = invokeToolWithAutonomy(session, {
    toolName: 'delete_body',
    args: { bodyId: 'housing_main' },
    actor: 'agent:planner',
    now: t0 + 60_000,
    execute: () => { ranC += 1; return true; },
  });
  assert.equal(reqC.status, 'approval_required');
  if (reqC.status !== 'approval_required') return;

  const rejC = rejectPendingCall(session, reqC.approvalId, 'human:alice', 'Keep housing body intact', t0 + 61_000);
  assert.equal(rejC.ok, true);
  const approveAfterReject = approvePendingCall(session, reqC.approvalId, 'human:bob', t0 + 62_000);
  assert.equal(approveAfterReject.ok, false);
  if (!approveAfterReject.ok) assert.equal(approveAfterReject.code, 'APPROVAL_REJECTED');

  const execAfterReject = executeApprovedCall(
    session,
    reqC.approvalId,
    () => { ranC += 1; return true; },
    { now: t0 + 63_000 },
  );
  assert.equal(execAfterReject.status, 'refused');
  assert.equal(execAfterReject.code, 'APPROVAL_REJECTED');
  assert.equal(ranC, 0);

  const auditEvents = getAuditLog(session).map((e) => e.event);
  assert.ok(auditEvents.includes('approval_expired'));
  assert.ok(auditEvents.includes('approval_rejected'));
});

test('explicit session tier escalation/deescalation enforces tier matrix and blocks unregistered tools and implicit elevation', async () => {
  const t0 = 1_700_000_200_000;

  // Starting above observe_only without explicit escalationReason is refused
  assert.throws(
    () => createAutonomySession({ sessionId: 'bad-init', actor: 'agent:x', initialTier: 'supervised_edit', now: t0 }),
    (err: unknown) => err instanceof AutonomyPolicyError && err.code === 'EXPLICIT_ESCALATION_REQUIRED',
  );

  // Invalid timestamps / TTLs / actors refused
  assert.throws(
    () => createAutonomySession({ sessionId: 'bad-ts', actor: 'agent:x', now: Number.NaN }),
    (err: unknown) => err instanceof AutonomyPolicyError && err.code === 'INVALID_TIMESTAMP',
  );
  assert.throws(
    () => createAutonomySession({ sessionId: 'bad-ttl', actor: 'agent:x', defaultApprovalTtlMs: -10, now: t0 }),
    (err: unknown) => err instanceof AutonomyPolicyError && err.code === 'INVALID_TTL',
  );

  // Verify full 4x4 tier permission matrix
  assert.equal(TOOL_RISK_TIERS.length, 4);
  assert.equal(SESSION_AUTONOMY_TIERS.length, 4);
  for (const sTier of SESSION_AUTONOMY_TIERS) {
    const maxRisk = maxRiskTierForSession(sTier);
    assert.equal(requiredSessionTierForRisk(maxRisk), sTier);
    for (const rTier of TOOL_RISK_TIERS) {
      const expected = TOOL_RISK_TIERS.indexOf(rTier) <= TOOL_RISK_TIERS.indexOf(maxRisk);
      assert.equal(isToolAllowedInSessionTier(rTier, sTier), expected, `${rTier} in ${sTier}`);
    }
  }

  const session = createAutonomySession({ sessionId: 'sess-esc-01', actor: 'agent:designer', now: t0 });

  // Unregistered tool invocation is strictly refused without executing
  let unregCalls = 0;
  const unregRes = invokeToolWithAutonomy(session, {
    toolName: 'unclassified_shell_exec',
    actor: 'agent:designer',
    now: t0 + 100,
    execute: () => { unregCalls += 1; return 'bad'; },
  });
  assert.equal(unregRes.status, 'refused');
  assert.equal(unregRes.code, 'UNREGISTERED_TOOL');
  assert.equal(unregCalls, 0);

  // Escalate observe_only -> propose_only -> supervised_edit -> autonomous_sim
  escalateSessionTier(session, 'propose_only', 'human:lead', 'Allow modeling proposals', t0 + 1000);
  assert.equal(session.tier, 'propose_only');
  assert.equal(
    invokeToolWithAutonomy(session, { toolName: 'modeling_propose', actor: 'agent:designer', now: t0 + 1100, execute: () => 'ok' }).status,
    'executed',
  );
  assert.equal(
    invokeToolWithAutonomy(session, { toolName: 'feature_add', actor: 'agent:designer', now: t0 + 1200, execute: () => 'ok' }).status,
    'approval_required',
  );

  escalateSessionTier(session, 'supervised_edit', 'human:lead', 'Allow parametric feature edits', t0 + 2000);
  assert.equal(
    invokeToolWithAutonomy(session, { toolName: 'feature_add', actor: 'agent:designer', now: t0 + 2100, execute: () => 'added' }).status,
    'executed',
  );
  assert.equal(
    invokeToolWithAutonomy(session, { toolName: 'export_step', actor: 'agent:designer', now: t0 + 2200, execute: () => 'step' }).status,
    'approval_required',
  );

  escalateSessionTier(session, 'autonomous_sim', 'human:lead', 'Authorized batch STEP export run', t0 + 3000);
  assert.equal(
    invokeToolWithAutonomy(session, { toolName: 'export_step', actor: 'agent:designer', now: t0 + 3100, execute: () => 'step' }).status,
    'executed',
  );

  // Deescalate back to observe_only and verify consequential call is gated again
  deescalateSessionTier(session, 'observe_only', 'human:lead', 'Batch run complete; lock session', t0 + 4000);
  assert.equal(session.tier, 'observe_only');
  assert.equal(
    invokeToolWithAutonomy(session, { toolName: 'export_step', actor: 'agent:designer', now: t0 + 4100, execute: () => 'step' }).status,
    'approval_required',
  );

  // Failed executor after approval consumes token and logs execution_failed
  const failReq = await invokeToolWithAutonomyAsync(session, {
    toolName: 'export_stl',
    args: { out: 'fail.stl' },
    actor: 'agent:designer',
    now: t0 + 5000,
    execute: async () => 'unused',
  });
  assert.equal(failReq.status, 'approval_required');
  if (failReq.status === 'approval_required') {
    assert.equal(approvePendingCall(session, failReq.approvalId, 'human:lead', t0 + 5100).ok, true);
    const failExec = await executeApprovedCallAsync(
      session,
      failReq.approvalId,
      async () => { throw new Error('disk full'); },
      { now: t0 + 5200 },
    );
    assert.equal(failExec.status, 'execution_failed');
    if (failExec.status === 'execution_failed') assert.equal(failExec.error, 'disk full');
    const retryAfterFail = executeApprovedCall(session, failReq.approvalId, () => 'retry', { now: t0 + 5300 });
    assert.equal(retryAfterFail.status, 'refused');
    assert.equal(retryAfterFail.code, 'APPROVAL_ALREADY_USED');
  }
});

test('R2 security & boundary invariants: __proto__ smuggling, shared DAG cloning, Date/Uint8Array, exact now === expiresAt, and failed decision auditing', () => {
  const t0 = 1_700_000_300_000;
  const session = createAutonomySession({
    sessionId: 'sess-sec-01',
    actor: 'agent:auditor',
    now: t0,
    defaultApprovalTtlMs: 10_000,
  });

  // 1. Prototype smuggling, shared non-cyclic DAG, Date, and Uint8Array preservation
  const smuggled = JSON.parse('{"__proto__":{"isAdmin":true},"outputPath":"out/part.step"}') as Record<string, unknown>;
  const sharedMeta = { unit: 'mm', revision: 7 };
  const stamp = new Date(t0);
  const bytes = new Uint8Array([1, 2, 3, 4]);
  const req1 = invokeToolWithAutonomy(session, {
    toolName: 'export_step',
    args: { ...smuggled, refA: sharedMeta, refB: sharedMeta, createdAt: stamp, payload: bytes },
    actor: 'agent:auditor',
    now: t0 + 100,
    execute: () => 'unused',
  });
  assert.equal(req1.status, 'approval_required');
  if (req1.status !== 'approval_required') return;
  assert.ok(!req1.argSummary.includes('[Circular]'), `shared DAG must not be marked circular: ${req1.argSummary}`);
  assert.match(req1.argSummary, /Uint8Array\(4B\)/);

  // Mutate original sharedMeta, Date, and Uint8Array after queueing
  sharedMeta.revision = 999;
  stamp.setFullYear(1999);
  bytes[0] = 255;

  const appr1 = approvePendingCall(session, req1.approvalId, 'human:sec', t0 + 200);
  assert.equal(appr1.ok, true);
  // Double-approve fails AND logs decision_refused to audit trail
  const dupApprove = approvePendingCall(session, req1.approvalId, 'human:sec2', t0 + 250);
  assert.equal(dupApprove.ok, false);
  if (!dupApprove.ok) {
    assert.equal(dupApprove.code, 'APPROVAL_ALREADY_APPROVED');
    assert.equal(dupApprove.auditEntry?.event, 'tool_refused');
    assert.equal(dupApprove.auditEntry?.outcome, 'decision_refused');
  }

  let captured: Readonly<Record<string, unknown>> | undefined;
  const exec1 = executeApprovedCall(
    session,
    req1.approvalId,
    (frozenArgs) => {
      captured = frozenArgs;
      return true;
    },
    { now: t0 + 300 },
  );
  assert.equal(exec1.status, 'executed');
  assert.ok(captured);
  assert.equal(Object.getPrototypeOf(captured), null, 'frozen args root must have null prototype');
  assert.equal('isAdmin' in captured!, false, '__proto__ property must not pollute frozen args');
  assert.equal(({} as { isAdmin?: unknown }).isAdmin, undefined, 'Object.prototype must not be polluted');
  assert.equal(Object.getPrototypeOf(captured!.refA), null);
  assert.equal(Object.getPrototypeOf(captured!.refB), null);
  assert.deepEqual({ ...(captured!.refA as Record<string, unknown>) }, { unit: 'mm', revision: 7 });
  assert.deepEqual({ ...(captured!.refB as Record<string, unknown>) }, { unit: 'mm', revision: 7 });
  assert.ok(captured!.createdAt instanceof Date);
  assert.equal((captured!.createdAt as Date).getTime(), t0);
  assert.ok(captured!.payload instanceof Uint8Array);
  assert.deepEqual([...(captured!.payload as Uint8Array)], [1, 2, 3, 4]);

  // 2. Exact expiration boundary (now === expiresAt) MUST return APPROVAL_EXPIRED with 0 executions
  let boundaryCalls = 0;
  const req2 = invokeToolWithAutonomy(session, {
    toolName: 'export_stl',
    args: { out: 'boundary.stl' },
    actor: 'agent:auditor',
    approvalTtlMs: 5000,
    now: t0 + 1000,
    execute: () => { boundaryCalls += 1; return 'stl'; },
  });
  assert.equal(req2.status, 'approval_required');
  if (req2.status !== 'approval_required') return;
  assert.equal(req2.expiresAt, t0 + 6000);
  const exactBoundaryApprove = approvePendingCall(session, req2.approvalId, 'human:sec', t0 + 6000);
  assert.equal(exactBoundaryApprove.ok, false);
  if (!exactBoundaryApprove.ok) assert.equal(exactBoundaryApprove.code, 'APPROVAL_EXPIRED');
  const exactBoundaryExec = executeApprovedCall(
    session,
    req2.approvalId,
    () => { boundaryCalls += 1; return 'stl'; },
    { now: t0 + 6000 },
  );
  assert.equal(exactBoundaryExec.status, 'refused');
  assert.equal(exactBoundaryExec.code, 'APPROVAL_EXPIRED');
  assert.equal(boundaryCalls, 0);

  // 3. Unknown approvalId decision attempt is logged to audit trail
  const missingDecision = rejectPendingCall(session, 'apr_missing_999', 'human:sec', 'Unknown ID', t0 + 7000);
  assert.equal(missingDecision.ok, false);
  if (!missingDecision.ok) {
    assert.equal(missingDecision.code, 'APPROVAL_NOT_FOUND');
    assert.equal(missingDecision.auditEntry?.event, 'tool_refused');
    assert.equal(missingDecision.auditEntry?.code, 'APPROVAL_NOT_FOUND');
  }
});
