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

type V = ArrayLike<number>;

// ---------------------------------------------------------------------------
// Core B-rep Vector Helpers (preserved verbatim for existing B-rep callers)
// ---------------------------------------------------------------------------

export const add = (a: V, b: V): Point => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a: V, b: V): Point => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale = (a: V, k: number): Point => [a[0] * k, a[1] * k, a[2] * k];
export const div3 = (a: V, k: number): Point => [a[0] / k, a[1] / k, a[2] / k];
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
/** unit(a × b) without redundant call nesting. */
export const unitCross = (a: V, b: V): Point => unit(cross(a, b));
/** −a. */
export const neg = (a: V): Point => [-a[0], -a[1], -a[2]];
/** unit(a − b) without intermediate array allocation. */
export const dir3 = (a: V, b: V): Point => {
  const dx = a[0] - b[0], dy = a[1] - b[1], dz = a[2] - b[2];
  const l = Math.hypot(dx, dy, dz) || 1;
  return [dx / l, dy / l, dz / l];
};
/** |a − b|. */
export const dist = (a: V, b: V): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
/** a + b * k without intermediate array allocation. */
export const addScaled = (a: V, b: V, k: number): Point => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
/** a − b * k without intermediate array allocation. */
export const subScaled = (a: V, b: V, k: number): Point => [a[0] - b[0] * k, a[1] - b[1] * k, a[2] - b[2] * k];
/** (a − b) · c without intermediate array allocation. */
export const dotSub = (a: V, b: V, c: V): number => (a[0] - b[0]) * c[0] + (a[1] - b[1]) * c[1] + (a[2] - b[2]) * c[2];
/** (b − a) × (c − a) without intermediate array allocations. */
export const triCross = (a: V, b: V, c: V): Point => {
  const bx = b[0] - a[0], by = b[1] - a[1], bz = b[2] - a[2];
  const cx = c[0] - a[0], cy = c[1] - a[1], cz = c[2] - a[2];
  return [by * cz - bz * cy, bz * cx - bx * cz, bx * cy - by * cx];
};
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

/** Exact analytical minimum Euclidean distance from line segment `a -> b` to `Aabb3` in O(1). */
export function segmentToAabbDistanceMM(a: V, b: V, box: Aabb3, _samples = 8): number {
  const d0 = b[0] - a[0];
  const d1 = b[1] - a[1];
  const d2 = b[2] - a[2];
  const d: readonly [number, number, number] = [d0, d1, d2];

  // Fast slab intersection check: if segment intersects AABB, exact distance is 0.
  let tEnter = 0;
  let tExit = 1;
  let intersects = true;
  for (let k = 0; k < 3; k++) {
    if (Math.abs(d[k]) < 1e-12) {
      if (a[k] < box.minMM[k] || a[k] > box.maxMM[k]) {
        intersects = false;
        break;
      }
    } else {
      const inv = 1 / d[k];
      let tn = (box.minMM[k] - a[k]) * inv;
      let tf = (box.maxMM[k] - a[k]) * inv;
      if (tn > tf) {
        const tmp = tn;
        tn = tf;
        tf = tmp;
      }
      if (tn > tEnter) tEnter = tn;
      if (tf < tExit) tExit = tf;
      if (tEnter > tExit) {
        intersects = false;
        break;
      }
    }
  }
  if (intersects) return 0;

  // F(t) = sum_k dist_k(a_k + t*d_k, [min_k, max_k])^2 is convex piecewise-quadratic on [0, 1]
  // with at most 6 breakpoints where the segment crosses a box face plane.
  const breaks: number[] = [0, 1];
  for (let k = 0; k < 3; k++) {
    if (Math.abs(d[k]) < 1e-12) continue;
    const tMin = (box.minMM[k] - a[k]) / d[k];
    const tMax = (box.maxMM[k] - a[k]) / d[k];
    if (tMin > 0 && tMin < 1) breaks.push(tMin);
    if (tMax > 0 && tMax < 1) breaks.push(tMax);
  }
  breaks.sort((u, v) => u - v);

  const evalDistSq = (t: number): number => {
    let s = 0;
    for (let k = 0; k < 3; k++) {
      const pk = a[k] + t * d[k];
      const delta = pk < box.minMM[k] ? box.minMM[k] - pk : pk > box.maxMM[k] ? pk - box.maxMM[k] : 0;
      s += delta * delta;
    }
    return s;
  };

  let minSq = Math.min(evalDistSq(0), evalDistSq(1));
  for (let i = 0; i < breaks.length - 1; i++) {
    const t0 = breaks[i];
    const t1 = breaks[i + 1];
    if (t1 - t0 < 1e-12) continue;
    const tMid = 0.5 * (t0 + t1);
    let A = 0;
    let B = 0;
    for (let k = 0; k < 3; k++) {
      const pMid = a[k] + tMid * d[k];
      if (pMid < box.minMM[k]) {
        A += d[k] * d[k];
        B += 2 * d[k] * (a[k] - box.minMM[k]);
      } else if (pMid > box.maxMM[k]) {
        A += d[k] * d[k];
        B += 2 * d[k] * (a[k] - box.maxMM[k]);
      }
    }
    const tStar = A > 1e-15 ? clamp(-B / (2 * A), t0, t1) : t0;
    const dSq = evalDistSq(tStar);
    if (dSq < minSq) minSq = dSq;
  }
  return Math.sqrt(Math.max(0, minSq));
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

// ---------------------------------------------------------------------------
// Layer-0 SSOT: 2D Vector / Polygon & Dense Linear Algebra Helpers (#5338)
// ---------------------------------------------------------------------------

export const midpoint3 = (a: V, b: V): Point => [
  0.5 * (a[0] + b[0]),
  0.5 * (a[1] + b[1]),
  0.5 * (a[2] + b[2]),
];

export const samePoint3 = (a: V, b: V, tol: number): boolean => dist(a, b) <= tol;

/** True when `v` is a 3-element array of finite numbers. */
export const isFinitePoint3 = (v: unknown): v is Point =>
  Array.isArray(v) && v.length === 3
  && typeof v[0] === 'number' && Number.isFinite(v[0])
  && typeof v[1] === 'number' && Number.isFinite(v[1])
  && typeof v[2] === 'number' && Number.isFinite(v[2]);

/** Scalar triple product `a · (b × c)` (3×3 determinant). */
export const det3 = (a: V, b: V, c: V): number =>
  a[0] * (b[1] * c[2] - b[2] * c[1])
  - a[1] * (b[0] * c[2] - b[2] * c[0])
  + a[2] * (b[0] * c[1] - b[1] * c[0]);

/** Row-major 3×3 matrix-vector product `m · v`. */
export const mulMat3Vec = (m: ArrayLike<number>, v: V): Point => [
  m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
  m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
  m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
];

/** Expand mutable 3D `[min, max]` bounds in place to include `p`. */
export function expandAabb3(min: Point, max: Point, p: V): void {
  if (p[0] < min[0]) min[0] = p[0];
  if (p[0] > max[0]) max[0] = p[0];
  if (p[1] < min[1]) min[1] = p[1];
  if (p[1] > max[1]) max[1] = p[1];
  if (p[2] < min[2]) min[2] = p[2];
  if (p[2] > max[2]) max[2] = p[2];
}

/** Compute tight 3D `{ min, max }` AABB over an iterable of 3D points. */
export function aabb3OfPoints(pts: Iterable<V>): { min: Point; max: Point } {
  const min: Point = [Infinity, Infinity, Infinity];
  const max: Point = [-Infinity, -Infinity, -Infinity];
  for (const p of pts) expandAabb3(min, max, p);
  return { min, max };
}

/** 2D vector scaling `[v[0] * k, v[1] * k]`. */
export const scale2 = (v: readonly [number, number], k: number): [number, number] => [v[0] * k, v[1] * k];

/** Squared Euclidean length of 3D vector `a` (`a · a`). */
export const lenSq = (a: V): number => a[0] * a[0] + a[1] * a[1] + a[2] * a[2];

/** Component of `v` orthogonal to unit vector `n` (`v - n * (v · n)`). */
export const reject3 = (v: V, n: V): Point => subScaled(v, n, dot(v, n));

/** Shallow copy of a 3D point/vector tuple `[p[0], p[1], p[2]]`. */
export const clone3 = (p: V): Point => [p[0], p[1], p[2]];

/** 2D fused add-scale `[a[0] + b[0] * s, a[1] + b[1] * s]`. */
export const addScaled2 = (a: ArrayLike<number>, b: ArrayLike<number>, s: number): [number, number] =>
  [a[0] + b[0] * s, a[1] + b[1] * s];

/** 2D linear interpolation `a + (b - a) * t`. */
export const lerp2 = (a: ArrayLike<number>, b: ArrayLike<number>, t: number): [number, number] =>
  [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];

/** Construct a 2D line segment `{ kind: 'line', a, b }`. */
export const lineSeg2 = <T>(a: T, b: T): { readonly kind: 'line'; readonly a: T; readonly b: T } =>
  ({ kind: 'line', a, b });

/** Construct a 2D profile line segment `{ kind: 'line', start, end }`. */
export const profileLine2 = <T>(start: T, end: T): { readonly kind: 'line'; readonly start: T; readonly end: T } =>
  ({ kind: 'line', start, end });

export const dot2 = (a: V, b: V): number => a[0] * b[0] + a[1] * b[1];
export const cross2 = (a: V, b: V): number => a[0] * b[1] - a[1] * b[0];
export const dist2 = (a: V, b: V): number => Math.hypot(a[0] - b[0], a[1] - b[1]);
export const add2 = (a: V, b: V): [number, number] => [a[0] + b[0], a[1] + b[1]];
export const sub2 = (a: V, b: V): [number, number] => [a[0] - b[0], a[1] - b[1]];
export const len2 = (a: V): number => Math.hypot(a[0], a[1]);
export const unit2 = (a: V): [number, number] => {
  const l = Math.hypot(a[0], a[1]) || 1;
  return [a[0] / l, a[1] / l];
};

/** Wrap angle (radians) into `(-π, π]`. */
export function wrapPi(angle: number): number {
  let a = angle;
  while (a <= -Math.PI) a += 2 * Math.PI;
  while (a > Math.PI) a -= 2 * Math.PI;
  return a;
}

/** Right-handed orthonormal basis `[e1, e2, n]` with exact cardinal fast paths for axis-aligned pulls. */
export function cardinalOrthonormalBasis(d: V): readonly [Point, Point, Point] {
  const n = unit(d);
  if (Math.abs(n[2] - 1) <= 1e-12) return [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  if (Math.abs(n[2] + 1) <= 1e-12) return [[1, 0, 0], [0, -1, 0], [0, 0, -1]];
  if (Math.abs(n[0] - 1) <= 1e-12) return [[0, 1, 0], [0, 0, 1], [1, 0, 0]];
  if (Math.abs(n[0] + 1) <= 1e-12) return [[0, 1, 0], [0, 0, -1], [-1, 0, 0]];
  if (Math.abs(n[1] - 1) <= 1e-12) return [[0, 0, 1], [1, 0, 0], [0, 1, 0]];
  if (Math.abs(n[1] + 1) <= 1e-12) return [[0, 0, 1], [-1, 0, 0], [0, -1, 0]];
  const ref: Point = Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const e1 = unit(cross(ref, n));
  return [e1, cross(n, e1), n];
}

/** Origin-shifted shoelace signed area of a 2D polygon (`> 0` CCW, `< 0` CW). */
export function signedArea2D(pts: readonly Vec2[]): number {
  if (pts.length < 3) return 0;
  const x0 = pts[0][0];
  const y0 = pts[0][1];
  let area2 = 0;
  for (let i = 1; i + 1 < pts.length; i++) {
    area2 += (pts[i][0] - x0) * (pts[i + 1][1] - y0) - (pts[i + 1][0] - x0) * (pts[i][1] - y0);
  }
  return area2 * 0.5;
}

/** Ray-casting point-in-polygon test in 2D. */
export function pointInPolygon2D(p: Vec2, ring: readonly Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];
    if ((yi > p[1]) !== (yj > p[1]) && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

/** Minimum squared Euclidean distance from 2D point `p` to the boundary segments of closed polygon `poly`. */
export function minDistSqToPolygon2D(p: Vec2, poly: readonly Vec2[]): number {
  let best = Infinity;
  const px = p[0], py = p[1];
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const ax = poly[j][0], ay = poly[j][1];
    const dx = poly[i][0] - ax, dy = poly[i][1] - ay;
    const l2 = dx * dx + dy * dy;
    const t = l2 > 1e-24 ? clamp(((px - ax) * dx + (py - ay) * dy) / l2, 0, 1) : 0;
    const ex = px - (ax + dx * t), ey = py - (ay + dy * t);
    const d2 = ex * ex + ey * ey;
    if (d2 < best) best = d2;
  }
  return best;
}

/** Exact 3×3 linear solver `rows · x = b` via Cramer's rule, or `null` when `|det| < eps`. */
export function solve3(
  rows: readonly [V, V, V] | readonly V[],
  b: readonly [number, number, number] | readonly number[],
  eps = 1e-12,
): Point | null {
  const c0 = cross(rows[1], rows[2]);
  const det = dot(rows[0], c0);
  if (!(Math.abs(det) >= eps)) return null;
  const c1 = cross(rows[2], rows[0]);
  const c2 = cross(rows[0], rows[1]);
  const inv = 1 / det;
  const x = (c0[0] * b[0] + c1[0] * b[1] + c2[0] * b[2]) * inv;
  const y = (c0[1] * b[0] + c1[1] * b[1] + c2[1] * b[2]) * inv;
  const z = (c0[2] * b[0] + c1[2] * b[1] + c2[2] * b[2]) * inv;
  return Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z) ? [x, y, z] : null;
}

/**
 * Dense N×N multi-RHS Gaussian elimination with partial pivoting (`A X = B`).
 * Returns `null` when any input/intermediate/solution entry is non-finite or a pivot falls below `eps`.
 */
export function solveDenseLinearMulti(
  A: readonly (readonly number[])[],
  B: readonly (readonly number[])[],
  eps = 1e-14,
): number[][] | null {
  const n = A.length;
  if (n === 0) return [];
  const cols = B[0]?.length ?? 0;
  const a: number[][] = new Array(n);
  const b: number[][] = new Array(n);
  for (let i = 0; i < n; i++) {
    const ar = A[i];
    const br = B[i];
    if (!ar || !br || ar.length < n || br.length < cols) return null;
    const ra = new Array<number>(n);
    for (let j = 0; j < n; j++) {
      if (!Number.isFinite(ar[j])) return null;
      ra[j] = ar[j];
    }
    const rb = new Array<number>(cols);
    for (let j = 0; j < cols; j++) {
      if (!Number.isFinite(br[j])) return null;
      rb[j] = br[j];
    }
    a[i] = ra;
    b[i] = rb;
  }
  for (let k = 0; k < n; k++) {
    let p = k;
    let best = Math.abs(a[k][k]);
    for (let i = k + 1; i < n; i++) {
      const v = Math.abs(a[i][k]);
      if (!Number.isFinite(v)) return null;
      if (v > best) {
        best = v;
        p = i;
      }
    }
    if (!Number.isFinite(best) || (eps > 0 && !(best >= eps))) return null;
    if (p !== k) {
      const ta = a[k]; a[k] = a[p]; a[p] = ta;
      const tb = b[k]; b[k] = b[p]; b[p] = tb;
    }
    const diag = a[k][k];
    if (!Number.isFinite(diag) || diag === 0) return null;
    for (let i = k + 1; i < n; i++) {
      const f = a[i][k] / diag;
      if (f === 0) continue;
      if (!Number.isFinite(f)) return null;
      for (let j = k; j < n; j++) a[i][j] -= f * a[k][j];
      for (let j = 0; j < cols; j++) b[i][j] -= f * b[k][j];
    }
  }
  const x = Array.from({ length: n }, () => new Array<number>(cols).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    const diag = a[i][i];
    if (!Number.isFinite(diag) || diag === 0) return null;
    for (let j = 0; j < cols; j++) {
      let s = b[i][j];
      for (let q = i + 1; q < n; q++) s -= a[i][q] * x[q][j];
      const v = s / diag;
      if (!Number.isFinite(v)) return null;
      x[i][j] = v;
    }
  }
  return x;
}

/** Dense N×N single-RHS Gaussian elimination with partial pivoting (`A x = b`), or `null` when singular. */
export function solveDenseLinear(
  A: readonly (readonly number[])[],
  b: readonly number[],
  eps = 1e-14,
): number[] | null {
  const res = solveDenseLinearMulti(A, b.map(v => [v]), eps);
  return res ? res.map(r => r[0]) : null;
}

/** Flat row-major N×N Gaussian elimination with partial pivoting (`A x = b`). */
export function solveFlatLinear(
  A: ArrayLike<number>,
  b: ArrayLike<number>,
  n: number,
  eps = 1e-18,
): Float64Array {
  const M = new Float64Array(n * n);
  const rhs = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    rhs[i] = b[i];
    for (let j = 0; j < n; j++) M[i * n + j] = A[i * n + j];
  }
  for (let col = 0; col < n; col++) {
    let pivot = col;
    let maxVal = Math.abs(M[col * n + col]);
    for (let row = col + 1; row < n; row++) {
      const v = Math.abs(M[row * n + col]);
      if (v > maxVal) {
        maxVal = v;
        pivot = row;
      }
    }
    if (pivot !== col) {
      for (let j = col; j < n; j++) {
        const tmp = M[col * n + j];
        M[col * n + j] = M[pivot * n + j];
        M[pivot * n + j] = tmp;
      }
      const rt = rhs[col];
      rhs[col] = rhs[pivot];
      rhs[pivot] = rt;
    }
    const diag = M[col * n + col];
    if (!Number.isFinite(diag) || !(Math.abs(diag) > eps)) continue;
    for (let row = col + 1; row < n; row++) {
      const f = M[row * n + col] / diag;
      if (f === 0 || !Number.isFinite(f)) continue;
      for (let j = col + 1; j < n; j++) M[row * n + j] -= f * M[col * n + j];
      rhs[row] -= f * rhs[col];
    }
  }
  const x = new Float64Array(n);
  for (let i = n - 1; i >= 0; i--) {
    let s = rhs[i];
    for (let j = i + 1; j < n; j++) s -= M[i * n + j] * x[j];
    const diag = M[i * n + i];
    const v = Number.isFinite(diag) && Math.abs(diag) > eps ? s / diag : 0;
    x[i] = Number.isFinite(v) ? v : 0;
  }
  return x;
}
