// Deterministic design-rules validator for assemblability, interlock, constraint completeness,
// over-constraint, tolerance worst-case interference, fastener tool accessibility,
// and sequential multi-step state carryover (#4841).
// Zero AI judge, zero reference-answer leakage: reuses DBG disassembly planning,
// BVH all-pairs clearance matrix, 1D worst-case tolerance stackup, and BVH tool-access raycasting.

import type { Brep, Point, TriangleBvh } from '@barocss/cad';
import { tessellateBrep } from '@barocss/cad/brep';
import { rayHit, triangleBvh } from '@barocss/cad/mesh';
import { cross, len, scale } from '@barocss/cad/plugin';
import {
  analyzeAssemblyClearanceMatrix,
  type AssemblyClearanceMatrixReport,
  type AssemblyClearanceOptions,
} from '../geometry-cam/assembly-clearance.js';
import {
  planExplodedAssembly,
  type AssemblyBodyTransform,
  type ExplodedAssemblyOptions,
  type ExplodedAssemblyPlan,
} from '../geometry-cam/exploded-disassembly.js';
import {
  analyzeToleranceStackUp1D,
  type ToleranceContributor1D,
} from './tolerance-stackup.js';

export type DesignRuleId =
  | 'assembly_sequence'
  | 'interlock'
  | 'constraint_completeness'
  | 'over_constraint'
  | 'tolerance_interference'
  | 'fastener_accessibility'
  | 'state_carryover';

export type DesignRuleStatus = 'PASS' | 'FAIL' | 'UNKNOWN';
export type DesignRuleVerdict = 'PASS' | 'FAIL' | 'UNVERIFIED';

export interface AssemblySequenceEvidence {
  readonly hasOrder: boolean;
  readonly blockedPartIds?: readonly string[];
  readonly baseComponentId?: string;
  readonly assemblyOrder?: readonly string[];
  readonly stepDirections?: readonly {
    readonly componentId: string;
    readonly directionLabel: string;
    readonly direction: readonly [number, number, number];
  }[];
}

export interface InterlockEvidence {
  readonly interlockedPairs: readonly (readonly [string, string])[];
  readonly interlockedPartIds?: readonly string[];
  readonly candidateDirectionsCount?: number;
}

export interface ConstraintPartEvidence {
  readonly partId: string;
  readonly remainingDof: number;
  readonly axialRetained: boolean;
  readonly redundantConstraints?: number;
  readonly turns?: number;
  readonly slides?: number;
  readonly grounded?: boolean;
  readonly redundantReasons?: readonly string[];
}

export interface ToleranceStackEvidence {
  readonly pair: readonly [string, string];
  readonly nominalClearanceMm: number;
  readonly worstCaseStackMm: number;
  readonly nominalStatus?: 'clash' | 'touch' | 'clearance-violation' | 'clear';
}

export interface FastenerAccessEvidence {
  readonly fastenerId: string;
  readonly accessible: boolean;
  readonly blockerPartId?: string;
  readonly hitDistanceMm?: number;
  readonly requiredClearanceMm?: number;
  readonly accessDirection?: readonly [number, number, number];
}

// ---- Sequential Multi-Step State Carryover (#4841 comment) ----

export type CarryoverAxis =
  | 'thermal'
  | 'residual_stress'
  | 'wear'
  | 'fixture_clamp'
  | 'charge_pressure';

export const ALL_CARRYOVER_AXES: readonly CarryoverAxis[] = [
  'thermal',
  'residual_stress',
  'wear',
  'fixture_clamp',
  'charge_pressure',
];

export type CarryoverRetentionMode =
  | 'persist'
  | 'exponential_decay'
  | 'linear_decay'
  | 'reset_on_cooling'
  | 'reset_on_release'
  | 'reset_on_vent';

export interface StepResidualStateDeclaration {
  readonly axis: CarryoverAxis;
  readonly targetPartId?: string;
  readonly targetPair?: readonly [string, string];
  /** Primary scalar magnitude (e.g. deltaTempC, stressMPa, wearMm, clampForceN/deflectionMm, pressureMPa). */
  readonly magnitude: number;
  readonly unit: string;
  /**
   * Direct clearance change (mm) per unit of residual magnitude.
   * Negative values reduce clearance (tightening/interference); positive values open clearance.
   * For `thermal`, if omitted and `ctePerC` + `characteristicLengthMm` are given, computed as
   * `(thermalClearanceSign ?? -1) * ctePerC * characteristicLengthMm`.
   */
  readonly clearanceSensitivityMmPerUnit?: number;
  /** Linear thermal expansion coefficient (1/°C), used when `axis === 'thermal'`. */
  readonly ctePerC?: number;
  /** Characteristic dimension length (mm), used when `axis === 'thermal'`. */
  readonly characteristicLengthMm?: number;
  /** Sign for thermal clearance shift: -1 (default: expansion shrinks clearance) or +1 (expansion opens clearance). */
  readonly thermalClearanceSign?: -1 | 1;
  /** Optional effect on part constraint state during downstream steps. */
  readonly constraintEffect?:
    | 'none'
    | 'removes_axial_retention'
    | 'adds_redundant_constraint'
    | 'adds_free_dof';
  /** How this residual state propagates across subsequent steps (default: `'persist'`). */
  readonly retention?: CarryoverRetentionMode;
  /** Half-life in seconds for `exponential_decay` (strictly positive). */
  readonly halfLifeSeconds?: number;
  /** Fractional decay rate per second for `linear_decay` (non-negative). */
  readonly decayRatePerSecond?: number;
}

export interface ProcessStepToleranceSpec {
  readonly pair: readonly [string, string];
  /** Nominal clearance (mm). When omitted in `evaluateAssemblyDesignRules`, measured from B-Rep clearance matrix. */
  readonly nominalClearanceMm?: number;
  readonly worstCaseStackMm?: number;
  readonly contributors?: readonly ToleranceContributor1D[];
}

export interface ProcessStepSpec {
  readonly stepId: string;
  readonly name?: string;
  readonly kind?:
    | 'heating'
    | 'cooling'
    | 'assembly'
    | 'machining'
    | 'operation'
    | 'measurement'
    | 'release'
    | 'vent'
    | 'custom';
  /** Elapsed time (seconds) between the previous step and this step. */
  readonly elapsedSeconds?: number;
  /** Transition flags triggering explicit reset retention modes. */
  readonly cooledToAmbient?: boolean;
  readonly fixtureReleased?: boolean;
  readonly pressureVented?: boolean;
  /** Residual states introduced or refreshed at this step. */
  readonly residualStates?: readonly StepResidualStateDeclaration[];
  /** Tolerance/clearance checks evaluated at this step. */
  readonly tolerances?: readonly ProcessStepToleranceSpec[];
  /** Constraint checks evaluated at this step. */
  readonly constraints?: readonly ConstraintPartEvidence[];
}

export interface ProcessSequenceEvidence {
  readonly steps: readonly ProcessStepSpec[];
  /**
   * Residual carryover axes explicitly modeled for this sequence.
   * When omitted on a multi-step sequence (`steps.length >= 2`) with no declared `residualStates`
   * (or when `assumeReset: true` without explicit axis declaration), `state_carryover` returns
   * `UNKNOWN` / `UNVERIFIED` rather than silently passing.
   */
  readonly declaredCarryoverAxes?: readonly CarryoverAxis[];
  /** Marks that the caller requested independent reset-per-step evaluation without residual declarations. */
  readonly assumeReset?: boolean;
}

export interface CarryoverImpactFinding {
  readonly sourceStepId: string;
  readonly targetStepId: string;
  readonly axis: CarryoverAxis;
  readonly target: string;
  readonly residualMagnitude: number;
  readonly unit: string;
  readonly clearanceDeltaMm: number | null;
  readonly resetClearanceMm: number | null;
  readonly carryoverClearanceMm: number | null;
  readonly resetStatus: 'PASS' | 'FAIL';
  readonly carryoverStatus: 'PASS' | 'FAIL';
  readonly verdictFlipped: boolean;
  readonly reason: string;
}

export interface ProcessStepEvaluationSummary {
  readonly stepId: string;
  readonly name: string;
  readonly activeResidualCount: number;
  readonly resetStatus: 'PASS' | 'FAIL';
  readonly carryoverStatus: 'PASS' | 'FAIL';
  readonly verdictFlipped: boolean;
  readonly minResetClearanceMm: number | null;
  readonly minCarryoverClearanceMm: number | null;
}

export interface StateCarryoverEvaluationReport {
  readonly status: DesignRuleStatus;
  readonly verdict: DesignRuleVerdict;
  readonly declaredAxes: readonly CarryoverAxis[];
  readonly undeclaredResetAssumed: boolean;
  readonly stepSummaries: readonly ProcessStepEvaluationSummary[];
  readonly impacts: readonly CarryoverImpactFinding[];
  readonly flippedCount: number;
}

export interface DesignRulesInput {
  readonly assemblySequence?: AssemblySequenceEvidence;
  readonly interlock?: InterlockEvidence;
  readonly constraints?: readonly ConstraintPartEvidence[];
  readonly tolerances?: readonly ToleranceStackEvidence[];
  readonly fasteners?: readonly FastenerAccessEvidence[];
  /** Optional ordered multi-step sequence for residual state carryover verification. */
  readonly processSequence?: ProcessSequenceEvidence;
}

export interface DesignRuleCheckResult {
  readonly ruleId: DesignRuleId;
  readonly status: DesignRuleStatus;
  readonly verdict: DesignRuleVerdict;
  readonly summary: string;
  readonly remediation: string | null;
  readonly details: readonly string[];
  readonly evidence: Readonly<Record<string, unknown>>;
}

export interface DesignRulesReport {
  readonly overallStatus: DesignRuleStatus;
  readonly overallVerdict: DesignRuleVerdict;
  readonly passCount: number;
  readonly failCount: number;
  readonly unknownCount: number;
  readonly unverifiedCount: number;
  readonly checks: readonly DesignRuleCheckResult[];
  readonly stepCarryover?: StateCarryoverEvaluationReport;
}

// ---- Full B-Rep Assembly Design-Rules Evaluation Types ----

export interface AssemblyRuleComponent {
  readonly id: string;
  readonly brep: Brep;
  readonly transform?: AssemblyBodyTransform;
  readonly grounded?: boolean;
  readonly isFastener?: boolean;
}

export interface AssemblyTolerancePairSpec {
  readonly pair: readonly [string, string];
  /** Optional override for nominal clearance (mm). If omitted, measured from exact BVH clearance matrix. */
  readonly nominalClearanceMm?: number;
  /** Direct worst-case tolerance stackup half-band (mm, >= 0). */
  readonly worstCaseStackMm?: number;
  /** Optional 1D tolerance contributors evaluated deterministically via `analyzeToleranceStackUp1D`. */
  readonly contributors?: readonly ToleranceContributor1D[];
}

export interface FastenerToolAccessSpec {
  readonly fastenerId: string;
  /** 3D engagement point on the fastener head (world mm). */
  readonly origin: readonly [number, number, number];
  /** Outward driver/wrench approach direction (non-zero 3D vector). */
  readonly accessDirection: readonly [number, number, number];
  /** Cylindrical tool/socket radius around `accessDirection` (mm, default 3.0; 0 for center ray only). */
  readonly toolRadiusMm?: number;
  /** Required clear approach distance along `accessDirection` (mm, default 50.0). */
  readonly requiredClearanceMm?: number;
  /** Component IDs intentionally excluded from blocking this fastener (e.g. fastener itself or tapped host). */
  readonly ignorePartIds?: readonly string[];
}

export interface AssemblyDesignRulesInput {
  readonly components: readonly AssemblyRuleComponent[];
  readonly constraints?: readonly ConstraintPartEvidence[];
  readonly tolerancePairs?: readonly AssemblyTolerancePairSpec[];
  /** Optional uniform worst-case tolerance stackup (mm, >= 0) applied to all non-ignored assembly pairs when `tolerancePairs` is omitted. */
  readonly defaultToleranceStackMm?: number;
  readonly fasteners?: readonly FastenerToolAccessSpec[];
  /** Optional precomputed fastener access results (merged with geometric raycast specs). */
  readonly fastenerEvidence?: readonly FastenerAccessEvidence[];
  readonly processSequence?: ProcessSequenceEvidence;
  readonly disassemblyOptions?: ExplodedAssemblyOptions;
  readonly clearanceOptions?: AssemblyClearanceOptions;
}

export interface AssemblyDesignRulesReport extends DesignRulesReport {
  readonly componentIds: readonly string[];
  readonly disassemblyPlan: ExplodedAssemblyPlan | null;
  readonly clearanceMatrix: AssemblyClearanceMatrixReport | null;
}

// ---- Helpers ----

function toVerdict(status: DesignRuleStatus): DesignRuleVerdict {
  return status === 'UNKNOWN' ? 'UNVERIFIED' : status;
}

function round4(n: number): number {
  return Math.round(n * 10_000) / 10_000;
}

function canonicalPairKey(a: string, b: string): string {
  return a < b ? `${a}\0${b}` : `${b}\0${a}`;
}

function assertFiniteVec3(v: readonly [number, number, number], label: string): [number, number, number] {
  if (
    !Array.isArray(v)
    || v.length !== 3
    || typeof v[0] !== 'number'
    || typeof v[1] !== 'number'
    || typeof v[2] !== 'number'
    || !Number.isFinite(v[0])
    || !Number.isFinite(v[1])
    || !Number.isFinite(v[2])
  ) {
    throw new RangeError(`${label} must be a finite 3D vector [x, y, z]`);
  }
  return [v[0], v[1], v[2]];
}

function normalizeDirection(v: readonly [number, number, number], label: string): Point {
  const p = assertFiniteVec3(v, label);
  const l = len(p);
  if (!(l > 1e-12)) {
    throw new RangeError(`${label} must be a non-zero 3D vector`);
  }
  return scale(p, 1 / l);
}

function transformPositions(base: Float64Array, tr?: AssemblyBodyTransform): Float64Array {
  if (!tr || (!tr.rotation && !tr.translation)) return base;
  const R = tr.rotation ?? [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const t = tr.translation ?? [0, 0, 0];
  const out = new Float64Array(base.length);
  for (let i = 0; i < base.length; i += 3) {
    const x = base[i];
    const y = base[i + 1];
    const z = base[i + 2];
    out[i] = R[0] * x + R[1] * y + R[2] * z + t[0];
    out[i + 1] = R[3] * x + R[4] * y + R[5] * z + t[1];
    out[i + 2] = R[6] * x + R[7] * y + R[8] * z + t[2];
  }
  return out;
}

// ---- Individual Deterministic Rule Evaluators ----

function checkAssemblySequence(ev?: AssemblySequenceEvidence): DesignRuleCheckResult {
  if (!ev) {
    return {
      ruleId: 'assembly_sequence',
      status: 'UNKNOWN',
      verdict: 'UNVERIFIED',
      summary: 'No disassembly/assembly sequence evidence provided.',
      remediation: 'Run exploded-disassembly planning before claiming readiness.',
      details: [],
      evidence: { provided: false },
    };
  }
  if (ev.hasOrder) {
    return {
      ruleId: 'assembly_sequence',
      status: 'PASS',
      verdict: 'PASS',
      summary: 'Collision-free assembly/disassembly sequence exists.',
      remediation: null,
      details: [],
      evidence: {
        hasOrder: true,
        ...(ev.baseComponentId ? { baseComponentId: ev.baseComponentId } : {}),
        ...(ev.assemblyOrder ? { assemblyOrder: [...ev.assemblyOrder] } : {}),
        ...(ev.stepDirections ? { stepDirections: ev.stepDirections } : {}),
      },
    };
  }
  const blocked = ev.blockedPartIds ?? [];
  const blockedList = blocked.length > 0 ? blocked.join(', ') : 'unknown part(s)';
  return {
    ruleId: 'assembly_sequence',
    status: 'FAIL',
    verdict: 'FAIL',
    summary: `No collision-free assembly/disassembly sequence found (${blocked.length} blocked part(s)).`,
    remediation: `Adjust clearances, add an extraction opening, or split obstructing features so blocked part(s) [${blockedList}] have a collision-free insertion path.`,
    details: blocked.map((id) => `blocked:${id}`),
    evidence: {
      hasOrder: false,
      blockedPartIds: [...blocked],
      ...(ev.baseComponentId ? { baseComponentId: ev.baseComponentId } : {}),
      ...(ev.assemblyOrder ? { partialAssemblyOrder: [...ev.assemblyOrder] } : {}),
    },
  };
}

function checkInterlock(ev?: InterlockEvidence): DesignRuleCheckResult {
  if (!ev) {
    return {
      ruleId: 'interlock',
      status: 'UNKNOWN',
      verdict: 'UNVERIFIED',
      summary: 'No interlock evidence provided.',
      remediation: 'Run directional blocking graph analysis to verify zero mutual interlocks.',
      details: [],
      evidence: { provided: false },
    };
  }
  if (ev.interlockedPairs.length === 0) {
    return {
      ruleId: 'interlock',
      status: 'PASS',
      verdict: 'PASS',
      summary: 'No mutually interlocked part pairs detected.',
      remediation: null,
      details: [],
      evidence: {
        interlockedPairCount: 0,
        interlockedPairs: [],
        ...(ev.candidateDirectionsCount !== undefined
          ? { candidateDirectionsCount: ev.candidateDirectionsCount }
          : {}),
      },
    };
  }
  const pairLabels = ev.interlockedPairs.map(([a, b]) => `${a}<->${b}`);
  return {
    ruleId: 'interlock',
    status: 'FAIL',
    verdict: 'FAIL',
    summary: `Detected ${ev.interlockedPairs.length} interlocked part pair(s).`,
    remediation: `Remove mutual geometry traps or split housing/flanges between [${pairLabels.join(', ')}] so parts assemble sequentially.`,
    details: ev.interlockedPairs.map(([a, b]) => `interlock:${a}<->${b}`),
    evidence: {
      interlockedPairCount: ev.interlockedPairs.length,
      interlockedPairs: ev.interlockedPairs.map(([a, b]) => [a, b]),
      ...(ev.interlockedPartIds ? { interlockedPartIds: [...ev.interlockedPartIds] } : {}),
      ...(ev.candidateDirectionsCount !== undefined
        ? { candidateDirectionsCount: ev.candidateDirectionsCount }
        : {}),
    },
  };
}

function checkConstraintCompleteness(
  constraints?: readonly ConstraintPartEvidence[],
): DesignRuleCheckResult {
  if (!constraints) {
    return {
      ruleId: 'constraint_completeness',
      status: 'UNKNOWN',
      verdict: 'UNVERIFIED',
      summary: 'No per-part constraint/DOF evidence provided.',
      remediation: 'Evaluate assembly DOF and axial retention for every non-grounded part.',
      details: [],
      evidence: { provided: false },
    };
  }
  const issues: string[] = [];
  const underconstrainedParts: Array<{
    partId: string;
    remainingDof: number;
    turns?: number;
    slides?: number;
    axialRetained: boolean;
  }> = [];
  const unretainedAxialParts: string[] = [];

  for (const c of constraints) {
    if (!Number.isFinite(c.remainingDof) || c.remainingDof < 0) {
      throw new RangeError(`remainingDof for ${c.partId} must be a non-negative finite number`);
    }
    if (c.remainingDof > 0) {
      issues.push(`underconstrained:${c.partId}(dof=${c.remainingDof})`);
      underconstrainedParts.push({
        partId: c.partId,
        remainingDof: c.remainingDof,
        ...(c.turns !== undefined ? { turns: c.turns } : {}),
        ...(c.slides !== undefined ? { slides: c.slides } : {}),
        axialRetained: c.axialRetained,
      });
    }
    if (!c.axialRetained) {
      issues.push(`unretained_axial:${c.partId}`);
      unretainedAxialParts.push(c.partId);
    }
  }
  if (issues.length === 0) {
    return {
      ruleId: 'constraint_completeness',
      status: 'PASS',
      verdict: 'PASS',
      summary: 'All evaluated parts are fully constrained with axial retention.',
      remediation: null,
      details: [],
      evidence: {
        evaluatedPartCount: constraints.length,
        underconstrainedParts: [],
        unretainedAxialParts: [],
      },
    };
  }
  const partNames = [...new Set([...underconstrainedParts.map((p) => p.partId), ...unretainedAxialParts])];
  return {
    ruleId: 'constraint_completeness',
    status: 'FAIL',
    verdict: 'FAIL',
    summary: `Found ${issues.length} constraint completeness issue(s) across ${partNames.length} part(s).`,
    remediation: `Add locating mates (e.g. fastened, coincident, concentric + axial stop) or retaining features (shoulders, circlips, fasteners) on [${partNames.join(', ')}] to eliminate free DOF and prevent axial slip.`,
    details: issues,
    evidence: {
      evaluatedPartCount: constraints.length,
      underconstrainedParts,
      unretainedAxialParts,
    },
  };
}

function checkOverConstraint(
  constraints?: readonly ConstraintPartEvidence[],
): DesignRuleCheckResult {
  if (!constraints) {
    return {
      ruleId: 'over_constraint',
      status: 'UNKNOWN',
      verdict: 'UNVERIFIED',
      summary: 'No redundant-constraint evidence provided.',
      remediation: 'Run mate solver redundancy diagnostics before sign-off.',
      details: [],
      evidence: { provided: false },
    };
  }
  const issues: string[] = [];
  const redundantParts: Array<{
    partId: string;
    redundantConstraints: number;
    reasons: readonly string[];
  }> = [];

  for (const c of constraints) {
    const redundant = c.redundantConstraints ?? 0;
    if (!Number.isInteger(redundant) || redundant < 0) {
      throw new RangeError(`redundantConstraints for ${c.partId} must be a non-negative integer`);
    }
    if (redundant > 0) {
      issues.push(`redundant:${c.partId}(count=${redundant})`);
      redundantParts.push({
        partId: c.partId,
        redundantConstraints: redundant,
        reasons: c.redundantReasons ?? [],
      });
    }
  }
  if (issues.length === 0) {
    return {
      ruleId: 'over_constraint',
      status: 'PASS',
      verdict: 'PASS',
      summary: 'Zero over-constrained or redundant mates detected.',
      remediation: null,
      details: [],
      evidence: {
        evaluatedPartCount: constraints.length,
        redundantPartCount: 0,
        redundantParts: [],
      },
    };
  }
  const partNames = redundantParts.map((p) => p.partId);
  return {
    ruleId: 'over_constraint',
    status: 'FAIL',
    verdict: 'FAIL',
    summary: `Detected redundant or conflicting constraints on ${redundantParts.length} part(s).`,
    remediation: `Remove duplicate/loop/conflicting mates on [${partNames.join(', ')}] or replace redundant rigid mates with exact kinematic equivalents.`,
    details: issues,
    evidence: {
      evaluatedPartCount: constraints.length,
      redundantPartCount: redundantParts.length,
      redundantParts,
    },
  };
}

function checkToleranceInterference(
  tolerances?: readonly ToleranceStackEvidence[],
): DesignRuleCheckResult {
  if (!tolerances) {
    return {
      ruleId: 'tolerance_interference',
      status: 'UNKNOWN',
      verdict: 'UNVERIFIED',
      summary: 'No tolerance stackup evidence provided.',
      remediation: 'Provide worst-case tolerance stackup pairs against nominal clearance.',
      details: [],
      evidence: { provided: false },
    };
  }
  const issues: string[] = [];
  const interferingPairs: Array<{
    pair: readonly [string, string];
    nominalClearanceMm: number;
    worstCaseStackMm: number;
    minClearanceMm: number;
    nominalStatus?: string;
  }> = [];
  let worstMinClearanceMm = Number.POSITIVE_INFINITY;

  for (const t of tolerances) {
    if (
      !Number.isFinite(t.nominalClearanceMm)
      || !Number.isFinite(t.worstCaseStackMm)
      || t.worstCaseStackMm < 0
    ) {
      throw new RangeError(`invalid tolerance evidence for ${t.pair[0]}<->${t.pair[1]}`);
    }
    const minClearance = t.nominalClearanceMm - t.worstCaseStackMm;
    if (minClearance < worstMinClearanceMm) worstMinClearanceMm = minClearance;
    const isNominalClash = t.nominalStatus === 'clash';
    if (minClearance < -1e-12 || isNominalClash) {
      issues.push(
        `interference:${t.pair[0]}<->${t.pair[1]}(min=${minClearance.toFixed(4)}mm)`,
      );
      interferingPairs.push({
        pair: [t.pair[0], t.pair[1]],
        nominalClearanceMm: round4(t.nominalClearanceMm),
        worstCaseStackMm: round4(t.worstCaseStackMm),
        minClearanceMm: round4(minClearance),
        ...(t.nominalStatus ? { nominalStatus: t.nominalStatus } : {}),
      });
    }
  }
  const cleanWorst = Number.isFinite(worstMinClearanceMm) ? round4(worstMinClearanceMm) : null;
  if (issues.length === 0) {
    return {
      ruleId: 'tolerance_interference',
      status: 'PASS',
      verdict: 'PASS',
      summary: 'All evaluated tolerance pairs maintain non-negative worst-case clearance.',
      remediation: null,
      details: [],
      evidence: {
        evaluatedPairCount: tolerances.length,
        worstMinClearanceMm: cleanWorst,
        interferingPairs: [],
      },
    };
  }
  const worstSummary = interferingPairs
    .map((p) => `${p.pair[0]}<->${p.pair[1]} (min=${p.minClearanceMm.toFixed(4)}mm)`)
    .join(', ');
  return {
    ruleId: 'tolerance_interference',
    status: 'FAIL',
    verdict: 'FAIL',
    summary: `Detected ${issues.length} worst-case tolerance interference(s).`,
    remediation: `Increase nominal clearance or tighten critical tolerances for [${worstSummary}] so worst-case clearance stays >= 0 mm.`,
    details: issues,
    evidence: {
      evaluatedPairCount: tolerances.length,
      worstMinClearanceMm: cleanWorst,
      interferingPairs,
    },
  };
}

function checkFastenerAccessibility(
  fasteners?: readonly FastenerAccessEvidence[],
): DesignRuleCheckResult {
  if (!fasteners) {
    return {
      ruleId: 'fastener_accessibility',
      status: 'UNKNOWN',
      verdict: 'UNVERIFIED',
      summary: 'No fastener tool-access evidence provided.',
      remediation: 'Verify driver/wrench clearance cones for every fastener.',
      details: [],
      evidence: { provided: false },
    };
  }
  const issues: string[] = [];
  const blockedFasteners: Array<{
    fastenerId: string;
    blockerPartId?: string;
    hitDistanceMm?: number;
    requiredClearanceMm?: number;
    accessDirection?: readonly [number, number, number];
  }> = [];

  for (const f of fasteners) {
    if (!f.accessible) {
      issues.push(
        f.blockerPartId
          ? `blocked_fastener:${f.fastenerId}(by=${f.blockerPartId})`
          : `blocked_fastener:${f.fastenerId}`,
      );
      blockedFasteners.push({
        fastenerId: f.fastenerId,
        ...(f.blockerPartId ? { blockerPartId: f.blockerPartId } : {}),
        ...(f.hitDistanceMm !== undefined ? { hitDistanceMm: round4(f.hitDistanceMm) } : {}),
        ...(f.requiredClearanceMm !== undefined
          ? { requiredClearanceMm: round4(f.requiredClearanceMm) }
          : {}),
        ...(f.accessDirection ? { accessDirection: f.accessDirection } : {}),
      });
    }
  }
  if (issues.length === 0) {
    return {
      ruleId: 'fastener_accessibility',
      status: 'PASS',
      verdict: 'PASS',
      summary: 'All fasteners have clear tool access.',
      remediation: null,
      details: [],
      evidence: {
        evaluatedFastenerCount: fasteners.length,
        blockedFasteners: [],
      },
    };
  }
  const blockedDesc = blockedFasteners
    .map((b) =>
      b.blockerPartId
        ? `${b.fastenerId} blocked by ${b.blockerPartId}${b.hitDistanceMm !== undefined ? ` at ${b.hitDistanceMm}mm` : ''}`
        : b.fastenerId,
    )
    .join(', ');
  return {
    ruleId: 'fastener_accessibility',
    status: 'FAIL',
    verdict: 'FAIL',
    summary: `${issues.length} fastener(s) lack clear tool access.`,
    remediation: `Add driver access holes, relocate obstructing flanges, or reorder assembly steps to clear [${blockedDesc}].`,
    details: issues,
    evidence: {
      evaluatedFastenerCount: fasteners.length,
      blockedFasteners,
    },
  };
}

// ---- Sequential Multi-Step State Carryover Engine ----

interface ActiveResidualState {
  readonly sourceStepId: string;
  readonly decl: StepResidualStateDeclaration;
  magnitude: number;
}

function validateResidualDeclaration(decl: StepResidualStateDeclaration, stepId: string): void {
  if (!ALL_CARRYOVER_AXES.includes(decl.axis)) {
    throw new RangeError(`step "${stepId}": invalid carryover axis "${String(decl.axis)}"`);
  }
  if (!Number.isFinite(decl.magnitude)) {
    throw new RangeError(`step "${stepId}": residual magnitude for ${decl.axis} must be finite`);
  }
  if (decl.clearanceSensitivityMmPerUnit !== undefined && !Number.isFinite(decl.clearanceSensitivityMmPerUnit)) {
    throw new RangeError(`step "${stepId}": clearanceSensitivityMmPerUnit must be finite`);
  }
  if (decl.ctePerC !== undefined && (!Number.isFinite(decl.ctePerC) || decl.ctePerC < 0)) {
    throw new RangeError(`step "${stepId}": ctePerC must be a non-negative finite number`);
  }
  if (
    decl.characteristicLengthMm !== undefined
    && (!Number.isFinite(decl.characteristicLengthMm) || decl.characteristicLengthMm < 0)
  ) {
    throw new RangeError(`step "${stepId}": characteristicLengthMm must be a non-negative finite number`);
  }
  if (decl.retention === 'exponential_decay') {
    if (decl.halfLifeSeconds === undefined || !Number.isFinite(decl.halfLifeSeconds) || decl.halfLifeSeconds <= 0) {
      throw new RangeError(`step "${stepId}": exponential_decay requires halfLifeSeconds > 0`);
    }
  }
  if (decl.retention === 'linear_decay') {
    if (
      decl.decayRatePerSecond === undefined
      || !Number.isFinite(decl.decayRatePerSecond)
      || decl.decayRatePerSecond < 0
    ) {
      throw new RangeError(`step "${stepId}": linear_decay requires decayRatePerSecond >= 0`);
    }
  }
}

function residualClearanceDeltaMm(decl: StepResidualStateDeclaration, currentMagnitude: number): number {
  if (decl.clearanceSensitivityMmPerUnit !== undefined) {
    return currentMagnitude * decl.clearanceSensitivityMmPerUnit;
  }
  if (
    decl.axis === 'thermal'
    && decl.ctePerC !== undefined
    && decl.characteristicLengthMm !== undefined
  ) {
    const sign = decl.thermalClearanceSign ?? -1;
    return sign * decl.ctePerC * decl.characteristicLengthMm * currentMagnitude;
  }
  if (decl.axis === 'wear' && decl.unit.toLowerCase() === 'mm') {
    return currentMagnitude;
  }
  return 0;
}

function decayActiveResidual(state: ActiveResidualState, step: ProcessStepSpec): number {
  const mode = state.decl.retention ?? 'persist';
  const dt = step.elapsedSeconds ?? 0;
  if (!Number.isFinite(dt) || dt < 0) {
    throw new RangeError(`step "${step.stepId}": elapsedSeconds must be a non-negative finite number`);
  }
  if (mode === 'reset_on_cooling' && (step.cooledToAmbient === true || step.kind === 'cooling')) {
    return 0;
  }
  if (mode === 'reset_on_release' && (step.fixtureReleased === true || step.kind === 'release')) {
    return 0;
  }
  if (mode === 'reset_on_vent' && (step.pressureVented === true || step.kind === 'vent')) {
    return 0;
  }
  if (mode === 'exponential_decay' && dt > 0) {
    const halfLife = state.decl.halfLifeSeconds!;
    return state.magnitude * Math.pow(0.5, dt / halfLife);
  }
  if (mode === 'linear_decay' && dt > 0) {
    const rate = state.decl.decayRatePerSecond!;
    return state.magnitude * Math.max(0, 1 - rate * dt);
  }
  return state.magnitude;
}

function residualMatchesPair(decl: StepResidualStateDeclaration, pair: readonly [string, string]): boolean {
  if (decl.targetPair) {
    return canonicalPairKey(decl.targetPair[0], decl.targetPair[1]) === canonicalPairKey(pair[0], pair[1]);
  }
  if (decl.targetPartId) {
    return decl.targetPartId === pair[0] || decl.targetPartId === pair[1];
  }
  return true;
}

function residualMatchesPart(decl: StepResidualStateDeclaration, partId: string): boolean {
  if (decl.targetPartId) return decl.targetPartId === partId;
  if (decl.targetPair) return decl.targetPair[0] === partId || decl.targetPair[1] === partId;
  return true;
}

function resolveStepTolerance(
  spec: ProcessStepToleranceSpec,
  nominalLookup?: ReadonlyMap<string, number>,
): { nominalClearanceMm: number; worstCaseStackMm: number } {
  let nominal = spec.nominalClearanceMm;
  if (nominal === undefined && nominalLookup) {
    nominal = nominalLookup.get(canonicalPairKey(spec.pair[0], spec.pair[1]));
  }
  if (nominal === undefined || !Number.isFinite(nominal)) {
    throw new RangeError(
      `step tolerance for ${spec.pair[0]}<->${spec.pair[1]} requires a finite nominalClearanceMm`,
    );
  }
  let worstCaseStackMm = spec.worstCaseStackMm ?? 0;
  if (spec.contributors && spec.contributors.length > 0) {
    const stackRes = analyzeToleranceStackUp1D(spec.contributors, { samples: 0 });
    worstCaseStackMm = stackRes.worstCase.halfBand;
  }
  if (!Number.isFinite(worstCaseStackMm) || worstCaseStackMm < 0) {
    throw new RangeError(
      `step tolerance for ${spec.pair[0]}<->${spec.pair[1]} requires non-negative worstCaseStackMm`,
    );
  }
  return { nominalClearanceMm: nominal, worstCaseStackMm };
}

/**
 * Evaluates an ordered multi-step process sequence, propagating residual states
 * (`thermal`, `residual_stress`, `wear`, `fixture_clamp`, `charge_pressure`) with
 * decay/retention rules and comparing reset-assumed vs carryover verdicts.
 */
export function evaluateProcessStateCarryover(
  sequence: ProcessSequenceEvidence,
  nominalClearanceByPair?: ReadonlyMap<string, number>,
): { readonly check: DesignRuleCheckResult; readonly report: StateCarryoverEvaluationReport } {
  if (!sequence || !Array.isArray(sequence.steps) || sequence.steps.length === 0) {
    const report: StateCarryoverEvaluationReport = {
      status: 'UNKNOWN',
      verdict: 'UNVERIFIED',
      declaredAxes: [],
      undeclaredResetAssumed: true,
      stepSummaries: [],
      impacts: [],
      flippedCount: 0,
    };
    return {
      report,
      check: {
        ruleId: 'state_carryover',
        status: 'UNKNOWN',
        verdict: 'UNVERIFIED',
        summary: 'No process step sequence provided for state carryover evaluation.',
        remediation: 'Declare ordered process steps and residual state axes (thermal, residual_stress, wear, fixture_clamp, charge_pressure).',
        details: ['undeclared_step_sequence'],
        evidence: { provided: false, undeclaredResetAssumed: true },
      },
    };
  }

  const inferredAxes = new Set<CarryoverAxis>(sequence.declaredCarryoverAxes ?? []);
  let totalDeclaredResiduals = 0;
  for (const step of sequence.steps) {
    for (const r of step.residualStates ?? []) {
      validateResidualDeclaration(r, step.stepId);
      inferredAxes.add(r.axis);
      totalDeclaredResiduals += 1;
    }
  }
  const declaredAxes = [...inferredAxes];

  // Guard against silent false-PASS when multi-step evaluation assumes reset without declaring carryover axes!
  const isMultiStep = sequence.steps.length >= 2;
  const hasExplicitDeclaration =
    sequence.declaredCarryoverAxes !== undefined || totalDeclaredResiduals > 0;
  const undeclaredResetAssumed =
    (sequence.assumeReset === true && sequence.declaredCarryoverAxes === undefined)
    || (isMultiStep && !hasExplicitDeclaration);

  if (undeclaredResetAssumed) {
    const report: StateCarryoverEvaluationReport = {
      status: 'UNKNOWN',
      verdict: 'UNVERIFIED',
      declaredAxes,
      undeclaredResetAssumed: true,
      stepSummaries: sequence.steps.map((s) => ({
        stepId: s.stepId,
        name: s.name ?? s.stepId,
        activeResidualCount: 0,
        resetStatus: 'PASS',
        carryoverStatus: 'PASS',
        verdictFlipped: false,
        minResetClearanceMm: null,
        minCarryoverClearanceMm: null,
      })),
      impacts: [],
      flippedCount: 0,
    };
    return {
      report,
      check: {
        ruleId: 'state_carryover',
        status: 'UNKNOWN',
        verdict: 'UNVERIFIED',
        summary: `Multi-step sequence (${sequence.steps.length} steps) evaluated without declared carryover axes; reset-assumed result cannot silently pass.`,
        remediation:
          'Declare residual states per step (thermal, residual_stress, wear, fixture_clamp, charge_pressure) with decay/retention rules, or explicitly certify `declaredCarryoverAxes: []` if steps are physically decoupled.',
        details: [
          `undeclared_carryover_axes:steps=${sequence.steps.length}`,
          'reset_assumption_unverified',
        ],
        evidence: {
          stepCount: sequence.steps.length,
          declaredAxes: [],
          undeclaredResetAssumed: true,
        },
      },
    };
  }

  const activeResiduals: ActiveResidualState[] = [];
  const stepSummaries: ProcessStepEvaluationSummary[] = [];
  const impacts: CarryoverImpactFinding[] = [];
  const details: string[] = [];

  for (const step of sequence.steps) {
    // 1. Propagate & decay residual states carried over from PRIOR steps
    for (const active of activeResiduals) {
      active.magnitude = decayActiveResidual(active, step);
    }
    const livePrior = activeResiduals.filter((r) => Math.abs(r.magnitude) > 1e-12);

    let stepResetFail = false;
    let stepCarryoverFail = false;
    let minResetClearance: number | null = null;
    let minCarryoverClearance: number | null = null;

    // 2. Evaluate step tolerances under reset vs carryover
    for (const tolSpec of step.tolerances ?? []) {
      const { nominalClearanceMm, worstCaseStackMm } = resolveStepTolerance(
        tolSpec,
        nominalClearanceByPair,
      );
      const resetMin = nominalClearanceMm - worstCaseStackMm;
      const resetPass = resetMin >= -1e-12;
      if (!resetPass) stepResetFail = true;
      if (minResetClearance === null || resetMin < minResetClearance) {
        minResetClearance = resetMin;
      }

      // Accumulate clearance shifts from all matching prior residual states
      const matchingResiduals = livePrior
        .filter((r) => residualMatchesPair(r.decl, tolSpec.pair))
        .map((r) => ({
          state: r,
          deltaMm: residualClearanceDeltaMm(r.decl, r.magnitude),
        }))
        .filter((item) => Math.abs(item.deltaMm) > 1e-12);

      const totalDeltaMm = matchingResiduals.reduce((acc, item) => acc + item.deltaMm, 0);
      const carryoverMin = resetMin + totalDeltaMm;
      const carryoverPass = carryoverMin >= -1e-12;
      if (!carryoverPass) stepCarryoverFail = true;
      if (minCarryoverClearance === null || carryoverMin < minCarryoverClearance) {
        minCarryoverClearance = carryoverMin;
      }

      const flipped = resetPass && !carryoverPass;
      if (flipped || (!carryoverPass && totalDeltaMm < -1e-12)) {
        // Attribute to dominant contributing residual(s)
        const contributors = matchingResiduals.filter((m) => m.deltaMm < -1e-12);
        for (const contrib of contributors) {
          const targetLabel = `${tolSpec.pair[0]}<->${tolSpec.pair[1]}`;
          const finding: CarryoverImpactFinding = {
            sourceStepId: contrib.state.sourceStepId,
            targetStepId: step.stepId,
            axis: contrib.state.decl.axis,
            target: targetLabel,
            residualMagnitude: round4(contrib.state.magnitude),
            unit: contrib.state.decl.unit,
            clearanceDeltaMm: round4(contrib.deltaMm),
            resetClearanceMm: round4(resetMin),
            carryoverClearanceMm: round4(carryoverMin),
            resetStatus: resetPass ? 'PASS' : 'FAIL',
            carryoverStatus: carryoverPass ? 'PASS' : 'FAIL',
            verdictFlipped: flipped,
            reason: `Residual ${contrib.state.decl.axis} (${round4(contrib.state.magnitude)} ${contrib.state.decl.unit}) from step "${contrib.state.sourceStepId}" shifted ${targetLabel} clearance by ${round4(contrib.deltaMm)}mm (reset=${round4(resetMin)}mm [${resetPass ? 'PASS' : 'FAIL'}] -> carryover=${round4(carryoverMin)}mm [FAIL]).`,
          };
          impacts.push(finding);
          details.push(
            `carryover_interference:${contrib.state.sourceStepId}->${step.stepId}:${contrib.state.decl.axis}:${targetLabel}(reset=${resetMin.toFixed(4)}mm,carryover=${carryoverMin.toFixed(4)}mm,delta=${contrib.deltaMm.toFixed(4)}mm)`,
          );
        }
      }
    }

    // 3. Evaluate step constraints under reset vs carryover
    for (const c of step.constraints ?? []) {
      const resetPass = c.remainingDof === 0 && c.axialRetained && (c.redundantConstraints ?? 0) === 0;
      if (!resetPass) stepResetFail = true;

      let effDof = c.remainingDof;
      let effAxial = c.axialRetained;
      let effRedundant = c.redundantConstraints ?? 0;

      const matchingConstraintResiduals = livePrior.filter(
        (r) =>
          residualMatchesPart(r.decl, c.partId)
          && r.decl.constraintEffect !== undefined
          && r.decl.constraintEffect !== 'none',
      );
      for (const r of matchingConstraintResiduals) {
        if (r.decl.constraintEffect === 'removes_axial_retention') effAxial = false;
        if (r.decl.constraintEffect === 'adds_redundant_constraint') effRedundant += 1;
        if (r.decl.constraintEffect === 'adds_free_dof') effDof += 1;
      }

      const carryoverPass = effDof === 0 && effAxial && effRedundant === 0;
      if (!carryoverPass) stepCarryoverFail = true;
      const flipped = resetPass && !carryoverPass;
      if (flipped) {
        for (const r of matchingConstraintResiduals) {
          const finding: CarryoverImpactFinding = {
            sourceStepId: r.sourceStepId,
            targetStepId: step.stepId,
            axis: r.decl.axis,
            target: c.partId,
            residualMagnitude: round4(r.magnitude),
            unit: r.decl.unit,
            clearanceDeltaMm: null,
            resetClearanceMm: null,
            carryoverClearanceMm: null,
            resetStatus: 'PASS',
            carryoverStatus: 'FAIL',
            verdictFlipped: true,
            reason: `Residual ${r.decl.axis} (${round4(r.magnitude)} ${r.decl.unit}) from step "${r.sourceStepId}" altered constraint on "${c.partId}" (${r.decl.constraintEffect}), flipping step "${step.stepId}" from PASS to FAIL.`,
          };
          impacts.push(finding);
          details.push(
            `carryover_constraint:${r.sourceStepId}->${step.stepId}:${r.decl.axis}:${c.partId}(effect=${r.decl.constraintEffect})`,
          );
        }
      }
    }

    stepSummaries.push({
      stepId: step.stepId,
      name: step.name ?? step.stepId,
      activeResidualCount: livePrior.length,
      resetStatus: stepResetFail ? 'FAIL' : 'PASS',
      carryoverStatus: stepCarryoverFail ? 'FAIL' : 'PASS',
      verdictFlipped: !stepResetFail && stepCarryoverFail,
      minResetClearanceMm: minResetClearance !== null ? round4(minResetClearance) : null,
      minCarryoverClearanceMm: minCarryoverClearance !== null ? round4(minCarryoverClearance) : null,
    });

    // 4. Record residual states introduced by THIS step for subsequent steps
    for (const decl of step.residualStates ?? []) {
      activeResiduals.push({
        sourceStepId: step.stepId,
        decl,
        magnitude: decl.magnitude,
      });
    }
  }

  const flippedCount = impacts.filter((i) => i.verdictFlipped).length;
  const anyFail = impacts.length > 0 || stepSummaries.some((s) => s.carryoverStatus === 'FAIL');
  const status: DesignRuleStatus = anyFail ? 'FAIL' : 'PASS';
  const verdict = toVerdict(status);

  const report: StateCarryoverEvaluationReport = {
    status,
    verdict,
    declaredAxes,
    undeclaredResetAssumed: false,
    stepSummaries,
    impacts,
    flippedCount,
  };

  if (status === 'PASS') {
    return {
      report,
      check: {
        ruleId: 'state_carryover',
        status: 'PASS',
        verdict: 'PASS',
        summary: `All ${sequence.steps.length} process steps pass with state carryover across declared axes [${declaredAxes.join(', ') || 'none'}].`,
        remediation: null,
        details: [],
        evidence: {
          stepCount: sequence.steps.length,
          declaredAxes,
          flippedCount: 0,
          stepSummaries,
          impacts: [],
        },
      },
    };
  }

  const firstImpact = impacts[0];
  const remediation = firstImpact
    ? `Step "${firstImpact.targetStepId}" fails under ${firstImpact.axis} carryover from step "${firstImpact.sourceStepId}" (${firstImpact.reason}) Add cooling/relaxation/venting dwell, release fixture before mating, increase nominal clearance, or reorder process steps.`
    : 'Resolve downstream step clearance or constraint failure under propagated residual states.';

  return {
    report,
    check: {
      ruleId: 'state_carryover',
      status: 'FAIL',
      verdict: 'FAIL',
      summary: `State carryover caused ${impacts.length} downstream failure(s) (${flippedCount} verdict flip(s) from reset-PASS to carryover-FAIL).`,
      remediation,
      details,
      evidence: {
        stepCount: sequence.steps.length,
        declaredAxes,
        flippedCount,
        stepSummaries,
        impacts,
      },
    },
  };
}

// ---- Precomputed Evidence Validator (Backward-Compatible Core API) ----

/**
 * Validates assembly design rules deterministically from precomputed evidence,
 * reporting PASS / FAIL / UNKNOWN (verdict: PASS / FAIL / UNVERIFIED) per rule
 * with structured quantitative evidence and actionable remediation sentences.
 */
export function validateDesignRules(input: DesignRulesInput): DesignRulesReport {
  if (!input || typeof input !== 'object') {
    throw new RangeError('design rules input must be an object');
  }

  const checks: DesignRuleCheckResult[] = [
    checkAssemblySequence(input.assemblySequence),
    checkInterlock(input.interlock),
    checkConstraintCompleteness(input.constraints),
    checkOverConstraint(input.constraints),
    checkToleranceInterference(input.tolerances),
    checkFastenerAccessibility(input.fasteners),
  ];

  let stepCarryover: StateCarryoverEvaluationReport | undefined;
  if (input.processSequence !== undefined) {
    const carryoverEval = evaluateProcessStateCarryover(input.processSequence);
    checks.push(carryoverEval.check);
    stepCarryover = carryoverEval.report;
  }

  let passCount = 0;
  let failCount = 0;
  let unknownCount = 0;
  for (const c of checks) {
    if (c.status === 'PASS') passCount += 1;
    else if (c.status === 'FAIL') failCount += 1;
    else unknownCount += 1;
  }

  const overallStatus: DesignRuleStatus =
    failCount > 0 ? 'FAIL' : unknownCount > 0 ? 'UNKNOWN' : 'PASS';

  return {
    overallStatus,
    overallVerdict: toVerdict(overallStatus),
    passCount,
    failCount,
    unknownCount,
    unverifiedCount: unknownCount,
    checks,
    ...(stepCarryover ? { stepCarryover } : {}),
  };
}

// ---- Geometric Helpers for Full B-Rep Assembly Design-Rules Evaluation ----

function extractInterlockedPairs(plan: ExplodedAssemblyPlan): Array<readonly [string, string]> {
  if (plan.interlockedIds.length === 0) return [];
  const trapped = new Set<string>([...plan.interlockedIds, plan.baseComponentId]);
  const pairSet = new Map<string, readonly [string, string]>();

  const dirLabels = Object.keys(plan.blockingGraph);
  // First collect mutual blocking pairs across the trapped subgraph (A blocks B in some direction AND B blocks A in some direction)
  const blocks = new Map<string, Set<string>>();
  for (const id of trapped) blocks.set(id, new Set<string>());
  for (const lbl of dirLabels) {
    const map = plan.blockingGraph[lbl] ?? {};
    for (const partId of trapped) {
      for (const blockerId of map[partId] ?? []) {
        if (trapped.has(blockerId) && blockerId !== partId) {
          blocks.get(partId)!.add(blockerId);
        }
      }
    }
  }

  for (const a of plan.interlockedIds) {
    for (const b of blocks.get(a) ?? []) {
      if (blocks.get(b)?.has(a)) {
        const key = canonicalPairKey(a, b);
        if (!pairSet.has(key)) pairSet.set(key, a < b ? [a, b] : [b, a]);
      }
    }
  }

  // If a trapped part is blocked by distinct parts in opposing directions (cage trap) without a 2-cycle,
  // record each trapped part paired with its primary remaining blocker so interlock evidence is never empty.
  if (pairSet.size === 0) {
    for (const a of plan.interlockedIds) {
      const blockers = [...(blocks.get(a) ?? [])].sort();
      for (const b of blockers) {
        const key = canonicalPairKey(a, b);
        if (!pairSet.has(key)) pairSet.set(key, a < b ? [a, b] : [b, a]);
      }
    }
  }

  return [...pairSet.values()];
}

function buildOrthonormalBasis(d: Point): readonly [Point, Point] {
  const ref: Point = Math.abs(d[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const rawU = cross(ref, d);
  const uLen = len(rawU);
  const u = scale(rawU, 1 / uLen);
  const v = cross(d, u);
  return [u, v];
}

function evaluateFastenerAccessSpecs(
  specs: readonly FastenerToolAccessSpec[],
  bvhsById: ReadonlyMap<string, TriangleBvh>,
): FastenerAccessEvidence[] {
  const results: FastenerAccessEvidence[] = [];
  for (const spec of specs) {
    const origin = assertFiniteVec3(spec.origin, `fastener "${spec.fastenerId}".origin`);
    const dir = normalizeDirection(spec.accessDirection, `fastener "${spec.fastenerId}".accessDirection`);
    const toolRadiusMm = spec.toolRadiusMm ?? 3.0;
    const requiredClearanceMm = spec.requiredClearanceMm ?? 50.0;
    if (!Number.isFinite(toolRadiusMm) || toolRadiusMm < 0) {
      throw new RangeError(`fastener "${spec.fastenerId}".toolRadiusMm must be a non-negative finite number`);
    }
    if (!Number.isFinite(requiredClearanceMm) || requiredClearanceMm <= 0) {
      throw new RangeError(`fastener "${spec.fastenerId}".requiredClearanceMm must be a positive finite number`);
    }

    const ignored = new Set<string>([spec.fastenerId, ...(spec.ignorePartIds ?? [])]);
    const probeOrigins: Point[] = [origin];
    if (toolRadiusMm > 1e-6) {
      const [u, v] = buildOrthonormalBasis(dir);
      for (let k = 0; k < 8; k++) {
        const theta = (k * Math.PI) / 4;
        const c = Math.cos(theta) * toolRadiusMm;
        const s = Math.sin(theta) * toolRadiusMm;
        probeOrigins.push([
          origin[0] + c * u[0] + s * v[0],
          origin[1] + c * u[1] + s * v[1],
          origin[2] + c * u[2] + s * v[2],
        ]);
      }
      for (let k = 0; k < 4; k++) {
        const theta = (k * Math.PI) / 2;
        const c = Math.cos(theta) * toolRadiusMm * 0.5;
        const s = Math.sin(theta) * toolRadiusMm * 0.5;
        probeOrigins.push([
          origin[0] + c * u[0] + s * v[0],
          origin[1] + c * u[1] + s * v[1],
          origin[2] + c * u[2] + s * v[2],
        ]);
      }
    }

    const startEps = 0.05;
    let closestBlocker: string | undefined;
    let closestDist = Infinity;

    for (const [compId, bvh] of bvhsById) {
      if (ignored.has(compId)) continue;
      for (const p of probeOrigins) {
        const t = rayHit(bvh, p, dir, startEps, -1);
        if (Number.isFinite(t) && t <= requiredClearanceMm && t < closestDist) {
          closestDist = t;
          closestBlocker = compId;
        }
      }
    }

    if (closestBlocker !== undefined) {
      results.push({
        fastenerId: spec.fastenerId,
        accessible: false,
        blockerPartId: closestBlocker,
        hitDistanceMm: round4(closestDist),
        requiredClearanceMm,
        accessDirection: [round4(dir[0]), round4(dir[1]), round4(dir[2])],
      });
    } else {
      results.push({
        fastenerId: spec.fastenerId,
        accessible: true,
        requiredClearanceMm,
        accessDirection: [round4(dir[0]), round4(dir[1]), round4(dir[2])],
      });
    }
  }
  return results;
}

/**
 * Full deterministic B-Rep assembly design-rules validator (#4841):
 * Integrates DBG disassembly & interlock (`planExplodedAssembly`), all-pairs BVH clearance
 * (`analyzeAssemblyClearanceMatrix`), worst-case tolerance stackup (`analyzeToleranceStackUp1D`),
 * cylindrical tool-access cone raycasting, constraint/DOF completeness & over-constraint checks,
 * and sequential multi-step state carryover evaluation.
 */
export function evaluateAssemblyDesignRules(
  input: AssemblyDesignRulesInput,
): AssemblyDesignRulesReport {
  if (!input || typeof input !== 'object' || !Array.isArray(input.components)) {
    throw new RangeError('evaluateAssemblyDesignRules requires an input object with a components array');
  }
  if (
    input.defaultToleranceStackMm !== undefined
    && (!Number.isFinite(input.defaultToleranceStackMm) || input.defaultToleranceStackMm < 0)
  ) {
    throw new RangeError('defaultToleranceStackMm must be a non-negative finite number');
  }

  const componentIds = input.components.map((c) => c.id);
  let disassemblyPlan: ExplodedAssemblyPlan | null = null;
  let clearanceMatrix: AssemblyClearanceMatrixReport | null = null;

  let assemblySequence: AssemblySequenceEvidence | undefined;
  let interlock: InterlockEvidence | undefined;

  if (input.components.length >= 2) {
    const baseFromGrounded = input.disassemblyOptions?.baseComponentId
      ?? input.components.find((c) => c.grounded)?.id;
    disassemblyPlan = planExplodedAssembly(input.components, {
      ...input.disassemblyOptions,
      ...(baseFromGrounded ? { baseComponentId: baseFromGrounded } : {}),
    });
    assemblySequence = {
      hasOrder: disassemblyPlan.fullyDisassemblable,
      blockedPartIds: disassemblyPlan.interlockedIds,
      baseComponentId: disassemblyPlan.baseComponentId,
      assemblyOrder: disassemblyPlan.assemblyOrder,
      stepDirections: disassemblyPlan.disassemblySteps.map((s) => ({
        componentId: s.componentId,
        directionLabel: s.directionLabel,
        direction: [round4(s.direction[0]), round4(s.direction[1]), round4(s.direction[2])],
      })),
    };
    const interlockedPairs = extractInterlockedPairs(disassemblyPlan);
    interlock = {
      interlockedPairs,
      interlockedPartIds: disassemblyPlan.interlockedIds,
      candidateDirectionsCount: Object.keys(disassemblyPlan.blockingGraph).length,
    };

    clearanceMatrix = analyzeAssemblyClearanceMatrix(input.components, input.clearanceOptions);
  } else if (input.components.length === 1) {
    assemblySequence = {
      hasOrder: true,
      blockedPartIds: [],
      baseComponentId: input.components[0].id,
      assemblyOrder: [input.components[0].id],
      stepDirections: [],
    };
    interlock = {
      interlockedPairs: [],
      interlockedPartIds: [],
      candidateDirectionsCount: 6,
    };
  }

  // Build nominal clearance lookup map from BVH clearance matrix
  const nominalClearanceByPair = new Map<string, number>();
  const statusByPair = new Map<string, 'clash' | 'touch' | 'clearance-violation' | 'clear'>();
  if (clearanceMatrix) {
    for (const pair of clearanceMatrix.pairs) {
      const key = canonicalPairKey(pair.idA, pair.idB);
      nominalClearanceByPair.set(key, pair.volumetricOverlap ? -1e-3 : pair.distanceMM);
      statusByPair.set(key, pair.status);
    }
  }

  // Resolve worst-case tolerance interference evidence
  let tolerances: ToleranceStackEvidence[] | undefined;
  if (input.tolerancePairs && input.tolerancePairs.length > 0) {
    tolerances = input.tolerancePairs.map((spec) => {
      const key = canonicalPairKey(spec.pair[0], spec.pair[1]);
      const measuredNom = nominalClearanceByPair.get(key);
      const nominalClearanceMm = spec.nominalClearanceMm ?? measuredNom;
      if (nominalClearanceMm === undefined || !Number.isFinite(nominalClearanceMm)) {
        throw new RangeError(
          `tolerance pair ${spec.pair[0]}<->${spec.pair[1]} has no measured or explicit nominalClearanceMm`,
        );
      }
      let worstCaseStackMm = spec.worstCaseStackMm ?? 0;
      if (spec.contributors && spec.contributors.length > 0) {
        const stack = analyzeToleranceStackUp1D(spec.contributors, { samples: 0 });
        worstCaseStackMm = stack.worstCase.halfBand;
      }
      if (!Number.isFinite(worstCaseStackMm) || worstCaseStackMm < 0) {
        throw new RangeError(
          `tolerance pair ${spec.pair[0]}<->${spec.pair[1]} worstCaseStackMm must be non-negative`,
        );
      }
      const nominalStatus = spec.nominalClearanceMm === undefined ? statusByPair.get(key) : undefined;
      return {
        pair: spec.pair,
        nominalClearanceMm,
        worstCaseStackMm,
        ...(nominalStatus ? { nominalStatus } : {}),
      };
    });
  } else if (clearanceMatrix && input.defaultToleranceStackMm !== undefined) {
    tolerances = clearanceMatrix.pairs.map((p) => ({
      pair: [p.idA, p.idB] as const,
      nominalClearanceMm: p.volumetricOverlap ? -1e-3 : p.distanceMM,
      worstCaseStackMm: input.defaultToleranceStackMm!,
      nominalStatus: p.status,
    }));
  } else if (clearanceMatrix && clearanceMatrix.clashes.length > 0) {
    // Even without declared tolerance bands, volumetric nominal clashes are immediate FAIL!
    tolerances = clearanceMatrix.clashes.map((p) => ({
      pair: [p.idA, p.idB] as const,
      nominalClearanceMm: -1e-3,
      worstCaseStackMm: 0,
      nominalStatus: 'clash' as const,
    }));
  }

  // Evaluate fastener/tool accessibility via world-transformed BVH rays
  let fasteners: FastenerAccessEvidence[] | undefined;
  if (input.fasteners !== undefined || input.fastenerEvidence !== undefined) {
    const combined: FastenerAccessEvidence[] = [];
    if (input.fasteners && input.fasteners.length > 0) {
      const bvhsById = new Map<string, TriangleBvh>();
      for (const comp of input.components) {
        const mesh = tessellateBrep(comp.brep);
        const worldPos = transformPositions(mesh.positions, comp.transform);
        bvhsById.set(comp.id, triangleBvh(worldPos, mesh.indices));
      }
      combined.push(...evaluateFastenerAccessSpecs(input.fasteners, bvhsById));
    }
    if (input.fastenerEvidence && input.fastenerEvidence.length > 0) {
      combined.push(...input.fastenerEvidence);
    }
    fasteners = combined;
  }

  // Evaluate core 6 rules + optional state carryover (sharing nominal clearances!)
  const checks: DesignRuleCheckResult[] = [
    checkAssemblySequence(assemblySequence),
    checkInterlock(interlock),
    checkConstraintCompleteness(input.constraints),
    checkOverConstraint(input.constraints),
    checkToleranceInterference(tolerances),
    checkFastenerAccessibility(fasteners),
  ];

  let stepCarryover: StateCarryoverEvaluationReport | undefined;
  if (input.processSequence !== undefined) {
    const carryoverEval = evaluateProcessStateCarryover(
      input.processSequence,
      nominalClearanceByPair,
    );
    checks.push(carryoverEval.check);
    stepCarryover = carryoverEval.report;
  }

  let passCount = 0;
  let failCount = 0;
  let unknownCount = 0;
  for (const c of checks) {
    if (c.status === 'PASS') passCount += 1;
    else if (c.status === 'FAIL') failCount += 1;
    else unknownCount += 1;
  }

  const overallStatus: DesignRuleStatus =
    failCount > 0 ? 'FAIL' : unknownCount > 0 ? 'UNKNOWN' : 'PASS';

  return {
    overallStatus,
    overallVerdict: toVerdict(overallStatus),
    passCount,
    failCount,
    unknownCount,
    unverifiedCount: unknownCount,
    checks,
    ...(stepCarryover ? { stepCarryover } : {}),
    componentIds,
    disassemblyPlan,
    clearanceMatrix,
  };
}
