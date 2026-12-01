// Place on Face / Drag-on-Surface core geometry, frame alignment, surface raycasting,
// face-boundary clamping, and deterministic kernel feature lowering.
import { CadPartLimits, triangleBvh, type CadPartFeature, type TriangleBvh } from '@barocss/cad';
import { featureId } from '../doc/ids';
import type { Axis, BodyRef, ModelNode, PartInstance, PlaceOnFaceNode, StudioDoc } from '../doc/types';
import { DEG, type Mat3 } from '../util/rotation';
import type { DisplayMesh } from './mesh';
import { refusal } from './refusal';
import { add, cross, dot, len, scale, sub, unit, type Vec3 } from './vec3';

export interface SurfaceCandidate {
  readonly bodyIndex: number;
  readonly bodyKey: string;
  readonly mesh: DisplayMesh;
  readonly instanceId?: string;
}

export interface SurfaceRayHit {
  readonly t: number;
  readonly point: Vec3;
  readonly normal: Vec3;
  readonly tangent: Vec3;
  readonly bodyIndex: number;
  readonly bodyKey: string;
  readonly faceIndex: number;
  readonly faceKind: 'plane' | 'curved';
  readonly faceName: string;
  readonly instanceId?: string;
}

export interface PlaceOnFaceFrame {
  readonly matrix: Mat3;
  readonly eulerDeg: Vec3;
  readonly effectiveNormal: Vec3;
  readonly targetTangent: Vec3;
  readonly targetBitangent: Vec3;
  readonly anchorPoint: Vec3;
  readonly offset: Vec3;
}

const AXES: readonly Axis[] = ['x', 'y', 'z'];
const EPS = 1e-9;

function finiteVec3(value: unknown): value is Vec3 {
  return Array.isArray(value) && value.length === 3
    && value.every(entry => typeof entry === 'number' && Number.isFinite(entry));
}

function inRange(value: number): boolean {
  return Number.isFinite(value) && Math.abs(value) <= CadPartLimits.length;
}

function cleanAngleDeg(degrees: number): number {
  const quarter = Math.round(degrees / 90) * 90;
  if (Math.abs(degrees - quarter) < 1e-10) return quarter === 0 ? 0 : quarter;
  return Math.abs(degrees) < 1e-12 ? 0 : degrees;
}

function exactTrigDeg(degrees: number): { c: number; s: number } {
  const quarter = Math.round(degrees / 90);
  if (Math.abs(degrees - quarter * 90) < 1e-10) {
    const q = ((quarter % 4) + 4) % 4;
    return { c: [1, 0, -1, 0][q], s: [0, 1, 0, -1][q] };
  }
  const rad = degrees * DEG;
  return { c: Math.cos(rad), s: Math.sin(rad) };
}

/** Normalize a 3D vector; returns null if its length is below epsilon. */
export function safeUnit(v: readonly number[]): Vec3 | null {
  const l = len(v);
  return l > 1e-12 && Number.isFinite(l) ? [v[0] / l, v[1] / l, v[2] / l] : null;
}

/** Multiply a row-major 3x3 matrix by a 3D vector. */
export function matVec3(m: Mat3, v: readonly number[]): Vec3 {
  return [
    m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
    m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
    m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
  ];
}

/**
 * Deterministic unit tangent perpendicular to `up`.
 * - For horizontal faces (|up.z| >= 0.9): +X when up = +Z, yielding an identity frame on floors.
 * - For vertical walls & oblique slopes: horizontal tangent `cross([0,0,1], up)`.
 * - When `hint` is provided and not collinear with `up`, projects `hint` onto the tangent plane.
 */
export function canonicalTangent(up: readonly number[], hint?: readonly number[]): Vec3 {
  const u = safeUnit(up) ?? [0, 0, 1];
  if (hint) {
    const projected = sub(hint, scale(u, dot(hint, u)));
    const h = safeUnit(projected);
    if (h) return h;
  }
  const ref: Vec3 = Math.abs(u[2]) >= 0.9 ? [0, 1, 0] : [0, 0, 1];
  return safeUnit(cross(ref, u)) ?? [1, 0, 0];
}

/**
 * Compute the exact SO(3) rotation matrix aligning `sourceNormal` opposite to the effective
 * target normal (`targetNormal`, inverted when `flip` is true) with right-handed in-plane
 * `spinDeg` rotation about the effective target normal.
 */
export function placeOnFaceRotation(
  sourceNormal: readonly number[],
  targetNormal: readonly number[],
  spinDeg = 0,
  flip = false,
  sourceTangent?: readonly number[],
  targetTangent?: readonly number[],
): { matrix: Mat3; effectiveNormal: Vec3; targetTangent: Vec3; targetBitangent: Vec3 } {
  const nSrc = safeUnit(sourceNormal) ?? [0, 0, -1];
  const nDstRaw = safeUnit(targetNormal) ?? [0, 0, 1];
  const effectiveNormal: Vec3 = flip ? [-nDstRaw[0], -nDstRaw[1], -nDstRaw[2]] : nDstRaw;

  // Source right-handed frame: sUp = -sourceNormal points away from the mounting face.
  const sUp: Vec3 = [-nSrc[0], -nSrc[1], -nSrc[2]];
  const sT = canonicalTangent(sUp, sourceTangent);
  const sB = unit(cross(sUp, sT));

  // Target right-handed frame: tUp = effectiveNormal, rotated in-plane by spinDeg.
  const tUp = effectiveNormal;
  const tT0 = canonicalTangent(tUp, targetTangent);
  const tB0 = unit(cross(tUp, tT0));
  const { c, s } = exactTrigDeg(spinDeg);
  const tT = unit(add(scale(tT0, c), scale(tB0, s)));
  const tB = unit(cross(tUp, tT));

  // R = [tT tB tUp] * [sT sB sUp]^T
  const matrix: Mat3 = [
    tT[0] * sT[0] + tB[0] * sB[0] + tUp[0] * sUp[0],
    tT[0] * sT[1] + tB[0] * sB[1] + tUp[0] * sUp[1],
    tT[0] * sT[2] + tB[0] * sB[2] + tUp[0] * sUp[2],
    tT[1] * sT[0] + tB[1] * sB[0] + tUp[1] * sUp[0],
    tT[1] * sT[1] + tB[1] * sB[1] + tUp[1] * sUp[1],
    tT[1] * sT[2] + tB[1] * sB[2] + tUp[1] * sUp[2],
    tT[2] * sT[0] + tB[2] * sB[0] + tUp[2] * sUp[0],
    tT[2] * sT[1] + tB[2] * sB[1] + tUp[2] * sUp[1],
    tT[2] * sT[2] + tB[2] * sB[2] + tUp[2] * sUp[2],
  ];
  return { matrix, effectiveNormal, targetTangent: tT, targetBitangent: tB };
}

/**
 * Exact X -> Y -> Z Euler angles (degrees) such that Rz(z) * Ry(y) * Rx(x) = m.
 * Retains full float64 precision for oblique and curved surface normals.
 */
export function eulerXYZOfMatrix(m: Mat3): Vec3 {
  const sy = Math.max(-1, Math.min(1, -m[6]));
  if (Math.abs(sy) > 1 - 1e-12) {
    const ry = sy > 0 ? 90 : -90;
    const rz = cleanAngleDeg(Math.atan2(-m[1], m[4]) / DEG);
    return [0, ry, rz];
  }
  const rx = cleanAngleDeg(Math.atan2(m[7], m[8]) / DEG);
  const ry = cleanAngleDeg(Math.asin(sy) / DEG);
  const rz = cleanAngleDeg(Math.atan2(m[3], m[0]) / DEG);
  return [rx, ry, rz];
}

/** Compute the complete rigid placement frame for a body or instance. */
export function computePlaceOnFaceFrame(input: {
  sourceOrigin: readonly number[];
  sourceNormal: readonly number[];
  sourceTangent?: readonly number[];
  targetPoint: readonly number[];
  targetNormal: readonly number[];
  targetTangent?: readonly number[];
  gap: number;
  spinDeg: number;
  flip?: boolean;
}): PlaceOnFaceFrame {
  const { matrix, effectiveNormal, targetTangent, targetBitangent } = placeOnFaceRotation(
    input.sourceNormal,
    input.targetNormal,
    input.spinDeg,
    !!input.flip,
    input.sourceTangent,
    input.targetTangent,
  );
  const eulerDeg = eulerXYZOfMatrix(matrix);
  const anchorPoint = add(input.targetPoint, scale(effectiveNormal, input.gap));
  const offset = sub(anchorPoint, input.sourceOrigin);
  return { matrix, eulerDeg, effectiveNormal, targetTangent, targetBitangent, anchorPoint, offset };
}

/**
 * Apply a Place-on-Face transform to an assembly PartInstance, computing its deterministic
 * `position` and `rotation` (X->Y->Z degrees through the part's local origin).
 */
export function applyPlaceOnFaceToInstance(
  inst: PartInstance,
  input: {
    localOrigin: readonly number[];
    localNormal: readonly number[];
    localTangent?: readonly number[];
    targetPoint: readonly number[];
    targetNormal: readonly number[];
    targetTangent?: readonly number[];
    gap: number;
    spinDeg: number;
    flip?: boolean;
  },
): PartInstance {
  const { matrix, effectiveNormal } = placeOnFaceRotation(
    input.localNormal,
    input.targetNormal,
    input.spinDeg,
    !!input.flip,
    input.localTangent,
    input.targetTangent,
  );
  const euler = eulerXYZOfMatrix(matrix);
  const rotatedOrigin = matVec3(matrix, input.localOrigin);
  const anchor = add(input.targetPoint, scale(effectiveNormal, input.gap));
  const position = sub(anchor, rotatedOrigin);
  return { ...inst, rotation: euler, position };
}

/** Project a mesh onto its source tangent plane to find 2D footprint half-extents (halfU, halfV). */
export function sourceFootprintExtents(
  mesh: DisplayMesh,
  sourceOrigin: readonly number[],
  sourceNormal: readonly number[],
  sourceTangent?: readonly number[],
): { minU: number; maxU: number; minV: number; maxV: number; halfU: number; halfV: number } {
  const nSrc = safeUnit(sourceNormal) ?? [0, 0, -1];
  const sUp: Vec3 = [-nSrc[0], -nSrc[1], -nSrc[2]];
  const sT = canonicalTangent(sUp, sourceTangent);
  const sB = unit(cross(sUp, sT));
  const P = mesh.positions;
  let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
  for (let i = 0; i < P.length; i += 3) {
    const dx = P[i] - sourceOrigin[0], dy = P[i + 1] - sourceOrigin[1], dz = P[i + 2] - sourceOrigin[2];
    const u = dx * sT[0] + dy * sT[1] + dz * sT[2];
    const v = dx * sB[0] + dy * sB[1] + dz * sB[2];
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
  }
  if (!Number.isFinite(minU)) return { minU: 0, maxU: 0, minV: 0, maxV: 0, halfU: 0, halfV: 0 };
  return {
    minU,
    maxU,
    minV,
    maxV,
    halfU: Math.max(Math.abs(minU), Math.abs(maxU)),
    halfV: Math.max(Math.abs(minV), Math.abs(maxV)),
  };
}

/** 2D convex hull (Monotone Chain) in counter-clockwise order. */
function convexHull2D(points: readonly [number, number][]): [number, number][] {
  if (points.length <= 2) return points.map(p => [p[0], p[1]]);
  const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const dedup: [number, number][] = [];
  for (const p of sorted) {
    const prev = dedup[dedup.length - 1];
    if (!prev || Math.hypot(p[0] - prev[0], p[1] - prev[1]) > 1e-6) dedup.push(p);
  }
  if (dedup.length <= 2) return dedup;
  const cross2 = (o: [number, number], a: [number, number], b: [number, number]) =>
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: [number, number][] = [];
  for (const p of dedup) {
    while (lower.length >= 2 && cross2(lower[lower.length - 2], lower[lower.length - 1], p) <= 1e-9) lower.pop();
    lower.push(p);
  }
  const upper: [number, number][] = [];
  for (let i = dedup.length - 1; i >= 0; i--) {
    const p = dedup[i];
    while (upper.length >= 2 && cross2(upper[upper.length - 2], upper[upper.length - 1], p) <= 1e-9) upper.pop();
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return [...lower, ...upper];
}

/**
 * Clamp a surface hit point inward from the target face's boundary so a placed body's
 * footprint (halfU along targetTangent, halfV along targetBitangent) stays inside the face.
 */
export function clampPlaceOnFacePoint(input: {
  mesh: DisplayMesh;
  faceIndex: number;
  hitPoint: readonly number[];
  hitNormal: readonly number[];
  targetTangent: readonly number[];
  targetBitangent: readonly number[];
  halfU: number;
  halfV: number;
}): { point: Vec3; normal: Vec3 } {
  const { mesh, faceIndex, hitPoint, hitNormal, targetTangent, targetBitangent, halfU, halfV } = input;
  const face = mesh.faces[faceIndex];
  const fallbackNormal = safeUnit(hitNormal) ?? [0, 0, 1];
  const fallbackPoint: Vec3 = [hitPoint[0], hitPoint[1], hitPoint[2]];
  if (!face) return { point: fallbackPoint, normal: fallbackNormal };

  const P = mesh.positions;
  const F = mesh.faceOfVertex;
  const faceVerts: Vec3[] = [];
  for (let v = 0; v < F.length; v++) {
    if (F[v] === faceIndex) faceVerts.push([P[v * 3], P[v * 3 + 1], P[v * 3 + 2]]);
  }
  if (!faceVerts.length) return { point: fallbackPoint, normal: fallbackNormal };

  // 1. Exact cylindrical face clamping (axial + optional partial-arc angular clamping).
  if (face.exact?.kind === 'cylinder') {
    const c = face.exact.c;
    const a = safeUnit(face.exact.a) ?? [0, 0, 1];
    const r = face.exact.r;
    const e1 = canonicalTangent(a);
    const e2 = unit(cross(a, e1));
    let sMin = Infinity, sMax = -Infinity;
    const angles: number[] = [];
    for (const v of faceVerts) {
      const rel = sub(v, c);
      const s = dot(rel, a);
      if (s < sMin) sMin = s;
      if (s > sMax) sMax = s;
      const rad = sub(rel, scale(a, s));
      if (len(rad) > 1e-6) angles.push(Math.atan2(dot(rad, e2), dot(rad, e1)));
    }
    const relHit = sub(fallbackPoint, c);
    let sHit = dot(relHit, a);
    const axialMargin = Math.abs(dot(targetTangent, a)) * halfU + Math.abs(dot(targetBitangent, a)) * halfV;
    if (sMax - sMin <= 2 * axialMargin) sHit = (sMin + sMax) / 2;
    else sHit = Math.max(sMin + axialMargin, Math.min(sMax - axialMargin, sHit));

    const radHit = sub(relHit, scale(a, dot(relHit, a)));
    let theta = len(radHit) > 1e-9 ? Math.atan2(dot(radHit, e2), dot(radHit, e1)) : 0;

    // Detect whether the cylinder face is a partial arc (largest gap between sorted angles > 45°).
    if (angles.length >= 2) {
      angles.sort((x, y) => x - y);
      let maxGap = -1, maxIdx = 0;
      for (let i = 0; i < angles.length; i++) {
        const next = i + 1 < angles.length ? angles[i + 1] : angles[0] + 2 * Math.PI;
        const gap = next - angles[i];
        if (gap > maxGap) { maxGap = gap; maxIdx = i; }
      }
      if (maxGap > Math.PI / 4 && r > 1e-6) {
        const arcStart = angles[(maxIdx + 1) % angles.length];
        const arcSpan = 2 * Math.PI - maxGap;
        const circDir = unit(cross(a, add(scale(e1, Math.cos(theta)), scale(e2, Math.sin(theta)))));
        const circMargin = Math.abs(dot(targetTangent, circDir)) * halfU + Math.abs(dot(targetBitangent, circDir)) * halfV;
        const angMargin = circMargin / r;
        let relAng = theta - arcStart;
        while (relAng < 0) relAng += 2 * Math.PI;
        while (relAng >= 2 * Math.PI) relAng -= 2 * Math.PI;
        if (relAng > arcSpan + maxGap / 2) relAng -= 2 * Math.PI;
        if (arcSpan <= 2 * angMargin) relAng = arcSpan / 2;
        else relAng = Math.max(angMargin, Math.min(arcSpan - angMargin, relAng));
        theta = arcStart + relAng;
      }
    }

    const rDir = unit(add(scale(e1, Math.cos(theta)), scale(e2, Math.sin(theta))));
    const outSign = face.exact.out ?? (dot(rDir, fallbackNormal) >= 0 ? 1 : -1);
    const point = add(add(c, scale(a, sHit)), scale(rDir, r));
    const normal = scale(rDir, outSign);
    return { point, normal };
  }

  // 2. Planar face clamping via 2D convex hull inward half-plane projection.
  const tT = safeUnit(targetTangent) ?? canonicalTangent(fallbackNormal);
  const tB = safeUnit(targetBitangent) ?? unit(cross(fallbackNormal, tT));
  const origin: Vec3 = face.exact?.kind === 'plane' ? face.exact.o : face.centroid;
  const planeN = face.exact?.kind === 'plane' ? (safeUnit(face.exact.n) ?? fallbackNormal) : fallbackNormal;

  if (face.kind === 'plane' || face.exact?.kind === 'plane') {
    const pts2D: [number, number][] = faceVerts.map(v => {
      const rel = sub(v, origin);
      return [dot(rel, tT), dot(rel, tB)];
    });
    const hull = convexHull2D(pts2D);
    if (hull.length < 3) return { point: fallbackPoint, normal: planeN };

    const relHit = sub(fallbackPoint, origin);
    let qU = dot(relHit, tT);
    let qV = dot(relHit, tB);

    // Build inward half-planes offset by footprint support radius along each edge normal.
    const planes: { nx: number; ny: number; minD: number }[] = [];
    for (let i = 0; i < hull.length; i++) {
      const a = hull[i], b = hull[(i + 1) % hull.length];
      const ex = b[0] - a[0], ey = b[1] - a[1], el = Math.hypot(ex, ey);
      if (el < 1e-9) continue;
      // CCW hull: inward normal is (-ey, ex) / el.
      const nx = -ey / el, ny = ex / el;
      const support = Math.abs(nx) * halfU + Math.abs(ny) * halfV;
      const edgeD = nx * a[0] + ny * a[1];
      planes.push({ nx, ny, minD: edgeD + support });
    }

    // Check feasibility at the hull's centroid; if the footprint is larger than the face, center it.
    let cx = 0, cy = 0;
    for (const p of hull) { cx += p[0]; cy += p[1]; }
    cx /= hull.length;
    cy /= hull.length;
    const feasibleAtCenter = planes.every(pl => pl.nx * cx + pl.ny * cy >= pl.minD - 1e-6);
    if (!feasibleAtCenter) {
      qU = cx;
      qV = cy;
    } else {
      for (let iter = 0; iter < 16; iter++) {
        let moved = false;
        for (const pl of planes) {
          const d = pl.nx * qU + pl.ny * qV;
          if (d < pl.minD) {
            const push = pl.minD - d;
            qU += pl.nx * push;
            qV += pl.ny * push;
            moved = true;
          }
        }
        if (!moved) break;
      }
      // Guard against non-convexity / tight corners pushing outside: fall back to centroid if violated.
      if (planes.some(pl => pl.nx * qU + pl.ny * qV < pl.minD - 1e-3)) {
        qU = cx;
        qV = cy;
      }
    }

    const point = add(origin, add(scale(tT, qU), scale(tB, qV)));
    return { point, normal: planeN };
  }

  // 3. General curved face (sphere / cone / NURBS / SubD): clamp in local tangent frame & snap to closest face triangle.
  let uMin = Infinity, uMax = -Infinity, vMin = Infinity, vMax = -Infinity;
  for (const v of faceVerts) {
    const rel = sub(v, fallbackPoint);
    const u = dot(rel, tT), w = dot(rel, tB);
    if (u < uMin) uMin = u;
    if (u > uMax) uMax = u;
    if (w < vMin) vMin = w;
    if (w > vMax) vMax = w;
  }
  const du = uMax - uMin <= 2 * halfU ? (uMin + uMax) / 2 : Math.max(uMin + halfU, Math.min(uMax - halfU, 0));
  const dv = vMax - vMin <= 2 * halfV ? (vMin + vMax) / 2 : Math.max(vMin + halfV, Math.min(vMax - halfV, 0));
  if (Math.abs(du) < 1e-9 && Math.abs(dv) < 1e-9) return { point: fallbackPoint, normal: fallbackNormal };

  const target = add(fallbackPoint, add(scale(tT, du), scale(tB, dv)));
  return closestPointOnMeshFace(mesh, faceIndex, target, fallbackNormal);
}

/** Find the closest point and smooth interpolated normal on a specific face's triangles. */
function closestPointOnMeshFace(
  mesh: DisplayMesh,
  faceIndex: number,
  query: Vec3,
  fallbackNormal: Vec3,
): { point: Vec3; normal: Vec3 } {
  const P = mesh.positions, N = mesh.normals, I = mesh.indices, F = mesh.faceOfVertex;
  let bestD2 = Infinity;
  let bestPoint: Vec3 = query;
  let bestNormal: Vec3 = fallbackNormal;

  for (let t = 0; t < I.length; t += 3) {
    const ia = I[t], ib = I[t + 1], ic = I[t + 2];
    if (F[ia] !== faceIndex) continue;
    const a: Vec3 = [P[ia * 3], P[ia * 3 + 1], P[ia * 3 + 2]];
    const b: Vec3 = [P[ib * 3], P[ib * 3 + 1], P[ib * 3 + 2]];
    const c: Vec3 = [P[ic * 3], P[ic * 3 + 1], P[ic * 3 + 2]];
    const hit = closestPointOnTriangle(query, a, b, c);
    const dx = hit.point[0] - query[0], dy = hit.point[1] - query[1], dz = hit.point[2] - query[2];
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 < bestD2) {
      bestD2 = d2;
      bestPoint = hit.point;
      const nInterp: Vec3 = [
        hit.w * N[ia * 3] + hit.u * N[ib * 3] + hit.v * N[ic * 3],
        hit.w * N[ia * 3 + 1] + hit.u * N[ib * 3 + 1] + hit.v * N[ic * 3 + 1],
        hit.w * N[ia * 3 + 2] + hit.u * N[ib * 3 + 2] + hit.v * N[ic * 3 + 2],
      ];
      bestNormal = safeUnit(nInterp) ?? safeUnit(cross(sub(b, a), sub(c, a))) ?? fallbackNormal;
    }
  }
  return { point: bestPoint, normal: bestNormal };
}

function closestPointOnTriangle(p: Vec3, a: Vec3, b: Vec3, c: Vec3): { point: Vec3; w: number; u: number; v: number } {
  const ab = sub(b, a), ac = sub(c, a), ap = sub(p, a);
  const d1 = dot(ab, ap), d2 = dot(ac, ap);
  if (d1 <= 0 && d2 <= 0) return { point: a, w: 1, u: 0, v: 0 };
  const bp = sub(p, b), d3 = dot(ab, bp), d4 = dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) return { point: b, w: 0, u: 1, v: 0 };
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const u = d1 / (d1 - d3);
    return { point: add(a, scale(ab, u)), w: 1 - u, u, v: 0 };
  }
  const cp = sub(p, c), d5 = dot(ab, cp), d6 = dot(ac, cp);
  if (d6 >= 0 && d5 <= d6) return { point: c, w: 0, u: 0, v: 1 };
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const v = d2 / (d2 - d6);
    return { point: add(a, scale(ac, v)), w: 1 - v, u: 0, v };
  }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const t = (d4 - d3) / ((d4 - d3) + (d5 - d6));
    return { point: add(b, scale(sub(c, b), t)), w: 0, u: 1 - t, v: t };
  }
  const denom = 1 / (va + vb + vc);
  const u = vb * denom, v = vc * denom, w = 1 - u - v;
  return { point: add(a, add(scale(ab, u), scale(ac, v))), w, u, v };
}

interface CachedMeshBvh {
  readonly positions: DisplayMesh['positions'];
  readonly indices: DisplayMesh['indices'];
  readonly bvh: TriangleBvh;
}

const meshBvhCache = new WeakMap<DisplayMesh, CachedMeshBvh>();
let meshBvhStack = new Int32Array(256);

function growMeshBvhStack(): void {
  const next = new Int32Array(meshBvhStack.length * 2);
  next.set(meshBvhStack);
  meshBvhStack = next;
}

function getMeshBvh(mesh: DisplayMesh): TriangleBvh {
  const hit = meshBvhCache.get(mesh);
  if (hit && hit.positions === mesh.positions && hit.indices === mesh.indices) return hit.bvh;
  const bvh = triangleBvh(mesh.positions, mesh.indices);
  meshBvhCache.set(mesh, { positions: mesh.positions, indices: mesh.indices, bvh });
  return bvh;
}

function toStringSet(value: ReadonlySet<string> | readonly string[] | undefined): ReadonlySet<string> | undefined {
  if (!value) return undefined;
  return value instanceof Set ? value : new Set(value as readonly string[]);
}

function boxEnter(
  ox: number, oy: number, oz: number,
  dx: number, dy: number, dz: number,
  ix: number, iy: number, iz: number,
  minX: number, minY: number, minZ: number,
  maxX: number, maxY: number, maxZ: number,
  maxT: number,
): number {
  let t0 = 0, t1 = maxT;
  if (Math.abs(dx) < 1e-12) {
    if (ox < minX - 1e-6 || ox > maxX + 1e-6) return Infinity;
  } else {
    let a = (minX - ox) * ix, b = (maxX - ox) * ix;
    if (a > b) { const tmp = a; a = b; b = tmp; }
    if (a > t0) t0 = a;
    if (b < t1) t1 = b;
    if (t0 > t1) return Infinity;
  }
  if (Math.abs(dy) < 1e-12) {
    if (oy < minY - 1e-6 || oy > maxY + 1e-6) return Infinity;
  } else {
    let a = (minY - oy) * iy, b = (maxY - oy) * iy;
    if (a > b) { const tmp = a; a = b; b = tmp; }
    if (a > t0) t0 = a;
    if (b < t1) t1 = b;
    if (t0 > t1) return Infinity;
  }
  if (Math.abs(dz) < 1e-12) {
    if (oz < minZ - 1e-6 || oz > maxZ + 1e-6) return Infinity;
  } else {
    let a = (minZ - oz) * iz, b = (maxZ - oz) * iz;
    if (a > b) { const tmp = a; a = b; b = tmp; }
    if (a > t0) t0 = a;
    if (b < t1) t1 = b;
    if (t0 > t1) return Infinity;
  }
  return t0;
}

/**
 * Raycast across candidate body/instance meshes in float64 to locate the closest surface hit
 * and compute its exact outward normal (analytic plane, analytic cylinder, or smooth curved normal).
 */
export function sampleMeshSurfaceHit(
  candidates: readonly SurfaceCandidate[],
  rayOrigin: readonly number[],
  rayDir: readonly number[],
  options?: {
    skipBodyKeys?: ReadonlySet<string>;
    skipInstanceIds?: ReadonlySet<string>;
    bodies?: {
      include?: ReadonlySet<string> | readonly string[];
      exclude?: ReadonlySet<string> | readonly string[];
    };
  },
): SurfaceRayHit | null {
  const dir = safeUnit(rayDir);
  if (!dir) return null;
  const o = rayOrigin;
  const ox = o[0], oy = o[1], oz = o[2];
  const dx = dir[0], dy = dir[1], dz = dir[2];
  const ix = 1 / dx, iy = 1 / dy, iz = 1 / dz;
  const includeBodies = toStringSet(options?.bodies?.include);
  const excludeBodies = toStringSet(options?.bodies?.exclude);
  let bestT = Infinity;
  let best: {
    candidate: SurfaceCandidate;
    faceIndex: number;
    ia: number;
    ib: number;
    ic: number;
    u: number;
    v: number;
    triNormal: Vec3;
  } | null = null;

  const hitsAabb: { candidate: SurfaceCandidate; tEnter: number }[] = [];
  for (const candidate of candidates) {
    if (options?.skipBodyKeys?.has(candidate.bodyKey)) continue;
    if (candidate.instanceId && options?.skipInstanceIds?.has(candidate.instanceId)) continue;
    if (excludeBodies && (excludeBodies.has(candidate.bodyKey) || (candidate.instanceId && excludeBodies.has(candidate.instanceId)))) continue;
    if (includeBodies && !includeBodies.has(candidate.bodyKey) && !(candidate.instanceId && includeBodies.has(candidate.instanceId))) continue;
    const { mesh } = candidate;
    if (mesh.indices.length < 3) continue;
    const { min, max } = mesh.bounds;
    const tEnter = boxEnter(ox, oy, oz, dx, dy, dz, ix, iy, iz, min[0], min[1], min[2], max[0], max[1], max[2], Infinity);
    if (tEnter < Infinity) hitsAabb.push({ candidate, tEnter });
  }
  hitsAabb.sort((a, b) => a.tEnter - b.tEnter);

  for (let ci = 0; ci < hitsAabb.length; ci++) {
    const { candidate, tEnter } = hitsAabb[ci];
    if (tEnter >= bestT) break;
    const { mesh } = candidate;
    const bvh = getMeshBvh(mesh);
    const P = bvh.positions, I = bvh.indices, B = bvh.box, F = mesh.faceOfVertex;
    const pad = Math.max(1e-7, 1e-7 * bvh.size);
    let top = 0;
    meshBvhStack[top++] = 0;
    while (top > 0) {
      const node = meshBvhStack[--top];
      const nb = 6 * node;
      if (boxEnter(ox, oy, oz, dx, dy, dz, ix, iy, iz, B[nb] - pad, B[nb + 1] - pad, B[nb + 2] - pad, B[nb + 3] + pad, B[nb + 4] + pad, B[nb + 5] + pad, bestT) === Infinity) {
        continue;
      }
      const left = bvh.left[node];
      if (left < 0) {
        const end = bvh.start[node] + bvh.count[node];
        for (let k = bvh.start[node]; k < end; k++) {
          const tri = bvh.order[k], off = tri * 3;
          const ia = I[off], ib = I[off + 1], ic = I[off + 2];
          const ax = P[ia * 3], ay = P[ia * 3 + 1], az = P[ia * 3 + 2];
          const e1x = P[ib * 3] - ax, e1y = P[ib * 3 + 1] - ay, e1z = P[ib * 3 + 2] - az;
          const e2x = P[ic * 3] - ax, e2y = P[ic * 3 + 1] - ay, e2z = P[ic * 3 + 2] - az;
          const qx = dy * e2z - dz * e2y;
          const qy = dz * e2x - dx * e2z;
          const qz = dx * e2y - dy * e2x;
          const det = e1x * qx + e1y * qy + e1z * qz;
          if (Math.abs(det) < 1e-12) continue;
          const invDet = 1 / det;
          const sx = ox - ax, sy = oy - ay, sz = oz - az;
          const u = (sx * qx + sy * qy + sz * qz) * invDet;
          if (u < -1e-7 || u > 1 + 1e-7) continue;
          const rx = sy * e1z - sz * e1y;
          const ry = sz * e1x - sx * e1z;
          const rz = sx * e1y - sy * e1x;
          const v = (dx * rx + dy * ry + dz * rz) * invDet;
          if (v < -1e-7 || u + v > 1 + 1e-7) continue;
          const t = (e2x * rx + e2y * ry + e2z * rz) * invDet;
          if (t > 1e-6 && t < bestT) {
            bestT = t;
            const tn: Vec3 = [
              e1y * e2z - e1z * e2y,
              e1z * e2x - e1x * e2z,
              e1x * e2y - e1y * e2x,
            ];
            best = { candidate, faceIndex: F[ia], ia, ib, ic, u: Math.max(0, Math.min(1, u)), v: Math.max(0, Math.min(1, v)), triNormal: tn };
          }
        }
        continue;
      }
      const right = left + 1;
      const lb = 6 * left, rb = 6 * right;
      const tl = boxEnter(ox, oy, oz, dx, dy, dz, ix, iy, iz, B[lb] - pad, B[lb + 1] - pad, B[lb + 2] - pad, B[lb + 3] + pad, B[lb + 4] + pad, B[lb + 5] + pad, bestT);
      const tr = boxEnter(ox, oy, oz, dx, dy, dz, ix, iy, iz, B[rb] - pad, B[rb + 1] - pad, B[rb + 2] - pad, B[rb + 3] + pad, B[rb + 4] + pad, B[rb + 5] + pad, bestT);
      if (top + 2 > meshBvhStack.length) growMeshBvhStack();
      if (tl < tr) {
        if (tr < Infinity) meshBvhStack[top++] = right;
        if (tl < Infinity) meshBvhStack[top++] = left;
      } else {
        if (tl < Infinity) meshBvhStack[top++] = left;
        if (tr < Infinity) meshBvhStack[top++] = right;
      }
    }
  }

  if (!best) return null;
  const { candidate, faceIndex, ia, ib, ic, u, v, triNormal } = best;
  const { mesh } = candidate;
  const face = mesh.faces[faceIndex];
  const rawPoint: Vec3 = [o[0] + dir[0] * bestT, o[1] + dir[1] * bestT, o[2] + dir[2] * bestT];
  const w = Math.max(0, 1 - u - v);
  const N = mesh.normals;
  const interpNormal = safeUnit([
    w * N[ia * 3] + u * N[ib * 3] + v * N[ic * 3],
    w * N[ia * 3 + 1] + u * N[ib * 3 + 1] + v * N[ic * 3 + 1],
    w * N[ia * 3 + 2] + u * N[ib * 3 + 2] + v * N[ic * 3 + 2],
  ]) ?? safeUnit(triNormal) ?? [0, 0, 1];

  let point: Vec3 = rawPoint;
  let normal: Vec3 = interpNormal;
  let tangent: Vec3 = canonicalTangent(normal);

  if (face?.exact?.kind === 'plane') {
    const exactN = safeUnit(face.exact.n);
    if (exactN) {
      normal = exactN;
      point = sub(rawPoint, scale(exactN, dot(sub(rawPoint, face.exact.o), exactN)));
      tangent = canonicalTangent(normal);
    }
  } else if (face?.exact?.kind === 'cylinder') {
    const axis = safeUnit(face.exact.a);
    if (axis && face.exact.r > 0) {
      const rel = sub(rawPoint, face.exact.c);
      const axial = dot(rel, axis);
      const axisPt = add(face.exact.c, scale(axis, axial));
      const radial = sub(rel, scale(axis, axial));
      const rDir = safeUnit(radial);
      if (rDir) {
        const outSign = face.exact.out ?? (dot(rDir, interpNormal) >= 0 ? 1 : -1);
        point = add(axisPt, scale(rDir, face.exact.r));
        normal = scale(rDir, outSign);
        tangent = canonicalTangent(normal, axis);
      }
    }
  } else if (face?.kind === 'plane') {
    const planeN = safeUnit(face.normal);
    if (planeN) {
      normal = planeN;
      point = sub(rawPoint, scale(planeN, dot(sub(rawPoint, face.centroid), planeN)));
      tangent = canonicalTangent(normal);
    }
  }

  return {
    t: bestT,
    point,
    normal,
    tangent,
    bodyIndex: candidate.bodyIndex,
    bodyKey: candidate.bodyKey,
    faceIndex,
    faceKind: face?.kind ?? 'curved',
    faceName: face?.name.split('+')[0] ?? `face ${faceIndex}`,
    ...(candidate.instanceId ? { instanceId: candidate.instanceId } : {}),
  };
}

/** Validate a saved `place-on-face` node without invoking the kernel. */
export function placeOnFaceNodeProblem(node: unknown, index: number, nodes: readonly ModelNode[]): string | null {
  if (!node || typeof node !== 'object') return 'Place on face: invalid node.';
  const n = node as Partial<PlaceOnFaceNode>;
  if (n.version !== 1) return 'Place on face: unsupported version.';
  const parent = n.parent as Partial<BodyRef> | undefined;
  if (!parent || typeof parent !== 'object' || !Number.isInteger(parent.node) || parent.node! < 0 || parent.node! >= index
    || (parent.side !== 'solid' && parent.side !== 'positive' && parent.side !== 'negative')) {
    return 'Place on face: parent must reference a preceding body.';
  }
  if (!nodes[parent.node!]) return 'Place on face: parent body is missing.';
  if (!finiteVec3(n.sourceOrigin) || !n.sourceOrigin.every(inRange)) return 'Place on face: sourceOrigin must be within the native coordinate range.';
  if (!finiteVec3(n.sourceNormal) || !safeUnit(n.sourceNormal)) return 'Place on face: sourceNormal must be a non-zero finite vector.';
  if (n.sourceTangent !== undefined && (!finiteVec3(n.sourceTangent) || !safeUnit(n.sourceTangent))) {
    return 'Place on face: sourceTangent must be a non-zero finite vector.';
  }
  if (!finiteVec3(n.targetPoint) || !n.targetPoint.every(inRange)) return 'Place on face: targetPoint must be within the native coordinate range.';
  if (!finiteVec3(n.targetNormal) || !safeUnit(n.targetNormal)) return 'Place on face: targetNormal must be a non-zero finite vector.';
  if (n.targetTangent !== undefined && (!finiteVec3(n.targetTangent) || !safeUnit(n.targetTangent))) {
    return 'Place on face: targetTangent must be a non-zero finite vector.';
  }
  if (typeof n.gap !== 'number' || !Number.isFinite(n.gap) || Math.abs(n.gap) > CadPartLimits.length) {
    return `Place on face: gap must be between -${CadPartLimits.length} and ${CadPartLimits.length} mm.`;
  }
  if (typeof n.spinDeg !== 'number' || !Number.isFinite(n.spinDeg) || Math.abs(n.spinDeg) > 3600) {
    return 'Place on face: spinDeg must be a finite angle in degrees.';
  }
  if (n.flip !== undefined && typeof n.flip !== 'boolean') return 'Place on face: flip must be a boolean.';
  if (n.clampToFace !== undefined && typeof n.clampToFace !== 'boolean') return 'Place on face: clampToFace must be a boolean.';
  if (n.targetFaceName !== undefined && typeof n.targetFaceName !== 'string') return 'Place on face: targetFaceName must be a string.';
  return null;
}

/** Validate every `place-on-face` node in a saved document. */
export function placeOnFaceDocumentProblem(doc: Record<string, unknown>): string | null {
  if (!Array.isArray(doc.nodes)) return null;
  const nodes = doc.nodes as ModelNode[];
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (node && typeof node === 'object' && node.kind === 'place-on-face') {
      const problem = placeOnFaceNodeProblem(node, i, nodes);
      if (problem) return problem;
    }
  }
  return null;
}

/** Lower a `place-on-face` node into exact deterministic kernel `rotate` + `translate` features. */
export function placeOnFaceFeatures(
  doc: StudioDoc,
  node: PlaceOnFaceNode,
  index: number,
  prefix: readonly CadPartFeature[],
  parentFeatureId: string,
): CadPartFeature[] {
  const problem = placeOnFaceNodeProblem(node, index, doc.nodes);
  if (problem) throw refusal('VALUE', problem);

  const id = featureId(doc.nodes, index);
  const frame = computePlaceOnFaceFrame({
    sourceOrigin: node.sourceOrigin,
    sourceNormal: node.sourceNormal,
    sourceTangent: node.sourceTangent,
    targetPoint: node.targetPoint,
    targetNormal: node.targetNormal,
    targetTangent: node.targetTangent,
    gap: node.gap,
    spinDeg: node.spinDeg,
    flip: node.flip,
  });

  if (!frame.anchorPoint.every(inRange) || !frame.offset.every(inRange)) {
    throw refusal('VALUE', 'Place on face: the resulting placement exceeds the native coordinate range.');
  }

  const rotations = AXES
    .map((axis, k) => ({ axis, angle: frame.eulerDeg[k] }))
    .filter(step => Math.abs(step.angle) > EPS);

  if (prefix.length + rotations.length + 1 > CadPartLimits.features) {
    throw refusal('LIMIT', 'Place on face: the native feature limit was reached.');
  }

  const features: CadPartFeature[] = [];
  let target = parentFeatureId;
  const pivot: Vec3 = [node.sourceOrigin[0], node.sourceOrigin[1], node.sourceOrigin[2]];

  for (let k = 0; k < rotations.length; k++) {
    const step = rotations[k];
    const rotId = `${id}_pofR${k}`;
    if (rotId.length > 64 || prefix.some(f => f.id === rotId)
      || doc.nodes.some((_, i) => featureId(doc.nodes, i) === rotId)) {
      throw refusal('BAD_REFERENCE', 'Place on face: the native rotation feature ID is unavailable.');
    }
    features.push({ id: rotId, kind: 'rotate', target, axis: step.axis, angle: step.angle, pivot });
    target = rotId;
  }

  features.push({ id, kind: 'translate', target, offset: frame.offset });
  return features;
}
