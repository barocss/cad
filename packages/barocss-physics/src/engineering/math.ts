import { PhysicsError, type QuatXYZW, type Vec3 } from '../types.js';
import type { Quat, Vec3 as MutVec3 } from '../internal-types.js';
import { add, cross, dot, inverse, multiplyQuaternion, rotate, scale, sub } from '../math.js';
import type { EngineeringPose, Vec2 } from './types.js';

export const IDENTITY_QUAT: QuatXYZW = [0, 0, 0, 1];
export const ZERO_VEC3: Vec3 = [0, 0, 0];

export function engineeringError(code: 'INVALID_CONFIG' | 'NUMERIC_LIMIT' | 'INITIAL_OVERLAP', message: string): never {
  throw new PhysicsError(code, message, {
    operation: 'cad-adapter',
    phase: 'validation',
    domain: 'cad',
    entityIds: [],
    accepted: null,
  });
}

export function assertFiniteNumber(value: unknown, label: string, min = -Infinity, max = Infinity): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    engineeringError('INVALID_CONFIG', `${label} must be a finite number in [${min}, ${max}]`);
  }
  return value;
}

export function assertVec3(value: unknown, label: string): MutVec3 {
  if (!Array.isArray(value) || value.length !== 3) {
    engineeringError('INVALID_CONFIG', `${label} must be a 3-element numeric tuple`);
  }
  const x = assertFiniteNumber(value[0], `${label}[0]`);
  const y = assertFiniteNumber(value[1], `${label}[1]`);
  const z = assertFiniteNumber(value[2], `${label}[2]`);
  return [x, y, z];
}

export function assertNormalizedQuat(value: unknown, label: string): Quat {
  if (!Array.isArray(value) || value.length !== 4) {
    engineeringError('INVALID_CONFIG', `${label} must be a 4-element XYZW quaternion`);
  }
  const x = assertFiniteNumber(value[0], `${label}[0]`);
  const y = assertFiniteNumber(value[1], `${label}[1]`);
  const z = assertFiniteNumber(value[2], `${label}[2]`);
  const w = assertFiniteNumber(value[3], `${label}[3]`);
  const len = Math.hypot(x, y, z, w);
  if (!(len > 1e-9)) {
    engineeringError('INVALID_CONFIG', `${label} quaternion must be non-zero`);
  }
  return [x / len, y / len, z / len, w / len];
}

export function normalizeVec3(v: Vec3, label: string): MutVec3 {
  const len = Math.hypot(v[0], v[1], v[2]);
  if (!(len > 1e-12) || !Number.isFinite(len)) {
    engineeringError('INVALID_CONFIG', `${label} must be a non-zero finite vector`);
  }
  return [v[0] / len, v[1] / len, v[2] / len];
}

export function normalizePose(pose: EngineeringPose | undefined, label: string): { positionMM: MutVec3; orientationXYZW: Quat } {
  if (pose !== undefined && (typeof pose !== 'object' || pose === null || Array.isArray(pose))) {
    engineeringError('INVALID_CONFIG', `${label} must be an object`);
  }
  const positionMM = pose?.positionMM !== undefined ? assertVec3(pose.positionMM, `${label}.positionMM`) : [0, 0, 0] as MutVec3;
  const orientationXYZW = pose?.orientationXYZW !== undefined
    ? assertNormalizedQuat(pose.orientationXYZW, `${label}.orientationXYZW`)
    : [0, 0, 0, 1] as Quat;
  return { positionMM, orientationXYZW };
}

export function composePose(
  parent: { positionMM: Vec3; orientationXYZW: Quat },
  localOffsetMM: Vec3,
  localOrientationXYZW: Quat,
): { positionMM: MutVec3; orientationXYZW: Quat } {
  const rotatedOffset = rotate(parent.orientationXYZW, [localOffsetMM[0], localOffsetMM[1], localOffsetMM[2]]);
  const positionMM = add([parent.positionMM[0], parent.positionMM[1], parent.positionMM[2]], rotatedOffset);
  const rawQuat = multiplyQuaternion(parent.orientationXYZW, localOrientationXYZW);
  const len = Math.hypot(...rawQuat);
  return {
    positionMM,
    orientationXYZW: [rawQuat[0] / len, rawQuat[1] / len, rawQuat[2] / len, rawQuat[3] / len],
  };
}

export function transformPoint(pose: { positionMM: Vec3; orientationXYZW: Quat }, localPointMM: Vec3): MutVec3 {
  return add(
    [pose.positionMM[0], pose.positionMM[1], pose.positionMM[2]],
    rotate(pose.orientationXYZW, [localPointMM[0], localPointMM[1], localPointMM[2]]),
  );
}

export function inverseTransformPoint(pose: { positionMM: Vec3; orientationXYZW: Quat }, worldPointMM: Vec3): MutVec3 {
  return rotate(
    inverse(pose.orientationXYZW),
    sub([worldPointMM[0], worldPointMM[1], worldPointMM[2]], [pose.positionMM[0], pose.positionMM[1], pose.positionMM[2]]),
  );
}

/** Build a right-handed orthonormal frame (u, v, n) with u × v = n. For n=[0,0,1], u=[1,0,0], v=[0,1,0]. */
export function planeBasis(normal: Vec3): { uAxis: MutVec3; vAxis: MutVec3; normal: MutVec3 } {
  const n = normalizeVec3(normal, 'plane.normal');
  const helper: MutVec3 = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const vAxis = normalizeVec3(cross(n, helper), 'plane.vAxis');
  const uAxis = normalizeVec3(cross(vAxis, n), 'plane.uAxis');
  return { uAxis, vAxis, normal: n };
}

/** Quaternion rotating local +Z ([0, 0, 1]) onto unit target axis. */
export function quaternionFromZToAxis(target: Vec3): Quat {
  const n = normalizeVec3(target, 'targetAxis');
  const d = n[2];
  if (d > 1 - 1e-12) return [0, 0, 0, 1];
  if (d < -1 + 1e-12) return [1, 0, 0, 0];
  // cross([0, 0, 1], n) = [-n[1], n[0], 0]
  const qx = -n[1];
  const qy = n[0];
  const qz = 0;
  const qw = 1 + d;
  const len = Math.hypot(qx, qy, qz, qw);
  return [qx / len, qy / len, qz / len, qw / len];
}

export function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

export function vec3DistSq(a: Vec3, b: Vec3): number {
  const dx = a[0] - b[0];
  const dy = a[1] - b[1];
  const dz = a[2] - b[2];
  return dx * dx + dy * dy + dz * dz;
}

export function vec3Dist(a: Vec3, b: Vec3): number {
  return Math.sqrt(vec3DistSq(a, b));
}

export function vec3Midpoint(a: Vec3, b: Vec3): MutVec3 {
  return [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5, (a[2] + b[2]) * 0.5];
}

/** Counter-clockwise 2D convex hull via Andrew's monotone chain. Removes duplicate and collinear interior vertices. */
export function convexHull2D(points: readonly Vec2[], eps = 1e-9): Vec2[] {
  if (points.length === 0) return [];
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const p of points) {
    if (p[0] < minX) minX = p[0];
    if (p[0] > maxX) maxX = p[0];
    if (p[1] < minY) minY = p[1];
    if (p[1] > maxY) maxY = p[1];
  }
  const span = Math.hypot(maxX - minX, maxY - minY);
  const distEps = Math.max(eps, span * 1e-12);
  const areaEps = Math.max(eps, span * span * 1e-12);

  const sorted = [...points].sort((a, b) => (a[0] !== b[0] ? a[0] - b[0] : a[1] - b[1]));
  const unique: Vec2[] = [sorted[0]];
  for (let i = 1; i < sorted.length; i++) {
    const prev = unique[unique.length - 1];
    const curr = sorted[i];
    if (Math.hypot(curr[0] - prev[0], curr[1] - prev[1]) > distEps) {
      unique.push(curr);
    }
  }
  if (unique.length <= 2) return unique;

  const cross2 = (o: Vec2, a: Vec2, b: Vec2): number =>
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);

  const lower: Vec2[] = [];
  for (const p of unique) {
    while (lower.length >= 2 && cross2(lower[lower.length - 2], lower[lower.length - 1], p) <= areaEps) {
      lower.pop();
    }
    lower.push(p);
  }
  const upper: Vec2[] = [];
  for (let i = unique.length - 1; i >= 0; i--) {
    const p = unique[i];
    while (upper.length >= 2 && cross2(upper[upper.length - 2], upper[upper.length - 1], p) <= areaEps) {
      upper.pop();
    }
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  const hull = lower.concat(upper);
  if (hull.length === 0) return [unique[0]];
  if (hull.length === 2 && Math.hypot(hull[1][0] - hull[0][0], hull[1][1] - hull[0][1]) <= distEps) {
    return [hull[0]];
  }
  return hull;
}

export function polygonArea2D(polygon: readonly Vec2[]): number {
  if (polygon.length < 3) return 0;
  let sum = 0;
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i];
    const b = polygon[(i + 1) % polygon.length];
    sum += a[0] * b[1] - b[0] * a[1];
  }
  return Math.abs(sum) * 0.5;
}

export function closestPointOnSegment2D(p: Vec2, a: Vec2, b: Vec2): { point: Vec2; distance: number; t: number } {
  const abx = b[0] - a[0];
  const aby = b[1] - a[1];
  const lenSq = abx * abx + aby * aby;
  if (lenSq <= 1e-24) {
    return { point: a, distance: Math.hypot(p[0] - a[0], p[1] - a[1]), t: 0 };
  }
  const t = clamp(((p[0] - a[0]) * abx + (p[1] - a[1]) * aby) / lenSq, 0, 1);
  const cx = a[0] + abx * t;
  const cy = a[1] + aby * t;
  return { point: [cx, cy], distance: Math.hypot(p[0] - cx, p[1] - cy), t };
}

export interface Aabb3 {
  readonly min: MutVec3;
  readonly max: MutVec3;
}

export function aabbDistance3D(a: Aabb3, b: Aabb3): number {
  let distSq = 0;
  for (let axis = 0; axis < 3; axis++) {
    if (a.max[axis] < b.min[axis]) {
      const d = b.min[axis] - a.max[axis];
      distSq += d * d;
    } else if (b.max[axis] < a.min[axis]) {
      const d = a.min[axis] - b.max[axis];
      distSq += d * d;
    }
  }
  return Math.sqrt(distSq);
}

export function aabbOverlap3D(a: Aabb3, b: Aabb3, eps = 0): boolean {
  return (
    a.min[0] <= b.max[0] + eps && a.max[0] >= b.min[0] - eps &&
    a.min[1] <= b.max[1] + eps && a.max[1] >= b.min[1] - eps &&
    a.min[2] <= b.max[2] + eps && a.max[2] >= b.min[2] - eps
  );
}

/** Exact closest points between two 3D line segments (Ericson §5.1.9). */
export function closestPointsSegmentSegment3D(
  p1: Vec3, q1: Vec3, p2: Vec3, q2: Vec3,
): { pointA: MutVec3; pointB: MutVec3; distanceSq: number } {
  const d1x = q1[0] - p1[0], d1y = q1[1] - p1[1], d1z = q1[2] - p1[2];
  const d2x = q2[0] - p2[0], d2y = q2[1] - p2[1], d2z = q2[2] - p2[2];
  const rx = p1[0] - p2[0], ry = p1[1] - p2[1], rz = p1[2] - p2[2];
  const a = d1x * d1x + d1y * d1y + d1z * d1z;
  const e = d2x * d2x + d2y * d2y + d2z * d2z;
  const f = d2x * rx + d2y * ry + d2z * rz;

  let s = 0;
  let t = 0;
  const EPS = 1e-18;

  if (a <= EPS && e <= EPS) {
    const pointA: MutVec3 = [p1[0], p1[1], p1[2]];
    const pointB: MutVec3 = [p2[0], p2[1], p2[2]];
    return { pointA, pointB, distanceSq: vec3DistSq(pointA, pointB) };
  }
  if (a <= EPS) {
    s = 0;
    t = clamp(f / e, 0, 1);
  } else {
    const c = d1x * rx + d1y * ry + d1z * rz;
    if (e <= EPS) {
      t = 0;
      s = clamp(-c / a, 0, 1);
    } else {
      const b = d1x * d2x + d1y * d2y + d1z * d2z;
      const denom = a * e - b * b;
      s = denom !== 0 ? clamp((b * f - c * e) / denom, 0, 1) : 0;
      t = (b * s + f) / e;
      if (t < 0) {
        t = 0;
        s = clamp(-c / a, 0, 1);
      } else if (t > 1) {
        t = 1;
        s = clamp((b - c) / a, 0, 1);
      }
    }
  }

  const pointA: MutVec3 = [p1[0] + d1x * s, p1[1] + d1y * s, p1[2] + d1z * s];
  const pointB: MutVec3 = [p2[0] + d2x * t, p2[1] + d2y * t, p2[2] + d2z * t];
  return { pointA, pointB, distanceSq: vec3DistSq(pointA, pointB) };
}

/** Exact closest point on triangle (a, b, c) to point p (Ericson §5.1.5). */
export function closestPointOnTriangle3D(p: Vec3, a: Vec3, b: Vec3, c: Vec3): MutVec3 {
  const abx = b[0] - a[0], aby = b[1] - a[1], abz = b[2] - a[2];
  const acx = c[0] - a[0], acy = c[1] - a[1], acz = c[2] - a[2];
  const apx = p[0] - a[0], apy = p[1] - a[1], apz = p[2] - a[2];

  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) return [a[0], a[1], a[2]];

  const bpx = p[0] - b[0], bpy = p[1] - b[1], bpz = p[2] - b[2];
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return [b[0], b[1], b[2]];

  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    return [a[0] + v * abx, a[1] + v * aby, a[2] + v * abz];
  }

  const cpx = p[0] - c[0], cpy = p[1] - c[1], cpz = p[2] - c[2];
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return [c[0], c[1], c[2]];

  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    return [a[0] + w * acx, a[1] + w * acy, a[2] + w * acz];
  }

  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
    return [b[0] + w * (c[0] - b[0]), b[1] + w * (c[1] - b[1]), b[2] + w * (c[2] - b[2])];
  }

  const denom = 1 / (va + vb + vc);
  const v = vb * denom;
  const w = vc * denom;
  return [a[0] + abx * v + acx * w, a[1] + aby * v + acy * w, a[2] + abz * v + acz * w];
}

function segmentTriangleIntersection(p0: Vec3, p1: Vec3, a: Vec3, b: Vec3, c: Vec3): MutVec3 | null {
  const dx = p1[0] - p0[0], dy = p1[1] - p0[1], dz = p1[2] - p0[2];
  const e1x = b[0] - a[0], e1y = b[1] - a[1], e1z = b[2] - a[2];
  const e2x = c[0] - a[0], e2y = c[1] - a[1], e2z = c[2] - a[2];

  const px = dy * e2z - dz * e2y;
  const py = dz * e2x - dx * e2z;
  const pz = dx * e2y - dy * e2x;
  const det = e1x * px + e1y * py + e1z * pz;
  if (Math.abs(det) < 1e-12) return null;

  const invDet = 1 / det;
  const tx = p0[0] - a[0], ty = p0[1] - a[1], tz = p0[2] - a[2];
  const u = (tx * px + ty * py + tz * pz) * invDet;
  if (u < -1e-9 || u > 1 + 1e-9) return null;

  const qx = ty * e1z - tz * e1y;
  const qy = tz * e1x - tx * e1z;
  const qz = tx * e1y - ty * e1x;
  const v = (dx * qx + dy * qy + dz * qz) * invDet;
  if (v < -1e-9 || u + v > 1 + 1e-9) return null;

  const t = (e2x * qx + e2y * qy + e2z * qz) * invDet;
  if (t < -1e-9 || t > 1 + 1e-9) return null;

  const tc = clamp(t, 0, 1);
  return [p0[0] + dx * tc, p0[1] + dy * tc, p0[2] + dz * tc];
}

function pointInTriangle2D(p: Vec2, a: Vec2, b: Vec2, c: Vec2, eps = 1e-9): boolean {
  const s1 = (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
  const s2 = (c[0] - b[0]) * (p[1] - b[1]) - (c[1] - b[1]) * (p[0] - b[0]);
  const s3 = (a[0] - c[0]) * (p[1] - c[1]) - (a[1] - c[1]) * (p[0] - c[0]);
  const hasNeg = s1 < -eps || s2 < -eps || s3 < -eps;
  const hasPos = s1 > eps || s2 > eps || s3 > eps;
  return !(hasNeg && hasPos);
}

function segmentIntersect2D(a: Vec2, b: Vec2, c: Vec2, d: Vec2, eps = 1e-9): Vec2 | null {
  const r0 = b[0] - a[0], r1 = b[1] - a[1];
  const s0 = d[0] - c[0], s1 = d[1] - c[1];
  const denom = r0 * s1 - r1 * s0;
  if (Math.abs(denom) < 1e-12) return null;
  const qp0 = c[0] - a[0], qp1 = c[1] - a[1];
  const t = (qp0 * s1 - qp1 * s0) / denom;
  const u = (qp0 * r1 - qp1 * r0) / denom;
  if (t >= -eps && t <= 1 + eps && u >= -eps && u <= 1 + eps) {
    const tc = clamp(t, 0, 1);
    return [a[0] + r0 * tc, a[1] + r1 * tc];
  }
  return null;
}

/** Exact 3D triangle-triangle intersection test returning an intersection witness point when overlapping. */
export function trianglesIntersect3D(
  a0: Vec3, a1: Vec3, a2: Vec3,
  b0: Vec3, b1: Vec3, b2: Vec3,
): MutVec3 | null {
  const hits: MutVec3[] = [];
  const aEdges: [Vec3, Vec3][] = [[a0, a1], [a1, a2], [a2, a0]];
  const bEdges: [Vec3, Vec3][] = [[b0, b1], [b1, b2], [b2, b0]];

  for (const [p, q] of aEdges) {
    const hit = segmentTriangleIntersection(p, q, b0, b1, b2);
    if (hit) hits.push(hit);
  }
  for (const [p, q] of bEdges) {
    const hit = segmentTriangleIntersection(p, q, a0, a1, a2);
    if (hit) hits.push(hit);
  }
  if (hits.length > 0) {
    let sx = 0, sy = 0, sz = 0;
    for (const h of hits) { sx += h[0]; sy += h[1]; sz += h[2]; }
    return [sx / hits.length, sy / hits.length, sz / hits.length];
  }

  // Coplanar fallback: check if both triangles share a plane and overlap in 2D.
  const nA = cross(sub([a1[0], a1[1], a1[2]], [a0[0], a0[1], a0[2]]), sub([a2[0], a2[1], a2[2]], [a0[0], a0[1], a0[2]]));
  const nALen = Math.hypot(...nA);
  if (nALen <= 1e-12) return null;
  const uN = scale(nA, 1 / nALen);
  const d0 = dot(sub([b0[0], b0[1], b0[2]], [a0[0], a0[1], a0[2]]), uN);
  const d1 = dot(sub([b1[0], b1[1], b1[2]], [a0[0], a0[1], a0[2]]), uN);
  const d2 = dot(sub([b2[0], b2[1], b2[2]], [a0[0], a0[1], a0[2]]), uN);
  if (Math.abs(d0) > 1e-7 || Math.abs(d1) > 1e-7 || Math.abs(d2) > 1e-7) return null;

  const { uAxis, vAxis } = planeBasis(uN);
  const proj = (p: Vec3): Vec2 => {
    const rel = sub([p[0], p[1], p[2]], [a0[0], a0[1], a0[2]]);
    return [dot(rel, uAxis), dot(rel, vAxis)];
  };
  const unproj = (p2: Vec2): MutVec3 =>
    add([a0[0], a0[1], a0[2]], add(scale(uAxis, p2[0]), scale(vAxis, p2[1])));

  const pa0 = proj(a0), pa1 = proj(a1), pa2 = proj(a2);
  const pb0 = proj(b0), pb1 = proj(b1), pb2 = proj(b2);
  const coplanarHits: Vec2[] = [];
  if (pointInTriangle2D(pa0, pb0, pb1, pb2)) coplanarHits.push(pa0);
  if (pointInTriangle2D(pa1, pb0, pb1, pb2)) coplanarHits.push(pa1);
  if (pointInTriangle2D(pa2, pb0, pb1, pb2)) coplanarHits.push(pa2);
  if (pointInTriangle2D(pb0, pa0, pa1, pa2)) coplanarHits.push(pb0);
  if (pointInTriangle2D(pb1, pa0, pa1, pa2)) coplanarHits.push(pb1);
  if (pointInTriangle2D(pb2, pa0, pa1, pa2)) coplanarHits.push(pb2);
  const a2d: [Vec2, Vec2][] = [[pa0, pa1], [pa1, pa2], [pa2, pa0]];
  const b2d: [Vec2, Vec2][] = [[pb0, pb1], [pb1, pb2], [pb2, pb0]];
  for (const [e0, e1] of a2d) {
    for (const [f0, f1] of b2d) {
      const hit2 = segmentIntersect2D(e0, e1, f0, f1);
      if (hit2) coplanarHits.push(hit2);
    }
  }
  if (coplanarHits.length === 0) return null;
  let sx = 0, sy = 0;
  for (const h of coplanarHits) { sx += h[0]; sy += h[1]; }
  return unproj([sx / coplanarHits.length, sy / coplanarHits.length]);
}

/** Exact Euclidean distance and closest points between two 3D triangles. */
export function closestPointsTriangleTriangle3D(
  a0: Vec3, a1: Vec3, a2: Vec3,
  b0: Vec3, b1: Vec3, b2: Vec3,
): { distance: number; pointA: MutVec3; pointB: MutVec3; intersecting: boolean } {
  const hit = trianglesIntersect3D(a0, a1, a2, b0, b1, b2);
  if (hit) {
    return { distance: 0, pointA: hit, pointB: [...hit], intersecting: true };
  }

  let bestDistSq = Infinity;
  let bestA: MutVec3 = [a0[0], a0[1], a0[2]];
  let bestB: MutVec3 = [b0[0], b0[1], b0[2]];

  const aEdges: [Vec3, Vec3][] = [[a0, a1], [a1, a2], [a2, a0]];
  const bEdges: [Vec3, Vec3][] = [[b0, b1], [b1, b2], [b2, b0]];
  for (const [ea0, ea1] of aEdges) {
    for (const [eb0, eb1] of bEdges) {
      const seg = closestPointsSegmentSegment3D(ea0, ea1, eb0, eb1);
      if (seg.distanceSq < bestDistSq) {
        bestDistSq = seg.distanceSq;
        bestA = seg.pointA;
        bestB = seg.pointB;
      }
    }
  }

  for (const va of [a0, a1, a2]) {
    const q = closestPointOnTriangle3D(va, b0, b1, b2);
    const dSq = vec3DistSq(va, q);
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      bestA = [va[0], va[1], va[2]];
      bestB = q;
    }
  }
  for (const vb of [b0, b1, b2]) {
    const q = closestPointOnTriangle3D(vb, a0, a1, a2);
    const dSq = vec3DistSq(q, vb);
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      bestA = q;
      bestB = [vb[0], vb[1], vb[2]];
    }
  }

  return { distance: Math.sqrt(bestDistSq), pointA: bestA, pointB: bestB, intersecting: false };
}

/** 3-ray majority-vote parity test for checking whether a point lies inside a closed triangle mesh. */
export function pointInsideClosedMesh(
  point: Vec3,
  vertices: readonly MutVec3[],
  indices: readonly number[] | Uint32Array | Uint16Array,
): boolean {
  // Three mutually non-coplanar irrational-slope ray directions eliminate single-ray edge-grazing parity flakes.
  const dirs: readonly MutVec3[] = [
    [0.873145921, 0.341928371, 0.347492184],
    [-0.291847362, 0.893712451, 0.340749182],
    [0.371928461, -0.419283746, 0.828172934],
  ];
  let insideVotes = 0;
  for (let dIdx = 0; dIdx < dirs.length; dIdx++) {
    const dir = dirs[dIdx];
    let hits = 0;
    for (let i = 0; i < indices.length; i += 3) {
      const a = vertices[indices[i]];
      const b = vertices[indices[i + 1]];
      const c = vertices[indices[i + 2]];
      const e1x = b[0] - a[0], e1y = b[1] - a[1], e1z = b[2] - a[2];
      const e2x = c[0] - a[0], e2y = c[1] - a[1], e2z = c[2] - a[2];
      const px = dir[1] * e2z - dir[2] * e2y;
      const py = dir[2] * e2x - dir[0] * e2z;
      const pz = dir[0] * e2y - dir[1] * e2x;
      const det = e1x * px + e1y * py + e1z * pz;
      if (Math.abs(det) < 1e-12) continue;
      const invDet = 1 / det;
      const tx = point[0] - a[0], ty = point[1] - a[1], tz = point[2] - a[2];
      const u = (tx * px + ty * py + tz * pz) * invDet;
      if (u < 0 || u > 1) continue;
      const qx = ty * e1z - tz * e1y;
      const qy = tz * e1x - tx * e1z;
      const qz = tx * e1y - ty * e1x;
      const v = (dir[0] * qx + dir[1] * qy + dir[2] * qz) * invDet;
      if (v < 0 || u + v > 1) continue;
      const t = (e2x * qx + e2y * qy + e2z * qz) * invDet;
      if (t > 1e-9) hits++;
    }
    if ((hits & 1) === 1) insideVotes++;
  }
  return insideVotes >= 2;
}
