import type { Brep } from '@barocss/cad';
import { partBreps } from '../../engine/evaluate';
import { bodyKeyFor, featureId } from '../../engine/ids';
import { digestOf, requirementEvidenceRevision } from '../../util/digest';
import { revisionOf } from '../../util/revision';
import { attachedRibProposal, reviewedAttachedRibEvidence } from '../attachedRibProposalReview';
import { cornerBatchProposal, reviewedChamferResizeEvidence, reviewedCornerBatchEvidence, savedChamferResizeProposal } from '../cornerProposalReview';
import { lockedPlateProposal, reviewedLockedPlateEvidence } from '../lockedPlateProposalReview';
import { boredWallProposal, reviewedBoreEvidence, type ModelCandidatePin } from '../modelProposalReview';
import { pairedElbowInletProposal, pairedElbowOutletProposal, reviewedPairedElbowInletEvidence, reviewedPairedElbowOutletEvidence } from '../pairedElbowOutletProposalReview';
import { pairedElbowInletPlaneProposal, pairedElbowOutletPlaneProposal, reviewedPairedElbowInletPlaneEvidence, reviewedPairedElbowOutletPlaneEvidence } from '../pairedElbowOutletPlaneProposalReview';
import { pairedTiltedInletProposal, pairedTiltedOppositeCapProposal, pairedTiltedOutletProposal, reviewedPairedTiltedInletEvidence, reviewedPairedTiltedOppositeCapEvidence, reviewedPairedTiltedOutletEvidence } from '../pairedTiltedOutletProposalReview';
import { proposalIsStale, proposalRevisionOf } from '../proposals';
import { placedHeightProposal, readPlacedHeightReview } from '../placedHeightProposalReview';
import { perpendicularAnnularOutletProposal, reviewedPerpendicularAnnularOutletEvidence } from '../perpendicularAnnularOutletProposalReview';
import { racetrackBoreProposal, reviewedRacetrackBoreEvidence } from '../racetrackBoreProposalReview';
import { racetrackAccessProposal, reviewedRacetrackAccessEvidence } from '../racetrackAccessProposalReview';
import { racetrackPathProposal, reviewedRacetrackPathEvidence } from '../racetrackPathProposalReview';
import { racetrackCavityWidthProposal, reviewedRacetrackCavityWidthEvidence } from '../racetrackCavityWidthProposalReview';
import { racetrackCavityDepthProposal, reviewedRacetrackCavityDepthEvidence } from '../racetrackCavityDepthProposalReview';
import { trapezoidalCavityProposal, reviewedTrapezoidalCavityEvidence } from '../trapezoidalCavityProposalReview';
import { rectangularDuctProposal, reviewedRectangularDuctEvidence } from '../rectangularDuctProposalReview';
import { rectangularDuctIntersectionProposal, reviewedRectangularDuctIntersectionEvidence } from '../rectangularDuctIntersectionProposalReview';
import { fail, type ChatState, type Evaluate, type PartRun } from '../toolKit';
import { renderPlacedViews, renderViews } from '../views';
import { previewProposalWith } from './proposals';

const isDigest = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

type BoreEvidence = { brep: Brep; bore: NonNullable<ReturnType<typeof reviewedBoreEvidence>> };

function boredWallEvidence(doc: ChatState['doc'], edit: NonNullable<ReturnType<typeof boredWallProposal>>): BoreEvidence | { error: string } {
  const { nodes } = doc, owner = bodyKeyFor(nodes, edit.index, 'solid'), offset = nodes[edit.index];
  if (offset?.kind !== 'offset-face' || offset.distance !== edit.distance)
    return { error: 'The proposal did not produce the reviewed outer-wall distance.' };
  const cut = featureId(nodes, edit.cutIndex);
  const native = partBreps(doc).filter(part => part.key === owner &&
    part.brep.source.family === 'analytic-boolean' && part.brep.source.id === cut);
  const [part] = native;
  const bore = native.length === 1 && reviewedBoreEvidence(owner, part.brep, edit.bore);
  return bore ? { brep: part.brep, bore } : { error: 'The original native bore and both openings could not be verified.' };
}

/** Replay and render the same native candidate for both image review and inspection. */
export async function reviewModelCandidate(state: ChatState, args: Record<string, unknown>, evaluate: Evaluate,
  dispatch: PartRun, inspect: boolean) {
  const { proposal, expectedRevision, expectedProposalRevision, expectedReviewRevision } = args;
  const refuse = (code: string, message: string) => ({ refusal: fail(state, message, { code }) });
  if (typeof proposal !== 'string' || !proposal || !isDigest(expectedProposalRevision) ||
    typeof expectedRevision !== 'string' || !/^[a-f0-9]{16}$/.test(expectedRevision) ||
    (inspect && !isDigest(expectedReviewRevision)) || args.highlight !== undefined || args.section !== undefined)
    return refuse('MODEL_REVIEW_INPUT', 'Pass the current base revision, proposal ID and modelReviewRevision from proposals.list. For inspection, also pass the reviewRevision from the candidate image and repeat its orientation if supplied.');
  if (state.partOf)
    return refuse('MODEL_REVIEW_SCOPE', 'Review a pending proposal from its owning document.');
  const baseRevision = revisionOf(state.doc);
  if (expectedRevision !== baseRevision)
    return refuse('MODEL_REVIEW_BASE_STALE', 'The accepted model changed. Read query.rebuild and proposals.list before reviewing again.');
  const matches = (state.doc.proposals ?? []).filter(entry => entry.id === proposal);
  const pending = matches.length === 1 ? matches[0] : undefined;
  if (state.doc.instances?.length) {
    const base = state.doc, evidenceRevision = requirementEvidenceRevision(base);
    const placed = pending && placedHeightProposal(base, pending);
    if (!pending || !placed)
      return refuse('MODEL_REVIEW_SCOPE', 'Review an open height proposal on a visible, independent rectangular extrusion in the assembly.');
    if (placed.revision !== expectedProposalRevision || proposalIsStale(pending, evidenceRevision))
      return refuse('MODEL_REVIEW_PROPOSAL_STALE', 'The proposal or its source changed. Read proposals.list and request a fresh proposal.');
    const preview = await previewProposalWith(dispatch, state, proposal, evaluate);
    if ('error' in preview) return refuse('MODEL_REVIEW_REPLAY_FAILED', preview.error);
    let evidence: Awaited<ReturnType<typeof readPlacedHeightReview>>;
    try { evidence = await readPlacedHeightReview(base, preview.doc, placed, evaluate); }
    catch { return refuse('MODEL_REVIEW_REPLAY_FAILED', 'The placed solids or required measurements could not be verified.'); }
    if ('error' in evidence) return refuse('MODEL_REVIEW_REPLAY_FAILED', evidence.error ?? 'The placed solids could not be verified.');
    const { native, bodySha256, assemblySha256, placedHeightEdit } = evidence;
    const orientation = args.orientation === 'opposite' ? 'opposite' as const : undefined;
    let result: Awaited<ReturnType<typeof renderPlacedViews>>;
    try { result = await renderPlacedViews(native.map(owner => owner.brep), orientation); }
    catch { return refuse('MODEL_REVIEW_RENDER_FAILED', 'The verified placed solids could not be rendered.'); }
    const latest = state.doc.proposals?.filter(entry => entry.id === proposal);
    if (requirementEvidenceRevision(state.doc) !== evidenceRevision || latest?.length !== 1 || proposalRevisionOf(latest[0]) !== placed.revision)
      return refuse('MODEL_REVIEW_PROPOSAL_STALE', 'The proposal or its source changed during review. Request a fresh image.');
    const revision = revisionOf(preview.doc);
    const pins = { proposal, proposalRevision: placed.revision, baseRevision, bodySha256, assemblySha256,
      ...(orientation ? { orientation } : {}) };
    const candidate = { ...pins, reviewRevision: digestOf({ ...pins, revision, imageSha256: result.imageSha256 }) };
    if (inspect && expectedReviewRevision !== candidate.reviewRevision)
      return refuse('MODEL_REVIEW_IMAGE_STALE', 'That image belongs to a different review. Use the exact proposal image pin and orientation.');
    return { preview, candidate, geometry: { placedHeightEdit }, revision, result, native };
  }
  const racetrack = pending && racetrackBoreProposal(state.doc, pending);
  const racetrackPath = pending && racetrackPathProposal(state.doc, pending);
  const racetrackCavity = pending && racetrackCavityWidthProposal(state.doc, pending);
  const racetrackCavityDepth = pending && racetrackCavityDepthProposal(state.doc, pending);
  const racetrackAccess = pending && racetrackAccessProposal(state.doc, pending);
  const cavityEdit = pending && trapezoidalCavityProposal(state.doc, pending);
  const rib = pending && attachedRibProposal(state.doc, pending);
  const lockedPlate = pending && lockedPlateProposal(state.doc, pending);
  const boreEdit = pending && boredWallProposal(state.doc, pending);
  const cornerEdit = pending && !boreEdit ? cornerBatchProposal(state.doc, pending) : undefined;
  const resizeEdit = pending && !boreEdit && !cornerEdit ? savedChamferResizeProposal(state.doc, pending) : undefined;
  const duct = pending && !boreEdit && !cornerEdit && !resizeEdit ? rectangularDuctProposal(state.doc, pending) : undefined;
  const ductCut = pending && !boreEdit && !cornerEdit && !resizeEdit && !duct ? rectangularDuctIntersectionProposal(state.doc, pending) : undefined;
  const pairedOffset = pending && !boreEdit && !cornerEdit && !resizeEdit && !duct && !ductCut ? pending : undefined;
  const outlet = pairedOffset && pairedElbowOutletProposal(state.doc, pairedOffset);
  const inlet = pairedOffset && !outlet ? pairedElbowInletProposal(state.doc, pairedOffset) : undefined;
  const outletPlane = pairedOffset && !outlet && !inlet ? pairedElbowOutletPlaneProposal(state.doc, pairedOffset) : undefined;
  const inletPlane = pairedOffset && !outlet && !inlet && !outletPlane ? pairedElbowInletPlaneProposal(state.doc, pairedOffset) : undefined;
  const annularOutlet = pairedOffset && perpendicularAnnularOutletProposal(state.doc, pairedOffset);
  const tiltedOutlet = pending && pairedTiltedOutletProposal(state.doc, pending);
  const tiltedInlet = pending && !tiltedOutlet ? pairedTiltedInletProposal(state.doc, pending) : undefined;
  const tiltedOpposite = pending && !tiltedOutlet && !tiltedInlet ? pairedTiltedOppositeCapProposal(state.doc, pending) : undefined;
  const proposalRevision = racetrack?.revision ?? racetrackPath?.revision ?? racetrackCavity?.revision ?? racetrackCavityDepth?.revision ?? racetrackAccess?.revision ?? cavityEdit?.revision ?? rib?.revision ?? lockedPlate?.revision ?? boreEdit?.revision ?? cornerEdit?.revision ?? resizeEdit?.revision ?? duct?.revision ?? ductCut?.revision ??
    outlet?.revision ?? inlet?.revision ?? outletPlane?.revision ?? inletPlane?.revision ?? tiltedOutlet?.revision ?? tiltedInlet?.revision ?? tiltedOpposite?.revision ?? annularOutlet?.revision;
  if (!pending || !proposalRevision)
    return refuse('MODEL_REVIEW_UNAVAILABLE', 'Choose a unique open proposal with a modelReviewRevision from proposals.list.');
  if (proposalRevision !== expectedProposalRevision || proposalIsStale(pending, requirementEvidenceRevision(state.doc)))
    return refuse('MODEL_REVIEW_PROPOSAL_STALE', 'The proposal or its source changed. Read proposals.list and request a fresh proposal.');

  const preview = await previewProposalWith(dispatch, state, proposal, evaluate);
  if ('error' in preview) return refuse('MODEL_REVIEW_REPLAY_FAILED', preview.error);
  const racetrackEvidence = racetrackAccess ? reviewedRacetrackAccessEvidence(state.doc, preview.doc, racetrackAccess)
    : racetrackPath ? reviewedRacetrackPathEvidence(state.doc, preview.doc, racetrackPath)
      : racetrackCavityDepth ? reviewedRacetrackCavityDepthEvidence(state.doc, preview.doc, racetrackCavityDepth)
        : racetrackCavity ? reviewedRacetrackCavityWidthEvidence(state.doc, preview.doc, racetrackCavity)
          : racetrack && reviewedRacetrackBoreEvidence(state.doc, preview.doc, racetrack);
  if (racetrackAccess && !racetrackEvidence)
    return refuse('MODEL_REVIEW_REPLAY_FAILED', 'The access cut, preserved first cavity and native edge bindings could not be verified.');
  if (racetrackCavityDepth && !racetrackEvidence)
    return refuse('MODEL_REVIEW_REPLAY_FAILED', 'The preserved exterior, first cavity and revised second-cavity axial depth could not be verified.');
  if (racetrackCavity && !racetrackEvidence)
    return refuse('MODEL_REVIEW_REPLAY_FAILED', 'The preserved exterior and revised rectangular cavity could not be verified.');
  if ((racetrack || racetrackPath) && !racetrackEvidence)
    return refuse('MODEL_REVIEW_REPLAY_FAILED', racetrackPath ? 'The saved rail and preserved native bore could not be verified.'
      : 'The original exterior and revised native bore could not be verified.');
  const evidence = racetrackEvidence ?? (cavityEdit ? reviewedTrapezoidalCavityEvidence(state.doc, preview.doc, cavityEdit)
    : rib ? reviewedAttachedRibEvidence(state.doc, preview.doc, rib)
    : lockedPlate ? reviewedLockedPlateEvidence(preview.doc, preview.bodies, lockedPlate.reference)
    : boreEdit ? boredWallEvidence(preview.doc, boreEdit)
    : cornerEdit ? reviewedCornerBatchEvidence(state.doc, preview.doc, cornerEdit)
      : resizeEdit ? reviewedChamferResizeEvidence(state.doc, preview.doc, resizeEdit)
        : duct ? await reviewedRectangularDuctEvidence(state.doc, preview.doc, duct)
          : ductCut ? reviewedRectangularDuctIntersectionEvidence(state.doc, preview.doc, ductCut)
            : outlet ? await reviewedPairedElbowOutletEvidence(state.doc, state.bodies, preview.doc, outlet)
              : inlet ? await reviewedPairedElbowInletEvidence(state.doc, state.bodies, preview.doc, inlet)
                : outletPlane ? await reviewedPairedElbowOutletPlaneEvidence(state.doc, state.bodies, preview.doc, outletPlane)
                  : inletPlane ? await reviewedPairedElbowInletPlaneEvidence(state.doc, state.bodies, preview.doc, inletPlane)
                    : tiltedOutlet ? reviewedPairedTiltedOutletEvidence(state.doc, preview.doc, tiltedOutlet)
                      : tiltedInlet ? reviewedPairedTiltedInletEvidence(state.doc, preview.doc, tiltedInlet)
                        : tiltedOpposite ? reviewedPairedTiltedOppositeCapEvidence(state.doc, preview.doc, tiltedOpposite)
                          : annularOutlet && reviewedPerpendicularAnnularOutletEvidence(state.doc, state.bodies, preview.doc, annularOutlet));
  if (!evidence) return refuse('MODEL_REVIEW_REPLAY_FAILED', 'The native geometry of this proposal could not be verified.');
  if ('error' in evidence) return refuse('MODEL_REVIEW_REPLAY_FAILED', evidence.error);
  const { brep, ...geometry } = evidence;

  const orientation = args.orientation === 'opposite' ? 'opposite' as const : undefined;
  const result = await renderViews(preview.doc, preview.bodies, evaluate, orientation ? { orientation } : undefined);
  if (typeof result === 'string') return refuse('MODEL_REVIEW_RENDER_FAILED', result);
  const revision = revisionOf(preview.doc);
  const pins = { proposal, proposalRevision, baseRevision, bodySha256: digestOf(brep), ...(orientation ? { orientation } : {}) };
  const candidate: ModelCandidatePin = {
    ...pins, reviewRevision: digestOf({ ...pins, revision, imageSha256: result.imageSha256 }),
  };
  if (inspect && expectedReviewRevision !== candidate.reviewRevision)
    return refuse('MODEL_REVIEW_IMAGE_STALE', 'That image belongs to a different review. Use the exact proposal image pin and orientation.');
  return { preview, candidate, geometry, revision, result };
}
