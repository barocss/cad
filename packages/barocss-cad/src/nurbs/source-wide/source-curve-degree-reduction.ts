import { KernelError } from '../../core/barocss-error.js';
import { validateCurve } from '../../core/math.js';
import { same } from '../../core/structural-equality.js';
import type { Curve, Model } from '../../types.js';
import {
  applySourceFieldPatches,
  checkSiblingPreservation,
  compileSource0,
  computeAlignedRationalCurveDistanceBound,
  createFieldPatch,
  decomposeCurveToBezierC0,
  type EditFail,
  emitSourceDecimal,
  findSourceDeclaration,
  formatNumberList,
  formatPointList,
  observeCurvePair,
  reduceCurveC0OneDegreeStep,
  reElevateCurveC0ToDegree,
  requireEditRecord,
  requireExactEditRecord,
  resolveMaximumObservations,
  snapshotEditValue,
  tryRestoreSmoothInteriorKnots,
  type AlignedDistanceBound,
  type ObservationSummary,
  type SourceFieldPatch,
} from './source-edit-utils.js';

export const SourceCurveDegreeReductionDiagnosticCode = Object.freeze({
  INPUT: 'INPUT',
  OWNED: 'OWNED',
  BUDGET: 'BUDGET',
  SOURCE: 'SOURCE',
  MODEL: 'MODEL',
  GEOMETRY: 'GEOMETRY',
  DEGREE: 'DEGREE',
  CONTINUITY: 'CONTINUITY',
  TOLERANCE: 'TOLERANCE',
  REDUCTION: 'REDUCTION',
  BOUND: 'BOUND',
  OBSERVATION: 'OBSERVATION',
  BINDING: 'BINDING',
} as const);

export type SourceCurveDegreeReductionDiagnosticCode =
  (typeof SourceCurveDegreeReductionDiagnosticCode)[keyof typeof SourceCurveDegreeReductionDiagnosticCode];

export class SourceCurveDegreeReductionError extends KernelError {
  declare readonly code: SourceCurveDegreeReductionDiagnosticCode;
  constructor(code: SourceCurveDegreeReductionDiagnosticCode, detail: string, cause?: unknown) {
    super(`Source Curve degree reduction: ${detail}`.slice(0, 1024), {
      code,
      ...(cause === undefined ? {} : { cause }),
      details: { source: 'source-curve-degree-reduction' },
    });
    this.name = 'SourceCurveDegreeReductionError';
    this.code = code;
  }
}

function isReductionError(error: unknown): boolean {
  return error instanceof SourceCurveDegreeReductionError;
}

function fail(code: SourceCurveDegreeReductionDiagnosticCode, detail: string, cause?: unknown): never {
  throw new SourceCurveDegreeReductionError(code, detail, cause);
}

const OPS: EditFail<SourceCurveDegreeReductionDiagnosticCode> = {
  fail,
  isRefusal: isReductionError,
  codes: {
    input: SourceCurveDegreeReductionDiagnosticCode.INPUT,
    owned: SourceCurveDegreeReductionDiagnosticCode.OWNED,
    budget: SourceCurveDegreeReductionDiagnosticCode.BUDGET,
    source: SourceCurveDegreeReductionDiagnosticCode.SOURCE,
    model: SourceCurveDegreeReductionDiagnosticCode.MODEL,
    geometry: SourceCurveDegreeReductionDiagnosticCode.GEOMETRY,
    binding: SourceCurveDegreeReductionDiagnosticCode.BINDING,
    bound: SourceCurveDegreeReductionDiagnosticCode.BOUND,
    observation: SourceCurveDegreeReductionDiagnosticCode.OBSERVATION,
  },
};

export interface SourceCurveDegreeReductionRequest {
  source: string;
  sourceVersion: 0;
  curveId: string;
  toleranceMM: number;
  targetDegree?: number;
  maximumObservations?: number;
}

export interface SourceCurveDegreeReductionReport {
  readonly requestCurveId: string;
  readonly originalDegree: number;
  readonly targetDegree: number;
  readonly toleranceMM: number;
  readonly bound: AlignedDistanceBound;
  readonly observations: ObservationSummary;
}

export interface SourceCurveDegreeReductionResult {
  readonly request: SourceCurveDegreeReductionRequest;
  readonly source: string;
  readonly originalModel: Model;
  readonly model: Model;
  readonly originalCurve: Curve;
  readonly curve: Curve;
  readonly originalDegree: number;
  readonly targetDegree: number;
  readonly patches: readonly SourceFieldPatch[];
  readonly report: SourceCurveDegreeReductionReport;
}

const REQUEST_REQUIRED = ['source', 'sourceVersion', 'curveId', 'toleranceMM'] as const;
const REQUEST_OPTIONAL = ['targetDegree', 'maximumObservations'] as const;

export function reduceSourceCurveDegree(
  input: SourceCurveDegreeReductionRequest,
): SourceCurveDegreeReductionResult {
  const snap = snapshotEditValue(input, false, OPS);
  const req = requireEditRecord(snap, REQUEST_REQUIRED, REQUEST_OPTIONAL, OPS.codes.input, fail);
  if (req.sourceVersion !== 0) fail(OPS.codes.input, 'sourceVersion 0 (Source0) is required');
  if (typeof req.curveId !== 'string' || req.curveId.length === 0) {
    fail(OPS.codes.input, 'Non-empty string curveId is required');
  }
  const toleranceMM = req.toleranceMM as number;
  if (typeof toleranceMM !== 'number' || !Number.isFinite(toleranceMM) || toleranceMM < 0) {
    fail(SourceCurveDegreeReductionDiagnosticCode.TOLERANCE, 'Finite non-negative toleranceMM is required');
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
  if (originalCurve.degree < 2 || originalCurve.degree > 5) {
    fail(
      SourceCurveDegreeReductionDiagnosticCode.DEGREE,
      `Curve degree ${originalCurve.degree} cannot be reduced below degree 1 or outside Source0 degree 2..5`,
    );
  }
  const targetDegree =
    req.targetDegree === undefined ? originalCurve.degree - 1 : (req.targetDegree as number);
  if (
    typeof targetDegree !== 'number' ||
    !Number.isInteger(targetDegree) ||
    targetDegree < 1 ||
    targetDegree >= originalCurve.degree
  ) {
    fail(
      SourceCurveDegreeReductionDiagnosticCode.DEGREE,
      `targetDegree must be an integer in [1, ${originalCurve.degree - 1}]`,
    );
  }

  const decomp = decomposeCurveToBezierC0(
    originalCurve,
    SourceCurveDegreeReductionDiagnosticCode.CONTINUITY,
    OPS,
  );
  let stepped = {
    degree: decomp.curve.degree,
    knots: [...decomp.curve.knots],
    controlPoints: decomp.curve.controlPoints,
    weights: decomp.curve.weights,
  };
  while (stepped.degree > targetDegree) {
    stepped = reduceCurveC0OneDegreeStep(
      stepped.degree,
      stepped.knots,
      stepped.controlPoints,
      stepped.weights,
      SourceCurveDegreeReductionDiagnosticCode.CONTINUITY,
      SourceCurveDegreeReductionDiagnosticCode.REDUCTION,
      OPS,
    );
  }
  if (!decomp.wasAlreadyC0) {
    stepped = tryRestoreSmoothInteriorKnots(
      stepped,
      decomp.originalInteriorBlocks,
      originalCurve.degree,
      SourceCurveDegreeReductionDiagnosticCode.REDUCTION,
      OPS,
    );
  }

  const label = 'Source Curve degree reduction';
  const patches = [
    createFieldPatch(
      originalSource,
      declaration,
      'degree',
      emitSourceDecimal(stepped.degree, label, OPS),
      OPS,
    ),
    createFieldPatch(originalSource, declaration, 'knots', formatNumberList(stepped.knots, label, OPS), OPS),
    createFieldPatch(
      originalSource,
      declaration,
      'control-points',
      formatPointList(stepped.controlPoints, label, OPS),
      OPS,
    ),
    createFieldPatch(originalSource, declaration, 'weights', formatNumberList(stepped.weights, label, OPS), OPS),
  ];
  const applied = applySourceFieldPatches(originalSource, patches, OPS);
  const compiledCand = compileSource0(applied.source, 'candidate', OPS);
  checkSiblingPreservation(compiledOrig.model, compiledCand.model, 'curve', originalCurve.id, OPS);
  const candidateCurve = compiledCand.model.objects[geometryIndex] as Curve;
  try {
    validateCurve(candidateCurve);
  } catch (cause) {
    fail(OPS.codes.geometry, 'Candidate reduced curve failed native NURBS validation', cause);
  }

  const candBezier = decomposeCurveToBezierC0(
    candidateCurve,
    SourceCurveDegreeReductionDiagnosticCode.CONTINUITY,
    OPS,
  ).curve;
  const reElevated = reElevateCurveC0ToDegree(
    candBezier,
    originalCurve.degree,
    SourceCurveDegreeReductionDiagnosticCode.CONTINUITY,
    OPS,
  );
  const bound = computeAlignedRationalCurveDistanceBound(decomp.curve, reElevated, OPS);
  if (bound.maxUpperBoundMM > toleranceMM) {
    fail(
      SourceCurveDegreeReductionDiagnosticCode.BOUND,
      `Certified degree-reduction shape bound ${bound.maxUpperBoundMM} mm exceeds tolerance ${toleranceMM} mm`,
    );
  }
  const observations = observeCurvePair(originalCurve, candidateCurve, bound.maxUpperBoundMM, maxObs, OPS);

  const out: SourceCurveDegreeReductionResult = {
    request: req as unknown as SourceCurveDegreeReductionRequest,
    source: applied.source,
    originalModel: compiledOrig.model,
    model: compiledCand.model,
    originalCurve,
    curve: candidateCurve,
    originalDegree: originalCurve.degree,
    targetDegree,
    patches: applied.patches,
    report: {
      requestCurveId: req.curveId,
      originalDegree: originalCurve.degree,
      targetDegree,
      toleranceMM,
      bound,
      observations,
    },
  };
  return snapshotEditValue(out, true, OPS) as SourceCurveDegreeReductionResult;
}

export function validateSourceCurveDegreeReduction(
  input: SourceCurveDegreeReductionResult,
): SourceCurveDegreeReductionReport {
  const owned = requireExactEditRecord(
    snapshotEditValue(input, true, OPS),
    [
      'request',
      'source',
      'originalModel',
      'model',
      'originalCurve',
      'curve',
      'originalDegree',
      'targetDegree',
      'patches',
      'report',
    ],
    OPS.codes.owned,
    fail,
  ) as unknown as SourceCurveDegreeReductionResult;
  let expected: SourceCurveDegreeReductionResult;
  try {
    expected = reduceSourceCurveDegree(owned.request);
  } catch (cause) {
    throw new SourceCurveDegreeReductionError(OPS.codes.owned, 'Owned degree reduction reconstruction failed', cause);
  }
  if (!same(owned, expected)) {
    fail(OPS.codes.owned, 'Owned Source Curve degree reduction result differs from reconstructed result');
  }
  return snapshotEditValue(expected.report, true, OPS) as SourceCurveDegreeReductionReport;
}
