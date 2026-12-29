/**
 * Mesh Convergence Sweep & Discretization Error Evidence for 3D Structural FEA & Thermal Conduction (#3729).
 *
 * Pure TypeScript, zero external dependencies:
 * - Evaluates baseline + refined mesh resolutions (2-level direct comparison or 3-level with
 *   Richardson extrapolation & Roache Grid Convergence Index).
 * - Reports per-resolution results, exact relative % deltas, explicit unconverged status & warnings
 *   when sensitivity exceeds the threshold (default 5%), and recommended finer mesh resolution.
 */
import type { Brep } from '@barocss/cad';
import {
  selectFeaNodesOnPlane,
  solveStructuralFea3D,
  voxelizeBrepToHexFeaMesh,
  type FeaMaterialId,
  type FeaMaterialSpec,
  type FeaMesh3D,
  type FeaNodalLoad,
  type FeaSolveResult,
  type FeaVec3,
} from './structural-fea.js';
import {
  solveThermalConduction3D,
  type ThermalBoundaryFace,
  type ThermalFaceBoundaryCondition,
  type ThermalHeatSourceBox,
  type ThermalMaterialId,
  type ThermalMaterialSpec,
  type ThermalConductionResult,
  type ThermalVec3,
} from './thermal-cfd.js';

export const DEFAULT_MESH_CONVERGENCE_THRESHOLD_PCT = 5;
export const DEFAULT_FEA_REFINEMENT_FACTOR = 0.7;
export const DEFAULT_THERMAL_REFINEMENT_FACTOR = 1.5;
export const MAX_THERMAL_CONVERGENCE_AXIS = 32;

export type MeshConvergenceStatus = 'converged' | 'unconverged' | 'solver_unconverged';

export interface RichardsonExtrapolationEstimate {
  /** True when f1 -> f2 -> f3 moved monotonically with shrinking step size. */
  readonly monotone: boolean;
  /** Observed order of convergence `p` (null if non-monotone or degenerate). */
  readonly observedOrder: number | null;
  /** Continuum (h -> 0) extrapolated estimate (null if non-monotone). */
  readonly extrapolatedValue: number | null;
  /** Roache Grid Convergence Index (Fs = 1.25) on the finest grid in % (null if non-monotone). */
  readonly gciFinePct: number | null;
}

export interface FeaConvergenceLevelResult {
  readonly level: number;
  readonly voxelSizeMM: number;
  readonly elementCount: number;
  readonly nodeCount: number;
  readonly dofCount: number;
  readonly converged: boolean;
  readonly iterations: number;
  readonly relativeResidual: number;
  readonly maxVonMisesMPa: number;
  readonly minSafetyFactor: number;
  readonly maxDisplacementMM: number;
  readonly strainEnergyNMM: number;
}

export interface FeaMeshConvergenceReport {
  readonly status: MeshConvergenceStatus;
  readonly meshConverged: boolean;
  readonly thresholdPct: number;
  readonly refinementFactor: number;
  readonly levels: readonly FeaConvergenceLevelResult[];
  readonly maxVonMisesDeltaPct: number;
  readonly minSafetyFactorDeltaPct: number;
  readonly maxDisplacementDeltaPct: number;
  readonly maxDeltaPct: number;
  readonly recommendedVoxelSizeMM: number | null;
  readonly warnings: readonly string[];
  readonly richardson?: {
    readonly maxVonMisesMPa: RichardsonExtrapolationEstimate;
    readonly minSafetyFactor: RichardsonExtrapolationEstimate;
    readonly maxDisplacementMM: RichardsonExtrapolationEstimate;
  };
}

export interface ThermalConvergenceLevelResult {
  readonly level: number;
  readonly resolution: readonly [number, number, number];
  readonly cellCount: number;
  readonly converged: boolean;
  readonly iterations: number;
  readonly maxResidualC: number;
  readonly minTempC: number;
  readonly maxTempC: number;
  readonly meanTempC: number;
  readonly deltaTempC: number;
  readonly maxHeatFluxWPerM2: number;
}

export interface ThermalMeshConvergenceReport {
  readonly status: MeshConvergenceStatus;
  readonly meshConverged: boolean;
  readonly thresholdPct: number;
  readonly refinementFactor: number;
  readonly levels: readonly ThermalConvergenceLevelResult[];
  readonly maxTempDeltaPct: number;
  readonly deltaTempDeltaPct: number;
  readonly maxHeatFluxDeltaPct: number;
  readonly maxDeltaPct: number;
  readonly recommendedResolution: readonly [number, number, number] | null;
  readonly warnings: readonly string[];
  readonly richardson?: {
    readonly maxTempC: RichardsonExtrapolationEstimate;
    readonly deltaTempC: RichardsonExtrapolationEstimate;
  };
}

export interface FeaMeshConvergenceSweepInput {
  readonly brep: Brep;
  readonly material: FeaMaterialId | FeaMaterialSpec;
  readonly baselineVoxelSizeMM: number;
  readonly fixedFaceNormal: FeaVec3;
  readonly fixedPlaneOriginOf: (boundsMM: readonly [FeaVec3, FeaVec3]) => FeaVec3;
  readonly loadFaceNormal: FeaVec3;
  readonly loadPlaneOriginOf: (boundsMM: readonly [FeaVec3, FeaVec3]) => FeaVec3;
  readonly loadForceN: FeaVec3;
  readonly gravityMPerS2?: FeaVec3;
  readonly baselineSolve?: {
    readonly elementCount: number;
    readonly nodeCount: number;
    readonly solved: FeaSolveResult;
    /** Optional achieved minimum voxel spacing (mm) if baseline was auto-refined for thin walls or holes. */
    readonly effectiveVoxelSizeMM?: number;
  };
  readonly convergenceThresholdPct?: number;
  readonly refinementFactor?: number;
  readonly levels?: 2 | 3;
}

export interface ThermalMeshConvergenceSweepInput {
  readonly boundsMM: readonly [ThermalVec3, ThermalVec3];
  readonly material: ThermalMaterialId | ThermalMaterialSpec;
  readonly baselineResolution: readonly [number, number, number];
  readonly boundaries: Readonly<Partial<Record<ThermalBoundaryFace, ThermalFaceBoundaryCondition>>>;
  readonly mode?: 'steady' | 'transient';
  readonly volumetricHeatWPerM3?: number;
  readonly heatSources?: readonly ThermalHeatSourceBox[];
  readonly initialTempC?: number;
  readonly durationSec?: number;
  readonly baselineSolve?: ThermalConductionResult;
  readonly convergenceThresholdPct?: number;
  readonly refinementFactor?: number;
  readonly levels?: 2 | 3;
}

function roundTo(value: number, digits: number): number {
  if (!Number.isFinite(value)) return value;
  const f = 10 ** digits;
  const r = Math.round(value * f) / f;
  return r === 0 ? 0 : r;
}

function assertConvergenceThresholdPct(thresholdPct: number, name = 'thresholdPct'): void {
  if (typeof thresholdPct !== 'number' || !Number.isFinite(thresholdPct) || thresholdPct <= 0 || thresholdPct > 100) {
    throw new RangeError(`${name} must be a finite number in (0, 100], got ${String(thresholdPct)}`);
  }
}

function assertFeaRefinementFactor(refinementFactor: number): void {
  if (typeof refinementFactor !== 'number' || !Number.isFinite(refinementFactor) || refinementFactor < 0.35 || refinementFactor > 0.95) {
    throw new RangeError(`refinementFactor for FEA must be a finite number in [0.35, 0.95], got ${String(refinementFactor)}`);
  }
}

function assertThermalRefinementFactor(refinementFactor: number): void {
  if (typeof refinementFactor !== 'number' || !Number.isFinite(refinementFactor) || refinementFactor < 1.1 || refinementFactor > 3.0) {
    throw new RangeError(`refinementFactor for thermal must be a finite number in [1.1, 3.0], got ${String(refinementFactor)}`);
  }
}

function assertConvergenceLevelCount(levelCount: unknown): asserts levelCount is 2 | 3 {
  if (levelCount !== 2 && levelCount !== 3) {
    throw new RangeError(`levels must be 2 or 3, got ${String(levelCount)}`);
  }
}

function assertPositiveFiniteVoxelSizeMM(voxelSizeMM: number, name = 'baselineVoxelSizeMM'): void {
  if (typeof voxelSizeMM !== 'number' || !Number.isFinite(voxelSizeMM) || voxelSizeMM <= 0) {
    throw new RangeError(`${name} must be a finite positive number, got ${String(voxelSizeMM)}`);
  }
}

function assertThermalResolutionTuple(
  res: readonly [number, number, number],
  name = 'baselineResolution',
): void {
  if (
    !Array.isArray(res)
    || res.length !== 3
    || !res.every(n => typeof n === 'number' && Number.isInteger(n) && n >= 2 && n <= MAX_THERMAL_CONVERGENCE_AXIS)
  ) {
    throw new RangeError(
      `${name} must be a 3-tuple of integers in [2, ${MAX_THERMAL_CONVERGENCE_AXIS}], got ${JSON.stringify(res)}`,
    );
  }
}

function computeFeaPlaneSelectionToleranceMM(
  voxelSpacingMM: readonly [number, number, number],
  targetVoxelSizeMM: number,
  normal: FeaVec3,
): number {
  const nLen = Math.hypot(normal[0], normal[1], normal[2]);
  const normalSpacing = nLen > 1e-12
    ? Math.hypot(
        (normal[0] / nLen) * voxelSpacingMM[0],
        (normal[1] / nLen) * voxelSpacingMM[1],
        (normal[2] / nLen) * voxelSpacingMM[2],
      )
    : Math.min(voxelSpacingMM[0], voxelSpacingMM[1], voxelSpacingMM[2]);
  // Strictly sub-voxel (< 0.5 * spacing) down to the 0.15 mm refinement floor so interior node layers are never selected.
  const effectiveSpacing = Math.min(targetVoxelSizeMM, normalSpacing);
  return Math.max(1e-6, effectiveSpacing * 0.45);
}

const HEX8_LOCAL_FACES: readonly (readonly [number, number, number, number])[] = Object.freeze([
  Object.freeze([0, 1, 2, 3] as const),
  Object.freeze([4, 5, 6, 7] as const),
  Object.freeze([0, 1, 5, 4] as const),
  Object.freeze([2, 3, 7, 6] as const),
  Object.freeze([0, 3, 7, 4] as const),
  Object.freeze([1, 2, 6, 5] as const),
]);

/**
 * Distributes a total surface force vector consistently across selected surface nodes using
 * exact Hex8 tributary face-area weighting (`∫ N_i t dΓ`: interior=4, edge=2, corner=1 on uniform
 * Hex8 faces), eliminating artificial corner-node traction singularities during mesh refinement.
 * Falls back to uniform nodal distribution for non-Hex8 elements or if no complete Hex8 face lies
 * within `surfaceNodes`.
 */
export function distributeConsistentSurfaceLoad(
  mesh: FeaMesh3D,
  surfaceNodes: readonly number[],
  totalForceN: FeaVec3,
): readonly FeaNodalLoad[] {
  if (surfaceNodes.length === 0) return [];
  const nodeSet = new Set<number>(surfaceNodes);
  const weights = new Map<number, number>();
  let totalWeight = 0;

  if (mesh.elementKind === 'hex8') {
    for (let e = 0; e < mesh.elementCount; e++) {
      const off = e * 8;
      for (const f of HEX8_LOCAL_FACES) {
        const n0 = mesh.elements[off + f[0]];
        const n1 = mesh.elements[off + f[1]];
        const n2 = mesh.elements[off + f[2]];
        const n3 = mesh.elements[off + f[3]];
        if (nodeSet.has(n0) && nodeSet.has(n1) && nodeSet.has(n2) && nodeSet.has(n3)) {
          weights.set(n0, (weights.get(n0) ?? 0) + 1);
          weights.set(n1, (weights.get(n1) ?? 0) + 1);
          weights.set(n2, (weights.get(n2) ?? 0) + 1);
          weights.set(n3, (weights.get(n3) ?? 0) + 1);
          totalWeight += 4;
        }
      }
    }
  }

  if (totalWeight > 0) {
    const out: FeaNodalLoad[] = [];
    for (const [nodeIndex, w] of weights.entries()) {
      const frac = w / totalWeight;
      out.push({
        nodeIndex,
        forceN: [totalForceN[0] * frac, totalForceN[1] * frac, totalForceN[2] * frac],
      });
    }
    return out;
  }

  const perNode: FeaVec3 = [
    totalForceN[0] / surfaceNodes.length,
    totalForceN[1] / surfaceNodes.length,
    totalForceN[2] / surfaceNodes.length,
  ];
  return surfaceNodes.map(nodeIndex => ({ nodeIndex, forceN: perNode }));
}

/**
 * Computes symmetric relative percentage change between coarse and fine scalar quantities.
 * Returns `0` when both values are negligibly small (`<= 1e-12`).
 */
export function computeRelativeDeltaPct(coarse: number, fine: number): number {
  if (!Number.isFinite(coarse) || !Number.isFinite(fine)) {
    return 100;
  }
  const scale = Math.max(Math.abs(fine), Math.abs(coarse));
  if (scale <= 1e-12) return 0;
  return roundTo((Math.abs(fine - coarse) / scale) * 100, 4);
}

/**
 * 3-level Richardson extrapolation and Roache Grid Convergence Index (GCI, Fs = 1.25)
 * for non-uniform or uniform grid spacing `h1 > h2 > h3` with scalar responses `f1, f2, f3`.
 * Returns `monotone: false` with null estimates if data is oscillatory or diverging (never fabricates).
 */
export function computeRichardsonExtrapolation(
  h1: number,
  h2: number,
  h3: number,
  f1: number,
  f2: number,
  f3: number,
): RichardsonExtrapolationEstimate {
  if (
    !Number.isFinite(h1) || !Number.isFinite(h2) || !Number.isFinite(h3)
    || !(h1 > h2 && h2 > h3 && h3 > 0)
    || !Number.isFinite(f1) || !Number.isFinite(f2) || !Number.isFinite(f3)
  ) {
    return Object.freeze({ monotone: false, observedOrder: null, extrapolatedValue: null, gciFinePct: null });
  }

  const e12 = f2 - f1;
  const e23 = f3 - f2;
  const scale = Math.max(Math.abs(f3), Math.abs(f2), Math.abs(f1), 1e-12);

  // Exact/machine-precision convergence: zero discretization error!
  if (Math.abs(e23) <= 1e-10 * scale && Math.abs(e12) <= 1e-10 * scale) {
    return Object.freeze({
      monotone: true,
      observedOrder: null,
      extrapolatedValue: roundTo(f3, 6),
      gciFinePct: 0,
    });
  }

  // Require strictly monotone convergence (same sign and shrinking step magnitude).
  if (e12 * e23 <= 0 || Math.abs(e23) >= Math.abs(e12) || Math.abs(e23) <= 1e-14 * scale) {
    return Object.freeze({ monotone: false, observedOrder: null, extrapolatedValue: null, gciFinePct: null });
  }

  const r12 = h1 / h2;
  const r23 = h2 / h3;
  const targetRatio = Math.abs(e12 / e23);

  let p: number;
  if (Math.abs(r12 - r23) <= 1e-6) {
    p = Math.log(targetRatio) / Math.log(r23);
  } else {
    // Generalized non-uniform spacing equation: targetRatio = ((r12^p - 1) / (r23^p - 1)) * r23^p
    // Strictly increasing in p > 0 with infimum ln(r12) / ln(r23) as p -> 0+.
    const minAsymptoticRatio = Math.log(r12) / Math.log(r23);
    if (!Number.isFinite(minAsymptoticRatio) || targetRatio <= minAsymptoticRatio * (1 + 1e-9)) {
      return Object.freeze({ monotone: false, observedOrder: null, extrapolatedValue: null, gciFinePct: null });
    }
    const evalRatio = (order: number): number => {
      const num = (r12 ** order - 1) * (r23 ** order);
      const den = r23 ** order - 1;
      return den > 1e-15 ? num / den : Number.POSITIVE_INFINITY;
    };
    let lo = 1e-4;
    let hi = 10.0;
    if (evalRatio(lo) >= targetRatio || evalRatio(hi) < targetRatio) {
      return Object.freeze({ monotone: false, observedOrder: null, extrapolatedValue: null, gciFinePct: null });
    }
    for (let iter = 0; iter < 48; iter++) {
      const mid = 0.5 * (lo + hi);
      if (evalRatio(mid) < targetRatio) lo = mid;
      else hi = mid;
    }
    p = 0.5 * (lo + hi);
  }

  if (!Number.isFinite(p) || p <= 0) {
    return Object.freeze({ monotone: false, observedOrder: null, extrapolatedValue: null, gciFinePct: null });
  }

  const clampedP = Math.max(0.5, Math.min(4.0, p));
  const denom = r23 ** clampedP - 1;
  if (!Number.isFinite(denom) || denom <= 1e-9) {
    return Object.freeze({ monotone: false, observedOrder: null, extrapolatedValue: null, gciFinePct: null });
  }

  const extrapolatedValue = f3 + e23 / denom;
  const relFine = Math.abs(e23) / Math.max(Math.abs(f3), 1e-12);
  const gciFinePct = (1.25 * relFine / denom) * 100;

  return Object.freeze({
    monotone: true,
    observedOrder: roundTo(p, 4),
    extrapolatedValue: roundTo(extrapolatedValue, 6),
    gciFinePct: roundTo(gciFinePct, 4),
  });
}

/**
 * Builds a structured FEA mesh convergence report from pre-solved resolution levels.
 */
export function buildFeaMeshConvergenceReport(
  levels: readonly FeaConvergenceLevelResult[],
  options: {
    readonly thresholdPct?: number;
    readonly refinementFactor?: number;
  } = {},
): FeaMeshConvergenceReport {
  const thresholdPct = options.thresholdPct ?? DEFAULT_MESH_CONVERGENCE_THRESHOLD_PCT;
  const refinementFactor = options.refinementFactor ?? DEFAULT_FEA_REFINEMENT_FACTOR;
  assertConvergenceThresholdPct(thresholdPct, 'thresholdPct');
  assertFeaRefinementFactor(refinementFactor);
  if (!Array.isArray(levels) || levels.length < 2) {
    throw new RangeError('FEA mesh convergence requires at least 2 resolution levels');
  }
  for (let i = 0; i < levels.length; i++) {
    assertPositiveFiniteVoxelSizeMM(levels[i].voxelSizeMM, `levels[${i}].voxelSizeMM`);
    if (i > 0 && !(levels[i].voxelSizeMM < levels[i - 1].voxelSizeMM)) {
      throw new RangeError(
        `FEA mesh convergence levels must strictly refine (levels[${i}].voxelSizeMM=${levels[i].voxelSizeMM} must be < levels[${i - 1}].voxelSizeMM=${levels[i - 1].voxelSizeMM})`,
      );
    }
  }

  const base = levels[0];
  const prev = levels[levels.length - 2];
  const fine = levels[levels.length - 1];
  const allSolverConverged = levels.every(l => l.converged);
  const allMetricsFinite = levels.every(
    l => Number.isFinite(l.maxVonMisesMPa)
      && Number.isFinite(l.maxDisplacementMM)
      && !Number.isNaN(l.minSafetyFactor)
      && l.minSafetyFactor !== Number.NEGATIVE_INFINITY
      && (Number.isFinite(l.minSafetyFactor) || l.maxVonMisesMPa === 0),
  );
  const safetyFactorDeltaPct = (a: FeaConvergenceLevelResult, b: FeaConvergenceLevelResult): number => {
    if (
      a.maxVonMisesMPa === 0
      && b.maxVonMisesMPa === 0
      && a.minSafetyFactor === Number.POSITIVE_INFINITY
      && b.minSafetyFactor === Number.POSITIVE_INFINITY
    ) {
      return 0;
    }
    return computeRelativeDeltaPct(a.minSafetyFactor, b.minSafetyFactor);
  };

  const maxVonMisesDeltaPct = computeRelativeDeltaPct(prev.maxVonMisesMPa, fine.maxVonMisesMPa);
  const minSafetyFactorDeltaPct = safetyFactorDeltaPct(prev, fine);
  const maxDisplacementDeltaPct = computeRelativeDeltaPct(prev.maxDisplacementMM, fine.maxDisplacementMM);
  const finestPairDeltaPct = Math.max(maxVonMisesDeltaPct, minSafetyFactorDeltaPct, maxDisplacementDeltaPct);

  // For 3+ levels, also verify baseline-to-finest drift so a coarse baseline cannot be falsely certified
  // as converged when only the two finest levels agreed with each other.
  const baselineDriftPct = levels.length >= 3
    ? Math.max(
        computeRelativeDeltaPct(base.maxVonMisesMPa, fine.maxVonMisesMPa),
        safetyFactorDeltaPct(base, fine),
        computeRelativeDeltaPct(base.maxDisplacementMM, fine.maxDisplacementMM),
      )
    : finestPairDeltaPct;
  const maxDeltaPct = roundTo(Math.max(finestPairDeltaPct, baselineDriftPct), 4);

  let status: MeshConvergenceStatus;
  if (!allSolverConverged || !allMetricsFinite) {
    status = 'solver_unconverged';
  } else if (maxDeltaPct <= thresholdPct) {
    status = 'converged';
  } else {
    status = 'unconverged';
  }

  const meshConverged = status === 'converged';
  const baselineDriftedOnly = status === 'unconverged' && finestPairDeltaPct <= thresholdPct && baselineDriftPct > thresholdPct;
  const recommendedVoxelSizeMM = meshConverged
    ? null
    : baselineDriftedOnly
      ? roundTo(fine.voxelSizeMM, 3)
      : roundTo(Math.min(fine.voxelSizeMM, Math.max(0.15, fine.voxelSizeMM * refinementFactor)), 3);

  const warnings: string[] = [];
  if (status === 'solver_unconverged') {
    warnings.push(
      `PCG solver did not converge at one or more mesh refinement levels; FEA Factor of Safety cannot be certified (try refining or checking boundary constraints; recommended voxelSizeMM <= ${recommendedVoxelSizeMM} mm).`,
    );
  } else if (baselineDriftedOnly) {
    warnings.push(
      `Baseline voxelSizeMM (${base.voxelSizeMM} mm) drifted ${roundTo(baselineDriftPct, 2)}% from the finest solved mesh (${fine.voxelSizeMM} mm), exceeding the ${thresholdPct}% threshold. `
      + `FoS verdict marked UNCONVERGED — re-run baseline at voxelSizeMM <= ${recommendedVoxelSizeMM} mm.`,
    );
  } else if (status === 'unconverged') {
    warnings.push(
      `Mesh discretization error exceeds ${thresholdPct}% threshold between ${prev.voxelSizeMM} mm and ${fine.voxelSizeMM} mm voxels `
      + `(von Mises delta=${maxVonMisesDeltaPct}%, FoS delta=${minSafetyFactorDeltaPct}%, displacement delta=${maxDisplacementDeltaPct}%). `
      + `FoS verdict marked UNCONVERGED — re-run with finer voxelSizeMM <= ${recommendedVoxelSizeMM} mm.`,
    );
  }

  let richardson: FeaMeshConvergenceReport['richardson'];
  if (levels.length >= 3) {
    const l1 = levels[levels.length - 3];
    const l2 = levels[levels.length - 2];
    const l3 = levels[levels.length - 1];
    richardson = Object.freeze({
      maxVonMisesMPa: computeRichardsonExtrapolation(l1.voxelSizeMM, l2.voxelSizeMM, l3.voxelSizeMM, l1.maxVonMisesMPa, l2.maxVonMisesMPa, l3.maxVonMisesMPa),
      minSafetyFactor: computeRichardsonExtrapolation(l1.voxelSizeMM, l2.voxelSizeMM, l3.voxelSizeMM, l1.minSafetyFactor, l2.minSafetyFactor, l3.minSafetyFactor),
      maxDisplacementMM: computeRichardsonExtrapolation(l1.voxelSizeMM, l2.voxelSizeMM, l3.voxelSizeMM, l1.maxDisplacementMM, l2.maxDisplacementMM, l3.maxDisplacementMM),
    });
  }

  return Object.freeze({
    status,
    meshConverged,
    thresholdPct: roundTo(thresholdPct, 4),
    refinementFactor: roundTo(refinementFactor, 4),
    levels: Object.freeze(levels.map(l => Object.freeze({ ...l }))),
    maxVonMisesDeltaPct,
    minSafetyFactorDeltaPct,
    maxDisplacementDeltaPct,
    maxDeltaPct,
    recommendedVoxelSizeMM,
    warnings: Object.freeze(warnings),
    ...(richardson ? { richardson } : {}),
  });
}

/**
 * Runs a 2-level or 3-level voxel refinement sweep on a B-Rep solid and produces
 * structured discretization-error evidence.
 */
export function runFeaMeshConvergenceSweep(input: FeaMeshConvergenceSweepInput): FeaMeshConvergenceReport {
  const thresholdPct = input.convergenceThresholdPct ?? DEFAULT_MESH_CONVERGENCE_THRESHOLD_PCT;
  const refinementFactor = input.refinementFactor ?? DEFAULT_FEA_REFINEMENT_FACTOR;
  const levelCount = input.levels ?? 2;

  assertConvergenceThresholdPct(thresholdPct, 'convergenceThresholdPct');
  assertFeaRefinementFactor(refinementFactor);
  assertConvergenceLevelCount(levelCount);
  assertPositiveFiniteVoxelSizeMM(input.baselineVoxelSizeMM, 'baselineVoxelSizeMM');

  // Pre-validate the full refinement schedule before running any voxelization or solve.
  const voxelSchedule: number[] = [];
  let prevH = Number.POSITIVE_INFINITY;
  for (let i = 0; i < levelCount; i++) {
    const h = i === 0
      ? input.baselineVoxelSizeMM
      : roundTo(Math.max(0.15, input.baselineVoxelSizeMM * (refinementFactor ** i)), 4);
    if (!(h < prevH) || h <= 0.1) {
      throw new RangeError(
        `baselineVoxelSizeMM (${input.baselineVoxelSizeMM} mm) is too small to refine ${levelCount} distinct levels with factor ${refinementFactor}`,
      );
    }
    prevH = h;
    voxelSchedule.push(h);
  }

  let prevElementCount = 0;
  let prevAchievedSpacingMM = Number.POSITIVE_INFINITY;

  const solveAtVoxel = (level: number, voxelSizeMM: number): FeaConvergenceLevelResult => {
    if (level === 0 && input.baselineSolve) {
      const s = input.baselineSolve.solved;
      prevElementCount = input.baselineSolve.elementCount;
      prevAchievedSpacingMM = input.baselineSolve.effectiveVoxelSizeMM ?? voxelSizeMM;
      return {
        level,
        voxelSizeMM: roundTo(voxelSizeMM, 4),
        elementCount: input.baselineSolve.elementCount,
        nodeCount: input.baselineSolve.nodeCount,
        dofCount: s.dofCount,
        converged: s.converged,
        iterations: s.iterations,
        relativeResidual: roundTo(s.relativeResidual, 10),
        maxVonMisesMPa: roundTo(s.maxVonMisesMPa, 4),
        minSafetyFactor: roundTo(s.minSafetyFactor, 4),
        maxDisplacementMM: roundTo(s.maxDisplacementMM, 6),
        strainEnergyNMM: roundTo(s.strainEnergyNMM, 6),
      };
    }

    let effectiveTargetMM = voxelSizeMM;
    let voxelized = voxelizeBrepToHexFeaMesh(input.brep, effectiveTargetMM);
    if (level > 0 && voxelized.mesh.elementCount <= prevElementCount) {
      // Previous level was auto-refined for a thin wall or small hole; step down from the
      // achieved spacing so every convergence level strictly refines the mesh (#5459).
      const achievedMin = Math.min(prevAchievedSpacingMM, ...voxelized.voxelSizeMM);
      const refinedTarget = roundTo(Math.max(0.15, achievedMin * refinementFactor), 4);
      if (refinedTarget < effectiveTargetMM) {
        effectiveTargetMM = refinedTarget;
        voxelized = voxelizeBrepToHexFeaMesh(input.brep, effectiveTargetMM);
      }
    }
    prevElementCount = voxelized.mesh.elementCount;
    prevAchievedSpacingMM = Math.min(...voxelized.voxelSizeMM);
    const mesh = voxelized.mesh;
    const fixedTolMM = computeFeaPlaneSelectionToleranceMM(voxelized.voxelSizeMM, effectiveTargetMM, input.fixedFaceNormal);
    const loadTolMM = computeFeaPlaneSelectionToleranceMM(voxelized.voxelSizeMM, effectiveTargetMM, input.loadFaceNormal);

    const fixedNodes = selectFeaNodesOnPlane(
      mesh,
      input.fixedPlaneOriginOf(voxelized.boundsMM),
      input.fixedFaceNormal,
      fixedTolMM,
    );
    if (fixedNodes.length === 0) {
      throw new Error(`No FEA mesh nodes found on fixed face at refined voxelSizeMM=${voxelSizeMM} mm`);
    }
    const loadNodes = selectFeaNodesOnPlane(
      mesh,
      input.loadPlaneOriginOf(voxelized.boundsMM),
      input.loadFaceNormal,
      loadTolMM,
    );
    const hasNonZeroForce = input.loadForceN[0] !== 0 || input.loadForceN[1] !== 0 || input.loadForceN[2] !== 0;
    const hasGravity = input.gravityMPerS2 !== undefined
      && (input.gravityMPerS2[0] !== 0 || input.gravityMPerS2[1] !== 0 || input.gravityMPerS2[2] !== 0);
    if (loadNodes.length === 0 && (hasNonZeroForce || !hasGravity)) {
      throw new Error(`No FEA mesh nodes found on load face at refined voxelSizeMM=${voxelSizeMM} mm`);
    }
    const loads = distributeConsistentSurfaceLoad(mesh, loadNodes, input.loadForceN);

    const solved = solveStructuralFea3D({
      mesh,
      material: input.material,
      constraints: fixedNodes.map(nodeIndex => ({ nodeIndex })),
      loads,
      ...(input.gravityMPerS2 ? { gravityMPerS2: input.gravityMPerS2 } : {}),
      formulation: 'sri',
    });

    return {
      level,
      voxelSizeMM: roundTo(voxelSizeMM, 4),
      elementCount: mesh.elementCount,
      nodeCount: mesh.nodeCount,
      dofCount: solved.dofCount,
      converged: solved.converged,
      iterations: solved.iterations,
      relativeResidual: roundTo(solved.relativeResidual, 10),
      maxVonMisesMPa: roundTo(solved.maxVonMisesMPa, 4),
      minSafetyFactor: roundTo(solved.minSafetyFactor, 4),
      maxDisplacementMM: roundTo(solved.maxDisplacementMM, 6),
      strainEnergyNMM: roundTo(solved.strainEnergyNMM, 6),
    };
  };

  const results: FeaConvergenceLevelResult[] = voxelSchedule.map((h, i) => solveAtVoxel(i, h));

  return buildFeaMeshConvergenceReport(results, { thresholdPct, refinementFactor });
}

function refineThermalResolution(
  base: readonly [number, number, number],
  factor: number,
  step: number,
): readonly [number, number, number] {
  const mult = factor ** step;
  return [
    Math.min(MAX_THERMAL_CONVERGENCE_AXIS, Math.max(base[0] + step, Math.round(base[0] * mult))),
    Math.min(MAX_THERMAL_CONVERGENCE_AXIS, Math.max(base[1] + step, Math.round(base[1] * mult))),
    Math.min(MAX_THERMAL_CONVERGENCE_AXIS, Math.max(base[2] + step, Math.round(base[2] * mult))),
  ];
}

function recommendFinerThermalResolution(
  fine: readonly [number, number, number],
  factor: number,
): readonly [number, number, number] | null {
  const next: [number, number, number] = [
    Math.min(MAX_THERMAL_CONVERGENCE_AXIS, Math.max(fine[0] + 1, Math.round(fine[0] * factor))),
    Math.min(MAX_THERMAL_CONVERGENCE_AXIS, Math.max(fine[1] + 1, Math.round(fine[1] * factor))),
    Math.min(MAX_THERMAL_CONVERGENCE_AXIS, Math.max(fine[2] + 1, Math.round(fine[2] * factor))),
  ];
  if (next[0] === fine[0] && next[1] === fine[1] && next[2] === fine[2]) {
    return null;
  }
  return next;
}

function buildThermalResolutionSchedule(
  base: readonly [number, number, number],
  factor: number,
  levelCount: 2 | 3,
): readonly (readonly [number, number, number])[] {
  const refined: Array<readonly [number, number, number]> = [];
  let strictlyIncreasing = true;
  let prevCells = 0;
  for (let i = 0; i < levelCount; i++) {
    const res = i === 0 ? base : refineThermalResolution(base, factor, i);
    const cells = res[0] * res[1] * res[2];
    if (cells <= prevCells) strictlyIncreasing = false;
    prevCells = cells;
    refined.push(res);
  }
  if (strictlyIncreasing) return refined;

  // Baseline is near the per-axis cap (32): generate coarser-to-baseline schedule so all levels are strictly distinct.
  const coarsened: Array<readonly [number, number, number]> = [];
  for (let i = levelCount - 1; i >= 0; i--) {
    if (i === 0) {
      coarsened.push(base);
    } else {
      const div = factor ** i;
      coarsened.push([
        Math.max(2, Math.min(base[0] - i, Math.round(base[0] / div))),
        Math.max(2, Math.min(base[1] - i, Math.round(base[1] / div))),
        Math.max(2, Math.min(base[2] - i, Math.round(base[2] / div))),
      ]);
    }
  }
  return coarsened;
}

/**
 * Builds a structured thermal mesh convergence report from pre-solved grid resolution levels.
 */
export function buildThermalMeshConvergenceReport(
  levels: readonly ThermalConvergenceLevelResult[],
  options: {
    readonly thresholdPct?: number;
    readonly refinementFactor?: number;
    readonly baselineIsFinest?: boolean;
  } = {},
): ThermalMeshConvergenceReport {
  const thresholdPct = options.thresholdPct ?? DEFAULT_MESH_CONVERGENCE_THRESHOLD_PCT;
  const refinementFactor = options.refinementFactor ?? DEFAULT_THERMAL_REFINEMENT_FACTOR;
  assertConvergenceThresholdPct(thresholdPct, 'thresholdPct');
  assertThermalRefinementFactor(refinementFactor);
  if (!Array.isArray(levels) || levels.length < 2) {
    throw new RangeError('Thermal mesh convergence requires at least 2 resolution levels');
  }
  for (let i = 0; i < levels.length; i++) {
    assertThermalResolutionTuple(levels[i].resolution, `levels[${i}].resolution`);
    const expectedCells = levels[i].resolution[0] * levels[i].resolution[1] * levels[i].resolution[2];
    if (
      typeof levels[i].cellCount !== 'number'
      || !Number.isInteger(levels[i].cellCount)
      || levels[i].cellCount <= 0
      || levels[i].cellCount !== expectedCells
    ) {
      throw new RangeError(
        `levels[${i}].cellCount must equal resolution product ${expectedCells}, got ${String(levels[i].cellCount)}`,
      );
    }
    if (i > 0 && !(levels[i].cellCount > levels[i - 1].cellCount)) {
      throw new RangeError(
        `Thermal mesh convergence levels must strictly refine (levels[${i}].cellCount=${levels[i].cellCount} must be > levels[${i - 1}].cellCount=${levels[i - 1].cellCount})`,
      );
    }
  }

  const base = levels[0];
  const prev = levels[levels.length - 2];
  const fine = levels[levels.length - 1];
  const allSolverConverged = levels.every(l => l.converged);
  const allMetricsFinite = levels.every(
    l => Number.isFinite(l.maxTempC)
      && Number.isFinite(l.deltaTempC)
      && Number.isFinite(l.maxHeatFluxWPerM2),
  );

  const maxTempDeltaPct = computeRelativeDeltaPct(prev.maxTempC, fine.maxTempC);
  const deltaTempDeltaPct = computeRelativeDeltaPct(prev.deltaTempC, fine.deltaTempC);
  const maxHeatFluxDeltaPct = computeRelativeDeltaPct(prev.maxHeatFluxWPerM2, fine.maxHeatFluxWPerM2);
  const finestPairDeltaPct = Math.max(maxTempDeltaPct, deltaTempDeltaPct);
  const baselineIsFinest = options.baselineIsFinest === true;
  const baselineDriftPct = levels.length >= 3 && !baselineIsFinest
    ? Math.max(
        computeRelativeDeltaPct(base.maxTempC, fine.maxTempC),
        computeRelativeDeltaPct(base.deltaTempC, fine.deltaTempC),
      )
    : finestPairDeltaPct;
  const maxDeltaPct = roundTo(Math.max(finestPairDeltaPct, baselineDriftPct), 4);

  let status: MeshConvergenceStatus;
  if (!allSolverConverged || !allMetricsFinite) {
    status = 'solver_unconverged';
  } else if (maxDeltaPct <= thresholdPct) {
    status = 'converged';
  } else {
    status = 'unconverged';
  }

  const meshConverged = status === 'converged';
  const baselineDriftedOnly = status === 'unconverged' && finestPairDeltaPct <= thresholdPct && baselineDriftPct > thresholdPct;
  const recommendedResolution: readonly [number, number, number] | null = meshConverged
    ? null
    : baselineDriftedOnly
      ? fine.resolution
      : recommendFinerThermalResolution(fine.resolution, refinementFactor);

  const warnings: string[] = [];
  if (status === 'solver_unconverged') {
    warnings.push(
      recommendedResolution
        ? `Thermal solver did not converge at one or more grid refinement levels; thermal pass verdict cannot be certified (recommended resolution: [${recommendedResolution.join(', ')}]).`
        : `Thermal solver did not converge at one or more grid refinement levels (already at maximum ${MAX_THERMAL_CONVERGENCE_AXIS}-cell per-axis cap).`,
    );
  } else if (baselineDriftedOnly) {
    warnings.push(
      `Baseline thermal grid [${base.resolution.join('x')}] drifted ${roundTo(baselineDriftPct, 2)}% from the finest solved grid [${fine.resolution.join('x')}], exceeding the ${thresholdPct}% threshold. `
      + `Thermal verdict marked UNCONVERGED — re-run baseline at resolution [${fine.resolution.join(', ')}].`,
    );
  } else if (status === 'unconverged') {
    warnings.push(
      recommendedResolution
        ? `Thermal mesh discretization error exceeds ${thresholdPct}% threshold between [${prev.resolution.join('x')}] and [${fine.resolution.join('x')}] `
          + `(maxTemp delta=${maxTempDeltaPct}%, deltaTemp delta=${deltaTempDeltaPct}%). `
          + `Thermal verdict marked UNCONVERGED — re-run with finer resolution [${recommendedResolution.join(', ')}].`
        : `Thermal mesh discretization error exceeds ${thresholdPct}% threshold between [${prev.resolution.join('x')}] and [${fine.resolution.join('x')}] `
          + `(maxTemp delta=${maxTempDeltaPct}%, deltaTemp delta=${deltaTempDeltaPct}%) at the ${MAX_THERMAL_CONVERGENCE_AXIS}-cell per-axis solver cap; thermal verdict marked UNCONVERGED.`,
    );
  }

  let richardson: ThermalMeshConvergenceReport['richardson'];
  if (levels.length >= 3) {
    const l1 = levels[levels.length - 3];
    const l2 = levels[levels.length - 2];
    const l3 = levels[levels.length - 1];
    // Effective characteristic spacing h ~ cellCount^(-1/3)
    const h1 = l1.cellCount ** (-1 / 3);
    const h2 = l2.cellCount ** (-1 / 3);
    const h3 = l3.cellCount ** (-1 / 3);
    richardson = Object.freeze({
      maxTempC: computeRichardsonExtrapolation(h1, h2, h3, l1.maxTempC, l2.maxTempC, l3.maxTempC),
      deltaTempC: computeRichardsonExtrapolation(h1, h2, h3, l1.deltaTempC, l2.deltaTempC, l3.deltaTempC),
    });
  }

  return Object.freeze({
    status,
    meshConverged,
    thresholdPct: roundTo(thresholdPct, 4),
    refinementFactor: roundTo(refinementFactor, 4),
    levels: Object.freeze(levels.map(l => Object.freeze({ ...l, resolution: Object.freeze([...l.resolution] as [number, number, number]) }))),
    maxTempDeltaPct,
    deltaTempDeltaPct,
    maxHeatFluxDeltaPct,
    maxDeltaPct,
    recommendedResolution: recommendedResolution ? Object.freeze([...recommendedResolution] as [number, number, number]) : null,
    warnings: Object.freeze(warnings),
    ...(richardson ? { richardson } : {}),
  });
}

/**
 * Runs a 2-level or 3-level grid refinement sweep for 3D thermal conduction and produces
 * structured discretization-error evidence.
 */
export function runThermalMeshConvergenceSweep(input: ThermalMeshConvergenceSweepInput): ThermalMeshConvergenceReport {
  const thresholdPct = input.convergenceThresholdPct ?? DEFAULT_MESH_CONVERGENCE_THRESHOLD_PCT;
  const refinementFactor = input.refinementFactor ?? DEFAULT_THERMAL_REFINEMENT_FACTOR;
  const levelCount = input.levels ?? 2;

  assertConvergenceThresholdPct(thresholdPct, 'convergenceThresholdPct');
  assertThermalRefinementFactor(refinementFactor);
  assertConvergenceLevelCount(levelCount);
  assertThermalResolutionTuple(input.baselineResolution, 'baselineResolution');

  const schedule = buildThermalResolutionSchedule(input.baselineResolution, refinementFactor, levelCount);
  const results: ThermalConvergenceLevelResult[] = [];
  for (let i = 0; i < schedule.length; i++) {
    const res = schedule[i];
    const matchesBaseline =
      res[0] === input.baselineResolution[0]
      && res[1] === input.baselineResolution[1]
      && res[2] === input.baselineResolution[2];
    const solved = matchesBaseline && input.baselineSolve
      ? input.baselineSolve
      : solveThermalConduction3D({
          boundsMM: input.boundsMM,
          resolution: res,
          material: input.material,
          boundaries: input.boundaries,
          ...(input.volumetricHeatWPerM3 !== undefined ? { volumetricHeatWPerM3: input.volumetricHeatWPerM3 } : {}),
          ...(input.heatSources && input.heatSources.length > 0 ? { heatSources: input.heatSources } : {}),
          ...(input.mode ? { mode: input.mode } : {}),
          ...(input.initialTempC !== undefined ? { initialTempC: input.initialTempC } : {}),
          ...(input.durationSec !== undefined ? { durationSec: input.durationSec } : {}),
        });
    results.push({
      level: i,
      resolution: solved.resolution,
      cellCount: solved.resolution[0] * solved.resolution[1] * solved.resolution[2],
      converged: solved.converged,
      iterations: solved.iterations,
      maxResidualC: roundTo(solved.maxResidualC, 8),
      minTempC: roundTo(solved.minTempC, 4),
      maxTempC: roundTo(solved.maxTempC, 4),
      meanTempC: roundTo(solved.meanTempC, 4),
      deltaTempC: roundTo(solved.maxTempC - solved.minTempC, 4),
      maxHeatFluxWPerM2: roundTo(solved.maxHeatFluxWPerM2, 4),
    });
  }

  const lastRes = schedule[schedule.length - 1];
  const baselineIsFinest =
    lastRes[0] === input.baselineResolution[0]
    && lastRes[1] === input.baselineResolution[1]
    && lastRes[2] === input.baselineResolution[2];

  return buildThermalMeshConvergenceReport(results, { thresholdPct, refinementFactor, baselineIsFinest });
}
