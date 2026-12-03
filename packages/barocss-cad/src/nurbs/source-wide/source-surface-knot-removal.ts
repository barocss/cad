import { KernelError } from '../../core/barocss-error.js';
import { validateCurve, validateSurface } from '../../core/math.js';
import { same } from '../../core/structural-equality.js';
import type { Model, Point, Surface } from '../../types.js';
import { insertCurveKnotCoefficientsTrusted } from '../curves/curve-knot-insertion.js';
import {
  applySourceFieldPatches,
  assembleSurfaceFromStrips,
  checkSiblingPreservation,
  compileSource0,
  computeAlignedRationalSurfaceDistanceBound,
  createFieldPatch,
  type EditFail,
  findSourceDeclaration,
  formatNumberList,
  formatSurfacePointGrid,
  formatSurfaceWeightGrid,
  observeSurfacePair,
  removeOneKnotStepCoefficients,
  requireEditRecord,
  requireExactEditRecord,
  resolveMaximumObservations,
  selectInteriorKnotTarget,
  snapshotEditValue,
  stripCurveFromSurface,
  type AlignedDistanceBound,
  type ObservationSummary,
  type SourceFieldPatch,
} from './source-edit-utils.js';

export const SourceSurfaceKnotRemovalDiagnosticCode = Object.freeze({
  INPUT: 'INPUT',
  OWNED: 'OWNED',
  BUDGET: 'BUDGET',
  SOURCE: 'SOURCE',
  MODEL: 'MODEL',
  GEOMETRY: 'GEOMETRY',
  RANGE: 'RANGE',
  TOLERANCE: 'TOLERANCE',
  REMOVAL: 'REMOVAL',
  BOUND: 'BOUND',
  OBSERVATION: 'OBSERVATION',
  BINDING: 'BINDING',
} as const);

export type SourceSurfaceKnotRemovalDiagnosticCode =
  (typeof SourceSurfaceKnotRemovalDiagnosticCode)[keyof typeof SourceSurfaceKnotRemovalDiagnosticCode];

export class SourceSurfaceKnotRemovalError extends KernelError {
  declare readonly code: SourceSurfaceKnotRemovalDiagnosticCode;
  constructor(code: SourceSurfaceKnotRemovalDiagnosticCode, detail: string, cause?: unknown) {
    super(`Source Surface knot removal: ${detail}`.slice(0, 1024), {
      code,
      ...(cause === undefined ? {} : { cause }),
      details: { source: 'source-surface-knot-removal' },
    });
    this.name = 'SourceSurfaceKnotRemovalError';
    this.code = code;
  }
}

function isRemovalError(error: unknown): boolean {
  return error instanceof SourceSurfaceKnotRemovalError;
}

function fail(code: SourceSurfaceKnotRemovalDiagnosticCode, detail: string, cause?: unknown): never {
  throw new SourceSurfaceKnotRemovalError(code, detail, cause);
}

const OPS: EditFail<SourceSurfaceKnotRemovalDiagnosticCode> = {
  fail,
  isRefusal: isRemovalError,
  codes: {
    input: SourceSurfaceKnotRemovalDiagnosticCode.INPUT,
    owned: SourceSurfaceKnotRemovalDiagnosticCode.OWNED,
    budget: SourceSurfaceKnotRemovalDiagnosticCode.BUDGET,
    source: SourceSurfaceKnotRemovalDiagnosticCode.SOURCE,
    model: SourceSurfaceKnotRemovalDiagnosticCode.MODEL,
    geometry: SourceSurfaceKnotRemovalDiagnosticCode.GEOMETRY,
    binding: SourceSurfaceKnotRemovalDiagnosticCode.BINDING,
    bound: SourceSurfaceKnotRemovalDiagnosticCode.BOUND,
    observation: SourceSurfaceKnotRemovalDiagnosticCode.OBSERVATION,
  },
};

export interface SourceSurfaceKnotRemovalRequest {
  source: string;
  sourceVersion: 0;
  surfaceId: string;
  axis: 'u' | 'v';
  knot: number;
  toleranceMM: number;
  maximumObservations?: number;
}

export interface SourceSurfaceKnotRemovalReport {
  readonly requestSurfaceId: string;
  readonly axis: 'u' | 'v';
  readonly requestedKnot: number;
  readonly removedKnot: number;
  readonly multiplicityBefore: number;
  readonly multiplicityAfter: number;
  readonly toleranceMM: number;
  readonly stripCount: number;
  readonly bound: AlignedDistanceBound;
  readonly observations: ObservationSummary;
}

export interface SourceSurfaceKnotRemovalResult {
  readonly request: SourceSurfaceKnotRemovalRequest;
  readonly source: string;
  readonly originalModel: Model;
  readonly model: Model;
  readonly originalSurface: Surface;
  readonly surface: Surface;
  readonly axis: 'u' | 'v';
  readonly removedKnot: number;
  readonly multiplicityBefore: number;
  readonly multiplicityAfter: number;
  readonly patches: readonly SourceFieldPatch[];
  readonly report: SourceSurfaceKnotRemovalReport;
}

const REQUEST_REQUIRED = ['source', 'sourceVersion', 'surfaceId', 'axis', 'knot', 'toleranceMM'] as const;
const REQUEST_OPTIONAL = ['maximumObservations'] as const;

export function removeSourceSurfaceKnot(
  input: SourceSurfaceKnotRemovalRequest,
): SourceSurfaceKnotRemovalResult {
  const snap = snapshotEditValue(input, false, OPS);
  const req = requireEditRecord(snap, REQUEST_REQUIRED, REQUEST_OPTIONAL, OPS.codes.input, fail);
  if (req.sourceVersion !== 0) fail(OPS.codes.input, 'sourceVersion 0 (Source0) is required');
  if (typeof req.surfaceId !== 'string' || req.surfaceId.length === 0) {
    fail(OPS.codes.input, 'Non-empty string surfaceId is required');
  }
  if (req.axis !== 'u' && req.axis !== 'v') {
    fail(OPS.codes.input, "Axis must be 'u' or 'v'");
  }
  const axis = req.axis;
  const knot = req.knot as number;
  const toleranceMM = req.toleranceMM as number;
  if (typeof knot !== 'number' || !Number.isFinite(knot)) {
    fail(SourceSurfaceKnotRemovalDiagnosticCode.RANGE, 'Finite interior parameter knot is required');
  }
  if (typeof toleranceMM !== 'number' || !Number.isFinite(toleranceMM) || toleranceMM < 0) {
    fail(SourceSurfaceKnotRemovalDiagnosticCode.TOLERANCE, 'Finite non-negative toleranceMM is required');
  }
  const maxObs = resolveMaximumObservations(req.maximumObservations, 48, 1024, OPS);
  const originalSource = req.source as string;

  const compiledOrig = compileSource0(originalSource, 'original', OPS);
  const { declaration, geometryIndex } = findSourceDeclaration(compiledOrig, 'surface', req.surfaceId, OPS);
  const originalSurface = compiledOrig.model.objects[geometryIndex] as Surface;
  try {
    validateSurface(originalSurface);
  } catch (cause) {
    fail(OPS.codes.geometry, 'Original surface failed native NURBS validation', cause);
  }
  const activeDegree = axis === 'u' ? originalSurface.degreeU : originalSurface.degreeV;
  const activeKnots = axis === 'u' ? originalSurface.knotsU : originalSurface.knotsV;
  if (
    originalSurface.degreeU < 1 ||
    originalSurface.degreeU > 5 ||
    originalSurface.degreeV < 1 ||
    originalSurface.degreeV > 5
  ) {
    fail(OPS.codes.geometry, 'Surface degrees must remain within supported Source0 range 1..5');
  }

  const target = selectInteriorKnotTarget(
    activeDegree,
    activeKnots,
    knot,
    SourceSurfaceKnotRemovalDiagnosticCode.RANGE,
    SourceSurfaceKnotRemovalDiagnosticCode.REMOVAL,
    OPS,
  );
  const stripCount =
    axis === 'u' ? originalSurface.controlPoints[0].length : originalSurface.controlPoints.length;
  const stripSteps: { knots: number[]; controlPoints: Point[]; weights: number[] }[] = [];
  for (let s = 0; s < stripCount; s++) {
    const strip = stripCurveFromSurface(originalSurface, axis, s);
    validateCurve(strip);
    stripSteps.push(
      removeOneKnotStepCoefficients(
        strip.degree,
        strip.knots,
        strip.controlPoints,
        strip.weights,
        target,
        SourceSurfaceKnotRemovalDiagnosticCode.REMOVAL,
        OPS,
      ),
    );
  }

  const knotsField = axis === 'u' ? 'knots-u' : 'knots-v';
  const stagedSurface = assembleSurfaceFromStrips(
    originalSurface,
    axis,
    activeDegree,
    stripSteps[0].knots,
    stripSteps,
  );
  const label = 'Source Surface knot removal';
  const patches = [
    createFieldPatch(
      originalSource,
      declaration,
      knotsField,
      formatNumberList(stripSteps[0].knots, label, OPS),
      OPS,
    ),
    createFieldPatch(
      originalSource,
      declaration,
      'control-points',
      formatSurfacePointGrid(stagedSurface.controlPoints, label, OPS),
      OPS,
    ),
    createFieldPatch(
      originalSource,
      declaration,
      'weights',
      formatSurfaceWeightGrid(stagedSurface.weights, label, OPS),
      OPS,
    ),
  ];
  const applied = applySourceFieldPatches(originalSource, patches, OPS);
  const compiledCand = compileSource0(applied.source, 'candidate', OPS);
  checkSiblingPreservation(compiledOrig.model, compiledCand.model, 'surface', originalSurface.id, OPS);
  const candidateSurface = compiledCand.model.objects[geometryIndex] as Surface;
  try {
    validateSurface(candidateSurface);
  } catch (cause) {
    fail(OPS.codes.geometry, 'Candidate surface failed native NURBS validation', cause);
  }

  // Re-insert the removed knot into every compiled strip along the edited axis for exact grid comparison.
  const reinsertedStrips: { controlPoints: Point[]; weights: number[] }[] = [];
  let reinsertedKnots: number[] = [];
  for (let s = 0; s < stripCount; s++) {
    const candStrip = stripCurveFromSurface(candidateSurface, axis, s);
    const re = insertCurveKnotCoefficientsTrusted(candStrip, target.targetKnot, 1);
    if (s === 0) reinsertedKnots = re.candidate.knots;
    reinsertedStrips.push({ controlPoints: re.candidate.controlPoints, weights: re.candidate.weights });
  }
  const reinsertedSurface = assembleSurfaceFromStrips(
    originalSurface,
    axis,
    activeDegree,
    reinsertedKnots,
    reinsertedStrips,
  );
  const bound = computeAlignedRationalSurfaceDistanceBound(originalSurface, reinsertedSurface, OPS);
  if (bound.maxUpperBoundMM > toleranceMM) {
    fail(
      SourceSurfaceKnotRemovalDiagnosticCode.BOUND,
      `Certified continuous surface shape deviation bound ${bound.maxUpperBoundMM} mm exceeds tolerance ${toleranceMM} mm`,
    );
  }
  const observations = observeSurfacePair(originalSurface, candidateSurface, bound.maxUpperBoundMM, maxObs, OPS);

  const out: SourceSurfaceKnotRemovalResult = {
    request: req as unknown as SourceSurfaceKnotRemovalRequest,
    source: applied.source,
    originalModel: compiledOrig.model,
    model: compiledCand.model,
    originalSurface,
    surface: candidateSurface,
    axis,
    removedKnot: target.targetKnot,
    multiplicityBefore: target.multiplicityBefore,
    multiplicityAfter: target.multiplicityAfter,
    patches: applied.patches,
    report: {
      requestSurfaceId: req.surfaceId,
      axis,
      requestedKnot: knot,
      removedKnot: target.targetKnot,
      multiplicityBefore: target.multiplicityBefore,
      multiplicityAfter: target.multiplicityAfter,
      toleranceMM,
      stripCount,
      bound,
      observations,
    },
  };
  return snapshotEditValue(out, true, OPS) as SourceSurfaceKnotRemovalResult;
}

export function validateSourceSurfaceKnotRemoval(
  input: SourceSurfaceKnotRemovalResult,
): SourceSurfaceKnotRemovalReport {
  const owned = requireExactEditRecord(
    snapshotEditValue(input, true, OPS),
    [
      'request',
      'source',
      'originalModel',
      'model',
      'originalSurface',
      'surface',
      'axis',
      'removedKnot',
      'multiplicityBefore',
      'multiplicityAfter',
      'patches',
      'report',
    ],
    OPS.codes.owned,
    fail,
  ) as unknown as SourceSurfaceKnotRemovalResult;
  let expected: SourceSurfaceKnotRemovalResult;
  try {
    expected = removeSourceSurfaceKnot(owned.request);
  } catch (cause) {
    throw new SourceSurfaceKnotRemovalError(OPS.codes.owned, 'Owned surface knot removal reconstruction failed', cause);
  }
  if (!same(owned, expected)) {
    fail(OPS.codes.owned, 'Owned Source Surface knot removal result differs from reconstructed result');
  }
  return snapshotEditValue(expected.report, true, OPS) as SourceSurfaceKnotRemovalReport;
}
