import { invert } from '@barocss/gpu/viewer';
import type { BodyResult } from '@barocss/cad-model/engine/evaluate';
import type { DisplayMesh, Vec3 } from '@barocss/cad-model/engine/mesh';
import type { InstanceItem, PeekHiddenTarget } from './viewportSceneShared';

export interface HiddenCursorCandidateInstance extends Pick<InstanceItem, 'id' | 'looks'> {
  bodies: readonly BodyResult[];
  name?: string;
  hidden?: boolean;
  ghost?: boolean;
}

export type HiddenCursorHit = PeekHiddenTarget & {
  distance: number;
  point: Vec3;
  name?: string;
};

const EPS = 1e-8;

export function rayIntersectsAabb(origin: Vec3, dir: Vec3, min: readonly number[], max: readonly number[], maxDist: number): boolean {
  let tMin = 0;
  let tMax = maxDist;
  for (let axis = 0; axis < 3; axis++) {
    const d = dir[axis];
    const o = origin[axis];
    if (Math.abs(d) < EPS) {
      if (o < min[axis] || o > max[axis]) return false;
      continue;
    }
    const inv = 1 / d;
    let t1 = (min[axis] - o) * inv;
    let t2 = (max[axis] - o) * inv;
    if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
    if (t1 > tMin) tMin = t1;
    if (t2 < tMax) tMax = t2;
    if (tMin > tMax) return false;
  }
  return tMax >= 0;
}

function rayMeshHitDistance(origin: Vec3, dir: Vec3, mesh: DisplayMesh, bestSoFar: number): number | null {
  if (!mesh.indices.length || !mesh.positions.length) return null;
  if (!rayIntersectsAabb(origin, dir, mesh.bounds.min, mesh.bounds.max, bestSoFar)) return null;
  const pos = mesh.positions;
  const idx = mesh.indices;
  let best = bestSoFar;
  let hit = false;
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i] * 3, b = idx[i + 1] * 3, c = idx[i + 2] * 3;
    const ax = pos[a], ay = pos[a + 1], az = pos[a + 2];
    const e1x = pos[b] - ax, e1y = pos[b + 1] - ay, e1z = pos[b + 2] - az;
    const e2x = pos[c] - ax, e2y = pos[c + 1] - ay, e2z = pos[c + 2] - az;
    const px = dir[1] * e2z - dir[2] * e2y;
    const py = dir[2] * e2x - dir[0] * e2z;
    const pz = dir[0] * e2y - dir[1] * e2x;
    const det = e1x * px + e1y * py + e1z * pz;
    if (Math.abs(det) < EPS) continue;
    const invDet = 1 / det;
    const tx = origin[0] - ax, ty = origin[1] - ay, tz = origin[2] - az;
    const u = (tx * px + ty * py + tz * pz) * invDet;
    if (u < -1e-6 || u > 1 + 1e-6) continue;
    const qx = ty * e1z - tz * e1y;
    const qy = tz * e1x - tx * e1z;
    const qz = tx * e1y - ty * e1x;
    const v = (dir[0] * qx + dir[1] * qy + dir[2] * qz) * invDet;
    if (v < -1e-6 || u + v > 1 + 1e-6) continue;
    const t = (e2x * qx + e2y * qy + e2z * qz) * invDet;
    if (t > 1e-5 && t < best) {
      best = t;
      hit = true;
    }
  }
  return hit ? best : null;
}

export function transformPoint(m: ArrayLike<number>, p: Vec3): Vec3 {
  return [
    m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12],
    m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13],
    m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14],
  ];
}

export function transformDir(m: ArrayLike<number>, d: Vec3): Vec3 {
  return [
    m[0] * d[0] + m[4] * d[1] + m[8] * d[2],
    m[1] * d[0] + m[5] * d[1] + m[9] * d[2],
    m[2] * d[0] + m[6] * d[1] + m[10] * d[2],
  ];
}

export function rayInLocalSpace(origin: Vec3, dir: Vec3, matrix: ArrayLike<number>): { origin: Vec3; dir: Vec3; scale: number } | null {
  const inv = invert(Float64Array.from(matrix));
  if (!inv) return null;
  const localOrigin = transformPoint(inv, origin);
  const rawDir = transformDir(inv, dir);
  const scale = Math.hypot(rawDir[0], rawDir[1], rawDir[2]);
  if (!Number.isFinite(scale) || scale < EPS) return null;
  return { origin: localOrigin, dir: [rawDir[0] / scale, rawDir[1] / scale, rawDir[2] / scale], scale };
}

/**
 * Find the nearest hidden or ghosted base body or instance body pierced by the cursor ray.
 * Supports transformed/offset bodies and transformed assembly instances.
 */
export function findHiddenOrGhostUnderCursor(input: {
  rayOrigin: Vec3;
  rayDir: Vec3;
  bodies: readonly BodyResult[];
  hiddenBodies?: ReadonlySet<number>;
  docGhostBodies?: ReadonlySet<number>;
  bodyOffsets?: ReadonlyMap<number, Vec3>;
  bodyTransforms?: ReadonlyMap<number, Float64Array>;
  instances?: readonly HiddenCursorCandidateInstance[];
  instanceTransforms?: ReadonlyMap<string, Float64Array> | null;
}): HiddenCursorHit | null {
  const dirLen = Math.hypot(input.rayDir[0], input.rayDir[1], input.rayDir[2]);
  if (!Number.isFinite(dirLen) || dirLen < EPS) return null;
  const dir: Vec3 = [input.rayDir[0] / dirLen, input.rayDir[1] / dirLen, input.rayDir[2] / dirLen];
  let bestDist = Infinity;
  let best: HiddenCursorHit | null = null;

  input.bodies.forEach((body, bodyIndex) => {
    const isHidden = !!input.hiddenBodies?.has(bodyIndex);
    const isGhost = !!input.docGhostBodies?.has(bodyIndex);
    if (!isHidden && !isGhost) return;
    let hitDist: number | null = null;
    const tr = input.bodyTransforms?.get(bodyIndex);
    if (tr) {
      const local = rayInLocalSpace(input.rayOrigin, dir, tr);
      if (local) {
        const d = rayMeshHitDistance(local.origin, local.dir, body.mesh, bestDist * local.scale);
        if (d !== null) hitDist = d / local.scale;
      }
    } else {
      const off = input.bodyOffsets?.get(bodyIndex);
      const localOrigin: Vec3 = off
        ? [input.rayOrigin[0] - off[0], input.rayOrigin[1] - off[1], input.rayOrigin[2] - off[2]]
        : input.rayOrigin;
      hitDist = rayMeshHitDistance(localOrigin, dir, body.mesh, bestDist);
    }
    if (hitDist !== null && hitDist < bestDist) {
      bestDist = hitDist;
      best = {
        kind: 'body',
        bodyIndex,
        bodyKey: body.key,
        state: isHidden ? 'hidden' : 'ghost',
        distance: hitDist,
        point: [
          input.rayOrigin[0] + dir[0] * hitDist,
          input.rayOrigin[1] + dir[1] * hitDist,
          input.rayOrigin[2] + dir[2] * hitDist,
        ],
      };
    }
  });

  for (const inst of input.instances ?? []) {
    // InstanceItem.bodies are already evaluated in world space; only apply live pose/explode delta transforms.
    const pose = input.instanceTransforms?.get(inst.id);
    inst.bodies.forEach((body, bodyIndex) => {
      const look = inst.looks?.get(body.key);
      const isHidden = !!(inst.hidden || look?.hidden);
      const isGhost = !!(inst.ghost || look?.ghost);
      if (!isHidden && !isGhost) return;
      let hitDist: number | null = null;
      if (pose) {
        const local = rayInLocalSpace(input.rayOrigin, dir, pose);
        if (local) {
          const d = rayMeshHitDistance(local.origin, local.dir, body.mesh, bestDist * local.scale);
          if (d !== null) hitDist = d / local.scale;
        }
      } else {
        hitDist = rayMeshHitDistance(input.rayOrigin, dir, body.mesh, bestDist);
      }
      if (hitDist !== null && hitDist < bestDist) {
        bestDist = hitDist;
        best = {
          kind: 'instance-body',
          instanceId: inst.id,
          bodyIndex,
          bodyKey: body.key,
          state: isHidden ? 'hidden' : 'ghost',
          distance: hitDist,
          point: [
            input.rayOrigin[0] + dir[0] * hitDist,
            input.rayOrigin[1] + dir[1] * hitDist,
            input.rayOrigin[2] + dir[2] * hitDist,
          ],
          name: inst.name,
        };
      }
    });
  }

  return best;
}
