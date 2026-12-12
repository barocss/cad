// CATIA DMU Space Analysis (Clash/Clearance) / SolidWorks Interference & Clearance Verification (#2261 Item 4):
// 1. analyzeAssemblyClearanceMatrix — all-pairs exact BVH surface clearance + ray-parity volumetric clash vs flush touch
// 2. sweepMotionClearance — dynamic multi-frame rigid-body trajectory collision & minimum dynamic clearance sweep
import type { Point } from '@barocss/cad';
import type { Brep } from '@barocss/cad';
import { tessellateBrep } from '@barocss/cad/brep';
import type { BrepMesh } from '@barocss/cad';
import { meshClearance } from '@barocss/cad/mesh';
import { rayHit, triangleBvh } from '@barocss/cad/mesh';
import type { TriangleBvh } from '@barocss/cad';
import { cross, dot, len, scale, sub } from '@barocss/cad/plugin';

export interface RigidPlacement {
  /** 3x3 row-major rotation matrix (defaults to identity). */
  readonly rotation?: readonly number[];
  /** 3D translation vector in mm (defaults to [0, 0, 0]). */
  readonly translation?: Point;
}

export interface ClearanceComponent {
  readonly id: string;
  readonly brep: Brep;
  readonly transform?: RigidPlacement;
}

export type ClearanceStatus = 'clash' | 'touch' | 'clearance-violation' | 'clear';

export interface ClearancePairReport {
  readonly idA: string;
  readonly idB: string;
  readonly status: ClearanceStatus;
  /** Exact surface-to-surface minimum distance in mm (0 for touch/clash, negative/0 for nested containment). */
  readonly distanceMM: number;
  /** Closest witness point on component A (world coordinates, mm). */
  readonly pointA: Point | null;
  /** Closest witness point on component B (world coordinates, mm). */
  readonly pointB: Point | null;
  /** True when component A and B share positive overlapping interior volume (including full containment). */
  readonly volumetricOverlap: boolean;
}

export interface AssemblyClearanceOptions {
  /** Minimum allowable gap between non-touching parts before flagging 'clearance-violation' (mm, default 0.5). */
  readonly minClearanceMM?: number;
  /** Distance threshold below which non-overlapping faces are classified as 'touch' (mm, default 1e-2). */
  readonly touchToleranceMM?: number;
  /** Optional list of intentionally mated/fastened component ID pairs to exclude from clash/clearance checks. */
  readonly ignorePairs?: readonly (readonly [string, string])[];
}

export interface AssemblyClearanceMatrixReport {
  readonly componentIds: readonly string[];
  readonly pairs: readonly ClearancePairReport[];
  /** Symmetric N x N distance matrix (0 on diagonal, Infinity for ignored pairs). */
  readonly distanceMatrixMM: readonly (readonly number[])[];
  readonly clashes: readonly ClearancePairReport[];
  readonly clearanceViolations: readonly ClearancePairReport[];
  readonly touches: readonly ClearancePairReport[];
  readonly globalMinClearanceMM: number;
  readonly collisionFree: boolean;
  readonly clearancePassed: boolean;
}

export interface MotionClearanceFrame {
  readonly time: number;
  readonly transforms: Readonly<Record<string, RigidPlacement>>;
}

export interface MotionFrameClearanceSummary {
  readonly time: number;
  readonly collisionFree: boolean;
  readonly minClearanceMM: number;
  readonly worstPair: readonly [string, string] | null;
  readonly clashCount: number;
  readonly violationCount: number;
}

export interface MotionClearanceSweepReport {
  readonly frameCount: number;
  readonly collisionFree: boolean;
  readonly clearancePassed: boolean;
  readonly firstClashTime: number | null;
  readonly firstClashPair: readonly [string, string] | null;
  readonly minDynamicClearanceMM: number;
  readonly minClearanceTime: number | null;
  readonly minClearancePair: readonly [string, string] | null;
  readonly frames: readonly MotionFrameClearanceSummary[];
}

interface PreparedBody {
  readonly id: string;
  readonly positions: Float64Array;
  readonly indices: Uint32Array;
  readonly bvh: TriangleBvh;
  readonly aabb: readonly [number, number, number, number, number, number];
  /** Interior-offset probe points (shifted slightly inward along outward triangle normals) for clash vs touch tests. */
  readonly inwardProbes: readonly Point[];
}

const PROBE_RAY_DIR: Point = [0.5773502691896258, 0.7071067811865476, 0.4082482904638631];
const PROBE_RAY_DIR_2: Point = [-0.4082482904638631, 0.5773502691896258, -0.7071067811865476];

function transformPositions(base: Float64Array, tr?: RigidPlacement): Float64Array {
  if (!tr || (!tr.rotation && !tr.translation)) {
    return base;
  }
  const R = tr.rotation ?? [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const t = tr.translation ?? [0, 0, 0];
  const out = new Float64Array(base.length);
  for (let i = 0; i < base.length; i += 3) {
    const x = base[i], y = base[i + 1], z = base[i + 2];
    out[i] = R[0] * x + R[1] * y + R[2] * z + t[0];
    out[i + 1] = R[3] * x + R[4] * y + R[5] * z + t[1];
    out[i + 2] = R[6] * x + R[7] * y + R[8] * z + t[2];
  }
  return out;
}

function computeAabb(pos: Float64Array): readonly [number, number, number, number, number, number] {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < pos.length; i += 3) {
    const x = pos[i], y = pos[i + 1], z = pos[i + 2];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  return [minX, minY, minZ, maxX, maxY, maxZ];
}

function aabbDisjoint(
  a: readonly [number, number, number, number, number, number],
  b: readonly [number, number, number, number, number, number],
  pad = 0,
): boolean {
  return (
    a[3] + pad < b[0] || b[3] + pad < a[0] ||
    a[4] + pad < b[1] || b[4] + pad < a[1] ||
    a[5] + pad < b[2] || b[5] + pad < a[2]
  );
}

function buildInwardProbes(pos: Float64Array, idx: Uint32Array, shrinkMM: number): Point[] {
  const probes: Point[] = [];
  const triCount = Math.floor(idx.length / 3);
  const step = Math.max(1, Math.floor(triCount / 96));
  for (let t = 0; t < triCount; t += step) {
    const i0 = idx[3 * t] * 3;
    const i1 = idx[3 * t + 1] * 3;
    const i2 = idx[3 * t + 2] * 3;
    const a: Point = [pos[i0], pos[i0 + 1], pos[i0 + 2]];
    const b: Point = [pos[i1], pos[i1 + 1], pos[i1 + 2]];
    const c: Point = [pos[i2], pos[i2 + 1], pos[i2 + 2]];
    const cr = cross(sub(b, a), sub(c, a));
    const cl = len(cr);
    if (!(cl > 1e-14)) continue;
    const n = scale(cr, 1 / cl);
    // Centroid shifted slightly inward (-shrinkMM * n) stays strictly INSIDE the solid,
    // so flush coplanar touching faces never false-trigger volumetric overlap!
    const cx = (a[0] + b[0] + c[0]) / 3 - n[0] * shrinkMM;
    const cy = (a[1] + b[1] + c[1]) / 3 - n[1] * shrinkMM;
    const cz = (a[2] + b[2] + c[2]) / 3 - n[2] * shrinkMM;
    probes.push([cx, cy, cz]);
  }
  return probes;
}

function prepareBodyFromMesh(id: string, baseMesh: BrepMesh, tr: RigidPlacement | undefined, shrinkMM: number): PreparedBody {
  const positions = transformPositions(baseMesh.positions, tr);
  const bvh = triangleBvh(positions, baseMesh.indices);
  const aabb = computeAabb(positions);
  const inwardProbes = buildInwardProbes(positions, baseMesh.indices, shrinkMM);
  return { id, positions, indices: baseMesh.indices, bvh, aabb, inwardProbes };
}

/** Count ray hits against a closed mesh BVH along `dir` by advancing past each hit to determine odd/even parity. */
function isPointInsideClosedBvh(
  bvh: TriangleBvh,
  aabb: readonly [number, number, number, number, number, number],
  p: Point,
  dir: Point,
): boolean {
  if (p[0] < aabb[0] || p[0] > aabb[3] || p[1] < aabb[1] || p[1] > aabb[4] || p[2] < aabb[2] || p[2] > aabb[5]) {
    return false;
  }
  let hits = 0;
  let ox = p[0];
  let oy = p[1];
  let oz = p[2];
  const eps = 1e-5;
  for (let iter = 0; iter < 64; iter++) {
    const t = rayHit(bvh, [ox, oy, oz], dir, eps, -1);
    if (!Number.isFinite(t)) break;
    hits++;
    ox += dir[0] * (t + eps * 2);
    oy += dir[1] * (t + eps * 2);
    oz += dir[2] * (t + eps * 2);
  }
  return (hits & 1) === 1;
}

function pointStrictlyInside(body: PreparedBody, p: Point): boolean {
  if (!isPointInsideClosedBvh(body.bvh, body.aabb, p, PROBE_RAY_DIR)) return false;
  return isPointInsideClosedBvh(body.bvh, body.aabb, p, PROBE_RAY_DIR_2);
}

/**
 * Determine whether two bodies share positive overlapping interior volume:
 * 1. Tests inward-offset triangle probes of A inside B and B inside A (catches both partial overlaps & 100% nesting).
 * 2. When surfaces cross (`surfaceDist === 0`), tests inward offsets from the crossing witness triangles
 *    to also catch skew edge-crossings (e.g., two perpendicular bars intersecting in an X).
 */
function hasVolumetricOverlap(
  a: PreparedBody,
  b: PreparedBody,
  surfaceDist: number,
  witnessPoint: Point | null,
  triA: number,
  triB: number,
  shrinkMM: number,
): boolean {
  if (aabbDisjoint(a.aabb, b.aabb, -shrinkMM * 0.5)) return false;

  for (const p of a.inwardProbes) {
    if (pointStrictlyInside(b, p)) return true;
  }
  for (const p of b.inwardProbes) {
    if (pointStrictlyInside(a, p)) return true;
  }

  // Additional local check around the crossing witness point when triangles intersect
  if (surfaceDist <= 1e-7 && witnessPoint && triA >= 0 && triB >= 0) {
    const triNormal = (body: PreparedBody, tri: number): Point => {
      const i0 = body.indices[3 * tri] * 3;
      const i1 = body.indices[3 * tri + 1] * 3;
      const i2 = body.indices[3 * tri + 2] * 3;
      const pa: Point = [body.positions[i0], body.positions[i0 + 1], body.positions[i0 + 2]];
      const pb: Point = [body.positions[i1], body.positions[i1 + 1], body.positions[i1 + 2]];
      const pc: Point = [body.positions[i2], body.positions[i2 + 1], body.positions[i2 + 2]];
      const cr = cross(sub(pb, pa), sub(pc, pa));
      const cl = len(cr);
      return cl > 1e-14 ? scale(cr, 1 / cl) : [0, 0, 1];
    };
    const nA = triNormal(a, triA);
    const nB = triNormal(b, triB);
    // Step slightly inward into BOTH solids along -(nA + nB)
    const dir = scale([-(nA[0] + nB[0]), -(nA[1] + nB[1]), -(nA[2] + nB[2])], 1);
    const dl = len(dir);
    if (dl > 1e-6) {
      const u = scale(dir, shrinkMM / dl);
      const probe: Point = [witnessPoint[0] + u[0], witnessPoint[1] + u[1], witnessPoint[2] + u[2]];
      if (pointStrictlyInside(a, probe) && pointStrictlyInside(b, probe)) return true;
    }
    // Check non-parallel crossing: step along nA x nB? Even better: test -nA * shrink and -nB * shrink
    if (Math.abs(dot(nA, nB)) < 0.995) {
      const pIntoA: Point = [
        witnessPoint[0] - nA[0] * shrinkMM - nB[0] * shrinkMM,
        witnessPoint[1] - nA[1] * shrinkMM - nB[1] * shrinkMM,
        witnessPoint[2] - nA[2] * shrinkMM - nB[2] * shrinkMM,
      ];
      if (pointStrictlyInside(a, pIntoA) && pointStrictlyInside(b, pIntoA)) return true;
    }
  }

  return false;
}

function pairKey(a: string, b: string): string {
  return a < b ? `${a}\0${b}` : `${b}\0${a}`;
}

function evaluatePreparedMatrix(
  bodies: readonly PreparedBody[],
  options: AssemblyClearanceOptions,
  shrinkMM: number,
): AssemblyClearanceMatrixReport {
  const minClearanceMM = options.minClearanceMM ?? 0.5;
  const touchTolMM = options.touchToleranceMM ?? 1e-2;
  const ignored = new Set<string>((options.ignorePairs ?? []).map(([a, b]) => pairKey(a, b)));

  const n = bodies.length;
  const componentIds = bodies.map((b) => b.id);
  const distanceMatrixMM: number[][] = Array.from({ length: n }, (_, i) =>
    Array.from({ length: n }, (__, j) => (i === j ? 0 : Number.POSITIVE_INFINITY)),
  );

  const pairs: ClearancePairReport[] = [];
  const clashes: ClearancePairReport[] = [];
  const clearanceViolations: ClearancePairReport[] = [];
  const touches: ClearancePairReport[] = [];
  let globalMinClearanceMM = Number.POSITIVE_INFINITY;

  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const a = bodies[i];
      const b = bodies[j];
      if (ignored.has(pairKey(a.id, b.id))) continue;

      const mc = meshClearance(a.positions, a.indices, b.positions, b.indices, {
        bvhA: a.bvh,
        bvhB: b.bvh,
      });
      const ptA: Point | null = mc.pointA ? [mc.pointA[0], mc.pointA[1], mc.pointA[2]] : null;
      const ptB: Point | null = mc.pointB ? [mc.pointB[0], mc.pointB[1], mc.pointB[2]] : null;

      // Test volumetric overlap when surfaces touch/cross OR when AABBs overlap (catches 100% nested containment!)
      const mayOverlap = mc.distance <= touchTolMM || !aabbDisjoint(a.aabb, b.aabb, 0);
      const volumetricOverlap = mayOverlap
        ? hasVolumetricOverlap(a, b, mc.distance, ptA, mc.triangleA, mc.triangleB, shrinkMM)
        : false;

      let status: ClearanceStatus;
      let effectiveDist = mc.distance;
      if (volumetricOverlap) {
        status = 'clash';
        effectiveDist = 0;
      } else if (mc.distance <= touchTolMM) {
        status = 'touch';
      } else if (mc.distance < minClearanceMM) {
        status = 'clearance-violation';
      } else {
        status = 'clear';
      }

      distanceMatrixMM[i][j] = effectiveDist;
      distanceMatrixMM[j][i] = effectiveDist;
      if (effectiveDist < globalMinClearanceMM) globalMinClearanceMM = effectiveDist;

      const report: ClearancePairReport = {
        idA: a.id,
        idB: b.id,
        status,
        distanceMM: effectiveDist,
        pointA: ptA,
        pointB: ptB,
        volumetricOverlap,
      };
      pairs.push(report);
      if (status === 'clash') clashes.push(report);
      else if (status === 'clearance-violation') clearanceViolations.push(report);
      else if (status === 'touch') touches.push(report);
    }
  }

  return {
    componentIds,
    pairs,
    distanceMatrixMM,
    clashes,
    clearanceViolations,
    touches,
    globalMinClearanceMM: Number.isFinite(globalMinClearanceMM) ? globalMinClearanceMM : 0,
    collisionFree: clashes.length === 0,
    clearancePassed: clashes.length === 0 && clearanceViolations.length === 0,
  };
}

/**
 * CATIA DMU Space / SolidWorks Interference & Clearance Verification:
 * Computes the exact all-pairs BVH surface-to-surface clearance matrix across N B-rep components,
 * distinguishing volumetric `clash` (including full containment) from flush mating `touch`,
 * `clearance-violation`, and `clear`, with exact closest-point witness pairs.
 */
export function analyzeAssemblyClearanceMatrix(
  components: readonly ClearanceComponent[],
  options: AssemblyClearanceOptions = {},
): AssemblyClearanceMatrixReport {
  const touchTolMM = options.touchToleranceMM ?? 1e-2;
  const shrinkMM = Math.max(touchTolMM * 2, 0.02);
  const bodies = components.map((c) => {
    const mesh = tessellateBrep(c.brep);
    return prepareBodyFromMesh(c.id, mesh, c.transform, shrinkMM);
  });
  return evaluatePreparedMatrix(bodies, options, shrinkMM);
}

/**
 * Dynamic Multi-Frame Motion Clearance & Collision Sweep:
 * Tessellates each assembly component once, rigidly updates moving poses across all motion frames,
 * and reports the global minimum dynamic clearance and first collision timestamp/pair.
 */
export function sweepMotionClearance(
  components: readonly ClearanceComponent[],
  frames: readonly MotionClearanceFrame[],
  options: AssemblyClearanceOptions = {},
): MotionClearanceSweepReport {
  const touchTolMM = options.touchToleranceMM ?? 1e-2;
  const shrinkMM = Math.max(touchTolMM * 2, 0.02);

  // Tessellate every component ONCE and cache static prepared bodies
  const baseMeshes = new Map<string, BrepMesh>();
  const staticBodies = new Map<string, PreparedBody>();
  for (const c of components) {
    const mesh = tessellateBrep(c.brep);
    baseMeshes.set(c.id, mesh);
    staticBodies.set(c.id, prepareBodyFromMesh(c.id, mesh, c.transform, shrinkMM));
  }

  const summaries: MotionFrameClearanceSummary[] = [];
  let firstClashTime: number | null = null;
  let firstClashPair: readonly [string, string] | null = null;
  let minDynamicClearanceMM = Number.POSITIVE_INFINITY;
  let minClearanceTime: number | null = null;
  let minClearancePair: readonly [string, string] | null = null;
  let anyViolation = false;

  for (const frame of frames) {
    const frameBodies = components.map((c) => {
      const override = frame.transforms[c.id];
      if (!override) return staticBodies.get(c.id)!;
      return prepareBodyFromMesh(c.id, baseMeshes.get(c.id)!, override, shrinkMM);
    });

    const mat = evaluatePreparedMatrix(frameBodies, options, shrinkMM);
    let worstPair: readonly [string, string] | null = null;
    let frameMin = Number.POSITIVE_INFINITY;
    for (const p of mat.pairs) {
      if (p.distanceMM < frameMin) {
        frameMin = p.distanceMM;
        worstPair = [p.idA, p.idB];
      }
    }
    const cleanMin = Number.isFinite(frameMin) ? frameMin : 0;

    if (mat.clashes.length > 0 && firstClashTime === null) {
      firstClashTime = frame.time;
      firstClashPair = [mat.clashes[0].idA, mat.clashes[0].idB];
    }
    if (mat.clearanceViolations.length > 0) anyViolation = true;
    if (cleanMin < minDynamicClearanceMM) {
      minDynamicClearanceMM = cleanMin;
      minClearanceTime = frame.time;
      minClearancePair = worstPair;
    }

    summaries.push({
      time: frame.time,
      collisionFree: mat.collisionFree,
      minClearanceMM: cleanMin,
      worstPair,
      clashCount: mat.clashes.length,
      violationCount: mat.clearanceViolations.length,
    });
  }

  return {
    frameCount: frames.length,
    collisionFree: firstClashTime === null,
    clearancePassed: firstClashTime === null && !anyViolation,
    firstClashTime,
    firstClashPair,
    minDynamicClearanceMM: Number.isFinite(minDynamicClearanceMM) ? minDynamicClearanceMM : 0,
    minClearanceTime,
    minClearancePair,
    frames: summaries,
  };
}
