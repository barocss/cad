import { completeFaceBoundary } from '../engine/faceBoundary';
import type { BodyResult } from '../engine/evaluate';
import { segmentDistance, signedArea } from '../engine/geom2';

type Point = readonly [number, number];
type Ring = readonly Point[];
const linearEpsilon = 1e-7;

export interface PcbOutlineOverlay {
  readonly revA: Ring;
  readonly revB: Ring;
}

/** Read the exterior of a single upright substrate in its evaluated assembly frame. */
export function boardOutline(bodies: readonly BodyResult[], offset: readonly number[]): Ring | null {
  if (bodies.length !== 1) return null;
  const { mesh } = bodies[0];
  // Only parallel caps and vertical walls can establish the outline through the thickness.
  const caps = mesh.faces.filter(f => f.exact?.kind === 'plane' && Math.hypot(f.exact.n[0], f.exact.n[1]) < 1e-9);
  if (caps.length !== 2 || mesh.faces.some(f => {
    if (caps.includes(f)) return false;
    const surface = f.exact;
    if (surface?.kind === 'plane') return Math.abs(surface.n[2]) > 1e-9;
    return surface?.kind !== 'cylinder' || Math.hypot(surface.a[0], surface.a[1]) > 1e-9;
  })) return null;
  const top = caps[0].centroid[2] > caps[1].centroid[2] ? caps[0] : caps[1];
  const loops = completeFaceBoundary(mesh, top.index);
  // An upward cap winds its exterior counterclockwise and mounting holes clockwise.
  const exterior = loops?.filter(loop => signedArea(loop) > 0);
  if (exterior?.length !== 1) return null;
  const ring = exterior[0];
  const straight = mesh.edges.filter(e => e.straight && e.faces.includes(top.index)
    && mesh.faces[e.faces[0] === top.index ? e.faces[1] : e.faces[0]]?.exact?.kind === 'plane');
  // A chord of a curved boundary is not evidence of a straight mechanical edge.
  if (!ring.every((a, i) => {
    const b = ring[(i + 1) % ring.length];
    return straight.some(e => segmentDistance(a, e.a, e.b) <= linearEpsilon && segmentDistance(b, e.a, e.b) <= linearEpsilon);
  })) return null;
  const corners = ring.filter((p, i) => segmentDistance(p, ring[(i + ring.length - 1) % ring.length], ring[(i + 1) % ring.length]) > linearEpsilon);
  return corners.length >= 3 ? corners.map(p => [p[0] + offset[0], p[1] + offset[1]]) : null;
}

/** Both rings have positive winding. Their start vertices may differ across exports. */
export function sameBoardOutline(a: Ring, b: Ring, tolerance: number): boolean {
  return a.length === b.length && b.some((_, start) => a.every((p, i) => {
    const q = b[(start + i) % b.length];
    return Math.hypot(p[0] - q[0], p[1] - q[1]) <= tolerance;
  }));
}
