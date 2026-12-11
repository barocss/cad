// Issue #796: Bound user-authorized WebMCP L2 direct-apply policy & runtime parity with file-bound stdio L2.
//
// Reuses the exact native command/edit/parameter operations (`runTool` / `features`) and L2 protection rules
// (`approvalOf`, `proposalNeededAtL2`) while requiring an explicit, one-use, revocable Studio authorization grant
// bound to the open document identity, scope, exact revision, action, target, and values, and writing a distinct
// `direct_apply` HistoryEntry on commit.
import type { StudioDoc } from '../doc/types';
import type { BrowserDirectApplyAction, BrowserDirectApplyAuditRecord, HistoryEntry } from '../doc/workflowTypes';
export type { BrowserDirectApplyAction, BrowserDirectApplyAuditRecord };
import type { BodyResult } from '../engine/evaluate';
import { revisionOf } from '../util/revision';
import { browserExtrudeTarget, canProposeBrowserPrimitive, validBoxDimension, validCylinderRadius, validExtrudeDistance } from './browserProposalTargets';
import { approvalOf, withHistory } from './proposals';
import { modelHash } from './spec';
import type { ChatState, Evaluate } from './toolKit';

export const BROWSER_DIRECT_APPLY_AUTHOR = 'browser-direct-apply';
export const DEFAULT_DIRECT_APPLY_TIMEOUT_MS = 30_000;

export type BrowserDirectApplyProfileId =
  | 'browser-reviewed-proposal'
  | 'browser-authorized-direct-l2'
  | 'stdio-file-bound-l2';

export interface WebMcpQualifiedProfile {
  readonly id: BrowserDirectApplyProfileId;
  readonly transport: 'browser-webmcp' | 'stdio-mcp';
  readonly autonomyRange: readonly (1 | 2 | 3 | 4)[];
  readonly appliesDirectly: boolean;
  readonly requiresStudioAcceptAfterRun: boolean;
  readonly requiresExplicitBoundGrant: boolean;
  readonly supportedActions: readonly string[];
  readonly mandatoryApprovalProtectedDomains: readonly string[];
  readonly historyKind: HistoryEntry['kind'];
  readonly preservedLimits: readonly string[];
}

/** Exact qualified WebMCP & stdio policy profiles recorded for #796. */
export const WEBMCP_QUALIFIED_PROFILES: readonly WebMcpQualifiedProfile[] = Object.freeze([
  Object.freeze<WebMcpQualifiedProfile>({
    id: 'browser-reviewed-proposal',
    transport: 'browser-webmcp',
    autonomyRange: [1, 2, 3, 4],
    appliesDirectly: false,
    requiresStudioAcceptAfterRun: true,
    requiresExplicitBoundGrant: false,
    supportedActions: ['first-box', 'first-cylinder', 'edit-extrude', 'hole', 'shell', 'box-match'],
    mandatoryApprovalProtectedDomains: ['assembly', 'mates', 'drawing', 'locked boundaries', 'direct geometry', 'robot', 'hard-risk'],
    historyKind: 'accept',
    preservedLimits: ['desktop Chrome WebMCP secure context only', 'no mobile direct-apply', 'no silent vendor/release expansion'],
  }),
  Object.freeze<WebMcpQualifiedProfile>({
    id: 'browser-authorized-direct-l2',
    transport: 'browser-webmcp',
    autonomyRange: [2, 3, 4],
    appliesDirectly: true,
    requiresStudioAcceptAfterRun: false,
    requiresExplicitBoundGrant: true,
    supportedActions: ['first-box', 'first-cylinder', 'edit-extrude', 'edit-parameter'],
    mandatoryApprovalProtectedDomains: ['assembly', 'mates', 'drawing', 'locked boundaries', 'direct geometry', 'robot', 'hard-risk', 'structural-multi-feature'],
    historyKind: 'direct_apply',
    preservedLimits: [
      'bound to open document identity, scope, exact revision, action, target and exact numeric values',
      'one-use, revocable, cancellable, and late-result protected',
      'refused at L1 Review All and on any protected domain or failing hard requirement',
      'preserves existing vendor, mobile, deployment and release limits',
    ],
  }),
  Object.freeze<WebMcpQualifiedProfile>({
    id: 'stdio-file-bound-l2',
    transport: 'stdio-mcp',
    autonomyRange: [2],
    appliesDirectly: true,
    requiresStudioAcceptAfterRun: false,
    requiresExplicitBoundGrant: false,
    supportedActions: ['first-box', 'first-cylinder', 'edit-extrude', 'edit-parameter'],
    mandatoryApprovalProtectedDomains: ['assembly', 'mates', 'drawing', 'locked boundaries', 'direct geometry', 'robot', 'hard-risk', 'structural-multi-feature'],
    historyKind: 'change',
    preservedLimits: ['local file-bound stdio MCP session only'],
  }),
]);

export type BrowserDirectApplyErrorCode =
  | 'l1_review_all_requires_approval'
  | 'protected_domain_requires_approval'
  | 'hard_risk_requires_approval'
  | 'invalid_arguments'
  | 'target_unavailable'
  | 'grant_revoked'
  | 'grant_consumed'
  | 'direct_apply_pending'
  | 'grant_target_mismatch'
  | 'grant_values_mismatch'
  | 'stale_part'
  | 'direct_apply_cancelled'
  | 'direct_apply_timeout'
  | 'evaluation_failed';

export type BrowserDirectApplyValues =
  | { readonly width: number; readonly depth: number; readonly height: number }
  | { readonly radius: number; readonly height: number }
  | { readonly height: number }
  | { readonly value: number };

export interface BrowserDirectApplyGrantSpec {
  readonly doc: StudioDoc;
  readonly scope: object;
  readonly bodies: readonly BodyResult[];
  readonly autonomyLevel: 1 | 2 | 3 | 4;
  readonly action: BrowserDirectApplyAction;
  readonly target: string;
  readonly values: BrowserDirectApplyValues;
}

export interface BrowserDirectApplyGrant {
  readonly grantId: string;
  readonly profile: 'browser-authorized-direct-l2';
  readonly authorizedBy: 'user';
  readonly owner: StudioDoc;
  readonly scope: object;
  readonly expectedRevision: string;
  readonly autonomyLevel: 2 | 3 | 4;
  readonly action: BrowserDirectApplyAction;
  readonly target: string;
  readonly values: Readonly<Record<string, number>>;
  readonly createdAt: string;
  isRevoked(): boolean;
  isUsed(): boolean;
  isPending(): boolean;
}

export interface BrowserDirectApplyRequest {
  readonly action: BrowserDirectApplyAction;
  readonly target: string;
  readonly values: Readonly<Record<string, unknown>>;
  readonly expectedRevision: string;
}

export interface BrowserDirectApplySnapshot {
  readonly doc: StudioDoc;
  readonly scope: object;
  readonly bodies: BodyResult[];
  readonly autonomyLevel: 1 | 2 | 3 | 4;
}

export interface BrowserDirectApplyRuntime {
  getSnapshot(): BrowserDirectApplySnapshot | undefined;
  isCurrent(): boolean;
  evaluate: Evaluate;
  commit(nextDoc: StudioDoc): boolean;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export type BrowserDirectApplyGrantResult =
  | { readonly ok: true; readonly grant: BrowserDirectApplyGrant }
  | { readonly ok: false; readonly code: BrowserDirectApplyErrorCode; readonly message: string; readonly protectedDomains?: readonly string[] };

export type BrowserDirectApplyOutcome =
  | {
    readonly ok: true;
    readonly applied: true;
    readonly profile: 'browser-authorized-direct-l2';
    readonly grantId: string;
    readonly baseRevision: string;
    readonly revision: string;
    readonly historyId: string;
    readonly historyEntry: HistoryEntry;
    readonly doc: StudioDoc;
    readonly bodies: BodyResult[];
  }
  | {
    readonly ok: false;
    readonly applied: false;
    readonly code: BrowserDirectApplyErrorCode;
    readonly message: string;
    readonly protectedDomains?: readonly string[];
  };

interface InternalGrantState {
  revoked: boolean;
  used: boolean;
  pending: boolean;
  abortController: AbortController;
}

const grantStates = new WeakMap<BrowserDirectApplyGrant, InternalGrantState>();
let grantSequence = 0;

/** Detect protected document domains that MUST ALWAYS require explicit Studio proposal approval. */
export function protectedDomainsOf(doc: StudioDoc, candidateDoc?: StudioDoc): string[] {
  const reasons = new Set<string>();
  if (doc.instances?.length) reasons.add('assembly');
  if (doc.assemblySteps?.length) reasons.add('assembly steps');
  if (doc.mates?.length) reasons.add('mates');
  if (doc.drawing) reasons.add('drawing');
  if (doc.direct) reasons.add('direct geometry');
  if (doc.robot) reasons.add('robot');
  if (
    doc.interfaces && (
      doc.interfaces.datums.length > 0 ||
      doc.interfaces.keepouts.length > 0 ||
      doc.interfaces.holePatterns.length > 0 ||
      doc.interfaces.envelopes.length > 0
    )
  ) reasons.add('locked boundaries');
  if (doc.instances?.some(i => Boolean(i.part?.source))) reasons.add('locked part');
  if (doc.proposals?.some(p => p.status === 'open')) reasons.add('open proposal');
  if (candidateDoc) {
    for (const reason of approvalOf(doc, candidateDoc)) reasons.add(reason);
  }
  return [...reasons];
}

export function checkDirectApplyProtection(
  doc: StudioDoc,
  autonomyLevel: 1 | 2 | 3 | 4,
  candidateDoc?: StudioDoc,
): { readonly ok: true } | { readonly ok: false; readonly code: BrowserDirectApplyErrorCode; readonly message: string; readonly protectedDomains?: readonly string[] } {
  if (autonomyLevel < 2) {
    return {
      ok: false,
      code: 'l1_review_all_requires_approval',
      message: 'Autonomy L1 (Review All) requires proposal approval; direct apply is only eligible at L2–L4.',
    };
  }
  const domains = protectedDomainsOf(doc, candidateDoc);
  if (domains.length > 0) {
    return {
      ok: false,
      code: 'protected_domain_requires_approval',
      message: `Protected domain requires Studio proposal approval (${domains.join(', ')}).`,
      protectedDomains: domains,
    };
  }
  return { ok: true };
}

function normalizeBoundValues(
  action: BrowserDirectApplyAction,
  values: Readonly<Record<string, unknown>>,
): Readonly<Record<string, number>> | null {
  const keys = Object.keys(values).sort();
  if (action === 'first-box') {
    if (keys.join(',') !== 'depth,height,width') return null;
    const { width, depth, height } = values;
    if (!validBoxDimension(width) || !validBoxDimension(depth) || !validBoxDimension(height)) return null;
    return Object.freeze({ width, depth, height });
  }
  if (action === 'first-cylinder') {
    if (keys.join(',') !== 'height,radius') return null;
    const { radius, height } = values;
    if (!validCylinderRadius(radius) || !validBoxDimension(height)) return null;
    return Object.freeze({ radius, height });
  }
  if (action === 'edit-extrude') {
    if (keys.join(',') !== 'height') return null;
    const { height } = values;
    if (!validExtrudeDistance(height)) return null;
    return Object.freeze({ height });
  }
  if (action === 'edit-parameter') {
    if (keys.join(',') !== 'value') return null;
    const { value } = values;
    if (typeof value !== 'number' || !Number.isFinite(value)) return null;
    return Object.freeze({ value });
  }
  return null;
}

function valuesMatchExact(expected: Readonly<Record<string, number>>, actual: Readonly<Record<string, unknown>>): boolean {
  const expectedKeys = Object.keys(expected).sort();
  const actualKeys = Object.keys(actual).sort();
  if (expectedKeys.length !== actualKeys.length) return false;
  return expectedKeys.every((k, i) => k === actualKeys[i] && typeof actual[k] === 'number' && Object.is(actual[k], expected[k]));
}

const TARGET_OK = { ok: true } as const;
const ERR_TARGET_EXTRUDE = { ok: false, code: 'target_unavailable', message: 'Direct Extrude edit requires the current standalone Extrude body key.' } as const;
const ERR_TARGET_BOX_HEIGHT = { ok: false, code: 'invalid_arguments', message: 'A Box or Cylinder height must be at least 1 mm.' } as const;
const ERR_TARGET_SAME_HEIGHT = { ok: false, code: 'invalid_arguments', message: 'Choose a different Extrude height than the current value.' } as const;
const ERR_GRANT_UNKNOWN: BrowserDirectApplyOutcome = { ok: false, applied: false, code: 'grant_revoked', message: 'Unknown or retired direct-apply grant.' };
const ERR_GRANT_REVOKED: BrowserDirectApplyOutcome = { ok: false, applied: false, code: 'grant_revoked', message: 'The direct-apply grant was revoked by the user.' };
const ERR_GRANT_CONSUMED: BrowserDirectApplyOutcome = { ok: false, applied: false, code: 'grant_consumed', message: 'This one-use direct-apply grant has already been consumed.' };
const ERR_GRANT_PENDING: BrowserDirectApplyOutcome = { ok: false, applied: false, code: 'direct_apply_pending', message: 'This direct-apply grant is already evaluating.' };
const ERR_GRANT_STALE: BrowserDirectApplyOutcome = { ok: false, applied: false, code: 'stale_part', message: 'The open document, scope, or revision changed since the grant was authorized.' };
const ERR_GRANT_VALUES_MISMATCH: BrowserDirectApplyOutcome = { ok: false, applied: false, code: 'grant_values_mismatch', message: 'Direct-apply values do not match the exact values authorized by the user.' };
const ERR_GRANT_REVOKED_INFLIGHT: BrowserDirectApplyOutcome = { ok: false, applied: false, code: 'grant_revoked', message: 'The direct-apply grant was revoked while evaluating.' };
const ERR_GRANT_TIMEOUT: BrowserDirectApplyOutcome = { ok: false, applied: false, code: 'direct_apply_timeout', message: 'Direct-apply evaluation timed out; document unchanged.' };
const ERR_GRANT_CANCELLED: BrowserDirectApplyOutcome = { ok: false, applied: false, code: 'direct_apply_cancelled', message: 'Direct-apply evaluation was cancelled; document unchanged.' };
const ERR_GRANT_STALE_INFLIGHT: BrowserDirectApplyOutcome = { ok: false, applied: false, code: 'stale_part', message: 'Late direct-apply result dropped because the document, scope, or revision changed in flight.' };
const ERR_GRANT_L1_DROP: BrowserDirectApplyOutcome = { ok: false, applied: false, code: 'l1_review_all_requires_approval', message: 'Autonomy dropped to L1 while evaluating; direct apply refused.' };
const ERR_GRANT_STALE_COMMIT: BrowserDirectApplyOutcome = { ok: false, applied: false, code: 'stale_part', message: 'Late direct-apply result dropped right before commit.' };
const ERR_GRANT_COMMIT_REJECTED: BrowserDirectApplyOutcome = { ok: false, applied: false, code: 'stale_part', message: 'Studio rejected commit because the workspace was no longer idle or current.' };

function validateTargetForAction(
  doc: StudioDoc,
  bodies: readonly BodyResult[],
  action: BrowserDirectApplyAction,
  target: string,
  values: Readonly<Record<string, number>>,
): { readonly ok: true; readonly extrudeIndex?: number } | { readonly ok: false; readonly code: BrowserDirectApplyErrorCode; readonly message: string } {
  if (action === 'first-box' || action === 'first-cylinder') {
    if (target !== 'empty-part' || !canProposeBrowserPrimitive(doc, bodies)) {
      return { ok: false, code: 'target_unavailable', message: `Direct ${action} requires an empty part with target "empty-part".` };
    }
    return TARGET_OK;
  }
  if (action === 'edit-extrude') {
    const ext = browserExtrudeTarget(doc, bodies);
    if (!ext || ext.body !== target) {
      return ERR_TARGET_EXTRUDE;
    }
    if (ext.node.made && !validBoxDimension(values.height)) {
      return ERR_TARGET_BOX_HEIGHT;
    }
    if (ext.height === values.height) {
      return ERR_TARGET_SAME_HEIGHT;
    }
    return { ok: true, extrudeIndex: ext.index };
  }
  // edit-parameter
  if (!target || !Object.prototype.hasOwnProperty.call(doc.parameters, target)) {
    return { ok: false, code: 'target_unavailable', message: `Named parameter "${target}" does not exist on the current part.` };
  }
  const currentVal = doc.parameters[target];
  if (typeof currentVal !== 'number' || !Number.isFinite(currentVal)) {
    return { ok: false, code: 'target_unavailable', message: `Parameter "${target}" is not a finite numeric parameter.` };
  }
  if (Object.is(currentVal, values.value)) {
    return { ok: false, code: 'invalid_arguments', message: `Parameter "${target}" already has value ${currentVal}.` };
  }
  return TARGET_OK;
}

/**
 * Authorize one explicit, bound, one-use direct-apply grant in Studio for L2–L4.
 * Bound to current open document identity, scope, exact revision, action, target, and values.
 */
export function createBrowserDirectApplyGrant(spec: BrowserDirectApplyGrantSpec): BrowserDirectApplyGrantResult {
  const protection = checkDirectApplyProtection(spec.doc, spec.autonomyLevel);
  if (!protection.ok) return protection;

  const boundValues = normalizeBoundValues(spec.action, spec.values as Readonly<Record<string, unknown>>);
  if (!boundValues) {
    return { ok: false, code: 'invalid_arguments', message: `Invalid values for direct-apply action "${spec.action}".` };
  }

  const targetCheck = validateTargetForAction(spec.doc, spec.bodies, spec.action, spec.target, boundValues);
  if (!targetCheck.ok) return targetCheck;

  const expectedRevision = revisionOf(spec.doc);
  grantSequence += 1;
  const grantId = `bda-${expectedRevision.slice(0, 8)}-${grantSequence}`;
  const state: InternalGrantState = {
    revoked: false,
    used: false,
    pending: false,
    abortController: new AbortController(),
  };

  const grant: BrowserDirectApplyGrant = Object.freeze({
    grantId,
    profile: 'browser-authorized-direct-l2',
    authorizedBy: 'user',
    owner: spec.doc,
    scope: spec.scope,
    expectedRevision,
    autonomyLevel: spec.autonomyLevel as 2 | 3 | 4,
    action: spec.action,
    target: spec.target,
    values: boundValues,
    createdAt: new Date().toISOString(),
    isRevoked: () => state.revoked,
    isUsed: () => state.used,
    isPending: () => state.pending,
  });
  grantStates.set(grant, state);
  return { ok: true, grant };
}

/** Revoke an authorized direct-apply grant immediately, cancelling any in-flight evaluation. */
export function revokeBrowserDirectApplyGrant(grant: BrowserDirectApplyGrant): void {
  const state = grantStates.get(grant);
  if (!state || state.revoked) return;
  state.revoked = true;
  if (!state.abortController.signal.aborted) {
    state.abortController.abort(new Error('grant_revoked'));
  }
}

function makeCancellableEvaluate(evaluate: Evaluate, signal: AbortSignal): Evaluate {
  return async (doc, screwWinding) => {
    if (signal.aborted) return null;
    let cancel!: () => void;
    const stopped = new Promise<null>(resolve => { cancel = () => resolve(null); });
    signal.addEventListener('abort', cancel, { once: true });
    try {
      return await Promise.race([evaluate(doc, screwWinding), stopped]);
    } finally {
      signal.removeEventListener('abort', cancel);
    }
  };
}

function summarizeDirectApply(action: BrowserDirectApplyAction, target: string, values: Readonly<Record<string, number>>): string {
  if (action === 'first-box') return `Direct Box ${values.width} × ${values.depth} × ${values.height} mm (user-authorized WebMCP L2)`;
  if (action === 'first-cylinder') return `Direct Cylinder R${values.radius} × ${values.height} mm (user-authorized WebMCP L2)`;
  if (action === 'edit-extrude') return `Direct Extrude ${target} height → ${values.height} mm (user-authorized WebMCP L2)`;
  return `Direct parameter ${target} → ${values.value} (user-authorized WebMCP L2)`;
}

/**
 * Execute an explicitly authorized bound WebMCP L2 direct-apply grant with full parity against stdio L2,
 * retaining grant, revision, one-use, revocation, cancellation, protected-domain, hard-risk, and late-result guards.
 */
export async function executeBrowserDirectApply(
  grant: BrowserDirectApplyGrant,
  request: BrowserDirectApplyRequest,
  runtime: BrowserDirectApplyRuntime,
): Promise<BrowserDirectApplyOutcome> {
  const state = grantStates.get(grant);
  if (!state) {
    return ERR_GRANT_UNKNOWN;
  }
  if (state.revoked) {
    return ERR_GRANT_REVOKED;
  }
  if (state.used) {
    return ERR_GRANT_CONSUMED;
  }
  if (state.pending) {
    return ERR_GRANT_PENDING;
  }

  const snapshot = runtime.getSnapshot();
  if (
    !snapshot ||
    !runtime.isCurrent() ||
    snapshot.doc !== grant.owner ||
    snapshot.scope !== grant.scope ||
    revisionOf(snapshot.doc) !== grant.expectedRevision ||
    request.expectedRevision !== grant.expectedRevision
  ) {
    return ERR_GRANT_STALE;
  }

  const liveProtection = checkDirectApplyProtection(snapshot.doc, snapshot.autonomyLevel);
  if (!liveProtection.ok) {
    return { ok: false, applied: false, code: liveProtection.code, message: liveProtection.message, protectedDomains: liveProtection.protectedDomains };
  }

  if (request.action !== grant.action || request.target !== grant.target) {
    return {
      ok: false,
      applied: false,
      code: 'grant_target_mismatch',
      message: `Direct-apply request (${request.action} on ${request.target}) does not match authorized grant (${grant.action} on ${grant.target}).`,
    };
  }
  if (!valuesMatchExact(grant.values, request.values)) {
    return ERR_GRANT_VALUES_MISMATCH;
  }

  const targetCheck = validateTargetForAction(snapshot.doc, snapshot.bodies, grant.action, grant.target, grant.values);
  if (!targetCheck.ok) {
    return { ok: false, applied: false, code: targetCheck.code, message: targetCheck.message };
  }

  const timeoutMs = runtime.timeoutMs ?? DEFAULT_DIRECT_APPLY_TIMEOUT_MS;
  const deadline = AbortSignal.timeout(timeoutMs);
  const signals = runtime.signal ? [runtime.signal, state.abortController.signal, deadline] : [state.abortController.signal, deadline];
  const combinedSignal = AbortSignal.any(signals);
  const evaluate = makeCancellableEvaluate(runtime.evaluate, combinedSignal);

  state.pending = true;
  try {
    // Run the EXACT same tool call path as file-bound stdio L2 so native nodes, parameters, and outputs match bit-for-bit.
    const chatState: ChatState = { doc: snapshot.doc, bodies: snapshot.bodies };
    let toolArgs: Record<string, unknown>;
    if (grant.action === 'first-box') {
      toolArgs = {
        action: 'command',
        command: 'box',
        values: { w: grant.values.width, d: grant.values.depth, h: grant.values.height, x: 0, y: 0, z: 0 },
        expectedRevision: grant.expectedRevision,
      };
    } else if (grant.action === 'first-cylinder') {
      toolArgs = {
        action: 'command',
        command: 'cylinder',
        values: { r: grant.values.radius, h: grant.values.height, x: 0, y: 0, z: 0 },
        expectedRevision: grant.expectedRevision,
      };
    } else if (grant.action === 'edit-extrude') {
      toolArgs = {
        action: 'edit',
        index: targetCheck.extrudeIndex!,
        values: { h: grant.values.height },
        expectedRevision: grant.expectedRevision,
      };
    } else {
      toolArgs = {
        action: 'parameters',
        set: { [grant.target]: grant.values.value },
      };
    }

    const [{ runTool }, { proposalNeededAtL2 }] = await Promise.all([
      import('./tools'),
      import('./part/proposals'),
    ]);
    const outcome = await runTool(chatState, 'features', toolArgs, evaluate).catch(() => null);

    // Late-result, cancellation, revocation, timeout, and document-swap guards BEFORE any commit.
    if (state.revoked) {
      return ERR_GRANT_REVOKED_INFLIGHT;
    }
    if (deadline.aborted) {
      return ERR_GRANT_TIMEOUT;
    }
    if (runtime.signal?.aborted) {
      return ERR_GRANT_CANCELLED;
    }

    const afterSnapshot = runtime.getSnapshot();
    if (
      !afterSnapshot ||
      !runtime.isCurrent() ||
      afterSnapshot.doc !== grant.owner ||
      afterSnapshot.scope !== grant.scope ||
      revisionOf(afterSnapshot.doc) !== grant.expectedRevision
    ) {
      return ERR_GRANT_STALE_INFLIGHT;
    }
    if (afterSnapshot.autonomyLevel < 2) {
      return ERR_GRANT_L1_DROP;
    }

    if (!outcome || outcome.isError || !outcome.changed) {
      return { ok: false, applied: false, code: 'evaluation_failed', message: outcome?.content || 'Direct-apply native evaluation failed.' };
    }

    // Re-check protected domains and L2 hard-requirement / structural gate on the evaluated candidate!
    const postProtection = checkDirectApplyProtection(snapshot.doc, afterSnapshot.autonomyLevel, outcome.state.doc);
    if (!postProtection.ok) {
      return { ok: false, applied: false, code: postProtection.code, message: postProtection.message, protectedDomains: postProtection.protectedDomains };
    }

    if (snapshot.doc.nodes.length > 0) {
      const l2Refusal = await proposalNeededAtL2(snapshot.doc, outcome.state, evaluate);
      if (l2Refusal) {
        return {
          ok: false,
          applied: false,
          code: 'hard_risk_requires_approval',
          message: `Direct apply refused because L2 requires proposal approval: ${l2Refusal}.`,
        };
      }
    }

    // Re-verify freshness once more after async requirement checks before committing!
    const finalSnapshot = runtime.getSnapshot();
    if (
      state.revoked ||
      runtime.signal?.aborted ||
      deadline.aborted ||
      !finalSnapshot ||
      !runtime.isCurrent() ||
      finalSnapshot.doc !== grant.owner ||
      finalSnapshot.scope !== grant.scope ||
      revisionOf(finalSnapshot.doc) !== grant.expectedRevision
    ) {
      return ERR_GRANT_STALE_COMMIT;
    }

    const audit: BrowserDirectApplyAuditRecord = {
      profile: 'browser-authorized-direct-l2',
      grantId: grant.grantId,
      authorizedBy: 'user',
      autonomyLevel: grant.autonomyLevel,
      baseRevision: grant.expectedRevision,
      action: grant.action,
      target: grant.target,
      values: { ...grant.values },
    };

    const nextDoc = withHistory(outcome.state.doc, {
      kind: 'direct_apply',
      by: { agent: BROWSER_DIRECT_APPLY_AUTHOR },
      model_hash: modelHash(outcome.state.doc),
      summary: summarizeDirectApply(grant.action, grant.target, grant.values),
      direct_apply: audit,
    });
    const historyEntry = nextDoc.history![nextDoc.history!.length - 1];

    if (!runtime.commit(nextDoc)) {
      return ERR_GRANT_COMMIT_REJECTED;
    }
    state.used = true;

    return {
      ok: true,
      applied: true,
      profile: 'browser-authorized-direct-l2',
      grantId: grant.grantId,
      baseRevision: grant.expectedRevision,
      revision: revisionOf(nextDoc),
      historyId: historyEntry.id,
      historyEntry,
      doc: nextDoc,
      bodies: outcome.state.bodies,
    };
  } finally {
    state.pending = false;
  }
}
