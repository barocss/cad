/**
 * Pure TypeScript flat-array BVH broadphase + exact triangle-triangle narrowphase for
 * fast, exact-safe large-assembly clearance & interference screening in `@barocss/barocad`.
 */

export interface Aabb3 {
  readonly minX: number;
  readonly minY: number;
  readonly minZ: number;
  readonly maxX: number;
  readonly maxY: number;
  readonly maxZ: number;
}

export interface MeshBvh {
  readonly positions: ArrayLike<number>;
  readonly indices: ArrayLike<number>;
  readonly triCount: number;
  readonly triOrder: Int32Array;
  readonly triBounds: Float64Array;
  readonly nodeBounds: Float64Array;
  readonly nodeLeftOrStart: Int32Array;
  readonly nodeRightOrCount: Int32Array;
  readonly root: Aabb3;
}

export interface MeshNarrowphaseResult {
  readonly intersecting: boolean;
  readonly contained: boolean;
  readonly minDistUpper: number;
  readonly withinDist: boolean;
  readonly budgetExceeded: boolean;
}

const LEAF_SIZE = 8;
const DEFAULT_MAX_PAIR_CHECKS = 128_000;
const RAY_DIRS: readonly (readonly [number, number, number])[] = [
  [0.9197351748, 0.3415730649, 0.194525037],
  [-0.419573012, 0.873129041, -0.248193008],
  [0.2417819312, -0.3198746125, 0.9160582314],
];

export function aabbGapMm(a: Aabb3, b: Aabb3): number {
  const dx = Math.max(b.minX - a.maxX, a.minX - b.maxX, 0);
  const dy = Math.max(b.minY - a.maxY, a.minY - b.maxY, 0);
  const dz = Math.max(b.minZ - a.maxZ, a.minZ - b.maxZ, 0);
  return Math.hypot(dx, dy, dz);
}

function nodeGapSq(nbA: Float64Array, offA: number, nbB: Float64Array, offB: number): number {
  const dx = Math.max(nbB[offB] - nbA[offA + 3], nbA[offA] - nbB[offB + 3], 0);
  const dy = Math.max(nbB[offB + 1] - nbA[offA + 4], nbA[offA + 1] - nbB[offB + 4], 0);
  const dz = Math.max(nbB[offB + 2] - nbA[offA + 5], nbA[offA + 2] - nbB[offB + 5], 0);
  return dx * dx + dy * dy + dz * dz;
}

function buildFlatBvhFromBoxes(itemBounds: Float64Array, count: number): {
  order: Int32Array;
  nodeBounds: Float64Array;
  nodeLeftOrStart: Int32Array;
  nodeRightOrCount: Int32Array;
} {
  const order = new Int32Array(count);
  const centroids = new Float64Array(count * 3);
  for (let i = 0; i < count; i++) {
    order[i] = i;
    const o6 = i * 6;
    const o3 = i * 3;
    centroids[o3] = 0.5 * (itemBounds[o6] + itemBounds[o6 + 3]);
    centroids[o3 + 1] = 0.5 * (itemBounds[o6 + 1] + itemBounds[o6 + 4]);
    centroids[o3 + 2] = 0.5 * (itemBounds[o6 + 2] + itemBounds[o6 + 5]);
  }
  const maxNodes = Math.max(1, 2 * count);
  const nodeBounds = new Float64Array(maxNodes * 6);
  const nodeLeftOrStart = new Int32Array(maxNodes);
  const nodeRightOrCount = new Int32Array(maxNodes);
  let nextNode = 0;

  const stackStart: number[] = [0];
  const stackEnd: number[] = [count];
  const stackParent: number[] = [-1];
  const stackSide: number[] = [0];

  while (stackStart.length > 0) {
    const start = stackStart.pop()!;
    const end = stackEnd.pop()!;
    const parentIdx = stackParent.pop()!;
    const side = stackSide.pop()!;
    const nodeIdx = nextNode++;
    if (parentIdx >= 0) {
      if (side === 0) nodeLeftOrStart[parentIdx] = nodeIdx;
      else nodeRightOrCount[parentIdx] = nodeIdx;
    }

    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    let cMinX = Infinity, cMinY = Infinity, cMinZ = Infinity;
    let cMaxX = -Infinity, cMaxY = -Infinity, cMaxZ = -Infinity;
    for (let k = start; k < end; k++) {
      const id = order[k];
      const o6 = id * 6;
      const o3 = id * 3;
      if (itemBounds[o6] < minX) minX = itemBounds[o6];
      if (itemBounds[o6 + 1] < minY) minY = itemBounds[o6 + 1];
      if (itemBounds[o6 + 2] < minZ) minZ = itemBounds[o6 + 2];
      if (itemBounds[o6 + 3] > maxX) maxX = itemBounds[o6 + 3];
      if (itemBounds[o6 + 4] > maxY) maxY = itemBounds[o6 + 4];
      if (itemBounds[o6 + 5] > maxZ) maxZ = itemBounds[o6 + 5];
      const cx = centroids[o3], cy = centroids[o3 + 1], cz = centroids[o3 + 2];
      if (cx < cMinX) cMinX = cx; if (cx > cMaxX) cMaxX = cx;
      if (cy < cMinY) cMinY = cy; if (cy > cMaxY) cMaxY = cy;
      if (cz < cMinZ) cMinZ = cz; if (cz > cMaxZ) cMaxZ = cz;
    }
    const n6 = nodeIdx * 6;
    nodeBounds[n6] = minX; nodeBounds[n6 + 1] = minY; nodeBounds[n6 + 2] = minZ;
    nodeBounds[n6 + 3] = maxX; nodeBounds[n6 + 4] = maxY; nodeBounds[n6 + 5] = maxZ;

    const len = end - start;
    if (len <= LEAF_SIZE) {
      nodeLeftOrStart[nodeIdx] = start;
      nodeRightOrCount[nodeIdx] = -len;
      continue;
    }
    const ex = cMaxX - cMinX, ey = cMaxY - cMinY, ez = cMaxZ - cMinZ;
    const axis = ex >= ey && ex >= ez ? 0 : ey >= ez ? 1 : 2;
    const splitVal = axis === 0 ? 0.5 * (cMinX + cMaxX) : axis === 1 ? 0.5 * (cMinY + cMaxY) : 0.5 * (cMinZ + cMaxZ);
    let mid = start;
    for (let k = start; k < end; k++) {
      if (centroids[order[k] * 3 + axis] < splitVal) {
        const tmp = order[k];
        order[k] = order[mid];
        order[mid] = tmp;
        mid++;
      }
    }
    if (mid === start || mid === end) mid = (start + end) >> 1;

    stackStart.push(mid); stackEnd.push(end); stackParent.push(nodeIdx); stackSide.push(1);
    stackStart.push(start); stackEnd.push(mid); stackParent.push(nodeIdx); stackSide.push(0);
  }

  return {
    order,
    nodeBounds: nodeBounds.subarray(0, nextNode * 6),
    nodeLeftOrStart: nodeLeftOrStart.subarray(0, nextNode),
    nodeRightOrCount: nodeRightOrCount.subarray(0, nextNode),
  };
}

export function buildMeshBvh(
  positions: ArrayLike<number>,
  indices: ArrayLike<number>,
): MeshBvh | null {
  const triCount = Math.floor(indices.length / 3);
  if (triCount <= 0 || positions.length < 9) return null;
  const triBounds = new Float64Array(triCount * 6);
  for (let t = 0; t < triCount; t++) {
    const i0 = indices[t * 3] * 3;
    const i1 = indices[t * 3 + 1] * 3;
    const i2 = indices[t * 3 + 2] * 3;
    const x0 = positions[i0], y0 = positions[i0 + 1], z0 = positions[i0 + 2];
    const x1 = positions[i1], y1 = positions[i1 + 1], z1 = positions[i1 + 2];
    const x2 = positions[i2], y2 = positions[i2 + 1], z2 = positions[i2 + 2];
    const o6 = t * 6;
    triBounds[o6] = Math.min(x0, x1, x2);
    triBounds[o6 + 1] = Math.min(y0, y1, y2);
    triBounds[o6 + 2] = Math.min(z0, z1, z2);
    triBounds[o6 + 3] = Math.max(x0, x1, x2);
    triBounds[o6 + 4] = Math.max(y0, y1, y2);
    triBounds[o6 + 5] = Math.max(z0, z1, z2);
  }
  const built = buildFlatBvhFromBoxes(triBounds, triCount);
  const nb = built.nodeBounds;
  return {
    positions,
    indices,
    triCount,
    triOrder: built.order,
    triBounds,
    nodeBounds: nb,
    nodeLeftOrStart: built.nodeLeftOrStart,
    nodeRightOrCount: built.nodeRightOrCount,
    root: { minX: nb[0], minY: nb[1], minZ: nb[2], maxX: nb[3], maxY: nb[4], maxZ: nb[5] },
  };
}

/** Collects all body index pairs `(i, j)` (`i < j`) whose AABBs are within `maxGap`. */
export function collectBodyBroadphasePairs(boxes: readonly Aabb3[], maxGap: number): [number, number][] {
  const count = boxes.length;
  if (count < 2) return [];
  const itemBounds = new Float64Array(count * 6);
  for (let i = 0; i < count; i++) {
    const b = boxes[i];
    const o6 = i * 6;
    itemBounds[o6] = b.minX; itemBounds[o6 + 1] = b.minY; itemBounds[o6 + 2] = b.minZ;
    itemBounds[o6 + 3] = b.maxX; itemBounds[o6 + 4] = b.maxY; itemBounds[o6 + 5] = b.maxZ;
  }
  const bvh = buildFlatBvhFromBoxes(itemBounds, count);
  const maxGapSq = maxGap * maxGap;
  const pairs: [number, number][] = [];
  const stack: number[] = [];

  for (let i = 0; i < count; i++) {
    const b = boxes[i];
    const qMinX = b.minX - maxGap, qMinY = b.minY - maxGap, qMinZ = b.minZ - maxGap;
    const qMaxX = b.maxX + maxGap, qMaxY = b.maxY + maxGap, qMaxZ = b.maxZ + maxGap;
    stack.length = 0;
    stack.push(0);
    while (stack.length > 0) {
      const node = stack.pop()!;
      const n6 = node * 6;
      const nb = bvh.nodeBounds;
      if (
        nb[n6] > qMaxX || nb[n6 + 3] < qMinX ||
        nb[n6 + 1] > qMaxY || nb[n6 + 4] < qMinY ||
        nb[n6 + 2] > qMaxZ || nb[n6 + 5] < qMinZ
      ) {
        continue;
      }
      const rc = bvh.nodeRightOrCount[node];
      if (rc < 0) {
        const start = bvh.nodeLeftOrStart[node];
        const end = start - rc;
        for (let k = start; k < end; k++) {
          const j = bvh.order[k];
          if (j <= i) continue;
          const bj = boxes[j];
          const dx = Math.max(bj.minX - b.maxX, b.minX - bj.maxX, 0);
          const dy = Math.max(bj.minY - b.maxY, b.minY - bj.maxY, 0);
          const dz = Math.max(bj.minZ - b.maxZ, b.minZ - bj.maxZ, 0);
          if (dx * dx + dy * dy + dz * dz <= maxGapSq) {
            pairs.push([i, j]);
          }
        }
      } else {
        stack.push(bvh.nodeLeftOrStart[node], rc);
      }
    }
  }
  return pairs;
}

function segPiercesTriInterior(
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  p0x: number, p0y: number, p0z: number,
  p1x: number, p1y: number, p1z: number,
  p2x: number, p2y: number, p2z: number,
): boolean {
  const dx = bx - ax, dy = by - ay, dz = bz - az;
  const e1x = p1x - p0x, e1y = p1y - p0y, e1z = p1z - p0z;
  const e2x = p2x - p0x, e2y = p2y - p0y, e2z = p2z - p0z;
  const hx = dy * e2z - dz * e2y;
  const hy = dz * e2x - dx * e2z;
  const hz = dx * e2y - dy * e2x;
  const det = e1x * hx + e1y * hy + e1z * hz;
  if (Math.abs(det) <= 1e-12) return false;
  const invDet = 1 / det;
  const sx = ax - p0x, sy = ay - p0y, sz = az - p0z;
  const u = (sx * hx + sy * hy + sz * hz) * invDet;
  if (u <= 1e-6 || u >= 1 - 1e-6) return false;
  const qx = sy * e1z - sz * e1y;
  const qy = sz * e1x - sx * e1z;
  const qz = sx * e1y - sy * e1x;
  const v = (dx * qx + dy * qy + dz * qz) * invDet;
  if (v <= 1e-6 || u + v >= 1 - 1e-6) return false;
  const t = (e2x * qx + e2y * qy + e2z * qz) * invDet;
  return t > 1e-5 && t < 1 - 1e-5;
}

function pointTriDistSq(
  px: number, py: number, pz: number,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
): number {
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const acx = cx - ax, acy = cy - ay, acz = cz - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) return apx * apx + apy * apy + apz * apz;

  const bpx = px - bx, bpy = py - by, bpz = pz - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return bpx * bpx + bpy * bpy + bpz * bpz;

  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    const dx = apx - v * abx, dy = apy - v * aby, dz = apz - v * abz;
    return dx * dx + dy * dy + dz * dz;
  }

  const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return cpx * cpx + cpy * cpy + cpz * cpz;

  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    const dx = apx - w * acx, dy = apy - w * acy, dz = apz - w * acz;
    return dx * dx + dy * dy + dz * dz;
  }

  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    const dx = px - (bx + w * (cx - bx));
    const dy = py - (by + w * (cy - by));
    const dz = pz - (bz + w * (cz - bz));
    return dx * dx + dy * dy + dz * dz;
  }

  const denom = 1 / (va + vb + vc);
  const v = vb * denom;
  const w = vc * denom;
  const dx = px - (ax + abx * v + acx * w);
  const dy = py - (ay + aby * v + acy * w);
  const dz = pz - (az + abz * v + acz * w);
  return dx * dx + dy * dy + dz * dz;
}

function segSegDistSq(
  p1x: number, p1y: number, p1z: number,
  q1x: number, q1y: number, q1z: number,
  p2x: number, p2y: number, p2z: number,
  q2x: number, q2y: number, q2z: number,
): number {
  const d1x = q1x - p1x, d1y = q1y - p1y, d1z = q1z - p1z;
  const d2x = q2x - p2x, d2y = q2y - p2y, d2z = q2z - p2z;
  const rx = p1x - p2x, ry = p1y - p2y, rz = p1z - p2z;
  const a = d1x * d1x + d1y * d1y + d1z * d1z;
  const e = d2x * d2x + d2y * d2y + d2z * d2z;
  const f = d2x * rx + d2y * ry + d2z * rz;
  let s: number;
  let t: number;
  if (a <= 1e-18 && e <= 1e-18) return rx * rx + ry * ry + rz * rz;
  if (a <= 1e-18) {
    s = 0;
    t = Math.max(0, Math.min(1, f / e));
  } else {
    const c = d1x * rx + d1y * ry + d1z * rz;
    if (e <= 1e-18) {
      t = 0;
      s = Math.max(0, Math.min(1, -c / a));
    } else {
      const b = d1x * d2x + d1y * d2y + d1z * d2z;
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
  const dx = p1x + d1x * s - (p2x + d2x * t);
  const dy = p1y + d1y * s - (p2y + d2y * t);
  const dz = p1z + d1z * s - (p2z + d2z * t);
  return dx * dx + dy * dy + dz * dz;
}

function triPairIntersectAndDistSq(
  posA: ArrayLike<number>, idxA: ArrayLike<number>, triA: number,
  posB: ArrayLike<number>, idxB: ArrayLike<number>, triB: number,
  touchTolSq: number,
  skipDistance: boolean,
): { intersects: boolean; distSq: number } {
  const a0 = idxA[triA * 3] * 3, a1 = idxA[triA * 3 + 1] * 3, a2 = idxA[triA * 3 + 2] * 3;
  const b0 = idxB[triB * 3] * 3, b1 = idxB[triB * 3 + 1] * 3, b2 = idxB[triB * 3 + 2] * 3;
  const a0x = posA[a0], a0y = posA[a0 + 1], a0z = posA[a0 + 2];
  const a1x = posA[a1], a1y = posA[a1 + 1], a1z = posA[a1 + 2];
  const a2x = posA[a2], a2y = posA[a2 + 1], a2z = posA[a2 + 2];
  const b0x = posB[b0], b0y = posB[b0 + 1], b0z = posB[b0 + 2];
  const b1x = posB[b1], b1y = posB[b1 + 1], b1z = posB[b1 + 2];
  const b2x = posB[b2], b2y = posB[b2 + 1], b2z = posB[b2 + 2];

  if (
    segPiercesTriInterior(a0x, a0y, a0z, a1x, a1y, a1z, b0x, b0y, b0z, b1x, b1y, b1z, b2x, b2y, b2z) ||
    segPiercesTriInterior(a1x, a1y, a1z, a2x, a2y, a2z, b0x, b0y, b0z, b1x, b1y, b1z, b2x, b2y, b2z) ||
    segPiercesTriInterior(a2x, a2y, a2z, a0x, a0y, a0z, b0x, b0y, b0z, b1x, b1y, b1z, b2x, b2y, b2z) ||
    segPiercesTriInterior(b0x, b0y, b0z, b1x, b1y, b1z, a0x, a0y, a0z, a1x, a1y, a1z, a2x, a2y, a2z) ||
    segPiercesTriInterior(b1x, b1y, b1z, b2x, b2y, b2z, a0x, a0y, a0z, a1x, a1y, a1z, a2x, a2y, a2z) ||
    segPiercesTriInterior(b2x, b2y, b2z, b0x, b0y, b0z, a0x, a0y, a0z, a1x, a1y, a1z, a2x, a2y, a2z)
  ) {
    return { intersects: true, distSq: 0 };
  }

  if (skipDistance) {
    return { intersects: false, distSq: Infinity };
  }

  let best = pointTriDistSq(a0x, a0y, a0z, b0x, b0y, b0z, b1x, b1y, b1z, b2x, b2y, b2z);
  let d = pointTriDistSq(a1x, a1y, a1z, b0x, b0y, b0z, b1x, b1y, b1z, b2x, b2y, b2z);
  if (d < best) best = d;
  d = pointTriDistSq(a2x, a2y, a2z, b0x, b0y, b0z, b1x, b1y, b1z, b2x, b2y, b2z);
  if (d < best) best = d;
  d = pointTriDistSq(b0x, b0y, b0z, a0x, a0y, a0z, a1x, a1y, a1z, a2x, a2y, a2z);
  if (d < best) best = d;
  d = pointTriDistSq(b1x, b1y, b1z, a0x, a0y, a0z, a1x, a1y, a1z, a2x, a2y, a2z);
  if (d < best) best = d;
  d = pointTriDistSq(b2x, b2y, b2z, a0x, a0y, a0z, a1x, a1y, a1z, a2x, a2y, a2z);
  if (d < best) best = d;
  if (best > touchTolSq) {
    d = segSegDistSq(a0x, a0y, a0z, a1x, a1y, a1z, b0x, b0y, b0z, b1x, b1y, b1z); if (d < best) best = d;
    d = segSegDistSq(a0x, a0y, a0z, a1x, a1y, a1z, b1x, b1y, b1z, b2x, b2y, b2z); if (d < best) best = d;
    d = segSegDistSq(a0x, a0y, a0z, a1x, a1y, a1z, b2x, b2y, b2z, b0x, b0y, b0z); if (d < best) best = d;
    d = segSegDistSq(a1x, a1y, a1z, a2x, a2y, a2z, b0x, b0y, b0z, b1x, b1y, b1z); if (d < best) best = d;
    d = segSegDistSq(a1x, a1y, a1z, a2x, a2y, a2z, b1x, b1y, b1z, b2x, b2y, b2z); if (d < best) best = d;
    d = segSegDistSq(a1x, a1y, a1z, a2x, a2y, a2z, b2x, b2y, b2z, b0x, b0y, b0z); if (d < best) best = d;
    d = segSegDistSq(a2x, a2y, a2z, a0x, a0y, a0z, b0x, b0y, b0z, b1x, b1y, b1z); if (d < best) best = d;
    d = segSegDistSq(a2x, a2y, a2z, a0x, a0y, a0z, b1x, b1y, b1z, b2x, b2y, b2z); if (d < best) best = d;
    d = segSegDistSq(a2x, a2y, a2z, a0x, a0y, a0z, b2x, b2y, b2z, b0x, b0y, b0z); if (d < best) best = d;
  }
  return { intersects: false, distSq: best };
}

function aabbOverlaps(a: Aabb3, b: Aabb3, tol: number): boolean {
  return (
    a.minX <= b.maxX + tol && a.maxX >= b.minX - tol &&
    a.minY <= b.maxY + tol && a.maxY >= b.minY - tol &&
    a.minZ <= b.maxZ + tol && a.maxZ >= b.minZ - tol
  );
}

function pointInAabb(pt: readonly [number, number, number], box: Aabb3): boolean {
  return (
    pt[0] > box.minX && pt[0] < box.maxX &&
    pt[1] > box.minY && pt[1] < box.maxY &&
    pt[2] > box.minZ && pt[2] < box.maxZ
  );
}

function hasInteriorPointInClosedMesh(outer: MeshBvh, inner: MeshBvh): boolean {
  const { positions, indices, triCount } = inner;
  const maxSamples = 32;
  const stride = Math.max(1, Math.floor(triCount / maxSamples));
  let tested = 0;
  for (let t = 0; t < triCount && tested < maxSamples; t += stride) {
    const i0 = indices[t * 3] * 3, i1 = indices[t * 3 + 1] * 3, i2 = indices[t * 3 + 2] * 3;
    const ax = positions[i0], ay = positions[i0 + 1], az = positions[i0 + 2];
    const bx = positions[i1], by = positions[i1 + 1], bz = positions[i1 + 2];
    const cx = positions[i2], cy = positions[i2 + 1], cz = positions[i2 + 2];
    const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
    const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    const nLen = Math.hypot(nx, ny, nz);
    if (nLen <= 1e-12) continue;
    const step = Math.min(1e-3, 0.05 * Math.sqrt(0.5 * nLen));
    const pt: [number, number, number] = [
      (ax + bx + cx) / 3 - (nx / nLen) * step,
      (ay + by + cy) / 3 - (ny / nLen) * step,
      (az + bz + cz) / 3 - (nz / nLen) * step,
    ];
    if (!pointInAabb(pt, outer.root)) continue;
    tested++;
    const p0 = rayParityInClosedMesh(outer, pt, RAY_DIRS[0]);
    const p1 = rayParityInClosedMesh(outer, pt, RAY_DIRS[1]);
    if (p0 >= 0 && p0 === p1) {
      if (p0 === 1) return true;
      continue;
    }
    const p2 = rayParityInClosedMesh(outer, pt, RAY_DIRS[2]);
    const insideVotes = (p0 === 1 ? 1 : 0) + (p1 === 1 ? 1 : 0) + (p2 === 1 ? 1 : 0);
    const outsideVotes = (p0 === 0 ? 1 : 0) + (p1 === 0 ? 1 : 0) + (p2 === 0 ? 1 : 0);
    if (insideVotes >= 2 || (insideVotes === 1 && outsideVotes === 0)) return true;
  }
  return false;
}

function rayHitsAabb(
  ox: number, oy: number, oz: number,
  invX: number, invY: number, invZ: number,
  nb: Float64Array, n6: number,
): boolean {
  const tx1 = (nb[n6] - ox) * invX, tx2 = (nb[n6 + 3] - ox) * invX;
  let tmin = Math.min(tx1, tx2), tmax = Math.max(tx1, tx2);
  const ty1 = (nb[n6 + 1] - oy) * invY, ty2 = (nb[n6 + 4] - oy) * invY;
  tmin = Math.max(tmin, Math.min(ty1, ty2));
  tmax = Math.min(tmax, Math.max(ty1, ty2));
  const tz1 = (nb[n6 + 2] - oz) * invZ, tz2 = (nb[n6 + 5] - oz) * invZ;
  tmin = Math.max(tmin, Math.min(tz1, tz2));
  tmax = Math.min(tmax, Math.max(tz1, tz2));
  return tmax >= Math.max(tmin, -1e-6);
}

function rayParityInClosedMesh(bvh: MeshBvh, pt: readonly [number, number, number], dir: readonly [number, number, number]): -1 | 0 | 1 {
  const [ox, oy, oz] = pt;
  const [dx, dy, dz] = dir;
  const invX = 1 / dx, invY = 1 / dy, invZ = 1 / dz;
  const { positions, indices, nodeBounds, nodeLeftOrStart, nodeRightOrCount, triOrder } = bvh;
  const stack: number[] = [0];
  let hits = 0;
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (!rayHitsAabb(ox, oy, oz, invX, invY, invZ, nodeBounds, node * 6)) continue;
    const rc = nodeRightOrCount[node];
    if (rc < 0) {
      const start = nodeLeftOrStart[node];
      const end = start - rc;
      for (let k = start; k < end; k++) {
        const tri = triOrder[k];
        const i0 = indices[tri * 3] * 3, i1 = indices[tri * 3 + 1] * 3, i2 = indices[tri * 3 + 2] * 3;
        const p0x = positions[i0], p0y = positions[i0 + 1], p0z = positions[i0 + 2];
        const e1x = positions[i1] - p0x, e1y = positions[i1 + 1] - p0y, e1z = positions[i1 + 2] - p0z;
        const e2x = positions[i2] - p0x, e2y = positions[i2 + 1] - p0y, e2z = positions[i2 + 2] - p0z;
        const hx = dy * e2z - dz * e2y;
        const hy = dz * e2x - dx * e2z;
        const hz = dx * e2y - dy * e2x;
        const det = e1x * hx + e1y * hy + e1z * hz;
        if (Math.abs(det) <= 1e-12) continue;
        const invDet = 1 / det;
        const sx = ox - p0x, sy = oy - p0y, sz = oz - p0z;
        const u = (sx * hx + sy * hy + sz * hz) * invDet;
        if (u < -1e-7 || u > 1 + 1e-7) continue;
        const qx = sy * e1z - sz * e1y;
        const qy = sz * e1x - sx * e1z;
        const qz = sx * e1y - sy * e1x;
        const v = (dx * qx + dy * qy + dz * qz) * invDet;
        if (v < -1e-7 || u + v > 1 + 1e-7) continue;
        const t = (e2x * qx + e2y * qy + e2z * qz) * invDet;
        if (Math.abs(t) <= 1e-5) return -1;
        if (t > 1e-5) hits++;
      }
    } else {
      stack.push(nodeLeftOrStart[node], rc);
    }
  }
  return (hits & 1) === 1 ? 1 : 0;
}

/**
 * Performs dual-BVH triangle intersection, containment (when closed), and minimum-distance
 * screening between two body meshes.
 */
export function meshBvhsOverlapOrNear(
  a: MeshBvh,
  b: MeshBvh,
  touchTol: number,
  maxDist: number,
  closedA: boolean,
  closedB: boolean,
  maxPairChecks = DEFAULT_MAX_PAIR_CHECKS,
): MeshNarrowphaseResult {
  const cutoff = Math.max(maxDist, touchTol);
  const cutoffSq = cutoff * cutoff;
  const touchTolSq = touchTol * touchTol;
  let bestDistSq = Infinity;
  let checks = 0;
  let budgetExceeded = false;

  const stackA: number[] = [0];
  const stackB: number[] = [0];
  const nbA = a.nodeBounds, nbB = b.nodeBounds;
  const tbA = a.triBounds, tbB = b.triBounds;
  const lcA = a.nodeLeftOrStart, rcA = a.nodeRightOrCount;
  const lcB = b.nodeLeftOrStart, rcB = b.nodeRightOrCount;

  while (stackA.length > 0) {
    const nA = stackA.pop()!;
    const nB = stackB.pop()!;
    const gapSq = nodeGapSq(nbA, nA * 6, nbB, nB * 6);
    if (gapSq > cutoffSq || (gapSq > touchTolSq && gapSq >= bestDistSq)) continue;

    const rA = rcA[nA], rB = rcB[nB];
    if (rA < 0 && rB < 0) {
      const sA = lcA[nA], eA = sA - rA;
      const sB = lcB[nB], eB = sB - rB;
      for (let i = sA; i < eA; i++) {
        const triA = a.triOrder[i];
        const oA = triA * 6;
        for (let j = sB; j < eB; j++) {
          const triB = b.triOrder[j];
          const tGapSq = nodeGapSq(tbA, oA, tbB, triB * 6);
          if (tGapSq > cutoffSq || (tGapSq > touchTolSq && tGapSq >= bestDistSq)) continue;
          if (++checks > maxPairChecks) {
            budgetExceeded = true;
            break;
          }
          const skipDist = bestDistSq <= touchTolSq || tGapSq >= bestDistSq;
          const hit = triPairIntersectAndDistSq(a.positions, a.indices, triA, b.positions, b.indices, triB, touchTolSq, skipDist);
          if (hit.intersects) {
            return { intersecting: true, contained: false, minDistUpper: 0, withinDist: true, budgetExceeded: false };
          }
          if (hit.distSq < bestDistSq) bestDistSq = hit.distSq;
        }
        if (budgetExceeded) break;
      }
      if (budgetExceeded) break;
    } else if (rA < 0) {
      const c0 = lcB[nB], c1 = rB;
      if (nodeGapSq(nbA, nA * 6, nbB, c0 * 6) <= nodeGapSq(nbA, nA * 6, nbB, c1 * 6)) {
        stackA.push(nA, nA); stackB.push(c1, c0);
      } else {
        stackA.push(nA, nA); stackB.push(c0, c1);
      }
    } else if (rB < 0) {
      const c0 = lcA[nA], c1 = rA;
      if (nodeGapSq(nbA, c0 * 6, nbB, nB * 6) <= nodeGapSq(nbA, c1 * 6, nbB, nB * 6)) {
        stackA.push(c1, c0); stackB.push(nB, nB);
      } else {
        stackA.push(c0, c1); stackB.push(nB, nB);
      }
    } else {
      const offA = nA * 6, offB = nB * 6;
      const volA = (nbA[offA + 3] - nbA[offA]) * (nbA[offA + 4] - nbA[offA + 1]) * (nbA[offA + 5] - nbA[offA + 2]);
      const volB = (nbB[offB + 3] - nbB[offB]) * (nbB[offB + 4] - nbB[offB + 1]) * (nbB[offB + 5] - nbB[offB + 2]);
      if (volA >= volB) {
        const c0 = lcA[nA], c1 = rA;
        if (nodeGapSq(nbA, c0 * 6, nbB, offB) <= nodeGapSq(nbA, c1 * 6, nbB, offB)) {
          stackA.push(c1, c0); stackB.push(nB, nB);
        } else {
          stackA.push(c0, c1); stackB.push(nB, nB);
        }
      } else {
        const c0 = lcB[nB], c1 = rB;
        if (nodeGapSq(nbA, offA, nbB, c0 * 6) <= nodeGapSq(nbA, offA, nbB, c1 * 6)) {
          stackA.push(nA, nA); stackB.push(c1, c0);
        } else {
          stackA.push(nA, nA); stackB.push(c0, c1);
        }
      }
    }
  }

  let contained = false;
  if (!budgetExceeded && aabbOverlaps(a.root, b.root, -touchTol)) {
    if (closedB && hasInteriorPointInClosedMesh(b, a)) {
      contained = true;
    } else if (closedA && hasInteriorPointInClosedMesh(a, b)) {
      contained = true;
    }
  }

  const minDistUpper = contained ? 0 : Math.sqrt(bestDistSq);
  return {
    intersecting: false,
    contained,
    minDistUpper,
    withinDist: contained || budgetExceeded || bestDistSq <= cutoffSq,
    budgetExceeded,
  };
}
