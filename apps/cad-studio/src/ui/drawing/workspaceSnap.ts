// Pure 2D drawing-view snapping and dimension-point projection helpers for DrawingWorkspace.
import type { BodyResult } from '@barocss/cad-model/engine/evaluate';
import { toSig } from '@barocss/cad-model/engine/references';
import { signaturesOf } from '@barocss/cad-model/engine/rematch';
import { resolveCenterOfMassPoint, type DrawingBodyMassSource } from '@barocss/cad-model/drawing/centerOfMass';
import { datumTargetEndpoint, type DatumTargetPoint } from '@barocss/cad-model/drawing/datumTargets';
import { inView, snapPoints } from '@barocss/cad-model/drawing/dimensions';
import type { DimPoint, DrawingViews, Vec3, ViewId, XY } from '@barocss/cad-model/drawing/types';

const EMPTY_SNAP_POINTS: DatumTargetPoint[] = [];
const EMPTY_CANDIDATE_POINTS: readonly Vec3[] = [];
const ERR_NEEDS_STRAIGHT_EDGE = {
  points: EMPTY_SNAP_POINTS,
  error: 'The target edge needs one current straight edge in the drawing bodies. No target was added.',
};
const ERR_NO_UNIQUE_SIG = {
  points: EMPTY_SNAP_POINTS,
  error: 'The current target edge has no unique straight-edge signature. No target was added.',
};
const ERR_NO_DISTINCT_ENDPOINT = {
  points: EMPTY_SNAP_POINTS,
  error: 'The current target endpoint has no distinct min/max identity. No target was added.',
};

/** Keep every visible straight-edge endpoint near the pointer. A 2D overlap is a choice, not a 3D match. */
export function endpointSnap(pr: DrawingViews[ViewId], at: XY, tolerance: number, bodies: readonly BodyResult[]): { points: DatumTargetPoint[]; error?: string } {
  const out: DatumTargetPoint[] = [];
  for (const edge of pr.edges) {
    if (edge.kind !== 'line' || edge.circle || !edge.ends || !edge.pieces.some(piece => piece.visible)) continue;
    // Apply the existing snap routine per edge so it cannot discard another edge's overlapping endpoint.
    const nearby = snapPoints({ ...pr, edges: [edge] }).some(snap => snap.ref.at === 'end' && Math.hypot(snap.at[0] - at[0], snap.at[1] - at[1]) < tolerance);
    if (!nearby) continue;
    const matches = bodies.flatMap(body => body.mesh.edges.filter(e => e.names.includes(edge.name)).map(e => ({ body, edge: e })));
    if (matches.length !== 1 || !matches[0].edge.straight) return ERR_NEEDS_STRAIGHT_EDGE;
    const signature = signaturesOf(matches[0].body).edges.get(edge.name);
    if (!signature || signature.kind !== 'line') return ERR_NO_UNIQUE_SIG;
    // A view along the edge can project both 3D ends to the same 2D snap. Keep both choices.
    for (const point of edge.ends) {
      const q = inView(pr, point);
      if (Math.hypot(q[0] - at[0], q[1] - at[1]) < tolerance) {
        const endpoint = datumTargetEndpoint(edge.ends, point);
        if (!endpoint) return ERR_NO_DISTINCT_ENDPOINT;
        out.push({ edge: edge.name, at: 'end', near: [...point] as Vec3, endpoint, sig: toSig(signature) });
      }
    }
  }
  return { points: out };
}

/** A dimension point in a view's coordinates, by its live mass source or stored model point. */
export function pointIn(pr: DrawingViews[ViewId], ref: DimPoint, comSources?: ReadonlyMap<string, DrawingBodyMassSource>): XY {
  if (ref.at === 'com') {
    const p = resolveCenterOfMassPoint(ref.bodyKey, comSources);
    if (p) return inView(pr, p);
  }
  for (const e of pr.edges) if (e.name === ref.edge) {
    const cands = ref.at === 'center' ? (e.circle ? [e.circle.center] : EMPTY_CANDIDATE_POINTS) : (e.ends ?? EMPTY_CANDIDATE_POINTS);
    let best: readonly number[] | null = null, bd = Infinity;
    for (const p of cands) { const d = Math.hypot(p[0] - ref.near[0], p[1] - ref.near[1], p[2] - ref.near[2]); if (d < bd) { bd = d; best = p; } }
    if (best) return inView(pr, best);
  }
  return inView(pr, ref.near);
}
