import { readSheets } from '../../drawing/sheets';
import { digestOf, requirementEvidenceRevision } from '../../util/digest';
import { isObj } from '../../util/guards';
import { runDrawingTool } from '../drawing';
import { DRAWING_DIMENSIONS } from '../drawingToleranceStack';
import { proposalIsStale, proposalRevisionOf } from '../proposals';
import { isCurrentRequirement, requirementEvidenceOf } from '../requirementEvidence';
import { fail, subToolResult, type ChatState, type Evaluate, type PartRun } from '../toolKit';
import { previewProposalWith } from './previewProposal';

const isRevision = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

async function checkCandidateRequirements(doc: ChatState['doc'], evaluate: Evaluate): Promise<string | undefined> {
  const required = doc.requirements?.filter(requirement => requirement.hard) ?? [];
  if (!required.length) return;
  const report = await requirementEvidenceOf(doc, 'base', evaluate);
  if ('error' in report) return report.error;
  for (const requirement of required) {
    const row = report.evidence.find(entry => entry.requirement?.id === requirement.id);
    if (!row || !isCurrentRequirement(row, 'base', report.revision) || row.result.verdict !== 'pass')
      return `Required check ${requirement.id} did not pass on the candidate part.`;
  }
}

/** Compare the selected working sheet with the same sheet produced by the exact pending proposal. */
export async function reviewDrawingProposal(state: ChatState, { review, ...args }: Record<string, unknown>,
  evaluate: Evaluate, dispatch: PartRun) {
  if (state.partOf) return fail(state, 'Review the drawing proposal from the root document.', { code: 'DRAWING_REVIEW_SCOPE' });
  const request = isObj(review) ? review : {};
  const { proposal, expectedRevision, expectedProposalRevision, expectedReviewRevision, ...extra } = request;
  const includeSvg = args.include_svg === true;
  if (typeof proposal !== 'string' || !proposal.trim() || !isRevision(expectedRevision) ||
    !isRevision(expectedProposalRevision) || Object.keys(extra).length || (Object.hasOwn(args, 'include_callouts') && args.include_callouts !== true)) {
    return fail(state, 'Use the proposal ID and proposalRevision from proposals.list and the revision from drawing.dimensions on this sheet. For a drawing review, omit include_callouts or set it to true.',
      { code: 'DRAWING_REVIEW_INPUT' });
  }
  if (expectedReviewRevision !== undefined && (!includeSvg || !isRevision(expectedReviewRevision)))
    return fail(state, 'Pass a previous image review pin with include_svg enabled.', { code: 'DRAWING_REVIEW_INPUT' });
  const baseRevision = requirementEvidenceRevision(state.doc);
  const matches = (state.doc.proposals ?? []).filter(entry => entry.id === proposal);
  const pending = matches.length === 1 ? matches[0] : undefined;
  if (pending?.status !== 'open')
    return fail(state, 'Select a unique open proposal from proposals.list.', { code: 'DRAWING_REVIEW_PROPOSAL' });
  if (proposalRevisionOf(pending) !== expectedProposalRevision || proposalIsStale(pending, baseRevision))
    return fail(state, 'The proposal or its source changed. Refresh proposals.list and review a current proposal.', { code: 'DRAWING_REVIEW_STALE' });

  const readArgs = { ...args, include_callouts: true };
  const working = runDrawingTool(state.doc, DRAWING_DIMENSIONS, readArgs);
  if ('error' in working) return fail(state, working.error);
  if (working.content.revision !== expectedRevision)
    return fail(state, 'The working drawing or selected sheet changed. Read drawing.dimensions on this sheet again.', { code: 'DRAWING_REVIEW_BASE' });

  const preview = await previewProposalWith(dispatch, state, proposal, evaluate);
  if ('error' in preview) return fail(state, preview.error, { code: 'DRAWING_REVIEW_REPLAY' });
  const sheet = typeof args.sheet === 'number' ? args.sheet : 1;
  let candidateSheet = sheet;
  if (sheet > 1) {
    const id = readSheets(state.doc.drawing?.sheets)[sheet - 2]?.id;
    const index = readSheets(preview.doc.drawing?.sheets).findIndex(s => s.id === id);
    if (index < 0)
      return fail(state, 'The proposal removes the selected drawing sheet.', { code: 'DRAWING_REVIEW_SHEET' });
    candidateSheet = index + 2;
  }
  if (includeSvg) {
    const problem = await checkCandidateRequirements(preview.doc, evaluate);
    if (problem) return fail(state, problem, { code: 'DRAWING_REVIEW_REQUIREMENT' });
  }
  const candidate = runDrawingTool(preview.doc, DRAWING_DIMENSIONS, { ...readArgs, sheet: candidateSheet });
  if ('error' in candidate) return fail(state, candidate.error, { code: 'DRAWING_REVIEW_CANDIDATE' });
  const latest = (state.doc.proposals ?? []).filter(entry => entry.id === proposal);
  if (requirementEvidenceRevision(state.doc) !== baseRevision || latest.length !== 1 || proposalRevisionOf(latest[0]) !== expectedProposalRevision)
    return fail(state, 'The proposal or its source changed during review. Read the current drawing again.', { code: 'DRAWING_REVIEW_STALE' });
  let reviewRevision: string | undefined;
  if (includeSvg) {
    const baseImage = working.content.image, candidateImage = candidate.content.image;
    if (!isObj(baseImage) || !isObj(candidateImage))
      return fail(state, 'Both sheet images are required for an image review.', { code: 'DRAWING_REVIEW_IMAGE' });
    reviewRevision = digestOf({ proposal, proposalRevision: expectedProposalRevision, working: [expectedRevision, baseImage.sha256],
      candidate: [candidate.content.revision, candidateImage.sha256] });
    if (expectedReviewRevision !== undefined && expectedReviewRevision !== reviewRevision)
      return fail(state, 'The requested image pin belongs to a different drawing review.', { code: 'DRAWING_REVIEW_IMAGE_STALE' });
  }
  return subToolResult(state, {
    ...working,
    content: {
      ...working.content,
      candidate: { proposal, proposalRevision: expectedProposalRevision, ...candidate.content, ...(reviewRevision ? { reviewRevision } : {}) },
    },
    summary: `Compared the working drawing and proposal ${proposal}`,
  });
}
