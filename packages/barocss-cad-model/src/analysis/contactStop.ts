// Independent CAD-model adapter over `@barocss/physics` swept contact stop (#1186).
// Converts evaluated BodyResult meshes to cached ContactStopMeshes and extracts contacted face geometry for HUD/viewport highlight.
import {
  buildContactStopBvh,
  getCachedContactStopBvh,
  minDistanceBetweenBvhs,
  querySweptContact,
  type ContactStopBvh,
  type ContactStopMesh,
  type SweptContactHit,
} from '@barocss/physics/engineering';
import type { BodyResult } from '../engine/evaluate';
import type { Vec3 } from '../engine/mesh';

export type { ContactStopBvh, ContactStopMesh, SweptContactHit };
export { buildContactStopBvh, getCachedContactStopBvh, minDistanceBetweenBvhs, querySweptContact };

export interface BodyContactStopInput {
  /** Moving body (or bodies, for multi-body assembly instances). */
  readonly moving: BodyResult | readonly BodyResult[];
  /** Static obstacle bodies in the scene (excluding the moving body/bodies). */
  readonly obstacles: readonly BodyResult[];
  /** Starting world translation offset (mm) already applied to the moving body before this drag. */
  readonly startOffset?: readonly [number, number, number];
  /** Requested drag translation delta (mm) from startOffset. */
  readonly delta: readonly [number, number, number];
  /** Minimum Euclidean clearance margin (mm, >= 0). Default 0. */
  readonly clearanceMm?: number;
}

export interface ContactFaceHighlight {
  /** World-space triangles belonging to the contacted face (for translucent highlight fill). */
  readonly triangles: readonly [Vec3, Vec3, Vec3][];
  /** World-space boundary segments of the contacted face (perimeter without internal mesh diagonals). */
  readonly perimeter: readonly [Vec3, Vec3][];
}

export function bodyToContactStopMesh(body: BodyResult): ContactStopMesh {
  return {
    key: body.key,
    positions: body.mesh.positions,
    indices: body.mesh.indices,
    faceOfVertex: body.mesh.faceOfVertex,
    bounds: body.mesh.bounds,
  };
}

/** Query exact swept contact stop distance for one or more CAD bodies moving against static scene bodies. */
export function queryBodyContactStop(input: BodyContactStopInput): SweptContactHit {
  const movingBodies = Array.isArray(input.moving) ? input.moving : [input.moving];
  const moving = movingBodies.map(bodyToContactStopMesh);
  const obstacles = input.obstacles.map(bodyToContactStopMesh);
  return querySweptContact({
    moving,
    obstacles,
    startOffset: input.startOffset,
    delta: input.delta,
    clearanceMm: input.clearanceMm,
  });
}

function quantizeVertex(x: number, y: number, z: number): string {
  return `${Math.round(x * 1e4)},${Math.round(y * 1e4)},${Math.round(z * 1e4)}`;
}

/**
 * Extract world-space triangles and outer perimeter edges for a contacted display face on a body,
 * capped safely for responsive interactive rendering.
 */
export function extractContactFaceHighlight(
  body: BodyResult | undefined,
  faceIndex: number | null,
  maxTriangles = 256,
): ContactFaceHighlight | null {
  if (!body || faceIndex === null || faceIndex < 0) return null;
  const { positions, indices, faceOfVertex } = body.mesh;
  if (!faceOfVertex || indices.length < 3) return null;

  const triangles: [Vec3, Vec3, Vec3][] = [];
  const edgeCounts = new Map<string, { count: number; a: Vec3; b: Vec3 }>();

  for (let i = 0; i < indices.length; i += 3) {
    const i0 = indices[i];
    if (Math.trunc(faceOfVertex[i0]) !== faceIndex) continue;
    const i1 = indices[i + 1];
    const i2 = indices[i + 2];
    const p0: Vec3 = [positions[3 * i0], positions[3 * i0 + 1], positions[3 * i0 + 2]];
    const p1: Vec3 = [positions[3 * i1], positions[3 * i1 + 1], positions[3 * i1 + 2]];
    const p2: Vec3 = [positions[3 * i2], positions[3 * i2 + 1], positions[3 * i2 + 2]];
    triangles.push([p0, p1, p2]);

    const edges: [Vec3, Vec3][] = [[p0, p1], [p1, p2], [p2, p0]];
    for (const [a, b] of edges) {
      const ka = quantizeVertex(a[0], a[1], a[2]);
      const kb = quantizeVertex(b[0], b[1], b[2]);
      const key = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
      const existing = edgeCounts.get(key);
      if (existing) existing.count++;
      else edgeCounts.set(key, { count: 1, a, b });
    }

    if (triangles.length >= maxTriangles) break;
  }

  if (triangles.length === 0) return null;
  const perimeter: [Vec3, Vec3][] = [];
  for (const entry of edgeCounts.values()) {
    if (entry.count === 1) perimeter.push([entry.a, entry.b]);
  }
  return { triangles, perimeter };
}
