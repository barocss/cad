import { curveDomain, curveEvaluator } from '../../core/math.js';
import { dist } from '../../core/vec3.js';
import { linearToleranceMM } from '../../numeric-policy.js';
import { BrepError, isFacetFace, type Brep } from '../../brep/brep-core.js';
import { attachOperationLineage, stripPieceSuffix } from '../../brep/brep-lineage.js';
import { brepMassProperties } from '../../brep/solid-mass.js';
import { buildAnalyticFaces } from '../../brep/analytic-boolean.js';
import { regionArea } from '../../brep/curved-arrangement.js';
import type { GFace } from '../../brep/analytic-surface.js';
import { solveFacePairSSI } from '../../brep/tolerant-ssi-boolean.js';
import type { Curve, Point } from '../../types.js';
import type {
  ImprintRegionPurpose,
  ImprintSubFaceRecord,
  ImprintContactFootprintOptions,
  ImprintContactPairRecord,
  ImprintContactFootprintResult,
  ImprintBBox3,
  ImprintPlaneInfo,
} from './types.js';
import {
  imprintSafeTag,
  imprintResolveTargetFace,
  imprintAssertSolidBrep,
  imprintBuildMaps,
  imprintFaceEdgeIds,
  imprintApplyColors,
  imprintValidatePositiveTolerance,
} from './geometry-helpers.js';
import { imprintClassifySubFaces, imprintVerifyVolumeAndStrict } from './classification.js';
import { imprintCurvesOnFace } from './imprint-curves.js';
import {
  imprintFaceBBox,
  imprintBBoxesOverlap,
  imprintTryPlaneInfo,
  imprintPlanesCoplanar,
  imprintExtractProjectedLoopCurves,
  imprintCoplanarOverlapArea,
  imprintBrepScaleTol,
  imprintSelectFaces,
} from './contact-geometry.js';

export function imprintContactFootprint(
  targetBrep: Brep,
  toolBrep: Brep,
  options: ImprintContactFootprintOptions = {},
): ImprintContactFootprintResult {
  imprintAssertSolidBrep(targetBrep);
  imprintAssertSolidBrep(toolBrep);
  imprintValidatePositiveTolerance(options.contactTolerance, 'contactTolerance');
  imprintValidatePositiveTolerance(options.volumeTolerance, 'volumeTolerance');

  const opId = imprintSafeTag(options.id ?? 'contact_imprint');
  const purpose: ImprintRegionPurpose = options.purpose ?? 'contact-footprint';
  const imprintTag = imprintSafeTag(options.imprintTag ?? 'contact');
  const contactTol =
    options.contactTolerance !== undefined
      ? options.contactTolerance
      : Math.max(0.05, 10 * linearToleranceMM(100));

  const gTol = imprintBrepScaleTol(targetBrep, toolBrep);
  const overlapAreaMin = Math.max(gTol * gTol * 100, 1e-6);
  const targetGFaces = !targetBrep.faces.some(isFacetFace) ? buildAnalyticFaces(targetBrep, gTol) : null;
  const toolGFaces = !toolBrep.faces.some(isFacetFace) ? buildAnalyticFaces(toolBrep, gTol) : null;
  const targetGFaceById = new Map<string, GFace>();
  if (targetGFaces) {
    for (let i = 0; i < targetBrep.faces.length; i++) targetGFaceById.set(targetBrep.faces[i].id, targetGFaces[i]);
  }
  const toolGFaceById = new Map<string, GFace>();
  if (toolGFaces) {
    for (let i = 0; i < toolBrep.faces.length; i++) toolGFaceById.set(toolBrep.faces[i].id, toolGFaces[i]);
  }

  const volumeBefore = brepMassProperties(targetBrep, 1).volume;
  const targetCandidates = imprintSelectFaces(targetBrep, options.targetFaces);
  const toolCandidates = imprintSelectFaces(toolBrep, options.toolFaces);

  const targetMaps = imprintBuildMaps(targetBrep);
  const toolMaps = imprintBuildMaps(toolBrep);

  const toolBoxes = new Map<string, ImprintBBox3>();
  const toolPlanes = new Map<string, ImprintPlaneInfo | null>();
  for (let i = 0; i < toolCandidates.length; i++) {
    const tf = toolCandidates[i];
    toolBoxes.set(tf.id, imprintFaceBBox(toolBrep, tf, toolMaps.loopMap));
    toolPlanes.set(tf.id, imprintTryPlaneInfo(tf));
  }

  let workingBrep = targetBrep;
  const contactPairs: ImprintContactPairRecord[] = [];
  const allSubFaces: ImprintSubFaceRecord[] = [];
  const allPersistentIds: string[] = [];
  const allRegionTags: Record<string, ImprintRegionPurpose> = {};
  let pairIndex = 0;

  for (let ti = 0; ti < targetCandidates.length; ti++) {
    const targetFace = targetCandidates[ti];
    if (isFacetFace(targetFace)) continue;
    const targetBox = imprintFaceBBox(targetBrep, targetFace, targetMaps.loopMap);
    const targetPlane = imprintTryPlaneInfo(targetFace);

    const extractedCurves: Curve[] = [];
    const matchedTools: { readonly toolFaceId: string; readonly mode: 'coplanar-footprint' | 'ssi-intersection'; readonly count: number }[] = [];
    const targetGFace = targetGFaceById.get(targetFace.id);
    const targetFaceArea = targetGFace ? Math.abs(regionArea(targetGFace.region)) : 0;
    let coplanarOverlapAreaSum = 0;

    const coplanarToolEdges = new Set<string>();
    if (targetPlane) {
      for (let ji = 0; ji < toolCandidates.length; ji++) {
        const tf = toolCandidates[ji];
        const tp = toolPlanes.get(tf.id) ?? null;
        if (tp && imprintPlanesCoplanar(targetPlane, tp, contactTol)) {
          const fEdges = imprintFaceEdgeIds(tf, toolMaps.loopMap, toolMaps.coedgeEdgeMap);
          for (const eid of fEdges) coplanarToolEdges.add(eid);
        }
      }
    }

    for (let ji = 0; ji < toolCandidates.length; ji++) {
      const toolFace = toolCandidates[ji];
      if (isFacetFace(toolFace)) continue;
      const toolBox = toolBoxes.get(toolFace.id);
      if (!toolBox || !imprintBBoxesOverlap(targetBox, toolBox, contactTol)) continue;

      const toolPlane = toolPlanes.get(toolFace.id) ?? null;
      if (targetPlane && toolPlane && imprintPlanesCoplanar(targetPlane, toolPlane, contactTol)) {
        const toolGFace = toolGFaceById.get(toolFace.id);
        if (targetGFace && toolGFace) {
          const overlapArea = imprintCoplanarOverlapArea(targetGFace, toolGFace, targetPlane, gTol);
          if (!(overlapArea > overlapAreaMin)) continue;
          coplanarOverlapAreaSum += overlapArea;
        }
        const loopCurves = imprintExtractProjectedLoopCurves(
          toolBrep,
          toolFace,
          toolMaps.loopMap,
          toolMaps.edgeMap,
          toolMaps.coedgeEdgeMap,
          targetPlane,
        );
        if (loopCurves.length > 0) {
          for (let k = 0; k < loopCurves.length; k++) extractedCurves.push(loopCurves[k]);
          matchedTools.push({
            toolFaceId: toolFace.id,
            mode: 'coplanar-footprint',
            count: loopCurves.length,
          });
        }
        continue;
      }

      if (!targetPlane || !toolPlane) {
        if (coplanarToolEdges.size > 0) {
          const tfEdges = imprintFaceEdgeIds(toolFace, toolMaps.loopMap, toolMaps.coedgeEdgeMap);
          let bordersCoplanarCap = false;
          for (const eid of tfEdges) {
            if (coplanarToolEdges.has(eid)) {
              bordersCoplanarCap = true;
              break;
            }
          }
          if (bordersCoplanarCap) continue;
        }
        try {
          const ssi = solveFacePairSSI(targetFace, toolFace, {
            tolerance: Math.min(contactTol, 1e-2),
          });
          let added = 0;
          for (let bi = 0; bi < ssi.branches.length; bi++) {
            const br = ssi.branches[bi];
            const raw3d = br.synchronizedCurve?.curve3d;
            if (!raw3d) continue;
            const ssiCurve: Curve = {
              kind: 'curve',
              id: `${opId}_ssi_${pairIndex}_${bi}`,
              degree: raw3d.degree,
              knots: [...raw3d.knots],
              controlPoints: raw3d.controlPoints.map((p) => [p[0], p[1], p[2]] as Point),
              weights: raw3d.weights ? [...raw3d.weights] : raw3d.controlPoints.map(() => 1),
            };
            const [t0, t1] = curveDomain(ssiCurve);
            const ev = curveEvaluator(ssiCurve);
            if (dist(ev(t1), ev(t0)) > contactTol || dist(ev(0.5 * (t0 + t1)), ev(t0)) > contactTol) {
              extractedCurves.push(ssiCurve);
              added++;
            }
          }
          if (added > 0) {
            matchedTools.push({
              toolFaceId: toolFace.id,
              mode: 'ssi-intersection',
              count: added,
            });
          }
        } catch {
          // Non-intersecting or degenerate pair: skip cleanly.
        }
      }
    }

    if (extractedCurves.length === 0) continue;

    const liveTargetSelector = targetFace.name ?? targetFace.id;
    const stepOpId = `${opId}_p${pairIndex}`;
    try {
      const res = imprintCurvesOnFace(workingBrep, liveTargetSelector, extractedCurves, {
        id: stepOpId,
        purpose,
        imprintTag,
        projection: 'on-surface',
        autoProject: true,
        regionColors: options.regionColors,
        volumeTolerance: options.volumeTolerance,
      });
      workingBrep = res.brep;
      pairIndex++;
      const createdIds = res.subFaces.map((sf) => sf.faceId);
      for (let m = 0; m < matchedTools.length; m++) {
        contactPairs.push({
          targetFaceId: targetFace.id,
          toolFaceId: matchedTools[m].toolFaceId,
          contactMode: matchedTools[m].mode,
          extractedCurveCount: matchedTools[m].count,
          createdSubFaceIds: createdIds,
        });
      }
      for (let k = 0; k < res.subFaces.length; k++) {
        allSubFaces.push(res.subFaces[k]);
        allPersistentIds.push(res.subFaces[k].persistentId);
        allRegionTags[res.subFaces[k].faceId] = res.subFaces[k].purpose;
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const isNoInteriorSplit =
        msg.includes('OFF_FACE') ||
        msg.includes('ON_BOUNDARY') ||
        msg.includes('NO_SPLIT') ||
        msg.includes('did not partition any active sub-face');
      const fullCoverTol = Math.max(overlapAreaMin, 1e-3 * Math.max(1, targetFaceArea));
      if (
        isNoInteriorSplit &&
        targetFaceArea > overlapAreaMin &&
        coplanarOverlapAreaSum >= targetFaceArea - fullCoverTol
      ) {
        const liveFace = imprintResolveTargetFace(workingBrep, liveTargetSelector);
        const baseName = stripPieceSuffix(liveFace.name ?? liveFace.id);
        const { records, colorByFaceId } = imprintClassifySubFaces(
          workingBrep,
          [liveFace.id],
          targetFace.id,
          `${baseName}#${imprintTag}`,
          purpose,
          options.regionColors,
        );
        workingBrep = attachOperationLineage(
          imprintApplyColors(workingBrep, colorByFaceId),
          [workingBrep],
          stepOpId,
          'imprint-face',
        );
        pairIndex++;
        const createdIds = records.map((sf) => sf.faceId);
        for (let m = 0; m < matchedTools.length; m++) {
          if (matchedTools[m].mode !== 'coplanar-footprint') continue;
          contactPairs.push({
            targetFaceId: targetFace.id,
            toolFaceId: matchedTools[m].toolFaceId,
            contactMode: matchedTools[m].mode,
            extractedCurveCount: matchedTools[m].count,
            createdSubFaceIds: createdIds,
          });
        }
        for (let k = 0; k < records.length; k++) {
          allSubFaces.push(records[k]);
          allPersistentIds.push(records[k].persistentId);
          allRegionTags[records[k].faceId] = records[k].purpose;
        }
      }
    }
  }

  if (contactPairs.length === 0) {
    throw new BrepError(
      'GEOMETRY',
      'face imprint: no mating contact footprint was found between targetBrep and toolBrep',
    );
  }

  const { volumeAfter, volumeDelta, strictCheck } = imprintVerifyVolumeAndStrict(
    workingBrep,
    volumeBefore,
    options.volumeTolerance,
  );

  return {
    brep: workingBrep,
    contactPairs,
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
