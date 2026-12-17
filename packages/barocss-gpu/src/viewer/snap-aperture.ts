export type SnapTargetKind =
  | 'none'
  | 'face'
  | 'edge'
  | 'vertex'
  | 'midpoint'
  | 'arc-center';

export interface PickMrtSample {
  readonly instanceId: number;
  readonly topologyId: number;
  readonly primitiveId: number;
  readonly depth: number;
  readonly kind: SnapTargetKind;
}

export interface SnapApertureHit {
  readonly kind: SnapTargetKind;
  readonly instanceId: number;
  readonly topologyId: number;
  readonly primitiveId: number;
  readonly depth: number;
  readonly pixelX: number;
  readonly pixelY: number;
  readonly distanceSq: number;
  readonly priority: number;
}

export const SNAP_APERTURE_SIZE = 17;
export const SNAP_APERTURE_HALF = 8;

export const SNAP_KIND_PRIORITY: Readonly<Record<SnapTargetKind, number>> = {
  vertex: 5,
  'arc-center': 4,
  midpoint: 3,
  edge: 2,
  face: 1,
  none: 0,
};

export function packPickMrtKey(
  instanceId: number,
  topologyId: number,
  primitiveId: number,
): Uint32Array {
  if (!Number.isInteger(instanceId) || instanceId < 0 || instanceId > 0xffffffff) {
    throw new Error('instanceId must be a uint32 integer');
  }
  if (!Number.isInteger(topologyId) || topologyId < 0 || topologyId > 0xffffffff) {
    throw new Error('topologyId must be a uint32 integer');
  }
  if (!Number.isInteger(primitiveId) || primitiveId < 0 || primitiveId > 0xffffffff) {
    throw new Error('primitiveId must be a uint32 integer');
  }
  return new Uint32Array([instanceId >>> 0, topologyId >>> 0, primitiveId >>> 0]);
}

export function reduceSnapAperture(
  samples: readonly PickMrtSample[],
  width: number = SNAP_APERTURE_SIZE,
  height: number = SNAP_APERTURE_SIZE,
): SnapApertureHit | null {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new Error('width and height must be positive integers');
  }
  if (samples.length !== width * height) {
    throw new Error(`samples length (${samples.length}) must equal width*height (${width * height})`);
  }

  const centerX = (width - 1) * 0.5;
  const centerY = (height - 1) * 0.5;
  let best: SnapApertureHit | null = null;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const sample = samples[y * width + x];
      if (!sample || sample.kind === 'none' || !Number.isFinite(sample.depth)) continue;

      const priority = SNAP_KIND_PRIORITY[sample.kind];
      const dx = x - centerX;
      const dy = y - centerY;
      const distanceSq = dx * dx + dy * dy;

      if (!best) {
        best = {
          kind: sample.kind,
          instanceId: sample.instanceId,
          topologyId: sample.topologyId,
          primitiveId: sample.primitiveId,
          depth: sample.depth,
          pixelX: x,
          pixelY: y,
          distanceSq,
          priority,
        };
        continue;
      }

      const isBetter =
        priority > best.priority ||
        (priority === best.priority && distanceSq < best.distanceSq - 1e-9) ||
        (priority === best.priority &&
          Math.abs(distanceSq - best.distanceSq) <= 1e-9 &&
          sample.depth < best.depth);

      if (isBetter) {
        best = {
          kind: sample.kind,
          instanceId: sample.instanceId,
          topologyId: sample.topologyId,
          primitiveId: sample.primitiveId,
          depth: sample.depth,
          pixelX: x,
          pixelY: y,
          distanceSq,
          priority,
        };
      }
    }
  }

  return best;
}

export const SNAP_APERTURE_REDUCER_WGSL = /* wgsl */ `
struct PickSample {
  instanceId: u32,
  topologyId: u32,
  primitiveId: u32,
  kindAndDepth: u32, // upper 4 bits: kind priority, lower 28 bits: depth bucket
};

struct SnapResult {
  score: atomic<u32>,
  instanceId: u32,
  topologyId: u32,
  primitiveId: u32,
  pixelIndex: u32,
};

@group(0) @binding(0) var<storage, read> apertureSamples: array<PickSample, 289>;
@group(0) @binding(1) var<storage, read_write> snapOut: SnapResult;

@compute @workgroup_size(17, 17, 1)
fn cs_reduce_snap_aperture(@builtin(local_invocation_id) lid: vec3<u32>) {
  let idx = lid.y * 17u + lid.x;
  let sample = apertureSamples[idx];
  let priority = sample.kindAndDepth >> 28u;
  if (priority == 0u) {
    return;
  }
  let dx = i32(lid.x) - 8;
  let dy = i32(lid.y) - 8;
  let distSq = u32(dx * dx + dy * dy);
  let invDist = 255u - min(distSq, 255u);
  let packedScore = (priority << 24u) | (invDist << 16u) | (idx & 0xffffu);
  let prev = atomicMax(&snapOut.score, packedScore);
  if (packedScore > prev) {
    snapOut.instanceId = sample.instanceId;
    snapOut.topologyId = sample.topologyId;
    snapOut.primitiveId = sample.primitiveId;
    snapOut.pixelIndex = idx;
  }
}
`;
