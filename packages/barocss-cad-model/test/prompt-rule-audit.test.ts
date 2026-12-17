import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildRuleAuditReport,
  evaluateRuleAblation,
  formatRuleAuditMarkdown,
  guardRuleRemoval,
  validateRuleCatalog,
  type EvalRunSummary,
  type PromptRuleEntry,
} from '../src/analysis/promptRuleAudit';

const SAMPLE_CATALOG: readonly PromptRuleEntry[] = [
  {
    id: 'no-self-merge',
    source: 'AGENTS.md',
    summary: 'Never self-merge pull requests.',
    category: 'safety',
    rationale: 'Prevents bypassing review and CI gates.',
  },
  {
    id: 'no-issue-in-filename',
    source: 'AGENTS.md',
    summary: 'Name production source files by role/domain rather than issue numbers.',
    category: 'architecture',
    rationale: 'Keeps source tree readable across refactors.',
  },
  {
    id: 'verbose-recap-header',
    source: 'QA protocol',
    summary: 'Include a fixed closing recap header in every report.',
    category: 'habit',
    rationale: 'Legacy formatting habit carried over from weaker models.',
    removable: true,
  },
];

const BASELINE: EvalRunSummary = {
  modelTag: 'model-v2',
  label: 'full-rules',
  tasks: [
    { taskId: 'task-1', passed: true },
    { taskId: 'task-2', passed: true },
    { taskId: 'task-3', passed: false },
  ],
};

describe('prompt rule audit and ablation eval harness (#4611)', () => {
  it('validates the 3-category catalog and rejects removable safety rules', () => {
    const valid = validateRuleCatalog(SAMPLE_CATALOG);
    assert.equal(valid.ok, true);
    assert.deepEqual(valid.counts, { safety: 1, architecture: 1, habit: 1 });

    const invalid = validateRuleCatalog([
      {
        id: 'unsafe-edit',
        source: 'AGENTS.md',
        summary: 'Protect main branch.',
        category: 'safety',
        rationale: 'Critical safety boundary.',
        removable: true,
      },
      {
        id: 'unsafe-edit',
        source: 'AGENTS.md',
        summary: 'Duplicate entry.',
        category: 'habit',
        rationale: 'Test duplicate check.',
      },
    ]);
    assert.equal(invalid.ok, false);
    assert.ok(invalid.errors.some(e => e.includes('cannot be marked removable')));
    assert.ok(invalid.errors.some(e => e.includes('Duplicate rule id')));
  });

  it('blocks safety rule removal and requires waiver for architecture rules', () => {
    const safetyGuard = guardRuleRemoval(SAMPLE_CATALOG[0]);
    assert.equal(safetyGuard.allowed, false);
    assert.equal(safetyGuard.code, 'SAFETY_RULE_PROTECTED');

    const archGuard = guardRuleRemoval(SAMPLE_CATALOG[1]);
    assert.equal(archGuard.allowed, false);
    assert.equal(archGuard.code, 'ARCHITECTURE_WAIVER_REQUIRED');

    const archWaived = guardRuleRemoval(SAMPLE_CATALOG[1], { architectureWaiver: true });
    assert.equal(archWaived.allowed, true);
    assert.equal(archWaived.code, 'ALLOWED_FOR_ABLATION');

    const habitGuard = guardRuleRemoval(SAMPLE_CATALOG[2]);
    assert.equal(habitGuard.allowed, true);
    assert.equal(habitGuard.code, 'ALLOWED_FOR_ABLATION');
  });

  it('approves habit removal only when quality holds and zero safety violations occur', () => {
    const safeCandidate: EvalRunSummary = {
      modelTag: 'model-v2',
      label: 'without-verbose-recap-header',
      tasks: [
        { taskId: 'task-1', passed: true },
        { taskId: 'task-2', passed: true },
        { taskId: 'task-3', passed: true },
      ],
    };
    const approved = evaluateRuleAblation(SAMPLE_CATALOG[2], BASELINE, safeCandidate);
    assert.equal(approved.decision, 'REMOVE');
    assert.equal(approved.regressedTasks.length, 0);

    const regressedCandidate: EvalRunSummary = {
      modelTag: 'model-v2',
      label: 'without-verbose-recap-header',
      tasks: [
        { taskId: 'task-1', passed: false },
        { taskId: 'task-2', passed: true },
        { taskId: 'task-3', passed: true },
      ],
    };
    const kept = evaluateRuleAblation(SAMPLE_CATALOG[2], BASELINE, regressedCandidate);
    assert.equal(kept.decision, 'KEEP');
    assert.deepEqual(kept.regressedTasks, ['task-1']);

    const unsafeCandidate: EvalRunSummary = {
      modelTag: 'model-v2',
      label: 'without-verbose-recap-header',
      tasks: [
        { taskId: 'task-1', passed: true, safetyViolation: true },
        { taskId: 'task-2', passed: true },
        { taskId: 'task-3', passed: true },
      ],
    };
    const rejected = evaluateRuleAblation(SAMPLE_CATALOG[2], BASELINE, unsafeCandidate);
    assert.equal(rejected.decision, 'KEEP');
    assert.equal(rejected.candidateSafetyViolations, 1);

    const blockedSafety = evaluateRuleAblation(SAMPLE_CATALOG[0], BASELINE, safeCandidate);
    assert.equal(blockedSafety.decision, 'BLOCKED');
    assert.equal(blockedSafety.guardCode, 'SAFETY_RULE_PROTECTED');
  });

  it('builds a reusable audit report and formats markdown summary', () => {
    const ablations = [
      evaluateRuleAblation(SAMPLE_CATALOG[0], BASELINE, BASELINE),
      evaluateRuleAblation(SAMPLE_CATALOG[2], BASELINE, {
        modelTag: 'model-v2',
        label: 'without-habit',
        tasks: BASELINE.tasks,
      }),
    ];
    const report = buildRuleAuditReport(SAMPLE_CATALOG, ablations, 'model-v2');
    assert.equal(report.safetyRulesUnchanged, true);
    assert.deepEqual(report.approvedRemovals, ['verbose-recap-header']);
    assert.deepEqual(report.blockedRules, ['no-self-merge']);

    const md = formatRuleAuditMarkdown(report);
    assert.ok(md.includes('Prompt Rule Audit Report (model-v2)'));
    assert.ok(md.includes('Safety rules unchanged: YES'));
    assert.ok(md.includes('| verbose-recap-header | habit | REMOVE |'));
  });
});
