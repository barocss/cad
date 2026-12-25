import { KernelError } from '../../core/barocss-error.js';
import { validateCurve, validateSurface } from '../../core/math.js';
import { same } from '../../core/structural-equality.js';
import type { Model, Point, Surface } from '../../types.js';
import {
  applySourceFieldPatches,
  assembleSurfaceFromStrips,
  checkSiblingPreservation,
  collectDistinctKnotBlocks,
  compileSource0,
  computeAlignedRationalSurfaceDistanceBound,
  createFieldPatch,
  decomposeCurveToBezierC0,
  type EditFail,
  emitSourceDecimal,
  findSourceDeclaration,
  formatNumberList,
  formatSurfacePointGrid,
  formatSurfaceWeightGrid,
  observeSurfacePair,
  reduceCurveC0OneDegreeStep,
  reElevateCurveC0ToDegree,
  removeOneKnotStepCoefficients,
  requireEditRecord,
  requireExactEditRecord,
  resolveMaximumObservations,
  snapshotEditValue,
  stripCurveFromSurface,
  type AlignedDistanceBound,
  type ObservationSummary,
  type SourceFieldPatch,
} from './source-edit-utils.js';
import { clamp } from '../../core/vec3.js';

export const SourceSurfaceDegreeReductionDiagnosticCode = Object.freeze({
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

export type SourceSurfaceDegreeReductionDiagnosticCode =
  (typeof SourceSurfaceDegreeReductionDiagnosticCode)[keyof typeof SourceSurfaceDegreeReductionDiagnosticCode];

export class SourceSurfaceDegreeReductionError extends KernelError {
  declare readonly code: SourceSurfaceDegreeReductionDiagnosticCode;
  constructor(code: SourceSurfaceDegreeReductionDiagnosticCode, detail: string, cause?: unknown) {
    super(`Source Surface degree reduction: ${detail}`.slice(0, 1024), {
      code,
      ...(cause === undefined ? {} : { cause }),
      details: { source: 'source-surface-degree-reduction' },
    });
    this.name = 'SourceSurfaceDegreeReductionError';
    this.code = code;
  }
}

function isReductionError(error: unknown): boolean {
  return error instanceof SourceSurfaceDegreeReductionError;
}

function fail(code: SourceSurfaceDegreeReductionDiagnosticCode, detail: string, cause?: unknown): never {
  throw new SourceSurfaceDegreeReductionError(code, detail, cause);
}

const OPS: EditFail<SourceSurfaceDegreeReductionDiagnosticCode> = {
  fail,
  isRefusal: isReductionError,
  codes: {
    input: SourceSurfaceDegreeReductionDiagnosticCode.INPUT,
    owned: SourceSurfaceDegreeReductionDiagnosticCode.OWNED,
    budget: SourceSurfaceDegreeReductionDiagnosticCode.BUDGET,
    source: SourceSurfaceDegreeReductionDiagnosticCode.SOURCE,
    model: SourceSurfaceDegreeReductionDiagnosticCode.MODEL,
    geometry: SourceSurfaceDegreeReductionDiagnosticCode.GEOMETRY,
    binding: SourceSurfaceDegreeReductionDiagnosticCode.BINDING,
    bound: SourceSurfaceDegreeReductionDiagnosticCode.BOUND,
    observation: SourceSurfaceDegreeReductionDiagnosticCode.OBSERVATION,
  },
};

export interface SourceSurfaceDegreeReductionRequest {
  source: string;
  sourceVersion: 0;
  surfaceId: string;
  axis: 'u' | 'v';
  toleranceMM: number;
  targetDegree?: number;
  maximumObservations?: number;
}

export interface SourceSurfaceDegreeReductionReport {
  readonly requestSurfaceId: string;
  readonly axis: 'u' | 'v';
  readonly originalDegree: number;
  readonly targetDegree: number;
  readonly toleranceMM: number;
  readonly stripCount: number;
  readonly bound: AlignedDistanceBound;
  readonly observations: ObservationSummary;
}

export interface SourceSurfaceDegreeReductionResult {
  readonly request: SourceSurfaceDegreeReductionRequest;
  readonly source: string;
  readonly originalModel: Model;
  readonly model: Model;
  readonly originalSurface: Surface;
  readonly surface: Surface;
  readonly axis: 'u' | 'v';
  readonly originalDegree: number;
  readonly targetDegree: number;
  readonly patches: readonly SourceFieldPatch[];
  readonly report: SourceSurfaceDegreeReductionReport;
}

const REQUEST_REQUIRED = ['source', 'sourceVersion', 'surfaceId', 'axis', 'toleranceMM'] as const;
const REQUEST_OPTIONAL = ['targetDegree', 'maximumObservations'] as const;

export function reduceSourceSurfaceAxisDegree(
  input: SourceSurfaceDegreeReductionRequest,
): SourceSurfaceDegreeReductionResult {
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
  const toleranceMM = req.toleranceMM as number;
  if (typeof toleranceMM !== 'number' || !Number.isFinite(toleranceMM) || toleranceMM < 0) {
    fail(SourceSurfaceDegreeReductionDiagnosticCode.TOLERANCE, 'Finite non-negative toleranceMM is required');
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
  if (
    originalSurface.degreeU < 1 ||
    originalSurface.degreeU > 5 ||
    originalSurface.degreeV < 1 ||
    originalSurface.degreeV > 5
  ) {
    fail(OPS.codes.geometry, 'Surface degrees must remain within supported Source0 range 1..5');
  }
  const originalDegree = axis === 'u' ? originalSurface.degreeU : originalSurface.degreeV;
  if (originalDegree < 2) {
    fail(
      SourceSurfaceDegreeReductionDiagnosticCode.DEGREE,
      `Surface axis '${axis}' degree ${originalDegree} cannot be reduced below degree 1`,
    );
  }
  const targetDegree = req.targetDegree === undefined ? originalDegree - 1 : (req.targetDegree as number);
  if (
    typeof targetDegree !== 'number' ||
    !Number.isInteger(targetDegree) ||
    targetDegree < 1 ||
    targetDegree >= originalDegree
  ) {
    fail(
      SourceSurfaceDegreeReductionDiagnosticCode.DEGREE,
      `targetDegree must be an integer in [1, ${originalDegree - 1}]`,
    );
  }

  const stripCount =
    axis === 'u' ? originalSurface.controlPoints[0].length : originalSurface.controlPoints.length;
  let reducedStrips: { degree: number; knots: number[]; controlPoints: Point[]; weights: number[] }[] = [];
  const origBezierStrips: { controlPoints: Point[]; weights: number[] }[] = [];
  let origBezierKnots: number[] = [];
  let origInteriorBlocks: readonly { readonly value: number; readonly multiplicity: number }[] = [];
  let wasAlreadyC0 = true;
  for (let s = 0; s < stripCount; s++) {
    const strip = stripCurveFromSurface(originalSurface, axis, s);
    validateCurve(strip);
    const decomp = decomposeCurveToBezierC0(
      strip,
      SourceSurfaceDegreeReductionDiagnosticCode.CONTINUITY,
      OPS,
    );
    if (s === 0) {
      origBezierKnots = decomp.curve.knots;
      origInteriorBlocks = decomp.originalInteriorBlocks;
      wasAlreadyC0 = decomp.wasAlreadyC0;
    }
    origBezierStrips.push({ controlPoints: decomp.curve.controlPoints, weights: decomp.curve.weights });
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
        SourceSurfaceDegreeReductionDiagnosticCode.CONTINUITY,
        SourceSurfaceDegreeReductionDiagnosticCode.REDUCTION,
        OPS,
      );
    }
    reducedStrips.push(stepped);
  }
  if (!wasAlreadyC0) {
    for (const blk of origInteriorBlocks) {
      if (blk.multiplicity >= originalDegree) continue;
      const desiredMult = clamp(blk.multiplicity, 1, targetDegree);
      while (true) {
        const blocksNow = collectDistinctKnotBlocks(reducedStrips[0].knots);
        const found = blocksNow.find(b => Math.abs(b.value - blk.value) <= 1e-12);
        if (!found || found.multiplicity <= desiredMult) break;
        const nextStrips: { degree: number; knots: number[]; controlPoints: Point[]; weights: number[] }[] = [];
        let ok = true;
        for (let s = 0; s < stripCount; s++) {
          try {
            const next = removeOneKnotStepCoefficients(
              reducedStrips[s].degree,
              reducedStrips[s].knots,
              reducedStrips[s].controlPoints,
              reducedStrips[s].weights,
              {
                targetKnot: found.value,
                removalIndex: found.endIndex,
                multiplicityBefore: found.multiplicity,
                multiplicityAfter: found.multiplicity - 1,
              },
              SourceSurfaceDegreeReductionDiagnosticCode.REDUCTION,
              OPS,
            );
            nextStrips.push({ degree: reducedStrips[s].degree, ...next });
          } catch {
            ok = false;
            break;
          }
        }
        if (!ok) break;
        reducedStrips = nextStrips;
      }
    }
  }

  const degreeField = axis === 'u' ? 'degree-u' : 'degree-v';
  const knotsField = axis === 'u' ? 'knots-u' : 'knots-v';
  const stagedSurface = assembleSurfaceFromStrips(
    originalSurface,
    axis,
    targetDegree,
    reducedStrips[0].knots,
    reducedStrips,
  );
  const label = 'Source Surface degree reduction';
  const patches = [
    createFieldPatch(
      originalSource,
      declaration,
      degreeField,
      emitSourceDecimal(targetDegree, label, OPS),
      OPS,
    ),
    createFieldPatch(
      originalSource,
      declaration,
      knotsField,
      formatNumberList(reducedStrips[0].knots, label, OPS),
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
    fail(OPS.codes.geometry, 'Candidate reduced surface failed native NURBS validation', cause);
  }

  const origBezierSurface = wasAlreadyC0
    ? originalSurface
    : assembleSurfaceFromStrips(
        originalSurface,
        axis,
        originalDegree,
        origBezierKnots,
        origBezierStrips,
      );
  const reElevatedStrips: { controlPoints: Point[]; weights: number[] }[] = [];
  let reElevatedKnots: number[] = [];
  for (let s = 0; s < stripCount; s++) {
    const candStrip = stripCurveFromSurface(candidateSurface, axis, s);
    const candBezier = decomposeCurveToBezierC0(
      candStrip,
      SourceSurfaceDegreeReductionDiagnosticCode.CONTINUITY,
      OPS,
    ).curve;
    const up = reElevateCurveC0ToDegree(
      candBezier,
      originalDegree,
      SourceSurfaceDegreeReductionDiagnosticCode.CONTINUITY,
      OPS,
    );
    if (s === 0) reElevatedKnots = up.knots;
    reElevatedStrips.push({ controlPoints: up.controlPoints, weights: up.weights });
  }
  const reElevatedSurface = assembleSurfaceFromStrips(
    originalSurface,
    axis,
    originalDegree,
    reElevatedKnots,
    reElevatedStrips,
  );
  const bound = computeAlignedRationalSurfaceDistanceBound(origBezierSurface, reElevatedSurface, OPS);
  if (bound.maxUpperBoundMM > toleranceMM) {
    fail(
      SourceSurfaceDegreeReductionDiagnosticCode.BOUND,
      `Certified surface degree-reduction shape bound ${bound.maxUpperBoundMM} mm exceeds tolerance ${toleranceMM} mm`,
    );
  }
  const observations = observeSurfacePair(originalSurface, candidateSurface, bound.maxUpperBoundMM, maxObs, OPS);

  const out: SourceSurfaceDegreeReductionResult = {
    request: req as unknown as SourceSurfaceDegreeReductionRequest,
    source: applied.source,
    originalModel: compiledOrig.model,
    model: compiledCand.model,
    originalSurface,
    surface: candidateSurface,
    axis,
    originalDegree,
    targetDegree,
    patches: applied.patches,
    report: {
      requestSurfaceId: req.surfaceId,
      axis,
      originalDegree,
      targetDegree,
      toleranceMM,
      stripCount,
      bound,
      observations,
    },
  };
  return snapshotEditValue(out, true, OPS) as SourceSurfaceDegreeReductionResult;
}

export function validateSourceSurfaceAxisDegreeReduction(
  input: SourceSurfaceDegreeReductionResult,
): SourceSurfaceDegreeReductionReport {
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
      'originalDegree',
      'targetDegree',
      'patches',
      'report',
    ],
    OPS.codes.owned,
    fail,
  ) as unknown as SourceSurfaceDegreeReductionResult;
  let expected: SourceSurfaceDegreeReductionResult;
  try {
    expected = reduceSourceSurfaceAxisDegree(owned.request);
  } catch (cause) {
    throw new SourceSurfaceDegreeReductionError(
      OPS.codes.owned,
      'Owned surface degree reduction reconstruction failed',
      cause,
    );
  }
  if (!same(owned, expected)) {
    fail(OPS.codes.owned, 'Owned Source Surface degree reduction result differs from reconstructed result');
  }
  return snapshotEditValue(expected.report, true, OPS) as SourceSurfaceDegreeReductionReport;
}
