// #1570: 10,000+ Part Large Assembly Out-of-Core Streaming, SAH-BVH HLOD Cut & LRU Cache Engine
// - SAH-binned flat BVH with hierarchical HLOD cluster proxies over 10,000+ instanced CAD parts
// - 6-plane frustum culling, sub-pixel culling & Screen-Space Error (SSE) HLOD / LOD0-LOD3 selection
// - Instanced draw-batch grouping by (definitionId, lodLevel) to minimize GPU draw calls
// - Memory-budgeted Out-of-Core LRU streaming cache with coarse-LOD fallback & pinned active parts
// - O(log N) BVH raycast picking and 3D section-box spatial queries

export type StreamVec3 = readonly [number, number, number];
type Vec3 = StreamVec3;

function sub3(a: Vec3, b: Vec3): [number, number, number] {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function dot3(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross3(a: Vec3, b: Vec3): [number, number, number] {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function norm3(v: Vec3, fallback: Vec3 = [0, 0, 1], eps = 1e-12): [number, number, number] {
  const l = Math.hypot(v[0], v[1], v[2]);
  return l > eps ? [v[0] / l, v[1] / l, v[2] / l] : [fallback[0], fallback[1], fallback[2]];
}
/** Axis-aligned bounding box [minX, minY, minZ, maxX, maxY, maxZ] in mm. */
export type StreamAabb3 = readonly [number, number, number, number, number, number];

export type LodLevel = 0 | 1 | 2 | 3;

export interface StreamingPartDefinition {
  readonly definitionId: string;
  /** Local bounding box [minX, minY, minZ, maxX, maxY, maxZ] in mm. */
  readonly localBounds?: StreamAabb3;
  /** Base LOD0 triangle count. */
  readonly lod0Triangles: number;
  /** Base LOD0 GPU/RAM memory size in bytes. */
  readonly lod0Bytes: number;
  /** Optional explicit per-LOD byte sizes [lod0, lod1, lod2, lod3]; auto-estimated if omitted. */
  readonly lodBytes?: readonly [number, number, number, number];
  /** Optional explicit per-LOD triangle counts [lod0, lod1, lod2, lod3]; auto-estimated if omitted. */
  readonly lodTriangles?: readonly [number, number, number, number];
}

export interface StreamingInstanceSpec {
  readonly instanceId: string;
  readonly definitionId: string;
  /** World-space bounding box [minX, minY, minZ, maxX, maxY, maxZ] in mm. */
  readonly bounds: StreamAabb3;
  /** Optional 4x4 row-major world transform matrix. */
  readonly transform4x4?: readonly number[];
  /** Optional semantic part category (e.g. 'structural', 'fastener', 'enclosure'). */
  readonly category?: string;
}

export interface HlodBuildOptions {
  /** Maximum instances per BVH leaf (default: 8). */
  readonly maxLeafSize?: number;
  /** Number of SAH histogram bins per axis (default: 12). */
  readonly sahBins?: number;
  /** Proxy simplification ratio for internal HLOD cluster nodes (default: 0.08). */
  readonly hlodSimplificationRatio?: number;
}

export interface HlodClusterProxy {
  readonly proxyId: string;
  readonly instanceCount: number;
  readonly proxyTriangles: number;
  readonly proxyBytes: number;
  /** Geometric Hausdorff error bound in mm when substituting this cluster proxy for its children. */
  readonly geometricErrorMM: number;
}

export interface AssemblyHlodNode {
  readonly nodeId: number;
  readonly bounds: StreamAabb3;
  readonly centroid: StreamVec3;
  readonly boundingRadiusMM: number;
  readonly depth: number;
  readonly isLeaf: boolean;
  readonly leftChild: number;
  readonly rightChild: number;
  /** Range into `tree.orderedInstanceIndices` for leaf nodes (and subtree span for internal nodes). */
  readonly instanceStart: number;
  readonly instanceCount: number;
  readonly hlodProxy: HlodClusterProxy;
}

export interface AssemblyHlodTree {
  readonly instances: readonly StreamingInstanceSpec[];
  readonly definitions: ReadonlyMap<string, ResolvedPartDefinition>;
  /** Permutation of indices into `instances`, grouped contiguously per BVH subtree. */
  readonly orderedInstanceIndices: Int32Array;
  readonly nodes: readonly AssemblyHlodNode[];
  readonly totalBounds: StreamAabb3;
  readonly stats: {
    readonly instanceCount: number;
    readonly uniqueDefinitionCount: number;
    readonly instancingRatio: number;
    readonly nodeCount: number;
    readonly leafCount: number;
    readonly maxDepth: number;
    readonly totalLod0Triangles: number;
    readonly totalLod0Bytes: number;
  };
}

export interface ResolvedPartDefinition {
  readonly definitionId: string;
  readonly lodTriangles: readonly [number, number, number, number];
  readonly lodBytes: readonly [number, number, number, number];
}

export interface StreamingCameraState {
  readonly eye: StreamVec3;
  readonly target: StreamVec3;
  readonly up?: StreamVec3;
  /** Vertical field of view in degrees (default: 45°). */
  readonly fovYDeg?: number;
  /** Viewport aspect ratio width / height (default: 16 / 9). */
  readonly aspect?: number;
  /** Near clip plane distance in mm (default: 1.0). */
  readonly near?: number;
  /** Far clip plane distance in mm (default: 1_000_000). */
  readonly far?: number;
  /** Viewport height in pixels (default: 1080). */
  readonly viewportHeightPx?: number;
}

export interface StreamingFrameOptions {
  /** Collapse an internal BVH subtree into its HLOD cluster proxy when projected error <= this pixel threshold (default: 3.5 px). */
  readonly hlodPixelErrorThreshold?: number;
  /** Cull individual instances whose projected screen diameter is below this pixel size (default: 1.5 px). */
  readonly minInstancePixels?: number;
  /** Pixel thresholds for discrete part LODs [lod0MinPx, lod1MinPx, lod2MinPx] (default: [140, 48, 14]). */
  readonly lodPixelThresholds?: readonly [number, number, number];
  /** Enable HLOD cluster collapsing for distant sub-assemblies (default: true). */
  readonly enableHlodClusters?: boolean;
  /** Optional triangle budget per frame; if exceeded, automatically raises HLOD/LOD thresholds cleanly. */
  readonly maxFrameTriangles?: number;
}

export interface VisibleInstanceEntry {
  readonly instanceIndex: number;
  readonly instanceId: string;
  readonly definitionId: string;
  readonly lodLevel: LodLevel;
  readonly distanceMM: number;
  readonly projectedPixels: number;
  readonly triangles: number;
  readonly bytes: number;
}

export interface VisibleHlodClusterEntry {
  readonly nodeId: number;
  readonly proxyId: string;
  readonly instanceCount: number;
  readonly distanceMM: number;
  readonly projectedErrorPx: number;
  readonly proxyTriangles: number;
  readonly proxyBytes: number;
}

export interface InstancedDrawBatch {
  readonly definitionId: string;
  readonly lodLevel: LodLevel;
  readonly instanceIndices: readonly number[];
  readonly instanceCount: number;
  readonly trianglesPerInstance: number;
  readonly totalTriangles: number;
  readonly definitionBytes: number;
}

export interface StreamingFrameResult {
  readonly visibleInstances: readonly VisibleInstanceEntry[];
  readonly hlodClusters: readonly VisibleHlodClusterEntry[];
  readonly drawBatches: readonly InstancedDrawBatch[];
  readonly stats: {
    readonly totalInstances: number;
    readonly frustumCulledInstances: number;
    readonly subPixelCulledInstances: number;
    readonly hlodCollapsedInstances: number;
    readonly renderedIndividualInstances: number;
    readonly drawCallCount: number;
    readonly renderedTriangles: number;
    readonly totalLod0Triangles: number;
    readonly triangleReductionRatio: number;
  };
}

export interface StreamingChunkRequest {
  readonly chunkKey: string;
  readonly kind: 'definition' | 'hlod-proxy';
  readonly definitionId: string;
  readonly lodLevel: LodLevel;
  readonly priority: number;
  readonly estimatedBytes: number;
  readonly estimatedTriangles: number;
  readonly fallbackLodLevel: LodLevel | null;
}

export interface StreamingCacheOptions {
  /** Maximum resident geometry memory budget in bytes (default: 256 MiB). Nonnegative safe integer. */
  readonly memoryBudgetBytes?: number;
  /** Maximum new chunk load requests scheduled per frame (default: 16). */
  readonly maxRequestsPerFrame?: number;
}

export interface StreamingStepPlan {
  readonly frameIndex: number;
  readonly residentHitCount: number;
  readonly fallbackRenderCount: number;
  readonly missingCount: number;
  readonly requestsToLoad: readonly StreamingChunkRequest[];
  readonly evictedChunkKeys: readonly string[];
  readonly cacheUsedBytes: number;
  readonly cacheBudgetBytes: number;
}

export interface StreamingCacheStats {
  readonly usedBytes: number;
  readonly budgetBytes: number;
  readonly utilization: number;
  readonly residentChunkCount: number;
  readonly pinnedDefinitionCount: number;
  readonly totalHits: number;
  readonly totalMisses: number;
  readonly hitRate: number;
  readonly evictionCount: number;
}

export interface AssemblyRaycastHit {
  readonly instanceIndex: number;
  readonly instanceId: string;
  readonly definitionId: string;
  readonly tEnter: number;
  readonly tExit: number;
  readonly distanceMM: number;
}

// ---- Math & Geometry Helpers (vector ops imported from ../core/vec3.js) ----

function aabbSurfaceArea(b: StreamAabb3): number {
  const dx = Math.max(0, b[3] - b[0]);
  const dy = Math.max(0, b[4] - b[1]);
  const dz = Math.max(0, b[5] - b[2]);
  return 2 * (dx * dy + dy * dz + dz * dx);
}

function aabbCentroid(b: StreamAabb3): [number, number, number] {
  return [0.5 * (b[0] + b[3]), 0.5 * (b[1] + b[4]), 0.5 * (b[2] + b[5])];
}

function aabbRadius(b: StreamAabb3): number {
  return 0.5 * Math.hypot(b[3] - b[0], b[4] - b[1], b[5] - b[2]);
}

function emptyAabb(): [number, number, number, number, number, number] {
  return [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
}

function growAabb(dst: [number, number, number, number, number, number], src: StreamAabb3): void {
  if (src[0] < dst[0]) dst[0] = src[0];
  if (src[1] < dst[1]) dst[1] = src[1];
  if (src[2] < dst[2]) dst[2] = src[2];
  if (src[3] > dst[3]) dst[3] = src[3];
  if (src[4] > dst[4]) dst[4] = src[4];
  if (src[5] > dst[5]) dst[5] = src[5];
}

function aabbsOverlap(a: StreamAabb3, b: StreamAabb3): boolean {
  return (
    a[0] <= b[3] && a[3] >= b[0] &&
    a[1] <= b[4] && a[4] >= b[1] &&
    a[2] <= b[5] && a[5] >= b[2]
  );
}

const MIN_SAH_BINS = 2;
const MAX_SAH_BINS = 64;

function assertFiniteAabb(bounds: StreamAabb3, label: string): void {
  if (
    !Array.isArray(bounds)
    || bounds.length !== 6
    || !Number.isFinite(bounds[0])
    || !Number.isFinite(bounds[1])
    || !Number.isFinite(bounds[2])
    || !Number.isFinite(bounds[3])
    || !Number.isFinite(bounds[4])
    || !Number.isFinite(bounds[5])
    || bounds[0] > bounds[3]
    || bounds[1] > bounds[4]
    || bounds[2] > bounds[5]
  ) {
    throw new RangeError(`${label} must be a finite [minX, minY, minZ, maxX, maxY, maxZ] AABB with min <= max`);
  }
}

function assertFiniteVec3(vec: StreamVec3, label: string): void {
  if (
    !Array.isArray(vec)
    || vec.length !== 3
    || !Number.isFinite(vec[0])
    || !Number.isFinite(vec[1])
    || !Number.isFinite(vec[2])
  ) {
    throw new RangeError(`${label} must be a finite [x, y, z] vector`);
  }
}

function resolveDefinition(def: StreamingPartDefinition): ResolvedPartDefinition {
  if (!Number.isFinite(def.lod0Triangles) || def.lod0Triangles < 0) {
    throw new RangeError(
      `Definition "${def.definitionId}" lod0Triangles must be a non-negative finite number (got ${def.lod0Triangles})`,
    );
  }
  if (!Number.isFinite(def.lod0Bytes) || def.lod0Bytes < 0) {
    throw new RangeError(
      `Definition "${def.definitionId}" lod0Bytes must be a non-negative finite number (got ${def.lod0Bytes})`,
    );
  }
  if (def.localBounds !== undefined) {
    assertFiniteAabb(def.localBounds, `Definition "${def.definitionId}" localBounds`);
  }
  if (def.lodTriangles !== undefined) {
    if (
      def.lodTriangles.length !== 4
      || !def.lodTriangles.every(v => Number.isFinite(v) && v >= 0)
    ) {
      throw new RangeError(
        `Definition "${def.definitionId}" lodTriangles must contain 4 non-negative finite numbers`,
      );
    }
  }
  if (def.lodBytes !== undefined) {
    if (
      def.lodBytes.length !== 4
      || !def.lodBytes.every(v => Number.isFinite(v) && v >= 0)
    ) {
      throw new RangeError(
        `Definition "${def.definitionId}" lodBytes must contain 4 non-negative finite numbers`,
      );
    }
  }
  const t0 = Math.max(12, Math.floor(def.lod0Triangles));
  const b0 = Math.max(256, Math.floor(def.lod0Bytes));
  const lodTriangles: [number, number, number, number] = def.lodTriangles
    ? [def.lodTriangles[0], def.lodTriangles[1], def.lodTriangles[2], def.lodTriangles[3]]
    : [t0, Math.max(12, Math.round(t0 * 0.25)), Math.max(12, Math.round(t0 * 0.06)), 12];
  const lodBytes: [number, number, number, number] = def.lodBytes
    ? [def.lodBytes[0], def.lodBytes[1], def.lodBytes[2], def.lodBytes[3]]
    : [b0, Math.max(256, Math.round(b0 * 0.28)), Math.max(256, Math.round(b0 * 0.08)), 256];
  return { definitionId: def.definitionId, lodTriangles, lodBytes };
}

// ---- 1. SAH-Binned BVH & HLOD Tree Builder ----

/**
 * Builds a flat SAH-binned BVH with hierarchical HLOD cluster proxies over 10,000+
 * instanced CAD parts in O(N log N) time.
 */
export function buildAssemblyHlodTree(
  definitions: readonly StreamingPartDefinition[],
  instances: readonly StreamingInstanceSpec[],
  options: HlodBuildOptions = {},
): AssemblyHlodTree {
  const rawMaxLeafSize = options.maxLeafSize ?? 8;
  if (!Number.isSafeInteger(rawMaxLeafSize) || rawMaxLeafSize < 1) {
    throw new RangeError(`maxLeafSize must be a positive safe integer (got ${rawMaxLeafSize})`);
  }
  const rawSahBins = options.sahBins ?? 12;
  if (!Number.isSafeInteger(rawSahBins) || rawSahBins < MIN_SAH_BINS || rawSahBins > MAX_SAH_BINS) {
    throw new RangeError(
      `sahBins must be a finite integer in [${MIN_SAH_BINS}, ${MAX_SAH_BINS}] (got ${rawSahBins})`,
    );
  }
  const rawHlodRatio = options.hlodSimplificationRatio ?? 0.08;
  if (!Number.isFinite(rawHlodRatio) || rawHlodRatio <= 0 || rawHlodRatio > 1) {
    throw new RangeError(
      `hlodSimplificationRatio must be a finite number in (0, 1] (got ${rawHlodRatio})`,
    );
  }
  const maxLeafSize = rawMaxLeafSize;
  const sahBins = rawSahBins;
  const hlodRatio = Math.max(0.01, Math.min(0.5, rawHlodRatio));

  const defMap = new Map<string, ResolvedPartDefinition>();
  for (const d of definitions) {
    defMap.set(d.definitionId, resolveDefinition(d));
  }

  const fallbackDef: ResolvedPartDefinition = {
    definitionId: '__default__',
    lodTriangles: [240, 60, 16, 12],
    lodBytes: [8192, 2048, 512, 256],
  };

  const n = instances.length;
  const ordered = new Int32Array(n);
  const centroids = new Float64Array(n * 3);
  const uniqueDefs = new Set<string>();
  let totalLod0Triangles = 0;
  let totalLod0Bytes = 0;

  for (let i = 0; i < n; i++) {
    ordered[i] = i;
    const inst = instances[i];
    const b = inst.bounds;
    assertFiniteAabb(b, `Instance "${inst.instanceId}" bounds`);
    centroids[i * 3] = 0.5 * (b[0] + b[3]);
    centroids[i * 3 + 1] = 0.5 * (b[1] + b[4]);
    centroids[i * 3 + 2] = 0.5 * (b[2] + b[5]);
    uniqueDefs.add(inst.definitionId);
    const def = defMap.get(inst.definitionId) ?? fallbackDef;
    totalLod0Triangles += def.lodTriangles[0];
    totalLod0Bytes += def.lodBytes[0];
  }

  if (n === 0) {
    const emptyBounds: StreamAabb3 = [0, 0, 0, 0, 0, 0];
    return {
      instances,
      definitions: defMap,
      orderedInstanceIndices: ordered,
      nodes: [],
      totalBounds: emptyBounds,
      stats: {
        instanceCount: 0,
        uniqueDefinitionCount: 0,
        instancingRatio: 1,
        nodeCount: 0,
        leafCount: 0,
        maxDepth: 0,
        totalLod0Triangles: 0,
        totalLod0Bytes: 0,
      },
    };
  }

  const nodes: AssemblyHlodNode[] = [];
  let leafCount = 0;
  let maxDepth = 0;

  // Reusable SAH bin buffers (zero GC pressure on 10,000+ part builds)
  const binCounts = new Int32Array(sahBins);
  const binBounds = new Float64Array(sahBins * 6);
  const leftArea = new Float64Array(sahBins - 1);
  const leftCount = new Int32Array(sahBins - 1);

  const buildNode = (start: number, count: number, depth: number): number => {
    const nodeId = nodes.length;
    if (depth > maxDepth) maxDepth = depth;

    const bounds = emptyAabb();
    const cBounds = emptyAabb();
    let subTris = 0;
    let subBytes = 0;
    let maxChildRadius = 0;

    for (let i = start; i < start + count; i++) {
      const idx = ordered[i];
      const inst = instances[idx];
      const b = inst.bounds;
      growAabb(bounds, b);
      const r = aabbRadius(b);
      if (r > maxChildRadius) maxChildRadius = r;
      const cx = centroids[idx * 3];
      const cy = centroids[idx * 3 + 1];
      const cz = centroids[idx * 3 + 2];
      if (cx < cBounds[0]) cBounds[0] = cx;
      if (cy < cBounds[1]) cBounds[1] = cy;
      if (cz < cBounds[2]) cBounds[2] = cz;
      if (cx > cBounds[3]) cBounds[3] = cx;
      if (cy > cBounds[4]) cBounds[4] = cy;
      if (cz > cBounds[5]) cBounds[5] = cz;

      const def = defMap.get(inst.definitionId) ?? fallbackDef;
      subTris += def.lodTriangles[0];
      subBytes += def.lodBytes[0];
    }

    const radius = aabbRadius(bounds);
    const centroid = aabbCentroid(bounds);
    // Cluster proxy triangles scale sub-linearly with instance count, capped for fast HLOD draw
    const proxyTriangles = Math.max(24, Math.min(4096, Math.round(subTris * hlodRatio)));
    const proxyBytes = Math.max(1024, Math.min(262_144, Math.round(subBytes * hlodRatio)));
    // Geometric error of substituting cluster proxy: proportional to cluster radius & child scale
    const geometricErrorMM = Math.max(maxChildRadius * 0.35, radius * 0.08);

    const hlodProxy: HlodClusterProxy = {
      proxyId: `hlod_n${nodeId}`,
      instanceCount: count,
      proxyTriangles,
      proxyBytes,
      geometricErrorMM,
    };

    // Reserve slot before recursing
    const placeholder: AssemblyHlodNode = {
      nodeId,
      bounds,
      centroid,
      boundingRadiusMM: radius,
      depth,
      isLeaf: true,
      leftChild: -1,
      rightChild: -1,
      instanceStart: start,
      instanceCount: count,
      hlodProxy,
    };
    nodes.push(placeholder);

    if (count <= maxLeafSize || depth >= 32) {
      leafCount++;
      return nodeId;
    }

    // Evaluate SAH split across all 3 axes
    const parentArea = Math.max(1e-12, aabbSurfaceArea(bounds));
    let bestAxis = -1;
    let bestSplitCoord = 0;
    let bestCost = count; // Leaf cost baseline

    for (let axis = 0; axis < 3; axis++) {
      const cMin = cBounds[axis];
      const cMax = cBounds[axis + 3];
      const span = cMax - cMin;
      if (span <= 1e-9) continue;

      binCounts.fill(0);
      for (let b = 0; b < sahBins; b++) {
        const o = b * 6;
        binBounds[o] = Infinity;
        binBounds[o + 1] = Infinity;
        binBounds[o + 2] = Infinity;
        binBounds[o + 3] = -Infinity;
        binBounds[o + 4] = -Infinity;
        binBounds[o + 5] = -Infinity;
      }

      const scale = sahBins / span;
      for (let i = start; i < start + count; i++) {
        const idx = ordered[i];
        const c = centroids[idx * 3 + axis];
        const bi = Math.min(sahBins - 1, Math.max(0, Math.floor((c - cMin) * scale)));
        binCounts[bi]++;
        const b = instances[idx].bounds;
        const o = bi * 6;
        if (b[0] < binBounds[o]) binBounds[o] = b[0];
        if (b[1] < binBounds[o + 1]) binBounds[o + 1] = b[1];
        if (b[2] < binBounds[o + 2]) binBounds[o + 2] = b[2];
        if (b[3] > binBounds[o + 3]) binBounds[o + 3] = b[3];
        if (b[4] > binBounds[o + 4]) binBounds[o + 4] = b[4];
        if (b[5] > binBounds[o + 5]) binBounds[o + 5] = b[5];
      }

      // Left-to-right prefix sweep
      const lBox = emptyAabb();
      let lCnt = 0;
      for (let b = 0; b < sahBins - 1; b++) {
        if (binCounts[b] > 0) {
          const o = b * 6;
          growAabb(lBox, [
            binBounds[o], binBounds[o + 1], binBounds[o + 2],
            binBounds[o + 3], binBounds[o + 4], binBounds[o + 5],
          ]);
          lCnt += binCounts[b];
        }
        leftCount[b] = lCnt;
        leftArea[b] = lCnt > 0 ? aabbSurfaceArea(lBox) : 0;
      }

      // Right-to-left suffix sweep
      const rBox = emptyAabb();
      let rCnt = 0;
      for (let b = sahBins - 1; b > 0; b--) {
        if (binCounts[b] > 0) {
          const o = b * 6;
          growAabb(rBox, [
            binBounds[o], binBounds[o + 1], binBounds[o + 2],
            binBounds[o + 3], binBounds[o + 4], binBounds[o + 5],
          ]);
          rCnt += binCounts[b];
        }
        const splitIdx = b - 1;
        const lc = leftCount[splitIdx];
        if (lc === 0 || rCnt === 0) continue;
        const rArea = aabbSurfaceArea(rBox);
        const cost = 0.5 + (lc * leftArea[splitIdx] + rCnt * rArea) / parentArea;
        if (cost < bestCost) {
          bestCost = cost;
          bestAxis = axis;
          bestSplitCoord = cMin + ((splitIdx + 1) * span) / sahBins;
        }
      }
    }

    // Partition in-place
    let mid = start;
    if (bestAxis >= 0) {
      let i = start;
      let j = start + count - 1;
      while (i <= j) {
        if (centroids[ordered[i] * 3 + bestAxis] < bestSplitCoord) {
          i++;
        } else {
          const tmp = ordered[i];
          ordered[i] = ordered[j];
          ordered[j] = tmp;
          j--;
        }
      }
      mid = i;
    }

    // Fallback median split if SAH degenerated (e.g. overlapping identical centroids)
    if (mid === start || mid === start + count) {
      mid = start + (count >> 1);
    }

    const leftChild = buildNode(start, mid - start, depth + 1);
    const rightChild = buildNode(mid, start + count - mid, depth + 1);

    nodes[nodeId] = {
      ...placeholder,
      isLeaf: false,
      leftChild,
      rightChild,
    };
    return nodeId;
  };

  buildNode(0, n, 0);

  return {
    instances,
    definitions: defMap,
    orderedInstanceIndices: ordered,
    nodes,
    totalBounds: nodes[0].bounds,
    stats: {
      instanceCount: n,
      uniqueDefinitionCount: uniqueDefs.size,
      instancingRatio: uniqueDefs.size > 0 ? n / uniqueDefs.size : 1,
      nodeCount: nodes.length,
      leafCount,
      maxDepth,
      totalLod0Triangles,
      totalLod0Bytes,
    },
  };
}

// ---- 2. Frustum Culling, Screen-Space Error HLOD Cut & Instanced Batching ----

interface FrustumPlane {
  readonly nx: number;
  readonly ny: number;
  readonly nz: number;
  readonly d: number; // plane equation: n · p + d >= 0 is inside
}

function buildCameraFrustum(cam: StreamingCameraState): {
  readonly planes: readonly FrustumPlane[];
  readonly eye: StreamVec3;
  readonly forward: StreamVec3;
  readonly near: number;
  readonly sseScale: number;
} {
  assertFiniteVec3(cam.eye, 'camera.eye');
  assertFiniteVec3(cam.target, 'camera.target');
  const eye = cam.eye;
  const viewVec = sub3(cam.target, eye);
  if (Math.hypot(viewVec[0], viewVec[1], viewVec[2]) <= 1e-12) {
    throw new RangeError('StreamingCameraState requires distinct finite eye and target positions');
  }
  const forward = norm3(viewVec);

  const upHint = cam.up ?? [0, 0, 1];
  assertFiniteVec3(upHint, 'camera.up');
  if (Math.hypot(upHint[0], upHint[1], upHint[2]) <= 1e-12) {
    throw new RangeError('StreamingCameraState camera.up must be a non-zero finite vector');
  }
  const fallbackUp: StreamVec3 = Math.abs(forward[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const rightRaw = cross3(forward, upHint);
  const right = Math.hypot(rightRaw[0], rightRaw[1], rightRaw[2]) > 1e-6
    ? norm3(rightRaw)
    : norm3(cross3(forward, fallbackUp));
  const up = norm3(cross3(right, forward));

  const fovYDeg = cam.fovYDeg ?? 45;
  if (!Number.isFinite(fovYDeg) || fovYDeg <= 0 || fovYDeg >= 180) {
    throw new RangeError(`camera.fovYDeg must be a finite angle in (0, 180) degrees (got ${fovYDeg})`);
  }
  const rawAspect = cam.aspect ?? 16 / 9;
  if (!Number.isFinite(rawAspect) || rawAspect <= 0) {
    throw new RangeError(`camera.aspect must be a positive finite number (got ${rawAspect})`);
  }
  const rawNear = cam.near ?? 1.0;
  if (!Number.isFinite(rawNear) || rawNear <= 0) {
    throw new RangeError(`camera.near must be a positive finite number (got ${rawNear})`);
  }
  const rawFar = cam.far ?? Math.max(rawNear + 1, 1_000_000);
  if (!Number.isFinite(rawFar) || rawFar <= rawNear) {
    throw new RangeError(`camera.far (${rawFar}) must be finite and greater than camera.near (${rawNear})`);
  }
  const rawVpH = cam.viewportHeightPx ?? 1080;
  if (!Number.isFinite(rawVpH) || rawVpH <= 0) {
    throw new RangeError(`camera.viewportHeightPx must be a positive finite number (got ${rawVpH})`);
  }

  const fovYRad = (fovYDeg * Math.PI) / 180;
  const aspect = rawAspect;
  const near = rawNear;
  const far = rawFar;
  const vpH = rawVpH;

  const halfTanV = Math.tan(fovYRad * 0.5);
  const halfTanH = halfTanV * aspect;

  const makePlane = (nRaw: StreamVec3, pt: StreamVec3): FrustumPlane => {
    const n = norm3(nRaw);
    return { nx: n[0], ny: n[1], nz: n[2], d: -dot3(n, pt) };
  };

  const nearCenter: StreamVec3 = [
    eye[0] + forward[0] * near,
    eye[1] + forward[1] * near,
    eye[2] + forward[2] * near,
  ];
  const farCenter: StreamVec3 = [
    eye[0] + forward[0] * far,
    eye[1] + forward[1] * far,
    eye[2] + forward[2] * far,
  ];

  // Inward-pointing normals for all 6 frustum planes
  const leftN: StreamVec3 = [
    right[0] + forward[0] * halfTanH,
    right[1] + forward[1] * halfTanH,
    right[2] + forward[2] * halfTanH,
  ];
  const rightN: StreamVec3 = [
    -right[0] + forward[0] * halfTanH,
    -right[1] + forward[1] * halfTanH,
    -right[2] + forward[2] * halfTanH,
  ];
  const bottomN: StreamVec3 = [
    up[0] + forward[0] * halfTanV,
    up[1] + forward[1] * halfTanV,
    up[2] + forward[2] * halfTanV,
  ];
  const topN: StreamVec3 = [
    -up[0] + forward[0] * halfTanV,
    -up[1] + forward[1] * halfTanV,
    -up[2] + forward[2] * halfTanV,
  ];

  const planes: FrustumPlane[] = [
    makePlane(forward, nearCenter),
    makePlane([-forward[0], -forward[1], -forward[2]], farCenter),
    makePlane(leftN, eye),
    makePlane(rightN, eye),
    makePlane(bottomN, eye),
    makePlane(topN, eye),
  ];

  // Screen-space projection multiplier: projectedPixels = worldSize * sseScale / distance
  const sseScale = vpH / (2 * Math.max(1e-6, halfTanV));
  return { planes, eye, forward, near, sseScale };
}

/** Returns -1 if completely outside frustum, 0 if intersecting, +1 if completely inside. */
function classifyAabbFrustum(b: StreamAabb3, planes: readonly FrustumPlane[]): -1 | 0 | 1 {
  let allInside = true;
  for (let i = 0; i < planes.length; i++) {
    const p = planes[i];
    const px = p.nx >= 0 ? b[3] : b[0];
    const py = p.ny >= 0 ? b[4] : b[1];
    const pz = p.nz >= 0 ? b[5] : b[2];
    if (p.nx * px + p.ny * py + p.nz * pz + p.d < 0) return -1;

    const nx = p.nx >= 0 ? b[0] : b[3];
    const ny = p.ny >= 0 ? b[1] : b[4];
    const nz = p.nz >= 0 ? b[2] : b[5];
    if (p.nx * nx + p.ny * ny + p.nz * nz + p.d < 0) allInside = false;
  }
  return allInside ? 1 : 0;
}

function pointToAabbDistance(p: StreamVec3, b: StreamAabb3): number {
  const dx = p[0] < b[0] ? b[0] - p[0] : p[0] > b[3] ? p[0] - b[3] : 0;
  const dy = p[1] < b[1] ? b[1] - p[1] : p[1] > b[4] ? p[1] - b[4] : 0;
  const dz = p[2] < b[2] ? b[2] - p[2] : p[2] > b[5] ? p[2] - b[5] : 0;
  return Math.hypot(dx, dy, dz);
}

/**
 * Evaluates a single interactive frame over an `AssemblyHlodTree`, performing 6-plane frustum
 * culling, Screen-Space Error (SSE) HLOD cluster collapsing, discrete LOD0–LOD3 selection,
 * and GPU instanced draw-batch grouping.
 */
export function evaluateAssemblyStreamingFrame(
  tree: AssemblyHlodTree,
  camera: StreamingCameraState,
  options: StreamingFrameOptions = {},
): StreamingFrameResult {
  const enableHlod = options.enableHlodClusters ?? true;
  const rawMinPx = options.minInstancePixels ?? 1.5;
  if (!Number.isFinite(rawMinPx) || rawMinPx < 0) {
    throw new RangeError(`minInstancePixels must be a non-negative finite number (got ${rawMinPx})`);
  }
  const rawHlodThresh = options.hlodPixelErrorThreshold ?? 3.5;
  if (!Number.isFinite(rawHlodThresh) || rawHlodThresh <= 0) {
    throw new RangeError(`hlodPixelErrorThreshold must be a positive finite number (got ${rawHlodThresh})`);
  }
  const baseLodThresholds = options.lodPixelThresholds ?? [140, 48, 14];
  if (
    baseLodThresholds.length !== 3
    || !baseLodThresholds.every(v => Number.isFinite(v) && v >= 0)
  ) {
    throw new RangeError('lodPixelThresholds must contain 3 non-negative finite numbers');
  }
  const maxTriBudget = options.maxFrameTriangles;
  if (maxTriBudget !== undefined && (!Number.isFinite(maxTriBudget) || maxTriBudget <= 0)) {
    throw new RangeError(`maxFrameTriangles must be a positive finite number (got ${maxTriBudget})`);
  }
  const minPx = rawMinPx;
  const baseHlodThresh = Math.max(0.1, rawHlodThresh);

  const runPass = (qualityScale: number): StreamingFrameResult => {
    const frustum = buildCameraFrustum(camera);
    const hlodThresh = baseHlodThresh * qualityScale;
    const lod0Px = baseLodThresholds[0] * qualityScale;
    const lod1Px = baseLodThresholds[1] * qualityScale;
    const lod2Px = baseLodThresholds[2] * qualityScale;

    const visibleInstances: VisibleInstanceEntry[] = [];
    const hlodClusters: VisibleHlodClusterEntry[] = [];
    let frustumCulledInstances = 0;
    let subPixelCulledInstances = 0;
    let hlodCollapsedInstances = 0;
    let renderedTriangles = 0;

    if (tree.nodes.length > 0) {
      const stack: { readonly nodeId: number; readonly inside: boolean }[] = [{ nodeId: 0, inside: false }];
      while (stack.length > 0) {
        const cur = stack.pop()!;
        const node = tree.nodes[cur.nodeId];
        let fullyInside = cur.inside;
        if (!fullyInside) {
          const cls = classifyAabbFrustum(node.bounds, frustum.planes);
          if (cls < 0) {
            frustumCulledInstances += node.instanceCount;
            continue;
          }
          if (cls > 0) fullyInside = true;
        }

        const distMM = Math.max(frustum.near, pointToAabbDistance(frustum.eye, node.bounds));
        const nodeDiameterPx = (2 * node.boundingRadiusMM * frustum.sseScale) / distMM;
        if (nodeDiameterPx < minPx) {
          subPixelCulledInstances += node.instanceCount;
          continue;
        }

        // HLOD cluster collapse test on non-leaf internal sub-assemblies
        if (!node.isLeaf && enableHlod && node.instanceCount > 4) {
          const ssePx = (node.hlodProxy.geometricErrorMM * frustum.sseScale) / distMM;
          if (ssePx <= hlodThresh) {
            hlodClusters.push({
              nodeId: node.nodeId,
              proxyId: node.hlodProxy.proxyId,
              instanceCount: node.instanceCount,
              distanceMM: distMM,
              projectedErrorPx: ssePx,
              proxyTriangles: node.hlodProxy.proxyTriangles,
              proxyBytes: node.hlodProxy.proxyBytes,
            });
            hlodCollapsedInstances += node.instanceCount;
            renderedTriangles += node.hlodProxy.proxyTriangles;
            continue;
          }
        }

        if (node.isLeaf) {
          for (let k = node.instanceStart; k < node.instanceStart + node.instanceCount; k++) {
            const instIdx = tree.orderedInstanceIndices[k];
            const inst = tree.instances[instIdx];
            if (!fullyInside && classifyAabbFrustum(inst.bounds, frustum.planes) < 0) {
              frustumCulledInstances++;
              continue;
            }
            const iDist = Math.max(frustum.near, pointToAabbDistance(frustum.eye, inst.bounds));
            const iDiamPx = (2 * aabbRadius(inst.bounds) * frustum.sseScale) / iDist;
            if (iDiamPx < minPx) {
              subPixelCulledInstances++;
              continue;
            }
            const lodLevel: LodLevel = iDiamPx >= lod0Px ? 0 : iDiamPx >= lod1Px ? 1 : iDiamPx >= lod2Px ? 2 : 3;
            const def = tree.definitions.get(inst.definitionId);
            const tris = def ? def.lodTriangles[lodLevel] : 24;
            const bytes = def ? def.lodBytes[lodLevel] : 512;
            visibleInstances.push({
              instanceIndex: instIdx,
              instanceId: inst.instanceId,
              definitionId: inst.definitionId,
              lodLevel,
              distanceMM: iDist,
              projectedPixels: iDiamPx,
              triangles: tris,
              bytes,
            });
            renderedTriangles += tris;
          }
        } else {
          stack.push({ nodeId: node.rightChild, inside: fullyInside });
          stack.push({ nodeId: node.leftChild, inside: fullyInside });
        }
      }
    }

    // Group individual visible instances into GPU instanced draw batches by (definitionId, lodLevel)
    const batchMap = new Map<string, {
      readonly definitionId: string;
      readonly lodLevel: LodLevel;
      readonly instanceIndices: number[];
      readonly trianglesPerInstance: number;
      readonly definitionBytes: number;
    }>();
    for (const v of visibleInstances) {
      const key = `${v.definitionId}@L${v.lodLevel}`;
      let b = batchMap.get(key);
      if (!b) {
        b = {
          definitionId: v.definitionId,
          lodLevel: v.lodLevel,
          instanceIndices: [],
          trianglesPerInstance: v.triangles,
          definitionBytes: v.bytes,
        };
        batchMap.set(key, b);
      }
      b.instanceIndices.push(v.instanceIndex);
    }

    const drawBatches: InstancedDrawBatch[] = [...batchMap.values()].map(b => ({
      definitionId: b.definitionId,
      lodLevel: b.lodLevel,
      instanceIndices: b.instanceIndices,
      instanceCount: b.instanceIndices.length,
      trianglesPerInstance: b.trianglesPerInstance,
      totalTriangles: b.trianglesPerInstance * b.instanceIndices.length,
      definitionBytes: b.definitionBytes,
    }));

    const totalLod0 = Math.max(1, tree.stats.totalLod0Triangles);
    return {
      visibleInstances,
      hlodClusters,
      drawBatches,
      stats: {
        totalInstances: tree.stats.instanceCount,
        frustumCulledInstances,
        subPixelCulledInstances,
        hlodCollapsedInstances,
        renderedIndividualInstances: visibleInstances.length,
        drawCallCount: drawBatches.length + hlodClusters.length,
        renderedTriangles,
        totalLod0Triangles: tree.stats.totalLod0Triangles,
        triangleReductionRatio: Math.max(0, 1 - renderedTriangles / totalLod0),
      },
    };
  };

  let result = runPass(1.0);
  if (maxTriBudget !== undefined && maxTriBudget > 0 && result.stats.renderedTriangles > maxTriBudget) {
    // Adaptive progressive quality scaling to honor frame triangle budget
    for (const scale of [1.8, 3.2, 6.0, 12.0]) {
      result = runPass(scale);
      if (result.stats.renderedTriangles <= maxTriBudget) break;
    }
  }
  return result;
}

// ---- 3. Out-of-Core LRU Memory-Budgeted Streaming Cache ----

interface ResidentChunk {
  readonly chunkKey: string;
  readonly kind: StreamingChunkRequest['kind'];
  readonly definitionId: string;
  readonly lodLevel: LodLevel;
  readonly byteSize: number;
  readonly triangleCount: number;
  lastUsedFrame: number;
}

/**
 * Memory-budgeted Out-of-Core LRU cache and streaming request scheduler for large CAD assemblies.
 * Tracks resident `(definitionId, lodLevel)` chunks, supports pinned active parts, coarse-LOD
 * fallback during streaming, and deterministic LRU eviction under strict byte budgets.
 */
export class AssemblyStreamingCache {
  private readonly budgetBytes: number;
  private readonly maxRequestsPerFrame: number;
  private readonly chunks = new Map<string, ResidentChunk>();
  private readonly pinnedDefs = new Set<string>();
  private usedBytes = 0;
  private frameCounter = 0;
  private totalHits = 0;
  private totalMisses = 0;
  private evictionCount = 0;

  constructor(options: StreamingCacheOptions = {}) {
    const budget = options.memoryBudgetBytes ?? 256 * 1024 * 1024;
    if (!Number.isSafeInteger(budget) || budget < 0) throw new RangeError('Memory budget must be a nonnegative safe integer in bytes');
    this.budgetBytes = budget;
    const maxReqs = options.maxRequestsPerFrame ?? 16;
    if (!Number.isSafeInteger(maxReqs) || maxReqs < 1) {
      throw new RangeError(`maxRequestsPerFrame must be a positive safe integer (got ${maxReqs})`);
    }
    this.maxRequestsPerFrame = maxReqs;
  }

  /** Definition keys retain their existing form; proxy keys have a disjoint suffix. */
  static chunkKey(definitionId: string, lodLevel: LodLevel, kind: StreamingChunkRequest['kind'] = 'definition'): string {
    return `${definitionId}@${kind === 'hlod-proxy' ? 'P' : 'L'}${lodLevel}`;
  }

  pinDefinition(definitionId: string): void {
    this.pinnedDefs.add(definitionId);
  }

  unpinDefinition(definitionId: string): void {
    this.pinnedDefs.delete(definitionId);
  }

  hasChunk(definitionId: string, lodLevel: LodLevel, kind: StreamingChunkRequest['kind'] = 'definition'): boolean {
    return this.chunks.has(AssemblyStreamingCache.chunkKey(definitionId, lodLevel, kind));
  }

  private isPinned(chunk: ResidentChunk): boolean {
    return chunk.kind === 'definition' && this.pinnedDefs.has(chunk.definitionId);
  }

  /** Finds the finest resident coarser LOD fallback for `definitionId` while `targetLod` streams in. */
  findCoarserFallback(definitionId: string, targetLod: LodLevel): LodLevel | null {
    for (let l = targetLod + 1; l <= 3; l++) {
      if (this.chunks.has(AssemblyStreamingCache.chunkKey(definitionId, l as LodLevel))) {
        return l as LodLevel;
      }
    }
    return null;
  }

  /**
   * Commits a freshly streamed definition chunk into the resident cache, evicting cold unpinned
   * LRU chunks first if needed to remain within `memoryBudgetBytes`.
   * Invalid sizes and chunks that cannot fit without evicting a pinned definition
   * leave the cache unchanged. Use `hasChunk` to distinguish refusal from a
   * successful admission that did not require eviction.
   */
  commitLoadedChunk(
    definitionId: string,
    lodLevel: LodLevel,
    byteSize: number,
    triangleCount = 0,
  ): readonly string[] {
    return this.commit('definition', definitionId, lodLevel, byteSize, triangleCount);
  }

  /** Commit a planned load using its kind and actual resident byte size. */
  commitLoadedRequest(
    request: StreamingChunkRequest,
    byteSize: number,
    triangleCount = request.estimatedTriangles,
  ): readonly string[] {
    return this.commit(request.kind, request.definitionId, request.lodLevel, byteSize, triangleCount);
  }

  private commit(
    kind: StreamingChunkRequest['kind'],
    definitionId: string,
    lodLevel: LodLevel,
    byteSize: number,
    triangleCount: number,
  ): readonly string[] {
    const key = AssemblyStreamingCache.chunkKey(definitionId, lodLevel, kind);
    const existing = this.chunks.get(key);
    if (existing) {
      existing.lastUsedFrame = this.frameCounter;
      return [];
    }

    const size = byteSize;
    if (!Number.isSafeInteger(size) || size < 0 || size > this.budgetBytes) return [];
    const deficit = size - (this.budgetBytes - this.usedBytes);
    if (deficit > 0) {
      let reclaimable = 0;
      for (const current of this.chunks.values()) {
        if (!this.isPinned(current)) reclaimable += current.byteSize;
        if (reclaimable >= deficit) break;
      }
      if (reclaimable < deficit) return [];
    }
    const evicted = this.evictForSpace(size, new Set([key]));
    this.chunks.set(key, {
      chunkKey: key,
      kind,
      definitionId,
      lodLevel,
      byteSize: size,
      triangleCount,
      lastUsedFrame: this.frameCounter,
    });
    this.usedBytes += size;
    return evicted;
  }

  private evictForSpace(neededBytes: number, protectedKeys: ReadonlySet<string>): string[] {
    if (neededBytes <= this.budgetBytes - this.usedBytes) return [];
    const candidates = [...this.chunks.values()]
      .filter(c => !protectedKeys.has(c.chunkKey) && !this.isPinned(c))
      .sort((a, b) => a.lastUsedFrame - b.lastUsedFrame || b.byteSize - a.byteSize);

    const evicted: string[] = [];
    for (const cand of candidates) {
      if (neededBytes <= this.budgetBytes - this.usedBytes) break;
      this.chunks.delete(cand.chunkKey);
      this.usedBytes = Math.max(0, this.usedBytes - cand.byteSize);
      this.evictionCount++;
      evicted.push(cand.chunkKey);
    }
    return evicted;
  }

  /**
   * Plans one frame of Out-of-Core streaming from a `StreamingFrameResult`:
   * marks resident chunks as hot, identifies coarse-LOD fallbacks for missing chunks,
   * and returns the top-K priority-ranked fetches that could individually fit
   * without evicting pinned data. Actual concurrent completions still need the
   * hard admission check in commitLoadedRequest. The cache is scoped to one assembly tree.
   */
  planStreamingStep(frame: StreamingFrameResult): StreamingStepPlan {
    this.frameCounter++;
    const activeKeys = new Set<string>();
    let residentHitCount = 0;
    let fallbackRenderCount = 0;
    let missingCount = 0;
    const pending: StreamingChunkRequest[] = [];
    let requestCapacity = this.budgetBytes;
    if (this.pinnedDefs.size) {
      for (const chunk of this.chunks.values()) {
        if (this.isPinned(chunk)) requestCapacity -= chunk.byteSize;
      }
    }
    const canRequest = (bytes: number): boolean =>
      Number.isSafeInteger(bytes) && bytes >= 0 && bytes <= requestCapacity;


    // 1. Evaluate instanced part batches
    for (const batch of frame.drawBatches) {
      const key = AssemblyStreamingCache.chunkKey(batch.definitionId, batch.lodLevel);
      activeKeys.add(key);
      const resident = this.chunks.get(key);
      if (resident) {
        resident.lastUsedFrame = this.frameCounter;
        residentHitCount++;
        this.totalHits++;
      } else {
        this.totalMisses++;
        const fallback = this.findCoarserFallback(batch.definitionId, batch.lodLevel);
        if (fallback !== null) {
          const fbKey = AssemblyStreamingCache.chunkKey(batch.definitionId, fallback);
          activeKeys.add(fbKey);
          const fbChunk = this.chunks.get(fbKey);
          if (fbChunk) fbChunk.lastUsedFrame = this.frameCounter;
          fallbackRenderCount++;
        } else {
          missingCount++;
        }
        // A request that would be refused even after eviction must not use the only load slot.
        // Keep miss/fallback accounting above intact even if this revision cannot be fetched.
        if (!canRequest(batch.definitionBytes)) continue;
        const lodUrgency = 4 - batch.lodLevel;
        const priority = batch.instanceCount * lodUrgency * (fallback === null ? 2.0 : 1.0);
        pending.push({
          chunkKey: key,
          kind: 'definition',
          definitionId: batch.definitionId,
          lodLevel: batch.lodLevel,
          priority,
          estimatedBytes: batch.definitionBytes,
          estimatedTriangles: batch.trianglesPerInstance,
          fallbackLodLevel: fallback,
        });
      }
    }

    // 2. Evaluate HLOD cluster proxies
    for (const cluster of frame.hlodClusters) {
      const key = AssemblyStreamingCache.chunkKey(cluster.proxyId, 3, 'hlod-proxy');
      activeKeys.add(key);
      const resident = this.chunks.get(key);
      if (resident) {
        resident.lastUsedFrame = this.frameCounter;
        residentHitCount++;
        this.totalHits++;
      } else {
        this.totalMisses++;
        missingCount++;
        if (!canRequest(cluster.proxyBytes)) continue;
        pending.push({
          chunkKey: key,
          kind: 'hlod-proxy',
          definitionId: cluster.proxyId,
          lodLevel: 3,
          priority: (cluster.instanceCount * 1.5) / Math.max(1, cluster.distanceMM * 0.001),
          estimatedBytes: cluster.proxyBytes,
          estimatedTriangles: cluster.proxyTriangles,
          fallbackLodLevel: null,
        });
      }
    }

    pending.sort((a, b) => b.priority - a.priority);
    const requestsToLoad = pending.slice(0, this.maxRequestsPerFrame);
    const evictedChunkKeys = this.evictForSpace(0, activeKeys);

    return {
      frameIndex: this.frameCounter,
      residentHitCount,
      fallbackRenderCount,
      missingCount,
      requestsToLoad,
      evictedChunkKeys,
      cacheUsedBytes: this.usedBytes,
      cacheBudgetBytes: this.budgetBytes,
    };
  }

  getStats(): StreamingCacheStats {
    const total = this.totalHits + this.totalMisses;
    return {
      usedBytes: this.usedBytes,
      budgetBytes: this.budgetBytes,
      utilization: this.budgetBytes > 0 ? this.usedBytes / this.budgetBytes : 0,
      residentChunkCount: this.chunks.size,
      pinnedDefinitionCount: this.pinnedDefs.size,
      totalHits: this.totalHits,
      totalMisses: this.totalMisses,
      hitRate: total > 0 ? this.totalHits / total : 1,
      evictionCount: this.evictionCount,
    };
  }
}

// ---- 4. O(log N) BVH Raycast Picking & 3D Section-Box Queries ----

function rayIntersectsAabb(
  origin: StreamVec3,
  direction: StreamVec3,
  bounds: StreamAabb3,
  maxDistanceMM: number,
): { readonly tEnter: number; readonly tExit: number } | null {
  let enter = 0;
  let exit = Infinity;
  for (let axis = 0; axis < 3; axis++) {
    const o = origin[axis], d = direction[axis];
    const lo = bounds[axis], hi = bounds[axis + 3];
    if (d === 0) {
      // In a closed parallel slab, this axis does not constrain the ray interval.
      if (o < lo || o > hi) return null;
      continue;
    }
    const a = (lo - o) / d, b = (hi - o) / d;
    enter = Math.max(enter, Math.min(a, b));
    exit = Math.min(exit, Math.max(a, b));
    if (enter > exit || enter > maxDistanceMM) return null;
  }
  return Number.isFinite(enter) ? { tEnter: enter, tExit: exit } : null;
}

/**
 * Traverses the assembly BVH against closed instance AABBs and sorts candidates nearest-first.
 * Distances are mm; maxDistanceMM limits entry, not the returned exit. This is broad-phase,
 * not exact surface picking. Invalid or zero directions produce no hits.
 */
export function raycastAssemblyHlod(
  tree: AssemblyHlodTree,
  origin: StreamVec3,
  direction: StreamVec3,
  maxDistanceMM = Infinity,
): readonly AssemblyRaycastHit[] {
  if (tree.nodes.length === 0 || !origin.every(Number.isFinite) ||
      !direction.every(Number.isFinite) || !(maxDistanceMM >= 0)) return [];
  const scale = Math.max(Math.abs(direction[0]), Math.abs(direction[1]), Math.abs(direction[2]));
  if (scale === 0) return [];
  // Scale first so valid very large or very small direction magnitudes do not distort distance.
  const x = direction[0] / scale, y = direction[1] / scale, z = direction[2] / scale;
  const length = Math.hypot(x, y, z);
  const dir: StreamVec3 = [x / length, y / length, z / length];

  const hits: AssemblyRaycastHit[] = [];
  const stack: number[] = [0];

  while (stack.length > 0) {
    const node = tree.nodes[stack.pop()!];
    if (!rayIntersectsAabb(origin, dir, node.bounds, maxDistanceMM)) continue;
    if (node.isLeaf) {
      for (let k = node.instanceStart; k < node.instanceStart + node.instanceCount; k++) {
        const instIdx = tree.orderedInstanceIndices[k];
        const inst = tree.instances[instIdx];
        const hit = rayIntersectsAabb(origin, dir, inst.bounds, maxDistanceMM);
        if (hit) {
          hits.push({
            instanceIndex: instIdx,
            instanceId: inst.instanceId,
            definitionId: inst.definitionId,
            tEnter: hit.tEnter,
            tExit: hit.tExit,
            distanceMM: hit.tEnter,
          });
        }
      }
    } else {
      stack.push(node.rightChild, node.leftChild);
    }
  }

  hits.sort((a, b) => a.tEnter - b.tEnter);
  return hits;
}

/**
 * Returns all part instance indices whose world AABBs overlap `queryBox` in O(log N + K) time.
 */
export function queryAssemblyBox(
  tree: AssemblyHlodTree,
  queryBox: StreamAabb3,
): readonly number[] {
  assertFiniteAabb(queryBox, 'queryBox');
  if (tree.nodes.length === 0) return [];
  const out: number[] = [];
  const stack: number[] = [0];

  while (stack.length > 0) {
    const node = tree.nodes[stack.pop()!];
    if (!aabbsOverlap(node.bounds, queryBox)) continue;
    if (node.isLeaf) {
      for (let k = node.instanceStart; k < node.instanceStart + node.instanceCount; k++) {
        const instIdx = tree.orderedInstanceIndices[k];
        if (aabbsOverlap(tree.instances[instIdx].bounds, queryBox)) {
          out.push(instIdx);
        }
      }
    } else {
      stack.push(node.rightChild, node.leftChild);
    }
  }

  return out;
}

// ---- 5. Phase 2 (#1570): OPFS / IndexedDB Out-of-Core Chunk Store & Lazy Exact B-rep Loader ----

export interface OutOfCoreChunkStore {
  readonly backend: 'memory' | 'opfs' | 'indexeddb';
  putChunk(chunkKey: string, payload: Uint8Array): Promise<void>;
  getChunk(chunkKey: string): Promise<Uint8Array | null>;
  hasChunk(chunkKey: string): Promise<boolean>;
  deleteChunk(chunkKey: string): Promise<void>;
  listKeys(): Promise<readonly string[]>;
}

/** Deterministic in-memory chunk store implementing the async `OutOfCoreChunkStore` contract. */
export class MemoryOutOfCoreChunkStore implements OutOfCoreChunkStore {
  readonly backend = 'memory' as const;
  private readonly store = new Map<string, Uint8Array>();

  async putChunk(chunkKey: string, payload: Uint8Array): Promise<void> {
    this.store.set(chunkKey, payload.slice());
  }
  async getChunk(chunkKey: string): Promise<Uint8Array | null> {
    const data = this.store.get(chunkKey);
    return data ? data.slice() : null;
  }
  async hasChunk(chunkKey: string): Promise<boolean> {
    return this.store.has(chunkKey);
  }
  async deleteChunk(chunkKey: string): Promise<void> {
    this.store.delete(chunkKey);
  }
  async listKeys(): Promise<readonly string[]> {
    return [...this.store.keys()];
  }
}

/**
 * Browser OPFS (Origin Private File System) out-of-core chunk store for 10,000+ part assemblies.
 * Falls back gracefully when OPFS is unavailable (e.g. non-secure context or Node tests).
 */
export class OpfsOutOfCoreChunkStore implements OutOfCoreChunkStore {
  readonly backend = 'opfs' as const;
  private dirPromise: Promise<unknown> | null = null;
  private readonly dirName: string;

  constructor(dirName = 'barocss-cad-hlod-chunks') {
    this.dirName = dirName;
  }

  private static sanitizeKey(key: string): string {
    const encoded = encodeURIComponent(key).replace(
      /[!'()*]/g,
      c => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`,
    );
    return `${encoded}.bin`;
  }

  private static unsanitizeKey(fileName: string): string | null {
    if (!fileName.endsWith('.bin')) return null;
    const stem = fileName.slice(0, -4);
    try {
      return decodeURIComponent(stem);
    } catch {
      return stem;
    }
  }

  private async getDir(): Promise<{
    getFileHandle(name: string, opts?: { create?: boolean }): Promise<{
      getFile(): Promise<{ arrayBuffer(): Promise<ArrayBuffer> }>;
      createWritable(): Promise<{ write(data: Uint8Array): Promise<void>; close(): Promise<void> }>;
    }>;
    removeEntry(name: string): Promise<void>;
    keys(): AsyncIterable<string>;
  }> {
    if (!this.dirPromise) {
      const storage = (globalThis as unknown as { navigator?: { storage?: { getDirectory?: () => Promise<{ getDirectoryHandle(name: string, opts?: { create?: boolean }): Promise<unknown> }> } } }).navigator?.storage;
      if (!storage?.getDirectory) throw new Error('OPFS is not available in this runtime');
      const pending = storage
        .getDirectory()
        .then(root => root.getDirectoryHandle(this.dirName, { create: true }))
        .catch((err: unknown) => {
          if (this.dirPromise === pending) {
            this.dirPromise = null;
          }
          throw err;
        });
      this.dirPromise = pending;
    }
    return this.dirPromise as Promise<{
      getFileHandle(name: string, opts?: { create?: boolean }): Promise<{
        getFile(): Promise<{ arrayBuffer(): Promise<ArrayBuffer> }>;
        createWritable(): Promise<{ write(data: Uint8Array): Promise<void>; close(): Promise<void> }>;
      }>;
      removeEntry(name: string): Promise<void>;
      keys(): AsyncIterable<string>;
    }>;
  }

  async putChunk(chunkKey: string, payload: Uint8Array): Promise<void> {
    const dir = await this.getDir();
    const fh = await dir.getFileHandle(OpfsOutOfCoreChunkStore.sanitizeKey(chunkKey), { create: true });
    const w = await fh.createWritable();
    await w.write(payload);
    await w.close();
  }
  async getChunk(chunkKey: string): Promise<Uint8Array | null> {
    try {
      const dir = await this.getDir();
      const fh = await dir.getFileHandle(OpfsOutOfCoreChunkStore.sanitizeKey(chunkKey));
      const file = await fh.getFile();
      return new Uint8Array(await file.arrayBuffer());
    } catch {
      return null;
    }
  }
  async hasChunk(chunkKey: string): Promise<boolean> {
    return (await this.getChunk(chunkKey)) !== null;
  }
  async deleteChunk(chunkKey: string): Promise<void> {
    try {
      const dir = await this.getDir();
      await dir.removeEntry(OpfsOutOfCoreChunkStore.sanitizeKey(chunkKey));
    } catch { /* ignore missing */ }
  }
  async listKeys(): Promise<readonly string[]> {
    const dir = await this.getDir();
    const out: string[] = [];
    for await (const k of dir.keys()) {
      const decoded = OpfsOutOfCoreChunkStore.unsanitizeKey(k);
      if (decoded !== null) out.push(decoded);
    }
    return out;
  }
}

export interface LazyExactBrepEntry<T> {
  readonly definitionId: string;
  readonly byteSize: number;
  readonly data: T;
  readonly loadMs: number;
  readonly fromCache: boolean;
}

/**
 * Coordinates out-of-core chunk streaming with on-demand exact B-rep hydration for picked/edited
 * parts while keeping 10,000+ background instances on coarse HLOD/LOD3 proxies.
 */
export class LazyExactBrepLoader<T> {
  private readonly store: OutOfCoreChunkStore;
  private readonly cache: AssemblyStreamingCache;
  private readonly decode: (bytes: Uint8Array, definitionId: string) => T;
  private readonly residentExact = new Map<string, { readonly data: T; readonly byteSize: number }>();

  constructor(
    store: OutOfCoreChunkStore,
    cache: AssemblyStreamingCache,
    decode: (bytes: Uint8Array, definitionId: string) => T,
  ) {
    this.store = store;
    this.cache = cache;
    this.decode = decode;
  }

  /** Lazily loads and pins the exact B-rep payload for `definitionId` on pick/edit. */
  async loadExact(definitionId: string): Promise<LazyExactBrepEntry<T> | null> {
    const t0 = performance.now();
    const hit = this.residentExact.get(definitionId);
    if (hit) {
      return { definitionId, byteSize: hit.byteSize, data: hit.data, loadMs: performance.now() - t0, fromCache: true };
    }
    const key = AssemblyStreamingCache.chunkKey(definitionId, 0, 'definition');
    const bytes = await this.store.getChunk(key);
    if (!bytes) return null;
    const raced = this.residentExact.get(definitionId);
    if (raced) {
      return { definitionId, byteSize: raced.byteSize, data: raced.data, loadMs: performance.now() - t0, fromCache: true };
    }
    const data = this.decode(bytes, definitionId);
    // Commit BEFORE pinning so existing coarse LOD1-3 chunks of `definitionId` remain evictable
    // to make room for LOD0, and verify cache admission via `hasChunk` before pinning or storing (#3807).
    this.cache.commitLoadedChunk(definitionId, 0, bytes.byteLength, 0);
    if (!this.cache.hasChunk(definitionId, 0, 'definition')) {
      return null;
    }
    this.cache.pinDefinition(definitionId);
    this.residentExact.set(definitionId, { data, byteSize: bytes.byteLength });
    return { definitionId, byteSize: bytes.byteLength, data, loadMs: performance.now() - t0, fromCache: false };
  }

  /** Releases pinned exact B-rep memory when the user finishes editing `definitionId`. */
  releaseExact(definitionId: string): void {
    this.residentExact.delete(definitionId);
    this.cache.unpinDefinition(definitionId);
  }

  get loadedCount(): number {
    return this.residentExact.size;
  }
}

/**
 * End-to-end 10,000+ instance out-of-core HLOD streaming + lazy exact B-rep benchmark (#1570).
 */
export async function benchmarkOutOfCoreAssembly10k(
  instanceCount = 10_000,
  definitionCount = 40,
): Promise<{
  readonly instanceCount: number;
  readonly definitionCount: number;
  readonly buildTreeMs: number;
  readonly frameEvalMs: number;
  readonly drawCallCount: number;
  readonly triangleReductionRatio: number;
  readonly lazyExactLoadMs: number;
  readonly streamedRequests: number;
}> {
  const defs: StreamingPartDefinition[] = Array.from({ length: definitionCount }, (_, i) => ({
    definitionId: `part_${i}`,
    lod0Triangles: 2400,
    lod0Bytes: 96_000,
  }));
  const grid = Math.ceil(Math.cbrt(instanceCount));
  const instances: StreamingInstanceSpec[] = new Array(instanceCount);
  for (let i = 0; i < instanceCount; i++) {
    const gx = (i % grid) * 20;
    const gy = (Math.floor(i / grid) % grid) * 20;
    const gz = Math.floor(i / (grid * grid)) * 20;
    instances[i] = {
      instanceId: `inst_${i}`,
      definitionId: `part_${i % definitionCount}`,
      bounds: [gx - 5, gy - 5, gz - 5, gx + 5, gy + 5, gz + 5],
    };
  }

  const tBuild = performance.now();
  const tree = buildAssemblyHlodTree(defs, instances, { maxLeafSize: 16 });
  const buildTreeMs = performance.now() - tBuild;

  const tFrame = performance.now();
  const frame = evaluateAssemblyStreamingFrame(tree, {
    eye: [grid * 10, grid * 10, grid * 25],
    target: [grid * 10, grid * 10, 0],
    up: [0, 1, 0],
    fovYDeg: 45,
    aspect: 16 / 9,
    near: 1,
    far: grid * 60,
    viewportHeightPx: 1080,
  });
  const frameEvalMs = performance.now() - tFrame;

  const store = new MemoryOutOfCoreChunkStore();
  const cache = new AssemblyStreamingCache({ memoryBudgetBytes: 8 * 1024 * 1024, maxRequestsPerFrame: 16 });
  const schedule = cache.planStreamingStep(frame);
  // Seed out-of-core store with exact LOD0 payload for part_0 and hydrate lazily on pick.
  const payload = new Uint8Array(4096);
  payload.fill(42);
  await store.putChunk(AssemblyStreamingCache.chunkKey('part_0', 0, 'definition'), payload);
  const loader = new LazyExactBrepLoader(store, cache, bytes => ({ byteLength: bytes.byteLength }));
  const exact = await loader.loadExact('part_0');

  return {
    instanceCount,
    definitionCount,
    buildTreeMs,
    frameEvalMs,
    drawCallCount: frame.stats.drawCallCount,
    triangleReductionRatio: frame.stats.triangleReductionRatio,
    lazyExactLoadMs: exact?.loadMs ?? 0,
    streamedRequests: schedule.requestsToLoad.length,
  };
}
