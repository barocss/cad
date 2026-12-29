/**
 * #4887 — Simultaneous 5-Axis Machining Simulation Replay Pipeline:
 * - Lifts 5-axis toolpath waypoints onto a deterministic replay timeline with full tool pose
 *   (`tipMM`, unit `toolAxis`) and continuous rotary axis angles (`A/C` trunnion or `B/C` head-head).
 * - Connects tilted-tool-axis multi-dexel volumetric stock removal (X/Y/Z tri-dexel IPW) to replay
 *   steps, with explicit resolution/bounds disclosure when downsampled for performance.
 * - Detects and merges holder/shank/machine/rotary interference intervals linked directly to exact
 *   replay waypoint indices, timestamps, and normalized timeline progress.
 * - Fail-closed input validation on NaN/non-finite poses, zero-length axes, and invalid configs.
 */

import {
  add3,
  clamp,
  dot3,
  len3,
  norm3,
  roundTo,
  scale3,
  sub3,
  type Vec3,
} from '@barocss/cad';
import {
  evaluateRotaryDynamics,
  evaluateToolHolderBladeClearance,
  generateFiveAxisSwarfToolpath,
  solveFiveAxisKinematics,
  type Cam5Vec3,
  type FiveAxisKinematicsKind,
  type FiveAxisToolAssemblySpec,
  type FiveAxisWaypoint,
  type ImpellerBladeSurface,
  type RotaryDynamicsStats,
} from '../analysis/five-axis-cam.js';
import {
  createMultiDexelStock,
  inspectMultiDexelStock,
  subtractTiltedToolFromStock,
  type MultiDexelStock,
  type Vec3Tuple,
} from './multi-dexel-stock.js';

export const FIVE_AXIS_REPLAY_SCHEMA = 'barocss-five-axis-replay-v1' as const;

export type FiveAxisReplayErrorCode =
  | 'FIVE_AXIS_REPLAY_INVALID_WAYPOINTS'
  | 'FIVE_AXIS_REPLAY_INVALID_KINEMATICS'
  | 'FIVE_AXIS_REPLAY_INVALID_TOOL'
  | 'FIVE_AXIS_REPLAY_INVALID_STOCK'
  | 'FIVE_AXIS_REPLAY_INVALID_OBSTACLE'
  | 'FIVE_AXIS_REPLAY_INVALID_TIME';

export type FiveAxisInterferenceCode =
  | 'HOLDER_FIXTURE_COLLISION'
  | 'HOLDER_BLADE_COLLISION'
  | 'HEAD_TABLE_CLEARANCE_VIOLATION'
  | 'ROTARY_LIMIT_EXCEEDED';

/** Typed fail-closed error thrown on invalid 5-axis replay inputs. */
export class FiveAxisReplayError extends Error {
  readonly code: FiveAxisReplayErrorCode;
  readonly details?: Readonly<Record<string, unknown>>;

  constructor(
    code: FiveAxisReplayErrorCode,
    message: string,
    details?: Readonly<Record<string, unknown>>,
  ) {
    super(`[${code}] ${message}`);
    this.name = 'FiveAxisReplayError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

export function isFiveAxisReplayError(
  err: unknown,
  ...codes: FiveAxisReplayErrorCode[]
): err is FiveAxisReplayError {
  if (!(err instanceof FiveAxisReplayError)) return false;
  return codes.length === 0 || codes.includes(err.code);
}

/** Input waypoint accepted by 5-axis replay (directly compatible with `FiveAxisWaypoint`). */
export interface FiveAxisReplayWaypointInput {
  readonly tipMM: Cam5Vec3;
  readonly toolAxis: Cam5Vec3;
  readonly motion?: 'feed' | 'rapid';
  readonly feedMMPerMin?: number;
  readonly aDeg?: number;
  readonly bDeg?: number;
  readonly cDeg?: number;
  readonly headCollisionFree?: boolean;
  readonly bladeClearanceMM?: number;
}

export interface FiveAxisRotaryLimitsConfig {
  /** Travel envelope for the primary tilt axis (A for `trunnion-ac`, B for `head-head-bc`). */
  readonly primaryLimitsDeg?: { readonly minDeg: number; readonly maxDeg: number };
  /** Optional travel envelope for the C rotary axis (omit for continuous ±∞ C-axis). */
  readonly cLimitsDeg?: { readonly minDeg: number; readonly maxDeg: number };
  /** Optional maximum rotary speed (deg/sec) used to bound segment duration. */
  readonly maxRotarySpeedDegPerSec?: number;
  /** Optional minimum Z height (mm) for spindle head / holder top above machine table. */
  readonly minHeadClearanceZMM?: number;
}

export interface FiveAxisReplayToolSpec {
  /** Cutting tip radius in mm (> 0). */
  readonly radiusMM: number;
  /** Cutter end profile: `'ball'` (hemispherical tip) or `'flat'` (flat endmill, default). */
  readonly tipKind?: 'flat' | 'ball';
  /** Cutting flute length in mm (> 0). */
  readonly fluteLengthMM: number;
  /** Shank length from tip to holder base in mm (defaults to `fluteLengthMM * 1.5`). */
  readonly shankLengthMM?: number;
  /** Shank radius in mm (defaults to `radiusMM`). */
  readonly shankRadiusMM?: number;
  /** Tapered holder length in mm (defaults to `30`). */
  readonly holderLengthMM?: number;
  /** Holder bottom radius in mm (defaults to `Math.max(radiusMM * 2, 10)`). */
  readonly holderBaseRadiusMM?: number;
  /** Holder top radius in mm (defaults to `Math.max(radiusMM * 3, 16)`). */
  readonly holderTopRadiusMM?: number;
  /** Minimum allowed clearance between shank/holder and obstacles in mm (>= 0, default `0`). */
  readonly minClearanceMM?: number;
}

export interface FiveAxisReplayObstacleBox {
  readonly id: string;
  readonly min: Vec3Tuple;
  readonly max: Vec3Tuple;
}

export interface FiveAxisReplayObstaclesSpec {
  /** Fixture, clamp, or machine structure AABBs checked against tilted shank & holder envelope. */
  readonly fixtureBoxes?: readonly FiveAxisReplayObstacleBox[];
  /** Optional impeller blade ruled surfaces checked via `evaluateToolHolderBladeClearance`. */
  readonly impellerBlades?: readonly ImpellerBladeSurface[];
  /** Half blade thickness (mm) when `impellerBlades` is provided (default `1.0`). */
  readonly bladeHalfThicknessMM?: number;
}

export interface FiveAxisReplayStockSpec {
  readonly bounds: { readonly min: Vec3Tuple; readonly max: Vec3Tuple };
  /** Requested tri-dexel pitch in mm (> 0). Auto-scaled with explicit disclosure if `maxTotalRays` is exceeded. */
  readonly dexelStepMM?: number;
  /** Performance ray budget across X+Y+Z grids (default `30_000`, hard max `200_000`). */
  readonly maxTotalRays?: number;
  /** Maximum substeps per move segment for swept tilted tool removal (default `16`, max `128`). */
  readonly maxSubstepsPerMove?: number;
}

export interface FiveAxisReplayInput {
  readonly waypoints: readonly FiveAxisReplayWaypointInput[];
  readonly kinematics?: FiveAxisKinematicsKind;
  readonly rotaryConfig?: FiveAxisRotaryLimitsConfig;
  readonly tool: FiveAxisReplayToolSpec;
  readonly defaultFeedMMPerMin?: number;
  readonly rapidRateMMPerMin?: number;
  readonly stock?: FiveAxisReplayStockSpec;
  readonly obstacles?: FiveAxisReplayObstaclesSpec;
  /** Retain final `MultiDexelStock` grid on result for downstream mesh/inspection consumers (default `false`). */
  readonly retainStockModel?: boolean;
}

export interface FiveAxisRotaryPose {
  readonly kinematics: FiveAxisKinematicsKind;
  /** A-axis angle (deg) for `'trunnion-ac'`, `null` for `'head-head-bc'`. */
  readonly aDeg: number | null;
  /** B-axis angle (deg) for `'head-head-bc'`, `null` for `'trunnion-ac'`. */
  readonly bDeg: number | null;
  /** Continuous unwrapped C-axis angle (deg). */
  readonly cDeg: number;
  /** Primary tilt angle (deg): equals `aDeg` for `'trunnion-ac'` or `bDeg` for `'head-head-bc'`. */
  readonly primaryDeg: number;
}

export interface FiveAxisStepStockState {
  readonly remainingVolumeMm3: number;
  readonly removedVolumeMm3: number;
  readonly stepRemovedVolumeMm3: number;
  readonly removedFraction: number;
  readonly undercutRayCount: number;
}

export interface FiveAxisStepInterference {
  readonly hasInterference: boolean;
  readonly codes: readonly FiveAxisInterferenceCode[];
  readonly minClearanceMM: number | null;
  readonly obstacleIds: readonly string[];
}

export interface FiveAxisReplayFrame {
  readonly waypointIndex: number;
  readonly timeSec: number;
  readonly normalizedProgress: number;
  readonly motion: 'feed' | 'rapid';
  readonly feedMMPerMin: number;
  readonly tipMM: Cam5Vec3;
  readonly toolAxis: Cam5Vec3;
  readonly tiltAngleDeg: number;
  readonly rotary: FiveAxisRotaryPose;
  readonly rotaryDeltaDeg: {
    readonly primaryDeltaDeg: number;
    readonly cDeltaDeg: number;
  };
  readonly stockState: FiveAxisStepStockState | null;
  readonly interference: FiveAxisStepInterference;
}

export interface FiveAxisInterferenceInterval {
  readonly id: string;
  readonly code: FiveAxisInterferenceCode;
  readonly severity: 'error' | 'warning';
  readonly startWaypointIndex: number;
  readonly endWaypointIndex: number;
  readonly startTimeSec: number;
  readonly endTimeSec: number;
  readonly startProgress: number;
  readonly endProgress: number;
  readonly minClearanceMM: number | null;
  readonly worstWaypointIndex: number;
  readonly obstacleIds: readonly string[];
  readonly message: string;
}

export interface MultiDexelResolutionDisclosure {
  readonly stockBoundsMM: {
    readonly min: Vec3Tuple;
    readonly max: Vec3Tuple;
  };
  readonly requestedStepMM: number;
  readonly effectiveStepMM: number;
  readonly downsampled: boolean;
  readonly maxTotalRays: number;
  readonly totalRays: number;
  readonly gridCounts: {
    readonly xGrid: readonly [number, number];
    readonly yGrid: readonly [number, number];
    readonly zGrid: readonly [number, number];
  };
  readonly disclosure: string;
}

export interface FiveAxisStockRemovalSummary {
  readonly modelKind: 'multi-dexel-3axis-tilted';
  readonly initialVolumeMm3: number;
  readonly finalRemainingVolumeMm3: number;
  readonly totalRemovedVolumeMm3: number;
  readonly removedFraction: number;
  readonly finalGridVolumesMm3: {
    readonly x: number;
    readonly y: number;
    readonly z: number;
  };
  readonly undercutRayCount: number;
  readonly removedRegionBoundsMM: {
    readonly min: Vec3Tuple;
    readonly max: Vec3Tuple;
  } | null;
  readonly resolution: MultiDexelResolutionDisclosure;
}

export interface FiveAxisReplayResult {
  readonly schema: typeof FIVE_AXIS_REPLAY_SCHEMA;
  readonly kinematics: FiveAxisKinematicsKind;
  readonly waypointCount: number;
  readonly totalDurationSec: number;
  readonly totalPathLengthMM: number;
  readonly maxTiltAngleDeg: number;
  readonly minTiltAngleDeg: number;
  readonly rotaryRangeDeg: {
    readonly primaryMinDeg: number;
    readonly primaryMaxDeg: number;
    readonly cMinDeg: number;
    readonly cMaxDeg: number;
  };
  readonly dynamics: RotaryDynamicsStats;
  readonly frames: readonly FiveAxisReplayFrame[];
  readonly interferenceIntervals: readonly FiveAxisInterferenceInterval[];
  readonly interferenceFree: boolean;
  readonly stockRemoval: FiveAxisStockRemovalSummary | null;
  readonly stockModel?: MultiDexelStock;
}

export interface FiveAxisReplaySample {
  readonly timeSec: number;
  readonly normalizedProgress: number;
  readonly segmentIndex: number;
  readonly segmentFraction: number;
  readonly tipMM: Cam5Vec3;
  readonly toolAxis: Cam5Vec3;
  readonly tiltAngleDeg: number;
  readonly rotary: FiveAxisRotaryPose;
  readonly stockState: FiveAxisStepStockState | null;
  readonly activeInterferenceIntervals: readonly FiveAxisInterferenceInterval[];
  readonly hasActiveInterference: boolean;
}

export interface FiveAxisSwarfPresetReplayOptions {
  readonly kinematics?: FiveAxisKinematicsKind;
  readonly rotaryConfig?: FiveAxisRotaryLimitsConfig;
  readonly dexelStepMM?: number;
  readonly maxTotalRays?: number;
  readonly includeFixtureObstacle?: boolean;
  readonly retainStockModel?: boolean;
}

// --- Internal validation & geometry helpers ---

const DEFAULT_MAX_TOTAL_RAYS = 30_000;
const HARD_MAX_TOTAL_RAYS = 200_000;
const DEFAULT_MAX_SUBSTEPS = 16;
const HARD_MAX_SUBSTEPS = 128;

const r4 = (v: number): number => roundTo(v, 4);
const r6 = (v: number): number => roundTo(v, 6);

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function requireFiniteVec3(v: unknown, field: string, code: FiveAxisReplayErrorCode): Cam5Vec3 {
  if (!Array.isArray(v) || v.length !== 3) {
    throw new FiveAxisReplayError(code, `${field} must be a 3-element numeric vector.`);
  }
  const x = v[0], y = v[1], z = v[2];
  if (
    typeof x !== 'number' || !Number.isFinite(x)
    || typeof y !== 'number' || !Number.isFinite(y)
    || typeof z !== 'number' || !Number.isFinite(z)
  ) {
    throw new FiveAxisReplayError(code, `${field} must contain 3 finite numbers (got [${String(x)}, ${String(y)}, ${String(z)}]).`, { field });
  }
  return [x, y, z];
}

function requirePositiveFinite(v: unknown, field: string, code: FiveAxisReplayErrorCode): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) {
    throw new FiveAxisReplayError(code, `${field} must be a finite number > 0 (got ${String(v)}).`, { field, value: v });
  }
  return v;
}

function requireNonNegativeFinite(v: unknown, field: string, code: FiveAxisReplayErrorCode): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) {
    throw new FiveAxisReplayError(code, `${field} must be a finite number >= 0 (got ${String(v)}).`, { field, value: v });
  }
  return v;
}

function pointToAabbDistance(p: Vec3, min: Vec3Tuple, max: Vec3Tuple): number {
  const dx = p[0] < min[0] ? min[0] - p[0] : p[0] > max[0] ? p[0] - max[0] : 0;
  const dy = p[1] < min[1] ? min[1] - p[1] : p[1] > max[1] ? p[1] - max[1] : 0;
  const dz = p[2] < min[2] ? min[2] - p[2] : p[2] > max[2] ? p[2] - max[2] : 0;
  return Math.hypot(dx, dy, dz);
}

function slerpUnitAxis(a: Cam5Vec3, b: Cam5Vec3, t: number): Cam5Vec3 {
  const d = clamp(dot3(a, b), -1, 1);
  if (d > 0.999999) {
    return norm3([
      a[0] + (b[0] - a[0]) * t,
      a[1] + (b[1] - a[1]) * t,
      a[2] + (b[2] - a[2]) * t,
    ]);
  }
  const theta = Math.acos(d);
  const sinT = Math.sin(theta);
  if (sinT < 1e-8) {
    // Near-antipodal fallback: rotate smoothly via orthogonal vector.
    const ref: Cam5Vec3 = Math.abs(a[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
    const perp = norm3([
      a[1] * ref[2] - a[2] * ref[1],
      a[2] * ref[0] - a[0] * ref[2],
      a[0] * ref[1] - a[1] * ref[0],
    ]);
    const ang = t * Math.PI;
    return norm3(add3(scale3(a, Math.cos(ang)), scale3(perp, Math.sin(ang))));
  }
  const w0 = Math.sin((1 - t) * theta) / sinT;
  const w1 = Math.sin(t * theta) / sinT;
  return norm3([
    a[0] * w0 + b[0] * w1,
    a[1] * w0 + b[1] * w1,
    a[2] * w0 + b[2] * w1,
  ]);
}

interface ResolvedTool {
  readonly radiusMM: number;
  readonly tipKind: 'flat' | 'ball';
  readonly fluteLengthMM: number;
  readonly shankLengthMM: number;
  readonly shankRadiusMM: number;
  readonly holderLengthMM: number;
  readonly holderBaseRadiusMM: number;
  readonly holderTopRadiusMM: number;
  readonly minClearanceMM: number;
  readonly assemblySpec: FiveAxisToolAssemblySpec;
}

function resolveTool(raw: FiveAxisReplayToolSpec | undefined | null): ResolvedTool {
  if (!raw || !isPlainObject(raw)) {
    throw new FiveAxisReplayError('FIVE_AXIS_REPLAY_INVALID_TOOL', 'tool specification is required.');
  }
  const radiusMM = requirePositiveFinite(raw.radiusMM, 'tool.radiusMM', 'FIVE_AXIS_REPLAY_INVALID_TOOL');
  const tipKind = raw.tipKind ?? 'flat';
  if (tipKind !== 'flat' && tipKind !== 'ball') {
    throw new FiveAxisReplayError('FIVE_AXIS_REPLAY_INVALID_TOOL', `tool.tipKind must be "flat" or "ball" (got ${String(tipKind)}).`);
  }
  const fluteLengthMM = requirePositiveFinite(raw.fluteLengthMM, 'tool.fluteLengthMM', 'FIVE_AXIS_REPLAY_INVALID_TOOL');
  const shankLengthMM = raw.shankLengthMM !== undefined
    ? requirePositiveFinite(raw.shankLengthMM, 'tool.shankLengthMM', 'FIVE_AXIS_REPLAY_INVALID_TOOL')
    : Math.max(fluteLengthMM * 1.5, fluteLengthMM + 6);
  if (shankLengthMM < fluteLengthMM - 1e-9) {
    throw new FiveAxisReplayError(
      'FIVE_AXIS_REPLAY_INVALID_TOOL',
      `tool.shankLengthMM (${shankLengthMM}) must be >= tool.fluteLengthMM (${fluteLengthMM}).`,
    );
  }
  const shankRadiusMM = raw.shankRadiusMM !== undefined
    ? requirePositiveFinite(raw.shankRadiusMM, 'tool.shankRadiusMM', 'FIVE_AXIS_REPLAY_INVALID_TOOL')
    : radiusMM;
  const holderLengthMM = raw.holderLengthMM !== undefined
    ? requirePositiveFinite(raw.holderLengthMM, 'tool.holderLengthMM', 'FIVE_AXIS_REPLAY_INVALID_TOOL')
    : 30;
  const holderBaseRadiusMM = raw.holderBaseRadiusMM !== undefined
    ? requirePositiveFinite(raw.holderBaseRadiusMM, 'tool.holderBaseRadiusMM', 'FIVE_AXIS_REPLAY_INVALID_TOOL')
    : Math.max(radiusMM * 2, 10);
  const holderTopRadiusMM = raw.holderTopRadiusMM !== undefined
    ? requirePositiveFinite(raw.holderTopRadiusMM, 'tool.holderTopRadiusMM', 'FIVE_AXIS_REPLAY_INVALID_TOOL')
    : Math.max(holderBaseRadiusMM * 1.5, 16);
  const minClearanceMM = raw.minClearanceMM !== undefined
    ? requireNonNegativeFinite(raw.minClearanceMM, 'tool.minClearanceMM', 'FIVE_AXIS_REPLAY_INVALID_TOOL')
    : 0;

  return {
    radiusMM,
    tipKind,
    fluteLengthMM,
    shankLengthMM,
    shankRadiusMM,
    holderLengthMM,
    holderBaseRadiusMM,
    holderTopRadiusMM,
    minClearanceMM,
    assemblySpec: {
      ballRadiusMM: radiusMM,
      fluteLengthMM,
      shankLengthMM,
      shankRadiusMM,
      holderLengthMM,
      holderBaseRadiusMM,
      holderTopRadiusMM,
      minBladeClearanceMM: minClearanceMM,
    },
  };
}

function estimateTotalRaysForStep(min: Vec3Tuple, max: Vec3Tuple, step: number): number {
  const nx = Math.max(1, Math.round((max[0] - min[0]) / step));
  const ny = Math.max(1, Math.round((max[1] - min[1]) / step));
  const nz = Math.max(1, Math.round((max[2] - min[2]) / step));
  return nx * ny + ny * nz + nx * nz;
}

function allocateStockWithDisclosure(
  spec: FiveAxisReplayStockSpec,
  toolRadiusMM: number,
): { readonly stock: MultiDexelStock; readonly disclosure: MultiDexelResolutionDisclosure; readonly maxSubsteps: number } {
  if (!isPlainObject(spec) || !isPlainObject(spec.bounds)) {
    throw new FiveAxisReplayError('FIVE_AXIS_REPLAY_INVALID_STOCK', 'stock.bounds { min, max } is required.');
  }
  const min = requireFiniteVec3(spec.bounds.min, 'stock.bounds.min', 'FIVE_AXIS_REPLAY_INVALID_STOCK');
  const max = requireFiniteVec3(spec.bounds.max, 'stock.bounds.max', 'FIVE_AXIS_REPLAY_INVALID_STOCK');
  for (let i = 0; i < 3; i++) {
    if (max[i] <= min[i]) {
      throw new FiveAxisReplayError('FIVE_AXIS_REPLAY_INVALID_STOCK', `stock.bounds.max[${i}] (${max[i]}) must exceed min[${i}] (${min[i]}).`);
    }
  }
  const maxDim = Math.max(max[0] - min[0], max[1] - min[1], max[2] - min[2]);
  const requestedStepMM = spec.dexelStepMM !== undefined
    ? requirePositiveFinite(spec.dexelStepMM, 'stock.dexelStepMM', 'FIVE_AXIS_REPLAY_INVALID_STOCK')
    : Math.max(0.5, Math.min(toolRadiusMM * 0.5, maxDim / 36));
  const maxTotalRays = spec.maxTotalRays ?? DEFAULT_MAX_TOTAL_RAYS;
  if (typeof maxTotalRays !== 'number' || !Number.isInteger(maxTotalRays) || maxTotalRays < 3 || maxTotalRays > HARD_MAX_TOTAL_RAYS) {
    throw new FiveAxisReplayError('FIVE_AXIS_REPLAY_INVALID_STOCK', `stock.maxTotalRays must be an integer in [3, ${HARD_MAX_TOTAL_RAYS}].`);
  }
  const maxSubsteps = spec.maxSubstepsPerMove ?? DEFAULT_MAX_SUBSTEPS;
  if (typeof maxSubsteps !== 'number' || !Number.isInteger(maxSubsteps) || maxSubsteps < 1 || maxSubsteps > HARD_MAX_SUBSTEPS) {
    throw new FiveAxisReplayError('FIVE_AXIS_REPLAY_INVALID_STOCK', `stock.maxSubstepsPerMove must be an integer in [1, ${HARD_MAX_SUBSTEPS}].`);
  }

  let effectiveStepMM = requestedStepMM;
  let totalRays = estimateTotalRaysForStep(min, max, effectiveStepMM);
  let downsampled = false;
  if (totalRays > maxTotalRays) {
    downsampled = true;
    // Scale step proportionally to sqrt(totalRays / maxTotalRays) and refine monotonically until within budget.
    effectiveStepMM = requestedStepMM * Math.sqrt(totalRays / maxTotalRays);
    for (let guard = 0; guard < 64 && estimateTotalRaysForStep(min, max, effectiveStepMM) > maxTotalRays; guard++) {
      effectiveStepMM *= 1.1;
    }
    if (estimateTotalRaysForStep(min, max, effectiveStepMM) > maxTotalRays) {
      effectiveStepMM = maxDim * 2;
    }
    effectiveStepMM = r4(effectiveStepMM);
    totalRays = estimateTotalRaysForStep(min, max, effectiveStepMM);
  }

  const stock = createMultiDexelStock({ min, max, step: effectiveStepMM });
  const actualRays = stock.xGrid.rays.length + stock.yGrid.rays.length + stock.zGrid.rays.length;
  const disclosureText = downsampled
    ? `Tri-dexel stock downsampled from requested ${r4(requestedStepMM)} mm to ${r4(effectiveStepMM)} mm (${actualRays} rays <= budget ${maxTotalRays}) over bounds [${min.join(', ')}]..[${max.join(', ')}] mm.`
    : `Tri-dexel stock simulated at full requested resolution ${r4(effectiveStepMM)} mm (${actualRays} rays <= budget ${maxTotalRays}) over bounds [${min.join(', ')}]..[${max.join(', ')}] mm.`;

  return {
    stock,
    maxSubsteps,
    disclosure: {
      stockBoundsMM: { min, max },
      requestedStepMM: r4(requestedStepMM),
      effectiveStepMM: r4(effectiveStepMM),
      downsampled,
      maxTotalRays,
      totalRays: actualRays,
      gridCounts: {
        xGrid: [stock.xGrid.uCount, stock.xGrid.vCount],
        yGrid: [stock.yGrid.uCount, stock.yGrid.vCount],
        zGrid: [stock.zGrid.uCount, stock.zGrid.vCount],
      },
      disclosure: disclosureText,
    },
  };
}

function evaluateHolderFixtureClearance(
  tipMM: Cam5Vec3,
  toolAxis: Cam5Vec3,
  tool: ResolvedTool,
  fixtureBoxes: readonly FiveAxisReplayObstacleBox[],
): { readonly minClearanceMM: number | null; readonly collidingIds: readonly string[] } {
  if (fixtureBoxes.length === 0) return { minClearanceMM: null, collidingIds: [] };
  // Sample stations along the non-cutting shank and tapered collet holder above fluteLengthMM.
  const startS = tool.fluteLengthMM;
  const totalLen = Math.max(startS + 1, tool.shankLengthMM + tool.holderLengthMM);
  const stations = 10;
  let globalMinClear = Infinity;
  const collidingSet = new Set<string>();

  for (let st = 0; st <= stations; st++) {
    const s = startS + ((totalLen - startS) * st) / stations;
    const pt = add3(tipMM, scale3(toolAxis, s));
    const localR = s <= tool.shankLengthMM
      ? tool.shankRadiusMM
      : tool.holderBaseRadiusMM
        + ((tool.holderTopRadiusMM - tool.holderBaseRadiusMM) * (s - tool.shankLengthMM))
        / Math.max(1e-6, tool.holderLengthMM);

    for (const box of fixtureBoxes) {
      const dist = pointToAabbDistance(pt, box.min, box.max);
      const clearance = dist - localR;
      if (clearance < globalMinClear) globalMinClear = clearance;
      if (clearance < tool.minClearanceMM - 1e-9) {
        collidingSet.add(box.id);
      }
    }
  }

  return {
    minClearanceMM: Number.isFinite(globalMinClear) ? r4(globalMinClear) : null,
    collidingIds: [...collidingSet],
  };
}

function validateRotaryConfig(
  cfg: FiveAxisRotaryLimitsConfig | undefined,
): FiveAxisRotaryLimitsConfig {
  if (cfg === undefined) return {};
  if (!isPlainObject(cfg)) {
    throw new FiveAxisReplayError('FIVE_AXIS_REPLAY_INVALID_KINEMATICS', 'rotaryConfig must be an object.');
  }
  const checkLimits = (lim: unknown, name: string): void => {
    if (lim === undefined) return;
    if (!isPlainObject(lim) || typeof lim.minDeg !== 'number' || typeof lim.maxDeg !== 'number' || !Number.isFinite(lim.minDeg) || !Number.isFinite(lim.maxDeg) || lim.minDeg > lim.maxDeg) {
      throw new FiveAxisReplayError('FIVE_AXIS_REPLAY_INVALID_KINEMATICS', `rotaryConfig.${name} requires finite minDeg <= maxDeg.`);
    }
  };
  checkLimits(cfg.primaryLimitsDeg, 'primaryLimitsDeg');
  checkLimits(cfg.cLimitsDeg, 'cLimitsDeg');
  if (cfg.maxRotarySpeedDegPerSec !== undefined) {
    requirePositiveFinite(cfg.maxRotarySpeedDegPerSec, 'rotaryConfig.maxRotarySpeedDegPerSec', 'FIVE_AXIS_REPLAY_INVALID_KINEMATICS');
  }
  if (cfg.minHeadClearanceZMM !== undefined && (typeof cfg.minHeadClearanceZMM !== 'number' || !Number.isFinite(cfg.minHeadClearanceZMM))) {
    throw new FiveAxisReplayError('FIVE_AXIS_REPLAY_INVALID_KINEMATICS', 'rotaryConfig.minHeadClearanceZMM must be finite.');
  }
  return cfg;
}

function validateObstacles(obs: FiveAxisReplayObstaclesSpec | undefined): {
  readonly fixtureBoxes: readonly FiveAxisReplayObstacleBox[];
  readonly impellerBlades: readonly ImpellerBladeSurface[];
  readonly bladeHalfThicknessMM: number;
} {
  if (obs === undefined) return { fixtureBoxes: [], impellerBlades: [], bladeHalfThicknessMM: 1.0 };
  if (!isPlainObject(obs)) {
    throw new FiveAxisReplayError('FIVE_AXIS_REPLAY_INVALID_OBSTACLE', 'obstacles must be an object.');
  }
  const fixtureBoxes: FiveAxisReplayObstacleBox[] = [];
  if (obs.fixtureBoxes !== undefined) {
    if (!Array.isArray(obs.fixtureBoxes)) {
      throw new FiveAxisReplayError('FIVE_AXIS_REPLAY_INVALID_OBSTACLE', 'obstacles.fixtureBoxes must be an array.');
    }
    for (let i = 0; i < obs.fixtureBoxes.length; i++) {
      const b = obs.fixtureBoxes[i];
      if (!isPlainObject(b) || typeof b.id !== 'string' || !b.id.trim()) {
        throw new FiveAxisReplayError('FIVE_AXIS_REPLAY_INVALID_OBSTACLE', `obstacles.fixtureBoxes[${i}] requires a non-empty string id.`);
      }
      const min = requireFiniteVec3(b.min, `obstacles.fixtureBoxes[${i}].min`, 'FIVE_AXIS_REPLAY_INVALID_OBSTACLE');
      const max = requireFiniteVec3(b.max, `obstacles.fixtureBoxes[${i}].max`, 'FIVE_AXIS_REPLAY_INVALID_OBSTACLE');
      for (let k = 0; k < 3; k++) {
        if (max[k] < min[k]) {
          throw new FiveAxisReplayError('FIVE_AXIS_REPLAY_INVALID_OBSTACLE', `obstacles.fixtureBoxes[${i}].max[${k}] < min[${k}].`);
        }
      }
      fixtureBoxes.push({ id: b.id.trim(), min, max });
    }
  }
  const impellerBlades = obs.impellerBlades !== undefined ? obs.impellerBlades : [];
  if (!Array.isArray(impellerBlades)) {
    throw new FiveAxisReplayError('FIVE_AXIS_REPLAY_INVALID_OBSTACLE', 'obstacles.impellerBlades must be an array.');
  }
  for (let i = 0; i < impellerBlades.length; i++) {
    const bl = impellerBlades[i];
    if (!bl || !isPlainObject(bl) || !Array.isArray(bl.hubCurveMM) || !Array.isArray(bl.shroudCurveMM) || bl.hubCurveMM.length === 0 || bl.hubCurveMM.length !== bl.shroudCurveMM.length) {
      throw new FiveAxisReplayError('FIVE_AXIS_REPLAY_INVALID_OBSTACLE', `obstacles.impellerBlades[${i}] must have equal non-empty hubCurveMM and shroudCurveMM arrays.`);
    }
    for (let k = 0; k < bl.hubCurveMM.length; k++) {
      requireFiniteVec3(bl.hubCurveMM[k], `obstacles.impellerBlades[${i}].hubCurveMM[${k}]`, 'FIVE_AXIS_REPLAY_INVALID_OBSTACLE');
      requireFiniteVec3(bl.shroudCurveMM[k], `obstacles.impellerBlades[${i}].shroudCurveMM[${k}]`, 'FIVE_AXIS_REPLAY_INVALID_OBSTACLE');
    }
  }
  const bladeHalfThicknessMM = obs.bladeHalfThicknessMM !== undefined
    ? requireNonNegativeFinite(obs.bladeHalfThicknessMM, 'obstacles.bladeHalfThicknessMM', 'FIVE_AXIS_REPLAY_INVALID_OBSTACLE')
    : 1.0;
  return { fixtureBoxes, impellerBlades, bladeHalfThicknessMM };
}

/**
 * Builds a complete simultaneous 5-axis machining simulation replay timeline:
 * - Solves continuous A/C or B/C rotary poses at every waypoint.
 * - Executes swept tilted-axis tri-dexel stock removal along feed moves (with explicit resolution disclosure).
 * - Detects and merges holder/blade/table/rotary interference intervals linked to exact timeline indices & timestamps.
 */
export function createFiveAxisReplay(input: FiveAxisReplayInput): FiveAxisReplayResult {
  if (!input || !isPlainObject(input)) {
    throw new FiveAxisReplayError('FIVE_AXIS_REPLAY_INVALID_WAYPOINTS', 'createFiveAxisReplay input must be an object.');
  }
  if (!Array.isArray(input.waypoints) || input.waypoints.length < 2) {
    throw new FiveAxisReplayError('FIVE_AXIS_REPLAY_INVALID_WAYPOINTS', '5-axis replay requires at least 2 waypoints.');
  }
  const kinematics: FiveAxisKinematicsKind = input.kinematics ?? 'trunnion-ac';
  if (kinematics !== 'trunnion-ac' && kinematics !== 'head-head-bc') {
    throw new FiveAxisReplayError('FIVE_AXIS_REPLAY_INVALID_KINEMATICS', `Unsupported kinematics "${String(kinematics)}". Expected "trunnion-ac" or "head-head-bc".`);
  }
  const rotaryConfig = validateRotaryConfig(input.rotaryConfig);
  const tool = resolveTool(input.tool);
  const defaultFeed = input.defaultFeedMMPerMin !== undefined
    ? requirePositiveFinite(input.defaultFeedMMPerMin, 'defaultFeedMMPerMin', 'FIVE_AXIS_REPLAY_INVALID_WAYPOINTS')
    : 900;
  const rapidRate = input.rapidRateMMPerMin !== undefined
    ? requirePositiveFinite(input.rapidRateMMPerMin, 'rapidRateMMPerMin', 'FIVE_AXIS_REPLAY_INVALID_WAYPOINTS')
    : 6000;
  const obstacles = validateObstacles(input.obstacles);

  // Validate all waypoints upfront (fail-closed on NaN/Infinity/zero-length tool axis).
  interface NormalizedWp {
    readonly tipMM: Cam5Vec3;
    readonly toolAxis: Cam5Vec3;
    readonly motion: 'feed' | 'rapid';
    readonly feedMMPerMin: number;
    readonly preFlaggedCollision: boolean;
    readonly preBladeClearanceMM?: number;
  }

  const normalizedWps: NormalizedWp[] = [];
  for (let i = 0; i < input.waypoints.length; i++) {
    const wp = input.waypoints[i];
    if (!wp || !isPlainObject(wp)) {
      throw new FiveAxisReplayError('FIVE_AXIS_REPLAY_INVALID_WAYPOINTS', `waypoints[${i}] must be an object.`);
    }
    const tipMM = requireFiniteVec3(wp.tipMM, `waypoints[${i}].tipMM`, 'FIVE_AXIS_REPLAY_INVALID_WAYPOINTS');
    const rawAxis = requireFiniteVec3(wp.toolAxis, `waypoints[${i}].toolAxis`, 'FIVE_AXIS_REPLAY_INVALID_WAYPOINTS');
    const axisLen = len3(rawAxis);
    if (!(axisLen > 1e-9)) {
      throw new FiveAxisReplayError('FIVE_AXIS_REPLAY_INVALID_WAYPOINTS', `waypoints[${i}].toolAxis must be a non-zero 3D vector.`, { waypointIndex: i });
    }
    const toolAxis: Cam5Vec3 = [rawAxis[0] / axisLen, rawAxis[1] / axisLen, rawAxis[2] / axisLen];
    const motion = wp.motion ?? 'feed';
    if (motion !== 'feed' && motion !== 'rapid') {
      throw new FiveAxisReplayError('FIVE_AXIS_REPLAY_INVALID_WAYPOINTS', `waypoints[${i}].motion must be "feed" or "rapid" (got ${String(motion)}).`);
    }
    const feedMMPerMin = wp.feedMMPerMin !== undefined
      ? requirePositiveFinite(wp.feedMMPerMin, `waypoints[${i}].feedMMPerMin`, 'FIVE_AXIS_REPLAY_INVALID_WAYPOINTS')
      : motion === 'rapid' ? rapidRate : defaultFeed;

    const preBladeClearanceMM = typeof wp.bladeClearanceMM === 'number' && Number.isFinite(wp.bladeClearanceMM)
      ? wp.bladeClearanceMM
      : undefined;
    normalizedWps.push({
      tipMM,
      toolAxis,
      motion,
      feedMMPerMin,
      preFlaggedCollision: wp.headCollisionFree === false,
      ...(preBladeClearanceMM !== undefined ? { preBladeClearanceMM } : {}),
    });
  }

  // Optional tri-dexel volumetric stock allocation with explicit resolution disclosure.
  const stockSetup = input.stock ? allocateStockWithDisclosure(input.stock, tool.radiusMM) : null;
  const initialStockVolume = stockSetup ? inspectMultiDexelStock(stockSetup.stock).remainingVolumeMm3 : 0;
  const globalCutMin: [number, number, number] = [Infinity, Infinity, Infinity];
  const globalCutMax: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  const mergeCutBounds = (b: { readonly min: Vec3Tuple; readonly max: Vec3Tuple } | null): void => {
    if (!b) return;
    for (let k = 0; k < 3; k++) {
      globalCutMin[k] = Math.min(globalCutMin[k], b.min[k]);
      globalCutMax[k] = Math.max(globalCutMax[k], b.max[k]);
    }
  };

  // Pass 1: Solve continuous kinematics, timestamps, stock removal, and per-waypoint interference.
  interface RawFrame {
    readonly waypointIndex: number;
    readonly timeSec: number;
    readonly motion: 'feed' | 'rapid';
    readonly feedMMPerMin: number;
    readonly tipMM: Cam5Vec3;
    readonly toolAxis: Cam5Vec3;
    readonly tiltAngleDeg: number;
    readonly rotary: FiveAxisRotaryPose;
    readonly rotaryDeltaDeg: { readonly primaryDeltaDeg: number; readonly cDeltaDeg: number };
    readonly stockState: FiveAxisStepStockState | null;
    readonly interference: FiveAxisStepInterference;
    readonly perCodeDetails: readonly {
      readonly code: FiveAxisInterferenceCode;
      readonly clearanceMM: number | null;
      readonly obstacleIds: readonly string[];
      readonly message: string;
    }[];
  }

  const rawFrames: RawFrame[] = [];
  const dynamicsWaypoints: FiveAxisWaypoint[] = [];
  let prevIk: { readonly primaryDeg: number; readonly cDeg: number } | undefined;
  let cumulativeTimeSec = 0;
  let totalPathLengthMM = 0;
  let prevRemovedVol = 0;
  let minTiltDeg = Infinity;
  let maxTiltDeg = -Infinity;
  let primaryMinDeg = Infinity;
  let primaryMaxDeg = -Infinity;
  let cMinDeg = Infinity;
  let cMaxDeg = -Infinity;

  for (let i = 0; i < normalizedWps.length; i++) {
    const wp = normalizedWps[i];
    const solved = solveFiveAxisKinematics(wp.toolAxis, kinematics, prevIk);
    const primaryDeltaDeg = prevIk ? r4(solved.primaryDeg - prevIk.primaryDeg) : 0;
    const cDeltaDeg = prevIk ? r4(solved.cDeg - prevIk.cDeg) : 0;

    if (i > 0) {
      const prev = normalizedWps[i - 1];
      const segDist = len3(sub3(wp.tipMM, prev.tipMM));
      totalPathLengthMM += segDist;
      const linearTimeSec = segDist / (wp.feedMMPerMin / 60);
      const rotaryTimeSec = rotaryConfig.maxRotarySpeedDegPerSec !== undefined
        ? Math.max(Math.abs(primaryDeltaDeg), Math.abs(cDeltaDeg)) / rotaryConfig.maxRotarySpeedDegPerSec
        : 0;
      cumulativeTimeSec += Math.max(linearTimeSec, rotaryTimeSec);

      // Swept tilted-tool stock subtraction along the segment [prev -> wp] for feed cuts.
      if (stockSetup && wp.motion === 'feed') {
        const tiltDeltaDeg = (Math.acos(clamp(dot3(prev.toolAxis, wp.toolAxis), -1, 1)) * 180) / Math.PI;
        const neededByDist = Math.ceil(segDist / Math.max(0.25, tool.radiusMM * 0.45));
        const neededByAngle = Math.ceil(tiltDeltaDeg / 2.5);
        const substeps = Math.max(1, Math.min(stockSetup.maxSubsteps, Math.max(neededByDist, neededByAngle)));
        for (let s = 1; s <= substeps; s++) {
          const u = s / substeps;
          const p: Cam5Vec3 = [
            prev.tipMM[0] + (wp.tipMM[0] - prev.tipMM[0]) * u,
            prev.tipMM[1] + (wp.tipMM[1] - prev.tipMM[1]) * u,
            prev.tipMM[2] + (wp.tipMM[2] - prev.tipMM[2]) * u,
          ];
          const ax = slerpUnitAxis(prev.toolAxis, wp.toolAxis, u);
          const subRes = subtractTiltedToolFromStock(
            stockSetup.stock,
            p,
            ax,
            tool.fluteLengthMM,
            tool.radiusMM,
            tool.tipKind,
          );
          mergeCutBounds(subRes.cutBoundsMM);
        }
      }
    } else if (stockSetup && wp.motion === 'feed') {
      // Initial engagement plunge/entry at waypoint 0.
      const subRes = subtractTiltedToolFromStock(
        stockSetup.stock,
        wp.tipMM,
        wp.toolAxis,
        tool.fluteLengthMM,
        tool.radiusMM,
        tool.tipKind,
      );
      mergeCutBounds(subRes.cutBoundsMM);
    }

    prevIk = solved;
    const tiltAngleDeg = r4((Math.acos(clamp(wp.toolAxis[2], -1, 1)) * 180) / Math.PI);
    minTiltDeg = Math.min(minTiltDeg, tiltAngleDeg);
    maxTiltDeg = Math.max(maxTiltDeg, tiltAngleDeg);
    primaryMinDeg = Math.min(primaryMinDeg, solved.primaryDeg);
    primaryMaxDeg = Math.max(primaryMaxDeg, solved.primaryDeg);
    cMinDeg = Math.min(cMinDeg, solved.cDeg);
    cMaxDeg = Math.max(cMaxDeg, solved.cDeg);

    const rotary: FiveAxisRotaryPose = {
      kinematics,
      aDeg: kinematics === 'trunnion-ac' ? solved.primaryDeg : null,
      bDeg: kinematics === 'head-head-bc' ? solved.primaryDeg : null,
      cDeg: solved.cDeg,
      primaryDeg: solved.primaryDeg,
    };

    // Stock snapshot for this waypoint.
    let stockState: FiveAxisStepStockState | null = null;
    if (stockSetup) {
      const insp = inspectMultiDexelStock(stockSetup.stock);
      const removedVolumeMm3 = Math.max(0, initialStockVolume - insp.remainingVolumeMm3);
      const stepRemovedVolumeMm3 = Math.max(0, removedVolumeMm3 - prevRemovedVol);
      prevRemovedVol = removedVolumeMm3;
      stockState = {
        remainingVolumeMm3: r4(insp.remainingVolumeMm3),
        removedVolumeMm3: r4(removedVolumeMm3),
        stepRemovedVolumeMm3: r4(stepRemovedVolumeMm3),
        removedFraction: initialStockVolume > 0 ? r6(removedVolumeMm3 / initialStockVolume) : 0,
        undercutRayCount: insp.undercutRayCount,
      };
    }

    // Interference checks (fixture boxes, impeller blades, head/table Z clearance, rotary travel limits).
    const perCodeDetails: {
      readonly code: FiveAxisInterferenceCode;
      readonly clearanceMM: number | null;
      readonly obstacleIds: readonly string[];
      readonly message: string;
    }[] = [];

    const fixtureAudit = evaluateHolderFixtureClearance(wp.tipMM, wp.toolAxis, tool, obstacles.fixtureBoxes);
    if (fixtureAudit.collidingIds.length > 0) {
      perCodeDetails.push({
        code: 'HOLDER_FIXTURE_COLLISION',
        clearanceMM: fixtureAudit.minClearanceMM,
        obstacleIds: fixtureAudit.collidingIds,
        message: `Shank/holder interference with fixture [${fixtureAudit.collidingIds.join(', ')}] (clearance ${fixtureAudit.minClearanceMM} mm < min ${tool.minClearanceMM} mm).`,
      });
    }

    if (obstacles.impellerBlades.length > 0) {
      const bladeAudit = evaluateToolHolderBladeClearance(
        wp.tipMM,
        wp.toolAxis,
        tool.assemblySpec,
        obstacles.impellerBlades,
        obstacles.bladeHalfThicknessMM,
      );
      if (bladeAudit.minClearanceMM < tool.minClearanceMM - 1e-9 || bladeAudit.collidingBladeIndex !== null) {
        const bladeId = bladeAudit.collidingBladeIndex !== null ? `blade-${bladeAudit.collidingBladeIndex}` : 'impeller-blade';
        perCodeDetails.push({
          code: 'HOLDER_BLADE_COLLISION',
          clearanceMM: bladeAudit.minClearanceMM,
          obstacleIds: [bladeId],
          message: `Tool holder/shank interference with ${bladeId} (clearance ${bladeAudit.minClearanceMM} mm).`,
        });
      }
    } else if (wp.preFlaggedCollision) {
      perCodeDetails.push({
        code: 'HOLDER_BLADE_COLLISION',
        clearanceMM: wp.preBladeClearanceMM ?? -0.1,
        obstacleIds: ['waypoint-flagged-head-collision'],
        message: `Waypoint ${i} flagged head/holder collision (clearance ${wp.preBladeClearanceMM ?? 'unknown'} mm).`,
      });
    }

    if (rotaryConfig.minHeadClearanceZMM !== undefined) {
      const totalAsmLen = tool.shankLengthMM + tool.holderLengthMM;
      const headZ = wp.tipMM[2] + wp.toolAxis[2] * totalAsmLen;
      const zClear = r4(headZ - rotaryConfig.minHeadClearanceZMM);
      if (headZ < rotaryConfig.minHeadClearanceZMM - 1e-9) {
        perCodeDetails.push({
          code: 'HEAD_TABLE_CLEARANCE_VIOLATION',
          clearanceMM: zClear,
          obstacleIds: ['machine-table-z-plane'],
          message: `Spindle head Z (${r4(headZ)} mm) fell below clearance plane (${rotaryConfig.minHeadClearanceZMM} mm).`,
        });
      }
    }

    const rotaryOob: string[] = [];
    if (rotaryConfig.primaryLimitsDeg) {
      const { minDeg, maxDeg } = rotaryConfig.primaryLimitsDeg;
      if (solved.primaryDeg < minDeg - 1e-6 || solved.primaryDeg > maxDeg + 1e-6) {
        rotaryOob.push(`${kinematics === 'trunnion-ac' ? 'A' : 'B'}=${solved.primaryDeg}° outside [${minDeg}°, ${maxDeg}°]`);
      }
    }
    if (rotaryConfig.cLimitsDeg) {
      const { minDeg, maxDeg } = rotaryConfig.cLimitsDeg;
      if (solved.cDeg < minDeg - 1e-6 || solved.cDeg > maxDeg + 1e-6) {
        rotaryOob.push(`C=${solved.cDeg}° outside [${minDeg}°, ${maxDeg}°]`);
      }
    }
    if (rotaryOob.length > 0) {
      perCodeDetails.push({
        code: 'ROTARY_LIMIT_EXCEEDED',
        clearanceMM: null,
        obstacleIds: ['rotary-travel-limit'],
        message: `Machine rotary axis travel exceeded: ${rotaryOob.join('; ')}.`,
      });
    }

    const codes = [...new Set(perCodeDetails.map(d => d.code))];
    const obstacleIds = [...new Set(perCodeDetails.flatMap(d => d.obstacleIds))];
    const numericClears = perCodeDetails.map(d => d.clearanceMM).filter((v): v is number => v !== null);
    const minClearanceMM = numericClears.length > 0
      ? Math.min(...numericClears)
      : fixtureAudit.minClearanceMM;

    const interference: FiveAxisStepInterference = {
      hasInterference: codes.length > 0,
      codes,
      minClearanceMM,
      obstacleIds,
    };

    rawFrames.push({
      waypointIndex: i,
      timeSec: r6(cumulativeTimeSec),
      motion: wp.motion,
      feedMMPerMin: wp.feedMMPerMin,
      tipMM: wp.tipMM,
      toolAxis: [r6(wp.toolAxis[0]), r6(wp.toolAxis[1]), r6(wp.toolAxis[2])],
      tiltAngleDeg,
      rotary,
      rotaryDeltaDeg: { primaryDeltaDeg, cDeltaDeg },
      stockState,
      interference,
      perCodeDetails,
    });

    dynamicsWaypoints.push({
      tipMM: wp.tipMM,
      toolAxis: wp.toolAxis,
      aDeg: solved.primaryDeg,
      cDeg: solved.cDeg,
      headCollisionFree: !interference.hasInterference,
    });
  }

  const totalDurationSec = r6(cumulativeTimeSec);
  const frames: FiveAxisReplayFrame[] = rawFrames.map(f => ({
    waypointIndex: f.waypointIndex,
    timeSec: f.timeSec,
    normalizedProgress: totalDurationSec > 0 ? r6(f.timeSec / totalDurationSec) : (rawFrames.length > 1 ? r6(f.waypointIndex / (rawFrames.length - 1)) : 0),
    motion: f.motion,
    feedMMPerMin: f.feedMMPerMin,
    tipMM: f.tipMM,
    toolAxis: f.toolAxis,
    tiltAngleDeg: f.tiltAngleDeg,
    rotary: f.rotary,
    rotaryDeltaDeg: f.rotaryDeltaDeg,
    stockState: f.stockState,
    interference: f.interference,
  }));

  // Merge contiguous interference occurrences per code into timeline intervals.
  const allCodes: readonly FiveAxisInterferenceCode[] = [
    'HOLDER_FIXTURE_COLLISION',
    'HOLDER_BLADE_COLLISION',
    'HEAD_TABLE_CLEARANCE_VIOLATION',
    'ROTARY_LIMIT_EXCEEDED',
  ];
  const interferenceIntervals: FiveAxisInterferenceInterval[] = [];
  let intervalSeq = 1;

  for (const code of allCodes) {
    let runStart = -1;
    let worstIdx = -1;
    let worstClear: number | null = null;
    let obsSet = new Set<string>();
    let firstMsg = '';

    const flush = (runEnd: number): void => {
      if (runStart < 0) return;
      const startFrame = frames[runStart];
      const endFrame = frames[runEnd];
      interferenceIntervals.push({
        id: `int-${intervalSeq++}`,
        code,
        severity: 'error',
        startWaypointIndex: runStart,
        endWaypointIndex: runEnd,
        startTimeSec: startFrame.timeSec,
        endTimeSec: endFrame.timeSec,
        startProgress: startFrame.normalizedProgress,
        endProgress: endFrame.normalizedProgress,
        minClearanceMM: worstClear,
        worstWaypointIndex: worstIdx,
        obstacleIds: [...obsSet],
        message: firstMsg,
      });
      runStart = -1;
      worstIdx = -1;
      worstClear = null;
      obsSet = new Set<string>();
      firstMsg = '';
    };

    for (let i = 0; i < rawFrames.length; i++) {
      const hit = rawFrames[i].perCodeDetails.find(d => d.code === code);
      if (!hit) {
        flush(i - 1);
        continue;
      }
      if (runStart < 0) {
        runStart = i;
        worstIdx = i;
        worstClear = hit.clearanceMM;
        firstMsg = hit.message;
      } else if (hit.clearanceMM !== null && (worstClear === null || hit.clearanceMM < worstClear)) {
        worstClear = hit.clearanceMM;
        worstIdx = i;
      }
      for (const id of hit.obstacleIds) obsSet.add(id);
    }
    flush(rawFrames.length - 1);
  }

  interferenceIntervals.sort((a, b) =>
    a.startWaypointIndex !== b.startWaypointIndex
      ? a.startWaypointIndex - b.startWaypointIndex
      : a.code.localeCompare(b.code),
  );

  let stockRemoval: FiveAxisStockRemovalSummary | null = null;
  if (stockSetup) {
    const finalInsp = inspectMultiDexelStock(stockSetup.stock);
    const totalRemoved = Math.max(0, initialStockVolume - finalInsp.remainingVolumeMm3);
    stockRemoval = {
      modelKind: 'multi-dexel-3axis-tilted',
      initialVolumeMm3: r4(initialStockVolume),
      finalRemainingVolumeMm3: r4(finalInsp.remainingVolumeMm3),
      totalRemovedVolumeMm3: r4(totalRemoved),
      removedFraction: initialStockVolume > 0 ? r6(totalRemoved / initialStockVolume) : 0,
      finalGridVolumesMm3: {
        x: r4(finalInsp.gridVolumesMm3.x),
        y: r4(finalInsp.gridVolumesMm3.y),
        z: r4(finalInsp.gridVolumesMm3.z),
      },
      undercutRayCount: finalInsp.undercutRayCount,
      removedRegionBoundsMM: Number.isFinite(globalCutMin[0])
        ? {
            min: [r4(globalCutMin[0]), r4(globalCutMin[1]), r4(globalCutMin[2])],
            max: [r4(globalCutMax[0]), r4(globalCutMax[1]), r4(globalCutMax[2])],
          }
        : null,
      resolution: stockSetup.disclosure,
    };
  }

  const dynamics = evaluateRotaryDynamics(dynamicsWaypoints, defaultFeed);

  return {
    schema: FIVE_AXIS_REPLAY_SCHEMA,
    kinematics,
    waypointCount: frames.length,
    totalDurationSec,
    totalPathLengthMM: r4(totalPathLengthMM),
    maxTiltAngleDeg: r4(maxTiltDeg),
    minTiltAngleDeg: r4(minTiltDeg),
    rotaryRangeDeg: {
      primaryMinDeg: r4(primaryMinDeg),
      primaryMaxDeg: r4(primaryMaxDeg),
      cMinDeg: r4(cMinDeg),
      cMaxDeg: r4(cMaxDeg),
    },
    dynamics,
    frames,
    interferenceIntervals,
    interferenceFree: interferenceIntervals.length === 0,
    stockRemoval,
    ...(input.retainStockModel && stockSetup ? { stockModel: stockSetup.stock } : {}),
  };
}

function interpolateReplaySample(
  replay: FiveAxisReplayResult,
  segIdx: number,
  frac: number,
  timeSec: number,
  normalizedProgress: number,
  matchByProgress: boolean,
): FiveAxisReplaySample {
  const f0 = replay.frames[segIdx];
  const f1 = replay.frames[segIdx + 1];

  const tipMM: Cam5Vec3 = [
    r6(f0.tipMM[0] + (f1.tipMM[0] - f0.tipMM[0]) * frac),
    r6(f0.tipMM[1] + (f1.tipMM[1] - f0.tipMM[1]) * frac),
    r6(f0.tipMM[2] + (f1.tipMM[2] - f0.tipMM[2]) * frac),
  ];
  const axis = slerpUnitAxis(f0.toolAxis, f1.toolAxis, frac);
  const primaryDeg = r4(f0.rotary.primaryDeg + (f1.rotary.primaryDeg - f0.rotary.primaryDeg) * frac);
  const cDeg = r4(f0.rotary.cDeg + (f1.rotary.cDeg - f0.rotary.cDeg) * frac);
  const rotary: FiveAxisRotaryPose = {
    kinematics: replay.kinematics,
    aDeg: replay.kinematics === 'trunnion-ac' ? primaryDeg : null,
    bDeg: replay.kinematics === 'head-head-bc' ? primaryDeg : null,
    cDeg,
    primaryDeg,
  };
  const tiltAngleDeg = r4((Math.acos(clamp(axis[2], -1, 1)) * 180) / Math.PI);

  let stockState: FiveAxisStepStockState | null = null;
  if (f0.stockState && f1.stockState) {
    stockState = {
      remainingVolumeMm3: r4(f0.stockState.remainingVolumeMm3 + (f1.stockState.remainingVolumeMm3 - f0.stockState.remainingVolumeMm3) * frac),
      removedVolumeMm3: r4(f0.stockState.removedVolumeMm3 + (f1.stockState.removedVolumeMm3 - f0.stockState.removedVolumeMm3) * frac),
      stepRemovedVolumeMm3: f1.stockState.stepRemovedVolumeMm3,
      removedFraction: r6(f0.stockState.removedFraction + (f1.stockState.removedFraction - f0.stockState.removedFraction) * frac),
      undercutRayCount: frac < 0.5 ? f0.stockState.undercutRayCount : f1.stockState.undercutRayCount,
    };
  }

  const activeInterferenceIntervals = matchByProgress
    ? replay.interferenceIntervals.filter(
        iv => normalizedProgress >= iv.startProgress - 1e-6 && normalizedProgress <= iv.endProgress + 1e-6,
      )
    : replay.interferenceIntervals.filter(
        iv => timeSec >= iv.startTimeSec - 1e-6 && timeSec <= iv.endTimeSec + 1e-6,
      );

  return {
    timeSec: r6(timeSec),
    normalizedProgress: r6(normalizedProgress),
    segmentIndex: segIdx,
    segmentFraction: r6(frac),
    tipMM,
    toolAxis: [r6(axis[0]), r6(axis[1]), r6(axis[2])],
    tiltAngleDeg,
    rotary,
    stockState,
    activeInterferenceIntervals,
    hasActiveInterference: activeInterferenceIntervals.length > 0,
  };
}

/**
 * Samples the 5-axis replay timeline at an arbitrary timestamp `timeSec ∈ [0, totalDurationSec]`,
 * interpolating tip position linearly, tool axis along exact S² geodesic SLERP, and rotary angles
 * continuously without 360° jumps, while reporting active interference intervals.
 */
export function sampleFiveAxisReplayAtTime(
  replay: FiveAxisReplayResult,
  timeSec: number,
): FiveAxisReplaySample {
  if (!replay || !Array.isArray(replay.frames) || replay.frames.length < 2) {
    throw new FiveAxisReplayError('FIVE_AXIS_REPLAY_INVALID_WAYPOINTS', 'replay must contain at least 2 frames.');
  }
  if (typeof timeSec !== 'number' || !Number.isFinite(timeSec) || timeSec < 0 || timeSec > replay.totalDurationSec + 1e-6) {
    throw new FiveAxisReplayError(
      'FIVE_AXIS_REPLAY_INVALID_TIME',
      `timeSec (${String(timeSec)}) must be a finite number in [0, ${replay.totalDurationSec}].`,
      { timeSec, totalDurationSec: replay.totalDurationSec },
    );
  }
  const clampedT = clamp(timeSec, 0, replay.totalDurationSec);
  const frames = replay.frames;

  // Handle pure zero-duration timelines (timeSec === 0) cleanly at the initial frame.
  if (replay.totalDurationSec <= 1e-12) {
    return interpolateReplaySample(replay, 0, 0, 0, 0, false);
  }

  // At the terminal timestamp, always resolve directly to the final frame (including trailing zero-duration rotary moves).
  if (clampedT >= replay.totalDurationSec - 1e-9) {
    return interpolateReplaySample(replay, frames.length - 2, 1, replay.totalDurationSec, 1, false);
  }

  let segIdx = 0;
  for (let i = 0; i < frames.length - 1; i++) {
    if (clampedT < frames[i + 1].timeSec - 1e-9 || (clampedT <= frames[i + 1].timeSec + 1e-9 && frames[i + 1].timeSec > frames[i].timeSec + 1e-12) || i === frames.length - 2) {
      segIdx = i;
      break;
    }
  }
  const f0 = frames[segIdx];
  const f1 = frames[segIdx + 1];
  const span = f1.timeSec - f0.timeSec;
  const frac = span > 1e-12 ? clamp((clampedT - f0.timeSec) / span, 0, 1) : 1;
  const normalizedProgress = clampedT / replay.totalDurationSec;

  return interpolateReplaySample(replay, segIdx, frac, clampedT, normalizedProgress, false);
}

/**
 * Samples the 5-axis replay timeline at normalized scrubber progress `progress ∈ [0, 1]`.
 * On zero-duration pure-rotary timelines (`totalDurationSec === 0`), interpolates smoothly over
 * `frames[i].normalizedProgress` rather than collapsing all scrub positions to frame 0.
 */
export function sampleFiveAxisReplayAtProgress(
  replay: FiveAxisReplayResult,
  progress: number,
): FiveAxisReplaySample {
  if (!replay || !Array.isArray(replay.frames) || replay.frames.length < 2) {
    throw new FiveAxisReplayError('FIVE_AXIS_REPLAY_INVALID_WAYPOINTS', 'replay must contain at least 2 frames.');
  }
  if (typeof progress !== 'number' || !Number.isFinite(progress) || progress < 0 || progress > 1) {
    throw new FiveAxisReplayError('FIVE_AXIS_REPLAY_INVALID_TIME', `progress must be a finite number in [0, 1] (got ${String(progress)}).`, { progress });
  }
  const frames = replay.frames;

  // Terminal progress always reaches the final frame cleanly (including trailing zero-duration rotary moves).
  if (progress >= 1 - 1e-12) {
    return interpolateReplaySample(replay, frames.length - 2, 1, replay.totalDurationSec, 1, replay.totalDurationSec <= 1e-12);
  }

  // Zero-duration pure-rotary timeline: interpolate directly across frame normalizedProgress.
  if (replay.totalDurationSec <= 1e-12) {
    let segIdx = 0;
    for (let i = 0; i < frames.length - 1; i++) {
      if (progress <= frames[i + 1].normalizedProgress + 1e-9 || i === frames.length - 2) {
        segIdx = i;
        break;
      }
    }
    const f0 = frames[segIdx];
    const f1 = frames[segIdx + 1];
    const span = f1.normalizedProgress - f0.normalizedProgress;
    const frac = span > 1e-12 ? clamp((progress - f0.normalizedProgress) / span, 0, 1) : 0;
    return interpolateReplaySample(replay, segIdx, frac, 0, progress, true);
  }

  return sampleFiveAxisReplayAtTime(replay, progress * replay.totalDurationSec);
}

/**
 * Built-in simultaneous 5-axis swarf milling preset connected directly to the replay pipeline:
 * generates a continuously tilting ruled-wall swarf toolpath, solves A/C or B/C kinematics,
 * executes tilted tri-dexel material removal, and optionally inserts a fixture clamp obstacle
 * so interference interval detection can be verified end-to-end.
 */
export function createFiveAxisSwarfPresetReplay(
  options: FiveAxisSwarfPresetReplayOptions = {},
): FiveAxisReplayResult {
  const stations = 13;
  const bottomCurve: Cam5Vec3[] = [];
  const topCurve: Cam5Vec3[] = [];

  for (let i = 0; i < stations; i++) {
    const u = i / (stations - 1);
    const x = -25 + 50 * u;
    const yBot = 10 + 4 * Math.sin(u * Math.PI);
    const zBot = 4;
    // Ruled wall tilts smoothly from +8° at u=0 through +34° at u=0.5 back to +12° at u=1,
    // sweeping both tilt (primary A/B) and azimuth (C) continuously along the path.
    const tiltDeg = 8 + 26 * Math.sin(u * Math.PI) + 4 * u;
    const tiltRad = (tiltDeg * Math.PI) / 180;
    const wallLen = 22;
    const leanX = Math.sin(tiltRad) * Math.sin(u * Math.PI * 0.65) * 0.35;
    const leanY = Math.sin(tiltRad);
    const leanZ = Math.cos(tiltRad);
    const norm = Math.hypot(leanX, leanY, leanZ);
    bottomCurve.push([r4(x), r4(yBot), zBot]);
    topCurve.push([
      r4(x + (leanX / norm) * wallLen),
      r4(yBot + (leanY / norm) * wallLen),
      r4(zBot + (leanZ / norm) * wallLen),
    ]);
  }

  const swarf = generateFiveAxisSwarfToolpath(bottomCurve, topCurve, {
    toolLengthMM: 55,
    minHeadClearanceZMM: 2,
    feedMMPerMin: 1200,
  });

  const fixtureBoxes: FiveAxisReplayObstacleBox[] = options.includeFixtureObstacle
    ? [
        {
          id: 'clamp-midspan',
          min: [-6, 20, 26],
          max: [8, 42, 60],
        },
      ]
    : [];

  return createFiveAxisReplay({
    waypoints: swarf.waypoints,
    kinematics: options.kinematics ?? 'trunnion-ac',
    rotaryConfig: options.rotaryConfig,
    tool: {
      radiusMM: 3,
      tipKind: 'ball',
      fluteLengthMM: 24,
      shankLengthMM: 36,
      shankRadiusMM: 3,
      holderLengthMM: 30,
      holderBaseRadiusMM: 10,
      holderTopRadiusMM: 16,
      minClearanceMM: 0.5,
    },
    defaultFeedMMPerMin: 1200,
    stock: {
      bounds: { min: [-32, 0, 0], max: [32, 36, 30] },
      dexelStepMM: options.dexelStepMM ?? 1.5,
      ...(options.maxTotalRays !== undefined ? { maxTotalRays: options.maxTotalRays } : {}),
    },
    obstacles: fixtureBoxes.length > 0 ? { fixtureBoxes } : undefined,
    retainStockModel: options.retainStockModel,
  });
}
