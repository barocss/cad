import type { BodyResult } from '@barocss/cad-model/engine/evaluate';
import type { Vec3 } from '@barocss/cad-model/engine/mesh';

type Axis = 0 | 1 | 2;
interface Bore {
  axis: Axis;
  ends: readonly [number, number];
  centre: Vec3;
  radius: number;
  faces: ReadonlySet<number>;
  epsilon: number;
}

const cache = new WeakMap<BodyResult, readonly Bore[]>();
const axes = [0, 1, 2] as const;
function axial(v: Vec3): Axis | undefined {
  return axes.find(i => Math.abs(Math.abs(v[i]) - 1) <= 1e-12 && axes.every(j => j === i || Math.abs(v[j]) <= 1e-12));
}
function radialDistance(a: readonly number[], b: readonly number[], axis: Axis): number {
  const i = (axis + 1) % 3, j = (axis + 2) % 3;
  return Math.hypot(a[i] - b[i], a[j] - b[j]);
}

/** Admit only native, axis-aligned prismatic stock with full-depth, circular bores.
 * Unknown trim, a recess, curved exterior or an interior partition cannot skip a display hit. */
function readBores(body: BodyResult): readonly Bore[] {
  const bounds = body.nativeBounds;
  if (!bounds || body.boundsBasis !== 'native' || body.topology?.kind !== 'solid'
    || body.topology.bodyCount !== 1 || body.topology.openShells !== 0 || body.topology.boundaryEdges !== 0
    || body.innerShells !== 0) return [];
  const { faces, edges } = body.mesh;
  const { min, max } = bounds;
  const epsilon = 1e-8 + 64 * Number.EPSILON * Math.max(...min.map(Math.abs), ...max.map(Math.abs));
  if (![...min, ...max].every(Number.isFinite) || axes.some(i => max[i] - min[i] <= epsilon)) return [];
  const planes = new Map<number, { axis: Axis; end: number }>();
  for (const face of faces) {
    const shape = face.exact;
    if (face.facet || !shape) return [];
    if (shape.kind === 'plane') {
      const axis = axial(shape.n);
      if (axis === undefined) return [];
      const end = shape.n[axis] > 0 ? max[axis] : min[axis];
      if (!Number.isFinite(shape.o[axis]) || Math.abs(shape.o[axis] - end) > epsilon) return [];
      planes.set(face.index, { axis, end });
    } else if (shape.out !== -1 || !Number.isFinite(face.nativeBoreDiameter) || !Number.isFinite(shape.r)
      || !(shape.r > epsilon) || Math.abs(face.nativeBoreDiameter! - 2 * shape.r) > epsilon) return [];
  }
  if (!axes.every(axis => [min[axis], max[axis]].every(end => [...planes.values()].some(plane => plane.axis === axis && plane.end === end)))) return [];
  const bores: Bore[] = [];
  for (const face of faces) {
    const wall = face.exact!;
    if (wall.kind !== 'cylinder') continue;
    const axis = axial(wall.a);
    if (axis === undefined || !wall.c.every(Number.isFinite) || (bores.length && axis !== bores[0].axis)) return [];
    // Require both extreme, opposing planes to own native rims of this exact bore.
    const start = new Set<number>(), end = new Set<number>();
    for (const edge of edges) {
      const rim = edge.nativeCircle;
      if (!rim || !edge.faces.includes(face.index) || axial(rim.normal) !== axis
        || !(Math.abs(rim.radius - wall.r) <= epsilon) || !(radialDistance(rim.centre, wall.c, axis) <= epsilon)) continue;
      const cap = edge.faces.find(i => i !== face.index);
      const plane = cap === undefined ? undefined : planes.get(cap);
      if (cap === undefined || plane?.axis !== axis || !(Math.abs(rim.centre[axis] - plane.end) <= epsilon)) continue;
      (plane.end === min[axis] ? start : end).add(cap);
    }
    if (!start.size || !end.size) return [];
    bores.push({ axis, ends: [min[axis], max[axis]], centre: wall.c, radius: wall.r,
      faces: new Set([face.index, ...start, ...end]), epsilon });
  }
  return bores;
}

/** A straight ray strictly inside the disk at both ends stays in the convex void.
 * The caller may retry the scene ray without this one part, not discard the shot. */
export function passesPlacedBore(body: BodyResult, face: number, origin: Readonly<Vec3>, direction: Readonly<Vec3>): boolean {
  let bores = cache.get(body);
  if (!bores) { bores = readBores(body); cache.set(body, bores); }
  return bores.some(({ axis, ends, centre, radius, faces, epsilon }) => {
    if (!faces.has(face) || !(Math.abs(direction[axis]) >= 1e-6)) return false;
    return ends.every(end => {
      const t = (end - origin[axis]) / direction[axis];
      if (!Number.isFinite(t) || t < 0) return false;
      const p = axes.map(i => origin[i] + t * direction[i]);
      return radialDistance(p, centre, axis) < radius - epsilon;
    });
  });
}
