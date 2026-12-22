// GPU-driven Multi-Draw Indirect & Hi-Z occlusion culling pass controller (#1549).
import {
  DRAW_INDEXED_INDIRECT_STRIDE_U32,
  buildGpuDrivenCullWgsl,
  buildHiZDownsampleWgsl,
  createGpuDrivenCullScratch,
  executeGpuDrivenCullPass,
  executePackedGpuDrivenCullPass,
  type GpuDrivenCullCamera,
  type GpuDrivenCullOptions,
  type GpuDrivenCullResult,
  type GpuDrivenCullScratch,
  type GpuDrivenInstanceInput,
  type GpuIndirectDrawTemplate,
  type HiZPyramid,
  type PackedGpuInstanceBuffer,
} from '../engine/gpu-driven-rendering.js';

export interface IndirectDrawDispatchRecord {
  readonly batchIndex: number;
  readonly byteOffset: number;
  readonly indexCount: number;
  readonly instanceCount: number;
  readonly firstInstance: number;
}

export interface GpuDrivenIndirectFramePlan {
  readonly cull: GpuDrivenCullResult;
  readonly dispatches: readonly IndirectDrawDispatchRecord[];
  readonly totalDrawCalls: number;
  readonly culledCount: number;
  readonly visibleCount: number;
}

function buildFramePlanFromCull(
  batchCount: number,
  totalInstances: number,
  cull: GpuDrivenCullResult,
): GpuDrivenIndirectFramePlan {
  const dispatches: IndirectDrawDispatchRecord[] = [];
  for (let b = 0; b < batchCount; b++) {
    const base = b * DRAW_INDEXED_INDIRECT_STRIDE_U32;
    const indexCount = cull.indirectArgs[base];
    const instanceCount = cull.indirectArgs[base + 1];
    const firstInstance = cull.indirectArgs[base + 4];
    if (instanceCount > 0 && indexCount > 0) {
      dispatches.push({
        batchIndex: b,
        byteOffset: base * 4,
        indexCount,
        instanceCount,
        firstInstance,
      });
    }
  }
  return {
    cull,
    dispatches,
    totalDrawCalls: dispatches.length,
    culledCount: totalInstances - cull.stats.visibleInstances,
    visibleCount: cull.stats.visibleInstances,
  };
}

/**
 * Coordinates GPU-driven `drawIndexedIndirect` + Hi-Z occlusion culling inside `@barocss/gpu`
 * viewers, collapsing thousands of assembly instances into compact per-batch indirect draw args.
 */
export class GpuDrivenIndirectController {
  readonly cullWgsl: string;
  readonly hiZDownsampleWgsl: string;
  private readonly cullScratch: GpuDrivenCullScratch = createGpuDrivenCullScratch();

  constructor(options: { readonly enableHiZ?: boolean; readonly reverseZ?: boolean; readonly workgroupSize?: number } = {}) {
    this.cullWgsl = buildGpuDrivenCullWgsl(options);
    this.hiZDownsampleWgsl = buildHiZDownsampleWgsl({
      reverseZ: options.reverseZ ?? false,
      workgroupSizeX: 8,
      workgroupSizeY: 8,
    });
  }

  /** Evaluates frustum + optional Hi-Z occlusion culling and prepares indirect draw dispatch offsets. */
  prepareFrame(
    batches: readonly GpuIndirectDrawTemplate[],
    instances: readonly GpuDrivenInstanceInput[],
    camera: GpuDrivenCullCamera,
    hiZPyramid?: HiZPyramid,
    options?: Omit<GpuDrivenCullOptions, 'hiZPyramid'>,
  ): GpuDrivenIndirectFramePlan {
    const cull = executeGpuDrivenCullPass(batches, instances, camera, {
      ...options,
      hiZPyramid,
    });
    return buildFramePlanFromCull(batches.length, instances.length, cull);
  }

  /**
   * Zero-allocation strided culling pass operating directly on a `PackedGpuInstanceBuffer`
   * and reusing this controller's internal `GpuDrivenCullScratch` buffers across frames.
   */
  preparePackedFrame(
    batches: readonly GpuIndirectDrawTemplate[],
    packedInstances: PackedGpuInstanceBuffer,
    camera: GpuDrivenCullCamera,
    hiZPyramid?: HiZPyramid,
    options?: Omit<GpuDrivenCullOptions, 'hiZPyramid'>,
  ): GpuDrivenIndirectFramePlan {
    const cull = executePackedGpuDrivenCullPass(
      batches,
      packedInstances,
      camera,
      {
        ...options,
        hiZPyramid,
      },
      this.cullScratch,
    );
    return buildFramePlanFromCull(batches.length, packedInstances.instanceCount, cull);
  }

  /** Encodes `drawIndexedIndirect` commands for every non-empty batch in a WebGPU render pass. */
  encodeIndirectDraws(
    renderPass: { drawIndexedIndirect(indirectBuffer: unknown, indirectOffset: number): void },
    indirectBuffer: unknown,
    plan: GpuDrivenIndirectFramePlan,
  ): number {
    for (let i = 0; i < plan.dispatches.length; i++) {
      renderPass.drawIndexedIndirect(indirectBuffer, plan.dispatches[i].byteOffset);
    }
    return plan.dispatches.length;
  }
}
