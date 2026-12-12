import type { BrepProjection, ProjectedEdge } from '@barocss/cad';

const ROUND_NORMAL_TOL = 1e-6;

/** True when a projected edge's 3D circle axis aligns with the view direction within tolerance. */
export function isRoundInView(pr: BrepProjection, edge: ProjectedEdge): boolean {
  if (!edge.circle) return false;
  const n = edge.circle.normal;
  const t = pr.toward;
  const d = n[0] * t[0] + n[1] * t[1] + n[2] * t[2];
  return Math.abs(d) > 1 - ROUND_NORMAL_TOL;
}
