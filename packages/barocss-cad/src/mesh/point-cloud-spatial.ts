import { clamp } from '../core/vec3.js';
// Spatial indexing (octree), voxel/stratified LOD downsampling, scalar filtering, colormaps, and
// scan-point picking for 3D point clouds.

export type PointCloudVec3 = [number, number, number];

export interface PointCloudBounds {
  min: PointCloudVec3;
  max: PointCloudVec3;
}

export type PointCloudColorMode = 'rgb' | 'elevation' | 'intensity' | 'scalar' | 'uniform';
export type PointCloudColormap = 'turbo' | 'viridis' | 'grayscale' | 'coolwarm';
export type PointCloudAxis = 'x' | 'y' | 'z';

export interface PointCloudScalarChannel {
  readonly name: string;
  readonly values: Float32Array | Float64Array;
  readonly min: number;
  readonly max: number;
}

export interface PointCloudDataLike {
  readonly pointCount: number;
  readonly positions: Float32Array | Float64Array;
  readonly colors?: Uint8Array;
  readonly normals?: Float32Array;
  readonly intensity?: Float32Array;
  readonly scalars?: Readonly<Record<string, PointCloudScalarChannel>>;
  readonly bounds?: PointCloudBounds;
}

export interface PointCloudOctreeOptions {
  readonly bounds?: PointCloudBounds;
  readonly maxLeafPoints?: number;
  readonly maxDepth?: number;
}

export interface PointCloudOctree {
  readonly pointCount: number;
  readonly root: number;
  readonly bounds: PointCloudBounds;
  /** Permutation of point indices grouped contiguously per octree leaf. */
  readonly order: Uint32Array;
  /** Tight AABB per node: 6 doubles [minX, minY, minZ, maxX, maxY, maxZ]. */
  readonly nodeBounds: Float64Array;
  /** Offset into `order` for leaf nodes, -1 for internal nodes. */
  readonly leafStart: Int32Array;
  readonly leafCount: Int32Array;
  /** Offset into `children` for internal nodes, -1 for leaf nodes. */
  readonly childStart: Int32Array;
  readonly childCount: Uint8Array;
  readonly children: Int32Array;
}

export interface PointCloudNearestHit {
  readonly index: number;
  readonly point: PointCloudVec3;
  readonly distance: number;
}

export interface PointCloudRayHit {
  readonly index: number;
  readonly point: PointCloudVec3;
  readonly rayT: number;
  readonly distanceToRay: number;
}

export interface PointCloudScreenHit {
  readonly index: number;
  readonly point: PointCloudVec3;
  readonly screenDistance: number;
  readonly depth: number;
}

export interface PointCloudDisplayOptions {
  readonly colorMode?: PointCloudColorMode;
  readonly colorProperty?: string;
  readonly elevationAxis?: PointCloudAxis;
  readonly colormap?: PointCloudColormap;
  readonly uniformColor?: string;
  readonly subsample?: number;
  readonly maxDisplayPoints?: number;
  readonly voxelSize?: number;
  readonly filterProperty?: string;
  readonly filterMin?: number;
  readonly filterMax?: number;
}

export interface PointCloudDisplayBuffers {
  readonly positions: Float32Array | Float64Array;
  /** Normalized sRGB floats (0..1, 3 components per displayed point) ready for GPU upload. */
  readonly colors: Float32Array;
  /** Original point indices in the full cloud corresponding to each displayed point. */
  readonly sourceIndices: Uint32Array;
  readonly activeCount: number;
  readonly displayedCount: number;
  readonly bounds: PointCloudBounds;
  readonly effectiveColorMode: PointCloudColorMode;
  readonly valueRange: [number, number] | null;
}

const DEFAULT_MAX_LEAF_POINTS = 64;
const DEFAULT_MAX_DEPTH = 12;
const DEFAULT_UNIFORM_COLOR: [number, number, number] = [0.22, 0.74, 0.97];

/** Compute exact axis-aligned bounds of a flat XYZ point buffer. */
export function computePointCloudBounds(positions: ArrayLike<number>, count = Math.floor(positions.length / 3)): PointCloudBounds {
  if (!Number.isFinite(count) || count < 0 || count * 3 > positions.length) {
    throw new RangeError(`computePointCloudBounds: invalid point count ${String(count)} for buffer length ${positions.length}`);
  }
  if (count === 0) {
    return { min: [0, 0, 0], max: [0, 0, 0] };
  }
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < count; i++) {
    const x = positions[3 * i];
    const y = positions[3 * i + 1];
    const z = positions[3 * i + 2];
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      throw new RangeError(`computePointCloudBounds: non-finite coordinate at point ${i}`);
    }
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }
  return Number.isFinite(minX)
    ? { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] }
    : { min: [0, 0, 0], max: [0, 0, 0] };
}

function readPoint(positions: ArrayLike<number>, index: number): PointCloudVec3 {
  const k = 3 * index;
  return [positions[k], positions[k + 1], positions[k + 2]];
}

/** Build a compact octree index with tight per-node bounds over 3D point coordinates. */
export function buildPointCloudOctree(positions: Float32Array | Float64Array, options: PointCloudOctreeOptions = {}): PointCloudOctree {
  const pointCount = Math.floor(positions.length / 3);
  const maxLeafPoints = Math.max(4, Math.floor(options.maxLeafPoints ?? DEFAULT_MAX_LEAF_POINTS));
  const maxDepth = clamp(Math.floor(options.maxDepth ?? DEFAULT_MAX_DEPTH), 1, 20);
  const computedBounds = computePointCloudBounds(positions, pointCount);
  if (options.bounds) {
    const { min, max } = options.bounds;
    if (!min.every(Number.isFinite) || !max.every(Number.isFinite)) {
      throw new RangeError('buildPointCloudOctree: options.bounds must contain finite coordinates');
    }
  }
  const bounds = options.bounds ?? computedBounds;
  const order = new Uint32Array(pointCount);
  for (let i = 0; i < pointCount; i++) order[i] = i;

  if (pointCount === 0) {
    return {
      pointCount: 0,
      root: 0,
      bounds,
      order,
      nodeBounds: new Float64Array([bounds.min[0], bounds.min[1], bounds.min[2], bounds.max[0], bounds.max[1], bounds.max[2]]),
      leafStart: new Int32Array([0]),
      leafCount: new Int32Array([0]),
      childStart: new Int32Array([-1]),
      childCount: new Uint8Array([0]),
      children: new Int32Array(0),
    };
  }

  const nodeBoundsList: number[] = [];
  const leafStartList: number[] = [];
  const leafCountList: number[] = [];
  const childStartList: number[] = [];
  const childCountList: number[] = [];
  const childrenList: number[] = [];
  const scratch = new Uint32Array(pointCount);
  const bucketCounts = new Int32Array(8);
  const bucketStarts = new Int32Array(8);
  const bucketOffsets = new Int32Array(8);

  const allocNode = (start: number, end: number): number => {
    const id = leafStartList.length;
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let k = start; k < end; k++) {
      const p = order[k] * 3;
      const x = positions[p], y = positions[p + 1], z = positions[p + 2];
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (z < minZ) minZ = z;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
      if (z > maxZ) maxZ = z;
    }
    nodeBoundsList.push(minX, minY, minZ, maxX, maxY, maxZ);
    leafStartList.push(start);
    leafCountList.push(end - start);
    childStartList.push(-1);
    childCountList.push(0);
    return id;
  };

  interface BuildTask {
    nodeId: number;
    start: number;
    end: number;
    depth: number;
  }

  const root = allocNode(0, pointCount);
  const stack: BuildTask[] = [{ nodeId: root, start: 0, end: pointCount, depth: 0 }];

  while (stack.length > 0) {
    const { nodeId, start, end, depth } = stack.pop()!;
    const count = end - start;
    if (count <= maxLeafPoints || depth >= maxDepth) continue;

    const b = nodeId * 6;
    const minX = nodeBoundsList[b], minY = nodeBoundsList[b + 1], minZ = nodeBoundsList[b + 2];
    const maxX = nodeBoundsList[b + 3], maxY = nodeBoundsList[b + 4], maxZ = nodeBoundsList[b + 5];
    if (maxX - minX <= 1e-6 && maxY - minY <= 1e-6 && maxZ - minZ <= 1e-6) continue;

    const cx = (minX + maxX) * 0.5;
    const cy = (minY + maxY) * 0.5;
    const cz = (minZ + maxZ) * 0.5;

    bucketCounts.fill(0);
    for (let k = start; k < end; k++) {
      const idx = order[k];
      const p = idx * 3;
      const code = (positions[p] >= cx ? 1 : 0) | (positions[p + 1] >= cy ? 2 : 0) | (positions[p + 2] >= cz ? 4 : 0);
      bucketCounts[code]++;
    }

    let nonEmpty = 0;
    let offset = start;
    for (let oct = 0; oct < 8; oct++) {
      if (bucketCounts[oct] > 0) nonEmpty++;
      bucketStarts[oct] = offset;
      bucketOffsets[oct] = offset;
      offset += bucketCounts[oct];
    }
    if (nonEmpty <= 1) continue;

    for (let k = start; k < end; k++) {
      const idx = order[k];
      const p = idx * 3;
      const code = (positions[p] >= cx ? 1 : 0) | (positions[p + 1] >= cy ? 2 : 0) | (positions[p + 2] >= cz ? 4 : 0);
      scratch[bucketOffsets[code]++] = idx;
    }
    order.set(scratch.subarray(start, end), start);

    const firstChildRef = childrenList.length;
    let childTotal = 0;
    for (let oct = 0; oct < 8; oct++) {
      const len = bucketCounts[oct];
      if (len === 0) continue;
      const cStart = bucketStarts[oct];
      const cEnd = cStart + len;
      const childId = allocNode(cStart, cEnd);
      childrenList.push(childId);
      childTotal++;
      stack.push({ nodeId: childId, start: cStart, end: cEnd, depth: depth + 1 });
    }
    childStartList[nodeId] = firstChildRef;
    childCountList[nodeId] = childTotal;
    leafStartList[nodeId] = -1;
    leafCountList[nodeId] = 0;
  }

  return {
    pointCount,
    root,
    bounds,
    order,
    nodeBounds: Float64Array.from(nodeBoundsList),
    leafStart: Int32Array.from(leafStartList),
    leafCount: Int32Array.from(leafCountList),
    childStart: Int32Array.from(childStartList),
    childCount: Uint8Array.from(childCountList),
    children: Int32Array.from(childrenList),
  };
}

function pointBoxDistSq(nodeBounds: Float32Array | Float64Array, nodeId: number, x: number, y: number, z: number): number {
  const b = nodeId * 6;
  const dx = x < nodeBounds[b] ? nodeBounds[b] - x : x > nodeBounds[b + 3] ? x - nodeBounds[b + 3] : 0;
  const dy = y < nodeBounds[b + 1] ? nodeBounds[b + 1] - y : y > nodeBounds[b + 4] ? y - nodeBounds[b + 4] : 0;
  const dz = z < nodeBounds[b + 2] ? nodeBounds[b + 2] - z : z > nodeBounds[b + 5] ? z - nodeBounds[b + 5] : 0;
  return dx * dx + dy * dy + dz * dz;
}

/** Find the closest scan point in 3D Euclidean distance using branch-and-bound octree traversal. */
export function queryNearestToPoint(
  tree: PointCloudOctree,
  positions: Float32Array | Float64Array,
  target: readonly [number, number, number],
  options: { maxDistance?: number; filterMask?: Uint8Array | null } = {},
): PointCloudNearestHit | null {
  if (tree.pointCount === 0) return null;
  const [tx, ty, tz] = target;
  let bestDistSq = options.maxDistance !== undefined && options.maxDistance >= 0
    ? options.maxDistance * options.maxDistance
    : Infinity;
  let bestIndex = -1;
  const mask = options.filterMask ?? null;

  const stack: { node: number; d2: number }[] = [{
    node: tree.root,
    d2: pointBoxDistSq(tree.nodeBounds, tree.root, tx, ty, tz),
  }];

  while (stack.length > 0) {
    const entry = stack.pop()!;
    if (entry.d2 > bestDistSq) continue;
    const node = entry.node;
    const start = tree.leafStart[node];
    if (start >= 0) {
      const end = start + tree.leafCount[node];
      for (let k = start; k < end; k++) {
        const idx = tree.order[k];
        if (mask && !mask[idx]) continue;
        const p = idx * 3;
        const dx = positions[p] - tx;
        const dy = positions[p + 1] - ty;
        const dz = positions[p + 2] - tz;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 < bestDistSq) {
          bestDistSq = d2;
          bestIndex = idx;
        }
      }
      continue;
    }

    const cStart = tree.childStart[node];
    const cEnd = cStart + tree.childCount[node];
    const candidates: { node: number; d2: number }[] = [];
    for (let c = cStart; c < cEnd; c++) {
      const child = tree.children[c];
      const d2 = pointBoxDistSq(tree.nodeBounds, child, tx, ty, tz);
      if (d2 <= bestDistSq) candidates.push({ node: child, d2 });
    }
    candidates.sort((a, b) => b.d2 - a.d2);
    for (let i = 0; i < candidates.length; i++) stack.push(candidates[i]);
  }

  if (bestIndex < 0) return null;
  return {
    index: bestIndex,
    point: readPoint(positions, bestIndex),
    distance: Math.sqrt(bestDistSq),
  };
}

/** Find all scan point indices within `radius` mm of `center`. */
export function queryPointsWithinRadius(
  tree: PointCloudOctree,
  positions: Float32Array | Float64Array,
  center: readonly [number, number, number],
  radius: number,
  options: { filterMask?: Uint8Array | null } = {},
): Uint32Array {
  if (tree.pointCount === 0 || !(radius >= 0)) return new Uint32Array(0);
  const r2 = radius * radius;
  const [cx, cy, cz] = center;
  const mask = options.filterMask ?? null;
  const hits: number[] = [];
  const stack: number[] = [tree.root];

  while (stack.length > 0) {
    const node = stack.pop()!;
    if (pointBoxDistSq(tree.nodeBounds, node, cx, cy, cz) > r2) continue;
    const start = tree.leafStart[node];
    if (start >= 0) {
      const end = start + tree.leafCount[node];
      for (let k = start; k < end; k++) {
        const idx = tree.order[k];
        if (mask && !mask[idx]) continue;
        const p = idx * 3;
        const dx = positions[p] - cx;
        const dy = positions[p + 1] - cy;
        const dz = positions[p + 2] - cz;
        if (dx * dx + dy * dy + dz * dz <= r2) hits.push(idx);
      }
      continue;
    }
    const cStart = tree.childStart[node];
    const cEnd = cStart + tree.childCount[node];
    for (let c = cStart; c < cEnd; c++) stack.push(tree.children[c]);
  }

  return Uint32Array.from(hits);
}

function rayIntersectsExpandedBox(
  nodeBounds: Float32Array | Float64Array,
  nodeId: number,
  ox: number, oy: number, oz: number,
  dx: number, dy: number, dz: number,
  pad: number,
): number | null {
  const b = nodeId * 6;
  const vals = [
    [ox, dx, nodeBounds[b] - pad, nodeBounds[b + 3] + pad],
    [oy, dy, nodeBounds[b + 1] - pad, nodeBounds[b + 4] + pad],
    [oz, dz, nodeBounds[b + 2] - pad, nodeBounds[b + 5] + pad],
  ] as const;
  let tmin = 0;
  let tmax = Infinity;
  for (let axis = 0; axis < 3; axis++) {
    const [o, d, minB, maxB] = vals[axis];
    if (Math.abs(d) < 1e-12) {
      if (o < minB || o > maxB) return null;
      continue;
    }
    const inv = 1 / d;
    let t1 = (minB - o) * inv;
    let t2 = (maxB - o) * inv;
    if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
    if (t1 > tmin) tmin = t1;
    if (t2 < tmax) tmax = t2;
    if (tmin > tmax) return null;
  }
  return tmin;
}

/** Find the scan point nearest a 3D world ray within `maxPerpDistance` mm. */
export function queryRayPointCloud(
  tree: PointCloudOctree,
  positions: Float32Array | Float64Array,
  origin: readonly [number, number, number],
  direction: readonly [number, number, number],
  maxPerpDistance: number,
  options: { filterMask?: Uint8Array | null } = {},
): PointCloudRayHit | null {
  if (tree.pointCount === 0 || !(maxPerpDistance > 0)) return null;
  const dLen = Math.hypot(direction[0], direction[1], direction[2]);
  if (!(dLen > 1e-12)) return null;
  const dx = direction[0] / dLen, dy = direction[1] / dLen, dz = direction[2] / dLen;
  const [ox, oy, oz] = origin;
  const mask = options.filterMask ?? null;
  const stack: number[] = [tree.root];

  let bestIndex = -1;
  let bestRayT = Infinity;
  let bestPerpSq = maxPerpDistance * maxPerpDistance;

  while (stack.length > 0) {
    const node = stack.pop()!;
    if (rayIntersectsExpandedBox(tree.nodeBounds, node, ox, oy, oz, dx, dy, dz, maxPerpDistance) === null) continue;
    const start = tree.leafStart[node];
    if (start >= 0) {
      const end = start + tree.leafCount[node];
      for (let k = start; k < end; k++) {
        const idx = tree.order[k];
        if (mask && !mask[idx]) continue;
        const p = idx * 3;
        const vx = positions[p] - ox;
        const vy = positions[p + 1] - oy;
        const vz = positions[p + 2] - oz;
        const t = vx * dx + vy * dy + vz * dz;
        if (t < 0) continue;
        const px = vx - dx * t;
        const py = vy - dy * t;
        const pz = vz - dz * t;
        const perpSq = px * px + py * py + pz * pz;
        if (perpSq < bestPerpSq || (Math.abs(perpSq - bestPerpSq) <= 1e-6 && t < bestRayT)) {
          bestPerpSq = perpSq;
          bestRayT = t;
          bestIndex = idx;
        }
      }
      continue;
    }
    const cStart = tree.childStart[node];
    const cEnd = cStart + tree.childCount[node];
    for (let c = cStart; c < cEnd; c++) stack.push(tree.children[c]);
  }

  if (bestIndex < 0) return null;
  return {
    index: bestIndex,
    point: readPoint(positions, bestIndex),
    rayT: bestRayT,
    distanceToRay: Math.sqrt(bestPerpSq),
  };
}

function nodeScreenOverlaps(
  nodeBounds: Float32Array | Float64Array,
  nodeId: number,
  project: (point: readonly [number, number, number]) => readonly number[],
  cursorX: number,
  cursorY: number,
  pixelRadius: number,
): boolean {
  const b = nodeId * 6;
  const x0 = nodeBounds[b], y0 = nodeBounds[b + 1], z0 = nodeBounds[b + 2];
  const x1 = nodeBounds[b + 3], y1 = nodeBounds[b + 4], z1 = nodeBounds[b + 5];
  let minSx = Infinity, minSy = Infinity, maxSx = -Infinity, maxSy = -Infinity;
  for (let mask = 0; mask < 8; mask++) {
    const q = project([mask & 1 ? x1 : x0, mask & 2 ? y1 : y0, mask & 4 ? z1 : z0]);
    if (!Number.isFinite(q[0]) || !Number.isFinite(q[1]) || (q.length > 2 && (!Number.isFinite(q[2]) || q[2] < -1))) {
      return true;
    }
    if (q[0] < minSx) minSx = q[0];
    if (q[1] < minSy) minSy = q[1];
    if (q[0] > maxSx) maxSx = q[0];
    if (q[1] > maxSy) maxSy = q[1];
  }
  return maxSx >= cursorX - pixelRadius && minSx <= cursorX + pixelRadius
    && maxSy >= cursorY - pixelRadius && minSy <= cursorY + pixelRadius;
}

/** Pick the scan point nearest a screen-space cursor position within `pixelRadius` CSS pixels. */
export function queryScreenPointCloud(
  tree: PointCloudOctree,
  positions: Float32Array | Float64Array,
  project: (point: readonly [number, number, number]) => readonly number[],
  cursorX: number,
  cursorY: number,
  pixelRadius: number,
  options: {
    filterMask?: Uint8Array | null;
    clipPlane?: { normal: readonly [number, number, number]; offset: number } | null;
    subsetIndices?: Uint32Array | null;
  } = {},
): PointCloudScreenHit | null {
  if (tree.pointCount === 0 || !(pixelRadius > 0)) return null;
  const mask = options.filterMask ?? null;
  const clip = options.clipPlane ?? null;
  const subset = options.subsetIndices ?? null;

  let bestIndex = -1;
  let bestScreenDist = pixelRadius;
  let bestDepth = Infinity;

  const evalCandidate = (idx: number) => {
    if (mask && !mask[idx]) return;
    const p = idx * 3;
    const x = positions[p], y = positions[p + 1], z = positions[p + 2];
    if (clip && (x * clip.normal[0] + y * clip.normal[1] + z * clip.normal[2] + clip.offset) < 0) return;
    const q = project([x, y, z]);
    if (!Number.isFinite(q[0]) || !Number.isFinite(q[1])) return;
    const depth = q.length > 2 && Number.isFinite(q[2]) ? q[2] : 0;
    if (depth < -1) return;
    const dist = Math.hypot(q[0] - cursorX, q[1] - cursorY);
    if (dist > bestScreenDist + 0.35) return;
    if (dist < bestScreenDist - 0.35 || (Math.abs(dist - bestScreenDist) <= 0.35 && depth < bestDepth)) {
      bestScreenDist = dist;
      bestDepth = depth;
      bestIndex = idx;
    }
  };

  if (subset) {
    for (let i = 0; i < subset.length; i++) evalCandidate(subset[i]);
  } else {
    const stack: number[] = [tree.root];
    while (stack.length > 0) {
      const node = stack.pop()!;
      if (!nodeScreenOverlaps(tree.nodeBounds, node, project, cursorX, cursorY, pixelRadius)) continue;
      const start = tree.leafStart[node];
      if (start >= 0) {
        const end = start + tree.leafCount[node];
        for (let k = start; k < end; k++) evalCandidate(tree.order[k]);
        continue;
      }
      const cStart = tree.childStart[node];
      const cEnd = cStart + tree.childCount[node];
      for (let c = cStart; c < cEnd; c++) stack.push(tree.children[c]);
    }
  }

  if (bestIndex < 0) return null;
  return {
    index: bestIndex,
    point: readPoint(positions, bestIndex),
    screenDistance: bestScreenDist,
    depth: bestDepth,
  };
}

/** Resolve scalar values for a named property (`x`, `y`, `z`, `intensity`, or arbitrary named channel). */
export function resolveScalarChannel(
  data: PointCloudDataLike,
  property: string | undefined,
): PointCloudScalarChannel | null {
  const key = property?.trim() || 'z';
  if (key === 'x' || key === 'y' || key === 'z') {
    const axis = key === 'x' ? 0 : key === 'y' ? 1 : 2;
    const values = data.positions instanceof Float64Array
      ? new Float64Array(data.pointCount)
      : new Float32Array(data.pointCount);
    let min = Infinity, max = -Infinity;
    for (let i = 0; i < data.pointCount; i++) {
      const v = data.positions[3 * i + axis];
      values[i] = v;
      if (v < min) min = v;
      if (v > max) max = v;
    }
    return { name: key, values, min: Number.isFinite(min) ? min : 0, max: Number.isFinite(max) ? max : 0 };
  }
  if (key === 'intensity') {
    const named = data.scalars?.intensity;
    if (named) return named;
    if (data.intensity) {
      let min = Infinity, max = -Infinity;
      for (let i = 0; i < data.intensity.length; i++) {
        const v = data.intensity[i];
        if (v < min) min = v;
        if (v > max) max = v;
      }
      return { name: 'intensity', values: data.intensity, min: Number.isFinite(min) ? min : 0, max: Number.isFinite(max) ? max : 1 };
    }
  }
  return data.scalars?.[key] ?? null;
}

/** Build a binary per-point mask for scalar range filtering (`1` = kept, `0` = filtered out), or null when unfiltered. */
export function computePointCloudFilterMask(
  data: PointCloudDataLike,
  options: Pick<PointCloudDisplayOptions, 'filterProperty' | 'filterMin' | 'filterMax'>,
): Uint8Array | null {
  if (!options.filterProperty && options.filterMin === undefined && options.filterMax === undefined) return null;
  if (options.filterMin === undefined && options.filterMax === undefined) return null;
  const channel = resolveScalarChannel(data, options.filterProperty ?? 'z');
  if (!channel) return null;
  const lo = options.filterMin ?? -Infinity;
  const hi = options.filterMax ?? Infinity;
  const mask = new Uint8Array(data.pointCount);
  let allKept = true;
  for (let i = 0; i < data.pointCount; i++) {
    const v = channel.values[i];
    const keep = v >= lo && v <= hi ? 1 : 0;
    mask[i] = keep;
    if (!keep) allKept = false;
  }
  return allKept ? null : mask;
}

/** Deterministic spatial voxel / stratified LOD downsampler preserving overall point-cloud silhouette. */
export function downsamplePointCloudIndices(
  positions: Float32Array | Float64Array,
  pointCount: number,
  options: {
    readonly filterMask?: Uint8Array | null;
    readonly ratio?: number;
    readonly maxPoints?: number;
    readonly voxelSize?: number;
    readonly bounds?: PointCloudBounds;
  } = {},
): Uint32Array {
  const mask = options.filterMask ?? null;
  let activeCount = 0;
  for (let i = 0; i < pointCount; i++) {
    if (!mask || mask[i]) activeCount++;
  }
  if (activeCount === 0) return new Uint32Array(0);

  const ratio = options.ratio !== undefined ? clamp(options.ratio, 0.01, 1) : 1;
  const ratioTarget = ratio < 1 ? Math.max(1, Math.round(activeCount * ratio)) : activeCount;
  const maxTarget = options.maxPoints !== undefined && options.maxPoints > 0
    ? Math.min(activeCount, Math.floor(options.maxPoints))
    : activeCount;
  const targetCount = Math.min(activeCount, ratioTarget, maxTarget);

  if (targetCount >= activeCount && !(options.voxelSize && options.voxelSize > 0)) {
    const full = new Uint32Array(activeCount);
    for (let i = 0, w = 0; i < pointCount; i++) {
      if (!mask || mask[i]) full[w++] = i;
    }
    return full;
  }

  const bounds = options.bounds ?? computePointCloudBounds(positions, pointCount);
  const dx = Math.max(1e-3, bounds.max[0] - bounds.min[0]);
  const dy = Math.max(1e-3, bounds.max[1] - bounds.min[1]);
  const dz = Math.max(1e-3, bounds.max[2] - bounds.min[2]);
  const voxelSize = options.voxelSize && options.voxelSize > 0
    ? options.voxelSize
    : Math.cbrt((dx * dy * dz) / Math.max(1, targetCount));

  if (voxelSize > 0 && Number.isFinite(voxelSize)) {
    const inv = 1 / voxelSize;
    const occupied = new Set<string>();
    const chosen: number[] = [];
    const overflow: number[] = [];
    for (let i = 0; i < pointCount; i++) {
      if (mask && !mask[i]) continue;
      const p = 3 * i;
      const gx = Math.floor((positions[p] - bounds.min[0]) * inv);
      const gy = Math.floor((positions[p + 1] - bounds.min[1]) * inv);
      const gz = Math.floor((positions[p + 2] - bounds.min[2]) * inv);
      const key = `${gx},${gy},${gz}`;
      if (!occupied.has(key)) {
        occupied.add(key);
        chosen.push(i);
      } else {
        overflow.push(i);
      }
    }
    if (options.voxelSize && options.voxelSize > 0 && targetCount >= activeCount) {
      return Uint32Array.from(chosen);
    }
    if (chosen.length >= targetCount) {
      const out = new Uint32Array(targetCount);
      const step = chosen.length / targetCount;
      for (let k = 0; k < targetCount; k++) out[k] = chosen[Math.floor(k * step)];
      return out;
    }
    const need = Math.min(overflow.length, targetCount - chosen.length);
    const step = overflow.length / Math.max(1, need);
    for (let k = 0; k < need; k++) chosen.push(overflow[Math.floor(k * step)]);
    return Uint32Array.from(chosen);
  }

  const out = new Uint32Array(targetCount);
  const step = activeCount / targetCount;
  let nextSlot = 0;
  let activeSeen = 0;
  let threshold = 0;
  for (let i = 0; i < pointCount && nextSlot < targetCount; i++) {
    if (mask && !mask[i]) continue;
    if (activeSeen >= threshold) {
      out[nextSlot++] = i;
      threshold = nextSlot * step;
    }
    activeSeen++;
  }
  return out;
}

const COLORMAP_STOPS: Record<PointCloudColormap, readonly (readonly [number, number, number])[]> = {
  turbo: [
    [0.19, 0.07, 0.23],
    [0.27, 0.44, 0.93],
    [0.11, 0.78, 0.80],
    [0.52, 0.92, 0.31],
    [0.97, 0.72, 0.14],
    [0.86, 0.16, 0.08],
  ],
  viridis: [
    [0.27, 0.00, 0.33],
    [0.23, 0.32, 0.55],
    [0.13, 0.57, 0.55],
    [0.37, 0.79, 0.38],
    [0.99, 0.91, 0.14],
  ],
  coolwarm: [
    [0.23, 0.30, 0.75],
    [0.55, 0.69, 0.99],
    [0.87, 0.87, 0.87],
    [0.96, 0.60, 0.48],
    [0.71, 0.02, 0.15],
  ],
  grayscale: [
    [0.12, 0.12, 0.14],
    [0.55, 0.56, 0.58],
    [0.96, 0.96, 0.98],
  ],
};

/** Sample a continuous perceptual colormap in normalized sRGB [0..1]. */
export function samplePointCloudColormap(t: number, colormap: PointCloudColormap = 'turbo'): [number, number, number] {
  const clamped = clamp(Number.isFinite(t) ? t : 0.5, 0, 1);
  const stops = COLORMAP_STOPS[colormap] ?? COLORMAP_STOPS.turbo;
  const scaled = clamped * (stops.length - 1);
  const i0 = Math.min(stops.length - 2, Math.floor(scaled));
  const f = scaled - i0;
  const a = stops[i0], b = stops[i0 + 1];
  return [
    a[0] + (b[0] - a[0]) * f,
    a[1] + (b[1] - a[1]) * f,
    a[2] + (b[2] - a[2]) * f,
  ];
}

function parseHexRgb01(hex: string | undefined): [number, number, number] {
  if (!hex || !/^#?[0-9a-f]{6}$/i.test(hex.trim())) return DEFAULT_UNIFORM_COLOR;
  const v = parseInt(hex.trim().replace('#', ''), 16);
  return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255];
}

/**
 * Downcast Float64 point coordinates to Float32 only when every component survives `Math.fround`
 * bit-for-bit identically, preserving precision on large world offsets.
 */
export function compactPointPositions(positions: Float32Array | Float64Array): Float32Array | Float64Array {
  if (positions instanceof Float32Array) return positions;
  for (let i = 0; i < positions.length; i++) {
    if (Math.fround(positions[i]) !== positions[i]) return positions;
  }
  return Float32Array.from(positions);
}

/** Build filtered, downsampled, and property-colored point cloud GPU buffers. */
export function buildPointCloudDisplayBuffers(
  data: PointCloudDataLike,
  options: PointCloudDisplayOptions = {},
): PointCloudDisplayBuffers {
  const filterMask = computePointCloudFilterMask(data, options);
  const bounds = data.bounds ?? computePointCloudBounds(data.positions, data.pointCount);
  const sourceIndices = downsamplePointCloudIndices(data.positions, data.pointCount, {
    filterMask,
    ratio: options.subsample,
    maxPoints: options.maxDisplayPoints,
    voxelSize: options.voxelSize,
    bounds,
  });

  let activeCount = data.pointCount;
  if (filterMask) {
    activeCount = 0;
    for (let i = 0; i < data.pointCount; i++) if (filterMask[i]) activeCount++;
  }

  const displayedCount = sourceIndices.length;
  const positions = data.positions instanceof Float64Array
    ? new Float64Array(displayedCount * 3)
    : new Float32Array(displayedCount * 3);
  const colors = new Float32Array(displayedCount * 3);

  const requestedMode: PointCloudColorMode = options.colorMode
    ?? (data.colors ? 'rgb' : data.intensity || data.scalars?.intensity ? 'intensity' : 'elevation');
  let effectiveMode: PointCloudColorMode = requestedMode;
  if (effectiveMode === 'rgb' && !data.colors) {
    effectiveMode = data.intensity || data.scalars?.intensity ? 'intensity' : 'elevation';
  }

  const propName = effectiveMode === 'elevation'
    ? (options.elevationAxis ?? 'z')
    : effectiveMode === 'intensity'
      ? (options.colorProperty?.trim() || 'intensity')
      : effectiveMode === 'scalar'
        ? (options.colorProperty?.trim() || Object.keys(data.scalars ?? {})[0] || 'z')
        : null;
  const channel = propName ? resolveScalarChannel(data, propName) : null;
  if ((effectiveMode === 'intensity' || effectiveMode === 'scalar') && !channel) {
    effectiveMode = data.colors ? 'rgb' : 'elevation';
  }

  const scalarChannel = effectiveMode === 'elevation'
    ? resolveScalarChannel(data, options.elevationAxis ?? 'z')
    : effectiveMode === 'intensity' || effectiveMode === 'scalar'
      ? channel
      : null;
  const minVal = scalarChannel?.min ?? 0;
  const maxVal = scalarChannel?.max ?? 1;
  const invSpan = maxVal - minVal > 1e-12 ? 1 / (maxVal - minVal) : 0;
  const colormap: PointCloudColormap = options.colormap
    ?? (effectiveMode === 'intensity' ? 'viridis' : 'turbo');
  const uniformRgb = parseHexRgb01(options.uniformColor);

  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

  for (let i = 0; i < displayedCount; i++) {
    const src = sourceIndices[i];
    const sp = 3 * src;
    const dp = 3 * i;
    const x = data.positions[sp];
    const y = data.positions[sp + 1];
    const z = data.positions[sp + 2];
    positions[dp] = x;
    positions[dp + 1] = y;
    positions[dp + 2] = z;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;

    if (effectiveMode === 'rgb' && data.colors) {
      colors[dp] = data.colors[sp] / 255;
      colors[dp + 1] = data.colors[sp + 1] / 255;
      colors[dp + 2] = data.colors[sp + 2] / 255;
    } else if (effectiveMode === 'uniform' || !scalarChannel) {
      colors[dp] = uniformRgb[0];
      colors[dp + 1] = uniformRgb[1];
      colors[dp + 2] = uniformRgb[2];
    } else {
      const t = invSpan > 0 ? (scalarChannel.values[src] - minVal) * invSpan : 0.5;
      const [r, g, b] = samplePointCloudColormap(t, colormap);
      colors[dp] = r;
      colors[dp + 1] = g;
      colors[dp + 2] = b;
    }
  }

  return {
    positions: compactPointPositions(positions),
    colors,
    sourceIndices,
    activeCount,
    displayedCount,
    bounds: Number.isFinite(minX) ? { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] } : bounds,
    effectiveColorMode: effectiveMode,
    valueRange: scalarChannel ? [minVal, maxVal] : null,
  };
}
