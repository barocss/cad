import { nowMs } from './sharedHelpers.js';
import type { StudioDoc } from '@barocss/cad-model/doc';
import {
  booleanAnalytic,
  brepMassProperties,
  measureMinClearance,
  type Brep,
  type EvalResult,
} from '@barocss/cad-model/engine';
import type { BodyRecord } from './compiler/types.js';
import type { BarocadCheckResult, BarocadCompileSuccess } from './types.js';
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
  collectBodyBroadphasePairs,
  meshBvhsOverlapOrNear,
} from './clearanceMeshBvh.js';
import {
  aabbStrictlyEncloses,
  brepHasCurvedFace,
  buildPreparedBodiesFromDoc,
  isSurfaceDecalBody,
  pairSetKey,
  type PreparedBody,
} from './assemblyPreparedBodies.js';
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

interface MeasuredPairResult {
  readonly minClearanceMm: number;
  readonly interferenceVolumeMm3: number;
  readonly interfering: boolean;
  readonly volumeDeferred?: boolean;
  readonly exactVolumeDeferred?: boolean;
  readonly exactVolumeStatus?: ExactInterferenceVolumeStatus;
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

function tryCertifyCurvedClearanceDisjoint(
  a: PreparedBody,
  b: PreparedBody,
  brepA: Brep,
  brepB: Brep,
  hasCurved: boolean,
  touchTol: number,
  exactBudgetState: ExactBudgetState | undefined,
): MeasuredPairResult | null {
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
  explicitPairBudget = true,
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
    const facePairProduct = brepA.faces.length * brepB.faces.length;
    if (facePairProduct > 4096 && hasCurved) {
      const certified = tryCertifyCurvedClearanceDisjoint(a, b, brepA, brepB, hasCurved, touchTol, exactBudgetState);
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
      const planarLowFaceSlackMs = !explicitPairBudget && !hasCurved && facePairProduct <= 256
        ? (remainingExactMs !== undefined ? Math.min(500, remainingExactMs) : 500)
        : undefined;
      const inter = booleanAnalytic(brepA, brepB, 'intersection', {
        id: 'asm_inter',
        budgetMs: planarLowFaceSlackMs ?? effectiveBooleanBudgetMs ?? 4000,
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
        const certified = tryCertifyCurvedClearanceDisjoint(a, b, brepA, brepB, hasCurved, touchTol, exactBudgetState);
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

interface ClearanceSweepRunContext {
  readonly bodies: readonly PreparedBody[];
  readonly excludeIntraFrame: boolean;
  readonly ignored: ReadonlySet<string>;
  readonly touchTol: number;
  readonly tightClearanceMm: number;
  readonly interferenceVolTol: number;
  readonly segmentsPerQuarter: number | undefined;
  readonly effectivePairBudgetMs: number | undefined;
  readonly explicitPairBudget: boolean;
  readonly maxDistanceMm: number | undefined;
  readonly exactBudgetState: ExactBudgetState | undefined;
  readonly pairMeasureCache: Map<string, AssemblyQueryPairMeasurement>;
  readonly coplanarPairs: [number, number][];
  readonly pairs: AssemblyPairClearance[];
  readonly overlappingPairs: AssemblyPairClearance[];
  readonly containedPairs: AssemblyPairClearance[];
  readonly tightClearancePairs: AssemblyPairClearance[];
  minClearanceMm: number;
  totalInterferenceVolumeMm3: number;
  hasInterference: boolean;
}

function isEligibleAssemblyClearancePair(ctx: ClearanceSweepRunContext, a: PreparedBody, b: PreparedBody): boolean {
  if (ctx.excludeIntraFrame && a.frameRootIdx !== undefined && a.frameRootIdx === b.frameRootIdx) return false;
  if (isSurfaceDecalBody(a) || isSurfaceDecalBody(b)) return false;
  if (ctx.ignored.has(pairSetKey(a.id, b.id)) || ctx.ignored.has(pairSetKey(a.key, b.key))) return false;
  return true;
}

function evaluateEligibleAssemblyClearancePair(
  ctx: ClearanceSweepRunContext,
  i: number,
  j: number,
): AssemblyPairClearance | null {
  const a = ctx.bodies[i];
  const b = ctx.bodies[j];
  if (!isEligibleAssemblyClearancePair(ctx, a, b)) return null;
  if (aabbGapMm(a.aabb, b.aabb) <= 0.05) ctx.coplanarPairs.push([i, j]);
  const measured = measurePreparedPair(
    a,
    b,
    ctx.touchTol,
    ctx.interferenceVolTol,
    ctx.segmentsPerQuarter,
    ctx.effectivePairBudgetMs,
    ctx.maxDistanceMm,
    ctx.exactBudgetState,
    ctx.tightClearanceMm,
    ctx.explicitPairBudget,
  );
  if (!measured) return null;
  ctx.pairMeasureCache.set(pairSetKey(a.key, b.key), measured);
  let status: BarocadClearanceStatus;
  let opticalContainmentHint: string | undefined;
  if (measured.interfering) {
    const hasMeasuredExactVol =
      !measured.volumeDeferred && !measured.exactVolumeDeferred && measured.exactVolumeStatus === 'measured';
    const aVolEnclosed = isVolumetricallyContained(a, b, measured);
    const bVolEnclosed = isVolumetricallyContained(b, a, measured);
    const aStrict = a.isTransmissive && aabbStrictlyEncloses(a.aabb, b.aabb, ctx.touchTol) && (!hasMeasuredExactVol || aVolEnclosed);
    const bStrict = b.isTransmissive && aabbStrictlyEncloses(b.aabb, a.aabb, ctx.touchTol) && (!hasMeasuredExactVol || bVolEnclosed);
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
  } else if (measured.minClearanceMm <= ctx.touchTol) {
    status = 'touching';
  } else if (measured.minClearanceMm < ctx.tightClearanceMm) {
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
  if (status !== 'contained' && entry.minClearanceMm < ctx.minClearanceMm) {
    ctx.minClearanceMm = entry.minClearanceMm;
  }
  return entry;
}

function appendClassifiedClearancePairEntry(ctx: ClearanceSweepRunContext, entry: AssemblyPairClearance): void {
  ctx.pairs.push(entry);
  if (entry.status === 'interference') {
    ctx.hasInterference = true;
    ctx.overlappingPairs.push(entry);
    ctx.totalInterferenceVolumeMm3 += entry.interferenceVolumeMm3;
  } else if (entry.status === 'contained') {
    ctx.containedPairs.push(entry);
  } else if (entry.status === 'tight') {
    ctx.tightClearancePairs.push(entry);
  }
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

  const useLazyBreps = Boolean(result.evalResult?.ok && result.evalResult.bodies.length >= 32);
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

  const excludeIntraFrame = options.excludeIntraFrame !== false;
  const effectivePairBudgetMs = pairBudgetMs ?? (bodies.length >= 32 ? 150 : undefined);
  const maxExactBooleanMs = validatePositiveFiniteOption(options.maxExactBooleanMs, 'maxExactBooleanMs');
  const exactBudgetState: ExactBudgetState | undefined = (maxExactBooleanMs !== undefined || bodies.length >= 32)
    ? { limitMs: maxExactBooleanMs ?? 15_000, spentMs: 0, deferredCount: 0, budgetExceeded: false }
    : undefined;

  const sweepCtx: ClearanceSweepRunContext = {
    bodies,
    excludeIntraFrame,
    ignored,
    touchTol,
    tightClearanceMm,
    interferenceVolTol,
    segmentsPerQuarter,
    effectivePairBudgetMs,
    explicitPairBudget: pairBudgetMs !== undefined,
    maxDistanceMm,
    exactBudgetState,
    pairMeasureCache: new Map<string, AssemblyQueryPairMeasurement>(),
    coplanarPairs: [],
    pairs: [],
    overlappingPairs: [],
    containedPairs: [],
    tightClearancePairs: [],
    minClearanceMm: Infinity,
    totalInterferenceVolumeMm3: 0,
    hasInterference: false,
  };

  if (maxDistanceMm !== undefined) {
    const candidatePairs = collectBodyBroadphasePairs(bodies.map((b) => b.aabb), Math.max(maxDistanceMm, touchTol));
    for (let k = 0; k < candidatePairs.length; k++) {
      const entry = evaluateEligibleAssemblyClearancePair(sweepCtx, candidatePairs[k][0], candidatePairs[k][1]);
      if (entry) appendClassifiedClearancePairEntry(sweepCtx, entry);
    }
  } else {
    // Default mode (#6485): AABB broadphase + distance-sorted early-exit.
    // Phase 1 evaluates all pairs within nearCutoffMm (capturing 100% of overlapping, contained,
    // touching, tight, coplanar, and contact-graph pairs). Phase 2 runs only if all pairs exceed
    // nearCutoffMm, sorting remaining pairs by ascending AABB gap and stopping as soon as
    // boxGap >= minClearanceMm. Canonical (i, j) ordering and pair counts are preserved.
    const bodyCount = bodies.length;
    const bodyAabbs = bodies.map((b) => b.aabb);
    const nearCutoffMm = Math.max(tightClearanceMm, touchTol, DEFAULT_CONTACT_TOL_MM, 0.05);
    const nearCandidates = collectBodyBroadphasePairs(bodyAabbs, nearCutoffMm);
    const evaluatedByIndex = new Map<number, AssemblyPairClearance | null>();
    const visitedFlags = new Uint8Array(bodyCount * bodyCount);

    const nearWithGap = nearCandidates.map(([i, j]) => ({
      i,
      j,
      gap: aabbGapMm(bodyAabbs[i], bodyAabbs[j]),
    }));
    nearWithGap.sort((x, y) => x.gap - y.gap || x.i - y.i || x.j - y.j);
    for (let k = 0; k < nearWithGap.length; k++) {
      const { i, j } = nearWithGap[k];
      const flatIdx = i * bodyCount + j;
      visitedFlags[flatIdx] = 1;
      evaluatedByIndex.set(flatIdx, evaluateEligibleAssemblyClearancePair(sweepCtx, i, j));
    }

    if (sweepCtx.minClearanceMm > nearCutoffMm) {
      const farCandidates: { i: number; j: number; gap: number }[] = [];
      for (let i = 0; i < bodyCount; i++) {
        for (let j = i + 1; j < bodyCount; j++) {
          const flatIdx = i * bodyCount + j;
          if (visitedFlags[flatIdx]) continue;
          if (!isEligibleAssemblyClearancePair(sweepCtx, bodies[i], bodies[j])) continue;
          const gap = aabbGapMm(bodyAabbs[i], bodyAabbs[j]);
          if (gap < sweepCtx.minClearanceMm) {
            farCandidates.push({ i, j, gap });
          }
        }
      }
      farCandidates.sort((x, y) => x.gap - y.gap || x.i - y.i || x.j - y.j);
      for (let k = 0; k < farCandidates.length; k++) {
        const { i, j, gap } = farCandidates[k];
        if (gap >= sweepCtx.minClearanceMm) break; // Certified early-exit: trueClearance >= gap >= minClearanceMm
        const flatIdx = i * bodyCount + j;
        visitedFlags[flatIdx] = 1;
        evaluatedByIndex.set(flatIdx, evaluateEligibleAssemblyClearancePair(sweepCtx, i, j));
      }
    }

    for (let i = 0; i < bodyCount; i++) {
      for (let j = i + 1; j < bodyCount; j++) {
        const a = bodies[i];
        const b = bodies[j];
        if (!isEligibleAssemblyClearancePair(sweepCtx, a, b)) continue;
        const flatIdx = i * bodyCount + j;
        if (visitedFlags[flatIdx]) {
          const entry = evaluatedByIndex.get(flatIdx);
          if (entry) appendClassifiedClearancePairEntry(sweepCtx, entry);
        } else {
          const boxGap = aabbGapMm(bodyAabbs[i], bodyAabbs[j]);
          if (boxGap < sweepCtx.minClearanceMm) sweepCtx.minClearanceMm = boxGap;
          appendClassifiedClearancePairEntry(sweepCtx, {
            bodyA: a.id,
            bodyB: b.id,
            minClearanceMm: boxGap,
            interferenceVolumeMm3: 0,
            status: 'clear',
          });
        }
      }
    }
  }

  const coplanarOverlaps = detectCoplanarOverlaps(bodies, sweepCtx.coplanarPairs);
  const deferredPairs = sweepCtx.overlappingPairs.filter(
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
  const touchingPairs = sweepCtx.pairs.filter((p) => p.status === 'touching');
  const volumetricInterferenceCount = sweepCtx.overlappingPairs.filter((p) => p.interferenceVolumeMm3 > 0).length;
  const unresolvedInterferenceCount = sweepCtx.overlappingPairs.filter((p) => p.interferenceVolumeMm3 <= 0).length;
  const connectivity = computeAssemblyConnectivity(
    structuralBodies,
    (a, b) => {
      if (excludeIntraFrame && a.frameRootIdx !== undefined && a.frameRootIdx === b.frameRootIdx) {
        return { minClearanceMm: 0, interferenceVolumeMm3: 0, interfering: false };
      }
      const k = pairSetKey(a.key, b.key);
      const cached = sweepCtx.pairMeasureCache.get(k);
      if (cached) return cached;
      if (maxDistanceMm !== undefined) {
        const gap = aabbGapMm(a.aabb, b.aabb);
        if (gap > DEFAULT_CONTACT_TOL_MM) {
          return { minClearanceMm: gap, interferenceVolumeMm3: 0, interfering: false };
        }
      }
      const m = measurePreparedPair(a, b, touchTol, interferenceVolTol, segmentsPerQuarter, effectivePairBudgetMs);
      if (m) sweepCtx.pairMeasureCache.set(k, m);
      return m;
    },
    DEFAULT_CONTACT_TOL_MM,
    {
      needMaxAirGap: true,
      ...(excludeIntraFrame
        ? { isZeroDistancePair: (a, b) => a.frameRootIdx !== undefined && a.frameRootIdx === b.frameRootIdx }
        : {}),
    },
  );
  return {
    pairs: sweepCtx.pairs,
    overlappingPairs: sweepCtx.overlappingPairs,
    touchingPairs,
    touchingCount: touchingPairs.length,
    volumetricInterferenceCount,
    unresolvedInterferenceCount,
    containedPairs: sweepCtx.containedPairs,
    tightClearancePairs: sweepCtx.tightClearancePairs,
    minClearanceMm: sweepCtx.pairs.length === 0 || !Number.isFinite(sweepCtx.minClearanceMm) ? null : sweepCtx.minClearanceMm,
    totalInterferenceVolumeMm3: sweepCtx.totalInterferenceVolumeMm3,
    hasInterference: sweepCtx.hasInterference,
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
    buildPreparedBodies: (d, er, hints) => buildPreparedBodiesFromDoc(d, er, {
      lazyBreps: Boolean(er?.ok && er.bodies.length >= 32),
      needNarrowphase: hints?.needNarrowphase,
    }),
    measurePair: measurePreparedPair,
    pairKey: pairSetKey,
    touchTolMm: DEFAULT_TOUCH_TOL_MM,
    interferenceVolTolMm3: DEFAULT_INTERFERENCE_VOL_TOL_MM3,
    isSurfaceDecal: isSurfaceDecalBody,
    isIntraFrameSibling: (a, b) => a.frameRootIdx !== undefined && a.frameRootIdx === b.frameRootIdx,
  }, warningsOut);
}
