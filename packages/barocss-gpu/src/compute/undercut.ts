// G25d (#1550, #1541), EXPERIMENTAL: may change without a version bump. Mold undercut & draft accessibility
// classification on the GPU along an arbitrary pull axis. Per display triangle, casts rays along +pull and -pull
// from a tiny normal-offset centroid and classifies each face into cavity-accessible (0), core-accessible (1),
// insufficient-draft (2), or trapped undercut (3), returning 3D pin candidates for DFM review.

import { packedRayHit, type PackedBvh } from './bvhPack.js';
import { BVH_WGSL } from './bvhWgsl.js';
import { runCompute, type ComputeDevice } from './dispatch.js';

/** 0 = cavity (+pull), 1 = core (-pull), 2 = low draft, 3 = trapped undercut. */
export type UndercutClass = 0 | 1 | 2 | 3;

export interface UndercutSamples {
  readonly origins: Float32Array;
  readonly normals: Float32Array;
  readonly count: number;
}

export interface PartingLineEdges {
  /** Line-segment endpoint pairs [ax, ay, az, bx, by, bz, ...] along the mold parting boundary. */
  readonly segments: Float32Array;
  /** Number of extracted parting-line segments (`segments.length / 6`). */
  readonly segmentCount: number;
  /** Total Euclidean length of all extracted parting-line segments. */
  readonly totalLength: number;
}

export type PartingLineMode = 'auto' | 'strict' | 'with-draft';

export interface UndercutResult {
  readonly classes: Uint32Array;
  readonly undercutCount: number;
  readonly lowDraftCount: number;
  /** Up to `maxPins` representative 3D world points on undercut triangles (for #1541 spatial pins). */
  readonly undercutPins: readonly (readonly [number, number, number])[];
}

const OFFSET_MM = 1e-3;

/** Build per-triangle slightly-offset centroids and unit outward normals for undercut raycasting. */
export function undercutSamples(positions: ArrayLike<number>, indices: ArrayLike<number>): UndercutSamples {
  const count = Math.floor(indices.length / 3);
  const origins = new Float32Array(3 * count), normals = new Float32Array(3 * count);
  for (let t = 0; t < count; t++) {
    const a = 3 * indices[3 * t], b = 3 * indices[3 * t + 1], c = 3 * indices[3 * t + 2];
    const ax = positions[a], ay = positions[a + 1], az = positions[a + 2];
    const ux = positions[b] - ax, uy = positions[b + 1] - ay, uz = positions[b + 2] - az;
    const vx = positions[c] - ax, vy = positions[c + 1] - ay, vz = positions[c + 2] - az;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, l = Math.hypot(nx, ny, nz);
    const cx = (ax + positions[b] + positions[c]) / 3, cy = (ay + positions[b + 1] + positions[c + 1]) / 3, cz = (az + positions[b + 2] + positions[c + 2]) / 3;
    if (l > 0) {
      const ex = nx / l, ey = ny / l, ez = nz / l;
      normals[3 * t] = ex; normals[3 * t + 1] = ey; normals[3 * t + 2] = ez;
      origins[3 * t] = cx + OFFSET_MM * ex; origins[3 * t + 1] = cy + OFFSET_MM * ey; origins[3 * t + 2] = cz + OFFSET_MM * ez;
    } else {
      origins[3 * t] = cx; origins[3 * t + 1] = cy; origins[3 * t + 2] = cz;
    }
  }
  return { origins, normals, count };
}

function normalizePull(pull: readonly [number, number, number]): readonly [number, number, number] {
  const l = Math.hypot(pull[0], pull[1], pull[2]);
  return l > 0 ? [pull[0] / l, pull[1] / l, pull[2] / l] : [0, 0, 1];
}

function summarizeUndercut(samples: UndercutSamples, classes: Uint32Array, maxPins = 16): UndercutResult {
  let undercutCount = 0, lowDraftCount = 0;
  const undercutIndices: number[] = [];
  for (let i = 0; i < classes.length; i++) {
    if (classes[i] === 3) { undercutCount++; undercutIndices.push(i); }
    else if (classes[i] === 2) lowDraftCount++;
  }
  const pins: [number, number, number][] = [];
  if (undercutIndices.length > 0 && maxPins > 0) {
    const stride = Math.max(1, Math.floor(undercutIndices.length / maxPins));
    for (let i = 0; i < undercutIndices.length && pins.length < maxPins; i += stride) {
      const t = undercutIndices[i];
      pins.push([samples.origins[3 * t], samples.origins[3 * t + 1], samples.origins[3 * t + 2]]);
    }
  }
  return { classes, undercutCount, lowDraftCount, undercutPins: pins };
}

/** CPU mirror of the GPU undercut pass on the same packed BVH words. */
export function cpuUndercut(
  bvh: PackedBvh,
  samples: UndercutSamples,
  pullDir: readonly [number, number, number] = [0, 0, 1],
  minDraftDeg = 2,
  maxPins = 16,
): UndercutResult {
  const [px, py, pz] = normalizePull(pullDir);
  const sinDraft = Math.sin(Math.max(0, Math.min(45, minDraftDeg)) * Math.PI / 180);
  const classes = new Uint32Array(samples.count);
  for (let t = 0; t < samples.count; t++) {
    const nx = samples.normals[3 * t], ny = samples.normals[3 * t + 1], nz = samples.normals[3 * t + 2];
    if (nx === 0 && ny === 0 && nz === 0) continue;
    const ox = samples.origins[3 * t], oy = samples.origins[3 * t + 1], oz = samples.origins[3 * t + 2];
    const d = nx * px + ny * py + nz * pz;
    const posFree = d >= -1e-6 && packedRayHit(bvh, ox, oy, oz, px, py, pz, 1e-6, t) === Infinity;
    const negFree = d <= 1e-6 && packedRayHit(bvh, ox, oy, oz, -px, -py, -pz, 1e-6, t) === Infinity;
    if (posFree && d >= sinDraft) classes[t] = 0;
    else if (negFree && -d >= sinDraft) classes[t] = 1;
    else if (posFree || negFree) classes[t] = 2;
    else classes[t] = 3;
  }
  return summarizeUndercut(samples, classes, maxPins);
}

/** Compute shader: one invocation per triangle; classifies mold pull accessibility and undercuts. */
export const UNDERCUT_WGSL = /* wgsl */ BVH_WGSL + `
struct Params { pull: vec3<f32>, sinDraft: f32, count: u32, pad0: u32, pad1: u32, pad2: u32 };
@group(0) @binding(2) var<storage, read> origins: array<f32>;
@group(0) @binding(3) var<storage, read> normals: array<f32>;
@group(0) @binding(4) var<storage, read_write> outClass: array<u32>;
@group(0) @binding(5) var<uniform> params: Params;
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let t = gid.x;
  if (t >= params.count) { return; }
  let n = vec3<f32>(normals[3u * t], normals[3u * t + 1u], normals[3u * t + 2u]);
  if (all(n == vec3<f32>(0.0))) { outClass[t] = 0u; return; }
  let o = vec3<f32>(origins[3u * t], origins[3u * t + 1u], origins[3u * t + 2u]);
  let d = dot(n, params.pull);
  let posFree = d >= -1e-6 && rayHit(o, params.pull, 1e-6, t) >= INF;
  let negFree = d <= 1e-6 && rayHit(o, -params.pull, 1e-6, t) >= INF;
  if (posFree && d >= params.sinDraft) { outClass[t] = 0u; }
  else if (negFree && -d >= params.sinDraft) { outClass[t] = 1u; }
  else if (posFree || negFree) { outClass[t] = 2u; }
  else { outClass[t] = 3u; }
}
`;

/**
 * Extract mold parting-line boundary segments from classified triangle faces (`classes`).
 * Matches shared geometric edges (quantized to 1e-4) so flat-shaded / split-vertex meshes are handled.
 * - `strict`: cavity (0) <-> core (1) transitions only.
 * - `with-draft`: cavity (0) <-> core (1) plus cavity (0) <-> low-draft wall (2).
 * - `auto` (default): uses cavity <-> core transitions when present, falling back to cavity <-> low-draft walls.
 */
export function extractPartingLineEdges(
  positions: ArrayLike<number>,
  indices: ArrayLike<number>,
  classes: ArrayLike<number>,
  mode: PartingLineMode = 'auto',
): PartingLineEdges {
  const triCount = Math.min(Math.floor(indices.length / 3), classes.length);
  const q = (v: number) => Math.round(v * 1e4);
  const vKey = (idx: number) => `${q(positions[3 * idx])},${q(positions[3 * idx + 1])},${q(positions[3 * idx + 2])}`;

  interface EdgeRec {
    readonly cls: number;
    readonly ax: number; readonly ay: number; readonly az: number;
    readonly bx: number; readonly by: number; readonly bz: number;
  }
  const seen = new Map<string, EdgeRec>();
  const strictSegs: number[] = [];
  const draftSegs: number[] = [];

  for (let t = 0; t < triCount; t++) {
    const cls = classes[t];
    const i0 = indices[3 * t], i1 = indices[3 * t + 1], i2 = indices[3 * t + 2];
    const pairs: readonly [number, number][] = [[i0, i1], [i1, i2], [i2, i0]];
    for (const [u, v] of pairs) {
      const ku = vKey(u), kv = vKey(v);
      if (ku === kv) continue;
      const key = ku < kv ? `${ku}|${kv}` : `${kv}|${ku}`;
      const prev = seen.get(key);
      if (!prev) {
        seen.set(key, {
          cls,
          ax: positions[3 * u], ay: positions[3 * u + 1], az: positions[3 * u + 2],
          bx: positions[3 * v], by: positions[3 * v + 1], bz: positions[3 * v + 2],
        });
      } else {
        const lo = Math.min(prev.cls, cls), hi = Math.max(prev.cls, cls);
        if (lo === 0 && hi === 1) {
          strictSegs.push(prev.ax, prev.ay, prev.az, prev.bx, prev.by, prev.bz);
        } else if (lo === 0 && hi === 2) {
          draftSegs.push(prev.ax, prev.ay, prev.az, prev.bx, prev.by, prev.bz);
        }
      }
    }
  }

  let chosen: number[];
  if (mode === 'strict') chosen = strictSegs;
  else if (mode === 'with-draft') chosen = strictSegs.concat(draftSegs);
  else chosen = strictSegs.length > 0 ? strictSegs : draftSegs;

  const segments = new Float32Array(chosen);
  const segmentCount = segments.length / 6;
  let totalLength = 0;
  for (let i = 0; i < segmentCount; i++) {
    const o = 6 * i;
    totalLength += Math.hypot(
      segments[o + 3] - segments[o],
      segments[o + 4] - segments[o + 1],
      segments[o + 5] - segments[o + 2],
    );
  }
  return { segments, segmentCount, totalLength };
}

/** Classify mold pull accessibility and trapped undercuts on the GPU. */
export async function gpuUndercut(
  device: ComputeDevice,
  bvh: PackedBvh,
  samples: UndercutSamples,
  pullDir: readonly [number, number, number] = [0, 0, 1],
  minDraftDeg = 2,
  maxPins = 16,
): Promise<UndercutResult> {
  if (samples.count === 0) {
    return { classes: new Uint32Array(0), undercutCount: 0, lowDraftCount: 0, undercutPins: [] };
  }
  const [px, py, pz] = normalizePull(pullDir);
  const sinDraft = Math.sin(Math.max(0, Math.min(45, minDraftDeg)) * Math.PI / 180);
  const params = new ArrayBuffer(32);
  new Float32Array(params, 0, 4).set([px, py, pz, sinDraft]);
  new Uint32Array(params, 16, 1)[0] = samples.count;
  const [buf] = await runCompute(device, {
    code: UNDERCUT_WGSL,
    label: 'mold undercut',
    inputs: [bvh.nodes, bvh.triangles, samples.origins, samples.normals],
    params,
    outputs: [4 * samples.count],
    invocations: samples.count,
  });
  return summarizeUndercut(samples, new Uint32Array(buf), maxPins);
}
