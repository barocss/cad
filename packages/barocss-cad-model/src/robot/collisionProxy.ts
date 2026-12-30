// Visual-separated Collision Proxy Builder for Robotics Exporters (URDF/MJCF/USD/SDF) & Physics Clearance (#3877).
// Invariant: collision proxy selection or disabling NEVER modifies mass, center of mass, or inertia tensor.
import { convexHull, HullError } from '@barocss/cad';
import {
  validateCollisionOverride,
  type CollisionOverride,
  type CollisionProxyMode,
} from '../doc/physicalOverride';
import {
  decomposeMeshToMultiConvex,
  isPointInsideConvexHull,
  validateMultiConvexOptions,
  type MultiConvexDecomposition,
  type MultiConvexHull,
  type MultiConvexOptions,
} from './multiConvex';
export {
  decomposeMeshToMultiConvex,
  isPointInsideConvexHull,
  validateMultiConvexOptions,
  type MultiConvexDecomposition,
  type MultiConvexHull,
  type MultiConvexOptions,
};

export type RobotCollisionMode = CollisionProxyMode | 'multi_convex';

export const ROBOT_COLLISION_MODES: readonly RobotCollisionMode[] = Object.freeze([
  'exact_mesh',
  'convex_hull',
  'multi_convex',
  'box',
  'cylinder',
  'sphere',
  'custom_body',
]);

const ROBOT_COLLISION_MODE_SET = new Set<string>(ROBOT_COLLISION_MODES);

export interface RobotCollisionOverride extends Omit<CollisionOverride, 'mode'> {
  readonly mode?: RobotCollisionMode;
  readonly multiConvex?: MultiConvexOptions;
}

export interface LinkCollisionBuildOptions {
  readonly collisionMode?: RobotCollisionMode;
  readonly multiConvex?: MultiConvexOptions;
}

export function validateRobotCollisionMode(mode: unknown, label = 'collisionMode'): string | null {
  if (mode === undefined) return null;
  if (typeof mode !== 'string' || !ROBOT_COLLISION_MODE_SET.has(mode)) {
    return `${label} must be one of ${ROBOT_COLLISION_MODES.join(', ')} (got ${String(mode)}).`;
  }
  return null;
}

function validateRobotCollisionOverride(
  ov: RobotCollisionOverride,
  prefix: string,
): string | null {
  if (ov.mode === 'multi_convex') {
    const rest = { ...ov, mode: 'convex_hull' as const };
    const issues = validateCollisionOverride(rest, prefix);
    if (issues.length > 0) return issues[0].message;
  } else {
    const issues = validateCollisionOverride(ov, prefix);
    if (issues.length > 0) return issues[0].message;
  }
  if (ov.multiConvex !== undefined) {
    const mcErr = validateMultiConvexOptions(ov.multiConvex);
    if (mcErr) return `${prefix}: ${mcErr}`;
  }
  return null;
}
import type { StudioDoc } from '../doc/types';
import { bodyLookOf as lookOf, lookKey } from '../doc/lookKey';
import type { BodyResult } from '../engine/evaluate';
import { matTranspose as tr } from '../engine/vec3';
import { applyMat3 as ap } from './mat3-internal.js';
import type { Frame, V3 } from './inertia';

export type LinkCollisionGeometry =
  | { readonly kind: 'disabled'; readonly mode: RobotCollisionMode }
  | {
      readonly kind: 'mesh';
      readonly mode: 'exact_mesh' | 'convex_hull' | 'custom_body';
      readonly positions: Float64Array | Float32Array;
      readonly indices: Uint32Array;
    }
  | {
      readonly kind: 'multi_convex';
      readonly mode: 'multi_convex';
      readonly hulls: readonly MultiConvexHull[];
      readonly sourceVolume: number;
      readonly singleHullVolume: number;
      readonly totalHullVolume: number;
      readonly volumeOverestimation: number;
      readonly maxConcavity: number;
    }
  | {
      readonly kind: 'box';
      readonly mode: 'box';
      readonly centerM: V3;
      readonly sizeM: V3;
    }
  | {
      readonly kind: 'cylinder';
      readonly mode: 'cylinder';
      readonly centerM: V3;
      readonly rpy: V3;
      readonly quatWxyz: readonly [number, number, number, number];
      readonly radiusM: number;
      readonly lengthM: number;
      readonly axis: 'X' | 'Y' | 'Z';
    }
  | {
      readonly kind: 'sphere';
      readonly mode: 'sphere';
      readonly centerM: V3;
      readonly radiusM: number;
    };

export interface LinkVisualAndCollision {
  readonly visual: { readonly positions: Float32Array; readonly indices: Uint32Array };
  /** Convex hull retained for legacy callers when collision is mesh-based convex hull; omitted if disabled or primitive. */
  readonly hull?: { readonly positions: Float64Array; readonly indices: Uint32Array };
  readonly collision: LinkCollisionGeometry;
}

/** Merges `bodies` into one triangle mesh in link frame `F` (metres). */
export function bodiesToLinkMeshMeters(
  bodies: readonly BodyResult[],
  F: Frame,
): { positions: Float32Array; indices: Uint32Array } {
  let nv = 0;
  let ni = 0;
  for (const b of bodies) {
    nv += b.mesh.positions.length / 3;
    ni += b.mesh.indices.length;
  }
  const positions = new Float32Array(nv * 3);
  const indices = new Uint32Array(ni);
  const Rt = tr(F.R);
  let vo = 0;
  let io = 0;
  for (const b of bodies) {
    const p = b.mesh.positions;
    const idx = b.mesh.indices;
    for (let i = 0; i < p.length; i += 3) {
      const q = ap(Rt, [p[i] - F.origin[0], p[i + 1] - F.origin[1], p[i + 2] - F.origin[2]]);
      positions[vo * 3 + i] = q[0] / 1000;
      positions[vo * 3 + i + 1] = q[1] / 1000;
      positions[vo * 3 + i + 2] = q[2] / 1000;
    }
    for (let i = 0; i < idx.length; i++) indices[io + i] = idx[i] + vo;
    vo += p.length / 3;
    io += idx.length;
  }
  return { positions, indices };
}

function meshBounds(positions: ArrayLike<number>): { min: V3; max: V3 } {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i], y = positions[i + 1], z = positions[i + 2];
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }
  return { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] };
}

/** Resolves effective `CollisionOverride` for a link part (instance-level takes precedence over body-level). */
export function resolveLinkCollisionOverride(
  doc: StudioDoc | null,
  bodies: readonly BodyResult[],
  instanceOverride?: RobotCollisionOverride,
): RobotCollisionOverride | undefined {
  if (instanceOverride !== undefined) return instanceOverride;
  if (!doc || bodies.length === 0) return undefined;
  const bodyOverrides = bodies.map(b => lookOf(doc, b).collisionOverride);
  // If every body explicitly disables collision -> disabled link
  if (bodyOverrides.every(o => o?.enabled === false)) {
    return bodyOverrides[0];
  }
  // Return first explicit active override on a body (skip individual `enabled: false` overrides
  // so multi-body links still collide their remaining enabled bodies via `activeCollisionBodies`)
  return bodyOverrides.find(o => o !== undefined && o.enabled !== false);
}

/**
 * Builds the link's visual mesh (metres) and decoupled collision proxy geometry (metres),
 * supporting `enabled: false`, `exact_mesh`, `convex_hull`, `multi_convex`, `box`, `cylinder`, `sphere`, and `custom_body`.
 */
export function buildLinkVisualAndCollision(
  linkName: string,
  doc: StudioDoc | null,
  bodies: readonly BodyResult[],
  F: Frame,
  instanceOverride?: RobotCollisionOverride,
  options?: LinkCollisionBuildOptions,
): { readonly ok: true; readonly data: LinkVisualAndCollision | null } | { readonly ok: false; readonly code: 'NO_HULL' | 'COLLISION_OVERRIDE_INVALID' | 'COLLISION_BODY_MISSING'; readonly message: string } {
  if (bodies.length === 0) return { ok: true, data: null };

  const optModeErr = validateRobotCollisionMode(options?.collisionMode, `${linkName}.collisionMode`);
  if (optModeErr) {
    return { ok: false, code: 'COLLISION_OVERRIDE_INVALID', message: optModeErr };
  }
  const optMcErr = validateMultiConvexOptions(options?.multiConvex);
  if (optMcErr) {
    return { ok: false, code: 'COLLISION_OVERRIDE_INVALID', message: `${linkName}: ${optMcErr}` };
  }

  if (instanceOverride === undefined && doc !== null) {
    for (const b of bodies) {
      const bodyOv = lookOf(doc, b).collisionOverride as RobotCollisionOverride | undefined;
      if (bodyOv !== undefined) {
        const err = validateRobotCollisionOverride(bodyOv, `${linkName}:${b.key}.collisionOverride`);
        if (err) {
          return { ok: false, code: 'COLLISION_OVERRIDE_INVALID', message: `${linkName}: ${err}` };
        }
      }
    }
  }
  const effectiveOverride = resolveLinkCollisionOverride(doc, bodies, instanceOverride);
  if (effectiveOverride !== undefined) {
    const err = validateRobotCollisionOverride(effectiveOverride, `${linkName}.collisionOverride`);
    if (err) {
      return { ok: false, code: 'COLLISION_OVERRIDE_INVALID', message: `${linkName}: ${err}` };
    }
  }

  const mode: RobotCollisionMode = effectiveOverride?.mode ?? options?.collisionMode ?? 'convex_hull';
  const enabled = effectiveOverride ? effectiveOverride.enabled : true;

  // When `custom_body` designates a dedicated helper body in a multi-body part, omit that collider-only body from visual
  const customKey = enabled && mode === 'custom_body' ? effectiveOverride?.customBodyKey?.trim() : undefined;
  let customBody: BodyResult | undefined;
  if (customKey) {
    customBody = bodies.find(
      b => b.key === customKey || (doc !== null && lookKey(doc.nodes, b) === customKey),
    );
    if (!customBody) {
      return {
        ok: false,
        code: 'COLLISION_BODY_MISSING',
        message: `${linkName}: collisionOverride customBodyKey "${customKey}" was not found among part bodies (${bodies.map(b => b.key).join(', ')}).`,
      };
    }
  }

  const visualBodies = customBody && bodies.length > 1
    ? bodies.filter(b => b !== customBody)
    : bodies;
  const visual = bodiesToLinkMeshMeters(visualBodies, F);
  if (!visual.indices.length) {
    return { ok: true, data: null };
  }

  if (!enabled) {
    return {
      ok: true,
      data: {
        visual,
        collision: { kind: 'disabled', mode },
      },
    };
  }

  // If no instance-level override, exclude individually collision-disabled bodies from default mesh collision
  const activeCollisionBodies = instanceOverride === undefined && doc !== null
    ? bodies.filter(b => lookOf(doc, b).collisionOverride?.enabled !== false)
    : bodies;

  if (activeCollisionBodies.length === 0) {
    return {
      ok: true,
      data: {
        visual,
        collision: { kind: 'disabled', mode },
      },
    };
  }

  const sourceMesh = activeCollisionBodies.length === visualBodies.length
    && activeCollisionBodies.every((b, idx) => b === visualBodies[idx])
    ? visual
    : bodiesToLinkMeshMeters(activeCollisionBodies, F);
  const marginM = (effectiveOverride?.marginMm ?? 0) / 1000;

  if (mode === 'exact_mesh') {
    return {
      ok: true,
      data: {
        visual,
        collision: {
          kind: 'mesh',
          mode: 'exact_mesh',
          positions: sourceMesh.positions,
          indices: sourceMesh.indices,
        },
      },
    };
  }

  if (mode === 'custom_body' && customBody) {
    const customMesh = bodiesToLinkMeshMeters([customBody], F);
    if (!customMesh.indices.length) {
      return {
        ok: false,
        code: 'COLLISION_BODY_MISSING',
        message: `${linkName}: custom collision body "${customKey}" has an empty triangle mesh.`,
      };
    }
    return {
      ok: true,
      data: {
        visual,
        collision: {
          kind: 'mesh',
          mode: 'custom_body',
          positions: customMesh.positions,
          indices: customMesh.indices,
        },
      },
    };
  }

  if (mode === 'box') {
    const { min, max } = meshBounds(sourceMesh.positions);
    const centerM: V3 = [
      0.5 * (min[0] + max[0]),
      0.5 * (min[1] + max[1]),
      0.5 * (min[2] + max[2]),
    ];
    const sizeM: V3 = [
      Math.max(max[0] - min[0], 1e-6) + 2 * marginM,
      Math.max(max[1] - min[1], 1e-6) + 2 * marginM,
      Math.max(max[2] - min[2], 1e-6) + 2 * marginM,
    ];
    return {
      ok: true,
      data: {
        visual,
        collision: { kind: 'box', mode: 'box', centerM, sizeM },
      },
    };
  }

  if (mode === 'sphere') {
    const { min, max } = meshBounds(sourceMesh.positions);
    const centerM: V3 = [
      0.5 * (min[0] + max[0]),
      0.5 * (min[1] + max[1]),
      0.5 * (min[2] + max[2]),
    ];
    let maxR2 = 0;
    const p = sourceMesh.positions;
    for (let i = 0; i < p.length; i += 3) {
      const dx = p[i] - centerM[0];
      const dy = p[i + 1] - centerM[1];
      const dz = p[i + 2] - centerM[2];
      const r2 = dx * dx + dy * dy + dz * dz;
      if (r2 > maxR2) maxR2 = r2;
    }
    return {
      ok: true,
      data: {
        visual,
        collision: {
          kind: 'sphere',
          mode: 'sphere',
          centerM,
          radiusM: Math.max(Math.sqrt(maxR2), 1e-6) + marginM,
        },
      },
    };
  }

  if (mode === 'cylinder') {
    const { min, max } = meshBounds(sourceMesh.positions);
    const centerM: V3 = [
      0.5 * (min[0] + max[0]),
      0.5 * (min[1] + max[1]),
      0.5 * (min[2] + max[2]),
    ];
    const dx = Math.max(max[0] - min[0], 1e-6);
    const dy = Math.max(max[1] - min[1], 1e-6);
    const dz = Math.max(max[2] - min[2], 1e-6);
    const axis: 'X' | 'Y' | 'Z' = dz >= dx && dz >= dy ? 'Z' : dx >= dy ? 'X' : 'Y';
    const p = sourceMesh.positions;
    let maxR2 = 0;
    for (let i = 0; i < p.length; i += 3) {
      const rx = p[i] - centerM[0];
      const ry = p[i + 1] - centerM[1];
      const rz = p[i + 2] - centerM[2];
      const r2 = axis === 'Z' ? rx * rx + ry * ry : axis === 'X' ? ry * ry + rz * rz : rx * rx + rz * rz;
      if (r2 > maxR2) maxR2 = r2;
    }
    const lengthM = (axis === 'Z' ? dz : axis === 'X' ? dx : dy) + 2 * marginM;
    const radiusM = Math.max(Math.sqrt(maxR2), 1e-6) + marginM;
    const rpy: V3 =
      axis === 'Z' ? [0, 0, 0] : axis === 'X' ? [0, Math.PI / 2, 0] : [-Math.PI / 2, 0, 0];
    const quatWxyz: readonly [number, number, number, number] =
      axis === 'Z'
        ? [1, 0, 0, 0]
        : axis === 'X'
          ? [Math.SQRT1_2, 0, Math.SQRT1_2, 0]
          : [Math.SQRT1_2, -Math.SQRT1_2, 0, 0];
    return {
      ok: true,
      data: {
        visual,
        collision: { kind: 'cylinder', mode: 'cylinder', centerM, rpy, quatWxyz, radiusM, lengthM, axis },
      },
    };
  }

  if (mode === 'multi_convex') {
    const mcOpts = effectiveOverride?.multiConvex ?? options?.multiConvex;
    try {
      const decomp = decomposeMeshToMultiConvex(sourceMesh.positions, sourceMesh.indices, mcOpts);
      return {
        ok: true,
        data: {
          visual,
          collision: {
            kind: 'multi_convex',
            mode: 'multi_convex',
            hulls: decomp.hulls,
            sourceVolume: decomp.sourceVolume,
            singleHullVolume: decomp.singleHullVolume,
            totalHullVolume: decomp.totalHullVolume,
            volumeOverestimation: decomp.volumeOverestimation,
            maxConcavity: decomp.maxConcavity,
          },
        },
      };
    } catch (e) {
      if (e instanceof HullError) {
        return { ok: false, code: 'NO_HULL', message: `${linkName}: ${e.message}` };
      }
      throw e;
    }
  }

  // Default: convex_hull
  try {
    const hull = convexHull(sourceMesh.positions);
    return {
      ok: true,
      data: {
        visual,
        hull,
        collision: {
          kind: 'mesh',
          mode: 'convex_hull',
          positions: hull.positions,
          indices: hull.indices,
        },
      },
    };
  } catch (e) {
    if (e instanceof HullError) {
      return { ok: false, code: 'NO_HULL', message: `${linkName}: ${e.message}` };
    }
    throw e;
  }
}

/** Generates a closed triangle mesh approximation (in mm) of an axis-aligned bounding cylinder for mesh clearance checks. */
export function buildBoundingCylinderMeshMm(
  positionsMm: ArrayLike<number>,
  marginMm = 0,
  segments = 24,
): { positions: Float64Array; indices: Uint32Array } {
  const { min, max } = meshBounds(positionsMm);
  const cx = 0.5 * (min[0] + max[0]);
  const cy = 0.5 * (min[1] + max[1]);
  const cz = 0.5 * (min[2] + max[2]);
  const dx = Math.max(max[0] - min[0], 1e-4);
  const dy = Math.max(max[1] - min[1], 1e-4);
  const dz = Math.max(max[2] - min[2], 1e-4);
  const axis: 'X' | 'Y' | 'Z' = dz >= dx && dz >= dy ? 'Z' : dx >= dy ? 'X' : 'Y';
  let maxR2 = 0;
  for (let i = 0; i < positionsMm.length; i += 3) {
    const rx = positionsMm[i] - cx;
    const ry = positionsMm[i + 1] - cy;
    const rz = positionsMm[i + 2] - cz;
    const r2 = axis === 'Z' ? rx * rx + ry * ry : axis === 'X' ? ry * ry + rz * rz : rx * rx + rz * rz;
    if (r2 > maxR2) maxR2 = r2;
  }
  const r = Math.max(Math.sqrt(maxR2), 1e-4) + marginMm;
  const halfLen = 0.5 * (axis === 'Z' ? dz : axis === 'X' ? dx : dy) + marginMm;

  const numVerts = 2 + 2 * segments;
  const pos = new Float64Array(numVerts * 3);
  const setV = (idx: number, u: number, v: number, w: number) => {
    if (axis === 'Z') { pos[idx * 3] = cx + u; pos[idx * 3 + 1] = cy + v; pos[idx * 3 + 2] = cz + w; }
    else if (axis === 'X') { pos[idx * 3] = cx + w; pos[idx * 3 + 1] = cy + u; pos[idx * 3 + 2] = cz + v; }
    // Right-handed cyclic permutation (u,v,w) -> (v,w,u), det = +1 so Y-axis cylinder has outward normals & positive signed volume (#4028)
    else { pos[idx * 3] = cx + v; pos[idx * 3 + 1] = cy + w; pos[idx * 3 + 2] = cz + u; }
  };
  setV(0, 0, 0, -halfLen);
  setV(1, 0, 0, halfLen);
  for (let k = 0; k < segments; k++) {
    const a = (2 * Math.PI * k) / segments;
    const cu = r * Math.cos(a);
    const sv = r * Math.sin(a);
    setV(2 + k, cu, sv, -halfLen);
    setV(2 + segments + k, cu, sv, halfLen);
  }
  const indices = new Uint32Array(segments * 4 * 3);
  let io = 0;
  for (let k = 0; k < segments; k++) {
    const kNext = (k + 1) % segments;
    const b0 = 2 + k;
    const b1 = 2 + kNext;
    const t0 = 2 + segments + k;
    const t1 = 2 + segments + kNext;
    // Bottom cap
    indices[io++] = 0; indices[io++] = b1; indices[io++] = b0;
    // Top cap
    indices[io++] = 1; indices[io++] = t0; indices[io++] = t1;
    // Side quad
    indices[io++] = b0; indices[io++] = b1; indices[io++] = t1;
    indices[io++] = b0; indices[io++] = t1; indices[io++] = t0;
  }
  return { positions: pos, indices };
}
