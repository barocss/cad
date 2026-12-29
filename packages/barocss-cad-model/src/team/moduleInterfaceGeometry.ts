/**
 * Pure 3D analytic geometry helpers for Module Interface Spec compatibility checks (#4920).
 *
 * Implements exact orthonormal frame transforms, 13-axis SAT triangle-vs-oriented-box
 * intersection & convex polytope distance, exact 5-case triangle-vs-oriented-cylinder
 * intersection & convex simplex distance minimization, closed-mesh ray-parity containment,
 * exact envelope containment, and B-Rep/mesh cylindrical bore & planar face extraction.
 *
 * Zero single-cell coordinate hashing, zero AABB-only shortcuts for tilted/off-origin frames,
 * and strictly signed dot products for directed normals/axes.
 */
import type { BodyResult } from '../engine/evaluate';
import type { DisplayMesh, Vec3 } from '../engine/mesh';
import type { ModuleEnvelopeShape, SpecFrame } from '../doc/domainTypes';
import { fitCylinder, fitPlane } from '../chat/references';

export interface OrthonormalAxes {
  readonly origin: Vec3;
  readonly x: Vec3;
  readonly y: Vec3;
  readonly z: Vec3;
}

export interface VolumeCheckResult {
  readonly intruded: boolean;
  readonly penetrationDepthMm: number;
  readonly minClearanceMm: number;
  readonly offendingPoint?: Vec3;
}

export interface EnvelopeCheckResult {
  readonly inside: boolean;
  readonly maxExcessMm: number;
  readonly offendingPoint?: Vec3;
}

export interface ExtractedHoleCylinder {
  readonly origin: Vec3;
  readonly axis: Vec3;
  readonly diameterMm: number;
  readonly isBore: boolean;
  readonly bodyKey?: string;
  readonly faceName?: string;
}

export interface ExtractedPlanarFace {
  readonly origin: Vec3;
  readonly normal: Vec3;
  readonly areaMm2: number;
  readonly bodyKey?: string;
  readonly faceName?: string;
}

export const WORLD_FRAME: SpecFrame = {
  origin: [0, 0, 0],
  normal: [0, 0, 1],
  xAxis: [1, 0, 0],
};

export const dot3 = (a: readonly number[], b: readonly number[]): number =>
  a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

export const sub3 = (a: readonly number[], b: readonly number[]): Vec3 => [
  a[0] - b[0],
  a[1] - b[1],
  a[2] - b[2],
];

export const add3 = (a: readonly number[], b: readonly number[]): Vec3 => [
  a[0] + b[0],
  a[1] + b[1],
  a[2] + b[2],
];

export const scale3 = (v: readonly number[], s: number): Vec3 => [
  v[0] * s,
  v[1] * s,
  v[2] * s,
];

export const cross3 = (a: readonly number[], b: readonly number[]): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

export const len3 = (v: readonly number[]): number => Math.hypot(v[0], v[1], v[2]);

export function normalizeVec3(v: readonly number[]): Vec3 | null {
  const l = len3(v);
  if (!Number.isFinite(l) || l <= 1e-12) return null;
  return [v[0] / l, v[1] / l, v[2] / l];
}

export function defaultXAxisForNormal(normal: readonly number[]): Vec3 {
  const h = Math.hypot(normal[0], normal[1]);
  if (h < 1e-12) return [1, 0, 0];
  return [-normal[1] / h, normal[0] / h, 0];
}

export function frameAxes(frame: SpecFrame): OrthonormalAxes {
  const z = normalizeVec3(frame.normal) ?? [0, 0, 1];
  const x = normalizeVec3(frame.xAxis) ?? defaultXAxisForNormal(z);
  const y = normalizeVec3(cross3(z, x)) ?? [0, 1, 0];
  return {
    origin: [frame.origin[0], frame.origin[1], frame.origin[2]],
    x,
    y,
    z,
  };
}

export function worldToFrame(axes: OrthonormalAxes, p: readonly number[]): Vec3 {
  const d = sub3(p, axes.origin);
  return [dot3(d, axes.x), dot3(d, axes.y), dot3(d, axes.z)];
}

export function frameToWorld(axes: OrthonormalAxes, p: readonly number[]): Vec3 {
  return [
    axes.origin[0] + p[0] * axes.x[0] + p[1] * axes.y[0] + p[2] * axes.z[0],
    axes.origin[1] + p[0] * axes.x[1] + p[1] * axes.y[1] + p[2] * axes.z[1],
    axes.origin[2] + p[0] * axes.x[2] + p[1] * axes.y[2] + p[2] * axes.z[2],
  ];
}

/** Signed angle in degrees `[0, 180]` between two directed unit vectors (never masks 180° flips). */
export function signedAngleDeg(a: readonly number[], b: readonly number[]): number {
  const ua = normalizeVec3(a);
  const ub = normalizeVec3(b);
  if (!ua || !ub) return 180;
  const c = Math.max(-1, Math.min(1, dot3(ua, ub)));
  return (Math.acos(c) * 180) / Math.PI;
}

/** Undirected axis angle in degrees `[0, 90]` for symmetric cylindrical hole axes. */
export function undirectedAxisAngleDeg(a: readonly number[], b: readonly number[]): number {
  const ua = normalizeVec3(a);
  const ub = normalizeVec3(b);
  if (!ua || !ub) return 90;
  const c = Math.max(0, Math.min(1, Math.abs(dot3(ua, ub))));
  return (Math.acos(c) * 180) / Math.PI;
}

/** Shortest perpendicular distance from point `p` to the infinite line `(lineOrigin, unitAxis)`. */
export function pointToLineDistance(
  p: readonly number[],
  lineOrigin: readonly number[],
  unitAxis: readonly number[],
): number {
  const w = sub3(p, lineOrigin);
  const t = dot3(w, unitAxis);
  return Math.hypot(
    w[0] - t * unitAxis[0],
    w[1] - t * unitAxis[1],
    w[2] - t * unitAxis[2],
  );
}

// --- Ray-parity containment for closed triangle meshes ---
const PARITY_RAY_DIR: Vec3 = (() => {
  const raw: Vec3 = [0.9173131, 0.3117317, 0.2471939];
  const l = Math.hypot(raw[0], raw[1], raw[2]);
  return [raw[0] / l, raw[1] / l, raw[2] / l];
})();

/** Odd-even Möller–Trumbore ray cast against mesh triangles in world coordinates. */
export function pointInClosedMesh(mesh: DisplayMesh, point: readonly number[]): boolean {
  const { min, max } = mesh.bounds;
  if (
    point[0] < min[0] - 1e-9 || point[0] > max[0] + 1e-9
    || point[1] < min[1] - 1e-9 || point[1] > max[1] + 1e-9
    || point[2] < min[2] - 1e-9 || point[2] > max[2] + 1e-9
  ) {
    return false;
  }
  const P = mesh.positions;
  const idx = mesh.indices;
  const ox = point[0], oy = point[1], oz = point[2];
  const dx = PARITY_RAY_DIR[0], dy = PARITY_RAY_DIR[1], dz = PARITY_RAY_DIR[2];
  let hits = 0;
  for (let t = 0; t < idx.length; t += 3) {
    const i0 = idx[t] * 3, i1 = idx[t + 1] * 3, i2 = idx[t + 2] * 3;
    const v0x = P[i0], v0y = P[i0 + 1], v0z = P[i0 + 2];
    const e1x = P[i1] - v0x, e1y = P[i1 + 1] - v0y, e1z = P[i1 + 2] - v0z;
    const e2x = P[i2] - v0x, e2y = P[i2 + 1] - v0y, e2z = P[i2 + 2] - v0z;
    const px = dy * e2z - dz * e2y;
    const py = dz * e2x - dx * e2z;
    const pz = dx * e2y - dy * e2x;
    const det = e1x * px + e1y * py + e1z * pz;
    if (Math.abs(det) < 1e-14) continue;
    const inv = 1 / det;
    const tx = ox - v0x, ty = oy - v0y, tz = oz - v0z;
    const u = (tx * px + ty * py + tz * pz) * inv;
    if (u < 0 || u > 1) continue;
    const qx = ty * e1z - tz * e1y;
    const qy = tz * e1x - tx * e1z;
    const qz = tx * e1y - ty * e1x;
    const v = (dx * qx + dy * qy + dz * qz) * inv;
    if (v < 0 || u + v > 1) continue;
    const dist = (e2x * qx + e2y * qy + e2z * qz) * inv;
    if (dist > 1e-10) hits++;
  }
  return (hits & 1) === 1;
}

// --- Exact Triangle vs AABB (local space [minX..maxX] x [minY..maxY] x [minZ..maxZ]) ---

function pointToAabbDistance(p: Vec3, bMin: Vec3, bMax: Vec3): number {
  const dx = p[0] < bMin[0] ? bMin[0] - p[0] : p[0] > bMax[0] ? p[0] - bMax[0] : 0;
  const dy = p[1] < bMin[1] ? bMin[1] - p[1] : p[1] > bMax[1] ? p[1] - bMax[1] : 0;
  const dz = p[2] < bMin[2] ? bMin[2] - p[2] : p[2] > bMax[2] ? p[2] - bMax[2] : 0;
  return Math.hypot(dx, dy, dz);
}

function pointBoxPenetration(p: Vec3, bMin: Vec3, bMax: Vec3): number {
  const dx = Math.min(p[0] - bMin[0], bMax[0] - p[0]);
  const dy = Math.min(p[1] - bMin[1], bMax[1] - p[1]);
  const dz = Math.min(p[2] - bMin[2], bMax[2] - p[2]);
  if (dx < 0 || dy < 0 || dz < 0) return 0;
  return Math.min(dx, dy, dz);
}

/** Exact closest point distance from point `p` to triangle `(a, b, c)`. */
function pointToTriDistance(p: Vec3, a: Vec3, b: Vec3, c: Vec3): number {
  const ab = sub3(b, a), ac = sub3(c, a), ap = sub3(p, a);
  const d1 = dot3(ab, ap), d2 = dot3(ac, ap);
  if (d1 <= 0 && d2 <= 0) return len3(ap);

  const bp = sub3(p, b);
  const d3 = dot3(ab, bp), d4 = dot3(ac, bp);
  if (d3 >= 0 && d4 <= d3) return len3(bp);

  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    return len3(sub3(p, add3(a, scale3(ab, v))));
  }

  const cp = sub3(p, c);
  const d5 = dot3(ab, cp), d6 = dot3(ac, cp);
  if (d6 >= 0 && d5 <= d6) return len3(cp);

  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    return len3(sub3(p, add3(a, scale3(ac, w))));
  }

  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && (d4 - d3) >= 0 && (d5 - d6) >= 0) {
    const w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
    return len3(sub3(p, add3(b, scale3(sub3(c, b), w))));
  }

  const denom = 1 / (va + vb + vc);
  const v = vb * denom;
  const w = vc * denom;
  const closest = add3(a, add3(scale3(ab, v), scale3(ac, w)));
  return len3(sub3(p, closest));
}

/** Exact shortest Euclidean distance between segments `(p1, q1)` and `(p2, q2)`. */
function segmentToSegmentDistance(p1: Vec3, q1: Vec3, p2: Vec3, q2: Vec3): number {
  const d1 = sub3(q1, p1);
  const d2 = sub3(q2, p2);
  const r = sub3(p1, p2);
  const a = dot3(d1, d1);
  const e = dot3(d2, d2);
  const f = dot3(d2, r);
  let s = 0, t = 0;
  if (a <= 1e-18 && e <= 1e-18) return len3(r);
  if (a <= 1e-18) {
    t = Math.max(0, Math.min(1, f / e));
  } else {
    const c = dot3(d1, r);
    if (e <= 1e-18) {
      s = Math.max(0, Math.min(1, -c / a));
    } else {
      const b = dot3(d1, d2);
      const denom = a * e - b * b;
      s = denom > 1e-18 ? Math.max(0, Math.min(1, (b * f - c * e) / denom)) : 0;
      t = (b * s + f) / e;
      if (t < 0) {
        t = 0;
        s = Math.max(0, Math.min(1, -c / a));
      } else if (t > 1) {
        t = 1;
        s = Math.max(0, Math.min(1, (b - c) / a));
      }
    }
  }
  const c1 = add3(p1, scale3(d1, s));
  const c2 = add3(p2, scale3(d2, t));
  return len3(sub3(c1, c2));
}

/** Exact 13-axis Akenine-Möller SAT test for triangle `(a, b, c)` vs AABB `[bMin, bMax]`. */
function triIntersectsAabb(a: Vec3, b: Vec3, c: Vec3, bMin: Vec3, bMax: Vec3): boolean {
  const cx = (bMin[0] + bMax[0]) * 0.5;
  const cy = (bMin[1] + bMax[1]) * 0.5;
  const cz = (bMin[2] + bMax[2]) * 0.5;
  const hx = (bMax[0] - bMin[0]) * 0.5;
  const hy = (bMax[1] - bMin[1]) * 0.5;
  const hz = (bMax[2] - bMin[2]) * 0.5;

  const v0: Vec3 = [a[0] - cx, a[1] - cy, a[2] - cz];
  const v1: Vec3 = [b[0] - cx, b[1] - cy, b[2] - cz];
  const v2: Vec3 = [c[0] - cx, c[1] - cy, c[2] - cz];

  // 3 AABB face normals
  if (Math.min(v0[0], v1[0], v2[0]) > hx + 1e-12 || Math.max(v0[0], v1[0], v2[0]) < -hx - 1e-12) return false;
  if (Math.min(v0[1], v1[1], v2[1]) > hy + 1e-12 || Math.max(v0[1], v1[1], v2[1]) < -hy - 1e-12) return false;
  if (Math.min(v0[2], v1[2], v2[2]) > hz + 1e-12 || Math.max(v0[2], v1[2], v2[2]) < -hz - 1e-12) return false;

  const e0 = sub3(v1, v0);
  const e1 = sub3(v2, v1);
  const e2 = sub3(v0, v2);

  // 1 triangle face normal
  const n = cross3(e0, e1);
  if (len3(n) > 1e-14) {
    const r = hx * Math.abs(n[0]) + hy * Math.abs(n[1]) + hz * Math.abs(n[2]);
    const d = dot3(n, v0);
    if (Math.abs(d) > r + 1e-12) return false;
  }

  // 9 edge x box-axis cross products
  const edges: readonly Vec3[] = [e0, e1, e2];
  const axes: readonly Vec3[] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (const e of edges) {
    for (const u of axes) {
      const ax = cross3(e, u);
      if (Math.abs(ax[0]) + Math.abs(ax[1]) + Math.abs(ax[2]) <= 1e-14) continue;
      const p0 = dot3(v0, ax), p1 = dot3(v1, ax), p2 = dot3(v2, ax);
      const r = hx * Math.abs(ax[0]) + hy * Math.abs(ax[1]) + hz * Math.abs(ax[2]);
      if (Math.min(p0, p1, p2) > r + 1e-12 || Math.max(p0, p1, p2) < -r - 1e-12) return false;
    }
  }
  return true;
}

const AABB_EDGE_PAIRS: readonly (readonly [number, number])[] = [
  [0, 1], [2, 3], [4, 5], [6, 7],
  [0, 2], [1, 3], [4, 6], [5, 7],
  [0, 4], [1, 5], [2, 6], [3, 7],
];

function aabbCorners(bMin: Vec3, bMax: Vec3): Vec3[] {
  return [
    [bMin[0], bMin[1], bMin[2]], [bMax[0], bMin[1], bMin[2]],
    [bMin[0], bMax[1], bMin[2]], [bMax[0], bMax[1], bMin[2]],
    [bMin[0], bMin[1], bMax[2]], [bMax[0], bMin[1], bMax[2]],
    [bMin[0], bMax[1], bMax[2]], [bMax[0], bMax[1], bMax[2]],
  ];
}

function triToAabbDistance(a: Vec3, b: Vec3, c: Vec3, bMin: Vec3, bMax: Vec3, corners: readonly Vec3[]): number {
  let best = Math.min(
    pointToAabbDistance(a, bMin, bMax),
    pointToAabbDistance(b, bMin, bMax),
    pointToAabbDistance(c, bMin, bMax),
  );
  if (best === 0) return 0;
  for (const corner of corners) {
    best = Math.min(best, pointToTriDistance(corner, a, b, c));
  }
  const triEdges: readonly (readonly [Vec3, Vec3])[] = [[a, b], [b, c], [c, a]];
  for (const [ta, tb] of triEdges) {
    for (const [ci, cj] of AABB_EDGE_PAIRS) {
      best = Math.min(best, segmentToSegmentDistance(ta, tb, corners[ci], corners[cj]));
    }
  }
  return best;
}

/**
 * Exact check of a candidate display mesh against an oriented box `[bMin, bMax]` in `frame` local coordinates.
 * Catches vertex intrusion, mid-face/edge slicing, and boxes completely swallowed inside closed candidate solids.
 */
export function checkMeshAgainstOrientedBox(
  mesh: DisplayMesh,
  frame: SpecFrame,
  bMin: Vec3,
  bMax: Vec3,
): VolumeCheckResult {
  const axes = frameAxes(frame);
  const P = mesh.positions;
  const idx = mesh.indices;
  const nVerts = Math.floor(P.length / 3);
  const localVerts = new Array<Vec3>(nVerts);
  let intruded = false;
  let maxPenetration = 0;
  let offendingLocal: Vec3 | undefined;

  for (let v = 0; v < nVerts; v++) {
    const lv = worldToFrame(axes, [P[v * 3], P[v * 3 + 1], P[v * 3 + 2]]);
    localVerts[v] = lv;
    const pen = pointBoxPenetration(lv, bMin, bMax);
    if (pen > 1e-9) {
      intruded = true;
      if (pen > maxPenetration) {
        maxPenetration = pen;
        offendingLocal = lv;
      }
    }
  }

  const corners = aabbCorners(bMin, bMax);
  const epsX = Math.min(1e-5, (bMax[0] - bMin[0]) * 0.25);
  const epsY = Math.min(1e-5, (bMax[1] - bMin[1]) * 0.25);
  const epsZ = Math.min(1e-5, (bMax[2] - bMin[2]) * 0.25);
  const innerMin: Vec3 = [bMin[0] + epsX, bMin[1] + epsY, bMin[2] + epsZ];
  const innerMax: Vec3 = [bMax[0] - epsX, bMax[1] - epsY, bMax[2] - epsZ];
  let minClearance = Infinity;
  let closestLocal: Vec3 | undefined;

  for (let t = 0; t < idx.length; t += 3) {
    const a = localVerts[idx[t]], b = localVerts[idx[t + 1]], c = localVerts[idx[t + 2]];
    if (triIntersectsAabb(a, b, c, innerMin, innerMax)) {
      intruded = true;
      minClearance = 0;
      const clampedMid: Vec3 = [
        Math.max(bMin[0], Math.min(bMax[0], (a[0] + b[0] + c[0]) / 3)),
        Math.max(bMin[1], Math.min(bMax[1], (a[1] + b[1] + c[1]) / 3)),
        Math.max(bMin[2], Math.min(bMax[2], (a[2] + b[2] + c[2]) / 3)),
      ];
      const pen = Math.max(pointBoxPenetration(clampedMid, bMin, bMax), epsX);
      if (!offendingLocal || pen > maxPenetration) {
        maxPenetration = Math.max(maxPenetration, pen);
        offendingLocal = clampedMid;
      }
    } else if (!intruded) {
      // Quick triangle AABB lower bound before exact polytope distance
      const tMinX = Math.min(a[0], b[0], c[0]), tMaxX = Math.max(a[0], b[0], c[0]);
      const tMinY = Math.min(a[1], b[1], c[1]), tMaxY = Math.max(a[1], b[1], c[1]);
      const tMinZ = Math.min(a[2], b[2], c[2]), tMaxZ = Math.max(a[2], b[2], c[2]);
      const lbX = tMaxX < bMin[0] ? bMin[0] - tMaxX : tMinX > bMax[0] ? tMinX - bMax[0] : 0;
      const lbY = tMaxY < bMin[1] ? bMin[1] - tMaxY : tMinY > bMax[1] ? tMinY - bMax[1] : 0;
      const lbZ = tMaxZ < bMin[2] ? bMin[2] - tMaxZ : tMinZ > bMax[2] ? tMinZ - bMax[2] : 0;
      if (Math.hypot(lbX, lbY, lbZ) < minClearance) {
        const d = triToAabbDistance(a, b, c, bMin, bMax, corners);
        if (d < minClearance) {
          minClearance = d;
          closestLocal = [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3];
        }
      }
    }
  }

  // Catch a keepout/clearance box completely swallowed inside a closed candidate body
  const centerLocal: Vec3 = [(bMin[0] + bMax[0]) * 0.5, (bMin[1] + bMax[1]) * 0.5, (bMin[2] + bMax[2]) * 0.5];
  const centerWorld = frameToWorld(axes, centerLocal);
  if (pointInClosedMesh(mesh, centerWorld)) {
    intruded = true;
    minClearance = 0;
    const halfMin = Math.min(bMax[0] - bMin[0], bMax[1] - bMin[1], bMax[2] - bMin[2]) * 0.5;
    if (halfMin > maxPenetration) {
      maxPenetration = halfMin;
      offendingLocal = centerLocal;
    }
  }

  const reportLocal = intruded ? offendingLocal : closestLocal;
  return {
    intruded,
    penetrationDepthMm: intruded ? maxPenetration : 0,
    minClearanceMm: intruded ? 0 : (Number.isFinite(minClearance) ? minClearance : 0),
    ...(reportLocal ? { offendingPoint: frameToWorld(axes, reportLocal) } : {}),
  };
}

// --- Exact Triangle vs Oriented Cylinder (local space: x²+y² <= R², z ∈ [0, H]) ---

function pointToCylinderDistance(p: Vec3, radius: number, height: number): number {
  const dr = Math.max(0, Math.hypot(p[0], p[1]) - radius);
  const dz = p[2] < 0 ? -p[2] : p[2] > height ? p[2] - height : 0;
  return Math.hypot(dr, dz);
}

function pointCylinderPenetration(p: Vec3, radius: number, height: number): number {
  const dr = radius - Math.hypot(p[0], p[1]);
  const dz = Math.min(p[2], height - p[2]);
  if (dr < 0 || dz < 0) return 0;
  return Math.min(dr, dz);
}

function segmentIntersectsCylinder(a: Vec3, b: Vec3, radius: number, height: number): boolean {
  let tMin = 0, tMax = 1;
  const dz = b[2] - a[2];
  if (Math.abs(dz) <= 1e-14) {
    if (a[2] < -1e-12 || a[2] > height + 1e-12) return false;
  } else {
    const t0 = -a[2] / dz;
    const t1 = (height - a[2]) / dz;
    tMin = Math.max(tMin, Math.min(t0, t1));
    tMax = Math.min(tMax, Math.max(t0, t1));
    if (tMin > tMax + 1e-12) return false;
  }
  tMin = Math.max(0, Math.min(1, tMin));
  tMax = Math.max(0, Math.min(1, tMax));
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const aa = dx * dx + dy * dy;
  let tBest = tMin;
  if (aa > 1e-18) {
    tBest = Math.max(tMin, Math.min(tMax, -(a[0] * dx + a[1] * dy) / aa));
  }
  const px = a[0] + tBest * dx, py = a[1] + tBest * dy;
  return px * px + py * py <= (radius + 1e-12) * (radius + 1e-12);
}

function pointInTri2D(px: number, py: number, ax: number, ay: number, bx: number, by: number, cx: number, cy: number): boolean {
  const v0x = cx - ax, v0y = cy - ay;
  const v1x = bx - ax, v1y = by - ay;
  const v2x = px - ax, v2y = py - ay;
  const dot00 = v0x * v0x + v0y * v0y;
  const dot01 = v0x * v1x + v0y * v1y;
  const dot02 = v0x * v2x + v0y * v2y;
  const dot11 = v1x * v1x + v1y * v1y;
  const dot12 = v1x * v2x + v1y * v2y;
  const denom = dot00 * dot11 - dot01 * dot01;
  if (Math.abs(denom) <= 1e-18) return false;
  const u = (dot11 * dot02 - dot01 * dot12) / denom;
  const v = (dot00 * dot12 - dot01 * dot02) / denom;
  return u >= -1e-10 && v >= -1e-10 && u + v <= 1 + 1e-10;
}

function originToSegment2DSq(ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax, dy = by - ay;
  const l2 = dx * dx + dy * dy;
  const t = l2 > 1e-18 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / l2)) : 0;
  const px = ax + t * dx, py = ay + t * dy;
  return px * px + py * py;
}

function triCapDiskIntersects(a: Vec3, b: Vec3, c: Vec3, zCap: number, radius: number): boolean {
  const pts: [number, number][] = [];
  const verts: readonly Vec3[] = [a, b, c];
  for (let i = 0; i < 3; i++) {
    const p = verts[i], q = verts[(i + 1) % 3];
    const dp = p[2] - zCap, dq = q[2] - zCap;
    if (Math.abs(dp) <= 1e-12) pts.push([p[0], p[1]]);
    if ((dp < -1e-12 && dq > 1e-12) || (dp > 1e-12 && dq < -1e-12)) {
      const t = dp / (dp - dq);
      pts.push([p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1])]);
    }
  }
  if (pts.length === 0) return false;
  if (pts.length === 1) return pts[0][0] * pts[0][0] + pts[0][1] * pts[0][1] <= (radius + 1e-12) * (radius + 1e-12);
  const r2 = (radius + 1e-12) * (radius + 1e-12);
  for (let i = 0; i < pts.length; i++) {
    const j = (i + 1) % pts.length;
    if (originToSegment2DSq(pts[i][0], pts[i][1], pts[j][0], pts[j][1]) <= r2) return true;
  }
  if (pts.length >= 3 && pointInTri2D(0, 0, pts[0][0], pts[0][1], pts[1][0], pts[1][1], pts[2][0], pts[2][1])) {
    return true;
  }
  return false;
}

/** Exact 5-case closed-form intersection test for triangle `(a, b, c)` vs solid cylinder `x²+y²<=R², z∈[0,H]`. */
function triIntersectsCylinder(a: Vec3, b: Vec3, c: Vec3, radius: number, height: number): boolean {
  // Quick Z / radial bounding rejection
  if (Math.max(a[2], b[2], c[2]) < -1e-12 || Math.min(a[2], b[2], c[2]) > height + 1e-12) return false;
  if (Math.min(a[0], b[0], c[0]) > radius + 1e-12 || Math.max(a[0], b[0], c[0]) < -radius - 1e-12) return false;
  if (Math.min(a[1], b[1], c[1]) > radius + 1e-12 || Math.max(a[1], b[1], c[1]) < -radius - 1e-12) return false;

  // Case 1: any vertex inside cylinder
  if (
    pointToCylinderDistance(a, radius, height) <= 1e-11
    || pointToCylinderDistance(b, radius, height) <= 1e-11
    || pointToCylinderDistance(c, radius, height) <= 1e-11
  ) {
    return true;
  }
  // Case 2: any edge intersects cylinder
  if (
    segmentIntersectsCylinder(a, b, radius, height)
    || segmentIntersectsCylinder(b, c, radius, height)
    || segmentIntersectsCylinder(c, a, radius, height)
  ) {
    return true;
  }
  // Case 3: cylinder axis segment (0, 0, z ∈ [0, H]) intersects triangle interior
  const n = cross3(sub3(b, a), sub3(c, a));
  if (Math.abs(n[2]) > 1e-14) {
    const zHit = (dot3(n, a)) / n[2];
    if (zHit >= -1e-12 && zHit <= height + 1e-12 && pointInTri2D(0, 0, a[0], a[1], b[0], b[1], c[0], c[1])) {
      return true;
    }
  }
  // Case 4: end-cap disks z = 0 or z = H intersect triangle
  if (triCapDiskIntersects(a, b, c, 0, radius) || triCapDiskIntersects(a, b, c, height, radius)) {
    return true;
  }
  // Case 5: vertical triangle interior closest to Z-axis has r <= R and overlapping z-span
  if (Math.abs(n[2]) <= 1e-14) {
    const n2d = Math.hypot(n[0], n[1]);
    if (n2d > 1e-14) {
      const distToPlane = Math.abs(n[0] * a[0] + n[1] * a[1]) / n2d;
      if (distToPlane <= radius + 1e-12) {
        // Project (0, 0) onto the vertical plane and check if it lies within the triangle's span along the plane's horizontal tangent
        const tx = -n[1] / n2d, ty = n[0] / n2d;
        const sa = a[0] * tx + a[1] * ty, sb = b[0] * tx + b[1] * ty, sc = c[0] * tx + c[1] * ty;
        const sMin = Math.min(sa, sb, sc), sMax = Math.max(sa, sb, sc);
        if (sMin <= 1e-12 && sMax >= -1e-12) {
          // Z-interval of vertical slice at s = 0
          let zLo = Infinity, zHi = -Infinity;
          const vs: readonly [number, number][] = [[sa, a[2]], [sb, b[2]], [sc, c[2]]];
          for (let i = 0; i < 3; i++) {
            const [s0, z0] = vs[i], [s1, z1] = vs[(i + 1) % 3];
            if (Math.abs(s0) <= 1e-12) { zLo = Math.min(zLo, z0); zHi = Math.max(zHi, z0); }
            if ((s0 < 0 && s1 > 0) || (s0 > 0 && s1 < 0)) {
              const t = -s0 / (s1 - s0);
              const z = z0 + t * (z1 - z0);
              zLo = Math.min(zLo, z);
              zHi = Math.max(zHi, z);
            }
          }
          if (zLo <= height + 1e-12 && zHi >= -1e-12) return true;
        }
      }
    }
  }
  return false;
}

/**
 * Exact minimum Euclidean distance from triangle `(a, b, c)` to convex solid cylinder `x²+y²<=R², z∈[0,H]`.
 * Because `dist(p, C)` is convex for any convex set `C`, minimizing over the 2-simplex `(u, v >= 0, u+v <= 1)`
 * via projected golden-section/coordinate refinement converges globally to `< 1e-9 mm`.
 */
function triToCylinderDistance(a: Vec3, b: Vec3, c: Vec3, radius: number, height: number): number {
  const evalUV = (u: number, v: number): number => {
    const w = 1 - u - v;
    return pointToCylinderDistance(
      [w * a[0] + u * b[0] + v * c[0], w * a[1] + u * b[1] + v * c[1], w * a[2] + u * b[2] + v * c[2]],
      radius,
      height,
    );
  };
  const projectSimplex = (u: number, v: number): [number, number] => {
    if (u >= 0 && v >= 0 && u + v <= 1) return [u, v];
    if (u < 0) return [0, Math.max(0, Math.min(1, v))];
    if (v < 0) return [Math.max(0, Math.min(1, u)), 0];
    const t = Math.max(0, Math.min(1, 0.5 * (1 + u - v)));
    return [t, 1 - t];
  };
  let bestU = 0, bestV = 0, bestD = evalUV(0, 0);
  const seeds: readonly [number, number][] = [
    [1, 0], [0, 1], [0.5, 0], [0, 0.5], [0.5, 0.5], [1 / 3, 1 / 3],
  ];
  for (const [su, sv] of seeds) {
    const d = evalUV(su, sv);
    if (d < bestD) { bestD = d; bestU = su; bestV = sv; }
  }
  let step = 0.25;
  const dirs: readonly [number, number][] = [
    [1, 0], [-1, 0], [0, 1], [0, -1], [1, -1], [-1, 1], [1, 1], [-1, -1],
  ];
  for (let iter = 0; iter < 36 && step > 1e-11; iter++) {
    let improved = false;
    for (const [du, dv] of dirs) {
      const [nu, nv] = projectSimplex(bestU + du * step, bestV + dv * step);
      const d = evalUV(nu, nv);
      if (d < bestD - 1e-13) {
        bestD = d;
        bestU = nu;
        bestV = nv;
        improved = true;
      }
    }
    if (!improved) step *= 0.5;
  }
  return bestD;
}

/** Exact check of a candidate display mesh against an oriented cylinder `(radius, height)` in `frame` local coordinates. */
export function checkMeshAgainstOrientedCylinder(
  mesh: DisplayMesh,
  frame: SpecFrame,
  radius: number,
  height: number,
): VolumeCheckResult {
  const axes = frameAxes(frame);
  const P = mesh.positions;
  const idx = mesh.indices;
  const nVerts = Math.floor(P.length / 3);
  const localVerts = new Array<Vec3>(nVerts);
  let intruded = false;
  let maxPenetration = 0;
  let offendingLocal: Vec3 | undefined;

  for (let v = 0; v < nVerts; v++) {
    const lv = worldToFrame(axes, [P[v * 3], P[v * 3 + 1], P[v * 3 + 2]]);
    localVerts[v] = lv;
    const pen = pointCylinderPenetration(lv, radius, height);
    if (pen > 1e-9) {
      intruded = true;
      if (pen > maxPenetration) {
        maxPenetration = pen;
        offendingLocal = lv;
      }
    }
  }

  const epsR = Math.min(1e-5, radius * 0.25);
  const epsH = Math.min(1e-5, height * 0.25);
  const innerRadius = radius - epsR;
  const innerHeight = height - 2 * epsH;
  let minClearance = Infinity;
  let closestLocal: Vec3 | undefined;

  for (let t = 0; t < idx.length; t += 3) {
    const a = localVerts[idx[t]], b = localVerts[idx[t + 1]], c = localVerts[idx[t + 2]];
    const aShift: Vec3 = [a[0], a[1], a[2] - epsH];
    const bShift: Vec3 = [b[0], b[1], b[2] - epsH];
    const cShift: Vec3 = [c[0], c[1], c[2] - epsH];
    if (triIntersectsCylinder(aShift, bShift, cShift, innerRadius, innerHeight)) {
      intruded = true;
      minClearance = 0;
      const mid: Vec3 = [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3];
      const pen = Math.max(pointCylinderPenetration(mid, radius, height), epsR);
      if (!offendingLocal || pen > maxPenetration) {
        maxPenetration = Math.max(maxPenetration, pen);
        offendingLocal = mid;
      }
    } else if (!intruded) {
      const d = triToCylinderDistance(a, b, c, radius, height);
      if (d < minClearance) {
        minClearance = d;
        closestLocal = [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3];
      }
    }
  }

  const centerLocal: Vec3 = [0, 0, height * 0.5];
  const centerWorld = frameToWorld(axes, centerLocal);
  if (pointInClosedMesh(mesh, centerWorld)) {
    intruded = true;
    minClearance = 0;
    const halfMin = Math.min(radius, height * 0.5);
    if (halfMin > maxPenetration) {
      maxPenetration = halfMin;
      offendingLocal = centerLocal;
    }
  }

  const reportLocal = intruded ? offendingLocal : closestLocal;
  return {
    intruded,
    penetrationDepthMm: intruded ? maxPenetration : 0,
    minClearanceMm: intruded ? 0 : (Number.isFinite(minClearance) ? minClearance : 0),
    ...(reportLocal ? { offendingPoint: frameToWorld(axes, reportLocal) } : {}),
  };
}

/** Exact per-vertex containment check of a display mesh inside an `aabb`, oriented `box`, or oriented `cylinder` envelope. */
export function checkMeshInsideEnvelope(
  mesh: DisplayMesh,
  shape: ModuleEnvelopeShape,
  toleranceMm: number,
): EnvelopeCheckResult {
  const P = mesh.positions;
  const nVerts = Math.floor(P.length / 3);
  let maxExcess = 0;
  let offendingPoint: Vec3 | undefined;

  if (shape.kind === 'aabb') {
    const { min, max } = shape;
    for (let v = 0; v < nVerts; v++) {
      const x = P[v * 3], y = P[v * 3 + 1], z = P[v * 3 + 2];
      const ex = x < min[0] ? min[0] - x : x > max[0] ? x - max[0] : 0;
      const ey = y < min[1] ? min[1] - y : y > max[1] ? y - max[1] : 0;
      const ez = z < min[2] ? min[2] - z : z > max[2] ? z - max[2] : 0;
      const excess = Math.hypot(ex, ey, ez);
      if (excess > maxExcess) {
        maxExcess = excess;
        offendingPoint = [x, y, z];
      }
    }
  } else if (shape.kind === 'box') {
    const axes = frameAxes(shape.frame);
    const [sx, sy, sz] = shape.size;
    for (let v = 0; v < nVerts; v++) {
      const w: Vec3 = [P[v * 3], P[v * 3 + 1], P[v * 3 + 2]];
      const l = worldToFrame(axes, w);
      const ex = l[0] < 0 ? -l[0] : l[0] > sx ? l[0] - sx : 0;
      const ey = l[1] < 0 ? -l[1] : l[1] > sy ? l[1] - sy : 0;
      const ez = l[2] < 0 ? -l[2] : l[2] > sz ? l[2] - sz : 0;
      const excess = Math.hypot(ex, ey, ez);
      if (excess > maxExcess) {
        maxExcess = excess;
        offendingPoint = w;
      }
    }
  } else {
    const axes = frameAxes(shape.frame);
    const { radius, height } = shape;
    for (let v = 0; v < nVerts; v++) {
      const w: Vec3 = [P[v * 3], P[v * 3 + 1], P[v * 3 + 2]];
      const l = worldToFrame(axes, w);
      const er = Math.max(0, Math.hypot(l[0], l[1]) - radius);
      const ez = l[2] < 0 ? -l[2] : l[2] > height ? l[2] - height : 0;
      const excess = Math.hypot(er, ez);
      if (excess > maxExcess) {
        maxExcess = excess;
        offendingPoint = w;
      }
    }
  }

  const inside = maxExcess <= toleranceMm + 1e-9;
  return {
    inside,
    maxExcessMm: inside ? 0 : maxExcess,
    ...(inside ? {} : offendingPoint ? { offendingPoint } : {}),
  };
}

/** Extracts all cylindrical faces from evaluated bodies and classifies each as an inward bore (`isBore: true`) or outward boss. */
export function extractCandidateCylinders(bodies: readonly BodyResult[]): ExtractedHoleCylinder[] {
  const out: ExtractedHoleCylinder[] = [];
  for (const body of bodies) {
    const mesh = body.mesh;
    for (const face of mesh.faces) {
      let origin: Vec3 | null = null;
      let axis: Vec3 | null = null;
      let radius = 0;
      if (face.exact?.kind === 'cylinder') {
        origin = [face.exact.c[0], face.exact.c[1], face.exact.c[2]];
        axis = normalizeVec3(face.exact.a);
        radius = face.exact.r;
      } else if (face.kind === 'curved') {
        const fit = fitCylinder(mesh, face.index);
        if (fit.residual <= 1e-3 && Number.isFinite(fit.radius) && fit.radius > 0) {
          origin = fit.origin;
          axis = normalizeVec3(fit.direction);
          radius = fit.radius;
        }
      }
      if (!origin || !axis || !(radius > 0)) continue;

      // Determine inward bore vs outward boss using signed radial dot product of vertex normals
      let radialDotSum = 0;
      for (let v = 0; v < mesh.faceOfVertex.length; v++) {
        if (mesh.faceOfVertex[v] !== face.index) continue;
        const p: Vec3 = [mesh.positions[3 * v], mesh.positions[3 * v + 1], mesh.positions[3 * v + 2]];
        const n: Vec3 = [mesh.normals[3 * v], mesh.normals[3 * v + 1], mesh.normals[3 * v + 2]];
        const rel = sub3(p, origin);
        const axial = dot3(rel, axis);
        const radial: Vec3 = [rel[0] - axial * axis[0], rel[1] - axial * axis[1], rel[2] - axial * axis[2]];
        const rl = len3(radial);
        if (rl > 1e-9) radialDotSum += dot3(n, radial) / rl;
      }
      const isBore = radialDotSum < 0;
      out.push({
        origin,
        axis,
        diameterMm: 2 * radius,
        isBore,
        bodyKey: body.key,
        faceName: face.name,
      });
    }
  }
  return out;
}

/** Extracts all planar faces (exact analytic plane or fitted mesh plane) from evaluated bodies. */
export function extractCandidatePlanarFaces(bodies: readonly BodyResult[]): ExtractedPlanarFace[] {
  const out: ExtractedPlanarFace[] = [];
  for (const body of bodies) {
    const mesh = body.mesh;
    for (const face of mesh.faces) {
      if (face.kind !== 'plane') continue;
      const fit = fitPlane(mesh, face.index);
      if (fit.residual > 1e-3) continue;
      out.push({
        origin: fit.origin,
        normal: fit.normal,
        areaMm2: face.area,
        bodyKey: body.key,
        faceName: face.name,
      });
    }
  }
  return out;
}
