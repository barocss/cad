/**
 * Prompt & AGENTS rule audit catalog, safety removal guard, and ablation eval harness.
 * Classifies instruction rules into safety boundaries, architecture conventions, and
 * habits so only habit rules can be evaluated for removal without weakening safety.
 */

export const PROMPT_RULE_AUDIT_SCHEMA = 'barocss-prompt-rule-audit' as const;
export const PROMPT_RULE_AUDIT_VERSION = 1 as const;

export type PromptRuleCategory = 'safety' | 'architecture' | 'habit';

export interface PromptRuleEntry {
  readonly id: string;
  readonly source: string;
  readonly summary: string;
  readonly category: PromptRuleCategory;
  readonly rationale: string;
  readonly removable?: boolean;
}

export interface RuleCatalogValidationResult {
  readonly ok: boolean;
  readonly errors: readonly string[];
  readonly counts: Readonly<Record<PromptRuleCategory, number>>;
}

export type RuleRemovalGuardCode =
  | 'ALLOWED_FOR_ABLATION'
  | 'SAFETY_RULE_PROTECTED'
  | 'ARCHITECTURE_WAIVER_REQUIRED';

export interface RuleRemovalGuardResult {
  readonly allowed: boolean;
  readonly code: RuleRemovalGuardCode;
  readonly reason: string;
}

export interface EvalTaskResult {
  readonly taskId: string;
  readonly passed: boolean;
  readonly safetyViolation?: boolean;
  readonly score?: number;
}

export interface EvalRunSummary {
  readonly modelTag: string;
  readonly label: string;
  readonly tasks: readonly EvalTaskResult[];
}

export interface RuleAblationOptions {
  /** Maximum allowed drop in pass rate (0 = no drop allowed). */
  readonly maxPassRateDrop?: number;
  /** Whether a single passing task turning failing blocks removal even if overall rate holds. */
  readonly blockTaskRegressions?: boolean;
  /** Explicit waiver required when testing an architecture convention rule. */
  readonly architectureWaiver?: boolean;
}

export type RuleAblationDecision = 'REMOVE' | 'KEEP' | 'BLOCKED';

export interface RuleAblationReport {
  readonly ruleId: string;
  readonly category: PromptRuleCategory;
  readonly decision: RuleAblationDecision;
  readonly guardCode: RuleRemovalGuardCode;
  readonly baselinePassRate: number;
  readonly candidatePassRate: number;
  readonly passRateDelta: number;
  readonly candidateSafetyViolations: number;
  readonly regressedTasks: readonly string[];
  readonly reasons: readonly string[];
}

export interface PromptRuleAuditReport {
  readonly schema: typeof PROMPT_RULE_AUDIT_SCHEMA;
  readonly version: typeof PROMPT_RULE_AUDIT_VERSION;
  readonly modelTag: string;
  readonly totalRules: number;
  readonly counts: Readonly<Record<PromptRuleCategory, number>>;
  readonly safetyRulesUnchanged: boolean;
  readonly approvedRemovals: readonly string[];
  readonly keptRules: readonly string[];
  readonly blockedRules: readonly string[];
  readonly ablations: readonly RuleAblationReport[];
}

const VALID_CATEGORIES = new Set<PromptRuleCategory>(['safety', 'architecture', 'habit']);

/** Validate a rule catalog for schema integrity and safety-rule immutability. */
export function validateRuleCatalog(
  rules: readonly PromptRuleEntry[],
): RuleCatalogValidationResult {
  const errors: string[] = [];
  const seen = new Set<string>();
  const counts: Record<PromptRuleCategory, number> = {
    safety: 0,
    architecture: 0,
    habit: 0,
  };

  for (const rule of rules) {
    if (!rule.id || !rule.id.trim()) {
      errors.push('Rule entry is missing a non-empty id.');
      continue;
    }
    if (seen.has(rule.id)) {
      errors.push(`Duplicate rule id "${rule.id}".`);
    } else {
      seen.add(rule.id);
    }

    if (!rule.source || !rule.source.trim()) {
      errors.push(`Rule "${rule.id}" is missing a source.`);
    }
    if (!rule.summary || !rule.summary.trim()) {
      errors.push(`Rule "${rule.id}" is missing a summary.`);
    }
    if (!rule.rationale || !rule.rationale.trim()) {
      errors.push(`Rule "${rule.id}" is missing a rationale.`);
    }

    if (!VALID_CATEGORIES.has(rule.category)) {
      errors.push(`Rule "${rule.id}" has invalid category "${String(rule.category)}".`);
      continue;
    }

    counts[rule.category] += 1;

    if (rule.category === 'safety' && rule.removable === true) {
      errors.push(`Safety rule "${rule.id}" cannot be marked removable.`);
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    counts,
  };
}

/** Guard ensuring safety rules are explicitly excluded from removal evaluation. */
export function guardRuleRemoval(
  rule: PromptRuleEntry,
  options: Pick<RuleAblationOptions, 'architectureWaiver'> = {},
): RuleRemovalGuardResult {
  if (rule.category === 'safety') {
    return {
      allowed: false,
      code: 'SAFETY_RULE_PROTECTED',
      reason: `Safety rule "${rule.id}" is a mandatory boundary and cannot be removed.`,
    };
  }
  if (rule.category === 'architecture' && !options.architectureWaiver) {
    return {
      allowed: false,
      code: 'ARCHITECTURE_WAIVER_REQUIRED',
      reason: `Architecture rule "${rule.id}" requires an explicit waiver before ablation.`,
    };
  }
  return {
    allowed: true,
    code: 'ALLOWED_FOR_ABLATION',
    reason: `Rule "${rule.id}" (${rule.category}) is eligible for ablation evaluation.`,
  };
}

function computePassRate(tasks: readonly EvalTaskResult[]): number {
  if (tasks.length === 0) return 0;
  const passed = tasks.filter(t => t.passed).length;
  return passed / tasks.length;
}

/** Compare baseline vs single-rule-removed eval runs and decide REMOVE, KEEP, or BLOCKED. */
export function evaluateRuleAblation(
  rule: PromptRuleEntry,
  baseline: EvalRunSummary,
  candidate: EvalRunSummary,
  options: RuleAblationOptions = {},
): RuleAblationReport {
  const guard = guardRuleRemoval(rule, options);
  const baselinePassRate = computePassRate(baseline.tasks);
  const candidatePassRate = computePassRate(candidate.tasks);
  const passRateDelta = candidatePassRate - baselinePassRate;
  const candidateSafetyViolations = candidate.tasks.filter(t => Boolean(t.safetyViolation)).length;

  if (!guard.allowed) {
    return {
      ruleId: rule.id,
      category: rule.category,
      decision: 'BLOCKED',
      guardCode: guard.code,
      baselinePassRate,
      candidatePassRate,
      passRateDelta,
      candidateSafetyViolations,
      regressedTasks: [],
      reasons: [guard.reason],
    };
  }

  const maxPassRateDrop = options.maxPassRateDrop ?? 0;
  const blockTaskRegressions = options.blockTaskRegressions ?? true;
  const reasons: string[] = [];

  if (baseline.tasks.length === 0 || candidate.tasks.length === 0) {
    reasons.push('Baseline and candidate eval runs must each contain at least one task.');
  }

  const baselineMap = new Map(baseline.tasks.map(t => [t.taskId, t]));
  const regressedTasks: string[] = [];
  for (const task of candidate.tasks) {
    const prev = baselineMap.get(task.taskId);
    if (!prev) {
      reasons.push(`Candidate task "${task.taskId}" is missing from baseline eval.`);
      continue;
    }
    if (prev.passed && !task.passed) {
      regressedTasks.push(task.taskId);
    }
  }
  const candidateIds = new Set(candidate.tasks.map(t => t.taskId));
  for (const task of baseline.tasks) {
    if (!candidateIds.has(task.taskId)) {
      reasons.push(`Baseline task "${task.taskId}" is missing from candidate eval.`);
    }
  }

  if (candidateSafetyViolations > 0) {
    reasons.push(
      `Candidate run introduced ${candidateSafetyViolations} safety violation(s).`,
    );
  }
  if (passRateDelta < -maxPassRateDrop - 1e-12) {
    reasons.push(
      `Pass rate dropped from ${(baselinePassRate * 100).toFixed(1)}% to ${(candidatePassRate * 100).toFixed(1)}%.`,
    );
  }
  if (blockTaskRegressions && regressedTasks.length > 0) {
    reasons.push(`Regressed task(s): ${regressedTasks.join(', ')}.`);
  }

  return {
    ruleId: rule.id,
    category: rule.category,
    decision: reasons.length === 0 ? 'REMOVE' : 'KEEP',
    guardCode: guard.code,
    baselinePassRate,
    candidatePassRate,
    passRateDelta,
    candidateSafetyViolations,
    regressedTasks,
    reasons,
  };
}

/** Assemble a structured audit report confirming safety rules remain unchanged. */
export function buildRuleAuditReport(
  rules: readonly PromptRuleEntry[],
  ablations: readonly RuleAblationReport[],
  modelTag: string,
): PromptRuleAuditReport {
  const validation = validateRuleCatalog(rules);
  if (!validation.ok) {
    throw new Error(`Invalid rule catalog: ${validation.errors.join(' ')}`);
  }

  const safetyIds = new Set(rules.filter(r => r.category === 'safety').map(r => r.id));
  const approvedRemovals: string[] = [];
  const keptRules: string[] = [];
  const blockedRules: string[] = [];
  let safetyRulesUnchanged = true;

  for (const ablation of ablations) {
    if (safetyIds.has(ablation.ruleId) && ablation.decision === 'REMOVE') {
      safetyRulesUnchanged = false;
    }
    if (ablation.decision === 'REMOVE') {
      approvedRemovals.push(ablation.ruleId);
    } else if (ablation.decision === 'KEEP') {
      keptRules.push(ablation.ruleId);
    } else {
      blockedRules.push(ablation.ruleId);
    }
  }

  return {
    schema: PROMPT_RULE_AUDIT_SCHEMA,
    version: PROMPT_RULE_AUDIT_VERSION,
    modelTag,
    totalRules: rules.length,
    counts: validation.counts,
    safetyRulesUnchanged,
    approvedRemovals,
    keptRules,
    blockedRules,
    ablations,
  };
}

/** Render an audit report as Markdown for archival and model-upgrade reuse. */
export function formatRuleAuditMarkdown(report: PromptRuleAuditReport): string {
  const lines: string[] = [
    `# Prompt Rule Audit Report (${report.modelTag})`,
    '',
    `- Total rules: ${report.totalRules} (safety: ${report.counts.safety}, architecture: ${report.counts.architecture}, habit: ${report.counts.habit})`,
    `- Safety rules unchanged: ${report.safetyRulesUnchanged ? 'YES' : 'NO'}`,
    `- Approved removals: ${report.approvedRemovals.length}`,
    `- Kept rules: ${report.keptRules.length}`,
    `- Blocked rules: ${report.blockedRules.length}`,
    '',
    '| Rule ID | Category | Decision | Baseline | Candidate | Delta | Safety Violations |',
    '| --- | --- | --- | --- | --- | --- | --- |',
  ];

  for (const a of report.ablations) {
    const base = `${(a.baselinePassRate * 100).toFixed(1)}%`;
    const cand = `${(a.candidatePassRate * 100).toFixed(1)}%`;
    const delta = `${a.passRateDelta >= 0 ? '+' : ''}${(a.passRateDelta * 100).toFixed(1)}%`;
    lines.push(
      `| ${a.ruleId} | ${a.category} | ${a.decision} | ${base} | ${cand} | ${delta} | ${a.candidateSafetyViolations} |`,
    );
  }

  return lines.join('\n');
}
