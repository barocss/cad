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

interface Tri2D {
  readonly ax: number;
  readonly ay: number;
  readonly bx: number;
  readonly by: number;
  readonly cx: number;
  readonly cy: number;
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

interface Edge2D {
  readonly ax: number;
  readonly ay: number;
  readonly bx: number;
  readonly by: number;
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

interface HoleCircle2D {
  readonly u: number;
  readonly v: number;
  readonly r: number;
}

interface HalfPlane2D {
  readonly nx: number;
  readonly ny: number;
  readonly d: number;
}

interface MinkowskiPoly2D {
  readonly hasInterior: boolean;
  readonly planes: readonly HalfPlane2D[];
  readonly segments: readonly [number, number, number, number][];
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

interface Interval1D {
  readonly t0: number;
  readonly t1: number;
}

type ClampCandidate2D =
  | {
    readonly kind: 'segment';
    readonly ax: number;
    readonly ay: number;
    readonly bx: number;
    readonly by: number;
    readonly minX: number;
    readonly minY: number;
    readonly maxX: number;
    readonly maxY: number;
    readonly ownerEdge: number;
    readonly ownerCircle: number;
    readonly minD2: number;
  }
  | {
    readonly kind: 'arc';
    readonly cx: number;
    readonly cy: number;
    readonly r: number;
    readonly a0: number;
    readonly a1: number;
    readonly minX: number;
    readonly minY: number;
    readonly maxX: number;
    readonly maxY: number;
    readonly ownerCircle: number;
    readonly minD2: number;
  };

function signedArea2D(pts: readonly [number, number][]): number {
  let area2 = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    area2 += a[0] * b[1] - b[0] * a[1];
  }
  return area2 * 0.5;
}

function dist2ToSegment2D(px: number, py: number, ax: number, ay: number, bx: number, by: number): { d2: number; x: number; y: number; t: number } {
  const dx = bx - ax;
  const dy = by - ay;
  const l2 = dx * dx + dy * dy;
  const t = l2 > 1e-24 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2)) : 0;
  const x = ax + t * dx;
  const y = ay + t * dy;
  const rx = px - x;
  const ry = py - y;
  return { d2: rx * rx + ry * ry, x, y, t };
}

function closestAngleInArc2D(px: number, py: number, cx: number, cy: number, a0: number, a1: number): number {
  const mid = 0.5 * (a0 + a1);
  let ang = Math.atan2(py - cy, px - cx);
  ang += Math.round((mid - ang) / (2 * Math.PI)) * (2 * Math.PI);
  return Math.max(a0, Math.min(a1, ang));
}

function dist2ToArc2D(px: number, py: number, cx: number, cy: number, r: number, a0: number, a1: number): number {
  const th = closestAngleInArc2D(px, py, cx, cy, a0, a1);
  const dx = px - (cx + r * Math.cos(th));
  const dy = py - (cy + r * Math.sin(th));
  return dx * dx + dy * dy;
}

function pointInTriangles2D(u: number, v: number, triangles: readonly Tri2D[], eps: number): boolean {
  const eps2 = eps * eps;
  for (let i = 0; i < triangles.length; i++) {
    const tri = triangles[i];
    if (u < tri.minX - eps || u > tri.maxX + eps || v < tri.minY - eps || v > tri.maxY + eps) continue;
    const abx = tri.bx - tri.ax, aby = tri.by - tri.ay;
    const c1 = abx * (v - tri.ay) - aby * (u - tri.ax);
    if (c1 < 0 && c1 * c1 > eps2 * (abx * abx + aby * aby)) continue;
    const bcx = tri.cx - tri.bx, bcy = tri.cy - tri.by;
    const c2 = bcx * (v - tri.by) - bcy * (u - tri.bx);
    if (c2 < 0 && c2 * c2 > eps2 * (bcx * bcx + bcy * bcy)) continue;
    const cax = tri.ax - tri.cx, cay = tri.ay - tri.cy;
    const c3 = cax * (v - tri.cy) - cay * (u - tri.cx);
    if (c3 < 0 && c3 * c3 > eps2 * (cax * cax + cay * cay)) continue;
    return true;
  }
  return false;
}

function segmentIntersectsOpenRect2D(edge: Edge2D, minX: number, maxX: number, minY: number, maxY: number, eps: number): boolean {
  const x0 = minX + eps, x1 = maxX - eps;
  const y0 = minY + eps, y1 = maxY - eps;
  if (x0 >= x1 || y0 >= y1) return false;
  if (edge.maxX < x0 || edge.minX > x1 || edge.maxY < y0 || edge.minY > y1) return false;
  const dx = edge.bx - edge.ax;
  const dy = edge.by - edge.ay;
  let t0 = 0;
  let t1 = 1;
  const clip = (p: number, q: number): boolean => {
    if (Math.abs(p) < 1e-15) return q >= 0;
    const r = q / p;
    if (p < 0) {
      if (r > t1) return false;
      if (r > t0) t0 = r;
    } else {
      if (r < t0) return false;
      if (r < t1) t1 = r;
    }
    return true;
  };
  return clip(-dx, edge.ax - x0)
    && clip(dx, x1 - edge.ax)
    && clip(-dy, edge.ay - y0)
    && clip(dy, y1 - edge.ay)
    && t0 <= t1;
}

function segmentInsideTriangles2D(
  ax: number, ay: number, bx: number, by: number,
  triangles: readonly Tri2D[],
  edges: readonly Edge2D[],
  eps: number,
): boolean {
  if (!pointInTriangles2D(ax, ay, triangles, eps) || !pointInTriangles2D(bx, by, triangles, eps)) return false;
  const dx = bx - ax, dy = by - ay;
  const segLen = Math.hypot(dx, dy);
  if (segLen <= eps) return true;
  const minX = Math.min(ax, bx), maxX = Math.max(ax, bx);
  const minY = Math.min(ay, by), maxY = Math.max(ay, by);
  const cuts = [0, 1];
  for (const edge of edges) {
    if (edge.maxX < minX - eps || edge.minX > maxX + eps || edge.maxY < minY - eps || edge.minY > maxY + eps) continue;
    const ex = edge.bx - edge.ax, ey = edge.by - edge.ay;
    const denom = dx * ey - dy * ex;
    const qpx = edge.ax - ax, qpy = edge.ay - ay;
    if (Math.abs(denom) <= 1e-12 * segLen * Math.hypot(ex, ey)) {
      const edgeLen = Math.hypot(ex, ey);
      if (edgeLen > 1e-12 && Math.abs(dx * qpy - dy * qpx) <= eps * segLen) {
        const l2 = dx * dx + dy * dy;
        for (const [px, py] of [[edge.ax, edge.ay], [edge.bx, edge.by]] as const) {
          const t = ((px - ax) * dx + (py - ay) * dy) / l2;
          if (t > 1e-12 && t < 1 - 1e-12) cuts.push(t);
        }
      }
      continue;
    }
    const t = (qpx * ey - qpy * ex) / denom;
    const u = (qpx * dy - qpy * dx) / denom;
    if (t > 1e-12 && t < 1 - 1e-12 && u >= -1e-9 && u <= 1 + 1e-9) cuts.push(t);
  }
  cuts.sort((a, b) => a - b);
  for (let i = 0; i + 1 < cuts.length; i++) {
    if (cuts[i + 1] - cuts[i] <= 1e-12) continue;
    const mid = 0.5 * (cuts[i] + cuts[i + 1]);
    if (!pointInTriangles2D(ax + mid * dx, ay + mid * dy, triangles, eps)) return false;
  }
  return true;
}

function extractPlanarFaceGeometry(
  mesh: DisplayMesh,
  faceIndex: number,
  origin: Vec3,
  tT: Vec3,
  tB: Vec3,
  planeN: Vec3,
): {
  triangles: Tri2D[];
  edges: Edge2D[];
  holeCircles: HoleCircle2D[];
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  faceSize: number;
} {
  const P = mesh.positions, I = mesh.indices, F = mesh.faceOfVertex;
  const rawTris: {
    ax: number; ay: number; bx: number; by: number; cx: number; cy: number;
    cross2: number; minX: number; minY: number; maxX: number; maxY: number;
  }[] = [];
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;

  const project = (idx: number): [number, number] => {
    const o = idx * 3;
    const dx = P[o] - origin[0], dy = P[o + 1] - origin[1], dz = P[o + 2] - origin[2];
    const u = dx * tT[0] + dy * tT[1] + dz * tT[2];
    const v = dx * tB[0] + dy * tB[1] + dz * tB[2];
    if (u < minX) minX = u;
    if (u > maxX) maxX = u;
    if (v < minY) minY = v;
    if (v > maxY) maxY = v;
    return [u, v];
  };

  for (let t = 0; t < I.length; t += 3) {
    const ia = I[t], ib = I[t + 1], ic = I[t + 2];
    if (F[ia] !== faceIndex) continue;
    const [ax, ay] = project(ia);
    let [bx, by] = project(ib);
    let [cx, cy] = project(ic);
    let cross2 = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (cross2 < 0) {
      const tx = bx, ty = by;
      bx = cx; by = cy;
      cx = tx; cy = ty;
      cross2 = -cross2;
    }
    rawTris.push({
      ax, ay, bx, by, cx, cy, cross2,
      minX: Math.min(ax, bx, cx),
      minY: Math.min(ay, by, cy),
      maxX: Math.max(ax, bx, cx),
      maxY: Math.max(ay, by, cy),
    });
  }

  if (!rawTris.length || !Number.isFinite(minX)) {
    return { triangles: [], edges: [], holeCircles: [], minX: 0, minY: 0, maxX: 0, maxY: 0, faceSize: 1 };
  }

  const faceSize = Math.max(1, maxX - minX, maxY - minY);
  const areaEps = 1e-14 * faceSize * faceSize;
  const triangles: Tri2D[] = [];
  for (const tri of rawTris) {
    if (tri.cross2 > areaEps) {
      triangles.push({
        ax: tri.ax, ay: tri.ay, bx: tri.bx, by: tri.by, cx: tri.cx, cy: tri.cy,
        minX: tri.minX, minY: tri.minY, maxX: tri.maxX, maxY: tri.maxY,
      });
    }
  }
  if (!triangles.length) {
    return { triangles: [], edges: [], holeCircles: [], minX, minY, maxX, maxY, faceSize };
  }

  // Weld 2D vertices within tolerance so merged coplanar faces share canonical edge endpoints.
  const weldTol = (P instanceof Float32Array ? 1e-5 : 1e-8) * faceSize;
  const weldTol2 = weldTol * weldTol;
  const cellSize = Math.max(weldTol * 4, 1e-6);
  const grid = new Map<string, number[]>();
  const verts: [number, number][] = [];

  const intern = (x: number, y: number): number => {
    const gx = Math.floor(x / cellSize);
    const gy = Math.floor(y / cellSize);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const bucket = grid.get(`${gx + dx},${gy + dy}`);
        if (!bucket) continue;
        for (const id of bucket) {
          const p = verts[id];
          const rx = p[0] - x, ry = p[1] - y;
          if (rx * rx + ry * ry <= weldTol2) return id;
        }
      }
    }
    const id = verts.length;
    verts.push([x, y]);
    const key = `${gx},${gy}`;
    const list = grid.get(key);
    if (list) list.push(id);
    else grid.set(key, [id]);
    return id;
  };

  // Cancel shared internal directed edges (u->v cancels v->u).
  const counts = new Map<string, { lo: number; hi: number; net: number }>();
  const addDirected = (u: number, v: number) => {
    if (u === v) return;
    const lo = u < v ? u : v;
    const hi = u < v ? v : u;
    const delta = u < v ? 1 : -1;
    const key = `${lo}:${hi}`;
    const entry = counts.get(key);
    if (entry) entry.net += delta;
    else counts.set(key, { lo, hi, net: delta });
  };

  for (const tri of triangles) {
    const va = intern(tri.ax, tri.ay);
    const vb = intern(tri.bx, tri.by);
    const vc = intern(tri.cx, tri.cy);
    if (va === vb || vb === vc || vc === va) continue;
    addDirected(va, vb);
    addDirected(vb, vc);
    addDirected(vc, va);
  }

  let edges: Edge2D[] = [];
  for (const entry of counts.values()) {
    if (entry.net === 0) continue;
    const count = Math.abs(entry.net);
    const a = verts[entry.net > 0 ? entry.lo : entry.hi];
    const b = verts[entry.net > 0 ? entry.hi : entry.lo];
    const edge: Edge2D = {
      ax: a[0], ay: a[1], bx: b[0], by: b[1],
      minX: Math.min(a[0], b[0]), minY: Math.min(a[1], b[1]),
      maxX: Math.max(a[0], b[0]), maxY: Math.max(a[1], b[1]),
    };
    for (let k = 0; k < count; k++) edges.push(edge);
  }

  // Handle T-junction seams between merged coplanar B-rep faces by splitting opposing collinear overlaps.
  if (edges.length > 1) {
    let hasOppositeOverlap = false;
    for (let i = 0; i < edges.length && !hasOppositeOverlap; i++) {
      const a = edges[i];
      const adx = a.bx - a.ax, ady = a.by - a.ay;
      const al = Math.hypot(adx, ady);
      if (al <= weldTol) continue;
      for (let j = i + 1; j < edges.length; j++) {
        const b = edges[j];
        if (a.maxX < b.minX - weldTol || a.minX > b.maxX + weldTol || a.maxY < b.minY - weldTol || a.minY > b.maxY + weldTol) continue;
        const bdx = b.bx - b.ax, bdy = b.by - b.ay;
        const bl = Math.hypot(bdx, bdy);
        if (bl <= weldTol) continue;
        if ((adx * bdx + ady * bdy) / (al * bl) < -0.999) {
          hasOppositeOverlap = true;
          break;
        }
      }
    }
    if (hasOppositeOverlap) {
      const splitVerts = new Map<string, [number, number]>();
      for (const e of edges) {
        const ka = `${intern(e.ax, e.ay)}`;
        if (!splitVerts.has(ka)) splitVerts.set(ka, [e.ax, e.ay]);
        const kb = `${intern(e.bx, e.by)}`;
        if (!splitVerts.has(kb)) splitVerts.set(kb, [e.bx, e.by]);
      }
      const uniquePts = [...splitVerts.values()];
      const splitCounts = new Map<string, { lo: number; hi: number; net: number }>();
      const addSplit = (u: number, v: number) => {
        if (u === v) return;
        const lo = u < v ? u : v;
        const hi = u < v ? v : u;
        const delta = u < v ? 1 : -1;
        const key = `${lo}:${hi}`;
        const entry = splitCounts.get(key);
        if (entry) entry.net += delta;
        else splitCounts.set(key, { lo, hi, net: delta });
      };
      for (const e of edges) {
        const dx = e.bx - e.ax, dy = e.by - e.ay;
        const l2 = dx * dx + dy * dy;
        const l = Math.sqrt(l2);
        if (l <= weldTol) continue;
        const tEps = weldTol / l;
        const ts: { t: number; id: number }[] = [
          { t: 0, id: intern(e.ax, e.ay) },
          { t: 1, id: intern(e.bx, e.by) },
        ];
        for (const p of uniquePts) {
          if (p[0] < e.minX - weldTol || p[0] > e.maxX + weldTol || p[1] < e.minY - weldTol || p[1] > e.maxY + weldTol) continue;
          const t = ((p[0] - e.ax) * dx + (p[1] - e.ay) * dy) / l2;
          if (t <= tEps || t >= 1 - tEps) continue;
          const px = e.ax + t * dx, py = e.ay + t * dy;
          if (Math.hypot(p[0] - px, p[1] - py) <= weldTol) {
            ts.push({ t, id: intern(p[0], p[1]) });
          }
        }
        ts.sort((a, b) => a.t - b.t);
        for (let k = 0; k + 1 < ts.length; k++) {
          if (ts[k].id !== ts[k + 1].id) addSplit(ts[k].id, ts[k + 1].id);
        }
      }
      edges = [];
      for (const entry of splitCounts.values()) {
        if (entry.net === 0) continue;
        const count = Math.abs(entry.net);
        const a = verts[entry.net > 0 ? entry.lo : entry.hi];
        const b = verts[entry.net > 0 ? entry.hi : entry.lo];
        const edge: Edge2D = {
          ax: a[0], ay: a[1], bx: b[0], by: b[1],
          minX: Math.min(a[0], b[0]), minY: Math.min(a[1], b[1]),
          maxX: Math.max(a[0], b[0]), maxY: Math.max(a[1], b[1]),
        };
        for (let k = 0; k < count; k++) edges.push(edge);
      }
    }
  }

  // Detect full closed circular holes from DisplayEdge nativeCircle metadata so curved holes keep exact radius clearance.
  const holeCircles: HoleCircle2D[] = [];
  const L = mesh.edgeLines;
  const ES = mesh.edgeOfSegment;
  for (const edge of mesh.edges) {
    const nc = edge.nativeCircle;
    if (!nc || !(nc.radius > 1e-6)) continue;
    if (edge.faces[0] !== faceIndex && edge.faces[1] !== faceIndex) continue;
    const ncNormal = safeUnit(nc.normal);
    if (!ncNormal || Math.abs(dot(ncNormal, planeN)) < 1 - 1e-6) continue;
    const relCentre = sub(nc.centre, origin);
    if (Math.abs(dot(relCentre, planeN)) > 1e-4 * Math.max(1, nc.radius)) continue;
    if (len(sub(edge.a, edge.b)) > 1e-5 * Math.max(1, nc.radius)) continue;

    const hcU = dot(relCentre, tT);
    const hcV = dot(relCentre, tB);
    const r = nc.radius;
    const rTol = 1e-4 * Math.max(1, r);

    let absAngleSum = 0;
    let coveredBins = 0;
    let validCircle = true;
    let segCount = 0;
    for (let s = 0; s < ES.length; s += 2) {
      if (ES[s] !== edge.index) continue;
      const off = s * 3;
      const au = (L[off] - origin[0]) * tT[0] + (L[off + 1] - origin[1]) * tT[1] + (L[off + 2] - origin[2]) * tT[2] - hcU;
      const av = (L[off] - origin[0]) * tB[0] + (L[off + 1] - origin[1]) * tB[1] + (L[off + 2] - origin[2]) * tB[2] - hcV;
      const bu = (L[off + 3] - origin[0]) * tT[0] + (L[off + 4] - origin[1]) * tT[1] + (L[off + 5] - origin[2]) * tT[2] - hcU;
      const bv = (L[off + 3] - origin[0]) * tB[0] + (L[off + 4] - origin[1]) * tB[1] + (L[off + 5] - origin[2]) * tB[2] - hcV;
      if (Math.abs(Math.hypot(au, av) - r) > rTol || Math.abs(Math.hypot(bu, bv) - r) > rTol) {
        validCircle = false;
        break;
      }
      const dAng = Math.abs(Math.atan2(au * bv - av * bu, au * bu + av * bv));
      absAngleSum += dAng;
      const midAng = (Math.atan2(av + bv, au + bu) + 2 * Math.PI) % (2 * Math.PI);
      const bin = Math.min(15, Math.floor((midAng / (2 * Math.PI)) * 16));
      coveredBins |= 1 << bin;
      segCount++;
    }
    if (!validCircle || segCount < 4 || absAngleSum < 2 * Math.PI - 1e-2 || coveredBins !== 0xffff) continue;

    const delta = Math.min(r * 0.02, 1e-3);
    const probeEps = 1e-9 * faceSize;
    let emptyInside = true;
    let hasOutsideMaterial = false;
    for (let k = 0; k < 8; k++) {
      const ang = (k * Math.PI) / 4;
      const ca = Math.cos(ang), sa = Math.sin(ang);
      if (pointInTriangles2D(hcU + (r - delta) * ca, hcV + (r - delta) * sa, triangles, probeEps)) {
        emptyInside = false;
        break;
      }
      if (pointInTriangles2D(hcU + (r + delta) * ca, hcV + (r + delta) * sa, triangles, probeEps)) {
        hasOutsideMaterial = true;
      }
    }
    if (!emptyInside || !hasOutsideMaterial) continue;

    if (!holeCircles.some(h => Math.hypot(h.u - hcU, h.v - hcV) <= 1e-5 && Math.abs(h.r - r) <= 1e-5)) {
      holeCircles.push({ u: hcU, v: hcV, r });
    }
  }

  return { triangles, edges, holeCircles, minX, minY, maxX, maxY, faceSize };
}

function buildEdgeMinkowskiPolygon(edge: Edge2D, halfU: number, halfV: number): MinkowskiPoly2D {
  const { ax, ay, bx, by } = edge;
  const dx = bx - ax;
  const dy = by - ay;
  let verts: [number, number][];
  if (Math.abs(dx) <= 1e-12 || Math.abs(dy) <= 1e-12) {
    const minX = Math.min(ax, bx) - halfU;
    const maxX = Math.max(ax, bx) + halfU;
    const minY = Math.min(ay, by) - halfV;
    const maxY = Math.max(ay, by) + halfV;
    if (maxX - minX <= 1e-12 || maxY - minY <= 1e-12) {
      return {
        hasInterior: false,
        planes: [],
        segments: [[minX, minY, maxX, maxY]],
        minX, minY, maxX, maxY,
      };
    }
    verts = [
      [minX, minY],
      [maxX, minY],
      [maxX, maxY],
      [minX, maxY],
    ];
  } else {
    const ux = dx >= 0 ? halfU : -halfU;
    const uy = dy >= 0 ? halfV : -halfV;
    const raw: [number, number][] = [
      [ax - ux, ay + uy],
      [bx - ux, by + uy],
      [bx + ux, by + uy],
      [bx + ux, by - uy],
      [ax + ux, ay - uy],
      [ax - ux, ay - uy],
    ];
    if (signedArea2D(raw) < 0) raw.reverse();
    verts = [];
    for (const p of raw) {
      const prev = verts[verts.length - 1];
      if (!prev || Math.hypot(p[0] - prev[0], p[1] - prev[1]) > 1e-12) verts.push(p);
    }
    if (verts.length > 1 && Math.hypot(verts[0][0] - verts[verts.length - 1][0], verts[0][1] - verts[verts.length - 1][1]) <= 1e-12) {
      verts.pop();
    }
  }

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const segments: [number, number, number, number][] = [];
  const planes: HalfPlane2D[] = [];
  for (let i = 0; i < verts.length; i++) {
    const p0 = verts[i];
    const p1 = verts[(i + 1) % verts.length];
    if (p0[0] < minX) minX = p0[0];
    if (p0[0] > maxX) maxX = p0[0];
    if (p0[1] < minY) minY = p0[1];
    if (p0[1] > maxY) maxY = p0[1];
    const ex = p1[0] - p0[0], ey = p1[1] - p0[1];
    const el = Math.hypot(ex, ey);
    if (el <= 1e-12) continue;
    segments.push([p0[0], p0[1], p1[0], p1[1]]);
    const nx = -ey / el, ny = ex / el;
    planes.push({ nx, ny, d: nx * p0[0] + ny * p0[1] });
  }
  const hasInterior = planes.length >= 3 && Math.abs(signedArea2D(verts)) > 1e-16;
  return { hasInterior, planes, segments, minX, minY, maxX, maxY };
}

function boxPlanes2D(minX: number, minY: number, maxX: number, maxY: number): readonly HalfPlane2D[] {
  return [
    { nx: 1, ny: 0, d: minX },
    { nx: -1, ny: 0, d: -maxX },
    { nx: 0, ny: 1, d: minY },
    { nx: 0, ny: -1, d: -maxY },
  ];
}

function strictlyInsideHalfPlanes2D(planes: readonly HalfPlane2D[], x: number, y: number, eps: number): boolean {
  for (let i = 0; i < planes.length; i++) {
    const pl = planes[i];
    if (pl.nx * x + pl.ny * y <= pl.d + eps) return false;
  }
  return true;
}

function subtractInterval1D(
  intervals: readonly Interval1D[],
  a: number,
  b: number,
  incA: boolean,
  incB: boolean,
): Interval1D[] {
  if (!intervals.length || a > b) return [...intervals];
  const out: Interval1D[] = [];
  for (let i = 0; i < intervals.length; i++) {
    const iv = intervals[i];
    if (b < iv.t0 || (b === iv.t0 && !incB) || a > iv.t1 || (a === iv.t1 && !incA)) {
      out.push(iv);
      continue;
    }
    if (a > iv.t0 || (a === iv.t0 && !incA)) {
      out.push({ t0: iv.t0, t1: a });
    }
    if (b < iv.t1 || (b === iv.t1 && !incB)) {
      out.push({ t0: b, t1: iv.t1 });
    }
  }
  return out;
}

function intersectIntervals1D(a: readonly Interval1D[], b: readonly Interval1D[]): Interval1D[] {
  const out: Interval1D[] = [];
  for (const ia of a) {
    for (const ib of b) {
      const t0 = Math.max(ia.t0, ib.t0);
      const t1 = Math.min(ia.t1, ib.t1);
      if (t0 <= t1) out.push({ t0, t1 });
    }
  }
  return out;
}

function clipSegmentHalfPlanesRange(
  p0x: number, p0y: number, p1x: number, p1y: number,
  planes: readonly HalfPlane2D[],
  inset: number,
): Interval1D | null {
  let t0 = 0;
  let t1 = 1;
  for (let i = 0; i < planes.length; i++) {
    const pl = planes[i];
    const f0 = pl.nx * p0x + pl.ny * p0y - (pl.d + inset);
    const f1 = pl.nx * p1x + pl.ny * p1y - (pl.d + inset);
    if (f0 <= 0 && f1 <= 0) return null;
    if (f0 >= 0 && f1 >= 0) continue;
    const df = f1 - f0;
    const t = f0 / (f0 - f1);
    if (df > 0) {
      if (t > t0) t0 = t;
    } else {
      if (t < t1) t1 = t;
    }
    if (t0 > t1) return null;
  }
  return t1 > t0 ? { t0, t1 } : null;
}

function clipSegmentByHalfPlanes(
  intervals: Interval1D[],
  p0x: number, p0y: number, p1x: number, p1y: number,
  planes: readonly HalfPlane2D[],
  eps: number,
): Interval1D[] {
  if (!intervals.length) return intervals;
  const deep = clipSegmentHalfPlanesRange(p0x, p0y, p1x, p1y, planes, eps);
  if (!deep || deep.t1 - deep.t0 <= 1e-14) return intervals;
  const exact = clipSegmentHalfPlanesRange(p0x, p0y, p1x, p1y, planes, 0);
  if (!exact) return intervals;
  const inc0 = exact.t0 === 0 && strictlyInsideHalfPlanes2D(planes, p0x, p0y, eps);
  const inc1 = exact.t1 === 1 && strictlyInsideHalfPlanes2D(planes, p1x, p1y, eps);
  return subtractInterval1D(intervals, exact.t0, exact.t1, inc0, inc1);
}

function clipSegmentByDisk(
  intervals: Interval1D[],
  p0x: number, p0y: number, p1x: number, p1y: number,
  cx: number, cy: number, r: number,
  eps: number,
): Interval1D[] {
  if (!intervals.length || r <= eps) return intervals;
  const vx = p1x - p0x, vy = p1y - p0y;
  const A = vx * vx + vy * vy;
  if (A <= 1e-24) return intervals;
  const dx = p0x - cx, dy = p0y - cy;
  const B = 2 * (dx * vx + dy * vy);
  const rIn = r - eps;
  const discIn = B * B - 4 * A * (dx * dx + dy * dy - rIn * rIn);
  if (discIn <= 0) return intervals;
  const sqIn = Math.sqrt(discIn);
  const in0 = Math.max(0, (-B - sqIn) / (2 * A));
  const in1 = Math.min(1, (-B + sqIn) / (2 * A));
  if (in1 - in0 <= 1e-14) return intervals;

  const disc = Math.max(0, B * B - 4 * A * (dx * dx + dy * dy - r * r));
  const sq = Math.sqrt(disc);
  const t0 = Math.max(0, (-B - sq) / (2 * A));
  const t1 = Math.min(1, (-B + sq) / (2 * A));
  const inc0 = t0 === 0 && Math.hypot(dx, dy) < rIn;
  const inc1 = t1 === 1 && Math.hypot(p1x - cx, p1y - cy) < rIn;
  return subtractInterval1D(intervals, t0, t1, inc0, inc1);
}

function clipArcHalfPlanesRange(
  cx: number, cy: number, r: number, a0: number, a1: number,
  planes: readonly HalfPlane2D[],
  inset: number,
): Interval1D[] {
  let hit: Interval1D[] = [{ t0: a0, t1: a1 }];
  const mid = 0.5 * (a0 + a1);
  for (let i = 0; i < planes.length; i++) {
    const pl = planes[i];
    const rhs = (pl.d + inset) - (pl.nx * cx + pl.ny * cy);
    if (rhs >= r) return [];
    if (rhs <= -r) continue;
    const phi = Math.atan2(pl.ny, pl.nx);
    const delta = Math.acos(Math.max(-1, Math.min(1, rhs / r)));
    const kMid = Math.round((mid - phi) / (2 * Math.PI));
    const wins: Interval1D[] = [];
    for (let k = kMid - 1; k <= kMid + 1; k++) {
      const shift = 2 * Math.PI * k;
      const u = Math.max(a0, phi - delta + shift);
      const v = Math.min(a1, phi + delta + shift);
      if (u <= v) wins.push({ t0: u, t1: v });
    }
    hit = intersectIntervals1D(hit, wins);
    if (!hit.length) return [];
  }
  return hit;
}

function clipArcByHalfPlanes(
  intervals: Interval1D[],
  cx: number, cy: number, r: number, a0: number, a1: number,
  planes: readonly HalfPlane2D[],
  eps: number,
): Interval1D[] {
  if (!intervals.length) return intervals;
  const deep = clipArcHalfPlanesRange(cx, cy, r, a0, a1, planes, eps);
  if (!deep.some(iv => iv.t1 - iv.t0 > 1e-13)) return intervals;
  const exact = clipArcHalfPlanesRange(cx, cy, r, a0, a1, planes, 0);
  if (!exact.length) return intervals;
  const p0x = cx + r * Math.cos(a0), p0y = cy + r * Math.sin(a0);
  const p1x = cx + r * Math.cos(a1), p1y = cy + r * Math.sin(a1);
  const startInside = strictlyInsideHalfPlanes2D(planes, p0x, p0y, eps);
  const endInside = strictlyInsideHalfPlanes2D(planes, p1x, p1y, eps);
  let next = intervals;
  for (const iv of exact) {
    next = subtractInterval1D(next, iv.t0, iv.t1, iv.t0 === a0 && startInside, iv.t1 === a1 && endInside);
    if (!next.length) break;
  }
  return next;
}

function clipArcByDisk(
  intervals: Interval1D[],
  cx: number, cy: number, r: number, a0: number, a1: number,
  dcx: number, dcy: number, dr: number,
  eps: number,
): Interval1D[] {
  if (!intervals.length || dr <= eps) return intervals;
  const dx = dcx - cx, dy = dcy - cy;
  const D = Math.hypot(dx, dy);
  const drIn = dr - eps;
  if (D <= 1e-12) {
    if (r < drIn) return [];
    return intervals;
  }
  const thrIn = (r * r + D * D - drIn * drIn) / (2 * r * D);
  if (thrIn >= 1) return intervals;
  const phi = Math.atan2(dy, dx);
  const mid = 0.5 * (a0 + a1);
  const kMid = Math.round((mid - phi) / (2 * Math.PI));
  if (thrIn > -1) {
    const deltaIn = Math.acos(Math.max(-1, Math.min(1, thrIn)));
    let overlaps = false;
    for (let k = kMid - 1; k <= kMid + 1; k++) {
      const shift = 2 * Math.PI * k;
      const u = Math.max(a0, phi - deltaIn + shift);
      const v = Math.min(a1, phi + deltaIn + shift);
      if (v - u > 1e-13) { overlaps = true; break; }
    }
    if (!overlaps) return intervals;
  }
  const thr = (r * r + D * D - dr * dr) / (2 * r * D);
  const p0Inside = Math.hypot(cx + r * Math.cos(a0) - dcx, cy + r * Math.sin(a0) - dcy) < drIn;
  const p1Inside = Math.hypot(cx + r * Math.cos(a1) - dcx, cy + r * Math.sin(a1) - dcy) < drIn;
  if (thr <= -1) {
    return subtractInterval1D(intervals, a0, a1, p0Inside, p1Inside);
  }
  if (thr >= 1) return intervals;
  const delta = Math.acos(Math.max(-1, Math.min(1, thr)));
  let next = intervals;
  for (let k = kMid - 1; k <= kMid + 1; k++) {
    const shift = 2 * Math.PI * k;
    const u = Math.max(a0, phi - delta + shift);
    const v = Math.min(a1, phi + delta + shift);
    if (u <= v) {
      next = subtractInterval1D(next, u, v, u === a0 && p0Inside, v === a1 && p1Inside);
      if (!next.length) break;
    }
  }
  return next;
}

function clampPointInTrimmedPlanarFace(
  mesh: DisplayMesh,
  faceIndex: number,
  fallbackPoint: Vec3,
  origin: Vec3,
  planeN: Vec3,
  tT: Vec3,
  tB: Vec3,
  halfU: number,
  halfV: number,
): { point: Vec3; normal: Vec3 } {
  const geom = extractPlanarFaceGeometry(mesh, faceIndex, origin, tT, tB, planeN);
  if (!geom.triangles.length || !geom.edges.length) {
    throw refusal('VALUE', 'Place on face: target face geometry is unavailable for Inside face clamping.');
  }

  const { triangles, edges, holeCircles, minX: fMinX, minY: fMinY, maxX: fMaxX, maxY: fMaxY, faceSize } = geom;
  const eps = 1e-9 * faceSize;
  const relHit = sub(fallbackPoint, origin);
  const qU = dot(relHit, tT);
  const qV = dot(relHit, tB);

  const uThin = halfU <= eps;
  const vThin = halfV <= eps;

  const isFeasible = (u: number, v: number): boolean => {
    if (!pointInTriangles2D(u, v, triangles, eps)) return false;
    for (let i = 0; i < holeCircles.length; i++) {
      const hc = holeCircles[i];
      const dx = Math.max(0, Math.abs(u - hc.u) - halfU);
      const dy = Math.max(0, Math.abs(v - hc.v) - halfV);
      const minR = hc.r - eps;
      if (minR > 0 && dx * dx + dy * dy < minR * minR) return false;
    }
    if (uThin && vThin) return true;
    if (uThin) return segmentInsideTriangles2D(u, v - halfV, u, v + halfV, triangles, edges, eps);
    if (vThin) return segmentInsideTriangles2D(u - halfU, v, u + halfU, v, triangles, edges, eps);
    const rMinX = u - halfU, rMaxX = u + halfU;
    const rMinY = v - halfV, rMaxY = v + halfV;
    if (rMinX < fMinX - eps || rMaxX > fMaxX + eps || rMinY < fMinY - eps || rMaxY > fMaxY + eps) return false;
    for (let i = 0; i < edges.length; i++) {
      if (segmentIntersectsOpenRect2D(edges[i], rMinX, rMaxX, rMinY, rMaxY, eps)) return false;
    }
    return true;
  };

  if (isFeasible(qU, qV)) {
    const point = add(origin, add(scale(tT, qU), scale(tB, qV)));
    return { point, normal: planeN };
  }

  let bestD2 = Infinity;
  let bestPoint: [number, number] | null = null;

  if (uThin && vThin) {
    for (const edge of edges) {
      const proj = dist2ToSegment2D(qU, qV, edge.ax, edge.ay, edge.bx, edge.by);
      if (proj.d2 < bestD2 && isFeasible(proj.x, proj.y)) {
        bestD2 = proj.d2;
        bestPoint = [proj.x, proj.y];
      }
    }
    for (const hc of holeCircles) {
      const d = Math.hypot(qU - hc.u, qV - hc.v);
      const ang = d > 1e-12 ? Math.atan2(qV - hc.v, qU - hc.u) : 0;
      const px = hc.u + hc.r * Math.cos(ang);
      const py = hc.v + hc.r * Math.sin(ang);
      const rx = qU - px, ry = qV - py;
      const d2 = rx * rx + ry * ry;
      if (d2 < bestD2 && isFeasible(px, py)) {
        bestD2 = d2;
        bestPoint = [px, py];
      }
    }
    if (!bestPoint) {
      throw refusal('VALUE', 'Place on face: the selected footprint does not fit inside the target face.');
    }
    const point = add(origin, add(scale(tT, bestPoint[0]), scale(tB, bestPoint[1])));
    return { point, normal: planeN };
  }

  const polys = edges.map(edge => buildEdgeMinkowskiPolygon(edge, halfU, halfV));
  const holeShapes = holeCircles.map(hc => ({
    u: hc.u,
    v: hc.v,
    r: hc.r,
    wide: boxPlanes2D(hc.u - halfU - hc.r, hc.v - halfV, hc.u + halfU + hc.r, hc.v + halfV),
    tall: boxPlanes2D(hc.u - halfU, hc.v - halfV - hc.r, hc.u + halfU, hc.v + halfV + hc.r),
    corners: [
      [hc.u + halfU, hc.v + halfV],
      [hc.u - halfU, hc.v + halfV],
      [hc.u - halfU, hc.v - halfV],
      [hc.u + halfU, hc.v - halfV],
    ] as const,
    minX: hc.u - halfU - hc.r,
    minY: hc.v - halfV - hc.r,
    maxX: hc.u + halfU + hc.r,
    maxY: hc.v + halfV + hc.r,
  }));

  const seenSegs = new Set<string>();
  const candidates: ClampCandidate2D[] = [];
  const pushSegment = (ax: number, ay: number, bx: number, by: number, ownerEdge: number, ownerCircle: number) => {
    const sMinX = Math.min(ax, bx), sMaxX = Math.max(ax, bx);
    const sMinY = Math.min(ay, by), sMaxY = Math.max(ay, by);
    if (sMaxX < fMinX - eps || sMinX > fMaxX + eps || sMaxY < fMinY - eps || sMinY > fMaxY + eps) return;
    const kx0 = Math.round(ax * 1e9), ky0 = Math.round(ay * 1e9);
    const kx1 = Math.round(bx * 1e9), ky1 = Math.round(by * 1e9);
    const forward = kx0 < kx1 || (kx0 === kx1 && ky0 <= ky1);
    const segKey = forward ? `${kx0},${ky0}:${kx1},${ky1}` : `${kx1},${ky1}:${kx0},${ky0}`;
    if (seenSegs.has(segKey)) return;
    seenSegs.add(segKey);
    const minD2 = dist2ToSegment2D(qU, qV, ax, ay, bx, by).d2;
    candidates.push({
      kind: 'segment',
      ax, ay, bx, by,
      minX: sMinX, minY: sMinY, maxX: sMaxX, maxY: sMaxY,
      ownerEdge, ownerCircle, minD2,
    });
  };

  for (let i = 0; i < polys.length; i++) {
    for (const [ax, ay, bx, by] of polys[i].segments) {
      pushSegment(ax, ay, bx, by, i, -1);
    }
  }
  for (let ci = 0; ci < holeShapes.length; ci++) {
    const hs = holeShapes[ci];
    pushSegment(hs.u + halfU + hs.r, hs.v - halfV, hs.u + halfU + hs.r, hs.v + halfV, -1, ci);
    pushSegment(hs.u - halfU - hs.r, hs.v - halfV, hs.u - halfU - hs.r, hs.v + halfV, -1, ci);
    pushSegment(hs.u - halfU, hs.v + halfV + hs.r, hs.u + halfU, hs.v + halfV + hs.r, -1, ci);
    pushSegment(hs.u - halfU, hs.v - halfV - hs.r, hs.u + halfU, hs.v - halfV - hs.r, -1, ci);
    const quads: readonly [number, number, number, number][] = [
      [hs.corners[0][0], hs.corners[0][1], 0, Math.PI / 2],
      [hs.corners[1][0], hs.corners[1][1], Math.PI / 2, Math.PI],
      [hs.corners[2][0], hs.corners[2][1], Math.PI, 1.5 * Math.PI],
      [hs.corners[3][0], hs.corners[3][1], 1.5 * Math.PI, 2 * Math.PI],
    ];
    for (const [cx, cy, a0, a1] of quads) {
      const minX = cx - hs.r, minY = cy - hs.r, maxX = cx + hs.r, maxY = cy + hs.r;
      if (maxX < fMinX - eps || minX > fMaxX + eps || maxY < fMinY - eps || minY > fMaxY + eps) continue;
      candidates.push({
        kind: 'arc',
        cx, cy, r: hs.r, a0, a1,
        minX, minY, maxX, maxY,
        ownerCircle: ci,
        minD2: dist2ToArc2D(qU, qV, cx, cy, hs.r, a0, a1),
      });
    }
  }

  candidates.sort((a, b) => a.minD2 - b.minD2);

  const tryPoint = (x: number, y: number) => {
    const dx = qU - x, dy = qV - y;
    const d2 = dx * dx + dy * dy;
    if (d2 < bestD2 && isFeasible(x, y)) {
      bestD2 = d2;
      bestPoint = [x, y];
    }
  };

  for (let c = 0; c < candidates.length; c++) {
    const cand = candidates[c];
    if (cand.minD2 >= bestD2 - 1e-12) break;

    if (cand.kind === 'segment') {
      let intervals: Interval1D[] = [{ t0: 0, t1: 1 }];
      for (let m = 0; m < polys.length && intervals.length; m++) {
        if (m === cand.ownerEdge) continue;
        const poly = polys[m];
        if (!poly.hasInterior) continue;
        if (cand.maxX < poly.minX - eps || cand.minX > poly.maxX + eps || cand.maxY < poly.minY - eps || cand.minY > poly.maxY + eps) continue;
        intervals = clipSegmentByHalfPlanes(intervals, cand.ax, cand.ay, cand.bx, cand.by, poly.planes, eps);
      }
      for (let ci = 0; ci < holeShapes.length && intervals.length; ci++) {
        if (ci === cand.ownerCircle) continue;
        const hs = holeShapes[ci];
        if (cand.maxX < hs.minX - eps || cand.minX > hs.maxX + eps || cand.maxY < hs.minY - eps || cand.minY > hs.maxY + eps) continue;
        intervals = clipSegmentByHalfPlanes(intervals, cand.ax, cand.ay, cand.bx, cand.by, hs.wide, eps);
        intervals = clipSegmentByHalfPlanes(intervals, cand.ax, cand.ay, cand.bx, cand.by, hs.tall, eps);
        for (const [cx, cy] of hs.corners) {
          intervals = clipSegmentByDisk(intervals, cand.ax, cand.ay, cand.bx, cand.by, cx, cy, hs.r, eps);
        }
      }
      const dx = cand.bx - cand.ax, dy = cand.by - cand.ay;
      const l2 = dx * dx + dy * dy;
      const tRaw = l2 > 1e-24 ? ((qU - cand.ax) * dx + (qV - cand.ay) * dy) / l2 : 0;
      for (const iv of intervals) {
        const t = Math.max(iv.t0, Math.min(iv.t1, tRaw));
        const px = cand.ax + t * dx, py = cand.ay + t * dy;
        const rx = qU - px, ry = qV - py;
        if (rx * rx + ry * ry < bestD2) {
          if (isFeasible(px, py)) {
            bestD2 = rx * rx + ry * ry;
            bestPoint = [px, py];
          } else if (uThin || vThin) {
            tryPoint(cand.ax + iv.t0 * dx, cand.ay + iv.t0 * dy);
            tryPoint(cand.ax + iv.t1 * dx, cand.ay + iv.t1 * dy);
          }
        }
      }
    } else {
      let intervals: Interval1D[] = [{ t0: cand.a0, t1: cand.a1 }];
      for (let m = 0; m < polys.length && intervals.length; m++) {
        const poly = polys[m];
        if (!poly.hasInterior) continue;
        if (cand.maxX < poly.minX - eps || cand.minX > poly.maxX + eps || cand.maxY < poly.minY - eps || cand.minY > poly.maxY + eps) continue;
        intervals = clipArcByHalfPlanes(intervals, cand.cx, cand.cy, cand.r, cand.a0, cand.a1, poly.planes, eps);
      }
      for (let ci = 0; ci < holeShapes.length && intervals.length; ci++) {
        if (ci === cand.ownerCircle) continue;
        const hs = holeShapes[ci];
        if (cand.maxX < hs.minX - eps || cand.minX > hs.maxX + eps || cand.maxY < hs.minY - eps || cand.minY > hs.maxY + eps) continue;
        intervals = clipArcByHalfPlanes(intervals, cand.cx, cand.cy, cand.r, cand.a0, cand.a1, hs.wide, eps);
        intervals = clipArcByHalfPlanes(intervals, cand.cx, cand.cy, cand.r, cand.a0, cand.a1, hs.tall, eps);
        for (const [cx, cy] of hs.corners) {
          intervals = clipArcByDisk(intervals, cand.cx, cand.cy, cand.r, cand.a0, cand.a1, cx, cy, hs.r, eps);
        }
      }
      for (const iv of intervals) {
        const th = closestAngleInArc2D(qU, qV, cand.cx, cand.cy, iv.t0, iv.t1);
        tryPoint(cand.cx + cand.r * Math.cos(th), cand.cy + cand.r * Math.sin(th));
      }
    }
  }

  if (!bestPoint) {
    throw refusal('VALUE', 'Place on face: the selected footprint does not fit inside the target face.');
  }

  const point = add(origin, add(scale(tT, bestPoint[0]), scale(tB, bestPoint[1])));
  return { point, normal: planeN };
}

/**
 * Clamp a surface hit point inward from the target face's boundary so a placed body's
 * footprint (halfU along targetTangent, halfV along targetBitangent) stays inside the face.
 * Throws a refusal when no valid placement inside the trimmed face exists.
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
  if (!face) {
    throw refusal('VALUE', 'Place on face: target face geometry is unavailable for Inside face clamping.');
  }

  const P = mesh.positions;
  const F = mesh.faceOfVertex;
  const faceVerts: Vec3[] = [];
  for (let v = 0; v < F.length; v++) {
    if (F[v] === faceIndex) faceVerts.push([P[v * 3], P[v * 3 + 1], P[v * 3 + 2]]);
  }
  if (!faceVerts.length) {
    throw refusal('VALUE', 'Place on face: target face geometry is unavailable for Inside face clamping.');
  }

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
    if (sMax - sMin < 2 * axialMargin - 1e-6) {
      throw refusal('VALUE', 'Place on face: the selected footprint does not fit inside the target face.');
    }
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
        if (arcSpan < 2 * angMargin - 1e-6) {
          throw refusal('VALUE', 'Place on face: the selected footprint does not fit inside the target face.');
        }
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

  // 2. Planar face clamping against the actual trimmed polygon with holes and concave notches.
  const tT = safeUnit(targetTangent) ?? canonicalTangent(fallbackNormal);
  const tB = safeUnit(targetBitangent) ?? unit(cross(fallbackNormal, tT));
  const origin: Vec3 = face.exact?.kind === 'plane' ? face.exact.o : face.centroid;
  const planeN = face.exact?.kind === 'plane' ? (safeUnit(face.exact.n) ?? fallbackNormal) : fallbackNormal;

  if (face.kind === 'plane' || face.exact?.kind === 'plane') {
    return clampPointInTrimmedPlanarFace(mesh, faceIndex, fallbackPoint, origin, planeN, tT, tB, halfU, halfV);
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
  if (uMax - uMin < 2 * halfU - 1e-6 || vMax - vMin < 2 * halfV - 1e-6) {
    throw refusal('VALUE', 'Place on face: the selected footprint does not fit inside the target face.');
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
