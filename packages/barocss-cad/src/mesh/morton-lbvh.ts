// Pure TypeScript (MIT cleanroom, Zero WASM) 30-bit Morton LBVH (TypedArray),
// Kernel12 certified ray-triangle intersection predicate, and firstNewVert local post-boolean topology cleanup (#6531).
import { kernelRefusal, type KernelError } from '../core/barocss-error.js';
import {
  twoDiff,
  expansionSum,
  expansionDiff,
  expansionMultiply,
  expansionSign,
} from '../exact-proof/certified-predicates.js';

export interface MortonLbvhOptions {
  /** Maximum triangles per leaf (default 8). */
  readonly leafSize?: number;
}

/**
 * Zero-GC flat Structure-of-Arrays (SoA) 30-bit Morton Linear BVH.
 *
 * Node encoding (`0 <= node < nodeCount`, root is always `0`):
 * - Leaf node: `countOrNegRight[node] > 0` (`count`), `leftOrStart[node] = start` into `triOrder`.
 * - Internal node: `countOrNegRight[node] <= 0` (`-rightChild`, since `rightChild >= 1`), `leftOrStart[node] = leftChild`.
 */
export interface MortonLbvh {
  readonly nodeCount: number;
  readonly triCount: number;
  readonly minX: Float64Array;
  readonly minY: Float64Array;
  readonly maxX: Float64Array;
  readonly maxY: Float64Array;
  readonly minZ: Float64Array;
  readonly maxZ: Float64Array;
  readonly leftOrStart: Int32Array;
  readonly countOrNegRight: Int32Array;
  readonly triOrder: Uint32Array;
  readonly mortonCodes: Uint32Array;
  /** Interleaved `[minX, minY, minZ, maxX, maxY, maxZ]` per source triangle `t` (`length === triCount * 6`). */
  readonly triBounds: Float64Array;
  /** Scene scale (`max |coord|`). */
  readonly size: number;
}

export type Kernel12Provenance = 'float-filter' | 'exact-sos';

export interface Kernel12RayResult {
  /**
   * Certified topological crossing sign:
   * - `+1`: ray crosses triangle along `t > 0` in the direction of `N = (V1 - V0) x (V2 - V0)` (`N · D > 0`)
   * - `-1`: ray crosses triangle along `t > 0` against `N` (`N · D < 0`)
   * - `0`: ray misses triangle (under global SoS tie-breaking on shared edges/vertices)
   * - `'on'`: ray origin lies within `boundaryTol` of the triangle
   */
  readonly crossing: -1 | 0 | 1 | 'on';
  /** Provenance certificate (`'float-filter'` when error bound holds, `'exact-sos'` when Shewchuk expansion / SoS used). */
  readonly provenance: Kernel12Provenance;
}

export interface Kernel12CrossingSummary {
  readonly crossings: number;
  readonly netSigned: number;
  readonly onBoundary: boolean;
  readonly exactEvaluations: number;
}

export interface LocalTopologyCleanupOptions {
  /** First newly added vertex index (`0 <= firstNewVert <= positions.length / 3`). */
  readonly firstNewVert: number;
  /** First newly added triangle index (`0 <= firstNewTri <= indices.length / 3`, default `0`). */
  readonly firstNewTri?: number;
  /** Optional axis-aligned cut planes `[axis, offset]` separating untouched far mesh from active boolean locus. */
  readonly cutPlanes?: readonly (readonly [number, number])[];
  /** Spatial weld tolerance (`> 0`); defaults to `Math.max(1e-9, size * 1e-6)`. */
  readonly weldTolerance?: number;
}

export interface LocalTopologyCleanupResult {
  readonly positions: Float64Array;
  readonly indices: Uint32Array;
  readonly groups: Int32Array;
  /** Number of active-locus vertices welded onto canonical counterparts. */
  readonly activeVerticesWelded: number;
  /** Number of triangles touching the active locus inspected for degeneracy / T-junctions. */
  readonly activeTrianglesInspected: number;
  /** Number of T-junction edge splits applied along active cut seams. */
  readonly tJunctionSplits: number;
}

export const lbvhInputError = (detail: string): never => {
  throw kernelRefusal('morton-lbvh', 'INPUT', detail);
};

export const lbvhRefusal = (code: 'GEOMETRY' | 'DEGENERATE', detail: string): KernelError =>
  kernelRefusal('morton-lbvh', code, detail);

/** Expand a 10-bit integer `[0..1023]` into 30 bits spaced by 2 zeros (`0b..z..y..x`). */
export function expandBits10(v: number): number {
  let x = v & 0x000003ff;
  x = (x | (x << 16)) & 0x030000ff;
  x = (x | (x << 8)) & 0x0300f00f;
  x = (x | (x << 4)) & 0x030c30c3;
  x = (x | (x << 2)) & 0x09249249;
  return x >>> 0;
}

/** Encode normalized `[0, 1]` coordinates `(nx, ny, nz)` into an unsigned 30-bit 3D Morton code. */
export function morton3D30(nx: number, ny: number, nz: number): number {
  const ix = nx <= 0 ? 0 : nx >= 1 ? 1023 : (nx * 1024) | 0;
  const iy = ny <= 0 ? 0 : ny >= 1 ? 1023 : (ny * 1024) | 0;
  const iz = nz <= 0 ? 0 : nz >= 1 ? 1023 : (nz * 1024) | 0;
  return ((expandBits10(ix) << 2) | (expandBits10(iy) << 1) | expandBits10(iz)) >>> 0;
}

/** Encode pre-quantized 10-bit integer grid coordinates `[0..1023]` into an unsigned 30-bit Morton code. */
export function encodeMorton30(qx: number, qy: number, qz: number): number {
  return ((expandBits10(qx) << 2) | (expandBits10(qy) << 1) | expandBits10(qz)) >>> 0;
}

// Reusable scratch buffers for zero-GC radix sort and hierarchy construction
let scratchCodesTmp = new Uint32Array(1024);
let scratchOrderTmp = new Uint32Array(1024);
const radixHist0 = new Uint32Array(1024);
const radixHist1 = new Uint32Array(1024);
const radixHist2 = new Uint32Array(1024);
let buildTodoStack = new Int32Array(384);
let buildBusy = false;

function ensureSortScratch(n: number): { codesTmp: Uint32Array; orderTmp: Uint32Array } {
  if (buildBusy) {
    return { codesTmp: new Uint32Array(n), orderTmp: new Uint32Array(n) };
  }
  if (scratchCodesTmp.length < n) {
    let cap = scratchCodesTmp.length;
    while (cap < n) cap *= 2;
    scratchCodesTmp = new Uint32Array(cap);
    scratchOrderTmp = new Uint32Array(cap);
  }
  return { codesTmp: scratchCodesTmp, orderTmp: scratchOrderTmp };
}

/** 3-pass 10-bit LSD radix sort on 30-bit unsigned Morton codes (`O(N)`, zero object allocations). */
export function sortMorton30InPlace(codes: Uint32Array, order: Uint32Array, n: number): void {
  sortMorton30(codes, order, n);
}

function sortMorton30(codes: Uint32Array, order: Uint32Array, n: number): void {
  if (n <= 32) {
    // Insertion sort for tiny triangle counts avoids 3x1024 histogram clear overhead
    for (let i = 1; i < n; i++) {
      const c = codes[i];
      const id = order[i];
      let j = i - 1;
      while (j >= 0 && (codes[j] > c || (codes[j] === c && order[j] > id))) {
        codes[j + 1] = codes[j];
        order[j + 1] = order[j];
        j--;
      }
      codes[j + 1] = c;
      order[j + 1] = id;
    }
    return;
  }

  radixHist0.fill(0);
  radixHist1.fill(0);
  radixHist2.fill(0);
  for (let i = 0; i < n; i++) {
    const c = codes[i];
    radixHist0[c & 0x3ff]++;
    radixHist1[(c >>> 10) & 0x3ff]++;
    radixHist2[(c >>> 20) & 0x3ff]++;
  }
  let sum0 = 0, sum1 = 0, sum2 = 0;
  for (let b = 0; b < 1024; b++) {
    const c0 = radixHist0[b]; radixHist0[b] = sum0; sum0 += c0;
    const c1 = radixHist1[b]; radixHist1[b] = sum1; sum1 += c1;
    const c2 = radixHist2[b]; radixHist2[b] = sum2; sum2 += c2;
  }

  const { codesTmp, orderTmp } = ensureSortScratch(n);

  // Pass 0: bits 0..9 (codes -> tmp)
  for (let i = 0; i < n; i++) {
    const c = codes[i];
    const dst = radixHist0[c & 0x3ff]++;
    codesTmp[dst] = c;
    orderTmp[dst] = order[i];
  }
  // Pass 1: bits 10..19 (tmp -> codes)
  for (let i = 0; i < n; i++) {
    const c = codesTmp[i];
    const dst = radixHist1[(c >>> 10) & 0x3ff]++;
    codes[dst] = c;
    order[dst] = orderTmp[i];
  }
  // Pass 2: bits 20..29 (codes -> tmp, then copy back)
  for (let i = 0; i < n; i++) {
    const c = codes[i];
    const dst = radixHist2[(c >>> 20) & 0x3ff]++;
    codesTmp[dst] = c;
    orderTmp[dst] = order[i];
  }
  codes.set(codesTmp.subarray(0, n));
  order.set(orderTmp.subarray(0, n));
}

/**
 * Karras highest-differing-bit prefix split on sorted `codes[first..last]` (`first < last`),
 * falling back to balanced index midpoint when endpoints share identical 30-bit Morton codes.
 */
export function findMortonPrefixSplit(codes: Uint32Array, first: number, last: number): number {
  const firstCode = codes[first];
  const lastCode = codes[last];
  if (firstCode === lastCode) return (first + last) >> 1;

  const commonPrefix = Math.clz32(firstCode ^ lastCode);
  let split = first;
  let step = last - first;
  do {
    step = (step + 1) >> 1;
    const newSplit = split + step;
    if (newSplit < last) {
      const splitPrefix = Math.clz32(firstCode ^ codes[newSplit]);
      if (splitPrefix > commonPrefix) split = newSplit;
    }
  } while (step > 1);
  return split;
}

/**
 * Build a flat `TypedArray` 30-bit Morton LBVH directly from precomputed per-triangle AABBs
 * (`triBounds` of length `>= triCount * 6`, interleaved `[minX, minY, minZ, maxX, maxY, maxZ]`).
 */
export function buildMortonLbvhFromBounds(
  triBounds: Float64Array,
  triCount: number,
  options: MortonLbvhOptions = {},
): MortonLbvh {
  if (!Number.isInteger(triCount) || triCount < 0) {
    lbvhInputError(`triCount must be a non-negative integer (got ${triCount})`);
  }
  if (triBounds.length < triCount * 6) {
    lbvhInputError(`triBounds length (${triBounds.length}) < triCount * 6 (${triCount * 6})`);
  }
  const leafSizeRaw = options.leafSize ?? 8;
  if (!Number.isFinite(leafSizeRaw) || leafSizeRaw < 1) {
    lbvhInputError(`leafSize must be >= 1 (got ${leafSizeRaw})`);
  }
  const leafSize = Math.max(1, leafSizeRaw | 0);

  if (triCount === 0) {
    return {
      nodeCount: 0,
      triCount: 0,
      minX: new Float64Array(0),
      minY: new Float64Array(0),
      minZ: new Float64Array(0),
      maxX: new Float64Array(0),
      maxY: new Float64Array(0),
      maxZ: new Float64Array(0),
      leftOrStart: new Int32Array(0),
      countOrNegRight: new Int32Array(0),
      triOrder: new Uint32Array(0),
      mortonCodes: new Uint32Array(0),
      triBounds,
      size: 0,
    };
  }

  let cMinX = Infinity, cMinY = Infinity, cMinZ = Infinity;
  let cMaxX = -Infinity, cMaxY = -Infinity, cMaxZ = -Infinity;
  let size = 0;

  for (let t = 0; t < triCount; t++) {
    const o = t * 6;
    const x0 = triBounds[o], y0 = triBounds[o + 1], z0 = triBounds[o + 2];
    const x1 = triBounds[o + 3], y1 = triBounds[o + 4], z1 = triBounds[o + 5];
    if (!Number.isFinite(x0) || !Number.isFinite(y0) || !Number.isFinite(z0)
      || !Number.isFinite(x1) || !Number.isFinite(y1) || !Number.isFinite(z1)) {
      lbvhInputError(`non-finite AABB coordinate at triangle ${t}`);
    }
    const cx = 0.5 * (x0 + x1);
    const cy = 0.5 * (y0 + y1);
    const cz = 0.5 * (z0 + z1);
    if (cx < cMinX) cMinX = cx;
    if (cx > cMaxX) cMaxX = cx;
    if (cy < cMinY) cMinY = cy;
    if (cy > cMaxY) cMaxY = cy;
    if (cz < cMinZ) cMinZ = cz;
    if (cz > cMaxZ) cMaxZ = cz;
    const ax0 = Math.abs(x0), ay0 = Math.abs(y0), az0 = Math.abs(z0);
    const ax1 = Math.abs(x1), ay1 = Math.abs(y1), az1 = Math.abs(z1);
    if (ax0 > size) size = ax0;
    if (ay0 > size) size = ay0;
    if (az0 > size) size = az0;
    if (ax1 > size) size = ax1;
    if (ay1 > size) size = ay1;
    if (az1 > size) size = az1;
  }

  const invExtX = cMaxX > cMinX ? 1 / (cMaxX - cMinX) : 0;
  const invExtY = cMaxY > cMinY ? 1 / (cMaxY - cMinY) : 0;
  const invExtZ = cMaxZ > cMinZ ? 1 / (cMaxZ - cMinZ) : 0;

  const mortonCodes = new Uint32Array(triCount);
  const triOrder = new Uint32Array(triCount);
  for (let t = 0; t < triCount; t++) {
    const o = t * 6;
    const cx = 0.5 * (triBounds[o] + triBounds[o + 3]);
    const cy = 0.5 * (triBounds[o + 1] + triBounds[o + 4]);
    const cz = 0.5 * (triBounds[o + 2] + triBounds[o + 5]);
    mortonCodes[t] = morton3D30((cx - cMinX) * invExtX, (cy - cMinY) * invExtY, (cz - cMinZ) * invExtZ);
    triOrder[t] = t;
  }

  const wasBusy = buildBusy;
  buildBusy = true;
  try {
    sortMorton30(mortonCodes, triOrder, triCount);

    // Upper bound on binary tree nodes with leaves of size >= 1 is `2 * triCount - 1`
    const maxNodes = Math.max(1, 2 * triCount - 1);
    const minX = new Float64Array(maxNodes);
    const minY = new Float64Array(maxNodes);
    const minZ = new Float64Array(maxNodes);
    const maxX = new Float64Array(maxNodes);
    const maxY = new Float64Array(maxNodes);
    const maxZ = new Float64Array(maxNodes);
    const leftOrStart = new Int32Array(maxNodes);
    const countOrNegRight = new Int32Array(maxNodes);

    const neededTodo = Math.max(384, (Math.ceil(Math.log2(triCount + 1)) + 8) * 6);
    let todo: Int32Array;
    if (!wasBusy) {
      if (buildTodoStack.length < neededTodo) buildTodoStack = new Int32Array(neededTodo * 2);
      todo = buildTodoStack;
    } else {
      todo = new Int32Array(neededTodo);
    }

    let nodeCount = 1;
    let top = 0;
    todo[top++] = 0;
    todo[top++] = 0;
    todo[top++] = triCount;

    while (top > 0) {
      const end = todo[--top];
      const start = todo[--top];
      const idx = todo[--top];
      const count = end - start;

      if (count <= leafSize) {
        let b0 = Infinity, b1 = Infinity, b2 = Infinity;
        let b3 = -Infinity, b4 = -Infinity, b5 = -Infinity;
        for (let i = start; i < end; i++) {
          const o = triOrder[i] * 6;
          const x0 = triBounds[o], y0 = triBounds[o + 1], z0 = triBounds[o + 2];
          const x1 = triBounds[o + 3], y1 = triBounds[o + 4], z1 = triBounds[o + 5];
          if (x0 < b0) b0 = x0;
          if (y0 < b1) b1 = y0;
          if (z0 < b2) b2 = z0;
          if (x1 > b3) b3 = x1;
          if (y1 > b4) b4 = y1;
          if (z1 > b5) b5 = z1;
        }
        minX[idx] = b0; minY[idx] = b1; minZ[idx] = b2;
        maxX[idx] = b3; maxY[idx] = b4; maxZ[idx] = b5;
        leftOrStart[idx] = start;
        countOrNegRight[idx] = count;
        continue;
      }

      // Karras prefix split with 1/8 balance guard so logarithmic stack depth (<= 64) is guaranteed
      let mid = findMortonPrefixSplit(mortonCodes, start, end - 1) + 1;
      const minSide = count >> 3;
      if (minSide > 0 && (mid - start < minSide || end - mid < minSide)) {
        mid = start + (count >> 1);
      }

      const leftIdx = nodeCount++;
      const rightIdx = nodeCount++;
      leftOrStart[idx] = leftIdx;
      countOrNegRight[idx] = -rightIdx;
      todo[top++] = rightIdx;
      todo[top++] = mid;
      todo[top++] = end;
      todo[top++] = leftIdx;
      todo[top++] = start;
      todo[top++] = mid;
    }

    // Bottom-up O(nodeCount) AABB refit: every parent index is strictly smaller than its children.
    for (let n = nodeCount - 1; n >= 0; n--) {
      const cnt = countOrNegRight[n];
      if (cnt <= 0) {
        const l = leftOrStart[n];
        const r = -cnt;
        minX[n] = minX[l] < minX[r] ? minX[l] : minX[r];
        minY[n] = minY[l] < minY[r] ? minY[l] : minY[r];
        minZ[n] = minZ[l] < minZ[r] ? minZ[l] : minZ[r];
        maxX[n] = maxX[l] > maxX[r] ? maxX[l] : maxX[r];
        maxY[n] = maxY[l] > maxY[r] ? maxY[l] : maxY[r];
        maxZ[n] = maxZ[l] > maxZ[r] ? maxZ[l] : maxZ[r];
      }
    }

    return {
      nodeCount,
      triCount,
      minX: minX.subarray(0, nodeCount),
      minY: minY.subarray(0, nodeCount),
      minZ: minZ.subarray(0, nodeCount),
      maxX: maxX.subarray(0, nodeCount),
      maxY: maxY.subarray(0, nodeCount),
      maxZ: maxZ.subarray(0, nodeCount),
      leftOrStart: leftOrStart.subarray(0, nodeCount),
      countOrNegRight: countOrNegRight.subarray(0, nodeCount),
      triOrder,
      mortonCodes,
      triBounds,
      size,
    };
  } finally {
    buildBusy = wasBusy;
  }
}

/** Build a 30-bit Morton LBVH directly from indexed triangle `positions` and `indices`. */
export function buildMortonLbvh(
  positions: ArrayLike<number>,
  indices: ArrayLike<number>,
  options: MortonLbvhOptions = {},
): MortonLbvh {
  if (!positions || !indices || positions.length % 3 !== 0 || indices.length % 3 !== 0) {
    lbvhInputError('positions and indices lengths must be multiples of 3');
  }
  const nv = positions.length / 3;
  const triCount = indices.length / 3;
  const triBounds = new Float64Array(triCount * 6);
  for (let t = 0; t < triCount; t++) {
    const v0 = indices[3 * t], v1 = indices[3 * t + 1], v2 = indices[3 * t + 2];
    if (!Number.isInteger(v0) || !Number.isInteger(v1) || !Number.isInteger(v2)
      || v0 < 0 || v0 >= nv || v1 < 0 || v1 >= nv || v2 < 0 || v2 >= nv) {
      lbvhInputError(`triangle ${t} vertex index out of bounds [0, ${nv})`);
    }
    const i0 = v0 * 3, i1 = v1 * 3, i2 = v2 * 3;
    const x0 = positions[i0], y0 = positions[i0 + 1], z0 = positions[i0 + 2];
    const x1 = positions[i1], y1 = positions[i1 + 1], z1 = positions[i1 + 2];
    const x2 = positions[i2], y2 = positions[i2 + 1], z2 = positions[i2 + 2];
    const o = t * 6;
    triBounds[o] = x0 < x1 ? (x0 < x2 ? x0 : x2) : (x1 < x2 ? x1 : x2);
    triBounds[o + 1] = y0 < y1 ? (y0 < y2 ? y0 : y2) : (y1 < y2 ? y1 : y2);
    triBounds[o + 2] = z0 < z1 ? (z0 < z2 ? z0 : z2) : (z1 < z2 ? z1 : z2);
    triBounds[o + 3] = x0 > x1 ? (x0 > x2 ? x0 : x2) : (x1 > x2 ? x1 : x2);
    triBounds[o + 4] = y0 > y1 ? (y0 > y2 ? y0 : y2) : (y1 > y2 ? y1 : y2);
    triBounds[o + 5] = z0 > z1 ? (z0 > z2 ? z0 : z2) : (z1 > z2 ? z1 : z2);
  }
  return buildMortonLbvhFromBounds(triBounds, triCount, options);
}

// ---- Kernel12 Certified Ray-Triangle Predicate (Shewchuk Filter + Exact Expansion + SoS) ----

const K12_ERR_FILTER = 16 * Number.EPSILON;

function expTwoDiff(a: number, b: number): number[] {
  const [hi, lo] = twoDiff(a, b);
  return lo === 0 ? [hi] : [lo, hi];
}

function expDet3WithVec(
  px: readonly number[], py: readonly number[], pz: readonly number[],
  qx: readonly number[], qy: readonly number[], qz: readonly number[],
  dx: number, dy: number, dz: number,
): number[] {
  const mx = expansionDiff(expansionMultiply(py, qz)!, expansionMultiply(pz, qy)!)!;
  const my = expansionDiff(expansionMultiply(pz, qx)!, expansionMultiply(px, qz)!)!;
  const mz = expansionDiff(expansionMultiply(px, qy)!, expansionMultiply(py, qx)!)!;
  const tx = expansionMultiply(mx, [dx])!;
  const ty = expansionMultiply(my, [dy])!;
  const tz = expansionMultiply(mz, [dz])!;
  return expansionSum(expansionSum(tx, ty)!, tz)!;
}

function signNum(s: 'positive' | 'negative' | 'zero'): -1 | 0 | 1 {
  return s === 'positive' ? 1 : s === 'negative' ? -1 : 0;
}

/**
 * Exact squared Euclidean distance from point `(px, py, pz)` to triangle `(ax..cz)` in pure scalars (zero allocations).
 */
export function pointTriangleDistSqScalar(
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
    const denom = d1 - d3;
    const v = denom > 1e-30 ? d1 / denom : 0;
    const dx = apx - v * abx, dy = apy - v * aby, dz = apz - v * abz;
    return dx * dx + dy * dy + dz * dz;
  }

  const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return cpx * cpx + cpy * cpy + cpz * cpz;

  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const denom = d2 - d6;
    const w = denom > 1e-30 ? d2 / denom : 0;
    const dx = apx - w * acx, dy = apy - w * acy, dz = apz - w * acz;
    return dx * dx + dy * dy + dz * dz;
  }

  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const num = d4 - d3;
    const denom = num + (d5 - d6);
    const w = denom > 1e-30 ? num / denom : 0;
    const dx = px - (bx + w * (cx - bx));
    const dy = py - (by + w * (cy - by));
    const dz = pz - (bz + w * (cz - bz));
    return dx * dx + dy * dy + dz * dz;
  }

  const sum = va + vb + vc;
  if (sum > 1e-30 && Number.isFinite(sum)) {
    const inv = 1 / sum;
    const v = vb * inv, w = vc * inv;
    const dx = apx - (abx * v + acx * w);
    const dy = apy - (aby * v + acy * w);
    const dz = apz - (abz * v + acz * w);
    return dx * dx + dy * dy + dz * dz;
  }
  return apx * apx + apy * apy + apz * apz;
}

/**
 * Canonical undirected edge-ray orientation sign under global ray-origin SoS perturbation
 * `O(eps) = (ox + eps, oy + eps^2, oz + eps^3)` (`eps -> 0+`).
 * Guaranteed non-zero whenever the enclosing triangle has `N · D != 0`, and bit-for-bit antisymmetric
 * across adjacent triangles sharing the undirected edge `{idxA, idxB}`.
 */
let lastK12Exact = false;

function edgeRaySignSoSScalar(
  idxA: number, ax: number, ay: number, az: number,
  idxB: number, bx: number, by: number, bz: number,
  ox: number, oy: number, oz: number,
  dx: number, dy: number, dz: number,
): -1 | 1 {
  let ux = ax, uy = ay, uz = az;
  let vx = bx, vy = by, vz = bz;
  let flip: -1 | 1 = 1;
  const swap = idxA !== idxB
    ? idxA > idxB
    : (ax > bx || (ax === bx && (ay > by || (ay === by && az > bz))));
  if (swap) {
    ux = bx; uy = by; uz = bz;
    vx = ax; vy = ay; vz = az;
    flip = -1;
  }

  const px = ux - ox, py = uy - oy, pz = uz - oz;
  const qx = vx - ox, qy = vy - oy, qz = vz - oz;
  const cx = py * qz - pz * qy;
  const cy = pz * qx - px * qz;
  const cz = px * qy - py * qx;
  const det = dx * cx + dy * cy + dz * cz;
  const perm =
    Math.abs(dx) * (Math.abs(py * qz) + Math.abs(pz * qy)) +
    Math.abs(dy) * (Math.abs(pz * qx) + Math.abs(px * qz)) +
    Math.abs(dz) * (Math.abs(px * qy) + Math.abs(py * qx));
  if (Math.abs(det) > K12_ERR_FILTER * perm) {
    return (det > 0 ? flip : -flip) as -1 | 1;
  }

  lastK12Exact = true;
  const epx = expTwoDiff(ux, ox), epy = expTwoDiff(uy, oy), epz = expTwoDiff(uz, oz);
  const eqx = expTwoDiff(vx, ox), eqy = expTwoDiff(vy, oy), eqz = expTwoDiff(vz, oz);
  const exactDet = expDet3WithVec(epx, epy, epz, eqx, eqy, eqz, dx, dy, dz);
  const s0 = signNum(expansionSign(exactDet));
  if (s0 !== 0) {
    return (s0 * flip) as -1 | 1;
  }

  const ex = expTwoDiff(vx, ux), ey = expTwoDiff(vy, uy), ez = expTwoDiff(vz, uz);
  const c1 = expansionDiff(expansionMultiply(ey, [dz])!, expansionMultiply(ez, [dy])!)!;
  const s1 = signNum(expansionSign(c1));
  if (s1 !== 0) return (s1 * flip) as -1 | 1;

  const c2 = expansionDiff(expansionMultiply(ez, [dx])!, expansionMultiply(ex, [dz])!)!;
  const s2 = signNum(expansionSign(c2));
  if (s2 !== 0) return (s2 * flip) as -1 | 1;

  const c3 = expansionDiff(expansionMultiply(ex, [dy])!, expansionMultiply(ey, [dx])!)!;
  const s3 = signNum(expansionSign(c3));
  return ((s3 !== 0 ? s3 : 1) * flip) as -1 | 1;
}

/**
 * Zero-allocation scalar `Kernel12` ray-triangle intersection predicate for hot inner BVH loops.
 * Returns `-2` for boundary hit (`<= boundaryTol`), `0` for miss, or `+1` / `-1` for signed crossing.
 */
export function kernel12RayTriangleFast(
  ox: number, oy: number, oz: number,
  dx: number, dy: number, dz: number,
  i0: number, v0x: number, v0y: number, v0z: number,
  i1: number, v1x: number, v1y: number, v1z: number,
  i2: number, v2x: number, v2y: number, v2z: number,
  boundaryTol = 0,
): -2 | -1 | 0 | 1 {
  lastK12Exact = false;
  if (boundaryTol > 0) {
    const minX = (v0x < v1x ? (v0x < v2x ? v0x : v2x) : (v1x < v2x ? v1x : v2x)) - boundaryTol;
    const maxX = (v0x > v1x ? (v0x > v2x ? v0x : v2x) : (v1x > v2x ? v1x : v2x)) + boundaryTol;
    if (ox >= minX && ox <= maxX) {
      const minY = (v0y < v1y ? (v0y < v2y ? v0y : v2y) : (v1y < v2y ? v1y : v2y)) - boundaryTol;
      const maxY = (v0y > v1y ? (v0y > v2y ? v0y : v2y) : (v1y > v2y ? v1y : v2y)) + boundaryTol;
      if (oy >= minY && oy <= maxY) {
        const minZ = (v0z < v1z ? (v0z < v2z ? v0z : v2z) : (v1z < v2z ? v1z : v2z)) - boundaryTol;
        const maxZ = (v0z > v1z ? (v0z > v2z ? v0z : v2z) : (v1z > v2z ? v1z : v2z)) + boundaryTol;
        if (oz >= minZ && oz <= maxZ) {
          if (pointTriangleDistSqScalar(ox, oy, oz, v0x, v0y, v0z, v1x, v1y, v1z, v2x, v2y, v2z) <= boundaryTol * boundaryTol) {
            return -2;
          }
        }
      }
    }
  }

  const s01 = edgeRaySignSoSScalar(i0, v0x, v0y, v0z, i1, v1x, v1y, v1z, ox, oy, oz, dx, dy, dz);
  const s12 = edgeRaySignSoSScalar(i1, v1x, v1y, v1z, i2, v2x, v2y, v2z, ox, oy, oz, dx, dy, dz);
  if (s01 !== s12) return 0;
  const s20 = edgeRaySignSoSScalar(i2, v2x, v2y, v2z, i0, v0x, v0y, v0z, ox, oy, oz, dx, dy, dz);
  if (s20 !== s01) return 0;

  const e1x = v1x - v0x, e1y = v1y - v0y, e1z = v1z - v0z;
  const e2x = v2x - v0x, e2y = v2y - v0y, e2z = v2z - v0z;
  const nx = e1y * e2z - e1z * e2y;
  const ny = e1z * e2x - e1x * e2z;
  const nz = e1x * e2y - e1y * e2x;
  const nd = nx * dx + ny * dy + nz * dz;
  const ndPerm =
    Math.abs(dx) * (Math.abs(e1y * e2z) + Math.abs(e1z * e2y)) +
    Math.abs(dy) * (Math.abs(e1z * e2x) + Math.abs(e1x * e2z)) +
    Math.abs(dz) * (Math.abs(e1x * e2y) + Math.abs(e1y * e2x));

  let ndSign: -1 | 0 | 1;
  let exactNx: number[] | null = null;
  let exactNy: number[] | null = null;
  let exactNz: number[] | null = null;

  if (Math.abs(nd) > K12_ERR_FILTER * ndPerm) {
    ndSign = nd > 0 ? 1 : -1;
  } else {
    lastK12Exact = true;
    const ee1x = expTwoDiff(v1x, v0x), ee1y = expTwoDiff(v1y, v0y), ee1z = expTwoDiff(v1z, v0z);
    const ee2x = expTwoDiff(v2x, v0x), ee2y = expTwoDiff(v2y, v0y), ee2z = expTwoDiff(v2z, v0z);
    exactNx = expansionDiff(expansionMultiply(ee1y, ee2z)!, expansionMultiply(ee1z, ee2y)!)!;
    exactNy = expansionDiff(expansionMultiply(ee1z, ee2x)!, expansionMultiply(ee1x, ee2z)!)!;
    exactNz = expansionDiff(expansionMultiply(ee1x, ee2y)!, expansionMultiply(ee1y, ee2x)!)!;
    if (expansionSign(exactNx) === 'zero' && expansionSign(exactNy) === 'zero' && expansionSign(exactNz) === 'zero') {
      return 0;
    }
    const exactNd = expansionSum(
      expansionSum(expansionMultiply(exactNx, [dx])!, expansionMultiply(exactNy, [dy])!)!,
      expansionMultiply(exactNz, [dz])!,
    )!;
    ndSign = signNum(expansionSign(exactNd));
    if (ndSign === 0) return 0;
  }

  const rx = v0x - ox, ry = v0y - oy, rz = v0z - oz;
  const nr = nx * rx + ny * ry + nz * rz;
  const nrPerm =
    Math.abs(rx) * (Math.abs(e1y * e2z) + Math.abs(e1z * e2y)) +
    Math.abs(ry) * (Math.abs(e1z * e2x) + Math.abs(e1x * e2z)) +
    Math.abs(rz) * (Math.abs(e1x * e2y) + Math.abs(e1y * e2x));

  let nrSign: -1 | 1;
  if (Math.abs(nr) > K12_ERR_FILTER * nrPerm) {
    nrSign = nr > 0 ? 1 : -1;
  } else {
    lastK12Exact = true;
    if (!exactNx || !exactNy || !exactNz) {
      const ee1x = expTwoDiff(v1x, v0x), ee1y = expTwoDiff(v1y, v0y), ee1z = expTwoDiff(v1z, v0z);
      const ee2x = expTwoDiff(v2x, v0x), ee2y = expTwoDiff(v2y, v0y), ee2z = expTwoDiff(v2z, v0z);
      exactNx = expansionDiff(expansionMultiply(ee1y, ee2z)!, expansionMultiply(ee1z, ee2y)!)!;
      exactNy = expansionDiff(expansionMultiply(ee1z, ee2x)!, expansionMultiply(ee1x, ee2z)!)!;
      exactNz = expansionDiff(expansionMultiply(ee1x, ee2y)!, expansionMultiply(ee1y, ee2x)!)!;
      if (expansionSign(exactNx) === 'zero' && expansionSign(exactNy) === 'zero' && expansionSign(exactNz) === 'zero') {
        return 0;
      }
    }
    const erx = expTwoDiff(v0x, ox), ery = expTwoDiff(v0y, oy), erz = expTwoDiff(v0z, oz);
    const exactNr = expansionSum(
      expansionSum(expansionMultiply(exactNx, erx)!, expansionMultiply(exactNy, ery)!)!,
      expansionMultiply(exactNz, erz)!,
    )!;
    const sNr = signNum(expansionSign(exactNr));
    if (sNr !== 0) {
      nrSign = sNr;
    } else {
      const sNx = signNum(expansionSign(exactNx));
      if (sNx !== 0) nrSign = (-sNx) as -1 | 1;
      else {
        const sNy = signNum(expansionSign(exactNy));
        if (sNy !== 0) nrSign = (-sNy) as -1 | 1;
        else nrSign = (-signNum(expansionSign(exactNz))) as -1 | 1;
      }
    }
  }

  return nrSign !== ndSign ? 0 : ndSign;
}

/**
 * Certified `Kernel12` ray-triangle intersection predicate with global SoS tie-breaking.
 * Zero heap allocation on the float-filter fast path; watertight across shared mesh edges & vertices.
 */
export function kernel12RayTriangle(
  ox: number, oy: number, oz: number,
  dx: number, dy: number, dz: number,
  i0: number, v0x: number, v0y: number, v0z: number,
  i1: number, v1x: number, v1y: number, v1z: number,
  i2: number, v2x: number, v2y: number, v2z: number,
  boundaryTol = 0,
): Kernel12RayResult {
  if (!Number.isFinite(ox) || !Number.isFinite(oy) || !Number.isFinite(oz)
    || !Number.isFinite(dx) || !Number.isFinite(dy) || !Number.isFinite(dz) || (dx === 0 && dy === 0 && dz === 0)) {
    lbvhInputError('ray origin and non-zero direction must be finite');
  }
  if (!Number.isFinite(boundaryTol) || boundaryTol < 0) {
    lbvhInputError('boundaryTol must be a non-negative finite number');
  }
  const c = kernel12RayTriangleFast(ox, oy, oz, dx, dy, dz, i0, v0x, v0y, v0z, i1, v1x, v1y, v1z, i2, v2x, v2y, v2z, boundaryTol);
  const provenance: 'float-filter' | 'exact-sos' = lastK12Exact ? 'exact-sos' : 'float-filter';
  return { crossing: c === -2 ? 'on' : c, provenance };
}

/** Conservative slab test (`[0, +Infinity)`) against node `idx` in a `MortonLbvh`, expanded by `pad >= 0`. */
export function rayHitsLbvhNode(
  bvh: MortonLbvh,
  idx: number,
  ox: number, oy: number, oz: number,
  dx: number, dy: number, dz: number,
  pad = 0,
  tMax = Infinity,
): boolean {
  let lo = 0;
  let hi = tMax;

  const bMinX = bvh.minX[idx] - pad, bMaxX = bvh.maxX[idx] + pad;
  if (Math.abs(dx) < 1e-30) {
    if (ox < bMinX || ox > bMaxX) return false;
  } else {
    const inv = 1 / dx;
    let t0 = (bMinX - ox) * inv, t1 = (bMaxX - ox) * inv;
    if (t0 > t1) { const tmp = t0; t0 = t1; t1 = tmp; }
    if (t0 > lo) lo = t0;
    if (t1 < hi) hi = t1;
    if (hi < lo) return false;
  }

  const bMinY = bvh.minY[idx] - pad, bMaxY = bvh.maxY[idx] + pad;
  if (Math.abs(dy) < 1e-30) {
    if (oy < bMinY || oy > bMaxY) return false;
  } else {
    const inv = 1 / dy;
    let t0 = (bMinY - oy) * inv, t1 = (bMaxY - oy) * inv;
    if (t0 > t1) { const tmp = t0; t0 = t1; t1 = tmp; }
    if (t0 > lo) lo = t0;
    if (t1 < hi) hi = t1;
    if (hi < lo) return false;
  }

  const bMinZ = bvh.minZ[idx] - pad, bMaxZ = bvh.maxZ[idx] + pad;
  if (Math.abs(dz) < 1e-30) {
    if (oz < bMinZ || oz > bMaxZ) return false;
  } else {
    const inv = 1 / dz;
    let t0 = (bMinZ - oz) * inv, t1 = (bMaxZ - oz) * inv;
    if (t0 > t1) { const tmp = t0; t0 = t1; t1 = tmp; }
    if (t0 > lo) lo = t0;
    if (t1 < hi) hi = t1;
    if (hi < lo) return false;
  }

  return hi >= lo;
}

let rayQueryStack = new Int32Array(256);
let rayQueryBusy = false;

/**
 * Count certified `Kernel12` ray-surface crossings against a `MortonLbvh` with zero per-triangle heap allocations.
 */
export function countLbvhRayCrossingsKernel12(
  bvh: MortonLbvh,
  positions: ArrayLike<number>,
  indices: ArrayLike<number>,
  ox: number, oy: number, oz: number,
  dx: number, dy: number, dz: number,
  boundaryTol = 0,
): Kernel12CrossingSummary {
  if (!Number.isFinite(ox) || !Number.isFinite(oy) || !Number.isFinite(oz)
    || !Number.isFinite(dx) || !Number.isFinite(dy) || !Number.isFinite(dz) || (dx === 0 && dy === 0 && dz === 0)) {
    lbvhInputError('ray origin and non-zero direction must be finite');
  }
  if (!Number.isFinite(boundaryTol) || boundaryTol < 0) {
    lbvhInputError('boundaryTol must be a non-negative finite number');
  }
  if (bvh.nodeCount === 0 || bvh.triCount === 0) {
    return { crossings: 0, netSigned: 0, onBoundary: false, exactEvaluations: 0 };
  }

  const slabPad = Math.max(boundaryTol, Math.max(1, bvh.size) * 1e-12);
  if (!rayHitsLbvhNode(bvh, 0, ox, oy, oz, dx, dy, dz, slabPad)) {
    return { crossings: 0, netSigned: 0, onBoundary: false, exactEvaluations: 0 };
  }

  const wasBusy = rayQueryBusy;
  rayQueryBusy = true;
  let stack: Int32Array;
  if (!wasBusy) {
    if (rayQueryStack.length < 256) rayQueryStack = new Int32Array(256);
    stack = rayQueryStack;
  } else {
    stack = new Int32Array(256);
  }

  let crossings = 0;
  let netSigned = 0;
  let exactEvaluations = 0;

  try {
    let sp = 0;
    stack[sp++] = 0;
    const { leftOrStart, countOrNegRight, triOrder } = bvh;

    while (sp > 0) {
      const idx = stack[--sp];
      const cnt = countOrNegRight[idx];
      if (cnt > 0) {
        const start = leftOrStart[idx];
        const end = start + cnt;
        for (let k = start; k < end; k++) {
          const tri = triOrder[k];
          const t3 = tri * 3;
          const v0 = indices[t3], v1 = indices[t3 + 1], v2 = indices[t3 + 2];
          const i0 = v0 * 3, i1 = v1 * 3, i2 = v2 * 3;
          const c = kernel12RayTriangleFast(
            ox, oy, oz, dx, dy, dz,
            v0, positions[i0], positions[i0 + 1], positions[i0 + 2],
            v1, positions[i1], positions[i1 + 1], positions[i1 + 2],
            v2, positions[i2], positions[i2 + 1], positions[i2 + 2],
            boundaryTol,
          );
          if (lastK12Exact) exactEvaluations++;
          if (c === -2) {
            return { crossings, netSigned, onBoundary: true, exactEvaluations };
          }
          if (c !== 0) {
            crossings++;
            netSigned += c;
          }
        }
      } else {
        const l = leftOrStart[idx];
        const r = -cnt;
        if (sp + 2 > stack.length) {
          const grown = new Int32Array(stack.length * 2);
          grown.set(stack);
          stack = grown;
          if (!wasBusy) rayQueryStack = grown;
        }
        if (rayHitsLbvhNode(bvh, r, ox, oy, oz, dx, dy, dz, slabPad)) stack[sp++] = r;
        if (rayHitsLbvhNode(bvh, l, ox, oy, oz, dx, dy, dz, slabPad)) stack[sp++] = l;
      }
    }
  } finally {
    rayQueryBusy = wasBusy;
  }

  return { crossings, netSigned, onBoundary: false, exactEvaluations };
}

// ---- firstNewVert Local Post-Boolean Topology Cleanup (27-Neighbor Spatial Welding + Cut-Seam T-Junctions) ----

function hashCell3D(cx: number, cy: number, cz: number, mask: number): number {
  return (
    Math.imul(cx | 0, 73856093) ^
    Math.imul(cy | 0, 19349663) ^
    Math.imul(cz | 0, 83492791) ^
    Math.imul((cx / 4294967296) | 0, 2654435761)
  ) & mask;
}

let entryVert = new Int32Array(2048);
function growEntryBuffers(minCap: number): void {
  let cap = entryVert.length;
  while (cap < minCap) cap *= 2;
  const next = new Int32Array(cap);
  next.set(entryVert);
  entryVert = next;
}

/**
 * Local post-boolean mesh topology cleanup scoped to `[firstNewVert .. nv)` and cut-plane boundary vertices.
 *
 * Pre-existing far-field vertices (`v < firstNewVert`) strictly outside the `4 * weld` cut-plane band are already
 * welded and untouched by the boolean: they retain their positions with zero hash insertions. Only active-locus
 * vertices (`v >= firstNewVert` or on `cutPlanes`) undergo 27-neighbor spatial welding (`{-1, 0, 1}^3` cell lookup
 * with exact squared distance `<= weld^2`, preferring newly tessellated exact-surface coordinates from `v >= firstNewVert`
 * when welding onto an older cut-plane vertex `v < firstNewVert`), degenerate-triangle pruning, and cut-plane T-junction splitting.
 */
export function cleanupTopologyFromFirstNewVert(
  positions: ArrayLike<number>,
  indices: ArrayLike<number>,
  groups: ArrayLike<number>,
  options: LocalTopologyCleanupOptions,
): LocalTopologyCleanupResult {
  if (!positions || !indices || !groups || positions.length % 3 !== 0 || indices.length % 3 !== 0) {
    lbvhInputError('positions and indices must have lengths divisible by 3');
  }
  const nVerts = positions.length / 3;
  const nTris = indices.length / 3;
  if (groups.length !== nTris) {
    lbvhInputError(`groups length (${groups.length}) must match triangle count (${nTris})`);
  }
  const firstNewVert = options.firstNewVert;
  if (!Number.isInteger(firstNewVert) || firstNewVert < 0 || firstNewVert > nVerts) {
    lbvhInputError(`firstNewVert (${firstNewVert}) must be an integer in [0, ${nVerts}]`);
  }
  const firstNewTri = options.firstNewTri ?? 0;
  if (!Number.isInteger(firstNewTri) || firstNewTri < 0 || firstNewTri > nTris) {
    lbvhInputError(`firstNewTri (${firstNewTri}) must be an integer in [0, ${nTris}]`);
  }

  if (nTris === 0) {
    return {
      positions: new Float64Array(0),
      indices: new Uint32Array(0),
      groups: new Int32Array(0),
      activeVerticesWelded: 0,
      activeTrianglesInspected: 0,
      tJunctionSplits: 0,
    };
  }

  let size = 0;
  for (let i = 0; i < positions.length; i++) {
    const x = positions[i];
    if (!Number.isFinite(x)) lbvhInputError('non-finite vertex coordinate in cleanupTopologyFromFirstNewVert');
    const ax = Math.abs(x);
    if (ax > size) size = ax;
  }
  const weld = options.weldTolerance ?? Math.max(1e-9, size * 1e-6);
  if (!Number.isFinite(weld) || !(weld > 0)) {
    lbvhInputError('weldTolerance must be a positive finite number');
  }
  const weld2 = weld * weld;
  const invWeld = 1 / weld;
  const planes = options.cutPlanes ?? [];
  const nPlanes = planes.length;
  const bandTol = 4 * weld;

  const planeMask = new Uint8Array(nVerts);
  const isActiveVert = new Uint8Array(nVerts);
  let activeVertEstimate = nVerts - firstNewVert;

  if (nPlanes > 0) {
    for (let v = 0; v < firstNewVert; v++) {
      let mask = 0;
      const v3 = v * 3;
      for (let q = 0; q < nPlanes; q++) {
        const pl = planes[q];
        if (Math.abs(positions[v3 + pl[0]] - pl[1]) <= bandTol) {
          mask |= 1 << q;
        }
      }
      if (mask !== 0) {
        planeMask[v] = mask;
        isActiveVert[v] = 1;
        activeVertEstimate++;
      }
    }
    for (let v = firstNewVert; v < nVerts; v++) {
      isActiveVert[v] = 1;
      let mask = 0;
      const v3 = v * 3;
      for (let q = 0; q < nPlanes; q++) {
        const pl = planes[q];
        if (Math.abs(positions[v3 + pl[0]] - pl[1]) <= bandTol) {
          mask |= 1 << q;
        }
      }
      planeMask[v] = mask;
    }
  } else {
    for (let v = firstNewVert; v < nVerts; v++) isActiveVert[v] = 1;
    for (let i = firstNewTri * 3; i < indices.length; i++) {
      const v = indices[i];
      if (v < firstNewVert && !isActiveVert[v]) {
        isActiveVert[v] = 1;
        activeVertEstimate++;
      }
    }
  }

  let tableCap = 16;
  while (tableCap < 4 * Math.max(1, activeVertEstimate)) tableCap *= 2;
  const tableMask = tableCap - 1;
  const bucketHead = new Int32Array(tableCap).fill(-1);
  const nextInBucket = new Int32Array(Math.max(1, activeVertEstimate + 1)).fill(-1);
  if (entryVert.length < activeVertEstimate + 1) growEntryBuffers(activeVertEstimate + 16);

  const outP = new Float64Array(nVerts * 3);
  const outPlaneMask = new Uint8Array(nVerts);
  const outIsActive = new Uint8Array(nVerts);
  const outHasExactCoord = new Uint8Array(nVerts);
  const remap = new Uint32Array(nVerts);
  let outVerts = 0;
  let activeEntries = 0;
  let activeVerticesWelded = 0;

  for (let v = 0; v < nVerts; v++) {
    const v3 = v * 3;
    const x = positions[v3], y = positions[v3 + 1], z = positions[v3 + 2];
    if (!isActiveVert[v]) {
      const id = outVerts++;
      const o3 = id * 3;
      outP[o3] = x; outP[o3 + 1] = y; outP[o3 + 2] = z;
      remap[v] = id;
      continue;
    }
    const cx = Math.floor(x * invWeld);
    const cy = Math.floor(y * invWeld);
    const cz = Math.floor(z * invWeld);
    let found = -1;
    let bestDist2 = weld2;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dz = -1; dz <= 1; dz++) {
          const h = hashCell3D(cx + dx, cy + dy, cz + dz, tableMask);
          for (let e = bucketHead[h]; e >= 0; e = nextInBucket[e]) {
            const cand = entryVert[e];
            const c3 = cand * 3;
            const ddx = outP[c3] - x, ddy = outP[c3 + 1] - y, ddz = outP[c3 + 2] - z;
            const d2 = ddx * ddx + ddy * ddy + ddz * ddz;
            if (d2 <= bestDist2 && (found < 0 || d2 < bestDist2 || cand < found)) {
              bestDist2 = d2;
              found = cand;
            }
          }
        }
      }
    }
    const isNewExact = v >= firstNewVert ? 1 : 0;
    if (found >= 0) {
      remap[v] = found;
      if (isNewExact && !outHasExactCoord[found]) {
        // Newly tessellated exact-surface rim vertices (`v >= firstNewVert`) take coordinate precedence
        // over cut-away chordal split-plane vertices (`v < firstNewVert`), keeping analytic surface rims exact.
        const f3 = found * 3;
        outP[f3] = x; outP[f3 + 1] = y; outP[f3 + 2] = z;
        outHasExactCoord[found] = 1;
        let updatedMask = 0;
        for (let q = 0; q < nPlanes; q++) {
          const pl = planes[q];
          if (Math.abs(outP[f3 + pl[0]] - pl[1]) <= bandTol) updatedMask |= 1 << q;
        }
        outPlaneMask[found] |= updatedMask;
      } else {
        outPlaneMask[found] |= planeMask[v];
      }
      outIsActive[found] = 1;
      activeVerticesWelded++;
    } else {
      const id = outVerts++;
      const o3 = id * 3;
      outP[o3] = x; outP[o3 + 1] = y; outP[o3 + 2] = z;
      outPlaneMask[id] = planeMask[v];
      outIsActive[id] = 1;
      outHasExactCoord[id] = isNewExact;
      remap[v] = id;
      const h = hashCell3D(cx, cy, cz, tableMask);
      entryVert[activeEntries] = id;
      nextInBucket[activeEntries] = bucketHead[h];
      bucketHead[h] = activeEntries++;
    }
  }

  const remappedI = new Uint32Array(nTris * 3);
  const remappedG = new Int32Array(nTris);
  let validTris = 0;
  let activeTrianglesInspected = 0;
  const directed = nPlanes > 0 ? new Map<number, number>() : null;

  for (let t = 0; t < nTris; t++) {
    const t3 = t * 3;
    const rawA = indices[t3], rawB = indices[t3 + 1], rawC = indices[t3 + 2];
    if (rawA < 0 || rawA >= nVerts || rawB < 0 || rawB >= nVerts || rawC < 0 || rawC >= nVerts) {
      lbvhInputError(`triangle ${t} vertex index out of bounds [0, ${nVerts})`);
    }
    const a = remap[rawA], b = remap[rawB], c = remap[rawC];
    const touchesActive = t >= firstNewTri || outIsActive[a] || outIsActive[b] || outIsActive[c];
    if (touchesActive) {
      activeTrianglesInspected++;
      if (a === b || b === c || a === c) continue;
    }
    const outIdx = validTris++;
    const o3 = outIdx * 3;
    remappedI[o3] = a;
    remappedI[o3 + 1] = b;
    remappedI[o3 + 2] = c;
    remappedG[outIdx] = groups[t];
    if (directed !== null) {
      const ma = outPlaneMask[a], mb = outPlaneMask[b], mc = outPlaneMask[c];
      if (ma & mb) directed.set(a * outVerts + b, outIdx);
      if (mb & mc) directed.set(b * outVerts + c, outIdx);
      if (mc & ma) directed.set(c * outVerts + a, outIdx);
    }
  }

  if (!directed || directed.size === 0) {
    return {
      positions: outP.subarray(0, outVerts * 3),
      indices: remappedI.subarray(0, validTris * 3),
      groups: remappedG.subarray(0, validTris),
      activeVerticesWelded,
      activeTrianglesInspected,
      tJunctionSplits: 0,
    };
  }

  const openEdges: number[] = [];
  const endVertSeen = new Uint8Array(outVerts);
  const endVerts: number[] = [];
  for (const [key, triIdx] of directed) {
    const a = Math.floor(key / outVerts);
    const b = key - a * outVerts;
    if (!directed.has(b * outVerts + a)) {
      openEdges.push(a, b, triIdx);
      if (!endVertSeen[a]) { endVertSeen[a] = 1; endVerts.push(a); }
      if (!endVertSeen[b]) { endVertSeen[b] = 1; endVerts.push(b); }
    }
  }

  if (openEdges.length === 0) {
    return {
      positions: outP.subarray(0, outVerts * 3),
      indices: remappedI.subarray(0, validTris * 3),
      groups: remappedG.subarray(0, validTris),
      activeVerticesWelded,
      activeTrianglesInspected,
      tJunctionSplits: 0,
    };
  }

  const splits = new Map<number, Map<number, number[]>>();
  const colTol2 = 16 * weld2;
  let tJunctionSplits = 0;
  for (let oe = 0; oe < openEdges.length; oe += 3) {
    const a = openEdges[oe], b = openEdges[oe + 1], t = openEdges[oe + 2];
    const ax = outP[3 * a], ay = outP[3 * a + 1], az = outP[3 * a + 2];
    const dx = outP[3 * b] - ax, dy = outP[3 * b + 1] - ay, dz = outP[3 * b + 2] - az;
    const L2 = dx * dx + dy * dy + dz * dz;
    if (!(L2 > 0)) continue;
    const onEdge: [number, number][] = [];
    for (let ei = 0; ei < endVerts.length; ei++) {
      const p = endVerts[ei];
      if (p === a || p === b) continue;
      const px = outP[3 * p] - ax, py = outP[3 * p + 1] - ay, pz = outP[3 * p + 2] - az;
      const s = (px * dx + py * dy + pz * dz) / L2;
      if (!(s > 0 && s < 1)) continue;
      const ex = px - s * dx, ey = py - s * dy, ez = pz - s * dz;
      if (ex * ex + ey * ey + ez * ez <= colTol2) onEdge.push([s, p]);
    }
    if (onEdge.length === 0) continue;
    onEdge.sort((u, v) => u[0] - v[0]);
    let byStart = splits.get(t);
    if (!byStart) {
      byStart = new Map<number, number[]>();
      splits.set(t, byStart);
    }
    const mids = new Array<number>(onEdge.length);
    for (let k = 0; k < onEdge.length; k++) mids[k] = onEdge[k][1];
    byStart.set(a, mids);
    tJunctionSplits += onEdge.length;
  }

  if (splits.size === 0) {
    return {
      positions: outP.subarray(0, outVerts * 3),
      indices: remappedI.subarray(0, validTris * 3),
      groups: remappedG.subarray(0, validTris),
      activeVerticesWelded,
      activeTrianglesInspected,
      tJunctionSplits: 0,
    };
  }

  const extraVertsMax = splits.size;
  let finalP = outP;
  if ((outVerts + extraVertsMax) * 3 > outP.length) {
    finalP = new Float64Array((outVerts + extraVertsMax) * 3);
    finalP.set(outP.subarray(0, outVerts * 3));
  }
  const extraTrisCap = validTris + tJunctionSplits * 3 + splits.size * 3;
  const finalI = new Uint32Array(extraTrisCap * 3);
  const finalG = new Int32Array(extraTrisCap);
  const corners = new Uint32Array(3);
  let outTriCount = 0;

  for (let t = 0; t < validTris; t++) {
    const m = splits.get(t);
    const t3 = t * 3;
    const t0 = remappedI[t3], t1 = remappedI[t3 + 1], t2 = remappedI[t3 + 2];
    const g = remappedG[t];
    if (!m) {
      const f3 = outTriCount * 3;
      finalI[f3] = t0; finalI[f3 + 1] = t1; finalI[f3 + 2] = t2;
      finalG[outTriCount++] = g;
      continue;
    }
    corners[0] = t0; corners[1] = t1; corners[2] = t2;
    const ring: number[] = [];
    const splitSides: number[] = [];
    for (let k = 0; k < 3; k++) {
      const ck = corners[k];
      ring.push(ck);
      const mids = m.get(ck);
      if (mids) {
        splitSides.push(k);
        for (let j = 0; j < mids.length; j++) ring.push(mids[j]);
      }
    }
    if (splitSides.length === 1) {
      const far = corners[(splitSides[0] + 2) % 3];
      const start = ring.indexOf(far);
      const rLen = ring.length;
      for (let i = 1; i + 1 < rLen; i++) {
        const f3 = outTriCount * 3;
        finalI[f3] = far;
        finalI[f3 + 1] = ring[(start + i) % rLen];
        finalI[f3 + 2] = ring[(start + i + 1) % rLen];
        finalG[outTriCount++] = g;
      }
    } else {
      const c = outVerts++;
      const c3 = c * 3;
      finalP[c3] = (finalP[3 * t0] + finalP[3 * t1] + finalP[3 * t2]) / 3;
      finalP[c3 + 1] = (finalP[3 * t0 + 1] + finalP[3 * t1 + 1] + finalP[3 * t2 + 1]) / 3;
      finalP[c3 + 2] = (finalP[3 * t0 + 2] + finalP[3 * t1 + 2] + finalP[3 * t2 + 2]) / 3;
      for (let i = 0; i < ring.length; i++) {
        const f3 = outTriCount * 3;
        finalI[f3] = c;
        finalI[f3 + 1] = ring[i];
        finalI[f3 + 2] = ring[(i + 1) % ring.length];
        finalG[outTriCount++] = g;
      }
    }
  }

  return {
    positions: finalP.subarray(0, outVerts * 3),
    indices: finalI.subarray(0, outTriCount * 3),
    groups: finalG.subarray(0, outTriCount),
    activeVerticesWelded,
    activeTrianglesInspected,
    tJunctionSplits,
  };
}
