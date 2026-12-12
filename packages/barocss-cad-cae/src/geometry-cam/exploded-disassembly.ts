// SolidWorks Exploded View / Autodesk Inventor Presentation — Automated Disassembly Sequence Planner (#2278 Item 2):
// Builds the 3D Directional Blocking Graph (DBG) via BVH ray-casting across canonical extraction axes,
// solves a collision-free disassembly/assembly sequence, detects interlocked parts, and computes
// non-overlapping exploded-view offsets & trail lines.
import type { Point } from '@barocss/cad';
import type { Brep } from '@barocss/cad';
import { tessellateBrep } from '@barocss/cad/brep';
import { brepMassProperties } from '@barocss/cad/brep';
import { rayHit, triangleBvh } from '@barocss/cad/mesh';
import type { TriangleBvh } from '@barocss/cad';
import { add, cross, dot, len, scale, sub } from '@barocss/cad/plugin';

export interface AssemblyBodyTransform {
  readonly rotation?: readonly number[];
  readonly translation?: Point;
}

export interface ExplodeComponentInput {
  readonly id: string;
  readonly brep: Brep;
  readonly transform?: AssemblyBodyTransform;
}

export interface ExplodedAssemblyOptions {
  /** Component ID kept stationary as the assembly anchor (defaults to largest-volume body). */
  readonly baseComponentId?: string;
  /** Minimum gap between exploded parts along shared extraction axes (mm, default 25). */
  readonly explodeGapMM?: number;
  /** Surface inward shrink epsilon to allow snug sliding clearances (e.g., pin in bore) without false blocking (mm, default 0.05). */
  readonly slidingToleranceMM?: number;
  /** Custom candidate extraction directions (defaults to canonical ±Z, ±X, ±Y). */
  readonly directions?: readonly Point[];
}

export interface DisassemblyStep {
  readonly stepIndex: number;
  readonly componentId: string;
  readonly direction: Point;
  readonly directionLabel: string;
  /** IDs of parts that previously blocked this component along `direction` and were already removed earlier. */
  readonly unblockedBy: readonly string[];
  readonly explodedDistanceMM: number;
  readonly explodedTranslation: Point;
  /** 3D explode trail segment [assembledCentroid, explodedCentroid]. */
  readonly trailLine: readonly [Point, Point];
}

export interface ExplodedAssemblyPlan {
  readonly baseComponentId: string;
  readonly fullyDisassemblable: boolean;
  readonly disassemblySteps: readonly DisassemblyStep[];
  /** Exact reverse order of `disassemblySteps` for step-by-step assembly instructions. */
  readonly assemblyOrder: readonly string[];
  /** Component IDs that cannot be removed linearly along any candidate direction (trapped / interlocked). */
  readonly interlockedIds: readonly string[];
  /** Map from componentId -> final exploded 3D translation vector (baseComponentId maps to [0,0,0]). */
  readonly explodedOffsets: Readonly<Record<string, Point>>;
  /** Directional blocking graph summary: blockers[dirLabel][compId] = list of blocking component IDs. */
  readonly blockingGraph: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>>;
}

interface PreparedPart {
  readonly id: string;
  readonly volumeMM3: number;
  readonly centroid: Point;
  readonly bvh: TriangleBvh;
  readonly aabb: readonly [number, number, number, number, number, number];
  readonly probes: readonly Point[];
}

const DEFAULT_DIRECTIONS: readonly Point[] = [
  [0, 0, 1],
  [0, 0, -1],
  [1, 0, 0],
  [-1, 0, 0],
  [0, 1, 0],
  [0, -1, 0],
];

function unitVec(v: Point): Point {
  const l = len(v);
  if (!(l > 1e-12)) throw new Error('extraction direction must be non-zero');
  return scale(v, 1 / l);
}

function directionLabel(d: Point): string {
  if (dot(d, [0, 0, 1]) > 0.999) return '+Z';
  if (dot(d, [0, 0, -1]) > 0.999) return '-Z';
  if (dot(d, [1, 0, 0]) > 0.999) return '+X';
  if (dot(d, [-1, 0, 0]) > 0.999) return '-X';
  if (dot(d, [0, 1, 0]) > 0.999) return '+Y';
  if (dot(d, [0, -1, 0]) > 0.999) return '-Y';
  return `[${d[0].toFixed(2)},${d[1].toFixed(2)},${d[2].toFixed(2)}]`;
}

function transformPos(base: Float64Array, tr?: AssemblyBodyTransform): Float64Array {
  if (!tr || (!tr.rotation && !tr.translation)) return base;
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

function transformPoint(p: Point, tr?: AssemblyBodyTransform): Point {
  if (!tr || (!tr.rotation && !tr.translation)) return p;
  const R = tr.rotation ?? [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const t = tr.translation ?? [0, 0, 0];
  return [
    R[0] * p[0] + R[1] * p[1] + R[2] * p[2] + t[0],
    R[3] * p[0] + R[4] * p[1] + R[5] * p[2] + t[1],
    R[6] * p[0] + R[7] * p[1] + R[8] * p[2] + t[2],
  ];
}

function preparePart(comp: ExplodeComponentInput, shrinkMM: number): PreparedPart {
  const mesh = tessellateBrep(comp.brep);
  const pos = transformPos(mesh.positions, comp.transform);
  const idx = mesh.indices;
  const bvh = triangleBvh(pos, idx);
  const mass = brepMassProperties(comp.brep, 1.0);
  const centroid = transformPoint(mass.centroid, comp.transform);

  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < pos.length; i += 3) {
    const x = pos[i], y = pos[i + 1], z = pos[i + 2];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }

  // Sample strictly interior-shrunk probes from mesh triangles (prevents snug bore/sliding walls from false blocking!)
  const probes: Point[] = [];
  const triCount = Math.floor(idx.length / 3);
  const stride = Math.max(1, Math.floor(triCount / 80));
  for (let t = 0; t < triCount; t += stride) {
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
    const cen: Point = [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3];
    // Shrink inward along face normal AND slightly toward centroid so probes sit strictly inside the volume
    probes.push([cen[0] - n[0] * shrinkMM, cen[1] - n[1] * shrinkMM, cen[2] - n[2] * shrinkMM]);
  }

  return {
    id: comp.id,
    volumeMM3: mass.volume,
    centroid,
    bvh,
    aabb: [minX, minY, minZ, maxX, maxY, maxZ],
    probes,
  };
}

function projectBoxExtent(aabb: readonly [number, number, number, number, number, number], d: Point): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  for (const x of [aabb[0], aabb[3]]) {
    for (const y of [aabb[1], aabb[4]]) {
      for (const z of [aabb[2], aabb[5]]) {
        const p = x * d[0] + y * d[1] + z * d[2];
        if (p < lo) lo = p;
        if (p > hi) hi = p;
      }
    }
  }
  return [lo, hi];
}

/** True iff moving `partA` infinitely along `+d` collides with stationary `partB`. */
function isBlockedByAlong(partA: PreparedPart, partB: PreparedPart, d: Point, shrinkMM: number): boolean {
  const [aLo, aHi] = projectBoxExtent(partA.aabb, d);
  const [bLo, bHi] = projectBoxExtent(partB.aabb, d);
  // If B lies completely BEHIND A along d, B cannot block A moving along +d
  if (bHi <= aLo + shrinkMM) return false;

  // Quick perpendicular AABB separation check for canonical axes
  const eps = shrinkMM;
  if (Math.abs(d[0]) > 0.999) {
    if (partA.aabb[4] - eps <= partB.aabb[1] || partB.aabb[4] - eps <= partA.aabb[1]) return false;
    if (partA.aabb[5] - eps <= partB.aabb[2] || partB.aabb[5] - eps <= partA.aabb[2]) return false;
  } else if (Math.abs(d[1]) > 0.999) {
    if (partA.aabb[3] - eps <= partB.aabb[0] || partB.aabb[3] - eps <= partA.aabb[0]) return false;
    if (partA.aabb[5] - eps <= partB.aabb[2] || partB.aabb[5] - eps <= partA.aabb[2]) return false;
  } else if (Math.abs(d[2]) > 0.999) {
    if (partA.aabb[3] - eps <= partB.aabb[0] || partB.aabb[3] - eps <= partA.aabb[0]) return false;
    if (partA.aabb[4] - eps <= partB.aabb[1] || partB.aabb[4] - eps <= partA.aabb[1]) return false;
  }

  // Forward rays from interior probes of A along +d against B's BVH
  for (const p of partA.probes) {
    const hit = rayHit(partB.bvh, p, d, shrinkMM * 0.5, -1);
    if (Number.isFinite(hit)) return true;
  }
  // Symmetric reverse rays from interior probes of B along -d against A's BVH
  const dNeg: Point = [-d[0], -d[1], -d[2]];
  for (const p of partB.probes) {
    const hit = rayHit(partA.bvh, p, dNeg, shrinkMM * 0.5, -1);
    if (Number.isFinite(hit)) return true;
  }
  // Suppress unused variable notice for aHi / bLo
  return aHi < bLo && false;
}

/**
 * SolidWorks / Autodesk Inventor Automated Disassembly Sequence Planner & Exploded-View Generator:
 * Computes the 3D Directional Blocking Graph across all components, extracts a collision-free
 * disassembly sequence, flags interlocked/trapped parts, and computes non-overlapping exploded
 * translations & 3D trail lines.
 */
export function planExplodedAssembly(
  components: readonly ExplodeComponentInput[],
  options: ExplodedAssemblyOptions = {},
): ExplodedAssemblyPlan {
  if (components.length === 0) {
    throw new Error('planExplodedAssembly requires at least one component');
  }
  const explodeGapMM = options.explodeGapMM ?? 25;
  const shrinkMM = options.slidingToleranceMM ?? 0.05;
  const dirs = (options.directions ?? DEFAULT_DIRECTIONS).map(unitVec);
  const dirLabels = dirs.map(directionLabel);

  const parts = components.map((c) => preparePart(c, shrinkMM));
  const partById = new Map(parts.map((p) => [p.id, p]));

  // Select stationary anchor base (explicit or largest-volume body)
  let baseComponentId = options.baseComponentId;
  if (baseComponentId) {
    if (!partById.has(baseComponentId)) {
      throw new Error(`baseComponentId "${baseComponentId}" not found in components`);
    }
  } else {
    baseComponentId = parts.reduce((best, p) => (p.volumeMM3 > best.volumeMM3 ? p : best), parts[0]).id;
  }

  // Global assembly centroid for outward explosion preference
  let sumVol = 0;
  let acx = 0, acy = 0, acz = 0;
  for (const p of parts) {
    sumVol += p.volumeMM3;
    acx += p.centroid[0] * p.volumeMM3;
    acy += p.centroid[1] * p.volumeMM3;
    acz += p.centroid[2] * p.volumeMM3;
  }
  const asmCentroid: Point = sumVol > 1e-12 ? [acx / sumVol, acy / sumVol, acz / sumVol] : [0, 0, 0];

  // 1. Build Directional Blocking Graph: blockers[dIdx][compId] = Set of blocking component IDs
  const dbgSets: Map<string, Set<string>>[] = dirs.map(() => new Map<string, Set<string>>());
  const blockingGraph: Record<string, Record<string, string[]>> = {};

  for (let dIdx = 0; dIdx < dirs.length; dIdx++) {
    const d = dirs[dIdx];
    const lbl = dirLabels[dIdx];
    blockingGraph[lbl] = {};
    for (const pA of parts) {
      const blockers = new Set<string>();
      for (const pB of parts) {
        if (pA.id === pB.id) continue;
        if (isBlockedByAlong(pA, pB, d, shrinkMM)) {
          blockers.add(pB.id);
        }
      }
      dbgSets[dIdx].set(pA.id, blockers);
      blockingGraph[lbl][pA.id] = [...blockers];
    }
  }

  // 2. Iterative topological peeling (find unblocked component at each step!)
  const remaining = new Set(parts.map((p) => p.id));
  const removedOrder: { readonly id: string; readonly dIdx: number; readonly unblockedBy: string[] }[] = [];

  while (remaining.size > 1) {
    let bestPick: { readonly id: string; readonly dIdx: number; readonly score: number } | null = null;

    for (const id of remaining) {
      if (id === baseComponentId) continue;
      const p = partById.get(id)!;
      const outward = sub(p.centroid, asmCentroid);
      const outUnit = len(outward) > 1e-6 ? scale(outward, 1 / len(outward)) : [0, 0, 1] as Point;

      for (let dIdx = 0; dIdx < dirs.length; dIdx++) {
        const blockers = dbgSets[dIdx].get(id)!;
        let blocked = false;
        for (const bId of blockers) {
          if (remaining.has(bId)) {
            blocked = true;
            break;
          }
        }
        if (blocked) continue;

        // Higher score = better natural extraction choice:
        // Prefer outward direction away from assembly center, slight preference for +Z top-down,
        // and parts with fewer total directions or further outward removed first!
        const outwardAlign = dot(dirs[dIdx], outUnit);
        const topBias = dIdx === 0 ? 0.15 : 0;
        const projPos = dot(p.centroid, dirs[dIdx]) * 0.001;
        const score = outwardAlign * 2.0 + topBias + projPos;
        if (!bestPick || score > bestPick.score) {
          bestPick = { id, dIdx, score };
        }
      }
    }

    if (!bestPick) break; // Remaining parts are mutually interlocked!
    const initialBlockers = [...(dbgSets[bestPick.dIdx].get(bestPick.id) ?? [])].filter(
      (bId) => !remaining.has(bId),
    );
    remaining.delete(bestPick.id);
    removedOrder.push({ id: bestPick.id, dIdx: bestPick.dIdx, unblockedBy: initialBlockers });
  }

  const interlockedIds = [...remaining].filter((id) => id !== baseComponentId);

  // 3. Compute non-overlapping exploded-view translations along each extraction direction
  // Process in REVERSE removal order (innermost removed-last parts move by 1 gap, outermost removed-first parts clear them!)
  const explodedOffsets: Record<string, Point> = { [baseComponentId]: [0, 0, 0] };
  for (const id of interlockedIds) explodedOffsets[id] = [0, 0, 0];

  // Track max occupied coordinate along each extraction direction so outer parts never overlap inner exploded parts
  const maxFrontierByDir = new Map<number, number>();
  const basePart = partById.get(baseComponentId)!;
  for (let dIdx = 0; dIdx < dirs.length; dIdx++) {
    const [, baseHi] = projectBoxExtent(basePart.aabb, dirs[dIdx]);
    maxFrontierByDir.set(dIdx, baseHi);
  }

  const distById = new Map<string, number>();
  for (let k = removedOrder.length - 1; k >= 0; k--) {
    const item = removedOrder[k];
    const p = partById.get(item.id)!;
    const d = dirs[item.dIdx];
    const [pLo, pHi] = projectBoxExtent(p.aabb, d);
    const frontier = maxFrontierByDir.get(item.dIdx) ?? pHi;
    // Translate so p's rear (pLo + dist) clears `frontier + explodeGapMM`
    const dist = Math.max(explodeGapMM, frontier + explodeGapMM - pLo);
    distById.set(item.id, dist);
    maxFrontierByDir.set(item.dIdx, Math.max(frontier, pHi + dist));
    explodedOffsets[item.id] = scale(d, dist);
  }

  const disassemblySteps: DisassemblyStep[] = removedOrder.map((item, idx) => {
    const p = partById.get(item.id)!;
    const d = dirs[item.dIdx];
    const dist = distById.get(item.id) ?? explodeGapMM;
    const trans = scale(d, dist);
    return {
      stepIndex: idx + 1,
      componentId: item.id,
      direction: d,
      directionLabel: dirLabels[item.dIdx],
      unblockedBy: item.unblockedBy,
      explodedDistanceMM: dist,
      explodedTranslation: trans,
      trailLine: [p.centroid, add(p.centroid, trans)],
    };
  });

  const assemblyOrder = [
    baseComponentId,
    ...[...disassemblySteps].reverse().map((s) => s.componentId),
  ];

  return {
    baseComponentId,
    fullyDisassemblable: interlockedIds.length === 0,
    disassemblySteps,
    assemblyOrder,
    interlockedIds,
    explodedOffsets,
    blockingGraph,
  };
}
