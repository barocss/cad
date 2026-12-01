// Built-in proposal review policies registered onto the generic `ProposalReviewRegistry`.
// Parameterized builders consolidate the racetrack, duct, paired-offset, and saved-operation families so
// `chat/part/proposals.ts` and `chat/part/modelCandidate.ts` remain free of geometry-family-pinned imports.
import type { Brep } from '@barocss/cad';
import type { StudioDoc } from '../../engine/doc';
import { partBreps, type BodyResult } from '../../engine/evaluate';
import { bodyKeyFor, featureId } from '../../engine/ids';
import type { Op, Proposal } from '../../engine/schema/proposals';
import { attachedRibProposal, reviewedAttachedRibEvidence } from '../attachedRibProposalReview';
import { cornerBatchProposal, rebindReviewedFilletBatch, reviewedChamferResizeEvidence, reviewedCornerBatchEvidence, savedChamferResizeProposal } from '../cornerProposalReview';
import { REBASED_SHELL_APPROVAL, rebindReviewedCornerShell } from '../cornerShellProposalRebase';
import { directReviewRevision, isDirectSheetOperation } from '../directProposalReview';
import { DIRECT_SNAPSHOT_APPROVAL, isDirectThickenOperation, isRuledThickenOperation } from '../directThickenProposal';
import { lockedPlateProposal, reviewedLockedPlateEvidence } from '../lockedPlateProposalReview';
import { boredWallProposal, reviewedBoreEvidence } from '../modelProposalReview';
import { pairedElbowInletPlaneProposal, pairedElbowOutletPlaneProposal, reviewedPairedElbowInletPlaneEvidence, reviewedPairedElbowOutletPlaneEvidence } from '../pairedElbowOutletPlaneProposalReview';
import { pairedElbowInletProposal, pairedElbowOutletProposal, reviewedPairedElbowInletEvidence, reviewedPairedElbowOutletEvidence } from '../pairedElbowOutletProposalReview';
import { pairedTiltedInletProposal, pairedTiltedOppositeCapProposal, pairedTiltedOutletProposal, reviewedPairedTiltedInletEvidence, reviewedPairedTiltedOppositeCapEvidence, reviewedPairedTiltedOutletEvidence } from '../pairedTiltedOutletProposalReview';
import { perpendicularAnnularOutletProposal, reviewedPerpendicularAnnularOutletEvidence } from '../perpendicularAnnularOutletProposalReview';
import { placedHeightProposal, readPlacedHeightReview } from '../placedHeightProposalReview';
import { racetrackAccessProposal, reviewedRacetrackAccessEvidence } from '../racetrackAccessProposalReview';
import { racetrackBoreProposal, reviewedRacetrackBoreEvidence } from '../racetrackBoreProposalReview';
import { racetrackCavityDepthProposal, reviewedRacetrackCavityDepthEvidence } from '../racetrackCavityDepthProposalReview';
import { racetrackCavityWidthProposal, reviewedRacetrackCavityWidthEvidence } from '../racetrackCavityWidthProposalReview';
import { racetrackPathProposal, reviewedRacetrackPathEvidence } from '../racetrackPathProposalReview';
import { rectangularDuctIntersectionProposal, reviewedRectangularDuctIntersectionEvidence } from '../rectangularDuctIntersectionProposalReview';
import { rectangularDuctProposal, reviewedRectangularDuctEvidence } from '../rectangularDuctProposalReview';
import { trapezoidalCavityProposal, reviewedTrapezoidalCavityEvidence } from '../trapezoidalCavityProposalReview';
import { boxVertexFootprintDimension } from './agentBoxVertexFootprint';
import {
  createProposalReviewRegistry,
  defineProposalReviewPolicy,
  type EvidenceResult,
  type ProposalEvidenceContext,
  type ProposalMatch,
  type ProposalReviewPolicy,
  type ProposalReviewRegistry,
} from './reviewRegistry';
import {
  isSweepCavityDepthOperation,
  isSweepCavityWidthOperation,
  SWEEP_CAVITY_DEPTH_APPROVAL,
  SWEEP_CAVITY_WIDTH_APPROVAL,
  sweepCavityDepthNeedsApproval,
  sweepCavityWidthNeedsApproval,
} from './sweepCavityWidthEdit';
import { isSavedSweepPathOperation, SWEEP_PATH_APPROVAL, sweepPathNeedsApproval } from './sweepPathEdit';

type RawPartEvidence = ({ readonly brep: Brep } & Record<string, unknown>) | { readonly error: string } | undefined;

function toPartEvidence(raw: RawPartEvidence): EvidenceResult {
  if (!raw) return undefined;
  if ('error' in raw && typeof raw.error === 'string') return { error: raw.error };
  const { brep, ...geometry } = raw as { brep: Brep } & Record<string, unknown>;
  return { kind: 'part', brep, geometry };
}

/** Parameterized builder for single-part geometry review policies. */
export function createPartReviewPolicy<TMatch extends ProposalMatch>(spec: {
  id: string;
  label: string | ((geometry: Record<string, unknown>) => string);
  failureMessage?: string;
  match(doc: StudioDoc, proposal: Proposal): TMatch | undefined;
  evidence(ctx: ProposalEvidenceContext<TMatch>): Promise<RawPartEvidence> | RawPartEvidence;
  rebase?: ProposalReviewPolicy<TMatch>['rebase'];
  preservedRebaseApprovals?: readonly string[];
}): ProposalReviewPolicy {
  return defineProposalReviewPolicy<TMatch>({
    id: spec.id,
    scope: 'part',
    label: spec.label,
    evidenceFailureMessage: spec.failureMessage,
    preservedRebaseApprovals: spec.preservedRebaseApprovals,
    match: ({ doc, proposal }) => spec.match(doc, proposal),
    evidenceProvider: {
      id: `${spec.id}-evidence`,
      failureMessage: spec.failureMessage,
      async collect(ctx) {
        return toPartEvidence(await spec.evidence(ctx));
      },
    },
    ...(spec.rebase ? { rebase: spec.rebase } : {}),
  });
}

/** Parameterized builder for the racetrack family (`(base, candidate, match)` evidence contract). */
export function createRacetrackReviewPolicy<TMatch extends ProposalMatch>(spec: {
  id: string;
  label: string;
  failureMessage: string;
  match(doc: StudioDoc, proposal: Proposal): TMatch | undefined;
  evidence(base: StudioDoc, candidate: StudioDoc, match: TMatch): RawPartEvidence;
}): ProposalReviewPolicy {
  return createPartReviewPolicy({
    id: spec.id,
    label: spec.label,
    failureMessage: spec.failureMessage,
    match: spec.match,
    evidence: ({ base, candidate, match }) => spec.evidence(base, candidate, match),
  });
}

/** Parameterized builder for paired/annular offset policies (`(base, baseBodies, candidate, match)` evidence contract). */
export function createPairedOffsetReviewPolicy<TMatch extends ProposalMatch>(spec: {
  id: string;
  label: string;
  match(doc: StudioDoc, proposal: Proposal): TMatch | undefined;
  evidence(base: StudioDoc, bodies: readonly BodyResult[], candidate: StudioDoc, match: TMatch): Promise<RawPartEvidence> | RawPartEvidence;
}): ProposalReviewPolicy {
  return createPartReviewPolicy({
    id: spec.id,
    label: spec.label,
    match: spec.match,
    evidence: ({ base, baseBodies, candidate, match }) => spec.evidence(base, baseBodies, candidate, match),
  });
}

/** Parameterized builder for saved-operation approval policies that require user approval in Studio. */
export function createOperationApprovalPolicy(spec: {
  id: string;
  predicate(op: Op): boolean;
  approvalReason: string;
  refusalMessage: string;
}): ProposalReviewPolicy {
  return {
    id: spec.id,
    scope: 'any',
    approvalReasons: ({ ops }) => ops.some(spec.predicate) ? [spec.approvalReason] : [],
    savedApprovalRefusal: proposal => proposal.ops.some(spec.predicate) ? spec.refusalMessage : undefined,
  };
}

function boredWallEvidence(doc: StudioDoc, edit: NonNullable<ReturnType<typeof boredWallProposal>>): RawPartEvidence {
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

const REBASED_SKETCH_CORNER_APPROVAL = 'rebased sketch corner targets';

export const BUILTIN_PROPOSAL_REVIEW_POLICIES: readonly ProposalReviewPolicy[] = [
  // Placed assembly review
  {
    id: 'placed-height',
    scope: 'assembly',
    label: 'Placed extrusion height proposal',
    match: ({ doc, proposal }) => placedHeightProposal(doc, proposal),
    async collectEvidence({ base, candidate, match, evaluate }) {
      let evidence: Awaited<ReturnType<typeof readPlacedHeightReview>>;
      try {
        evidence = await readPlacedHeightReview(base, candidate, match as NonNullable<ReturnType<typeof placedHeightProposal>>, evaluate);
      } catch {
        return { error: 'The placed solids or required measurements could not be verified.' };
      }
      if ('error' in evidence) return { error: evidence.error ?? 'The placed solids could not be verified.' };
      const { native, bodySha256, assemblySha256, placedHeightEdit } = evidence;
      return { kind: 'assembly', native, bodySha256, assemblySha256, geometry: { placedHeightEdit } };
    },
  },

  // Racetrack family
  createRacetrackReviewPolicy({
    id: 'racetrack-bore',
    label: 'Closed racetrack Sweep bore edit',
    failureMessage: 'The original exterior and revised native bore could not be verified.',
    match: racetrackBoreProposal,
    evidence: reviewedRacetrackBoreEvidence,
  }),
  createRacetrackReviewPolicy({
    id: 'racetrack-path',
    label: 'Closed racetrack Sweep path edit',
    failureMessage: 'The saved rail and preserved native bore could not be verified.',
    match: racetrackPathProposal,
    evidence: reviewedRacetrackPathEvidence,
  }),
  createRacetrackReviewPolicy({
    id: 'racetrack-cavity-width',
    label: 'Closed racetrack Sweep cavity width edit',
    failureMessage: 'The preserved exterior and revised rectangular cavity could not be verified.',
    match: racetrackCavityWidthProposal,
    evidence: reviewedRacetrackCavityWidthEvidence,
  }),
  createRacetrackReviewPolicy({
    id: 'racetrack-cavity-depth',
    label: 'Closed racetrack Sweep second-cavity depth edit',
    failureMessage: 'The preserved exterior, first cavity and revised second-cavity axial depth could not be verified.',
    match: racetrackCavityDepthProposal,
    evidence: reviewedRacetrackCavityDepthEvidence,
  }),
  createRacetrackReviewPolicy({
    id: 'racetrack-access',
    label: 'Exact Sweep access Subtract',
    failureMessage: 'The access cut, preserved first cavity and native edge bindings could not be verified.',
    match: racetrackAccessProposal,
    evidence: reviewedRacetrackAccessEvidence,
  }),

  // Cavity, wall, corner & duct families
  createPartReviewPolicy({
    id: 'trapezoidal-cavity',
    label: 'Trapezoidal Sweep cavity edit',
    match: trapezoidalCavityProposal,
    evidence: ({ base, candidate, match }) => reviewedTrapezoidalCavityEvidence(base, candidate, match),
  }),
  createPartReviewPolicy({
    id: 'bored-wall',
    label: 'Bored wall proposal',
    match: boredWallProposal,
    evidence: ({ candidate, match }) => boredWallEvidence(candidate, match),
  }),
  createPartReviewPolicy({
    id: 'corner-batch',
    label: 'Sketch corner proposal',
    match: cornerBatchProposal,
    evidence: ({ base, candidate, match }) => reviewedCornerBatchEvidence(base, candidate, match),
    preservedRebaseApprovals: [REBASED_SKETCH_CORNER_APPROVAL],
    rebase: ({ doc, proposal, reviewHistory }) => {
      const refreshed = rebindReviewedFilletBatch(doc, proposal, reviewHistory);
      if (!refreshed) return undefined;
      if ('error' in refreshed) return { error: refreshed.error };
      return {
        ops: [refreshed.op],
        approval: [REBASED_SKETCH_CORNER_APPROVAL],
        verify: candidate => reviewedCornerBatchEvidence(doc, candidate, refreshed.edit)
          ? undefined
          : 'The rebased Fillets could not be verified on both original corner targets. Make a new proposal on the current model.',
      };
    },
  }),
  createPartReviewPolicy({
    id: 'saved-chamfer-resize',
    label: 'Saved Chamfer resize',
    match: savedChamferResizeProposal,
    evidence: ({ base, candidate, match }) => reviewedChamferResizeEvidence(base, candidate, match),
  }),
  createPartReviewPolicy({
    id: 'rectangular-duct',
    label: geometry => {
      const duct = geometry.rectangularDuct as { closedCavities?: unknown; pathKind?: string } | undefined;
      if (duct && 'closedCavities' in duct && duct.closedCavities) return 'Closed duct with two sealed cavities';
      return `Rectangular ${duct?.pathKind ?? 'S-bend'} duct`;
    },
    match: rectangularDuctProposal,
    evidence: ({ base, candidate, match }) => reviewedRectangularDuctEvidence(base, candidate, match),
  }),
  createPartReviewPolicy({
    id: 'rectangular-duct-intersection',
    label: geometry => {
      const intersection = geometry.rectangularDuctIntersection as { centroid?: unknown; offset?: number } | undefined;
      if (intersection && 'centroid' in intersection) {
        return `${intersection.offset === 0 ? 'Centered' : 'Offset'} two-cavity duct Intersect`;
      }
      return 'Offset rectangular duct Intersect';
    },
    match: rectangularDuctIntersectionProposal,
    evidence: ({ base, candidate, match }) => reviewedRectangularDuctIntersectionEvidence(base, candidate, match),
  }),

  // Paired duct & annular offset / tilted cap families
  createPairedOffsetReviewPolicy({
    id: 'paired-elbow-outlet',
    label: 'Paired duct outlet Offset',
    match: pairedElbowOutletProposal,
    evidence: reviewedPairedElbowOutletEvidence,
  }),
  createPairedOffsetReviewPolicy({
    id: 'paired-elbow-inlet',
    label: 'Paired duct inlet Offset',
    match: pairedElbowInletProposal,
    evidence: reviewedPairedElbowInletEvidence,
  }),
  createPairedOffsetReviewPolicy({
    id: 'paired-elbow-outlet-plane',
    label: 'Paired duct outlet Offset to plane',
    match: pairedElbowOutletPlaneProposal,
    evidence: reviewedPairedElbowOutletPlaneEvidence,
  }),
  createPairedOffsetReviewPolicy({
    id: 'paired-elbow-inlet-plane',
    label: 'Paired duct inlet Offset to plane',
    match: pairedElbowInletPlaneProposal,
    evidence: reviewedPairedElbowInletPlaneEvidence,
  }),
  createPartReviewPolicy({
    id: 'paired-tilted-outlet',
    label: 'Paired duct tilted outlet replacement',
    match: pairedTiltedOutletProposal,
    evidence: ({ base, candidate, match }) => reviewedPairedTiltedOutletEvidence(base, candidate, match),
  }),
  createPartReviewPolicy({
    id: 'paired-tilted-inlet',
    label: 'Paired duct tilted inlet replacement',
    match: pairedTiltedInletProposal,
    evidence: ({ base, candidate, match }) => reviewedPairedTiltedInletEvidence(base, candidate, match),
  }),
  createPartReviewPolicy({
    id: 'paired-tilted-opposite-cap',
    label: 'Paired duct second tilted cap replacement',
    match: pairedTiltedOppositeCapProposal,
    evidence: ({ base, candidate, match }) => reviewedPairedTiltedOppositeCapEvidence(base, candidate, match),
  }),
  createPairedOffsetReviewPolicy({
    id: 'perpendicular-annular-outlet',
    label: 'Perpendicular annular outlet Offset',
    match: perpendicularAnnularOutletProposal,
    evidence: reviewedPerpendicularAnnularOutletEvidence,
  }),

  // Locked plate & attached rib
  createPartReviewPolicy({
    id: 'locked-plate',
    label: 'Locked-reference plate proposal',
    match: lockedPlateProposal,
    evidence: ({ candidate, candidateBodies, match }) => reviewedLockedPlateEvidence(candidate, candidateBodies, match.reference),
  }),
  createPartReviewPolicy({
    id: 'attached-rib',
    label: 'Attached Rib proposal',
    match: attachedRibProposal,
    evidence: ({ base, candidate, match }) => reviewedAttachedRibEvidence(base, candidate, match),
  }),

  // Direct-geometry review channel, rebase & saved-operation approval policies
  {
    id: 'direct-review',
    scope: 'any',
    directReviewRevision: proposal => directReviewRevision(proposal),
    includeDidInSummary: op => isDirectSheetOperation(op),
  },
  {
    id: 'direct-thicken',
    scope: 'any',
    approvalReasons: ({ ops }) => ops.some(isDirectThickenOperation) ? [DIRECT_SNAPSHOT_APPROVAL] : [],
    acceptRefusal: ({ ops, stage }) => stage === 'post-replay' && ops.some(isDirectThickenOperation)
      ? 'A Direct Thicken proposal needs approval by the user in Studio.'
      : undefined,
    includeDidInSummary: op => isRuledThickenOperation(op),
    partialDocRefusal: ({ proposal, leaveOut }) => leaveOut.length && proposal.ops.some(isRuledThickenOperation)
      ? 'The Ruled surface and its Thicken must be accepted together.'
      : undefined,
  },
  {
    id: 'corner-shell-rebase',
    scope: 'any',
    preservedRebaseApprovals: [REBASED_SHELL_APPROVAL],
    acceptRefusal: ({ proposal, stage }) => stage === 'pre-replay' && proposal.risk.approval.includes(REBASED_SHELL_APPROVAL)
      ? 'Rebased Shell openings need approval by the user in Studio.'
      : undefined,
    rebase: ({ doc, proposal, reviewHistory }) => {
      const shell = rebindReviewedCornerShell(doc, proposal, reviewHistory);
      if (!shell) return undefined;
      if ('error' in shell) return { error: shell.error };
      return { ops: [shell.op], approval: [REBASED_SHELL_APPROVAL] };
    },
  },
  createOperationApprovalPolicy({
    id: 'sweep-path-edit',
    predicate: isSavedSweepPathOperation,
    approvalReason: SWEEP_PATH_APPROVAL,
    refusalMessage: sweepPathNeedsApproval,
  }),
  createOperationApprovalPolicy({
    id: 'sweep-cavity-depth-edit',
    predicate: isSweepCavityDepthOperation,
    approvalReason: SWEEP_CAVITY_DEPTH_APPROVAL,
    refusalMessage: sweepCavityDepthNeedsApproval,
  }),
  createOperationApprovalPolicy({
    id: 'sweep-cavity-width-edit',
    predicate: isSweepCavityWidthOperation,
    approvalReason: SWEEP_CAVITY_WIDTH_APPROVAL,
    refusalMessage: sweepCavityWidthNeedsApproval,
  }),
  {
    id: 'box-vertex-footprint-edit',
    scope: 'any',
    approvalReasons: ({ ops }) => [...new Set(ops.map(boxVertexFootprintDimension))]
      .filter((dimension): dimension is NonNullable<typeof dimension> => Boolean(dimension))
      .map(dimension => `Box vertex ${dimension} edit`),
    savedApprovalRefusal: proposal => {
      const dimension = proposal.ops.map(boxVertexFootprintDimension).find(Boolean);
      return dimension ? `A Box vertex ${dimension} proposal needs approval by the user in Studio.` : undefined;
    },
    retainsBoxSketch: op => {
      const dimension = boxVertexFootprintDimension(op);
      return dimension === 'width' || dimension === 'depth';
    },
  },
];

export function createDefaultProposalReviewRegistry(): ProposalReviewRegistry {
  return createProposalReviewRegistry(BUILTIN_PROPOSAL_REVIEW_POLICIES);
}

/** Shared default registry used by `chat/part/proposals.ts` and `chat/part/modelCandidate.ts`. */
export const defaultProposalReviewRegistry: ProposalReviewRegistry = createDefaultProposalReviewRegistry();
