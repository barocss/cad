// Task cost ledger schema, routing policy table, validation, and cost-per-outcome aggregation (#4610).
// Distinct from #4452 outcomeLedger.ts (which tracks baseline -> intervention -> outcome delta).

export const TASK_COST_RECORD_SCHEMA = 'barocss-task-cost-record' as const;
export const TASK_COST_RECORD_VERSION = 1 as const;

export type ModelTier = 'economy' | 'standard' | 'capable' | 'frontier';
export type EffortLevel = 'low' | 'medium' | 'high' | 'max';
export type TaskVerdict = 'pass' | 'fail' | 'blocked' | 'skipped';

export type RoutingTaskType =
  | 'triage'
  | 'formatting'
  | 'status-check'
  | 'doc-sync'
  | 'feature'
  | 'bugfix'
  | 'test-authoring'
  | 'refactor'
  | 'architecture'
  | 'cross-package-debug'
  | 'review'
  | 'unverifiable-spec'
  | 'novel-math'
  | 'security-audit'
  | 'custom';

export interface RoutingRecommendation {
  readonly taskType: RoutingTaskType;
  readonly tier: ModelTier;
  readonly effort: EffortLevel;
  readonly rationale: string;
}

export const DEFAULT_ROUTING_POLICY: Readonly<Record<RoutingTaskType, RoutingRecommendation>> = {
  triage: { taskType: 'triage', tier: 'economy', effort: 'low', rationale: 'Routine classification and label/status checks.' },
  formatting: { taskType: 'formatting', tier: 'economy', effort: 'low', rationale: 'Mechanical formatting and style fixes.' },
  'status-check': { taskType: 'status-check', tier: 'economy', effort: 'low', rationale: 'Scheduled CI/status polling.' },
  'doc-sync': { taskType: 'doc-sync', tier: 'economy', effort: 'low', rationale: 'Small documentation syncs and typo fixes.' },
  feature: { taskType: 'feature', tier: 'standard', effort: 'medium', rationale: 'Default lane for scoped feature implementation.' },
  bugfix: { taskType: 'bugfix', tier: 'standard', effort: 'medium', rationale: 'Default lane for reproducible bug fixes.' },
  'test-authoring': { taskType: 'test-authoring', tier: 'standard', effort: 'medium', rationale: 'Writing unit/integration tests.' },
  refactor: { taskType: 'refactor', tier: 'standard', effort: 'medium', rationale: 'Scoped refactoring with existing tests.' },
  architecture: { taskType: 'architecture', tier: 'capable', effort: 'high', rationale: 'Cross-package design and boundary changes.' },
  'cross-package-debug': { taskType: 'cross-package-debug', tier: 'capable', effort: 'high', rationale: 'Multi-package CI/type/geometry diagnosis.' },
  review: { taskType: 'review', tier: 'capable', effort: 'high', rationale: 'Deep code or specification review.' },
  'unverifiable-spec': { taskType: 'unverifiable-spec', tier: 'frontier', effort: 'max', rationale: 'Tasks without fast automated verification.' },
  'novel-math': { taskType: 'novel-math', tier: 'frontier', effort: 'max', rationale: 'Novel geometric or numerical derivations.' },
  'security-audit': { taskType: 'security-audit', tier: 'frontier', effort: 'max', rationale: 'High-stakes security analysis.' },
  custom: { taskType: 'custom', tier: 'standard', effort: 'medium', rationale: 'Fallback default lane.' },
};

export interface TokenUsage {
  readonly input: number;
  readonly output: number;
  readonly total: number;
}

export interface QaDelta {
  readonly passDelta: number;
  readonly failDelta: number;
  readonly regressionCount?: number;
}

export interface TaskCostRecord {
  readonly schema: typeof TASK_COST_RECORD_SCHEMA;
  readonly version: typeof TASK_COST_RECORD_VERSION;
  readonly runId: string;
  readonly taskId: string;
  readonly taskType: RoutingTaskType;
  readonly model: string;
  readonly tier: ModelTier;
  readonly effort: EffortLevel;
  readonly tokens: TokenUsage;
  readonly durationMs: number;
  readonly costUsd?: number;
  readonly verdict: TaskVerdict;
  readonly closedIssues?: readonly number[];
  readonly qaDelta?: QaDelta;
  readonly timestamp: string;
  readonly note?: string;
}

export interface CreateTaskCostRecordInput {
  readonly runId: string;
  readonly taskId: string;
  readonly taskType: RoutingTaskType;
  readonly model: string;
  readonly tier?: ModelTier;
  readonly effort?: EffortLevel;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly durationMs: number;
  readonly costUsd?: number;
  readonly verdict: TaskVerdict;
  readonly closedIssues?: readonly number[];
  readonly qaDelta?: QaDelta;
  readonly timestamp?: string;
  readonly note?: string;
}

export interface CostBucketSummary {
  readonly runs: number;
  readonly totalTokens: number;
  readonly totalDurationMs: number;
  readonly totalCostUsd: number;
  readonly closedIssues: number;
  readonly passCount: number;
  readonly failCount: number;
}

export interface TaskCostLedgerSummary {
  readonly totalRuns: number;
  readonly totalTokens: number;
  readonly totalInputTokens: number;
  readonly totalOutputTokens: number;
  readonly totalDurationMs: number;
  readonly totalCostUsd: number;
  readonly closedIssuesCount: number;
  readonly verdictCounts: Readonly<Record<TaskVerdict, number>>;
  readonly qaDelta: {
    readonly passDelta: number;
    readonly failDelta: number;
    readonly regressionCount: number;
  };
  readonly costPerClosedIssueUsd: number | null;
  readonly tokensPerClosedIssue: number | null;
  readonly byTier: Readonly<Record<ModelTier, CostBucketSummary>>;
  readonly byEffort: Readonly<Record<EffortLevel, CostBucketSummary>>;
  readonly byTaskType: Readonly<Record<string, CostBucketSummary>>;
}

function assertNonNegativeFinite(value: number, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new Error(`${label} must be a non-negative finite number.`);
  }
  return value;
}

/** Return the default routing recommendation (tier + effort) for a task type. */
export function recommendRouting(taskType: RoutingTaskType): RoutingRecommendation {
  return DEFAULT_ROUTING_POLICY[taskType] ?? DEFAULT_ROUTING_POLICY.custom;
}

/** Build a validated `TaskCostRecord`, defaulting tier/effort from the routing policy when omitted. */
export function createTaskCostRecord(input: CreateTaskCostRecordInput): TaskCostRecord {
  if (!input.runId.trim()) throw new Error('runId must be a non-empty string.');
  if (!input.taskId.trim()) throw new Error('taskId must be a non-empty string.');
  if (!input.model.trim()) throw new Error('model must be a non-empty string.');

  const inputTokens = assertNonNegativeFinite(input.inputTokens, 'inputTokens');
  const outputTokens = assertNonNegativeFinite(input.outputTokens, 'outputTokens');
  const durationMs = assertNonNegativeFinite(input.durationMs, 'durationMs');
  const costUsd = input.costUsd !== undefined
    ? assertNonNegativeFinite(input.costUsd, 'costUsd')
    : undefined;

  const rec = recommendRouting(input.taskType);
  const closedIssues = input.closedIssues
    ? [...new Set(input.closedIssues.filter(n => Number.isInteger(n) && n > 0))]
    : undefined;

  return {
    schema: TASK_COST_RECORD_SCHEMA,
    version: TASK_COST_RECORD_VERSION,
    runId: input.runId.trim(),
    taskId: input.taskId.trim(),
    taskType: input.taskType,
    model: input.model.trim(),
    tier: input.tier ?? rec.tier,
    effort: input.effort ?? rec.effort,
    tokens: {
      input: inputTokens,
      output: outputTokens,
      total: inputTokens + outputTokens,
    },
    durationMs,
    ...(costUsd !== undefined ? { costUsd } : {}),
    verdict: input.verdict,
    ...(closedIssues ? { closedIssues } : {}),
    ...(input.qaDelta ? { qaDelta: input.qaDelta } : {}),
    timestamp: input.timestamp ?? new Date().toISOString(),
    ...(input.note !== undefined ? { note: input.note } : {}),
  };
}

/** Validate a parsed `TaskCostRecord` object and return human-readable issues (empty when valid). */
export function validateTaskCostRecord(raw: unknown): string[] {
  const issues: string[] = [];
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return ['record must be an object'];
  }
  const r = raw as Record<string, unknown>;
  if (r.schema !== TASK_COST_RECORD_SCHEMA) issues.push(`schema must be "${TASK_COST_RECORD_SCHEMA}"`);
  if (r.version !== TASK_COST_RECORD_VERSION) issues.push(`version must be ${TASK_COST_RECORD_VERSION}`);
  if (typeof r.runId !== 'string' || !r.runId.trim()) issues.push('runId must be a non-empty string');
  if (typeof r.taskId !== 'string' || !r.taskId.trim()) issues.push('taskId must be a non-empty string');
  if (typeof r.model !== 'string' || !r.model.trim()) issues.push('model must be a non-empty string');
  if (typeof r.durationMs !== 'number' || !Number.isFinite(r.durationMs) || r.durationMs < 0) {
    issues.push('durationMs must be a non-negative finite number');
  }
  const tokens = r.tokens as Record<string, unknown> | undefined;
  if (
    !tokens ||
    typeof tokens.input !== 'number' ||
    typeof tokens.output !== 'number' ||
    typeof tokens.total !== 'number' ||
    tokens.input < 0 ||
    tokens.output < 0 ||
    tokens.total < 0
  ) {
    issues.push('tokens must contain non-negative input, output, and total counts');
  }
  if (r.costUsd !== undefined && (typeof r.costUsd !== 'number' || !Number.isFinite(r.costUsd) || r.costUsd < 0)) {
    issues.push('costUsd must be a non-negative finite number when present');
  }
  if (typeof r.timestamp !== 'string' || !r.timestamp.trim()) issues.push('timestamp must be a non-empty ISO string');
  return issues;
}

function emptyBucket(): {
  runs: number;
  totalTokens: number;
  totalDurationMs: number;
  totalCostUsd: number;
  closedIssues: number;
  passCount: number;
  failCount: number;
} {
  return {
    runs: 0,
    totalTokens: 0,
    totalDurationMs: 0,
    totalCostUsd: 0,
    closedIssues: 0,
    passCount: 0,
    failCount: 0,
  };
}

function addToBucket(bucket: ReturnType<typeof emptyBucket>, record: TaskCostRecord): void {
  bucket.runs += 1;
  bucket.totalTokens += record.tokens.total;
  bucket.totalDurationMs += record.durationMs;
  bucket.totalCostUsd += record.costUsd ?? 0;
  bucket.closedIssues += record.closedIssues?.length ?? 0;
  if (record.verdict === 'pass') bucket.passCount += 1;
  if (record.verdict === 'fail') bucket.failCount += 1;
}

/** Aggregate a list of `TaskCostRecord` entries into periodic cost-per-outcome metrics. */
export function summarizeTaskCostLedger(records: readonly TaskCostRecord[]): TaskCostLedgerSummary {
  const verdictCounts: Record<TaskVerdict, number> = {
    pass: 0,
    fail: 0,
    blocked: 0,
    skipped: 0,
  };
  const byTier: Record<ModelTier, ReturnType<typeof emptyBucket>> = {
    economy: emptyBucket(),
    standard: emptyBucket(),
    capable: emptyBucket(),
    frontier: emptyBucket(),
  };
  const byEffort: Record<EffortLevel, ReturnType<typeof emptyBucket>> = {
    low: emptyBucket(),
    medium: emptyBucket(),
    high: emptyBucket(),
    max: emptyBucket(),
  };
  const byTaskType: Record<string, ReturnType<typeof emptyBucket>> = {};
  const uniqueClosedIssues = new Set<number>();

  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let totalDurationMs = 0;
  let totalCostUsd = 0;
  let passDelta = 0;
  let failDelta = 0;
  let regressionCount = 0;

  for (const record of records) {
    totalInputTokens += record.tokens.input;
    totalOutputTokens += record.tokens.output;
    totalDurationMs += record.durationMs;
    totalCostUsd += record.costUsd ?? 0;
    verdictCounts[record.verdict] += 1;
    for (const issue of record.closedIssues ?? []) {
      uniqueClosedIssues.add(issue);
    }
    if (record.qaDelta) {
      passDelta += record.qaDelta.passDelta;
      failDelta += record.qaDelta.failDelta;
      regressionCount += record.qaDelta.regressionCount ?? 0;
    }
    addToBucket(byTier[record.tier], record);
    addToBucket(byEffort[record.effort], record);
    if (!byTaskType[record.taskType]) {
      byTaskType[record.taskType] = emptyBucket();
    }
    addToBucket(byTaskType[record.taskType], record);
  }

  const totalTokens = totalInputTokens + totalOutputTokens;
  const closedIssuesCount = uniqueClosedIssues.size;

  return {
    totalRuns: records.length,
    totalTokens,
    totalInputTokens,
    totalOutputTokens,
    totalDurationMs,
    totalCostUsd,
    closedIssuesCount,
    verdictCounts,
    qaDelta: {
      passDelta,
      failDelta,
      regressionCount,
    },
    costPerClosedIssueUsd: closedIssuesCount > 0 ? totalCostUsd / closedIssuesCount : null,
    tokensPerClosedIssue: closedIssuesCount > 0 ? totalTokens / closedIssuesCount : null,
    byTier,
    byEffort,
    byTaskType,
  };
}
