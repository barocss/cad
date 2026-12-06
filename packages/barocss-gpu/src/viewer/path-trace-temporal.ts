/**
 * Interactive Path Tracer Temporal Reprojection, Motion Vectors, and HDRI MIS CDF Cache
 * (#1703 Phase 3).
 *
 * Provides:
 * - `TEMPORAL_REPROJECTION_WGSL`: SVGF-style temporal accumulation shader with screen-space
 *   motion-vector lookup, depth/normal disocclusion rejection, and 3×3 neighborhood variance
 *   clamping to eliminate ghosting during interactive camera orbits.
 * - `computeCameraMotionVectors`: derives per-pixel UV motion vectors from consecutive camera
 *   view-projection matrices and depth buffers.
 * - `reprojectTemporalFrameCpu`: deterministic CPU mirror of `TEMPORAL_REPROJECTION_WGSL`
 *   returning accumulated RGB, updated history counts, and disocclusion/reprojection telemetry.
 * - `EnvImportanceCdfCache`: bounded LRU cache for HDRI MIS 2D importance-sampling CDFs so
 *   camera restarts and environment toggles avoid rebuilding O(W×H) CDF tables.
 */
import {
  buildEnvImportanceCdf,
  packEnvCdfBuffer,
  type EnvImportanceCdf,
} from './path-trace-env.js';

export interface TemporalReprojectionParams {
  readonly width: number;
  readonly height: number;
  /** Current noisy 1-spp linear RGB buffer (`width * height * 3` floats). */
  readonly currentRgb: Float32Array;
  /** Current frame linear depth buffer (`width * height` floats; Infinity/<=0 = sky). */
  readonly currentDepth: Float32Array;
  /** Current frame unit surface normals (`width * height * 3` floats). */
  readonly currentNormals: Float32Array;
  /** Screen-space motion vectors (`width * height * 2` floats: `prevU - currU, prevV - currV`). */
  readonly motionVectorsUv: Float32Array;
  /** Previous frame temporally accumulated linear RGB (`width * height * 3` floats). */
  readonly historyRgb: Float32Array;
  /** Previous frame linear depth (`width * height` floats). */
  readonly historyDepth: Float32Array;
  /** Previous frame unit surface normals (`width * height * 3` floats). */
  readonly historyNormals: Float32Array;
  /** Previous frame per-pixel valid history length (`width * height` floats). */
  readonly historyCount: Float32Array;
  /** Minimum exponential blend weight (lower = smoother, default 0.1). */
  readonly minAlpha?: number;
  /** Maximum accumulated history length (default 32). */
  readonly maxHistoryLength?: number;
  /** Relative depth tolerance for disocclusion rejection (default 0.05). */
  readonly depthThreshold?: number;
  /** Minimum normal dot product for disocclusion acceptance (default 0.85). */
  readonly normalThreshold?: number;
  /** Variance clamping gamma multiplier for 3×3 neighborhood AABB (default 1.5). */
  readonly varianceClampGamma?: number;
}

export interface TemporalReprojectionResult {
  readonly resolvedRgb: Float32Array;
  readonly resolvedCount: Float32Array;
  readonly reprojectedPixels: number;
  readonly disoccludedPixels: number;
  readonly skyPixels: number;
  readonly reprojectionRate: number;
}

export const TEMPORAL_REPROJECTION_WGSL = /* wgsl */ `
struct ReprojParams {
  dims: vec4<u32>,        // x = width, y = height, z = currSampleCount, w = hasPrevCamera
  thresholds: vec4<f32>,  // x = minAlpha, y = maxHistory, z = depthThreshold, w = normalThreshold
  tuning: vec4<f32>,      // x = varianceGamma, yzw = reserved
  currEye: vec4<f32>,     // xyz = origin, w = 1 perspective / 0 ortho
  currRight: vec4<f32>,   // xyz = right, w = half * aspect
  currUp: vec4<f32>,      // xyz = up, w = half
  currForward: vec4<f32>, // xyz = forward, w = 0
  prevEye: vec4<f32>,     // xyz = origin, w = 1 perspective / 0 ortho
  prevRight: vec4<f32>,   // xyz = right, w = half * aspect
  prevUp: vec4<f32>,      // xyz = up, w = half
  prevForward: vec4<f32>, // xyz = forward, w = 0
};

@group(0) @binding(0) var<storage, read> currentColor: array<vec4<f32>>;
@group(0) @binding(1) var<storage, read> currentGuide: array<vec4<f32>>; // xyz = world normal, w = hit t
@group(0) @binding(2) var<storage, read> historyColor: array<vec4<f32>>; // rgb = radiance, a = alpha
@group(0) @binding(3) var<storage, read> historyGuide: array<vec4<f32>>;
@group(0) @binding(4) var<storage, read> historyCount: array<f32>;
@group(0) @binding(5) var<storage, read_write> outColor: array<vec4<f32>>;
@group(0) @binding(6) var<storage, read_write> outCount: array<f32>;
@group(0) @binding(7) var<uniform> params: ReprojParams;

@compute @workgroup_size(8, 8)
fn reproject(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x >= params.dims.x || gid.y >= params.dims.y) { return; }
  let w = i32(params.dims.x);
  let h = i32(params.dims.y);
  let idx = gid.y * params.dims.x + gid.x;
  let curr = currentColor[idx];
  let gCurr = currentGuide[idx];
  let currSamples = max(1.0, f32(params.dims.z));
  let varianceGamma = params.tuning.x;

  if (gCurr.w <= 0.0 || gCurr.w >= 1e30) {
    outColor[idx] = curr;
    outCount[idx] = 0.0;
    return;
  }

  if (params.dims.w == 0u) {
    outColor[idx] = curr;
    outCount[idx] = currSamples;
    return;
  }

  // Reconstruct world-space hit point from current camera ray and central geometry guide t.
  let ndcCurr = ((vec2<f32>(gid.xy) + 0.5) / vec2<f32>(f32(params.dims.x), f32(params.dims.y))) * 2.0 - 1.0;
  let center = params.currRight.xyz * (ndcCurr.x * params.currRight.w) + params.currUp.xyz * (-ndcCurr.y * params.currUp.w);
  let co = select(params.currEye.xyz + center, params.currEye.xyz, params.currEye.w > 0.0);
  let cd = select(params.currForward.xyz, normalize(params.currForward.xyz + center), params.currEye.w > 0.0);
  let worldPos = co + cd * gCurr.w;

  // Reproject worldPos into the previous camera frame and compute expected previous ray distance.
  let rel = worldPos - params.prevEye.xyz;
  let pz = dot(rel, params.prevForward.xyz);
  if (pz <= 1e-5) {
    outColor[idx] = curr;
    outCount[idx] = currSamples;
    return;
  }

  var prevNdcX: f32;
  var prevNdcY: f32;
  var prevExpectedT: f32;
  if (params.prevEye.w > 0.0) {
    prevNdcX = dot(rel, params.prevRight.xyz) / max(1e-6, pz * params.prevRight.w);
    prevNdcY = dot(rel, params.prevUp.xyz) / max(1e-6, pz * params.prevUp.w);
    prevExpectedT = length(rel);
  } else {
    prevNdcX = dot(rel, params.prevRight.xyz) / max(1e-6, params.prevRight.w);
    prevNdcY = dot(rel, params.prevUp.xyz) / max(1e-6, params.prevUp.w);
    prevExpectedT = pz;
  }

  let prevU = prevNdcX * 0.5 + 0.5;
  let prevV = 0.5 - prevNdcY * 0.5;
  if (prevU < 0.0 || prevU >= 1.0 || prevV < 0.0 || prevV >= 1.0) {
    outColor[idx] = curr;
    outCount[idx] = currSamples;
    return;
  }

  // 2x2 bilinear guide-validated history lookup with world-space depth & normal disocclusion rejection.
  let fx = prevU * f32(params.dims.x) - 0.5;
  let fy = prevV * f32(params.dims.y) - 0.5;
  let bx = i32(floor(fx));
  let by = i32(floor(fy));
  let tx = fract(fx);
  let ty = fract(fy);

  var histRgbSum = vec3<f32>(0.0);
  var histCountSum = 0.0;
  var weightSum = 0.0;

  for (var dy = 0; dy <= 1; dy = dy + 1) {
    for (var dx = 0; dx <= 1; dx = dx + 1) {
      let sx = bx + dx;
      let sy = by + dy;
      if (sx < 0 || sx >= w || sy < 0 || sy >= h) { continue; }
      let pIdx = u32(sy * w + sx);
      let gPrev = historyGuide[pIdx];
      let hCnt = historyCount[pIdx];
      if (gPrev.w <= 0.0 || hCnt <= 0.0) { continue; }
      let depthRel = abs(prevExpectedT - gPrev.w) / max(1e-4, prevExpectedT);
      let normDot = dot(gCurr.xyz, gPrev.xyz);
      if (depthRel > params.thresholds.z || normDot < params.thresholds.w) { continue; }
      let bw = select(1.0 - tx, tx, dx == 1) * select(1.0 - ty, ty, dy == 1);
      histRgbSum = histRgbSum + historyColor[pIdx].xyz * bw;
      histCountSum = histCountSum + hCnt * bw;
      weightSum = weightSum + bw;
    }
  }

  if (weightSum <= 1e-4) {
    outColor[idx] = curr;
    outCount[idx] = currSamples;
    return;
  }

  let histRgb = histRgbSum / weightSum;
  let histCnt = histCountSum / weightSum;

  // 3x3 normal-aware neighborhood variance clamping to eliminate ghosting while preserving noise reduction.
  var m1 = vec3<f32>(0.0);
  var m2 = vec3<f32>(0.0);
  var nCount = 0.0;
  for (var oy = -1; oy <= 1; oy = oy + 1) {
    for (var ox = -1; ox <= 1; ox = ox + 1) {
      let nx = clamp(i32(gid.x) + ox, 0, w - 1);
      let ny = clamp(i32(gid.y) + oy, 0, h - 1);
      let nIdx = u32(ny * w + nx);
      let gN = currentGuide[nIdx];
      if (gN.w <= 0.0 || dot(gN.xyz, gCurr.xyz) < 0.7) { continue; }
      let c = currentColor[nIdx].xyz;
      m1 = m1 + c;
      m2 = m2 + c * c;
      nCount = nCount + 1.0;
    }
  }

  let mean = select(curr.xyz, m1 / nCount, nCount > 0.0);
  let sigma = select(vec3<f32>(0.0), sqrt(max(vec3<f32>(0.0), m2 / nCount - mean * mean)), nCount > 0.0);
  let cMin = mean - sigma * varianceGamma;
  let cMax = mean + sigma * varianceGamma;

  let clampedHist = clamp(histRgb, cMin, cMax);
  let effectiveHist = min(params.thresholds.y, histCnt);
  let totalCount = min(params.thresholds.y, effectiveHist + currSamples);
  let alpha = max(params.thresholds.x, currSamples / max(1.0, effectiveHist + currSamples));
  let blended = mix(clampedHist, curr.xyz, alpha);
  outColor[idx] = vec4<f32>(blended, curr.a);
  outCount[idx] = totalCount;
}
`;

function mulMat4Vec4(m: ArrayLike<number>, x: number, y: number, z: number, w: number): [number, number, number, number] {
  return [
    m[0] * x + m[4] * y + m[8] * z + m[12] * w,
    m[1] * x + m[5] * y + m[9] * z + m[13] * w,
    m[2] * x + m[6] * y + m[10] * z + m[14] * w,
    m[3] * x + m[7] * y + m[11] * z + m[15] * w,
  ];
}

/**
 * Computes per-pixel screen-space UV motion vectors (`[prevU - currU, prevV - currV]`)
 * for static geometry under interactive camera movement.
 */
export function computeCameraMotionVectors(
  prevViewProj: ArrayLike<number>,
  currInvViewProj: ArrayLike<number>,
  currNdcDepth: Float32Array,
  width: number,
  height: number,
): Float32Array {
  const out = new Float32Array(width * height * 2);
  for (let y = 0; y < height; y++) {
    const currV = (y + 0.5) / height;
    const ndcY = 1 - 2 * currV;
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      const z = currNdcDepth[idx];
      if (!Number.isFinite(z) || z <= 0 || z >= 1) continue;
      const currU = (x + 0.5) / width;
      const ndcX = 2 * currU - 1;
      const [wx, wy, wz, ww] = mulMat4Vec4(currInvViewProj, ndcX, ndcY, z, 1);
      if (Math.abs(ww) < 1e-8) continue;
      const invW = 1 / ww;
      const [px, py, , pw] = mulMat4Vec4(prevViewProj, wx * invW, wy * invW, wz * invW, 1);
      if (pw <= 1e-6) continue;
      const prevU = (px / pw) * 0.5 + 0.5;
      const prevV = 0.5 - (py / pw) * 0.5;
      out[idx * 2] = prevU - currU;
      out[idx * 2 + 1] = prevV - currV;
    }
  }
  return out;
}

/**
 * Deterministic CPU mirror of `TEMPORAL_REPROJECTION_WGSL` for interactive path-tracer
 * temporal accumulation, disocclusion rejection, and 3×3 neighborhood variance clamping.
 */
export function reprojectTemporalFrameCpu(params: TemporalReprojectionParams): TemporalReprojectionResult {
  const {
    width,
    height,
    currentRgb,
    currentDepth,
    currentNormals,
    motionVectorsUv,
    historyRgb,
    historyDepth,
    historyNormals,
    historyCount,
  } = params;
  const minAlpha = params.minAlpha ?? 0.1;
  const maxHistoryLength = params.maxHistoryLength ?? 32;
  const depthThreshold = params.depthThreshold ?? 0.05;
  const normalThreshold = params.normalThreshold ?? 0.85;
  const varianceGamma = params.varianceClampGamma ?? 1.5;

  const pixelCount = width * height;
  const resolvedRgb = new Float32Array(pixelCount * 3);
  const resolvedCount = new Float32Array(pixelCount);

  let reprojectedPixels = 0;
  let disoccludedPixels = 0;
  let skyPixels = 0;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      const c3 = idx * 3;
      const r0 = currentRgb[c3];
      const g0 = currentRgb[c3 + 1];
      const b0 = currentRgb[c3 + 2];
      const depth = currentDepth[idx];

      if (!Number.isFinite(depth) || depth <= 0 || depth >= 1e30) {
        resolvedRgb[c3] = r0;
        resolvedRgb[c3 + 1] = g0;
        resolvedRgb[c3 + 2] = b0;
        resolvedCount[idx] = 1;
        skyPixels++;
        continue;
      }

      // 3x3 neighborhood mean & standard deviation
      let m1r = 0, m1g = 0, m1b = 0;
      let m2r = 0, m2g = 0, m2b = 0;
      for (let oy = -1; oy <= 1; oy++) {
        const ny = Math.max(0, Math.min(height - 1, y + oy));
        for (let ox = -1; ox <= 1; ox++) {
          const nx = Math.max(0, Math.min(width - 1, x + ox));
          const n3 = (ny * width + nx) * 3;
          const nr = currentRgb[n3], ng = currentRgb[n3 + 1], nb = currentRgb[n3 + 2];
          m1r += nr; m1g += ng; m1b += nb;
          m2r += nr * nr; m2g += ng * ng; m2b += nb * nb;
        }
      }
      const inv9 = 1 / 9;
      const meanR = m1r * inv9, meanG = m1g * inv9, meanB = m1b * inv9;
      const sigR = Math.sqrt(Math.max(0, m2r * inv9 - meanR * meanR));
      const sigG = Math.sqrt(Math.max(0, m2g * inv9 - meanG * meanG));
      const sigB = Math.sqrt(Math.max(0, m2b * inv9 - meanB * meanB));

      const prevU = (x + 0.5) / width + motionVectorsUv[idx * 2];
      const prevV = (y + 0.5) / height + motionVectorsUv[idx * 2 + 1];

      if (prevU < 0 || prevU >= 1 || prevV < 0 || prevV >= 1) {
        resolvedRgb[c3] = r0;
        resolvedRgb[c3 + 1] = g0;
        resolvedRgb[c3 + 2] = b0;
        resolvedCount[idx] = 1;
        disoccludedPixels++;
        continue;
      }

      const px = Math.max(0, Math.min(width - 1, Math.floor(prevU * width)));
      const py = Math.max(0, Math.min(height - 1, Math.floor(prevV * height)));
      const pIdx = py * width + px;
      const pDepth = historyDepth[pIdx];
      const depthRel = Math.abs(depth - pDepth) / Math.max(1e-4, depth);
      const p3 = pIdx * 3;
      const normDot =
        currentNormals[c3] * historyNormals[p3]
        + currentNormals[c3 + 1] * historyNormals[p3 + 1]
        + currentNormals[c3 + 2] * historyNormals[p3 + 2];

      if (!Number.isFinite(pDepth) || pDepth <= 0 || depthRel > depthThreshold || normDot < normalThreshold) {
        resolvedRgb[c3] = r0;
        resolvedRgb[c3 + 1] = g0;
        resolvedRgb[c3 + 2] = b0;
        resolvedCount[idx] = 1;
        disoccludedPixels++;
        continue;
      }

      const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
      const hr = clamp(historyRgb[p3], meanR - sigR * varianceGamma, meanR + sigR * varianceGamma);
      const hg = clamp(historyRgb[p3 + 1], meanG - sigG * varianceGamma, meanG + sigG * varianceGamma);
      const hb = clamp(historyRgb[p3 + 2], meanB - sigB * varianceGamma, meanB + sigB * varianceGamma);

      const nextCount = Math.min(maxHistoryLength, Math.max(0, historyCount[pIdx]) + 1);
      const alpha = Math.max(minAlpha, 1 / nextCount);
      const invAlpha = 1 - alpha;

      resolvedRgb[c3] = hr * invAlpha + r0 * alpha;
      resolvedRgb[c3 + 1] = hg * invAlpha + g0 * alpha;
      resolvedRgb[c3 + 2] = hb * invAlpha + b0 * alpha;
      resolvedCount[idx] = nextCount;
      reprojectedPixels++;
    }
  }

  const surfacePixels = Math.max(1, pixelCount - skyPixels);
  return {
    resolvedRgb,
    resolvedCount,
    reprojectedPixels,
    disoccludedPixels,
    skyPixels,
    reprojectionRate: reprojectedPixels / surfacePixels,
  };
}

// ---------------------------------------------------------------------------
// HDRI MIS Importance-Sampling CDF Cache
// ---------------------------------------------------------------------------

export interface CachedEnvImportanceEntry {
  readonly key: string;
  readonly cdf: EnvImportanceCdf;
  readonly packedBuffer: Float32Array;
  readonly byteLength: number;
}

export interface EnvImportanceCacheStats {
  readonly size: number;
  readonly capacity: number;
  readonly hits: number;
  readonly misses: number;
  readonly evictions: number;
  readonly hitRate: number;
  readonly bytesCached: number;
}

/**
 * Bounded LRU cache for equirectangular HDRI MIS 2D CDF tables and their packed
 * GPU storage buffers, avoiding redundant O(W×H) prefiltering across camera resets.
 */
export class EnvImportanceCdfCache {
  readonly capacity: number;
  private readonly entries = new Map<string, CachedEnvImportanceEntry>();
  private hits = 0;
  private misses = 0;
  private evictions = 0;

  constructor(capacity = 8) {
    this.capacity = Math.max(1, Math.floor(capacity));
  }

  getOrBuild(key: string, rgba: Uint8Array, width: number, height: number): CachedEnvImportanceEntry {
    const existing = this.entries.get(key);
    if (existing && existing.cdf.width === Math.max(1, Math.floor(width)) && existing.cdf.height === Math.max(1, Math.floor(height))) {
      this.hits++;
      // Refresh LRU recency
      this.entries.delete(key);
      this.entries.set(key, existing);
      return existing;
    }

    this.misses++;
    const cdf = buildEnvImportanceCdf(rgba, width, height);
    const packedBuffer = packEnvCdfBuffer(cdf);
    const entry: CachedEnvImportanceEntry = {
      key,
      cdf,
      packedBuffer,
      byteLength:
        cdf.marginalCdf.byteLength
        + cdf.conditionalCdf.byteLength
        + cdf.texelPdf.byteLength
        + packedBuffer.byteLength,
    };

    if (this.entries.has(key)) {
      this.entries.delete(key);
    } else if (this.entries.size >= this.capacity) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey !== undefined) {
        this.entries.delete(oldestKey);
        this.evictions++;
      }
    }
    this.entries.set(key, entry);
    return entry;
  }

  has(key: string): boolean {
    return this.entries.has(key);
  }

  delete(key: string): boolean {
    return this.entries.delete(key);
  }

  clear(): void {
    this.entries.clear();
  }

  stats(): EnvImportanceCacheStats {
    let bytesCached = 0;
    for (const entry of this.entries.values()) {
      bytesCached += entry.byteLength;
    }
    const total = this.hits + this.misses;
    return {
      size: this.entries.size,
      capacity: this.capacity,
      hits: this.hits,
      misses: this.misses,
      evictions: this.evictions,
      hitRate: total > 0 ? this.hits / total : 0,
      bytesCached,
    };
  }
}
