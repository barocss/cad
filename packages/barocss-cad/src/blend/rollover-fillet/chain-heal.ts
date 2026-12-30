import type { Brep, BrepEdge } from '../../brep/brep-core.js';
import { appendToMapArray } from '../../core/kernel-ssot-utils.js';
import type {
  FilletSeamKind,
  PostBooleanChainHealOptions,
  PostBooleanFilletChain,
  PostBooleanChainHealReport,
} from './types.js';
import {
  canonicalFacePairKey,
  buildRolloverTopology,
  measureEdgeArcLengthMM,
  classifySeamKind,
  evaluateEdgeDihedral,
  areEdgesTangentAtSharedVertex,
  resolveCandidateEdges,
  findRoot,
  isChainClosedLoop,
} from './topology.js';

export function healPostBooleanFilletChains(
  body: Brep,
  edgeNames: readonly string[],
  options: PostBooleanChainHealOptions = {},
): PostBooleanChainHealReport {
  const topo = buildRolloverTopology(body);
  const expandSplitPieces = options.expandSplitPieces ?? true;
  const dropTangentSeams = options.dropTangentSeams ?? true;
  const tangentTolDeg = options.tangentToleranceDeg ?? 2.0;
  const cosTol = Math.cos((tangentTolDeg * Math.PI) / 180);
  const sliverThresholdMM = options.sliverThresholdMM ?? Math.max(1e-7, 1e-3 * topo.scaleMM);

  const { edges: rawEdges, unresolved, splitGroups } = resolveCandidateEdges(body, edgeNames, expandSplitPieces, topo);

  const keptEdges: BrepEdge[] = [];
  const droppedTangentEdges: string[] = [];
  const bridgedSliverEdges: string[] = [];

  for (let i = 0; i < rawEdges.length; i++) {
    const e = rawEdges[i];
    const uses = topo.usesOf.get(e.id) ?? [];
    const eName = e.name ?? e.id;
    const { convexity } = evaluateEdgeDihedral(e, uses);
    if (dropTangentSeams && convexity === 'tangent') {
      droppedTangentEdges.push(eName);
      continue;
    }
    const arcLen = measureEdgeArcLengthMM(e);
    if (arcLen < sliverThresholdMM && rawEdges.length > 1) {
      bridgedSliverEdges.push(eName);
      continue;
    }
    keptEdges.push(e);
  }

  // Also detect micro-sliver edges adjacent to kept edges that bridge two kept edges.
  const keptIdSet = new Set<string>();
  for (let i = 0; i < keptEdges.length; i++) keptIdSet.add(keptEdges[i].id);
  const sliverBridgePairs: [number, number][] = [];
  const indexById = new Map<string, number>();
  for (let i = 0; i < keptEdges.length; i++) indexById.set(keptEdges[i].id, i);

  for (let i = 0; i < keptEdges.length; i++) {
    const e = keptEdges[i];
    for (let vi = 0; vi < 2; vi++) {
      const vid = e.vertices[vi];
      const inc = topo.atVertex.get(vid) ?? [];
      for (let k = 0; k < inc.length; k++) {
        const cand = inc[k];
        if (keptIdSet.has(cand.id)) continue;
        const candLen = measureEdgeArcLengthMM(cand);
        if (candLen >= sliverThresholdMM) continue;
        const otherVid = cand.vertices[0] === vid ? cand.vertices[1] : cand.vertices[0];
        const otherInc = topo.atVertex.get(otherVid) ?? [];
        for (let m = 0; m < otherInc.length; m++) {
          const targetIdx = indexById.get(otherInc[m].id);
          if (targetIdx !== undefined && targetIdx > i) {
            const cName = cand.name ?? cand.id;
            if (!bridgedSliverEdges.includes(cName)) bridgedSliverEdges.push(cName);
            sliverBridgePairs.push([i, targetIdx]);
          }
        }
      }
    }
  }

  // Union-find C1-tangent / colinear / sliver-bridged components.
  const n = keptEdges.length;
  const parent: number[] = [];
  for (let i = 0; i < n; i++) parent.push(i);

  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      if (areEdgesTangentAtSharedVertex(keptEdges[i], keptEdges[j], cosTol, topo)) {
        const ri = findRoot(parent, i);
        const rj = findRoot(parent, j);
        if (ri !== rj) parent[ri] = rj;
      }
    }
  }
  for (let p = 0; p < sliverBridgePairs.length; p++) {
    const [a, b] = sliverBridgePairs[p];
    const ra = findRoot(parent, a);
    const rb = findRoot(parent, b);
    if (ra !== rb) parent[ra] = rb;
  }

  const groupBuckets = new Map<number, BrepEdge[]>();
  for (let i = 0; i < n; i++) {
    const r = findRoot(parent, i);
    appendToMapArray(groupBuckets, r, keptEdges[i]);
  }

  const chains: PostBooleanFilletChain[] = [];
  let chainSeq = 1;
  for (const members of groupBuckets.values()) {
    members.sort((a, b) => {
      const na = a.name ?? a.id;
      const nb = b.name ?? b.id;
      return na < nb ? -1 : na > nb ? 1 : 0;
    });
    const edgeNamesOut: string[] = [];
    const edgeIdsOut: string[] = [];
    const supportFaces = new Set<string>();
    const pairKeys = new Set<string>();
    let totalLen = 0;
    let hasCurvedCurved = false;
    let hasCurvedPlanar = false;
    let convCount = 0;
    let concCount = 0;

    for (let i = 0; i < members.length; i++) {
      const m = members[i];
      const mName = m.name ?? m.id;
      edgeNamesOut.push(mName);
      edgeIdsOut.push(m.id);
      pairKeys.add(canonicalFacePairKey(mName));
      totalLen += measureEdgeArcLengthMM(m);
      const uses = topo.usesOf.get(m.id) ?? [];
      for (let u = 0; u < uses.length; u++) {
        supportFaces.add(uses[u].face.name ?? uses[u].face.id);
      }
      const sk = classifySeamKind(uses);
      if (sk === 'curved-curved') hasCurvedCurved = true;
      else if (sk === 'curved-planar') hasCurvedPlanar = true;
      const { convexity } = evaluateEdgeDihedral(m, uses);
      if (convexity === 'convex') convCount++;
      else if (convexity === 'concave') concCount++;
    }

    const seamKind: FilletSeamKind = hasCurvedCurved
      ? 'curved-curved'
      : hasCurvedPlanar
        ? 'curved-planar'
        : 'planar-planar';
    const convexity: PostBooleanFilletChain['convexity'] =
      convCount > 0 && concCount === 0
        ? 'convex'
        : concCount > 0 && convCount === 0
          ? 'concave'
          : convCount > 0 && concCount > 0
            ? 'mixed'
            : 'unknown';

    chains.push({
      id: `chain_${chainSeq++}`,
      edgeNames: edgeNamesOut,
      edgeIds: edgeIdsOut,
      seamKind,
      convexity,
      closed: isChainClosedLoop(members),
      totalLengthMM: +totalLen.toFixed(6),
      mergedSplitCount: Math.max(0, members.length - pairKeys.size),
      supportFaceNames: [...supportFaces].sort(),
    });
  }

  chains.sort((a, b) => {
    const aClosed = a.closed ? 0 : 1;
    const bClosed = b.closed ? 0 : 1;
    if (aClosed !== bClosed) return aClosed - bClosed;
    const aKey = a.edgeNames[0] ?? a.id;
    const bKey = b.edgeNames[0] ?? b.id;
    return aKey < bKey ? -1 : aKey > bKey ? 1 : 0;
  });

  const resolvedEdgeNames: string[] = [];
  for (let i = 0; i < chains.length; i++) {
    for (let j = 0; j < chains[i].edgeNames.length; j++) {
      resolvedEdgeNames.push(chains[i].edgeNames[j]);
    }
  }

  return {
    chains,
    resolvedEdgeNames,
    mergedSplitGroups: splitGroups,
    bridgedSliverEdges,
    droppedTangentEdges,
    unresolvedInputs: unresolved,
  };
}
