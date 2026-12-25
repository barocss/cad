import { cross, dot, len, sub } from '../core/vec3.js';
import type { Point } from '../types.js';
import type { Brep, BrepCoedge } from './brep-core.js';
import { segmentKey, type BrepMesh } from './brep-tessellate.js';
import { indexById, indexFieldById } from '../core/kernel-ssot-utils.js';

type Segment = [Point, Point];
type Use = { from: number; to: number; front: boolean };
type Incidence = { first: Use; count: number; second?: Use };
type Boundary = { points: Segment; front: boolean };
const equal = (a: Point, b: Point) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2];

/** Native facet contours are edges between front and non-front triangles, including across a bound region split. */
export function facetOutline(brep: Brep, mesh: BrepMesh, toward: Point): ReadonlyMap<string, Segment[]> {
  const segments = new Map<string, Segment[]>();
  const boundary = new Map<string, Map<string, Boundary | undefined>>();
  const point = (i: number): Point => [mesh.positions[i * 3], mesh.positions[i * 3 + 1], mesh.positions[i * 3 + 2]];
  for (const face of mesh.faces) {
    if (face.kind !== 'facet') continue;
    const edges = new Map<string, Incidence>(), out: Segment[] = [], open = new Map<string, Boundary | undefined>();
    segments.set(face.faceId, out);
    boundary.set(face.faceId, open);
    for (let i = face.indexOffset; i < face.indexOffset + face.indexCount; i += 3) {
      const a = mesh.indices[i], b = mesh.indices[i + 1], c = mesh.indices[i + 2];
      const p = point(a), u = sub(point(b), p), v = sub(point(c), p);
      const front = dot(cross(u, v), toward) > 16 * Number.EPSILON * len(u) * len(v);
      for (const [from, to] of [[a, b], [b, c], [c, a]]) {
        const id = from < to ? from + ':' + to : to + ':' + from;
        const prev = edges.get(id);
        const use = { from, to, front };
        if (!prev) edges.set(id, { first: use, count: 1 });
        else if (++prev.count === 2) prev.second = use;
      }
    }
    for (const { first, second, count } of edges.values()) {
      if (count === 1) {
        const points: Segment = [point(first.from), point(first.to)], key = segmentKey(...points);
        open.set(key, open.has(key) ? undefined : { points, front: first.front });
      } else if (count === 2 && second && first.from === second.to && first.to === second.from && first.front !== second.front) {
        out.push([point(first.from), point(first.to)]);
      }
    }
  }
  if (boundary.size < 2) return segments;

  const loopFace = indexFieldById(brep.loops, 'face');
  const faces = indexById(brep.faces);
  const edgeUses = new Map<string, BrepCoedge[]>();
  for (const use of brep.coedges) {
    const uses = edgeUses.get(use.edge);
    if (uses) uses.push(use); else edgeUses.set(use.edge, [use]);
  }
  for (const edge of mesh.edges) {
    const uses = edgeUses.get(edge.edgeId);
    if (uses?.length !== 2 || uses[0].twin !== uses[1].id || uses[1].twin !== uses[0].id || uses[0].sense === uses[1].sense) continue;
    const a = loopFace.get(uses[0].loop)!, b = loopFace.get(uses[1].loop)!;
    const first = boundary.get(a), second = boundary.get(b);
    if (!first || !second || a === b || faces.get(a)?.shell !== faces.get(b)?.shell) continue;
    const p = edge.points;
    for (let j = 0; j + 5 < p.length; j += 3) {
      const key = segmentKey(p.subarray(j, j + 3), p.subarray(j + 3, j + 6));
      const one = first.get(key), two = second.get(key);
      if (!one || !two || one.front === two.front || !equal(one.points[0], two.points[1]) || !equal(one.points[1], two.points[0])) continue;
      segments.get(one.front ? a : b)!.push(one.front ? one.points : two.points);
    }
  }
  return segments;
}
