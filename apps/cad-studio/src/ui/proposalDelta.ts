import { fmt, type StudioDoc } from '@barocss/cad-model/engine/doc';
import type { BodyResult } from '@barocss/cad-model/engine/evaluate';
import type { ProposalOverlay } from '../engine/client';
import type { useProposalPreview } from '../state/useProposalPreview';

type PreviewGhost = NonNullable<ReturnType<typeof useProposalPreview>['ghost']>;

export const volumeOfBodies = (list: readonly BodyResult[]) =>
  list.reduce((sum, body) => sum + (body.volume ?? 0), 0);

export interface ProposalDeltaSummary {
  sheetOnly: boolean;
  problem: string | null;
  distanceMate?: { before: number; after: number };
  stockRemoved?: number;
  volumeLabel: 'Volume change' | 'Output volume change';
  volumeValue: string;
}

export function computeProposalDelta({
  ghost,
  doc,
  bodies,
  massReady,
  placedPreviewEnabled,
  stale,
  reviewBlocked,
  proposalOverlay,
}: {
  ghost: PreviewGhost;
  doc: StudioDoc;
  bodies: readonly BodyResult[];
  massReady: boolean;
  placedPreviewEnabled: boolean;
  stale: boolean;
  reviewBlocked: boolean;
  proposalOverlay: ProposalOverlay | null;
}): ProposalDeltaSummary {
  const base = volumeOfBodies(bodies);
  const sheetOnly = !ghost.parts.length && ghost.shown.direct !== doc.direct;
  const placed = ghost.placed;
  const problem = placed?.kind === 'unavailable'
    ? placed.reason
    : placed && !placedPreviewEnabled
      ? 'Placed preview is unavailable in the current view.'
      : null;
  const distanceMate = placed?.kind === 'ready' ? placed.distanceMate : undefined;
  const delta = placed?.kind === 'ready' ? placed.volumeChange : 0;
  const dv = delta !== null ? volumeOfBodies(ghost.bodies) - base + delta : null;
  const stockRemoved = !stale && !reviewBlocked ? proposalOverlay?.stockRemovedMM3 : undefined;
  const volumeLabel = stockRemoved === undefined ? 'Volume change' : 'Output volume change';
  const volumeValue = !massReady
    ? '…'
    : dv === null
      ? 'unavailable'
      : `${dv >= 0 ? '+' : '−'}${fmt(Math.abs(dv))} mm³${!placed && base ? ` (${dv >= 0 ? '+' : '−'}${fmt((Math.abs(dv) / base) * 100)}%)` : ''}`;

  return { sheetOnly, problem, distanceMate, stockRemoved, volumeLabel, volumeValue };
}
