import { BrepError, checkBrep, type Brep, type BrepCheckReport, type BrepFace } from '../../brep/brep-core.js';
import { formatSplitQualifiedFaceId, qualifySplitFaceNeighborhoods } from '../../brep/brep-lineage.js';
import { brepMassProperties } from '../../brep/solid-mass.js';
import { splitFaceAlongCurve } from '../../brep/analytic-boolean.js';
import type { Curve, Point } from '../../types.js';
import { isFiniteNum } from '../../core/kernel-ssot-utils.js';
import type { ImprintRegionPurpose, ImprintRegionRole, ImprintFaceOptions, ImprintSubFaceRecord } from './types.js';
import {
  imprintBuildMaps,
  imprintFaceEdgeIds,
  imprintFaceAreaAndCentroid,
  imprintResolveColorForSubFace,
} from './geometry-helpers.js';

export function imprintTrySequentialCellularSplit(
  brep: Brep,
  initialFaceId: string,
  curves: readonly Curve[],
  opId: string,
): { readonly brep: Brep; readonly pieceFaceIds: readonly string[]; readonly passes: number } {
  let workingBrep = brep;
  let activeFaces: string[] = [initialFaceId];
  let passes = 0;

  for (let ci = 0; ci < curves.length; ci++) {
    const curve = curves[ci];
    const nextActive: string[] = [];
    let splitApplied = false;

    for (let fi = 0; fi < activeFaces.length; fi++) {
      const candidateFaceId = activeFaces[fi];
      try {
        const res = splitFaceAlongCurve(workingBrep, candidateFaceId, [curve], {
          id: `${opId}_c${ci}_f${fi}`,
        });
        workingBrep = res.brep;
        for (let pi = 0; pi < res.pieces.length; pi++) {
          for (let k = 0; k < res.pieces[pi].faces.length; k++) {
            nextActive.push(res.pieces[pi].faces[k]);
          }
        }
        splitApplied = true;
        passes++;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (
          msg.includes('OFF_FACE') ||
          msg.includes('NO_SPLIT') ||
          msg.includes('ON_BOUNDARY')
        ) {
          nextActive.push(candidateFaceId);
          continue;
        }
        throw err;
      }
    }

    if (!splitApplied) {
      throw new BrepError(
        'GEOMETRY',
        `face imprint: curve[${ci}] did not partition any active sub-face of "${initialFaceId}"`,
      );
    }
    activeFaces = nextActive;
  }

  return { brep: workingBrep, pieceFaceIds: activeFaces, passes };
}

export function imprintResolvePieceFace(
  brep: Brep,
  pieceRef: string,
  faceMap: ReadonlyMap<string, BrepFace>,
): BrepFace | undefined {
  const direct = faceMap.get(pieceRef);
  if (direct) return direct;
  for (let i = 0; i < brep.faces.length; i++) {
    if (brep.faces[i].name === pieceRef) return brep.faces[i];
  }
  return undefined;
}

export function imprintClassifySubFaces(
  brep: Brep,
  pieceFaceRefs: readonly string[],
  sourceFaceId: string,
  basePersistentPrefix: string,
  purpose: ImprintRegionPurpose,
  regionColors: ImprintFaceOptions['regionColors'],
): {
  readonly records: readonly ImprintSubFaceRecord[];
  readonly colorByFaceId: ReadonlyMap<string, string>;
} {
  const { faceMap, loopMap, coedgeEdgeMap } = imprintBuildMaps(brep);
  const neighborhoods = qualifySplitFaceNeighborhoods(brep);

  const resolvedFaces: BrepFace[] = [];
  const seenFaceIds = new Set<string>();
  for (let i = 0; i < pieceFaceRefs.length; i++) {
    const face = imprintResolvePieceFace(brep, pieceFaceRefs[i], faceMap);
    if (face && !seenFaceIds.has(face.id)) {
      seenFaceIds.add(face.id);
      resolvedFaces.push(face);
    }
  }

  const edgeSets = new Map<string, Set<string>>();
  const innerLoopFlags = new Map<string, boolean>();
  const metricsMap = new Map<string, { readonly area: number; readonly centroid: Point; readonly hasInnerLoop: boolean }>();

  for (let i = 0; i < resolvedFaces.length; i++) {
    const face = resolvedFaces[i];
    edgeSets.set(face.id, imprintFaceEdgeIds(face, loopMap, coedgeEdgeMap));
    const metrics = imprintFaceAreaAndCentroid(brep, face, loopMap);
    metricsMap.set(face.id, metrics);
    innerLoopFlags.set(face.id, metrics.hasInnerLoop);
  }

  const outerComplements = new Set<string>();
  for (let i = 0; i < resolvedFaces.length; i++) {
    const fid = resolvedFaces[i].id;
    if (innerLoopFlags.get(fid)) outerComplements.add(fid);
  }

  const records: ImprintSubFaceRecord[] = [];
  const colorByFaceId = new Map<string, string>();

  for (let i = 0; i < resolvedFaces.length; i++) {
    const face = resolvedFaces[i];
    const fid = face.id;
    const metrics = metricsMap.get(fid) ?? { area: 0, centroid: [0, 0, 0] as Point, hasInnerLoop: false };
    const myEdges = edgeSets.get(fid) ?? new Set<string>();

    let role: ImprintRegionRole = 'partition';
    if (outerComplements.has(fid)) {
      role = 'outer-complement';
    } else if (outerComplements.size > 0 && myEdges.size > 0) {
      let allSharedWithOuter = true;
      for (const eid of myEdges) {
        let shared = false;
        for (const outerId of outerComplements) {
          const outerEdges = edgeSets.get(outerId);
          if (outerEdges && outerEdges.has(eid)) {
            shared = true;
            break;
          }
        }
        if (!shared) {
          allSharedWithOuter = false;
          break;
        }
      }
      if (allSharedWithOuter) role = 'interior-island';
    }

    const nb = neighborhoods.get(fid);
    const adjacentFaces = nb ? nb.adjacentFaces : [];
    const qualifiedId = nb ? nb.qualifiedId : formatSplitQualifiedFaceId(fid, adjacentFaces);
    const persistentId = `${basePersistentPrefix}_${i + 1}`;
    const color = imprintResolveColorForSubFace(regionColors, role, i);
    if (color) colorByFaceId.set(fid, color);

    records.push({
      faceId: fid,
      name: face.name ?? fid,
      persistentId,
      qualifiedId,
      sourceFaceId,
      role,
      purpose,
      area: metrics.area,
      centroid: metrics.centroid,
      loopCount: face.loops.length,
      hasInnerLoop: metrics.hasInnerLoop,
      adjacentFaces,
      ...(color ? { color } : {}),
    });
  }

  return { records, colorByFaceId };
}

export function imprintVerifyVolumeAndStrict(
  resultBrep: Brep,
  volumeBefore: number,
  volumeTolerance?: number,
): { readonly volumeAfter: number; readonly volumeDelta: number; readonly strictCheck: BrepCheckReport } {
  const strictCheck = checkBrep(resultBrep, { strict: true });
  if (!strictCheck.valid) {
    throw new BrepError(
      'TOPOLOGY',
      `face imprint: strict B-Rep validation failed: ${strictCheck.issues.slice(0, 3).join('; ')}`,
    );
  }
  const volumeAfter = brepMassProperties(resultBrep, 1).volume;
  const volumeDelta = Math.abs(volumeAfter - volumeBefore);
  const tol =
    isFiniteNum(volumeTolerance) && volumeTolerance > 0
      ? volumeTolerance
      : Math.max(1e-3, Math.abs(volumeBefore) * 1e-4);
  if (volumeDelta > tol) {
    throw new BrepError(
      'GEOMETRY',
      `face imprint: non-destructive volume check failed (ΔV=${volumeDelta.toExponential(3)} mm^3 > tol=${tol.toExponential(3)} mm^3)`,
    );
  }
  return { volumeAfter, volumeDelta, strictCheck };
}

/**
 * Non-destructively partitions a B-Rep face (planar, cylindrical, or NURBS) along one or more curves
 * via cellular co-refinement without changing solid volume.
 *
 * Preserves deterministic persistent sub-face IDs, operation lineage, neighborhood qualification,
 * and strict `checkBrep({ strict: true })` manifold validity for FEA boundary loads, thermal pads,
 * decals, and two-tone appearances.
 */
