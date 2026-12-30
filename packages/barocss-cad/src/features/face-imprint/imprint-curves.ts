import { BrepError, type Brep } from '../../brep/brep-core.js';
import { attachOperationLineage, stripPieceSuffix } from '../../brep/brep-lineage.js';
import { brepMassProperties } from '../../brep/solid-mass.js';
import { splitFaceAlongCurve, splitFaceAlongCurvesPartial, type FaceSplit } from '../../brep/analytic-boolean.js';
import type { Curve } from '../../types.js';
import type {
  ImprintProjectionMode,
  ImprintRegionPurpose,
  ImprintFaceOptions,
  ImprintSubFaceRecord,
  ImprintFaceResult,
  ImprintMultiFaceOptions,
  ImprintMultiFaceResult,
} from './types.js';
import {
  imprintInputError,
  imprintSafeTag,
  imprintNormalizeVec3,
  imprintResolveTargetFace,
  imprintAssertSolidBrep,
  imprintValidateCurves,
  imprintApplyColors,
  imprintIsOffSurfaceError,
  imprintIsOffFaceError,
  imprintValidatePositiveTolerance,
  imprintProjectToFace,
} from './geometry-helpers.js';
import {
  imprintTrySequentialCellularSplit,
  imprintClassifySubFaces,
  imprintVerifyVolumeAndStrict,
} from './classification.js';

export function imprintCurvesOnFace(
  brep: Brep,
  face: string,
  curves: Curve | readonly Curve[],
  options: ImprintFaceOptions = {},
): ImprintFaceResult {
  imprintAssertSolidBrep(brep);
  imprintValidatePositiveTolerance(options.volumeTolerance, 'volumeTolerance');
  const targetFace = imprintResolveTargetFace(brep, face);
  const validatedCurves = imprintValidateCurves(curves);

  const opId = imprintSafeTag(options.id ?? 'imprint');
  const purpose: ImprintRegionPurpose = options.purpose ?? 'general';
  const projection: ImprintProjectionMode = options.projection ?? 'on-surface';
  const autoProject = options.autoProject ?? true;

  let normalizedDir: readonly [number, number, number] | undefined;
  if (projection === 'along-direction') {
    const d = imprintNormalizeVec3(options.direction);
    if (!d) {
      throw imprintInputError('projection="along-direction" requires a finite nonzero direction [dx, dy, dz]');
    }
    normalizedDir = d;
  }

  const volumeBefore = brepMassProperties(brep, 1).volume;

  let preparedCurves: readonly Curve[] = validatedCurves;
  let projectedCurvesCount = 0;

  if (projection === 'along-direction') {
    preparedCurves = imprintProjectToFace(brep, targetFace.id, validatedCurves, 'along-direction', normalizedDir);
    projectedCurvesCount = preparedCurves.length;
  } else if (projection === 'closest-point') {
    preparedCurves = imprintProjectToFace(brep, targetFace.id, validatedCurves, 'closest-point');
    projectedCurvesCount = preparedCurves.length;
  }

  const applySplitWithFallbacks = (curvesToSplit: readonly Curve[]): { readonly brep: Brep; readonly pieceFaceIds: readonly string[]; readonly passes: number } => {
    try {
      const splitRes: FaceSplit = splitFaceAlongCurve(brep, targetFace.id, curvesToSplit, {
        id: opId,
        names: options.names,
      });
      return { brep: splitRes.brep, pieceFaceIds: splitRes.pieces.flatMap((p) => p.faces), passes: 1 };
    } catch (splitErr) {
      if (curvesToSplit.length > 1 && imprintIsOffFaceError(splitErr)) {
        try {
          const partialRes: FaceSplit = splitFaceAlongCurvesPartial(brep, targetFace.id, curvesToSplit, {
            id: opId,
            names: options.names,
          });
          return { brep: partialRes.brep, pieceFaceIds: partialRes.pieces.flatMap((p) => p.faces), passes: 1 };
        } catch (partialErr) {
          if (imprintIsOffFaceError(partialErr)) throw partialErr;
          const seq = imprintTrySequentialCellularSplit(brep, targetFace.id, curvesToSplit, opId);
          return { brep: seq.brep, pieceFaceIds: seq.pieceFaceIds, passes: seq.passes };
        }
      }
      if (curvesToSplit.length > 1 && !imprintIsOffSurfaceError(splitErr)) {
        const seq = imprintTrySequentialCellularSplit(brep, targetFace.id, curvesToSplit, opId);
        return { brep: seq.brep, pieceFaceIds: seq.pieceFaceIds, passes: seq.passes };
      }
      throw splitErr;
    }
  };

  let workingBrep: Brep;
  let pieceFaceIds: readonly string[];
  let cellularPasses = 1;

  try {
    const firstTry = applySplitWithFallbacks(preparedCurves);
    workingBrep = firstTry.brep;
    pieceFaceIds = firstTry.pieceFaceIds;
    cellularPasses = firstTry.passes;
  } catch (err) {
    if (projection === 'on-surface' && autoProject && imprintIsOffSurfaceError(err)) {
      preparedCurves = imprintProjectToFace(brep, targetFace.id, validatedCurves, 'closest-point');
      projectedCurvesCount = preparedCurves.length;
      const retryTry = applySplitWithFallbacks(preparedCurves);
      workingBrep = retryTry.brep;
      pieceFaceIds = retryTry.pieceFaceIds;
      cellularPasses = retryTry.passes;
    } else {
      throw err;
    }
  }

  const baseName = stripPieceSuffix(targetFace.name ?? targetFace.id);
  const tag = imprintSafeTag(options.imprintTag ?? (purpose === 'general' ? 'imprint' : purpose));
  const basePersistentPrefix = `${baseName}#${tag}`;

  const { records, colorByFaceId } = imprintClassifySubFaces(
    workingBrep,
    pieceFaceIds,
    targetFace.id,
    basePersistentPrefix,
    purpose,
    options.regionColors,
  );

  const coloredBrep = imprintApplyColors(workingBrep, colorByFaceId);
  const finalBrep = attachOperationLineage(coloredBrep, [brep], opId, 'imprint-face');
  const { volumeAfter, volumeDelta, strictCheck } = imprintVerifyVolumeAndStrict(
    finalBrep,
    volumeBefore,
    options.volumeTolerance,
  );

  const persistentIds: string[] = [];
  const regionTags: Record<string, ImprintRegionPurpose> = {};
  for (let i = 0; i < records.length; i++) {
    persistentIds.push(records[i].persistentId);
    regionTags[records[i].faceId] = records[i].purpose;
  }

  return {
    brep: finalBrep,
    sourceFace: targetFace.id,
    subFaces: records,
    persistentIds,
    regionTags,
    volumeBefore,
    volumeAfter,
    volumeDelta,
    strictCheck,
    lineageAttached: Boolean(finalBrep.lineage && finalBrep.lineage.entries.length > 0),
    projectedCurvesCount,
    cellularPasses,
  };
}

/**
 * Non-destructively imprints curves across multiple target B-Rep faces in sequence,
 * accumulating persistent sub-face IDs, lineage, and volume/strict-validity checks.
 */
export function imprintCurvesOnFaces(
  brep: Brep,
  faces: readonly string[],
  curves: Curve | readonly Curve[],
  options: ImprintMultiFaceOptions = {},
): ImprintMultiFaceResult {
  imprintAssertSolidBrep(brep);
  imprintValidatePositiveTolerance(options.volumeTolerance, 'volumeTolerance');
  if (!Array.isArray(faces) || faces.length === 0) {
    throw imprintInputError('faces must be a non-empty list of face selectors');
  }
  const validatedCurves = imprintValidateCurves(curves);
  const skipNonIntersecting = options.skipNonIntersectingFaces ?? true;
  const baseOpId = imprintSafeTag(options.id ?? 'imprint_multi');
  const volumeBefore = brepMassProperties(brep, 1).volume;

  const stableSelectors: string[] = [];
  for (let i = 0; i < faces.length; i++) {
    const initialTarget = imprintResolveTargetFace(brep, faces[i]);
    stableSelectors.push(initialTarget.name ?? initialTarget.id);
  }

  let workingBrep = brep;
  const resolvedSourceFaces: string[] = [];
  const imprintedFaces: string[] = [];
  const allSubFaces: ImprintSubFaceRecord[] = [];
  const allPersistentIds: string[] = [];
  const allRegionTags: Record<string, ImprintRegionPurpose> = {};

  for (let i = 0; i < stableSelectors.length; i++) {
    const target = imprintResolveTargetFace(workingBrep, stableSelectors[i]);
    resolvedSourceFaces.push(target.id);
    try {
      const res = imprintCurvesOnFace(workingBrep, target.id, validatedCurves, {
        ...options,
        id: `${baseOpId}_f${i}`,
      });
      workingBrep = res.brep;
      imprintedFaces.push(target.id);
      for (let k = 0; k < res.subFaces.length; k++) {
        allSubFaces.push(res.subFaces[k]);
        allPersistentIds.push(res.subFaces[k].persistentId);
        allRegionTags[res.subFaces[k].faceId] = res.subFaces[k].purpose;
      }
    } catch (err) {
      if (skipNonIntersecting) {
        const msg = err instanceof Error ? err.message : String(err);
        if (
          msg.includes('OFF_FACE') ||
          msg.includes('NO_SPLIT') ||
          msg.includes('PROJECT_CURVE_MISS') ||
          msg.includes('PROJECT_CURVE_OFF_FACE')
        ) {
          continue;
        }
      }
      throw err;
    }
  }

  if (imprintedFaces.length === 0) {
    throw new BrepError('GEOMETRY', 'face imprint: none of the target faces were partitioned by the input curves');
  }

  const { volumeAfter, volumeDelta, strictCheck } = imprintVerifyVolumeAndStrict(
    workingBrep,
    volumeBefore,
    options.volumeTolerance,
  );

  return {
    brep: workingBrep,
    sourceFaces: resolvedSourceFaces,
    imprintedFaces,
    subFaces: allSubFaces,
    persistentIds: allPersistentIds,
    regionTags: allRegionTags,
    volumeBefore,
    volumeAfter,
    volumeDelta,
    strictCheck,
    lineageAttached: Boolean(workingBrep.lineage && workingBrep.lineage.entries.length > 0),
  };
}
