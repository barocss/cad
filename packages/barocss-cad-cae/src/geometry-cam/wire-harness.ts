// CATIA Electrical Harness / SolidWorks Electrical 3D Routing (#2278 Item 4):
// 1. computeHarnessBundleDiameter (IPC/WHMA-A-620 multi-conductor bundle OD & minimum bend radius)
// 2. routeObstacleAvoidingHarness (3D 26-connected BVH A* pathfinding + visibility string-pulling +
//    smooth cubic B-spline centerline + bend-radius & obstacle-clearance audit + optional swept Brep)
import type { Curve, Point } from '@barocss/cad';
import type { Brep } from '@barocss/cad';
import { tessellateBrep } from '@barocss/cad/brep';
import { sweepSolid } from '@barocss/cad/brep';
import { nearestDistance2, rayHit, triangleBvh } from '@barocss/cad/mesh';
import type { TriangleBvh } from '@barocss/cad';
import { curveDomain, curveEvaluator } from '@barocss/cad';
import { add, cross, dot, len, scale, sub } from '@barocss/cad/plugin';

export interface HarnessConductorSpec {
  readonly name?: string;
  readonly outerDiameterMM: number;
  readonly count?: number;
}

export interface HarnessBundleReport {
  readonly conductorCount: number;
  readonly bundleDiameterMM: number;
  readonly recommendedMinBendRadiusMM: number;
  readonly crossSectionAreaMM2: number;
}

export interface HarnessPortSpec {
  readonly position: Point;
  /** Optional unit connector exit direction (points into free space away from connector housing). */
  readonly tangent?: Point;
  /** Straight strain-relief exit stub length along `tangent` (mm, default 0 when tangent omitted, else 10). */
  readonly stubLengthMM?: number;
}

export interface HarnessRoutingOptions {
  readonly start: HarnessPortSpec;
  readonly end: HarnessPortSpec;
  /** Optional 3D obstacle B-reps to avoid. */
  readonly obstacles?: readonly Brep[];
  /** Explicit bundle outer diameter in mm (or supply `conductors` to auto-compute). */
  readonly bundleDiameterMM?: number;
  readonly conductors?: readonly HarnessConductorSpec[];
  readonly sleeveWallMM?: number;
  /** Extra air clearance beyond bundle radius from every obstacle surface (mm, default 2.0). */
  readonly clearanceMM?: number;
  /** Minimum allowable centerline bend radius (mm, default 4 * bundleDiameterMM). */
  readonly minBendRadiusMM?: number;
  /** 3D A* voxel resolution in mm (default auto from bounding box). */
  readonly gridStepMM?: number;
  /** Maximum A* node expansions (default 60_000). */
  readonly maxExpansions?: number;
  /** Also build a watertight circular swept B-rep along the routed centerline (default false). */
  readonly buildBrep?: boolean;
  readonly id?: string;
}

export interface HarnessRouteReport {
  readonly routed: boolean;
  readonly bundleDiameterMM: number;
  readonly requiredClearanceMM: number;
  readonly requiredMinBendRadiusMM: number;
  readonly waypoints: readonly Point[];
  readonly centerline: Curve | null;
  readonly lengthMM: number;
  readonly minAchievedBendRadiusMM: number;
  readonly minObstacleClearanceMM: number;
  readonly bendRadiusSatisfied: boolean;
  readonly clearanceSatisfied: boolean;
  readonly brep?: Brep;
  readonly reason?: string;
}

interface ObstacleBvh {
  readonly bvh: TriangleBvh;
  readonly aabb: readonly [number, number, number, number, number, number];
}

const PROBE_DIR: Point = [0.5773502691896258, 0.7071067811865476, 0.4082482904638631];

/**
 * Compute multi-conductor wire harness bundle outer diameter and recommended minimum bend radius
 * per IPC/WHMA-A-620 circular bundle packing rules.
 */
export function computeHarnessBundleDiameter(
  conductors: readonly HarnessConductorSpec[],
  options: { readonly packingFactor?: number; readonly sleeveWallMM?: number; readonly bendRadiusMultiplier?: number } = {},
): HarnessBundleReport {
  if (conductors.length === 0) {
    throw new Error('computeHarnessBundleDiameter requires at least one conductor');
  }
  const packingFactor = options.packingFactor ?? 1.22;
  const sleeveWallMM = options.sleeveWallMM ?? 0;
  const bendMult = options.bendRadiusMultiplier ?? 5.0;

  let totalCount = 0;
  let sumD2 = 0;
  for (const c of conductors) {
    if (!(c.outerDiameterMM > 0)) throw new Error('conductor outerDiameterMM must be positive');
    const n = Math.max(1, Math.floor(c.count ?? 1));
    totalCount += n;
    sumD2 += n * c.outerDiameterMM * c.outerDiameterMM;
  }

  const coreDiam = totalCount === 1 ? Math.sqrt(sumD2) : Math.sqrt(packingFactor * sumD2);
  const bundleDiameterMM = coreDiam + 2 * sleeveWallMM;
  return {
    conductorCount: totalCount,
    bundleDiameterMM,
    recommendedMinBendRadiusMM: bendMult * bundleDiameterMM,
    crossSectionAreaMM2: Math.PI * (bundleDiameterMM * 0.5) ** 2,
  };
}

function unitVec(v: Point): Point {
  const l = len(v);
  return l > 1e-12 ? scale(v, 1 / l) : [1, 0, 0];
}

function prepareObstacles(obstacles: readonly Brep[]): ObstacleBvh[] {
  return obstacles.map((b) => {
    const mesh = tessellateBrep(b);
    const bvh = triangleBvh(mesh.positions, mesh.indices);
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let i = 0; i < mesh.positions.length; i += 3) {
      const x = mesh.positions[i], y = mesh.positions[i + 1], z = mesh.positions[i + 2];
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
    }
    return { bvh, aabb: [minX, minY, minZ, maxX, maxY, maxZ] };
  });
}

function isInsideObstacle(obs: ObstacleBvh, p: Point): boolean {
  const a = obs.aabb;
  if (p[0] < a[0] || p[0] > a[3] || p[1] < a[1] || p[1] > a[4] || p[2] < a[2] || p[2] > a[5]) return false;
  let hits = 0;
  let ox = p[0], oy = p[1], oz = p[2];
  const eps = 1e-5;
  for (let i = 0; i < 48; i++) {
    const t = rayHit(obs.bvh, [ox, oy, oz], PROBE_DIR, eps, -1);
    if (!Number.isFinite(t)) break;
    hits++;
    ox += PROBE_DIR[0] * (t + eps * 2);
    oy += PROBE_DIR[1] * (t + eps * 2);
    oz += PROBE_DIR[2] * (t + eps * 2);
  }
  return (hits & 1) === 1;
}

/** Signed clearance from centerline point `p` to the nearest obstacle surface (negative if inside an obstacle). */
function signedObstacleSurfaceDist(obstacles: readonly ObstacleBvh[], p: Point): number {
  if (obstacles.length === 0) return Number.POSITIVE_INFINITY;
  let minDist = Number.POSITIVE_INFINITY;
  for (const obs of obstacles) {
    if (isInsideObstacle(obs, p)) {
      const d = Math.sqrt(Math.max(0, nearestDistance2(obs.bvh, p[0], p[1], p[2])));
      if (-d < minDist) minDist = -d;
      continue;
    }
    // Quick AABB lower bound
    const a = obs.aabb;
    const dx = Math.max(a[0] - p[0], 0, p[0] - a[3]);
    const dy = Math.max(a[1] - p[1], 0, p[1] - a[4]);
    const dz = Math.max(a[2] - p[2], 0, p[2] - a[5]);
    const boxD = Math.hypot(dx, dy, dz);
    if (boxD >= minDist) continue;
    const d2 = nearestDistance2(obs.bvh, p[0], p[1], p[2], minDist * minDist);
    const d = Math.sqrt(Math.max(0, d2));
    if (d < minDist) minDist = d;
  }
  return minDist;
}

function segmentClearOfObstacles(
  obstacles: readonly ObstacleBvh[],
  a: Point,
  b: Point,
  safeRadius: number,
  stepMM: number,
): boolean {
  if (obstacles.length === 0) return true;
  const dist = len(sub(b, a));
  const steps = Math.max(2, Math.ceil(dist / Math.max(1, stepMM * 0.5)));
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const p: Point = [
      a[0] + (b[0] - a[0]) * t,
      a[1] + (b[1] - a[1]) * t,
      a[2] + (b[2] - a[2]) * t,
    ];
    if (signedObstacleSurfaceDist(obstacles, p) < safeRadius) return false;
  }
  return true;
}

/** Build a smooth clamped cubic B-spline curve using curvature-aware corner setbacks. */
function buildSmoothHarnessCurve(
  waypoints: readonly Point[],
  id: string,
  minSweepRadiusMM = 0,
): Curve {
  // Deduplicate near-coincident consecutive waypoints first
  const clean: Point[] = [];
  for (const pt of waypoints) {
    if (clean.length === 0 || len(sub(pt, clean[clean.length - 1])) > 1e-3) {
      clean.push(pt);
    }
  }
  if (clean.length < 2) {
    clean.push(waypoints[waypoints.length - 1]);
  }

  const cps: Point[] = [clean[0]];
  for (let i = 1; i < clean.length - 1; i++) {
    const prev = clean[i - 1];
    const cur = clean[i];
    const next = clean[i + 1];
    const vPrev = sub(cur, prev);
    const vNext = sub(next, cur);
    const dPrev = len(vPrev);
    const dNext = len(vNext);
    if (dPrev > 1e-4 && dNext > 1e-4) {
      const f1 = Math.min(0.3, 12 / dPrev);
      const f2 = Math.min(0.3, 12 / dNext);
      const l1Default = f1 * dPrev;
      const l2Default = f2 * dNext;
      const u1 = scale(vPrev, 1 / dPrev);
      const u2 = scale(vNext, 1 / dNext);
      const cosA = Math.max(-1, Math.min(1, dot(u1, u2)));
      const halfA = Math.acos(cosA) * 0.5;
      const cosH = Math.max(0.25, Math.cos(halfA));
      // Minimum setback so the cubic B-spline corner radius stays above minSweepRadiusMM
      // without self-intersecting the swept bundle tube (#4561), while preserving tight
      // obstacle-avoidance clearance on normal turns.
      const neededL = minSweepRadiusMM > 0 && Math.sin(halfA) > 1e-4
        ? (minSweepRadiusMM * Math.sin(halfA)) / (cosH * cosH)
        : 0;
      if (neededL > Math.min(l1Default, l2Default)) {
        const maxL1 = dPrev * 0.45;
        const maxL2 = dNext * 0.45;
        if (neededL <= maxL1 && neededL <= maxL2) {
          cps.push(
            add(cur, scale(u1, -neededL)),
            cur,
            add(cur, scale(u2, neededL)),
          );
        } else {
          // Short connector stub turning sharply: omit extra pinching control points so the
          // spline spans the full stub smoothly without dropping below the bundle tube radius.
          cps.push(cur);
        }
      } else {
        cps.push(
          add(cur, scale(sub(prev, cur), f1)),
          cur,
          add(cur, scale(sub(next, cur), f2)),
        );
      }
    } else {
      cps.push(cur);
    }
  }
  cps.push(clean[clean.length - 1]);

  const n = cps.length;
  const degree = Math.min(3, n - 1);
  const knotCount = n + degree + 1;
  const knots: number[] = [];
  const interior = knotCount - 2 * (degree + 1);
  for (let i = 0; i <= degree; i++) knots.push(0);
  for (let i = 1; i <= interior; i++) knots.push(i / (interior + 1));
  for (let i = 0; i <= degree; i++) knots.push(1);

  return {
    kind: 'curve',
    id,
    degree,
    knots,
    controlPoints: cps,
    weights: new Array<number>(n).fill(1),
  };
}

/** Min-heap priority queue for 3D A* search. */
class MinHeap<T> {
  private readonly items: { readonly key: number; readonly val: T }[] = [];
  get size(): number { return this.items.length; }
  push(key: number, val: T): void {
    this.items.push({ key, val });
    let i = this.items.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.items[p].key <= this.items[i].key) break;
      [this.items[p], this.items[i]] = [this.items[i], this.items[p]];
      i = p;
    }
  }
  pop(): T | undefined {
    if (this.items.length === 0) return undefined;
    const top = this.items[0].val;
    const last = this.items.pop()!;
    if (this.items.length > 0) {
      this.items[0] = last;
      let i = 0;
      const n = this.items.length;
      while (true) {
        let s = i;
        const l = 2 * i + 1;
        const r = 2 * i + 2;
        if (l < n && this.items[l].key < this.items[s].key) s = l;
        if (r < n && this.items[r].key < this.items[s].key) s = r;
        if (s === i) break;
        [this.items[i], this.items[s]] = [this.items[s], this.items[i]];
        i = s;
      }
    }
    return top;
  }
}

/**
 * 3D Obstacle-Avoiding Wire Harness Router:
 * Plans a collision-free 3D flexible cable/harness path between start and end connector ports
 * around arbitrary 3D obstacle B-reps using 26-connected A* + visibility string-pulling +
 * C2 cubic B-spline smoothing, auditing minimum bend radius & obstacle clearance.
 */
export function routeObstacleAvoidingHarness(options: HarnessRoutingOptions): HarnessRouteReport {
  const bundleDiameterMM =
    options.bundleDiameterMM ??
    (options.conductors
      ? computeHarnessBundleDiameter(options.conductors, { sleeveWallMM: options.sleeveWallMM }).bundleDiameterMM
      : 6.0);
  if (!(bundleDiameterMM > 0)) throw new Error('bundleDiameterMM must be positive');

  const clearanceMM = options.clearanceMM ?? 2.0;
  const requiredMinBendRadiusMM = options.minBendRadiusMM ?? 4.0 * bundleDiameterMM;
  const safeRadius = bundleDiameterMM * 0.5 + clearanceMM;
  const obstacles = prepareObstacles(options.obstacles ?? []);

  const startStubLen = options.start.tangent ? (options.start.stubLengthMM ?? 10) : 0;
  const endStubLen = options.end.tangent ? (options.end.stubLengthMM ?? 10) : 0;
  const startStubPt: Point =
    startStubLen > 0 && options.start.tangent
      ? add(options.start.position, scale(unitVec(options.start.tangent), startStubLen))
      : options.start.position;
  const endStubPt: Point =
    endStubLen > 0 && options.end.tangent
      ? add(options.end.position, scale(unitVec(options.end.tangent), endStubLen))
      : options.end.position;

  // Build search bounding box covering endpoints + all obstacles + generous routing margin
  let minX = Math.min(options.start.position[0], startStubPt[0], options.end.position[0], endStubPt[0]);
  let minY = Math.min(options.start.position[1], startStubPt[1], options.end.position[1], endStubPt[1]);
  let minZ = Math.min(options.start.position[2], startStubPt[2], options.end.position[2], endStubPt[2]);
  let maxX = Math.max(options.start.position[0], startStubPt[0], options.end.position[0], endStubPt[0]);
  let maxY = Math.max(options.start.position[1], startStubPt[1], options.end.position[1], endStubPt[1]);
  let maxZ = Math.max(options.start.position[2], startStubPt[2], options.end.position[2], endStubPt[2]);

  for (const obs of obstacles) {
    if (obs.aabb[0] < minX) minX = obs.aabb[0];
    if (obs.aabb[1] < minY) minY = obs.aabb[1];
    if (obs.aabb[2] < minZ) minZ = obs.aabb[2];
    if (obs.aabb[3] > maxX) maxX = obs.aabb[3];
    if (obs.aabb[4] > maxY) maxY = obs.aabb[4];
    if (obs.aabb[5] > maxZ) maxZ = obs.aabb[5];
  }

  const maxSpan = Math.max(maxX - minX, maxY - minY, maxZ - minZ, 20);
  const step = options.gridStepMM ?? Math.max(3, Math.min(12, maxSpan / 22));
  if (!Number.isFinite(step) || !(step > 0)) {
    throw new RangeError(`gridStepMM must be a positive finite number (got ${step})`);
  }
  const pad = Math.max(safeRadius * 3, step * 3);
  minX -= pad; minY -= pad; minZ -= pad;
  maxX += pad; maxY += pad; maxZ += pad;

  const nx = Math.max(3, Math.ceil((maxX - minX) / step) + 1);
  const ny = Math.max(3, Math.ceil((maxY - minY) / step) + 1);
  const nz = Math.max(3, Math.ceil((maxZ - minZ) / step) + 1);
  if (!Number.isFinite(nx) || !Number.isFinite(ny) || !Number.isFinite(nz) || nx * ny * nz > 10_000_000) {
    throw new RangeError(`wire harness routing grid (${nx}×${ny}×${nz}) exceeds safe limit for gridStepMM=${step}`);
  }

  const toGrid = (p: Point): [number, number, number] => [
    Math.max(0, Math.min(nx - 1, Math.round((p[0] - minX) / step))),
    Math.max(0, Math.min(ny - 1, Math.round((p[1] - minY) / step))),
    Math.max(0, Math.min(nz - 1, Math.round((p[2] - minZ) / step))),
  ];
  const toWorld = (ix: number, iy: number, iz: number): Point => [
    minX + ix * step,
    minY + iy * step,
    minZ + iz * step,
  ];
  const cellId = (ix: number, iy: number, iz: number): number => (ix * ny + iy) * nz + iz;

  // Fast path: direct line-of-sight between stub endpoints!
  let rawPath: Point[] | null = null;
  if (segmentClearOfObstacles(obstacles, startStubPt, endStubPt, safeRadius, step)) {
    rawPath = [startStubPt, endStubPt];
  } else {
    // 26-connected 3D A* search with lazy cached obstacle clearance checks
    const startCell = toGrid(startStubPt);
    const goalCell = toGrid(endStubPt);
    const startKey = cellId(startCell[0], startCell[1], startCell[2]);
    const goalKey = cellId(goalCell[0], goalCell[1], goalCell[2]);

    const freeCache = new Map<number, boolean>();
    const isCellFree = (ix: number, iy: number, iz: number, key: number): boolean => {
      if (key === startKey || key === goalKey) return true;
      const hit = freeCache.get(key);
      if (hit !== undefined) return hit;
      const free = signedObstacleSurfaceDist(obstacles, toWorld(ix, iy, iz)) >= safeRadius;
      freeCache.set(key, free);
      return free;
    };

    const gScore = new Map<number, number>([[startKey, 0]]);
    const parent = new Map<number, number>();
    const open = new MinHeap<number>();
    const heur = (ix: number, iy: number, iz: number): number =>
      Math.hypot(ix - goalCell[0], iy - goalCell[1], iz - goalCell[2]) * step;
    open.push(heur(startCell[0], startCell[1], startCell[2]), startKey);

    const maxExp = options.maxExpansions ?? 60_000;
    let expansions = 0;
    let found = false;

    while (open.size > 0 && expansions < maxExp) {
      const cur = open.pop()!;
      if (cur === goalKey) {
        found = true;
        break;
      }
      expansions++;
      const curG = gScore.get(cur) ?? Infinity;
      const iz = cur % nz;
      const tmp = (cur - iz) / nz;
      const iy = tmp % ny;
      const ix = (tmp - iy) / ny;

      for (let dx = -1; dx <= 1; dx++) {
        const jx = ix + dx;
        if (jx < 0 || jx >= nx) continue;
        for (let dy = -1; dy <= 1; dy++) {
          const jy = iy + dy;
          if (jy < 0 || jy >= ny) continue;
          for (let dz = -1; dz <= 1; dz++) {
            if (dx === 0 && dy === 0 && dz === 0) continue;
            const jz = iz + dz;
            if (jz < 0 || jz >= nz) continue;
            const nKey = cellId(jx, jy, jz);
            const stepCost = Math.hypot(dx, dy, dz) * step;
            const tentative = curG + stepCost;
            if (tentative >= (gScore.get(nKey) ?? Infinity) - 1e-9) continue;
            if (!isCellFree(jx, jy, jz, nKey)) continue;
            gScore.set(nKey, tentative);
            parent.set(nKey, cur);
            open.push(tentative + heur(jx, jy, jz), nKey);
          }
        }
      }
    }

    if (found) {
      const chain: Point[] = [];
      let cur: number | undefined = goalKey;
      while (cur !== undefined) {
        const iz = cur % nz;
        const tmp = (cur - iz) / nz;
        const iy = tmp % ny;
        const ix = (tmp - iy) / ny;
        chain.push(toWorld(ix, iy, iz));
        cur = parent.get(cur);
      }
      chain.reverse();
      chain[0] = startStubPt;
      chain[chain.length - 1] = endStubPt;
      rawPath = chain;
    }
  }

  if (!rawPath) {
    return {
      routed: false,
      bundleDiameterMM,
      requiredClearanceMM: clearanceMM,
      requiredMinBendRadiusMM,
      waypoints: [],
      centerline: null,
      lengthMM: 0,
      minAchievedBendRadiusMM: 0,
      minObstacleClearanceMM: Number.NEGATIVE_INFINITY,
      bendRadiusSatisfied: false,
      clearanceSatisfied: false,
      reason: 'no obstacle-free 3D path found within search bounds',
    };
  }

  // Visibility string-pulling shortcut to eliminate voxel staircases
  const shortened: Point[] = [rawPath[0]];
  let anchor = 0;
  while (anchor < rawPath.length - 1) {
    let furthest = anchor + 1;
    for (let j = rawPath.length - 1; j > anchor + 1; j--) {
      if (segmentClearOfObstacles(obstacles, rawPath[anchor], rawPath[j], safeRadius, step)) {
        furthest = j;
        break;
      }
    }
    shortened.push(rawPath[furthest]);
    anchor = furthest;
  }

  // Prepend/append connector exit stubs if tangents were specified
  const waypoints: Point[] = [];
  if (startStubLen > 0) waypoints.push(options.start.position);
  waypoints.push(...shortened);
  if (endStubLen > 0) waypoints.push(options.end.position);

  const evaluateCurveMetrics = (curve: Curve) => {
    const [ct0, ct1] = curveDomain(curve);
    const evalCurve = curveEvaluator(curve);
    const sampleN = 96;
    const h = (ct1 - ct0) * 1e-4;
    let totalLen = 0;
    let minBendR = Number.POSITIVE_INFINITY;
    let minClear = Number.POSITIVE_INFINITY;
    let prevPt: Point | null = null;
    for (let i = 0; i <= sampleN; i++) {
      const t = ct0 + ((ct1 - ct0) * i) / sampleN;
      const p = evalCurve(t);
      if (prevPt) totalLen += len(sub(p, prevPt));
      prevPt = p;
      if (obstacles.length > 0) {
        const surfDist = signedObstacleSurfaceDist(obstacles, p);
        const jacketClearance = surfDist - bundleDiameterMM * 0.5;
        if (jacketClearance < minClear) minClear = jacketClearance;
      }
      if (i > 0 && i < sampleN) {
        const pm = evalCurve(Math.max(ct0, t - h));
        const pp = evalCurve(Math.min(ct1, t + h));
        const d1 = scale(sub(pp, pm), 1 / (2 * h));
        const d2 = scale(add(sub(pp, scale(p, 2)), pm), 1 / (h * h));
        const sp = len(d1);
        if (sp > 1e-9) {
          const kappa = len(cross(d1, d2)) / (sp * sp * sp);
          if (kappa > 1e-7) {
            const r = 1 / kappa;
            if (r < minBendR) minBendR = r;
          }
        }
      }
    }
    return { t0: ct0, t1: ct1, evalC: evalCurve, lengthMM: totalLen, minAchievedBendRadiusMM: minBendR, minObstacleClearanceMM: minClear };
  };

  let centerline = buildSmoothHarnessCurve(
    waypoints,
    options.id ?? 'wire_harness_centerline',
    bundleDiameterMM * 0.65,
  );
  let metrics = evaluateCurveMetrics(centerline);

  let brep: Brep | undefined;
  let brepWarning: string | undefined;
  if (options.buildBrep) {
    const r = bundleDiameterMM * 0.5;
    const segs = 16;
    const outer: [number, number][] = Array.from({ length: segs }, (_, i) => {
      const a = (2 * Math.PI * i) / segs;
      return [r * Math.cos(a), r * Math.sin(a)];
    });
    const trySweep = (curve: Curve, m: typeof metrics): Brep => {
      const tStart = unitVec(sub(m.evalC(m.t0 + (m.t1 - m.t0) * 0.01), m.evalC(m.t0)));
      const hint: Point = Math.abs(tStart[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
      const xAxis = unitVec(sub(hint, scale(tStart, dot(hint, tStart))));
      const yAxis = unitVec(cross(tStart, xAxis));
      return sweepSolid({
        id: options.id ?? 'wire_harness',
        outer,
        xAxis,
        yAxis,
        path: curve,
      });
    };
    try {
      brep = trySweep(centerline, metrics);
    } catch (firstErr) {
      // Retry with wider bend-radius relaxation when a short connector stub pinched below bundle radius (#4561).
      const relaxedRadius = Math.max(requiredMinBendRadiusMM, bundleDiameterMM * 1.25);
      const relaxedCurve = buildSmoothHarnessCurve(
        waypoints,
        options.id ?? 'wire_harness_centerline',
        relaxedRadius,
      );
      const relaxedMetrics = evaluateCurveMetrics(relaxedCurve);
      try {
        brep = trySweep(relaxedCurve, relaxedMetrics);
        centerline = relaxedCurve;
        metrics = relaxedMetrics;
      } catch (retryErr) {
        brepWarning = retryErr instanceof Error ? retryErr.message : String(firstErr);
      }
    }
  }

  return {
    routed: true,
    bundleDiameterMM,
    requiredClearanceMM: clearanceMM,
    requiredMinBendRadiusMM,
    waypoints,
    centerline,
    lengthMM: metrics.lengthMM,
    minAchievedBendRadiusMM: metrics.minAchievedBendRadiusMM,
    minObstacleClearanceMM: metrics.minObstacleClearanceMM,
    bendRadiusSatisfied: metrics.minAchievedBendRadiusMM >= requiredMinBendRadiusMM - 1e-3,
    clearanceSatisfied: metrics.minObstacleClearanceMM >= clearanceMM - 0.5,
    ...(brep ? { brep } : {}),
    ...(brepWarning ? { reason: brepWarning } : {}),
  };
}
