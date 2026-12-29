/**
 * #4974 — Deterministic CAM Strategy Candidate Generator, Cutting-Physics Multi-Objective
 * Pareto Frontier Evaluation, Balanced Utopia Knee Selection & Load-Adaptive Feed Shaping.
 *
 * Connects:
 * - Kienzle cutting force, cantilever deflection, spindle power/torque, Taylor tool life,
 *   and Altintas 1-DOF regenerative chatter stability lobes (`../manufacturing/machining-physics.js`)
 * - Deterministic DoE candidate sampling + NSGA-II non-dominated sorting + normalized
 *   weighted Utopia knee-point selection (`../analysis/design-sweep.js`)
 */

import {
  MACHINING_WORKPIECE_MATERIALS,
  analyzeMillingCuttingPhysics,
  computeChatterStabilityLobes,
  type MachiningMaterialId,
  type MachiningWorkpieceMaterialSpec,
} from '../manufacturing/machining-physics.js';
import {
  extractParetoFrontier,
  generateDesignSweepSamples,
  type DesignSweepObjective,
  type DesignSweepParameter,
} from '../analysis/design-sweep.js';
import type { CamToolpath } from './cam-toolpath.js';
import type { CamToolLibraryEntry, CamToolSubstrate } from './tool-library.js';

export const CAM_STRATEGY_PARETO_SCHEMA = 'barocss-cam-strategy-pareto-v1' as const;

export type CamStrategyErrorCode =
  | 'CAM_STRATEGY_MISSING_MATERIAL'
  | 'CAM_STRATEGY_MISSING_TOOL'
  | 'CAM_STRATEGY_INVALID_RANGE'
  | 'CAM_STRATEGY_INVALID_INPUT'
  | 'CAM_STRATEGY_EVALUATION_FAILED';

export type CamStrategyRejectionCode =
  | 'SPINDLE_POWER_EXCEEDED'
  | 'SPINDLE_TORQUE_EXCEEDED'
  | 'SPINDLE_RPM_OUT_OF_RANGE'
  | 'DEFLECTION_LIMIT_EXCEEDED'
  | 'CUTTING_FORCE_EXCEEDED'
  | 'CHATTER_STABILITY_EXCEEDED'
  | 'FLUTE_LENGTH_EXCEEDED'
  | 'TOOL_LIFE_BELOW_MINIMUM'
  | 'EVALUATION_FAILED';

/** Typed error thrown on invalid CAM strategy Pareto or feed-shaping inputs. */
export class CamStrategyParetoError extends Error {
  readonly code: CamStrategyErrorCode;
  readonly details?: Readonly<Record<string, unknown>>;

  constructor(
    code: CamStrategyErrorCode,
    message: string,
    details?: Readonly<Record<string, unknown>>,
  ) {
    super(`[${code}] ${message}`);
    this.name = 'CamStrategyParetoError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

export function isCamStrategyParetoError(
  err: unknown,
  ...codes: CamStrategyErrorCode[]
): err is CamStrategyParetoError {
  if (!(err instanceof CamStrategyParetoError)) return false;
  return codes.length === 0 || codes.includes(err.code);
}

/** Tool parameters required for cutting-physics evaluation (compatible with `CamToolLibraryEntry`). */
export interface CamStrategyToolSpec {
  readonly id?: string;
  readonly name?: string;
  readonly diameterMM: number;
  readonly flutes: number;
  readonly fluteLengthMM: number;
  readonly overhangMM: number;
  readonly substrate?: CamToolSubstrate;
  /** Optional explicit elastic modulus E in MPa (defaults to 580,000 carbide / 210,000 HSS/cobalt). */
  readonly toolElasticModulusMPa?: number;
}

/** Range, discrete list, or single constant value for one CAM cutting axis. */
export type CamStrategyAxisSpec =
  | number
  | readonly number[]
  | {
      readonly min: number;
      readonly max: number;
      readonly steps?: number;
      readonly precision?: number;
    };

/** Declarative cutting-parameter search space for deterministic candidate generation. */
export interface CamStrategySearchSpace {
  /** Feed per tooth f_z in mm/tooth (provide `feedPerToothMM` OR `feedRateMmMin`, not both). */
  readonly feedPerToothMM?: CamStrategyAxisSpec;
  /** Table linear feed rate v_f in mm/min (provide `feedPerToothMM` OR `feedRateMmMin`, not both). */
  readonly feedRateMmMin?: CamStrategyAxisSpec;
  /** Axial depth of cut a_p in mm. */
  readonly axialDepthMM: CamStrategyAxisSpec;
  /** Radial engagement / stepover a_e in mm (0 < ae <= tool.diameterMM). */
  readonly radialEngagementMM: CamStrategyAxisSpec;
  /** Spindle speed in RPM. */
  readonly spindleRpm: CamStrategyAxisSpec;
  /** Sampling strategy: `'grid'` (Cartesian, default) or `'lhs'` (deterministic seeded LHS). */
  readonly strategy?: 'grid' | 'lhs';
  /** Sample count for `'lhs'` strategy. */
  readonly sampleCount?: number;
  /** Deterministic PRNG seed for `'lhs'` strategy (default: 1337). */
  readonly seed?: number;
  /** Safety cap on generated candidates (default: 500, max: 5000). */
  readonly maxCandidates?: number;
}

/** Operation geometry used to convert cutting physics into cycle time (sec). */
export interface CamOperationGeometrySpec {
  /** Target removed stock volume in cm³ (> 0). Computes cutting time as `(volume / MRR) * 60`. */
  readonly removalVolumeCm3?: number;
  /** Single-pass cutting path length in mm (> 0). Used when `removalVolumeCm3` is omitted. */
  readonly cuttingPathLengthMM?: number;
  /** Optional total axial depth to clear in mm (scales Z passes = ceil(totalDepthMM / ap) for path-based timing). */
  readonly totalDepthMM?: number;
  /** Optional total radial width to clear in mm (scales XY passes = ceil(stepoverWidthMM / ae) for path-based timing). */
  readonly stepoverWidthMM?: number;
  /** Non-cutting rapid/retract/tool-change overhead time in seconds (>= 0, default: 0). */
  readonly nonCuttingOverheadSec?: number;
}

/** Hard physical/machine constraints used to accept or reject candidates. */
export interface CamStrategyConstraints {
  readonly minSpindleRpm?: number;
  readonly maxSpindleRpm?: number;
  readonly maxSpindlePowerKW?: number;
  readonly maxSpindleTorqueNm?: number;
  readonly maxAllowedDeflectionMM?: number;
  readonly maxCuttingForceN?: number;
  /**
   * Minimum required chatter stability margin `criticalChatterDepthMM / axialDepthMM` (default: 1.0).
   * Candidates below this margin are rejected with `CHATTER_STABILITY_EXCEEDED`.
   */
  readonly minChatterMargin?: number;
  readonly minToolLifeMin?: number;
  /** Spindle drivetrain efficiency in (0, 1] (default: 0.85). */
  readonly spindleEfficiency?: number;
  /** Dominant spindle-tool bending natural frequency f_n in Hz (default: 900). */
  readonly naturalFrequencyHz?: number;
  /** Modal damping ratio zeta (default: 0.03). */
  readonly dampingRatio?: number;
  /** Modal stiffness k at tool tip in N/m (default: 8e6). */
  readonly modalStiffnessNPerM?: number;
}

export interface CamStrategyObjectiveWeights {
  readonly estimatedTimeSec?: number;
  readonly maxCuttingForceN?: number;
  readonly toolDeflectionMm?: number;
  readonly chatterMargin?: number;
  readonly spindlePowerKw?: number;
  readonly toolLifeMin?: number;
}

export interface CamStrategyParetoRequest {
  readonly material: MachiningMaterialId | MachiningWorkpieceMaterialSpec;
  readonly tool: CamStrategyToolSpec | CamToolLibraryEntry;
  readonly operationGeometry: CamOperationGeometrySpec;
  readonly searchSpace: CamStrategySearchSpace;
  readonly constraints?: CamStrategyConstraints;
  readonly objectiveWeights?: CamStrategyObjectiveWeights;
  readonly dominanceEps?: number;
}

export interface CamStrategyCandidateParams {
  readonly spindleRpm: number;
  readonly feedPerToothMM: number;
  readonly feedRateMmMin: number;
  readonly axialDepthMM: number;
  readonly radialEngagementMM: number;
}

export interface CamStrategyPhysicsMetrics {
  readonly estimatedTimeSec: number;
  readonly maxCuttingForceN: number;
  readonly peakTangentialForceN: number;
  readonly peakRadialForceN: number;
  readonly toolDeflectionMm: number;
  readonly toolDeflectionMicrons: number;
  readonly chatterMargin: number;
  readonly criticalChatterDepthMM: number;
  readonly unconditionalStableDepthMM: number;
  readonly spindlePowerKw: number;
  readonly netCuttingPowerKw: number;
  readonly spindleTorqueNm: number;
  readonly toolLifeMin: number;
  readonly mrrCm3PerMin: number;
  readonly cuttingSpeedMPerMin: number;
  readonly theoreticalRoughnessRaMicrons: number;
}

export interface CamStrategyConstraintViolation {
  readonly code: CamStrategyRejectionCode;
  readonly message: string;
  readonly observed: number;
  readonly limit: number;
  readonly unit: string;
}

export interface CamStrategyCandidateResult {
  readonly candidateId: string;
  readonly sampleIndex: number;
  readonly status: 'feasible' | 'rejected' | 'evaluation_failed';
  readonly params: CamStrategyCandidateParams;
  readonly metrics: CamStrategyPhysicsMetrics | null;
  readonly feasible: boolean;
  readonly paretoRank: number;
  readonly paretoOptimal: boolean;
  readonly utopiaDistance: number | null;
  readonly rejectionCodes: readonly CamStrategyRejectionCode[];
  readonly violations: readonly CamStrategyConstraintViolation[];
  readonly evaluationError?: string;
}

export interface CamStrategySelectionRationale {
  readonly selectedCandidateId: string | null;
  readonly utopiaDistance: number | null;
  readonly paretoFrontierSize: number;
  readonly feasibleCount: number;
  readonly rejectedCount: number;
  readonly evaluationFailedCount: number;
  readonly totalEvaluated: number;
  readonly tradeoffVsFastest: {
    readonly fastestCandidateId: string;
    readonly timeIncreasePct: number;
    readonly forceReductionPct: number;
    readonly deflectionReductionPct: number;
  } | null;
  readonly tradeoffVsGentlest: {
    readonly gentlestCandidateId: string;
    readonly timeReductionPct: number;
    readonly forceIncreasePct: number;
  } | null;
  readonly margins: {
    readonly chatterMargin: number;
    readonly powerHeadroomPct: number | null;
    readonly deflectionHeadroomPct: number | null;
    readonly forceHeadroomPct: number | null;
  } | null;
  readonly rejectionSummary: Readonly<Partial<Record<CamStrategyRejectionCode, number>>>;
  readonly summary: string;
}

export interface CamStrategyParetoReport {
  readonly schema: typeof CAM_STRATEGY_PARETO_SCHEMA;
  readonly material: {
    readonly id: string;
    readonly name: string;
  };
  readonly tool: {
    readonly id: string;
    readonly name: string;
    readonly diameterMM: number;
    readonly flutes: number;
    readonly fluteLengthMM: number;
    readonly overhangMM: number;
    readonly toolElasticModulusMPa: number;
  };
  readonly objectives: readonly DesignSweepObjective[];
  readonly totalCandidates: number;
  readonly feasibleCount: number;
  readonly rejectedCount: number;
  readonly evaluationFailedCount: number;
  readonly candidates: readonly CamStrategyCandidateResult[];
  readonly paretoFrontier: readonly CamStrategyCandidateResult[];
  readonly recommended: CamStrategyCandidateResult | null;
  readonly rejected: readonly CamStrategyCandidateResult[];
  readonly selectionRationale: CamStrategySelectionRationale;
}

// --- Load-Adaptive Feed Shaping types ---

export interface CamToolpathLoadSegment {
  readonly id?: string;
  readonly kind?: 'feed' | 'rapid' | 'plunge';
  /** Segment travel length in mm (>= 0). */
  readonly lengthMM: number;
  /** Local radial engagement a_e in mm (defaults to candidate nominal a_e on feed moves). */
  readonly radialEngagementMM?: number;
  /** Local axial depth a_p in mm (defaults to candidate nominal a_p on feed moves). */
  readonly axialDepthMM?: number;
  /** Optional corner / internal arc engagement multiplier >= 1 (effective a_e clamped to tool diameter). */
  readonly cornerEngagementFactor?: number;
  /** Optional segment feed rate before shaping in mm/min (defaults to candidate nominal feed). */
  readonly baseFeedRateMmMin?: number;
}

export interface CamFeedShapingOptions {
  /** Target constant cutting lateral load (N). Defaults to the candidate's nominal lateral cutting force. */
  readonly targetCuttingForceN?: number;
  /** Optional hard upper cutting load cap (N). Defaults to `targetCuttingForceN`. */
  readonly maxCuttingForceN?: number;
  /** Minimum feed scale relative to nominal feed in `(0, 1]` (default: 0.25). */
  readonly minFeedScale?: number;
  /** Maximum feed scale relative to nominal feed `>= 1` (default: 1.35; set 1.0 for throttle-only). */
  readonly maxFeedScale?: number;
  /** Optional absolute minimum cutting feed rate in mm/min (> 0). */
  readonly minFeedRateMmMin?: number;
  /** Optional absolute maximum cutting feed rate in mm/min (> 0). */
  readonly maxFeedRateMmMin?: number;
  /** Rapid traverse speed for `'rapid'` segments in mm/min (default: 6000). */
  readonly rapidRateMmMin?: number;
  /** Plunge feed rate for `'plunge'` segments in mm/min (default: 35% of nominal feed). */
  readonly plungeRateMmMin?: number;
  /** Spindle efficiency in (0, 1] (default: 0.85). */
  readonly spindleEfficiency?: number;
}

export interface CamFeedShapingInput {
  readonly material: MachiningMaterialId | MachiningWorkpieceMaterialSpec;
  readonly tool: CamStrategyToolSpec | CamToolLibraryEntry;
  /** Selected candidate (from `evaluateCamStrategyCandidates`) OR explicit nominal cutting parameters. */
  readonly candidate: CamStrategyCandidateResult | CamStrategyCandidateParams;
  readonly segments: readonly CamToolpathLoadSegment[];
  readonly options?: CamFeedShapingOptions;
}

export interface CamShapedSegmentResult {
  readonly index: number;
  readonly id: string;
  readonly kind: 'feed' | 'rapid' | 'plunge';
  readonly lengthMM: number;
  readonly axialDepthMM: number | null;
  readonly radialEngagementMM: number | null;
  readonly effectiveRadialEngagementMM: number | null;
  readonly feedBeforeMmMin: number;
  readonly feedAfterMmMin: number;
  readonly feedScale: number;
  readonly loadBeforeN: number;
  readonly loadAfterN: number;
  readonly deflectionBeforeMm: number;
  readonly deflectionAfterMm: number;
  readonly powerBeforeKw: number;
  readonly powerAfterKw: number;
  readonly timeBeforeSec: number;
  readonly timeAfterSec: number;
  readonly action: 'throttled' | 'boosted' | 'unchanged' | 'non_cutting';
}

export interface CamFeedShapingResult {
  readonly candidateId: string | null;
  readonly targetCuttingForceN: number;
  readonly maxCuttingForceCapN: number;
  readonly minFeedScale: number;
  readonly maxFeedScale: number;
  readonly estimatedTimeBeforeSec: number;
  readonly estimatedTimeAfterSec: number;
  readonly timeDeltaSec: number;
  readonly timeDeltaPct: number;
  readonly maxLoadBeforeN: number;
  readonly maxLoadAfterN: number;
  readonly maxLoadDeltaN: number;
  readonly maxLoadDeltaPct: number;
  readonly maxDeflectionBeforeMm: number;
  readonly maxDeflectionAfterMm: number;
  readonly maxPowerBeforeKw: number;
  readonly maxPowerAfterKw: number;
  readonly throttledSegmentCount: number;
  readonly boostedSegmentCount: number;
  readonly unchangedSegmentCount: number;
  readonly nonCuttingSegmentCount: number;
  readonly segments: readonly CamShapedSegmentResult[];
}

export interface CamStrategyWorkflowResult {
  readonly paretoReport: CamStrategyParetoReport;
  readonly selectedCandidate: CamStrategyCandidateResult | null;
  readonly feedShaping: CamFeedShapingResult | null;
}

// --- Internal helpers & validation ---

const DEFAULT_EFFICIENCY = 0.85;
const DEFAULT_NATURAL_FREQ_HZ = 900;
const DEFAULT_DAMPING_RATIO = 0.03;
const DEFAULT_MODAL_STIFFNESS_N_PER_M = 8e6;
const DEFAULT_MIN_CHATTER_MARGIN = 1.0;
const DEFAULT_MAX_CANDIDATES = 500;
const HARD_MAX_CANDIDATES = 5000;

function round6(v: number): number {
  const r = Math.round(v * 1e6) / 1e6;
  return Object.is(r, -0) ? 0 : r;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function requirePositiveFinite(value: unknown, field: string, code: CamStrategyErrorCode = 'CAM_STRATEGY_INVALID_INPUT'): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new CamStrategyParetoError(code, `${field} must be a finite number > 0 (got ${String(value)}).`, { field, value });
  }
  return value;
}

function requireNonNegativeFinite(value: unknown, field: string, code: CamStrategyErrorCode = 'CAM_STRATEGY_INVALID_INPUT'): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new CamStrategyParetoError(code, `${field} must be a finite number >= 0 (got ${String(value)}).`, { field, value });
  }
  return value;
}

function resolveMaterialSpec(
  material: MachiningMaterialId | MachiningWorkpieceMaterialSpec | undefined | null,
): MachiningWorkpieceMaterialSpec {
  if (material === undefined || material === null) {
    throw new CamStrategyParetoError('CAM_STRATEGY_MISSING_MATERIAL', 'Workpiece material specification or material ID is required.');
  }
  if (typeof material === 'string') {
    const key = material.trim() as MachiningMaterialId;
    if (!key || !Object.prototype.hasOwnProperty.call(MACHINING_WORKPIECE_MATERIALS, key)) {
      throw new CamStrategyParetoError(
        'CAM_STRATEGY_MISSING_MATERIAL',
        `Unknown workpiece material "${material}". Supported built-in IDs: ${Object.keys(MACHINING_WORKPIECE_MATERIALS).join(', ')}.`,
        { material },
      );
    }
    return MACHINING_WORKPIECE_MATERIALS[key];
  }
  if (!isPlainObject(material)) {
    throw new CamStrategyParetoError('CAM_STRATEGY_MISSING_MATERIAL', 'Material must be a known material ID string or MachiningWorkpieceMaterialSpec object.');
  }
  const id = typeof material.id === 'string' && material.id.trim().length > 0 ? material.id.trim() : '';
  const name = typeof material.name === 'string' && material.name.trim().length > 0 ? material.name.trim() : id;
  if (!id) {
    throw new CamStrategyParetoError('CAM_STRATEGY_MISSING_MATERIAL', 'Custom material spec requires a non-empty id.');
  }
  const kc11 = requirePositiveFinite(material.kienzleKc11MPa, 'material.kienzleKc11MPa', 'CAM_STRATEGY_MISSING_MATERIAL');
  const mc = requireNonNegativeFinite(material.kienzleExponentMc, 'material.kienzleExponentMc', 'CAM_STRATEGY_MISSING_MATERIAL');
  if (mc >= 1) {
    throw new CamStrategyParetoError('CAM_STRATEGY_MISSING_MATERIAL', `material.kienzleExponentMc must be in [0, 1) (got ${mc}).`);
  }
  const kr = requireNonNegativeFinite(material.radialForceRatioKr, 'material.radialForceRatioKr', 'CAM_STRATEGY_MISSING_MATERIAL');
  const taylorC = requirePositiveFinite(material.taylorC_MPerMin, 'material.taylorC_MPerMin', 'CAM_STRATEGY_MISSING_MATERIAL');
  const taylorN = requirePositiveFinite(material.taylorExponentN, 'material.taylorExponentN', 'CAM_STRATEGY_MISSING_MATERIAL');
  if (taylorN >= 1) {
    throw new CamStrategyParetoError('CAM_STRATEGY_MISSING_MATERIAL', `material.taylorExponentN must be in (0, 1) (got ${taylorN}).`);
  }
  return {
    id,
    name,
    kienzleKc11MPa: kc11,
    kienzleExponentMc: mc,
    radialForceRatioKr: kr,
    taylorC_MPerMin: taylorC,
    taylorExponentN: taylorN,
  };
}

interface ResolvedToolSpec {
  readonly id: string;
  readonly name: string;
  readonly diameterMM: number;
  readonly flutes: number;
  readonly fluteLengthMM: number;
  readonly overhangMM: number;
  readonly toolElasticModulusMPa: number;
}

function resolveToolSpec(tool: CamStrategyToolSpec | CamToolLibraryEntry | undefined | null): ResolvedToolSpec {
  if (!tool || !isPlainObject(tool)) {
    throw new CamStrategyParetoError('CAM_STRATEGY_MISSING_TOOL', 'Tool specification is required.');
  }
  const diameterMM = requirePositiveFinite(tool.diameterMM, 'tool.diameterMM', 'CAM_STRATEGY_MISSING_TOOL');
  if (typeof tool.flutes !== 'number' || !Number.isInteger(tool.flutes) || tool.flutes < 1) {
    throw new CamStrategyParetoError('CAM_STRATEGY_MISSING_TOOL', `tool.flutes must be an integer >= 1 (got ${String(tool.flutes)}).`, { flutes: tool.flutes });
  }
  const fluteLengthMM = requirePositiveFinite(tool.fluteLengthMM, 'tool.fluteLengthMM', 'CAM_STRATEGY_MISSING_TOOL');
  const overhangMM = requirePositiveFinite(tool.overhangMM, 'tool.overhangMM', 'CAM_STRATEGY_MISSING_TOOL');
  const explicitModulus = (tool as CamStrategyToolSpec).toolElasticModulusMPa;
  const toolElasticModulusMPa = explicitModulus !== undefined
    ? requirePositiveFinite(explicitModulus, 'tool.toolElasticModulusMPa', 'CAM_STRATEGY_MISSING_TOOL')
    : tool.substrate === 'hss' || tool.substrate === 'cobalt'
      ? 210_000
      : 580_000;
  const id = typeof tool.id === 'string' && tool.id.trim().length > 0 ? tool.id.trim() : `tool-${diameterMM}mm-${tool.flutes}fl`;
  const name = typeof tool.name === 'string' && tool.name.trim().length > 0 ? tool.name.trim() : id;
  return {
    id,
    name,
    diameterMM,
    flutes: tool.flutes,
    fluteLengthMM,
    overhangMM,
    toolElasticModulusMPa,
  };
}

function axisToSweepParameter(
  name: string,
  spec: CamStrategyAxisSpec | undefined,
  maxAllowed?: number,
): DesignSweepParameter {
  if (spec === undefined || spec === null) {
    throw new CamStrategyParetoError('CAM_STRATEGY_INVALID_RANGE', `searchSpace.${name} is required.`);
  }
  if (typeof spec === 'number') {
    const v = requirePositiveFinite(spec, `searchSpace.${name}`, 'CAM_STRATEGY_INVALID_RANGE');
    if (maxAllowed !== undefined && v > maxAllowed + 1e-9) {
      throw new CamStrategyParetoError('CAM_STRATEGY_INVALID_RANGE', `searchSpace.${name} (${v}) exceeds maximum allowed (${maxAllowed}).`, { field: name, value: v, maxAllowed });
    }
    return { name, kind: 'discrete', values: [v] };
  }
  if (Array.isArray(spec)) {
    if (spec.length === 0) {
      throw new CamStrategyParetoError('CAM_STRATEGY_INVALID_RANGE', `searchSpace.${name} discrete array must not be empty.`);
    }
    const vals: number[] = [];
    for (let i = 0; i < spec.length; i++) {
      const v = requirePositiveFinite(spec[i], `searchSpace.${name}[${i}]`, 'CAM_STRATEGY_INVALID_RANGE');
      if (maxAllowed !== undefined && v > maxAllowed + 1e-9) {
        throw new CamStrategyParetoError('CAM_STRATEGY_INVALID_RANGE', `searchSpace.${name}[${i}] (${v}) exceeds maximum allowed (${maxAllowed}).`, { field: name, value: v, maxAllowed });
      }
      vals.push(v);
    }
    return { name, kind: 'discrete', values: vals };
  }
  if (isPlainObject(spec)) {
    const min = requirePositiveFinite(spec.min, `searchSpace.${name}.min`, 'CAM_STRATEGY_INVALID_RANGE');
    const max = requirePositiveFinite(spec.max, `searchSpace.${name}.max`, 'CAM_STRATEGY_INVALID_RANGE');
    if (min > max) {
      throw new CamStrategyParetoError('CAM_STRATEGY_INVALID_RANGE', `searchSpace.${name}.min (${min}) cannot exceed max (${max}).`, { field: name, min, max });
    }
    if (maxAllowed !== undefined && max > maxAllowed + 1e-9) {
      throw new CamStrategyParetoError('CAM_STRATEGY_INVALID_RANGE', `searchSpace.${name}.max (${max}) exceeds maximum allowed (${maxAllowed}).`, { field: name, max, maxAllowed });
    }
    const steps = spec.steps ?? (min === max ? 1 : 3);
    if (typeof steps !== 'number' || !Number.isInteger(steps) || steps < 1) {
      throw new CamStrategyParetoError('CAM_STRATEGY_INVALID_RANGE', `searchSpace.${name}.steps must be an integer >= 1 (got ${String(steps)}).`);
    }
    if (spec.precision !== undefined && (typeof spec.precision !== 'number' || !Number.isInteger(spec.precision) || spec.precision < 0 || spec.precision > 12)) {
      throw new CamStrategyParetoError('CAM_STRATEGY_INVALID_RANGE', `searchSpace.${name}.precision must be an integer in [0, 12].`);
    }
    return {
      name,
      kind: 'continuous',
      min,
      max,
      steps,
      precision: spec.precision ?? 6,
    };
  }
  throw new CamStrategyParetoError('CAM_STRATEGY_INVALID_RANGE', `searchSpace.${name} must be a positive number, array of positive numbers, or { min, max, steps? } range.`);
}

function validateOperationGeometry(geom: CamOperationGeometrySpec | undefined | null): {
  readonly removalVolumeCm3?: number;
  readonly cuttingPathLengthMM?: number;
  readonly totalDepthMM?: number;
  readonly stepoverWidthMM?: number;
  readonly nonCuttingOverheadSec: number;
} {
  if (!geom || !isPlainObject(geom)) {
    throw new CamStrategyParetoError('CAM_STRATEGY_INVALID_INPUT', 'operationGeometry specification is required.');
  }
  const hasVol = geom.removalVolumeCm3 !== undefined;
  const hasLen = geom.cuttingPathLengthMM !== undefined;
  if (!hasVol && !hasLen) {
    throw new CamStrategyParetoError('CAM_STRATEGY_INVALID_INPUT', 'operationGeometry must specify removalVolumeCm3 or cuttingPathLengthMM.');
  }
  const removalVolumeCm3 = hasVol ? requirePositiveFinite(geom.removalVolumeCm3, 'operationGeometry.removalVolumeCm3') : undefined;
  const cuttingPathLengthMM = hasLen ? requirePositiveFinite(geom.cuttingPathLengthMM, 'operationGeometry.cuttingPathLengthMM') : undefined;
  const totalDepthMM = geom.totalDepthMM !== undefined ? requirePositiveFinite(geom.totalDepthMM, 'operationGeometry.totalDepthMM') : undefined;
  const stepoverWidthMM = geom.stepoverWidthMM !== undefined ? requirePositiveFinite(geom.stepoverWidthMM, 'operationGeometry.stepoverWidthMM') : undefined;
  const nonCuttingOverheadSec = geom.nonCuttingOverheadSec !== undefined
    ? requireNonNegativeFinite(geom.nonCuttingOverheadSec, 'operationGeometry.nonCuttingOverheadSec')
    : 0;
  return {
    ...(removalVolumeCm3 !== undefined ? { removalVolumeCm3 } : {}),
    ...(cuttingPathLengthMM !== undefined ? { cuttingPathLengthMM } : {}),
    ...(totalDepthMM !== undefined ? { totalDepthMM } : {}),
    ...(stepoverWidthMM !== undefined ? { stepoverWidthMM } : {}),
    nonCuttingOverheadSec,
  };
}

interface ResolvedConstraints {
  readonly minSpindleRpm?: number;
  readonly maxSpindleRpm?: number;
  readonly maxSpindlePowerKW?: number;
  readonly maxSpindleTorqueNm?: number;
  readonly maxAllowedDeflectionMM?: number;
  readonly maxCuttingForceN?: number;
  readonly minChatterMargin: number;
  readonly minToolLifeMin?: number;
  readonly spindleEfficiency: number;
  readonly naturalFrequencyHz: number;
  readonly dampingRatio: number;
  readonly modalStiffnessNPerM: number;
}

function validateConstraints(constraints: CamStrategyConstraints | undefined): ResolvedConstraints {
  if (constraints !== undefined && !isPlainObject(constraints)) {
    throw new CamStrategyParetoError('CAM_STRATEGY_INVALID_INPUT', 'constraints must be an object.');
  }
  const c = constraints ?? {};
  const minSpindleRpm = c.minSpindleRpm !== undefined ? requirePositiveFinite(c.minSpindleRpm, 'constraints.minSpindleRpm') : undefined;
  const maxSpindleRpm = c.maxSpindleRpm !== undefined ? requirePositiveFinite(c.maxSpindleRpm, 'constraints.maxSpindleRpm') : undefined;
  if (minSpindleRpm !== undefined && maxSpindleRpm !== undefined && minSpindleRpm > maxSpindleRpm) {
    throw new CamStrategyParetoError('CAM_STRATEGY_INVALID_RANGE', `constraints.minSpindleRpm (${minSpindleRpm}) cannot exceed maxSpindleRpm (${maxSpindleRpm}).`);
  }
  const maxSpindlePowerKW = c.maxSpindlePowerKW !== undefined ? requirePositiveFinite(c.maxSpindlePowerKW, 'constraints.maxSpindlePowerKW') : undefined;
  const maxSpindleTorqueNm = c.maxSpindleTorqueNm !== undefined ? requirePositiveFinite(c.maxSpindleTorqueNm, 'constraints.maxSpindleTorqueNm') : undefined;
  const maxAllowedDeflectionMM = c.maxAllowedDeflectionMM !== undefined ? requirePositiveFinite(c.maxAllowedDeflectionMM, 'constraints.maxAllowedDeflectionMM') : undefined;
  const maxCuttingForceN = c.maxCuttingForceN !== undefined ? requirePositiveFinite(c.maxCuttingForceN, 'constraints.maxCuttingForceN') : undefined;
  const minChatterMargin = c.minChatterMargin !== undefined ? requirePositiveFinite(c.minChatterMargin, 'constraints.minChatterMargin') : DEFAULT_MIN_CHATTER_MARGIN;
  const minToolLifeMin = c.minToolLifeMin !== undefined ? requirePositiveFinite(c.minToolLifeMin, 'constraints.minToolLifeMin') : undefined;
  const spindleEfficiency = c.spindleEfficiency ?? DEFAULT_EFFICIENCY;
  if (typeof spindleEfficiency !== 'number' || !Number.isFinite(spindleEfficiency) || spindleEfficiency <= 0 || spindleEfficiency > 1) {
    throw new CamStrategyParetoError('CAM_STRATEGY_INVALID_INPUT', `constraints.spindleEfficiency must be in (0, 1] (got ${String(spindleEfficiency)}).`);
  }
  const naturalFrequencyHz = c.naturalFrequencyHz !== undefined ? requirePositiveFinite(c.naturalFrequencyHz, 'constraints.naturalFrequencyHz') : DEFAULT_NATURAL_FREQ_HZ;
  const dampingRatio = c.dampingRatio !== undefined ? requirePositiveFinite(c.dampingRatio, 'constraints.dampingRatio') : DEFAULT_DAMPING_RATIO;
  const modalStiffnessNPerM = c.modalStiffnessNPerM !== undefined ? requirePositiveFinite(c.modalStiffnessNPerM, 'constraints.modalStiffnessNPerM') : DEFAULT_MODAL_STIFFNESS_N_PER_M;

  return {
    ...(minSpindleRpm !== undefined ? { minSpindleRpm } : {}),
    ...(maxSpindleRpm !== undefined ? { maxSpindleRpm } : {}),
    ...(maxSpindlePowerKW !== undefined ? { maxSpindlePowerKW } : {}),
    ...(maxSpindleTorqueNm !== undefined ? { maxSpindleTorqueNm } : {}),
    ...(maxAllowedDeflectionMM !== undefined ? { maxAllowedDeflectionMM } : {}),
    ...(maxCuttingForceN !== undefined ? { maxCuttingForceN } : {}),
    minChatterMargin,
    ...(minToolLifeMin !== undefined ? { minToolLifeMin } : {}),
    spindleEfficiency,
    naturalFrequencyHz,
    dampingRatio,
    modalStiffnessNPerM,
  };
}

function buildObjectives(weights: CamStrategyObjectiveWeights | undefined): readonly DesignSweepObjective[] {
  if (weights !== undefined && !isPlainObject(weights)) {
    throw new CamStrategyParetoError('CAM_STRATEGY_INVALID_INPUT', 'objectiveWeights must be an object.');
  }
  const w: CamStrategyObjectiveWeights = weights ?? {};
  const checkWeight = (val: unknown, fallback: number, name: string): number => {
    if (val === undefined) return fallback;
    if (typeof val !== 'number' || !Number.isFinite(val) || val < 0) {
      throw new CamStrategyParetoError('CAM_STRATEGY_INVALID_INPUT', `objectiveWeights.${name} must be finite >= 0 (got ${String(val)}).`);
    }
    return val;
  };
  const specs: { key: string; direction: 'min' | 'max'; weight: number }[] = [
    { key: 'estimatedTimeSec', direction: 'min', weight: checkWeight(w.estimatedTimeSec, 1, 'estimatedTimeSec') },
    { key: 'maxCuttingForceN', direction: 'min', weight: checkWeight(w.maxCuttingForceN, 1, 'maxCuttingForceN') },
    { key: 'toolDeflectionMm', direction: 'min', weight: checkWeight(w.toolDeflectionMm, 1, 'toolDeflectionMm') },
    { key: 'chatterMargin', direction: 'max', weight: checkWeight(w.chatterMargin, 1, 'chatterMargin') },
    { key: 'spindlePowerKw', direction: 'min', weight: checkWeight(w.spindlePowerKw, 0, 'spindlePowerKw') },
    { key: 'toolLifeMin', direction: 'max', weight: checkWeight(w.toolLifeMin, 0, 'toolLifeMin') },
  ];
  const active = specs.filter(s => s.weight > 0);
  if (active.length === 0) {
    throw new CamStrategyParetoError('CAM_STRATEGY_INVALID_INPUT', 'At least one objective weight must be > 0.');
  }
  return active;
}

function evaluateChatterAtRpm(
  spindleRpm: number,
  specificCuttingForceMPa: number,
  fluteCount: number,
  radialImmersionRatio: number,
  constraints: ResolvedConstraints,
): { readonly criticalDepthMM: number; readonly unconditionalStableDepthMM: number } {
  // Narrow symmetric bracket centered exactly on spindleRpm (sample index 5 of 11 equals spindleRpm).
  const lo = spindleRpm * 0.99;
  const hi = spindleRpm * 1.01;
  const sld = computeChatterStabilityLobes({
    naturalFrequencyHz: constraints.naturalFrequencyHz,
    dampingRatio: constraints.dampingRatio,
    modalStiffnessNPerM: constraints.modalStiffnessNPerM,
    specificCuttingForceMPa,
    fluteCount,
    radialImmersionRatio,
    minRpm: lo,
    maxRpm: hi,
    sampleCount: 11,
  });
  let nearest = sld.stabilityEnvelope[0];
  let bestDist = Math.abs(nearest.rpm - spindleRpm);
  for (const pt of sld.stabilityEnvelope) {
    const d = Math.abs(pt.rpm - spindleRpm);
    if (d < bestDist) {
      bestDist = d;
      nearest = pt;
    }
  }
  return {
    criticalDepthMM: nearest.criticalDepthMM,
    unconditionalStableDepthMM: sld.unconditionalStableDepthMM,
  };
}

function estimateCycleTimeSec(
  geom: ReturnType<typeof validateOperationGeometry>,
  mrrCm3PerMin: number,
  feedRateMmMin: number,
  axialDepthMM: number,
  radialEngagementMM: number,
): number {
  let cuttingTimeSec: number;
  if (geom.removalVolumeCm3 !== undefined) {
    cuttingTimeSec = (geom.removalVolumeCm3 / mrrCm3PerMin) * 60;
  } else {
    const zPasses = geom.totalDepthMM !== undefined ? Math.max(1, Math.ceil(geom.totalDepthMM / axialDepthMM)) : 1;
    const xyPasses = geom.stepoverWidthMM !== undefined ? Math.max(1, Math.ceil(geom.stepoverWidthMM / radialEngagementMM)) : 1;
    cuttingTimeSec = (geom.cuttingPathLengthMM! / feedRateMmMin) * 60 * zPasses * xyPasses;
  }
  return cuttingTimeSec + geom.nonCuttingOverheadSec;
}

/**
 * Deterministically generates CAM cutting-parameter candidates, evaluates each with Kienzle
 * cutting-force, deflection, power, Taylor tool-life, and Altintas chatter physics, enforces
 * hard constraint rejection (never coercing failures to 0-score feasible candidates), and
 * extracts the NSGA-II non-dominated Pareto frontier + balanced Utopia knee candidate.
 */
export function evaluateCamStrategyCandidates(
  request: CamStrategyParetoRequest,
): CamStrategyParetoReport {
  if (!request || !isPlainObject(request)) {
    throw new CamStrategyParetoError('CAM_STRATEGY_INVALID_INPUT', 'evaluateCamStrategyCandidates request must be an object.');
  }

  const mat = resolveMaterialSpec(request.material);
  const tool = resolveToolSpec(request.tool);
  const geom = validateOperationGeometry(request.operationGeometry);
  const constraints = validateConstraints(request.constraints);
  const objectives = buildObjectives(request.objectiveWeights);

  if (!request.searchSpace || !isPlainObject(request.searchSpace)) {
    throw new CamStrategyParetoError('CAM_STRATEGY_INVALID_RANGE', 'searchSpace specification is required.');
  }
  const ss = request.searchSpace;
  const hasFz = ss.feedPerToothMM !== undefined;
  const hasVf = ss.feedRateMmMin !== undefined;
  if (hasFz === hasVf) {
    throw new CamStrategyParetoError(
      'CAM_STRATEGY_INVALID_RANGE',
      'searchSpace must specify exactly one of feedPerToothMM or feedRateMmMin.',
    );
  }
  const strategy = ss.strategy ?? 'grid';
  if (strategy !== 'grid' && strategy !== 'lhs') {
    throw new CamStrategyParetoError('CAM_STRATEGY_INVALID_RANGE', `searchSpace.strategy must be "grid" or "lhs" (got ${String(strategy)}).`);
  }
  const maxCandidates = ss.maxCandidates ?? DEFAULT_MAX_CANDIDATES;
  if (typeof maxCandidates !== 'number' || !Number.isInteger(maxCandidates) || maxCandidates < 1 || maxCandidates > HARD_MAX_CANDIDATES) {
    throw new CamStrategyParetoError('CAM_STRATEGY_INVALID_RANGE', `searchSpace.maxCandidates must be an integer in [1, ${HARD_MAX_CANDIDATES}].`);
  }
  if (request.dominanceEps !== undefined && (typeof request.dominanceEps !== 'number' || !Number.isFinite(request.dominanceEps) || request.dominanceEps < 0)) {
    throw new CamStrategyParetoError('CAM_STRATEGY_INVALID_INPUT', `dominanceEps must be a finite number >= 0 (got ${String(request.dominanceEps)}).`);
  }

  const feedParamName = hasFz ? 'feedPerToothMM' : 'feedRateMmMin';
  const parameters: DesignSweepParameter[] = [
    axisToSweepParameter(feedParamName, hasFz ? ss.feedPerToothMM : ss.feedRateMmMin),
    axisToSweepParameter('axialDepthMM', ss.axialDepthMM),
    axisToSweepParameter('radialEngagementMM', ss.radialEngagementMM, tool.diameterMM),
    axisToSweepParameter('spindleRpm', ss.spindleRpm),
  ];

  let rawSamples;
  try {
    rawSamples = generateDesignSweepSamples({
      parameters,
      strategy,
      ...(ss.sampleCount !== undefined ? { sampleCount: ss.sampleCount } : {}),
      ...(ss.seed !== undefined ? { seed: ss.seed } : {}),
      maxSamples: maxCandidates,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new CamStrategyParetoError('CAM_STRATEGY_INVALID_RANGE', msg);
  }

  interface CandidateInterim {
    readonly candidateId: string;
    readonly sampleIndex: number;
    readonly params: CamStrategyCandidateParams;
    readonly metrics: CamStrategyPhysicsMetrics | null;
    readonly violations: readonly CamStrategyConstraintViolation[];
    readonly status: 'feasible' | 'rejected' | 'evaluation_failed';
    readonly evaluationError?: string;
  }

  const interims: CandidateInterim[] = [];
  const sweepInput: {
    readonly sampleIndex: number;
    readonly params: Readonly<Record<string, number>>;
    readonly status: 'ok' | 'error';
    readonly metrics: Readonly<Record<string, number>>;
    readonly error?: string;
  }[] = [];

  for (let i = 0; i < rawSamples.length; i++) {
    const s = rawSamples[i];
    const candidateId = `cand-${i + 1}`;
    const spindleRpm = Number(s.spindleRpm);
    const axialDepthMM = Number(s.axialDepthMM);
    const radialEngagementMM = Number(s.radialEngagementMM);
    const feedPerToothMM = hasFz ? Number(s.feedPerToothMM) : Number(s.feedRateMmMin) / (tool.flutes * spindleRpm);
    const feedRateMmMin = hasFz ? feedPerToothMM * tool.flutes * spindleRpm : Number(s.feedRateMmMin);

    const candParams: CamStrategyCandidateParams = {
      spindleRpm: round6(spindleRpm),
      feedPerToothMM: round6(feedPerToothMM),
      feedRateMmMin: round6(feedRateMmMin),
      axialDepthMM: round6(axialDepthMM),
      radialEngagementMM: round6(radialEngagementMM),
    };

    try {
      const violations: CamStrategyConstraintViolation[] = [];
      if (axialDepthMM > tool.fluteLengthMM + 1e-9) {
        violations.push({
          code: 'FLUTE_LENGTH_EXCEEDED',
          message: `Axial depth (${round6(axialDepthMM)} mm) exceeds tool flute length (${tool.fluteLengthMM} mm).`,
          observed: round6(axialDepthMM),
          limit: tool.fluteLengthMM,
          unit: 'mm',
        });
      }
      if (constraints.minSpindleRpm !== undefined && spindleRpm < constraints.minSpindleRpm) {
        violations.push({
          code: 'SPINDLE_RPM_OUT_OF_RANGE',
          message: `Spindle speed (${round6(spindleRpm)} RPM) is below minimum (${constraints.minSpindleRpm} RPM).`,
          observed: round6(spindleRpm),
          limit: constraints.minSpindleRpm,
          unit: 'RPM',
        });
      }
      if (constraints.maxSpindleRpm !== undefined && spindleRpm > constraints.maxSpindleRpm) {
        violations.push({
          code: 'SPINDLE_RPM_OUT_OF_RANGE',
          message: `Spindle speed (${round6(spindleRpm)} RPM) exceeds maximum (${constraints.maxSpindleRpm} RPM).`,
          observed: round6(spindleRpm),
          limit: constraints.maxSpindleRpm,
          unit: 'RPM',
        });
      }

      const physics = analyzeMillingCuttingPhysics({
        material: mat,
        toolDiameterMM: tool.diameterMM,
        fluteCount: tool.flutes,
        toolOverhangMM: tool.overhangMM,
        axialDepthMM,
        radialEngagementMM: Math.min(radialEngagementMM, tool.diameterMM),
        spindleRpm,
        feedPerToothMM,
        toolElasticModulusMPa: tool.toolElasticModulusMPa,
        spindleEfficiency: constraints.spindleEfficiency,
        maxSpindlePowerKW: constraints.maxSpindlePowerKW,
        maxSpindleTorqueNm: constraints.maxSpindleTorqueNm,
        maxAllowedDeflectionMM: constraints.maxAllowedDeflectionMM,
      });

      const chatter = evaluateChatterAtRpm(
        spindleRpm,
        physics.specificCuttingForceMPa,
        tool.flutes,
        physics.radialImmersionRatio,
        constraints,
      );
      const chatterMargin = chatter.criticalDepthMM / axialDepthMM;
      const estimatedTimeSec = estimateCycleTimeSec(
        geom,
        physics.materialRemovalRateCm3PerMin,
        physics.feedRateMMPerMin,
        axialDepthMM,
        radialEngagementMM,
      );

      const numericCheck = [
        estimatedTimeSec,
        physics.peakResultantLateralForceN,
        physics.toolDeflectionMM,
        chatterMargin,
        physics.motorSpindlePowerKW,
        physics.taylorToolLifeMin,
      ];
      if (!numericCheck.every(Number.isFinite)) {
        throw new Error('Non-finite physics metric encountered during candidate evaluation.');
      }

      if (constraints.maxSpindlePowerKW !== undefined && physics.motorSpindlePowerKW > constraints.maxSpindlePowerKW) {
        violations.push({
          code: 'SPINDLE_POWER_EXCEEDED',
          message: `Spindle motor power (${round6(physics.motorSpindlePowerKW)} kW) exceeds limit (${constraints.maxSpindlePowerKW} kW).`,
          observed: round6(physics.motorSpindlePowerKW),
          limit: constraints.maxSpindlePowerKW,
          unit: 'kW',
        });
      }
      if (constraints.maxSpindleTorqueNm !== undefined && physics.spindleTorqueNm > constraints.maxSpindleTorqueNm) {
        violations.push({
          code: 'SPINDLE_TORQUE_EXCEEDED',
          message: `Spindle torque (${round6(physics.spindleTorqueNm)} N*m) exceeds limit (${constraints.maxSpindleTorqueNm} N*m).`,
          observed: round6(physics.spindleTorqueNm),
          limit: constraints.maxSpindleTorqueNm,
          unit: 'N*m',
        });
      }
      if (constraints.maxAllowedDeflectionMM !== undefined && physics.toolDeflectionMM > constraints.maxAllowedDeflectionMM) {
        violations.push({
          code: 'DEFLECTION_LIMIT_EXCEEDED',
          message: `Tool deflection (${round6(physics.toolDeflectionMM)} mm) exceeds limit (${constraints.maxAllowedDeflectionMM} mm).`,
          observed: round6(physics.toolDeflectionMM),
          limit: constraints.maxAllowedDeflectionMM,
          unit: 'mm',
        });
      }
      if (constraints.maxCuttingForceN !== undefined && physics.peakResultantLateralForceN > constraints.maxCuttingForceN) {
        violations.push({
          code: 'CUTTING_FORCE_EXCEEDED',
          message: `Peak cutting force (${round6(physics.peakResultantLateralForceN)} N) exceeds limit (${constraints.maxCuttingForceN} N).`,
          observed: round6(physics.peakResultantLateralForceN),
          limit: constraints.maxCuttingForceN,
          unit: 'N',
        });
      }
      if (chatterMargin < constraints.minChatterMargin) {
        violations.push({
          code: 'CHATTER_STABILITY_EXCEEDED',
          message: `Chatter stability margin (${round6(chatterMargin)}x; critical ap=${round6(chatter.criticalDepthMM)} mm vs ap=${round6(axialDepthMM)} mm) is below required ${constraints.minChatterMargin}x.`,
          observed: round6(chatterMargin),
          limit: constraints.minChatterMargin,
          unit: 'ratio',
        });
      }
      if (constraints.minToolLifeMin !== undefined && physics.taylorToolLifeMin < constraints.minToolLifeMin) {
        violations.push({
          code: 'TOOL_LIFE_BELOW_MINIMUM',
          message: `Taylor tool life (${round6(physics.taylorToolLifeMin)} min) is below minimum (${constraints.minToolLifeMin} min).`,
          observed: round6(physics.taylorToolLifeMin),
          limit: constraints.minToolLifeMin,
          unit: 'min',
        });
      }

      const metrics: CamStrategyPhysicsMetrics = {
        estimatedTimeSec: round6(estimatedTimeSec),
        maxCuttingForceN: round6(physics.peakResultantLateralForceN),
        peakTangentialForceN: round6(physics.peakTangentialForceN),
        peakRadialForceN: round6(physics.peakRadialForceN),
        toolDeflectionMm: round6(physics.toolDeflectionMM),
        toolDeflectionMicrons: round6(physics.toolDeflectionMicrons),
        chatterMargin: round6(chatterMargin),
        criticalChatterDepthMM: round6(chatter.criticalDepthMM),
        unconditionalStableDepthMM: round6(chatter.unconditionalStableDepthMM),
        spindlePowerKw: round6(physics.motorSpindlePowerKW),
        netCuttingPowerKw: round6(physics.netCuttingPowerKW),
        spindleTorqueNm: round6(physics.spindleTorqueNm),
        toolLifeMin: round6(physics.taylorToolLifeMin),
        mrrCm3PerMin: round6(physics.materialRemovalRateCm3PerMin),
        cuttingSpeedMPerMin: round6(physics.cuttingSpeedMPerMin),
        theoreticalRoughnessRaMicrons: round6(physics.theoreticalRoughnessRaMicrons),
      };

      const isFeasible = violations.length === 0;
      interims.push({
        candidateId,
        sampleIndex: i,
        params: candParams,
        metrics,
        violations,
        status: isFeasible ? 'feasible' : 'rejected',
      });

      // Rejected candidates are marked status:'error' into extractParetoFrontier so they can NEVER enter rank 0.
      sweepInput.push({
        sampleIndex: i,
        params: {
          spindleRpm: candParams.spindleRpm,
          feedPerToothMM: candParams.feedPerToothMM,
          axialDepthMM: candParams.axialDepthMM,
          radialEngagementMM: candParams.radialEngagementMM,
        },
        status: isFeasible ? 'ok' : 'error',
        metrics: {
          estimatedTimeSec: metrics.estimatedTimeSec,
          maxCuttingForceN: metrics.maxCuttingForceN,
          toolDeflectionMm: metrics.toolDeflectionMm,
          chatterMargin: metrics.chatterMargin,
          spindlePowerKw: metrics.spindlePowerKw,
          toolLifeMin: metrics.toolLifeMin,
        },
        ...(isFeasible ? {} : { error: violations.map(v => v.code).join(',') }),
      });
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      const failureViolation: CamStrategyConstraintViolation = {
        code: 'EVALUATION_FAILED',
        message: errorMsg,
        observed: Number.NaN,
        limit: Number.NaN,
        unit: '',
      };
      interims.push({
        candidateId,
        sampleIndex: i,
        params: candParams,
        metrics: null,
        violations: [failureViolation],
        status: 'evaluation_failed',
        evaluationError: errorMsg,
      });
      sweepInput.push({
        sampleIndex: i,
        params: {
          spindleRpm: candParams.spindleRpm,
          feedPerToothMM: candParams.feedPerToothMM,
          axialDepthMM: candParams.axialDepthMM,
          radialEngagementMM: candParams.radialEngagementMM,
        },
        status: 'error',
        metrics: {},
        error: errorMsg,
      });
    }
  }

  const { ranked, frontier, recommended: sweepRecommended } = extractParetoFrontier(
    sweepInput,
    objectives,
    [],
    request.dominanceEps ?? 1e-12,
  );

  const byIndex = new Map(ranked.map(r => [r.sampleIndex, r]));
  const candidates: CamStrategyCandidateResult[] = interims.map(item => {
    const r = byIndex.get(item.sampleIndex)!;
    const rejectionCodes = [...new Set(item.violations.map(v => v.code))];
    return {
      candidateId: item.candidateId,
      sampleIndex: item.sampleIndex,
      status: item.status,
      params: item.params,
      metrics: item.metrics,
      feasible: item.status === 'feasible' && r.feasible,
      paretoRank: r.paretoRank,
      paretoOptimal: r.paretoOptimal,
      utopiaDistance: r.utopiaDistance !== undefined ? round6(r.utopiaDistance) : null,
      rejectionCodes,
      violations: item.violations,
      ...(item.evaluationError !== undefined ? { evaluationError: item.evaluationError } : {}),
    };
  });

  const candidateByIdx = new Map(candidates.map(c => [c.sampleIndex, c]));
  const paretoFrontier = frontier.map(f => candidateByIdx.get(f.sampleIndex)!);
  const recommended = sweepRecommended ? candidateByIdx.get(sweepRecommended.sampleIndex)! : null;
  const rejected = candidates.filter(c => !c.feasible);

  const feasibleCount = candidates.filter(c => c.feasible).length;
  const evaluationFailedCount = candidates.filter(c => c.status === 'evaluation_failed').length;
  const rejectedCount = rejected.length;

  const rejectionSummary: Partial<Record<CamStrategyRejectionCode, number>> = {};
  for (const r of rejected) {
    for (const code of r.rejectionCodes) {
      rejectionSummary[code] = (rejectionSummary[code] ?? 0) + 1;
    }
  }

  const selectionRationale = buildSelectionRationale(
    recommended,
    paretoFrontier,
    constraints,
    feasibleCount,
    rejectedCount,
    evaluationFailedCount,
    candidates.length,
    rejectionSummary,
  );

  return {
    schema: CAM_STRATEGY_PARETO_SCHEMA,
    material: { id: mat.id, name: mat.name },
    tool: {
      id: tool.id,
      name: tool.name,
      diameterMM: tool.diameterMM,
      flutes: tool.flutes,
      fluteLengthMM: tool.fluteLengthMM,
      overhangMM: tool.overhangMM,
      toolElasticModulusMPa: tool.toolElasticModulusMPa,
    },
    objectives,
    totalCandidates: candidates.length,
    feasibleCount,
    rejectedCount,
    evaluationFailedCount,
    candidates,
    paretoFrontier,
    recommended,
    rejected,
    selectionRationale,
  };
}

function buildSelectionRationale(
  recommended: CamStrategyCandidateResult | null,
  paretoFrontier: readonly CamStrategyCandidateResult[],
  constraints: ResolvedConstraints,
  feasibleCount: number,
  rejectedCount: number,
  evaluationFailedCount: number,
  totalEvaluated: number,
  rejectionSummary: Readonly<Partial<Record<CamStrategyRejectionCode, number>>>,
): CamStrategySelectionRationale {
  if (!recommended || !recommended.metrics) {
    const reasons = Object.entries(rejectionSummary)
      .sort((a, b) => (b[1] ?? 0) - (a[1] ?? 0))
      .map(([code, count]) => `${code} (${count})`)
      .join(', ');
    return {
      selectedCandidateId: null,
      utopiaDistance: null,
      paretoFrontierSize: 0,
      feasibleCount,
      rejectedCount,
      evaluationFailedCount,
      totalEvaluated,
      tradeoffVsFastest: null,
      tradeoffVsGentlest: null,
      margins: null,
      rejectionSummary,
      summary: `No feasible CAM strategy candidate out of ${totalEvaluated} evaluated (rejected: ${reasons || 'none'}). Relax cutting parameters or verify tool/machine limits.`,
    };
  }

  const m = recommended.metrics;
  const fastest = [...paretoFrontier].sort((a, b) => a.metrics!.estimatedTimeSec - b.metrics!.estimatedTimeSec)[0];
  const gentlest = [...paretoFrontier].sort((a, b) => a.metrics!.maxCuttingForceN - b.metrics!.maxCuttingForceN)[0];

  const tradeoffVsFastest = fastest?.metrics
    ? {
        fastestCandidateId: fastest.candidateId,
        timeIncreasePct: round6(((m.estimatedTimeSec - fastest.metrics.estimatedTimeSec) / Math.max(1e-9, fastest.metrics.estimatedTimeSec)) * 100),
        forceReductionPct: round6(((fastest.metrics.maxCuttingForceN - m.maxCuttingForceN) / Math.max(1e-9, fastest.metrics.maxCuttingForceN)) * 100),
        deflectionReductionPct: round6(((fastest.metrics.toolDeflectionMm - m.toolDeflectionMm) / Math.max(1e-9, fastest.metrics.toolDeflectionMm)) * 100),
      }
    : null;

  const tradeoffVsGentlest = gentlest?.metrics
    ? {
        gentlestCandidateId: gentlest.candidateId,
        timeReductionPct: round6(((gentlest.metrics.estimatedTimeSec - m.estimatedTimeSec) / Math.max(1e-9, gentlest.metrics.estimatedTimeSec)) * 100),
        forceIncreasePct: round6(((m.maxCuttingForceN - gentlest.metrics.maxCuttingForceN) / Math.max(1e-9, gentlest.metrics.maxCuttingForceN)) * 100),
      }
    : null;

  const margins = {
    chatterMargin: m.chatterMargin,
    powerHeadroomPct: constraints.maxSpindlePowerKW !== undefined
      ? round6(((constraints.maxSpindlePowerKW - m.spindlePowerKw) / constraints.maxSpindlePowerKW) * 100)
      : null,
    deflectionHeadroomPct: constraints.maxAllowedDeflectionMM !== undefined
      ? round6(((constraints.maxAllowedDeflectionMM - m.toolDeflectionMm) / constraints.maxAllowedDeflectionMM) * 100)
      : null,
    forceHeadroomPct: constraints.maxCuttingForceN !== undefined
      ? round6(((constraints.maxCuttingForceN - m.maxCuttingForceN) / constraints.maxCuttingForceN) * 100)
      : null,
  };

  const summary =
    `Selected balanced Pareto knee candidate ${recommended.candidateId} `
    + `(RPM=${recommended.params.spindleRpm}, fz=${recommended.params.feedPerToothMM}mm, `
    + `ap=${recommended.params.axialDepthMM}mm, ae=${recommended.params.radialEngagementMM}mm): `
    + `time=${m.estimatedTimeSec}s, force=${m.maxCuttingForceN}N, deflection=${m.toolDeflectionMm}mm, `
    + `chatterMargin=${m.chatterMargin}x, power=${m.spindlePowerKw}kW `
    + `(utopiaDistance=${recommended.utopiaDistance ?? 0}; ${paretoFrontier.length} Pareto-optimal of `
    + `${feasibleCount} feasible / ${totalEvaluated} total, ${rejectedCount} rejected).`;

  return {
    selectedCandidateId: recommended.candidateId,
    utopiaDistance: recommended.utopiaDistance,
    paretoFrontierSize: paretoFrontier.length,
    feasibleCount,
    rejectedCount,
    evaluationFailedCount,
    totalEvaluated,
    tradeoffVsFastest,
    tradeoffVsGentlest,
    margins,
    rejectionSummary,
    summary,
  };
}

// --- Load-Adaptive Feed Shaping ---

/**
 * Extracts cutting/rapid/plunge load segments directly from a `CamToolpath`, estimating local
 * corner engagement amplification from consecutive XY segment turn angles.
 */
export function extractLoadSegmentsFromToolpath(
  toolpath: CamToolpath,
  options?: {
    readonly nominalAxialDepthMM?: number;
    readonly nominalRadialEngagementMM?: number;
    /** Corner engagement gain factor >= 0 (default: 0.65: a 90° internal corner adds ~46% engagement). */
    readonly cornerEngagementGain?: number;
  },
): readonly CamToolpathLoadSegment[] {
  if (!toolpath || !Array.isArray(toolpath.moves) || toolpath.moves.length < 2) {
    throw new CamStrategyParetoError('CAM_STRATEGY_INVALID_INPUT', 'toolpath must contain at least 2 moves to extract load segments.');
  }
  const D = requirePositiveFinite(toolpath.tool?.diameterMM, 'toolpath.tool.diameterMM', 'CAM_STRATEGY_MISSING_TOOL');
  const nomAp = options?.nominalAxialDepthMM ?? toolpath.params?.stepdownMM;
  const nomAe = options?.nominalRadialEngagementMM ?? (D * (toolpath.params?.stepoverRatio ?? 0.4));
  requirePositiveFinite(nomAp, 'nominalAxialDepthMM');
  requirePositiveFinite(nomAe, 'nominalRadialEngagementMM');
  if (nomAe > D + 1e-9) {
    throw new CamStrategyParetoError('CAM_STRATEGY_INVALID_RANGE', `nominalRadialEngagementMM (${nomAe}) exceeds tool diameter (${D}).`);
  }
  const cornerGain = options?.cornerEngagementGain !== undefined
    ? requireNonNegativeFinite(options.cornerEngagementGain, 'cornerEngagementGain')
    : 0.65;

  // Validate every move upfront (finite coordinates, valid kind, and positive finite feed when present).
  for (let i = 0; i < toolpath.moves.length; i++) {
    const m = toolpath.moves[i];
    if (!m || !isPlainObject(m)) {
      throw new CamStrategyParetoError('CAM_STRATEGY_INVALID_INPUT', `toolpath.moves[${i}] must be an object.`);
    }
    if (m.kind !== 'feed' && m.kind !== 'rapid' && m.kind !== 'plunge') {
      throw new CamStrategyParetoError('CAM_STRATEGY_INVALID_INPUT', `toolpath.moves[${i}].kind must be "feed", "rapid", or "plunge" (got ${String(m.kind)}).`);
    }
    for (const axis of ['x', 'y', 'z'] as const) {
      const coord = m[axis];
      if (typeof coord !== 'number' || !Number.isFinite(coord)) {
        throw new CamStrategyParetoError('CAM_STRATEGY_INVALID_INPUT', `toolpath.moves[${i}].${axis} must be a finite number (got ${String(coord)}).`, { moveIndex: i, axis, value: coord });
      }
    }
    if (m.feedMMPerMin !== undefined) {
      requirePositiveFinite(m.feedMMPerMin, `toolpath.moves[${i}].feedMMPerMin`);
    }
  }

  const segments: CamToolpathLoadSegment[] = [];
  let prevDir: [number, number] | null = null;
  for (let i = 1; i < toolpath.moves.length; i++) {
    const a = toolpath.moves[i - 1];
    const b = toolpath.moves[i];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const dz = b.z - a.z;
    const len = Math.hypot(dx, dy, dz);
    if (!Number.isFinite(len)) {
      throw new CamStrategyParetoError('CAM_STRATEGY_INVALID_INPUT', `toolpath segment [${i - 1} -> ${i}] produced non-finite length.`);
    }
    if (len <= 1e-9) continue;

    if (b.kind === 'feed') {
      const xyLen = Math.hypot(dx, dy);
      let cornerFactor = 1;
      if (xyLen > 1e-9) {
        const dir: [number, number] = [dx / xyLen, dy / xyLen];
        if (prevDir !== null) {
          const dot = Math.max(-1, Math.min(1, prevDir[0] * dir[0] + prevDir[1] * dir[1]));
          const turnAngleRad = Math.acos(dot);
          cornerFactor = 1 + cornerGain * Math.sin(turnAngleRad * 0.5);
        }
        prevDir = dir;
      }
      segments.push({
        id: `seg-${segments.length + 1}`,
        kind: 'feed',
        lengthMM: round6(len),
        axialDepthMM: nomAp,
        radialEngagementMM: nomAe,
        cornerEngagementFactor: round6(cornerFactor),
        ...(b.feedMMPerMin !== undefined ? { baseFeedRateMmMin: b.feedMMPerMin } : {}),
      });
    } else {
      prevDir = null;
      segments.push({
        id: `seg-${segments.length + 1}`,
        kind: b.kind,
        lengthMM: round6(len),
        ...(b.feedMMPerMin !== undefined ? { baseFeedRateMmMin: b.feedMMPerMin } : {}),
      });
    }
  }
  if (segments.length === 0) {
    throw new CamStrategyParetoError('CAM_STRATEGY_INVALID_INPUT', 'toolpath contains no non-zero length segments.');
  }
  return segments;
}

function solveFeedRateForTargetForce(
  mat: MachiningWorkpieceMaterialSpec,
  tool: ResolvedToolSpec,
  spindleRpm: number,
  axialDepthMM: number,
  effectiveAeMM: number,
  targetForceN: number,
): number {
  const immersion = Math.min(1.0, effectiveAeMM / tool.diameterMM);
  const phiS = Math.acos(Math.max(-1, Math.min(1, 1 - 2 * immersion)));
  const sinPhi = Math.max(1e-6, Math.sin(Math.min(Math.PI * 0.5, phiS)));
  const lateralMultiplier = Math.hypot(1, mat.radialForceRatioKr);
  const denom = lateralMultiplier * mat.kienzleKc11MPa * axialDepthMM;
  const hMaxTarget = Math.pow(targetForceN / denom, 1 / (1 - mat.kienzleExponentMc));
  const fzTarget = hMaxTarget / sinPhi;
  return fzTarget * tool.flutes * spindleRpm;
}

/**
 * Adjusts per-segment feed rates along a toolpath based on local cutting engagement & load,
 * throttling high-engagement corners/slots to stay within the target load while boosting light
 * low-engagement cuts (up to `maxFeedScale`), and reports exact before/after time & load deltas.
 */
export function shapeFeedByCuttingLoad(input: CamFeedShapingInput): CamFeedShapingResult {
  if (!input || !isPlainObject(input)) {
    throw new CamStrategyParetoError('CAM_STRATEGY_INVALID_INPUT', 'shapeFeedByCuttingLoad input must be an object.');
  }
  const mat = resolveMaterialSpec(input.material);
  const tool = resolveToolSpec(input.tool);
  if (!Array.isArray(input.segments) || input.segments.length === 0) {
    throw new CamStrategyParetoError('CAM_STRATEGY_INVALID_INPUT', 'segments must be a non-empty array.');
  }

  let candidateId: string | null = null;
  let nominalParams: CamStrategyCandidateParams;
  if (isPlainObject(input.candidate) && 'params' in input.candidate && isPlainObject(input.candidate.params)) {
    const cand = input.candidate as CamStrategyCandidateResult;
    if (!cand.feasible) {
      throw new CamStrategyParetoError(
        'CAM_STRATEGY_INVALID_INPUT',
        `Cannot shape feed for non-feasible candidate "${cand.candidateId}" (status=${cand.status}).`,
        { candidateId: cand.candidateId, status: cand.status },
      );
    }
    candidateId = cand.candidateId;
    nominalParams = cand.params;
  } else if (isPlainObject(input.candidate)) {
    nominalParams = input.candidate as CamStrategyCandidateParams;
  } else {
    throw new CamStrategyParetoError('CAM_STRATEGY_INVALID_INPUT', 'candidate parameters are required.');
  }

  const spindleRpm = requirePositiveFinite(nominalParams.spindleRpm, 'candidate.spindleRpm');
  const nomAp = requirePositiveFinite(nominalParams.axialDepthMM, 'candidate.axialDepthMM');
  const nomAe = requirePositiveFinite(nominalParams.radialEngagementMM, 'candidate.radialEngagementMM');
  if (nomAe > tool.diameterMM + 1e-9) {
    throw new CamStrategyParetoError('CAM_STRATEGY_INVALID_RANGE', `candidate.radialEngagementMM (${nomAe}) exceeds tool.diameterMM (${tool.diameterMM}).`);
  }
  const nomFeedRate = nominalParams.feedRateMmMin !== undefined
    ? requirePositiveFinite(nominalParams.feedRateMmMin, 'candidate.feedRateMmMin')
    : requirePositiveFinite(nominalParams.feedPerToothMM, 'candidate.feedPerToothMM') * tool.flutes * spindleRpm;

  const opts = input.options ?? {};
  if (!isPlainObject(opts)) {
    throw new CamStrategyParetoError('CAM_STRATEGY_INVALID_INPUT', 'options must be an object.');
  }
  const spindleEfficiency = opts.spindleEfficiency ?? DEFAULT_EFFICIENCY;
  if (typeof spindleEfficiency !== 'number' || !Number.isFinite(spindleEfficiency) || spindleEfficiency <= 0 || spindleEfficiency > 1) {
    throw new CamStrategyParetoError('CAM_STRATEGY_INVALID_INPUT', `options.spindleEfficiency must be in (0, 1] (got ${String(spindleEfficiency)}).`);
  }
  const minFeedScale = opts.minFeedScale ?? 0.25;
  const maxFeedScale = opts.maxFeedScale ?? 1.35;
  if (typeof minFeedScale !== 'number' || !Number.isFinite(minFeedScale) || minFeedScale <= 0 || minFeedScale > 1) {
    throw new CamStrategyParetoError('CAM_STRATEGY_INVALID_RANGE', `options.minFeedScale must be in (0, 1] (got ${String(minFeedScale)}).`);
  }
  if (typeof maxFeedScale !== 'number' || !Number.isFinite(maxFeedScale) || maxFeedScale < 1) {
    throw new CamStrategyParetoError('CAM_STRATEGY_INVALID_RANGE', `options.maxFeedScale must be >= 1 (got ${String(maxFeedScale)}).`);
  }
  const minFeedAbs = opts.minFeedRateMmMin !== undefined ? requirePositiveFinite(opts.minFeedRateMmMin, 'options.minFeedRateMmMin') : null;
  const maxFeedAbs = opts.maxFeedRateMmMin !== undefined ? requirePositiveFinite(opts.maxFeedRateMmMin, 'options.maxFeedRateMmMin') : null;
  if (minFeedAbs !== null && maxFeedAbs !== null && minFeedAbs > maxFeedAbs) {
    throw new CamStrategyParetoError('CAM_STRATEGY_INVALID_RANGE', `options.minFeedRateMmMin (${minFeedAbs}) cannot exceed maxFeedRateMmMin (${maxFeedAbs}).`);
  }
  const rapidRateMmMin = opts.rapidRateMmMin !== undefined ? requirePositiveFinite(opts.rapidRateMmMin, 'options.rapidRateMmMin') : 6000;
  const plungeRateMmMin = opts.plungeRateMmMin !== undefined ? requirePositiveFinite(opts.plungeRateMmMin, 'options.plungeRateMmMin') : Math.max(20, nomFeedRate * 0.35);

  const nominalPhysics = analyzeMillingCuttingPhysics({
    material: mat,
    toolDiameterMM: tool.diameterMM,
    fluteCount: tool.flutes,
    toolOverhangMM: tool.overhangMM,
    axialDepthMM: nomAp,
    radialEngagementMM: nomAe,
    spindleRpm,
    feedRateMMPerMin: nomFeedRate,
    toolElasticModulusMPa: tool.toolElasticModulusMPa,
    spindleEfficiency,
  });

  const targetForceN = opts.targetCuttingForceN !== undefined
    ? requirePositiveFinite(opts.targetCuttingForceN, 'options.targetCuttingForceN')
    : nominalPhysics.peakResultantLateralForceN;
  const maxForceCapN = opts.maxCuttingForceN !== undefined
    ? requirePositiveFinite(opts.maxCuttingForceN, 'options.maxCuttingForceN')
    : targetForceN;
  const effectiveTargetForceN = Math.min(targetForceN, maxForceCapN);

  const results: CamShapedSegmentResult[] = [];
  let totalTimeBefore = 0;
  let totalTimeAfter = 0;
  let maxLoadBefore = 0;
  let maxLoadAfter = 0;
  let maxDeflectionBefore = 0;
  let maxDeflectionAfter = 0;
  let maxPowerBefore = 0;
  let maxPowerAfter = 0;
  let throttledCount = 0;
  let boostedCount = 0;
  let unchangedCount = 0;
  let nonCuttingCount = 0;

  for (let i = 0; i < input.segments.length; i++) {
    const seg = input.segments[i];
    if (!seg || !isPlainObject(seg)) {
      throw new CamStrategyParetoError('CAM_STRATEGY_INVALID_INPUT', `segments[${i}] must be an object.`);
    }
    const id = typeof seg.id === 'string' && seg.id.trim().length > 0 ? seg.id.trim() : `seg-${i + 1}`;
    const kind = seg.kind ?? 'feed';
    if (kind !== 'feed' && kind !== 'rapid' && kind !== 'plunge') {
      throw new CamStrategyParetoError('CAM_STRATEGY_INVALID_INPUT', `segments[${i}].kind must be "feed", "rapid", or "plunge" (got ${String(kind)}).`);
    }
    const lengthMM = requireNonNegativeFinite(seg.lengthMM, `segments[${i}].lengthMM`);

    if (kind !== 'feed') {
      const rate = seg.baseFeedRateMmMin !== undefined
        ? requirePositiveFinite(seg.baseFeedRateMmMin, `segments[${i}].baseFeedRateMmMin`)
        : kind === 'rapid' ? rapidRateMmMin : plungeRateMmMin;
      const tSec = lengthMM > 0 ? (lengthMM / rate) * 60 : 0;
      totalTimeBefore += tSec;
      totalTimeAfter += tSec;
      nonCuttingCount++;
      results.push({
        index: i,
        id,
        kind,
        lengthMM: round6(lengthMM),
        axialDepthMM: null,
        radialEngagementMM: null,
        effectiveRadialEngagementMM: null,
        feedBeforeMmMin: round6(rate),
        feedAfterMmMin: round6(rate),
        feedScale: 1,
        loadBeforeN: 0,
        loadAfterN: 0,
        deflectionBeforeMm: 0,
        deflectionAfterMm: 0,
        powerBeforeKw: 0,
        powerAfterKw: 0,
        timeBeforeSec: round6(tSec),
        timeAfterSec: round6(tSec),
        action: 'non_cutting',
      });
      continue;
    }

    const ap = seg.axialDepthMM !== undefined ? requirePositiveFinite(seg.axialDepthMM, `segments[${i}].axialDepthMM`) : nomAp;
    const rawAe = seg.radialEngagementMM !== undefined ? requirePositiveFinite(seg.radialEngagementMM, `segments[${i}].radialEngagementMM`) : nomAe;
    if (rawAe > tool.diameterMM + 1e-9) {
      throw new CamStrategyParetoError('CAM_STRATEGY_INVALID_RANGE', `segments[${i}].radialEngagementMM (${rawAe}) exceeds tool.diameterMM (${tool.diameterMM}).`);
    }
    const cornerFactor = seg.cornerEngagementFactor !== undefined
      ? requirePositiveFinite(seg.cornerEngagementFactor, `segments[${i}].cornerEngagementFactor`)
      : 1;
    if (cornerFactor < 1) {
      throw new CamStrategyParetoError('CAM_STRATEGY_INVALID_RANGE', `segments[${i}].cornerEngagementFactor must be >= 1 (got ${cornerFactor}).`);
    }
    const effectiveAe = Math.min(tool.diameterMM, rawAe * cornerFactor);
    const feedBefore = seg.baseFeedRateMmMin !== undefined
      ? requirePositiveFinite(seg.baseFeedRateMmMin, `segments[${i}].baseFeedRateMmMin`)
      : nomFeedRate;

    const beforePhys = analyzeMillingCuttingPhysics({
      material: mat,
      toolDiameterMM: tool.diameterMM,
      fluteCount: tool.flutes,
      toolOverhangMM: tool.overhangMM,
      axialDepthMM: ap,
      radialEngagementMM: effectiveAe,
      spindleRpm,
      feedRateMMPerMin: feedBefore,
      toolElasticModulusMPa: tool.toolElasticModulusMPa,
      spindleEfficiency,
    });

    const idealFeed = solveFeedRateForTargetForce(mat, tool, spindleRpm, ap, effectiveAe, effectiveTargetForceN);
    let minAllowed = feedBefore * minFeedScale;
    let maxAllowed = feedBefore * maxFeedScale;
    if (minFeedAbs !== null) minAllowed = Math.max(minAllowed, minFeedAbs);
    if (maxFeedAbs !== null) maxAllowed = Math.min(maxAllowed, maxFeedAbs);
    if (minAllowed > maxAllowed) {
      minAllowed = maxAllowed;
    }
    const feedAfter = Math.max(minAllowed, Math.min(maxAllowed, idealFeed));

    const afterPhys = analyzeMillingCuttingPhysics({
      material: mat,
      toolDiameterMM: tool.diameterMM,
      fluteCount: tool.flutes,
      toolOverhangMM: tool.overhangMM,
      axialDepthMM: ap,
      radialEngagementMM: effectiveAe,
      spindleRpm,
      feedRateMMPerMin: feedAfter,
      toolElasticModulusMPa: tool.toolElasticModulusMPa,
      spindleEfficiency,
    });

    const timeBeforeSec = lengthMM > 0 ? (lengthMM / feedBefore) * 60 : 0;
    const timeAfterSec = lengthMM > 0 ? (lengthMM / feedAfter) * 60 : 0;
    const feedScale = feedAfter / feedBefore;

    let action: 'throttled' | 'boosted' | 'unchanged';
    if (feedScale < 1 - 1e-4) {
      action = 'throttled';
      throttledCount++;
    } else if (feedScale > 1 + 1e-4) {
      action = 'boosted';
      boostedCount++;
    } else {
      action = 'unchanged';
      unchangedCount++;
    }

    totalTimeBefore += timeBeforeSec;
    totalTimeAfter += timeAfterSec;
    maxLoadBefore = Math.max(maxLoadBefore, beforePhys.peakResultantLateralForceN);
    maxLoadAfter = Math.max(maxLoadAfter, afterPhys.peakResultantLateralForceN);
    maxDeflectionBefore = Math.max(maxDeflectionBefore, beforePhys.toolDeflectionMM);
    maxDeflectionAfter = Math.max(maxDeflectionAfter, afterPhys.toolDeflectionMM);
    maxPowerBefore = Math.max(maxPowerBefore, beforePhys.motorSpindlePowerKW);
    maxPowerAfter = Math.max(maxPowerAfter, afterPhys.motorSpindlePowerKW);

    results.push({
      index: i,
      id,
      kind: 'feed',
      lengthMM: round6(lengthMM),
      axialDepthMM: round6(ap),
      radialEngagementMM: round6(rawAe),
      effectiveRadialEngagementMM: round6(effectiveAe),
      feedBeforeMmMin: round6(feedBefore),
      feedAfterMmMin: round6(feedAfter),
      feedScale: round6(feedScale),
      loadBeforeN: round6(beforePhys.peakResultantLateralForceN),
      loadAfterN: round6(afterPhys.peakResultantLateralForceN),
      deflectionBeforeMm: round6(beforePhys.toolDeflectionMM),
      deflectionAfterMm: round6(afterPhys.toolDeflectionMM),
      powerBeforeKw: round6(beforePhys.motorSpindlePowerKW),
      powerAfterKw: round6(afterPhys.motorSpindlePowerKW),
      timeBeforeSec: round6(timeBeforeSec),
      timeAfterSec: round6(timeAfterSec),
      action,
    });
  }

  const timeDeltaSec = totalTimeAfter - totalTimeBefore;
  const timeDeltaPct = totalTimeBefore > 0 ? (timeDeltaSec / totalTimeBefore) * 100 : 0;
  const maxLoadDeltaN = maxLoadAfter - maxLoadBefore;
  const maxLoadDeltaPct = maxLoadBefore > 0 ? (maxLoadDeltaN / maxLoadBefore) * 100 : 0;

  return {
    candidateId,
    targetCuttingForceN: round6(targetForceN),
    maxCuttingForceCapN: round6(maxForceCapN),
    minFeedScale: round6(minFeedScale),
    maxFeedScale: round6(maxFeedScale),
    estimatedTimeBeforeSec: round6(totalTimeBefore),
    estimatedTimeAfterSec: round6(totalTimeAfter),
    timeDeltaSec: round6(timeDeltaSec),
    timeDeltaPct: round6(timeDeltaPct),
    maxLoadBeforeN: round6(maxLoadBefore),
    maxLoadAfterN: round6(maxLoadAfter),
    maxLoadDeltaN: round6(maxLoadDeltaN),
    maxLoadDeltaPct: round6(maxLoadDeltaPct),
    maxDeflectionBeforeMm: round6(maxDeflectionBefore),
    maxDeflectionAfterMm: round6(maxDeflectionAfter),
    maxPowerBeforeKw: round6(maxPowerBefore),
    maxPowerAfterKw: round6(maxPowerAfter),
    throttledSegmentCount: throttledCount,
    boostedSegmentCount: boostedCount,
    unchangedSegmentCount: unchangedCount,
    nonCuttingSegmentCount: nonCuttingCount,
    segments: results,
  };
}

/**
 * End-to-end flow: evaluate CAM strategy candidates -> extract Pareto frontier & knee point ->
 * pick recommended (or caller-specified) feasible candidate -> apply load-adaptive feed shaping.
 */
export function runCamStrategySelectionAndFeedShaping(
  request: CamStrategyParetoRequest,
  segments: readonly CamToolpathLoadSegment[],
  options?: {
    readonly selectedCandidateId?: string;
    readonly feedShaping?: CamFeedShapingOptions;
  },
): CamStrategyWorkflowResult {
  const paretoReport = evaluateCamStrategyCandidates(request);
  let selectedCandidate: CamStrategyCandidateResult | null = paretoReport.recommended;

  if (options?.selectedCandidateId !== undefined) {
    const found = paretoReport.candidates.find(c => c.candidateId === options.selectedCandidateId);
    if (!found) {
      throw new CamStrategyParetoError(
        'CAM_STRATEGY_INVALID_INPUT',
        `selectedCandidateId "${options.selectedCandidateId}" was not found among evaluated candidates.`,
        { selectedCandidateId: options.selectedCandidateId },
      );
    }
    if (!found.feasible) {
      throw new CamStrategyParetoError(
        'CAM_STRATEGY_INVALID_INPUT',
        `selectedCandidateId "${found.candidateId}" is not feasible (violations: ${found.rejectionCodes.join(', ')}).`,
        { selectedCandidateId: found.candidateId, rejectionCodes: found.rejectionCodes },
      );
    }
    selectedCandidate = found;
  }

  if (!selectedCandidate) {
    return {
      paretoReport,
      selectedCandidate: null,
      feedShaping: null,
    };
  }

  const feedShaping = shapeFeedByCuttingLoad({
    material: request.material,
    tool: request.tool,
    candidate: selectedCandidate,
    segments,
    options: {
      ...(request.constraints?.spindleEfficiency !== undefined ? { spindleEfficiency: request.constraints.spindleEfficiency } : {}),
      ...(request.constraints?.maxCuttingForceN !== undefined ? { maxCuttingForceN: request.constraints.maxCuttingForceN } : {}),
      ...options?.feedShaping,
    },
  });

  return {
    paretoReport,
    selectedCandidate,
    feedShaping,
  };
}
