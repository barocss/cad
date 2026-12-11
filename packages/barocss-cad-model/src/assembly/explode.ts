// The exploded view of an assembly: each part instance pushed out from the middle of everything along
// the line from it to its own middle (straight up when it sits in the middle), by `k` times that
// distance — for display only: the parts, their placements and their mates stay as they are.
// #1540 adds custom per-instance axis/distance overrides and 3D exploded trail segments.
import type { BodyResult } from '../engine/evaluate';
import { withoutNativeFaces, type DisplayMesh, type Vec3 } from '../engine/mesh';
import { boundsOf } from '../engine/bounds';

export interface ExplodeAxisOverride {
  readonly instanceId: string;
  readonly axis: Vec3;
  readonly distanceMM: number;
  /** Optional 1-based stage multiplier (default 1) for multi-step assembly manuals. */
  readonly stage?: number;
}

export interface ExplodeTrailLine {
  readonly instanceId: string;
  readonly from: Vec3;
  readonly to: Vec3;
  readonly lengthMM: number;
}

/** The middle of the bodies' box. */
function centre(bs: readonly BodyResult[]): Vec3 { const { min, max } = boundsOf(bs); return [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2]; }

/** Each instance's display offset (mm). */
export function explodeOffsets(part: readonly BodyResult[], instances: readonly { id: string; bodies: readonly BodyResult[] }[], k: number): Map<string, Vec3> {
  const all = [...part, ...instances.flatMap(i => i.bodies)], out = new Map<string, Vec3>();
  if (!all.length || !(k > 0)) return out;
  const { min: lo, max: hi } = boundsOf(all), C: Vec3 = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2], size = Math.max(1, hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
  for (const inst of instances) {
    if (!inst.bodies.length) continue;
    const c = centre(inst.bodies), d = [c[0] - C[0], c[1] - C[1], c[2] - C[2]], l = Math.hypot(d[0], d[1], d[2]);
    out.set(inst.id, l > 1e-6 * size ? d.map(v => v * k) as Vec3 : [0, 0, size * 0.5 * k]);
  }
  return out;
}

/**
 * Computes per-instance explode offsets combining radial `explodeOffsets` with optional
 * explicit per-instance axis/distance overrides (scaled by `k` and optional `stage`).
 */
export function explodeStepOffsets(
  part: readonly BodyResult[],
  instances: readonly { id: string; bodies: readonly BodyResult[] }[],
  k: number,
  overrides: readonly ExplodeAxisOverride[] = [],
): Map<string, Vec3> {
  const out = explodeOffsets(part, instances, k);
  if (!(k > 0) || !overrides.length) return out;
  const present = new Set(instances.filter(i => i.bodies.length > 0).map(i => i.id));
  for (const ov of overrides) {
    if (!present.has(ov.instanceId)) continue;
    const l = Math.hypot(ov.axis[0], ov.axis[1], ov.axis[2]);
    if (!(l > 1e-9)) continue;
    const stage = ov.stage !== undefined && ov.stage > 0 ? ov.stage : 1;
    const dist = ov.distanceMM * k * stage;
    out.set(ov.instanceId, [(ov.axis[0] / l) * dist, (ov.axis[1] / l) * dist, (ov.axis[2] / l) * dist]);
  }
  return out;
}

/**
 * Generates 3D exploded trail line segments from each instance's assembled center to its exploded center.
 */
export function explodeTrailLines(
  instances: readonly { id: string; bodies: readonly BodyResult[] }[],
  offsets: ReadonlyMap<string, Vec3>,
): ExplodeTrailLine[] {
  const trails: ExplodeTrailLine[] = [];
  for (const inst of instances) {
    if (!inst.bodies.length) continue;
    const d = offsets.get(inst.id);
    if (!d) continue;
    const lengthMM = Math.hypot(d[0], d[1], d[2]);
    if (!(lengthMM > 1e-6)) continue;
    const from = centre(inst.bodies);
    const to: Vec3 = [from[0] + d[0], from[1] + d[1], from[2] + d[2]];
    trails.push({ instanceId: inst.id, from, to, lengthMM });
  }
  return trails;
}

/** A body's display mesh moved by `d` (a copy; its faces and edges keep their indices). */
export function movedBody(b: BodyResult, d: Vec3): BodyResult {
  const m = b.mesh, P = new Float32Array(m.positions), L = new Float32Array(m.edgeLines);
  for (let i = 0; i < P.length; i++) P[i] += d[i % 3];
  for (let i = 0; i < L.length; i++) L[i] += d[i % 3];
  const add = (p: readonly number[]): Vec3 => [p[0] + d[0], p[1] + d[1], p[2] + d[2]];
  const edges = m.edges.map(edge => ({ ...edge, a: add(edge.a), b: add(edge.b),
    ...(edge.nativeCircle ? { nativeCircle: { ...edge.nativeCircle, centre: add(edge.nativeCircle.centre) } } : {}) }));
  const mesh: DisplayMesh = { ...m, positions: P, edgeLines: L, faces: m.faces.map(f => ({ ...withoutNativeFaces(f), centroid: add(f.centroid) })), edges, bounds: { min: add(m.bounds.min), max: add(m.bounds.max) } };
  return { ...b, mesh, ...(b.centroid ? { centroid: add(b.centroid) } : {}) };
}
