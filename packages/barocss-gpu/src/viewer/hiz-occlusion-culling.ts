export type Vec3Tuple = readonly [number, number, number];

export interface Aabb3D {
  readonly min: Vec3Tuple;
  readonly max: Vec3Tuple;
}

export interface HiZPyramidLevel {
  readonly width: number;
  readonly height: number;
  readonly depths: Float32Array;
}

export interface HiZPyramid {
  readonly baseWidth: number;
  readonly baseHeight: number;
  readonly levels: readonly HiZPyramidLevel[];
}

export interface ProjectedAabb {
  readonly minX: number; // NDC [-1, 1] or normalized [0, 1] screen UV
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
  readonly minDepth: number; // [0, 1], 0 = near, 1 = far
  readonly visible: boolean;
}

export interface MeshletCluster {
  readonly id: number;
  readonly instanceId: number;
  readonly aabb: Aabb3D;
  readonly indexCount: number;
  readonly firstIndex: number;
  readonly baseVertex: number;
  readonly lodLevel: number;
  readonly triangleCount: number;
}

export interface DrawIndexedIndirectArgs {
  readonly indexCount: number;
  readonly instanceCount: number;
  readonly firstIndex: number;
  readonly baseVertex: number;
  readonly firstInstance: number;
}

export interface HiZCullOptions {
  /** Small depth bias subtracted from cluster minDepth to avoid false self-occlusion. */
  readonly depthBias?: number;
  /** Maximum LOD level considered when selecting meshlet clusters. */
  readonly maxLod?: number;
  /** Screen-space pixel threshold for switching from LOD 0 to LOD 1. */
  readonly baseLodThresholdPx?: number;
}

export interface HiZCullResult {
  readonly visibleClusterIds: number[];
  readonly culledCount: number;
  readonly lodCounts: Record<number, number>;
  readonly indirectArgs: Uint32Array;
  readonly drawCount: number;
}

/** Standard pre-clustered meshlet size (64 triangles = 192 indices). */
export const MESHLET_MAX_TRIANGLES = 64;
export const DRAW_INDEXED_INDIRECT_U32_STRIDE = 5;

/**
 * Builds a conservative max-depth Hierarchical-Z (Hi-Z) mip pyramid.
 * Standard depth convention: 0.0 is near, 1.0 is far. Each mip stores the
 * maximum (farthest) depth of its 2x2 (or edge-clamped 3x2/2x3) footprint so
 * an AABB whose nearest depth exceeds the mip depth is guaranteed occluded.
 */
export function buildHiZPyramid(
  depthBuffer: ArrayLike<number>,
  width: number,
  height: number,
): HiZPyramid {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new Error('Hi-Z pyramid width and height must be positive integers');
  }
  if (depthBuffer.length !== width * height) {
    throw new Error(
      `depthBuffer length (${depthBuffer.length}) must equal width*height (${width * height})`,
    );
  }

  const base = new Float32Array(width * height);
  for (let i = 0; i < base.length; i++) {
    const d = depthBuffer[i];
    if (!Number.isFinite(d)) {
      throw new Error(`depthBuffer contains non-finite value at index ${i}`);
    }
    base[i] = Math.max(0, Math.min(1, d));
  }

  const levels: HiZPyramidLevel[] = [{ width, height, depths: base }];
  let prevW = width;
  let prevH = height;
  let prev = base;

  while (prevW > 1 || prevH > 1) {
    const nextW = Math.max(1, Math.floor(prevW / 2));
    const nextH = Math.max(1, Math.floor(prevH / 2));
    const next = new Float32Array(nextW * nextH);

    for (let y = 0; y < nextH; y++) {
      const y0 = y * 2;
      const y1 = Math.min(prevH - 1, y0 + 1);
      const y2 = y === nextH - 1 && prevH % 2 === 1 ? prevH - 1 : y1;
      for (let x = 0; x < nextW; x++) {
        const x0 = x * 2;
        const x1 = Math.min(prevW - 1, x0 + 1);
        const x2 = x === nextW - 1 && prevW % 2 === 1 ? prevW - 1 : x1;
        let maxD = 0;
        for (const sy of [y0, y1, y2]) {
          const row = sy * prevW;
          for (const sx of [x0, x1, x2]) {
            const v = prev[row + sx];
            if (v > maxD) maxD = v;
          }
        }
        next[y * nextW + x] = maxD;
      }
    }

    levels.push({ width: nextW, height: nextH, depths: next });
    prevW = nextW;
    prevH = nextH;
    prev = next;
  }

  return { baseWidth: width, baseHeight: height, levels };
}

/**
 * Selects a meshlet cluster LOD level from projected screen-space extent (px).
 * LOD 0 is full detail; each step halves the projected-size threshold.
 */
export function selectMeshletLod(
  projectedSizePx: number,
  maxLod: number = 3,
  baseThresholdPx: number = 128,
): number {
  if (!Number.isFinite(projectedSizePx) || projectedSizePx < 0) {
    throw new Error('projectedSizePx must be a non-negative finite number');
  }
  if (!Number.isInteger(maxLod) || maxLod < 0) {
    throw new Error('maxLod must be a non-negative integer');
  }
  if (!Number.isFinite(baseThresholdPx) || baseThresholdPx <= 0) {
    throw new Error('baseThresholdPx must be a positive finite number');
  }

  let threshold = baseThresholdPx;
  for (let lod = 0; lod < maxLod; lod++) {
    if (projectedSizePx >= threshold) return lod;
    threshold *= 0.5;
  }
  return maxLod;
}

/**
 * Packs WebGPU drawIndexedIndirect arguments (5 uint32 values = 20 bytes each).
 */
export function packDrawIndexedIndirectArgs(
  draws: readonly DrawIndexedIndirectArgs[],
): Uint32Array {
  const out = new Uint32Array(draws.length * DRAW_INDEXED_INDIRECT_U32_STRIDE);
  for (let i = 0; i < draws.length; i++) {
    const d = draws[i];
    const base = i * DRAW_INDEXED_INDIRECT_U32_STRIDE;
    out[base + 0] = d.indexCount >>> 0;
    out[base + 1] = d.instanceCount >>> 0;
    out[base + 2] = d.firstIndex >>> 0;
    out[base + 3] = d.baseVertex >>> 0;
    out[base + 4] = d.firstInstance >>> 0;
  }
  return out;
}

function sampleHiZMaxDepth(
  pyramid: HiZPyramid,
  minU: number,
  minV: number,
  maxU: number,
  maxV: number,
): number {
  const u0 = Math.max(0, Math.min(1, minU));
  const v0 = Math.max(0, Math.min(1, minV));
  const u1 = Math.max(u0, Math.min(1, maxU));
  const v1 = Math.max(v0, Math.min(1, maxV));

  const spanPx = Math.max(
    (u1 - u0) * pyramid.baseWidth,
    (v1 - v0) * pyramid.baseHeight,
    1,
  );
  const mip = Math.min(
    pyramid.levels.length - 1,
    Math.max(0, Math.ceil(Math.log2(spanPx))),
  );
  const level = pyramid.levels[mip];

  const x0 = Math.min(level.width - 1, Math.floor(u0 * level.width));
  const x1 = Math.min(level.width - 1, Math.floor(u1 * (level.width - 1e-6)));
  const y0 = Math.min(level.height - 1, Math.floor(v0 * level.height));
  const y1 = Math.min(level.height - 1, Math.floor(v1 * (level.height - 1e-6)));

  let maxD = 0;
  for (let y = y0; y <= y1; y++) {
    const row = y * level.width;
    for (let x = x0; x <= x1; x++) {
      const d = level.depths[row + x];
      if (d > maxD) maxD = d;
    }
  }
  return maxD;
}

/**
 * Evaluates meshlet clusters against a Hi-Z depth pyramid, culling occluded or
 * off-screen clusters and emitting compacted drawIndexedIndirect arguments.
 */
export function cullMeshletsAgainstHiZ(
  clusters: readonly MeshletCluster[],
  pyramid: HiZPyramid,
  projectAabb: (aabb: Aabb3D) => ProjectedAabb,
  options: HiZCullOptions = {},
): HiZCullResult {
  const depthBias = options.depthBias ?? 1e-4;
  const maxLod = options.maxLod ?? 3;
  const baseLodThresholdPx = options.baseLodThresholdPx ?? 128;

  const visibleClusterIds: number[] = [];
  const draws: DrawIndexedIndirectArgs[] = [];
  const lodCounts: Record<number, number> = {};
  let culledCount = 0;

  for (const cluster of clusters) {
    const proj = projectAabb(cluster.aabb);
    if (!proj.visible || proj.maxX < 0 || proj.minX > 1 || proj.maxY < 0 || proj.minY > 1) {
      culledCount++;
      continue;
    }

    const occluderDepth = sampleHiZMaxDepth(
      pyramid,
      proj.minX,
      proj.minY,
      proj.maxX,
      proj.maxY,
    );
    if (proj.minDepth - depthBias > occluderDepth) {
      culledCount++;
      continue;
    }

    const widthPx = Math.max(0, (proj.maxX - proj.minX) * pyramid.baseWidth);
    const heightPx = Math.max(0, (proj.maxY - proj.minY) * pyramid.baseHeight);
    const desiredLod = selectMeshletLod(Math.max(widthPx, heightPx), maxLod, baseLodThresholdPx);
    if (cluster.lodLevel !== desiredLod) {
      continue;
    }

    visibleClusterIds.push(cluster.id);
    lodCounts[cluster.lodLevel] = (lodCounts[cluster.lodLevel] ?? 0) + 1;
    draws.push({
      indexCount: cluster.indexCount,
      instanceCount: 1,
      firstIndex: cluster.firstIndex,
      baseVertex: cluster.baseVertex,
      firstInstance: cluster.instanceId,
    });
  }

  return {
    visibleClusterIds,
    culledCount,
    lodCounts,
    indirectArgs: packDrawIndexedIndirectArgs(draws),
    drawCount: draws.length,
  };
}

export const HIZ_DOWNSAMPLE_WGSL = /* wgsl */ `
@group(0) @binding(0) var srcDepth: texture_2d<f32>;
@group(0) @binding(1) var dstDepth: texture_storage_2d<r32float, write>;

@compute @workgroup_size(8, 8, 1)
fn cs_hiz_downsample(@builtin(global_invocation_id) gid: vec3<u32>) {
  let dstSize = textureDimensions(dstDepth);
  if (gid.x >= dstSize.x || gid.y >= dstSize.y) {
    return;
  }
  let srcSize = textureDimensions(srcDepth);
  let base = vec2<i32>(gid.xy * 2u);
  let maxCoord = vec2<i32>(srcSize) - vec2<i32>(1, 1);

  let d0 = textureLoad(srcDepth, clamp(base + vec2<i32>(0, 0), vec2<i32>(0, 0), maxCoord), 0).r;
  let d1 = textureLoad(srcDepth, clamp(base + vec2<i32>(1, 0), vec2<i32>(0, 0), maxCoord), 0).r;
  let d2 = textureLoad(srcDepth, clamp(base + vec2<i32>(0, 1), vec2<i32>(0, 0), maxCoord), 0).r;
  let d3 = textureLoad(srcDepth, clamp(base + vec2<i32>(1, 1), vec2<i32>(0, 0), maxCoord), 0).r;
  let furthest = max(max(d0, d1), max(d2, d3));
  textureStore(dstDepth, vec2<i32>(gid.xy), vec4<f32>(furthest, 0.0, 0.0, 1.0));
}
`;

export const HIZ_OCCLUSION_CULL_WGSL = /* wgsl */ `
struct ClusterRecord {
  uvMinMax: vec4<f32>, // minU, minV, maxU, maxV
  depthAndMeta: vec4<f32>, // minDepth, lodLevel, indexCount, firstIndex
  instanceAndBase: vec4<u32>, // instanceId, baseVertex, clusterId, visibleFlag
};

struct IndirectArgs {
  indexCount: u32,
  instanceCount: u32,
  firstIndex: u32,
  baseVertex: u32,
  firstInstance: u32,
};

struct CullUniforms {
  baseWidth: f32,
  baseHeight: f32,
  depthBias: f32,
  maxMip: f32,
};

@group(0) @binding(0) var<uniform> params: CullUniforms;
@group(0) @binding(1) var hizTex: texture_2d<f32>;
@group(0) @binding(2) var<storage, read> clusters: array<ClusterRecord>;
@group(0) @binding(3) var<storage, read_write> drawCounter: atomic<u32>;
@group(0) @binding(4) var<storage, read_write> indirectDraws: array<IndirectArgs>;

@compute @workgroup_size(64, 1, 1)
fn cs_hiz_cull_meshlets(@builtin(global_invocation_id) gid: vec3<u32>) {
  let idx = gid.x;
  if (idx >= arrayLength(&clusters)) {
    return;
  }
  let c = clusters[idx];
  if (c.instanceAndBase.w == 0u) {
    return;
  }
  let minUv = clamp(c.uvMinMax.xy, vec2<f32>(0.0), vec2<f32>(1.0));
  let maxUv = clamp(c.uvMinMax.zw, minUv, vec2<f32>(1.0));
  let spanPx = max(max((maxUv.x - minUv.x) * params.baseWidth, (maxUv.y - minUv.y) * params.baseHeight), 1.0);
  let mip = i32(clamp(ceil(log2(spanPx)), 0.0, params.maxMip));
  let dims = vec2<i32>(textureDimensions(hizTex, mip));
  let p0 = clamp(vec2<i32>(floor(minUv * vec2<f32>(dims))), vec2<i32>(0), dims - vec2<i32>(1));
  let p1 = clamp(vec2<i32>(floor(maxUv * vec2<f32>(dims))), vec2<i32>(0), dims - vec2<i32>(1));
  let maxD = max(
    max(textureLoad(hizTex, p0, mip).r, textureLoad(hizTex, vec2<i32>(p1.x, p0.y), mip).r),
    max(textureLoad(hizTex, vec2<i32>(p0.x, p1.y), mip).r, textureLoad(hizTex, p1, mip).r),
  );
  if (c.depthAndMeta.x - params.depthBias > maxD) {
    return;
  }
  let slot = atomicAdd(&drawCounter, 1u);
  indirectDraws[slot] = IndirectArgs(
    u32(c.depthAndMeta.z),
    1u,
    u32(c.depthAndMeta.w),
    c.instanceAndBase.y,
    c.instanceAndBase.x,
  );
}
`;
