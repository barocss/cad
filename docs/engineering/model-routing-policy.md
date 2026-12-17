# Model / Effort Routing Policy & Cost-per-Task Record Schema

This document defines the recommended model tier and reasoning effort by task type, plus the execution cost record schema used to track cost-per-task across scheduled runs and subagents (#4610).

## Boundary vs. Outcome Ledger (`#4452`)

- **Outcome Ledger (`packages/barocss-cad-model/src/analysis/outcomeLedger.ts`, `#4452`)** records *what changed* (baseline → intervention → verified outcome delta).
- **Task Cost Ledger (`packages/barocss-cad-model/src/analysis/taskCostLedger.ts`, `#4610`)** records *what it cost to run* (model identifier, tier, effort level, tokens, elapsed duration, verdict, and linked closed issues / QA delta).
- Actual model selection belongs to the runtime environment; this repository defines the routing policy, record schema, validation, and aggregation helpers.

## Recommended Routing by Task Type

| Task Type (`taskType`) | Recommended Tier | Recommended Effort | When to Use |
| --- | --- | --- | --- |
| `triage` / `formatting` / `status-check` / `doc-sync` | `economy` | `low` | Routine label/status checks, boilerplate edits, log formatting, doc typo fixes |
| `feature` / `bugfix` / `test-authoring` / `refactor` | `standard` | `medium` | Default lane for scoped implementation, unit tests, and straightforward bug fixes |
| `architecture` / `cross-package-debug` / `review` | `capable` | `high` | Multi-package type/CI diagnosis, numerical/B-Rep debugging, design reviews |
| `unverifiable-spec` / `novel-math` / `security-audit` | `frontier` | `max` | Reserved for tasks that cannot be verified quickly by automated checks or involve novel mathematical derivations |

### Escalation Rule

Start at the default lane (`standard` / `medium`) or `economy` / `low` for routine scheduled jobs. Escalate one tier only when automated verification fails twice on the same root cause or the task has no deterministic oracle.

## Execution Record Schema (`TaskCostRecord`, v1)

Implemented in `packages/barocss-cad-model/src/analysis/taskCostLedger.ts`:

- `schema`: `'barocss-task-cost-record'`
- `version`: `1`
- `runId`: unique execution identifier (string)
- `taskId`: issue, PR, or schedule task identifier (string)
- `taskType`: routing category (`triage` | `formatting` | `status-check` | `doc-sync` | `feature` | `bugfix` | `test-authoring` | `refactor` | `architecture` | `cross-package-debug` | `review` | `unverifiable-spec` | `novel-math` | `security-audit` | `custom`)
- `model`: runtime model string (e.g., `'model-economy-v1'`)
- `tier`: `'economy' | 'standard' | 'capable' | 'frontier'`
- `effort`: `'low' | 'medium' | 'high' | 'max'`
- `tokens`: `{ input: number; output: number; total: number }`
- `durationMs`: non-negative finite elapsed wall time in milliseconds
- `costUsd`: optional non-negative estimated USD cost for the run
- `verdict`: `'pass' | 'fail' | 'blocked' | 'skipped'`
- `closedIssues`: optional array of issue numbers closed by the task
- `qaDelta`: optional `{ passDelta: number; failDelta: number; regressionCount?: number }`
- `timestamp`: ISO-8601 UTC timestamp string

## Periodic Cost-per-Outcome Review

Use `summarizeTaskCostLedger(records)` to aggregate:
- total runs, total tokens, total duration, total USD cost, and verdict counts
- breakdown by `tier`, `effort`, and `taskType`
- cost per closed issue (`costPerClosedIssueUsd`, `tokensPerClosedIssue`)
- cumulative QA pass/fail deltas and regression counts

Review the aggregated ledger on a regular schedule (e.g., weekly) to verify that routine jobs remain on `economy`/`low` and `max` effort stays restricted to unverifiable high-impact work.
