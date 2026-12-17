# Prompt & AGENTS Rule Audit Protocol

Reusable workflow for classifying instruction rules into three categories and safely pruning legacy habits when upgrading models.

## Rule Categories

| Category | Meaning | Removal Policy |
| --- | --- | --- |
| `safety` | Hard boundaries protecting branches, approvals, source integrity, or duplicate-work checks. | Protected (`SAFETY_RULE_PROTECTED`). Never removable. |
| `architecture` | Repository conventions such as naming, module boundaries, or test extensions. | Requires an explicit `architectureWaiver` before ablation. |
| `habit` | Legacy procedural or formatting instructions added for weaker models. | Eligible for single-rule ablation evaluation. |

## Ablation Procedure

1. List all active rules in a `PromptRuleEntry[]` catalog and validate with `validateRuleCatalog`.
2. Run a fixed baseline eval set (`EvalRunSummary`) with all rules active.
3. For each `habit` rule, run the identical task set with only that rule removed.
4. Compare runs via `evaluateRuleAblation`:
   - `REMOVE`: zero safety violations, zero missing/extra tasks, pass rate drop within `maxPassRateDrop` (default `0`), and no task regressions when `blockTaskRegressions` is `true`.
   - `KEEP`: any safety violation, pass-rate drop, or task regression.
   - `BLOCKED`: attempted ablation of a `safety` rule or unwaived `architecture` rule.
5. Record the result using `buildRuleAuditReport` and archive the Markdown output from `formatRuleAuditMarkdown` for the next model upgrade.

## Module Location

- Implementation: `packages/barocss-cad-model/src/analysis/promptRuleAudit.ts`
- Tests: `packages/barocss-cad-model/test/prompt-rule-audit.test.ts`
