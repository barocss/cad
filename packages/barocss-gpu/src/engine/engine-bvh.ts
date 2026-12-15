import { BarocssError } from '../core/barocss-error.js';
import { prepareEngineScene, EngineSceneError } from './engine-scene.js';
import type { EngineSceneV0, PreparedEngineScene, PreparedEngineSceneDraw } from './engine-scene.js';
import type { EngineRayHitV0, EngineRayV0 } from './engine-raycast.js';
import type { Vec3 } from '../core/geometry-types.js';

export const EngineBvhDiagnosticCode = Object.freeze({
  INPUT: 'INPUT',
  SCENE: 'SCENE',
  RAY: 'RAY',
  NUMERICAL: 'NUMERICAL',
} as const);
export type EngineBvhDiagnosticCode =
  typeof EngineBvhDiagnosticCode[keyof typeof EngineBvhDiagnosticCode];

export class EngineBvhError extends BarocssError {
  readonly code: EngineBvhDiagnosticCode;
  constructor(code: EngineBvhDiagnosticCode, detail: string, cause?: unknown) {
    super(
      code,
      'Engine BVH: ' + detail,
      cause === undefined ? { maxLength: 1024 } : { cause, maxLength: 1024 },
    );
    this.name = 'EngineBvhError';
    this.code = code;
  }
}

/** World-space axis-aligned bounding box. */
export interface SceneBvhBounds {
  readonly min: Vec3;
  readonly max: Vec3;
}

/** Triangle mesh geometry referenced by a BVH scene entry. */
export interface SceneBvhGeometry {
  readonly id: string;
  readonly positions: ArrayLike<number>;
  readonly normals: ArrayLike<number>;
  readonly uvs?: ArrayLike<number>;
  readonly indices: ArrayLike<number>;
}

/** A single mesh instance admitted into a CPU AABB BVH for accelerated hover picking. */
export interface SceneBvhEntry {
  readonly nodeId: string;
  readonly geometryId: string;
  readonly materialId: string;
  readonly geometry: SceneBvhGeometry;
  readonly worldMatrix: ArrayLike<number>;
  readonly normalMatrix?: ArrayLike<number>;
  readonly bounds?: SceneBvhBounds | null;
  readonly visible?: boolean;
}

/** Accepted source shapes for `buildSceneBvh`. */
export type SceneBvhSource =
  | PreparedEngineScene
  | EngineSceneV0
  | readonly SceneBvhEntry[];

/** Optional BVH construction parameters. */
export interface SceneBvhOptions {
  /** Maximum number of mesh entries per leaf node (defaults to 4). */
  readonly maxLeafSize?: number;
}

/** Lightweight ray descriptor accepted alongside `EngineRayV0`. */
export interface SceneBvhRay {
  readonly origin: Vec3;
  readonly direction: Vec3;
  readonly near?: number;
  readonly far?: number;
}

/** Summary statistics of a built scene BVH. */
export interface SceneBvhStats {
  readonly entryCount: number;
  readonly nodeCount: number;
  readonly leafCount: number;
  readonly maxDepth: number;
  readonly totalTriangles: number;
}

/** Optional mutable diagnostics filled during `raycastSceneBvh`. */
export interface SceneBvhRaycastStats {
  nodesVisited: number;
  aabbsTested: number;
  entriesTested: number;
  trianglesTested: number;
}

interface InternalEntry {
  readonly drawOrder: number;
  readonly nodeId: string;
  readonly geometryId: string;
  readonly materialId: string;
  readonly positions: ArrayLike<number>;
  readonly normals: ArrayLike<number>;
  readonly uvs: ArrayLike<number> | null;
  readonly indices: ArrayLike<number>;
  readonly worldMatrix: Float64Array;
  readonly normalMatrix: Float64Array;
}

/** Flat-array CPU AABB BVH for O(log N) assembly hover picking. */
export interface SceneBvh {
  readonly format: 'barocss-gpu-scene-bvh';
  readonly version: 0;
  /** Flat world-space node AABBs: 6 doubles per node [minX, minY, minZ, maxX, maxY, maxZ]. */
  readonly nodeBounds: Float64Array;
  /** Internal node left child index, or leaf start offset into `entryOrder`. */
  readonly nodeLeftOrFirst: Int32Array;
  /** Internal node right child index (>= 0), or negative leaf entry count (`-count`). */
  readonly nodeRightOrCount: Int32Array;
  /** Reordered entry indices referenced by leaf slices. */
  readonly entryOrder: Int32Array;
  /** Per-entry world-space AABBs in original entry order (6 doubles per entry). */
  readonly entryBounds: Float64Array;
  readonly stats: SceneBvhStats;
  /** @internal Normalized entries used during ray intersection. */
  readonly _entries: readonly InternalEntry[];
}

const CODE = EngineBvhDiagnosticCode;
const SAH_BINS = 8;
const AABB_EPSILON = 1e-9;

function check(condition: unknown, code: EngineBvhDiagnosticCode, detail: string): asserts condition {
  if (!condition) throw new EngineBvhError(code, detail);
}

function isEngineSceneV0(source: unknown): source is EngineSceneV0 {
  return (
    typeof source === 'object' &&
    source !== null &&
    'format' in source &&
    (source as { format?: unknown }).format === 'barocss-gpu-engine-scene'
  );
}

function isPreparedEngineScene(source: unknown): source is PreparedEngineScene {
  return (
    typeof source === 'object' &&
    source !== null &&
    'draws' in source &&
    Array.isArray((source as { draws?: unknown }).draws) &&
    'scene' in source
  );
}

function deriveNormalMatrix(world: ArrayLike<number>): Float64Array {
  const a = world[0], b = world[1], c = world[2];
  const d = world[4], e = world[5], f = world[6];
  const g = world[8], h = world[9], i = world[10];
  const c0 = e * i - f * h;
  const c1 = f * g - d * i;
  const c2 = d * h - e * g;
  const det = a * c0 + b * c1 + c * c2;
  const basisScale = Math.hypot(a, b, c) * Math.hypot(d, e, f) * Math.hypot(g, h, i);
  const inv = 1 / det;
  check(
    Number.isFinite(det) && Number.isFinite(basisScale) && basisScale > 0 &&
    Math.abs(det) > 1e-12 * basisScale && Number.isFinite(inv),
    CODE.NUMERICAL,
    'World matrix upper 3x3 is singular or nonfinite',
  );
  const out = new Float64Array(9);
  out[0] = c0 * inv;
  out[1] = c1 * inv;
  out[2] = c2 * inv;
  out[3] = (c * h - b * i) * inv;
  out[4] = (a * i - c * g) * inv;
  out[5] = (b * g - a * h) * inv;
  out[6] = (b * f - c * e) * inv;
  out[7] = (c * d - a * f) * inv;
  out[8] = (a * e - b * d) * inv;
  return out;
}

function computeWorldBounds(
  positions: ArrayLike<number>,
  world: ArrayLike<number>,
  out: Float64Array,
  offset: number,
): void {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  const m0 = world[0], m1 = world[1], m2 = world[2];
  const m4 = world[4], m5 = world[5], m6 = world[6];
  const m8 = world[8], m9 = world[9], m10 = world[10];
  const m12 = world[12], m13 = world[13], m14 = world[14];
  for (let i = 0; i < positions.length; i += 3) {
    const px = positions[i], py = positions[i + 1], pz = positions[i + 2];
    const wx = m0 * px + m4 * py + m8 * pz + m12;
    const wy = m1 * px + m5 * py + m9 * pz + m13;
    const wz = m2 * px + m6 * py + m10 * pz + m14;
    if (wx < minX) minX = wx;
    if (wy < minY) minY = wy;
    if (wz < minZ) minZ = wz;
    if (wx > maxX) maxX = wx;
    if (wy > maxY) maxY = wy;
    if (wz > maxZ) maxZ = wz;
  }
  check(
    Number.isFinite(minX) && Number.isFinite(minY) && Number.isFinite(minZ) &&
    Number.isFinite(maxX) && Number.isFinite(maxY) && Number.isFinite(maxZ),
    CODE.NUMERICAL,
    'Computed entry world AABB is nonfinite or empty',
  );
  out[offset + 0] = minX;
  out[offset + 1] = minY;
  out[offset + 2] = minZ;
  out[offset + 3] = maxX;
  out[offset + 4] = maxY;
  out[offset + 5] = maxZ;
}

function fromPreparedDraw(draw: PreparedEngineSceneDraw, drawOrder: number): {
  internal: InternalEntry;
  bounds: SceneBvhBounds | null;
} {
  const geom = draw.geometry.geometry;
  return {
    internal: {
      drawOrder,
      nodeId: draw.id,
      geometryId: draw.geometryId,
      materialId: draw.materialId,
      positions: geom.positions,
      normals: geom.normals,
      uvs: geom.uvs,
      indices: geom.indices,
      worldMatrix: Float64Array.from(draw.node.worldMatrix),
      normalMatrix: Float64Array.from(draw.node.normalMatrix),
    },
    bounds: draw.node.bounds,
  };
}

/**
 * Build a flat-array CPU AABB BVH over a prepared engine scene, raw EngineSceneV0,
 * or an arbitrary list of `SceneBvhEntry` objects (supporting hundreds to thousands of parts).
 */
export function buildSceneBvh(source: SceneBvhSource, options: SceneBvhOptions = {}): SceneBvh {
  const maxLeafSize = options.maxLeafSize ?? 4;
  check(
    typeof maxLeafSize === 'number' && Number.isInteger(maxLeafSize) && maxLeafSize >= 1 && maxLeafSize <= 64,
    CODE.INPUT,
    'maxLeafSize must be an integer in 1..64',
  );

  const normalized: { internal: InternalEntry; bounds: SceneBvhBounds | null }[] = [];

  if (Array.isArray(source)) {
    let drawOrder = 0;
    for (let i = 0; i < source.length; i++) {
      const entry = source[i] as SceneBvhEntry;
      check(typeof entry === 'object' && entry !== null, CODE.INPUT, `BVH entry ${i} must be an object`);
      if (entry.visible === false) continue;
      check(typeof entry.nodeId === 'string' && entry.nodeId.length > 0, CODE.INPUT, `BVH entry ${i} requires nodeId`);
      check(entry.geometry && entry.geometry.positions.length >= 9 && entry.geometry.indices.length >= 3,
        CODE.INPUT, `BVH entry "${entry.nodeId}" requires valid triangle geometry`);
      check(entry.worldMatrix && entry.worldMatrix.length === 16, CODE.INPUT, `BVH entry "${entry.nodeId}" requires a 16-element worldMatrix`);
      const worldMatrix = Float64Array.from(entry.worldMatrix);
      for (let m = 0; m < 16; m++) check(Number.isFinite(worldMatrix[m]), CODE.NUMERICAL, `BVH entry "${entry.nodeId}" worldMatrix[${m}] must be finite`);
      const normalMatrix = entry.normalMatrix
        ? Float64Array.from(entry.normalMatrix)
        : deriveNormalMatrix(worldMatrix);
      check(normalMatrix.length === 9, CODE.INPUT, `BVH entry "${entry.nodeId}" normalMatrix must have 9 elements`);
      for (let m = 0; m < 9; m++) check(Number.isFinite(normalMatrix[m]), CODE.NUMERICAL, `BVH entry "${entry.nodeId}" normalMatrix[${m}] must be finite`);
      normalized.push({
        internal: {
          drawOrder: drawOrder++,
          nodeId: entry.nodeId,
          geometryId: entry.geometryId,
          materialId: entry.materialId,
          positions: entry.geometry.positions,
          normals: entry.geometry.normals,
          uvs: entry.geometry.uvs ?? null,
          indices: entry.geometry.indices,
          worldMatrix,
          normalMatrix,
        },
        bounds: entry.bounds ?? null,
      });
    }
  } else if (isEngineSceneV0(source)) {
    let prepared: PreparedEngineScene;
    try {
      prepared = prepareEngineScene(source);
    } catch (cause) {
      throw new EngineBvhError(
        CODE.SCENE,
        cause instanceof EngineSceneError ? cause.message : 'Original engine scene preparation refused',
        cause,
      );
    }
    let drawOrder = 0;
    for (const draw of prepared.draws) {
      if (draw.node.effectiveVisible) normalized.push(fromPreparedDraw(draw, drawOrder++));
    }
  } else if (isPreparedEngineScene(source)) {
    let drawOrder = 0;
    for (const draw of source.draws) {
      if (draw.node.effectiveVisible) normalized.push(fromPreparedDraw(draw, drawOrder++));
    }
  } else {
    throw new EngineBvhError(CODE.INPUT, 'Expected PreparedEngineScene, EngineSceneV0, or SceneBvhEntry[]');
  }

  const entryCount = normalized.length;
  const entries: InternalEntry[] = new Array(entryCount);
  const entryBounds = new Float64Array(entryCount * 6);
  const centroids = new Float64Array(entryCount * 3);
  const entryOrder = new Int32Array(entryCount);
  let totalTriangles = 0;

  for (let i = 0; i < entryCount; i++) {
    const { internal, bounds } = normalized[i];
    entries[i] = internal;
    entryOrder[i] = i;
    totalTriangles += Math.floor(internal.indices.length / 3);
    const bOffset = i * 6;
    if (
      bounds &&
      bounds.min.length === 3 &&
      bounds.max.length === 3 &&
      bounds.min.every(Number.isFinite) &&
      bounds.max.every(Number.isFinite)
    ) {
      entryBounds[bOffset + 0] = bounds.min[0];
      entryBounds[bOffset + 1] = bounds.min[1];
      entryBounds[bOffset + 2] = bounds.min[2];
      entryBounds[bOffset + 3] = bounds.max[0];
      entryBounds[bOffset + 4] = bounds.max[1];
      entryBounds[bOffset + 5] = bounds.max[2];
    } else {
      computeWorldBounds(internal.positions, internal.worldMatrix, entryBounds, bOffset);
    }
    centroids[i * 3 + 0] = 0.5 * (entryBounds[bOffset + 0] + entryBounds[bOffset + 3]);
    centroids[i * 3 + 1] = 0.5 * (entryBounds[bOffset + 1] + entryBounds[bOffset + 4]);
    centroids[i * 3 + 2] = 0.5 * (entryBounds[bOffset + 2] + entryBounds[bOffset + 5]);
  }

  if (entryCount === 0) {
    return Object.freeze({
      format: 'barocss-gpu-scene-bvh',
      version: 0,
      nodeBounds: new Float64Array(0),
      nodeLeftOrFirst: new Int32Array(0),
      nodeRightOrCount: new Int32Array(0),
      entryOrder,
      entryBounds,
      stats: Object.freeze({ entryCount: 0, nodeCount: 0, leafCount: 0, maxDepth: 0, totalTriangles: 0 }),
      _entries: Object.freeze(entries),
    });
  }

  // Maximum binary tree nodes for N entries is 2*N - 1.
  const maxNodes = Math.max(1, entryCount * 2 - 1);
  const nodeBoundsAll = new Float64Array(maxNodes * 6);
  const nodeLeftOrFirstAll = new Int32Array(maxNodes);
  const nodeRightOrCountAll = new Int32Array(maxNodes);

  // Reusable bin buffers for binned SAH evaluation.
  const binCounts = new Int32Array(SAH_BINS);
  const binMinX = new Float64Array(SAH_BINS);
  const binMinY = new Float64Array(SAH_BINS);
  const binMinZ = new Float64Array(SAH_BINS);
  const binMaxX = new Float64Array(SAH_BINS);
  const binMaxY = new Float64Array(SAH_BINS);
  const binMaxZ = new Float64Array(SAH_BINS);
  const leftArea = new Float64Array(SAH_BINS - 1);
  const leftCount = new Int32Array(SAH_BINS - 1);

  let nodeCount = 0;
  let leafCount = 0;
  let maxDepth = 0;

  const surfaceArea = (minX: number, minY: number, minZ: number, maxX: number, maxY: number, maxZ: number): number => {
    const dx = Math.max(0, maxX - minX);
    const dy = Math.max(0, maxY - minY);
    const dz = Math.max(0, maxZ - minZ);
    return 2 * (dx * dy + dy * dz + dz * dx);
  };

  function buildNode(start: number, count: number, depth: number): number {
    const nodeIndex = nodeCount++;
    if (depth > maxDepth) maxDepth = depth;

    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    let cMinX = Infinity, cMinY = Infinity, cMinZ = Infinity;
    let cMaxX = -Infinity, cMaxY = -Infinity, cMaxZ = -Infinity;

    for (let i = start; i < start + count; i++) {
      const idx = entryOrder[i];
      const b = idx * 6;
      const c = idx * 3;
      if (entryBounds[b + 0] < minX) minX = entryBounds[b + 0];
      if (entryBounds[b + 1] < minY) minY = entryBounds[b + 1];
      if (entryBounds[b + 2] < minZ) minZ = entryBounds[b + 2];
      if (entryBounds[b + 3] > maxX) maxX = entryBounds[b + 3];
      if (entryBounds[b + 4] > maxY) maxY = entryBounds[b + 4];
      if (entryBounds[b + 5] > maxZ) maxZ = entryBounds[b + 5];

      const cx = centroids[c + 0], cy = centroids[c + 1], cz = centroids[c + 2];
      if (cx < cMinX) cMinX = cx;
      if (cy < cMinY) cMinY = cy;
      if (cz < cMinZ) cMinZ = cz;
      if (cx > cMaxX) cMaxX = cx;
      if (cy > cMaxY) cMaxY = cy;
      if (cz > cMaxZ) cMaxZ = cz;
    }

    const nOffset = nodeIndex * 6;
    nodeBoundsAll[nOffset + 0] = minX;
    nodeBoundsAll[nOffset + 1] = minY;
    nodeBoundsAll[nOffset + 2] = minZ;
    nodeBoundsAll[nOffset + 3] = maxX;
    nodeBoundsAll[nOffset + 4] = maxY;
    nodeBoundsAll[nOffset + 5] = maxZ;

    if (count <= maxLeafSize) {
      nodeLeftOrFirstAll[nodeIndex] = start;
      nodeRightOrCountAll[nodeIndex] = -count;
      leafCount++;
      return nodeIndex;
    }

    // Evaluate binned SAH across all 3 axes to pick the best partition plane.
    const cMin = [cMinX, cMinY, cMinZ];
    const cMax = [cMaxX, cMaxY, cMaxZ];
    let bestAxis = -1;
    let bestSplitPos = 0;
    let bestCost = Infinity;

    for (let axis = 0; axis < 3; axis++) {
      const extent = cMax[axis] - cMin[axis];
      if (extent <= 1e-12) continue;

      binCounts.fill(0);
      for (let b = 0; b < SAH_BINS; b++) {
        binMinX[b] = Infinity; binMinY[b] = Infinity; binMinZ[b] = Infinity;
        binMaxX[b] = -Infinity; binMaxY[b] = -Infinity; binMaxZ[b] = -Infinity;
      }

      const scale = SAH_BINS / extent;
      for (let i = start; i < start + count; i++) {
        const idx = entryOrder[i];
        const bin = Math.min(SAH_BINS - 1, Math.floor((centroids[idx * 3 + axis] - cMin[axis]) * scale));
        binCounts[bin]++;
        const bo = idx * 6;
        if (entryBounds[bo + 0] < binMinX[bin]) binMinX[bin] = entryBounds[bo + 0];
        if (entryBounds[bo + 1] < binMinY[bin]) binMinY[bin] = entryBounds[bo + 1];
        if (entryBounds[bo + 2] < binMinZ[bin]) binMinZ[bin] = entryBounds[bo + 2];
        if (entryBounds[bo + 3] > binMaxX[bin]) binMaxX[bin] = entryBounds[bo + 3];
        if (entryBounds[bo + 4] > binMaxY[bin]) binMaxY[bin] = entryBounds[bo + 4];
        if (entryBounds[bo + 5] > binMaxZ[bin]) binMaxZ[bin] = entryBounds[bo + 5];
      }

      // Sweep left-to-right.
      let lMinX = Infinity, lMinY = Infinity, lMinZ = Infinity;
      let lMaxX = -Infinity, lMaxY = -Infinity, lMaxZ = -Infinity;
      let lSum = 0;
      for (let b = 0; b < SAH_BINS - 1; b++) {
        if (binCounts[b] > 0) {
          lSum += binCounts[b];
          if (binMinX[b] < lMinX) lMinX = binMinX[b];
          if (binMinY[b] < lMinY) lMinY = binMinY[b];
          if (binMinZ[b] < lMinZ) lMinZ = binMinZ[b];
          if (binMaxX[b] > lMaxX) lMaxX = binMaxX[b];
          if (binMaxY[b] > lMaxY) lMaxY = binMaxY[b];
          if (binMaxZ[b] > lMaxZ) lMaxZ = binMaxZ[b];
        }
        leftCount[b] = lSum;
        leftArea[b] = lSum > 0 ? surfaceArea(lMinX, lMinY, lMinZ, lMaxX, lMaxY, lMaxZ) : 0;
      }

      // Sweep right-to-left and evaluate SAH cost.
      let rMinX = Infinity, rMinY = Infinity, rMinZ = Infinity;
      let rMaxX = -Infinity, rMaxY = -Infinity, rMaxZ = -Infinity;
      let rSum = 0;
      for (let b = SAH_BINS - 2; b >= 0; b--) {
        const rb = b + 1;
        if (binCounts[rb] > 0) {
          rSum += binCounts[rb];
          if (binMinX[rb] < rMinX) rMinX = binMinX[rb];
          if (binMinY[rb] < rMinY) rMinY = binMinY[rb];
          if (binMinZ[rb] < rMinZ) rMinZ = binMinZ[rb];
          if (binMaxX[rb] > rMaxX) rMaxX = binMaxX[rb];
          if (binMaxY[rb] > rMaxY) rMaxY = binMaxY[rb];
          if (binMaxZ[rb] > rMaxZ) rMaxZ = binMaxZ[rb];
        }
        if (leftCount[b] === 0 || rSum === 0) continue;
        const rArea = surfaceArea(rMinX, rMinY, rMinZ, rMaxX, rMaxY, rMaxZ);
        const cost = leftCount[b] * leftArea[b] + rSum * rArea;
        if (cost < bestCost) {
          bestCost = cost;
          bestAxis = axis;
          bestSplitPos = cMin[axis] + ((b + 1) / SAH_BINS) * extent;
        }
      }
    }

    let mid = start;
    if (bestAxis >= 0) {
      let left = start;
      let right = start + count - 1;
      while (left <= right) {
        if (centroids[entryOrder[left] * 3 + bestAxis] < bestSplitPos) {
          left++;
        } else {
          const tmp = entryOrder[left];
          entryOrder[left] = entryOrder[right];
          entryOrder[right] = tmp;
          right--;
        }
      }
      mid = left;
    }

    // Fallback to even split if all centroids collapsed or partition was degenerate.
    if (mid === start || mid === start + count) {
      mid = start + (count >> 1);
    }

    const leftChild = buildNode(start, mid - start, depth + 1);
    const rightChild = buildNode(mid, start + count - mid, depth + 1);
    nodeLeftOrFirstAll[nodeIndex] = leftChild;
    nodeRightOrCountAll[nodeIndex] = rightChild;
    return nodeIndex;
  }

  buildNode(0, entryCount, 1);

  return Object.freeze({
    format: 'barocss-gpu-scene-bvh',
    version: 0,
    nodeBounds: nodeBoundsAll.subarray(0, nodeCount * 6),
    nodeLeftOrFirst: nodeLeftOrFirstAll.subarray(0, nodeCount),
    nodeRightOrCount: nodeRightOrCountAll.subarray(0, nodeCount),
    entryOrder,
    entryBounds,
    stats: Object.freeze({ entryCount, nodeCount, leafCount, maxDepth, totalTriangles }),
    _entries: Object.freeze(entries),
  });
}

function normalizeRayInput(rayInput: EngineRayV0 | SceneBvhRay): {
  origin: Vec3;
  direction: Vec3;
  near: number;
  far: number;
} {
  check(typeof rayInput === 'object' && rayInput !== null, CODE.RAY, 'Ray must be an object');
  const origin = rayInput.origin;
  const rawDir = rayInput.direction;
  check(Array.isArray(origin) && origin.length === 3 && origin.every(n => typeof n === 'number' && Number.isFinite(n)),
    CODE.RAY, 'Ray origin must be 3 finite numbers');
  check(Array.isArray(rawDir) && rawDir.length === 3 && rawDir.every(n => typeof n === 'number' && Number.isFinite(n)),
    CODE.RAY, 'Ray direction must be 3 finite numbers');
  const len = Math.hypot(rawDir[0], rawDir[1], rawDir[2]);
  check(Number.isFinite(len) && len > 0, CODE.RAY, 'Ray direction must have nonzero finite length');
  const isEngineRay = 'format' in rayInput && rayInput.format === 'barocss-gpu-engine-ray';
  if (isEngineRay) {
    check(
      rayInput.version === 0 &&
      rayInput.coordinateSystem === 'right-handed-y-up' &&
      rayInput.positionUnit === 'scene',
      CODE.RAY,
      'Only engine ray0/right-handed-y-up/scene metadata is supported',
    );
    check(Math.abs(len - 1) <= 1e-9, CODE.RAY, 'Engine ray direction must be unit length within 1e-9');
  }
  const near = rayInput.near ?? 0;
  const far = rayInput.far ?? 10000;
  check(
    typeof near === 'number' && typeof far === 'number' &&
    Number.isFinite(near) && Number.isFinite(far) &&
    near >= 0 && near <= far,
    CODE.RAY,
    'Ray clips must satisfy 0 <= near <= far',
  );
  const direction: Vec3 = [rawDir[0] / len, rawDir[1] / len, rawDir[2] / len];
  return { origin: [origin[0], origin[1], origin[2]], direction, near, far };
}

/** Ray-AABB slab test returning entry distance >= near or Infinity on miss (NaN-safe for axis-aligned rays). */
function intersectAabb(
  bounds: Float64Array,
  offset: number,
  ox: number, oy: number, oz: number,
  dx: number, dy: number, dz: number,
  invX: number, invY: number, invZ: number,
  near: number,
  maxDist: number,
): number {
  const minX = bounds[offset + 0] - AABB_EPSILON;
  const minY = bounds[offset + 1] - AABB_EPSILON;
  const minZ = bounds[offset + 2] - AABB_EPSILON;
  const maxX = bounds[offset + 3] + AABB_EPSILON;
  const maxY = bounds[offset + 4] + AABB_EPSILON;
  const maxZ = bounds[offset + 5] + AABB_EPSILON;

  let tmin = near;
  let tmax = maxDist;

  if (dx === 0) {
    if (ox < minX || ox > maxX) return Infinity;
  } else {
    const tx1 = (minX - ox) * invX;
    const tx2 = (maxX - ox) * invX;
    const tLo = tx1 < tx2 ? tx1 : tx2;
    const tHi = tx1 > tx2 ? tx1 : tx2;
    if (tLo > tmin) tmin = tLo;
    if (tHi < tmax) tmax = tHi;
    if (tmax < tmin) return Infinity;
  }

  if (dy === 0) {
    if (oy < minY || oy > maxY) return Infinity;
  } else {
    const ty1 = (minY - oy) * invY;
    const ty2 = (maxY - oy) * invY;
    const tLo = ty1 < ty2 ? ty1 : ty2;
    const tHi = ty1 > ty2 ? ty1 : ty2;
    if (tLo > tmin) tmin = tLo;
    if (tHi < tmax) tmax = tHi;
    if (tmax < tmin) return Infinity;
  }

  if (dz === 0) {
    if (oz < minZ || oz > maxZ) return Infinity;
  } else {
    const tz1 = (minZ - oz) * invZ;
    const tz2 = (maxZ - oz) * invZ;
    const tLo = tz1 < tz2 ? tz1 : tz2;
    const tHi = tz1 > tz2 ? tz1 : tz2;
    if (tLo > tmin) tmin = tLo;
    if (tHi < tmax) tmax = tHi;
    if (tmax < tmin) return Infinity;
  }

  return tmin;
}

interface PendingHit {
  entry: InternalEntry;
  triangleIndex: number;
  distance: number;
  u: number;
  v: number;
  i0: number;
  i1: number;
  i2: number;
  ax: number; ay: number; az: number;
  bx: number; by: number; bz: number;
  cx: number; cy: number; cz: number;
}

function testEntryTriangles(
  entry: InternalEntry,
  ox: number, oy: number, oz: number,
  dx: number, dy: number, dz: number,
  near: number,
  far: number,
  best: PendingHit | null,
  statsOut?: SceneBvhRaycastStats,
): PendingHit | null {
  const pos = entry.positions;
  const idx = entry.indices;
  const m = entry.worldMatrix;
  const m0 = m[0], m1 = m[1], m2 = m[2];
  const m4 = m[4], m5 = m[5], m6 = m[6];
  const m8 = m[8], m9 = m[9], m10 = m[10];
  const m12 = m[12], m13 = m[13], m14 = m[14];

  let current = best;
  const triCount = idx.length;

  for (let offset = 0; offset < triCount; offset += 3) {
    if (statsOut) statsOut.trianglesTested++;
    const i0 = idx[offset], i1 = idx[offset + 1], i2 = idx[offset + 2];

    const p0x = pos[i0 * 3], p0y = pos[i0 * 3 + 1], p0z = pos[i0 * 3 + 2];
    const ax = m0 * p0x + m4 * p0y + m8 * p0z + m12;
    const ay = m1 * p0x + m5 * p0y + m9 * p0z + m13;
    const az = m2 * p0x + m6 * p0y + m10 * p0z + m14;

    const p1x = pos[i1 * 3], p1y = pos[i1 * 3 + 1], p1z = pos[i1 * 3 + 2];
    const bx = m0 * p1x + m4 * p1y + m8 * p1z + m12;
    const by = m1 * p1x + m5 * p1y + m9 * p1z + m13;
    const bz = m2 * p1x + m6 * p1y + m10 * p1z + m14;

    const p2x = pos[i2 * 3], p2y = pos[i2 * 3 + 1], p2z = pos[i2 * 3 + 2];
    const cx = m0 * p2x + m4 * p2y + m8 * p2z + m12;
    const cy = m1 * p2x + m5 * p2y + m9 * p2z + m13;
    const cz = m2 * p2x + m6 * p2y + m10 * p2z + m14;

    const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
    const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;

    // Cross(edge1, edge2) for triangle area length (matches raycastEngineScene).
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    const areaLength = Math.hypot(nx, ny, nz);
    check(Number.isFinite(areaLength) && areaLength > 0, CODE.NUMERICAL, 'Original world triangle area is nonfinite or zero');

    // Cross(direction, edge2)
    const px = dy * e2z - dz * e2y;
    const py = dz * e2x - dx * e2z;
    const pz = dx * e2y - dy * e2x;
    const determinant = e1x * px + e1y * py + e1z * pz;
    const facing = determinant / areaLength;
    check(Number.isFinite(facing), CODE.NUMERICAL, 'Front triangle angular ratio is nonfinite');
    if (facing <= 1e-8) continue;

    const inverse = 1 / determinant;
    check(Number.isFinite(inverse), CODE.NUMERICAL, 'Triangle determinant reciprocal is nonfinite');

    const tx = ox - ax, ty = oy - ay, tz = oz - az;
    const u = (tx * px + ty * py + tz * pz) * inverse;
    const qx = ty * e1z - tz * e1y;
    const qy = tz * e1x - tx * e1z;
    const qz = tx * e1y - ty * e1x;
    const v = (dx * qx + dy * qy + dz * qz) * inverse;
    const distance = (e2x * qx + e2y * qy + e2z * qz) * inverse;
    check(
      Number.isFinite(u) && Number.isFinite(v) && Number.isFinite(distance) && Number.isFinite(u + v),
      CODE.NUMERICAL,
      'Computed triangle barycentrics or distance are nonfinite',
    );
    if (u < 0 || v < 0 || u + v > 1 || distance < near || distance > far) continue;

    const triangleIndex = offset / 3;
    if (current !== null) {
      if (distance > current.distance) continue;
      // Preserve exact authored draw/triangle tie-breaking order from raycastEngineScene.
      if (distance === current.distance) {
        if (
          entry.drawOrder > current.entry.drawOrder ||
          (entry.drawOrder === current.entry.drawOrder && triangleIndex >= current.triangleIndex)
        ) {
          continue;
        }
      }
    }

    current = {
      entry,
      triangleIndex,
      distance,
      u,
      v,
      i0, i1, i2,
      ax, ay, az,
      bx, by, bz,
      cx, cy, cz,
    };
  }

  return current;
}

function finalizeHit(hit: PendingHit, origin: Vec3, direction: Vec3): EngineRayHitV0 {
  const { entry, triangleIndex, distance, u, v, i0, i1, i2, ax, ay, az, bx, by, bz, cx, cy, cz } = hit;
  const w0 = 1 - u - v;
  const barycentric: [number, number, number] = [w0, u, v];
  const point: [number, number, number] = [
    origin[0] + distance * direction[0],
    origin[1] + distance * direction[1],
    origin[2] + distance * direction[2],
  ];
  check(barycentric.every(Number.isFinite) && point.every(Number.isFinite), CODE.NUMERICAL, 'World hit point or barycentrics are nonfinite');

  const rx = w0 * ax + u * bx + v * cx;
  const ry = w0 * ay + u * by + v * cy;
  const rz = w0 * az + u * bz + v * cz;
  check(
    Math.abs(point[0] - rx) <= 1e-7 && Math.abs(point[1] - ry) <= 1e-7 && Math.abs(point[2] - rz) <= 1e-7,
    CODE.NUMERICAL,
    'Ray/world barycentric reconstruction differs by more than 1e-7 per component',
  );

  const uv: [number, number] = entry.uvs
    ? [
        w0 * entry.uvs[i0 * 2] + u * entry.uvs[i1 * 2] + v * entry.uvs[i2 * 2],
        w0 * entry.uvs[i0 * 2 + 1] + u * entry.uvs[i1 * 2 + 1] + v * entry.uvs[i2 * 2 + 1],
      ]
    : [0, 0];
  check(uv.every(Number.isFinite), CODE.NUMERICAL, 'Original UV interpolation is nonfinite');

  const nm = entry.normalMatrix;
  const transformNormal = (vi: number): [number, number, number] => {
    const vx = entry.normals[vi * 3], vy = entry.normals[vi * 3 + 1], vz = entry.normals[vi * 3 + 2];
    const nx = nm[0] * vx + nm[3] * vy + nm[6] * vz;
    const ny = nm[1] * vx + nm[4] * vy + nm[7] * vz;
    const nz = nm[2] * vx + nm[5] * vy + nm[8] * vz;
    const nl = Math.hypot(nx, ny, nz);
    check(Number.isFinite(nl) && nl > 0, CODE.NUMERICAL, 'Interpolated world normal requires finite nonzero length');
    return [nx / nl, ny / nl, nz / nl];
  };
  const n0 = transformNormal(i0), n1 = transformNormal(i1), n2 = transformNormal(i2);
  const bxn = w0 * n0[0] + u * n1[0] + v * n2[0];
  const byn = w0 * n0[1] + u * n1[1] + v * n2[1];
  const bzn = w0 * n0[2] + u * n1[2] + v * n2[2];
  const bl = Math.hypot(bxn, byn, bzn);
  check(Number.isFinite(bl) && bl > 0, CODE.NUMERICAL, 'World vertex normal interpolation requires finite nonzero length');
  const normal: [number, number, number] = [bxn / bl, byn / bl, bzn / bl];

  Object.freeze(point);
  Object.freeze(barycentric);
  Object.freeze(uv);
  Object.freeze(normal);

  return Object.freeze({
    format: 'barocss-gpu-engine-ray-hit',
    version: 0,
    nodeId: entry.nodeId,
    geometryId: entry.geometryId,
    materialId: entry.materialId,
    triangleIndex,
    distance,
    point,
    barycentric,
    uv,
    normal,
    coordinateSystem: 'right-handed-y-up',
    positionUnit: 'scene',
  });
}

// Reusable traversal stacks (safe for synchronous JS execution; dynamically extended only if depth > 128).
const DEFAULT_STACK = new Int32Array(128);
const DEFAULT_STACK_DIST = new Float64Array(128);

/**
 * Raycast against a prebuilt `SceneBvh` using near-child-first AABB pruning.
 * Produces results identical to linear `raycastEngineScene` (including exact distance tie-breaking).
 */
export function raycastSceneBvh(
  bvh: SceneBvh,
  rayInput: EngineRayV0 | SceneBvhRay,
  statsOut?: SceneBvhRaycastStats,
): EngineRayHitV0 | null {
  check(
    typeof bvh === 'object' && bvh !== null && bvh.format === 'barocss-gpu-scene-bvh' && bvh.version === 0,
    CODE.INPUT,
    'Expected a SceneBvh produced by buildSceneBvh',
  );
  const { origin, direction, near, far } = normalizeRayInput(rayInput);

  if (statsOut) {
    statsOut.nodesVisited = 0;
    statsOut.aabbsTested = 0;
    statsOut.entriesTested = 0;
    statsOut.trianglesTested = 0;
  }

  if (bvh.stats.nodeCount === 0) return null;

  const ox = origin[0], oy = origin[1], oz = origin[2];
  const dx = direction[0], dy = direction[1], dz = direction[2];
  const invX = dx !== 0 ? 1 / dx : (dx === 0 ? Infinity : -Infinity);
  const invY = dy !== 0 ? 1 / dy : (dy === 0 ? Infinity : -Infinity);
  const invZ = dz !== 0 ? 1 / dz : (dz === 0 ? Infinity : -Infinity);

  const nodeBounds = bvh.nodeBounds;
  const leftOrFirst = bvh.nodeLeftOrFirst;
  const rightOrCount = bvh.nodeRightOrCount;
  const entryOrder = bvh.entryOrder;
  const entryBounds = bvh.entryBounds;
  const entries = bvh._entries;

  if (statsOut) statsOut.aabbsTested++;
  const rootT = intersectAabb(nodeBounds, 0, ox, oy, oz, dx, dy, dz, invX, invY, invZ, near, far);
  if (rootT === Infinity) {
    return null;
  }

  const needStack = bvh.stats.maxDepth + 2;
  const stack = needStack <= DEFAULT_STACK.length ? DEFAULT_STACK : new Int32Array(needStack);
  const stackDist = needStack <= DEFAULT_STACK_DIST.length ? DEFAULT_STACK_DIST : new Float64Array(needStack);
  let stackTop = 0;
  stack[stackTop] = 0;
  stackDist[stackTop++] = rootT;

  let best: PendingHit | null = null;
  let maxDist = far;

  while (stackTop > 0) {
    const nodeIndex = stack[--stackTop];
    const nodeT = stackDist[stackTop];
    // Prune previously queued far subtrees once a nearer hit has tightened maxDist (preserving exact distance ties).
    if (nodeT > maxDist + AABB_EPSILON) continue;
    if (statsOut) statsOut.nodesVisited++;

    const rc = rightOrCount[nodeIndex];
    if (rc < 0) {
      const start = leftOrFirst[nodeIndex];
      const count = -rc;
      for (let i = start; i < start + count; i++) {
        const entryIdx = entryOrder[i];
        if (statsOut) statsOut.aabbsTested++;
        const entryHitT = intersectAabb(entryBounds, entryIdx * 6, ox, oy, oz, dx, dy, dz, invX, invY, invZ, near, maxDist);
        if (entryHitT === Infinity) continue;
        if (statsOut) statsOut.entriesTested++;
        const next = testEntryTriangles(entries[entryIdx], ox, oy, oz, dx, dy, dz, near, maxDist, best, statsOut);
        if (next !== best) {
          best = next;
          if (best !== null) maxDist = best.distance;
        }
      }
    } else {
      const leftChild = leftOrFirst[nodeIndex];
      const rightChild = rc;
      if (statsOut) statsOut.aabbsTested += 2;
      const tLeft = intersectAabb(nodeBounds, leftChild * 6, ox, oy, oz, dx, dy, dz, invX, invY, invZ, near, maxDist);
      const tRight = intersectAabb(nodeBounds, rightChild * 6, ox, oy, oz, dx, dy, dz, invX, invY, invZ, near, maxDist);

      // Push farther child first so the nearer child is popped and tested first.
      if (tLeft !== Infinity && tRight !== Infinity) {
        if (tLeft <= tRight) {
          stack[stackTop] = rightChild;
          stackDist[stackTop++] = tRight;
          stack[stackTop] = leftChild;
          stackDist[stackTop++] = tLeft;
        } else {
          stack[stackTop] = leftChild;
          stackDist[stackTop++] = tLeft;
          stack[stackTop] = rightChild;
          stackDist[stackTop++] = tRight;
        }
      } else if (tLeft !== Infinity) {
        stack[stackTop] = leftChild;
        stackDist[stackTop++] = tLeft;
      } else if (tRight !== Infinity) {
        stack[stackTop] = rightChild;
        stackDist[stackTop++] = tRight;
      }
    }
  }

  return best ? finalizeHit(best, origin, direction) : null;
}

/** Linear scan reference over `SceneBvh._entries` (useful for parity checks and benchmarks on >32-mesh scenes). */
export function raycastSceneBvhLinear(
  bvh: SceneBvh,
  rayInput: EngineRayV0 | SceneBvhRay,
): EngineRayHitV0 | null {
  check(
    typeof bvh === 'object' && bvh !== null && bvh.format === 'barocss-gpu-scene-bvh' && bvh.version === 0,
    CODE.INPUT,
    'Expected a SceneBvh produced by buildSceneBvh',
  );
  const { origin, direction, near, far } = normalizeRayInput(rayInput);
  let best: PendingHit | null = null;
  let maxDist = far;
  for (let i = 0; i < bvh._entries.length; i++) {
    const next = testEntryTriangles(
      bvh._entries[i],
      origin[0], origin[1], origin[2],
      direction[0], direction[1], direction[2],
      near,
      maxDist,
      best,
    );
    if (next !== best) {
      best = next;
      if (best !== null) maxDist = best.distance;
    }
  }
  return best ? finalizeHit(best, origin, direction) : null;
}
