// G25c (#1550), EXPERIMENTAL: may change without a version bump. Real-time assembly clearance & interference
// distance on the GPU over the packed triangle hierarchy (`bvhPack.ts`). For each query point (vertex or
// triangle centroid of body A), computes the shortest Euclidean distance to body B (`nearest2`), capped at
// `maxDistance`, so results feed directly into `Geometry.setScalars` + `Mesh.colorMap` (`surface.ts:fsMap`).
// `cpuClearance` is the exact CPU mirror on the same packed words for deterministic checks.

import { packedNearestDistance2, type PackedBvh } from './bvhPack.js';
import { BVH_WGSL } from './bvhWgsl.js';
import { runCompute, type ComputeDevice } from './dispatch.js';

export interface ClearanceResult {
  /** Shortest distance per query point (Infinity when farther than `maxDistance`). */
  readonly distances: Float32Array;
  /** Minimum finite clearance found across all query points (Infinity if none within `maxDistance`). */
  readonly minDistance: number;
  /** Index of the query point achieving `minDistance` (-1 if none). */
  readonly minIndex: number;
  /** Number of query points closer than `threshold` (when provided; 0 otherwise). */
  readonly violationCount: number;
}

/** Extract query points from triangle centroids of a mesh (3 floats per triangle). */
export function clearanceCentroids(positions: ArrayLike<number>, indices: ArrayLike<number>): Float32Array {
  const count = Math.floor(indices.length / 3), out = new Float32Array(3 * count);
  for (let t = 0; t < count; t++) {
    const a = 3 * indices[3 * t], b = 3 * indices[3 * t + 1], c = 3 * indices[3 * t + 2];
    out[3 * t] = (positions[a] + positions[b] + positions[c]) / 3;
    out[3 * t + 1] = (positions[a + 1] + positions[b + 1] + positions[c + 1]) / 3;
    out[3 * t + 2] = (positions[a + 2] + positions[b + 2] + positions[c + 2]) / 3;
  }
  return out;
}

function summarizeClearance(distances: Float32Array, threshold: number): ClearanceResult {
  let minDistance = Infinity, minIndex = -1, violationCount = 0;
  for (let i = 0; i < distances.length; i++) {
    const d = distances[i];
    if (d < minDistance) { minDistance = d; minIndex = i; }
    if (threshold > 0 && d < threshold) violationCount++;
  }
  return { distances, minDistance, minIndex, violationCount };
}

/** CPU mirror of the GPU clearance pass on the same packed BVH words. */
export function cpuClearance(
  targetBvh: PackedBvh,
  queryPoints: Float32Array,
  maxDistance = Infinity,
  threshold = 0,
): ClearanceResult {
  const count = Math.floor(queryPoints.length / 3);
  const distances = new Float32Array(count).fill(Infinity);
  const maxD2 = Number.isFinite(maxDistance) ? maxDistance * maxDistance : Infinity;
  for (let i = 0; i < count; i++) {
    const d2 = packedNearestDistance2(targetBvh, queryPoints[3 * i], queryPoints[3 * i + 1], queryPoints[3 * i + 2], maxD2);
    if (d2 < maxD2) distances[i] = Math.sqrt(d2);
  }
  return summarizeClearance(distances, threshold);
}

/** Compute shader: one invocation per query point; `params.maxD2` caps the BVH nearest search. */
export const CLEARANCE_WGSL = /* wgsl */ BVH_WGSL + `
struct Params { maxD2: f32, count: u32, pad0: u32, pad1: u32 };
@group(0) @binding(2) var<storage, read> points: array<f32>;
@group(0) @binding(3) var<storage, read_write> outDist: array<f32>;
@group(0) @binding(4) var<uniform> params: Params;
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.x;
  if (i >= params.count) { return; }
  let p = vec3<f32>(points[3u * i], points[3u * i + 1u], points[3u * i + 2u]);
  let d2 = nearest2(p, params.maxD2);
  outDist[i] = select(INF, sqrt(max(d2, 0.0)), d2 < params.maxD2);
}
`;

/** Shortest clearance from `queryPoints` (3 floats/point) to `targetBvh` on the GPU. */
export async function gpuClearance(
  device: ComputeDevice,
  targetBvh: PackedBvh,
  queryPoints: Float32Array,
  maxDistance = Infinity,
  threshold = 0,
): Promise<ClearanceResult> {
  const count = Math.floor(queryPoints.length / 3);
  if (count === 0) return { distances: new Float32Array(0), minDistance: Infinity, minIndex: -1, violationCount: 0 };
  const maxD2 = Number.isFinite(maxDistance) ? Math.min(maxDistance * maxDistance, 1e38) : 1e38;
  const params = new ArrayBuffer(16);
  new Float32Array(params, 0, 1)[0] = maxD2;
  new Uint32Array(params, 4, 1)[0] = count;
  const [buf] = await runCompute(device, {
    code: CLEARANCE_WGSL,
    label: 'assembly clearance',
    inputs: [targetBvh.nodes, targetBvh.triangles, queryPoints],
    params,
    outputs: [4 * count],
    invocations: count,
  });
  const distances = new Float32Array(buf);
  for (let i = 0; i < count; i++) { if (distances[i] >= 9e37) distances[i] = Infinity; }
  return summarizeClearance(distances, threshold);
}
