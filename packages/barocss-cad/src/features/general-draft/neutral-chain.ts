/**
 * General Draft Engine (#3491) — Pillar 1: Neutral-Plane Draft with G1 Tangent Propagation.
 */
import {
  BrepError,
  checkBrep,
  type Brep,
  type BrepEdge,
  type BrepFace,
} from '../../brep/brep-core.js';
import { attachOperationLineage } from '../../brep/brep-lineage.js';
import { indexById } from '../../core/kernel-ssot-utils.js';
import { geometryScaleMM } from '../../numeric-policy.js';
import { draftCircularWallIfAdmitted } from '../bored-cap-offset.js';
import { draftPlanarWallGroup } from '../planar-group-draft.js';
import { draftTangentCurvedWallGroup } from '../tangent-curved-draft.js';
import type {
  DraftTangentChainOptions,
  DraftTangentChainReport,
  NeutralPlaneDraftOptions,
  NeutralPlaneDraftResult,
} from './types.js';
import {
  assertDraftArgs,
  classifyWallFaceKind,
  draftFail,
  ensureNamedFacesAndEdges,
  fmtD,
  isFacePerpendicularToPull,
  measureRailNormalAngleDeg,
  normalizePullDir,
  resolveFaceMatches,
  resolveNeutralCoord,
  safeId,
  safeVolume,
  stableEdgeName,
  stableFaceName,
  validateAngleDeg,
} from './common.js';

export function analyzeDraftTangentChain(
  brep: Brep,
  options: DraftTangentChainOptions,
): DraftTangentChainReport {
  assertDraftArgs<DraftTangentChainOptions>(brep, options);
  const pullDir = normalizePullDir(options.pullDirection);
  const tolDeg = options.tangentToleranceDeg ?? 2.0;
  if (!Number.isFinite(tolDeg) || tolDeg < 0 || tolDeg > 45) {
    throw new BrepError('INPUT', `[INVALID_INPUT] tangentToleranceDeg must be in [0, 45] (got ${fmtD(tolDeg)}).`);
  }
  const propagate = options.propagate ?? true;
  const scaleMM = geometryScaleMM(brep.vertices.map(v => v.point));
  const seeds = resolveFaceMatches(brep, options.seedFaces);

  const faceById = indexById(brep.faces);
  const loopById = indexById(brep.loops);
  const coedgeById = indexById(brep.coedges);
  const edgeById = indexById(brep.edges);

  const edgeFaces = new Map<string, string[]>();
  for (const co of brep.coedges) {
    const lp = loopById.get(co.loop);
    if (!lp) continue;
    let list = edgeFaces.get(co.edge);
    if (!list) {
      list = [];
      edgeFaces.set(co.edge, list);
    }
    if (!list.includes(lp.face)) list.push(lp.face);
  }

  const faceAdjEdges = new Map<string, BrepEdge[]>();
  for (const f of brep.faces) {
    const edges: BrepEdge[] = [];
    const seenE = new Set<string>();
    for (const lid of f.loops) {
      const lp = loopById.get(lid);
      if (!lp) continue;
      for (const cid of lp.coedges) {
        const co = coedgeById.get(cid);
        if (!co || seenE.has(co.edge)) continue;
        seenE.add(co.edge);
        const ed = edgeById.get(co.edge);
        if (ed) edges.push(ed);
      }
    }
    faceAdjEdges.set(f.id, edges);
  }

  const seedSet = new Set(seeds.map(f => f.id));
  const visited = new Set<string>(seedSet);
  const ordered: BrepFace[] = [...seeds];
  const queue: BrepFace[] = [...seeds];
  const tangentLinks: { edgeName: string; faceA: string; faceB: string; normalAngleDeg: number }[] = [];
  const seenLinkEdges = new Set<string>();

  if (propagate) {
    while (queue.length > 0) {
      const cur = queue.shift()!;
      for (const edge of faceAdjEdges.get(cur.id) ?? []) {
        const inc = edgeFaces.get(edge.id) ?? [];
        if (inc.length !== 2) continue;
        const otherId = inc[0] === cur.id ? inc[1] : inc[0];
        const other = faceById.get(otherId);
        if (!other) continue;
        if (!isFacePerpendicularToPull(other, pullDir, scaleMM)) continue;

        const angDeg = measureRailNormalAngleDeg(brep, edge, cur, other, pullDir, scaleMM);
        if (angDeg === null || angDeg > tolDeg) continue;

        if (!seenLinkEdges.has(edge.id)) {
          seenLinkEdges.add(edge.id);
          tangentLinks.push({
            edgeName: stableEdgeName(edge),
            faceA: stableFaceName(cur),
            faceB: stableFaceName(other),
            normalAngleDeg: angDeg,
          });
        }
        if (!visited.has(other.id)) {
          visited.add(other.id);
          ordered.push(other);
          queue.push(other);
        }
      }
    }
  }

  const degreeByFace = new Map<string, number>();
  for (const lk of tangentLinks) {
    degreeByFace.set(lk.faceA, (degreeByFace.get(lk.faceA) ?? 0) + 1);
    degreeByFace.set(lk.faceB, (degreeByFace.get(lk.faceB) ?? 0) + 1);
  }
  const isClosedLoop = ordered.length > 1
    ? ordered.every(f => (degreeByFace.get(stableFaceName(f)) ?? 0) >= 2)
    : false;

  const faceKinds: Record<string, 'plane' | 'cylinder' | 'spline' | 'other'> = {};
  for (const f of ordered) {
    faceKinds[stableFaceName(f)] = classifyWallFaceKind(f, scaleMM);
  }

  return {
    pullDirection: pullDir,
    seedFaceNames: seeds.map(stableFaceName),
    propagatedFaceNames: ordered.map(stableFaceName),
    addedFaceNames: ordered.filter(f => !seedSet.has(f.id)).map(stableFaceName),
    faceKinds,
    tangentLinks,
    isClosedLoop,
  };
}

export function draftWallsNeutralPlane(
  brep: Brep,
  options: NeutralPlaneDraftOptions,
): NeutralPlaneDraftResult {
  assertDraftArgs<NeutralPlaneDraftOptions>(brep, options);
  const working = ensureNamedFacesAndEdges(brep);
  const pullDir = normalizePullDir(options.pullDirection);
  const angleRad = validateAngleDeg(options.angleDeg, 'angleDeg');
  const opId = safeId(options.id ?? 'general_draft_neutral');
  const volBefore = safeVolume(working);

  const chain = analyzeDraftTangentChain(working, {
    seedFaces: options.faces,
    pullDirection: pullDir,
    propagate: options.tangentPropagation ?? true,
    tangentToleranceDeg: options.tangentToleranceDeg ?? 2.0,
  });

  const neutralS = resolveNeutralCoord(working, pullDir, options.neutralPlane);
  const allPlanar = chain.propagatedFaceNames.every(n => chain.faceKinds[n] === 'plane');
  const allCylinder = chain.propagatedFaceNames.every(n => chain.faceKinds[n] === 'cylinder');
  const isCardinalZ = Math.abs(Math.abs(pullDir[2]) - 1) <= 1e-9 && Math.abs(pullDir[0]) <= 1e-9 && Math.abs(pullDir[1]) <= 1e-9;

  let drafted: Brep | undefined;
  if (allPlanar) {
    drafted = draftPlanarWallGroup(working, chain.propagatedFaceNames, pullDir, neutralS, angleRad, opId, draftFail);
  }
  if (!drafted && allCylinder && isCardinalZ) {
    const zAxis = pullDir[2] > 0 ? 'z' : '-z';
    const worldNeutralZ = pullDir[2] > 0 ? neutralS : -neutralS;
    drafted = draftCircularWallIfAdmitted(working, chain.propagatedFaceNames, angleRad, zAxis, worldNeutralZ);
  }
  if (!drafted) {
    drafted = draftTangentCurvedWallGroup(working, chain.propagatedFaceNames, pullDir, neutralS, angleRad, opId, draftFail);
  }
  if (!drafted) {
    throw new BrepError(
      'GEOMETRY',
      `Neutral-plane draft could not construct valid geometry for faces [${chain.propagatedFaceNames.join(', ')}].`,
    );
  }

  const check = checkBrep(drafted, { strict: true });
  if (!check.valid) {
    throw new BrepError('GEOMETRY', `Neutral-plane draft produced invalid B-rep: ${check.issues[0] ?? 'unknown issue'}`);
  }
  const withLineage = attachOperationLineage(drafted, [brep], opId, 'draft');
  const volAfter = safeVolume(withLineage);

  return {
    brep: withLineage,
    operation: 'general-draft-neutral-plane',
    pullDirection: pullDir,
    angleDeg: options.angleDeg,
    neutralCoordinateMM: neutralS,
    seedFaceNames: chain.seedFaceNames,
    draftedFaceNames: chain.propagatedFaceNames,
    propagatedFaceNames: chain.addedFaceNames,
    chain,
    volumeBeforeMM3: volBefore,
    volumeAfterMM3: volAfter,
    volumeDeltaMM3: volAfter - volBefore,
    check,
  };
}
