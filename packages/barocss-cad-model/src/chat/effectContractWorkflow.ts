/**
 * Chat / Agent Workflow Effect-Contract Runner (`barocss/cad#4856`, Layer 4).
 *
 * Bridges Layer 4 (`checkSpec`, `runOps`) with Layer 3 `GeometryEffectContract` so agent workflow
 * batches share the exact same declarative contract schema, verification rules, and atomic rollback
 * as `runCommandScript` and `executeVefbAgentAction` — with full `checkSpec` requirement evaluation
 * and `verifyReferences` checking.
 */
import type { StudioDoc } from '../doc/types';
import { evaluateDoc, type BodyResult } from '../engine/evaluate';
import {
  buildEffectContractRefusal,
  captureGeometryEffectSnapshotAsync,
  validateGeometryEffectContract,
  verifyGeometryEffectContract,
  type AsyncRequirementSnapshotEvaluator,
  type GeometryEffectContract,
  type GeometryEffectMetrics,
  type GeometryEffectViolation,
  type RequirementSnapshot,
} from '../commands/geometryEffectContract';
import type { CadCommandRefusal } from '../commands/commandRegistryTypesAndHelpers';
import { runOps, type OpsRun } from './part/history';
import { checkSpec } from './spec';
import type { ChatState, Evaluate, PartRun, ToolOutcome } from './toolKit';

/** Adapt Layer 4 `checkSpec` to `AsyncRequirementSnapshotEvaluator` for full requirement regression checking. */
export function createSpecRequirementEvaluator(
  evaluate: Evaluate = async (doc: StudioDoc) => evaluateDoc(doc, 0, 8, false),
): AsyncRequirementSnapshotEvaluator {
  return async (doc: StudioDoc, bodies: readonly BodyResult[]): Promise<RequirementSnapshot> => {
    const { outcomes } = await checkSpec(doc, bodies, evaluate);
    const passedIds: string[] = [];
    const failedIds: string[] = [];
    const unknownIds: string[] = [];
    for (const [id, outcome] of outcomes) {
      if (outcome.status === 'pass') passedIds.push(id);
      else if (outcome.status === 'fail') failedIds.push(id);
      else unknownIds.push(id);
    }
    return { passCount: passedIds.length, passedIds, failedIds, unknownIds };
  };
}

export interface WorkflowOpsContractResult {
  readonly ok: boolean;
  readonly rolledBack: boolean;
  readonly state: ChatState;
  readonly run?: OpsRun;
  readonly failedOutcome?: ToolOutcome;
  readonly contractVerified?: boolean;
  readonly contractViolations?: readonly GeometryEffectViolation[];
  readonly effectMetrics?: GeometryEffectMetrics;
  readonly refusal: CadCommandRefusal | null;
}

/**
 * Execute a batch of workflow ops (`runOps`) under an optional `GeometryEffectContract`.
 * - When `contract` is `undefined`, preserves exact `runOps` behavior with zero snapshot overhead.
 * - When `contract` is violated, rolls `state` back to the exact pre-execution `ChatState` and returns
 *   structured `contractViolations`, `effectMetrics`, and `refusal`.
 */
export async function runWorkflowOpsWithContract(
  dispatch: PartRun,
  state: ChatState,
  ops: unknown,
  evaluate: Evaluate,
  contract?: GeometryEffectContract,
): Promise<WorkflowOpsContractResult> {
  if (contract === undefined) {
    const run = await runOps(dispatch, state, ops, evaluate);
    if ('fail' in run) {
      return {
        ok: false,
        rolledBack: true,
        state,
        failedOutcome: run.fail,
        refusal: { code: 'WORKFLOW_OPS_FAILED', message: run.fail.content },
      };
    }
    return { ok: true, rolledBack: false, state: run.cur, run, refusal: null };
  }

  const checked = validateGeometryEffectContract(contract);
  if (!checked.ok) {
    return {
      ok: false,
      rolledBack: true,
      state,
      contractVerified: false,
      contractViolations: [],
      refusal: checked.refusal,
    };
  }

  const reqEval = createSpecRequirementEvaluator(evaluate);
  const before = await captureGeometryEffectSnapshotAsync(state.doc, checked.contract, {
    requirementEvaluator: reqEval,
    evaluate,
  });

  const run = await runOps(dispatch, state, ops, evaluate);
  if ('fail' in run) {
    return {
      ok: false,
      rolledBack: true,
      state,
      failedOutcome: run.fail,
      contractVerified: false,
      refusal: { code: 'WORKFLOW_OPS_FAILED', message: run.fail.content },
    };
  }

  const after = await captureGeometryEffectSnapshotAsync(run.cur.doc, checked.contract, {
    requirementEvaluator: reqEval,
    evaluate,
  });
  const verification = verifyGeometryEffectContract(checked.contract, before, after);
  if (!verification.ok) {
    return {
      ok: false,
      rolledBack: true,
      state,
      run,
      contractVerified: false,
      contractViolations: verification.violations,
      effectMetrics: verification.metrics,
      refusal: buildEffectContractRefusal(verification),
    };
  }

  return {
    ok: true,
    rolledBack: false,
    state: run.cur,
    run,
    contractVerified: true,
    effectMetrics: verification.metrics,
    refusal: null,
  };
}
