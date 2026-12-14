// Shared 27-neighbor spatial-hash vertex welder (layer 0 core utility).
// Replaces fragile single-cell Math.round quantization across mesh, brep, blend, and features
// so vertices straddling (k + 0.5) * tol by 1e-9 mm ALWAYS weld deterministically within exact Euclidean <= tol.
import type { Point } from '../types.js';

/**
 * Deterministic 3D spatial-hash index with 27-neighbor (`dx, dy, dz in {-1, 0, 1}`) lookup
 * and exact Euclidean `dist <= tolerance` matching.
 */
export class SpatialVertexIndex27 {
  readonly tolerance: number;
  private readonly tolSq: number;
  private readonly invCell: number;
  private readonly buckets = new Map<string, number[]>();
  private readonly points: Point[] = [];

  constructor(tolerance: number) {
    const safeTol = Number.isFinite(tolerance) && tolerance > 0 ? tolerance : 1e-6;
    this.tolerance = Math.max(safeTol, 1e-12);
    this.tolSq = this.tolerance * this.tolerance;
    this.invCell = 1 / this.tolerance;
  }

  get size(): number {
    return this.points.length;
  }

  getPoints(): Point[] {
    return this.points;
  }

  /** Returns the closest existing vertex index within `tolerance`, or `-1` if none exists. */
  find(x: number, y: number, z: number): number {
    const cx = Math.floor(x * this.invCell);
    const cy = Math.floor(y * this.invCell);
    const cz = Math.floor(z * this.invCell);
    let bestIdx = -1;
    let bestD2 = this.tolSq;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dz = -1; dz <= 1; dz++) {
          const bucket = this.buckets.get(`${cx + dx},${cy + dy},${cz + dz}`);
          if (!bucket) continue;
          for (let b = 0; b < bucket.length; b++) {
            const candIdx = bucket[b];
            const vp = this.points[candIdx];
            const ddx = x - vp[0];
            const ddy = y - vp[1];
            const ddz = z - vp[2];
            const d2 = ddx * ddx + ddy * ddy + ddz * ddz;
            if (d2 <= bestD2) {
              bestD2 = d2;
              bestIdx = candIdx;
            }
          }
        }
      }
    }
    return bestIdx;
  }

  findPoint(p: Point): number {
    return this.find(p[0], p[1], p[2]);
  }

  /** Returns existing welded vertex index within `tolerance`, or inserts `[x, y, z]` and returns its new index. */
  getOrInsert(x: number, y: number, z: number): number {
    const existing = this.find(x, y, z);
    if (existing >= 0) return existing;
    const idx = this.points.length;
    this.points.push([x, y, z]);
    const homeKey = `${Math.floor(x * this.invCell)},${Math.floor(y * this.invCell)},${Math.floor(z * this.invCell)}`;
    const bucket = this.buckets.get(homeKey);
    if (bucket) bucket.push(idx);
    else this.buckets.set(homeKey, [idx]);
    return idx;
  }

  getOrInsertPoint(p: Point): number {
    return this.getOrInsert(p[0], p[1], p[2]);
  }
}

/**
 * Welds a flat `[x0, y0, z0, x1, y1, z1, ...]` coordinate buffer within exact Euclidean `tolerance`
 * using a 27-neighbor spatial hash.
 */
export function weldPositions27(
  positions: ArrayLike<number>,
  tolerance: number,
): { readonly points: Point[]; readonly remap: Int32Array } {
  const n = Math.floor(positions.length / 3);
  const index = new SpatialVertexIndex27(tolerance);
  const remap = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    remap[i] = index.getOrInsert(positions[3 * i], positions[3 * i + 1], positions[3 * i + 2]);
  }
  return { points: index.getPoints(), remap };
}

/**
 * Welds an array of 3D `Point` tuples within exact Euclidean `tolerance` using a 27-neighbor spatial hash.
 */
export function weldPoints27(
  inputPoints: readonly Point[],
  tolerance: number,
): { readonly points: Point[]; readonly remap: Int32Array } {
  const index = new SpatialVertexIndex27(tolerance);
  const remap = new Int32Array(inputPoints.length);
  for (let i = 0; i < inputPoints.length; i++) {
    const p = inputPoints[i];
    remap[i] = index.getOrInsert(p[0], p[1], p[2]);
  }
  return { points: index.getPoints(), remap };
}
