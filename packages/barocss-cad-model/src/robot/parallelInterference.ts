// Parallel mechanism leg-to-leg / leg-to-environment interference checking,
// StudioDoc pose application, and platform workspace map (WorkspaceMap schema) (#4912).
import { convexDistance, meshClearance } from '@barocss/cad';
import type { ParallelMechanismSpec, ParallelPose } from '../doc/domainTypes';
import type { Vec3 } from '../doc/refTypes';
import type { StudioDoc } from '../doc/types';
import type { BodyResult } from '../engine/evaluate';
import { refusal } from '../engine/refusal';
import {
  parallelRotationMatrix,
  solveParallelFk,
  solveParallelIk,
  validateParallelMechanism,
  type ParallelIkResult,
} from './parallel';
import { readRobot } from './settings';
import { meshesMeet } from './sweep';
import type { WorkspaceMap, WorkspaceVoxel } from './workspace';

export type ParallelObstacle =
  | { id: string; kind: 'box'; min: Vec3; max: Vec3 }
  | { id: string; kind: 'cylinder'; start: Vec3; end: Vec3; radius: number }
  | { id: string; kind: 'sphere'; center: Vec3; radius: number }
  | { id: string; kind: 'mesh'; positions: ArrayLike<number>; indices: ArrayLike<number> };

export type ParallelInterferenceCategory =
  | 'leg-leg'
  | 'leg-environment'
  | 'platform-environment'
  | 'leg-body';

export interface ParallelInterferencePair {
  a: string;
  b: string;
  category: ParallelInterferenceCategory;
  interfering: boolean;
  clearanceMm: number;
}

export interface ParallelInterferenceOptions {
  /** Environment obstacles (primitives or triangle meshes). */
  obstacles?: readonly ParallelObstacle[];
  /** Minimum clearance threshold in mm (default spec.minClearanceMm ?? 0). */
  minClearanceMm?: number;
  /** Trim distance at each anchor end of a leg cylinder in mm to avoid false anchor clevis touches (default 1.5 * radius). */
  jointTrimMm?: number;
  /** Whether to also check leg-to-platform and leg-to-base collisions (default false; leg-leg & obstacle checks always run). */
  includePlatformAndBase?: boolean;
  /** Cylinder radial segment count for leg/obstacle discretization (default 12). */
  cylinderSegments?: number;
  /** Passed through to solveParallelIk when poseOrSolved is a raw ParallelPose. */
  enforceLimits?: boolean;
  enforceBranch?: boolean;
}

export interface ParallelInterferenceResult {
  clear: boolean;
  pose: { position: Vec3; rotation: Vec3 };
  interferences: ParallelInterferencePair[];
  checkedPairs: ParallelInterferencePair[];
  minClearance: {
    mm: number;
    a: string;
    b: string;
    category: ParallelInterferenceCategory;
  } | null;
}

export interface ParallelWorkspaceOptions {
  /** Deterministic Halton sample count (>= 1). */
  samples: number;
  /** Voxel edge size in mm (> 0). */
  h: number;
  /** Sampling strategy: 'actuator' samples actuator limits via FK; 'pose' samples a 3D translational box via IK. */
  mode?: 'actuator' | 'pose';
  /** Optional 3D translational bounding box for 'pose' mode (auto-derived around nominalPose when omitted). */
  poseBounds?: { min: Vec3; max: Vec3; rotation?: Vec3 };
  /** Exclude poses whose conditionNumber exceeds this value (default 100). */
  maxConditionNumber?: number;
  /** Exclude poses that collide (leg-to-leg or with obstacles; default false unless obstacles are supplied). */
  checkInterference?: boolean;
  /** Optional environment obstacles to exclude interfering workspace poses. */
  obstacles?: readonly ParallelObstacle[];
  /** Minimum clearance margin when interference checking is active (mm). */
  minClearanceMm?: number;
}

interface CollisionMesh {
  id: string;
  legIndex: number; // -1 for platform/base/obstacle
  role: 'leg' | 'platform' | 'base' | 'obstacle';
  positions: Float64Array;
  indices: Uint32Array;
  convex: boolean;
  min: Vec3;
  max: Vec3;
}

const FORBIDDEN_RECORD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const isFiniteNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isFiniteVec3 = (v: unknown): v is Vec3 =>
  Array.isArray(v) && v.length === 3 && isFiniteNum(v[0]) && isFiniteNum(v[1]) && isFiniteNum(v[2]);

function boundsOfPositions(positions: ArrayLike<number>): { min: Vec3; max: Vec3 } {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i], y = positions[i + 1], z = positions[i + 2];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  return { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] };
}

function aabbMinDistance(a: CollisionMesh, b: CollisionMesh): number {
  const dx = Math.max(0, a.min[0] - b.max[0], b.min[0] - a.max[0]);
  const dy = Math.max(0, a.min[1] - b.max[1], b.min[1] - a.max[1]);
  const dz = Math.max(0, a.min[2] - b.max[2], b.min[2] - a.max[2]);
  return Math.hypot(dx, dy, dz);
}

/** Build a closed, watertight, outward-oriented faceted cylinder mesh between start and end. */
function buildCylinderMesh(
  id: string,
  legIndex: number,
  role: CollisionMesh['role'],
  start: Vec3,
  end: Vec3,
  radius: number,
  segments: number,
): CollisionMesh | null {
  const dx = end[0] - start[0], dy = end[1] - start[1], dz = end[2] - start[2];
  const len = Math.hypot(dx, dy, dz);
  if (!(len > 1e-6) || !(radius > 0)) return null;
  const ax = dx / len, ay = dy / len, az = dz / len;
  // Deterministic orthonormal frame (u, v, axis) with u x v = axis.
  const refX = Math.abs(ax) < 0.9 ? 1 : 0;
  const refY = Math.abs(ax) < 0.9 ? 0 : 1;
  const refZ = 0;
  const dot = refX * ax + refY * ay + refZ * az;
  let ux = refX - dot * ax, uy = refY - dot * ay, uz = refZ - dot * az;
  const uLen = Math.hypot(ux, uy, uz);
  ux /= uLen; uy /= uLen; uz /= uLen;
  const vx = ay * uz - az * uy;
  const vy = az * ux - ax * uz;
  const vz = ax * uy - ay * ux;

  const n = Math.max(6, Math.floor(segments));
  const vertCount = 2 * n + 2;
  const positions = new Float64Array(vertCount * 3);
  for (let i = 0; i < n; i++) {
    const a = (2 * Math.PI * i) / n;
    const ca = Math.cos(a) * radius;
    const sa = Math.sin(a) * radius;
    const rx = ca * ux + sa * vx;
    const ry = ca * uy + sa * vy;
    const rz = ca * uz + sa * vz;
    positions[i * 3] = start[0] + rx;
    positions[i * 3 + 1] = start[1] + ry;
    positions[i * 3 + 2] = start[2] + rz;
    const top = n + i;
    positions[top * 3] = end[0] + rx;
    positions[top * 3 + 1] = end[1] + ry;
    positions[top * 3 + 2] = end[2] + rz;
  }
  const botCenter = 2 * n;
  const topCenter = 2 * n + 1;
  positions[botCenter * 3] = start[0];
  positions[botCenter * 3 + 1] = start[1];
  positions[botCenter * 3 + 2] = start[2];
  positions[topCenter * 3] = end[0];
  positions[topCenter * 3 + 1] = end[1];
  positions[topCenter * 3 + 2] = end[2];

  // 2n side triangles + n bottom cap + n top cap = 4n triangles.
  const indices = new Uint32Array(4 * n * 3);
  let ptr = 0;
  for (let i = 0; i < n; i++) {
    const next = (i + 1) % n;
    const b0 = i, b1 = next, t0 = n + i, t1 = n + next;
    indices[ptr++] = b0; indices[ptr++] = b1; indices[ptr++] = t1;
    indices[ptr++] = b0; indices[ptr++] = t1; indices[ptr++] = t0;
    indices[ptr++] = botCenter; indices[ptr++] = b1; indices[ptr++] = b0;
    indices[ptr++] = topCenter; indices[ptr++] = t0; indices[ptr++] = t1;
  }
  const { min, max } = boundsOfPositions(positions);
  return { id, legIndex, role, positions, indices, convex: true, min, max };
}

/** Build a closed outward-oriented axis-aligned box mesh. */
function buildBoxMesh(id: string, minPt: Vec3, maxPt: Vec3): CollisionMesh {
  const [x0, y0, z0] = minPt;
  const [x1, y1, z1] = maxPt;
  const positions = new Float64Array([
    x0, y0, z0, x1, y0, z0, x1, y1, z0, x0, y1, z0,
    x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1,
  ]);
  const indices = new Uint32Array([
    0, 2, 1, 0, 3, 2, // -Z
    4, 5, 6, 4, 6, 7, // +Z
    0, 1, 5, 0, 5, 4, // -Y
    2, 3, 7, 2, 7, 6, // +Y
    0, 4, 7, 0, 7, 3, // -X
    1, 2, 6, 1, 6, 5, // +X
  ]);
  return { id, legIndex: -1, role: 'obstacle', positions, indices, convex: true, min: [x0, y0, z0], max: [x1, y1, z1] };
}

/** Build a closed outward-oriented sphere mesh. */
function buildSphereMesh(id: string, center: Vec3, radius: number, rings = 6, slices = 12): CollisionMesh {
  const [cx, cy, cz] = center;
  const verts: number[] = [cx, cy, cz + radius]; // north pole: index 0
  for (let r = 1; r < rings; r++) {
    const phi = (Math.PI * r) / rings;
    const sp = Math.sin(phi) * radius;
    const cp = Math.cos(phi) * radius;
    for (let s = 0; s < slices; s++) {
      const th = (2 * Math.PI * s) / slices;
      verts.push(cx + sp * Math.cos(th), cy + sp * Math.sin(th), cz + cp);
    }
  }
  const southPole = 1 + (rings - 1) * slices;
  verts.push(cx, cy, cz - radius);

  const idx: number[] = [];
  // Top cap around north pole (outward CCW).
  for (let s = 0; s < slices; s++) {
    const next = (s + 1) % slices;
    idx.push(0, 1 + s, 1 + next);
  }
  // Middle bands.
  for (let r = 0; r < rings - 2; r++) {
    const row0 = 1 + r * slices;
    const row1 = 1 + (r + 1) * slices;
    for (let s = 0; s < slices; s++) {
      const next = (s + 1) % slices;
      idx.push(row0 + s, row1 + s, row1 + next);
      idx.push(row0 + s, row1 + next, row0 + next);
    }
  }
  // Bottom cap around south pole.
  const lastRow = 1 + (rings - 2) * slices;
  for (let s = 0; s < slices; s++) {
    const next = (s + 1) % slices;
    idx.push(southPole, lastRow + next, lastRow + s);
  }
  const positions = Float64Array.from(verts);
  const indices = Uint32Array.from(idx);
  const { min, max } = boundsOfPositions(positions);
  return { id, legIndex: -1, role: 'obstacle', positions, indices, convex: true, min, max };
}

function trimSegment(start: Vec3, end: Vec3, trimStart: number, trimEnd: number): [Vec3, Vec3] | null {
  const dx = end[0] - start[0], dy = end[1] - start[1], dz = end[2] - start[2];
  const len = Math.hypot(dx, dy, dz);
  if (!(len > trimStart + trimEnd + 1e-4)) return null;
  const inv = 1 / len;
  return [
    [start[0] + dx * inv * trimStart, start[1] + dy * inv * trimStart, start[2] + dz * inv * trimStart],
    [end[0] - dx * inv * trimEnd, end[1] - dy * inv * trimEnd, end[2] - dz * inv * trimEnd],
  ];
}

function obstacleToMesh(obs: ParallelObstacle, segments: number): CollisionMesh {
  if (!obs || typeof obs !== 'object' || typeof obs.id !== 'string' || !obs.id.trim()) {
    throw refusal('PARALLEL_INVALID_SPEC', 'Each parallel obstacle must have a non-empty string id');
  }
  if (FORBIDDEN_RECORD_KEYS.has(obs.id) || FORBIDDEN_RECORD_KEYS.has(obs.id.trim())) {
    throw refusal('PARALLEL_INVALID_SPEC', `Parallel obstacle id '${obs.id}' is a forbidden prototype key`);
  }
  if (obs.kind === 'box') {
    if (!isFiniteVec3(obs.min) || !isFiniteVec3(obs.max)) {
      throw refusal('PARALLEL_NON_FINITE', `Obstacle ${obs.id}: box min and max must be finite [x, y, z] vectors`);
    }
    if (obs.min[0] >= obs.max[0] || obs.min[1] >= obs.max[1] || obs.min[2] >= obs.max[2]) {
      throw refusal('PARALLEL_INVALID_SPEC', `Obstacle ${obs.id}: box min must be strictly less than max on all axes`);
    }
    return buildBoxMesh(obs.id, obs.min, obs.max);
  }
  if (obs.kind === 'cylinder') {
    if (!isFiniteVec3(obs.start) || !isFiniteVec3(obs.end) || !isFiniteNum(obs.radius)) {
      throw refusal('PARALLEL_NON_FINITE', `Obstacle ${obs.id}: cylinder start, end, and radius must be finite`);
    }
    if (!(obs.radius > 0)) {
      throw refusal('PARALLEL_INVALID_SPEC', `Obstacle ${obs.id}: cylinder radius must be > 0`);
    }
    const mesh = buildCylinderMesh(obs.id, -1, 'obstacle', obs.start, obs.end, obs.radius, segments);
    if (!mesh) {
      throw refusal('PARALLEL_INVALID_SPEC', `Obstacle ${obs.id}: cylinder start and end must be distinct`);
    }
    return mesh;
  }
  if (obs.kind === 'sphere') {
    if (!isFiniteVec3(obs.center) || !isFiniteNum(obs.radius)) {
      throw refusal('PARALLEL_NON_FINITE', `Obstacle ${obs.id}: sphere center and radius must be finite`);
    }
    if (!(obs.radius > 0)) {
      throw refusal('PARALLEL_INVALID_SPEC', `Obstacle ${obs.id}: sphere radius must be > 0`);
    }
    return buildSphereMesh(obs.id, obs.center, obs.radius);
  }
  if (obs.kind === 'mesh') {
    const pos = Float64Array.from(obs.positions);
    const rawIdx = Array.from(obs.indices);
    if (pos.length < 9 || pos.length % 3 !== 0 || rawIdx.length < 3 || rawIdx.length % 3 !== 0) {
      throw refusal('PARALLEL_INVALID_SPEC', `Obstacle ${obs.id}: mesh positions/indices are malformed`);
    }
    const vertCount = pos.length / 3;
    for (let i = 0; i < pos.length; i++) {
      if (!Number.isFinite(pos[i])) {
        throw refusal('PARALLEL_NON_FINITE', `Obstacle ${obs.id}: mesh contains non-finite vertex coordinate`);
      }
    }
    const idx = new Uint32Array(rawIdx.length);
    for (let i = 0; i < rawIdx.length; i++) {
      const v = rawIdx[i];
      if (!Number.isSafeInteger(v) || v < 0 || v >= vertCount) {
        throw refusal('PARALLEL_INVALID_SPEC', `Obstacle ${obs.id}: mesh triangle index ${String(v)} out of range [0, ${vertCount - 1}]`);
      }
      idx[i] = v;
    }
    const { min, max } = boundsOfPositions(pos);
    return { id: obs.id, legIndex: -1, role: 'obstacle', positions: pos, indices: idx, convex: false, min, max };
  }
  throw refusal('PARALLEL_INVALID_SPEC', `Unsupported parallel obstacle kind: ${String((obs as { kind?: unknown }).kind)}`);
}

/** Convert evaluated CAD BodyResult[] into ParallelObstacle[] for environment collision checking. */
export function obstaclesFromBodies(bodies: readonly BodyResult[], prefix = 'env'): ParallelObstacle[] {
  const out: ParallelObstacle[] = [];
  for (let i = 0; i < bodies.length; i++) {
    const b = bodies[i];
    if (!b.mesh.indices.length) continue;
    out.push({
      id: b.key ? `${prefix}:${b.key}` : `${prefix}:${i}`,
      kind: 'mesh',
      positions: b.mesh.positions,
      indices: b.mesh.indices,
    });
  }
  return out;
}

function pairDistanceAndContact(a: CollisionMesh, b: CollisionMesh, marginMm: number): { interfering: boolean; clearanceMm: number } {
  const aabbDist = aabbMinDistance(a, b);
  if (a.convex && b.convex) {
    const dConvex = convexDistance(a.positions, b.positions);
    if (dConvex > marginMm + 1e-6) {
      return { interfering: false, clearanceMm: dConvex };
    }
    if (dConvex <= 1e-6 && meshesMeet(a.positions, a.indices, b.positions, b.indices)) {
      return { interfering: true, clearanceMm: 0 };
    }
    const exact = meshClearance(a.positions, a.indices, b.positions, b.indices).distance;
    return { interfering: exact <= marginMm + 1e-6, clearanceMm: exact };
  }
  if (aabbDist > marginMm + 1e-6) {
    const exact = meshClearance(a.positions, a.indices, b.positions, b.indices).distance;
    return { interfering: exact <= marginMm + 1e-6, clearanceMm: exact };
  }
  if (meshesMeet(a.positions, a.indices, b.positions, b.indices)) {
    return { interfering: true, clearanceMm: 0 };
  }
  const exact = meshClearance(a.positions, a.indices, b.positions, b.indices).distance;
  return { interfering: exact <= marginMm + 1e-6, clearanceMm: exact };
}

/**
 * Check leg-to-leg, leg-to-environment, and platform-to-environment interference at a platform pose,
 * using @barocss/cad's convexDistance/meshClearance and robot/sweep's meshesMeet.
 */
export function checkParallelInterference(
  spec: ParallelMechanismSpec,
  poseOrSolved: ParallelPose | ParallelIkResult,
  options: ParallelInterferenceOptions = {},
): ParallelInterferenceResult {
  validateParallelMechanism(spec);
  const solved: ParallelIkResult =
    'legs' in poseOrSolved && 'rotationMatrix' in poseOrSolved
      ? poseOrSolved
      : solveParallelIk(spec, poseOrSolved, {
        enforceLimits: options.enforceLimits,
        enforceBranch: options.enforceBranch,
      });

  const minClearanceMm = options.minClearanceMm ?? spec.minClearanceMm ?? 0;
  if (!isFiniteNum(minClearanceMm) || minClearanceMm < 0) {
    throw refusal(isFiniteNum(minClearanceMm) ? 'PARALLEL_INVALID_SPEC' : 'PARALLEL_NON_FINITE', 'minClearanceMm must be a non-negative finite number');
  }
  if (options.jointTrimMm !== undefined) {
    if (!isFiniteNum(options.jointTrimMm)) {
      throw refusal('PARALLEL_NON_FINITE', `jointTrimMm must be a finite non-negative number (got ${String(options.jointTrimMm)})`);
    }
    if (options.jointTrimMm < 0) {
      throw refusal('PARALLEL_INVALID_SPEC', `jointTrimMm must be >= 0 (got ${options.jointTrimMm})`);
    }
  }
  const segments = options.cylinderSegments ?? 12;
  if (!Number.isSafeInteger(segments) || segments < 6) {
    throw refusal('PARALLEL_INVALID_SPEC', 'cylinderSegments must be an integer >= 6');
  }

  const legMeshes: CollisionMesh[] = [];
  for (let i = 0; i < solved.legs.length; i++) {
    const legSpec = spec.legs[i];
    const leg = solved.legs[i];
    const radius = legSpec.radiusMm ?? 6;
    const forearmRadius = legSpec.forearmRadiusMm ?? radius;
    const hasExplicitTrim = options.jointTrimMm !== undefined;
    if (leg.elbowPoint) {
      const upperTrim = options.jointTrimMm ?? Math.min(radius * 1.2, (legSpec.upperArmLengthMm ?? 20) * 0.12);
      const upperSeg = trimSegment(leg.baseAnchor, leg.elbowPoint, upperTrim, upperTrim);
      if (!upperSeg) {
        if (hasExplicitTrim) {
          throw refusal('PARALLEL_INVALID_SPEC', `jointTrimMm (${options.jointTrimMm} mm) trims away entire upper arm of leg '${leg.id}'`);
        }
      } else {
        const m = buildCylinderMesh(`${leg.id}:upper`, i, 'leg', upperSeg[0], upperSeg[1], radius, segments);
        if (m) legMeshes.push(m);
      }
      const foreTrim = options.jointTrimMm ?? Math.min(forearmRadius * 1.2, (legSpec.forearmLengthMm ?? 20) * 0.08);
      const foreSeg = trimSegment(leg.elbowPoint, leg.platformPoint, foreTrim, foreTrim);
      if (!foreSeg) {
        if (hasExplicitTrim) {
          throw refusal('PARALLEL_INVALID_SPEC', `jointTrimMm (${options.jointTrimMm} mm) trims away entire forearm of leg '${leg.id}'`);
        }
      } else {
        const m = buildCylinderMesh(`${leg.id}:forearm`, i, 'leg', foreSeg[0], foreSeg[1], forearmRadius, segments);
        if (m) legMeshes.push(m);
      }
    } else {
      const segTrim = options.jointTrimMm ?? Math.min(radius * 1.2, leg.lengthMm * 0.08);
      const seg = trimSegment(leg.baseAnchor, leg.platformPoint, segTrim, segTrim);
      if (!seg) {
        if (hasExplicitTrim) {
          throw refusal('PARALLEL_INVALID_SPEC', `jointTrimMm (${options.jointTrimMm} mm) trims away entire strut of leg '${leg.id}'`);
        }
      } else {
        const m = buildCylinderMesh(leg.id, i, 'leg', seg[0], seg[1], radius, segments);
        if (m) legMeshes.push(m);
      }
    }
  }

  // Optional platform disk mesh (used for platform-environment and optional leg-body checks).
  let platformMesh: CollisionMesh | null = null;
  if (spec.platformRadiusMm !== undefined) {
    const thick = spec.platformThicknessMm ?? 10;
    const nBase = spec.baseNormal ?? [0, 0, 1];
    const nLen = Math.hypot(nBase[0], nBase[1], nBase[2]);
    const nUnit: Vec3 = [nBase[0] / nLen, nBase[1] / nLen, nBase[2] / nLen];
    const R = solved.rotationMatrix;
    const nPlat: Vec3 = [
      R[0] * nUnit[0] + R[1] * nUnit[1] + R[2] * nUnit[2],
      R[3] * nUnit[0] + R[4] * nUnit[1] + R[5] * nUnit[2],
      R[6] * nUnit[0] + R[7] * nUnit[1] + R[8] * nUnit[2],
    ];
    const p = solved.pose.position;
    const p0: Vec3 = [p[0] - nPlat[0] * thick * 0.5, p[1] - nPlat[1] * thick * 0.5, p[2] - nPlat[2] * thick * 0.5];
    const p1: Vec3 = [p[0] + nPlat[0] * thick * 0.5, p[1] + nPlat[1] * thick * 0.5, p[2] + nPlat[2] * thick * 0.5];
    platformMesh = buildCylinderMesh('platform', -1, 'platform', p0, p1, spec.platformRadiusMm, segments);
  }

  let baseMesh: CollisionMesh | null = null;
  if (options.includePlatformAndBase && spec.baseRadiusMm !== undefined) {
    const thick = spec.baseThicknessMm ?? 10;
    const nBase = spec.baseNormal ?? [0, 0, 1];
    const nLen = Math.hypot(nBase[0], nBase[1], nBase[2]);
    const nUnit: Vec3 = [nBase[0] / nLen, nBase[1] / nLen, nBase[2] / nLen];
    let cx = 0, cy = 0, cz = 0;
    for (const l of spec.legs) { cx += l.baseAnchor[0]; cy += l.baseAnchor[1]; cz += l.baseAnchor[2]; }
    cx /= spec.legs.length; cy /= spec.legs.length; cz /= spec.legs.length;
    const p0: Vec3 = [cx - nUnit[0] * thick, cy - nUnit[1] * thick, cz - nUnit[2] * thick];
    const p1: Vec3 = [cx, cy, cz];
    baseMesh = buildCylinderMesh('base', -1, 'base', p0, p1, spec.baseRadiusMm, segments);
  }

  const obstacleMeshes = (options.obstacles ?? []).map((obs) => obstacleToMesh(obs, segments));

  const checkedPairs: ParallelInterferencePair[] = [];
  const interferences: ParallelInterferencePair[] = [];
  let minClearance: ParallelInterferenceResult['minClearance'] = null;

  const record = (a: CollisionMesh, b: CollisionMesh, category: ParallelInterferenceCategory) => {
    const res = pairDistanceAndContact(a, b, minClearanceMm);
    const pair: ParallelInterferencePair = {
      a: a.id,
      b: b.id,
      category,
      interfering: res.interfering,
      clearanceMm: res.clearanceMm,
    };
    checkedPairs.push(pair);
    if (res.interfering) interferences.push(pair);
    if (!minClearance || res.clearanceMm < minClearance.mm) {
      minClearance = { mm: res.clearanceMm, a: a.id, b: b.id, category };
    }
  };

  // 1. Leg-to-leg pairs (strictly different legs so upper-arm & forearm of the same leg don't self-flag at the elbow).
  for (let i = 0; i < legMeshes.length; i++) {
    for (let j = i + 1; j < legMeshes.length; j++) {
      if (legMeshes[i].legIndex === legMeshes[j].legIndex) continue;
      record(legMeshes[i], legMeshes[j], 'leg-leg');
    }
  }

  // 2. Leg-to-environment pairs.
  for (const lm of legMeshes) {
    for (const obs of obstacleMeshes) {
      record(lm, obs, 'leg-environment');
    }
  }

  // 3. Platform-to-environment pairs.
  if (platformMesh) {
    for (const obs of obstacleMeshes) {
      record(platformMesh, obs, 'platform-environment');
    }
  }

  // 4. Optional leg-to-platform & leg-to-base checks.
  if (options.includePlatformAndBase) {
    for (const lm of legMeshes) {
      if (platformMesh) record(lm, platformMesh, 'leg-body');
      if (baseMesh) record(lm, baseMesh, 'leg-body');
    }
  }

  return {
    clear: interferences.length === 0,
    pose: solved.pose,
    interferences,
    checkedPairs,
    minClearance,
  };
}

// ── Document Pose Update Helper ──

/**
 * Validate a target pose against the document's declared parallel mechanism (via solveParallelIk)
 * and return a new StudioDoc with the moving platform instance positioned at that pose.
 */
export function poseParallelDoc(
  doc: StudioDoc,
  pose: ParallelPose,
  options: { enforceLimits?: boolean; enforceBranch?: boolean } = {},
): { doc: StudioDoc; ik: ParallelIkResult } {
  const parallel = readRobot(doc.robot).parallel;
  if (!parallel) {
    throw refusal('PARALLEL_INVALID_SPEC', 'Document has no robot.parallel mechanism declaration');
  }
  const ik = solveParallelIk(parallel, pose, options);
  const targetId = parallel.platformInstanceId ?? 'platform';
  const RAD_TO_DEG = 180 / Math.PI;
  const rotDeg: Vec3 = [
    ik.pose.rotation[0] * RAD_TO_DEG,
    ik.pose.rotation[1] * RAD_TO_DEG,
    ik.pose.rotation[2] * RAD_TO_DEG,
  ];
  const nextDoc = structuredClone(doc);
  if (nextDoc.instances) {
    const idx = nextDoc.instances.findIndex((inst) => inst.id === targetId);
    if (idx >= 0) {
      nextDoc.instances[idx] = {
        ...nextDoc.instances[idx],
        position: [...ik.pose.position],
        rotation: rotDeg,
      };
    }
  }
  return { doc: nextDoc, ik };
}

// ── Platform Workspace Map (Exact WorkspaceMap Schema from robot/workspace.ts) ──

const PRIMES = [2, 3, 5, 7, 11, 13, 17, 19, 23, 29, 31, 37];
function halton(i: number, b: number): number {
  let f = 1, r = 0;
  while (i > 0) { f /= b; r += f * (i % b); i = Math.floor(i / b); }
  return r;
}

/**
 * Compute the reachable platform workspace map of a parallel mechanism in the exact same
 * WorkspaceMap format (`{ h, samples, excluded, ranges, voxels, bounds, reach }`) as robot/workspace.ts.
 */
export function parallelWorkspaceMap(
  spec: ParallelMechanismSpec,
  options: ParallelWorkspaceOptions,
): WorkspaceMap {
  validateParallelMechanism(spec);
  if (!(Number.isSafeInteger(options.samples) && options.samples >= 1 && isFiniteNum(options.h) && options.h > 0)) {
    throw refusal('BAD_VALUES', `samples must be a positive safe integer and h must be finite and > 0 (samples ${options.samples}, h ${options.h})`);
  }
  const maxCond = options.maxConditionNumber ?? 100;
  if (!isFiniteNum(maxCond) || !(maxCond > 1)) {
    throw refusal('BAD_VALUES', `maxConditionNumber must be finite and > 1 (got ${maxCond})`);
  }
  if (options.mode !== undefined && options.mode !== 'actuator' && options.mode !== 'pose') {
    throw refusal('PARALLEL_INVALID_SPEC', `Unsupported parallel workspace mode '${String(options.mode)}'; expected 'actuator' or 'pose'`);
  }
  const mode = options.mode ?? (spec.kind === 'stewart-6dof' ? 'pose' : 'actuator');
  const shouldCheckInterference = options.checkInterference === true || (options.obstacles !== undefined && options.obstacles.length > 0);
  if (options.minClearanceMm !== undefined && (!isFiniteNum(options.minClearanceMm) || options.minClearanceMm < 0)) {
    throw refusal(isFiniteNum(options.minClearanceMm) ? 'PARALLEL_INVALID_SPEC' : 'PARALLEL_NON_FINITE', 'minClearanceMm must be a non-negative finite number');
  }
  // Pre-validate obstacles fail-closed before sampling so malformed obstacles are never swallowed as excluded samples.
  if (options.obstacles) {
    for (const obs of options.obstacles) obstacleToMesh(obs, 12);
  }

  // Reference center for reach calculation: centroid of base anchors.
  let cx = 0, cy = 0, cz = 0;
  for (const l of spec.legs) { cx += l.baseAnchor[0]; cy += l.baseAnchor[1]; cz += l.baseAnchor[2]; }
  const c0: Vec3 = [cx / spec.legs.length, cy / spec.legs.length, cz / spec.legs.length];

  const cells = new Map<string, WorkspaceVoxel>();
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  let excluded = 0;
  let reach = 0;
  const ranges: Record<string, [number, number]> = {};

  const recordSample = (solved: ParallelIkResult) => {
    if (!Number.isFinite(solved.singularity.conditionNumber) || solved.singularity.conditionNumber > maxCond) {
      excluded++;
      return;
    }
    if (shouldCheckInterference) {
      const check = checkParallelInterference(spec, solved, {
        obstacles: options.obstacles,
        minClearanceMm: options.minClearanceMm,
      });
      if (!check.clear) {
        excluded++;
        return;
      }
    }
    const [x, y, z] = solved.pose.position;
    const w = solved.singularity.manipulability;
    const ix = Math.floor(x / options.h);
    const iy = Math.floor(y / options.h);
    const iz = Math.floor(z / options.h);
    const key = `${ix},${iy},${iz}`;
    const cell = cells.get(key);
    if (cell) {
      cell.count++;
      if (w > cell.w) cell.w = w;
    } else {
      cells.set(key, {
        c: [(ix + 0.5) * options.h, (iy + 0.5) * options.h, (iz + 0.5) * options.h],
        count: 1,
        w,
      });
    }
    if (x < min[0]) min[0] = x; if (x > max[0]) max[0] = x;
    if (y < min[1]) min[1] = y; if (y > max[1]) max[1] = y;
    if (z < min[2]) min[2] = z; if (z > max[2]) max[2] = z;
    reach = Math.max(reach, Math.hypot(x - c0[0], y - c0[1], z - c0[2]));
  };

  if (mode === 'actuator') {
    for (const l of spec.legs) ranges[l.id] = [l.limit.min, l.limit.max];
    const dims = spec.legs.length;
    const q = new Array<number>(dims);
    for (let i = 1; i <= options.samples; i++) {
      for (let d = 0; d < dims; d++) {
        const l = spec.legs[d];
        q[d] = l.limit.min + halton(i, PRIMES[d]) * (l.limit.max - l.limit.min);
      }
      let fk: ParallelIkResult | null = null;
      try {
        fk = solveParallelFk(spec, q, { enforceLimits: true, enforceBranch: true });
      } catch {
        excluded++;
      }
      if (fk) recordSample(fk);
    }
  } else {
    // Pose-box sampling (fast constant-orientation translational workspace via exact IK).
    const nom = spec.nominalPose.position;
    let bMin: Vec3;
    let bMax: Vec3;
    if (options.poseBounds) {
      if (!isFiniteVec3(options.poseBounds.min) || !isFiniteVec3(options.poseBounds.max)) {
        throw refusal('PARALLEL_NON_FINITE', 'poseBounds.min and poseBounds.max must be finite [x, y, z] vectors');
      }
      for (let k = 0; k < 3; k++) {
        if (options.poseBounds.min[k] > options.poseBounds.max[k]) {
          throw refusal('BAD_VALUES', `poseBounds.min[${k}] > poseBounds.max[${k}]`);
        }
      }
      bMin = [...options.poseBounds.min];
      bMax = [...options.poseBounds.max];
    } else {
      // Auto-derive conservative search box around nominalPose from leg geometry.
      let span = 0;
      for (const l of spec.legs) {
        if (l.actuatorKind === 'prismatic') span = Math.max(span, l.limit.max - l.limit.min);
        else span = Math.max(span, (l.upperArmLengthMm ?? 0) + (l.forearmLengthMm ?? 0));
      }
      const half = Math.max(10, span);
      bMin = [nom[0] - half, nom[1] - half, spec.kind === 'five-bar-2dof' ? nom[2] : nom[2] - half];
      bMax = [nom[0] + half, nom[1] + half, spec.kind === 'five-bar-2dof' ? nom[2] : nom[2] + half];
    }
    const rot = options.poseBounds?.rotation ?? spec.nominalPose.rotation ?? [0, 0, 0];
    if (!isFiniteVec3(rot)) {
      throw refusal('PARALLEL_NON_FINITE', 'poseBounds.rotation must be finite');
    }
    ranges.x = [bMin[0], bMax[0]];
    ranges.y = [bMin[1], bMax[1]];
    ranges.z = [bMin[2], bMax[2]];

    // Use rotationMatrix check early via nominal pose; sample Halton in 3D (or 2D when z span is 0).
    parallelRotationMatrix(rot);
    for (let i = 1; i <= options.samples; i++) {
      const px = bMin[0] + halton(i, PRIMES[0]) * (bMax[0] - bMin[0]);
      const py = bMin[1] + halton(i, PRIMES[1]) * (bMax[1] - bMin[1]);
      const pz = bMin[2] + halton(i, PRIMES[2]) * (bMax[2] - bMin[2]);
      let ik: ParallelIkResult | null = null;
      try {
        ik = solveParallelIk(spec, { position: [px, py, pz], rotation: rot }, {
          enforceLimits: true,
          enforceBranch: true,
        });
      } catch {
        excluded++;
      }
      if (ik) recordSample(ik);
    }
  }

  const voxels = [...cells.values()].sort((a, b) => a.c[2] - b.c[2] || a.c[1] - b.c[1] || a.c[0] - b.c[0]);
  return {
    h: options.h,
    samples: options.samples,
    excluded,
    ranges,
    voxels,
    bounds: voxels.length ? { min, max } : null,
    reach,
  };
}
