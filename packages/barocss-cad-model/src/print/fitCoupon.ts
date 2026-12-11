import type {
  ApplyFitDiameterProposal,
  SleeveFitCouponVariant,
  SleeveMatingFeature,
} from '@barocss/cad';
import { emptyDoc, withNode, type StudioDoc } from '../engine/doc';

export interface FitCouponApplyDocResult {
  readonly ok: true;
  readonly doc: StudioDoc;
  readonly previousDiameterMM: number;
  readonly appliedDiameterMM: number;
}

export interface FitCouponApplyDocRefusal {
  readonly ok: false;
  readonly code: 'FIT_COUPON_CONFIRMATION_REQUIRED' | 'FIT_COUPON_PROPOSAL_STALE_OR_INVALID' | 'FIT_COUPON_TARGET_NOT_FOUND';
  readonly reason: string;
  readonly doc: StudioDoc;
}

/**
 * Builds a standalone native StudioDoc for a single local sleeve fit-test coupon (revolved annular section
 * preserving exact bore diameter, wall thickness, engagement depth, and entry chamfer) without mutating
 * the original parent document (#1610).
 */
export function buildSleeveCouponDoc(variant: SleeveFitCouponVariant): StudioDoc {
  const innerR = variant.boreDiameterMM * 0.5;
  const outerR = variant.outerDiameterMM * 0.5;
  const depth = variant.engagementDepthMM;
  const points: [number, number][] = [];
  if (variant.entryGeometry.kind === 'chamfer' && variant.entryGeometry.distanceMM > 0) {
    const cH = variant.entryGeometry.distanceMM;
    const cR = variant.entryGeometry.distanceMM / Math.tan((variant.entryGeometry.angleDeg * Math.PI) / 180);
    points.push(
      [innerR, 0],
      [outerR, 0],
      [outerR, depth],
      [innerR + cR, depth],
      [innerR, depth - cH],
    );
  } else {
    points.push(
      [innerR, 0],
      [outerR, 0],
      [outerR, depth],
      [innerR, depth],
    );
  }
  let doc = emptyDoc();
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'polygon',
    plane: { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
    points,
  });
  doc = withNode(doc, {
    kind: 'revolve',
    sketch: 0,
    axis: 'y',
    origin: [0, 0],
    angle: 360,
  });
  return {
    ...doc,
    parameters: {
      ...doc.parameters,
      couponBoreDiameterMM: variant.boreDiameterMM,
      couponMeasuredReferenceMM: variant.measuredReferenceDiameterMM,
      couponDiametralClearanceMM: variant.diametralClearanceMM,
      couponRadialClearanceMM: variant.radialClearanceMM,
      couponEngagementDepthMM: variant.engagementDepthMM,
      couponWallThicknessMM: variant.wallThicknessMM,
    },
  };
}

/**
 * Reads a sleeve mating feature from a StudioDoc that stores the sleeve bore parameters
 * (`sleeveRefDiameterMM`, `sleeveBoreDiameterMM`, `sleeveEngagementMM`, `sleeveWallMM`, `sleeveEntryChamferMM`).
 */
export function extractDocSleeveMating(doc: StudioDoc): SleeveMatingFeature | null {
  const p = doc.parameters;
  if (
    typeof p.sleeveRefDiameterMM !== 'number'
    || typeof p.sleeveBoreDiameterMM !== 'number'
    || typeof p.sleeveEngagementMM !== 'number'
    || typeof p.sleeveWallMM !== 'number'
  ) {
    return null;
  }
  const chamfer = typeof p.sleeveEntryChamferMM === 'number' && p.sleeveEntryChamferMM > 0 ? p.sleeveEntryChamferMM : 0;
  return {
    featureId: 'sleeve-bore',
    measuredReferenceDiameterMM: p.sleeveRefDiameterMM,
    nominalBoreDiameterMM: p.sleeveBoreDiameterMM,
    engagementDepthMM: p.sleeveEngagementMM,
    wallThicknessMM: p.sleeveWallMM,
    entryGeometry: chamfer > 0 ? { kind: 'chamfer', distanceMM: chamfer, angleDeg: 45 } : { kind: 'none' },
    insertionAxis: [0, 0, 1],
    adjacentShoulderBlocksInsertion: p.sleeveAdjacentShoulderBlocks === 1,
    shoulderReason: p.sleeveAdjacentShoulderBlocks === 1
      ? 'Adjacent shoulder controls sleeve insertion depth; local coupon cannot isolate mating surface.'
      : undefined,
  };
}

/**
 * Applies a confirmed physical fit-test diameter proposal back to the source sleeve feature in `doc`.
 * Refuses atomically unless `confirmed === true` and `proposal.canApply === true`.
 */
export function applyFitDiameterProposalToDoc(
  doc: StudioDoc,
  proposal: ApplyFitDiameterProposal,
  confirmed: boolean,
): FitCouponApplyDocResult | FitCouponApplyDocRefusal {
  if (!confirmed) {
    return {
      ok: false,
      code: 'FIT_COUPON_CONFIRMATION_REQUIRED',
      reason: 'Applying a fit-test diameter back to the source feature requires explicit user confirmation.',
      doc,
    };
  }
  if (!proposal.canApply || proposal.isStale) {
    return {
      ok: false,
      code: 'FIT_COUPON_PROPOSAL_STALE_OR_INVALID',
      reason: proposal.staleReasons.join(' ') || 'Proposal is stale or not backed by a physical "fit" result.',
      doc,
    };
  }
  const prevDia = doc.parameters.sleeveBoreDiameterMM;
  if (typeof prevDia !== 'number' || !Number.isFinite(prevDia)) {
    return {
      ok: false,
      code: 'FIT_COUPON_TARGET_NOT_FOUND',
      reason: 'Document does not contain target parameter sleeveBoreDiameterMM.',
      doc,
    };
  }

  // Update both the parameter and the revolved sleeve sketch inner radius cleanly (1 Undo restores both).
  const newInnerR = proposal.proposedDiameterMM * 0.5;
  const wall = doc.parameters.sleeveWallMM ?? 4;
  const newOuterR = newInnerR + wall;
  const nextNodes = doc.nodes.map((node, idx) => {
    if (idx !== 0 || node.kind !== 'sketch' || node.profile !== 'polygon') return node;
    const oldInnerR = prevDia * 0.5;
    const deltaR = newInnerR - oldInnerR;
    const pts = node.points.map(([x, y]) => {
      const xn = typeof x === 'number' ? x : Number(x);
      // Shift radial coordinates outward/inward preserving wall thickness & chamfer bevel geometry exactly.
      if (Math.abs(xn - oldInnerR) < 1e-4) return [newInnerR, y] as [number, number];
      if (Math.abs(xn - (oldInnerR + wall)) < 1e-4) return [newOuterR, y] as [number, number];
      return [xn + deltaR, y] as [number, number];
    });
    return { ...node, points: pts };
  });

  return {
    ok: true,
    doc: {
      ...doc,
      parameters: {
        ...doc.parameters,
        sleeveBoreDiameterMM: proposal.proposedDiameterMM,
      },
      nodes: nextNodes,
    },
    previousDiameterMM: prevDia,
    appliedDiameterMM: proposal.proposedDiameterMM,
  };
}
