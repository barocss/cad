/**
 * General Draft Engine (#3491) — Pillar 3: Fillet-Aware Pre-Filleted Wall Draft (Un-Fillet -> Draft -> Re-Fillet).
 */
import { BrepError, checkBrep, type Brep } from '../../brep/brep-core.js';
import { faceGeometry } from '../../brep/analytic-boolean.js';
import { attachOperationLineage } from '../../brep/brep-lineage.js';
import { finishBrepEdges } from '../../blend/edge-finish.js';
import { indexById } from '../../core/kernel-ssot-utils.js';
import { dot, unit } from '../../core/vec3.js';
import { geometryScaleMM } from '../../numeric-policy.js';
import type { Point } from '../../types.js';
import {
  deleteFacesAndHeal,
  recognizeDirectFeatures,
  type RecognizedDirectFeature,
} from '../direct-modeling.js';
import type {
  PreFilletedDraftBlendRecord,
  PreFilletedWallDraftOptions,
  PreFilletedWallDraftResult,
} from './types.js';
import {
  assertDraftArgs,
  collectFaceEdgeIdSet,
  ensureNamedFacesAndEdges,
  findFaceByNameOrNormal,
  fmtD,
  normalizePullDir,
  resolveFaceMatches,
  safeId,
  safeVolume,
  stableEdgeName,
  stableFaceName,
  validateAngleDeg,
} from './common.js';
import { draftWallsNeutralPlane } from './neutral-chain.js';

function classifyBlendPlacement(
  feat: RecognizedDirectFeature,
  brep: Brep,
  pullDir: Point,
  scaleMM: number,
): 'top' | 'bottom' | 'side' {
  if (feat.axis && Math.abs(Math.abs(dot(unit(feat.axis), pullDir)) - 1) <= 0.15) {
    return 'side';
  }
  let sMin = Infinity;
  let sMax = -Infinity;
  for (const v of brep.vertices) {
    const s = dot(v.point, pullDir);
    if (s < sMin) sMin = s;
    if (s > sMax) sMax = s;
  }
  const midS = 0.5 * (sMin + sMax);
  if (feat.origin) {
    return dot(feat.origin, pullDir) >= midS ? 'top' : 'bottom';
  }
  for (const sn of feat.supportFaceNames) {
    const f = brep.faces.find(cand => stableFaceName(cand) === sn || cand.id === sn);
    if (!f) continue;
    try {
      const g = faceGeometry(f, scaleMM);
      if (g.kind === 'plane' && Math.abs(dot(g.n, pullDir)) > 0.9) {
        return dot(g.n, pullDir) > 0 ? 'top' : 'bottom';
      }
    } catch {
      // ignore
    }
  }
  return 'top';
}

function findSharedEdgeForReblend(
  brep: Brep,
  supportFaceNames: readonly [string, string],
  supportNormals: readonly [Point, Point],
): string | null {
  const scaleMM = geometryScaleMM(brep.vertices.map(v => v.point));
  const loopById = indexById(brep.loops);
  const coedgeById = indexById(brep.coedges);
  const edgeById = indexById(brep.edges);

  const faceA = findFaceByNameOrNormal(brep, supportFaceNames[0], supportNormals[0], scaleMM);
  if (!faceA) return null;
  const faceB = findFaceByNameOrNormal(brep, supportFaceNames[1], supportNormals[1], scaleMM, faceA.id);
  if (!faceB) return null;

  const edgesA = collectFaceEdgeIdSet(faceA, loopById, coedgeById);
  for (const eid of collectFaceEdgeIdSet(faceB, loopById, coedgeById)) {
    if (edgesA.has(eid)) {
      const ed = edgeById.get(eid);
      return ed ? stableEdgeName(ed) : eid;
    }
  }
  return null;
}

export function draftPreFilletedWalls(
  brep: Brep,
  options: PreFilletedWallDraftOptions,
): PreFilletedWallDraftResult {
  assertDraftArgs<PreFilletedWallDraftOptions>(brep, options);
  const working = ensureNamedFacesAndEdges(brep);
  const pullDir = normalizePullDir(options.pullDirection);
  validateAngleDeg(options.angleDeg, 'angleDeg');
  const g2Tension = options.g2Tension ?? 0.5;
  if (!(Number.isFinite(g2Tension) && g2Tension > 0 && g2Tension < 1)) {
    throw new BrepError('INPUT', `[INVALID_INPUT] g2Tension must lie in (0, 1) (got ${fmtD(g2Tension)}).`);
  }
  const radiusScale = options.filletRadiusScale ?? 1.0;
  if (!(Number.isFinite(radiusScale) && radiusScale > 0)) {
    throw new BrepError('INPUT', `[INVALID_INPUT] filletRadiusScale must be positive (got ${fmtD(radiusScale)}).`);
  }
  if (options.overrideFilletRadiusMM !== undefined && !(Number.isFinite(options.overrideFilletRadiusMM) && options.overrideFilletRadiusMM > 0)) {
    throw new BrepError('INPUT', `[INVALID_INPUT] overrideFilletRadiusMM must be positive (got ${fmtD(options.overrideFilletRadiusMM)}).`);
  }

  const includeChamfers = options.includeChamfers ?? true;
  const opId = safeId(options.id ?? 'general_draft_prefilleted');
  const volBefore = safeVolume(working);
  const scaleMM = geometryScaleMM(working.vertices.map(v => v.point));

  const targetFaces = resolveFaceMatches(working, options.faces);
  const targetNameSet = new Set(targetFaces.map(stableFaceName));

  const loopById = indexById(working.loops);
  const coedgeById = indexById(working.coedges);
  const faceById = indexById(working.faces);
  const faceNeighbors = new Map<string, Set<string>>();
  for (const f of working.faces) {
    const nSet = new Set<string>();
    for (const lid of f.loops) {
      const lp = loopById.get(lid);
      if (!lp) continue;
      for (const cid of lp.coedges) {
        const co = coedgeById.get(cid);
        if (!co?.twin) continue;
        const tw = coedgeById.get(co.twin);
        if (!tw) continue;
        const nbLoop = loopById.get(tw.loop);
        if (nbLoop && nbLoop.face !== f.id) nSet.add(nbLoop.face);
      }
    }
    faceNeighbors.set(f.id, nSet);
  }

  const rec = recognizeDirectFeatures(working);
  const detectedBlends: PreFilletedDraftBlendRecord[] = [];

  for (const feat of rec.features) {
    if (feat.kind !== 'fillet' && !(includeChamfers && feat.kind === 'chamfer')) continue;
    if (feat.supportFaceNames.length !== 2) continue;

    const touchedNames = new Set<string>(feat.supportFaceNames);
    for (const fid of feat.faceIds) {
      for (const nbId of faceNeighbors.get(fid) ?? []) {
        const nb = faceById.get(nbId);
        if (nb) touchedNames.add(stableFaceName(nb));
      }
    }
    const touchesTarget = [...targetNameSet].some(tn => touchedNames.has(tn));
    if (!touchesTarget) continue;

    const sup0 = working.faces.find(f => stableFaceName(f) === feat.supportFaceNames[0] || f.id === feat.supportFaceNames[0]);
    const sup1 = working.faces.find(f => stableFaceName(f) === feat.supportFaceNames[1] || f.id === feat.supportFaceNames[1]);
    if (!sup0 || !sup1) continue;
    const g0 = faceGeometry(sup0, scaleMM);
    const g1 = faceGeometry(sup1, scaleMM);
    if (g0.kind !== 'plane' || g1.kind !== 'plane') continue;

    const sizeMM = feat.kind === 'fillet' ? (feat.radiusMM ?? 0) : (feat.widthMM ?? 0);
    if (!(sizeMM > 1e-4)) continue;

    detectedBlends.push({
      featureId: feat.id,
      kind: feat.kind,
      placement: classifyBlendPlacement(feat, working, pullDir, scaleMM),
      continuity: feat.kind === 'fillet' ? (options.continuityOverride ?? feat.continuity ?? 'G1') : 'G1',
      sizeMM,
      supportFaceNames: [feat.supportFaceNames[0], feat.supportFaceNames[1]],
      supportNormals: [g0.n, g1.n],
      faceNames: [...feat.faceNames],
    });
  }

  const edgeById = indexById(working.edges);
  const faceVertsById = new Map<string, Set<string>>();
  for (const f of working.faces) {
    const vSet = new Set<string>();
    for (const lid of f.loops) {
      const lp = loopById.get(lid);
      if (!lp) continue;
      for (const cid of lp.coedges) {
        const co = coedgeById.get(cid);
        const edge = co ? edgeById.get(co.edge) : undefined;
        if (edge) {
          vSet.add(edge.vertices[0]);
          vSet.add(edge.vertices[1]);
        }
      }
    }
    faceVertsById.set(f.id, vSet);
  }
  const faceIdByStableName = new Map(working.faces.map(f => [stableFaceName(f), f.id]));
  const blendVertSets = detectedBlends.map(b => {
    const verts = new Set<string>();
    for (const fn of b.faceNames) {
      const fid = faceIdByStableName.get(fn) ?? fn;
      for (const v of faceVertsById.get(fid) ?? []) verts.add(v);
    }
    return verts;
  });
  const parent = detectedBlends.map((_, idx) => idx);
  const findRoot = (x: number): number => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  for (let i = 0; i < detectedBlends.length; i++) {
    for (let j = i + 1; j < detectedBlends.length; j++) {
      let shares = false;
      for (const v of blendVertSets[i]) {
        if (blendVertSets[j].has(v)) { shares = true; break; }
      }
      if (shares) {
        const ri = findRoot(i), rj = findRoot(j);
        if (ri !== rj) parent[rj] = ri;
      }
    }
  }
  const blendGroups = new Map<number, PreFilletedDraftBlendRecord[]>();
  for (let i = 0; i < detectedBlends.length; i++) {
    const r = findRoot(i);
    let grp = blendGroups.get(r);
    if (!grp) { grp = []; blendGroups.set(r, grp); }
    grp.push(detectedBlends[i]);
  }

  let sharpBrep = working;
  let unfilletedCount = 0;
  let grpSeq = 0;
  for (const grp of blendGroups.values()) {
    const grpFaceNames = [...new Set(grp.flatMap(b => b.faceNames))];
    const unb = deleteFacesAndHeal(sharpBrep, grpFaceNames, {
      id: `${opId}_unfillet_${grpSeq++}`,
      expandCoaxial: false,
    });
    sharpBrep = ensureNamedFacesAndEdges(unb.brep);
    unfilletedCount += grp.length;
  }
  const sharpIntermediateCheck = checkBrep(sharpBrep, { strict: true });
  if (!sharpIntermediateCheck.valid) {
    throw new BrepError(
      'GEOMETRY',
      `Un-fillet intermediate B-rep failed strict check: ${sharpIntermediateCheck.issues[0] ?? 'unknown issue'}`,
    );
  }

  const draftedRes = draftWallsNeutralPlane(sharpBrep, {
    faces: [...targetNameSet],
    pullDirection: pullDir,
    angleDeg: options.angleDeg,
    neutralPlane: options.neutralPlane,
    tangentPropagation: options.tangentPropagation ?? true,
    tangentToleranceDeg: options.tangentToleranceDeg,
    id: `${opId}_draft`,
  });
  const draftedSharpCheck = draftedRes.check;
  let currentBrep = ensureNamedFacesAndEdges(draftedRes.brep);

  const reappliedEdgeNames: string[] = [];
  const restoredContinuities: ('G1' | 'G2' | 'chamfer')[] = [];

  // Group re-applied blends with matching (kind, targetSize, continuity) so adjacent corners
  // and closed loops fillet/chamfer cleanly in a single topological pass.
  const reapplyGroups: {
    readonly key: string;
    readonly kind: 'fillet' | 'chamfer';
    readonly targetSize: number;
    readonly continuity: 'G1' | 'G2';
    readonly items: PreFilletedDraftBlendRecord[];
  }[] = [];
  const reapplyByKey = new Map<string, (typeof reapplyGroups)[number]>();
  for (const b of detectedBlends) {
    const targetSize = b.kind === 'fillet'
      ? (options.overrideFilletRadiusMM ?? b.sizeMM * radiusScale)
      : b.sizeMM;
    const key = `${b.kind}:${targetSize.toFixed(6)}:${b.continuity}`;
    let grp = reapplyByKey.get(key);
    if (!grp) {
      grp = { key, kind: b.kind, targetSize, continuity: b.continuity, items: [] };
      reapplyByKey.set(key, grp);
      reapplyGroups.push(grp);
    }
    grp.items.push(b);
  }

  let refilletSeq = 0;
  for (const grp of reapplyGroups) {
    const finishOpts = grp.kind === 'fillet' && grp.continuity === 'G2'
      ? { shape: { kind: 'g2' as const, tension: g2Tension } }
      : {};
    const resolvedEdges: string[] = [];
    for (const b of grp.items) {
      const edgeName = findSharedEdgeForReblend(currentBrep, b.supportFaceNames, b.supportNormals);
      if (!edgeName) {
        throw new BrepError(
          'GEOMETRY',
          `Unable to locate drafted sharp edge between support faces [${b.supportFaceNames.join(', ')}] for re-fillet.`,
        );
      }
      if (!resolvedEdges.includes(edgeName)) resolvedEdges.push(edgeName);
    }
    try {
      currentBrep = ensureNamedFacesAndEdges(
        finishBrepEdges(currentBrep, resolvedEdges, grp.targetSize, grp.kind, `${opId}_refillet_${refilletSeq++}`, finishOpts),
      );
      for (let k = 0; k < grp.items.length; k++) {
        reappliedEdgeNames.push(resolvedEdges[Math.min(k, resolvedEdges.length - 1)]);
        restoredContinuities.push(grp.kind === 'chamfer' ? 'chamfer' : grp.continuity);
      }
    } catch (batchErr) {
      if (grp.items.length <= 1) throw batchErr;
      for (const b of grp.items) {
        const edgeName = findSharedEdgeForReblend(currentBrep, b.supportFaceNames, b.supportNormals);
        if (!edgeName) {
          throw new BrepError(
            'GEOMETRY',
            `Unable to locate drafted sharp edge between support faces [${b.supportFaceNames.join(', ')}] for re-fillet.`,
          );
        }
        currentBrep = ensureNamedFacesAndEdges(
          finishBrepEdges(currentBrep, [edgeName], grp.targetSize, grp.kind, `${opId}_refillet_${refilletSeq++}`, finishOpts),
        );
        reappliedEdgeNames.push(edgeName);
        restoredContinuities.push(grp.kind === 'chamfer' ? 'chamfer' : grp.continuity);
      }
    }
  }

  const finalCheck = checkBrep(currentBrep, { strict: true });
  if (!finalCheck.valid) {
    throw new BrepError(
      'GEOMETRY',
      `Pre-filleted wall draft final B-rep failed strict check: ${finalCheck.issues[0] ?? 'unknown issue'}`,
    );
  }
  const finalBrep = attachOperationLineage(currentBrep, [brep], opId, 'draft');
  const volAfter = safeVolume(finalBrep);

  return {
    brep: finalBrep,
    operation: 'general-draft-pre-filleted',
    pullDirection: pullDir,
    angleDeg: options.angleDeg,
    neutralCoordinateMM: draftedRes.neutralCoordinateMM,
    draftedFaceNames: draftedRes.draftedFaceNames,
    detectedBlends,
    unfilletedCount,
    reappliedEdgeNames,
    restoredContinuities,
    sharpIntermediateCheck,
    draftedSharpCheck,
    volumeBeforeMM3: volBefore,
    volumeAfterMM3: volAfter,
    volumeDeltaMM3: volAfter - volBefore,
    check: finalCheck,
  };
}
