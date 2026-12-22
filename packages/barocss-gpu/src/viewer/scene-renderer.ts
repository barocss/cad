/**
 * Shared GPU-driven `AssemblySceneRenderer` and instanced indirect batch planner (#1703 Phase 2).
 *
 * Unifies large-assembly GPU-driven `drawIndexedIndirect` culling, Hi-Z occlusion, instanced
 * `(geometryId, materialId)` batch compaction, section clipping state, and selection/highlight
 * overlays across `@barocss/gpu`, `@barocss/viewer`, and `apps/cad-studio`.
 */
import {
  GPU_INSTANCE_STRIDE_WORDS,
  buildHiZPyramid,
  packGpuInstancesBuffer,
  testAabbHiZOcclusion,
  type GpuAabb3,
  type GpuDrivenCullCamera,
  type GpuDrivenInstanceInput,
  type GpuIndirectDrawTemplate,
  type HiZPyramid,
  type PackedGpuInstanceBuffer,
} from '../engine/gpu-driven-rendering.js';
import {
  GpuDrivenIndirectController,
  type GpuDrivenIndirectFramePlan,
} from './gpu-driven-pass.js';
import type { ClipPlane } from './scene.js';

export interface AssemblyPartInstance {
  readonly id: string;
  readonly geometryId: string;
  readonly materialId: string;
  readonly indexCount: number;
  readonly firstIndex?: number;
  readonly baseVertex?: number;
  readonly worldBounds: GpuAabb3;
  /** Optional column-major 4×4 world transform matrix (defaults to identity). */
  readonly worldMatrix?: ArrayLike<number>;
  readonly lodBias?: number;
  readonly flags?: number;
  readonly visible?: boolean;
}

/**
 * Pre-batched Structure-of-Arrays input accepted by `AssemblySceneRenderer.setPackedBatches`,
 * packing world AABBs + bounding spheres directly into the 64-byte WGSL storage buffer
 * with zero per-instance JS object allocations and zero-copy `worldMatrices` sharing.
 */
export interface AssemblyPackedBatchInput {
  readonly geometryId: string;
  readonly materialId: string;
  readonly indexCount: number;
  readonly firstIndex?: number;
  readonly baseVertex?: number;
  /** Local-space geometry AABB `[minX, minY, minZ, maxX, maxY, maxZ]` transformed by `worldMatrices`. */
  readonly localBounds?: GpuAabb3;
  /** Optional flat world-space AABB buffer (`instanceCount * 6` floats) when `localBounds` is omitted. */
  readonly worldBounds?: Float32Array;
  /** Contiguous column-major 4×4 world transforms (`instanceCount * 16` floats). */
  readonly worldMatrices: Float32Array;
  readonly instanceCount?: number;
  readonly instanceIds?: readonly string[];
  /** Optional prefix used to lazily synthesize `${idPrefix}${i}` IDs on demand without allocating `N` strings up front. */
  readonly idPrefix?: string;
  readonly lodBias?: number;
  readonly flags?: number;
  /** When true, clones `worldMatrices` instead of retaining a zero-copy `Float32Array` view. */
  readonly copyMatrices?: boolean;
}

export interface CompactedAssemblyBatch {
  readonly batchIndex: number;
  readonly key: string;
  readonly geometryId: string;
  readonly materialId: string;
  readonly template: GpuIndirectDrawTemplate;
  readonly instanceIds: readonly string[];
  /** Packed column-major 4×4 world matrices (`instanceCount * 16` floats). */
  readonly worldMatrices: Float32Array;
}

export interface AssemblyIndirectBatchPlan {
  readonly batches: readonly CompactedAssemblyBatch[];
  readonly templates: readonly GpuIndirectDrawTemplate[];
  readonly instances: readonly GpuDrivenInstanceInput[];
  /** 64-byte-stride WGSL-aligned packed instance buffer (`boundsMin`, `boundsMax`, `boundingSphere`, `batchIndex`, `flags`). */
  readonly packedInstances: PackedGpuInstanceBuffer;
  readonly totalInputParts: number;
  readonly visibleInputParts: number;
  readonly hiddenInputParts: number;
  readonly naiveDrawCalls: number;
  readonly batchedDrawCalls: number;
  readonly drawCallReductionPct: number;
  readonly packedMatrixBytes: number;
}

export interface SceneHighlightState {
  readonly selectedIds: ReadonlySet<string>;
  readonly hoveredId: string | null;
  readonly ghostIds: ReadonlySet<string>;
}

export interface SceneRendererTelemetry {
  readonly totalParts: number;
  readonly visibleParts: number;
  readonly frustumCulled: number;
  readonly hiZOccluded: number;
  readonly subPixelCulled: number;
  readonly naiveDrawCalls: number;
  readonly indirectDrawCalls: number;
  readonly drawCallReductionPct: number;
  readonly cullRatio: number;
  readonly cullTimeMs: number;
  readonly hiZActive: boolean;
}

export interface SceneRenderFramePlan {
  readonly indirectPlan: GpuDrivenIndirectFramePlan;
  readonly telemetry: SceneRendererTelemetry;
  readonly sectionClip: ClipPlane | null;
  readonly highlight: {
    readonly selectedCount: number;
    readonly hoveredId: string | null;
    readonly ghostCount: number;
  };
}

export type InstanceCullClassification = 'visible' | 'frustum' | 'hiz' | 'subpixel';

export interface AssemblySceneRendererOptions {
  readonly enableHiZ?: boolean;
  readonly reverseZ?: boolean;
  readonly workgroupSize?: number;
  readonly minScreenPixels?: number;
  readonly occlusionDepthBias?: number;
}

const IDENTITY_MAT4 = new Float32Array([
  1, 0, 0, 0,
  0, 1, 0, 0,
  0, 0, 1, 0,
  0, 0, 0, 1,
]);

function isFiniteAabb(b: GpuAabb3): boolean {
  return (
    b.length === 6
    && Number.isFinite(b[0]) && Number.isFinite(b[1]) && Number.isFinite(b[2])
    && Number.isFinite(b[3]) && Number.isFinite(b[4]) && Number.isFinite(b[5])
    && b[3] >= b[0] && b[4] >= b[1] && b[5] >= b[2]
  );
}

function isFiniteAabbCoords(
  b0: number,
  b1: number,
  b2: number,
  b3: number,
  b4: number,
  b5: number,
): boolean {
  return (
    Number.isFinite(b0) && Number.isFinite(b1) && Number.isFinite(b2)
    && Number.isFinite(b3) && Number.isFinite(b4) && Number.isFinite(b5)
    && b3 >= b0 && b4 >= b1 && b5 >= b2
  );
}

function writeMat4(target: Float32Array, offset: number, source?: ArrayLike<number>): void {
  if (source && source.length >= 16) {
    let valid = true;
    for (let i = 0; i < 16; i++) {
      if (!Number.isFinite(source[i])) {
        valid = false;
        break;
      }
    }
    if (valid) {
      for (let i = 0; i < 16; i++) target[offset + i] = source[i];
      return;
    }
  }
  target.set(IDENTITY_MAT4, offset);
}

interface InternalBatchIdResolver {
  readonly ids?: readonly string[];
  readonly prefix: string;
  readonly count: number;
  readonly startGlobalIndex: number;
}

function resolveBatchInstanceId(
  resolvers: readonly InternalBatchIdResolver[],
  batchIndex: number,
  globalIndex: number,
): string {
  const r = resolvers[batchIndex];
  if (!r) return `inst_${globalIndex}`;
  const localIdx = globalIndex - r.startGlobalIndex;
  if (r.ids && localIdx >= 0 && localIdx < r.ids.length) return r.ids[localIdx];
  return `${r.prefix}${localIdx}`;
}

/**
 * Groups large-assembly part instances sharing `(geometryId, materialId)` into compact
 * `GpuIndirectDrawTemplate` batches and tightly packed 4×4 matrix storage buffers.
 */
export function planAssemblyIndirectBatches(
  parts: readonly AssemblyPartInstance[],
): AssemblyIndirectBatchPlan {
  interface Bucket {
    readonly key: string;
    readonly geometryId: string;
    readonly materialId: string;
    readonly indexCount: number;
    readonly firstIndex: number;
    readonly baseVertex: number;
    readonly items: AssemblyPartInstance[];
  }

  const bucketMap = new Map<string, Bucket>();
  const bucketOrder: Bucket[] = [];
  let hiddenInputParts = 0;
  let visibleInputParts = 0;

  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (part.visible === false || !isFiniteAabb(part.worldBounds) || !(part.indexCount > 0)) {
      hiddenInputParts++;
      continue;
    }
    visibleInputParts++;
    const key = `${part.geometryId}\u0000${part.materialId}`;
    let bucket = bucketMap.get(key);
    if (!bucket) {
      bucket = {
        key,
        geometryId: part.geometryId,
        materialId: part.materialId,
        indexCount: Math.floor(part.indexCount),
        firstIndex: Math.max(0, Math.floor(part.firstIndex ?? 0)),
        baseVertex: Math.floor(part.baseVertex ?? 0),
        items: [],
      };
      bucketMap.set(key, bucket);
      bucketOrder.push(bucket);
    }
    bucket.items.push(part);
  }

  const batches: CompactedAssemblyBatch[] = [];
  const templates: GpuIndirectDrawTemplate[] = [];
  const instances: GpuDrivenInstanceInput[] = new Array(visibleInputParts);
  let instCursor = 0;
  let packedMatrixBytes = 0;

  for (let b = 0; b < bucketOrder.length; b++) {
    const bucket = bucketOrder[b];
    const count = bucket.items.length;
    const worldMatrices = new Float32Array(count * 16);
    const instanceIds: string[] = new Array(count);

    for (let j = 0; j < count; j++) {
      const item = bucket.items[j];
      instanceIds[j] = item.id;
      writeMat4(worldMatrices, j * 16, item.worldMatrix);
      instances[instCursor++] = {
        instanceId: item.id,
        batchIndex: b,
        bounds: item.worldBounds,
        lodBias: item.lodBias,
        flags: item.flags,
      };
    }

    const template: GpuIndirectDrawTemplate = {
      batchId: bucket.key,
      indexCount: bucket.indexCount,
      firstIndex: bucket.firstIndex,
      baseVertex: bucket.baseVertex,
      maxInstances: count,
    };
    templates.push(template);
    batches.push({
      batchIndex: b,
      key: bucket.key,
      geometryId: bucket.geometryId,
      materialId: bucket.materialId,
      template,
      instanceIds,
      worldMatrices,
    });
    packedMatrixBytes += worldMatrices.byteLength;
  }

  const packedInstances = packGpuInstancesBuffer(instances);
  const naiveDrawCalls = visibleInputParts;
  const batchedDrawCalls = batches.length;
  const drawCallReductionPct =
    naiveDrawCalls > 0
      ? Number((((naiveDrawCalls - batchedDrawCalls) / naiveDrawCalls) * 100).toFixed(2))
      : 0;

  return {
    batches,
    templates,
    instances,
    packedInstances,
    totalInputParts: parts.length,
    visibleInputParts,
    hiddenInputParts,
    naiveDrawCalls,
    batchedDrawCalls,
    drawCallReductionPct,
    packedMatrixBytes,
  };
}

/**
 * Packs pre-grouped `AssemblyPackedBatchInput[]` directly into a 64-byte-stride
 * `PackedGpuInstanceBuffer` (optionally reusing `arenaBuffer`) with zero per-instance
 * JS object allocations and zero-copy `worldMatrices` views.
 */
export function planAssemblyPackedBatches(
  inputs: readonly AssemblyPackedBatchInput[],
  arenaBuffer?: ArrayBuffer,
): {
  readonly plan: AssemblyIndirectBatchPlan;
  readonly arenaBuffer: ArrayBuffer;
  readonly idResolvers: readonly InternalBatchIdResolver[];
} {
  let totalInputParts = 0;
  let maxPossibleVisible = 0;
  for (let bi = 0; bi < inputs.length; bi++) {
    const inp = inputs[bi];
    const rawCount = inp.instanceCount ?? Math.floor(inp.worldMatrices.length / 16);
    const count = Math.max(0, Math.min(rawCount, Math.floor(inp.worldMatrices.length / 16)));
    totalInputParts += count;
    if (inp.indexCount > 0 && inp.flags !== 0) {
      maxPossibleVisible += count;
    }
  }

  const requiredBytes = maxPossibleVisible * GPU_INSTANCE_STRIDE_WORDS * 4;
  const backing =
    arenaBuffer && arenaBuffer.byteLength >= requiredBytes
      ? arenaBuffer
      : new ArrayBuffer(requiredBytes);
  const fullF32 = new Float32Array(backing, 0, maxPossibleVisible * GPU_INSTANCE_STRIDE_WORDS);
  const fullU32 = new Uint32Array(backing, 0, maxPossibleVisible * GPU_INSTANCE_STRIDE_WORDS);

  const batches: CompactedAssemblyBatch[] = [];
  const templates: GpuIndirectDrawTemplate[] = [];
  const idResolvers: InternalBatchIdResolver[] = [];
  let visibleCursor = 0;
  let hiddenInputParts = 0;
  let packedMatrixBytes = 0;

  for (let bi = 0; bi < inputs.length; bi++) {
    const inp = inputs[bi];
    const rawCount = inp.instanceCount ?? Math.floor(inp.worldMatrices.length / 16);
    const count = Math.max(0, Math.min(rawCount, Math.floor(inp.worldMatrices.length / 16)));
    if (count === 0 || !(inp.indexCount > 0) || inp.flags === 0) {
      hiddenInputParts += count;
      continue;
    }

    const batchIndex = batches.length;
    const key = `${inp.geometryId}\u0000${inp.materialId}`;
    const m = inp.worldMatrices;
    const local = inp.localBounds;
    const explicitBounds = inp.worldBounds;
    const hasLocal = local !== undefined && isFiniteAabb(local);
    const hasExplicit = explicitBounds !== undefined && explicitBounds.length >= count * 6;
    if (!hasLocal && !hasExplicit) {
      hiddenInputParts += count;
      continue;
    }

    const l0 = hasLocal ? local![0] : 0;
    const l1 = hasLocal ? local![1] : 0;
    const l2 = hasLocal ? local![2] : 0;
    const h0 = hasLocal ? local![3] : 0;
    const h1 = hasLocal ? local![4] : 0;
    const h2 = hasLocal ? local![5] : 0;

    const lodBias = inp.lodBias ?? 1.0;
    const flags = (inp.flags ?? 1) >>> 0;
    const startGlobal = visibleCursor;
    let batchVisible = 0;

    for (let j = 0; j < count; j++) {
      let minX: number, minY: number, minZ: number;
      let maxX: number, maxY: number, maxZ: number;

      if (hasLocal) {
        const mOff = j * 16;
        minX = m[mOff + 12]; maxX = minX;
        minY = m[mOff + 13]; maxY = minY;
        minZ = m[mOff + 14]; maxZ = minZ;

        const m0 = m[mOff], m1 = m[mOff + 1], m2 = m[mOff + 2];
        const x0a = m0 * l0, x0b = m0 * h0;
        minX += x0a < x0b ? x0a : x0b; maxX += x0a > x0b ? x0a : x0b;
        const y0a = m1 * l0, y0b = m1 * h0;
        minY += y0a < y0b ? y0a : y0b; maxY += y0a > y0b ? y0a : y0b;
        const z0a = m2 * l0, z0b = m2 * h0;
        minZ += z0a < z0b ? z0a : z0b; maxZ += z0a > z0b ? z0a : z0b;

        const m4 = m[mOff + 4], m5 = m[mOff + 5], m6 = m[mOff + 6];
        const x1a = m4 * l1, x1b = m4 * h1;
        minX += x1a < x1b ? x1a : x1b; maxX += x1a > x1b ? x1a : x1b;
        const y1a = m5 * l1, y1b = m5 * h1;
        minY += y1a < y1b ? y1a : y1b; maxY += y1a > y1b ? y1a : y1b;
        const z1a = m6 * l1, z1b = m6 * h1;
        minZ += z1a < z1b ? z1a : z1b; maxZ += z1a > z1b ? z1a : z1b;

        const m8 = m[mOff + 8], m9 = m[mOff + 9], m10 = m[mOff + 10];
        const x2a = m8 * l2, x2b = m8 * h2;
        minX += x2a < x2b ? x2a : x2b; maxX += x2a > x2b ? x2a : x2b;
        const y2a = m9 * l2, y2b = m9 * h2;
        minY += y2a < y2b ? y2a : y2b; maxY += y2a > y2b ? y2a : y2b;
        const z2a = m10 * l2, z2b = m10 * h2;
        minZ += z2a < z2b ? z2a : z2b; maxZ += z2a > z2b ? z2a : z2b;
      } else {
        const bOff = j * 6;
        minX = explicitBounds![bOff];
        minY = explicitBounds![bOff + 1];
        minZ = explicitBounds![bOff + 2];
        maxX = explicitBounds![bOff + 3];
        maxY = explicitBounds![bOff + 4];
        maxZ = explicitBounds![bOff + 5];
      }

      if (!isFiniteAabbCoords(minX, minY, minZ, maxX, maxY, maxZ)) {
        hiddenInputParts++;
        continue;
      }

      const globalIdx = visibleCursor++;
      batchVisible++;
      const base = globalIdx * GPU_INSTANCE_STRIDE_WORDS;

      fullF32[base + 0] = minX;
      fullF32[base + 1] = minY;
      fullF32[base + 2] = minZ;
      fullU32[base + 3] = batchIndex >>> 0;

      fullF32[base + 4] = maxX;
      fullF32[base + 5] = maxY;
      fullF32[base + 6] = maxZ;
      fullU32[base + 7] = flags;

      const dx = maxX - minX;
      const dy = maxY - minY;
      const dz = maxZ - minZ;
      fullF32[base + 8] = 0.5 * (minX + maxX);
      fullF32[base + 9] = 0.5 * (minY + maxY);
      fullF32[base + 10] = 0.5 * (minZ + maxZ);
      fullF32[base + 11] = 0.5 * Math.hypot(dx, dy, dz);

      fullF32[base + 12] = lodBias;
      fullU32[base + 13] = globalIdx >>> 0;
      fullU32[base + 14] = 0;
      fullU32[base + 15] = 0;
    }

    if (batchVisible === 0) continue;

    const neededFloats = count * 16;
    const worldMatrices = inp.copyMatrices
      ? m.slice(0, neededFloats)
      : (m.length === neededFloats ? m : m.subarray(0, neededFloats));

    const template: GpuIndirectDrawTemplate = {
      batchId: key,
      indexCount: Math.floor(inp.indexCount),
      firstIndex: Math.max(0, Math.floor(inp.firstIndex ?? 0)),
      baseVertex: Math.floor(inp.baseVertex ?? 0),
      maxInstances: batchVisible,
    };
    templates.push(template);

    const prefix = inp.idPrefix ?? `${inp.geometryId}/`;
    const providedIds = inp.instanceIds;
    idResolvers.push({
      ids: providedIds,
      prefix,
      count: batchVisible,
      startGlobalIndex: startGlobal,
    });

    let cachedIds: readonly string[] | undefined = providedIds;
    const compactedBatch: CompactedAssemblyBatch = {
      batchIndex,
      key,
      geometryId: inp.geometryId,
      materialId: inp.materialId,
      template,
      worldMatrices,
      get instanceIds(): readonly string[] {
        if (!cachedIds) {
          const arr = new Array<string>(batchVisible);
          for (let k = 0; k < batchVisible; k++) arr[k] = `${prefix}${k}`;
          cachedIds = arr;
        }
        return cachedIds;
      },
    };

    batches.push(compactedBatch);
    packedMatrixBytes += batchVisible * 16 * 4;
  }

  const finalWords = visibleCursor * GPU_INSTANCE_STRIDE_WORDS;
  const packedInstances: PackedGpuInstanceBuffer = {
    float32: visibleCursor === maxPossibleVisible ? fullF32 : fullF32.subarray(0, finalWords),
    uint32: visibleCursor === maxPossibleVisible ? fullU32 : fullU32.subarray(0, finalWords),
    instanceCount: visibleCursor,
    byteLength: finalWords * 4,
  };

  const naiveDrawCalls = visibleCursor;
  const batchedDrawCalls = batches.length;
  const drawCallReductionPct =
    naiveDrawCalls > 0
      ? Number((((naiveDrawCalls - batchedDrawCalls) / naiveDrawCalls) * 100).toFixed(2))
      : 0;

  let lazyInstances: readonly GpuDrivenInstanceInput[] | undefined;
  const plan: AssemblyIndirectBatchPlan = {
    batches,
    templates,
    packedInstances,
    totalInputParts,
    visibleInputParts: visibleCursor,
    hiddenInputParts,
    naiveDrawCalls,
    batchedDrawCalls,
    drawCallReductionPct,
    packedMatrixBytes,
    get instances(): readonly GpuDrivenInstanceInput[] {
      if (!lazyInstances) {
        const arr = new Array<GpuDrivenInstanceInput>(visibleCursor);
        const f32 = packedInstances.float32;
        const u32 = packedInstances.uint32;
        for (let i = 0; i < visibleCursor; i++) {
          const base = i * GPU_INSTANCE_STRIDE_WORDS;
          const bIdx = u32[base + 3];
          arr[i] = {
            instanceId: resolveBatchInstanceId(idResolvers, bIdx, i),
            batchIndex: bIdx,
            bounds: [
              f32[base], f32[base + 1], f32[base + 2],
              f32[base + 4], f32[base + 5], f32[base + 6],
            ],
            lodBias: f32[base + 12],
            flags: u32[base + 7],
          };
        }
        lazyInstances = arr;
      }
      return lazyInstances;
    },
  };

  return { plan, arenaBuffer: backing, idResolvers };
}

function classifyBoundsCoords(
  b0: number,
  b1: number,
  b2: number,
  b3: number,
  b4: number,
  b5: number,
  camera: GpuDrivenCullCamera,
  pyramid: HiZPyramid | undefined,
  minScreenPixels: number,
  occlusionDepthBias: number,
): InstanceCullClassification {
  const m = camera.viewProj;
  let allLeft = true;
  let allRight = true;
  let allBottom = true;
  let allTop = true;
  let allNear = true;
  let allFar = true;
  let anyInFront = false;
  let minNdcX = Infinity;
  let maxNdcX = -Infinity;
  let minNdcY = Infinity;
  let maxNdcY = -Infinity;

  for (let c = 0; c < 8; c++) {
    const x = (c & 1) ? b3 : b0;
    const y = (c & 2) ? b4 : b1;
    const z = (c & 4) ? b5 : b2;
    const cx = m[0] * x + m[4] * y + m[8] * z + m[12];
    const cy = m[1] * x + m[5] * y + m[9] * z + m[13];
    const cz = m[2] * x + m[6] * y + m[10] * z + m[14];
    const cw = m[3] * x + m[7] * y + m[11] * z + m[15];

    if (cx >= -cw) allLeft = false;
    if (cx <= cw) allRight = false;
    if (cy >= -cw) allBottom = false;
    if (cy <= cw) allTop = false;
    if (cz >= 0) allNear = false;
    if (cz <= cw) allFar = false;

    if (cw > 1e-5) {
      anyInFront = true;
      const invW = 1 / cw;
      const nx = cx * invW;
      const ny = cy * invW;
      if (nx < minNdcX) minNdcX = nx;
      if (nx > maxNdcX) maxNdcX = nx;
      if (ny < minNdcY) minNdcY = ny;
      if (ny > maxNdcY) maxNdcY = ny;
    }
  }

  if (allLeft || allRight || allBottom || allTop || allNear || allFar || !anyInFront) {
    return 'frustum';
  }

  if (minScreenPixels > 0) {
    const wPx = (maxNdcX - minNdcX) * 0.5 * camera.viewportWidth;
    const hPx = (maxNdcY - minNdcY) * 0.5 * camera.viewportHeight;
    if (Math.max(wPx, hPx) < minScreenPixels) {
      return 'subpixel';
    }
  }

  const boundsTuple: GpuAabb3 = [b0, b1, b2, b3, b4, b5];
  if (pyramid && testAabbHiZOcclusion(boundsTuple, camera.viewProj, pyramid, occlusionDepthBias)) {
    return 'hiz';
  }

  return 'visible';
}

/**
 * Standardized GPU-driven assembly scene renderer unifying indirect draw compaction,
 * Hi-Z occlusion culling, section clipping state, and highlight/ghost overlays.
 */
export class AssemblySceneRenderer {
  readonly indirect: GpuDrivenIndirectController;
  readonly minScreenPixels: number;
  readonly occlusionDepthBias: number;

  private batchPlan: AssemblyIndirectBatchPlan = planAssemblyIndirectBatches([]);
  private instanceArena = new ArrayBuffer(0);
  private idResolvers: readonly InternalBatchIdResolver[] | null = null;
  private hiZPyramid: HiZPyramid | undefined;
  private sectionClip: ClipPlane | null = null;
  private selectedIds = new Set<string>();
  private hoveredId: string | null = null;
  private ghostIds = new Set<string>();

  constructor(options: AssemblySceneRendererOptions = {}) {
    this.indirect = new GpuDrivenIndirectController({
      enableHiZ: options.enableHiZ ?? true,
      reverseZ: options.reverseZ ?? false,
      workgroupSize: options.workgroupSize ?? 64,
    });
    this.minScreenPixels = options.minScreenPixels ?? 0.75;
    this.occlusionDepthBias = options.occlusionDepthBias ?? 1e-4;
  }

  /** Replaces the active assembly scene parts and rebuilds compacted instanced indirect batches. */
  setParts(parts: readonly AssemblyPartInstance[]): AssemblyIndirectBatchPlan {
    this.idResolvers = null;
    this.batchPlan = planAssemblyIndirectBatches(parts);
    return this.batchPlan;
  }

  /**
   * Zero-object Structure-of-Arrays fast path: packs pre-batched `Float32Array` world transforms
   * and local/world AABBs straight into the reusable 64-byte WGSL instance storage arena.
   */
  setPackedBatches(batches: readonly AssemblyPackedBatchInput[]): AssemblyIndirectBatchPlan {
    const built = planAssemblyPackedBatches(batches, this.instanceArena);
    this.instanceArena = built.arenaBuffer;
    this.idResolvers = built.idResolvers;
    this.batchPlan = built.plan;
    return this.batchPlan;
  }

  getBatchPlan(): AssemblyIndirectBatchPlan {
    return this.batchPlan;
  }

  /** Updates the hierarchical-Z depth pyramid from the previous frame's depth prepass. */
  updateDepthPyramid(
    depthLevel0: Float32Array,
    width: number,
    height: number,
    reverseZ = false,
  ): HiZPyramid {
    this.hiZPyramid = buildHiZPyramid(depthLevel0, width, height, reverseZ);
    return this.hiZPyramid;
  }

  clearDepthPyramid(): void {
    this.hiZPyramid = undefined;
  }

  getDepthPyramid(): HiZPyramid | undefined {
    return this.hiZPyramid;
  }

  setSectionClip(clip: ClipPlane | null): void {
    this.sectionClip = clip
      ? {
          normal: [clip.normal[0], clip.normal[1], clip.normal[2]],
          offset: clip.offset,
          ...(clip.cap !== undefined ? { cap: clip.cap } : {}),
        }
      : null;
  }

  getSectionClip(): ClipPlane | null {
    return this.sectionClip;
  }

  setSelection(ids: Iterable<string>): void {
    this.selectedIds = new Set(ids);
  }

  setHover(id: string | null): void {
    this.hoveredId = id;
  }

  setGhosts(ids: Iterable<string>): void {
    this.ghostIds = new Set(ids);
  }

  getHighlightState(): SceneHighlightState {
    return {
      selectedIds: this.selectedIds,
      hoveredId: this.hoveredId,
      ghostIds: this.ghostIds,
    };
  }

  /** Runs frustum + sub-pixel + Hi-Z occlusion culling and returns the frame's indirect dispatch plan + telemetry. */
  prepareFrame(camera: GpuDrivenCullCamera): SceneRenderFramePlan {
    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const indirectPlan = this.indirect.preparePackedFrame(
      this.batchPlan.templates,
      this.batchPlan.packedInstances,
      camera,
      this.hiZPyramid,
      {
        minScreenPixels: this.minScreenPixels,
        occlusionDepthBias: this.occlusionDepthBias,
      },
    );
    const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const naiveDrawCalls = this.batchPlan.naiveDrawCalls;
    const indirectDrawCalls = indirectPlan.totalDrawCalls;
    const drawCallReductionPct =
      naiveDrawCalls > 0
        ? Number((((naiveDrawCalls - indirectDrawCalls) / naiveDrawCalls) * 100).toFixed(2))
        : 0;

    return {
      indirectPlan,
      telemetry: {
        totalParts: this.batchPlan.visibleInputParts,
        visibleParts: indirectPlan.visibleCount,
        frustumCulled: indirectPlan.cull.stats.frustumCulled,
        hiZOccluded: indirectPlan.cull.stats.hiZOccluded,
        subPixelCulled: indirectPlan.cull.stats.subPixelCulled,
        naiveDrawCalls,
        indirectDrawCalls,
        drawCallReductionPct,
        cullRatio: indirectPlan.cull.stats.cullRatio,
        cullTimeMs: Number((t1 - t0).toFixed(3)),
        hiZActive: this.hiZPyramid !== undefined,
      },
      sectionClip: this.sectionClip,
      highlight: {
        selectedCount: this.selectedIds.size,
        hoveredId: this.hoveredId,
        ghostCount: this.ghostIds.size,
      },
    };
  }

  /** Encodes compacted `drawIndexedIndirect` commands into a WebGPU render pass encoder. */
  encodePass(
    renderPass: { drawIndexedIndirect(indirectBuffer: unknown, indirectOffset: number): void },
    indirectBuffer: unknown,
    framePlan: SceneRenderFramePlan,
  ): number {
    return this.indirect.encodeIndirectDraws(renderPass, indirectBuffer, framePlan.indirectPlan);
  }

  /**
   * Returns deterministic per-instance cull classifications (`visible | frustum | hiz | subpixel`)
   * for visual debugging overlays and assembly culling diagnostics.
   */
  classifyInstances(camera: GpuDrivenCullCamera): readonly {
    readonly instanceId: string;
    readonly batchIndex: number;
    readonly bounds: GpuAabb3;
    readonly status: InstanceCullClassification;
  }[] {
    const packed = this.batchPlan.packedInstances;
    const count = packed.instanceCount;
    const f32 = packed.float32;
    const u32 = packed.uint32;
    const resolvers = this.idResolvers;
    const legacyInstances = resolvers ? null : this.batchPlan.instances;

    const out = new Array<{
      readonly instanceId: string;
      readonly batchIndex: number;
      readonly bounds: GpuAabb3;
      readonly status: InstanceCullClassification;
    }>(count);

    for (let i = 0; i < count; i++) {
      const base = i * GPU_INSTANCE_STRIDE_WORDS;
      const b0 = f32[base], b1 = f32[base + 1], b2 = f32[base + 2];
      const b3 = f32[base + 4], b4 = f32[base + 5], b5 = f32[base + 6];
      const batchIndex = u32[base + 3];
      const instanceId = resolvers
        ? resolveBatchInstanceId(resolvers, batchIndex, i)
        : legacyInstances![i].instanceId;
      const bounds: GpuAabb3 = legacyInstances
        ? legacyInstances[i].bounds
        : [b0, b1, b2, b3, b4, b5];

      out[i] = {
        instanceId,
        batchIndex,
        bounds,
        status: classifyBoundsCoords(
          b0, b1, b2, b3, b4, b5,
          camera,
          this.hiZPyramid,
          this.minScreenPixels,
          this.occlusionDepthBias,
        ),
      };
    }
    return out;
  }
}
