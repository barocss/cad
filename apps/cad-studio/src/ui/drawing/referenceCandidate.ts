import type { BrepProjection } from '@barocss/cad';
import { curveMark } from '@barocss/cad-model/drawing/sheet';
import type { ViewPlacement } from '@barocss/cad-model/drawing/views';
import { marksSvg } from '@barocss/cad-model/io/svg';

const ERR_NOT_IN_VIEW = { reason: 'the candidate is not in this view.' } as const;
const ERR_MULTIPLE_EDGES = { reason: 'the candidate has more than one projected edge in this view.' } as const;
const ERR_NO_VISIBLE_SEGMENTS = { reason: 'the candidate has no visible segments in this view.' } as const;

/** Render only the visible pieces of one current projected edge. */
export function referenceCandidate(placement: ViewPlacement, projection: Pick<BrepProjection, 'edges'>, name: string): { markup: string } | { reason: string } {
  const edges = projection.edges.filter(edge => edge.name === name);
  if (!edges.length) return ERR_NOT_IN_VIEW;
  if (edges.length > 1) return ERR_MULTIPLE_EDGES;
  const visible = edges[0].pieces.filter(piece => piece.visible);
  if (!visible.length) return ERR_NO_VISIBLE_SEGMENTS;
  return { markup: marksSvg(visible.map(piece => curveMark(placement, piece.curve, 'visible'))) };
}
