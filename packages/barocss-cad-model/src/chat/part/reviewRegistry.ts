// Generic proposal review policy & evidence provider registry.
// Core proposal dispatchers (`chat/part/proposals.ts`, `chat/part/modelCandidate.ts`) iterate registered policies
// through this interface instead of hardcoding geometry-family-pinned review modules.
import type { Brep } from '@barocss/cad';
import type { StudioDoc } from '../../engine/doc';
import type { BodyResult } from '../../engine/evaluate';
import type { Op, Proposal } from '../../engine/schema/proposals';
import { isObj } from '../../util/guards';
import { revisionOf } from '../../util/revision';
import type { Evaluate } from '../toolKit';

export type ProposalReviewScope = 'part' | 'assembly' | 'any';

export interface ProposalMatch {
  readonly revision: string;
}

export interface ProposalMatchContext {
  readonly doc: StudioDoc;
  readonly proposal: Proposal;
}

export interface NativeBodyEntry {
  readonly key: string;
  readonly brep: Brep;
}

export interface PartEvidencePayload {
  readonly kind: 'part';
  readonly brep: Brep;
  readonly geometry: Record<string, unknown>;
  readonly label?: string;
}

export interface AssemblyEvidencePayload {
  readonly kind: 'assembly';
  readonly native: NativeBodyEntry[];
  readonly bodySha256: string;
  readonly assemblySha256: string;
  readonly geometry: Record<string, unknown>;
  readonly label?: string;
}

export type CollectedEvidence = PartEvidencePayload | AssemblyEvidencePayload;
export type EvidenceResult = CollectedEvidence | { readonly error: string } | undefined;

export interface ProposalEvidenceContext<TMatch extends ProposalMatch = ProposalMatch> {
  readonly base: StudioDoc;
  readonly baseBodies: readonly BodyResult[];
  readonly candidate: StudioDoc;
  readonly candidateBodies: readonly BodyResult[];
  readonly proposal: Proposal;
  readonly match: TMatch;
  readonly evaluate: Evaluate;
}

export interface EvidenceProvider<TMatch extends ProposalMatch = ProposalMatch> {
  readonly id: string;
  readonly failureMessage?: string;
  collect(ctx: ProposalEvidenceContext<TMatch>): Promise<EvidenceResult> | EvidenceResult;
}

export interface ProposalApprovalContext {
  readonly base: StudioDoc;
  readonly candidate: StudioDoc;
  readonly ops: readonly Op[];
  readonly proposal?: Proposal;
}

export interface ProposalAcceptRefusalContext {
  readonly proposal: Proposal;
  readonly ops: readonly Op[];
  readonly stage: 'pre-replay' | 'post-replay';
}

export interface ProposalRebaseContext {
  readonly doc: StudioDoc;
  readonly proposal: Proposal;
  readonly reviewHistory: readonly StudioDoc[];
}

export interface ProposalRebasePlan {
  readonly ops: Op[];
  readonly approval?: readonly string[];
  verify?(candidate: StudioDoc): string | undefined;
}

export type ProposalRebaseOutcome = ProposalRebasePlan | { readonly error: string } | undefined;

export interface ProposalPartialDocContext {
  readonly proposal: Pick<Proposal, 'ops' | 'orders'>;
  readonly leaveOut: readonly string[];
}

export interface ProposalSummaryContext {
  readonly ops: readonly Op[];
  readonly executedResults: readonly Record<string, unknown>[];
}

export interface ProposalReviewPolicy<TMatch extends ProposalMatch = ProposalMatch> {
  readonly id: string;
  /** Document scope for model review matching. Defaults to `'part'` when `match` is defined, else `'any'`. */
  readonly scope?: ProposalReviewScope;
  /** Higher priority runs earlier; equal priority preserves registration order. Defaults to `0`. */
  readonly priority?: number;
  /** Human-readable summary label for rendered review candidates. */
  readonly label?: string | ((geometry: Record<string, unknown>) => string);
  /** Fallback error message when evidence collection returns `undefined`. */
  readonly evidenceFailureMessage?: string;
  /** Approval labels that remain attached across subsequent rebases when already present on `proposal.risk.approval`. */
  readonly preservedRebaseApprovals?: readonly string[];
  /** Standalone evidence provider used if `collectEvidence` is not specified directly. */
  readonly evidenceProvider?: EvidenceProvider<TMatch>;
  /** Recognize a proposal eligible for model review and return its pinned match payload (including `revision`). */
  match?(ctx: ProposalMatchContext): TMatch | undefined;
  /** Recognize a proposal eligible for direct-geometry review and return its pinned revision. */
  directReviewRevision?(proposal: Proposal): string | undefined;
  /** Collect and certify native geometry evidence for a matched proposal. */
  collectEvidence?(ctx: ProposalEvidenceContext<TMatch>): Promise<EvidenceResult> | EvidenceResult;
  /** Approval reason badges added to `risk.approval` when proposing/rebasing. */
  approvalReasons?(ctx: ProposalApprovalContext): readonly string[];
  /** Refusal message blocking non-user acceptance (and agent autonomy) for saved/special feature edits. */
  savedApprovalRefusal?(proposal: Proposal): string | undefined;
  /** Refusal message blocking non-user acceptance at pre-replay or post-replay stage. */
  acceptRefusal?(ctx: ProposalAcceptRefusalContext): string | undefined;
  /** Rebind/refresh a stale proposal against Undo review history during user rebase. */
  rebase?(ctx: ProposalRebaseContext): ProposalRebaseOutcome;
  /** Refuse partial acceptance (`leaveOut`) when operations must be accepted atomically. */
  partialDocRefusal?(ctx: ProposalPartialDocContext): string | undefined;
  /** Whether an executed op's `did` string should be included in the proposal summary line. */
  includeDidInSummary?(op: Op): boolean;
  /** Additional summary notes contributed by this policy when proposing/rebasing. */
  summaryDetails?(ctx: ProposalSummaryContext): readonly string[];
  /** Whether leaving out an `edit_feature` op must also restore its saved Box sketch. */
  retainsBoxSketch?(op: Op): boolean;
}

export interface MatchedProposalPolicy<TMatch extends ProposalMatch = ProposalMatch> {
  readonly policy: ProposalReviewPolicy<TMatch>;
  readonly match: TMatch;
}

export type EvidenceCollectionOutcome =
  | { readonly ok: true; readonly policy: ProposalReviewPolicy<ProposalMatch>; readonly evidence: CollectedEvidence; readonly label: string }
  | { readonly ok: false; readonly policy: ProposalReviewPolicy<ProposalMatch>; readonly error: string };

export interface ModelCandidatePin {
  proposal: string;
  proposalRevision: string;
  baseRevision: string;
  bodySha256: string;
  assemblySha256?: string;
  orientation?: 'opposite';
  reviewRevision: string;
}

export const DEFAULT_EVIDENCE_FAILURE = 'The native geometry of this proposal could not be verified.';

/** Shared pure proposal-shape guards reused across review policies. */
export const isRevisionHex = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{16}$/.test(value);
export const isSha256Hex = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
export const hasExactKeys = (value: object, sortedKeys: string): boolean => Object.keys(value).sort().join(',') === sortedKeys;

export function singleOpenOp(proposal: Proposal): Op | undefined {
  if (proposal.status === 'open' && proposal.ops.length === 1) return proposal.ops[0];
}

export function singleOffsetFaceCommand(doc: StudioDoc, proposal: Proposal, valueKey: string) {
  const op = singleOpenOp(proposal);
  if (!op || op.tool !== 'run_command' || !isObj(op.args)) return;
  const { args } = op;
  if (args.command !== 'offset-face' || !hasExactKeys(args, 'command,expectedRevision,faces,values')
    || args.expectedRevision !== revisionOf(doc) || !isObj(args.values)
    || Object.keys(args.values).join(',') !== valueKey || !Array.isArray(args.faces)) return;
  return { expectedRevision: args.expectedRevision, faces: args.faces, values: args.values };
}

interface RegisteredEntry {
  readonly policy: ProposalReviewPolicy<ProposalMatch>;
  readonly priority: number;
  readonly order: number;
}

function effectiveScope(policy: ProposalReviewPolicy<ProposalMatch>): ProposalReviewScope {
  return policy.scope ?? (policy.match ? 'part' : 'any');
}

function scopeMatches(policy: ProposalReviewPolicy<ProposalMatch>, requested?: ProposalReviewScope): boolean {
  if (!requested || requested === 'any') return true;
  const scope = effectiveScope(policy);
  return scope === 'any' || scope === requested;
}

/**
 * Ordered registry and pipeline for proposal review policies.
 * Policies are ordered by descending `priority` (default `0`), with registration order breaking ties.
 */
export class ProposalReviewRegistry {
  private entries: RegisteredEntry[] = [];
  private sequence = 0;

  constructor(policies: readonly ProposalReviewPolicy[] = []) {
    for (const policy of policies) this.register(policy);
  }

  register<TMatch extends ProposalMatch>(policy: ProposalReviewPolicy<TMatch>, options?: { replace?: boolean }): this {
    const existingIndex = this.entries.findIndex(entry => entry.policy.id === policy.id);
    if (existingIndex >= 0) {
      if (!options?.replace) throw new Error(`Proposal review policy "${policy.id}" is already registered.`);
      this.entries.splice(existingIndex, 1);
    }
    this.entries.push({
      policy: policy as unknown as ProposalReviewPolicy<ProposalMatch>,
      priority: policy.priority ?? 0,
      order: this.sequence++,
    });
    this.entries.sort((a, b) => (b.priority - a.priority) || (a.order - b.order));
    return this;
  }

  unregister(id: string): boolean {
    const index = this.entries.findIndex(entry => entry.policy.id === id);
    if (index < 0) return false;
    this.entries.splice(index, 1);
    return true;
  }

  get(id: string): ProposalReviewPolicy<ProposalMatch> | undefined {
    return this.entries.find(entry => entry.policy.id === id)?.policy;
  }

  list(scope?: ProposalReviewScope): readonly ProposalReviewPolicy<ProposalMatch>[] {
    return this.entries.filter(entry => scopeMatches(entry.policy, scope)).map(entry => entry.policy);
  }

  clone(): ProposalReviewRegistry {
    const copy = new ProposalReviewRegistry();
    copy.entries = this.entries.map(entry => ({ ...entry }));
    copy.sequence = this.sequence;
    return copy;
  }

  /** Short-circuiting match lookup across registered policies in priority/registration order. */
  match(ctx: ProposalMatchContext, scope?: 'part' | 'assembly'): MatchedProposalPolicy | undefined {
    for (const { policy } of this.entries) {
      if (!policy.match || !scopeMatches(policy, scope)) continue;
      const matched = policy.match(ctx);
      if (matched !== undefined) return { policy, match: matched };
    }
  }

  /** Short-circuiting model review revision lookup for `proposals.list`. */
  modelReviewRevision(doc: StudioDoc, proposal: Proposal, scope?: 'part' | 'assembly'): string | undefined {
    return this.match({ doc, proposal }, scope)?.match.revision;
  }

  /** Short-circuiting direct-geometry review revision lookup for `proposals.list`. */
  directReviewRevision(proposal: Proposal): string | undefined {
    for (const { policy } of this.entries) {
      const revision = policy.directReviewRevision?.(proposal);
      if (revision !== undefined) return revision;
    }
  }

  /** Execute evidence collection for a matched policy using its `collectEvidence` hook or `evidenceProvider`. */
  async collectEvidence(matched: MatchedProposalPolicy, ctx: Omit<ProposalEvidenceContext, 'match'>): Promise<EvidenceCollectionOutcome> {
    const { policy, match } = matched;
    const collector = policy.collectEvidence
      ? (input: ProposalEvidenceContext) => policy.collectEvidence!(input)
      : policy.evidenceProvider
        ? (input: ProposalEvidenceContext) => policy.evidenceProvider!.collect(input)
        : undefined;
    const fallbackError = policy.evidenceFailureMessage ?? policy.evidenceProvider?.failureMessage ?? DEFAULT_EVIDENCE_FAILURE;
    if (!collector) return { ok: false, policy, error: fallbackError };
    const result = await collector({ ...ctx, match });
    if (!result) return { ok: false, policy, error: fallbackError };
    if ('error' in result) return { ok: false, policy, error: result.error };
    const label = result.label
      ?? (typeof policy.label === 'function' ? policy.label(result.geometry) : policy.label)
      ?? policy.id;
    return { ok: true, policy, evidence: result, label };
  }

  /** Aggregating lookup: collects deduplicated approval reasons from all registered policies. */
  approvalReasons(ctx: ProposalApprovalContext): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const { policy } of this.entries) {
      if (!policy.approvalReasons) continue;
      for (const reason of policy.approvalReasons(ctx)) {
        if (reason && !seen.has(reason)) {
          seen.add(reason);
          out.push(reason);
        }
      }
    }
    return out;
  }

  /** Short-circuiting lookup: returns the first saved-feature approval refusal blocking agent acceptance. */
  savedApprovalRefusal(proposal: Proposal): string | undefined {
    for (const { policy } of this.entries) {
      const refusal = policy.savedApprovalRefusal?.(proposal);
      if (refusal) return refusal;
    }
  }

  /** Short-circuiting lookup: returns the first non-user acceptance refusal for the given stage. */
  acceptRefusal(ctx: ProposalAcceptRefusalContext): string | undefined {
    for (const { policy } of this.entries) {
      const refusal = policy.acceptRefusal?.(ctx);
      if (refusal) return refusal;
    }
  }

  /** Short-circuiting rebase lookup: returns the first policy rebase plan or error. */
  rebase(ctx: ProposalRebaseContext): ProposalRebaseOutcome {
    for (const { policy } of this.entries) {
      if (!policy.rebase) continue;
      const outcome = policy.rebase(ctx);
      if (outcome !== undefined) return outcome;
    }
  }

  /** Aggregating lookup: collects approval labels that must stay attached across rebases. */
  preservedRebaseApprovals(proposal: Proposal): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const { policy } of this.entries) {
      if (!policy.preservedRebaseApprovals?.length) continue;
      for (const label of policy.preservedRebaseApprovals) {
        if (proposal.risk.approval.includes(label) && !seen.has(label)) {
          seen.add(label);
          out.push(label);
        }
      }
    }
    return out;
  }

  /** Short-circuiting lookup: returns the first refusal when leaving out parts of an atomic proposal. */
  partialDocRefusal(ctx: ProposalPartialDocContext): string | undefined {
    for (const { policy } of this.entries) {
      const refusal = policy.partialDocRefusal?.(ctx);
      if (refusal) return refusal;
    }
  }

  /** Aggregating lookup: collects op-ordered `did` notes plus any policy-contributed summary details. */
  summaryDetails(ctx: ProposalSummaryContext): string[] {
    const out: string[] = [];
    for (const [index, op] of ctx.ops.entries()) {
      const did = ctx.executedResults[index]?.did;
      if (typeof did === 'string' && this.entries.some(({ policy }) => policy.includeDidInSummary?.(op))) {
        out.push(did);
      }
    }
    for (const { policy } of this.entries) {
      if (!policy.summaryDetails) continue;
      for (const detail of policy.summaryDetails(ctx)) {
        if (detail) out.push(detail);
      }
    }
    return out;
  }

  /** Short-circuiting predicate: whether partial undo of this op must restore its saved Box sketch. */
  retainsBoxSketch(op: Op): boolean {
    return this.entries.some(({ policy }) => policy.retainsBoxSketch?.(op) === true);
  }
}

/** Type-safe identity helper that widens a strongly typed policy for heterogeneous policy lists. */
export function defineProposalReviewPolicy<TMatch extends ProposalMatch>(
  policy: ProposalReviewPolicy<TMatch>,
): ProposalReviewPolicy {
  return policy as unknown as ProposalReviewPolicy;
}

export function createProposalReviewRegistry(policies: readonly ProposalReviewPolicy[] = []): ProposalReviewRegistry {
  return new ProposalReviewRegistry(policies);
}
