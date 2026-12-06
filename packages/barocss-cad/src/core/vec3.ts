// Canonical 3D vector, AABB, ray & linear-algebra primitives shared across @barocss/cad
// (single authoritative implementation for B-rep, analysis, CAM, metrology, ergonomics & document layers).
import type { Point } from '../types.js';

/** Readonly 3D vector / point tuple `[x, y, z]` (millimetres unless otherwise noted). */
export type Vec3 = readonly [number, number, number];

/** Readonly 2D vector / point tuple `[x, y]`. */
export type Vec2 = readonly [number, number];

/** Canonical axis-aligned 3D bounding box in millimetres. */
export interface Aabb3 {
  readonly minMM: Vec3;
  readonly maxMM: Vec3;
}

/** Right-handed 3D orthonormal frame `{ u, v, n }` with unit axis `n`. */
export interface OrthonormalBasis3 {
  readonly u: Vec3;
  readonly v: Vec3;
  readonly n: Vec3;
}

type V = readonly number[];

// ---------------------------------------------------------------------------
// Core B-rep Vector Helpers (preserved verbatim for existing B-rep callers)
// ---------------------------------------------------------------------------

export const add = (a: V, b: V): Point => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a: V, b: V): Point => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale = (a: V, k: number): Point => [a[0] * k, a[1] * k, a[2] * k];
export const dot = (a: V, b: V): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: V, b: V): Point => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
export const len = (a: V): number => Math.hypot(a[0], a[1], a[2]);
/** a / |a| (a zero vector stays zero). */
export const unit = (a: V): Point => {
  const l = len(a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
/** |a − b|. */
export const dist = (a: V, b: V): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
export const lerp = (a: V, b: V, t: number): Point => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];

// ---------------------------------------------------------------------------
// Canonical 3D Analysis & Geometry Helpers
// ---------------------------------------------------------------------------

export const add3 = add;
export const sub3 = sub;
export const scale3 = scale;
export const dot3 = dot;
export const cross3 = cross;
export const len3 = len;
export const dist3 = dist;
export const lerp3 = lerp;

/**
 * Normalizes a 3D vector to unit length, returning `fallback` (default `[0, 0, 1]`)
 * when `|v| <= eps`.
 */
export function norm3(v: V, fallback: Point = [0, 0, 1], eps = 1e-12): Point {
  const l = Math.hypot(v[0], v[1], v[2]);
  return l > eps ? [v[0] / l, v[1] / l, v[2] / l] : [fallback[0], fallback[1], fallback[2]];
}

export function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export function roundTo(v: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(v * factor) / factor;
}

/** Unsigned angle in degrees between two 3D vectors in `[0, 180]`. */
export function angleBetweenDeg(a: V, b: V): number {
  return (Math.acos(clamp(dot3(norm3(a), norm3(b)), -1, 1)) * 180) / Math.PI;
}

/** Constructs a right-handed orthonormal frame `{ u, v, n }` from an arbitrary 3D axis. */
export function orthonormalBasis3(axisRaw: V): OrthonormalBasis3 {
  const n = norm3(axisRaw);
  const ref: Vec3 = Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const u = norm3(cross3(ref, n));
  const v = norm3(cross3(n, u));
  return { u, v, n };
}

/** Exact minimum Euclidean distance from point `p` to 3D line segment `a -> b`. */
export function pointToSegmentDistance3(p: V, a: V, b: V): number {
  const ab = sub3(b, a);
  const ab2 = dot3(ab, ab);
  const t = ab2 > 1e-10 ? clamp(dot3(sub3(p, a), ab) / ab2, 0, 1) : 0;
  return dist3(p, add3(a, scale3(ab, t)));
}

/** Unsigned minimum Euclidean distance (`>= 0`) from point `p` to AABB `[bMin, bMax]`. */
export function pointToAabbDistance(p: V, bMin: V, bMax: V): number {
  const dx = Math.max(bMin[0] - p[0], 0, p[0] - bMax[0]);
  const dy = Math.max(bMin[1] - p[1], 0, p[1] - bMax[1]);
  const dz = Math.max(bMin[2] - p[2], 0, p[2] - bMax[2]);
  return Math.hypot(dx, dy, dz);
}

/** Unsigned minimum Euclidean distance (`>= 0`) from point `p` to `Aabb3`. */
export function pointToAabbDistanceMM(p: V, box: Aabb3): number {
  return pointToAabbDistance(p, box.minMM, box.maxMM);
}

/** Signed distance from point `p` to AABB `[bMin, bMax]` (negative depth when inside box). */
export function signedPointToAabbDistance(p: V, bMin: V, bMax: V): number {
  const dx = Math.max(0, bMin[0] - p[0], p[0] - bMax[0]);
  const dy = Math.max(0, bMin[1] - p[1], p[1] - bMax[1]);
  const dz = Math.max(0, bMin[2] - p[2], p[2] - bMax[2]);
  if (dx === 0 && dy === 0 && dz === 0) {
    return -Math.min(
      p[0] - bMin[0],
      bMax[0] - p[0],
      p[1] - bMin[1],
      bMax[1] - p[1],
      p[2] - bMin[2],
      bMax[2] - p[2],
    );
  }
  return Math.hypot(dx, dy, dz);
}

/** Unsigned minimum Euclidean distance (`>= 0`) between two AABBs. */
export function aabbDistance(aMin: V, aMax: V, bMin: V, bMax: V): number {
  const dx = Math.max(aMin[0] - bMax[0], bMin[0] - aMax[0], 0);
  const dy = Math.max(aMin[1] - bMax[1], bMin[1] - aMax[1], 0);
  const dz = Math.max(aMin[2] - bMax[2], bMin[2] - aMax[2], 0);
  return Math.hypot(dx, dy, dz);
}

/** Unsigned minimum Euclidean distance (`>= 0`) between two `Aabb3` boxes. */
export function aabbDistanceMM(a: Aabb3, b: Aabb3): number {
  return aabbDistance(a.minMM, a.maxMM, b.minMM, b.maxMM);
}

/** Signed distance between two AABBs (negative minimum overlap penetration depth when intersecting). */
export function signedAabbDistance(aMin: V, aMax: V, bMin: V, bMax: V): number {
  const dx = Math.max(0, aMin[0] - bMax[0], bMin[0] - aMax[0]);
  const dy = Math.max(0, aMin[1] - bMax[1], bMin[1] - aMax[1]);
  const dz = Math.max(0, aMin[2] - bMax[2], bMin[2] - aMax[2]);
  if (dx === 0 && dy === 0 && dz === 0) {
    const ox = Math.min(aMax[0], bMax[0]) - Math.max(aMin[0], bMin[0]);
    const oy = Math.min(aMax[1], bMax[1]) - Math.max(aMin[1], bMin[1]);
    const oz = Math.min(aMax[2], bMax[2]) - Math.max(aMin[2], bMin[2]);
    return -Math.min(ox, oy, oz);
  }
  return Math.hypot(dx, dy, dz);
}

/** Sampled minimum Euclidean distance from line segment `a -> b` to `Aabb3`. */
export function segmentToAabbDistanceMM(a: V, b: V, box: Aabb3, samples = 8): number {
  let minD = Number.POSITIVE_INFINITY;
  for (let i = 0; i <= samples; i++) {
    const d = pointToAabbDistanceMM(lerp3(a, b, i / samples), box);
    if (d < minD) minD = d;
    if (minD <= 0) return 0;
  }
  return minD;
}

/** Exact Kay-Kajiya slab ray-AABB intersection returning entry distance in `[0, maxDist]` or `null`. */
export function rayIntersectAabb(
  origin: V,
  dir: V,
  maxDist: number,
  bMin: V,
  bMax: V,
): number | null {
  let tmin = 0;
  let tmax = maxDist;
  for (let axis = 0; axis < 3; axis++) {
    const d = dir[axis];
    const o = origin[axis];
    if (Math.abs(d) < 1e-10) {
      if (o < bMin[axis] || o > bMax[axis]) return null;
    } else {
      const inv = 1 / d;
      let t1 = (bMin[axis] - o) * inv;
      let t2 = (bMax[axis] - o) * inv;
      if (t1 > t2) {
        const tmp = t1;
        t1 = t2;
        t2 = tmp;
      }
      tmin = Math.max(tmin, t1);
      tmax = Math.min(tmax, t2);
      if (tmin > tmax) return null;
    }
  }
  return tmin >= 0 && tmin <= maxDist ? tmin : null;
}

/** Exact Kay-Kajiya slab ray-AABB intersection against an `Aabb3`. */
export function rayIntersectAabbMM(
  origin: V,
  dir: V,
  maxDist: number,
  box: Aabb3,
): number | null {
  return rayIntersectAabb(origin, dir, maxDist, box.minMM, box.maxMM);
}

/** Symmetric N×N Jacobi eigensolver returning eigenvalues sorted descending. */
export function symmetricEigenvaluesDesc(matrix: readonly (readonly number[])[], maxSweeps = 25): number[] {
  const n = matrix.length;
  const A = matrix.map((r) => [...r]);
  for (let sweep = 0; sweep < maxSweeps; sweep++) {
    for (let p = 0; p < n; p++) {
      for (let q = p + 1; q < n; q++) {
        const apq = A[p][q];
        if (Math.abs(apq) < 1e-13) continue;
        const tau = (A[q][q] - A[p][p]) / (2 * apq);
        const t = Math.sign(tau || 1) / (Math.abs(tau) + Math.sqrt(1 + tau * tau));
        const c = 1 / Math.sqrt(1 + t * t);
        const s = t * c;
        A[p][p] -= t * apq;
        A[q][q] += t * apq;
        A[p][q] = 0;
        A[q][p] = 0;
        for (let r = 0; r < n; r++) {
          if (r === p || r === q) continue;
          const arp = A[r][p];
          const arq = A[r][q];
          A[r][p] = c * arp - s * arq;
          A[p][r] = A[r][p];
          A[r][q] = s * arp + c * arq;
          A[q][r] = A[r][q];
        }
      }
    }
  }
  return Array.from({ length: n }, (_, i) => A[i][i]).sort((a, b) => b - a);
}
