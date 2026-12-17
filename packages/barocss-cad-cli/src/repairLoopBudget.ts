// Repair-loop budget policy, visual verification adjudication discipline, intake ambiguity gate,
// and append-only outcome ledger (#3710).
import { createHash } from 'node:crypto';

export type RepairLoopDecision =
  | 'deliver'
  | 'retry_auto'
  | 'revise_strategy'
  | 'escalate_human_review';

export type RepairEscalationReason =
  | 'attempt_budget_exhausted'
  | 'time_budget_exhausted'
  | 'token_budget_exhausted'
  | 'repeated_failure_unresolved'
  | 'visual_recheck_budget_exhausted'
  | 'deterministic_check_failed';

export interface RepairBudgetPolicy {
  /** Default number of automatic repair retries before strategy revision or escalation (default: 1). */
  readonly defaultAutoRepairs: number;
  /** Hard upper bound on total repair attempts (default: 3). */
  readonly maxAttempts: number;
  /** Optional wall-clock elapsed budget in milliseconds. */
  readonly maxElapsedMs?: number;
  /** Optional cumulative token budget. */
  readonly maxTokens?: number;
  /** Require a distinct repair strategy when the same failure signature repeats (default: true). */
  readonly requireStrategyChangeOnRepeatFailure: boolean;
  /** Maximum bounded visual rechecks per artifact (default: 2). */
  readonly maxVisualRechecks: number;
}

export const DEFAULT_REPAIR_BUDGET_POLICY: RepairBudgetPolicy = Object.freeze({
  defaultAutoRepairs: 1,
  maxAttempts: 3,
  requireStrategyChangeOnRepeatFailure: true,
  maxVisualRechecks: 2,
});

export interface RepairAttemptRecord {
  readonly attemptIndex: number;
  readonly strategyId: string;
  readonly passed: boolean;
  readonly failureSignature?: string;
  readonly elapsedMs: number;
  readonly tokensUsed: number;
  readonly artifactSha256?: string;
}

export interface RepairBudgetState {
  readonly attemptsUsed: number;
  readonly maxAttempts: number;
  readonly totalElapsedMs: number;
  readonly totalTokensUsed: number;
  readonly repeatedFailureCount: number;
  readonly lastFailureSignature?: string;
  readonly escalated: boolean;
}

export interface RepairStepVerdict {
  readonly decision: RepairLoopDecision;
  /** Explicitly blocks silent delivery whenever verification fails or budgets exhaust. */
  readonly allowDelivery: boolean;
  readonly escalationReason?: RepairEscalationReason;
  readonly requiresHumanReview: boolean;
  readonly requiresStrategyChange: boolean;
  readonly message: string;
  readonly state: RepairBudgetState;
}

function sha256Canonical(payload: unknown): string {
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

export function validateRepairBudgetPolicy(input?: Partial<RepairBudgetPolicy>): RepairBudgetPolicy {
  const defaultAutoRepairs = input?.defaultAutoRepairs ?? DEFAULT_REPAIR_BUDGET_POLICY.defaultAutoRepairs;
  const maxAttempts = input?.maxAttempts ?? DEFAULT_REPAIR_BUDGET_POLICY.maxAttempts;
  const maxVisualRechecks = input?.maxVisualRechecks ?? DEFAULT_REPAIR_BUDGET_POLICY.maxVisualRechecks;
  const requireStrategyChangeOnRepeatFailure =
    input?.requireStrategyChangeOnRepeatFailure ?? DEFAULT_REPAIR_BUDGET_POLICY.requireStrategyChangeOnRepeatFailure;

  if (!Number.isInteger(defaultAutoRepairs) || defaultAutoRepairs < 0) {
    throw new Error('[INVALID_INPUT] defaultAutoRepairs must be a non-negative integer');
  }
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1) {
    throw new Error('[INVALID_INPUT] maxAttempts must be a positive integer');
  }
  if (defaultAutoRepairs > maxAttempts) {
    throw new Error('[INVALID_INPUT] defaultAutoRepairs cannot exceed maxAttempts');
  }
  if (!Number.isInteger(maxVisualRechecks) || maxVisualRechecks < 0) {
    throw new Error('[INVALID_INPUT] maxVisualRechecks must be a non-negative integer');
  }
  if (input?.maxElapsedMs !== undefined && (!Number.isFinite(input.maxElapsedMs) || input.maxElapsedMs <= 0)) {
    throw new Error('[INVALID_INPUT] maxElapsedMs must be a positive finite number');
  }
  if (input?.maxTokens !== undefined && (!Number.isInteger(input.maxTokens) || input.maxTokens <= 0)) {
    throw new Error('[INVALID_INPUT] maxTokens must be a positive integer');
  }

  return Object.freeze({
    defaultAutoRepairs,
    maxAttempts,
    ...(input?.maxElapsedMs !== undefined ? { maxElapsedMs: input.maxElapsedMs } : {}),
    ...(input?.maxTokens !== undefined ? { maxTokens: input.maxTokens } : {}),
    requireStrategyChangeOnRepeatFailure,
    maxVisualRechecks,
  });
}

/**
 * Stateful controller enforcing bounded repair attempts, elapsed/token budgets,
 * strategy-revision on repeated failures, and mandatory escalation to human review
 * (no silent delivery on budget exhaustion).
 */
export class RepairLoopBudgetController {
  readonly policy: RepairBudgetPolicy;
  private readonly history: RepairAttemptRecord[] = [];
  private totalElapsedMs = 0;
  private totalTokensUsed = 0;
  private escalated = false;

  constructor(policy?: Partial<RepairBudgetPolicy>) {
    this.policy = validateRepairBudgetPolicy(policy);
  }

  getAttempts(): readonly RepairAttemptRecord[] {
    return Object.freeze(this.history.map(item => Object.freeze({ ...item })));
  }

  getState(): RepairBudgetState {
    let repeatedFailureCount = 0;
    let lastFailureSignature: string | undefined;
    for (const item of this.history) {
      if (!item.passed && item.failureSignature) {
        if (item.failureSignature === lastFailureSignature) {
          repeatedFailureCount++;
        } else {
          lastFailureSignature = item.failureSignature;
          repeatedFailureCount = 1;
        }
      }
    }
    return Object.freeze({
      attemptsUsed: this.history.length,
      maxAttempts: this.policy.maxAttempts,
      totalElapsedMs: this.totalElapsedMs,
      totalTokensUsed: this.totalTokensUsed,
      repeatedFailureCount,
      ...(lastFailureSignature !== undefined ? { lastFailureSignature } : {}),
      escalated: this.escalated,
    });
  }

  recordAttempt(input: {
    readonly strategyId: string;
    readonly passed: boolean;
    readonly failureSignature?: string;
    readonly elapsedMs?: number;
    readonly tokensUsed?: number;
    readonly artifactSha256?: string;
  }): RepairStepVerdict {
    const strategyId = input.strategyId.trim();
    if (!strategyId) {
      throw new Error('[INVALID_INPUT] strategyId must be a non-empty string');
    }
    const elapsedMs = input.elapsedMs ?? 0;
    const tokensUsed = input.tokensUsed ?? 0;
    if (!Number.isFinite(elapsedMs) || elapsedMs < 0) {
      throw new Error('[INVALID_INPUT] elapsedMs must be a non-negative finite number');
    }
    if (!Number.isInteger(tokensUsed) || tokensUsed < 0) {
      throw new Error('[INVALID_INPUT] tokensUsed must be a non-negative integer');
    }

    const prev = this.history.length > 0 ? this.history[this.history.length - 1] : undefined;
    const record: RepairAttemptRecord = Object.freeze({
      attemptIndex: this.history.length + 1,
      strategyId,
      passed: input.passed,
      ...(input.failureSignature !== undefined ? { failureSignature: input.failureSignature } : {}),
      elapsedMs,
      tokensUsed,
      ...(input.artifactSha256 !== undefined ? { artifactSha256: input.artifactSha256 } : {}),
    });
    this.history.push(record);
    this.totalElapsedMs += elapsedMs;
    this.totalTokensUsed += tokensUsed;

    if (record.passed) {
      const state = this.getState();
      return Object.freeze({
        decision: 'deliver',
        allowDelivery: true,
        requiresHumanReview: false,
        requiresStrategyChange: false,
        message: `Verification passed on attempt ${record.attemptIndex}; delivery allowed.`,
        state,
      });
    }

    const attemptsUsed = this.history.length;
    if (this.policy.maxElapsedMs !== undefined && this.totalElapsedMs >= this.policy.maxElapsedMs) {
      this.escalated = true;
      return Object.freeze({
        decision: 'escalate_human_review',
        allowDelivery: false,
        escalationReason: 'time_budget_exhausted',
        requiresHumanReview: true,
        requiresStrategyChange: false,
        message: `Elapsed repair budget exhausted (${this.totalElapsedMs}ms >= ${this.policy.maxElapsedMs}ms); escalating to human review without delivery.`,
        state: this.getState(),
      });
    }

    if (this.policy.maxTokens !== undefined && this.totalTokensUsed >= this.policy.maxTokens) {
      this.escalated = true;
      return Object.freeze({
        decision: 'escalate_human_review',
        allowDelivery: false,
        escalationReason: 'token_budget_exhausted',
        requiresHumanReview: true,
        requiresStrategyChange: false,
        message: `Token repair budget exhausted (${this.totalTokensUsed} >= ${this.policy.maxTokens}); escalating to human review without delivery.`,
        state: this.getState(),
      });
    }

    if (attemptsUsed >= this.policy.maxAttempts) {
      this.escalated = true;
      return Object.freeze({
        decision: 'escalate_human_review',
        allowDelivery: false,
        escalationReason: 'attempt_budget_exhausted',
        requiresHumanReview: true,
        requiresStrategyChange: false,
        message: `Repair attempt hard cap reached (${attemptsUsed}/${this.policy.maxAttempts}); escalating to human review without delivery.`,
        state: this.getState(),
      });
    }

    const sameFailureAsPrev =
      prev !== undefined
      && !prev.passed
      && record.failureSignature !== undefined
      && prev.failureSignature === record.failureSignature;

    if (sameFailureAsPrev && this.policy.requireStrategyChangeOnRepeatFailure) {
      // If the caller repeated the exact same strategy on the exact same failure, escalate immediately.
      if (prev.strategyId === record.strategyId) {
        this.escalated = true;
        return Object.freeze({
          decision: 'escalate_human_review',
          allowDelivery: false,
          escalationReason: 'repeated_failure_unresolved',
          requiresHumanReview: true,
          requiresStrategyChange: false,
          message: `Failure "${record.failureSignature}" repeated with unchanged strategy "${record.strategyId}"; escalating to human review without delivery.`,
          state: this.getState(),
        });
      }
      return Object.freeze({
        decision: 'revise_strategy',
        allowDelivery: false,
        requiresHumanReview: false,
        requiresStrategyChange: true,
        message: `Failure "${record.failureSignature}" repeated; a different repair strategy is required before attempt ${attemptsUsed + 1}.`,
        state: this.getState(),
      });
    }

    if (attemptsUsed > this.policy.defaultAutoRepairs) {
      return Object.freeze({
        decision: 'revise_strategy',
        allowDelivery: false,
        requiresHumanReview: false,
        requiresStrategyChange: true,
        message: `Default automatic repair allowance (${this.policy.defaultAutoRepairs}) consumed; revise strategy before attempt ${attemptsUsed + 1}/${this.policy.maxAttempts}.`,
        state: this.getState(),
      });
    }

    return Object.freeze({
      decision: 'retry_auto',
      allowDelivery: false,
      requiresHumanReview: false,
      requiresStrategyChange: false,
      message: `Automatic repair retry ${attemptsUsed}/${this.policy.maxAttempts} permitted.`,
      state: this.getState(),
    });
  }
}

// ---- Visual Verification Adjudication Discipline ----

export type DeterministicStatus = 'PASS' | 'FAIL' | 'NOT_RUN' | 'INCONCLUSIVE' | 'UNSUPPORTED';
export type VisualVerdictStatus = 'PASS' | 'FAIL' | 'INCONCLUSIVE';

export interface VisualCameraCitation {
  readonly view: string;
  readonly position: readonly [number, number, number];
  readonly target: readonly [number, number, number];
}

export interface VisualVerificationObservation {
  readonly verdict: VisualVerdictStatus;
  readonly artifactSha256: string;
  readonly camera: VisualCameraCitation;
  readonly confidence: number;
  readonly recheckCount: number;
  readonly notes?: string;
}

export interface VerificationAdjudicationInput {
  readonly expectedArtifactSha256: string;
  readonly deterministicStatus: DeterministicStatus;
  readonly visual?: VisualVerificationObservation;
  readonly maxVisualRechecks?: number;
}

export interface VerificationAdjudicationReport {
  readonly schema: 'barocss-verification-adjudication';
  readonly version: 1;
  readonly finalStatus: DeterministicStatus;
  readonly allowDelivery: boolean;
  readonly visualOverrideBlocked: boolean;
  readonly artifactHashMatched: boolean;
  readonly requiresHumanReview: boolean;
  readonly reason: string;
  readonly expectedArtifactSha256: string;
  readonly deterministicStatus: DeterministicStatus;
  readonly visual?: VisualVerificationObservation;
  readonly reportSha256: string;
}

/**
 * Adjudicates deterministic vs. visual verification under strict discipline:
 * - Visual verdicts can NEVER flip a deterministic FAIL to PASS.
 * - Visual observations must bind to `expectedArtifactSha256`, cite camera/position/confidence,
 *   and respect bounded `maxVisualRechecks`.
 * - Every report is SHA-256 hash-bound.
 */
export function adjudicateVerification(input: VerificationAdjudicationInput): VerificationAdjudicationReport {
  const expectedHash = input.expectedArtifactSha256.trim();
  if (!expectedHash) {
    throw new Error('[INVALID_INPUT] expectedArtifactSha256 must be non-empty');
  }
  const maxVisualRechecks = input.maxVisualRechecks ?? DEFAULT_REPAIR_BUDGET_POLICY.maxVisualRechecks;
  if (!Number.isInteger(maxVisualRechecks) || maxVisualRechecks < 0) {
    throw new Error('[INVALID_INPUT] maxVisualRechecks must be a non-negative integer');
  }

  let visualOverrideBlocked = false;
  let artifactHashMatched = true;
  let requiresHumanReview = false;
  let finalStatus: DeterministicStatus = input.deterministicStatus;
  let reason = `Deterministic verification status is ${input.deterministicStatus}.`;

  if (input.visual) {
    const v = input.visual;
    if (!v.artifactSha256.trim()) {
      throw new Error('[INVALID_INPUT] visual.artifactSha256 must be non-empty');
    }
    if (!Number.isFinite(v.confidence) || v.confidence < 0 || v.confidence > 1) {
      throw new Error('[INVALID_INPUT] visual.confidence must be a finite number in [0, 1]');
    }
    if (!Number.isInteger(v.recheckCount) || v.recheckCount < 0) {
      throw new Error('[INVALID_INPUT] visual.recheckCount must be a non-negative integer');
    }
    if (
      !v.camera?.view?.trim()
      || !Array.isArray(v.camera.position)
      || v.camera.position.length !== 3
      || !v.camera.position.every(n => typeof n === 'number' && Number.isFinite(n))
      || !Array.isArray(v.camera.target)
      || v.camera.target.length !== 3
      || !v.camera.target.every(n => typeof n === 'number' && Number.isFinite(n))
    ) {
      throw new Error('[INVALID_INPUT] visual.camera must cite view name, finite 3D position, and finite 3D target');
    }

    artifactHashMatched = v.artifactSha256 === expectedHash;

    if (input.deterministicStatus === 'FAIL') {
      finalStatus = 'FAIL';
      if (v.verdict === 'PASS') {
        visualOverrideBlocked = true;
        reason = 'Visual PASS cannot override a deterministic FAIL; deterministic check takes strict precedence.';
      } else {
        reason = 'Deterministic FAIL confirmed; delivery blocked.';
      }
      requiresHumanReview = v.recheckCount > maxVisualRechecks;
    } else if (!artifactHashMatched) {
      finalStatus = 'INCONCLUSIVE';
      requiresHumanReview = true;
      reason = `Visual artifact hash (${v.artifactSha256}) does not match expected artifact (${expectedHash}); visual verdict rejected as stale.`;
    } else if (v.recheckCount > maxVisualRechecks) {
      finalStatus = 'INCONCLUSIVE';
      requiresHumanReview = true;
      reason = `Visual recheck budget exceeded (${v.recheckCount} > ${maxVisualRechecks}); escalating to human review.`;
    } else if (input.deterministicStatus === 'PASS' && v.verdict === 'FAIL') {
      finalStatus = 'FAIL';
      reason = `Visual inspection reported FAIL at view "${v.camera.view}" (confidence ${v.confidence.toFixed(2)}).`;
    } else if (input.deterministicStatus === 'PASS' && v.verdict === 'INCONCLUSIVE') {
      finalStatus = 'INCONCLUSIVE';
      reason = `Visual inspection is INCONCLUSIVE at view "${v.camera.view}" (confidence ${v.confidence.toFixed(2)}).`;
    } else if (input.deterministicStatus === 'PASS' && v.verdict === 'PASS') {
      finalStatus = 'PASS';
      reason = `Deterministic PASS corroborated by hash-bound visual inspection at view "${v.camera.view}" (confidence ${v.confidence.toFixed(2)}).`;
    }
  }

  const allowDelivery = finalStatus === 'PASS' && artifactHashMatched && !requiresHumanReview;
  const payload = {
    schema: 'barocss-verification-adjudication' as const,
    version: 1 as const,
    finalStatus,
    allowDelivery,
    visualOverrideBlocked,
    artifactHashMatched,
    requiresHumanReview,
    reason,
    expectedArtifactSha256: expectedHash,
    deterministicStatus: input.deterministicStatus,
    ...(input.visual ? { visual: input.visual } : {}),
  };

  return Object.freeze({
    ...payload,
    reportSha256: sha256Canonical(payload),
  });
}

// ---- Intake Ambiguity Gate ----

export interface IntakeApprovalRecord {
  readonly approvalId: string;
  readonly specSha256: string;
  readonly approvedAt: string;
  readonly answers: Readonly<Record<string, string>>;
}

export interface IntakeAmbiguityGateResult {
  readonly decision: 'proceed' | 'clarify_before_generate';
  readonly allowGeneration: boolean;
  readonly pendingQuestions: readonly string[];
  readonly approval?: IntakeApprovalRecord;
}

export function evaluateIntakeAmbiguityGate(input: {
  readonly specSha256: string;
  readonly unresolvedQuestions: readonly string[];
  readonly approval?: IntakeApprovalRecord;
}): IntakeAmbiguityGateResult {
  const specHash = input.specSha256.trim();
  if (!specHash) {
    throw new Error('[INVALID_INPUT] specSha256 must be non-empty');
  }
  const uniqueQuestions = Array.from(
    new Set(input.unresolvedQuestions.map(q => q.trim()).filter(q => q.length > 0)),
  );
  if (uniqueQuestions.length === 0) {
    return Object.freeze({
      decision: 'proceed',
      allowGeneration: true,
      pendingQuestions: Object.freeze([]),
      ...(input.approval ? { approval: input.approval } : {}),
    });
  }
  const approval = input.approval;
  if (approval && approval.specSha256 === specHash) {
    const unanswered = uniqueQuestions.filter(q => {
      const ans = approval.answers[q];
      return typeof ans !== 'string' || ans.trim().length === 0;
    });
    if (unanswered.length === 0) {
      return Object.freeze({
        decision: 'proceed',
        allowGeneration: true,
        pendingQuestions: Object.freeze([]),
        approval,
      });
    }
    return Object.freeze({
      decision: 'clarify_before_generate',
      allowGeneration: false,
      pendingQuestions: Object.freeze(unanswered),
      approval,
    });
  }

  return Object.freeze({
    decision: 'clarify_before_generate',
    allowGeneration: false,
    pendingQuestions: Object.freeze(uniqueQuestions),
  });
}

// ---- Append-Only Outcome Ledger & Learning Memory Isolation ----

export type OutcomeEventKind = 'accepted' | 'rejected' | 'user_edited' | 'exported';

export interface OutcomeLedgerEntry {
  readonly seq: number;
  readonly timestamp: string;
  readonly runId: string;
  readonly artifactSha256: string;
  readonly event: OutcomeEventKind;
  readonly actor?: string;
  readonly note?: string;
  readonly prevEntrySha256: string;
  readonly entrySha256: string;
}

export interface OutcomeLedgerMetrics {
  readonly totalRuns: number;
  readonly acceptedRuns: number;
  readonly rejectedRuns: number;
  readonly pendingRuns: number;
  /** Fraction of runs whose latest explicit human decision is `accepted` (`0` when `totalRuns === 0`). */
  readonly acceptedRate: number;
  /** Process signals — tracked separately and never counted as acceptance/success. */
  readonly processSignals: {
    readonly userEditedEvents: number;
    readonly exportedEvents: number;
  };
  /** Guard invariant: ledger entries are never fed back into generation prompts. */
  readonly feedIntoPrompt: false;
}

export interface LearningMemoryIsolationConfig {
  /** Off by default so the loop cannot self-optimize on its own DELIVERED signal. */
  readonly enabled: boolean;
  readonly scope?: string;
  readonly provenance?: string;
  readonly rollbackToken?: string;
}

export const DEFAULT_LEARNING_MEMORY_CONFIG: LearningMemoryIsolationConfig = Object.freeze({
  enabled: false,
});

export function validateLearningMemoryIsolation(config?: Partial<LearningMemoryIsolationConfig>): LearningMemoryIsolationConfig {
  const enabled = config?.enabled ?? false;
  if (!enabled) {
    return DEFAULT_LEARNING_MEMORY_CONFIG;
  }
  if (!config?.scope?.trim() || !config?.provenance?.trim() || !config?.rollbackToken?.trim()) {
    throw new Error(
      '[INVALID_INPUT] Enabling learning memory requires explicit scope, provenance, and rollbackToken isolation controls',
    );
  }
  return Object.freeze({
    enabled: true,
    scope: config.scope.trim(),
    provenance: config.provenance.trim(),
    rollbackToken: config.rollbackToken.trim(),
  });
}

const VALID_OUTCOME_EVENTS: ReadonlySet<string> = new Set<OutcomeEventKind>([
  'accepted',
  'rejected',
  'user_edited',
  'exported',
]);

/**
 * Append-only outcome ledger separating true human acceptance (`accepted`) from
 * pipeline process signals (`user_edited`, `exported`).
 */
export class OutcomeLedger {
  private readonly entries: OutcomeLedgerEntry[] = [];

  append(input: {
    readonly runId: string;
    readonly artifactSha256: string;
    readonly event: OutcomeEventKind;
    readonly timestamp?: string;
    readonly actor?: string;
    readonly note?: string;
  }): OutcomeLedgerEntry {
    const runId = input.runId.trim();
    const artifactSha256 = input.artifactSha256.trim();
    if (!runId) {
      throw new Error('[INVALID_INPUT] OutcomeLedger.append requires a non-empty runId');
    }
    if (!artifactSha256) {
      throw new Error('[INVALID_INPUT] OutcomeLedger.append requires a non-empty artifactSha256');
    }
    if (!VALID_OUTCOME_EVENTS.has(input.event)) {
      throw new Error(`[INVALID_INPUT] Invalid outcome event "${String(input.event)}"`);
    }

    const seq = this.entries.length + 1;
    const timestamp = input.timestamp ?? new Date().toISOString();
    const prevEntrySha256 = this.entries.length > 0 ? this.entries[this.entries.length - 1].entrySha256 : 'GENESIS';
    const body = {
      seq,
      timestamp,
      runId,
      artifactSha256,
      event: input.event,
      ...(input.actor !== undefined ? { actor: input.actor } : {}),
      ...(input.note !== undefined ? { note: input.note } : {}),
      prevEntrySha256,
    };
    const entry: OutcomeLedgerEntry = Object.freeze({
      ...body,
      entrySha256: sha256Canonical(body),
    });
    this.entries.push(entry);
    return entry;
  }

  getEntries(): readonly OutcomeLedgerEntry[] {
    return Object.freeze(this.entries.map(e => Object.freeze({ ...e })));
  }

  computeMetrics(): OutcomeLedgerMetrics {
    const latestExplicit = new Map<string, 'accepted' | 'rejected' | null>();
    let userEditedEvents = 0;
    let exportedEvents = 0;

    for (const entry of this.entries) {
      if (!latestExplicit.has(entry.runId)) {
        latestExplicit.set(entry.runId, null);
      }
      if (entry.event === 'accepted' || entry.event === 'rejected') {
        latestExplicit.set(entry.runId, entry.event);
      } else if (entry.event === 'user_edited') {
        userEditedEvents++;
      } else if (entry.event === 'exported') {
        exportedEvents++;
      }
    }

    let acceptedRuns = 0;
    let rejectedRuns = 0;
    let pendingRuns = 0;
    for (const verdict of latestExplicit.values()) {
      if (verdict === 'accepted') acceptedRuns++;
      else if (verdict === 'rejected') rejectedRuns++;
      else pendingRuns++;
    }
    const totalRuns = latestExplicit.size;
    return Object.freeze({
      totalRuns,
      acceptedRuns,
      rejectedRuns,
      pendingRuns,
      acceptedRate: totalRuns === 0 ? 0 : acceptedRuns / totalRuns,
      processSignals: Object.freeze({
        userEditedEvents,
        exportedEvents,
      }),
      feedIntoPrompt: false,
    });
  }
}
