import { KernelError } from '../../core/barocss-error.js';
import { validateCurve } from '../../core/math.js';
import { same } from '../../core/structural-equality.js';
import type { Curve, Model } from '../../types.js';
import { insertCurveKnotCoefficientsTrusted } from '../curves/curve-knot-insertion.js';
import {
  applySourceFieldPatches,
  checkSiblingPreservation,
  compileSource0,
  computeAlignedRationalCurveDistanceBound,
  createFieldPatch,
  type EditFail,
  findSourceDeclaration,
  formatNumberList,
  formatPointList,
  observeCurvePair,
  removeOneKnotStepCoefficients,
  requireEditRecord,
  requireExactEditRecord,
  resolveMaximumObservations,
  selectInteriorKnotTarget,
  snapshotEditValue,
  type AlignedDistanceBound,
  type ObservationSummary,
  type SourceFieldPatch,
} from './source-edit-utils.js';

export const SourceCurveKnotRemovalDiagnosticCode = Object.freeze({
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

export type SourceCurveKnotRemovalDiagnosticCode =
  (typeof SourceCurveKnotRemovalDiagnosticCode)[keyof typeof SourceCurveKnotRemovalDiagnosticCode];

export class SourceCurveKnotRemovalError extends KernelError {
  declare readonly code: SourceCurveKnotRemovalDiagnosticCode;
  constructor(code: SourceCurveKnotRemovalDiagnosticCode, detail: string, cause?: unknown) {
    super(`Source Curve knot removal: ${detail}`.slice(0, 1024), {
      code,
      ...(cause === undefined ? {} : { cause }),
      details: { source: 'source-curve-knot-removal' },
    });
    this.name = 'SourceCurveKnotRemovalError';
    this.code = code;
  }
}

function isRemovalError(error: unknown): boolean {
  return error instanceof SourceCurveKnotRemovalError;
}

function fail(code: SourceCurveKnotRemovalDiagnosticCode, detail: string, cause?: unknown): never {
  throw new SourceCurveKnotRemovalError(code, detail, cause);
}

const OPS: EditFail<SourceCurveKnotRemovalDiagnosticCode> = {
  fail,
  isRefusal: isRemovalError,
  codes: {
    input: SourceCurveKnotRemovalDiagnosticCode.INPUT,
    owned: SourceCurveKnotRemovalDiagnosticCode.OWNED,
    budget: SourceCurveKnotRemovalDiagnosticCode.BUDGET,
    source: SourceCurveKnotRemovalDiagnosticCode.SOURCE,
    model: SourceCurveKnotRemovalDiagnosticCode.MODEL,
    geometry: SourceCurveKnotRemovalDiagnosticCode.GEOMETRY,
    binding: SourceCurveKnotRemovalDiagnosticCode.BINDING,
    bound: SourceCurveKnotRemovalDiagnosticCode.BOUND,
    observation: SourceCurveKnotRemovalDiagnosticCode.OBSERVATION,
  },
};

export interface SourceCurveKnotRemovalRequest {
  source: string;
  sourceVersion: 0;
  curveId: string;
  knot: number;
  toleranceMM: number;
  maximumObservations?: number;
}

export interface SourceCurveKnotRemovalReport {
  readonly requestCurveId: string;
  readonly requestedKnot: number;
  readonly removedKnot: number;
  readonly multiplicityBefore: number;
  readonly multiplicityAfter: number;
  readonly toleranceMM: number;
  readonly bound: AlignedDistanceBound;
  readonly observations: ObservationSummary;
}

export interface SourceCurveKnotRemovalResult {
  readonly request: SourceCurveKnotRemovalRequest;
  readonly source: string;
  readonly originalModel: Model;
  readonly model: Model;
  readonly originalCurve: Curve;
  readonly curve: Curve;
  readonly removedKnot: number;
  readonly multiplicityBefore: number;
  readonly multiplicityAfter: number;
  readonly patches: readonly SourceFieldPatch[];
  readonly report: SourceCurveKnotRemovalReport;
}

const REQUEST_REQUIRED = ['source', 'sourceVersion', 'curveId', 'knot', 'toleranceMM'] as const;
const REQUEST_OPTIONAL = ['maximumObservations'] as const;

export function removeSourceCurveKnot(
  input: SourceCurveKnotRemovalRequest,
): SourceCurveKnotRemovalResult {
  const snap = snapshotEditValue(input, false, OPS);
  const req = requireEditRecord(snap, REQUEST_REQUIRED, REQUEST_OPTIONAL, OPS.codes.input, fail);
  if (req.sourceVersion !== 0) fail(OPS.codes.input, 'sourceVersion 0 (Source0) is required');
  if (typeof req.curveId !== 'string' || req.curveId.length === 0) {
    fail(OPS.codes.input, 'Non-empty string curveId is required');
  }
  const knot = req.knot as number;
  const toleranceMM = req.toleranceMM as number;
  if (typeof knot !== 'number' || !Number.isFinite(knot)) {
    fail(SourceCurveKnotRemovalDiagnosticCode.RANGE, 'Finite interior parameter knot is required');
  }
  if (typeof toleranceMM !== 'number' || !Number.isFinite(toleranceMM) || toleranceMM < 0) {
    fail(SourceCurveKnotRemovalDiagnosticCode.TOLERANCE, 'Finite non-negative toleranceMM is required');
  }
  const maxObs = resolveMaximumObservations(req.maximumObservations, 32, 256, OPS);
  const originalSource = req.source as string;

  const compiledOrig = compileSource0(originalSource, 'original', OPS);
  const { declaration, geometryIndex } = findSourceDeclaration(compiledOrig, 'curve', req.curveId, OPS);
  const originalCurve = compiledOrig.model.objects[geometryIndex] as Curve;
  try {
    validateCurve(originalCurve);
  } catch (cause) {
    fail(OPS.codes.geometry, 'Original curve failed native NURBS validation', cause);
  }
  if (originalCurve.degree < 1 || originalCurve.degree > 5) {
    fail(OPS.codes.geometry, `Curve degree ${originalCurve.degree} is outside supported Source0 range 1..5`);
  }

  const target = selectInteriorKnotTarget(
    originalCurve.degree,
    originalCurve.knots,
    knot,
    SourceCurveKnotRemovalDiagnosticCode.RANGE,
    SourceCurveKnotRemovalDiagnosticCode.REMOVAL,
    OPS,
  );
  const step = removeOneKnotStepCoefficients(
    originalCurve.degree,
    originalCurve.knots,
    originalCurve.controlPoints,
    originalCurve.weights,
    target,
    SourceCurveKnotRemovalDiagnosticCode.REMOVAL,
    OPS,
  );

  const label = 'Source Curve knot removal';
  const patches = [
    createFieldPatch(originalSource, declaration, 'knots', formatNumberList(step.knots, label, OPS), OPS),
    createFieldPatch(
      originalSource,
      declaration,
      'control-points',
      formatPointList(step.controlPoints, label, OPS),
      OPS,
    ),
    createFieldPatch(originalSource, declaration, 'weights', formatNumberList(step.weights, label, OPS), OPS),
  ];
  const applied = applySourceFieldPatches(originalSource, patches, OPS);
  const compiledCand = compileSource0(applied.source, 'candidate', OPS);
  checkSiblingPreservation(compiledOrig.model, compiledCand.model, 'curve', originalCurve.id, OPS);
  const candidateCurve = compiledCand.model.objects[geometryIndex] as Curve;
  try {
    validateCurve(candidateCurve);
  } catch (cause) {
    fail(OPS.codes.geometry, 'Candidate curve failed native NURBS validation', cause);
  }

  const reinserted = insertCurveKnotCoefficientsTrusted(candidateCurve, target.targetKnot, 1);
  const bound = computeAlignedRationalCurveDistanceBound(originalCurve, reinserted.candidate, OPS);
  if (bound.maxUpperBoundMM > toleranceMM) {
    fail(
      SourceCurveKnotRemovalDiagnosticCode.BOUND,
      `Certified continuous shape deviation bound ${bound.maxUpperBoundMM} mm exceeds tolerance ${toleranceMM} mm`,
    );
  }
  const observations = observeCurvePair(originalCurve, candidateCurve, bound.maxUpperBoundMM, maxObs, OPS);

  const out: SourceCurveKnotRemovalResult = {
    request: req as unknown as SourceCurveKnotRemovalRequest,
    source: applied.source,
    originalModel: compiledOrig.model,
    model: compiledCand.model,
    originalCurve,
    curve: candidateCurve,
    removedKnot: target.targetKnot,
    multiplicityBefore: target.multiplicityBefore,
    multiplicityAfter: target.multiplicityAfter,
    patches: applied.patches,
    report: {
      requestCurveId: req.curveId,
      requestedKnot: knot,
      removedKnot: target.targetKnot,
      multiplicityBefore: target.multiplicityBefore,
      multiplicityAfter: target.multiplicityAfter,
      toleranceMM,
      bound,
      observations,
    },
  };
  return snapshotEditValue(out, true, OPS) as SourceCurveKnotRemovalResult;
}

export function validateSourceCurveKnotRemoval(
  input: SourceCurveKnotRemovalResult,
): SourceCurveKnotRemovalReport {
  const owned = requireExactEditRecord(
    snapshotEditValue(input, true, OPS),
    [
      'request',
      'source',
      'originalModel',
      'model',
      'originalCurve',
      'curve',
      'removedKnot',
      'multiplicityBefore',
      'multiplicityAfter',
      'patches',
      'report',
    ],
    OPS.codes.owned,
    fail,
  ) as unknown as SourceCurveKnotRemovalResult;
  let expected: SourceCurveKnotRemovalResult;
  try {
    expected = removeSourceCurveKnot(owned.request);
  } catch (cause) {
    throw new SourceCurveKnotRemovalError(OPS.codes.owned, 'Owned knot removal reconstruction failed', cause);
  }
  if (!same(owned, expected)) {
    fail(OPS.codes.owned, 'Owned Source Curve knot removal result differs from reconstructed result');
  }
  return snapshotEditValue(expected.report, true, OPS) as SourceCurveKnotRemovalReport;
}
