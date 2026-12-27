import { digestOf, requirementEvidenceRevision } from '../../util/digest';
import { revisionOf } from '../../util/revision';
import { proposalIsStale, proposalRevisionOf } from '../proposals';
import { fail, type ChatState, type Evaluate, type PartRun } from '../toolKit';
import { renderPlacedViews, renderViews } from '../views';
import { previewProposalWith } from './previewProposal';
import { defaultProposalReviewRegistry } from './reviewPolicies';
import { isRevisionHex, isSha256Hex, type ModelCandidatePin, type ProposalReviewRegistry } from './reviewRegistry';

/** Replay and render the same native candidate for both image review and inspection. */
export async function reviewModelCandidate(state: ChatState, args: Record<string, unknown>, evaluate: Evaluate,
  dispatch: PartRun, inspect: boolean, registry: ProposalReviewRegistry = defaultProposalReviewRegistry) {
  const { proposal, expectedRevision, expectedProposalRevision, expectedReviewRevision } = args;
  const refuse = (code: string, message: string) => ({ refusal: fail(state, message, { code }) });
  if (typeof proposal !== 'string' || !proposal || !isSha256Hex(expectedProposalRevision) ||
    !isRevisionHex(expectedRevision) || (inspect && !isSha256Hex(expectedReviewRevision)) ||
    args.highlight !== undefined || args.section !== undefined)
    return refuse('MODEL_REVIEW_INPUT', 'Pass the current base revision, proposal ID and modelReviewRevision from proposals.list. For inspection, also pass the reviewRevision from the candidate image and repeat its orientation if supplied.');
  if (state.partOf)
    return refuse('MODEL_REVIEW_SCOPE', 'Review a pending proposal from its owning document.');
  const baseRevision = revisionOf(state.doc);
  if (expectedRevision !== baseRevision)
    return refuse('MODEL_REVIEW_BASE_STALE', 'The accepted model changed. Read query.rebuild and proposals.list before reviewing again.');
  const matches = (state.doc.proposals ?? []).filter(entry => entry.id === proposal);
  const pending = matches.length === 1 ? matches[0] : undefined;
  const orientation = args.orientation === 'opposite' ? 'opposite' as const : undefined;

  if (state.doc.instances?.length) {
    const base = state.doc, evidenceRevision = requirementEvidenceRevision(base);
    const matched = pending ? registry.match({ doc: base, proposal: pending }, 'assembly') : undefined;
    if (!pending || !matched)
      return refuse('MODEL_REVIEW_SCOPE', 'Review an open height proposal on a visible, independent rectangular extrusion in the assembly.');
    const proposalRevision = matched.match.revision;
    if (proposalRevision !== expectedProposalRevision || proposalIsStale(pending, evidenceRevision))
      return refuse('MODEL_REVIEW_PROPOSAL_STALE', 'The proposal or its source changed. Read proposals.list and request a fresh proposal.');
    const preview = await previewProposalWith(dispatch, state, proposal, evaluate);
    if ('error' in preview) return refuse('MODEL_REVIEW_REPLAY_FAILED', preview.error);
    const collected = await registry.collectEvidence(matched, {
      base, baseBodies: state.bodies, candidate: preview.doc, candidateBodies: preview.bodies, proposal: pending, evaluate,
    });
    if (!collected.ok) return refuse('MODEL_REVIEW_REPLAY_FAILED', collected.error);
    if (collected.evidence.kind !== 'assembly')
      return refuse('MODEL_REVIEW_REPLAY_FAILED', 'The placed solids could not be verified.');
    const { native, bodySha256, assemblySha256, geometry } = collected.evidence;
    let result: Awaited<ReturnType<typeof renderPlacedViews>>;
    try { result = await renderPlacedViews(native.map(owner => owner.brep), orientation); }
    catch { return refuse('MODEL_REVIEW_RENDER_FAILED', 'The verified placed solids could not be rendered.'); }
    const latest = state.doc.proposals?.filter(entry => entry.id === proposal);
    if (requirementEvidenceRevision(state.doc) !== evidenceRevision || latest?.length !== 1 || proposalRevisionOf(latest[0]) !== proposalRevision)
      return refuse('MODEL_REVIEW_PROPOSAL_STALE', 'The proposal or its source changed during review. Request a fresh image.');
    const revision = revisionOf(preview.doc);
    const pins = { proposal, proposalRevision, baseRevision, bodySha256, assemblySha256,
      ...(orientation ? { orientation } : {}) };
    const candidate: ModelCandidatePin = { ...pins, reviewRevision: digestOf({ ...pins, revision, imageSha256: result.imageSha256 }) };
    if (inspect && expectedReviewRevision !== candidate.reviewRevision)
      return refuse('MODEL_REVIEW_IMAGE_STALE', 'That image belongs to a different review. Use the exact proposal image pin and orientation.');
    return { preview, candidate, geometry, label: collected.label, revision, result, native };
  }

  const matched = pending ? registry.match({ doc: state.doc, proposal: pending }, 'part') : undefined;
  if (!pending || !matched)
    return refuse('MODEL_REVIEW_UNAVAILABLE', 'Choose a unique open proposal with a modelReviewRevision from proposals.list.');
  const proposalRevision = matched.match.revision;
  if (proposalRevision !== expectedProposalRevision || proposalIsStale(pending, requirementEvidenceRevision(state.doc)))
    return refuse('MODEL_REVIEW_PROPOSAL_STALE', 'The proposal or its source changed. Read proposals.list and request a fresh proposal.');

  const preview = await previewProposalWith(dispatch, state, proposal, evaluate);
  if ('error' in preview) return refuse('MODEL_REVIEW_REPLAY_FAILED', preview.error);
  const collected = await registry.collectEvidence(matched, {
    base: state.doc, baseBodies: state.bodies, candidate: preview.doc, candidateBodies: preview.bodies, proposal: pending, evaluate,
  });
  if (!collected.ok) return refuse('MODEL_REVIEW_REPLAY_FAILED', collected.error);
  if (collected.evidence.kind !== 'part')
    return refuse('MODEL_REVIEW_REPLAY_FAILED', 'The native geometry of this proposal could not be verified.');
  const { brep, geometry } = collected.evidence;

  const result = await renderViews(preview.doc, preview.bodies, evaluate, orientation ? { orientation } : undefined);
  if (typeof result === 'string') return refuse('MODEL_REVIEW_RENDER_FAILED', result);
  const revision = revisionOf(preview.doc);
  const pins = { proposal, proposalRevision, baseRevision, bodySha256: digestOf(brep), ...(orientation ? { orientation } : {}) };
  const candidate: ModelCandidatePin = {
    ...pins, reviewRevision: digestOf({ ...pins, revision, imageSha256: result.imageSha256 }),
  };
  if (inspect && expectedReviewRevision !== candidate.reviewRevision)
    return refuse('MODEL_REVIEW_IMAGE_STALE', 'That image belongs to a different review. Use the exact proposal image pin and orientation.');
  return { preview, candidate, geometry, label: collected.label, revision, result };
}
