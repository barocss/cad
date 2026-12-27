// Pure proposal ghost-preview helper extracted from chat/part/proposals.ts so review and candidate modules stay acyclic.
import type { StudioDoc } from '../../doc/types';
import type { BodyResult } from '../../engine/evaluate';
import type { Proposal } from '../../engine/schema/proposals';
import { requirementEvidenceRevision } from '../../util/digest';
import { hasNestedFaceRepair, replayNestedFaceRepair } from '../nestedFaceRepair';
import { nestedParameterOps } from '../nestedParameterProposal';
import { proposalIsStale } from '../proposals';
import type { ChatState, Evaluate, PartRun } from '../toolKit';
import { runOps } from './history';

export const staleNested = (p: Proposal) => `${p.id} names a nested part on an earlier revision. Make a new proposal on the current document.`;

/** The bodies a proposal would leave (its ghost preview), or its refusal. */
export async function previewProposalWith(dispatch: PartRun, state: ChatState, id: string, evaluate: Evaluate): Promise<{ doc: StudioDoc; bodies: BodyResult[] } | { error: string }> {
  const p = state.doc.proposals?.find(q => q.id === id);
  if (!p) return { error: `No proposal ${id}.` };
  const nested = nestedParameterOps(p.ops);
  const faceRepair = hasNestedFaceRepair(p.ops);
  if (faceRepair && (p.by.agent !== 'user' || p.ops.length !== 1 || state.partOf || p.status !== 'open' || proposalIsStale(p, requirementEvidenceRevision(state.doc))))
    return { error: staleNested(p) };
  if (nested !== undefined) {
    if (p.ops.length !== 1 || state.partOf) return { error: 'Use a root proposal with one nested parameter operation.' };
    if (p.status !== 'open' || proposalIsStale(p, requirementEvidenceRevision(state.doc))) return { error: staleNested(p) };
  }
  const run = await runOps(faceRepair ? replayNestedFaceRepair : dispatch, { ...state, policy: undefined }, p.ops, evaluate);
  if ('fail' in run) { let why = run.fail.content; try { why = JSON.parse(why).error; } catch { /* plain text */ } return { error: why }; }
  if ((nested !== undefined || faceRepair) && run.ops.length !== 1) return { error: 'The nested operation was already applied.' };
  return { doc: run.cur.doc, bodies: run.cur.bodies };
}
