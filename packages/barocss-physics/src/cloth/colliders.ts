// General cloth colliders: sphere, box (AABB/OBB), capsule, plane, and triangle-mesh proxy (#4936).
// Includes exact signed-distance & outward projection, chord-sagitta triangle protection,
// and honest per-collider penetration diagnostics (never masking unchecked colliders as 0).
import { PhysicsError } from '../types.js';
import type { QuatXYZW, Vec3 } from '../types.js';
import { closestPointOnTriangleBarycentric } from './constraints.js';

export const CLOTH_MAX_COLLIDERS = 128;
export const CLOTH_MAX_PROXY_VERTICES = 50_000;
export const CLOTH_MAX_PROXY_TRIANGLES = 50_000;

interface ClothColliderBase {
  readonly id: string;
  /** Surface clearance offset in meters (>= 0, default 0.002). */
  readonly clearanceM?: number;
  /** When false, collider is skipped and explicitly reported as unchecked (never reported as 0 penetration). */
  readonly enabled?: boolean;
}

export type ClothColliderInput =
  | (ClothColliderBase & {
      readonly kind: 'sphere';
      readonly centerM: Vec3;
      readonly radiusM: number;
    })
  | (ClothColliderBase & {
      readonly kind: 'box';
      readonly centerM: Vec3;
      readonly halfExtentsM: Vec3;
      /** Optional local-to-world unit quaternion [x, y, z, w] for OBBs (defaults to identity AABB). */
      readonly orientationXYZW?: QuatXYZW;
    })
  | (ClothColliderBase & {
      readonly kind: 'capsule';
      readonly startM: Vec3;
      readonly endM: Vec3;
      readonly radiusM: number;
    })
  | (ClothColliderBase & {
      readonly kind: 'plane';
      readonly originM: Vec3;
      readonly normal: Vec3;
    })
  | (ClothColliderBase & {
      readonly kind: 'triangle-mesh';
      readonly positionsM: Float64Array | readonly number[];
      readonly indices: Uint32Array | Uint16Array | readonly number[];
      /** When true (default), uses angle-weighted pseudo-normals for exact signed inside/outside distance. */
      readonly closed?: boolean;
    });

export interface ClothColliderDiagnostic {
  readonly id: string;
  readonly kind: ClothColliderInput['kind'];
  readonly checked: boolean;
  readonly status: 'checked' | 'unchecked';
  readonly uncheckedReason: string | null;
  readonly maxVertexPenetrationM: number | null;
  readonly maxTrianglePenetrationM: number | null;
  readonly contactingVertexCount: number | null;
}

interface ProxyBvh {
  readonly P: Float64Array;
  readonly I: Uint32Array;
  readonly box: Float64Array;
  readonly left: Int32Array;
  readonly start: Int32Array;
  readonly count: Int32Array;
  readonly order: Uint32Array;
  readonly faceNormals: Float64Array;
  readonly vertexNormals: Float64Array;
  readonly edgeNormals: ReadonlyMap<string, Vec3>;
}

export type CompiledClothCollider =
  | {
      readonly id: string;
      readonly kind: 'sphere';
      readonly enabled: boolean;
      readonly clearanceM: number;
      readonly cx: number; readonly cy: number; readonly cz: number;
      readonly radiusM: number;
    }
  | {
      readonly id: string;
      readonly kind: 'box';
      readonly enabled: boolean;
      readonly clearanceM: number;
      readonly cx: number; readonly cy: number; readonly cz: number;
      readonly hx: number; readonly hy: number; readonly hz: number;
      /** 3x3 local-to-world rotation matrix rows (r00..r22). */
      readonly r: Float64Array;
      /** Precomputed world-space AABB expanded by clearanceM for fast triangle culling. */
      readonly minX: number; readonly minY: number; readonly minZ: number;
      readonly maxX: number; readonly maxY: number; readonly maxZ: number;
    }
  | {
      readonly id: string;
      readonly kind: 'capsule';
      readonly enabled: boolean;
      readonly clearanceM: number;
      readonly ax: number; readonly ay: number; readonly az: number;
      readonly bx: number; readonly by: number; readonly bz: number;
      readonly abx: number; readonly aby: number; readonly abz: number;
      readonly abLenSq: number;
      readonly perpX: number; readonly perpY: number; readonly perpZ: number;
      readonly radiusM: number;
    }
  | {
      readonly id: string;
      readonly kind: 'plane';
      readonly enabled: boolean;
      readonly clearanceM: number;
      readonly ox: number; readonly oy: number; readonly oz: number;
      readonly nx: number; readonly ny: number; readonly nz: number;
    }
  | {
      readonly id: string;
      readonly kind: 'triangle-mesh';
      readonly enabled: boolean;
      readonly clearanceM: number;
      readonly closed: boolean;
      readonly bvh: ProxyBvh;
    };

function failCloth(reason: string, entityIds: readonly string[] = []): never {
  throw new PhysicsError('INVALID_CONFIG', reason, {
    operation: 'create',
    phase: 'admission',
    domain: 'cloth',
    entityIds,
    accepted: null,
  });
}

function assertVec3(v: unknown, label: string, id: string): readonly [number, number, number] {
  if (!Array.isArray(v) || v.length !== 3) failCloth(`${label} must be a 3D vector`, [id]);
  const [x, y, z] = v;
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
    failCloth(`${label} contains non-finite coordinates`, [id]);
  }
  return [x, y, z];
}

function quatToRot3(q: QuatXYZW | undefined, id: string): Float64Array {
  const m = new Float64Array(9);
  if (q === undefined) {
    m[0] = 1; m[4] = 1; m[8] = 1;
    return m;
  }
  if (!Array.isArray(q) || q.length !== 4 || !q.every(Number.isFinite)) {
    failCloth(`box collider "${id}" orientationXYZW must be a finite 4-element quaternion`, [id]);
  }
  const [x, y, z, w] = q;
  const norm = Math.hypot(x, y, z, w);
  if (!(Math.abs(norm - 1) <= 1e-3)) {
    failCloth(`box collider "${id}" orientationXYZW must be a unit quaternion (norm=${norm})`, [id]);
  }
  const ix = x / norm, iy = y / norm, iz = z / norm, iw = w / norm;
  const xx = ix * ix, yy = iy * iy, zz = iz * iz;
  const xy = ix * iy, xz = ix * iz, yz = iy * iz;
  const wx = iw * ix, wy = iw * iy, wz = iw * iz;
  m[0] = 1 - 2 * (yy + zz); m[1] = 2 * (xy - wz);     m[2] = 2 * (xz + wy);
  m[3] = 2 * (xy + wz);     m[4] = 1 - 2 * (xx + zz); m[5] = 2 * (yz - wx);
  m[6] = 2 * (xz - wy);     m[7] = 2 * (yz + wx);     m[8] = 1 - 2 * (xx + yy);
  return m;
}

const edgeKey = (a: number, b: number): string => (a < b ? `${a}_${b}` : `${b}_${a}`);

function buildProxyBvh(P: Float64Array, I: Uint32Array, id: string): ProxyBvh {
  const nv = P.length / 3;
  const nt = I.length / 3;
  const faceNormals = new Float64Array(nt * 3);
  const vertexNormals = new Float64Array(nv * 3);
  const edgeNormalSum = new Map<string, [number, number, number]>();

  for (let t = 0; t < nt; t++) {
    const a = I[3 * t], b = I[3 * t + 1], c = I[3 * t + 2];
    if (a === b || b === c || a === c) {
      failCloth(`triangle-mesh collider "${id}" contains degenerate triangle ${t} with repeated vertices`, [id]);
    }
    const ia = 3 * a, ib = 3 * b, ic = 3 * c;
    const abx = P[ib] - P[ia], aby = P[ib + 1] - P[ia + 1], abz = P[ib + 2] - P[ia + 2];
    const acx = P[ic] - P[ia], acy = P[ic + 1] - P[ia + 1], acz = P[ic + 2] - P[ia + 2];
    const bcx = P[ic] - P[ib], bcy = P[ic + 1] - P[ib + 1], bcz = P[ic + 2] - P[ib + 2];
    const nx = aby * acz - abz * acy;
    const ny = abz * acx - abx * acz;
    const nz = abx * acy - aby * acx;
    const area2 = Math.hypot(nx, ny, nz);
    if (!(area2 > 1e-15)) {
      failCloth(`triangle-mesh collider "${id}" contains zero-area degenerate triangle ${t}`, [id]);
    }
    const unx = nx / area2, uny = ny / area2, unz = nz / area2;
    faceNormals[3 * t] = unx; faceNormals[3 * t + 1] = uny; faceNormals[3 * t + 2] = unz;

    // Angle-weighted vertex pseudo-normals (Baerentzen & Aanaes 2005)
    const lab = Math.hypot(abx, aby, abz);
    const lac = Math.hypot(acx, acy, acz);
    const lbc = Math.hypot(bcx, bcy, bcz);
    const clampDot = (v: number): number => Math.max(-1, Math.min(1, v));
    const angA = Math.acos(clampDot((abx * acx + aby * acy + abz * acz) / (lab * lac)));
    const angB = Math.acos(clampDot((-abx * bcx - aby * bcy - abz * bcz) / (lab * lbc)));
    const angC = Math.acos(clampDot((acx * bcx + acy * bcy + acz * bcz) / (lac * lbc)));
    vertexNormals[ia] += angA * unx; vertexNormals[ia + 1] += angA * uny; vertexNormals[ia + 2] += angA * unz;
    vertexNormals[ib] += angB * unx; vertexNormals[ib + 1] += angB * uny; vertexNormals[ib + 2] += angB * unz;
    vertexNormals[ic] += angC * unx; vertexNormals[ic + 1] += angC * uny; vertexNormals[ic + 2] += angC * unz;

    const pairs: [number, number][] = [[a, b], [b, c], [c, a]];
    for (let k = 0; k < 3; k++) {
      const ek = edgeKey(pairs[k][0], pairs[k][1]);
      const sum = edgeNormalSum.get(ek);
      if (sum) { sum[0] += unx; sum[1] += uny; sum[2] += unz; }
      else edgeNormalSum.set(ek, [unx, uny, unz]);
    }
  }

  for (let v = 0; v < nv; v++) {
    const o = 3 * v;
    const len = Math.hypot(vertexNormals[o], vertexNormals[o + 1], vertexNormals[o + 2]);
    if (len > 0) {
      vertexNormals[o] /= len; vertexNormals[o + 1] /= len; vertexNormals[o + 2] /= len;
    }
  }
  const edgeNormals = new Map<string, Vec3>();
  for (const [ek, s] of edgeNormalSum) {
    const len = Math.hypot(s[0], s[1], s[2]);
    edgeNormals.set(ek, len > 0 ? [s[0] / len, s[1] / len, s[2] / len] : [0, 1, 0]);
  }

  // Median-split AABB BVH (leafSize = 4)
  const leaf = 4;
  const cx = new Float64Array(3 * nt);
  const order = new Uint32Array(nt);
  for (let t = 0; t < nt; t++) {
    order[t] = t;
    const a = 3 * I[3 * t], b = 3 * I[3 * t + 1], c = 3 * I[3 * t + 2];
    cx[3 * t] = (P[a] + P[b] + P[c]) / 3;
    cx[3 * t + 1] = (P[a + 1] + P[b + 1] + P[c + 1]) / 3;
    cx[3 * t + 2] = (P[a + 2] + P[b + 2] + P[c + 2]) / 3;
  }
  const cap = Math.max(1, 2 * nt);
  const box = new Float64Array(6 * cap);
  const left = new Int32Array(cap).fill(-1);
  const start = new Int32Array(cap);
  const count = new Int32Array(cap);
  const todo = new Int32Array(3 * cap);
  let nodes = 1, top = 0;
  todo[top++] = 0; todo[top++] = 0; todo[top++] = nt;

  const selectAxis = (axis: number, lo: number, hi: number, k: number): void => {
    while (hi > lo) {
      const pivot = cx[3 * order[(lo + hi) >> 1] + axis];
      let i = lo, j = hi;
      while (i <= j) {
        while (cx[3 * order[i] + axis] < pivot) i++;
        while (cx[3 * order[j] + axis] > pivot) j--;
        if (i <= j) { const tmp = order[i]; order[i] = order[j]; order[j] = tmp; i++; j--; }
      }
      if (k <= j) hi = j; else if (k >= i) lo = i; else return;
    }
  };

  while (top > 0) {
    const c = todo[--top], s = todo[--top], n = todo[--top];
    start[n] = s; count[n] = c;
    let x0 = Infinity, y0 = Infinity, z0 = Infinity;
    let x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
    for (let i = s; i < s + c; i++) {
      const tri = order[i];
      for (let v = 0; v < 3; v++) {
        const o = 3 * I[3 * tri + v];
        const px = P[o], py = P[o + 1], pz = P[o + 2];
        if (px < x0) x0 = px; if (py < y0) y0 = py; if (pz < z0) z0 = pz;
        if (px > x1) x1 = px; if (py > y1) y1 = py; if (pz > z1) z1 = pz;
      }
    }
    const b = 6 * n;
    box[b] = x0; box[b + 1] = y0; box[b + 2] = z0;
    box[b + 3] = x1; box[b + 4] = y1; box[b + 5] = z1;
    if (c <= leaf) continue;
    const dx = x1 - x0, dy = y1 - y0, dz = z1 - z0;
    const axis = dx >= dy && dx >= dz ? 0 : dy >= dz ? 1 : 2;
    const half = c >> 1;
    selectAxis(axis, s, s + c - 1, s + half);
    const l = nodes++, r = nodes++;
    left[n] = l;
    todo[top++] = l; todo[top++] = s; todo[top++] = half;
    todo[top++] = r; todo[top++] = s + half; todo[top++] = c - half;
  }

  return { P, I, box, left, start, count, order, faceNormals, vertexNormals, edgeNormals };
}

export function compileClothColliders(inputs: readonly ClothColliderInput[]): readonly CompiledClothCollider[] {
  if (!Array.isArray(inputs)) failCloth('colliders must be an array');
  if (inputs.length > CLOTH_MAX_COLLIDERS) {
    failCloth(`collider count ${inputs.length} exceeds limit ${CLOTH_MAX_COLLIDERS}`);
  }
  const seenIds = new Set<string>();
  const compiled: CompiledClothCollider[] = [];
  for (let i = 0; i < inputs.length; i++) {
    const c = inputs[i];
    if (!c || typeof c !== 'object') failCloth(`collider[${i}] must be an object`);
    if (typeof c.id !== 'string' || c.id.trim().length === 0) {
      failCloth(`collider[${i}] requires a non-empty string id`);
    }
    if (seenIds.has(c.id)) failCloth(`duplicate collider id "${c.id}"`, [c.id]);
    seenIds.add(c.id);

    const clearanceM = c.clearanceM === undefined ? 0.002 : c.clearanceM;
    if (typeof clearanceM !== 'number' || !Number.isFinite(clearanceM) || clearanceM < 0) {
      failCloth(`collider "${c.id}" clearanceM must be finite and >= 0`, [c.id]);
    }
    if (c.enabled !== undefined && typeof c.enabled !== 'boolean') {
      failCloth(`collider "${c.id}" enabled must be a boolean`, [c.id]);
    }
    const enabled = c.enabled !== false;

    if (c.kind === 'sphere') {
      const [cx, cy, cz] = assertVec3(c.centerM, `sphere "${c.id}" centerM`, c.id);
      if (!Number.isFinite(c.radiusM) || c.radiusM <= 0) {
        failCloth(`sphere "${c.id}" radiusM must be finite and > 0`, [c.id]);
      }
      compiled.push({ id: c.id, kind: 'sphere', enabled, clearanceM, cx, cy, cz, radiusM: c.radiusM });
    } else if (c.kind === 'box') {
      const [cx, cy, cz] = assertVec3(c.centerM, `box "${c.id}" centerM`, c.id);
      const [hx, hy, hz] = assertVec3(c.halfExtentsM, `box "${c.id}" halfExtentsM`, c.id);
      if (!(hx > 0 && hy > 0 && hz > 0)) {
        failCloth(`box "${c.id}" halfExtentsM must be strictly positive`, [c.id]);
      }
      const r = quatToRot3(c.orientationXYZW, c.id);
      const ex = Math.abs(r[0]) * hx + Math.abs(r[1]) * hy + Math.abs(r[2]) * hz + clearanceM;
      const ey = Math.abs(r[3]) * hx + Math.abs(r[4]) * hy + Math.abs(r[5]) * hz + clearanceM;
      const ez = Math.abs(r[6]) * hx + Math.abs(r[7]) * hy + Math.abs(r[8]) * hz + clearanceM;
      compiled.push({
        id: c.id, kind: 'box', enabled, clearanceM, cx, cy, cz, hx, hy, hz, r,
        minX: cx - ex, minY: cy - ey, minZ: cz - ez,
        maxX: cx + ex, maxY: cy + ey, maxZ: cz + ez,
      });
    } else if (c.kind === 'capsule') {
      const [ax, ay, az] = assertVec3(c.startM, `capsule "${c.id}" startM`, c.id);
      const [bx, by, bz] = assertVec3(c.endM, `capsule "${c.id}" endM`, c.id);
      if (!Number.isFinite(c.radiusM) || c.radiusM <= 0) {
        failCloth(`capsule "${c.id}" radiusM must be finite and > 0`, [c.id]);
      }
      const abx = bx - ax, aby = by - ay, abz = bz - az;
      const abLenSq = abx * abx + aby * aby + abz * abz;
      let perpX = 0, perpY = 1, perpZ = 0;
      if (abLenSq > 1e-18) {
        const len = Math.sqrt(abLenSq);
        const ux = abx / len, uy = aby / len, uz = abz / len;
        const sx = Math.abs(uy) < 0.9 ? 0 : 1, sy = Math.abs(uy) < 0.9 ? 1 : 0, sz = 0;
        const px = uy * sz - uz * sy, py = uz * sx - ux * sz, pz = ux * sy - uy * sx;
        const pl = Math.hypot(px, py, pz);
        if (pl > 0) { perpX = px / pl; perpY = py / pl; perpZ = pz / pl; }
      }
      compiled.push({
        id: c.id, kind: 'capsule', enabled, clearanceM,
        ax, ay, az, bx, by, bz, abx, aby, abz, abLenSq, perpX, perpY, perpZ, radiusM: c.radiusM,
      });
    } else if (c.kind === 'plane') {
      const [ox, oy, oz] = assertVec3(c.originM, `plane "${c.id}" originM`, c.id);
      const [nx, ny, nz] = assertVec3(c.normal, `plane "${c.id}" normal`, c.id);
      const len = Math.hypot(nx, ny, nz);
      if (!(len > 1e-12)) failCloth(`plane "${c.id}" normal must be non-zero`, [c.id]);
      compiled.push({
        id: c.id, kind: 'plane', enabled, clearanceM,
        ox, oy, oz, nx: nx / len, ny: ny / len, nz: nz / len,
      });
    } else if (c.kind === 'triangle-mesh') {
      const posArr = c.positionsM;
      const idxArr = c.indices;
      if (!posArr || !idxArr || typeof posArr.length !== 'number' || typeof idxArr.length !== 'number') {
        failCloth(`triangle-mesh "${c.id}" requires positionsM and indices`, [c.id]);
      }
      const nv = posArr.length / 3, nt = idxArr.length / 3;
      if (!Number.isInteger(nv) || !Number.isInteger(nt) || nv < 3 || nt < 1) {
        failCloth(`triangle-mesh "${c.id}" requires at least one valid triangle`, [c.id]);
      }
      if (nv > CLOTH_MAX_PROXY_VERTICES) {
        failCloth(`triangle-mesh "${c.id}" vertex count ${nv} exceeds limit ${CLOTH_MAX_PROXY_VERTICES}`, [c.id]);
      }
      if (nt > CLOTH_MAX_PROXY_TRIANGLES) {
        failCloth(`triangle-mesh "${c.id}" triangle count ${nt} exceeds limit ${CLOTH_MAX_PROXY_TRIANGLES}`, [c.id]);
      }
      if (c.closed !== undefined && typeof c.closed !== 'boolean') {
        failCloth(`triangle-mesh "${c.id}" closed must be a boolean`, [c.id]);
      }
      const P = new Float64Array(posArr.length);
      for (let k = 0; k < posArr.length; k++) {
        const val = posArr[k];
        if (!Number.isFinite(val)) failCloth(`triangle-mesh "${c.id}" has non-finite coordinate`, [c.id]);
        P[k] = val;
      }
      const I = new Uint32Array(idxArr.length);
      for (let k = 0; k < idxArr.length; k++) {
        const v = idxArr[k];
        if (!Number.isInteger(v) || v < 0 || v >= nv) {
          failCloth(`triangle-mesh "${c.id}" index ${v} out of range [0, ${nv})`, [c.id]);
        }
        I[k] = v;
      }
      const bvh = buildProxyBvh(P, I, c.id);
      compiled.push({
        id: c.id, kind: 'triangle-mesh', enabled, clearanceM,
        closed: c.closed !== false, bvh,
      });
    } else {
      failCloth(`unsupported collider kind "${String((c as { kind?: unknown }).kind)}"`, [c.id]);
    }
  }
  return compiled;
}

/** Query signed distance (positive outside, negative inside core) and unit outward push normal for a point. */
function queryPointCollider(
  c: CompiledClothCollider,
  px: number, py: number, pz: number,
): { pen: number; nx: number; ny: number; nz: number } {
  if (c.kind === 'sphere') {
    const dx = px - c.cx, dy = py - c.cy, dz = pz - c.cz;
    const dist = Math.hypot(dx, dy, dz);
    const radius = c.radiusM + c.clearanceM;
    const pen = radius - dist;
    if (dist > 0) return { pen, nx: dx / dist, ny: dy / dist, nz: dz / dist };
    return { pen, nx: 0, ny: 1, nz: 0 };
  }
  if (c.kind === 'plane') {
    const d = (px - c.ox) * c.nx + (py - c.oy) * c.ny + (pz - c.oz) * c.nz;
    return { pen: c.clearanceM - d, nx: c.nx, ny: c.ny, nz: c.nz };
  }
  if (c.kind === 'capsule') {
    const t = c.abLenSq > 0
      ? Math.max(0, Math.min(1, ((px - c.ax) * c.abx + (py - c.ay) * c.aby + (pz - c.az) * c.abz) / c.abLenSq))
      : 0;
    const qx = c.ax + t * c.abx, qy = c.ay + t * c.aby, qz = c.az + t * c.abz;
    const dx = px - qx, dy = py - qy, dz = pz - qz;
    const dist = Math.hypot(dx, dy, dz);
    const radius = c.radiusM + c.clearanceM;
    const pen = radius - dist;
    if (dist > 0) return { pen, nx: dx / dist, ny: dy / dist, nz: dz / dist };
    return { pen, nx: c.perpX, ny: c.perpY, nz: c.perpZ };
  }
  if (c.kind === 'box') {
    const r = c.r;
    const rx = px - c.cx, ry = py - c.cy, rz = pz - c.cz;
    // Transform world delta into box local frame (R^T * delta)
    const lx = r[0] * rx + r[3] * ry + r[6] * rz;
    const ly = r[1] * rx + r[4] * ry + r[7] * rz;
    const lz = r[2] * rx + r[5] * ry + r[8] * rz;
    const qx = Math.max(-c.hx, Math.min(c.hx, lx));
    const qy = Math.max(-c.hy, Math.min(c.hy, ly));
    const qz = Math.max(-c.hz, Math.min(c.hz, lz));
    const dx = lx - qx, dy = ly - qy, dz = lz - qz;
    const dOut = Math.hypot(dx, dy, dz);
    let nlx = 0, nly = 1, nlz = 0, sd = 0;
    if (dOut > 0) {
      sd = dOut;
      nlx = dx / dOut; nly = dy / dOut; nlz = dz / dOut;
    } else {
      const mx = c.hx - Math.abs(lx), my = c.hy - Math.abs(ly), mz = c.hz - Math.abs(lz);
      if (mx <= my && mx <= mz) {
        sd = -mx; nlx = lx >= 0 ? 1 : -1; nly = 0; nlz = 0;
      } else if (my <= mz) {
        sd = -my; nlx = 0; nly = ly >= 0 ? 1 : -1; nlz = 0;
      } else {
        sd = -mz; nlx = 0; nly = 0; nlz = lz >= 0 ? 1 : -1;
      }
    }
    // Transform outward local normal back to world frame (R * nl)
    const nx = r[0] * nlx + r[1] * nly + r[2] * nlz;
    const ny = r[3] * nlx + r[4] * nly + r[5] * nlz;
    const nz = r[6] * nlx + r[7] * nly + r[8] * nlz;
    return { pen: c.clearanceM - sd, nx, ny, nz };
  }
  // triangle-mesh proxy (BVH closest point + Baerentzen-Aanaes angle-weighted pseudo-normal sign)
  return queryPointTriangleMesh(c, px, py, pz);
}

function queryPointTriangleMesh(
  c: Extract<CompiledClothCollider, { kind: 'triangle-mesh' }>,
  px: number, py: number, pz: number,
): { pen: number; nx: number; ny: number; nz: number } {
  const { P, I, box, left, start, count, order, faceNormals, vertexNormals, edgeNormals } = c.bvh;
  let bestD2 = Infinity;
  let bestTri = -1;
  let bestHit = { u: 1, v: 0, w: 0, qx: 0, qy: 0, qz: 0 };
  const stack: number[] = [0];
  const boxDist2 = (node: number): number => {
    const o = 6 * node;
    const dx = Math.max(box[o] - px, 0, px - box[o + 3]);
    const dy = Math.max(box[o + 1] - py, 0, py - box[o + 4]);
    const dz = Math.max(box[o + 2] - pz, 0, pz - box[o + 5]);
    return dx * dx + dy * dy + dz * dz;
  };
  while (stack.length > 0) {
    const n = stack.pop()!;
    if (boxDist2(n) >= bestD2) continue;
    const l = left[n];
    if (l < 0) {
      for (let i = start[n], e = i + count[n]; i < e; i++) {
        const tri = order[i];
        const ia = 3 * I[3 * tri], ib = 3 * I[3 * tri + 1], ic = 3 * I[3 * tri + 2];
        const hit = closestPointOnTriangleBarycentric(
          P[ia], P[ia + 1], P[ia + 2],
          P[ib], P[ib + 1], P[ib + 2],
          P[ic], P[ic + 1], P[ic + 2],
          px, py, pz,
        );
        const dx = px - hit.qx, dy = py - hit.qy, dz = pz - hit.qz;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 < bestD2) {
          bestD2 = d2;
          bestTri = tri;
          bestHit = hit;
        }
      }
      continue;
    }
    const r = l + 1;
    const dl = boxDist2(l), dr = boxDist2(r);
    if (dl < dr) {
      if (dr < bestD2) stack.push(r);
      if (dl < bestD2) stack.push(l);
    } else {
      if (dl < bestD2) stack.push(l);
      if (dr < bestD2) stack.push(r);
    }
  }
  if (bestTri < 0) return { pen: -Infinity, nx: 0, ny: 1, nz: 0 };

  const a = I[3 * bestTri], b = I[3 * bestTri + 1], d = I[3 * bestTri + 2];
  const eps = 1e-9;
  let pnx = faceNormals[3 * bestTri], pny = faceNormals[3 * bestTri + 1], pnz = faceNormals[3 * bestTri + 2];
  const zU = bestHit.u <= eps, zV = bestHit.v <= eps, zW = bestHit.w <= eps;
  if (zV && zW) {
    pnx = vertexNormals[3 * a]; pny = vertexNormals[3 * a + 1]; pnz = vertexNormals[3 * a + 2];
  } else if (zU && zW) {
    pnx = vertexNormals[3 * b]; pny = vertexNormals[3 * b + 1]; pnz = vertexNormals[3 * b + 2];
  } else if (zU && zV) {
    pnx = vertexNormals[3 * d]; pny = vertexNormals[3 * d + 1]; pnz = vertexNormals[3 * d + 2];
  } else if (zW) {
    const en = edgeNormals.get(edgeKey(a, b));
    if (en) { pnx = en[0]; pny = en[1]; pnz = en[2]; }
  } else if (zU) {
    const en = edgeNormals.get(edgeKey(b, d));
    if (en) { pnx = en[0]; pny = en[1]; pnz = en[2]; }
  } else if (zV) {
    const en = edgeNormals.get(edgeKey(d, a));
    if (en) { pnx = en[0]; pny = en[1]; pnz = en[2]; }
  }

  const dist = Math.sqrt(bestD2);
  const dx = px - bestHit.qx, dy = py - bestHit.qy, dz = pz - bestHit.qz;
  if (c.closed) {
    const dotPseudo = dx * pnx + dy * pny + dz * pnz;
    const inside = dotPseudo < 0;
    const sd = inside ? -dist : dist;
    const pen = c.clearanceM - sd;
    if (dist > 1e-12) {
      return inside
        ? { pen, nx: -dx / dist, ny: -dy / dist, nz: -dz / dist }
        : { pen, nx: dx / dist, ny: dy / dist, nz: dz / dist };
    }
    return { pen, nx: pnx, ny: pny, nz: pnz };
  }
  const pen = c.clearanceM - dist;
  if (dist > 1e-12) return { pen, nx: dx / dist, ny: dy / dist, nz: dz / dist };
  return { pen, nx: pnx, ny: pny, nz: pnz };
}

/** Apply XPBD barycentric push to triangle (a, b, c) for penetration `pen > 0` along outward normal (nx, ny, nz). */
function pushTriangleBarycentric(
  p: Float64Array,
  w: Float64Array,
  a: number, b: number, c: number,
  u: number, v: number, wt: number,
  pen: number,
  nx: number, ny: number, nz: number,
): void {
  const wa = w[a], wb = w[b], wc = w[c];
  const denom = wa * u * u + wb * v * v + wc * wt * wt;
  if (denom <= 0) return;
  const scale = pen / denom;
  if (wa > 0 && u > 0) {
    const ia = 3 * a, sa = wa * u * scale;
    p[ia] += sa * nx; p[ia + 1] += sa * ny; p[ia + 2] += sa * nz;
  }
  if (wb > 0 && v > 0) {
    const ib = 3 * b, sb = wb * v * scale;
    p[ib] += sb * nx; p[ib + 1] += sb * ny; p[ib + 2] += sb * nz;
  }
  if (wc > 0 && wt > 0) {
    const ic = 3 * c, sc = wc * wt * scale;
    p[ic] += sc * nx; p[ic + 1] += sc * ny; p[ic + 2] += sc * nz;
  }
}

function projectVerticesAgainstCollider(
  p: Float64Array,
  w: Float64Array,
  c: CompiledClothCollider,
  contactMask?: Uint8Array,
): void {
  if (c.kind === 'sphere') {
    const radius = c.radiusM + c.clearanceM;
    for (let i = 0; i < w.length; i++) {
      if (w[i] === 0) continue;
      const j = 3 * i, x = p[j] - c.cx, y = p[j + 1] - c.cy, z = p[j + 2] - c.cz;
      const dist = Math.hypot(x, y, z);
      if (dist >= radius) continue;
      if (contactMask) contactMask[i] = 1;
      if (dist === 0) { p[j] = c.cx; p[j + 1] = c.cy + radius; p[j + 2] = c.cz; }
      else {
        p[j] = c.cx + radius * x / dist;
        p[j + 1] = c.cy + radius * y / dist;
        p[j + 2] = c.cz + radius * z / dist;
      }
    }
    return;
  }
  for (let i = 0; i < w.length; i++) {
    if (w[i] === 0) continue;
    const j = 3 * i;
    const q = queryPointCollider(c, p[j], p[j + 1], p[j + 2]);
    if (q.pen <= 0) continue;
    if (contactMask) contactMask[i] = 1;
    p[j] += q.pen * q.nx;
    p[j + 1] += q.pen * q.ny;
    p[j + 2] += q.pen * q.nz;
  }
}

/** Exact O(1) closest points between two 3D line segments P1Q1 and P2Q2 (Ericson §5.1.9). */
function closestSegmentSegment(
  p1x: number, p1y: number, p1z: number,
  q1x: number, q1y: number, q1z: number,
  p2x: number, p2y: number, p2z: number,
  q2x: number, q2y: number, q2z: number,
): { t: number; d2: number; c2x: number; c2y: number; c2z: number } {
  const d1x = q1x - p1x, d1y = q1y - p1y, d1z = q1z - p1z;
  const d2x = q2x - p2x, d2y = q2y - p2y, d2z = q2z - p2z;
  const rx = p1x - p2x, ry = p1y - p2y, rz = p1z - p2z;
  const a = d1x * d1x + d1y * d1y + d1z * d1z;
  const e = d2x * d2x + d2y * d2y + d2z * d2z;
  const f = d2x * rx + d2y * ry + d2z * rz;
  const eps = 1e-18;
  let s = 0, t = 0;
  if (a <= eps && e <= eps) {
    s = 0; t = 0;
  } else if (a <= eps) {
    s = 0;
    t = Math.max(0, Math.min(1, f / e));
  } else {
    const c = d1x * rx + d1y * ry + d1z * rz;
    if (e <= eps) {
      t = 0;
      s = Math.max(0, Math.min(1, -c / a));
    } else {
      const b = d1x * d2x + d1y * d2y + d1z * d2z;
      const denom = a * e - b * b;
      s = denom > eps ? Math.max(0, Math.min(1, (b * f - c * e) / denom)) : 0;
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
  const c1x = p1x + d1x * s, c1y = p1y + d1y * s, c1z = p1z + d1z * s;
  const c2x = p2x + d2x * t, c2y = p2y + d2y * t, c2z = p2z + d2z * t;
  const dx = c1x - c2x, dy = c1y - c2y, dz = c1z - c2z;
  return { t, d2: dx * dx + dy * dy + dz * dz, c2x, c2y, c2z };
}

/** Exact O(1) closest point on triangle (A, B, C) to line segment (S0, S1), returning triangle barycentrics & point. */
function closestPointSegmentTriangle(
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
  s0x: number, s0y: number, s0z: number,
  s1x: number, s1y: number, s1z: number,
): { u: number; v: number; w: number; qx: number; qy: number; qz: number } {
  // 1. Check exact segment-triangle plane interior intersection (distance === 0)
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const acx = cx - ax, acy = cy - ay, acz = cz - az;
  const nx = aby * acz - abz * acy;
  const ny = abz * acx - abx * acz;
  const nz = abx * acy - aby * acx;
  const n2 = nx * nx + ny * ny + nz * nz;
  if (n2 > 1e-24) {
    const d0 = (s0x - ax) * nx + (s0y - ay) * ny + (s0z - az) * nz;
    const d1 = (s1x - ax) * nx + (s1y - ay) * ny + (s1z - az) * nz;
    const diff = d0 - d1;
    if (((d0 <= 0 && d1 >= 0) || (d0 >= 0 && d1 <= 0)) && Math.abs(diff) > 1e-18) {
      const s = d0 / diff;
      if (s >= 0 && s <= 1) {
        const ix = s0x + s * (s1x - s0x);
        const iy = s0y + s * (s1y - s0y);
        const iz = s0z + s * (s1z - s0z);
        const bix = bx - ix, biy = by - iy, biz = bz - iz;
        const cix = cx - ix, ciy = cy - iy, ciz = cz - iz;
        const aix = ax - ix, aiy = ay - iy, aiz = az - iz;
        const uRaw = ((biy * ciz - biz * ciy) * nx + (biz * cix - bix * ciz) * ny + (bix * ciy - biy * cix) * nz) / n2;
        const vRaw = ((ciy * aiz - ciz * aiy) * nx + (ciz * aix - cix * aiz) * ny + (cix * aiy - ciy * aix) * nz) / n2;
        const wRaw = 1 - uRaw - vRaw;
        if (uRaw >= -1e-12 && vRaw >= -1e-12 && wRaw >= -1e-12) {
          const u = Math.max(0, uRaw), v = Math.max(0, vRaw), w = Math.max(0, wRaw);
          const sum = u + v + w || 1;
          return { u: u / sum, v: v / sum, w: w / sum, qx: ix, qy: iy, qz: iz };
        }
      }
    }
  }

  // 2. Segment endpoints S0 and S1 projected onto triangle ABC
  const h0 = closestPointOnTriangleBarycentric(ax, ay, az, bx, by, bz, cx, cy, cz, s0x, s0y, s0z);
  let bestD2 = (h0.qx - s0x) ** 2 + (h0.qy - s0y) ** 2 + (h0.qz - s0z) ** 2;
  let best = h0;

  const h1 = closestPointOnTriangleBarycentric(ax, ay, az, bx, by, bz, cx, cy, cz, s1x, s1y, s1z);
  const d1sq = (h1.qx - s1x) ** 2 + (h1.qy - s1y) ** 2 + (h1.qz - s1z) ** 2;
  if (d1sq < bestD2) {
    bestD2 = d1sq;
    best = h1;
  }

  // 3. Segment S0S1 against all 3 triangle edges (AB, BC, CA)
  const eAB = closestSegmentSegment(s0x, s0y, s0z, s1x, s1y, s1z, ax, ay, az, bx, by, bz);
  if (eAB.d2 < bestD2) {
    bestD2 = eAB.d2;
    best = { u: 1 - eAB.t, v: eAB.t, w: 0, qx: eAB.c2x, qy: eAB.c2y, qz: eAB.c2z };
  }
  const eBC = closestSegmentSegment(s0x, s0y, s0z, s1x, s1y, s1z, bx, by, bz, cx, cy, cz);
  if (eBC.d2 < bestD2) {
    bestD2 = eBC.d2;
    best = { u: 0, v: 1 - eBC.t, w: eBC.t, qx: eBC.c2x, qy: eBC.c2y, qz: eBC.c2z };
  }
  const eCA = closestSegmentSegment(s0x, s0y, s0z, s1x, s1y, s1z, cx, cy, cz, ax, ay, az);
  if (eCA.d2 < bestD2) {
    best = { u: eCA.t, v: 0, w: 1 - eCA.t, qx: eCA.c2x, qy: eCA.c2y, qz: eCA.c2z };
  }

  return best;
}

/** Sample barycentric points (edge quarters/midpoints + centroid) to prevent chord sagitta tunneling on boxes/meshes. */
const TRI_SAMPLE_BARY: readonly (readonly [number, number, number])[] = [
  [0.5, 0.5, 0],
  [0, 0.5, 0.5],
  [0.5, 0, 0.5],
  [1 / 3, 1 / 3, 1 / 3],
  [0.25, 0.75, 0],
  [0.75, 0.25, 0],
  [0, 0.25, 0.75],
  [0, 0.75, 0.25],
  [0.25, 0, 0.75],
  [0.75, 0, 0.25],
];

/** Project all cloth vertices and triangle interiors/edges out of an enabled collider. */
export function projectClothCollider(
  p: Float64Array,
  w: Float64Array,
  triangles: Uint32Array | Uint16Array,
  c: CompiledClothCollider,
  contactMask?: Uint8Array,
): void {
  if (!c.enabled) return;

  projectVerticesAgainstCollider(p, w, c, contactMask);

  if (c.kind === 'plane') return; // Affine function on simplex attains minimum strictly at vertices.

  if (c.kind === 'sphere') {
    const radius = c.radiusM + c.clearanceM;
    for (let t = 0; t + 2 < triangles.length; t += 3) {
      const a = triangles[t], b = triangles[t + 1], d = triangles[t + 2];
      if (w[a] === 0 && w[b] === 0 && w[d] === 0) continue;
      const ia = 3 * a, ib = 3 * b, id = 3 * d;
      const hit = closestPointOnTriangleBarycentric(
        p[ia], p[ia + 1], p[ia + 2],
        p[ib], p[ib + 1], p[ib + 2],
        p[id], p[id + 1], p[id + 2],
        c.cx, c.cy, c.cz,
      );
      const dx = hit.qx - c.cx, dy = hit.qy - c.cy, dz = hit.qz - c.cz;
      const dist = Math.hypot(dx, dy, dz);
      if (dist >= radius) continue;
      const pen = radius - dist;
      const nx = dist > 0 ? dx / dist : 0;
      const ny = dist > 0 ? dy / dist : 1;
      const nz = dist > 0 ? dz / dist : 0;
      pushTriangleBarycentric(p, w, a, b, d, hit.u, hit.v, hit.w, pen, nx, ny, nz);
    }
    projectVerticesAgainstCollider(p, w, c, contactMask);
    return;
  }

  // Capsule, box, and triangle-mesh: project triangle edge midpoints + centroid out of collider.
  const bMinX = c.kind === 'box' ? c.minX
    : c.kind === 'triangle-mesh' ? c.bvh.box[0] - c.clearanceM
    : Math.min(c.ax, c.bx) - (c.radiusM + c.clearanceM);
  const bMinY = c.kind === 'box' ? c.minY
    : c.kind === 'triangle-mesh' ? c.bvh.box[1] - c.clearanceM
    : Math.min(c.ay, c.by) - (c.radiusM + c.clearanceM);
  const bMinZ = c.kind === 'box' ? c.minZ
    : c.kind === 'triangle-mesh' ? c.bvh.box[2] - c.clearanceM
    : Math.min(c.az, c.bz) - (c.radiusM + c.clearanceM);
  const bMaxX = c.kind === 'box' ? c.maxX
    : c.kind === 'triangle-mesh' ? c.bvh.box[3] + c.clearanceM
    : Math.max(c.ax, c.bx) + (c.radiusM + c.clearanceM);
  const bMaxY = c.kind === 'box' ? c.maxY
    : c.kind === 'triangle-mesh' ? c.bvh.box[4] + c.clearanceM
    : Math.max(c.ay, c.by) + (c.radiusM + c.clearanceM);
  const bMaxZ = c.kind === 'box' ? c.maxZ
    : c.kind === 'triangle-mesh' ? c.bvh.box[5] + c.clearanceM
    : Math.max(c.az, c.bz) + (c.radiusM + c.clearanceM);

  for (let t = 0; t + 2 < triangles.length; t += 3) {
    const a = triangles[t], b = triangles[t + 1], d = triangles[t + 2];
    if (w[a] === 0 && w[b] === 0 && w[d] === 0) continue;
    const ia = 3 * a, ib = 3 * b, id = 3 * d;
    const ax = p[ia], ay = p[ia + 1], az = p[ia + 2];
    const bx = p[ib], by = p[ib + 1], bz = p[ib + 2];
    const dx = p[id], dy = p[id + 1], dz = p[id + 2];
    if (Math.max(ax, bx, dx) < bMinX || Math.min(ax, bx, dx) > bMaxX
      || Math.max(ay, by, dy) < bMinY || Math.min(ay, by, dy) > bMaxY
      || Math.max(az, bz, dz) < bMinZ || Math.min(az, bz, dz) > bMaxZ) {
      continue;
    }
    if (c.kind === 'capsule') {
      const hit = closestPointSegmentTriangle(
        ax, ay, az, bx, by, bz, dx, dy, dz,
        c.ax, c.ay, c.az, c.bx, c.by, c.bz,
      );
      const q = queryPointCollider(c, hit.qx, hit.qy, hit.qz);
      if (q.pen > 0) pushTriangleBarycentric(p, w, a, b, d, hit.u, hit.v, hit.w, q.pen, q.nx, q.ny, q.nz);
      continue;
    }
    for (let k = 0; k < TRI_SAMPLE_BARY.length; k++) {
      const [u, v, wt] = TRI_SAMPLE_BARY[k];
      const sx = u * p[ia] + v * p[ib] + wt * p[id];
      const sy = u * p[ia + 1] + v * p[ib + 1] + wt * p[id + 1];
      const sz = u * p[ia + 2] + v * p[ib + 2] + wt * p[id + 2];
      const q = queryPointCollider(c, sx, sy, sz);
      if (q.pen > 0) pushTriangleBarycentric(p, w, a, b, d, u, v, wt, q.pen, q.nx, q.ny, q.nz);
    }
  }
  projectVerticesAgainstCollider(p, w, c, contactMask);
}

/** Measure exact per-collider penetration metrics; unchecked colliders explicitly report null metrics. */
export function measureClothColliderDiagnostic(
  p: Float64Array,
  triangles: Uint32Array | Uint16Array,
  c: CompiledClothCollider,
): ClothColliderDiagnostic {
  if (!c.enabled) {
    return {
      id: c.id,
      kind: c.kind,
      checked: false,
      status: 'unchecked',
      uncheckedReason: 'collider disabled',
      maxVertexPenetrationM: null,
      maxTrianglePenetrationM: null,
      contactingVertexCount: null,
    };
  }
  const nv = p.length / 3;
  let maxVertexPen = 0;
  let maxTriPen = 0;
  let contacting = 0;
  const contactBand = Math.max(1e-4, c.clearanceM * 0.5);

  for (let i = 0; i < nv; i++) {
    const q = queryPointCollider(c, p[3 * i], p[3 * i + 1], p[3 * i + 2]);
    if (q.pen > maxVertexPen) maxVertexPen = q.pen;
    if (q.pen >= -contactBand) contacting++;
  }

  if (c.kind === 'plane') {
    maxTriPen = maxVertexPen;
  } else {
    maxTriPen = maxVertexPen;
    for (let t = 0; t + 2 < triangles.length; t += 3) {
      const a = triangles[t], b = triangles[t + 1], d = triangles[t + 2];
      const ia = 3 * a, ib = 3 * b, id = 3 * d;
      if (c.kind === 'sphere') {
        const hit = closestPointOnTriangleBarycentric(
          p[ia], p[ia + 1], p[ia + 2], p[ib], p[ib + 1], p[ib + 2], p[id], p[id + 1], p[id + 2],
          c.cx, c.cy, c.cz,
        );
        const pen = (c.radiusM + c.clearanceM) - Math.hypot(hit.qx - c.cx, hit.qy - c.cy, hit.qz - c.cz);
        if (pen > maxTriPen) maxTriPen = pen;
      } else if (c.kind === 'capsule') {
        const hit = closestPointSegmentTriangle(
          p[ia], p[ia + 1], p[ia + 2], p[ib], p[ib + 1], p[ib + 2], p[id], p[id + 1], p[id + 2],
          c.ax, c.ay, c.az, c.bx, c.by, c.bz,
        );
        const q = queryPointCollider(c, hit.qx, hit.qy, hit.qz);
        if (q.pen > maxTriPen) maxTriPen = q.pen;
      } else {
        for (let k = 0; k < TRI_SAMPLE_BARY.length; k++) {
          const [u, v, wt] = TRI_SAMPLE_BARY[k];
          const sx = u * p[ia] + v * p[ib] + wt * p[id];
          const sy = u * p[ia + 1] + v * p[ib + 1] + wt * p[id + 1];
          const sz = u * p[ia + 2] + v * p[ib + 2] + wt * p[id + 2];
          const q = queryPointCollider(c, sx, sy, sz);
          if (q.pen > maxTriPen) maxTriPen = q.pen;
        }
      }
    }
  }

  return {
    id: c.id,
    kind: c.kind,
    checked: true,
    status: 'checked',
    uncheckedReason: null,
    maxVertexPenetrationM: maxVertexPen,
    maxTrianglePenetrationM: maxTriPen,
    contactingVertexCount: contacting,
  };
}
