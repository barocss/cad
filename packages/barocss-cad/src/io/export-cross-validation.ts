// Self cross-validation for STEP (and extensible to STL/GLB mesh) exports (#3731).
// Exports are immediately re-imported through the independent reader path and quantitatively
// compared against the source B-rep geometry (solid count, volume, surface area, centroid,
// bounding box, and B-rep topology validity) so silent corruption never slips past export.
import { checkBrep, type Brep } from '../brep/brep-core.js';
import { brepEnclosingBounds } from '../brep/brep-enclosing-bounds.js';
import { transformBrep } from '../brep/brep-transform.js';
import { brepMassProperties, brepSurfaceArea } from '../brep/solid-mass.js';
import { KernelError, type KernelDiagnostic, type KernelDiagnosticUnit } from '../core/barocss-error.js';
import type { Point } from '../types.js';
import {
  composeStepPlacement,
  STEP_IDENTITY_PLACEMENT,
  type StepPlacement,
} from './step-assembly-graph-internal.js';
import {
  importStepAssembly,
  isStepAssembly,
  type StepAssemblyInput,
} from './step-assembly.js';
import {
  compareValidationProperties,
  importStepWithReport,
  stepValidationProperties,
} from './step-import.js';
import { solidMassSubset } from './step-internal.js';
import { exportStep, type StepExportOptions } from './step.js';
import { indexById } from '../core/kernel-ssot-utils.js';
import { dist } from '../core/vec3.js';

export type ExportCrossValidationFormat = 'step' | 'stl' | 'glb';

export type ExportCrossValidationRefusal =
  | 'EXPORT_CROSS_VALIDATION_INVALID_INPUT'
  | 'EXPORT_CROSS_VALIDATION_REIMPORT_FAILED'
  | 'EXPORT_CROSS_VALIDATION_SOLID_COUNT_MISMATCH'
  | 'EXPORT_CROSS_VALIDATION_VOLUME_MISMATCH'
  | 'EXPORT_CROSS_VALIDATION_SURFACE_AREA_MISMATCH'
  | 'EXPORT_CROSS_VALIDATION_CENTROID_MISMATCH'
  | 'EXPORT_CROSS_VALIDATION_BBOX_MISMATCH'
  | 'EXPORT_CROSS_VALIDATION_BREP_INVALID';

export type ExportCrossValidationCode = ExportCrossValidationRefusal;

export interface ExportGeometryBbox {
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
  readonly diagonal: number;
}

export interface ExportGeometryMetrics {
  readonly solidCount: number;
  readonly sheetCount: number;
  readonly bodyCount: number;
  readonly volumeMm3: number;
  readonly surfaceAreaMm2: number;
  readonly centroidMm: readonly [number, number, number];
  readonly bboxMm: ExportGeometryBbox;
}

export interface ExportCrossValidationTolerances {
  /** Maximum relative volume discrepancy (default: 1e-3 = 0.1%). */
  readonly volumeRelTol?: number;
  /** Minimum absolute volume tolerance in mm^3 for near-zero volumes (default: 1e-3). */
  readonly volumeAbsTolMm3?: number;
  /** Maximum relative surface area discrepancy (default: 1e-3 = 0.1%). */
  readonly surfaceAreaRelTol?: number;
  /** Minimum absolute surface area tolerance in mm^2 (default: 1e-3). */
  readonly surfaceAreaAbsTolMm2?: number;
  /** Maximum absolute centroid displacement in mm (default: max(1e-3, 1e-3 * bbox.diagonal)). */
  readonly centroidAbsTolMm?: number;
  /** Maximum absolute bounding-box corner discrepancy in mm (default: max(1e-3, 1e-3 * bbox.diagonal)). */
  readonly bboxAbsTolMm?: number;
}

export interface ResolvedExportCrossValidationTolerances {
  readonly volumeRelTol: number;
  readonly volumeAbsTolMm3: number;
  readonly surfaceAreaRelTol: number;
  readonly surfaceAreaAbsTolMm2: number;
  readonly centroidAbsTolMm: number;
  readonly bboxAbsTolMm: number;
}

export interface ExportCrossValidationDiffs {
  readonly solidCountDelta: number;
  readonly sheetCountDelta: number;
  readonly volumeAbsErrMm3: number;
  readonly volumeRelErr: number;
  readonly surfaceAreaAbsErrMm2: number;
  readonly surfaceAreaRelErr: number;
  readonly centroidAbsErrMm: number;
  readonly bboxMaxAbsErrMm: number;
}

export interface ExportCrossValidationIssue {
  readonly code: ExportCrossValidationRefusal;
  readonly severity: 'error' | 'warning';
  readonly metric: 'reimport' | 'solidCount' | 'volume' | 'surfaceArea' | 'centroid' | 'bbox' | 'brep';
  readonly message: string;
  readonly measured?: number;
  readonly limit?: number;
  readonly unit?: KernelDiagnosticUnit;
}

export interface ExportCrossValidationReport {
  readonly schema: 'barocss-export-cross-validation';
  readonly version: 1;
  readonly format: ExportCrossValidationFormat;
  readonly ok: boolean;
  readonly status: 'passed' | 'warning' | 'failed';
  readonly sourceRevision?: string;
  readonly sha256?: string;
  readonly source: ExportGeometryMetrics;
  readonly reimported: ExportGeometryMetrics | null;
  readonly diffs: ExportCrossValidationDiffs | null;
  readonly tolerances: ResolvedExportCrossValidationTolerances;
  readonly reimportedBrepCheck?: {
    readonly valid: boolean;
    readonly issueCount: number;
    readonly issues: readonly string[];
  };
  readonly stepValidationProperties?: {
    readonly present: boolean;
    readonly ok: boolean;
  };
  readonly issues: readonly ExportCrossValidationIssue[];
}

export interface ExportMetricsCompareOptions {
  readonly tolerances?: ExportCrossValidationTolerances;
  readonly sourceRevision?: string;
  readonly sha256?: string;
  /** Severity assigned to detected discrepancies ('refuse' -> 'error'/'failed', 'warn' -> 'warning'). Default: 'refuse'. */
  readonly onMismatch?: 'refuse' | 'warn';
}

export interface StepCrossValidationOptions extends ExportMetricsCompareOptions {
  /** Run `checkBrep` on re-imported B-rep solids (default: true). */
  readonly checkReimportedBrep?: boolean;
  /** Use strict L0 geometric checks in `checkBrep` on re-imported B-reps (default: false). */
  readonly strictBrepCheck?: boolean;
}

export interface StepVerifiedExportOptions extends StepExportOptions {
  /** Enable immediate STEP re-import cross-validation (default: true). */
  readonly verify?: boolean;
  /** Behavior when cross-validation detects a mismatch ('refuse' throws ExportCrossValidationError, 'warn' returns warning report). Default: 'refuse'. */
  readonly onMismatch?: 'refuse' | 'warn';
  readonly tolerances?: ExportCrossValidationTolerances;
  readonly sourceRevision?: string;
  readonly sha256?: string;
  readonly checkReimportedBrep?: boolean;
  readonly strictBrepCheck?: boolean;
}

export interface VerifiedStepExportResult {
  readonly text: string;
  readonly verification: ExportCrossValidationReport | null;
}

export const DEFAULT_EXPORT_CROSS_VALIDATION_TOLERANCES = Object.freeze({
  volumeRelTol: 1e-3,
  volumeAbsTolMm3: 1e-3,
  surfaceAreaRelTol: 1e-3,
  surfaceAreaAbsTolMm2: 1e-3,
  centroidRelDiagonal: 1e-3,
  centroidFloorMm: 1e-3,
  bboxRelDiagonal: 1e-3,
  bboxFloorMm: 1e-3,
});

export class ExportCrossValidationError extends KernelError {
  readonly diagnosticCode: ExportCrossValidationRefusal;
  readonly diagnostic: KernelDiagnostic;
  readonly report?: ExportCrossValidationReport;

  constructor(
    diagnosticCode: ExportCrossValidationRefusal,
    message: string,
    options?: {
      readonly report?: ExportCrossValidationReport;
      readonly measured?: number;
      readonly limit?: number;
      readonly unit?: KernelDiagnosticUnit;
      readonly recoveryHint?: string;
    },
  ) {
    const tagged = message.includes(`[${diagnosticCode}]`) ? message : `[${diagnosticCode}] ${message}`;
    const diagnostic: KernelDiagnostic = {
      diagnosticCode,
      ...(options?.measured !== undefined ? { measured: options.measured } : {}),
      ...(options?.limit !== undefined ? { limit: options.limit } : {}),
      ...(options?.unit !== undefined ? { unit: options.unit } : {}),
      ...(options?.recoveryHint !== undefined ? { recoveryHint: options.recoveryHint } : {}),
    };
    super(tagged, {
      code: diagnosticCode === 'EXPORT_CROSS_VALIDATION_INVALID_INPUT' ? 'INPUT' : 'GEOMETRY',
      details: { diagnostic },
    });
    this.name = 'ExportCrossValidationError';
    this.diagnosticCode = diagnosticCode;
    this.diagnostic = diagnostic;
    if (options?.report) this.report = options.report;
  }
}

function roundMetric(value: number, decimals = 9): number {
  if (!Number.isFinite(value)) return value;
  const factor = 10 ** decimals;
  const rounded = Math.round(value * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function assertNonNegativeFinite(value: number | undefined, label: string): void {
  if (value === undefined) return;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new ExportCrossValidationError(
      'EXPORT_CROSS_VALIDATION_INVALID_INPUT',
      `Export cross-validation tolerance "${label}" must be a non-negative finite number (got ${String(value)}).`,
      { recoveryHint: 'Provide finite non-negative numbers for export cross-validation tolerances.' },
    );
  }
}

function resolveTolerances(
  diagonal: number,
  tolerances?: ExportCrossValidationTolerances,
): ResolvedExportCrossValidationTolerances {
  assertNonNegativeFinite(tolerances?.volumeRelTol, 'volumeRelTol');
  assertNonNegativeFinite(tolerances?.volumeAbsTolMm3, 'volumeAbsTolMm3');
  assertNonNegativeFinite(tolerances?.surfaceAreaRelTol, 'surfaceAreaRelTol');
  assertNonNegativeFinite(tolerances?.surfaceAreaAbsTolMm2, 'surfaceAreaAbsTolMm2');
  assertNonNegativeFinite(tolerances?.centroidAbsTolMm, 'centroidAbsTolMm');
  assertNonNegativeFinite(tolerances?.bboxAbsTolMm, 'bboxAbsTolMm');

  const safeDiag = Number.isFinite(diagonal) && diagonal > 0 ? diagonal : 1;
  return {
    volumeRelTol: tolerances?.volumeRelTol ?? DEFAULT_EXPORT_CROSS_VALIDATION_TOLERANCES.volumeRelTol,
    volumeAbsTolMm3: tolerances?.volumeAbsTolMm3 ?? DEFAULT_EXPORT_CROSS_VALIDATION_TOLERANCES.volumeAbsTolMm3,
    surfaceAreaRelTol: tolerances?.surfaceAreaRelTol ?? DEFAULT_EXPORT_CROSS_VALIDATION_TOLERANCES.surfaceAreaRelTol,
    surfaceAreaAbsTolMm2: tolerances?.surfaceAreaAbsTolMm2 ?? DEFAULT_EXPORT_CROSS_VALIDATION_TOLERANCES.surfaceAreaAbsTolMm2,
    centroidAbsTolMm:
      tolerances?.centroidAbsTolMm
      ?? Math.max(
        DEFAULT_EXPORT_CROSS_VALIDATION_TOLERANCES.centroidFloorMm,
        DEFAULT_EXPORT_CROSS_VALIDATION_TOLERANCES.centroidRelDiagonal * safeDiag,
      ),
    bboxAbsTolMm:
      tolerances?.bboxAbsTolMm
      ?? Math.max(
        DEFAULT_EXPORT_CROSS_VALIDATION_TOLERANCES.bboxFloorMm,
        DEFAULT_EXPORT_CROSS_VALIDATION_TOLERANCES.bboxRelDiagonal * safeDiag,
      ),
  };
}

function isIdentityPlacement(p: StepPlacement): boolean {
  const m = p.matrix;
  const t = p.offset;
  return (
    m[0] === 1 && m[1] === 0 && m[2] === 0 &&
    m[3] === 0 && m[4] === 1 && m[5] === 0 &&
    m[6] === 0 && m[7] === 0 && m[8] === 1 &&
    t[0] === 0 && t[1] === 0 && t[2] === 0
  );
}

const MAX_STEP_ASSEMBLY_DEPTH = 64;
const MAX_STEP_ASSEMBLY_FLATTENED_BREPS = 50_000;

/** Flatten a STEP assembly DAG into world-placed B-rep solids/sheets for invariant comparison. */
export function flattenStepAssemblyBreps(
  assembly: StepAssemblyInput,
  options?: { readonly maxDepth?: number; readonly maxBreps?: number },
): readonly Brep[] {
  const maxDepth = options?.maxDepth ?? MAX_STEP_ASSEMBLY_DEPTH;
  const maxBreps = options?.maxBreps ?? MAX_STEP_ASSEMBLY_FLATTENED_BREPS;
  const defById = indexById(assembly.definitions);

  // O(|V|+|E|) memoized pre-flight leaf-count and cycle/depth validation before expanding any DAG (#4504).
  const memoCount = new Map<string, number>();
  const visiting = new Set<string>();
  const countBreps = (defId: string, depth: number): number => {
    if (depth > maxDepth) {
      throw new ExportCrossValidationError(
        'EXPORT_CROSS_VALIDATION_INVALID_INPUT',
        `STEP assembly hierarchy exceeded maximum depth (${maxDepth}) at definition "${defId}".`,
      );
    }
    if (visiting.has(defId)) {
      throw new ExportCrossValidationError(
        'EXPORT_CROSS_VALIDATION_INVALID_INPUT',
        `STEP assembly hierarchy contains a cycle at definition "${defId}".`,
      );
    }
    const cached = memoCount.get(defId);
    if (cached !== undefined) return cached;
    const def = defById.get(defId);
    if (!def) return 0;
    visiting.add(defId);
    let total = def.breps.length;
    for (const occ of def.occurrences) {
      total += countBreps(occ.definitionId, depth + 1);
      if (total > maxBreps) {
        visiting.delete(defId);
        throw new ExportCrossValidationError(
          'EXPORT_CROSS_VALIDATION_INVALID_INPUT',
          `STEP assembly expansion exceeded maximum flattened B-rep budget (${maxBreps}) at definition "${defId}".`,
        );
      }
    }
    visiting.delete(defId);
    memoCount.set(defId, total);
    return total;
  };
  const totalExpected = countBreps(assembly.rootId, 0);
  if (totalExpected > maxBreps) {
    throw new ExportCrossValidationError(
      'EXPORT_CROSS_VALIDATION_INVALID_INPUT',
      `STEP assembly expansion (${totalExpected} B-reps) exceeded maximum flattened B-rep budget (${maxBreps}).`,
    );
  }

  const out: Brep[] = [];
  const visit = (defId: string, world: StepPlacement, depth: number) => {
    if (depth > maxDepth) {
      throw new ExportCrossValidationError(
        'EXPORT_CROSS_VALIDATION_INVALID_INPUT',
        `STEP assembly hierarchy exceeded maximum depth (${maxDepth}) at definition "${defId}".`,
      );
    }
    const def = defById.get(defId);
    if (!def) return;
    const identity = isIdentityPlacement(world);
    for (const brep of def.breps) {
      if (out.length >= maxBreps) {
        throw new ExportCrossValidationError(
          'EXPORT_CROSS_VALIDATION_INVALID_INPUT',
          `STEP assembly expansion exceeded maximum flattened B-rep budget (${maxBreps}).`,
        );
      }
      out.push(identity ? brep : transformBrep(brep, world));
    }
    for (const occ of def.occurrences) {
      visit(occ.definitionId, composeStepPlacement(world, occ.placement), depth + 1);
    }
  };
  visit(assembly.rootId, STEP_IDENTITY_PLACEMENT, 0);
  return out;
}

/** Measure aggregate solid count, volume, surface area, centroid, and bounding box across B-reps. */
export function measureBrepsExportMetrics(breps: readonly Brep[]): ExportGeometryMetrics {
  let solidCount = 0;
  let sheetCount = 0;
  let totalVolume = 0;
  let totalArea = 0;
  const volMoment: [number, number, number] = [0, 0, 0];
  const areaMoment: [number, number, number] = [0, 0, 0];
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  let hasBounds = false;

  for (const brep of breps) {
    for (const body of brep.bodies) {
      if (body.kind === 'sheet') sheetCount++;
      else solidCount++;
    }
    const solidSubset = solidMassSubset(brep);
    let brepArea = 0;
    if (brep.faces.length > 0) {
      brepArea = brepSurfaceArea(brep);
      totalArea += brepArea;
    }
    const bounds = brep.faces.length > 0 || brep.vertices.length > 0 ? brepEnclosingBounds(brep) : null;
    if (bounds) {
      hasBounds = true;
      for (let k = 0; k < 3; k++) {
        if (bounds.min[k] < min[k]) min[k] = bounds.min[k];
        if (bounds.max[k] > max[k]) max[k] = bounds.max[k];
      }
      if (!solidSubset && brepArea > 0) {
        for (let k = 0; k < 3; k++) {
          areaMoment[k] += brepArea * 0.5 * (bounds.min[k] + bounds.max[k]);
        }
      }
    }
    if (solidSubset) {
      const mass = brepMassProperties(solidSubset, 1);
      totalVolume += mass.volume;
      for (let k = 0; k < 3; k++) {
        volMoment[k] += mass.volume * mass.centroid[k];
      }
    }
  }

  const finalMin: readonly [number, number, number] = hasBounds
    ? [roundMetric(min[0]), roundMetric(min[1]), roundMetric(min[2])]
    : [0, 0, 0];
  const finalMax: readonly [number, number, number] = hasBounds
    ? [roundMetric(max[0]), roundMetric(max[1]), roundMetric(max[2])]
    : [0, 0, 0];
  const diagonal = hasBounds
    ? dist(max, min)
    : 0;

  let centroid: [number, number, number];
  if (totalVolume > 1e-12) {
    centroid = [volMoment[0] / totalVolume, volMoment[1] / totalVolume, volMoment[2] / totalVolume];
  } else if (totalArea > 1e-12) {
    centroid = [areaMoment[0] / totalArea, areaMoment[1] / totalArea, areaMoment[2] / totalArea];
  } else if (hasBounds) {
    centroid = [
      0.5 * (min[0] + max[0]),
      0.5 * (min[1] + max[1]),
      0.5 * (min[2] + max[2]),
    ];
  } else {
    centroid = [0, 0, 0];
  }

  return {
    solidCount,
    sheetCount,
    bodyCount: solidCount + sheetCount,
    volumeMm3: roundMetric(totalVolume),
    surfaceAreaMm2: roundMetric(totalArea),
    centroidMm: [roundMetric(centroid[0]), roundMetric(centroid[1]), roundMetric(centroid[2])],
    bboxMm: {
      min: finalMin,
      max: finalMax,
      diagonal: roundMetric(diagonal),
    },
  };
}

/**
 * Format-agnostic quantitative invariant comparator shared across STEP (and extensible to STL/GLB)
 * export cross-validation reports.
 */
export function compareExportGeometryMetrics(
  format: ExportCrossValidationFormat,
  source: ExportGeometryMetrics,
  reimported: ExportGeometryMetrics,
  options: ExportMetricsCompareOptions = {},
): ExportCrossValidationReport {
  const severity: 'error' | 'warning' = options.onMismatch === 'warn' ? 'warning' : 'error';
  const tolerances = resolveTolerances(source.bboxMm.diagonal, options.tolerances);

  const solidCountDelta = reimported.solidCount - source.solidCount;
  const sheetCountDelta = reimported.sheetCount - source.sheetCount;
  const volumeAbsErrMm3 = Math.abs(reimported.volumeMm3 - source.volumeMm3);
  const volumeScale = Math.max(Math.abs(source.volumeMm3), 1e-12);
  const volumeRelErr = source.volumeMm3 !== 0 || reimported.volumeMm3 !== 0 ? volumeAbsErrMm3 / volumeScale : 0;

  const surfaceAreaAbsErrMm2 = Math.abs(reimported.surfaceAreaMm2 - source.surfaceAreaMm2);
  const areaScale = Math.max(Math.abs(source.surfaceAreaMm2), 1e-12);
  const surfaceAreaRelErr = source.surfaceAreaMm2 !== 0 || reimported.surfaceAreaMm2 !== 0 ? surfaceAreaAbsErrMm2 / areaScale : 0;

  const centroidFinite =
    Number.isFinite(source.centroidMm[0])
    && Number.isFinite(source.centroidMm[1])
    && Number.isFinite(source.centroidMm[2])
    && Number.isFinite(reimported.centroidMm[0])
    && Number.isFinite(reimported.centroidMm[1])
    && Number.isFinite(reimported.centroidMm[2]);
  const centroidAbsErrMm = centroidFinite
    ? Math.hypot(
        reimported.centroidMm[0] - source.centroidMm[0],
        reimported.centroidMm[1] - source.centroidMm[1],
        reimported.centroidMm[2] - source.centroidMm[2],
      )
    : Number.NaN;

  let bboxMaxAbsErrMm = 0;
  for (let k = 0; k < 3; k++) {
    const sMin = source.bboxMm.min[k];
    const rMin = reimported.bboxMm.min[k];
    const sMax = source.bboxMm.max[k];
    const rMax = reimported.bboxMm.max[k];
    const loErr = Math.abs(rMin - sMin);
    const hiErr = Math.abs(rMax - sMax);
    if (
      !Number.isFinite(sMin)
      || !Number.isFinite(rMin)
      || !Number.isFinite(sMax)
      || !Number.isFinite(rMax)
      || !Number.isFinite(loErr)
      || !Number.isFinite(hiErr)
    ) {
      bboxMaxAbsErrMm = Number.NaN;
      break;
    }
    if (loErr > bboxMaxAbsErrMm) bboxMaxAbsErrMm = loErr;
    if (hiErr > bboxMaxAbsErrMm) bboxMaxAbsErrMm = hiErr;
  }
  if (!Number.isFinite(source.bboxMm.diagonal) || !Number.isFinite(reimported.bboxMm.diagonal)) {
    bboxMaxAbsErrMm = Number.NaN;
  }

  const diffs: ExportCrossValidationDiffs = {
    solidCountDelta,
    sheetCountDelta,
    volumeAbsErrMm3: roundMetric(volumeAbsErrMm3),
    volumeRelErr: roundMetric(volumeRelErr),
    surfaceAreaAbsErrMm2: roundMetric(surfaceAreaAbsErrMm2),
    surfaceAreaRelErr: roundMetric(surfaceAreaRelErr),
    centroidAbsErrMm: roundMetric(centroidAbsErrMm),
    bboxMaxAbsErrMm: roundMetric(bboxMaxAbsErrMm),
  };

  const issues: ExportCrossValidationIssue[] = [];
  const sourceHasNonFinite =
    !Number.isFinite(source.solidCount)
    || !Number.isFinite(source.sheetCount)
    || !Number.isFinite(source.bodyCount)
    || !Number.isFinite(source.volumeMm3)
    || !Number.isFinite(source.surfaceAreaMm2)
    || !Number.isFinite(source.centroidMm[0])
    || !Number.isFinite(source.centroidMm[1])
    || !Number.isFinite(source.centroidMm[2])
    || !Number.isFinite(source.bboxMm.min[0])
    || !Number.isFinite(source.bboxMm.min[1])
    || !Number.isFinite(source.bboxMm.min[2])
    || !Number.isFinite(source.bboxMm.max[0])
    || !Number.isFinite(source.bboxMm.max[1])
    || !Number.isFinite(source.bboxMm.max[2])
    || !Number.isFinite(source.bboxMm.diagonal);
  if (sourceHasNonFinite) {
    issues.push({
      code: 'EXPORT_CROSS_VALIDATION_INVALID_INPUT',
      severity,
      metric: 'brep',
      message: `${format.toUpperCase()} cross-validation received non-finite source geometry metrics.`,
    });
  }

  if (!Number.isFinite(source.solidCount) || !Number.isFinite(reimported.solidCount) || solidCountDelta !== 0) {
    issues.push({
      code: 'EXPORT_CROSS_VALIDATION_SOLID_COUNT_MISMATCH',
      severity,
      metric: 'solidCount',
      message: `${format.toUpperCase()} round-trip solid count mismatch: expected ${source.solidCount}, re-imported ${reimported.solidCount}.`,
      measured: reimported.solidCount,
      limit: source.solidCount,
      unit: 'count',
    });
  }

  const volumeLimitMm3 = Math.max(tolerances.volumeAbsTolMm3, tolerances.volumeRelTol * Math.abs(source.volumeMm3));
  if (
    !Number.isFinite(source.volumeMm3)
    || !Number.isFinite(reimported.volumeMm3)
    || !Number.isFinite(volumeAbsErrMm3)
    || volumeAbsErrMm3 > volumeLimitMm3
  ) {
    issues.push({
      code: 'EXPORT_CROSS_VALIDATION_VOLUME_MISMATCH',
      severity,
      metric: 'volume',
      message: `${format.toUpperCase()} round-trip volume mismatch: source=${source.volumeMm3} mm^3, reimported=${reimported.volumeMm3} mm^3 (relErr=${roundMetric(volumeRelErr, 6)}, limit=${tolerances.volumeRelTol}).`,
      measured: roundMetric(volumeRelErr, 6),
      limit: tolerances.volumeRelTol,
      unit: 'ratio',
    });
  }

  const areaLimitMm2 = Math.max(tolerances.surfaceAreaAbsTolMm2, tolerances.surfaceAreaRelTol * Math.abs(source.surfaceAreaMm2));
  if (
    !Number.isFinite(source.surfaceAreaMm2)
    || !Number.isFinite(reimported.surfaceAreaMm2)
    || !Number.isFinite(surfaceAreaAbsErrMm2)
    || surfaceAreaAbsErrMm2 > areaLimitMm2
  ) {
    issues.push({
      code: 'EXPORT_CROSS_VALIDATION_SURFACE_AREA_MISMATCH',
      severity,
      metric: 'surfaceArea',
      message: `${format.toUpperCase()} round-trip surface area mismatch: source=${source.surfaceAreaMm2} mm^2, reimported=${reimported.surfaceAreaMm2} mm^2 (relErr=${roundMetric(surfaceAreaRelErr, 6)}, limit=${tolerances.surfaceAreaRelTol}).`,
      measured: roundMetric(surfaceAreaRelErr, 6),
      limit: tolerances.surfaceAreaRelTol,
      unit: 'ratio',
    });
  }

  if (!Number.isFinite(centroidAbsErrMm) || centroidAbsErrMm > tolerances.centroidAbsTolMm) {
    issues.push({
      code: 'EXPORT_CROSS_VALIDATION_CENTROID_MISMATCH',
      severity,
      metric: 'centroid',
      message: `${format.toUpperCase()} round-trip centroid shift ${roundMetric(centroidAbsErrMm, 6)} mm exceeds limit ${roundMetric(tolerances.centroidAbsTolMm, 6)} mm.`,
      measured: roundMetric(centroidAbsErrMm, 6),
      limit: roundMetric(tolerances.centroidAbsTolMm, 6),
      unit: 'mm',
    });
  }

  if (!Number.isFinite(bboxMaxAbsErrMm) || bboxMaxAbsErrMm > tolerances.bboxAbsTolMm) {
    issues.push({
      code: 'EXPORT_CROSS_VALIDATION_BBOX_MISMATCH',
      severity,
      metric: 'bbox',
      message: `${format.toUpperCase()} round-trip bounding box deviation ${roundMetric(bboxMaxAbsErrMm, 6)} mm exceeds limit ${roundMetric(tolerances.bboxAbsTolMm, 6)} mm.`,
      measured: roundMetric(bboxMaxAbsErrMm, 6),
      limit: roundMetric(tolerances.bboxAbsTolMm, 6),
      unit: 'mm',
    });
  }

  const ok = issues.length === 0;
  const status: 'passed' | 'warning' | 'failed' = ok
    ? 'passed'
    : options.onMismatch === 'warn'
      ? 'warning'
      : 'failed';

  return {
    schema: 'barocss-export-cross-validation',
    version: 1,
    format,
    ok,
    status,
    ...(options.sourceRevision !== undefined ? { sourceRevision: options.sourceRevision } : {}),
    ...(options.sha256 !== undefined ? { sha256: options.sha256 } : {}),
    source,
    reimported,
    diffs,
    tolerances,
    issues,
  };
}

function normalizeSourceBreps(source: Brep | readonly Brep[] | StepAssemblyInput): readonly Brep[] {
  if (Array.isArray(source)) return source as readonly Brep[];
  if (source && typeof source === 'object' && 'rootId' in source && 'definitions' in source) {
    return flattenStepAssemblyBreps(source as StepAssemblyInput);
  }
  return [source as Brep];
}

/**
 * Re-import exported STEP text through the independent STEP reader path and cross-validate
 * solid count, volume, surface area, centroid, bounding box, and B-rep topology against the source.
 */
export function verifyStepRoundTrip(
  source: Brep | readonly Brep[] | StepAssemblyInput,
  stepText: string,
  options: StepCrossValidationOptions = {},
): ExportCrossValidationReport {
  if (typeof stepText !== 'string' || stepText.trim().length === 0) {
    throw new ExportCrossValidationError(
      'EXPORT_CROSS_VALIDATION_INVALID_INPUT',
      'STEP cross-validation requires a non-empty STEP text string.',
      { recoveryHint: 'Pass the exported ISO 10303-21 STEP text to verifyStepRoundTrip.' },
    );
  }
  const sourceBreps = normalizeSourceBreps(source);
  if (sourceBreps.length === 0) {
    throw new ExportCrossValidationError(
      'EXPORT_CROSS_VALIDATION_INVALID_INPUT',
      'STEP cross-validation requires at least one source B-rep.',
    );
  }

  const sourceMetrics = measureBrepsExportMetrics(sourceBreps);
  const tolerances = resolveTolerances(sourceMetrics.bboxMm.diagonal, options.tolerances);
  const severity: 'error' | 'warning' = options.onMismatch === 'warn' ? 'warning' : 'error';

  let reimportedBreps: readonly Brep[];
  try {
    if (isStepAssembly(stepText)) {
      const asm = importStepAssembly(stepText);
      reimportedBreps = flattenStepAssemblyBreps(asm);
    } else {
      const imported = importStepWithReport(stepText);
      reimportedBreps = [imported.brep];
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return {
      schema: 'barocss-export-cross-validation',
      version: 1,
      format: 'step',
      ok: false,
      status: options.onMismatch === 'warn' ? 'warning' : 'failed',
      ...(options.sourceRevision !== undefined ? { sourceRevision: options.sourceRevision } : {}),
      ...(options.sha256 !== undefined ? { sha256: options.sha256 } : {}),
      source: sourceMetrics,
      reimported: null,
      diffs: null,
      tolerances,
      issues: [
        {
          code: 'EXPORT_CROSS_VALIDATION_REIMPORT_FAILED',
          severity,
          metric: 'reimport',
          message: `STEP re-import failed during self cross-validation: ${reason}`,
        },
      ],
    };
  }

  let reimportedMetrics: ExportGeometryMetrics;
  try {
    reimportedMetrics = measureBrepsExportMetrics(reimportedBreps);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return {
      schema: 'barocss-export-cross-validation',
      version: 1,
      format: 'step',
      ok: false,
      status: options.onMismatch === 'warn' ? 'warning' : 'failed',
      ...(options.sourceRevision !== undefined ? { sourceRevision: options.sourceRevision } : {}),
      ...(options.sha256 !== undefined ? { sha256: options.sha256 } : {}),
      source: sourceMetrics,
      reimported: null,
      diffs: null,
      tolerances,
      issues: [
        {
          code: 'EXPORT_CROSS_VALIDATION_REIMPORT_FAILED',
          severity,
          metric: 'reimport',
          message: `STEP re-imported geometry could not be measured: ${reason}`,
        },
      ],
    };
  }

  const base = compareExportGeometryMetrics('step', sourceMetrics, reimportedMetrics, options);
  const issues: ExportCrossValidationIssue[] = [...base.issues];

  let reimportedBrepCheck: ExportCrossValidationReport['reimportedBrepCheck'];
  if (options.checkReimportedBrep !== false) {
    const checkIssues: string[] = [];
    for (const br of reimportedBreps) {
      const rep = checkBrep(br, { strict: options.strictBrepCheck === true });
      if (!rep.valid) {
        for (const msg of rep.issues) {
          if (checkIssues.length < 16) checkIssues.push(msg);
        }
      }
    }
    const valid = checkIssues.length === 0;
    reimportedBrepCheck = {
      valid,
      issueCount: checkIssues.length,
      issues: checkIssues,
    };
    if (!valid) {
      issues.push({
        code: 'EXPORT_CROSS_VALIDATION_BREP_INVALID',
        severity,
        metric: 'brep',
        message: `Re-imported STEP B-rep failed checkBrep (${checkIssues.length} issue${checkIssues.length === 1 ? '' : 's'}): ${checkIssues[0]}`,
        measured: checkIssues.length,
        limit: 0,
        unit: 'count',
      });
    }
  }

  let gvpSummary: ExportCrossValidationReport['stepValidationProperties'];
  try {
    const gvp = stepValidationProperties(stepText);
    const present = gvp.volume !== undefined || gvp.area !== undefined || gvp.centroid !== undefined || gvp.box !== undefined;
    if (present) {
      const cmp = compareValidationProperties(gvp, {
        volume: reimportedMetrics.volumeMm3,
        area: reimportedMetrics.surfaceAreaMm2,
        centroid: [reimportedMetrics.centroidMm[0], reimportedMetrics.centroidMm[1], reimportedMetrics.centroidMm[2]] as Point,
        box: {
          min: [reimportedMetrics.bboxMm.min[0], reimportedMetrics.bboxMm.min[1], reimportedMetrics.bboxMm.min[2]] as Point,
          max: [reimportedMetrics.bboxMm.max[0], reimportedMetrics.bboxMm.max[1], reimportedMetrics.bboxMm.max[2]] as Point,
        },
      });
      gvpSummary = { present: true, ok: cmp.ok };
    } else {
      gvpSummary = { present: false, ok: true };
    }
  } catch {
    gvpSummary = { present: false, ok: true };
  }

  const ok = issues.length === 0;
  const status: 'passed' | 'warning' | 'failed' = ok
    ? 'passed'
    : options.onMismatch === 'warn'
      ? 'warning'
      : 'failed';

  return {
    ...base,
    ok,
    status,
    ...(reimportedBrepCheck ? { reimportedBrepCheck } : {}),
    ...(gvpSummary ? { stepValidationProperties: gvpSummary } : {}),
    issues,
  };
}

/**
 * Export STEP and immediately cross-validate it by re-importing and comparing geometric invariants.
 * Verification is enabled by default (`verify !== false`). On mismatch, throws `ExportCrossValidationError`
 * unless `onMismatch: 'warn'` is explicitly requested.
 */
export function exportStepVerified(
  input: Brep | readonly Brep[] | { readonly id: string; readonly brep: Brep },
  options: StepVerifiedExportOptions = {},
): VerifiedStepExportResult {
  const text = exportStep(input, options);
  if (options.verify === false) {
    return { text, verification: null };
  }
  const sourceBreps: readonly Brep[] = Array.isArray(input)
    ? (input as readonly Brep[])
    : 'brep' in input && 'id' in input
      ? [input.brep]
      : [input as Brep];

  const report = verifyStepRoundTrip(sourceBreps, text, {
    ...(options.tolerances ? { tolerances: options.tolerances } : {}),
    ...(options.sourceRevision !== undefined ? { sourceRevision: options.sourceRevision } : {}),
    ...(options.sha256 !== undefined ? { sha256: options.sha256 } : {}),
    ...(options.onMismatch ? { onMismatch: options.onMismatch } : {}),
    ...(options.checkReimportedBrep !== undefined ? { checkReimportedBrep: options.checkReimportedBrep } : {}),
    ...(options.strictBrepCheck !== undefined ? { strictBrepCheck: options.strictBrepCheck } : {}),
  });

  if (!report.ok && options.onMismatch !== 'warn') {
    const primary = report.issues[0];
    throw new ExportCrossValidationError(
      primary?.code ?? 'EXPORT_CROSS_VALIDATION_REIMPORT_FAILED',
      primary?.message ?? 'Exported STEP failed self cross-validation.',
      {
        report,
        ...(primary?.measured !== undefined ? { measured: primary.measured } : {}),
        ...(primary?.limit !== undefined ? { limit: primary.limit } : {}),
        ...(primary?.unit !== undefined ? { unit: primary.unit } : {}),
        recoveryHint: 'Inspect the cross-validation diff report or re-export with onMismatch: "warn" to inspect discrepancies.',
      },
    );
  }

  return { text, verification: report };
}
