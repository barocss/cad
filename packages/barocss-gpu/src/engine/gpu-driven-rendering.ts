// #1549: GPU-Driven Rendering (Indirect Draw + Frustum/Hi-Z Culling) & View-Dependent Adaptive Tessellation
// - Exact WebGPU DrawIndexedIndirectArgs (5 x u32 = 20 bytes) & 64-byte aligned instance storage buffer packing
// - Hierarchical-Z (Hi-Z) depth pyramid construction (standard-Z and reverse-Z) & conservative AABB occlusion culling
// - CPU-reference & WGSL compute shader generators for GPU-driven frustum + Hi-Z culling + indirect draw compaction
// - View-dependent bicubic Bézier/NURBS adaptive tessellation with symmetric boundary factors (crack-free stitching)

export type GpuVec3 = readonly [number, number, number];
/** Axis-aligned bounding box [minX, minY, minZ, maxX, maxY, maxZ]. */
export type GpuAabb3 = readonly [number, number, number, number, number, number];
/** 4x4 column-major matrix (16 floats, matching WGSL `mat4x4<f32>`). */
export type GpuMat4ColMajor = readonly number[];

/** WebGPU `drawIndexedIndirect` argument stride in `u32` elements (20 bytes). */
export const DRAW_INDEXED_INDIRECT_STRIDE_U32 = 5;
/** Packed `GpuDrivenInstance` stride in 32-bit words (64 bytes, 16-byte WGSL storage aligned). */
export const GPU_INSTANCE_STRIDE_WORDS = 16;

export interface GpuIndirectDrawTemplate {
  readonly batchId: string;
  readonly indexCount: number;
  readonly firstIndex: number;
  readonly baseVertex: number;
  /** Maximum instances belonging to this batch (reserves contiguous range in compacted visible-instance buffer). */
  readonly maxInstances: number;
}

export interface GpuDrivenInstanceInput {
  readonly instanceId: string;
  readonly batchIndex: number;
  readonly bounds: GpuAabb3;
  readonly lodBias?: number;
  readonly flags?: number;
}

export interface PackedGpuInstanceBuffer {
  readonly float32: Float32Array;
  readonly uint32: Uint32Array;
  readonly instanceCount: number;
  readonly byteLength: number;
}

export interface PackedIndirectDrawBuffer {
  readonly indirectArgs: Uint32Array;
  readonly batchFirstInstance: Uint32Array;
  readonly batchCount: number;
  readonly totalCapacity: number;
  readonly byteLength: number;
}

export interface HiZPyramid {
  readonly width: number;
  readonly height: number;
  readonly reverseZ: boolean;
  readonly levels: readonly {
    readonly width: number;
    readonly height: number;
    readonly data: Float32Array;
  }[];
}

export interface GpuDrivenCullCamera {
  /** 4x4 column-major view-projection matrix (clip = viewProj * worldPos). */
  readonly viewProj: GpuMat4ColMajor;
  readonly viewportWidth: number;
  readonly viewportHeight: number;
  /** True when near plane maps to depth 1.0 and far plane maps to 0.0 (default: false, standard 0..1 WebGPU depth). */
  readonly reverseZ?: boolean;
}

export interface GpuDrivenCullOptions {
  /** Optional Hi-Z depth pyramid from previous frame / depth prepass for occlusion culling. */
  readonly hiZPyramid?: HiZPyramid;
  /** Conservative depth bias to avoid false occlusion on coplanar/thin CAD faces (default: 1e-4). */
  readonly occlusionDepthBias?: number;
  /** Minimum projected screen diameter in pixels below which an instance is culled (default: 0.75). */
  readonly minScreenPixels?: number;
}

export interface GpuDrivenCullResult {
  /** Compacted WebGPU `DrawIndexedIndirectArgs` (5 x u32 per batch). */
  readonly indirectArgs: Uint32Array;
  /** Compacted visible instance indices written into each batch's reserved slice `[firstInstance .. firstInstance + instanceCount)`. */
  readonly visibleInstanceIndices: Uint32Array;
  /** Per-batch starting offset in `visibleInstanceIndices`. */
  readonly batchFirstInstance: Uint32Array;
  readonly stats: {
    readonly totalInstances: number;
    readonly frustumCulled: number;
    readonly subPixelCulled: number;
    readonly hiZOccluded: number;
    readonly visibleInstances: number;
    readonly activeBatchCount: number;
    readonly totalBatchCount: number;
    readonly cullRatio: number;
  };
}

export interface GpuDrivenWgslOptions {
  readonly workgroupSize?: number;
  readonly enableHiZ?: boolean;
  readonly reverseZ?: boolean;
}

export interface HiZDownsampleWgslOptions {
  readonly workgroupSizeX?: number;
  readonly workgroupSizeY?: number;
  readonly reverseZ?: boolean;
}

export interface AdaptiveTessWgslOptions {
  readonly workgroupSize?: number;
  readonly maxTessLevel?: number;
}

/** 4x4 bicubic Bézier surface patch control net (row-major: `controlPoints[v * 4 + u]`, length 16). */
export interface BicubicBezierPatch {
  readonly patchId?: string;
  readonly controlPoints: readonly GpuVec3[];
}

export interface AdaptiveTessellationOptions {
  /** Target maximum screen-space geometric error in pixels (default: 0.75 px). */
  readonly targetPixelError?: number;
  /** Minimum subdivision segments per edge (default: 2). */
  readonly minTessLevel?: number;
  /** Maximum subdivision segments per edge (default: 32). */
  readonly maxTessLevel?: number;
}

export interface AdaptivePatchTessFactors {
  /** Bottom boundary edge (v = 0, u in [0,1]). */
  readonly edgeBottom: number;
  /** Right boundary edge (u = 1, v in [0,1]). */
  readonly edgeRight: number;
  /** Top boundary edge (v = 1, u in [0,1]). */
  readonly edgeTop: number;
  /** Left boundary edge (u = 0, v in [0,1]). */
  readonly edgeLeft: number;
  readonly innerU: number;
  readonly innerV: number;
  readonly maxScreenEdgePixels: number;
  readonly estimatedTriangles: number;
}

export interface AdaptivePatchMesh {
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  readonly uvs: Float32Array;
  readonly indices: Uint32Array;
  readonly vertexCount: number;
  readonly triangleCount: number;
  readonly factors: AdaptivePatchTessFactors;
}

// ---- 1. GPU Storage & Indirect Draw Buffer Packing ----

/**
 * Packs CAD scene instances into a 64-byte-stride (`16 x 32-bit`) GPU storage buffer
 * matching the WGSL `GpuInstance` struct layout.
 */
export function packGpuInstancesBuffer(
  instances: readonly GpuDrivenInstanceInput[],
): PackedGpuInstanceBuffer {
  const n = instances.length;
  const buffer = new ArrayBuffer(n * GPU_INSTANCE_STRIDE_WORDS * 4);
  const float32 = new Float32Array(buffer);
  const uint32 = new Uint32Array(buffer);

  for (let i = 0; i < n; i++) {
    const inst = instances[i];
    const b = inst.bounds;
    const base = i * GPU_INSTANCE_STRIDE_WORDS;

    // vec4 boundsMin (xyz) + batchIndex (u32)
    float32[base + 0] = b[0];
    float32[base + 1] = b[1];
    float32[base + 2] = b[2];
    uint32[base + 3] = inst.batchIndex >>> 0;

    // vec4 boundsMax (xyz) + flags (u32)
    float32[base + 4] = b[3];
    float32[base + 5] = b[4];
    float32[base + 6] = b[5];
    uint32[base + 7] = (inst.flags ?? 1) >>> 0;

    // vec4 boundingSphere (center.xyz, radius)
    const cx = 0.5 * (b[0] + b[3]);
    const cy = 0.5 * (b[1] + b[4]);
    const cz = 0.5 * (b[2] + b[5]);
    const r = 0.5 * Math.hypot(b[3] - b[0], b[4] - b[1], b[5] - b[2]);
    float32[base + 8] = cx;
    float32[base + 9] = cy;
    float32[base + 10] = cz;
    float32[base + 11] = r;

    // metadata: lodBias, instanceIndex, pad0, pad1
    float32[base + 12] = inst.lodBias ?? 1.0;
    uint32[base + 13] = i >>> 0;
    uint32[base + 14] = 0;
    uint32[base + 15] = 0;
  }

  return {
    float32,
    uint32,
    instanceCount: n,
    byteLength: buffer.byteLength,
  };
}

/**
 * Packs per-batch `DrawIndexedIndirectArgs` templates (`5 x u32 = 20 bytes` per draw call)
 * with zeroed `instanceCount` and contiguous `firstInstance` offsets ready for GPU compute compaction.
 */
export function packIndirectDrawTemplates(
  templates: readonly GpuIndirectDrawTemplate[],
): PackedIndirectDrawBuffer {
  const batchCount = templates.length;
  const indirectArgs = new Uint32Array(batchCount * DRAW_INDEXED_INDIRECT_STRIDE_U32);
  const batchFirstInstance = new Uint32Array(batchCount);

  let cursor = 0;
  for (let i = 0; i < batchCount; i++) {
    const t = templates[i];
    const base = i * DRAW_INDEXED_INDIRECT_STRIDE_U32;
    batchFirstInstance[i] = cursor >>> 0;
    indirectArgs[base + 0] = Math.max(0, Math.floor(t.indexCount)) >>> 0;
    indirectArgs[base + 1] = 0; // instanceCount reset to 0 before GPU cull pass
    indirectArgs[base + 2] = Math.max(0, Math.floor(t.firstIndex)) >>> 0;
    indirectArgs[base + 3] = Math.floor(t.baseVertex) >>> 0;
    indirectArgs[base + 4] = cursor >>> 0;
    cursor += Math.max(0, Math.floor(t.maxInstances));
  }

  return {
    indirectArgs,
    batchFirstInstance,
    batchCount,
    totalCapacity: cursor,
    byteLength: indirectArgs.byteLength,
  };
}

// ---- 2. Hierarchical-Z (Hi-Z) Depth Pyramid & Conservative Occlusion Culling ----

/**
 * Builds a complete Hierarchical-Z (Hi-Z) depth mipmap pyramid from a base depth buffer.
 * - Standard-Z (`reverseZ = false`): each mip stores the conservative **maximum** (farthest) depth of its 2x2 footprint.
 * - Reverse-Z (`reverseZ = true`): each mip stores the conservative **minimum** (farthest) depth of its 2x2 footprint.
 */
const MAX_HIZ_DIM = 16_384;
const MAX_BENCHMARK_INSTANCES = 200_000;

export function buildHiZPyramid(
  depthLevel0: Float32Array,
  width: number,
  height: number,
  reverseZ = false,
): HiZPyramid {
  if (!Number.isFinite(width) || !Number.isInteger(width) || width < 1 || width > MAX_HIZ_DIM) {
    throw new RangeError(`buildHiZPyramid: width must be a finite integer in [1, ${MAX_HIZ_DIM}]`);
  }
  if (!Number.isFinite(height) || !Number.isInteger(height) || height < 1 || height > MAX_HIZ_DIM) {
    throw new RangeError(`buildHiZPyramid: height must be a finite integer in [1, ${MAX_HIZ_DIM}]`);
  }
  const w0 = width;
  const h0 = height;
  if (depthLevel0.length < w0 * h0) {
    throw new Error(`Hi-Z level 0 buffer too small: expected >= ${w0 * h0}, got ${depthLevel0.length}`);
  }

  const levels: { readonly width: number; readonly height: number; readonly data: Float32Array }[] = [
    { width: w0, height: h0, data: new Float32Array(depthLevel0.subarray(0, w0 * h0)) },
  ];

  let prevW = w0;
  let prevH = h0;
  let prevData = levels[0].data;

  while (prevW > 1 || prevH > 1) {
    const nextW = Math.max(1, prevW >> 1);
    const nextH = Math.max(1, prevH >> 1);
    const nextData = new Float32Array(nextW * nextH);
    const oddX = (prevW & 1) === 1 && prevW > 1;
    const oddY = (prevH & 1) === 1 && prevH > 1;

    for (let y = 0; y < nextH; y++) {
      const sy0 = y * 2;
      const sy1 = Math.min(prevH - 1, sy0 + 1);
      const sy2 = oddY && y === nextH - 1 ? prevH - 1 : sy1;
      for (let x = 0; x < nextW; x++) {
        const sx0 = x * 2;
        const sx1 = Math.min(prevW - 1, sx0 + 1);
        const sx2 = oddX && x === nextW - 1 ? prevW - 1 : sx1;

        const d00 = prevData[sy0 * prevW + sx0];
        const d10 = prevData[sy0 * prevW + sx1];
        const d01 = prevData[sy1 * prevW + sx0];
        const d11 = prevData[sy1 * prevW + sx1];
        let acc = reverseZ
          ? Math.min(d00, d10, d01, d11)
          : Math.max(d00, d10, d01, d11);

        // Conservative extra texel coverage for odd dimensions
        if (sx2 !== sx1) {
          const d20 = prevData[sy0 * prevW + sx2];
          const d21 = prevData[sy1 * prevW + sx2];
          acc = reverseZ ? Math.min(acc, d20, d21) : Math.max(acc, d20, d21);
        }
        if (sy2 !== sy1) {
          const d02 = prevData[sy2 * prevW + sx0];
          const d12 = prevData[sy2 * prevW + sx1];
          const d22 = prevData[sy2 * prevW + sx2];
          acc = reverseZ ? Math.min(acc, d02, d12, d22) : Math.max(acc, d02, d12, d22);
        }
        nextData[y * nextW + x] = acc;
      }
    }

    levels.push({ width: nextW, height: nextH, data: nextData });
    prevW = nextW;
    prevH = nextH;
    prevData = nextData;
  }

  return { width: w0, height: h0, reverseZ, levels };
}

interface FrustumPlane {
  readonly a: number;
  readonly b: number;
  readonly c: number;
  readonly d: number;
}

/**
 * Extracts 6 normalized inward-pointing Gribb–Hartmann frustum planes from a column-major
 * WebGPU view-projection matrix (clip Z in `[0, w]`).
 */
function extractFrustumPlanesWebGpu(vp: GpuMat4ColMajor): readonly FrustumPlane[] {
  // Row r of column-major 4x4 matrix is [vp[r], vp[4+r], vp[8+r], vp[12+r]]
  const r0 = [vp[0], vp[4], vp[8], vp[12]];
  const r1 = [vp[1], vp[5], vp[9], vp[13]];
  const r2 = [vp[2], vp[6], vp[10], vp[14]];
  const r3 = [vp[3], vp[7], vp[11], vp[15]];

  const normPlane = (a: number, b: number, c: number, d: number): FrustumPlane => {
    const len = Math.hypot(a, b, c);
    return len > 1e-12 ? { a: a / len, b: b / len, c: c / len, d: d / len } : { a: 0, b: 0, c: 1, d: 0 };
  };

  return [
    normPlane(r3[0] + r0[0], r3[1] + r0[1], r3[2] + r0[2], r3[3] + r0[3]), // Left:   x >= -w
    normPlane(r3[0] - r0[0], r3[1] - r0[1], r3[2] - r0[2], r3[3] - r0[3]), // Right:  x <= w
    normPlane(r3[0] + r1[0], r3[1] + r1[1], r3[2] + r1[2], r3[3] + r1[3]), // Bottom: y >= -w
    normPlane(r3[0] - r1[0], r3[1] - r1[1], r3[2] - r1[2], r3[3] - r1[3]), // Top:    y <= w
    normPlane(r2[0], r2[1], r2[2], r2[3]),                                 // Near:   z >= 0 (WebGPU NDC)
    normPlane(r3[0] - r2[0], r3[1] - r2[1], r3[2] - r2[2], r3[3] - r2[3]), // Far:    z <= w
  ];
}

export interface GpuDrivenCullScratch {
  indirectArgs: Uint32Array;
  batchFirstInstance: Uint32Array;
  visibleInstanceIndices: Uint32Array;
}

export function createGpuDrivenCullScratch(): GpuDrivenCullScratch {
  return {
    indirectArgs: new Uint32Array(0),
    batchFirstInstance: new Uint32Array(0),
    visibleInstanceIndices: new Uint32Array(0),
  };
}

function isAabbOutsideFrustum(b: GpuAabb3, planes: readonly FrustumPlane[]): boolean {
  for (let i = 0; i < planes.length; i++) {
    const p = planes[i];
    const px = p.a >= 0 ? b[3] : b[0];
    const py = p.b >= 0 ? b[4] : b[1];
    const pz = p.c >= 0 ? b[5] : b[2];
    if (p.a * px + p.b * py + p.c * pz + p.d < 0) return true;
  }
  return false;
}

function isPackedAabbOutsideFrustum(
  f32: Float32Array,
  base: number,
  planes: readonly FrustumPlane[],
): boolean {
  const cx = f32[base + 8];
  const cy = f32[base + 9];
  const cz = f32[base + 10];
  const r = f32[base + 11];
  const rOut = r * 1.000004 + 1e-5;
  const rIn = r * 0.999996 - 1e-5;
  let allStrictlyInside = true;

  for (let i = 0; i < 6; i++) {
    const p = planes[i];
    const dist = p.a * cx + p.b * cy + p.c * cz + p.d;
    if (dist < -rOut) return true;
    if (dist < rIn) allStrictlyInside = false;
  }
  if (allStrictlyInside) return false;

  const b0 = f32[base], b1 = f32[base + 1], b2 = f32[base + 2];
  const b3 = f32[base + 4], b4 = f32[base + 5], b5 = f32[base + 6];
  for (let i = 0; i < 6; i++) {
    const p = planes[i];
    const px = p.a >= 0 ? b3 : b0;
    const py = p.b >= 0 ? b4 : b1;
    const pz = p.c >= 0 ? b5 : b2;
    if (p.a * px + p.b * py + p.c * pz + p.d < 0) return true;
  }
  return false;
}

function projectPointClip(vp: GpuMat4ColMajor, x: number, y: number, z: number): [number, number, number, number] {
  return [
    vp[0] * x + vp[4] * y + vp[8] * z + vp[12],
    vp[1] * x + vp[5] * y + vp[9] * z + vp[13],
    vp[2] * x + vp[6] * y + vp[10] * z + vp[14],
    vp[3] * x + vp[7] * y + vp[11] * z + vp[15],
  ];
}

/**
 * Tests whether a world-space AABB is conservatively occluded by a `HiZPyramid`.
 * Returns `true` only when the AABB's nearest projected depth lies strictly behind all
 * covered Hi-Z texels at the selected mip level.
 */
export function testAabbHiZOcclusion(
  bounds: GpuAabb3,
  viewProj: GpuMat4ColMajor,
  pyramid: HiZPyramid,
  depthBias = 1e-4,
): boolean {
  return testAabbCoordsHiZOcclusion(
    bounds[0], bounds[1], bounds[2],
    bounds[3], bounds[4], bounds[5],
    viewProj,
    pyramid,
    depthBias,
  );
}

function testAabbCoordsHiZOcclusion(
  b0: number,
  b1: number,
  b2: number,
  b3: number,
  b4: number,
  b5: number,
  vp: GpuMat4ColMajor,
  pyramid: HiZPyramid,
  depthBias: number,
): boolean {
  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  let nearestZ = pyramid.reverseZ ? -Infinity : Infinity;

  const vp0 = vp[0], vp1 = vp[1], vp2 = vp[2], vp3 = vp[3];
  const vp4 = vp[4], vp5 = vp[5], vp6 = vp[6], vp7 = vp[7];
  const vp8 = vp[8], vp9 = vp[9], vp10 = vp[10], vp11 = vp[11];
  const vp12 = vp[12], vp13 = vp[13], vp14 = vp[14], vp15 = vp[15];

  for (let c = 0; c < 8; c++) {
    const x = (c & 1) ? b3 : b0;
    const y = (c & 2) ? b4 : b1;
    const z = (c & 4) ? b5 : b2;
    const cw = vp3 * x + vp7 * y + vp11 * z + vp15;
    if (cw <= 1e-5) return false;
    const cx = vp0 * x + vp4 * y + vp8 * z + vp12;
    const cy = vp1 * x + vp5 * y + vp9 * z + vp13;
    const cz = vp2 * x + vp6 * y + vp10 * z + vp14;
    const invW = 1 / cw;
    const ndcX = cx * invW;
    const ndcY = cy * invW;
    const rawZ = cz * invW;
    const ndcZ = rawZ < 0 ? 0 : rawZ > 1 ? 1 : rawZ;
    const u = ndcX * 0.5 + 0.5;
    const v = 0.5 - ndcY * 0.5;
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
    if (pyramid.reverseZ) {
      if (ndcZ > nearestZ) nearestZ = ndcZ;
    } else {
      if (ndcZ < nearestZ) nearestZ = ndcZ;
    }
  }

  minU = minU < 0 ? 0 : minU > 1 ? 1 : minU;
  maxU = maxU < 0 ? 0 : maxU > 1 ? 1 : maxU;
  minV = minV < 0 ? 0 : minV > 1 ? 1 : minV;
  maxV = maxV < 0 ? 0 : maxV > 1 ? 1 : maxV;

  const spanPx = Math.max((maxU - minU) * pyramid.width, (maxV - minV) * pyramid.height);
  const mip = Math.min(
    pyramid.levels.length - 1,
    Math.max(0, Math.ceil(Math.log2(Math.max(1, spanPx)))),
  );
  const lvl = pyramid.levels[mip];
  const scale = 1 / (2 ** mip);

  const x0 = Math.min(lvl.width - 1, Math.max(0, Math.floor(minU * pyramid.width * scale)));
  const x1 = Math.min(lvl.width - 1, Math.max(0, Math.floor(maxU * pyramid.width * scale)));
  const y0 = Math.min(lvl.height - 1, Math.max(0, Math.floor(minV * pyramid.height * scale)));
  const y1 = Math.min(lvl.height - 1, Math.max(0, Math.floor(maxV * pyramid.height * scale)));

  let hizDepth = pyramid.reverseZ ? Infinity : -Infinity;
  for (let ty = y0; ty <= y1; ty++) {
    const rowOff = ty * lvl.width;
    for (let tx = x0; tx <= x1; tx++) {
      const d = lvl.data[rowOff + tx];
      if (!(d >= 0 && d <= 1)) return false;
      if (pyramid.reverseZ) {
        if (d < hizDepth) hizDepth = d;
      } else {
        if (d > hizDepth) hizDepth = d;
      }
    }
  }

  return pyramid.reverseZ
    ? nearestZ + depthBias < hizDepth
    : nearestZ - depthBias > hizDepth;
}

function estimateAabbCoordsDiameterPx(
  b0: number,
  b1: number,
  b2: number,
  b3: number,
  b4: number,
  b5: number,
  vp: GpuMat4ColMajor,
  viewportWidth: number,
  viewportHeight: number,
): number {
  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  const vp0 = vp[0], vp1 = vp[1], vp3 = vp[3];
  const vp4 = vp[4], vp5 = vp[5], vp7 = vp[7];
  const vp8 = vp[8], vp9 = vp[9], vp11 = vp[11];
  const vp12 = vp[12], vp13 = vp[13], vp15 = vp[15];

  for (let c = 0; c < 8; c++) {
    const x = (c & 1) ? b3 : b0;
    const y = (c & 2) ? b4 : b1;
    const z = (c & 4) ? b5 : b2;
    const cw = vp3 * x + vp7 * y + vp11 * z + vp15;
    if (cw <= 1e-5) return Math.max(viewportWidth, viewportHeight);
    const invW = 1 / cw;
    const u = (vp0 * x + vp4 * y + vp8 * z + vp12) * invW * 0.5 + 0.5;
    const v = 0.5 - (vp1 * x + vp5 * y + vp9 * z + vp13) * invW * 0.5;
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
  }
  return Math.hypot((maxU - minU) * viewportWidth, (maxV - minV) * viewportHeight);
}

// ---- 3. CPU-Reference GPU-Driven Indirect Culling & Compaction Pass ----

/**
 * Executes the CPU-reference GPU-driven culling & indirect draw compaction pass, matching
 * `buildGpuDrivenCullWgsl`: performs 6-plane frustum culling, sub-pixel culling, optional
 * Hi-Z occlusion culling, and writes compacted `DrawIndexedIndirectArgs` + visible instance table.
 */
export function executeGpuDrivenCullPass(
  templates: readonly GpuIndirectDrawTemplate[],
  instances: readonly GpuDrivenInstanceInput[],
  camera: GpuDrivenCullCamera,
  options: GpuDrivenCullOptions = {},
): GpuDrivenCullResult {
  const packedDraws = packIndirectDrawTemplates(templates);
  const indirectArgs = packedDraws.indirectArgs;
  const batchFirstInstance = packedDraws.batchFirstInstance;
  const visibleInstanceIndices = new Uint32Array(packedDraws.totalCapacity);

  const planes = extractFrustumPlanesWebGpu(camera.viewProj);
  const minPx = Math.max(0, options.minScreenPixels ?? 0.75);
  const depthBias = Math.max(0, options.occlusionDepthBias ?? 1e-4);
  const pyramid = options.hiZPyramid;

  let frustumCulled = 0;
  let subPixelCulled = 0;
  let hiZOccluded = 0;
  let visibleInstances = 0;

  for (let i = 0; i < instances.length; i++) {
    const inst = instances[i];
    const batchIdx = inst.batchIndex;
    if (batchIdx < 0 || batchIdx >= templates.length || inst.flags === 0) continue;

    const b = inst.bounds;
    if (isAabbOutsideFrustum(b, planes)) {
      frustumCulled++;
      continue;
    }

    if (minPx > 0) {
      const diamPx = estimateAabbCoordsDiameterPx(
        b[0], b[1], b[2], b[3], b[4], b[5],
        camera.viewProj,
        camera.viewportWidth,
        camera.viewportHeight,
      );
      if (diamPx < minPx) {
        subPixelCulled++;
        continue;
      }
    }

    if (pyramid && testAabbCoordsHiZOcclusion(
      b[0], b[1], b[2], b[3], b[4], b[5],
      camera.viewProj,
      pyramid,
      depthBias,
    )) {
      hiZOccluded++;
      continue;
    }

    const argBase = batchIdx * DRAW_INDEXED_INDIRECT_STRIDE_U32;
    const localSlot = indirectArgs[argBase + 1];
    if (localSlot < templates[batchIdx].maxInstances) {
      const globalSlot = batchFirstInstance[batchIdx] + localSlot;
      visibleInstanceIndices[globalSlot] = i >>> 0;
      indirectArgs[argBase + 1] = (localSlot + 1) >>> 0;
      visibleInstances++;
    }
  }

  let activeBatchCount = 0;
  for (let b = 0; b < templates.length; b++) {
    if (indirectArgs[b * DRAW_INDEXED_INDIRECT_STRIDE_U32 + 1] > 0) {
      activeBatchCount++;
    }
  }

  const total = instances.length;
  return {
    indirectArgs,
    visibleInstanceIndices,
    batchFirstInstance,
    stats: {
      totalInstances: total,
      frustumCulled,
      subPixelCulled,
      hiZOccluded,
      visibleInstances,
      activeBatchCount,
      totalBatchCount: templates.length,
      cullRatio: total > 0 ? 1 - visibleInstances / total : 0,
    },
  };
}

/**
 * Zero-allocation strided GPU-driven culling & indirect draw compaction pass operating
 * directly on a `64-byte`-stride `PackedGpuInstanceBuffer` (and optional reusable `scratch`
 * buffers) without allocating per-instance JS objects or per-frame output `Uint32Array`s.
 */
export function executePackedGpuDrivenCullPass(
  templates: readonly GpuIndirectDrawTemplate[],
  packedInstances: PackedGpuInstanceBuffer,
  camera: GpuDrivenCullCamera,
  options: GpuDrivenCullOptions = {},
  scratch?: GpuDrivenCullScratch,
): GpuDrivenCullResult {
  const batchCount = templates.length;
  const neededArgs = batchCount * DRAW_INDEXED_INDIRECT_STRIDE_U32;

  let indirectArgs: Uint32Array;
  let batchFirstInstance: Uint32Array;
  if (scratch) {
    if (scratch.indirectArgs.length < neededArgs) {
      scratch.indirectArgs = new Uint32Array(Math.max(neededArgs, scratch.indirectArgs.length * 2));
    }
    if (scratch.batchFirstInstance.length < batchCount) {
      scratch.batchFirstInstance = new Uint32Array(Math.max(batchCount, scratch.batchFirstInstance.length * 2));
    }
    indirectArgs = scratch.indirectArgs.subarray(0, neededArgs);
    batchFirstInstance = scratch.batchFirstInstance.subarray(0, batchCount);
  } else {
    indirectArgs = new Uint32Array(neededArgs);
    batchFirstInstance = new Uint32Array(batchCount);
  }

  let totalCapacity = 0;
  for (let i = 0; i < batchCount; i++) {
    const t = templates[i];
    const base = i * DRAW_INDEXED_INDIRECT_STRIDE_U32;
    batchFirstInstance[i] = totalCapacity >>> 0;
    indirectArgs[base + 0] = Math.max(0, Math.floor(t.indexCount)) >>> 0;
    indirectArgs[base + 1] = 0;
    indirectArgs[base + 2] = Math.max(0, Math.floor(t.firstIndex)) >>> 0;
    indirectArgs[base + 3] = Math.floor(t.baseVertex) >>> 0;
    indirectArgs[base + 4] = totalCapacity >>> 0;
    totalCapacity += Math.max(0, Math.floor(t.maxInstances));
  }

  let visibleInstanceIndices: Uint32Array;
  if (scratch) {
    if (scratch.visibleInstanceIndices.length < totalCapacity) {
      scratch.visibleInstanceIndices = new Uint32Array(
        Math.max(totalCapacity, Math.floor(scratch.visibleInstanceIndices.length * 1.5)),
      );
    }
    visibleInstanceIndices = scratch.visibleInstanceIndices.subarray(0, totalCapacity);
  } else {
    visibleInstanceIndices = new Uint32Array(totalCapacity);
  }

  const planes = extractFrustumPlanesWebGpu(camera.viewProj);
  const minPx = Math.max(0, options.minScreenPixels ?? 0.75);
  const depthBias = Math.max(0, options.occlusionDepthBias ?? 1e-4);
  const pyramid = options.hiZPyramid;
  const f32 = packedInstances.float32;
  const u32 = packedInstances.uint32;
  const total = packedInstances.instanceCount;

  let frustumCulled = 0;
  let subPixelCulled = 0;
  let hiZOccluded = 0;
  let visibleInstances = 0;

  for (let i = 0; i < total; i++) {
    const base = i * GPU_INSTANCE_STRIDE_WORDS;
    const batchIdx = u32[base + 3];
    const flags = u32[base + 7];
    if (batchIdx >= batchCount || flags === 0) continue;

    if (isPackedAabbOutsideFrustum(f32, base, planes)) {
      frustumCulled++;
      continue;
    }

    if (minPx > 0) {
      const diamPx = estimateAabbCoordsDiameterPx(
        f32[base], f32[base + 1], f32[base + 2],
        f32[base + 4], f32[base + 5], f32[base + 6],
        camera.viewProj,
        camera.viewportWidth,
        camera.viewportHeight,
      );
      if (diamPx < minPx) {
        subPixelCulled++;
        continue;
      }
    }

    if (pyramid && testAabbCoordsHiZOcclusion(
      f32[base], f32[base + 1], f32[base + 2],
      f32[base + 4], f32[base + 5], f32[base + 6],
      camera.viewProj,
      pyramid,
      depthBias,
    )) {
      hiZOccluded++;
      continue;
    }

    const argBase = batchIdx * DRAW_INDEXED_INDIRECT_STRIDE_U32;
    const localSlot = indirectArgs[argBase + 1];
    if (localSlot < templates[batchIdx].maxInstances) {
      const globalSlot = batchFirstInstance[batchIdx] + localSlot;
      visibleInstanceIndices[globalSlot] = u32[base + 13];
      indirectArgs[argBase + 1] = (localSlot + 1) >>> 0;
      visibleInstances++;
    }
  }

  let activeBatchCount = 0;
  for (let b = 0; b < batchCount; b++) {
    if (indirectArgs[b * DRAW_INDEXED_INDIRECT_STRIDE_U32 + 1] > 0) {
      activeBatchCount++;
    }
  }

  return {
    indirectArgs,
    visibleInstanceIndices,
    batchFirstInstance,
    stats: {
      totalInstances: total,
      frustumCulled,
      subPixelCulled,
      hiZOccluded,
      visibleInstances,
      activeBatchCount,
      totalBatchCount: batchCount,
      cullRatio: total > 0 ? 1 - visibleInstances / total : 0,
    },
  };
}

// ---- 4. View-Dependent Adaptive Bicubic Patch Tessellation (Crack-Free) ----

function projectToScreenPx(
  vp: GpuMat4ColMajor,
  p: GpuVec3,
  vpW: number,
  vpH: number,
): [number, number] {
  const [cx, cy, , cw] = projectPointClip(vp, p[0], p[1], p[2]);
  const invW = 1 / Math.max(1e-4, Math.abs(cw));
  return [
    ((cx * invW) * 0.5 + 0.5) * vpW,
    (0.5 - (cy * invW) * 0.5) * vpH,
  ];
}

/**
 * Computes screen-space adaptive subdivision count for a cubic Bézier boundary curve
 * using Wang's second-derivative flatness bound in screen pixels.
 * Depends ONLY on the 4 boundary control points and camera — guaranteeing identical
 * edge tessellation factors on both sides of a shared boundary (crack-free stitching).
 */
function computeCubicEdgeTessFactor(
  p0: GpuVec3,
  p1: GpuVec3,
  p2: GpuVec3,
  p3: GpuVec3,
  camera: GpuDrivenCullCamera,
  targetPixelError: number,
  minLevel: number,
  maxLevel: number,
): { readonly level: number; readonly screenLengthPx: number } {
  const s0 = projectToScreenPx(camera.viewProj, p0, camera.viewportWidth, camera.viewportHeight);
  const s1 = projectToScreenPx(camera.viewProj, p1, camera.viewportWidth, camera.viewportHeight);
  const s2 = projectToScreenPx(camera.viewProj, p2, camera.viewportWidth, camera.viewportHeight);
  const s3 = projectToScreenPx(camera.viewProj, p3, camera.viewportWidth, camera.viewportHeight);

  // Second differences in screen-space pixels (Wang's theorem for cubic Bézier flatness)
  const d2a = Math.hypot(s0[0] - 2 * s1[0] + s2[0], s0[1] - 2 * s1[1] + s2[1]);
  const d2b = Math.hypot(s1[0] - 2 * s2[0] + s3[0], s1[1] - 2 * s2[1] + s3[1]);
  const maxD2 = Math.max(d2a, d2b);

  // Control polygon screen length (symmetric under curve reversal p0..p3 <-> p3..p0)
  const lenPx =
    Math.hypot(s1[0] - s0[0], s1[1] - s0[1]) +
    Math.hypot(s2[0] - s1[0], s2[1] - s1[1]) +
    Math.hypot(s3[0] - s2[0], s3[1] - s2[1]);

  // Wang's formula: N >= sqrt((3/4) * max||d2|| / eps)
  const wangN = Math.sqrt((0.75 * maxD2) / Math.max(1e-3, targetPixelError));
  // Mild screen-length floor for silhouette smoothness on large low-curvature patches
  const lengthN = lenPx / Math.max(16, targetPixelError * 48);
  const raw = Math.ceil(Math.max(wangN, lengthN));
  const level = Math.max(minLevel, Math.min(maxLevel, raw));
  return { level, screenLengthPx: lenPx };
}

/**
 * Evaluates view-dependent adaptive tessellation factors for a 4x4 bicubic Bézier patch.
 * Adjacent patches sharing a cubic boundary curve (even with reversed orientation) produce
 * bit-identical boundary tessellation levels for zero T-junction cracks.
 */
export function computeAdaptivePatchTessellation(
  patch: BicubicBezierPatch,
  camera: GpuDrivenCullCamera,
  options: AdaptiveTessellationOptions = {},
): AdaptivePatchTessFactors {
  if (patch.controlPoints.length !== 16) {
    throw new Error(`BicubicBezierPatch requires 16 control points, got ${patch.controlPoints.length}`);
  }
  const cp = patch.controlPoints;
  const rawErr = options.targetPixelError ?? 0.75;
  if (!Number.isFinite(rawErr) || rawErr <= 0) {
    throw new RangeError('computeAdaptivePatchTessellation: targetPixelError must be finite and > 0');
  }
  const rawMinL = options.minTessLevel ?? 2;
  const rawMaxL = options.maxTessLevel ?? 32;
  if (!Number.isFinite(rawMinL) || rawMinL < 1 || rawMinL > 64) {
    throw new RangeError('computeAdaptivePatchTessellation: minTessLevel must be finite in [1, 64]');
  }
  if (!Number.isFinite(rawMaxL) || rawMaxL < 1 || rawMaxL > 64) {
    throw new RangeError('computeAdaptivePatchTessellation: maxTessLevel must be finite in [1, 64]');
  }
  const targetErr = Math.max(0.05, rawErr);
  const minL = Math.max(1, Math.floor(rawMinL));
  const maxL = Math.max(minL, Math.min(64, Math.floor(rawMaxL)));

  const bottom = computeCubicEdgeTessFactor(cp[0], cp[1], cp[2], cp[3], camera, targetErr, minL, maxL);
  const top = computeCubicEdgeTessFactor(cp[12], cp[13], cp[14], cp[15], camera, targetErr, minL, maxL);
  const left = computeCubicEdgeTessFactor(cp[0], cp[4], cp[8], cp[12], camera, targetErr, minL, maxL);
  const right = computeCubicEdgeTessFactor(cp[3], cp[7], cp[11], cp[15], camera, targetErr, minL, maxL);

  // Also sample interior rows/columns so high interior curvature bumps raise innerU / innerV
  const midU1 = computeCubicEdgeTessFactor(cp[4], cp[5], cp[6], cp[7], camera, targetErr, minL, maxL);
  const midU2 = computeCubicEdgeTessFactor(cp[8], cp[9], cp[10], cp[11], camera, targetErr, minL, maxL);
  const midV1 = computeCubicEdgeTessFactor(cp[1], cp[5], cp[9], cp[13], camera, targetErr, minL, maxL);
  const midV2 = computeCubicEdgeTessFactor(cp[2], cp[6], cp[10], cp[14], camera, targetErr, minL, maxL);

  const innerU = Math.max(minL, Math.min(maxL, Math.max(bottom.level, top.level, midU1.level, midU2.level)));
  const innerV = Math.max(minL, Math.min(maxL, Math.max(left.level, right.level, midV1.level, midV2.level)));

  const maxScreenEdgePixels = Math.max(
    bottom.screenLengthPx,
    top.screenLengthPx,
    left.screenLengthPx,
    right.screenLengthPx,
  );
  const estimatedTriangles = 2 * innerU * innerV;

  return {
    edgeBottom: bottom.level,
    edgeRight: right.level,
    edgeTop: top.level,
    edgeLeft: left.level,
    innerU,
    innerV,
    maxScreenEdgePixels,
    estimatedTriangles,
  };
}

function bernstein3(t: number): [number, number, number, number] {
  const s = 1 - t;
  return [s * s * s, 3 * s * s * t, 3 * s * t * t, t * t * t];
}

function bernstein3Deriv(t: number): [number, number, number, number] {
  const s = 1 - t;
  return [-3 * s * s, 3 * s * s - 6 * s * t, 6 * s * t - 3 * t * t, 3 * t * t];
}

function evalBicubicPatch(
  cp: readonly GpuVec3[],
  u: number,
  v: number,
): { readonly pos: [number, number, number]; readonly normal: [number, number, number] } {
  const bu = bernstein3(u);
  const bv = bernstein3(v);
  const du = bernstein3Deriv(u);
  const dv = bernstein3Deriv(v);

  let px = 0, py = 0, pz = 0;
  let dux = 0, duy = 0, duz = 0;
  let dvx = 0, dvy = 0, dvz = 0;

  for (let j = 0; j < 4; j++) {
    const bvj = bv[j];
    const dvj = dv[j];
    for (let i = 0; i < 4; i++) {
      const p = cp[j * 4 + i];
      const w = bu[i] * bvj;
      px += p[0] * w;
      py += p[1] * w;
      pz += p[2] * w;

      const wu = du[i] * bvj;
      dux += p[0] * wu;
      duy += p[1] * wu;
      duz += p[2] * wu;

      const wv = bu[i] * dvj;
      dvx += p[0] * wv;
      dvy += p[1] * wv;
      dvz += p[2] * wv;
    }
  }

  let nx = duy * dvz - duz * dvy;
  let ny = duz * dvx - dux * dvz;
  let nz = dux * dvy - duy * dvx;
  const nLen = Math.hypot(nx, ny, nz);
  if (nLen > 1e-12) {
    nx /= nLen;
    ny /= nLen;
    nz /= nLen;
  } else {
    nx = 0;
    ny = 0;
    nz = 1;
  }

  return { pos: [px, py, pz], normal: [nx, ny, nz] };
}

/**
 * Stitches two monotonic vertex chains `outer` (length `nOut + 1`) and `inner` (length `nIn + 1`)
 * into a watertight triangle strip with zero T-junctions.
 */
function stitchBoundaryStrip(
  outerIds: readonly number[],
  innerIds: readonly number[],
  indicesOut: number[],
  flipWinding: boolean,
): void {
  const nOut = outerIds.length - 1;
  const nIn = innerIds.length - 1;
  if (nOut <= 0 || nIn <= 0) return;

  let i = 0;
  let j = 0;
  while (i < nOut || j < nIn) {
    const tOutNext = i < nOut ? (i + 1) / nOut : 2;
    const tInNext = j < nIn ? (j + 1) / nIn : 2;

    if (tOutNext <= tInNext && i < nOut) {
      const a = outerIds[i];
      const b = outerIds[i + 1];
      const c = innerIds[j];
      if (flipWinding) indicesOut.push(a, c, b);
      else indicesOut.push(a, b, c);
      i++;
    } else if (j < nIn) {
      const a = outerIds[i];
      const b = innerIds[j + 1];
      const c = innerIds[j];
      if (flipWinding) indicesOut.push(a, c, b);
      else indicesOut.push(a, b, c);
      j++;
    }
  }
}

/**
 * Generates a crack-free, view-dependent adaptively tessellated triangle mesh for a 4x4 bicubic
 * Bézier patch using exact analytical normals and stitched outer boundary rings.
 */
export function tessellateBicubicPatchAdaptive(
  patch: BicubicBezierPatch,
  camera: GpuDrivenCullCamera,
  options: AdaptiveTessellationOptions = {},
): AdaptivePatchMesh {
  const factors = computeAdaptivePatchTessellation(patch, camera, options);
  const cp = patch.controlPoints;

  const posList: number[] = [];
  const normList: number[] = [];
  const uvList: number[] = [];
  const idxList: number[] = [];

  const pushVertex = (u: number, v: number): number => {
    const id = posList.length / 3;
    const { pos, normal } = evalBicubicPatch(cp, u, v);
    posList.push(pos[0], pos[1], pos[2]);
    normList.push(normal[0], normal[1], normal[2]);
    uvList.push(u, v);
    return id;
  };

  // Fast path when all 4 edges match the interior grid resolution
  if (
    factors.edgeBottom === factors.innerU &&
    factors.edgeTop === factors.innerU &&
    factors.edgeLeft === factors.innerV &&
    factors.edgeRight === factors.innerV
  ) {
    const nu = factors.innerU;
    const nv = factors.innerV;
    const stride = nu + 1;
    for (let j = 0; j <= nv; j++) {
      const v = j / nv;
      for (let i = 0; i <= nu; i++) {
        pushVertex(i / nu, v);
      }
    }
    for (let j = 0; j < nv; j++) {
      for (let i = 0; i < nu; i++) {
        const a = j * stride + i;
        const b = a + 1;
        const c = a + stride;
        const d = c + 1;
        idxList.push(a, b, d, a, d, c);
      }
    }
  } else {
    // Crack-free stitched layout: interior regular grid + 4 outer boundary rings stitched to exact edgeFactors
    const nu = Math.max(2, factors.innerU);
    const nv = Math.max(2, factors.innerV);
    const inNu = nu - 2; // interior spans along U (>= 0)
    const inNv = nv - 2; // interior spans along V (>= 0)

    // 1. Interior grid vertices covering u in [1/nu .. (nu-1)/nu], v in [1/nv .. (nv-1)/nv]
    const innerGrid: number[][] = [];
    for (let j = 0; j <= inNv; j++) {
      const row: number[] = [];
      const v = (j + 1) / nv;
      for (let i = 0; i <= inNu; i++) {
        const u = (i + 1) / nu;
        row.push(pushVertex(u, v));
      }
      innerGrid.push(row);
    }

    // Triangulate interior quads
    for (let j = 0; j < inNv; j++) {
      for (let i = 0; i < inNu; i++) {
        const a = innerGrid[j][i];
        const b = innerGrid[j][i + 1];
        const c = innerGrid[j + 1][i];
        const d = innerGrid[j + 1][i + 1];
        idxList.push(a, b, d, a, d, c);
      }
    }

    // 2. Shared 4 corners
    const cBL = pushVertex(0, 0);
    const cBR = pushVertex(1, 0);
    const cTR = pushVertex(1, 1);
    const cTL = pushVertex(0, 1);

    // 3. Outer boundary chains matching exact per-edge tessellation factors
    const bottomOuter: number[] = [cBL];
    for (let i = 1; i < factors.edgeBottom; i++) bottomOuter.push(pushVertex(i / factors.edgeBottom, 0));
    bottomOuter.push(cBR);

    const rightOuter: number[] = [cBR];
    for (let j = 1; j < factors.edgeRight; j++) rightOuter.push(pushVertex(1, j / factors.edgeRight));
    rightOuter.push(cTR);

    const topOuter: number[] = [cTL];
    for (let i = 1; i < factors.edgeTop; i++) topOuter.push(pushVertex(i / factors.edgeTop, 1));
    topOuter.push(cTR);

    const leftOuter: number[] = [cBL];
    for (let j = 1; j < factors.edgeLeft; j++) leftOuter.push(pushVertex(0, j / factors.edgeLeft));
    leftOuter.push(cTL);

    // 4. Corresponding inner perimeter chains
    const bottomInner = innerGrid[0];
    const topInner = innerGrid[inNv];
    const leftInner = innerGrid.map(row => row[0]);
    const rightInner = innerGrid.map(row => row[inNu]);

    // Stitch all 4 border strips cleanly (handle degenerate single-point interior ring if nu==2 or nv==2)
    const stitchOrFan = (outer: readonly number[], inner: readonly number[], flip: boolean): void => {
      if (inner.length === 1) {
        const center = inner[0];
        for (let k = 0; k < outer.length - 1; k++) {
          if (flip) idxList.push(outer[k], center, outer[k + 1]);
          else idxList.push(outer[k], outer[k + 1], center);
        }
      } else {
        stitchBoundaryStrip(outer, inner, idxList, flip);
      }
    };

    stitchOrFan(bottomOuter, bottomInner, false);
    stitchOrFan(rightOuter, rightInner, false);
    stitchOrFan(topOuter, topInner, true);
    stitchOrFan(leftOuter, leftInner, true);
  }

  return {
    positions: new Float32Array(posList),
    normals: new Float32Array(normList),
    uvs: new Float32Array(uvList),
    indices: new Uint32Array(idxList),
    vertexCount: posList.length / 3,
    triangleCount: idxList.length / 3,
    factors,
  };
}

// ---- 5. WebGPU WGSL Compute Shader Generators ----

/**
 * Generates one Hierarchical-Z downsample step with floor-halved destination dimensions (min 1).
 * The final footprint absorbs any trailing odd row or column.
 */
export function buildHiZDownsampleWgsl(options: HiZDownsampleWgslOptions = {}): string {
  const rawWgX = options.workgroupSizeX ?? 8;
  const rawWgY = options.workgroupSizeY ?? 8;
  if (!Number.isFinite(rawWgX) || rawWgX < 1 || rawWgX > 16) {
    throw new RangeError('buildHiZDownsampleWgsl: workgroupSizeX must be finite in [1, 16]');
  }
  if (!Number.isFinite(rawWgY) || rawWgY < 1 || rawWgY > 16) {
    throw new RangeError('buildHiZDownsampleWgsl: workgroupSizeY must be finite in [1, 16]');
  }
  const wgX = Math.max(1, Math.min(16, Math.floor(rawWgX)));
  const wgY = Math.max(1, Math.min(16, Math.floor(rawWgY)));
  const reduceOp = options.reverseZ ? 'min' : 'max';

  return `// Auto-generated Hi-Z Depth Pyramid Downsample Compute Shader (#1549)
struct HiZParams {
  srcWidth: u32,
  srcHeight: u32,
  dstWidth: u32,
  dstHeight: u32,
};

@group(0) @binding(0) var<uniform> params: HiZParams;
@group(0) @binding(1) var<storage, read> srcDepth: array<f32>;
@group(0) @binding(2) var<storage, read_write> dstDepth: array<f32>;

@compute @workgroup_size(${wgX}, ${wgY}, 1)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x >= params.dstWidth || gid.y >= params.dstHeight) {
    return;
  }
  let sx0 = gid.x * 2u;
  let sy0 = gid.y * 2u;
  let sx1 = select(min(sx0 + 1u, params.srcWidth - 1u), params.srcWidth - 1u, gid.x + 1u == params.dstWidth);
  let sy1 = select(min(sy0 + 1u, params.srcHeight - 1u), params.srcHeight - 1u, gid.y + 1u == params.dstHeight);
  var depth = srcDepth[sy0 * params.srcWidth + sx0];
  for (var y = sy0; y <= sy1; y++) {
    for (var x = sx0; x <= sx1; x++) {
      depth = ${reduceOp}(depth, srcDepth[y * params.srcWidth + x]);
    }
  }
  dstDepth[gid.y * params.dstWidth + gid.x] = depth;
}
`;
}

/**
 * Generates a WebGPU WGSL compute shader for GPU-driven 6-plane frustum culling, optional Hi-Z
 * occlusion culling, and atomic `DrawIndexedIndirectArgs` compaction. Hi-Z checks
 * at most 8×8 covered base texels; larger footprints conservatively remain visible.
 */
export function buildGpuDrivenCullWgsl(options: GpuDrivenWgslOptions = {}): string {
  const rawWg = options.workgroupSize ?? 64;
  if (!Number.isFinite(rawWg) || rawWg < 1 || rawWg > 256) {
    throw new RangeError('buildGpuDrivenCullWgsl: workgroupSize must be finite in [1, 256]');
  }
  const wg = Math.max(32, Math.min(256, Math.floor(rawWg)));
  const enableHiZ = options.enableHiZ ?? true;
  const reverseZ = options.reverseZ ?? false;
  const hizCompare = reverseZ
    ? 'nearestZ + cam.occlusionBias < hizDepth'
    : 'nearestZ - cam.occlusionBias > hizDepth';

  return `// Auto-generated GPU-Driven Frustum + Hi-Z Culling & Indirect Compaction Compute Shader (#1549)
struct GpuInstance {
  boundsMin: vec3<f32>,
  batchIndex: u32,
  boundsMax: vec3<f32>,
  flags: u32,
  boundingSphere: vec4<f32>,
  lodBias: f32,
  instanceIndex: u32,
  pad0: u32,
  pad1: u32,
};

struct DrawIndexedIndirectArgs {
  indexCount: u32,
  instanceCount: atomic<u32>,
  firstIndex: u32,
  baseVertex: i32,
  firstInstance: u32,
};

struct CullUniforms {
  viewProj: mat4x4<f32>,
  frustumPlanes: array<vec4<f32>, 6>,
  viewport: vec2<f32>,
  instanceCount: u32,
  batchCount: u32,
  minScreenPixels: f32,
  occlusionBias: f32,
  hizWidth: u32,
  hizHeight: u32,
};

@group(0) @binding(0) var<uniform> cam: CullUniforms;
@group(0) @binding(1) var<storage, read> instances: array<GpuInstance>;
@group(0) @binding(2) var<storage, read_write> indirectArgs: array<DrawIndexedIndirectArgs>;
@group(0) @binding(3) var<storage, read_write> visibleInstances: array<u32>;
@group(0) @binding(4) var<storage, read> batchMaxInstances: array<u32>;
${enableHiZ ? '@group(0) @binding(5) var<storage, read> hizMip0: array<f32>;' : ''}

fn isOutsideFrustum(bMin: vec3<f32>, bMax: vec3<f32>) -> bool {
  for (var i = 0u; i < 6u; i = i + 1u) {
    let p = cam.frustumPlanes[i];
    let px = select(bMin.x, bMax.x, p.x >= 0.0);
    let py = select(bMin.y, bMax.y, p.y >= 0.0);
    let pz = select(bMin.z, bMax.z, p.z >= 0.0);
    if (p.x * px + p.y * py + p.z * pz + p.w < 0.0) {
      return true;
    }
  }
  return false;
}

@compute @workgroup_size(${wg}, 1, 1)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let idx = gid.x;
  if (idx >= cam.instanceCount) {
    return;
  }
  let inst = instances[idx];
  if (inst.batchIndex >= cam.batchCount || inst.flags == 0u) {
    return;
  }
  if (isOutsideFrustum(inst.boundsMin, inst.boundsMax)) {
    return;
  }

  var uvMin = vec2<f32>(1e20);
  var uvMax = vec2<f32>(-1e20);
  var nearestZ = ${reverseZ ? '0.0' : '1.0'};
  var completeProjection = true;
  for (var i = 0u; i < 8u; i++) {
    let p = select(inst.boundsMin, inst.boundsMax, (vec3<u32>(i) & vec3<u32>(1u, 2u, 4u)) != vec3<u32>(0u));
    let clip = cam.viewProj * vec4<f32>(p, 1.0);
    if (!(clip.w > 1e-5)) {
      completeProjection = false;
      break;
    }
    let ndc = clip.xyz / clip.w;
    let uv = vec2<f32>(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
    uvMin = min(uvMin, uv);
    uvMax = max(uvMax, uv);
    nearestZ = ${reverseZ ? 'max' : 'min'}(nearestZ, clamp(ndc.z, 0.0, 1.0));
  }
  if (completeProjection) {
    if (length((uvMax - uvMin) * cam.viewport) < cam.minScreenPixels) {
      return;
    }
${enableHiZ ? `    // Bound per-instance work. Larger or unavailable footprints remain visible.
    if (cam.hizWidth != 0u && cam.hizHeight != 0u) {
      let dims = vec2<u32>(cam.hizWidth, cam.hizHeight);
      let lo = min(dims - 1u, vec2<u32>(clamp(uvMin, vec2<f32>(0.0), vec2<f32>(1.0)) * vec2<f32>(dims)));
      let hi = min(dims - 1u, vec2<u32>(clamp(uvMax, vec2<f32>(0.0), vec2<f32>(1.0)) * vec2<f32>(dims)));
      let span = hi - lo + 1u;
      if (span.x <= 8u && span.y <= 8u && cam.hizHeight <= arrayLength(&hizMip0) / cam.hizWidth) {
        var hidden = true;
        for (var y = lo.y; y <= hi.y; y++) {
          for (var x = lo.x; x <= hi.x; x++) {
            let hizDepth = hizMip0[y * cam.hizWidth + x];
            hidden = hidden && hizDepth >= 0.0 && hizDepth <= 1.0 && (${hizCompare});
          }
        }
        if (hidden) { return; }
      }
    }` : ''}
  }

  let first = indirectArgs[inst.batchIndex].firstInstance;
  let visibleLength = arrayLength(&visibleInstances);
  if (first >= visibleLength) { return; }
  let capacity = min(batchMaxInstances[inst.batchIndex], visibleLength - first);
  loop {
    let slot = atomicLoad(&indirectArgs[inst.batchIndex].instanceCount);
    if (slot >= capacity) { return; }
    let reserved = atomicCompareExchangeWeak(&indirectArgs[inst.batchIndex].instanceCount, slot, slot + 1u);
    if (reserved.exchanged) {
      visibleInstances[first + slot] = inst.instanceIndex;
      return;
    }
  }
}
`;
}

/**
 * Generates a WebGPU WGSL compute shader for view-dependent bicubic Bézier patch adaptive
 * tessellation factor evaluation using Wang's screen-space curvature bound.
 */
export function buildAdaptiveTessellationWgsl(options: AdaptiveTessWgslOptions = {}): string {
  const rawWg = options.workgroupSize ?? 64;
  const rawMaxL = options.maxTessLevel ?? 32;
  if (!Number.isFinite(rawWg) || rawWg < 1 || rawWg > 256) {
    throw new RangeError('buildAdaptiveTessellationWgsl: workgroupSize must be finite in [1, 256]');
  }
  if (!Number.isFinite(rawMaxL) || rawMaxL < 2 || rawMaxL > 64) {
    throw new RangeError('buildAdaptiveTessellationWgsl: maxTessLevel must be finite in [2, 64]');
  }
  const wg = Math.max(32, Math.min(256, Math.floor(rawWg)));
  const maxL = Math.max(2, Math.min(64, Math.floor(rawMaxL)));

  return `// Auto-generated View-Dependent Adaptive Bicubic Patch Tessellation Compute Shader (#1549)
struct TessUniforms {
  viewProj: mat4x4<f32>,
  viewport: vec2<f32>,
  targetPixelError: f32,
  patchCount: u32,
  minTessLevel: u32,
  maxTessLevel: u32,
  pad0: u32,
  pad1: u32,
};

struct PatchTessFactors {
  edgeBottom: u32,
  edgeRight: u32,
  edgeTop: u32,
  edgeLeft: u32,
  innerU: u32,
  innerV: u32,
  triangleCount: u32,
  pad: u32,
};

@group(0) @binding(0) var<uniform> cfg: TessUniforms;
// 16 vec4<f32> control points per bicubic patch (xyz = position)
@group(0) @binding(1) var<storage, read> patchControlPoints: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read_write> outFactors: array<PatchTessFactors>;

fn projectPx(p: vec3<f32>) -> vec2<f32> {
  let c = cfg.viewProj * vec4<f32>(p, 1.0);
  let invW = 1.0 / max(1e-4, abs(c.w));
  let ndc = c.xy * invW;
  return vec2<f32>((ndc.x * 0.5 + 0.5) * cfg.viewport.x, (0.5 - ndc.y * 0.5) * cfg.viewport.y);
}

fn cubicEdgeLevel(p0: vec3<f32>, p1: vec3<f32>, p2: vec3<f32>, p3: vec3<f32>) -> u32 {
  let s0 = projectPx(p0);
  let s1 = projectPx(p1);
  let s2 = projectPx(p2);
  let s3 = projectPx(p3);
  let d2a = length(s0 - 2.0 * s1 + s2);
  let d2b = length(s1 - 2.0 * s2 + s3);
  let maxD2 = max(d2a, d2b);
  let lenPx = length(s1 - s0) + length(s2 - s1) + length(s3 - s2);
  let wangN = sqrt((0.75 * maxD2) / max(1e-3, cfg.targetPixelError));
  let lenN = lenPx / max(16.0, cfg.targetPixelError * 48.0);
  let raw = u32(ceil(max(wangN, lenN)));
  return clamp(raw, cfg.minTessLevel, min(cfg.maxTessLevel, ${maxL}u));
}

@compute @workgroup_size(${wg}, 1, 1)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let pid = gid.x;
  if (pid >= cfg.patchCount) {
    return;
  }
  let b = pid * 16u;
  let eBot = cubicEdgeLevel(patchControlPoints[b + 0u].xyz, patchControlPoints[b + 1u].xyz, patchControlPoints[b + 2u].xyz, patchControlPoints[b + 3u].xyz);
  let eTop = cubicEdgeLevel(patchControlPoints[b + 12u].xyz, patchControlPoints[b + 13u].xyz, patchControlPoints[b + 14u].xyz, patchControlPoints[b + 15u].xyz);
  let eLft = cubicEdgeLevel(patchControlPoints[b + 0u].xyz, patchControlPoints[b + 4u].xyz, patchControlPoints[b + 8u].xyz, patchControlPoints[b + 12u].xyz);
  let eRgt = cubicEdgeLevel(patchControlPoints[b + 3u].xyz, patchControlPoints[b + 7u].xyz, patchControlPoints[b + 11u].xyz, patchControlPoints[b + 15u].xyz);

  let innerU = max(eBot, eTop);
  let innerV = max(eLft, eRgt);
  outFactors[pid] = PatchTessFactors(eBot, eRgt, eTop, eLft, innerU, innerV, 2u * innerU * innerV, 0u);
}
`;
}

// --- Phase 2 (#1549): Screen-Space Error NURBS Meshlet LOD & Large Assembly Benchmark ---

export interface NurbsMeshletPatchInput {
  readonly center: readonly [number, number, number];
  readonly spanMM: number;
  readonly maxCurvaturePerMM: number;
}

export interface NurbsMeshletLodDecision {
  readonly patchIndex: number;
  readonly screenErrorPx: number;
  readonly tessLevel: number;
  readonly triangleCount: number;
  readonly lodTier: 0 | 1 | 2 | 3;
}

/**
 * Evaluates screen-space chord error `e_px = (k_max * L^2 * focalPx) / (8 * dist)` for each NURBS
 * meshlet patch and assigns an adaptive tessellation subdivision level `[4..64]` and LOD tier.
 */
export function computeNurbsMeshletLod(
  patches: readonly NurbsMeshletPatchInput[],
  eyePos: readonly [number, number, number],
  viewportHeightPx: number,
  fovYDeg = 45,
  targetErrorPx = 0.75,
): NurbsMeshletLodDecision[] {
  const focalPx = (0.5 * viewportHeightPx) / Math.tan((fovYDeg * Math.PI) / 360);
  const out: NurbsMeshletLodDecision[] = new Array(patches.length);
  const safeErr = Math.max(0.1, targetErrorPx);
  for (let i = 0; i < patches.length; i++) {
    const p = patches[i];
    const dist = Math.max(1e-3, Math.hypot(p.center[0] - eyePos[0], p.center[1] - eyePos[1], p.center[2] - eyePos[2]));
    const chordErrPx = (Math.max(1e-4, p.maxCurvaturePerMM) * p.spanMM * p.spanMM * focalPx) / (8 * dist);
    const rawLevel = Math.ceil(Math.sqrt(chordErrPx / safeErr));
    const tessLevel = Math.max(4, Math.min(64, rawLevel));
    const lodTier: 0 | 1 | 2 | 3 = tessLevel >= 32 ? 0 : tessLevel >= 16 ? 1 : tessLevel >= 8 ? 2 : 3;
    out[i] = {
      patchIndex: i,
      screenErrorPx: chordErrPx,
      tessLevel,
      triangleCount: 2 * tessLevel * tessLevel,
      lodTier,
    };
  }
  return out;
}

/** Benchmarks GPU-driven frustum culling + NURBS meshlet LOD across a large assembly (default 5,000 instances). */
export function benchmarkLargeAssemblyGpuDrivenLod(
  instanceCount = 5000,
): {
  readonly instanceCount: number;
  readonly visibleInstances: number;
  readonly drawCallBatches: number;
  readonly totalMeshletTriangles: number;
  readonly elapsedMs: number;
} {
  if (!Number.isFinite(instanceCount) || !Number.isInteger(instanceCount) || instanceCount < 1 || instanceCount > MAX_BENCHMARK_INSTANCES) {
    throw new RangeError(`benchmarkLargeAssemblyGpuDrivenLod: instanceCount must be a finite integer in [1, ${MAX_BENCHMARK_INSTANCES}]`);
  }
  const batchCount = 25;
  const batches: GpuIndirectDrawTemplate[] = Array.from({ length: batchCount }, (_, b) => ({
    batchId: `batch_${b}`,
    indexCount: 360,
    firstIndex: b * 360,
    baseVertex: 0,
    maxInstances: Math.ceil(instanceCount / batchCount),
  }));
  const instances: GpuDrivenInstanceInput[] = new Array(instanceCount);
  const patches: NurbsMeshletPatchInput[] = new Array(instanceCount);
  const grid = Math.ceil(Math.cbrt(instanceCount));
  for (let i = 0; i < instanceCount; i++) {
    const gx = (i % grid) * 25;
    const gy = (Math.floor(i / grid) % grid) * 25;
    const gz = Math.floor(i / (grid * grid)) * 25;
    instances[i] = {
      instanceId: `inst_${i}`,
      batchIndex: i % batchCount,
      bounds: [gx - 5, gy - 5, gz - 5, gx + 5, gy + 5, gz + 5],
      flags: 1,
    };
    patches[i] = {
      center: [gx, gy, gz],
      spanMM: 10,
      maxCurvaturePerMM: 0.08 + (i % 5) * 0.02,
    };
  }
  const viewProj = [
    0.005, 0, 0, 0,
    0, 0.005, 0, 0,
    0, 0, -0.002, 0,
    -0.5, -0.5, 0.5, 1,
  ];
  const t0 = performance.now();
  const cull = executeGpuDrivenCullPass(batches, instances, {
    viewProj,
    viewportWidth: 1920,
    viewportHeight: 1080,
  }, { minScreenPixels: 1.5 });
  const lods = computeNurbsMeshletLod(patches, [100, 100, 400], 1080, 45, 0.75);
  let totalMeshletTriangles = 0;
  for (let i = 0; i < lods.length; i++) totalMeshletTriangles += lods[i].triangleCount;
  const elapsedMs = performance.now() - t0;
  return {
    instanceCount,
    visibleInstances: cull.stats.visibleInstances,
    drawCallBatches: cull.stats.activeBatchCount,
    totalMeshletTriangles,
    elapsedMs,
  };
}
