import type { Brep, BrepEdge } from '../../brep/brep-core.js';
import { type KernelDiagnostic, makeDiagnostic } from '../../core/barocss-error.js';
import { dot, len, unit, subScaled, dir3, len2 } from '../../core/vec3.js';
import type { Point, XY } from '../../types.js';
import {
  findDownstreamPlanarFace,
  isCliffEndConcave,
  solveCliffSection,
  solveSmoothFilletOverflowSection,
} from '../cliff-fillet.js';
import { convexAt, intoFaces, isStraightCurve, planeReach } from '../edge-finish-reach.js';
import { recognizeDirectFeatures } from '../../brep/direct-heal.js';
import type {
  FilletOverflowStrategy,
  PostBooleanChainHealOptions,
  FilletOverflowEdgeAnalysis,
  FilletOverflowAnalysisReport,
} from './types.js';
import {
  buildRolloverTopology,
  computeEdgeEndpointFrames,
  classifySeamKind,
  evaluateEdgeDihedral,
} from './topology.js';
import { healPostBooleanFilletChains } from './chain-heal.js';
import { estimateCurvedSeamFaceReachMM } from './curved-reach.js';

export function projectDownstreamForOverflow(
  info: ReturnType<typeof findDownstreamPlanarFace>,
  u: Point,
  v: Point,
): { readonly n: XY; readonly w: XY; readonly reach: number; readonly concave: boolean } | null {
  if (!info) return null;
  const n2: XY = [dot(info.normal, u), dot(info.normal, v)];
  const w2: XY = [dot(info.wDownstream, u), dot(info.wDownstream, v)];
  const nLen = len2(n2);
  const wLen = len2(w2);
  if (!(nLen > 1e-6 && wLen > 1e-6)) return null;
  return {
    n: [n2[0] / nLen, n2[1] / nLen],
    w: [w2[0] / wLen, w2[1] / wLen],
    reach: info.reachDownstream,
    concave: info.concave,
  };
}

export function collectConsumableBlendFaceNames(body: Brep): Set<string> {
  const names = new Set<string>();
  try {
    const recognized = recognizeDirectFeatures(body);
    for (let i = 0; i < recognized.features.length; i++) {
      const feat = recognized.features[i];
      if (feat.kind === 'chamfer' || feat.kind === 'fillet') {
        for (let j = 0; j < feat.faceNames.length; j++) {
          names.add(feat.faceNames[j]);
        }
      }
    }
  } catch {
    // Non-fatal: fall back to geometric reach analysis.
  }
  return names;
}

/**
 * Pillar 2 (Analysis): Evaluates each selected edge's face reaches against `radiusMM`,
 * classifies face consumption / cliff roll-over / smooth overflow / prior-bevel defeaturing,
 * and returns deterministic strategy recommendations and structured `KernelDiagnostic`s.
 */
export function analyzeFilletOverflow(
  body: Brep,
  edgeNames: readonly string[],
  radiusMM: number,
  options: PostBooleanChainHealOptions = {},
): FilletOverflowAnalysisReport {
  if (!(Number.isFinite(radiusMM) && radiusMM > 0)) {
    const diag: KernelDiagnostic = {
      diagnosticCode: 'INVALID_RADIUS',
      entityIds: [...edgeNames],
      ...(Number.isFinite(radiusMM) ? { measured: radiusMM } : {}),
      unit: 'mm',
      recoveryHint: 'Fillet radius must be a finite positive value in millimetres.',
    };
    return {
      radiusMM,
      feasible: false,
      recommendedStrategy: 'unfeasible',
      maxDirectRadiusMM: 0,
      edges: [],
      consumedFaceNames: [],
      diagnostics: [diag],
    };
  }

  const topo = buildRolloverTopology(body);
  const heal = healPostBooleanFilletChains(body, edgeNames, {
    ...options,
    dropTangentSeams: false,
  });
  const consumableBlendFaces = collectConsumableBlendFaceNames(body);
  let curvedLoopById: Map<string, Brep['loops'][number]> | null = null;
  let curvedCoById: Map<string, Brep['coedges'][number]> | null = null;
  const entries: FilletOverflowEdgeAnalysis[] = [];
  const consumedFaces = new Set<string>();
  const diagnostics: KernelDiagnostic[] = [];
  let minDirectRadius = Infinity;
  let hasSmoothOverflow = false;
  let hasCliffRollover = false;
  let hasConsumeNarrow = false;
  let hasUnfeasible = false;
  let nonTangentCount = 0;

  if (heal.unresolvedInputs.length > 0) {
    diagnostics.push(makeDiagnostic('SELECTION_NOT_FOUND', heal.unresolvedInputs, 'Verify that every edge name exists on the target solid.'));
    hasUnfeasible = true;
  }

  const resolvedSet = new Set<string>(heal.resolvedEdgeNames);
  const resolvedEdges: BrepEdge[] = [];
  for (let i = 0; i < body.edges.length; i++) {
    const e = body.edges[i];
    if (resolvedSet.has(e.name ?? e.id)) resolvedEdges.push(e);
  }

  for (let i = 0; i < resolvedEdges.length; i++) {
    const edge = resolvedEdges[i];
    const edgeName = edge.name ?? edge.id;
    const uses = topo.usesOf.get(edge.id) ?? [];
    const seamKind = classifySeamKind(uses);
    const { convexity, dihedralDeg } = evaluateEdgeDihedral(edge, uses);
    const f0Name = uses[0]?.face.name ?? uses[0]?.face.id ?? 'unknown_0';
    const f1Name = uses[1]?.face.name ?? uses[1]?.face.id ?? 'unknown_1';

    if (convexity === 'tangent') {
      entries.push({
        edgeName,
        edgeId: edge.id,
        seamKind,
        convexity,
        dihedralDeg,
        requiredSetbackMM: 0,
        faceNames: [f0Name, f1Name],
        faceReachesMM: [Infinity, Infinity],
        minReachMM: Infinity,
        maxDirectRadiusMM: Infinity,
        overflowDetected: false,
        narrowFaceName: null,
        downstreamFaceName: null,
        recommendedStrategy: 'tangent-skip',
      });
      continue;
    }

    nonTangentCount++;
    const halfRad = ((dihedralDeg * Math.PI) / 180) * 0.5;
    const tanHalf = Math.tan(halfRad);
    const requiredSetbackMM = tanHalf > 1e-6 ? radiusMM / tanHalf : radiusMM;

    if (uses.length === 2 && isStraightCurve(edge.curve) && uses[0].geometry.kind === 'plane' && uses[1].geometry.kind === 'plane') {
      const [E0, E1] = computeEdgeEndpointFrames(edge);
      const along = dir3(E1.point, E0.point);
      const sides = intoFaces(edge, [...uses], E0.point, along);
      const isConvex = convexAt(sides);
      const lim = { smooth: Infinity };
      const w0 = planeReach(body, uses[0].face.id, edge, E0.point, E1.point, sides[0].w, topo.scaleMM, isConvex, lim);
      const w1 = planeReach(body, uses[1].face.id, edge, E0.point, E1.point, sides[1].w, topo.scaleMM, isConvex, lim);
      const minReachMM = Math.min(w0, w1);
      const maxDirectR = Number.isFinite(minReachMM) ? minReachMM * tanHalf : Infinity;
      if (maxDirectR < minDirectRadius) minDirectRadius = maxDirectR;
      const slack = 1e3 * topo.tol;
      const overflowDetected = requiredSetbackMM > w0 + slack || requiredSetbackMM > w1 + slack;

      const pushPlanarEntry = (
        overflowDetected: boolean,
        narrowFaceName: string | null,
        downstreamFaceName: string | null,
        recommendedStrategy: FilletOverflowStrategy,
        diagnostic?: KernelDiagnostic,
      ) => entries.push({
        edgeName, edgeId: edge.id, seamKind, convexity, dihedralDeg,
        requiredSetbackMM: +requiredSetbackMM.toFixed(6),
        faceNames: [f0Name, f1Name], faceReachesMM: [w0, w1], minReachMM,
        maxDirectRadiusMM: maxDirectR, overflowDetected, narrowFaceName, downstreamFaceName, recommendedStrategy,
        ...(diagnostic ? { diagnostic } : {}),
      });
      if (!overflowDetected) {
        pushPlanarEntry(false, null, null, 'direct');
        continue;
      }

      const narrowIdx = w0 <= w1 ? 0 : 1;
      const narrowFaceName = narrowIdx === 0 ? f0Name : f1Name;
      const u = sides[0].w;
      const perp = subScaled(sides[1].w, u, dot(sides[1].w, u));
      let recommended: FilletOverflowStrategy = 'unfeasible';
      let downstreamFaceName: string | null = null;

      if (len(perp) > 1e-12) {
        const v = unit(perp);
        const d0Info = findDownstreamPlanarFace(body, edge, uses[0].face, sides[0].w, w0, topo.geomOf, topo.scaleMM);
        const d1Info = findDownstreamPlanarFace(body, edge, uses[1].face, sides[1].w, w1, topo.geomOf, topo.scaleMM);
        const narrowDown = narrowIdx === 0 ? d0Info : d1Info;
        downstreamFaceName = narrowDown?.face.name ?? narrowDown?.face.id ?? null;

        const p0 = projectDownstreamForOverflow(d0Info, u, v);
        const p1 = projectDownstreamForOverflow(d1Info, u, v);
        const smoothRes = solveSmoothFilletOverflowSection(
          [0, 0],
          [dot(sides[0].w, u), dot(sides[0].w, v)],
          [dot(sides[0].n, u), dot(sides[0].n, v)],
          [dot(sides[1].w, u), dot(sides[1].w, v)],
          [dot(sides[1].n, u), dot(sides[1].n, v)],
          w0,
          w1,
          radiusMM,
          isConvex,
          p0,
          p1,
          slack,
        );
        if (smoothRes) {
          recommended = 'smooth-overflow';
          hasSmoothOverflow = true;
          consumedFaces.add(uses[smoothRes.narrowIndex].face.name ?? uses[smoothRes.narrowIndex].face.id);
        } else {
          const c0 = d0Info ? d0Info.concave : isCliffEndConcave(body, edge, uses[0].face, sides[0].w, w0, topo.geomOf, topo.scaleMM);
          const c1 = d1Info ? d1Info.concave : isCliffEndConcave(body, edge, uses[1].face, sides[1].w, w1, topo.geomOf, topo.scaleMM);
          const cliffRes = solveCliffSection(
            [0, 0],
            [dot(sides[0].w, u), dot(sides[0].w, v)],
            [dot(sides[0].n, u), dot(sides[0].n, v)],
            [dot(sides[1].w, u), dot(sides[1].w, v)],
            [dot(sides[1].n, u), dot(sides[1].n, v)],
            w0,
            w1,
            radiusMM,
            isConvex,
            c0,
            c1,
            slack,
            true,
          );
          if (cliffRes) {
            recommended = 'cliff-rollover';
            hasCliffRollover = true;
            consumedFaces.add(uses[cliffRes.narrowIndex].face.name ?? uses[cliffRes.narrowIndex].face.id);
          } else if (consumableBlendFaces.has(narrowFaceName)) {
            recommended = 'consume-narrow-face';
            hasConsumeNarrow = true;
            consumedFaces.add(narrowFaceName);
          }
        }
      }

      if (recommended === 'unfeasible') {
        hasUnfeasible = true;
        const diag: KernelDiagnostic = makeDiagnostic('RADIUS_EXCEEDS_FACE', [edgeName, narrowFaceName], `Fillet radius ${+radiusMM.toFixed(4)} mm exceeds face ${narrowFaceName} reach (${+minReachMM.toFixed(4)} mm) and cannot roll over cleanly. Use a radius <= ${+maxDirectR.toFixed(4)} mm.`, radiusMM, Number.isFinite(maxDirectR) ? +maxDirectR.toFixed(6) : 0, 'mm');
        diagnostics.push(diag);
        pushPlanarEntry(true, narrowFaceName, downstreamFaceName, 'unfeasible', diag);
      } else {
        pushPlanarEntry(true, narrowFaceName, downstreamFaceName, recommended);
      }
      continue;
    }

    // Curved-planar or curved-curved seam: compute finite analytic reach upper bounds from cylinder/torus/cone/plane geometry.
    if (!curvedLoopById) {
      curvedLoopById = new Map(body.loops.map(l => [l.id, l]));
      curvedCoById = new Map(body.coedges.map(c => [c.id, c]));
    }
    const r0 = uses[0]
      ? estimateCurvedSeamFaceReachMM(body, topo, edge, uses[0], curvedLoopById, curvedCoById!)
      : { reachMM: topo.scaleMM, isClosedPlanarCap: false };
    const r1 = uses[1]
      ? estimateCurvedSeamFaceReachMM(body, topo, edge, uses[1], curvedLoopById, curvedCoById!)
      : { reachMM: topo.scaleMM, isClosedPlanarCap: false };
    const w0 = +r0.reachMM.toFixed(6);
    const w1 = +r1.reachMM.toFixed(6);
    const minReachMM = Math.min(w0, w1);
    const maxReachMM = Math.max(w0, w1);
    const maxDirectR = Number.isFinite(minReachMM) ? minReachMM * tanHalf : Infinity;
    if (maxDirectR < minDirectRadius) minDirectRadius = maxDirectR;
    const slack = 1e3 * topo.tol;
    const overflowDetected = requiredSetbackMM > w0 + slack || requiredSetbackMM > w1 + slack;

    const pushCurvedEntry = (
      overflowDetected: boolean,
      narrowFaceName: string | null,
      recommendedStrategy: FilletOverflowStrategy,
      diagnostic?: KernelDiagnostic,
    ) => entries.push({
      edgeName, edgeId: edge.id, seamKind, convexity, dihedralDeg,
      requiredSetbackMM: +requiredSetbackMM.toFixed(6),
      faceNames: [f0Name, f1Name], faceReachesMM: [w0, w1], minReachMM,
      maxDirectRadiusMM: +maxDirectR.toFixed(6), overflowDetected, narrowFaceName, downstreamFaceName: null, recommendedStrategy,
      ...(diagnostic ? { diagnostic } : {}),
    });
    if (!overflowDetected) {
      pushCurvedEntry(false, null, 'direct');
      continue;
    }

    const narrowIdx = w0 <= w1 ? 0 : 1;
    const narrowFaceName = narrowIdx === 0 ? f0Name : f1Name;
    const narrowIsClosedCap = narrowIdx === 0 ? r0.isClosedPlanarCap : r1.isClosedPlanarCap;
    const exceedsBoth = requiredSetbackMM > maxReachMM + slack;
    const exceedsClosedCap = narrowIsClosedCap && requiredSetbackMM > minReachMM + slack;

    if (exceedsBoth || exceedsClosedCap) {
      hasUnfeasible = true;
      const diag: KernelDiagnostic = makeDiagnostic('RADIUS_EXCEEDS_FACE', [edgeName, narrowFaceName], `Fillet radius ${+radiusMM.toFixed(4)} mm exceeds curved seam face ${narrowFaceName} reach (${+minReachMM.toFixed(4)} mm). Use a radius <= ${+maxDirectR.toFixed(4)} mm.`, radiusMM, Number.isFinite(maxDirectR) ? +maxDirectR.toFixed(6) : 0, 'mm');
      diagnostics.push(diag);
      pushCurvedEntry(true, narrowFaceName, 'unfeasible', diag);
    } else {
      const curvedStrat: FilletOverflowStrategy = consumableBlendFaces.has(narrowFaceName)
        ? 'consume-narrow-face'
        : 'cliff-rollover';
      if (curvedStrat === 'consume-narrow-face') {
        hasConsumeNarrow = true;
      } else {
        hasCliffRollover = true;
      }
      consumedFaces.add(narrowFaceName);
      pushCurvedEntry(true, narrowFaceName, curvedStrat);
    }
  }

  if (nonTangentCount === 0 && resolvedEdges.length > 0) {
    diagnostics.push(makeDiagnostic('TANGENT_FACES', resolvedEdges.map(e => e.name ?? e.id), 'All selected edges join tangent faces (180° dihedral); select a sharp corner edge.'));
    hasUnfeasible = true;
  }

  let overall: FilletOverflowStrategy = 'direct';
  if (hasUnfeasible) overall = 'unfeasible';
  else if (hasConsumeNarrow) overall = 'consume-narrow-face';
  else if (hasSmoothOverflow) overall = 'smooth-overflow';
  else if (hasCliffRollover) overall = 'cliff-rollover';
  else if (heal.chains.length > 1) overall = 'chained-wave';

  return {
    radiusMM,
    feasible: !hasUnfeasible && nonTangentCount > 0,
    recommendedStrategy: overall,
    maxDirectRadiusMM: Number.isFinite(minDirectRadius) ? +minDirectRadius.toFixed(6) : Infinity,
    edges: entries,
    consumedFaceNames: [...consumedFaces].sort(),
    diagnostics,
  };
}
