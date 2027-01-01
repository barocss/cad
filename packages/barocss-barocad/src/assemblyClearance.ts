import { nowMs } from './sharedHelpers.js';
import { bodyKey, emptyDoc, prefixDoc, unwrapTransformNodeIndex, type ModelNode, type StudioDoc } from '@barocss/cad-model/doc';
import {
  booleanAnalytic,
  brepMassProperties,
  measureMinClearance,
  partBreps,
  type Brep,
  type EvalResult,
} from '@barocss/cad-model/engine';
import {
  collectBearingsForNodes,
  collectDrivesForNodes,
  collectOringsForNodes,
  getUpstreamNodeRefs,
  remapNodeRefs,
} from './compiler/pathAndSweepBuilders.js';
import { collectRingsForNodes } from './compiler/wave7bMechanicalBuilders.js';
import type { BodyRecord } from './compiler/types.js';
import type { BarocadCheckResult, BarocadCompileSuccess } from './types.js';
import {
  getNodeParentBrepCached,
  partBrepsBarocadDocCached,
} from './compiler/sliceEvalCache.js';
import {
  DEFAULT_CONTACT_TOL_MM,
  computeAssemblyConnectivity,
  evaluateDeferredAssemblyChecksImpl,
  resolveAssemblyQueryAggregate,
  type AssemblyQueryPairMeasurement,
  type DeferredAssemblyCheckSpec,
} from './assemblyClearanceQueries.js';
export { resolveAssemblyQueryAggregate, type DeferredAssemblyCheckSpec };
import {
  aabbGapMm,
  buildMeshBvh,
  collectBodyBroadphasePairs,
  meshBvhsOverlapOrNear,
  type Aabb3,
  type MeshBvh,
} from './clearanceMeshBvh.js';
import {
  detectCoplanarOverlaps,
  type CoplanarOverlapEntry,
  type CoplanarOverlapPlane,
  type CoplanarPlaneAxis,
} from './coplanarOverlap.js';
export type { CoplanarOverlapEntry, CoplanarOverlapPlane, CoplanarPlaneAxis };

export type BarocadClearanceStatus = 'interference' | 'contained' | 'touching' | 'tight' | 'clear';
export type ExactInterferenceVolumeStatus = 'measured' | 'deferred_budget' | 'unavailable';

export interface AssemblyPairClearance {
  readonly bodyA: string;
  readonly bodyB: string;
  readonly minClearanceMm: number;
  readonly interferenceVolumeMm3: number;
  readonly status: BarocadClearanceStatus;
  /** True when BVH narrowphase proved interference but exact Boolean volume was deferred due to budget or complexity cap. */
  readonly volumeDeferred?: boolean;
  /** True when the pair interferes but exact Boolean intersection volume was deferred (complexity cap or budget). */
  readonly exactVolumeDeferred?: boolean;
  /** Provenance of `interferenceVolumeMm3` on interfering pairs. */
  readonly exactVolumeStatus?: ExactInterferenceVolumeStatus;
  /** Exact Boolean volume in mm³, or `null` when deferred/unmeasured on an interfering pair. */
  readonly exactVolumeMm3?: number | null;
  /** Optional guidance hint when a solid transmissive optical container encloses an inner liquid/core (`#5833`). */
  readonly opticalContainmentHint?: string;
}

export interface AssemblyClearanceOptions {
  /** Threshold below which non-touching gaps are classified as `'tight'` (default: `0.5` mm). */
  readonly tightClearanceMm?: number;
  /** Surface contact tolerance (default: `1e-3` mm). */
  readonly touchToleranceMm?: number;
  /** Minimum Boolean intersection volume to flag as `'interference'` (default: `1e-4` mm³). */
  readonly interferenceVolumeTolMm3?: number;
  /** Angular tessellation hint passed to `@barocss/cad` `measureMinClearance`. */
  readonly segmentsPerQuarter?: number;
  /** Per-pair Boolean deadline in ms passed to `@barocss/cad` `measureMinClearance`. */
  readonly pairBudgetMs?: number;
  /**
   * Optional total Stage-2 exact Boolean volume budget (ms). Honored whenever explicitly set,
   * and defaults to `1500` ms for large broadphase sweeps (`maxDistanceMm !== undefined` and
   * `bodies.length >= 32`). Once exceeded, remaining BVH-proven intersecting pairs are still
   * reported as `status: 'interference'` with `interferenceVolumeMm3: 0`, `volumeDeferred: true`,
   * `exactVolumeStatus: 'deferred_budget'`, and `exactVolumeMm3: null` (never fabricated).
   */
  readonly maxExactBooleanMs?: number;
  /**
   * Optional AABB broadphase cutoff in mm. When set (finite `>= 0`), pairs whose conservative
   * AABB gap exceeds `Math.max(maxDistanceMm, touchToleranceMm)` skip narrowphase B-Rep distance
   * measurement and are omitted from `pairs`. Omit to measure all pairs.
   */
  readonly maxDistanceMm?: number;
  /** Pairs of body IDs to skip during assembly analysis. */
  readonly ignorePairs?: readonly (readonly [string, string])[];
  /** Skip pairs belonging to the same welded `frame` node (default: `true`). */
  readonly excludeIntraFrame?: boolean;
}

export interface AssemblyClearanceReport {
  readonly pairs: readonly AssemblyPairClearance[];
  readonly overlappingPairs: readonly AssemblyPairClearance[];
  readonly touchingPairs: readonly AssemblyPairClearance[];
  readonly touchingCount: number;
  readonly volumetricInterferenceCount: number;
  readonly unresolvedInterferenceCount: number;
  readonly containedPairs: readonly AssemblyPairClearance[];
  readonly tightClearancePairs: readonly AssemblyPairClearance[];
  readonly minClearanceMm: number | null;
  readonly totalInterferenceVolumeMm3: number;
  readonly hasInterference: boolean;
  /** Connected-component floating body count using the exact same `computeAssemblyConnectivity` oracle as `check floating_parts` (#6445). */
  readonly floatingCount: number;
  /** Prim MST maximum air gap (mm) using the exact same `computeAssemblyConnectivity` oracle as `check max_air_gap` (#6445). */
  readonly maxAirGapMm: number;
  readonly exactBudgetExceeded?: boolean;
  readonly exactVolumeDeferredCount?: number;
  readonly warnings?: readonly string[];
  readonly coplanarOverlaps?: readonly CoplanarOverlapEntry[];
}

interface PreparedBody {
  readonly id: string;
  readonly key: string;
  readonly nodeIdx?: number;
  readonly getBrep: () => Brep | null;
  readonly aabb: Aabb3;
  readonly bvh: MeshBvh | null;
  readonly mesh?: { readonly positions: ArrayLike<number>; readonly indices: ArrayLike<number>; readonly normals?: ArrayLike<number> };
  readonly isClosed: boolean;
  readonly volumeMm3: number;
  readonly isTransmissive: boolean;
  readonly transmission: number;
  readonly decalOfKey?: string;
  readonly frameRootIdx?: number;
  readonly isHollowContainer?: boolean;
}

function isSurfaceDecalBody(body: PreparedBody): boolean {
  return Boolean(
    body.decalOfKey ||
    /(?:^|\.)(?:__text_decal_|__scale_ticks_)/.test(body.id),
  );
}

function aabbStrictlyEncloses(outer: Aabb3, inner: Aabb3, tol: number): boolean {
  return (
    outer.minX < inner.minX - tol &&
    outer.maxX > inner.maxX + tol &&
    outer.minY < inner.minY - tol &&
    outer.maxY > inner.maxY + tol &&
    outer.minZ < inner.minZ - tol &&
    outer.maxZ > inner.maxZ + tol
  );
}

/**
 * Checks whether `outer` volumetrically encloses `inner` using the already-measured exact Boolean
 * intersection volume (`vol(outer ∩ inner) >= vol(inner) * (1 - 1e-3)`), avoiding any extra Booleans
 * while rejecting curved-wall or SE(3)-tilted sidewall piercings whose AABBs happen to nest (`#5833`).
 */
function isVolumetricallyContained(
  outer: PreparedBody,
  inner: PreparedBody,
  measured: MeasuredPairResult,
): boolean {
  if (measured.volumeDeferred || measured.exactVolumeDeferred || measured.exactVolumeStatus !== 'measured') {
    return false;
  }
  const outerVol = outer.volumeMm3 > 0
    ? outer.volumeMm3
    : (() => {
        const b = outer.getBrep();
        return b && b.shells.some((s) => s.closed) ? brepMassProperties(b, 1).volume : 0;
      })();
  const innerVol = inner.volumeMm3 > 0
    ? inner.volumeMm3
    : (() => {
        const b = inner.getBrep();
        return b && b.shells.some((s) => s.closed) ? brepMassProperties(b, 1).volume : 0;
      })();
  if (!Number.isFinite(outerVol) || !Number.isFinite(innerVol) || outerVol <= 0 || innerVol <= 0) {
    return false;
  }
  return outerVol > innerVol * 1.001 && measured.interferenceVolumeMm3 >= innerVol * (1 - 1e-3);
}

function getBodyTransmission(
  doc: StudioDoc,
  key: string,
  bodyAppearances?: Readonly<Record<string, { readonly transmission?: number; readonly opacity?: number }>>,
): number {
  const app = bodyAppearances?.[key] ?? doc.render?.appearances?.[key];
  if (!app) return 0;
  return typeof app.transmission === 'number' && Number.isFinite(app.transmission) ? app.transmission : 0;
}

function isBodyTransmissive(
  doc: StudioDoc,
  key: string,
  bodyAppearances?: Readonly<Record<string, { readonly transmission?: number; readonly opacity?: number }>>,
): boolean {
  const app = bodyAppearances?.[key] ?? doc.render?.appearances?.[key];
  if (!app) return false;
  return (
    (typeof app.transmission === 'number' && Number.isFinite(app.transmission) && app.transmission >= 0.2) ||
    (typeof app.opacity === 'number' && Number.isFinite(app.opacity) && app.opacity <= 0.75)
  );
}

const DEFAULT_TIGHT_CLEARANCE_MM = 0.5;
const DEFAULT_TOUCH_TOL_MM = 1e-3;
const DEFAULT_INTERFERENCE_VOL_TOL_MM3 = 1e-4;
const ASM_QUERY_RE = /\b(?:(?:clearance|interference|min_wall)\s*\(|(?:floating_parts|max_air_gap|min_z|grounded)(?:\s*\(\s*\))?(?![A-Za-z0-9_.]))/i;

export function containsAssemblyQuery(raw: string): boolean {
  return ASM_QUERY_RE.test(raw);
}

function validateNonNegativeFiniteOption(val: number | undefined, fallback: number, name: string): number {
  if (val === undefined) return fallback;
  if (typeof val !== 'number' || !Number.isFinite(val) || val < 0) {
    throw new RangeError(`analyzeBarocadAssemblyClearance: ${name} must be a finite number >= 0 (got ${String(val)})`);
  }
  return val;
}

function validatePositiveFiniteOption(val: number | undefined, name: string): number | undefined {
  if (val === undefined) return undefined;
  if (typeof val !== 'number' || !Number.isFinite(val) || val <= 0) {
    throw new RangeError(`analyzeBarocadAssemblyClearance: ${name} must be a finite number > 0 (got ${String(val)})`);
  }
  return val;
}

function computeBodyAabbFromMesh(mesh: { readonly positions: ArrayLike<number>; readonly indices: ArrayLike<number> }): Aabb3 | null {
  if (!mesh || mesh.indices.length < 3 || mesh.positions.length < 9) return null;
  let minX = Infinity; let minY = Infinity; let minZ = Infinity;
  let maxX = -Infinity; let maxY = -Infinity; let maxZ = -Infinity;
  const pos = mesh.positions;
  for (let i = 0; i + 2 < pos.length; i += 3) {
    const x = pos[i];
    const y = pos[i + 1];
    const z = pos[i + 2];
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      throw new RangeError('Assembly clearance encountered non-finite mesh vertex coordinates');
    }
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  if (!Number.isFinite(minX)) return null;
  return { minX, minY, minZ, maxX, maxY, maxZ };
}

function computeBodyAabbFromBrep(brep: Brep): Aabb3 | null {
  if (!brep || !Array.isArray(brep.faces) || brep.faces.length === 0) return null;
  let minX = Infinity; let minY = Infinity; let minZ = Infinity;
  let maxX = -Infinity; let maxY = -Infinity; let maxZ = -Infinity;
  let hasPt = false;
  for (const v of brep.vertices) {
    const [x, y, z] = v.point;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      throw new RangeError('Assembly clearance encountered non-finite B-Rep vertex coordinates');
    }
    hasPt = true;
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  for (const f of brep.faces) {
    const surf = f.surface as { controlPoints?: readonly (readonly (readonly [number, number, number])[])[] } | undefined;
    const cps = surf?.controlPoints;
    if (!Array.isArray(cps)) continue;
    for (const row of cps) {
      if (!Array.isArray(row)) continue;
      for (const pt of row) {
        const [x, y, z] = pt;
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
          throw new RangeError('Assembly clearance encountered non-finite B-Rep control point');
        }
        hasPt = true;
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
        if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
      }
    }
  }
  return hasPt ? { minX, minY, minZ, maxX, maxY, maxZ } : null;
}

interface MeasuredPairResult {
  readonly minClearanceMm: number;
  readonly interferenceVolumeMm3: number;
  readonly interfering: boolean;
  readonly volumeDeferred?: boolean;
  readonly exactVolumeDeferred?: boolean;
  readonly exactVolumeStatus?: ExactInterferenceVolumeStatus;
}

function brepHasCurvedFace(brep: Brep): boolean {
  for (let i = 0; i < brep.faces.length; i++) {
    const f = brep.faces[i];
    if (f.analytic?.kind === 'plane') continue;
    if (f.surface.kind === 'surface' && f.surface.degreeU === 1 && f.surface.degreeV === 1) continue;
    return true;
  }
  return false;
}

interface ExactBudgetState {
  readonly limitMs: number;
  spentMs: number;
  deferredCount: number;
  budgetExceeded: boolean;
}

function isBooleanBudgetError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return /BOOLEAN_BUDGET_EXCEEDED|budget/i.test(msg);
}

function measurePreparedPair(
  a: PreparedBody,
  b: PreparedBody,
  touchTol: number,
  interferenceVolTol: number,
  segmentsPerQuarter?: number,
  pairBudgetMs?: number,
  maxDistanceMm?: number,
  exactBudgetState?: ExactBudgetState,
  tightClearanceMm = DEFAULT_TIGHT_CLEARANCE_MM,
): MeasuredPairResult | null {
  const boxGap = aabbGapMm(a.aabb, b.aabb);
  if (maxDistanceMm !== undefined && boxGap > Math.max(maxDistanceMm, touchTol)) {
    return null;
  }

  let runExactBoolean = boxGap <= touchTol;
  let exactBooleanDisjoint = false;
  let bvhProvedOverlap = false;
  if (a.bvh && b.bvh) {
    const np = meshBvhsOverlapOrNear(
      a.bvh,
      b.bvh,
      touchTol,
      maxDistanceMm ?? Math.max(touchTol + 0.25, boxGap),
      a.isClosed,
      b.isClosed,
    );
    if (maxDistanceMm !== undefined && !np.withinDist) {
      return null;
    }
    if (!np.intersecting && !np.contained && !np.budgetExceeded) {
      runExactBoolean = false;
      if (maxDistanceMm !== undefined && np.minDistUpper > Math.max(touchTol + 0.05, tightClearanceMm)) {
        return { minClearanceMm: np.minDistUpper, interferenceVolumeMm3: 0, interfering: false };
      }
      if (maxDistanceMm !== undefined && np.minDistUpper <= touchTol) {
        return { minClearanceMm: Math.max(0, np.minDistUpper), interferenceVolumeMm3: 0, interfering: false };
      }
    } else if (exactBudgetState && exactBudgetState.spentMs >= exactBudgetState.limitMs) {
      exactBudgetState.budgetExceeded = true;
      if (np.intersecting || np.contained) {
        exactBudgetState.deferredCount++;
        return {
          minClearanceMm: 0,
          interferenceVolumeMm3: 0,
          interfering: true,
          volumeDeferred: true,
          exactVolumeDeferred: true,
          exactVolumeStatus: 'deferred_budget',
        };
      }
      return { minClearanceMm: Math.max(0, np.minDistUpper), interferenceVolumeMm3: 0, interfering: false };
    } else {
      runExactBoolean = true;
      bvhProvedOverlap = np.intersecting || np.contained;
    }
  }

  const brepA = a.getBrep();
  const brepB = b.getBrep();
  if (!brepA || !brepB) {
    return null;
  }
  const stage2T0 = exactBudgetState ? nowMs() : 0;
  const remainingExactMs = exactBudgetState
    ? Math.max(Math.min(1, exactBudgetState.limitMs), exactBudgetState.limitMs - exactBudgetState.spentMs)
    : undefined;
  const effectiveBooleanBudgetMs = pairBudgetMs !== undefined && remainingExactMs !== undefined
    ? Math.min(pairBudgetMs, remainingExactMs)
    : (pairBudgetMs ?? remainingExactMs);

  // Fast Stage-2 path: when display-mesh BVH already proved overlap/containment, run deadline-bounded
  // exact B-Rep intersection directly without re-tessellating high-poly bodies inside measureMinClearance.
  if (bvhProvedOverlap) {
    const hasCurved = brepHasCurvedFace(brepA) || brepHasCurvedFace(brepB);
    const tryCertifyCurvedClear = (): MeasuredPairResult | null => {
      if (!hasCurved) return null;
      if ((a.bvh?.triCount ?? 0) + (b.bvh?.triCount ?? 0) > 40_000) return null;
      if (exactBudgetState && exactBudgetState.spentMs + 250 >= exactBudgetState.limitMs) return null;
      const certT0 = exactBudgetState ? nowMs() : 0;
      const certRes = measureMinClearance(brepA, brepB, {
        touchToleranceMm: touchTol,
        exactCurvedBoolean: true,
        computeExactVolume: false,
        segmentsPerQuarter: 12,
        pairBudgetMs: 1,
      });
      if (exactBudgetState) exactBudgetState.spentMs += nowMs() - certT0;
      if (!certRes.interfering && certRes.exactBooleanChecked && (certRes.exactIntersectionVolumeMm3 ?? 0) === 0) {
        return { minClearanceMm: Math.max(0, certRes.minClearanceMm), interferenceVolumeMm3: 0, interfering: false };
      }
      return null;
    };
    const facePairProduct = brepA.faces.length * brepB.faces.length;
    if (facePairProduct > 4096 && hasCurved) {
      const certified = tryCertifyCurvedClear();
      if (certified) return certified;
      if (exactBudgetState) {
        exactBudgetState.deferredCount++;
        exactBudgetState.budgetExceeded = true;
      }
      return {
        minClearanceMm: 0,
        interferenceVolumeMm3: 0,
        interfering: true,
        volumeDeferred: true,
        exactVolumeDeferred: true,
        exactVolumeStatus: 'deferred_budget',
      };
    }
    try {
      const inter = booleanAnalytic(brepA, brepB, 'intersection', {
        id: 'asm_inter',
        budgetMs: effectiveBooleanBudgetMs ?? 1500,
      });
      const vol = inter.bodies.length > 0 && inter.faces.length > 0 ? brepMassProperties(inter, 1).volume : 0;
      if (Number.isFinite(vol) && vol > interferenceVolTol) {
        if (exactBudgetState) exactBudgetState.spentMs += nowMs() - stage2T0;
        return { minClearanceMm: 0, interferenceVolumeMm3: vol, interfering: true, exactVolumeStatus: 'measured' };
      }
      // Curved-mesh chord false positive: fall through to exact curved clearance distance below
      // without re-running the exact Boolean intersection that already certified zero overlap (#6248).
      runExactBoolean = hasCurved;
      exactBooleanDisjoint = true;
    } catch (err) {
      if (exactBudgetState) exactBudgetState.spentMs += nowMs() - stage2T0;
      if (isBooleanBudgetError(err)) {
        const certified = tryCertifyCurvedClear();
        if (certified) return certified;
        if (exactBudgetState) {
          exactBudgetState.deferredCount++;
          exactBudgetState.budgetExceeded = true;
        }
        return {
          minClearanceMm: 0,
          interferenceVolumeMm3: 0,
          interfering: true,
          volumeDeferred: true,
          exactVolumeDeferred: true,
          exactVolumeStatus: 'deferred_budget',
        };
      }
      return {
        minClearanceMm: 0,
        interferenceVolumeMm3: 0,
        interfering: true,
        exactVolumeStatus: 'unavailable',
      };
    }
  }

  const res = measureMinClearance(brepA, brepB, {
    touchToleranceMm: touchTol,
    exactCurvedBoolean: runExactBoolean,
    ...(exactBooleanDisjoint ? { exactBooleanDisjoint: true } : {}),
    computeExactVolume: true,
    ...(segmentsPerQuarter !== undefined ? { segmentsPerQuarter } : {}),
    pairBudgetMs: effectiveBooleanBudgetMs ?? 1500,
  });
  const exactKnown = Boolean(res.exactBooleanChecked);
  const rawVol = res.exactBooleanChecked ? (res.exactIntersectionVolumeMm3 ?? 0) : 0;
  if (exactBudgetState) {
    exactBudgetState.spentMs += nowMs() - stage2T0;
  }
  const interferenceVolumeMm3 = Number.isFinite(rawVol) && rawVol > interferenceVolTol ? rawVol : 0;
  const interfering = interferenceVolumeMm3 > 0 || (res.interfering && !exactKnown);
  const volumeDeferred = interfering && Boolean(res.exactVolumeDeferred);
  const exactVolumeDeferred = interfering && (!exactKnown || Boolean(res.exactVolumeDeferred));
  if (volumeDeferred && exactBudgetState) {
    exactBudgetState.deferredCount++;
    exactBudgetState.budgetExceeded = true;
  }
  const rawDist = res.minClearanceMm;
  const minClearanceMm = interfering
    ? 0
    : !Number.isFinite(rawDist)
      ? rawDist
      : rawDist > 0
        ? rawDist
        : 0;
  const exactVolumeStatus: ExactInterferenceVolumeStatus | undefined = !interfering
    ? undefined
    : volumeDeferred
      ? 'deferred_budget'
      : exactKnown
        ? 'measured'
        : 'unavailable';
  return {
    minClearanceMm,
    interferenceVolumeMm3,
    interfering,
    ...(volumeDeferred ? { volumeDeferred: true } : {}),
    ...(exactVolumeDeferred ? { exactVolumeDeferred: true } : {}),
    ...(exactVolumeStatus ? { exactVolumeStatus } : {}),
  };
}

function pairSetKey(a: string, b: string): string {
  return a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`;
}

function unionAabb(a: Aabb3, b: Aabb3): Aabb3 {
  return {
    minX: Math.min(a.minX, b.minX),
    minY: Math.min(a.minY, b.minY),
    minZ: Math.min(a.minZ, b.minZ),
    maxX: Math.max(a.maxX, b.maxX),
    maxY: Math.max(a.maxY, b.maxY),
    maxZ: Math.max(a.maxZ, b.maxZ),
  };
}

function resolveConservativeAabb(
  brep: Brep,
  evalBody: { readonly mesh: { readonly positions: ArrayLike<number>; readonly indices: ArrayLike<number> } } | undefined,
): Aabb3 | null {
  const meshBox = evalBody ? computeBodyAabbFromMesh(evalBody.mesh) : null;
  if (evalBody && !meshBox) return null;
  const brepBox = computeBodyAabbFromBrep(brep);
  if (meshBox && brepBox) return unionAabb(meshBox, brepBox);
  return brepBox ?? meshBox;
}

function buildFrameRootByBodyKey(doc: StudioDoc, candidateKeys: readonly string[]): Map<string, number> {
  const map = new Map<string, number>();
  const nodes = doc.nodes ?? [];
  const matchers: { baseKey: string; partPrefix: string; rootIdx: number }[] = [];
  for (let i = 0; i < nodes.length; i++) {
    const rootIdx = unwrapTransformNodeIndex(nodes, i);
    if (nodes[rootIdx]?.kind !== 'frame') continue;
    const baseKey = bodyKey({ node: i, side: 'solid' }, nodes);
    const part0Key = bodyKey({ node: i, side: 'part0' }, nodes);
    const partPrefix = part0Key.endsWith('0') ? part0Key.slice(0, -1) : `${baseKey}_part`;
    matchers.push({ baseKey, partPrefix, rootIdx });
  }
  if (matchers.length === 0) return map;
  for (const k of candidateKeys) {
    for (const m of matchers) {
      if (k === m.baseKey || (k.startsWith(m.partPrefix) && /^\d+$/.test(k.slice(m.partPrefix.length)))) {
        map.set(k, m.rootIdx);
        break;
      }
    }
  }
  return map;
}

function isNodeHollowContainer(nodes: readonly ModelNode[], startIdx: number | undefined): boolean {
  if (startIdx === undefined || startIdx < 0 || startIdx >= nodes.length) return false;
  const visited = new Set<number>();
  let cur = startIdx;
  while (cur >= 0 && cur < nodes.length && !visited.has(cur)) {
    visited.add(cur);
    const n = nodes[cur];
    if (!n) break;
    if (n.kind === 'shell') return true;
    if (
      n.kind === 'translate' ||
      n.kind === 'rotate' ||
      n.kind === 'scale' ||
      n.kind === 'fillet' ||
      n.kind === 'chamfer' ||
      n.kind === 'draft'
    ) {
      cur = n.parent.node;
      continue;
    }
    break;
  }
  return false;
}

function extractSingleNodeBrep(doc: StudioDoc, nodeIdx: number, targetSide: string, targetKey: string): Brep | null {
  const nodes = doc.nodes ?? [];
  if (nodeIdx < 0 || nodeIdx >= nodes.length) return null;
  const visited = new Set<number>();
  const stack: number[] = [nodeIdx];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (cur < 0 || cur >= nodes.length || visited.has(cur)) continue;
    visited.add(cur);
    for (const ref of getUpstreamNodeRefs(nodes[cur])) {
      if (!visited.has(ref)) stack.push(ref);
    }
  }
  const sorted = [...visited].sort((x, y) => x - y);
  const oldToNew = new Map<number, number>();
  const subNodes: ModelNode[] = [];
  for (const oldIdx of sorted) {
    oldToNew.set(oldIdx, subNodes.length);
    const remapped = remapNodeRefs(nodes[oldIdx], oldToNew);
    subNodes.push({ ...(remapped as Record<string, unknown>), id: nodes[oldIdx]?.id ?? `n${oldIdx}` } as ModelNode);
  }
  const subBearings = collectBearingsForNodes(subNodes, doc.bearings?.rows);
  const subDrives = collectDrivesForNodes(subNodes, doc.drives?.rows);
  const subOrings = collectOringsForNodes(subNodes, doc.orings?.rows);
  const subRings = collectRingsForNodes(subNodes, doc.rings?.rows);
  const subDoc = prefixDoc({
    ...emptyDoc(),
    parameters: { ...(doc.parameters ?? {}) },
    nodes: subNodes,
    ...(subBearings ? { bearings: subBearings } : {}),
    ...(subDrives ? { drives: subDrives } : {}),
    ...(subOrings ? { orings: subOrings } : {}),
    ...(subRings ? { rings: subRings } : {}),
    ...(doc.connectors ? { connectors: doc.connectors } : {}),
  }, subNodes.length);
  const cachedHit = getNodeParentBrepCached(doc, { node: nodeIdx, side: targetSide as 'solid' });
  if (cachedHit) return cachedHit;
  const entries = partBreps(subDoc);
  const hit = entries.find((e) => e.key === targetKey);
  if (hit) return hit.brep;
  const lastNewIdx = oldToNew.get(nodeIdx);
  if (lastNewIdx !== undefined) {
    const side = targetSide as 'solid' | 'negative' | 'positive' | `part${number}`;
    const fallbackKey = bodyKey({ node: lastNewIdx, side }, subDoc.nodes);
    const fallback = entries.find((e) => e.key === fallbackKey);
    if (fallback) return fallback.brep;
  }
  return entries.length === 1 ? entries[0].brep : null;
}

function buildPreparedBodiesFromDoc(
  doc: StudioDoc,
  evalRes: EvalResult | undefined,
  lazyBreps = false,
  bodyAppearances?: Readonly<Record<string, { readonly transmission?: number; readonly opacity?: number }>>,
): PreparedBody[] {
  const docBodies = doc.bodies ?? {};
  const lazyBrepCache = new Map<string, Brep | null>();
  let eagerBrepByKey: Map<string, Brep> | null = null;
  const ensureEagerBreps = (): Map<string, Brep> => {
    if (!eagerBrepByKey) {
      eagerBrepByKey = new Map<string, Brep>();
      for (const entry of partBrepsBarocadDocCached(doc)) {
        eagerBrepByKey.set(entry.key, entry.brep);
      }
    }
    return eagerBrepByKey;
  };

  if (lazyBreps && evalRes?.ok && evalRes.bodies.length > 0) {
    const bodyByKey = new Map<string, (typeof evalRes.bodies)[number]>();
    for (const b of evalRes.bodies) bodyByKey.set(b.key, b);
    const frameRootByKey = buildFrameRootByBodyKey(doc, [...Object.keys(docBodies), ...bodyByKey.keys()]);
    const out: PreparedBody[] = [];
    const seenKeys = new Set<string>();
    const pushLazy = (key: string, id: string, evalBody: (typeof evalRes.bodies)[number]): void => {
      const aabb = computeBodyAabbFromMesh(evalBody.mesh);
      if (!aabb) return;
      const bvh = buildMeshBvh(evalBody.mesh.positions, evalBody.mesh.indices);
      const volumeMm3 = typeof evalBody.volume === 'number' && Number.isFinite(evalBody.volume) && evalBody.volume > 0 ? evalBody.volume : 0;
      const isClosed = volumeMm3 > 0;
      const frameRootIdx = frameRootByKey.get(key);
      const nodeIdx = evalBody.ref?.node;
      const targetSide = evalBody.ref?.side ?? 'solid';
      const getBrep = (): Brep | null => {
        if (lazyBrepCache.has(key)) return lazyBrepCache.get(key)!;
        if (eagerBrepByKey) {
          const hit = eagerBrepByKey.get(key) ?? null;
          lazyBrepCache.set(key, hit);
          return hit;
        }
        let brep: Brep | null = null;
        if (nodeIdx !== undefined) {
          brep = extractSingleNodeBrep(doc, nodeIdx, targetSide, key);
        }
        if (!brep) {
          brep = ensureEagerBreps().get(key) ?? null;
        }
        lazyBrepCache.set(key, brep);
        return brep;
      };
      const decalOfKey = doc.render?.materials?.[`barocad:decal:${key}`];
      const isHollowContainer = isNodeHollowContainer(doc.nodes ?? [], nodeIdx);
      out.push({ id, key, ...(nodeIdx !== undefined ? { nodeIdx } : {}), getBrep, aabb, bvh, mesh: evalBody.mesh, isClosed, volumeMm3, isTransmissive: isBodyTransmissive(doc, key, bodyAppearances), transmission: getBodyTransmission(doc, key, bodyAppearances), ...(decalOfKey ? { decalOfKey } : {}), ...(frameRootIdx !== undefined ? { frameRootIdx } : {}), ...(isHollowContainer ? { isHollowContainer: true } : {}) });
    };
    for (const [key, meta] of Object.entries(docBodies)) {
      const evalBody = bodyByKey.get(key);
      if (!evalBody) continue;
      seenKeys.add(key);
      pushLazy(key, meta.name || key, evalBody);
    }
    for (const [key, evalBody] of bodyByKey) {
      if (seenKeys.has(key)) continue;
      pushLazy(key, key, evalBody);
    }
    return out;
  }

  const brepByKey = ensureEagerBreps();
  const bodyByKey = new Map<string, { readonly ref?: { readonly node?: number }; readonly volume?: number | null; readonly mesh: { readonly positions: ArrayLike<number>; readonly indices: ArrayLike<number> } }>();
  if (evalRes?.ok) {
    for (const b of evalRes.bodies) {
      bodyByKey.set(b.key, b);
    }
  }
  const frameRootByKey = buildFrameRootByBodyKey(doc, [...Object.keys(docBodies), ...brepByKey.keys()]);
  const out: PreparedBody[] = [];
  const seenKeys = new Set<string>();
  const pushBody = (key: string, id: string, brep: Brep): void => {
    const evalBody = bodyByKey.get(key);
    const aabb = resolveConservativeAabb(brep, evalBody);
    if (!aabb) return;
    const bvh = evalBody ? buildMeshBvh(evalBody.mesh.positions, evalBody.mesh.indices) : null;
    let volumeMm3 = typeof evalBody?.volume === 'number' && Number.isFinite(evalBody.volume) && evalBody.volume > 0 ? evalBody.volume : 0;
    if (volumeMm3 <= 0 && brep.shells.some((s) => s.closed)) {
      const mpVol = brepMassProperties(brep, 1).volume;
      if (Number.isFinite(mpVol) && mpVol > 0) volumeMm3 = mpVol;
    }
    const isClosed = volumeMm3 > 0;
    const frameRootIdx = frameRootByKey.get(key);
    const decalOfKey = doc.render?.materials?.[`barocad:decal:${key}`];
    const nodeIdx = evalBody?.ref?.node;
    const isHollowContainer = isNodeHollowContainer(doc.nodes ?? [], nodeIdx);
    out.push({ id, key, ...(nodeIdx !== undefined ? { nodeIdx } : {}), getBrep: () => brep, aabb, bvh, ...(evalBody ? { mesh: evalBody.mesh } : {}), isClosed, volumeMm3, isTransmissive: isBodyTransmissive(doc, key, bodyAppearances), transmission: getBodyTransmission(doc, key, bodyAppearances), ...(decalOfKey ? { decalOfKey } : {}), ...(frameRootIdx !== undefined ? { frameRootIdx } : {}), ...(isHollowContainer ? { isHollowContainer: true } : {}) });
  };
  for (const [key, meta] of Object.entries(docBodies)) {
    const brep = brepByKey.get(key);
    if (!brep) continue;
    seenKeys.add(key);
    pushBody(key, meta.name || key, brep);
  }
  for (const [key, brep] of brepByKey) {
    if (seenKeys.has(key)) continue;
    pushBody(key, key, brep);
  }
  return out;
}

/**
 * Analyzes pairwise minimum Euclidean clearance (mm) and exact Boolean intersection volume (mm³)
 * across all compiled solid/sheet bodies using AABB broadphase and `@barocss/cad` `measureMinClearance`.
 */
export function analyzeBarocadAssemblyClearance(
  result: BarocadCompileSuccess,
  options: AssemblyClearanceOptions = {},
): AssemblyClearanceReport {
  if (!result || result.ok !== true || !result.doc) {
    throw new TypeError('analyzeBarocadAssemblyClearance requires a successful BarocadCompileSuccess result');
  }
  const tightClearanceMm = validateNonNegativeFiniteOption(options.tightClearanceMm, DEFAULT_TIGHT_CLEARANCE_MM, 'tightClearanceMm');
  const touchTol = validateNonNegativeFiniteOption(options.touchToleranceMm, DEFAULT_TOUCH_TOL_MM, 'touchToleranceMm');
  const interferenceVolTol = validateNonNegativeFiniteOption(
    options.interferenceVolumeTolMm3,
    DEFAULT_INTERFERENCE_VOL_TOL_MM3,
    'interferenceVolumeTolMm3',
  );
  const segmentsPerQuarter = validatePositiveFiniteOption(options.segmentsPerQuarter, 'segmentsPerQuarter');
  if (segmentsPerQuarter !== undefined && !Number.isInteger(segmentsPerQuarter)) {
    throw new RangeError(`analyzeBarocadAssemblyClearance: segmentsPerQuarter must be an integer > 0 (got ${segmentsPerQuarter})`);
  }
  const pairBudgetMs = validatePositiveFiniteOption(options.pairBudgetMs, 'pairBudgetMs');
  const maxDistanceMm = options.maxDistanceMm === undefined
    ? undefined
    : validateNonNegativeFiniteOption(options.maxDistanceMm, 0, 'maxDistanceMm');

  const ignored = new Set<string>();
  for (const pair of options.ignorePairs ?? []) {
    if (Array.isArray(pair) && pair.length === 2 && typeof pair[0] === 'string' && typeof pair[1] === 'string') {
      ignored.add(pairSetKey(pair[0], pair[1]));
    }
  }

  const useLazyBreps = maxDistanceMm !== undefined && Boolean(result.evalResult?.ok && result.evalResult.bodies.length >= 32);
  const bodies = buildPreparedBodiesFromDoc(result.doc, result.evalResult, useLazyBreps, result.render?.bodyAppearances);
  const structuralBodies = bodies.filter((b) => !isSurfaceDecalBody(b));
  if (bodies.length < 2) {
    const conn = computeAssemblyConnectivity(structuralBodies, () => null, DEFAULT_CONTACT_TOL_MM);
    return {
      pairs: [],
      overlappingPairs: [],
      touchingPairs: [],
      touchingCount: 0,
      volumetricInterferenceCount: 0,
      unresolvedInterferenceCount: 0,
      containedPairs: [],
      tightClearancePairs: [],
      minClearanceMm: null,
      totalInterferenceVolumeMm3: 0,
      hasInterference: false,
      floatingCount: conn.floatingParts,
      maxAirGapMm: conn.maxAirGapMm,
    };
  }

  const pairs: AssemblyPairClearance[] = [];
  const overlappingPairs: AssemblyPairClearance[] = [];
  const containedPairs: AssemblyPairClearance[] = [];
  const tightClearancePairs: AssemblyPairClearance[] = [];
  const pairMeasureCache = new Map<string, AssemblyQueryPairMeasurement>();
  let minClearanceMm = Infinity;
  let totalInterferenceVolumeMm3 = 0;
  let hasInterference = false;

  const excludeIntraFrame = options.excludeIntraFrame !== false;
  const effectivePairBudgetMs = pairBudgetMs ?? (bodies.length >= 32 ? 150 : undefined);
  const maxExactBooleanMs = validatePositiveFiniteOption(options.maxExactBooleanMs, 'maxExactBooleanMs');
  const exactBudgetState: ExactBudgetState | undefined = (maxExactBooleanMs !== undefined || (maxDistanceMm !== undefined && bodies.length >= 32))
    ? { limitMs: maxExactBooleanMs ?? 15_000, spentMs: 0, deferredCount: 0, budgetExceeded: false }
    : undefined;
  const candidatePairs: [number, number][] = maxDistanceMm !== undefined
    ? collectBodyBroadphasePairs(bodies.map((b) => b.aabb), Math.max(maxDistanceMm, touchTol))
    : [];
  const coplanarPairs: [number, number][] = [];
  const visitPair = (i: number, j: number): void => {
    const a = bodies[i];
    const b = bodies[j];
    if (excludeIntraFrame && a.frameRootIdx !== undefined && a.frameRootIdx === b.frameRootIdx) return;
    if (isSurfaceDecalBody(a) || isSurfaceDecalBody(b)) return;
    if (ignored.has(pairSetKey(a.id, b.id)) || ignored.has(pairSetKey(a.key, b.key))) return;
    if (aabbGapMm(a.aabb, b.aabb) <= 0.05) coplanarPairs.push([i, j]);
    const measured = measurePreparedPair(a, b, touchTol, interferenceVolTol, segmentsPerQuarter, effectivePairBudgetMs, maxDistanceMm, exactBudgetState, tightClearanceMm);
    if (!measured) return;
    pairMeasureCache.set(pairSetKey(a.key, b.key), measured);
    let status: BarocadClearanceStatus;
    let opticalContainmentHint: string | undefined;
    if (measured.interfering) {
      const hasMeasuredExactVol =
        !measured.volumeDeferred && !measured.exactVolumeDeferred && measured.exactVolumeStatus === 'measured';
      const aVolEnclosed = isVolumetricallyContained(a, b, measured);
      const bVolEnclosed = isVolumetricallyContained(b, a, measured);
      const aStrict = a.isTransmissive && aabbStrictlyEncloses(a.aabb, b.aabb, touchTol) && (!hasMeasuredExactVol || aVolEnclosed);
      const bStrict = b.isTransmissive && aabbStrictlyEncloses(b.aabb, a.aabb, touchTol) && (!hasMeasuredExactVol || bVolEnclosed);
      const aOpticalLiquid = a.transmission >= 0.85 && b.transmission > 0.3 && aVolEnclosed;
      const bOpticalLiquid = b.transmission >= 0.85 && a.transmission > 0.3 && bVolEnclosed;
      if (aStrict || bStrict || aOpticalLiquid || bOpticalLiquid) {
        status = 'contained';
        const outer = (aStrict || aOpticalLiquid) ? a : b;
        const inner = (aStrict || aOpticalLiquid) ? b : a;
        if (aOpticalLiquid || bOpticalLiquid) {
          opticalContainmentHint = `Solid high-transmission optical body "${outer.id}" encloses transmissive liquid "${inner.id}"; consider shell or hollow_fill for an explicit hollow cavity.`;
        }
      } else {
        status = 'interference';
      }
    } else if (measured.minClearanceMm <= touchTol) {
      status = 'touching';
    } else if (measured.minClearanceMm < tightClearanceMm) {
      status = 'tight';
    } else {
      status = 'clear';
    }
    const isDeferred = Boolean(measured.volumeDeferred || measured.exactVolumeDeferred);
    const isUnmeasured = Boolean(isDeferred || measured.exactVolumeStatus === 'unavailable');
    const entry: AssemblyPairClearance = {
      bodyA: a.id,
      bodyB: b.id,
      minClearanceMm: measured.minClearanceMm,
      interferenceVolumeMm3: measured.interferenceVolumeMm3,
      status,
      ...(opticalContainmentHint ? { opticalContainmentHint } : {}),
      ...(measured.volumeDeferred ? { volumeDeferred: true } : {}),
      ...(isDeferred ? { exactVolumeDeferred: true } : {}),
      ...(status === 'interference' && measured.exactVolumeStatus ? {
        exactVolumeStatus: measured.exactVolumeStatus,
        exactVolumeMm3: isUnmeasured ? null : measured.interferenceVolumeMm3,
      } : {}),
    };
    pairs.push(entry);
    if (status === 'interference') {
      hasInterference = true;
      overlappingPairs.push(entry);
      totalInterferenceVolumeMm3 += entry.interferenceVolumeMm3;
    } else if (status === 'contained') {
      containedPairs.push(entry);
    } else if (status === 'tight') {
      tightClearancePairs.push(entry);
    }
    if (status !== 'contained' && entry.minClearanceMm < minClearanceMm) {
      minClearanceMm = entry.minClearanceMm;
    }
  };
  if (maxDistanceMm !== undefined) {
    for (let k = 0; k < candidatePairs.length; k++) {
      visitPair(candidatePairs[k][0], candidatePairs[k][1]);
    }
  } else {
    for (let i = 0; i < bodies.length; i++) {
      for (let j = i + 1; j < bodies.length; j++) {
        visitPair(i, j);
      }
    }
  }

  const coplanarOverlaps = detectCoplanarOverlaps(bodies, coplanarPairs);
  const deferredPairs = overlappingPairs.filter(
    (p) => p.volumeDeferred || p.exactVolumeDeferred || p.exactVolumeStatus === 'deferred_budget',
  );
  const exactVolumeDeferredCount = Math.max(deferredPairs.length, exactBudgetState?.deferredCount ?? 0);
  const exactBudgetExceeded = Boolean(exactVolumeDeferredCount > 0 || exactBudgetState?.budgetExceeded);
  const warnings: string[] = [];
  if (exactVolumeDeferredCount > 0) {
    const deferredList = deferredPairs
      .slice(0, 5)
      .map((p) => `${p.bodyA} <-> ${p.bodyB}`)
      .join(', ');
    warnings.push(
      `Exact interference volume deferred on ${exactVolumeDeferredCount} colliding pair(s) (complexity cap or budget): ${deferredList}. Reported interferenceVolumeMm3=0 does not imply zero collision.`,
    );
  }
  const touchingPairs = pairs.filter((p) => p.status === 'touching');
  const volumetricInterferenceCount = overlappingPairs.filter((p) => p.interferenceVolumeMm3 > 0).length;
  const unresolvedInterferenceCount = overlappingPairs.filter((p) => p.interferenceVolumeMm3 <= 0).length;
  const connectivity = computeAssemblyConnectivity(
    structuralBodies,
    (a, b) => {
      if (excludeIntraFrame && a.frameRootIdx !== undefined && a.frameRootIdx === b.frameRootIdx) {
        return { minClearanceMm: 0, interferenceVolumeMm3: 0, interfering: false };
      }
      const k = pairSetKey(a.key, b.key);
      const cached = pairMeasureCache.get(k);
      if (cached) return cached;
      if (maxDistanceMm !== undefined) {
        const gap = aabbGapMm(a.aabb, b.aabb);
        if (gap > DEFAULT_CONTACT_TOL_MM) {
          return { minClearanceMm: gap, interferenceVolumeMm3: 0, interfering: false };
        }
      }
      const m = measurePreparedPair(a, b, touchTol, interferenceVolTol, segmentsPerQuarter, effectivePairBudgetMs);
      if (m) pairMeasureCache.set(k, m);
      return m;
    },
    DEFAULT_CONTACT_TOL_MM,
  );
  return {
    pairs,
    overlappingPairs,
    touchingPairs,
    touchingCount: touchingPairs.length,
    volumetricInterferenceCount,
    unresolvedInterferenceCount,
    containedPairs,
    tightClearancePairs,
    minClearanceMm: pairs.length === 0 || !Number.isFinite(minClearanceMm) ? null : minClearanceMm,
    totalInterferenceVolumeMm3,
    hasInterference,
    floatingCount: connectivity.floatingParts,
    maxAirGapMm: connectivity.maxAirGapMm,
    ...(exactBudgetExceeded ? { exactBudgetExceeded: true } : {}),
    ...(exactVolumeDeferredCount > 0 ? { exactVolumeDeferredCount, warnings } : {}),
    ...(coplanarOverlaps.length > 0 ? { coplanarOverlaps } : {}),
  };
}

/**
 * Evaluates deferred `check` statements referencing `clearance(a, b)` or `interference(a, b)`
 * after all parts/subassemblies are instantiated and evaluated into world B-Reps.
 */
export function evaluateDeferredAssemblyChecks(
  deferredChecks: readonly DeferredAssemblyCheckSpec[],
  doc: StudioDoc,
  emittedBodies: ReadonlyMap<string, BodyRecord>,
  evalRes: EvalResult,
  checksOut: BarocadCheckResult[],
  errorsOut: string[],
  warningsOut?: string[],
): void {
  evaluateDeferredAssemblyChecksImpl(deferredChecks, doc, emittedBodies, evalRes, checksOut, errorsOut, {
    buildPreparedBodies: buildPreparedBodiesFromDoc,
    measurePair: measurePreparedPair,
    pairKey: pairSetKey,
    touchTolMm: DEFAULT_TOUCH_TOL_MM,
    interferenceVolTolMm3: DEFAULT_INTERFERENCE_VOL_TOL_MM3,
    isSurfaceDecal: isSurfaceDecalBody,
    isIntraFrameSibling: (a, b) => a.frameRootIdx !== undefined && a.frameRootIdx === b.frameRootIdx,
  }, warningsOut);
}
