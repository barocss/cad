import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_LEARNING_MEMORY_CONFIG,
  DEFAULT_REPAIR_BUDGET_POLICY,
  OutcomeLedger,
  RepairLoopBudgetController,
  adjudicateVerification,
  evaluateIntakeAmbiguityGate,
  validateLearningMemoryIsolation,
} from '../src/repairLoopBudget.ts';

test('Issue #3710: budget exhaustion escalates to human review and blocks silent delivery', () => {
  const ctrl = new RepairLoopBudgetController({
    defaultAutoRepairs: 1,
    maxAttempts: 3,
    requireStrategyChangeOnRepeatFailure: true,
  });

  // Attempt 1 fails -> 1 automatic retry allowed
  const s1 = ctrl.recordAttempt({
    strategyId: 'fillet-reduce-radius',
    passed: false,
    failureSignature: 'FILLET_RADIUS_TOO_LARGE:edge_1',
    elapsedMs: 120,
    tokensUsed: 400,
  });
  assert.equal(s1.decision, 'retry_auto');
  assert.equal(s1.allowDelivery, false);
  assert.equal(s1.requiresHumanReview, false);

  // Attempt 2 fails with a different failure after defaultAutoRepairs -> requires strategy revision
  const s2 = ctrl.recordAttempt({
    strategyId: 'chamfer-fallback',
    passed: false,
    failureSignature: 'NON_MANIFOLD:shell_0',
    elapsedMs: 180,
    tokensUsed: 500,
  });
  assert.equal(s2.decision, 'revise_strategy');
  assert.equal(s2.allowDelivery, false);
  assert.equal(s2.requiresStrategyChange, true);

  // Attempt 3 hits hard cap -> must escalate to human review with allowDelivery = false
  const s3 = ctrl.recordAttempt({
    strategyId: 'rebuild-sketch',
    passed: false,
    failureSignature: 'NON_MANIFOLD:shell_0',
    elapsedMs: 150,
    tokensUsed: 600,
  });
  assert.equal(s3.decision, 'escalate_human_review');
  assert.equal(s3.allowDelivery, false);
  assert.equal(s3.requiresHumanReview, true);
  assert.equal(s3.escalationReason, 'attempt_budget_exhausted');
  assert.equal(s3.state.escalated, true);
  assert.equal(s3.state.attemptsUsed, 3);
});

test('Issue #3710: repeated failure with unchanged strategy and time/token budgets escalate immediately', () => {
  const repeatCtrl = new RepairLoopBudgetController({ maxAttempts: 4 });
  repeatCtrl.recordAttempt({ strategyId: 's1', passed: false, failureSignature: 'ERR_A' });
  const repeatVerdict = repeatCtrl.recordAttempt({ strategyId: 's1', passed: false, failureSignature: 'ERR_A' });
  assert.equal(repeatVerdict.decision, 'escalate_human_review');
  assert.equal(repeatVerdict.allowDelivery, false);
  assert.equal(repeatVerdict.escalationReason, 'repeated_failure_unresolved');

  const timeCtrl = new RepairLoopBudgetController({ maxAttempts: 5, maxElapsedMs: 500 });
  const timeVerdict = timeCtrl.recordAttempt({ strategyId: 's1', passed: false, failureSignature: 'ERR_B', elapsedMs: 550 });
  assert.equal(timeVerdict.decision, 'escalate_human_review');
  assert.equal(timeVerdict.escalationReason, 'time_budget_exhausted');
  assert.equal(timeVerdict.allowDelivery, false);

  const tokCtrl = new RepairLoopBudgetController({ maxAttempts: 5, maxTokens: 1000 });
  const tokVerdict = tokCtrl.recordAttempt({ strategyId: 's1', passed: false, failureSignature: 'ERR_C', tokensUsed: 1200 });
  assert.equal(tokVerdict.decision, 'escalate_human_review');
  assert.equal(tokVerdict.escalationReason, 'token_budget_exhausted');
  assert.equal(tokVerdict.allowDelivery, false);
});

test('Issue #3710: visual PASS can never override deterministic FAIL and requires hash-bound camera citation', () => {
  const artifactHash = 'a'.repeat(64);
  const camera = { view: 'iso', position: [100, 100, 80] as const, target: [0, 0, 0] as const };

  // Deterministic FAIL + Visual PASS -> stays FAIL, visualOverrideBlocked = true, allowDelivery = false
  const blocked = adjudicateVerification({
    expectedArtifactSha256: artifactHash,
    deterministicStatus: 'FAIL',
    visual: {
      verdict: 'PASS',
      artifactSha256: artifactHash,
      camera,
      confidence: 0.99,
      recheckCount: 0,
    },
  });
  assert.equal(blocked.finalStatus, 'FAIL');
  assert.equal(blocked.allowDelivery, false);
  assert.equal(blocked.visualOverrideBlocked, true);
  assert.equal(blocked.reportSha256.length, 64);

  // Stale visual artifact hash -> rejected as INCONCLUSIVE
  const stale = adjudicateVerification({
    expectedArtifactSha256: artifactHash,
    deterministicStatus: 'PASS',
    visual: {
      verdict: 'PASS',
      artifactSha256: 'b'.repeat(64),
      camera,
      confidence: 0.95,
      recheckCount: 0,
    },
  });
  assert.equal(stale.artifactHashMatched, false);
  assert.equal(stale.finalStatus, 'INCONCLUSIVE');
  assert.equal(stale.allowDelivery, false);
  assert.equal(stale.requiresHumanReview, true);

  // Bounded visual recheck exceeded -> escalate to human review
  const recheckExhausted = adjudicateVerification({
    expectedArtifactSha256: artifactHash,
    deterministicStatus: 'PASS',
    maxVisualRechecks: 2,
    visual: {
      verdict: 'PASS',
      artifactSha256: artifactHash,
      camera,
      confidence: 0.9,
      recheckCount: 3,
    },
  });
  assert.equal(recheckExhausted.allowDelivery, false);
  assert.equal(recheckExhausted.requiresHumanReview, true);

  // Deterministic PASS + matching hash visual PASS -> allowDelivery = true
  const ok = adjudicateVerification({
    expectedArtifactSha256: artifactHash,
    deterministicStatus: 'PASS',
    visual: {
      verdict: 'PASS',
      artifactSha256: artifactHash,
      camera,
      confidence: 0.96,
      recheckCount: 1,
    },
  });
  assert.equal(ok.finalStatus, 'PASS');
  assert.equal(ok.allowDelivery, true);
  assert.equal(ok.visualOverrideBlocked, false);
});

test('Issue #3710: outcome ledger is append-only and computes success rate strictly from latest explicit accept', () => {
  const ledger = new OutcomeLedger();

  // Run 1: user_edited + exported ONLY -> process signals, NOT accepted
  ledger.append({ runId: 'run-1', artifactSha256: 'h1', event: 'user_edited' });
  ledger.append({ runId: 'run-1', artifactSha256: 'h1', event: 'exported' });

  // Run 2: accepted -> counts as accepted
  ledger.append({ runId: 'run-2', artifactSha256: 'h2', event: 'exported' });
  ledger.append({ runId: 'run-2', artifactSha256: 'h2', event: 'accepted', actor: 'engineer-a' });

  // Run 3: accepted then later rejected -> latest explicit decision is rejected
  ledger.append({ runId: 'run-3', artifactSha256: 'h3', event: 'accepted' });
  ledger.append({ runId: 'run-3', artifactSha256: 'h3', event: 'rejected', note: 'clearance too tight' });

  // Run 4: rejected then later accepted -> latest explicit decision is accepted
  ledger.append({ runId: 'run-4', artifactSha256: 'h4', event: 'rejected' });
  ledger.append({ runId: 'run-4', artifactSha256: 'h4', event: 'accepted' });

  const entries = ledger.getEntries();
  assert.equal(entries.length, 8);
  assert.equal(entries[0].prevEntrySha256, 'GENESIS');
  assert.equal(entries[1].prevEntrySha256, entries[0].entrySha256);

  const metrics = ledger.computeMetrics();
  assert.equal(metrics.totalRuns, 4);
  assert.equal(metrics.acceptedRuns, 2); // run-2 and run-4 only
  assert.equal(metrics.rejectedRuns, 1); // run-3
  assert.equal(metrics.pendingRuns, 1);  // run-1 (edited/exported only)
  assert.equal(metrics.acceptedRate, 0.5);
  assert.equal(metrics.processSignals.userEditedEvents, 1);
  assert.equal(metrics.processSignals.exportedEvents, 2);
  assert.equal(metrics.feedIntoPrompt, false);
});

test('Issue #3710: intake ambiguity gate blocks generation until approval and learning memory defaults off', () => {
  assert.equal(DEFAULT_REPAIR_BUDGET_POLICY.defaultAutoRepairs, 1);
  assert.equal(DEFAULT_LEARNING_MEMORY_CONFIG.enabled, false);
  assert.throws(() => validateLearningMemoryIsolation({ enabled: true }), /\[INVALID_INPUT\]/);
  const isolated = validateLearningMemoryIsolation({
    enabled: true,
    scope: 'project:bracket',
    provenance: 'manual-curated-v1',
    rollbackToken: 'rb-001',
  });
  assert.equal(isolated.enabled, true);

  const blocked = evaluateIntakeAmbiguityGate({
    specSha256: 'spec-1',
    unresolvedQuestions: ['What wall thickness in mm?'],
  });
  assert.equal(blocked.decision, 'clarify_before_generate');
  assert.equal(blocked.allowGeneration, false);
  assert.deepEqual(blocked.pendingQuestions, ['What wall thickness in mm?']);

  const approved = evaluateIntakeAmbiguityGate({
    specSha256: 'spec-1',
    unresolvedQuestions: ['What wall thickness in mm?'],
    approval: {
      approvalId: 'apr-1',
      specSha256: 'spec-1',
      approvedAt: '2026-12-17T00:00:00Z',
      answers: { 'What wall thickness in mm?': '3.0 mm' },
    },
  });
  assert.equal(approved.decision, 'proceed');
  assert.equal(approved.allowGeneration, true);
  assert.deepEqual(approved.pendingQuestions, []);
});
