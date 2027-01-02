// K2 (D141, upgraded with 30-bit Morton LBVH in #6531): one bounding-volume hierarchy over a triangle mesh
// (positions, three indices a triangle), and its two queries: the nearest hit along a ray, and the nearest point
// of the surface to a point. Built in O(n) via 30-bit Morton Z-order radix sort and bottom-up AABB refit into
// flat typed arrays with zero object allocations; queries allocate nothing.
import { encodeMorton30, sortMorton30InPlace } from './morton-lbvh.js';

/** The hierarchy and its mesh. Per node: its box [x0, y0, z0, x1, y1, z1]; its first child (the second is next), or −1 for a leaf; a leaf's triangles order[start, start + count). */
export interface TriangleBvh {
  readonly positions: Float64Array; readonly indices: Uint32Array;
  readonly box: Float64Array; readonly left: Int32Array; readonly start: Int32Array; readonly count: Int32Array; readonly order: Uint32Array;
  readonly nodes: number;
  /** The largest coordinate's magnitude (at least 1): a scale for tolerances. */
  readonly size: number;
}
export interface TriangleBvhOptions { readonly leafSize?: number }

let triBoxScratch = new Float64Array(6 * 1024);
let mortonScratch = new Uint32Array(1024);
let todoScratch = new Int32Array(4 * 2048);

function ensureTriBvhScratch(nt: number, cap: number): void {
  if (triBoxScratch.length < 6 * nt) {
    let s = triBoxScratch.length;
    while (s < 6 * nt) s *= 2;
    triBoxScratch = new Float64Array(s);
  }
  if (mortonScratch.length < nt) {
    let s = mortonScratch.length;
    while (s < nt) s *= 2;
    mortonScratch = new Uint32Array(s);
  }
  if (todoScratch.length < 4 * cap) {
    let s = todoScratch.length;
    while (s < 4 * cap) s *= 2;
    todoScratch = new Int32Array(s);
  }
}

/** The hierarchy over a mesh's triangles. Typed arrays are taken as they are (a Float64Array and a Uint32Array are not copied). */
export function triangleBvh(positions: ArrayLike<number>, indices: ArrayLike<number>, options: TriangleBvhOptions = {}): TriangleBvh {
  const P = positions instanceof Float64Array ? positions : Float64Array.from(positions);
  const I = indices instanceof Uint32Array ? indices : Uint32Array.from(indices);
  const leaf = Math.max(1, Math.floor(options.leafSize ?? 4)), nt = Math.floor(I.length / 3);
  const cap = Math.max(1, 2 * nt);
  ensureTriBvhScratch(nt, cap);

  const order = new Uint32Array(nt);
  const triBoxes = triBoxScratch;
  const codes = mortonScratch;
  let size = 1;
  let cMinX = Infinity, cMinY = Infinity, cMinZ = Infinity;
  let cMaxX = -Infinity, cMaxY = -Infinity, cMaxZ = -Infinity;

  for (let t = 0; t < nt; t++) {
    order[t] = t;
    const i0 = 3 * I[3 * t], i1 = 3 * I[3 * t + 1], i2 = 3 * I[3 * t + 2];
    const x0 = P[i0], y0 = P[i0 + 1], z0 = P[i0 + 2];
    const x1 = P[i1], y1 = P[i1 + 1], z1 = P[i1 + 2];
    const x2 = P[i2], y2 = P[i2 + 1], z2 = P[i2 + 2];
    const minX = x0 < x1 ? (x0 < x2 ? x0 : x2) : (x1 < x2 ? x1 : x2);
    const minY = y0 < y1 ? (y0 < y2 ? y0 : y2) : (y1 < y2 ? y1 : y2);
    const minZ = z0 < z1 ? (z0 < z2 ? z0 : z2) : (z1 < z2 ? z1 : z2);
    const maxX = x0 > x1 ? (x0 > x2 ? x0 : x2) : (x1 > x2 ? x1 : x2);
    const maxY = y0 > y1 ? (y0 > y2 ? y0 : y2) : (y1 > y2 ? y1 : y2);
    const maxZ = z0 > z1 ? (z0 > z2 ? z0 : z2) : (z1 > z2 ? z1 : z2);
    const b6 = 6 * t;
    triBoxes[b6] = minX; triBoxes[b6 + 1] = minY; triBoxes[b6 + 2] = minZ;
    triBoxes[b6 + 3] = maxX; triBoxes[b6 + 4] = maxY; triBoxes[b6 + 5] = maxZ;
    const cx = 0.5 * (minX + maxX);
    const cy = 0.5 * (minY + maxY);
    const cz = 0.5 * (minZ + maxZ);
    if (cx < cMinX) cMinX = cx; if (cx > cMaxX) cMaxX = cx;
    if (cy < cMinY) cMinY = cy; if (cy > cMaxY) cMaxY = cy;
    if (cz < cMinZ) cMinZ = cz; if (cz > cMaxZ) cMaxZ = cz;
    const ax = Math.max(Math.abs(minX), Math.abs(maxX));
    const ay = Math.max(Math.abs(minY), Math.abs(maxY));
    const az = Math.max(Math.abs(minZ), Math.abs(maxZ));
    if (ax > size) size = ax; if (ay > size) size = ay; if (az > size) size = az;
  }

  if (nt > 1) {
    const sx = cMaxX > cMinX ? 1024 / (cMaxX - cMinX) : 0;
    const sy = cMaxY > cMinY ? 1024 / (cMaxY - cMinY) : 0;
    const sz = cMaxZ > cMinZ ? 1024 / (cMaxZ - cMinZ) : 0;
    for (let t = 0; t < nt; t++) {
      const b6 = 6 * t;
      const cx = 0.5 * (triBoxes[b6] + triBoxes[b6 + 3]);
      const cy = 0.5 * (triBoxes[b6 + 1] + triBoxes[b6 + 4]);
      const cz = 0.5 * (triBoxes[b6 + 2] + triBoxes[b6 + 5]);
      const qx = sx > 0 ? Math.min(1023, Math.max(0, ((cx - cMinX) * sx) | 0)) : 0;
      const qy = sy > 0 ? Math.min(1023, Math.max(0, ((cy - cMinY) * sy) | 0)) : 0;
      const qz = sz > 0 ? Math.min(1023, Math.max(0, ((cz - cMinZ) * sz) | 0)) : 0;
      codes[t] = encodeMorton30(qx, qy, qz);
    }
    sortMorton30InPlace(codes, order, nt);
  }

  const box = new Float64Array(6 * cap), left = new Int32Array(cap).fill(-1), start = new Int32Array(cap), count = new Int32Array(cap);
  const todo = todoScratch;
  const maxDepth = Math.ceil(Math.log2(Math.max(1, nt / leaf))) + 1;
  let nodes = 1, top = 0;
  todo[top++] = 0; todo[top++] = 0; todo[top++] = nt; todo[top++] = 0;
  while (top) {
    const depth = todo[--top], c = todo[--top], s = todo[--top], n = todo[--top];
    start[n] = s; count[n] = c;
    if (c <= leaf) {
      let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
      for (let i = s; i < s + c; i++) {
        const tb = 6 * order[i];
        if (triBoxes[tb] < x0) x0 = triBoxes[tb];
        if (triBoxes[tb + 1] < y0) y0 = triBoxes[tb + 1];
        if (triBoxes[tb + 2] < z0) z0 = triBoxes[tb + 2];
        if (triBoxes[tb + 3] > x1) x1 = triBoxes[tb + 3];
        if (triBoxes[tb + 4] > y1) y1 = triBoxes[tb + 4];
        if (triBoxes[tb + 5] > z1) z1 = triBoxes[tb + 5];
      }
      const b = 6 * n;
      box[b] = x0; box[b + 1] = y0; box[b + 2] = z0;
      box[b + 3] = x1; box[b + 4] = y1; box[b + 5] = z1;
      continue;
    }
    // Split at highest differing Morton bit (O(log c) binary search), falling back to midpoint on ties.
    const firstCode = codes[s];
    const lastCode = codes[s + c - 1];
    let split: number;
    if (firstCode === lastCode) {
      split = s + (c >> 1);
    } else {
      const commonPrefix = Math.clz32(firstCode ^ lastCode);
      split = s;
      let step = c;
      do {
        step = (step + 1) >> 1;
        const newSplit = split + step;
        if (newSplit < s + c - 1 && Math.clz32(firstCode ^ codes[newSplit]) > commonPrefix) {
          split = newSplit;
        }
      } while (step > 1);
      split += 1;
      // Guarantee strict logarithmic depth (maxDepth <= ceil(log2(nt/leaf)) + 1) while preserving Morton octree splits.
      const rem = maxDepth - (depth + 1);
      const maxChild = rem >= 30 ? c : leaf * (1 << rem);
      const lc = split - s, rc = c - lc;
      if (lc <= 0 || rc <= 0 || lc > maxChild || rc > maxChild) split = s + (c >> 1);
    }
    const leftCount = split - s;
    const l = nodes++, r = nodes++;
    left[n] = l;
    todo[top++] = r; todo[top++] = split; todo[top++] = c - leftCount; todo[top++] = depth + 1;
    todo[top++] = l; todo[top++] = s; todo[top++] = leftCount; todo[top++] = depth + 1;
  }

  // Bottom-up O(nodes) AABB union pass (parent index n is always < child indices l, l + 1).
  for (let n = nodes - 1; n >= 0; n--) {
    const l = left[n];
    if (l >= 0) {
      const b = 6 * n, bl = 6 * l, br = 6 * (l + 1);
      box[b] = box[bl] < box[br] ? box[bl] : box[br];
      box[b + 1] = box[bl + 1] < box[br + 1] ? box[bl + 1] : box[br + 1];
      box[b + 2] = box[bl + 2] < box[br + 2] ? box[bl + 2] : box[br + 2];
      box[b + 3] = box[bl + 3] > box[br + 3] ? box[bl + 3] : box[br + 3];
      box[b + 4] = box[bl + 4] > box[br + 4] ? box[bl + 4] : box[br + 4];
      box[b + 5] = box[bl + 5] > box[br + 5] ? box[bl + 5] : box[br + 5];
    }
  }
  return {
    positions: P,
    indices: I,
    box: box.subarray(0, 6 * nodes),
    left: left.subarray(0, nodes),
    start: start.subarray(0, nodes),
    count: count.subarray(0, nodes),
    order,
    nodes,
    size,
  };
}

let stack = new Int32Array(256);
function grow(): void { const s = new Int32Array(stack.length * 2); s.set(stack); stack = s; }

function rayBoxEntry(
  B: Float64Array, b: number,
  ox: number, oy: number, oz: number,
  ix: number, iy: number, iz: number,
  fx: boolean, fy: boolean, fz: boolean,
  best: number,
): number {
  let lo = -Infinity, hi = Infinity, t0: number, t1: number;
  if (fx) { if (ox < B[b] || ox > B[b + 3]) return Infinity; }
  else { t0 = (B[b] - ox) * ix; t1 = (B[b + 3] - ox) * ix; lo = t0 < t1 ? t0 : t1; hi = t0 > t1 ? t0 : t1; }
  if (fy) { if (oy < B[b + 1] || oy > B[b + 4]) return Infinity; }
  else { t0 = (B[b + 1] - oy) * iy; t1 = (B[b + 4] - oy) * iy; const mn = t0 < t1 ? t0 : t1, mx = t0 > t1 ? t0 : t1; if (mn > lo) lo = mn; if (mx < hi) hi = mx; }
  if (fz) { if (oz < B[b + 2] || oz > B[b + 5]) return Infinity; }
  else { t0 = (B[b + 2] - oz) * iz; t1 = (B[b + 5] - oz) * iz; const mn = t0 < t1 ? t0 : t1, mx = t0 > t1 ? t0 : t1; if (mn > lo) lo = mn; if (mx < hi) hi = mx; }
  if (!(hi >= (lo > 0 ? lo : 0)) || lo > best) return Infinity;
  return lo;
}

/**
 * The nearest crossing of the ray o + t·d with the mesh beyond `minT` (default 1e-6, in d's lengths; Möller–Trumbore; a triangle whose determinant is
 * within `detTol` of zero — the ray in its plane — is passed), skipping triangle `skip`; Infinity when there is none.
 * Hits on a triangle's edges count. `d` need not be unit: t is in its lengths.
 */
export function rayHit(bvh: TriangleBvh, o: ArrayLike<number>, d: ArrayLike<number>, minT = 1e-6, skip = -1, detTol = 1e-14): number {
  const P = bvh.positions, I = bvh.indices, B = bvh.box, ox = o[0], oy = o[1], oz = o[2], dx = d[0], dy = d[1], dz = d[2];
  const ix = 1 / dx, iy = 1 / dy, iz = 1 / dz, fx = dx === 0, fy = dy === 0, fz = dz === 0;
  let best = Infinity;
  if (rayBoxEntry(B, 0, ox, oy, oz, ix, iy, iz, fx, fy, fz, best) === Infinity) return Infinity;
  let top = 0; stack[top++] = 0;
  while (top) {
    const n = stack[--top];
    const l = bvh.left[n];
    if (l >= 0) {
      const r = l + 1;
      const tL = rayBoxEntry(B, 6 * l, ox, oy, oz, ix, iy, iz, fx, fy, fz, best);
      const tR = rayBoxEntry(B, 6 * r, ox, oy, oz, ix, iy, iz, fx, fy, fz, best);
      if (top + 2 > stack.length) grow();
      if (tL <= tR) {
        if (tR < Infinity) stack[top++] = r;
        if (tL < Infinity) stack[top++] = l;
      } else {
        if (tL < Infinity) stack[top++] = l;
        if (tR < Infinity) stack[top++] = r;
      }
      continue;
    }
    for (let i = bvh.start[n], e = i + bvh.count[n]; i < e; i++) {
      const tri = bvh.order[i]; if (tri === skip) continue;
      const t3 = 3 * tri, a = 3 * I[t3], c = 3 * I[t3 + 1], f = 3 * I[t3 + 2];
      const e1x = P[c] - P[a], e1y = P[c + 1] - P[a + 1], e1z = P[c + 2] - P[a + 2], e2x = P[f] - P[a], e2y = P[f + 1] - P[a + 1], e2z = P[f + 2] - P[a + 2];
      const hx = dy * e2z - dz * e2y, hy = dz * e2x - dx * e2z, hz = dx * e2y - dy * e2x, det = e1x * hx + e1y * hy + e1z * hz;
      if (det > -detTol && det < detTol) continue;
      const sx = ox - P[a], sy = oy - P[a + 1], sz = oz - P[a + 2], u = (sx * hx + sy * hy + sz * hz) / det;
      if (u < 0 || u > 1) continue;
      const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x, v = (dx * qx + dy * qy + dz * qz) / det;
      if (v < 0 || u + v > 1) continue;
      const t = (e2x * qx + e2y * qy + e2z * qz) / det;
      if (t > minT && t < best) best = t;
    }
  }
  return best;
}

/** The squared distance from a point to a box (0 inside). */
function box2(B: Float64Array, b: number, x: number, y: number, z: number): number {
  const dx = Math.max(B[b] - x, 0, x - B[b + 3]), dy = Math.max(B[b + 1] - y, 0, y - B[b + 4]), dz = Math.max(B[b + 2] - z, 0, z - B[b + 5]);
  return dx * dx + dy * dy + dz * dz;
}
/** The squared distance from a point to the mesh's surface, when less than `bound2` (else `bound2`): branch and bound, the nearer child first. */
export function nearestDistance2(bvh: TriangleBvh, x: number, y: number, z: number, bound2 = Infinity): number {
  const B = bvh.box, P = bvh.positions, I = bvh.indices;
  let best = bound2, top = 0; stack[top++] = 0;
  while (top) {
    const n = stack[--top];
    if (box2(B, 6 * n, x, y, z) >= best) continue;
    const l = bvh.left[n];
    if (l < 0) {
      for (let i = bvh.start[n], e = i + bvh.count[n]; i < e; i++) { const d = pointTriangleDistance2(P, I, bvh.order[i], x, y, z); if (d < best) best = d; }
      continue;
    }
    const r = l + 1, dl = box2(B, 6 * l, x, y, z), dr = box2(B, 6 * r, x, y, z);
    if (top + 2 > stack.length) grow();
    if (dl < dr) { if (dr < best) stack[top++] = r; if (dl < best) stack[top++] = l; }
    else { if (dl < best) stack[top++] = l; if (dr < best) stack[top++] = r; }
  }
  return best;
}

/** The squared distance from a point to triangle k of a mesh (the closest point by its Voronoi regions, Ericson 5.1.5). */
export function pointTriangleDistance2(P: ArrayLike<number>, I: ArrayLike<number>, k: number, px: number, py: number, pz: number): number {
  const a = 3 * I[3 * k], b = 3 * I[3 * k + 1], c = 3 * I[3 * k + 2];
  const ax = P[a], ay = P[a + 1], az = P[a + 2];
  const abx = P[b] - ax, aby = P[b + 1] - ay, abz = P[b + 2] - az, acx = P[c] - ax, acy = P[c + 1] - ay, acz = P[c + 2] - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz, d2 = acx * apx + acy * apy + acz * apz;
  let qx: number, qy: number, qz: number;
  if (d1 <= 0 && d2 <= 0) { qx = ax; qy = ay; qz = az; }
  else {
    const bpx = px - P[b], bpy = py - P[b + 1], bpz = pz - P[b + 2], d3 = abx * bpx + aby * bpy + abz * bpz, d4 = acx * bpx + acy * bpy + acz * bpz;
    const cpx = px - P[c], cpy = py - P[c + 1], cpz = pz - P[c + 2], d5 = abx * cpx + aby * cpy + abz * cpz, d6 = acx * cpx + acy * cpy + acz * cpz;
    const vc = d1 * d4 - d3 * d2, vb = d5 * d2 - d1 * d6, va = d3 * d6 - d5 * d4;
    if (d3 >= 0 && d4 <= d3) { qx = P[b]; qy = P[b + 1]; qz = P[b + 2]; }
    else if (d6 >= 0 && d5 <= d6) { qx = P[c]; qy = P[c + 1]; qz = P[c + 2]; }
    else if (vc <= 0 && d1 >= 0 && d3 <= 0) { const v = d1 / (d1 - d3); qx = ax + v * abx; qy = ay + v * aby; qz = az + v * abz; }
    else if (vb <= 0 && d2 >= 0 && d6 <= 0) { const w = d2 / (d2 - d6); qx = ax + w * acx; qy = ay + w * acy; qz = az + w * acz; }
    else if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) { const w = (d4 - d3) / ((d4 - d3) + (d5 - d6)); qx = P[b] + w * (P[c] - P[b]); qy = P[b + 1] + w * (P[c + 1] - P[b + 1]); qz = P[b + 2] + w * (P[c + 2] - P[b + 2]); }
    else { const den = 1 / (va + vb + vc), v = vb * den, w = vc * den; qx = ax + abx * v + acx * w; qy = ay + aby * v + acy * w; qz = az + abz * v + acz * w; }
  }
  const dx = px - qx, dy = py - qy, dz = pz - qz;
  return dx * dx + dy * dy + dz * dz;
}

/** The point of triangle abc nearest p (Ericson 5.1.5's regions; K4), written into `out` (by default a new one). */
export function closestPointOnTriangle(p: ArrayLike<number>, a: ArrayLike<number>, b: ArrayLike<number>, c: ArrayLike<number>, out: [number, number, number] = [0, 0, 0]): [number, number, number] {
  const ax = a[0], ay = a[1], az = a[2], abx = b[0] - ax, aby = b[1] - ay, abz = b[2] - az, acx = c[0] - ax, acy = c[1] - ay, acz = c[2] - az;
  const apx = p[0] - ax, apy = p[1] - ay, apz = p[2] - az, d1 = abx * apx + aby * apy + abz * apz, d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) { out[0] = ax; out[1] = ay; out[2] = az; return out; }
  const bpx = p[0] - b[0], bpy = p[1] - b[1], bpz = p[2] - b[2], d3 = abx * bpx + aby * bpy + abz * bpz, d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) { out[0] = b[0]; out[1] = b[1]; out[2] = b[2]; return out; }
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) { const t = d1 / (d1 - d3); out[0] = ax + t * abx; out[1] = ay + t * aby; out[2] = az + t * abz; return out; }
  const cpx = p[0] - c[0], cpy = p[1] - c[1], cpz = p[2] - c[2], d5 = abx * cpx + aby * cpy + abz * cpz, d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) { out[0] = c[0]; out[1] = c[1]; out[2] = c[2]; return out; }
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) { const t = d2 / (d2 - d6); out[0] = ax + t * acx; out[1] = ay + t * acy; out[2] = az + t * acz; return out; }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) { const t = (d4 - d3) / ((d4 - d3) + (d5 - d6)); out[0] = b[0] + t * (c[0] - b[0]); out[1] = b[1] + t * (c[1] - b[1]); out[2] = b[2] + t * (c[2] - b[2]); return out; }
  const den = 1 / (va + vb + vc), v = vb * den, w = vc * den;
  out[0] = ax + abx * v + acx * w; out[1] = ay + aby * v + acy * w; out[2] = az + abz * v + acz * w;
  return out;
}
