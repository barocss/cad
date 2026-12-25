import { cross, dot, len, scale, sub, unit, dist, dotSub, unitCross } from '../core/vec3.js';
import type { Point, Surface } from '../types.js';
import { checkBrep, type Brep, type BrepFace, senseSign, checkBrepStrict } from './brep-core.js';

export interface Plane { origin: Point; normal: Point; face: BrepFace }
const angular = 1024 * Number.EPSILON;
const distance = (a: Point, b: Point) => dist(a, b);

export function readAffineBoxPlane(face: BrepFace, roundoff: number): Plane | undefined {
  const s = face.surface;
  if (s.kind !== 'surface' || s.degreeU !== 1 || s.degreeV !== 1 || s.controlPoints.length !== 2
    || s.controlPoints.some(row => row.length !== 2) || s.weights.some(row => row.some(w => w !== 1))) return;
  const [[o, v], [u, uv]] = s.controlPoints, a = sub(u, o), b = sub(v, o);
  if (len(a) <= roundoff || len(b) <= roundoff || len(cross(a, b)) <= roundoff * Math.max(len(a), len(b))
    || distance(sub(uv, v), a) > roundoff) return;
  return { face, origin: o, normal: scale(unitCross(a, b), senseSign(face.sense)) };
}
export const signedPlaneDistance = (plane: Plane, p: Point) => dotSub(p, plane.origin, plane.normal);

/** Six complete, outward, rectangular box supports; no infinite halfspace replacement. */
export function readRectangularBox(b: Brep, roundoff: number): Plane[] | undefined {
  if (!b.shells[0].closed || !checkBrepStrict(b).valid || b.faces.some(f => f.loops.length !== 1)) return;
  const planes = b.faces.map(face => readAffineBoxPlane(face, roundoff));
  if (planes.some(p => !p)) return;
  const out = planes as Plane[];
  for (const plane of out) {
    const peers = out.filter(p => p !== plane).map(p => dot(p.normal, plane.normal));
    if (peers.filter(v => Math.abs(v + 1) <= angular).length !== 1 || peers.filter(v => Math.abs(v) <= angular).length !== 4
      || b.vertices.some(v => signedPlaneDistance(plane, v.point) > roundoff)
      || b.vertices.filter(v => Math.abs(signedPlaneDistance(plane, v.point)) <= roundoff).length !== 4) return;
    const loop = b.loops.find(l => l.id === plane.face.loops[0]);
    if (!loop || loop.kind !== 'outer' || loop.coedges.length !== 4) return;
    const s = plane.face.surface as Surface;
    if (s.controlPoints.flat().some(p => !b.vertices.some(v => distance(v.point, p) <= roundoff))) return;
  }
  if (b.vertices.some(v => out.filter(p => Math.abs(signedPlaneDistance(p, v.point)) <= roundoff).length !== 3)) return;
  for (const edge of b.edges) {
    const c = edge.curve;
    if (c.degree !== 1 || c.controlPoints.length !== 2 || c.weights.some(w => w !== 1)
      || !edge.vertices.every((id, i) => b.vertices.some(v => v.id === id && distance(v.point, c.controlPoints[i]) <= roundoff))) return;
  }
  return out;
}
