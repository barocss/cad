import type { BodyResult } from '@barocss/cad-model/engine';
import type { Vec3 } from '@barocss/cad-model/engine';

type Axis = 0 | 1 | 2;
interface Bore {
  axis: Axis;
  ends: readonly [number, number];
  centre: Vec3;
  radius: number;
  faces: ReadonlySet<number>;
  epsilon: number;
}

interface Frame {
  bounds: NonNullable<BodyResult['nativeBounds']>;
  point: (p: Readonly<Vec3>) => Vec3;
  vector: (v: Readonly<Vec3>) => Vec3;
  translationMagnitude: number;
}
const cache = new WeakMap<BodyResult, { frame: Frame; bores: readonly Bore[] } | null>();
const EMPTY_BORES: readonly Bore[] = [];
const UNIT_X: Readonly<Vec3> = [1, 0, 0];
const UNIT_Y: Readonly<Vec3> = [0, 1, 0];
const UNIT_Z: Readonly<Vec3> = [0, 0, 1];
const identity = (v: Readonly<Vec3>): Vec3 => [v[0], v[1], v[2]];
function frameOf(body: BodyResult): Frame | undefined {
  if (body.boundsBasis === 'native' && body.nativeBounds) {
    return { bounds: body.nativeBounds, point: identity, vector: identity, translationMagnitude: 0 };
  }
  const source = body.nativeSourceFrame;
  if (!source || body.boundsBasis !== 'display mesh') return;
  const { m, t } = source;
  if (m.length !== 9 || t.length !== 3 || ![...m, ...t].every(Number.isFinite)) return;
  const vector = ([x, y, z]: Readonly<Vec3>): Vec3 => [
    m[0] * x + m[3] * y + m[6] * z, m[1] * x + m[4] * y + m[7] * z, m[2] * x + m[5] * y + m[8] * z,
  ];
  const columns = [vector(UNIT_X), vector(UNIT_Y), vector(UNIT_Z)];
  for (let i = 0; i < 3; i++) for (let j = 0; j <= i; j++) {
    const dot = columns[i].reduce((sum, a, k) => sum + a * columns[j][k], 0);
    if (Math.abs(dot - Number(i === j)) > 1e-12) return;
  }
  const det = m[0] * (m[4] * m[8] - m[5] * m[7]) - m[1] * (m[3] * m[8] - m[5] * m[6]) + m[2] * (m[3] * m[7] - m[4] * m[6]);
  if (Math.abs(det - 1) > 1e-12) return;
  return { bounds: source.bounds, vector, point: p => vector([p[0] - t[0], p[1] - t[1], p[2] - t[2]]), translationMagnitude: Math.max(...t.map(Math.abs)) };
}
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
function readBores(body: BodyResult, frame: Frame): readonly Bore[] {
  if (body.topology?.kind !== 'solid'
    || body.topology.bodyCount !== 1 || body.topology.openShells !== 0 || body.topology.boundaryEdges !== 0
    || body.innerShells !== 0) return EMPTY_BORES;
  const { faces, edges } = body.mesh;
  const { min, max } = frame.bounds;
  const epsilon = 1e-8 + 64 * Number.EPSILON * Math.max(...min.map(Math.abs), ...max.map(Math.abs), frame.translationMagnitude);
  if (![...min, ...max].every(Number.isFinite) || axes.some(i => max[i] - min[i] <= epsilon)) return EMPTY_BORES;
  const planes = new Map<number, { axis: Axis; end: number }>();
  for (const face of faces) {
    const shape = face.exact;
    if (face.facet || !shape) return EMPTY_BORES;
    if (shape.kind === 'plane') {
      const n = frame.vector(shape.n), o = frame.point(shape.o);
      const axis = axial(n);
      if (axis === undefined) return EMPTY_BORES;
      const end = n[axis] > 0 ? max[axis] : min[axis];
      if (!Number.isFinite(o[axis]) || Math.abs(o[axis] - end) > epsilon) return EMPTY_BORES;
      planes.set(face.index, { axis, end });
    } else if (shape.out !== -1 || !Number.isFinite(face.nativeBoreDiameter) || !Number.isFinite(shape.r)
      || !(shape.r > epsilon) || Math.abs(face.nativeBoreDiameter! - 2 * shape.r) > epsilon) return EMPTY_BORES;
  }
  if (!axes.every(axis => [min[axis], max[axis]].every(end => [...planes.values()].some(plane => plane.axis === axis && plane.end === end)))) return EMPTY_BORES;
  const bores: Bore[] = [];
  for (const face of faces) {
    const wall = face.exact!;
    if (wall.kind !== 'cylinder') continue;
    const centre = frame.point(wall.c), axis = axial(frame.vector(wall.a));
    if (axis === undefined || !centre.every(Number.isFinite) || (bores.length && axis !== bores[0].axis)) return EMPTY_BORES;
    // Require both extreme, opposing planes to own native rims of this exact bore.
    const start = new Set<number>(), end = new Set<number>();
    for (const edge of edges) {
      const rim = edge.nativeCircle;
      if (!rim || !edge.faces.includes(face.index) || axial(frame.vector(rim.normal)) !== axis
        || !(Math.abs(rim.radius - wall.r) <= epsilon)) continue;
      const rimCentre = frame.point(rim.centre);
      if (!(radialDistance(rimCentre, centre, axis) <= epsilon)) continue;
      const cap = edge.faces.find(i => i !== face.index);
      const plane = cap === undefined ? undefined : planes.get(cap);
      if (cap === undefined || plane?.axis !== axis || !(Math.abs(rimCentre[axis] - plane.end) <= epsilon)) continue;
      (plane.end === min[axis] ? start : end).add(cap);
    }
    if (!start.size || !end.size) return EMPTY_BORES;
    bores.push({ axis, ends: [min[axis], max[axis]], centre, radius: wall.r,
      faces: new Set([face.index, ...start, ...end]), epsilon });
  }
  return bores;
}

/** A straight ray strictly inside the disk at both ends stays in the convex void.
 * The caller may retry the scene ray without this one part, not discard the shot. */
export function passesPlacedBore(body: BodyResult, face: number, origin: Readonly<Vec3>, direction: Readonly<Vec3>): boolean {
  let proof = cache.get(body);
  if (proof === undefined) {
    const frame = frameOf(body);
    proof = frame ? { frame, bores: readBores(body, frame) } : null;
    cache.set(body, proof);
  }
  if (!proof?.bores.length) return false;
  const o = proof.frame.point(origin), d = proof.frame.vector(direction);
  return proof.bores.some(({ axis, ends, centre, radius, faces, epsilon }) => {
    if (!faces.has(face) || !(Math.abs(d[axis]) >= 1e-6)) return false;
    return ends.every(end => {
      const t = (end - o[axis]) / d[axis];
      if (!Number.isFinite(t) || t < 0) return false;
      const p = axes.map(i => o[i] + t * d[i]);
      return radialDistance(p, centre, axis) < radius - epsilon;
    });
  });
}
