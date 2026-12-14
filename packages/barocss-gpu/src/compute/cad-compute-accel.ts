/**
 * WebGPU compute-shader acceleration for CAD viewport frustum culling and parametric
 * surface patch tessellation (`@barocss/gpu`, Top-14 #13).
 *
 * Zero `node:*` imports — runs identically in browsers, Cloudflare Workers, and Node 22+.
 * When a WebGPU `ComputeDevice` is supplied, dispatches WGSL compute shaders via `runCompute()`;
 * when unavailable, falls back deterministically to CPU mirrors producing layout-compatible buffers.
 */
import { runCompute, type ComputeDevice } from './dispatch.js';

// ── Public Interfaces ──

export interface FrustumInstanceAabb {
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
  readonly instanceId?: number;
}

export interface FrustumCullResult {
  readonly backend: 'webgpu' | 'cpu';
  readonly instanceCount: number;
  readonly visibleCount: number;
  readonly culledCount: number;
  /** `1` if visible inside/intersecting the 6-plane frustum, `0` if culled. */
  readonly visibilityMask: Uint32Array;
  /** Compact list of visible instance indices in ascending order. */
  readonly visibleIndices: Uint32Array;
}

export interface ParametricPatchMesh {
  readonly backend: 'webgpu' | 'cpu';
  readonly segU: number;
  readonly segV: number;
  readonly vertexCount: number;
  readonly triangleCount: number;
  /** Packed XYZ vertex positions (`vertexCount * 3` floats). */
  readonly positions: Float32Array;
  /** Packed unit XYZ vertex normals (`vertexCount * 3` floats). */
  readonly normals: Float32Array;
  /** Packed UV coordinates (`vertexCount * 2` floats). */
  readonly uvs: Float32Array;
  /** Counter-clockwise triangle indices (`segU * segV * 6` uint32s). */
  readonly indices: Uint32Array;
}

export interface WgslValidationReport {
  readonly ok: boolean;
  readonly entryPoints: readonly string[];
  readonly workgroupSizes: readonly string[];
  readonly issues: readonly string[];
}

export interface FrustumCullBenchmarkResult {
  readonly instanceCount: number;
  readonly visibleCount: number;
  readonly culledCount: number;
  readonly cpuMs: number;
  readonly throughputInstancesPerSec: number;
}

// ── Module-Level Frozen Constants & WGSL Shaders ──

/** Packed floats per instance AABB: `[minX, minY, minZ, pad, maxX, maxY, maxZ, instanceId]`. */
export const FRUSTUM_AABB_STRIDE_FLOATS = 8;

/** Packed floats per frustum plane (`a, b, c, d`) × 6 planes (`Left, Right, Bottom, Top, Near, Far`). */
export const FRUSTUM_PLANE_COUNT = 6;

const FRUSTUM_WORKGROUP_SIZE = 64;
const MAX_TESSELLATION_SEGMENTS = 256;
const MAX_BENCHMARK_INSTANCES = 1_000_000;

/**
 * WGSL compute shader performing 6-plane AABB frustum culling via exact positive-vertex (p-vertex)
 * signed distance tests. One invocation per instance (`workgroup_size(64)`).
 *
 * Bindings:
 * - `@binding(0)`: `aabbs` storage buffer (`array<InstanceAabb>`, 32 bytes/instance)
 * - `@binding(1)`: `planes` storage buffer (`array<vec4<f32>, 6>`, normalized `ax+by+cz+d >= 0`)
 * - `@binding(2)`: `visibility` read-write storage buffer (`array<u32>`, `1u` visible / `0u` culled)
 * - `@binding(3)`: `params` uniform (`vec4<u32>`: `x = instanceCount`)
 */
export const FRUSTUM_CULL_AABB_WGSL = /* wgsl */ `
struct InstanceAabb {
  minPad: vec4<f32>,
  maxId: vec4<f32>,
};

struct CullParams {
  instanceCount: u32,
  _pad0: u32,
  _pad1: u32,
  _pad2: u32,
};

@group(0) @binding(0) var<storage, read> aabbs: array<InstanceAabb>;
@group(0) @binding(1) var<storage, read> planes: array<vec4<f32>, 6>;
@group(0) @binding(2) var<storage, read_write> visibility: array<u32>;
@group(0) @binding(3) var<uniform> params: CullParams;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let idx = gid.x;
  if (idx >= params.instanceCount) {
    return;
  }
  let box = aabbs[idx];
  let bmin = min(box.minPad.xyz, box.maxId.xyz);
  let bmax = max(box.minPad.xyz, box.maxId.xyz);

  var visible: u32 = 1u;
  for (var p: u32 = 0u; p < 6u; p = p + 1u) {
    let pl = planes[p];
    let px = select(bmin.x, bmax.x, pl.x >= 0.0);
    let py = select(bmin.y, bmax.y, pl.y >= 0.0);
    let pz = select(bmin.z, bmax.z, pl.z >= 0.0);
    if (!(pl.x * px + pl.y * py + pl.z * pz + pl.w >= 0.0)) {
      visible = 0u;
      break;
    }
  }
  visibility[idx] = visible;
}
`;

/**
 * WGSL compute shader tessellating a bicubic Bézier tensor-product surface patch (`4×4` control
 * points) over an `(segU + 1) × (segV + 1)` parametric `(u, v)` grid, emitting interleaved
 * `pos.xyz`, `normal.xyz`, and `uv.xy` (8 floats = 32 bytes per vertex).
 *
 * Bindings:
 * - `@binding(0)`: `controlPoints` storage buffer (`array<vec4<f32>, 16>`, row-major `i * 4 + j`)
 * - `@binding(1)`: `vertices` read-write storage buffer (`array<TessVertex>`, 32 bytes/vertex)
 * - `@binding(2)`: `params` uniform (`vec4<u32>`: `x = segU`, `y = segV`, `z = totalVertices`)
 */
export const PARAMETRIC_PATCH_TESSELLATE_WGSL = /* wgsl */ `
struct TessVertex {
  posU: vec4<f32>,
  normV: vec4<f32>,
};

struct PatchParams {
  segU: u32,
  segV: u32,
  vertexCount: u32,
  _pad: u32,
};

@group(0) @binding(0) var<storage, read> controlPoints: array<vec4<f32>, 16>;
@group(0) @binding(1) var<storage, read_write> vertices: array<TessVertex>;
@group(0) @binding(2) var<uniform> params: PatchParams;

fn bernstein3(t: f32) -> vec4<f32> {
  let s = 1.0 - t;
  return vec4<f32>(s * s * s, 3.0 * s * s * t, 3.0 * s * t * t, t * t * t);
}

fn dBernstein3(t: f32) -> vec4<f32> {
  let s = 1.0 - t;
  return vec4<f32>(-3.0 * s * s, 3.0 * s * (1.0 - 3.0 * t), 3.0 * t * (2.0 - 3.0 * t), 3.0 * t * t);
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let idx = gid.x;
  if (idx >= params.vertexCount) {
    return;
  }
  let cols = params.segU + 1u;
  let iu = idx % cols;
  let iv = idx / cols;
  let u = f32(iu) / f32(params.segU);
  let v = f32(iv) / f32(params.segV);

  let bu = bernstein3(u);
  let bv = bernstein3(v);
  let dbu = dBernstein3(u);
  let dbv = dBernstein3(v);

  var pos = vec3<f32>(0.0, 0.0, 0.0);
  var du = vec3<f32>(0.0, 0.0, 0.0);
  var dv = vec3<f32>(0.0, 0.0, 0.0);

  for (var j: u32 = 0u; j < 4u; j = j + 1u) {
    let bvj = bv[j];
    let dbvj = dbv[j];
    for (var i: u32 = 0u; i < 4u; i = i + 1u) {
      let cp = controlPoints[j * 4u + i].xyz;
      let bui = bu[i];
      let dbui = dbu[i];
      pos = pos + cp * (bui * bvj);
      du = du + cp * (dbui * bvj);
      dv = dv + cp * (bui * dbvj);
    }
  }

  let duLen = length(du);
  let dvLen = length(dv);
  let uDir = select(vec3<f32>(0.0, 0.0, 0.0), du / duLen, duLen > 1e-12);
  let vDir = select(vec3<f32>(0.0, 0.0, 0.0), dv / dvLen, dvLen > 1e-12);
  let nRaw = cross(uDir, vDir);
  let nLen = length(nRaw);
  let nrm = select(vec3<f32>(0.0, 0.0, 1.0), nRaw / nLen, nLen > 1e-8);
  vertices[idx] = TessVertex(vec4<f32>(pos, u), vec4<f32>(nrm, v));
}
`;

// ── Internal Math Helpers (Module-Scope, Hygiene-Clean) ──

function normalizePlaneInto(out: Float32Array, offset: number, a: number, b: number, c: number, d: number): void {
  if (Number.isFinite(a) && Number.isFinite(b) && Number.isFinite(c) && Number.isFinite(d)) {
    const len = Math.hypot(a, b, c);
    if (Number.isFinite(len) && len > 1e-12) {
      const inv = 1 / len;
      const nx = a * inv;
      const ny = b * inv;
      const nz = c * inv;
      const nd = d * inv;
      if (Number.isFinite(nx) && Number.isFinite(ny) && Number.isFinite(nz) && Number.isFinite(nd)) {
        out[offset] = nx;
        out[offset + 1] = ny;
        out[offset + 2] = nz;
        out[offset + 3] = nd;
        return;
      }
    }
  }
  out[offset] = 0;
  out[offset + 1] = 0;
  out[offset + 2] = 0;
  out[offset + 3] = 0;
}

function validateControlPoints16(controlPoints16: Float32Array): void {
  if (controlPoints16.length !== 64) {
    throw new RangeError(`Expected 64 floats (16 x vec4f) for bicubic patch control points, got ${controlPoints16.length}.`);
  }
  for (let i = 0; i < 16; i++) {
    const base = i * 4;
    if (
      !Number.isFinite(controlPoints16[base])
      || !Number.isFinite(controlPoints16[base + 1])
      || !Number.isFinite(controlPoints16[base + 2])
    ) {
      throw new RangeError(`Control point ${i} contains non-finite coordinates.`);
    }
  }
}

function stripWgslComments(source: string): { readonly stripped: string; readonly unclosedBlockCommentAt: number } {
  const chars: string[] = new Array(source.length);
  let blockDepth = 0;
  let blockStart = -1;
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    const next = i + 1 < source.length ? source[i + 1] : '';
    if (blockDepth === 0) {
      if (ch === '/' && next === '/') {
        chars[i] = ' ';
        chars[i + 1] = ' ';
        i += 2;
        while (i < source.length && source[i] !== '\n') {
          chars[i] = ' ';
          i++;
        }
        if (i < source.length) chars[i] = '\n';
      } else if (ch === '/' && next === '*') {
        blockDepth = 1;
        blockStart = i;
        chars[i] = ' ';
        chars[i + 1] = ' ';
        i++;
      } else {
        chars[i] = ch;
      }
    } else if (ch === '/' && next === '*') {
      blockDepth++;
      chars[i] = ' ';
      chars[i + 1] = ' ';
      i++;
    } else if (ch === '*' && next === '/') {
      blockDepth--;
      chars[i] = ' ';
      chars[i + 1] = ' ';
      i++;
    } else {
      chars[i] = ch === '\n' ? '\n' : ' ';
    }
  }
  return {
    stripped: chars.join(''),
    unclosedBlockCommentAt: blockDepth > 0 ? blockStart : -1,
  };
}

function bernstein3Array(t: number): readonly [number, number, number, number] {
  const s = 1 - t;
  return [s * s * s, 3 * s * s * t, 3 * s * t * t, t * t * t];
}

function dBernstein3Array(t: number): readonly [number, number, number, number] {
  const s = 1 - t;
  return [-3 * s * s, 3 * s * (1 - 3 * t), 3 * t * (2 - 3 * t), 3 * t * t];
}

function compactVisibleIndices(mask: Uint32Array): Uint32Array {
  let count = 0;
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] !== 0) count++;
  }
  const indices = new Uint32Array(count);
  let cursor = 0;
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] !== 0) indices[cursor++] = i;
  }
  return indices;
}

function unpackInterleavedVertices(
  packed: Float32Array,
  vertexCount: number,
): { positions: Float32Array; normals: Float32Array; uvs: Float32Array } {
  const positions = new Float32Array(vertexCount * 3);
  const normals = new Float32Array(vertexCount * 3);
  const uvs = new Float32Array(vertexCount * 2);
  for (let i = 0; i < vertexCount; i++) {
    const s = i * 8;
    const p = i * 3;
    const t = i * 2;
    positions[p] = packed[s];
    positions[p + 1] = packed[s + 1];
    positions[p + 2] = packed[s + 2];
    uvs[t] = packed[s + 3];
    normals[p] = packed[s + 4];
    normals[p + 1] = packed[s + 5];
    normals[p + 2] = packed[s + 6];
    uvs[t + 1] = packed[s + 7];
  }
  return { positions, normals, uvs };
}

// ── Public Frustum Culling API ──

/**
 * Extract 6 normalized Gribb-Hartmann frustum planes (`Left, Right, Bottom, Top, Near, Far`)
 * from a 4×4 column-major view-projection matrix (WebGPU `z ∈ [0, w]` clip convention).
 */
export function extractFrustumPlanesFromViewProj(viewProjColMajor: Float32Array | readonly number[]): Float32Array {
  if (viewProjColMajor.length < 16) {
    throw new RangeError(`Expected 16 floats for 4x4 column-major matrix, got ${viewProjColMajor.length}.`);
  }
  const m = viewProjColMajor;
  const r0x = m[0], r0y = m[4], r0z = m[8], r0w = m[12];
  const r1x = m[1], r1y = m[5], r1z = m[9], r1w = m[13];
  const r2x = m[2], r2y = m[6], r2z = m[10], r2w = m[14];
  const r3x = m[3], r3y = m[7], r3z = m[11], r3w = m[15];

  const planes = new Float32Array(FRUSTUM_PLANE_COUNT * 4);
  // Left:   row3 + row0 >= 0
  normalizePlaneInto(planes, 0, r3x + r0x, r3y + r0y, r3z + r0z, r3w + r0w);
  // Right:  row3 - row0 >= 0
  normalizePlaneInto(planes, 4, r3x - r0x, r3y - r0y, r3z - r0z, r3w - r0w);
  // Bottom: row3 + row1 >= 0
  normalizePlaneInto(planes, 8, r3x + r1x, r3y + r1y, r3z + r1z, r3w + r1w);
  // Top:    row3 - row1 >= 0
  normalizePlaneInto(planes, 12, r3x - r1x, r3y - r1y, r3z - r1z, r3w - r1w);
  // Near (WebGPU z >= 0): row2 >= 0
  normalizePlaneInto(planes, 16, r2x, r2y, r2z, r2w);
  // Far (WebGPU z <= w):  row3 - row2 >= 0
  normalizePlaneInto(planes, 20, r3x - r2x, r3y - r2y, r3z - r2z, r3w - r2w);
  return planes;
}

/** Pack instance AABBs into the 32-byte-per-instance WGSL storage buffer layout. */
export function packInstanceAabbs(instances: readonly FrustumInstanceAabb[]): Float32Array {
  const out = new Float32Array(instances.length * FRUSTUM_AABB_STRIDE_FLOATS);
  for (let i = 0; i < instances.length; i++) {
    const inst = instances[i];
    if (!inst || !inst.min || !inst.max) {
      throw new RangeError(`Instance AABB ${i} must provide min and max coordinates.`);
    }
    const minX = inst.min[0], minY = inst.min[1], minZ = inst.min[2];
    const maxX = inst.max[0], maxY = inst.max[1], maxZ = inst.max[2];
    if (
      !Number.isFinite(minX) || !Number.isFinite(minY) || !Number.isFinite(minZ)
      || !Number.isFinite(maxX) || !Number.isFinite(maxY) || !Number.isFinite(maxZ)
    ) {
      throw new RangeError(`Instance AABB ${i} contains non-finite coordinates.`);
    }
    const id = inst.instanceId ?? i;
    if (!Number.isFinite(id)) {
      throw new RangeError(`Instance AABB ${i} has non-finite instanceId.`);
    }
    const base = i * FRUSTUM_AABB_STRIDE_FLOATS;
    out[base] = minX <= maxX ? minX : maxX;
    out[base + 1] = minY <= maxY ? minY : maxY;
    out[base + 2] = minZ <= maxZ ? minZ : maxZ;
    out[base + 3] = 0;
    out[base + 4] = minX <= maxX ? maxX : minX;
    out[base + 5] = minY <= maxY ? maxY : minY;
    out[base + 6] = minZ <= maxZ ? maxZ : minZ;
    out[base + 7] = id;
  }
  return out;
}

/** Deterministic CPU mirror of `FRUSTUM_CULL_AABB_WGSL`. */
export function cullInstanceAabbsCpu(
  packedAabbs: Float32Array,
  frustumPlanes: Float32Array,
): FrustumCullResult {
  if (packedAabbs.length % FRUSTUM_AABB_STRIDE_FLOATS !== 0) {
    throw new RangeError(`packedAabbs length (${packedAabbs.length}) must be a multiple of ${FRUSTUM_AABB_STRIDE_FLOATS}.`);
  }
  if (frustumPlanes.length !== FRUSTUM_PLANE_COUNT * 4) {
    throw new RangeError(`frustumPlanes must contain ${FRUSTUM_PLANE_COUNT * 4} floats (got ${frustumPlanes.length}).`);
  }
  const instanceCount = packedAabbs.length / FRUSTUM_AABB_STRIDE_FLOATS;
  const visibilityMask = new Uint32Array(instanceCount);

  let planesFinite = true;
  for (let k = 0; k < FRUSTUM_PLANE_COUNT * 4; k++) {
    if (!Number.isFinite(frustumPlanes[k])) {
      planesFinite = false;
      break;
    }
  }
  if (!planesFinite) {
    return {
      backend: 'cpu',
      instanceCount,
      visibleCount: 0,
      culledCount: instanceCount,
      visibilityMask,
      visibleIndices: new Uint32Array(0),
    };
  }

  const p0x = frustumPlanes[0], p0y = frustumPlanes[1], p0z = frustumPlanes[2], p0w = frustumPlanes[3];
  const p1x = frustumPlanes[4], p1y = frustumPlanes[5], p1z = frustumPlanes[6], p1w = frustumPlanes[7];
  const p2x = frustumPlanes[8], p2y = frustumPlanes[9], p2z = frustumPlanes[10], p2w = frustumPlanes[11];
  const p3x = frustumPlanes[12], p3y = frustumPlanes[13], p3z = frustumPlanes[14], p3w = frustumPlanes[15];
  const p4x = frustumPlanes[16], p4y = frustumPlanes[17], p4z = frustumPlanes[18], p4w = frustumPlanes[19];
  const p5x = frustumPlanes[20], p5y = frustumPlanes[21], p5z = frustumPlanes[22], p5w = frustumPlanes[23];

  for (let i = 0; i < instanceCount; i++) {
    const b = i * FRUSTUM_AABB_STRIDE_FLOATS;
    const rawMinX = packedAabbs[b], rawMinY = packedAabbs[b + 1], rawMinZ = packedAabbs[b + 2];
    const rawMaxX = packedAabbs[b + 4], rawMaxY = packedAabbs[b + 5], rawMaxZ = packedAabbs[b + 6];
    if (
      !Number.isFinite(rawMinX) || !Number.isFinite(rawMinY) || !Number.isFinite(rawMinZ)
      || !Number.isFinite(rawMaxX) || !Number.isFinite(rawMaxY) || !Number.isFinite(rawMaxZ)
    ) {
      visibilityMask[i] = 0;
      continue;
    }
    const minX = rawMinX <= rawMaxX ? rawMinX : rawMaxX;
    const maxX = rawMinX <= rawMaxX ? rawMaxX : rawMinX;
    const minY = rawMinY <= rawMaxY ? rawMinY : rawMaxY;
    const maxY = rawMinY <= rawMaxY ? rawMaxY : rawMinY;
    const minZ = rawMinZ <= rawMaxZ ? rawMinZ : rawMaxZ;
    const maxZ = rawMinZ <= rawMaxZ ? rawMaxZ : rawMinZ;

    if (
      !(p0x * (p0x >= 0 ? maxX : minX) + p0y * (p0y >= 0 ? maxY : minY) + p0z * (p0z >= 0 ? maxZ : minZ) + p0w >= 0) ||
      !(p1x * (p1x >= 0 ? maxX : minX) + p1y * (p1y >= 0 ? maxY : minY) + p1z * (p1z >= 0 ? maxZ : minZ) + p1w >= 0) ||
      !(p2x * (p2x >= 0 ? maxX : minX) + p2y * (p2y >= 0 ? maxY : minY) + p2z * (p2z >= 0 ? maxZ : minZ) + p2w >= 0) ||
      !(p3x * (p3x >= 0 ? maxX : minX) + p3y * (p3y >= 0 ? maxY : minY) + p3z * (p3z >= 0 ? maxZ : minZ) + p3w >= 0) ||
      !(p4x * (p4x >= 0 ? maxX : minX) + p4y * (p4y >= 0 ? maxY : minY) + p4z * (p4z >= 0 ? maxZ : minZ) + p4w >= 0) ||
      !(p5x * (p5x >= 0 ? maxX : minX) + p5y * (p5y >= 0 ? maxY : minY) + p5z * (p5z >= 0 ? maxZ : minZ) + p5w >= 0)
    ) {
      visibilityMask[i] = 0;
    } else {
      visibilityMask[i] = 1;
    }
  }

  const visibleIndices = compactVisibleIndices(visibilityMask);
  return {
    backend: 'cpu',
    instanceCount,
    visibleCount: visibleIndices.length,
    culledCount: instanceCount - visibleIndices.length,
    visibilityMask,
    visibleIndices,
  };
}

/**
 * Execute 6-plane AABB frustum culling on WebGPU when `device` is provided, falling back
 * deterministically to `cullInstanceAabbsCpu` when WebGPU is unavailable.
 */
export async function cullInstanceAabbsWebGpu(
  packedAabbs: Float32Array,
  frustumPlanes: Float32Array,
  device?: ComputeDevice | null,
): Promise<FrustumCullResult> {
  const cpuFallback = () => cullInstanceAabbsCpu(packedAabbs, frustumPlanes);
  const instanceCount = packedAabbs.length / FRUSTUM_AABB_STRIDE_FLOATS;
  if (!device || instanceCount === 0) {
    return cpuFallback();
  }
  if (packedAabbs.length % FRUSTUM_AABB_STRIDE_FLOATS !== 0 || frustumPlanes.length !== FRUSTUM_PLANE_COUNT * 4) {
    return cpuFallback();
  }

  const params = new ArrayBuffer(16);
  new Uint32Array(params)[0] = instanceCount;
  const [outBuf] = await runCompute(device, {
    code: FRUSTUM_CULL_AABB_WGSL,
    label: 'cad-frustum-cull-aabb',
    inputs: [packedAabbs, frustumPlanes],
    params,
    outputs: [instanceCount * 4],
    invocations: instanceCount,
  });
  const visibilityMask = new Uint32Array(outBuf);
  const visibleIndices = compactVisibleIndices(visibilityMask);
  return {
    backend: 'webgpu',
    instanceCount,
    visibleCount: visibleIndices.length,
    culledCount: instanceCount - visibleIndices.length,
    visibilityMask,
    visibleIndices,
  };
}

// ── Public Parametric Surface Patch Tessellation API ──

/** Build CCW triangle index buffer for a `(segU + 1) × (segV + 1)` parametric surface grid. */
export function buildGridPatchIndices(segU: number, segV: number): Uint32Array {
  if (!Number.isInteger(segU) || segU < 1 || segU > MAX_TESSELLATION_SEGMENTS) {
    throw new RangeError(`segU must be an integer in [1, ${MAX_TESSELLATION_SEGMENTS}] (got ${segU}).`);
  }
  if (!Number.isInteger(segV) || segV < 1 || segV > MAX_TESSELLATION_SEGMENTS) {
    throw new RangeError(`segV must be an integer in [1, ${MAX_TESSELLATION_SEGMENTS}] (got ${segV}).`);
  }
  const cols = segU + 1;
  const indices = new Uint32Array(segU * segV * 6);
  let cursor = 0;
  for (let v = 0; v < segV; v++) {
    for (let u = 0; u < segU; u++) {
      const i00 = v * cols + u;
      const i10 = i00 + 1;
      const i01 = i00 + cols;
      const i11 = i01 + 1;
      indices[cursor++] = i00;
      indices[cursor++] = i10;
      indices[cursor++] = i11;
      indices[cursor++] = i00;
      indices[cursor++] = i11;
      indices[cursor++] = i01;
    }
  }
  return indices;
}

/**
 * Pack 16 control points (`4×4` row-major `[x, y, z]`) into the 64-float (`16 × vec4f`) WGSL
 * storage buffer layout expected by `PARAMETRIC_PATCH_TESSELLATE_WGSL`.
 */
export function packBicubicControlPoints(points: readonly (readonly [number, number, number])[]): Float32Array {
  if (points.length !== 16) {
    throw new RangeError(`Bicubic patch requires exactly 16 control points (got ${points.length}).`);
  }
  const out = new Float32Array(64);
  for (let i = 0; i < 16; i++) {
    const p = points[i];
    if (!p || !Number.isFinite(p[0]) || !Number.isFinite(p[1]) || !Number.isFinite(p[2])) {
      throw new RangeError(`Control point ${i} contains non-finite coordinates.`);
    }
    out[i * 4] = p[0];
    out[i * 4 + 1] = p[1];
    out[i * 4 + 2] = p[2];
    out[i * 4 + 3] = 1;
  }
  return out;
}

/** Deterministic CPU mirror of `PARAMETRIC_PATCH_TESSELLATE_WGSL`. */
export function tessellateBicubicPatchCpu(
  controlPoints16: Float32Array,
  segU: number,
  segV: number,
): ParametricPatchMesh {
  validateControlPoints16(controlPoints16);
  const indices = buildGridPatchIndices(segU, segV);
  const cols = segU + 1;
  const rows = segV + 1;
  const vertexCount = cols * rows;
  const positions = new Float32Array(vertexCount * 3);
  const normals = new Float32Array(vertexCount * 3);
  const uvs = new Float32Array(vertexCount * 2);

  for (let iv = 0; iv < rows; iv++) {
    const v = iv / segV;
    const bv = bernstein3Array(v);
    const dbv = dBernstein3Array(v);
    for (let iu = 0; iu < cols; iu++) {
      const u = iu / segU;
      const bu = bernstein3Array(u);
      const dbu = dBernstein3Array(u);

      let px = 0, py = 0, pz = 0;
      let dux = 0, duy = 0, duz = 0;
      let dvx = 0, dvy = 0, dvz = 0;

      for (let j = 0; j < 4; j++) {
        const bvj = bv[j];
        const dbvj = dbv[j];
        for (let i = 0; i < 4; i++) {
          const base = (j * 4 + i) * 4;
          const cx = controlPoints16[base];
          const cy = controlPoints16[base + 1];
          const cz = controlPoints16[base + 2];
          const w = bu[i] * bvj;
          const wu = dbu[i] * bvj;
          const wv = bu[i] * dbvj;
          px += cx * w; py += cy * w; pz += cz * w;
          dux += cx * wu; duy += cy * wu; duz += cz * wu;
          dvx += cx * wv; dvy += cy * wv; dvz += cz * wv;
        }
      }

      // Scale tangent vectors before cross product so large finite coordinates never overflow nLen to Infinity.
      const duLen = Math.hypot(dux, duy, duz);
      const dvLen = Math.hypot(dvx, dvy, dvz);
      let nx = 0;
      let ny = 0;
      let nz = 0;
      let nLen = 0;
      if (Number.isFinite(duLen) && duLen > 1e-12 && Number.isFinite(dvLen) && dvLen > 1e-12) {
        const ux = dux / duLen, uy = duy / duLen, uz = duz / duLen;
        const vx = dvx / dvLen, vy = dvy / dvLen, vz = dvz / dvLen;
        nx = uy * vz - uz * vy;
        ny = uz * vx - ux * vz;
        nz = ux * vy - uy * vx;
        nLen = Math.hypot(nx, ny, nz);
      }
      const idx = iv * cols + iu;
      const pOff = idx * 3;
      const uvOff = idx * 2;
      positions[pOff] = px;
      positions[pOff + 1] = py;
      positions[pOff + 2] = pz;
      if (Number.isFinite(nLen) && nLen > 1e-8) {
        const invN = 1 / nLen;
        const fx = nx * invN;
        const fy = ny * invN;
        const fz = nz * invN;
        if (Number.isFinite(fx) && Number.isFinite(fy) && Number.isFinite(fz)) {
          normals[pOff] = fx;
          normals[pOff + 1] = fy;
          normals[pOff + 2] = fz;
        } else {
          normals[pOff] = 0;
          normals[pOff + 1] = 0;
          normals[pOff + 2] = 1;
        }
      } else {
        normals[pOff] = 0;
        normals[pOff + 1] = 0;
        normals[pOff + 2] = 1;
      }
      uvs[uvOff] = u;
      uvs[uvOff + 1] = v;
    }
  }

  return {
    backend: 'cpu',
    segU,
    segV,
    vertexCount,
    triangleCount: segU * segV * 2,
    positions,
    normals,
    uvs,
    indices,
  };
}

/**
 * Tessellate a bicubic Bézier surface patch via WebGPU `PARAMETRIC_PATCH_TESSELLATE_WGSL` when
 * `device` is supplied, falling back deterministically to `tessellateBicubicPatchCpu`.
 */
export async function tessellateBicubicPatchWebGpu(
  controlPoints16: Float32Array,
  segU: number,
  segV: number,
  device?: ComputeDevice | null,
): Promise<ParametricPatchMesh> {
  if (!device) {
    return tessellateBicubicPatchCpu(controlPoints16, segU, segV);
  }
  validateControlPoints16(controlPoints16);
  const indices = buildGridPatchIndices(segU, segV);
  const vertexCount = (segU + 1) * (segV + 1);
  const params = new ArrayBuffer(16);
  const u32 = new Uint32Array(params);
  u32[0] = segU;
  u32[1] = segV;
  u32[2] = vertexCount;
  u32[3] = FRUSTUM_WORKGROUP_SIZE;

  const [outBuf] = await runCompute(device, {
    code: PARAMETRIC_PATCH_TESSELLATE_WGSL,
    label: 'cad-parametric-patch-tessellate',
    inputs: [controlPoints16],
    params,
    outputs: [vertexCount * 32],
    invocations: vertexCount,
  });
  const { positions, normals, uvs } = unpackInterleavedVertices(new Float32Array(outBuf), vertexCount);
  return {
    backend: 'webgpu',
    segU,
    segV,
    vertexCount,
    triangleCount: segU * segV * 2,
    positions,
    normals,
    uvs,
    indices,
  };
}

// ── Static WGSL Sanity Validator & 10k-Instance Benchmark ──

/** Lightweight, zero-dependency static WGSL compute-shader validator for CI & unit tests. */
export function validateComputeWgslSource(source: string): WgslValidationReport {
  const issues: string[] = [];
  if (typeof source !== 'string' || !source.trim()) {
    return { ok: false, entryPoints: [], workgroupSizes: [], issues: ['WGSL source is empty'] };
  }
  const { stripped, unclosedBlockCommentAt } = stripWgslComments(source);
  if (unclosedBlockCommentAt >= 0) {
    issues.push(`Unclosed block comment starting at char ${unclosedBlockCommentAt}`);
  }
  let braceDepth = 0;
  let parenDepth = 0;
  for (let i = 0; i < stripped.length; i++) {
    const ch = stripped[i];
    if (ch === '{') braceDepth++;
    else if (ch === '}') braceDepth--;
    else if (ch === '(') parenDepth++;
    else if (ch === ')') parenDepth--;
    if (braceDepth < 0) issues.push(`Unmatched '}' at char ${i}`);
    if (parenDepth < 0) issues.push(`Unmatched ')' at char ${i}`);
  }
  if (braceDepth !== 0) issues.push(`Unclosed '{' (depth=${braceDepth})`);
  if (parenDepth !== 0) issues.push(`Unclosed '(' (depth=${parenDepth})`);
  if (!/@compute\b/.test(stripped)) issues.push('Missing @compute stage attribute');
  if (!/@group\(\d+\)\s*@binding\(\d+\)/.test(stripped)) issues.push('Missing @group/@binding declarations');

  const workgroupSizes = Array.from(stripped.matchAll(/@workgroup_size\(([^)]+)\)/g), (m) => m[1].trim());
  if (!workgroupSizes.length) issues.push('Missing @workgroup_size(...) attribute');

  const entryPoints = Array.from(
    stripped.matchAll(/@compute[\s\S]*?@workgroup_size\([^)]+\)\s*fn\s+([A-Za-z_][A-Za-z0-9_]*)/g),
    (m) => m[1],
  );
  if (!entryPoints.length) issues.push('Missing @compute entry point function');

  return {
    ok: issues.length === 0,
    entryPoints,
    workgroupSizes,
    issues,
  };
}

/** Deterministic 10,000-instance frustum culling benchmark (default `10_000` instances). */
export function benchmarkFrustumCulling10k(instanceCount = 10_000): FrustumCullBenchmarkResult {
  if (
    typeof instanceCount !== 'number'
    || !Number.isInteger(instanceCount)
    || instanceCount < 1
    || instanceCount > MAX_BENCHMARK_INSTANCES
  ) {
    throw new RangeError(
      `instanceCount must be a finite integer in [1, ${MAX_BENCHMARK_INSTANCES}] (got ${instanceCount}).`,
    );
  }
  const instances: FrustumInstanceAabb[] = new Array(instanceCount);
  const gridSide = Math.ceil(Math.cbrt(instanceCount));
  for (let i = 0; i < instanceCount; i++) {
    const gx = (i % gridSide) - gridSide / 2;
    const gy = (Math.floor(i / gridSide) % gridSide) - gridSide / 2;
    const gz = Math.floor(i / (gridSide * gridSide)) - gridSide / 2;
    const cx = gx * 25;
    const cy = gy * 25;
    const cz = gz * 25;
    instances[i] = {
      min: [cx - 5, cy - 5, cz - 5],
      max: [cx + 5, cy + 5, cz + 5],
      instanceId: i,
    };
  }
  const packed = packInstanceAabbs(instances);
  // Orthographic box frustum covering [-150, 150] x [-150, 150] x [0, 300]
  const ortho = new Float32Array([
    1 / 150, 0, 0, 0,
    0, 1 / 150, 0, 0,
    0, 0, 1 / 300, 0,
    0, 0, 0, 1,
  ]);
  const planes = extractFrustumPlanesFromViewProj(ortho);

  const t0 = performance.now();
  const res = cullInstanceAabbsCpu(packed, planes);
  const cpuMs = Math.max(0.001, performance.now() - t0);

  return {
    instanceCount,
    visibleCount: res.visibleCount,
    culledCount: res.culledCount,
    cpuMs: Math.round(cpuMs * 100) / 100,
    throughputInstancesPerSec: Math.round((instanceCount / cpuMs) * 1000),
  };
}
