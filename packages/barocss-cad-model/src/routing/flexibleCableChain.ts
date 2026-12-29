/**
 * 1D flexible cable / hose static sag solver (XPBD distance + Euler-Bernoulli bending +
 * obstacle contact push-out) with discrete osculating bend-radius violation detection and
 * swept-tube assembly clearance integration (#4937).
 */
import type { BodyResult } from '../engine/evaluate';
import { refusal } from '../engine/refusal';

export type CableVec3 = readonly [number, number, number];

export type FlexibleCableDiagnosticCode =
  | 'CABLE_INVALID_ANCHOR'
  | 'CABLE_LENGTH_TOO_SHORT'
  | 'CABLE_INVALID_PARAMETER'
  | 'CABLE_INVALID_OBSTACLE'
  | 'CABLE_SOLVER_NON_CONVERGENT'
  | 'CABLE_MIN_BEND_RADIUS_VIOLATION'
  | 'CABLE_CLEARANCE_INTERFERENCE'
  | 'CABLE_CLEARANCE_BELOW_MINIMUM'
  | 'CABLE_CLEARANCE_NO_SEGMENTS_CHECKED';

export interface FlexibleCableAnchor {
  readonly id?: string;
  /** World-space connector anchor position (mm). */
  readonly positionMm: CableVec3;
  /** Optional non-zero tangent direction along which the cable exits this anchor into the span. */
  readonly entryDirection?: CableVec3;
  /** Optional rigid strain-relief / connector boot length along entryDirection (mm, >= 0, default 0). */
  readonly clampLengthMm?: number;
}

export interface FlexibleCableAabbObstacle {
  readonly kind: 'aabb';
  readonly id: string;
  readonly partId?: string;
  readonly minMm: CableVec3;
  readonly maxMm: CableVec3;
}

export interface FlexibleCableSphereObstacle {
  readonly kind: 'sphere';
  readonly id: string;
  readonly partId?: string;
  readonly centerMm: CableVec3;
  readonly radiusMm: number;
}

export interface FlexibleCableCylinderObstacle {
  readonly kind: 'cylinder';
  readonly id: string;
  readonly partId?: string;
  readonly startMm: CableVec3;
  readonly endMm: CableVec3;
  readonly radiusMm: number;
}

export interface FlexibleCableMeshObstacle {
  readonly kind: 'mesh';
  readonly id: string;
  readonly partId?: string;
  /** Flat [x0, y0, z0, ...] vertex coordinates in mm. */
  readonly positionsMm: readonly number[] | Float32Array | Float64Array;
  /** Flat triangle vertex indices (length must be a positive multiple of 3). */
  readonly indices: readonly number[] | Uint16Array | Uint32Array;
}

export type FlexibleCableObstacleProxy =
  | FlexibleCableAabbObstacle
  | FlexibleCableSphereObstacle
  | FlexibleCableCylinderObstacle
  | FlexibleCableMeshObstacle;

export interface FlexibleCableChainInput {
  readonly id?: string;
  readonly start: FlexibleCableAnchor;
  readonly end: FlexibleCableAnchor;
  /** Unstretched cable/hose centerline length between anchors (mm). Must be >= anchor distance. */
  readonly lengthMm: number;
  /** Linear mass density in kg/m (> 0). Can be provided as `linearDensityGPerM` instead. */
  readonly linearDensityKgPerM?: number;
  /** Convenience alias for linear mass density in g/m (> 0). */
  readonly linearDensityGPerM?: number;
  /** Flexural bending stiffness EI in N·m² (>= 0; 0 = ideal flexible catenary). Defaults to 0. */
  readonly bendingStiffness?: number;
  /** Minimum allowable centerline bend radius (mm, > 0). */
  readonly minBendRadiusMm: number;
  /** Outer physical radius of the cable/hose cross-section (mm, >= 0, default 0). */
  readonly radiusMm?: number;
  /** Gravity acceleration vector in m/s² (default [0, 0, -9.80665]). */
  readonly gravityMps2?: CableVec3;
  /** Number of discrete segments (>= 2; default auto-selected deterministically from length/span). */
  readonly segmentCount?: number;
  /** Surrounding solid obstacle proxies for contact push-out during sag solving. */
  readonly obstacles?: readonly FlexibleCableObstacleProxy[];
  /** Extra standoff margin applied during obstacle push-out (mm, >= 0, default 0). */
  readonly contactMarginMm?: number;
  /** Maximum solver iterations (default 2400). */
  readonly maxIterations?: number;
  /** Static equilibrium displacement tolerance per iteration (mm, default 1e-3). */
  readonly positionToleranceMm?: number;
  /** Maximum allowed segment-length constraint error (mm, default 2e-2). */
  readonly lengthToleranceMm?: number;
}

export interface FlexibleCableSegment {
  readonly index: number;
  readonly startMm: CableVec3;
  readonly endMm: CableVec3;
  readonly lengthMm: number;
  readonly restLengthMm: number;
  readonly strain: number;
  readonly arcStartMm: number;
  readonly arcEndMm: number;
}

export interface FlexibleCableBendViolation {
  readonly code: 'CABLE_MIN_BEND_RADIUS_VIOLATION';
  readonly nodeIndex: number;
  readonly positionMm: CableVec3;
  readonly arcLengthMm: number;
  readonly actualRadiusMm: number;
  readonly minBendRadiusMm: number;
  readonly deficitMm: number;
  readonly bendAngleDeg: number;
}

export interface FlexibleCableObstacleContact {
  readonly obstacleId: string;
  readonly partId?: string;
  readonly nodeIndex: number;
  readonly cablePointMm: CableVec3;
  readonly obstaclePointMm: CableVec3;
  readonly normalMm: CableVec3;
  readonly pushOutMm: number;
}

export interface FlexibleCableConvergenceInfo {
  readonly converged: boolean;
  readonly iterations: number;
  readonly maxIterations: number;
  readonly maxStepDisplacementMm: number;
  readonly maxDistanceResidualMm: number;
  readonly totalLengthErrorMm: number;
  readonly maxObstaclePenetrationMm: number;
  readonly dtSec: number;
}

export interface FlexibleCableMetrics {
  readonly anchorDistanceMm: number;
  readonly targetLengthMm: number;
  readonly solvedLengthMm: number;
  readonly slackMm: number;
  readonly maxSagMm: number;
  readonly lowestPointMm: CableVec3;
  readonly minObservedBendRadiusMm: number;
  readonly bendViolationCount: number;
  readonly obstacleContactCount: number;
  readonly boundsMm: { readonly min: CableVec3; readonly max: CableVec3 };
}

export interface FlexibleCableChainResult {
  readonly id: string;
  readonly radiusMm: number;
  readonly minBendRadiusMm: number;
  readonly linearDensityKgPerM: number;
  readonly bendingStiffness: number;
  readonly gravityMps2: CableVec3;
  readonly segmentCount: number;
  readonly nodesMm: readonly CableVec3[];
  readonly segments: readonly FlexibleCableSegment[];
  readonly bendRadiusViolations: readonly FlexibleCableBendViolation[];
  readonly obstacleContacts: readonly FlexibleCableObstacleContact[];
  readonly convergence: FlexibleCableConvergenceInfo;
  readonly metrics: FlexibleCableMetrics;
}

export interface FlexibleCableClearanceOptions {
  /** Minimum required surface-to-surface clearance (mm, >= 0, default 0). */
  readonly minClearanceMm?: number;
  /** Optional explicit arc-length exclusion zone from each anchor (mm, >= 0, default 0). */
  readonly excludeAnchorZoneMm?: number;
  /** Optional explicit segment indices to exclude from clearance checks (always recorded in report). */
  readonly excludedSegmentIndices?: readonly number[];
  /** Optional obstacle IDs to exclude from clearance checks (always recorded in report). */
  readonly excludeObstacleIds?: readonly string[];
  /** Optional override for cable outer radius (mm, defaults to solved cable.radiusMm). */
  readonly cableRadiusMm?: number;
}

export interface FlexibleCableExcludedSegment {
  readonly segmentIndex: number;
  readonly arcStartMm: number;
  readonly arcEndMm: number;
  readonly reason: 'anchor_zone' | 'explicit_segment_exclusion';
}

export interface FlexibleCableExcludedObstacle {
  readonly obstacleId: string;
  readonly partId?: string;
  readonly reason: 'explicit_obstacle_exclusion';
}

export interface FlexibleCableObstacleClearanceResult {
  readonly obstacleId: string;
  readonly partId?: string;
  readonly obstacleKind: FlexibleCableObstacleProxy['kind'];
  readonly status: 'pass' | 'below_minimum' | 'interference';
  readonly code?: 'CABLE_CLEARANCE_INTERFERENCE' | 'CABLE_CLEARANCE_BELOW_MINIMUM';
  readonly segmentIndex: number;
  readonly centerlineDistanceMm: number;
  /** Signed surface-to-surface clearance = centerlineDistanceMm - cableRadiusMm (< 0 means penetration). */
  readonly clearanceMm: number;
  readonly penetrationMm: number;
  readonly closestCablePointMm: CableVec3;
  readonly closestObstaclePointMm: CableVec3;
}

export interface FlexibleCableClearanceReport {
  readonly cableId: string;
  readonly cableRadiusMm: number;
  readonly minClearanceRequiredMm: number;
  readonly passed: boolean;
  readonly checkedSegmentCount: number;
  readonly totalSegmentCount: number;
  readonly checkedObstacleCount: number;
  readonly minClearanceMm: number | null;
  readonly minClearanceObstacleId: string | null;
  readonly minClearanceSegmentIndex: number | null;
  readonly closestCablePointMm: CableVec3 | null;
  readonly closestObstaclePointMm: CableVec3 | null;
  readonly interferingPairs: readonly FlexibleCableObstacleClearanceResult[];
  readonly belowMinimumPairs: readonly FlexibleCableObstacleClearanceResult[];
  readonly obstacleResults: readonly FlexibleCableObstacleClearanceResult[];
  readonly excludedSegments: readonly FlexibleCableExcludedSegment[];
  readonly excludedObstacles: readonly FlexibleCableExcludedObstacle[];
}

export interface FlexibleCableRouteEvaluation {
  readonly cable: FlexibleCableChainResult;
  readonly clearance: FlexibleCableClearanceReport;
  readonly ok: boolean;
  readonly violationCodes: readonly FlexibleCableDiagnosticCode[];
}

const DEFAULT_GRAVITY_MPS2: CableVec3 = [0, 0, -9.80665];
const EPS = 1e-12;
const SUB_ITERS = 8;

interface PreparedAabb {
  readonly kind: 'aabb';
  readonly id: string;
  readonly partId?: string;
  readonly minX: number; readonly minY: number; readonly minZ: number;
  readonly maxX: number; readonly maxY: number; readonly maxZ: number;
}

interface PreparedSphere {
  readonly kind: 'sphere';
  readonly id: string;
  readonly partId?: string;
  readonly cx: number; readonly cy: number; readonly cz: number;
  readonly r: number;
  readonly minX: number; readonly minY: number; readonly minZ: number;
  readonly maxX: number; readonly maxY: number; readonly maxZ: number;
}

interface PreparedCylinder {
  readonly kind: 'cylinder';
  readonly id: string;
  readonly partId?: string;
  readonly sx: number; readonly sy: number; readonly sz: number;
  readonly ux: number; readonly uy: number; readonly uz: number;
  readonly h: number;
  readonly r: number;
  readonly minX: number; readonly minY: number; readonly minZ: number;
  readonly maxX: number; readonly maxY: number; readonly maxZ: number;
}

interface PreparedMesh {
  readonly kind: 'mesh';
  readonly id: string;
  readonly partId?: string;
  readonly positions: Float64Array;
  readonly indices: Uint32Array;
  readonly triCount: number;
  readonly triBounds: Float64Array; // 6 floats per tri: minX, minY, minZ, maxX, maxY, maxZ
  readonly minX: number; readonly minY: number; readonly minZ: number;
  readonly maxX: number; readonly maxY: number; readonly maxZ: number;
}

type PreparedObstacle = PreparedAabb | PreparedSphere | PreparedCylinder | PreparedMesh;

interface ClosestQuery {
  /** Signed distance from point/segment to obstacle surface (< 0 means inside). */
  readonly signedDist: number;
  readonly segT: number;
  readonly px: number; readonly py: number; readonly pz: number;
  readonly qx: number; readonly qy: number; readonly qz: number;
  readonly nx: number; readonly ny: number; readonly nz: number;
}

function cleanZero(v: number): number {
  return Object.is(v, -0) || Math.abs(v) < 1e-15 ? 0 : v;
}

function assertFiniteNumber(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw refusal('CABLE_INVALID_PARAMETER', `${label} must be a finite number (got ${String(value)}).`);
  }
  return value;
}

function assertFiniteVec3(
  value: unknown,
  label: string,
  code: 'CABLE_INVALID_ANCHOR' | 'CABLE_INVALID_PARAMETER' | 'CABLE_INVALID_OBSTACLE',
): [number, number, number] {
  if (
    !Array.isArray(value)
    || value.length !== 3
    || typeof value[0] !== 'number' || !Number.isFinite(value[0])
    || typeof value[1] !== 'number' || !Number.isFinite(value[1])
    || typeof value[2] !== 'number' || !Number.isFinite(value[2])
  ) {
    throw refusal(code, `${label} must be a finite [x, y, z] vector.`);
  }
  return [value[0], value[1], value[2]];
}

function normalizeUnitVec3(
  value: unknown,
  label: string,
  code: 'CABLE_INVALID_ANCHOR' | 'CABLE_INVALID_PARAMETER' | 'CABLE_INVALID_OBSTACLE',
): [number, number, number] {
  const [x, y, z] = assertFiniteVec3(value, label, code);
  const len = Math.hypot(x, y, z);
  if (!(len > 1e-9)) {
    throw refusal(code, `${label} must have non-zero magnitude.`);
  }
  return [x / len, y / len, z / len];
}

function prepareObstacles(obstacles: readonly FlexibleCableObstacleProxy[] | undefined): PreparedObstacle[] {
  if (!obstacles || obstacles.length === 0) return [];
  const prepared: PreparedObstacle[] = [];
  const seenIds = new Set<string>();
  for (let idx = 0; idx < obstacles.length; idx++) {
    const obs = obstacles[idx];
    if (!obs || typeof obs !== 'object') {
      throw refusal('CABLE_INVALID_OBSTACLE', `obstacles[${idx}] must be an object.`);
    }
    if (typeof obs.id !== 'string' || !obs.id.trim()) {
      throw refusal('CABLE_INVALID_OBSTACLE', `obstacles[${idx}].id must be a non-empty string.`);
    }
    if (seenIds.has(obs.id)) {
      throw refusal('CABLE_INVALID_OBSTACLE', `Duplicate obstacle id "${obs.id}".`);
    }
    seenIds.add(obs.id);

    if (obs.kind === 'aabb') {
      const [minX, minY, minZ] = assertFiniteVec3(obs.minMm, `obstacles[${idx}].minMm`, 'CABLE_INVALID_OBSTACLE');
      const [maxX, maxY, maxZ] = assertFiniteVec3(obs.maxMm, `obstacles[${idx}].maxMm`, 'CABLE_INVALID_OBSTACLE');
      if (minX > maxX || minY > maxY || minZ > maxZ) {
        throw refusal('CABLE_INVALID_OBSTACLE', `AABB obstacle "${obs.id}" has minMm > maxMm.`);
      }
      prepared.push({ kind: 'aabb', id: obs.id, partId: obs.partId, minX, minY, minZ, maxX, maxY, maxZ });
    } else if (obs.kind === 'sphere') {
      const [cx, cy, cz] = assertFiniteVec3(obs.centerMm, `obstacles[${idx}].centerMm`, 'CABLE_INVALID_OBSTACLE');
      if (typeof obs.radiusMm !== 'number' || !Number.isFinite(obs.radiusMm) || obs.radiusMm <= 0) {
        throw refusal('CABLE_INVALID_OBSTACLE', `Sphere obstacle "${obs.id}" radiusMm must be finite and > 0.`);
      }
      const r = obs.radiusMm;
      prepared.push({
        kind: 'sphere', id: obs.id, partId: obs.partId, cx, cy, cz, r,
        minX: cx - r, minY: cy - r, minZ: cz - r, maxX: cx + r, maxY: cy + r, maxZ: cz + r,
      });
    } else if (obs.kind === 'cylinder') {
      const [sx, sy, sz] = assertFiniteVec3(obs.startMm, `obstacles[${idx}].startMm`, 'CABLE_INVALID_OBSTACLE');
      const [ex, ey, ez] = assertFiniteVec3(obs.endMm, `obstacles[${idx}].endMm`, 'CABLE_INVALID_OBSTACLE');
      const dx = ex - sx, dy = ey - sy, dz = ez - sz;
      const h = Math.hypot(dx, dy, dz);
      if (!(h > 1e-9)) {
        throw refusal('CABLE_INVALID_OBSTACLE', `Cylinder obstacle "${obs.id}" startMm and endMm must be distinct.`);
      }
      if (typeof obs.radiusMm !== 'number' || !Number.isFinite(obs.radiusMm) || obs.radiusMm <= 0) {
        throw refusal('CABLE_INVALID_OBSTACLE', `Cylinder obstacle "${obs.id}" radiusMm must be finite and > 0.`);
      }
      const r = obs.radiusMm;
      prepared.push({
        kind: 'cylinder',
        id: obs.id,
        partId: obs.partId,
        sx, sy, sz,
        ux: dx / h, uy: dy / h, uz: dz / h,
        h,
        r,
        minX: Math.min(sx, ex) - r,
        minY: Math.min(sy, ey) - r,
        minZ: Math.min(sz, ez) - r,
        maxX: Math.max(sx, ex) + r,
        maxY: Math.max(sy, ey) + r,
        maxZ: Math.max(sz, ez) + r,
      });
    } else if (obs.kind === 'mesh') {
      const rawPos = obs.positionsMm;
      const rawIdx = obs.indices;
      if (!rawPos || rawPos.length < 9 || rawPos.length % 3 !== 0) {
        throw refusal('CABLE_INVALID_OBSTACLE', `Mesh obstacle "${obs.id}" positionsMm must have length >= 9 and multiple of 3.`);
      }
      if (!rawIdx || rawIdx.length < 3 || rawIdx.length % 3 !== 0) {
        throw refusal('CABLE_INVALID_OBSTACLE', `Mesh obstacle "${obs.id}" indices must have length >= 3 and multiple of 3.`);
      }
      const positions = new Float64Array(rawPos.length);
      let minX = Infinity, minY = Infinity, minZ = Infinity;
      let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
      for (let i = 0; i < rawPos.length; i++) {
        const v = rawPos[i];
        if (typeof v !== 'number' || !Number.isFinite(v)) {
          throw refusal('CABLE_INVALID_OBSTACLE', `Mesh obstacle "${obs.id}" contains non-finite vertex coordinate.`);
        }
        positions[i] = v;
      }
      const vertCount = positions.length / 3;
      const triCount = rawIdx.length / 3;
      const indices = new Uint32Array(rawIdx.length);
      const triBounds = new Float64Array(triCount * 6);
      for (let t = 0; t < triCount; t++) {
        const i0 = rawIdx[t * 3];
        const i1 = rawIdx[t * 3 + 1];
        const i2 = rawIdx[t * 3 + 2];
        if (
          !Number.isInteger(i0) || i0 < 0 || i0 >= vertCount
          || !Number.isInteger(i1) || i1 < 0 || i1 >= vertCount
          || !Number.isInteger(i2) || i2 < 0 || i2 >= vertCount
        ) {
          throw refusal('CABLE_INVALID_OBSTACLE', `Mesh obstacle "${obs.id}" triangle ${t} has out-of-range vertex index.`);
        }
        indices[t * 3] = i0;
        indices[t * 3 + 1] = i1;
        indices[t * 3 + 2] = i2;
        const ax = positions[i0 * 3], ay = positions[i0 * 3 + 1], az = positions[i0 * 3 + 2];
        const bx = positions[i1 * 3], by = positions[i1 * 3 + 1], bz = positions[i1 * 3 + 2];
        const cx = positions[i2 * 3], cy = positions[i2 * 3 + 1], cz = positions[i2 * 3 + 2];
        const tMinX = Math.min(ax, bx, cx), tMinY = Math.min(ay, by, cy), tMinZ = Math.min(az, bz, cz);
        const tMaxX = Math.max(ax, bx, cx), tMaxY = Math.max(ay, by, cy), tMaxZ = Math.max(az, bz, cz);
        triBounds[t * 6] = tMinX;
        triBounds[t * 6 + 1] = tMinY;
        triBounds[t * 6 + 2] = tMinZ;
        triBounds[t * 6 + 3] = tMaxX;
        triBounds[t * 6 + 4] = tMaxY;
        triBounds[t * 6 + 5] = tMaxZ;
        if (tMinX < minX) minX = tMinX;
        if (tMinY < minY) minY = tMinY;
        if (tMinZ < minZ) minZ = tMinZ;
        if (tMaxX > maxX) maxX = tMaxX;
        if (tMaxY > maxY) maxY = tMaxY;
        if (tMaxZ > maxZ) maxZ = tMaxZ;
      }
      prepared.push({
        kind: 'mesh',
        id: obs.id,
        partId: obs.partId,
        positions,
        indices,
        triCount,
        triBounds,
        minX, minY, minZ, maxX, maxY, maxZ,
      });
    } else {
      throw refusal('CABLE_INVALID_OBSTACLE', `Unsupported obstacle kind "${String((obs as { kind?: unknown }).kind)}".`);
    }
  }
  return prepared;
}

// ============================================================================
// Exact 3D Primitive Distance & Closest-Point Kernels
// ============================================================================

function closestPointOnSegment(
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  px: number, py: number, pz: number,
): { t: number; qx: number; qy: number; qz: number } {
  const dx = bx - ax, dy = by - ay, dz = bz - az;
  const denom = dx * dx + dy * dy + dz * dz;
  if (denom <= EPS) return { t: 0, qx: ax, qy: ay, qz: az };
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy + (pz - az) * dz) / denom));
  return { t, qx: ax + t * dx, qy: ay + t * dy, qz: az + t * dz };
}

function segmentToSegmentClosest(
  p1x: number, p1y: number, p1z: number,
  q1x: number, q1y: number, q1z: number,
  p2x: number, p2y: number, p2z: number,
  q2x: number, q2y: number, q2z: number,
): { s: number; t: number; c1x: number; c1y: number; c1z: number; c2x: number; c2y: number; c2z: number; distSq: number } {
  const d1x = q1x - p1x, d1y = q1y - p1y, d1z = q1z - p1z;
  const d2x = q2x - p2x, d2y = q2y - p2y, d2z = q2z - p2z;
  const rx = p1x - p2x, ry = p1y - p2y, rz = p1z - p2z;
  const a = d1x * d1x + d1y * d1y + d1z * d1z;
  const e = d2x * d2x + d2y * d2y + d2z * d2z;
  const f = d2x * rx + d2y * ry + d2z * rz;
  let s = 0, t = 0;

  if (a <= EPS && e <= EPS) {
    return { s: 0, t: 0, c1x: p1x, c1y: p1y, c1z: p1z, c2x: p2x, c2y: p2y, c2z: p2z, distSq: rx * rx + ry * ry + rz * rz };
  }
  if (a <= EPS) {
    t = Math.max(0, Math.min(1, f / e));
  } else {
    const c = d1x * rx + d1y * ry + d1z * rz;
    if (e <= EPS) {
      s = Math.max(0, Math.min(1, -c / a));
    } else {
      const b = d1x * d2x + d1y * d2y + d1z * d2z;
      const denom = a * e - b * b;
      s = denom > EPS ? Math.max(0, Math.min(1, (b * f - c * e) / denom)) : 0;
      t = (b * s + f) / e;
      if (t < 0) {
        t = 0;
        s = Math.max(0, Math.min(1, -c / a));
      } else if (t > 1) {
        t = 1;
        s = Math.max(0, Math.min(1, (b - c) / a));
      }
    }
  }
  const c1x = p1x + d1x * s, c1y = p1y + d1y * s, c1z = p1z + d1z * s;
  const c2x = p2x + d2x * t, c2y = p2y + d2y * t, c2z = p2z + d2z * t;
  const ux = c1x - c2x, uy = c1y - c2y, uz = c1z - c2z;
  return { s, t, c1x, c1y, c1z, c2x, c2y, c2z, distSq: ux * ux + uy * uy + uz * uz };
}

function closestPointOnTriangle(
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
  px: number, py: number, pz: number,
): { qx: number; qy: number; qz: number; distSq: number } {
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const acx = cx - ax, acy = cy - ay, acz = cz - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;

  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) {
    const dx = px - ax, dy = py - ay, dz = pz - az;
    return { qx: ax, qy: ay, qz: az, distSq: dx * dx + dy * dy + dz * dz };
  }

  const bpx = px - bx, bpy = py - by, bpz = pz - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) {
    return { qx: bx, qy: by, qz: bz, distSq: bpx * bpx + bpy * bpy + bpz * bpz };
  }

  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    const qx = ax + v * abx, qy = ay + v * aby, qz = az + v * abz;
    const dx = px - qx, dy = py - qy, dz = pz - qz;
    return { qx, qy, qz, distSq: dx * dx + dy * dy + dz * dz };
  }

  const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) {
    return { qx: cx, qy: cy, qz: cz, distSq: cpx * cpx + cpy * cpy + cpz * cpz };
  }

  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    const qx = ax + w * acx, qy = ay + w * acy, qz = az + w * acz;
    const dx = px - qx, dy = py - qy, dz = pz - qz;
    return { qx, qy, qz, distSq: dx * dx + dy * dy + dz * dz };
  }

  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && (d4 - d3) >= 0 && (d5 - d6) >= 0) {
    const w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
    const qx = bx + w * (cx - bx), qy = by + w * (cy - by), qz = bz + w * (cz - bz);
    const dx = px - qx, dy = py - qy, dz = pz - qz;
    return { qx, qy, qz, distSq: dx * dx + dy * dy + dz * dz };
  }

  const denom = 1 / (va + vb + vc);
  const v = vb * denom;
  const w = vc * denom;
  const qx = ax + abx * v + acx * w;
  const qy = ay + aby * v + acy * w;
  const qz = az + abz * v + acz * w;
  const dx = px - qx, dy = py - qy, dz = pz - qz;
  return { qx, qy, qz, distSq: dx * dx + dy * dy + dz * dz };
}

function pointToAabbSigned(px: number, py: number, pz: number, box: PreparedAabb): ClosestQuery {
  const qx = Math.max(box.minX, Math.min(box.maxX, px));
  const qy = Math.max(box.minY, Math.min(box.maxY, py));
  const qz = Math.max(box.minZ, Math.min(box.maxZ, pz));
  const dx = px - qx, dy = py - qy, dz = pz - qz;
  const dist = Math.hypot(dx, dy, dz);
  if (dist > 0) {
    return { signedDist: dist, segT: 0, px, py, pz, qx, qy, qz, nx: dx / dist, ny: dy / dist, nz: dz / dist };
  }
  // Strictly inside or on surface: push out along nearest face.
  const dMinX = px - box.minX, dMaxX = box.maxX - px;
  const dMinY = py - box.minY, dMaxY = box.maxY - py;
  const dMinZ = pz - box.minZ, dMaxZ = box.maxZ - pz;
  let best = dMinX, nx = -1, ny = 0, nz = 0, sx = box.minX, sy = py, sz = pz;
  if (dMaxX < best) { best = dMaxX; nx = 1; ny = 0; nz = 0; sx = box.maxX; sy = py; sz = pz; }
  if (dMinY < best) { best = dMinY; nx = 0; ny = -1; nz = 0; sx = px; sy = box.minY; sz = pz; }
  if (dMaxY < best) { best = dMaxY; nx = 0; ny = 1; nz = 0; sx = px; sy = box.maxY; sz = pz; }
  if (dMinZ < best) { best = dMinZ; nx = 0; ny = 0; nz = -1; sx = px; sy = py; sz = box.minZ; }
  if (dMaxZ < best) { best = dMaxZ; nx = 0; ny = 0; nz = 1; sx = px; sy = py; sz = box.maxZ; }
  return { signedDist: -best, segT: 0, px, py, pz, qx: sx, qy: sy, qz: sz, nx, ny, nz };
}

function segmentIntersectsAabbRange(
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  box: PreparedAabb,
): { hit: boolean; tEnter: number; tExit: number } {
  const dx = bx - ax, dy = by - ay, dz = bz - az;
  let tMin = 0, tMax = 1;
  const axes: readonly [number, number, number, number][] = [
    [ax, dx, box.minX, box.maxX],
    [ay, dy, box.minY, box.maxY],
    [az, dz, box.minZ, box.maxZ],
  ];
  for (const [o, d, lo, hi] of axes) {
    if (Math.abs(d) <= EPS) {
      if (o < lo || o > hi) return { hit: false, tEnter: 1, tExit: 0 };
    } else {
      let t1 = (lo - o) / d;
      let t2 = (hi - o) / d;
      if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
      tMin = Math.max(tMin, t1);
      tMax = Math.min(tMax, t2);
      if (tMin > tMax) return { hit: false, tEnter: 1, tExit: 0 };
    }
  }
  return { hit: true, tEnter: tMin, tExit: tMax };
}

function segmentToAabbSigned(
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  box: PreparedAabb,
): ClosestQuery {
  const inter = segmentIntersectsAabbRange(ax, ay, az, bx, by, bz, box);
  if (inter.hit) {
    // Evaluate interior depth at tEnter, midpoint, and tExit to find deepest penetration cleanly.
    let best: ClosestQuery | null = null;
    const samples = [inter.tEnter, 0.5 * (inter.tEnter + inter.tExit), inter.tExit];
    for (const t of samples) {
      const px = ax + (bx - ax) * t;
      const py = ay + (by - ay) * t;
      const pz = az + (bz - az) * t;
      const q = pointToAabbSigned(px, py, pz, box);
      if (!best || q.signedDist < best.signedDist) {
        best = { ...q, segT: t };
      }
    }
    return best!;
  }

  // Strictly disjoint: minimum distance is achieved at segment endpoints or against one of the 12 AABB edges.
  let best = pointToAabbSigned(ax, ay, az, box);
  const bEnd = pointToAabbSigned(bx, by, bz, box);
  if (bEnd.signedDist < best.signedDist) best = { ...bEnd, segT: 1 };

  const x0 = box.minX, x1 = box.maxX;
  const y0 = box.minY, y1 = box.maxY;
  const z0 = box.minZ, z1 = box.maxZ;
  const edges: readonly [number, number, number, number, number, number][] = [
    [x0, y0, z0, x1, y0, z0], [x0, y1, z0, x1, y1, z0], [x0, y0, z1, x1, y0, z1], [x0, y1, z1, x1, y1, z1],
    [x0, y0, z0, x0, y1, z0], [x1, y0, z0, x1, y1, z0], [x0, y0, z1, x0, y1, z1], [x1, y0, z1, x1, y1, z1],
    [x0, y0, z0, x0, y0, z1], [x1, y0, z0, x1, y0, z1], [x0, y1, z0, x0, y1, z1], [x1, y1, z0, x1, y1, z1],
  ];
  let bestDistSq = best.signedDist * best.signedDist;
  for (const [e0x, e0y, e0z, e1x, e1y, e1z] of edges) {
    const res = segmentToSegmentClosest(ax, ay, az, bx, by, bz, e0x, e0y, e0z, e1x, e1y, e1z);
    if (res.distSq < bestDistSq) {
      bestDistSq = res.distSq;
      const d = Math.sqrt(res.distSq);
      const nx = d > EPS ? (res.c1x - res.c2x) / d : 0;
      const ny = d > EPS ? (res.c1y - res.c2y) / d : 0;
      const nz = d > EPS ? (res.c1z - res.c2z) / d : 1;
      best = {
        signedDist: d,
        segT: res.s,
        px: res.c1x, py: res.c1y, pz: res.c1z,
        qx: res.c2x, qy: res.c2y, qz: res.c2z,
        nx, ny, nz,
      };
    }
  }
  return best;
}

function pointToSphereSigned(px: number, py: number, pz: number, sph: PreparedSphere): ClosestQuery {
  const dx = px - sph.cx, dy = py - sph.cy, dz = pz - sph.cz;
  const dist = Math.hypot(dx, dy, dz);
  if (dist <= EPS) {
    return {
      signedDist: -sph.r,
      segT: 0,
      px, py, pz,
      qx: sph.cx, qy: sph.cy, qz: sph.cz + sph.r,
      nx: 0, ny: 0, nz: 1,
    };
  }
  const nx = dx / dist, ny = dy / dist, nz = dz / dist;
  return {
    signedDist: dist - sph.r,
    segT: 0,
    px, py, pz,
    qx: sph.cx + nx * sph.r,
    qy: sph.cy + ny * sph.r,
    qz: sph.cz + nz * sph.r,
    nx, ny, nz,
  };
}

function segmentToSphereSigned(
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  sph: PreparedSphere,
): ClosestQuery {
  const cp = closestPointOnSegment(ax, ay, az, bx, by, bz, sph.cx, sph.cy, sph.cz);
  const q = pointToSphereSigned(cp.qx, cp.qy, cp.qz, sph);
  return { ...q, segT: cp.t };
}

function pointToCylinderSigned(px: number, py: number, pz: number, cyl: PreparedCylinder): ClosestQuery {
  const rx = px - cyl.sx, ry = py - cyl.sy, rz = pz - cyl.sz;
  const z = rx * cyl.ux + ry * cyl.uy + rz * cyl.uz;
  const radX = rx - z * cyl.ux;
  const radY = ry - z * cyl.uy;
  const radZ = rz - z * cyl.uz;
  const r = Math.hypot(radX, radY, radZ);

  const clampedZ = Math.max(0, Math.min(cyl.h, z));
  const clampedR = Math.min(cyl.r, r);
  const outZ = z - clampedZ;
  const outR = Math.max(0, r - cyl.r);

  if (outR > 0 || Math.abs(outZ) > 0) {
    // Point is outside capped cylinder.
    let qx: number, qy: number, qz: number;
    if (r > EPS) {
      const scale = clampedR / r;
      qx = cyl.sx + clampedZ * cyl.ux + radX * scale;
      qy = cyl.sy + clampedZ * cyl.uy + radY * scale;
      qz = cyl.sz + clampedZ * cyl.uz + radZ * scale;
    } else {
      qx = cyl.sx + clampedZ * cyl.ux;
      qy = cyl.sy + clampedZ * cyl.uy;
      qz = cyl.sz + clampedZ * cyl.uz;
    }
    const dx = px - qx, dy = py - qy, dz = pz - qz;
    const d = Math.hypot(dx, dy, dz);
    return {
      signedDist: d,
      segT: 0,
      px, py, pz,
      qx, qy, qz,
      nx: d > EPS ? dx / d : cyl.ux,
      ny: d > EPS ? dy / d : cyl.uy,
      nz: d > EPS ? dz / d : cyl.uz,
    };
  }

  // Strictly inside capped cylinder: choose nearest boundary (barrel vs bottom cap vs top cap).
  const dRad = cyl.r - r;
  const dBot = z;
  const dTop = cyl.h - z;
  if (dRad <= dBot && dRad <= dTop) {
    let nx: number, ny: number, nz: number;
    if (r > EPS) {
      nx = radX / r; ny = radY / r; nz = radZ / r;
    } else {
      // Deterministic unit normal perpendicular to axis when on axis centerline.
      const refX = Math.abs(cyl.ux) < 0.8 ? 1 : 0;
      const refY = Math.abs(cyl.ux) < 0.8 ? 0 : 1;
      const cx = cyl.uy * 0 - cyl.uz * refY;
      const cy = cyl.uz * refX - cyl.ux * 0;
      const cz = cyl.ux * refY - cyl.uy * refX;
      const cl = Math.hypot(cx, cy, cz) || 1;
      nx = cx / cl; ny = cy / cl; nz = cz / cl;
    }
    return {
      signedDist: -dRad,
      segT: 0,
      px, py, pz,
      qx: cyl.sx + z * cyl.ux + nx * cyl.r,
      qy: cyl.sy + z * cyl.uy + ny * cyl.r,
      qz: cyl.sz + z * cyl.uz + nz * cyl.r,
      nx, ny, nz,
    };
  }
  if (dBot <= dTop) {
    return {
      signedDist: -dBot,
      segT: 0,
      px, py, pz,
      qx: cyl.sx + radX,
      qy: cyl.sy + radY,
      qz: cyl.sz + radZ,
      nx: -cyl.ux, ny: -cyl.uy, nz: -cyl.uz,
    };
  }
  return {
    signedDist: -dTop,
    segT: 0,
    px, py, pz,
    qx: cyl.sx + cyl.h * cyl.ux + radX,
    qy: cyl.sy + cyl.h * cyl.uy + radY,
    qz: cyl.sz + cyl.h * cyl.uz + radZ,
    nx: cyl.ux, ny: cyl.uy, nz: cyl.uz,
  };
}

function segmentToCylinderSigned(
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cyl: PreparedCylinder,
): ClosestQuery {
  const evalAt = (t: number): ClosestQuery => {
    const px = ax + (bx - ax) * t;
    const py = ay + (by - ay) * t;
    const pz = az + (bz - az) * t;
    const q = pointToCylinderSigned(px, py, pz, cyl);
    return { ...q, segT: t };
  };

  // Golden-section search on convex/unimodal signed distance along segment, seeded with key analytic candidates.
  const phi = 0.6180339887498949;
  let lo = 0, hi = 1;
  let t1 = hi - phi * (hi - lo);
  let t2 = lo + phi * (hi - lo);
  let f1 = evalAt(t1);
  let f2 = evalAt(t2);
  let best = evalAt(0);
  const endQ = evalAt(1);
  if (endQ.signedDist < best.signedDist) best = endQ;
  if (f1.signedDist < best.signedDist) best = f1;
  if (f2.signedDist < best.signedDist) best = f2;

  // Also check exact closest point to cylinder axis segment.
  const axisClose = segmentToSegmentClosest(
    ax, ay, az, bx, by, bz,
    cyl.sx, cyl.sy, cyl.sz,
    cyl.sx + cyl.ux * cyl.h, cyl.sy + cyl.uy * cyl.h, cyl.sz + cyl.uz * cyl.h,
  );
  const axisQ = evalAt(axisClose.s);
  if (axisQ.signedDist < best.signedDist) best = axisQ;

  for (let k = 0; k < 28; k++) {
    if (f1.signedDist < f2.signedDist) {
      hi = t2;
      t2 = t1;
      f2 = f1;
      t1 = hi - phi * (hi - lo);
      f1 = evalAt(t1);
      if (f1.signedDist < best.signedDist) best = f1;
    } else {
      lo = t1;
      t1 = t2;
      f1 = f2;
      t2 = lo + phi * (hi - lo);
      f2 = evalAt(t2);
      if (f2.signedDist < best.signedDist) best = f2;
    }
  }
  return best;
}

function segmentTriangleIntersect(
  ox: number, oy: number, oz: number,
  dx: number, dy: number, dz: number,
  v0x: number, v0y: number, v0z: number,
  v1x: number, v1y: number, v1z: number,
  v2x: number, v2y: number, v2z: number,
): number | null {
  const e1x = v1x - v0x, e1y = v1y - v0y, e1z = v1z - v0z;
  const e2x = v2x - v0x, e2y = v2y - v0y, e2z = v2z - v0z;
  const hx = dy * e2z - dz * e2y;
  const hy = dz * e2x - dx * e2z;
  const hz = dx * e2y - dy * e2x;
  const det = e1x * hx + e1y * hy + e1z * hz;
  if (Math.abs(det) <= EPS) return null;
  const invDet = 1 / det;
  const sx = ox - v0x, sy = oy - v0y, sz = oz - v0z;
  const u = (sx * hx + sy * hy + sz * hz) * invDet;
  if (u < -1e-9 || u > 1 + 1e-9) return null;
  const qx = sy * e1z - sz * e1y;
  const qy = sz * e1x - sx * e1z;
  const qz = sx * e1y - sy * e1x;
  const v = (dx * qx + dy * qy + dz * qz) * invDet;
  if (v < -1e-9 || u + v > 1 + 1e-9) return null;
  const t = (e2x * qx + e2y * qy + e2z * qz) * invDet;
  if (t < 0 || t > 1) return null;
  return t;
}

function isPointInsideMesh(px: number, py: number, pz: number, mesh: PreparedMesh): boolean {
  if (px < mesh.minX || px > mesh.maxX || py < mesh.minY || py > mesh.maxY || pz < mesh.minZ || pz > mesh.maxZ) {
    return false;
  }
  // Irrational ray direction minimizes edge/vertex grazing hits deterministically.
  const dx = 0.917314582, dy = 0.318947211, dz = 0.238764193;
  const span = Math.hypot(mesh.maxX - mesh.minX, mesh.maxY - mesh.minY, mesh.maxZ - mesh.minZ) + 10;
  let crossings = 0;
  const pos = mesh.positions;
  const idx = mesh.indices;
  for (let t = 0; t < mesh.triCount; t++) {
    const tb = t * 6;
    if (mesh.triBounds[tb + 3] < px || mesh.triBounds[tb + 4] < py || mesh.triBounds[tb + 5] < pz) continue;
    const i0 = idx[t * 3] * 3, i1 = idx[t * 3 + 1] * 3, i2 = idx[t * 3 + 2] * 3;
    const hitT = segmentTriangleIntersect(
      px, py, pz,
      dx * span, dy * span, dz * span,
      pos[i0], pos[i0 + 1], pos[i0 + 2],
      pos[i1], pos[i1 + 1], pos[i1 + 2],
      pos[i2], pos[i2 + 1], pos[i2 + 2],
    );
    if (hitT !== null && hitT > 1e-9) crossings++;
  }
  return (crossings & 1) === 1;
}

function aabbMinDistSqToAabb(
  aMinX: number, aMinY: number, aMinZ: number, aMaxX: number, aMaxY: number, aMaxZ: number,
  bMinX: number, bMinY: number, bMinZ: number, bMaxX: number, bMaxY: number, bMaxZ: number,
): number {
  const dx = aMaxX < bMinX ? bMinX - aMaxX : (bMaxX < aMinX ? aMinX - bMaxX : 0);
  const dy = aMaxY < bMinY ? bMinY - aMaxY : (bMaxY < aMinY ? aMinY - bMaxY : 0);
  const dz = aMaxZ < bMinZ ? bMinZ - aMaxZ : (bMaxZ < aMinZ ? aMinZ - bMaxZ : 0);
  return dx * dx + dy * dy + dz * dz;
}

function pointToMeshSigned(px: number, py: number, pz: number, mesh: PreparedMesh): ClosestQuery {
  const pos = mesh.positions;
  const idx = mesh.indices;
  let bestDistSq = Infinity;
  let bqx = 0, bqy = 0, bqz = 0;
  let bnx = 0, bny = 0, bnz = 1;

  for (let t = 0; t < mesh.triCount; t++) {
    const tb = t * 6;
    const lbSq = aabbMinDistSqToAabb(
      px, py, pz, px, py, pz,
      mesh.triBounds[tb], mesh.triBounds[tb + 1], mesh.triBounds[tb + 2],
      mesh.triBounds[tb + 3], mesh.triBounds[tb + 4], mesh.triBounds[tb + 5],
    );
    if (lbSq >= bestDistSq) continue;
    const i0 = idx[t * 3] * 3, i1 = idx[t * 3 + 1] * 3, i2 = idx[t * 3 + 2] * 3;
    const ax = pos[i0], ay = pos[i0 + 1], az = pos[i0 + 2];
    const bx = pos[i1], by = pos[i1 + 1], bz = pos[i1 + 2];
    const cx = pos[i2], cy = pos[i2 + 1], cz = pos[i2 + 2];
    const cp = closestPointOnTriangle(ax, ay, az, bx, by, bz, cx, cy, cz, px, py, pz);
    if (cp.distSq < bestDistSq) {
      bestDistSq = cp.distSq;
      bqx = cp.qx; bqy = cp.qy; bqz = cp.qz;
      const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
      const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
      const fnx = e1y * e2z - e1z * e2y;
      const fny = e1z * e2x - e1x * e2z;
      const fnz = e1x * e2y - e1y * e2x;
      const fl = Math.hypot(fnx, fny, fnz);
      if (fl > EPS) { bnx = fnx / fl; bny = fny / fl; bnz = fnz / fl; }
    }
  }
  const dist = Math.sqrt(bestDistSq);
  const inside = isPointInsideMesh(px, py, pz, mesh);
  let nx = bnx, ny = bny, nz = bnz;
  if (dist > EPS) {
    const sign = inside ? -1 : 1;
    nx = (sign * (px - bqx)) / dist;
    ny = (sign * (py - bqy)) / dist;
    nz = (sign * (pz - bqz)) / dist;
  }
  return {
    signedDist: inside ? -dist : dist,
    segT: 0,
    px, py, pz,
    qx: bqx, qy: bqy, qz: bqz,
    nx, ny, nz,
  };
}

function segmentToMeshSigned(
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  mesh: PreparedMesh,
): ClosestQuery {
  const sMinX = Math.min(ax, bx), sMinY = Math.min(ay, by), sMinZ = Math.min(az, bz);
  const sMaxX = Math.max(ax, bx), sMaxY = Math.max(ay, by), sMaxZ = Math.max(az, bz);
  const dx = bx - ax, dy = by - ay, dz = bz - az;
  const pos = mesh.positions;
  const idx = mesh.indices;

  const overlapsMeshAabb = aabbMinDistSqToAabb(
    sMinX, sMinY, sMinZ, sMaxX, sMaxY, sMaxZ,
    mesh.minX, mesh.minY, mesh.minZ, mesh.maxX, mesh.maxY, mesh.maxZ,
  ) === 0;

  let deepestInside: ClosestQuery | null = null;
  let firstHitT = Infinity;
  let firstHitNx = 0, firstHitNy = 0, firstHitNz = 1;
  const hitTs: number[] = [];

  if (overlapsMeshAabb) {
    // Test endpoints first and collect all triangle intersection parameters along the segment so
    // piercing chords (even thin boxes where t=0, 0.5, 1 are all outside) evaluate true interior depth.
    for (let t = 0; t < mesh.triCount; t++) {
      const tb = t * 6;
      if (
        aabbMinDistSqToAabb(
          sMinX, sMinY, sMinZ, sMaxX, sMaxY, sMaxZ,
          mesh.triBounds[tb], mesh.triBounds[tb + 1], mesh.triBounds[tb + 2],
          mesh.triBounds[tb + 3], mesh.triBounds[tb + 4], mesh.triBounds[tb + 5],
        ) > 0
      ) {
        continue;
      }
      const i0 = idx[t * 3] * 3, i1 = idx[t * 3 + 1] * 3, i2 = idx[t * 3 + 2] * 3;
      const v0x = pos[i0], v0y = pos[i0 + 1], v0z = pos[i0 + 2];
      const v1x = pos[i1], v1y = pos[i1 + 1], v1z = pos[i1 + 2];
      const v2x = pos[i2], v2y = pos[i2 + 1], v2z = pos[i2 + 2];
      const hitT = segmentTriangleIntersect(ax, ay, az, dx, dy, dz, v0x, v0y, v0z, v1x, v1y, v1z, v2x, v2y, v2z);
      if (hitT !== null) {
        hitTs.push(hitT);
        if (hitT < firstHitT) {
          firstHitT = hitT;
          const e1x = v1x - v0x, e1y = v1y - v0y, e1z = v1z - v0z;
          const e2x = v2x - v0x, e2y = v2y - v0y, e2z = v2z - v0z;
          const fnx = e1y * e2z - e1z * e2y;
          const fny = e1z * e2x - e1x * e2z;
          const fnz = e1x * e2y - e1y * e2x;
          const fl = Math.hypot(fnx, fny, fnz) || 1;
          firstHitNx = fnx / fl; firstHitNy = fny / fl; firstHitNz = fnz / fl;
        }
      }
    }

    // Build sorted interval boundaries [0, ...hitTs, 1] and sample every sub-interval midpoint + endpoints.
    const sampleTs: number[] = [0, 1];
    if (hitTs.length > 0) {
      hitTs.sort((u, v) => u - v);
      const uniqueTs: number[] = [0];
      for (const ht of hitTs) {
        if (ht - uniqueTs[uniqueTs.length - 1] > 1e-9) uniqueTs.push(ht);
      }
      if (1 - uniqueTs[uniqueTs.length - 1] > 1e-9) uniqueTs.push(1);
      for (let k = 0; k + 1 < uniqueTs.length; k++) {
        sampleTs.push(0.5 * (uniqueTs[k] + uniqueTs[k + 1]));
      }
    } else {
      sampleTs.push(0.5);
    }

    for (const t of sampleTs) {
      const px = ax + dx * t, py = ay + dy * t, pz = az + dz * t;
      if (isPointInsideMesh(px, py, pz, mesh)) {
        const q = pointToMeshSigned(px, py, pz, mesh);
        if (!deepestInside || q.signedDist < deepestInside.signedDist) {
          deepestInside = { ...q, segT: t };
        }
      }
    }
    if (deepestInside) return deepestInside;
    if (hitTs.length > 0) {
      // Grazing surface contact or open single-sided sheet with zero enclosed interior.
      const px = ax + dx * firstHitT, py = ay + dy * firstHitT, pz = az + dz * firstHitT;
      return {
        signedDist: 0,
        segT: firstHitT,
        px, py, pz,
        qx: px, qy: py, qz: pz,
        nx: firstHitNx, ny: firstHitNy, nz: firstHitNz,
      };
    }
  }

  let bestDistSq = Infinity;
  let bestSegT = 0;
  let bpx = ax, bpy = ay, bpz = az;
  let bqx = 0, bqy = 0, bqz = 0;
  let bnx = 0, bny = 0, bnz = 1;

  for (let t = 0; t < mesh.triCount; t++) {
    const tb = t * 6;
    const lbSq = aabbMinDistSqToAabb(
      sMinX, sMinY, sMinZ, sMaxX, sMaxY, sMaxZ,
      mesh.triBounds[tb], mesh.triBounds[tb + 1], mesh.triBounds[tb + 2],
      mesh.triBounds[tb + 3], mesh.triBounds[tb + 4], mesh.triBounds[tb + 5],
    );
    if (lbSq >= bestDistSq) continue;
    const i0 = idx[t * 3] * 3, i1 = idx[t * 3 + 1] * 3, i2 = idx[t * 3 + 2] * 3;
    const v0x = pos[i0], v0y = pos[i0 + 1], v0z = pos[i0 + 2];
    const v1x = pos[i1], v1y = pos[i1 + 1], v1z = pos[i1 + 2];
    const v2x = pos[i2], v2y = pos[i2 + 1], v2z = pos[i2 + 2];

    const ca = closestPointOnTriangle(v0x, v0y, v0z, v1x, v1y, v1z, v2x, v2y, v2z, ax, ay, az);
    if (ca.distSq < bestDistSq) {
      bestDistSq = ca.distSq; bestSegT = 0; bpx = ax; bpy = ay; bpz = az; bqx = ca.qx; bqy = ca.qy; bqz = ca.qz;
    }
    const cb = closestPointOnTriangle(v0x, v0y, v0z, v1x, v1y, v1z, v2x, v2y, v2z, bx, by, bz);
    if (cb.distSq < bestDistSq) {
      bestDistSq = cb.distSq; bestSegT = 1; bpx = bx; bpy = by; bpz = bz; bqx = cb.qx; bqy = cb.qy; bqz = cb.qz;
    }
    const se0 = segmentToSegmentClosest(ax, ay, az, bx, by, bz, v0x, v0y, v0z, v1x, v1y, v1z);
    if (se0.distSq < bestDistSq) {
      bestDistSq = se0.distSq; bestSegT = se0.s;
      bpx = se0.c1x; bpy = se0.c1y; bpz = se0.c1z; bqx = se0.c2x; bqy = se0.c2y; bqz = se0.c2z;
    }
    const se1 = segmentToSegmentClosest(ax, ay, az, bx, by, bz, v1x, v1y, v1z, v2x, v2y, v2z);
    if (se1.distSq < bestDistSq) {
      bestDistSq = se1.distSq; bestSegT = se1.s;
      bpx = se1.c1x; bpy = se1.c1y; bpz = se1.c1z; bqx = se1.c2x; bqy = se1.c2y; bqz = se1.c2z;
    }
    const se2 = segmentToSegmentClosest(ax, ay, az, bx, by, bz, v2x, v2y, v2z, v0x, v0y, v0z);
    if (se2.distSq < bestDistSq) {
      bestDistSq = se2.distSq; bestSegT = se2.s;
      bpx = se2.c1x; bpy = se2.c1y; bpz = se2.c1z; bqx = se2.c2x; bqy = se2.c2y; bqz = se2.c2z;
    }
  }
  const dist = Math.sqrt(bestDistSq);
  if (dist > EPS) {
    bnx = (bpx - bqx) / dist;
    bny = (bpy - bqy) / dist;
    bnz = (bpz - bqz) / dist;
  }
  return {
    signedDist: dist,
    segT: bestSegT,
    px: bpx, py: bpy, pz: bpz,
    qx: bqx, qy: bqy, qz: bqz,
    nx: bnx, ny: bny, nz: bnz,
  };
}

function pointToObstacleSigned(px: number, py: number, pz: number, obs: PreparedObstacle): ClosestQuery {
  switch (obs.kind) {
    case 'aabb': return pointToAabbSigned(px, py, pz, obs);
    case 'sphere': return pointToSphereSigned(px, py, pz, obs);
    case 'cylinder': return pointToCylinderSigned(px, py, pz, obs);
    case 'mesh': return pointToMeshSigned(px, py, pz, obs);
  }
}

function segmentToObstacleSigned(
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  obs: PreparedObstacle,
): ClosestQuery {
  switch (obs.kind) {
    case 'aabb': return segmentToAabbSigned(ax, ay, az, bx, by, bz, obs);
    case 'sphere': return segmentToSphereSigned(ax, ay, az, bx, by, bz, obs);
    case 'cylinder': return segmentToCylinderSigned(ax, ay, az, bx, by, bz, obs);
    case 'mesh': return segmentToMeshSigned(ax, ay, az, bx, by, bz, obs);
  }
}

// ============================================================================
// Public BodyResult -> Obstacle Proxy Adapter
// ============================================================================

/**
 * Converts an evaluated CAD `BodyResult` into a `FlexibleCableObstacleProxy` (`mesh` or `aabb`)
 * so sagging cables can be solved and clearance-checked directly against real assembly geometry.
 */
export function createCableObstacleFromBody(
  body: BodyResult,
  options?: { readonly id?: string; readonly partId?: string; readonly mode?: 'mesh' | 'aabb' },
): FlexibleCableObstacleProxy {
  if (!body || typeof body !== 'object' || typeof body.key !== 'string' || !body.key.trim()) {
    throw refusal('CABLE_INVALID_OBSTACLE', 'createCableObstacleFromBody requires a valid evaluated BodyResult object.');
  }
  const id = options?.id ?? body.key;
  const partId = options?.partId ?? body.key;
  const mode = options?.mode ?? 'mesh';
  if (mode !== 'mesh' && mode !== 'aabb') {
    throw refusal('CABLE_INVALID_OBSTACLE', `Unsupported obstacle proxy mode "${String(mode)}" (expected "mesh" or "aabb").`);
  }
  const hasMesh = Boolean(body.mesh && body.mesh.positions?.length && body.mesh.indices?.length);
  if (mode === 'aabb' || !hasMesh) {
    const b = body.nativeBounds ?? body.mesh?.bounds;
    if (!b || !Array.isArray(b.min) || !Array.isArray(b.max)) {
      throw refusal('CABLE_INVALID_OBSTACLE', `Body "${body.key}" does not expose valid bounds or mesh data.`);
    }
    return {
      kind: 'aabb',
      id,
      partId,
      minMm: [b.min[0], b.min[1], b.min[2]],
      maxMm: [b.max[0], b.max[1], b.max[2]],
    };
  }
  return {
    kind: 'mesh',
    id,
    partId,
    positionsMm: body.mesh.positions,
    indices: body.mesh.indices,
  };
}

// ============================================================================
// 1D Flexible Cable / Hose Static Sag Solver
// ============================================================================

function computeDiscreteBendRadius(
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
): { radiusMm: number; bendAngleDeg: number } {
  const ux = bx - ax, uy = by - ay, uz = bz - az;
  const vx = cx - bx, vy = cy - by, vz = cz - bz;
  const wx = cx - ax, wy = cy - ay, wz = cz - az;
  const a = Math.hypot(ux, uy, uz);
  const b = Math.hypot(vx, vy, vz);
  const c = Math.hypot(wx, wy, wz);
  if (a <= EPS || b <= EPS) return { radiusMm: Infinity, bendAngleDeg: 0 };

  const cosTheta = Math.max(-1, Math.min(1, (ux * vx + uy * vy + uz * vz) / (a * b)));
  const bendAngleDeg = (Math.acos(cosTheta) * 180) / Math.PI;
  const crx = uy * vz - uz * vy;
  const cry = uz * vx - ux * vz;
  const crz = ux * vy - uy * vx;
  const area2 = Math.hypot(crx, cry, crz);
  if (area2 <= 1e-12 * a * b) {
    // 180 deg hairpin fold vs straight collinear segment.
    return cosTheta < 0 ? { radiusMm: 0, bendAngleDeg: 180 } : { radiusMm: Infinity, bendAngleDeg: 0 };
  }
  return { radiusMm: (a * b * c) / (2 * area2), bendAngleDeg };
}

/**
 * Solves the 3D static equilibrium curve of a flexible cable/hose chain suspended between two
 * anchors under gravity, inextensible distance constraints, Euler-Bernoulli bending stiffness,
 * anchor entry tangent directions, and obstacle contact push-out.
 *
 * Deterministic: identical inputs produce bit-identical node coordinates and metrics.
 * Fail-closed: refuses invalid parameters or taut-impossible lengths (`lengthMm < anchorDistance`)
 * and throws `CABLE_SOLVER_NON_CONVERGENT` rather than silently degrading to a straight line.
 */
export function solveFlexibleCableChain(input: FlexibleCableChainInput): FlexibleCableChainResult {
  if (!input || typeof input !== 'object') {
    throw refusal('CABLE_INVALID_PARAMETER', 'Flexible cable chain input must be an object.');
  }
  if (!input.start || typeof input.start !== 'object') {
    throw refusal('CABLE_INVALID_ANCHOR', 'start anchor is required.');
  }
  if (!input.end || typeof input.end !== 'object') {
    throw refusal('CABLE_INVALID_ANCHOR', 'end anchor is required.');
  }

  const startPos = assertFiniteVec3(input.start.positionMm, 'start.positionMm', 'CABLE_INVALID_ANCHOR');
  const endPos = assertFiniteVec3(input.end.positionMm, 'end.positionMm', 'CABLE_INVALID_ANCHOR');
  const startDir = input.start.entryDirection !== undefined
    ? normalizeUnitVec3(input.start.entryDirection, 'start.entryDirection', 'CABLE_INVALID_ANCHOR')
    : null;
  const endDir = input.end.entryDirection !== undefined
    ? normalizeUnitVec3(input.end.entryDirection, 'end.entryDirection', 'CABLE_INVALID_ANCHOR')
    : null;

  const startClampMm = input.start.clampLengthMm ?? 0;
  const endClampMm = input.end.clampLengthMm ?? 0;
  assertFiniteNumber(startClampMm, 'start.clampLengthMm');
  assertFiniteNumber(endClampMm, 'end.clampLengthMm');
  if (startClampMm < 0 || endClampMm < 0) {
    throw refusal('CABLE_INVALID_ANCHOR', 'Anchor clampLengthMm must be >= 0.');
  }
  if (startClampMm > 0 && !startDir) {
    throw refusal('CABLE_INVALID_ANCHOR', 'start.clampLengthMm > 0 requires start.entryDirection.');
  }
  if (endClampMm > 0 && !endDir) {
    throw refusal('CABLE_INVALID_ANCHOR', 'end.clampLengthMm > 0 requires end.entryDirection.');
  }

  const lengthMm = assertFiniteNumber(input.lengthMm, 'lengthMm');
  if (!(lengthMm > 0)) {
    throw refusal('CABLE_INVALID_PARAMETER', `lengthMm must be > 0 (got ${lengthMm}).`);
  }

  const chordX = endPos[0] - startPos[0];
  const chordY = endPos[1] - startPos[1];
  const chordZ = endPos[2] - startPos[2];
  const anchorDistanceMm = Math.hypot(chordX, chordY, chordZ);
  if (lengthMm + 1e-9 < anchorDistanceMm) {
    throw refusal(
      'CABLE_LENGTH_TOO_SHORT',
      `Cable lengthMm (${lengthMm.toFixed(3)} mm) is shorter than straight-line anchor distance (${anchorDistanceMm.toFixed(3)} mm).`,
      { lengthMm, anchorDistanceMm, deficitMm: anchorDistanceMm - lengthMm },
    );
  }
  if (startClampMm + endClampMm > lengthMm + 1e-9) {
    throw refusal('CABLE_INVALID_ANCHOR', 'Sum of start and end clampLengthMm cannot exceed total cable lengthMm.');
  }

  // Linear density validation (supports kg/m or g/m).
  let linearDensityKgPerM: number;
  if (input.linearDensityKgPerM !== undefined && input.linearDensityGPerM !== undefined) {
    const kg = assertFiniteNumber(input.linearDensityKgPerM, 'linearDensityKgPerM');
    const g = assertFiniteNumber(input.linearDensityGPerM, 'linearDensityGPerM');
    if (!(kg > 0) || !(g > 0)) {
      throw refusal('CABLE_INVALID_PARAMETER', 'linearDensityKgPerM and linearDensityGPerM must be > 0.');
    }
    if (Math.abs(kg - g * 1e-3) > 1e-6 * Math.max(kg, 1e-6)) {
      throw refusal('CABLE_INVALID_PARAMETER', 'Conflicting linearDensityKgPerM and linearDensityGPerM values.');
    }
    linearDensityKgPerM = kg;
  } else if (input.linearDensityKgPerM !== undefined) {
    linearDensityKgPerM = assertFiniteNumber(input.linearDensityKgPerM, 'linearDensityKgPerM');
  } else if (input.linearDensityGPerM !== undefined) {
    linearDensityKgPerM = assertFiniteNumber(input.linearDensityGPerM, 'linearDensityGPerM') * 1e-3;
  } else {
    throw refusal('CABLE_INVALID_PARAMETER', 'linearDensityKgPerM (or linearDensityGPerM) is required.');
  }
  if (!(linearDensityKgPerM > 0)) {
    throw refusal('CABLE_INVALID_PARAMETER', `linearDensityKgPerM must be > 0 (got ${linearDensityKgPerM}).`);
  }

  const bendingStiffness = input.bendingStiffness === undefined
    ? 0
    : assertFiniteNumber(input.bendingStiffness, 'bendingStiffness');
  if (bendingStiffness < 0) {
    throw refusal('CABLE_INVALID_PARAMETER', `bendingStiffness must be >= 0 (got ${bendingStiffness}).`);
  }

  const minBendRadiusMm = assertFiniteNumber(input.minBendRadiusMm, 'minBendRadiusMm');
  if (!(minBendRadiusMm > 0)) {
    throw refusal('CABLE_INVALID_PARAMETER', `minBendRadiusMm must be > 0 (got ${minBendRadiusMm}).`);
  }

  const radiusMm = input.radiusMm === undefined ? 0 : assertFiniteNumber(input.radiusMm, 'radiusMm');
  if (radiusMm < 0) {
    throw refusal('CABLE_INVALID_PARAMETER', `radiusMm must be >= 0 (got ${radiusMm}).`);
  }

  const contactMarginMm = input.contactMarginMm === undefined ? 0 : assertFiniteNumber(input.contactMarginMm, 'contactMarginMm');
  if (contactMarginMm < 0) {
    throw refusal('CABLE_INVALID_PARAMETER', `contactMarginMm must be >= 0 (got ${contactMarginMm}).`);
  }

  const gravity = input.gravityMps2 !== undefined
    ? assertFiniteVec3(input.gravityMps2, 'gravityMps2', 'CABLE_INVALID_PARAMETER')
    : [DEFAULT_GRAVITY_MPS2[0], DEFAULT_GRAVITY_MPS2[1], DEFAULT_GRAVITY_MPS2[2]] as [number, number, number];

  const defaultSegCount = Math.max(16, Math.min(48, Math.round(lengthMm / 12)));
  const segmentCount = input.segmentCount === undefined ? defaultSegCount : input.segmentCount;
  if (!Number.isInteger(segmentCount) || segmentCount < 2 || segmentCount > 512) {
    throw refusal('CABLE_INVALID_PARAMETER', `segmentCount must be an integer in [2, 512] (got ${String(segmentCount)}).`);
  }

  const maxIterations = input.maxIterations === undefined ? 5000 : input.maxIterations;
  if (!Number.isInteger(maxIterations) || maxIterations < 1 || maxIterations > 50000) {
    throw refusal('CABLE_INVALID_PARAMETER', `maxIterations must be an integer in [1, 50000] (got ${String(maxIterations)}).`);
  }

  const positionToleranceMm = input.positionToleranceMm === undefined
    ? 1e-3
    : assertFiniteNumber(input.positionToleranceMm, 'positionToleranceMm');
  if (!(positionToleranceMm > 0)) {
    throw refusal('CABLE_INVALID_PARAMETER', `positionToleranceMm must be > 0 (got ${positionToleranceMm}).`);
  }

  const lengthToleranceMm = input.lengthToleranceMm === undefined
    ? Math.max(2e-2, lengthMm * 2e-4)
    : assertFiniteNumber(input.lengthToleranceMm, 'lengthToleranceMm');
  if (!(lengthToleranceMm > 0)) {
    throw refusal('CABLE_INVALID_PARAMETER', `lengthToleranceMm must be > 0 (got ${lengthToleranceMm}).`);
  }

  const obstacles = prepareObstacles(input.obstacles);
  const id = input.id?.trim() || 'flexible-cable-1';

  const N = segmentCount;
  const nodeCount = N + 1;
  const restSegMm = lengthMm / N;
  const dsM = restSegMm * 1e-3;
  const nodeMassKg = linearDensityKgPerM * dsM;
  const invMassVal = 1 / nodeMassKg;

  // Determine pinned clamp nodes along explicit anchor clampLengthMm.
  const startPinnedCount = startDir && startClampMm > 0
    ? Math.min(Math.floor(N / 2) - 1, Math.floor(startClampMm / restSegMm))
    : 0;
  const endPinnedCount = endDir && endClampMm > 0
    ? Math.min(Math.floor(N / 2) - 1, Math.floor(endClampMm / restSegMm))
    : 0;

  const invMass = new Float64Array(nodeCount);
  for (let i = 1; i < N; i++) invMass[i] = invMassVal;
  invMass[0] = 0;
  invMass[N] = 0;
  for (let i = 1; i <= startPinnedCount; i++) invMass[i] = 0;
  for (let i = 1; i <= endPinnedCount; i++) invMass[N - i] = 0;

  // Compute deterministic sag direction orthogonal to chord (or gravity direction if non-collinear).
  const gMag = Math.hypot(gravity[0], gravity[1], gravity[2]);
  const gHat: [number, number, number] = gMag > 1e-9
    ? [gravity[0] / gMag, gravity[1] / gMag, gravity[2] / gMag]
    : [0, 0, -1];
  const slackMm = Math.max(0, lengthMm - anchorDistanceMm);
  let sagDirX = gHat[0], sagDirY = gHat[1], sagDirZ = gHat[2];
  if (anchorDistanceMm > 1e-9) {
    const chX = chordX / anchorDistanceMm, chY = chordY / anchorDistanceMm, chZ = chordZ / anchorDistanceMm;
    const gDotC = sagDirX * chX + sagDirY * chY + sagDirZ * chZ;
    const perpX = sagDirX - gDotC * chX, perpY = sagDirY - gDotC * chY, perpZ = sagDirZ - gDotC * chZ;
    const perpLen = Math.hypot(perpX, perpY, perpZ);
    if (perpLen > 1e-6) {
      sagDirX = perpX / perpLen; sagDirY = perpY / perpLen; sagDirZ = perpZ / perpLen;
    } else {
      // Vertical chord parallel to gravity: break symmetry deterministically using entryDirection or canonical axis.
      let seedX = 1, seedY = 0, seedZ = 0;
      if (startDir && Math.abs(startDir[0] * chX + startDir[1] * chY + startDir[2] * chZ) < 0.99) {
        seedX = startDir[0]; seedY = startDir[1]; seedZ = startDir[2];
      } else if (Math.abs(chX) > 0.8) {
        seedX = 0; seedY = 1; seedZ = 0;
      }
      const sDot = seedX * chX + seedY * chY + seedZ * chZ;
      const ox = seedX - sDot * chX, oy = seedY - sDot * chY, oz = seedZ - sDot * chZ;
      const ol = Math.hypot(ox, oy, oz) || 1;
      sagDirX = ox / ol; sagDirY = oy / ol; sagDirZ = oz / ol;
    }
  } else {
    // Coincident anchors (loop hanging straight down in gravity direction).
    sagDirX = gHat[0]; sagDirY = gHat[1]; sagDirZ = gHat[2];
  }

  // Deterministic warm-start along parabolic sag approximation (or Hermite tangent curve if entry directions exist).
  const pos = new Float64Array(nodeCount * 3);
  const prevPos = new Float64Array(nodeCount * 3);
  const vel = new Float64Array(nodeCount * 3);
  const rawInitSag = anchorDistanceMm > 1e-6
    ? Math.sqrt((3 / 8) * anchorDistanceMm * slackMm)
    : 0.5 * lengthMm;
  // When obstacles are present on a non-coincident span, start strictly on the anchor chord
  // (`initSag = 0`) so progressive slack payout drapes cleanly from above instead of spawning inside
  // narrow sub-chord obstacles and tunneling through them.
  const initSag = obstacles.length > 0 && anchorDistanceMm > 1e-6 ? 0 : rawInitSag;

  for (let i = 0; i <= N; i++) {
    const u = i / N;
    let x = startPos[0] + chordX * u;
    let y = startPos[1] + chordY * u;
    let z = startPos[2] + chordZ * u;
    if (slackMm > 1e-9) {
      const arch = 4 * u * (1 - u);
      if (anchorDistanceMm > 1e-6) {
        x += sagDirX * initSag * arch;
        y += sagDirY * initSag * arch;
        z += sagDirZ * initSag * arch;
      } else {
        // Coincident loop: hang in gravity direction with slight orthogonal width to prevent degeneracy.
        const refX = Math.abs(gHat[0]) < 0.8 ? 1 : 0;
        const refY = Math.abs(gHat[0]) < 0.8 ? 0 : 1;
        const px = gHat[1] * 0 - gHat[2] * refY;
        const py = gHat[2] * refX - gHat[0] * 0;
        const pz = gHat[0] * refY - gHat[1] * refX;
        const pl = Math.hypot(px, py, pz) || 1;
        const side = Math.sin(Math.PI * u) * Math.cos(Math.PI * u) * 0.1 * lengthMm;
        x += gHat[0] * initSag * arch + (px / pl) * side;
        y += gHat[1] * initSag * arch + (py / pl) * side;
        z += gHat[2] * initSag * arch + (pz / pl) * side;
      }
      // Subtle Hermite bias toward connector entry directions on obstacle-free warm-start.
      if (obstacles.length === 0) {
        if (startDir && i > 0 && i < N) {
          const wStart = (1 - u) * (1 - u) * u * Math.min(lengthMm * 0.25, slackMm + restSegMm * 2);
          x += startDir[0] * wStart;
          y += startDir[1] * wStart;
          z += startDir[2] * wStart;
        }
        if (endDir && i > 0 && i < N) {
          const wEnd = u * u * (1 - u) * Math.min(lengthMm * 0.25, slackMm + restSegMm * 2);
          x += endDir[0] * wEnd;
          y += endDir[1] * wEnd;
          z += endDir[2] * wEnd;
        }
      }
    }
    pos[i * 3] = x;
    pos[i * 3 + 1] = y;
    pos[i * 3 + 2] = z;
  }

  // Exact pinned clamp node positions.
  pos[0] = startPos[0]; pos[1] = startPos[1]; pos[2] = startPos[2];
  pos[N * 3] = endPos[0]; pos[N * 3 + 1] = endPos[1]; pos[N * 3 + 2] = endPos[2];
  for (let i = 1; i <= startPinnedCount; i++) {
    pos[i * 3] = startPos[0] + startDir![0] * restSegMm * i;
    pos[i * 3 + 1] = startPos[1] + startDir![1] * restSegMm * i;
    pos[i * 3 + 2] = startPos[2] + startDir![2] * restSegMm * i;
  }
  for (let i = 1; i <= endPinnedCount; i++) {
    const idx = N - i;
    pos[idx * 3] = endPos[0] + endDir![0] * restSegMm * i;
    pos[idx * 3 + 1] = endPos[1] + endDir![1] * restSegMm * i;
    pos[idx * 3 + 2] = endPos[2] + endDir![2] * restSegMm * i;
  }

  // Tension-aware deterministic stability timestep for quasistatic dynamic relaxation.
  // The highest discrete wave mode of an N-segment taut chain under tension T_max ≈ rho*g*hypot(a, L/2)
  // has angular frequency omegaMax = sqrt(4 * (T_max/rho) / ds^2). Keeping dt <= 0.72 / omegaMax
  // stays well inside the explicit-Euler/PBD stability envelope across all spans, slack ratios, and N.
  const charLenM = Math.max(lengthMm, 20) * 1e-3;
  const effG = Math.max(gMag, 1.0);
  const aEstMm = anchorDistanceMm > 1e-6 && slackMm > 1e-9
    ? Math.min(anchorDistanceMm * 50, Math.sqrt((anchorDistanceMm * anchorDistanceMm * anchorDistanceMm) / (24 * slackMm)))
    : 0.5 * lengthMm;
  const tensionOverRho = effG * Math.hypot(aEstMm * 1e-3, 0.5 * lengthMm * 1e-3);
  const omegaMax = Math.sqrt(Math.max(1e-6, (4 * tensionOverRho) / (dsM * dsM)));
  const dt = Math.max(2e-4, Math.min(0.012, 0.72 / omegaMax, 0.018 * Math.sqrt(charLenM / effG)));
  const dt2 = dt * dt;
  const gMmX = gravity[0] * 1000;
  const gMmY = gravity[1] * 1000;
  const gMmZ = gravity[2] * 1000;

  // Exact Euler-Bernoulli XPBD bending compliance: alpha_bend = ds^3 / (EI * dt^2) in kg^-1.
  // Add a 2-micron numerical standoff inside solver obstacle projection so converged routes always
  // satisfy physical clearance >= 0 (within 1e-6 mm) without false interference flags.
  const effectivePushRadiusMm = radiusMm + contactMarginMm;
  const solverPushRadiusMm = effectivePushRadiusMm + 2e-3;
  const hasBending = bendingStiffness > 0;
  const bendAlpha = hasBending ? (dsM * dsM * dsM) / (bendingStiffness * dt2) : Infinity;
  // Anchor entry tangent stiffness: uses physical EI if set, otherwise light connector boot stiffness.
  const anchorBendEI = hasBending ? bendingStiffness : Math.max(1e-5, linearDensityKgPerM * effG * dsM * dsM * dsM * 6);
  const anchorBendAlpha = (dsM * dsM * dsM) / (anchorBendEI * dt2);

  // Virtual ghost nodes behind pinned clamp ends for tangent entry boundary conditions.
  const ghostStart = startDir
    ? [
        pos[startPinnedCount * 3] - startDir[0] * restSegMm,
        pos[startPinnedCount * 3 + 1] - startDir[1] * restSegMm,
        pos[startPinnedCount * 3 + 2] - startDir[2] * restSegMm,
      ] as const
    : null;
  const ghostEnd = endDir
    ? [
        pos[(N - endPinnedCount) * 3] - endDir[0] * restSegMm,
        pos[(N - endPinnedCount) * 3 + 1] - endDir[1] * restSegMm,
        pos[(N - endPinnedCount) * 3 + 2] - endDir[2] * restSegMm,
      ] as const
    : null;

  const bendLambda = new Float64Array(nodeCount * 3);
  const ghostStartLambda = new Float64Array(3);
  const ghostEndLambda = new Float64Array(3);
  const segUx = new Float64Array(N);
  const segUy = new Float64Array(N);
  const segUz = new Float64Array(N);
  const triDiag = new Float64Array(N);
  const triOff = new Float64Array(N);
  const triRhs = new Float64Array(N);
  const triC = new Float64Array(N);
  const triD = new Float64Array(N);
  const triLam = new Float64Array(N);

  /**
   * Exact O(N) coupled tridiagonal Newton distance projection (Thomas algorithm on J M^-1 J^T).
   * Eliminates 1D Gauss-Seidel chain stretching so inextensibility holds to machine precision for any N.
   */
  const projectDistancesCoupled = (passes: number, targetSegMm: number): void => {
    for (let pass = 0; pass < passes; pass++) {
      let maxErr = 0;
      for (let i = 0; i < N; i++) {
        const wi = invMass[i], wj = invMass[i + 1];
        const wSum = wi + wj;
        const ix = i * 3, jx = (i + 1) * 3;
        const dx = pos[jx] - pos[ix];
        const dy = pos[jx + 1] - pos[ix + 1];
        const dz = pos[jx + 2] - pos[ix + 2];
        const len = Math.hypot(dx, dy, dz);
        if (len > EPS) {
          segUx[i] = dx / len;
          segUy[i] = dy / len;
          segUz[i] = dz / len;
        } else {
          segUx[i] = sagDirX;
          segUy[i] = sagDirY;
          segUz[i] = sagDirZ;
        }
        if (wSum <= 0) {
          triDiag[i] = 1;
          triRhs[i] = 0;
        } else {
          const err = len - targetSegMm;
          if (Math.abs(err) > maxErr) maxErr = Math.abs(err);
          triDiag[i] = wSum + 1e-12;
          triRhs[i] = -err;
        }
      }
      if (maxErr <= 1e-9) break;

      for (let i = 0; i < N - 1; i++) {
        const wMid = invMass[i + 1];
        if (wMid <= 0 || invMass[i] + wMid <= 0 || wMid + invMass[i + 2] <= 0) {
          triOff[i] = 0;
        } else {
          const dotU = segUx[i] * segUx[i + 1] + segUy[i] * segUy[i + 1] + segUz[i] * segUz[i + 1];
          // Clamp off-diagonal slightly below 1 to keep Thomas pivots strictly positive even on 180° hairpins.
          triOff[i] = -wMid * Math.max(-0.999999, Math.min(0.999999, dotU));
        }
      }

      // Forward elimination (Thomas algorithm).
      triC[0] = N > 1 ? triOff[0] / triDiag[0] : 0;
      triD[0] = triRhs[0] / triDiag[0];
      for (let i = 1; i < N; i++) {
        const lower = triOff[i - 1];
        const denom = triDiag[i] - lower * triC[i - 1];
        const safeDenom = Math.abs(denom) > 1e-18 ? denom : (denom < 0 ? -1e-18 : 1e-18);
        triC[i] = i < N - 1 ? triOff[i] / safeDenom : 0;
        triD[i] = (triRhs[i] - lower * triD[i - 1]) / safeDenom;
      }

      // Back substitution.
      triLam[N - 1] = triD[N - 1];
      for (let i = N - 2; i >= 0; i--) {
        triLam[i] = triD[i] - triC[i] * triLam[i + 1];
      }

      // Apply coupled Lagrange multipliers to node positions.
      for (let i = 0; i < N; i++) {
        const lam = triLam[i];
        if (lam === 0) continue;
        const wi = invMass[i], wj = invMass[i + 1];
        const ix = i * 3, jx = (i + 1) * 3;
        const ux = segUx[i], uy = segUy[i], uz = segUz[i];
        if (wi > 0) {
          pos[ix] -= wi * lam * ux;
          pos[ix + 1] -= wi * lam * uy;
          pos[ix + 2] -= wi * lam * uz;
        }
        if (wj > 0) {
          pos[jx] += wj * lam * ux;
          pos[jx + 1] += wj * lam * uy;
          pos[jx + 2] += wj * lam * uz;
        }
      }
    }
  };

  const projectBendingTriple = (
    iPrev: number,
    iCurr: number,
    iNext: number,
    alpha: number,
    lambdaArr: Float64Array,
    lambdaOffset: number,
  ): void => {
    const w0 = invMass[iPrev], w1 = invMass[iCurr], w2 = invMass[iNext];
    const denom = w0 + 4 * w1 + w2 + alpha;
    if (denom <= EPS || (w0 === 0 && w1 === 0 && w2 === 0)) return;
    const p0 = iPrev * 3, p1 = iCurr * 3, p2 = iNext * 3;
    for (let k = 0; k < 3; k++) {
      const c = pos[p0 + k] - 2 * pos[p1 + k] + pos[p2 + k];
      const dl = (-c - alpha * lambdaArr[lambdaOffset + k]) / denom;
      lambdaArr[lambdaOffset + k] += dl;
      pos[p0 + k] += w0 * dl;
      pos[p1 + k] -= 2 * w1 * dl;
      pos[p2 + k] += w2 * dl;
    }
  };

  const projectGhostBending = (
    ghost: readonly [number, number, number],
    pinnedIdx: number,
    freeIdx: number,
    alpha: number,
    lambdaArr: Float64Array,
  ): void => {
    const w2 = invMass[freeIdx];
    if (w2 <= 0) return;
    const denom = w2 + alpha;
    const p1 = pinnedIdx * 3, p2 = freeIdx * 3;
    for (let k = 0; k < 3; k++) {
      const c = ghost[k] - 2 * pos[p1 + k] + pos[p2 + k];
      const dl = (-c - alpha * lambdaArr[k]) / denom;
      lambdaArr[k] += dl;
      pos[p2 + k] += w2 * dl;
    }
  };

  const projectObstacles = (pushRadius: number, maxPasses = 1): number => {
    if (obstacles.length === 0) return 0;
    let lastPassMaxPen = 0;
    const r = pushRadius;
    for (let pass = 0; pass < maxPasses; pass++) {
      let maxPen = 0;
      // 1. Node-level obstacle push-out for free interior nodes (with O(1) AABB broadphase cull).
      for (let i = 1; i < N; i++) {
        if (invMass[i] <= 0) continue;
        const ix = i * 3;
        const px = pos[ix], py = pos[ix + 1], pz = pos[ix + 2];
        for (const obs of obstacles) {
          if (
            px < obs.minX - r || px > obs.maxX + r
            || py < obs.minY - r || py > obs.maxY + r
            || pz < obs.minZ - r || pz > obs.maxZ + r
          ) {
            continue;
          }
          const q = pointToObstacleSigned(pos[ix], pos[ix + 1], pos[ix + 2], obs);
          const pen = r - q.signedDist;
          if (pen > 0) {
            pos[ix] += q.nx * pen;
            pos[ix + 1] += q.ny * pen;
            pos[ix + 2] += q.nz * pen;
            if (pen > maxPen) maxPen = pen;
          }
        }
      }
      // 2. Segment-level obstacle push-out to prevent chord tunneling across sharp corners/edges.
      for (let i = 0; i < N; i++) {
        const wa = invMass[i], wb = invMass[i + 1];
        if (wa <= 0 && wb <= 0) continue;
        const ia = i * 3, ib = (i + 1) * 3;
        const ax = pos[ia], ay = pos[ia + 1], az = pos[ia + 2];
        const bx = pos[ib], by = pos[ib + 1], bz = pos[ib + 2];
        const sMinX = ax < bx ? ax : bx, sMaxX = ax > bx ? ax : bx;
        const sMinY = ay < by ? ay : by, sMaxY = ay > by ? ay : by;
        const sMinZ = az < bz ? az : bz, sMaxZ = az > bz ? az : bz;
        for (const obs of obstacles) {
          if (
            sMaxX < obs.minX - r || sMinX > obs.maxX + r
            || sMaxY < obs.minY - r || sMinY > obs.maxY + r
            || sMaxZ < obs.minZ - r || sMinZ > obs.maxZ + r
          ) {
            continue;
          }
          const q = segmentToObstacleSigned(
            pos[ia], pos[ia + 1], pos[ia + 2],
            pos[ib], pos[ib + 1], pos[ib + 2],
            obs,
          );
          const pen = r - q.signedDist;
          if (pen > 0) {
            const u0 = 1 - q.segT;
            const u1 = q.segT;
            const denom = wa * u0 * u0 + wb * u1 * u1;
            if (denom > EPS) {
              const scale = pen / denom;
              if (wa > 0 && u0 > 0) {
                const s0 = wa * u0 * scale;
                pos[ia] += q.nx * s0;
                pos[ia + 1] += q.ny * s0;
                pos[ia + 2] += q.nz * s0;
              }
              if (wb > 0 && u1 > 0) {
                const s1 = wb * u1 * scale;
                pos[ib] += q.nx * s1;
                pos[ib + 1] += q.ny * s1;
                pos[ib + 2] += q.nz * s1;
              }
              if (pen > maxPen) maxPen = pen;
            }
          }
        }
      }
      lastPassMaxPen = maxPen;
      if (maxPen <= 1e-7) break;
    }
    return lastPassMaxPen;
  };

  // Progressive slack release when obstacles are present: smoothly pay out cable length from taut
  // chord to full `lengthMm` (~<= 1 mm/step) so gravity gently drapes the chain onto narrow shelves/bars.
  const startRestSegMm = anchorDistanceMm > 1e-6
    ? Math.min(restSegMm, anchorDistanceMm / N)
    : Math.min(restSegMm, restSegMm * 0.25);
  const rampIters = obstacles.length > 0 && slackMm > 1e-6 && maxIterations >= 60
    ? Math.min(
        120,
        Math.floor(maxIterations * 0.25),
        Math.max(40, Math.ceil(slackMm / 1.0)),
      )
    : 0;

  let prevKE = 0;
  let stableStreak = 0;
  let converged = false;
  let iterationsUsed = 0;
  let maxStepDisplacementMm = Infinity;
  let maxDistanceResidualMm = Infinity;
  let maxObstaclePenetrationMm = 0;
  const obsPenTol = 1e-6;

  // Exact zero-slack taut case (lengthMm === anchorDistanceMm): the unique inextensible curve
  // between the two anchors is the straight chord, valid iff clamps align and no obstacle blocks it.
  if (slackMm <= 1e-9 && anchorDistanceMm > 1e-9) {
    let tautDistRes = 0;
    for (let i = 0; i < N; i++) {
      const ia = i * 3, ib = (i + 1) * 3;
      const segLen = Math.hypot(pos[ib] - pos[ia], pos[ib + 1] - pos[ia + 1], pos[ib + 2] - pos[ia + 2]);
      const res = Math.abs(segLen - restSegMm);
      if (res > tautDistRes) tautDistRes = res;
    }
    let tautObsPen = 0;
    if (obstacles.length > 0) {
      const r = effectivePushRadiusMm;
      for (let i = 0; i < N; i++) {
        const ia = i * 3, ib = (i + 1) * 3;
        const ax = pos[ia], ay = pos[ia + 1], az = pos[ia + 2];
        const bx = pos[ib], by = pos[ib + 1], bz = pos[ib + 2];
        const sMinX = ax < bx ? ax : bx, sMaxX = ax > bx ? ax : bx;
        const sMinY = ay < by ? ay : by, sMaxY = ay > by ? ay : by;
        const sMinZ = az < bz ? az : bz, sMaxZ = az > bz ? az : bz;
        for (const obs of obstacles) {
          if (
            sMaxX < obs.minX - r || sMinX > obs.maxX + r
            || sMaxY < obs.minY - r || sMinY > obs.maxY + r
            || sMaxZ < obs.minZ - r || sMinZ > obs.maxZ + r
          ) {
            continue;
          }
          const q = segmentToObstacleSigned(ax, ay, az, bx, by, bz, obs);
          const pen = r - q.signedDist;
          if (pen > tautObsPen) tautObsPen = pen;
        }
      }
    }
    iterationsUsed = 1;
    maxStepDisplacementMm = 0;
    maxDistanceResidualMm = tautDistRes;
    maxObstaclePenetrationMm = tautObsPen;
    if (tautDistRes <= lengthToleranceMm && tautObsPen <= obsPenTol) {
      converged = true;
    } else {
      throw refusal(
        'CABLE_SOLVER_NON_CONVERGENT',
        `Taut cable (lengthMm === anchorDistanceMm) cannot satisfy clamp/obstacle constraints without stretching (maxDistRes=${tautDistRes.toFixed(4)} mm, maxObsPen=${tautObsPen.toFixed(4)} mm).`,
        {
          iterations: 1,
          maxIterations,
          maxStepDisplacementMm: 0,
          maxDistanceResidualMm: tautDistRes,
          maxObstaclePenetrationMm: tautObsPen,
          positionToleranceMm,
          lengthToleranceMm,
        },
      );
    }
  }

  for (let iter = 1; !converged && iter <= maxIterations; iter++) {
    iterationsUsed = iter;
    prevPos.set(pos);
    const activeRestSegMm = rampIters > 0 && iter <= rampIters
      ? startRestSegMm + (restSegMm - startRestSegMm) * (iter / rampIters)
      : restSegMm;

    // 1. Semi-implicit Euler prediction for free interior nodes.
    for (let i = 1; i < N; i++) {
      if (invMass[i] <= 0) continue;
      const ix = i * 3;
      vel[ix] += gMmX * dt;
      vel[ix + 1] += gMmY * dt;
      vel[ix + 2] += gMmZ * dt;
      pos[ix] += vel[ix] * dt;
      pos[ix + 1] += vel[ix + 1] * dt;
      pos[ix + 2] += vel[ix + 2] * dt;
    }

    // Reset per-step XPBD Lagrange multipliers.
    bendLambda.fill(0);
    ghostStartLambda.fill(0);
    ghostEndLambda.fill(0);

    // 2. Coupled tridiagonal distance projection + bending + obstacle contact push-out.
    for (let sub = 0; sub < SUB_ITERS; sub++) {
      const forward = (sub & 1) === 0;
      projectDistancesCoupled(sub === 0 ? 4 : 2, activeRestSegMm);

      if (hasBending) {
        if (forward) {
          for (let i = 1; i < N; i++) projectBendingTriple(i - 1, i, i + 1, bendAlpha, bendLambda, i * 3);
        } else {
          for (let i = N - 1; i >= 1; i--) projectBendingTriple(i - 1, i, i + 1, bendAlpha, bendLambda, i * 3);
        }
      }
      if (ghostStart && startPinnedCount + 1 < N) {
        projectGhostBending(ghostStart, startPinnedCount, startPinnedCount + 1, anchorBendAlpha, ghostStartLambda);
      }
      if (ghostEnd && N - endPinnedCount - 1 > 0) {
        projectGhostBending(ghostEnd, N - endPinnedCount, N - endPinnedCount - 1, anchorBendAlpha, ghostEndLambda);
      }

      if (obstacles.length > 0) {
        projectObstacles(solverPushRadiusMm);
      }
      if (sub === SUB_ITERS - 1) {
        projectDistancesCoupled(4, activeRestSegMm);
        if (obstacles.length > 0) {
          for (let p = 0; p < 3; p++) {
            projectObstacles(solverPushRadiusMm, 2);
            projectDistancesCoupled(2, activeRestSegMm);
          }
          projectObstacles(solverPushRadiusMm, 4);
        }
      }
    }

    // 3. Velocity update, step displacement, and kinetic-energy damping (dynamic relaxation).
    let maxStep = 0;
    let ke = 0;
    for (let i = 1; i < N; i++) {
      if (invMass[i] <= 0) continue;
      const ix = i * 3;
      const dx = pos[ix] - prevPos[ix];
      const dy = pos[ix + 1] - prevPos[ix + 1];
      const dz = pos[ix + 2] - prevPos[ix + 2];
      const step = Math.hypot(dx, dy, dz);
      if (step > maxStep) maxStep = step;
      const vx = dx / dt, vy = dy / dt, vz = dz / dt;
      vel[ix] = vx; vel[ix + 1] = vy; vel[ix + 2] = vz;
      ke += 0.5 * nodeMassKg * (vx * vx + vy * vy + vz * vz);
    }

    if (rampIters > 0 && iter <= rampIters) {
      // Gently damp velocity during progressive slack payout so cable settles smoothly onto obstacles.
      for (let k = 0; k < vel.length; k++) vel[k] *= 0.72;
    } else if (ke < prevKE && iter > 2) {
      // Exact Cundall/Underwood kinetic damping: zero velocity at kinetic-energy peaks (potential troughs).
      vel.fill(0);
    } else {
      const drag = obstacles.length > 0 ? 0.965 : 0.975;
      for (let k = 0; k < vel.length; k++) vel[k] *= drag;
    }
    prevKE = ke;

    // 4. Measure residuals against full rest length and obstacle boundaries.
    let maxDistRes = 0;
    for (let i = 0; i < N; i++) {
      const ia = i * 3, ib = (i + 1) * 3;
      const segLen = Math.hypot(pos[ib] - pos[ia], pos[ib + 1] - pos[ia + 1], pos[ib + 2] - pos[ia + 2]);
      const res = Math.abs(segLen - restSegMm);
      if (res > maxDistRes) maxDistRes = res;
    }

    let maxObsPen = 0;
    if (obstacles.length > 0) {
      const r = effectivePushRadiusMm;
      for (let i = 0; i < N; i++) {
        if (invMass[i] <= 0 && invMass[i + 1] <= 0) continue;
        const ia = i * 3, ib = (i + 1) * 3;
        const ax = pos[ia], ay = pos[ia + 1], az = pos[ia + 2];
        const bx = pos[ib], by = pos[ib + 1], bz = pos[ib + 2];
        const sMinX = ax < bx ? ax : bx, sMaxX = ax > bx ? ax : bx;
        const sMinY = ay < by ? ay : by, sMaxY = ay > by ? ay : by;
        const sMinZ = az < bz ? az : bz, sMaxZ = az > bz ? az : bz;
        for (const obs of obstacles) {
          if (
            sMaxX < obs.minX - r || sMinX > obs.maxX + r
            || sMaxY < obs.minY - r || sMinY > obs.maxY + r
            || sMaxZ < obs.minZ - r || sMinZ > obs.maxZ + r
          ) {
            continue;
          }
          const q = segmentToObstacleSigned(ax, ay, az, bx, by, bz, obs);
          const pen = r - q.signedDist;
          if (pen > maxObsPen) maxObsPen = pen;
        }
      }
    }

    maxStepDisplacementMm = maxStep;
    maxDistanceResidualMm = maxDistRes;
    maxObstaclePenetrationMm = maxObsPen;

    if (iter > rampIters && maxStep <= positionToleranceMm && maxDistRes <= lengthToleranceMm && maxObsPen <= obsPenTol) {
      stableStreak++;
      if (stableStreak >= 4) {
        converged = true;
        break;
      }
    } else {
      stableStreak = 0;
    }
  }

  // Strictly refuse non-convergence — NEVER silently degrade to a straight line.
  if (!converged) {
    throw refusal(
      'CABLE_SOLVER_NON_CONVERGENT',
      `Flexible cable solver did not converge within ${maxIterations} iterations (maxStep=${maxStepDisplacementMm.toFixed(4)} mm, maxDistRes=${maxDistanceResidualMm.toFixed(4)} mm, maxObsPen=${maxObstaclePenetrationMm.toFixed(4)} mm).`,
      {
        iterations: iterationsUsed,
        maxIterations,
        maxStepDisplacementMm,
        maxDistanceResidualMm,
        maxObstaclePenetrationMm,
        positionToleranceMm,
        lengthToleranceMm,
      },
    );
  }

  // Build deterministic output polyline, segments, bend violations, obstacle contacts, and metrics.
  const nodesMm: CableVec3[] = [];
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i <= N; i++) {
    const x = cleanZero(pos[i * 3]);
    const y = cleanZero(pos[i * 3 + 1]);
    const z = cleanZero(pos[i * 3 + 2]);
    nodesMm.push([x, y, z]);
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }

  const segments: FlexibleCableSegment[] = [];
  let solvedLengthMm = 0;
  for (let i = 0; i < N; i++) {
    const a = nodesMm[i], b = nodesMm[i + 1];
    const segLen = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    const arcStartMm = solvedLengthMm;
    solvedLengthMm += segLen;
    segments.push({
      index: i,
      startMm: a,
      endMm: b,
      lengthMm: segLen,
      restLengthMm: restSegMm,
      strain: (segLen - restSegMm) / restSegMm,
      arcStartMm,
      arcEndMm: solvedLengthMm,
    });
  }

  // Compute discrete osculating circle radius at every interior node and detect violations.
  const bendRadiusViolations: FlexibleCableBendViolation[] = [];
  let minObservedBendRadiusMm = Infinity;
  for (let i = 1; i < N; i++) {
    const p0 = nodesMm[i - 1], p1 = nodesMm[i], p2 = nodesMm[i + 1];
    const { radiusMm: rNode, bendAngleDeg } = computeDiscreteBendRadius(
      p0[0], p0[1], p0[2],
      p1[0], p1[1], p1[2],
      p2[0], p2[1], p2[2],
    );
    if (rNode < minObservedBendRadiusMm) minObservedBendRadiusMm = rNode;
    if (rNode + 1e-6 < minBendRadiusMm) {
      bendRadiusViolations.push({
        code: 'CABLE_MIN_BEND_RADIUS_VIOLATION',
        nodeIndex: i,
        positionMm: p1,
        arcLengthMm: segments[i - 1].arcEndMm,
        actualRadiusMm: rNode,
        minBendRadiusMm,
        deficitMm: minBendRadiusMm - rNode,
        bendAngleDeg,
      });
    }
  }

  // Collect active obstacle contacts (nodes or segments resting within contact band of an obstacle surface).
  const obstacleContacts: FlexibleCableObstacleContact[] = [];
  const contactDetectTol = Math.max(0.08, lengthToleranceMm * 2);
  if (obstacles.length > 0) {
    const bestByObsNode = new Map<string, { gap: number; contact: FlexibleCableObstacleContact }>();
    const recordContact = (
      obs: PreparedObstacle,
      nodeIndex: number,
      q: ClosestQuery,
    ): void => {
      const gap = q.signedDist - effectivePushRadiusMm;
      if (gap > contactDetectTol) return;
      const key = `${obs.id}:${nodeIndex}`;
      const existing = bestByObsNode.get(key);
      if (existing && existing.gap <= gap) return;
      bestByObsNode.set(key, {
        gap,
        contact: {
          obstacleId: obs.id,
          ...(obs.partId !== undefined ? { partId: obs.partId } : {}),
          nodeIndex,
          cablePointMm: [cleanZero(q.px), cleanZero(q.py), cleanZero(q.pz)],
          obstaclePointMm: [cleanZero(q.qx), cleanZero(q.qy), cleanZero(q.qz)],
          normalMm: [cleanZero(q.nx), cleanZero(q.ny), cleanZero(q.nz)],
          pushOutMm: Math.max(0, effectivePushRadiusMm - q.signedDist),
        },
      });
    };

    for (let i = 1; i < N; i++) {
      if (invMass[i] <= 0) continue;
      const p = nodesMm[i];
      for (const obs of obstacles) {
        recordContact(obs, i, pointToObstacleSigned(p[0], p[1], p[2], obs));
      }
    }
    for (let i = 0; i < N; i++) {
      if (invMass[i] <= 0 && invMass[i + 1] <= 0) continue;
      const a = nodesMm[i], b = nodesMm[i + 1];
      for (const obs of obstacles) {
        const q = segmentToObstacleSigned(a[0], a[1], a[2], b[0], b[1], b[2], obs);
        const nearestNode = q.segT < 0.5 ? i : i + 1;
        const clampedNode = Math.max(1, Math.min(N - 1, nearestNode));
        recordContact(obs, clampedNode, q);
      }
    }
    for (const entry of bestByObsNode.values()) {
      obstacleContacts.push(entry.contact);
    }
    obstacleContacts.sort((a, b) =>
      a.nodeIndex !== b.nodeIndex ? a.nodeIndex - b.nodeIndex : a.obstacleId.localeCompare(b.obstacleId),
    );
  }

  // Measure sag relative to straight anchor chord along gravity direction.
  let maxSagMm = 0;
  let lowestPointMm: CableVec3 = nodesMm[0];
  let maxGravityProj = -Infinity;
  for (let i = 0; i <= N; i++) {
    const p = nodesMm[i];
    const u = i / N;
    const baseX = startPos[0] + chordX * u;
    const baseY = startPos[1] + chordY * u;
    const baseZ = startPos[2] + chordZ * u;
    const sag = (p[0] - baseX) * gHat[0] + (p[1] - baseY) * gHat[1] + (p[2] - baseZ) * gHat[2];
    if (sag > maxSagMm) maxSagMm = sag;
    const gProj = p[0] * gHat[0] + p[1] * gHat[1] + p[2] * gHat[2];
    if (gProj > maxGravityProj) {
      maxGravityProj = gProj;
      lowestPointMm = p;
    }
  }

  return {
    id,
    radiusMm,
    minBendRadiusMm,
    linearDensityKgPerM,
    bendingStiffness,
    gravityMps2: [cleanZero(gravity[0]), cleanZero(gravity[1]), cleanZero(gravity[2])],
    segmentCount: N,
    nodesMm,
    segments,
    bendRadiusViolations,
    obstacleContacts,
    convergence: {
      converged: true,
      iterations: iterationsUsed,
      maxIterations,
      maxStepDisplacementMm,
      maxDistanceResidualMm,
      totalLengthErrorMm: Math.abs(solvedLengthMm - lengthMm),
      maxObstaclePenetrationMm,
      dtSec: dt,
    },
    metrics: {
      anchorDistanceMm,
      targetLengthMm: lengthMm,
      solvedLengthMm,
      slackMm,
      maxSagMm: cleanZero(maxSagMm),
      lowestPointMm,
      minObservedBendRadiusMm,
      bendViolationCount: bendRadiusViolations.length,
      obstacleContactCount: obstacleContacts.length,
      boundsMm: {
        min: [cleanZero(minX - radiusMm), cleanZero(minY - radiusMm), cleanZero(minZ - radiusMm)],
        max: [cleanZero(maxX + radiusMm), cleanZero(maxY + radiusMm), cleanZero(maxZ + radiusMm)],
      },
    },
  };
}

// ============================================================================
// Swept-Tube Clearance & Interference Integration
// ============================================================================

/**
 * Checks minimum surface-to-surface clearance and interference between a solved sagging
 * flexible cable (swept tube of outer radius `cable.radiusMm`) and surrounding solid
 * obstacle proxies. Every excluded segment or obstacle is explicitly reported (never silently dropped).
 */
export function checkFlexibleCableClearance(
  cable: FlexibleCableChainResult,
  obstacles: readonly FlexibleCableObstacleProxy[],
  options: FlexibleCableClearanceOptions = {},
): FlexibleCableClearanceReport {
  if (!cable || typeof cable !== 'object' || !Array.isArray(cable.segments) || cable.segments.length === 0) {
    throw refusal('CABLE_INVALID_PARAMETER', 'Solved FlexibleCableChainResult with non-empty segments is required.');
  }

  const minClearanceRequiredMm = options.minClearanceMm === undefined
    ? 0
    : assertFiniteNumber(options.minClearanceMm, 'minClearanceMm');
  if (minClearanceRequiredMm < 0) {
    throw refusal('CABLE_INVALID_PARAMETER', `minClearanceMm must be >= 0 (got ${minClearanceRequiredMm}).`);
  }

  const excludeAnchorZoneMm = options.excludeAnchorZoneMm === undefined
    ? 0
    : assertFiniteNumber(options.excludeAnchorZoneMm, 'excludeAnchorZoneMm');
  if (excludeAnchorZoneMm < 0) {
    throw refusal('CABLE_INVALID_PARAMETER', `excludeAnchorZoneMm must be >= 0 (got ${excludeAnchorZoneMm}).`);
  }

  const cableRadiusMm = options.cableRadiusMm === undefined
    ? cable.radiusMm
    : assertFiniteNumber(options.cableRadiusMm, 'cableRadiusMm');
  if (cableRadiusMm < 0) {
    throw refusal('CABLE_INVALID_PARAMETER', `cableRadiusMm must be >= 0 (got ${cableRadiusMm}).`);
  }

  const explicitSegExcl = new Set<number>();
  if (options.excludedSegmentIndices) {
    for (const segIdx of options.excludedSegmentIndices) {
      if (!Number.isInteger(segIdx) || segIdx < 0 || segIdx >= cable.segments.length) {
        throw refusal('CABLE_INVALID_PARAMETER', `excludedSegmentIndices contains out-of-range index ${String(segIdx)}.`);
      }
      explicitSegExcl.add(segIdx);
    }
  }
  const explicitObsExcl = new Set<string>(options.excludeObstacleIds ?? []);

  const preparedAll = prepareObstacles(obstacles);
  const excludedObstacles: FlexibleCableExcludedObstacle[] = [];
  const activeObstacles: PreparedObstacle[] = [];
  for (const obs of preparedAll) {
    if (explicitObsExcl.has(obs.id)) {
      excludedObstacles.push({
        obstacleId: obs.id,
        ...(obs.partId !== undefined ? { partId: obs.partId } : {}),
        reason: 'explicit_obstacle_exclusion',
      });
    } else {
      activeObstacles.push(obs);
    }
  }

  const totalArcLen = cable.metrics.solvedLengthMm;
  const excludedSegments: FlexibleCableExcludedSegment[] = [];
  const activeSegments: FlexibleCableSegment[] = [];
  for (const seg of cable.segments) {
    if (explicitSegExcl.has(seg.index)) {
      excludedSegments.push({
        segmentIndex: seg.index,
        arcStartMm: seg.arcStartMm,
        arcEndMm: seg.arcEndMm,
        reason: 'explicit_segment_exclusion',
      });
      continue;
    }
    if (excludeAnchorZoneMm > 0) {
      const segMidArc = 0.5 * (seg.arcStartMm + seg.arcEndMm);
      if (segMidArc < excludeAnchorZoneMm || (totalArcLen - segMidArc) < excludeAnchorZoneMm) {
        excludedSegments.push({
          segmentIndex: seg.index,
          arcStartMm: seg.arcStartMm,
          arcEndMm: seg.arcEndMm,
          reason: 'anchor_zone',
        });
        continue;
      }
    }
    activeSegments.push(seg);
  }

  const obstacleResults: FlexibleCableObstacleClearanceResult[] = [];
  const interferingPairs: FlexibleCableObstacleClearanceResult[] = [];
  const belowMinimumPairs: FlexibleCableObstacleClearanceResult[] = [];

  let globalMinClearance: number | null = null;
  let globalMinObsId: string | null = null;
  let globalMinSegIdx: number | null = null;
  let globalClosestCable: CableVec3 | null = null;
  let globalClosestObs: CableVec3 | null = null;

  if (activeSegments.length > 0) {
    for (const obs of activeObstacles) {
      let bestQuery: ClosestQuery | null = null;
      let bestSegIdx = -1;
      for (const seg of activeSegments) {
        const q = segmentToObstacleSigned(
          seg.startMm[0], seg.startMm[1], seg.startMm[2],
          seg.endMm[0], seg.endMm[1], seg.endMm[2],
          obs,
        );
        if (!bestQuery || q.signedDist < bestQuery.signedDist) {
          bestQuery = q;
          bestSegIdx = seg.index;
        }
      }
      if (!bestQuery) continue;
      const centerlineDistanceMm = bestQuery.signedDist;
      const clearanceMm = centerlineDistanceMm - cableRadiusMm;
      const penetrationMm = clearanceMm < 0 ? -clearanceMm : 0;
      const status: FlexibleCableObstacleClearanceResult['status'] =
        clearanceMm < -1e-6
          ? 'interference'
          : clearanceMm + 1e-6 < minClearanceRequiredMm
            ? 'below_minimum'
            : 'pass';
      const code: FlexibleCableObstacleClearanceResult['code'] =
        status === 'interference'
          ? 'CABLE_CLEARANCE_INTERFERENCE'
          : status === 'below_minimum'
            ? 'CABLE_CLEARANCE_BELOW_MINIMUM'
            : undefined;
      const cablePt: CableVec3 = [cleanZero(bestQuery.px), cleanZero(bestQuery.py), cleanZero(bestQuery.pz)];
      const obsPt: CableVec3 = [cleanZero(bestQuery.qx), cleanZero(bestQuery.qy), cleanZero(bestQuery.qz)];
      const entry: FlexibleCableObstacleClearanceResult = {
        obstacleId: obs.id,
        ...(obs.partId !== undefined ? { partId: obs.partId } : {}),
        obstacleKind: obs.kind,
        status,
        ...(code !== undefined ? { code } : {}),
        segmentIndex: bestSegIdx,
        centerlineDistanceMm: cleanZero(centerlineDistanceMm),
        clearanceMm: cleanZero(clearanceMm),
        penetrationMm: cleanZero(penetrationMm),
        closestCablePointMm: cablePt,
        closestObstaclePointMm: obsPt,
      };
      obstacleResults.push(entry);
      if (status === 'interference') interferingPairs.push(entry);
      else if (status === 'below_minimum') belowMinimumPairs.push(entry);

      if (globalMinClearance === null || clearanceMm < globalMinClearance) {
        globalMinClearance = cleanZero(clearanceMm);
        globalMinObsId = obs.id;
        globalMinSegIdx = bestSegIdx;
        globalClosestCable = cablePt;
        globalClosestObs = obsPt;
      }
    }
  }

  const noSegmentsChecked = activeObstacles.length > 0 && activeSegments.length === 0;
  return {
    cableId: cable.id,
    cableRadiusMm,
    minClearanceRequiredMm,
    passed: !noSegmentsChecked && interferingPairs.length === 0 && belowMinimumPairs.length === 0,
    checkedSegmentCount: activeSegments.length,
    totalSegmentCount: cable.segments.length,
    checkedObstacleCount: activeObstacles.length,
    minClearanceMm: globalMinClearance,
    minClearanceObstacleId: globalMinObsId,
    minClearanceSegmentIndex: globalMinSegIdx,
    closestCablePointMm: globalClosestCable,
    closestObstaclePointMm: globalClosestObs,
    interferingPairs,
    belowMinimumPairs,
    obstacleResults,
    excludedSegments,
    excludedObstacles,
  };
}

/**
 * End-to-end agent surface (#4937): solves the sagging 3D flexible cable chain between two
 * anchors and runs swept-tube clearance checks against surrounding assembly obstacles,
 * returning structured shape, minimum clearance, bend-radius violations, and exclusion audit.
 */
export function evaluateFlexibleCableRoute(
  input: FlexibleCableChainInput,
  clearanceOptions?: FlexibleCableClearanceOptions & {
    /** Optional separate obstacle set for clearance evaluation (defaults to input.obstacles). */
    readonly clearanceObstacles?: readonly FlexibleCableObstacleProxy[];
  },
): FlexibleCableRouteEvaluation {
  const cable = solveFlexibleCableChain(input);
  const checkObstacles = clearanceOptions?.clearanceObstacles ?? input.obstacles ?? [];
  const clearance = checkFlexibleCableClearance(cable, checkObstacles, clearanceOptions);
  const codeSet = new Set<FlexibleCableDiagnosticCode>();
  if (cable.bendRadiusViolations.length > 0) codeSet.add('CABLE_MIN_BEND_RADIUS_VIOLATION');
  if (clearance.interferingPairs.length > 0) codeSet.add('CABLE_CLEARANCE_INTERFERENCE');
  if (clearance.belowMinimumPairs.length > 0) codeSet.add('CABLE_CLEARANCE_BELOW_MINIMUM');
  if (clearance.checkedObstacleCount > 0 && clearance.checkedSegmentCount === 0) {
    codeSet.add('CABLE_CLEARANCE_NO_SEGMENTS_CHECKED');
  }
  return {
    cable,
    clearance,
    ok: codeSet.size === 0 && clearance.passed,
    violationCodes: [...codeSet],
  };
}
