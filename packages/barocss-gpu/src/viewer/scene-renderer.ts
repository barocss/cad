/**
 * Shared GPU-driven `AssemblySceneRenderer` and instanced indirect batch planner (#1703 Phase 2).
 *
 * Unifies large-assembly GPU-driven `drawIndexedIndirect` culling, Hi-Z occlusion, instanced
 * `(geometryId, materialId)` batch compaction, section clipping state, and selection/highlight
 * overlays across `@barocss/gpu`, `@barocss/viewer`, and `apps/cad-studio`.
 */
import {
  buildHiZPyramid,
  testAabbHiZOcclusion,
  type GpuAabb3,
  type GpuDrivenCullCamera,
  type GpuDrivenInstanceInput,
  type GpuIndirectDrawTemplate,
  type HiZPyramid,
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
  const instances: GpuDrivenInstanceInput[] = [];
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
      instances.push({
        instanceId: item.id,
        batchIndex: b,
        bounds: item.worldBounds,
        lodBias: item.lodBias,
        flags: item.flags,
      });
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
    totalInputParts: parts.length,
    visibleInputParts,
    hiddenInputParts,
    naiveDrawCalls,
    batchedDrawCalls,
    drawCallReductionPct,
    packedMatrixBytes,
  };
}

function classifySingleBounds(
  bounds: GpuAabb3,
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
    const x = (c & 1) ? bounds[3] : bounds[0];
    const y = (c & 2) ? bounds[4] : bounds[1];
    const z = (c & 4) ? bounds[5] : bounds[2];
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

  if (pyramid && testAabbHiZOcclusion(bounds, camera.viewProj, pyramid, occlusionDepthBias)) {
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
    this.batchPlan = planAssemblyIndirectBatches(parts);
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
    const indirectPlan = this.indirect.prepareFrame(
      this.batchPlan.templates,
      this.batchPlan.instances,
      camera,
      this.hiZPyramid,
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
    const out = new Array<{
      readonly instanceId: string;
      readonly batchIndex: number;
      readonly bounds: GpuAabb3;
      readonly status: InstanceCullClassification;
    }>(this.batchPlan.instances.length);

    for (let i = 0; i < this.batchPlan.instances.length; i++) {
      const inst = this.batchPlan.instances[i];
      out[i] = {
        instanceId: inst.instanceId,
        batchIndex: inst.batchIndex,
        bounds: inst.bounds,
        status: classifySingleBounds(
          inst.bounds,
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
