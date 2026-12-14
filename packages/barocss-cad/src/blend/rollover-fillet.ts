// #3485: Roll-Over / Overflow Fillet & Post-Boolean Intersection-Edge Fillet Robustness.
//
// Pillar 1: Post-boolean intersection-edge chain healing (colinear/C1-tangent split-edge merging,
//           micro-sliver bridging/filtering, tangent seam dropping, and seam classification).
// Pillar 2: Automatic overflow / roll-over analysis and multi-strategy execution (direct,
//           smooth face-consumption overflow, cliff roll-over, narrow-face defeature-and-refillet,
//           and deterministic multi-wave boolean-intersection execution) with strict manifold proof.
import {
  BrepError,
  checkBrep,
  type Brep,
  type BrepCheckReport,
  type BrepEdge,
  type BrepFace,
} from '../brep/brep-core.js';
import type { KernelDiagnostic } from '../core/barocss-error.js';
import { attachOperationLineage } from '../brep/brep-lineage.js';
import { brepSignedVolumeFast } from '../brep/solid-mass.js';
import { curveDomain, evaluateCurve } from '../core/math.js';
import { cross, dot, len, scale, sub, unit } from '../core/vec3.js';
import { linearToleranceMM } from '../numeric-policy.js';
import type { Point, XY } from '../types.js';
import {
  findDownstreamPlanarFace,
  isCliffEndConcave,
  solveCliffSection,
  solveSmoothFilletOverflowSection,
} from './cliff-fillet.js';
import {
  convexAt,
  geoOf,
  intoFaces,
  isStraightCurve,
  normalOf,
  planeReach,
  type Geo,
  type Use,
} from './edge-finish-reach.js';
import { finishBrepEdges } from './edge-finish.js';
import { deleteFacesAndHeal, recognizeDirectFeatures } from '../brep/direct-heal.js';

export type FilletSeamKind = 'planar-planar' | 'curved-planar' | 'curved-curved';

export type FilletOverflowStrategy =
  | 'direct'
  | 'smooth-overflow'
  | 'cliff-rollover'
  | 'consume-narrow-face'
  | 'chained-wave'
  | 'tangent-skip'
  | 'unfeasible';

export interface PostBooleanChainHealOptions {
  /** Maximum angular deviation in degrees for merging C1-tangent/colinear split edges (default: 2.0). */
  readonly tangentToleranceDeg?: number;
  /** Edges shorter than this threshold (mm) are treated as boolean micro-slivers (default: max(0.05, 1e-3 * bodyScale)). */
  readonly sliverThresholdMM?: number;
  /** Automatically expand base face-pair names (e.g. `faceA|faceB` -> `faceA|faceB#1`, `#2`) (default: true). */
  readonly expandSplitPieces?: boolean;
  /** Drop smooth/tangent edges (180° dihedral) instead of keeping them in chains (default: true). */
  readonly dropTangentSeams?: boolean;
}

export interface PostBooleanFilletChain {
  readonly id: string;
  readonly edgeNames: readonly string[];
  readonly edgeIds: readonly string[];
  readonly seamKind: FilletSeamKind;
  readonly convexity: 'convex' | 'concave' | 'mixed' | 'unknown';
  readonly closed: boolean;
  readonly totalLengthMM: number;
  readonly mergedSplitCount: number;
  readonly supportFaceNames: readonly string[];
}

export interface PostBooleanChainHealReport {
  readonly chains: readonly PostBooleanFilletChain[];
  readonly resolvedEdgeNames: readonly string[];
  readonly mergedSplitGroups: readonly (readonly string[])[];
  readonly bridgedSliverEdges: readonly string[];
  readonly droppedTangentEdges: readonly string[];
  readonly unresolvedInputs: readonly string[];
}

export interface FilletOverflowEdgeAnalysis {
  readonly edgeName: string;
  readonly edgeId: string;
  readonly seamKind: FilletSeamKind;
  readonly convexity: 'convex' | 'concave' | 'tangent' | 'unknown';
  readonly dihedralDeg: number;
  readonly requiredSetbackMM: number;
  readonly faceNames: readonly [string, string];
  readonly faceReachesMM: readonly [number, number];
  readonly minReachMM: number;
  readonly maxDirectRadiusMM: number;
  readonly overflowDetected: boolean;
  readonly narrowFaceName: string | null;
  readonly downstreamFaceName: string | null;
  readonly recommendedStrategy: FilletOverflowStrategy;
  readonly diagnostic?: KernelDiagnostic;
}

export interface FilletOverflowAnalysisReport {
  readonly radiusMM: number;
  readonly feasible: boolean;
  readonly recommendedStrategy: FilletOverflowStrategy;
  readonly maxDirectRadiusMM: number;
  readonly edges: readonly FilletOverflowEdgeAnalysis[];
  readonly consumedFaceNames: readonly string[];
  readonly diagnostics: readonly KernelDiagnostic[];
}

export interface ResilientFilletOptions {
  readonly id?: string;
  /** Allow overflow/roll-over strategies past narrow adjacent faces (default: true). */
  readonly allowOverflow?: boolean;
  /** Allow consuming/defeaturing overtaken prior bevel/fillet faces and re-filleting (default: true). */
  readonly allowFaceConsumption?: boolean;
  /** Allow multi-wave sequential execution for post-boolean multi-chain selections (default: true). */
  readonly allowChainedWaves?: boolean;
  /** Chain healing options for post-boolean split/sliver edges. */
  readonly healOptions?: PostBooleanChainHealOptions;
}

export interface ResilientFilletResult {
  readonly brep: Brep;
  readonly strategy: Exclude<FilletOverflowStrategy, 'tangent-skip' | 'unfeasible'>;
  readonly radiusMM: number;
  readonly appliedEdgeNames: readonly string[];
  readonly healedChains: readonly PostBooleanFilletChain[];
  readonly consumedFaceNames: readonly string[];
  readonly bridgedSliverEdges: readonly string[];
  readonly droppedTangentEdges: readonly string[];
  readonly analysis: FilletOverflowAnalysisReport;
  readonly volumeBeforeMM3: number;
  readonly volumeAfterMM3: number;
  readonly volumeDeltaMM3: number;
  readonly check: BrepCheckReport;
  readonly warnings: readonly string[];
}

interface RolloverTopology {
  readonly scaleMM: number;
  readonly tol: number;
  readonly faceById: ReadonlyMap<string, BrepFace>;
  readonly edgeById: ReadonlyMap<string, BrepEdge>;
  readonly usesOf: ReadonlyMap<string, readonly Use[]>;
  readonly atVertex: ReadonlyMap<string, readonly BrepEdge[]>;
  readonly geomOf: (faceId: string) => Geo;
}

interface EdgeEndpointFrame {
  readonly vertexId: string;
  readonly point: Point;
  readonly outTangent: Point;
}

function rolloverBodyScaleMM(body: Brep): number {
  let maxCoord = 1;
  for (let i = 0; i < body.vertices.length; i++) {
    const pt = body.vertices[i].point;
    for (let k = 0; k < 3; k++) {
      const a = Math.abs(pt[k]);
      if (a > maxCoord) maxCoord = a;
    }
  }
  return maxCoord;
}

function rolloverSafeVolume(body: Brep): number {
  try {
    const vol = brepSignedVolumeFast(body);
    return Number.isFinite(vol) ? vol : 0;
  } catch {
    return 0;
  }
}

function stripNumericPieceSuffix(name: string): string {
  return name.replace(/#\d+$/, '');
}

function canonicalFacePairKey(name: string): string {
  const parts = name.split('|');
  if (parts.length !== 2) return stripNumericPieceSuffix(name);
  const a = stripNumericPieceSuffix(parts[0]);
  const b = stripNumericPieceSuffix(parts[1]);
  return a <= b ? `${a}|${b}` : `${b}|${a}`;
}

function resolveCachedFaceGeo(
  faceById: ReadonlyMap<string, BrepFace>,
  geomCache: Map<string, Geo>,
  scaleMM: number,
  faceId: string,
): Geo {
  const existing = geomCache.get(faceId);
  if (existing) return existing;
  const face = faceById.get(faceId)!;
  const computed = geoOf(face, scaleMM);
  geomCache.set(faceId, computed);
  return computed;
}

function buildRolloverTopology(body: Brep): RolloverTopology {
  const scaleMM = rolloverBodyScaleMM(body);
  const tol = linearToleranceMM(scaleMM);
  const faceById = new Map<string, BrepFace>();
  for (let i = 0; i < body.faces.length; i++) {
    faceById.set(body.faces[i].id, body.faces[i]);
  }
  const edgeById = new Map<string, BrepEdge>();
  for (let i = 0; i < body.edges.length; i++) {
    edgeById.set(body.edges[i].id, body.edges[i]);
  }
  const loopFace = new Map<string, string>();
  for (let i = 0; i < body.loops.length; i++) {
    loopFace.set(body.loops[i].id, body.loops[i].face);
  }
  const geomCache = new Map<string, Geo>();
  const geomOf = (faceId: string): Geo => resolveCachedFaceGeo(faceById, geomCache, scaleMM, faceId);
  const usesOf = new Map<string, Use[]>();
  for (let i = 0; i < body.coedges.length; i++) {
    const co = body.coedges[i];
    const fid = loopFace.get(co.loop);
    if (!fid) continue;
    const face = faceById.get(fid);
    if (!face) continue;
    let list = usesOf.get(co.edge);
    if (!list) {
      list = [];
      usesOf.set(co.edge, list);
    }
    list.push({ face, geometry: geomOf(fid), sense: co.sense });
  }
  const atVertex = new Map<string, BrepEdge[]>();
  for (let i = 0; i < body.edges.length; i++) {
    const edge = body.edges[i];
    const v0 = edge.vertices[0];
    const v1 = edge.vertices[1];
    let list0 = atVertex.get(v0);
    if (!list0) {
      list0 = [];
      atVertex.set(v0, list0);
    }
    list0.push(edge);
    if (v1 !== v0) {
      let list1 = atVertex.get(v1);
      if (!list1) {
        list1 = [];
        atVertex.set(v1, list1);
      }
      list1.push(edge);
    }
  }
  return { scaleMM, tol, faceById, edgeById, usesOf, atVertex, geomOf };
}

function measureEdgeArcLengthMM(edge: BrepEdge): number {
  if (isStraightCurve(edge.curve)) {
    const cps = edge.curve.controlPoints;
    return len(sub(cps[cps.length - 1], cps[0]));
  }
  const [t0, t1] = curveDomain(edge.curve);
  const steps = 16;
  let total = 0;
  let prev = evaluateCurve(edge.curve, t0);
  for (let i = 1; i <= steps; i++) {
    const t = t0 + ((t1 - t0) * i) / steps;
    const cur = evaluateCurve(edge.curve, t);
    total += len(sub(cur, prev));
    prev = cur;
  }
  return total;
}

function computeEdgeEndpointFrames(edge: BrepEdge): readonly [EdgeEndpointFrame, EdgeEndpointFrame] {
  const [t0, t1] = curveDomain(edge.curve);
  const dt = t1 - t0;
  const h = Math.max(1e-6 * dt, 1e-9);
  const p0 = evaluateCurve(edge.curve, t0);
  const p1 = evaluateCurve(edge.curve, t1);
  const d0 = sub(evaluateCurve(edge.curve, Math.min(t1, t0 + h)), p0);
  const d1 = sub(evaluateCurve(edge.curve, Math.max(t0, t1 - h)), p1);
  const t0Out = len(d0) > 1e-12 ? unit(d0) : ([1, 0, 0] as Point);
  const t1Out = len(d1) > 1e-12 ? unit(d1) : ([-1, 0, 0] as Point);
  return [
    { vertexId: edge.vertices[0], point: p0, outTangent: t0Out },
    { vertexId: edge.vertices[1], point: p1, outTangent: t1Out },
  ];
}

function classifySeamKind(uses: readonly Use[]): FilletSeamKind {
  if (uses.length !== 2) return 'planar-planar';
  const k0 = uses[0].geometry.kind === 'plane';
  const k1 = uses[1].geometry.kind === 'plane';
  if (k0 && k1) return 'planar-planar';
  if (k0 || k1) return 'curved-planar';
  return 'curved-curved';
}

function evaluateEdgeDihedral(
  edge: BrepEdge,
  uses: readonly Use[],
): { readonly convexity: 'convex' | 'concave' | 'tangent' | 'unknown'; readonly dihedralDeg: number } {
  if (uses.length !== 2) return { convexity: 'unknown', dihedralDeg: 180 };
  const [t0, t1] = curveDomain(edge.curve);
  const tm = 0.5 * (t0 + t1);
  const h = Math.max(1e-6 * (t1 - t0), 1e-9);
  const mid = evaluateCurve(edge.curve, tm);
  const d = sub(evaluateCurve(edge.curve, Math.min(t1, tm + h)), evaluateCurve(edge.curve, Math.max(t0, tm - h)));
  if (len(d) <= 1e-12) return { convexity: 'unknown', dihedralDeg: 180 };
  const tangent = unit(d);
  const n0 = normalOf(uses[0].geometry, mid);
  const n1 = normalOf(uses[1].geometry, mid);
  if (!n0 || !n1) return { convexity: 'unknown', dihedralDeg: 180 };
  const dir0 = uses[0].sense === 'forward' ? tangent : scale(tangent, -1);
  const dir1 = uses[1].sense === 'forward' ? tangent : scale(tangent, -1);
  const c0 = cross(n0, dir0);
  const c1 = cross(n1, dir1);
  if (len(c0) <= 1e-12 || len(c1) <= 1e-12) return { convexity: 'unknown', dihedralDeg: 180 };
  const w0 = unit(c0);
  const w1 = unit(c1);
  const dotW = Math.max(-1, Math.min(1, dot(w0, w1)));
  const alphaDeg = (Math.acos(dotW) * 180) / Math.PI;
  if (dot(n0, n1) > 1 - 1e-6 && dotW < -1 + 1e-6) {
    return { convexity: 'tangent', dihedralDeg: 180 };
  }
  const isConvex = convexAt([{ n: n0, w: w0 }, { n: n1, w: w1 }]);
  return { convexity: isConvex ? 'convex' : 'concave', dihedralDeg: alphaDeg };
}

function edgesShareFaceOrNormals(
  a: BrepEdge,
  b: BrepEdge,
  point: Point,
  topo: RolloverTopology,
): boolean {
  const ua = topo.usesOf.get(a.id) ?? [];
  const ub = topo.usesOf.get(b.id) ?? [];
  for (let i = 0; i < ua.length; i++) {
    for (let j = 0; j < ub.length; j++) {
      if (ua[i].face.id === ub[j].face.id) return true;
    }
  }
  if (ua.length !== 2 || ub.length !== 2) return false;
  const na0 = normalOf(ua[0].geometry, point);
  const na1 = normalOf(ua[1].geometry, point);
  const nb0 = normalOf(ub[0].geometry, point);
  const nb1 = normalOf(ub[1].geometry, point);
  if (!na0 || !na1 || !nb0 || !nb1) return false;
  const matchDirect = len(sub(na0, nb0)) < 1e-4 && len(sub(na1, nb1)) < 1e-4;
  const matchSwap = len(sub(na0, nb1)) < 1e-4 && len(sub(na1, nb0)) < 1e-4;
  return matchDirect || matchSwap;
}

function areEdgesTangentAtSharedVertex(
  a: BrepEdge,
  b: BrepEdge,
  cosTol: number,
  topo: RolloverTopology,
): boolean {
  const framesA = computeEdgeEndpointFrames(a);
  const framesB = computeEdgeEndpointFrames(b);
  for (let i = 0; i < 2; i++) {
    for (let j = 0; j < 2; j++) {
      if (framesA[i].vertexId !== framesB[j].vertexId) continue;
      if (dot(framesA[i].outTangent, framesB[j].outTangent) <= -cosTol) {
        if (edgesShareFaceOrNormals(a, b, framesA[i].point, topo)) {
          return true;
        }
      }
    }
  }
  return false;
}

function resolveCandidateEdges(
  body: Brep,
  edgeNames: readonly string[],
  expandSplitPieces: boolean,
): { readonly edges: BrepEdge[]; readonly unresolved: string[]; readonly splitGroups: string[][] } {
  const byExact = new Map<string, BrepEdge>();
  const byBase = new Map<string, BrepEdge[]>();
  const byPairKey = new Map<string, BrepEdge[]>();

  for (let i = 0; i < body.edges.length; i++) {
    const e = body.edges[i];
    if (e.name) {
      byExact.set(e.name, e);
      const base = stripNumericPieceSuffix(e.name);
      let bList = byBase.get(base);
      if (!bList) {
        bList = [];
        byBase.set(base, bList);
      }
      bList.push(e);
      const pk = canonicalFacePairKey(e.name);
      let pList = byPairKey.get(pk);
      if (!pList) {
        pList = [];
        byPairKey.set(pk, pList);
      }
      pList.push(e);
    }
    byExact.set(e.id, e);
  }

  const seenIds = new Set<string>();
  const resolved: BrepEdge[] = [];
  const unresolved: string[] = [];
  const splitGroupMap = new Map<string, string[]>();

  for (let i = 0; i < edgeNames.length; i++) {
    const query = edgeNames[i];
    const exact = byExact.get(query);
    if (exact) {
      if (!seenIds.has(exact.id)) {
        seenIds.add(exact.id);
        resolved.push(exact);
      }
      if (expandSplitPieces && exact.name) {
        const pk = canonicalFacePairKey(exact.name);
        const siblings = byPairKey.get(pk) ?? [];
        if (siblings.length > 1) {
          const groupNames: string[] = [];
          for (let s = 0; s < siblings.length; s++) {
            const sib = siblings[s];
            const sibName = sib.name ?? sib.id;
            groupNames.push(sibName);
            if (!seenIds.has(sib.id)) {
              seenIds.add(sib.id);
              resolved.push(sib);
            }
          }
          groupNames.sort();
          splitGroupMap.set(pk, groupNames);
        }
      }
      continue;
    }
    if (expandSplitPieces) {
      const baseMatches = byBase.get(stripNumericPieceSuffix(query)) ?? byPairKey.get(canonicalFacePairKey(query)) ?? [];
      if (baseMatches.length > 0) {
        const groupNames: string[] = [];
        for (let s = 0; s < baseMatches.length; s++) {
          const m = baseMatches[s];
          const mName = m.name ?? m.id;
          groupNames.push(mName);
          if (!seenIds.has(m.id)) {
            seenIds.add(m.id);
            resolved.push(m);
          }
        }
        if (groupNames.length > 1) {
          groupNames.sort();
          splitGroupMap.set(canonicalFacePairKey(query), groupNames);
        }
        continue;
      }
    }
    unresolved.push(query);
  }

  const splitGroups: string[][] = [];
  for (const grp of splitGroupMap.values()) {
    splitGroups.push(grp);
  }
  return { edges: resolved, unresolved, splitGroups };
}

function findRoot(parent: number[], x: number): number {
  let cur = x;
  while (parent[cur] !== cur) {
    parent[cur] = parent[parent[cur]];
    cur = parent[cur];
  }
  return cur;
}

function isChainClosedLoop(edges: readonly BrepEdge[]): boolean {
  if (edges.length === 0) return false;
  if (edges.length === 1 && edges[0].vertices[0] === edges[0].vertices[1]) return true;
  const degree = new Map<string, number>();
  for (let i = 0; i < edges.length; i++) {
    const v0 = edges[i].vertices[0];
    const v1 = edges[i].vertices[1];
    degree.set(v0, (degree.get(v0) ?? 0) + 1);
    degree.set(v1, (degree.get(v1) ?? 0) + 1);
  }
  for (const deg of degree.values()) {
    if (deg !== 2) return false;
  }
  return true;
}

/**
 * Pillar 1: Heals post-boolean edge selections by expanding split `#1/#2` intersection edges,
 * filtering smooth tangent seams, identifying micro-sliver edges, and grouping colinear /
 * C1-tangent pieces into clean, deterministic fillet chains.
 */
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
  const sliverThresholdMM = options.sliverThresholdMM ?? Math.max(0.05, 1e-3 * topo.scaleMM);

  const { edges: rawEdges, unresolved, splitGroups } = resolveCandidateEdges(body, edgeNames, expandSplitPieces);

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
    let bucket = groupBuckets.get(r);
    if (!bucket) {
      bucket = [];
      groupBuckets.set(r, bucket);
    }
    bucket.push(keptEdges[i]);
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

function projectDownstreamForOverflow(
  info: ReturnType<typeof findDownstreamPlanarFace>,
  u: Point,
  v: Point,
): { readonly n: XY; readonly w: XY; readonly reach: number; readonly concave: boolean } | null {
  if (!info) return null;
  const n2: XY = [dot(info.normal, u), dot(info.normal, v)];
  const w2: XY = [dot(info.wDownstream, u), dot(info.wDownstream, v)];
  const nLen = Math.hypot(n2[0], n2[1]);
  const wLen = Math.hypot(w2[0], w2[1]);
  if (!(nLen > 1e-6 && wLen > 1e-6)) return null;
  return {
    n: [n2[0] / nLen, n2[1] / nLen],
    w: [w2[0] / wLen, w2[1] / wLen],
    reach: info.reachDownstream,
    concave: info.concave,
  };
}

function collectConsumableBlendFaceNames(body: Brep): Set<string> {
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
    diagnostics.push({
      diagnosticCode: 'SELECTION_NOT_FOUND',
      entityIds: heal.unresolvedInputs,
      recoveryHint: 'Verify that every edge name exists on the target solid.',
    });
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
      const along = unit(sub(E1.point, E0.point));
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

      if (!overflowDetected) {
        entries.push({
          edgeName,
          edgeId: edge.id,
          seamKind,
          convexity,
          dihedralDeg,
          requiredSetbackMM: +requiredSetbackMM.toFixed(6),
          faceNames: [f0Name, f1Name],
          faceReachesMM: [w0, w1],
          minReachMM,
          maxDirectRadiusMM: maxDirectR,
          overflowDetected: false,
          narrowFaceName: null,
          downstreamFaceName: null,
          recommendedStrategy: 'direct',
        });
        continue;
      }

      const narrowIdx = w0 <= w1 ? 0 : 1;
      const narrowFaceName = narrowIdx === 0 ? f0Name : f1Name;
      const u = sides[0].w;
      const perp = sub(sides[1].w, scale(u, dot(sides[1].w, u)));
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
        const diag: KernelDiagnostic = {
          diagnosticCode: 'RADIUS_EXCEEDS_FACE',
          entityIds: [edgeName, narrowFaceName],
          measured: radiusMM,
          limit: Number.isFinite(maxDirectR) ? +maxDirectR.toFixed(6) : 0,
          unit: 'mm',
          recoveryHint: `Fillet radius ${+radiusMM.toFixed(4)} mm exceeds face ${narrowFaceName} reach (${+minReachMM.toFixed(4)} mm) and cannot roll over cleanly. Use a radius <= ${+maxDirectR.toFixed(4)} mm.`,
        };
        diagnostics.push(diag);
        entries.push({
          edgeName,
          edgeId: edge.id,
          seamKind,
          convexity,
          dihedralDeg,
          requiredSetbackMM: +requiredSetbackMM.toFixed(6),
          faceNames: [f0Name, f1Name],
          faceReachesMM: [w0, w1],
          minReachMM,
          maxDirectRadiusMM: maxDirectR,
          overflowDetected: true,
          narrowFaceName,
          downstreamFaceName,
          recommendedStrategy: 'unfeasible',
          diagnostic: diag,
        });
      } else {
        entries.push({
          edgeName,
          edgeId: edge.id,
          seamKind,
          convexity,
          dihedralDeg,
          requiredSetbackMM: +requiredSetbackMM.toFixed(6),
          faceNames: [f0Name, f1Name],
          faceReachesMM: [w0, w1],
          minReachMM,
          maxDirectRadiusMM: maxDirectR,
          overflowDetected: true,
          narrowFaceName,
          downstreamFaceName,
          recommendedStrategy: recommended,
        });
      }
      continue;
    }

    // Curved-planar or curved-curved seam: delegate reach verification to rolling-ball / coaxial solver.
    entries.push({
      edgeName,
      edgeId: edge.id,
      seamKind,
      convexity,
      dihedralDeg,
      requiredSetbackMM: +requiredSetbackMM.toFixed(6),
      faceNames: [f0Name, f1Name],
      faceReachesMM: [Infinity, Infinity],
      minReachMM: Infinity,
      maxDirectRadiusMM: Infinity,
      overflowDetected: false,
      narrowFaceName: null,
      downstreamFaceName: null,
      recommendedStrategy: 'direct',
    });
  }

  if (nonTangentCount === 0 && resolvedEdges.length > 0) {
    diagnostics.push({
      diagnosticCode: 'TANGENT_FACES',
      entityIds: resolvedEdges.map(e => e.name ?? e.id),
      recoveryHint: 'All selected edges join tangent faces (180° dihedral); select a sharp corner edge.',
    });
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

function validateFilletSolid(candidate: Brep, expectedBodies: number): { readonly ok: boolean; readonly check: BrepCheckReport; readonly volume: number } {
  const check = checkBrep(candidate, { strict: true });
  if (!check.valid || candidate.bodies.length !== expectedBodies) {
    return { ok: false, check, volume: 0 };
  }
  const volume = rolloverSafeVolume(candidate);
  return { ok: volume > 1e-12, check, volume };
}

function resolveWaveEdgesOnBody(current: Brep, wantedNames: readonly string[]): string[] {
  const exactSet = new Set<string>();
  const wantedPairKeys = new Set<string>();
  for (let i = 0; i < wantedNames.length; i++) {
    exactSet.add(wantedNames[i]);
    wantedPairKeys.add(canonicalFacePairKey(wantedNames[i]));
  }
  const matched: string[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < current.edges.length; i++) {
    const e = current.edges[i];
    const name = e.name ?? e.id;
    if (exactSet.has(name) || wantedPairKeys.has(canonicalFacePairKey(name))) {
      if (!seen.has(name)) {
        seen.add(name);
        matched.push(name);
      }
    }
  }
  return matched;
}

function baseFaceNameOf(name: string): string {
  const hash = name.indexOf('#');
  return hash >= 0 ? name.slice(0, hash) : name;
}

function edgeMidpointOf(e: BrepEdge): Point {
  const [t0, t1] = curveDomain(e.curve);
  return evaluateCurve(e.curve, 0.5 * (t0 + t1));
}

function tryConsumeNarrowFacesAndRefillet(
  body: Brep,
  consumedFaceNames: readonly string[],
  selectedEdgeNames: readonly string[],
  radiusMM: number,
  allowOverflow: boolean,
  opId: string,
): { readonly brep: Brep; readonly appliedEdges: readonly string[]; readonly check: BrepCheckReport; readonly volume: number } | null {
  if (consumedFaceNames.length === 0) return null;
  const beforeEdgeNames = new Set<string>();
  for (let i = 0; i < body.edges.length; i++) {
    beforeEdgeNames.add(body.edges[i].name ?? body.edges[i].id);
  }

  // Record support face base names adjacent to consumed faces and the 3D bounding box of consumed faces / selected edges
  // so we never blindly fillet unrelated newly-named edges after deleteFacesAndHeal (#492).
  const consumedSet = new Set(consumedFaceNames);
  const consumedBaseSet = new Set(consumedFaceNames.map(baseFaceNameOf));
  const faceById = new Map(body.faces.map(f => [f.id, f]));
  const loopById = new Map(body.loops.map(l => [l.id, l]));
  const coById = new Map(body.coedges.map(c => [c.id, c]));
  const edgeById = new Map(body.edges.map(e => [e.id, e]));
  const edgeFacesMap = new Map<string, BrepFace[]>();
  for (const co of body.coedges) {
    const lp = loopById.get(co.loop);
    const f = lp ? faceById.get(lp.face) : undefined;
    if (!f) continue;
    let list = edgeFacesMap.get(co.edge);
    if (!list) { list = []; edgeFacesMap.set(co.edge, list); }
    if (!list.includes(f)) list.push(f);
  }

  const supportFaceBases = new Set<string>();
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  const includePt = (p: Point): void => {
    if (p[0] < minX) minX = p[0];
    if (p[1] < minY) minY = p[1];
    if (p[2] < minZ) minZ = p[2];
    if (p[0] > maxX) maxX = p[0];
    if (p[1] > maxY) maxY = p[1];
    if (p[2] > maxZ) maxZ = p[2];
  };

  for (const f of body.faces) {
    const fname = f.name ?? f.id;
    if (!consumedSet.has(fname) && !consumedBaseSet.has(baseFaceNameOf(fname))) continue;
    for (const lid of f.loops) {
      const lp = loopById.get(lid);
      if (!lp) continue;
      for (const cid of lp.coedges) {
        const co = coById.get(cid);
        if (!co) continue;
        const ed = edgeById.get(co.edge);
        if (ed) {
          const [t0, t1] = curveDomain(ed.curve);
          includePt(evaluateCurve(ed.curve, t0));
          includePt(evaluateCurve(ed.curve, 0.5 * (t0 + t1)));
          includePt(evaluateCurve(ed.curve, t1));
        }
        const adjFaces = edgeFacesMap.get(co.edge) ?? [];
        for (const af of adjFaces) {
          const aname = af.name ?? af.id;
          if (!consumedSet.has(aname) && !consumedBaseSet.has(baseFaceNameOf(aname))) {
            supportFaceBases.add(baseFaceNameOf(aname));
          }
        }
      }
    }
  }
  const selectedSet = new Set(selectedEdgeNames);
  const selectedSupportBases = new Set<string>();
  for (const e of body.edges) {
    const ename = e.name ?? e.id;
    if (!selectedSet.has(ename)) continue;
    const [t0, t1] = curveDomain(e.curve);
    includePt(evaluateCurve(e.curve, t0));
    includePt(evaluateCurve(e.curve, 0.5 * (t0 + t1)));
    includePt(evaluateCurve(e.curve, t1));
    const adjFaces = edgeFacesMap.get(e.id) ?? [];
    for (const af of adjFaces) {
      const aname = af.name ?? af.id;
      if (!consumedSet.has(aname) && !consumedBaseSet.has(baseFaceNameOf(aname))) {
        selectedSupportBases.add(baseFaceNameOf(aname));
      }
    }
  }

  // Use the transverse cross-section extent (not the long edge length) for tight proximity bounding.
  const dims = Number.isFinite(minX)
    ? [maxX - minX, maxY - minY, maxZ - minZ].sort((a, b) => a - b)
    : [2, 2, 10];
  const proxMargin = Math.max(dims[1] * 2, radiusMM * 1.5, 2.0);

  let healedBrep: Brep;
  try {
    const res = deleteFacesAndHeal(body, consumedFaceNames, { id: `${opId}_consume`, expandCoaxial: false });
    healedBrep = res.brep;
  } catch {
    return null;
  }

  // Map each edge of `healedBrep` to its incident face base names for support face-pair verification.
  const hFaceById = new Map(healedBrep.faces.map(f => [f.id, f]));
  const hLoopById = new Map(healedBrep.loops.map(l => [l.id, l]));
  const hEdgeFaces = new Map<string, Set<string>>();
  for (const co of healedBrep.coedges) {
    const lp = hLoopById.get(co.loop);
    const f = lp ? hFaceById.get(lp.face) : undefined;
    if (!f) continue;
    let set = hEdgeFaces.get(co.edge);
    if (!set) { set = new Set<string>(); hEdgeFaces.set(co.edge, set); }
    set.add(baseFaceNameOf(f.name ?? f.id));
  }

  const newEdges: string[] = [];
  for (let i = 0; i < healedBrep.edges.length; i++) {
    const e = healedBrep.edges[i];
    const name = e.name ?? e.id;
    if (beforeEdgeNames.has(name)) continue;

    // Require support face-pair membership, selected-edge support anchor, AND tight geometric proximity.
    const incBases = hEdgeFaces.get(e.id);
    if (supportFaceBases.size >= 2 && incBases && incBases.size >= 2) {
      let allInSupport = true;
      for (const b of incBases) {
        if (!supportFaceBases.has(b)) { allInSupport = false; break; }
      }
      if (!allInSupport) continue;
      if (selectedSupportBases.size > 0) {
        let touchesSelectedSupport = false;
        for (const b of incBases) {
          if (selectedSupportBases.has(b)) { touchesSelectedSupport = true; break; }
        }
        if (!touchesSelectedSupport) continue;
      }
    }
    if (Number.isFinite(minX)) {
      const mid = edgeMidpointOf(e);
      if (
        mid[0] < minX - proxMargin || mid[0] > maxX + proxMargin
        || mid[1] < minY - proxMargin || mid[1] > maxY + proxMargin
        || mid[2] < minZ - proxMargin || mid[2] > maxZ + proxMargin
      ) {
        continue;
      }
    }
    newEdges.push(name);
  }
  if (newEdges.length === 0) return null;
  try {
    const refilleted = finishBrepEdges(healedBrep, newEdges, radiusMM, 'fillet', opId, {
      overflow: allowOverflow ? 'auto' : 'none',
      rollOver: allowOverflow,
      keepTopEdge: allowOverflow,
    });
    const val = validateFilletSolid(refilleted, body.bodies.length);
    if (!val.ok) return null;
    return { brep: refilleted, appliedEdges: newEdges, check: val.check, volume: val.volume };
  } catch {
    return null;
  }
}

/**
 * Pillar 1 + Pillar 2 unified entry point:
 * Executes post-boolean intersection-edge chain healing and automatic roll-over / overflow
 * filleting with deterministic fallback strategies (direct -> smooth-overflow / cliff-rollover ->
 * narrow-face consumption & re-fillet -> chained multi-wave execution) and strict manifold proof.
 */
export function filletEdgesResilient(
  body: Brep,
  edgeNames: readonly string[],
  radiusMM: number,
  options: ResilientFilletOptions = {},
): ResilientFilletResult {
  if (body.bodies.length !== 1 || body.bodies[0].kind !== 'solid' || body.shells.length !== 1 || !body.shells[0].closed) {
    throw new BrepError('GEOMETRY', 'CAPABILITY: filletEdgesResilient requires a single closed solid body');
  }
  if (!(Number.isFinite(radiusMM) && radiusMM > 0)) {
    throw new BrepError(
      'INPUT',
      `PARAMETER: fillet radius must be a finite positive number (got ${radiusMM})`,
      undefined,
      undefined,
      {
        diagnosticCode: 'INVALID_RADIUS',
        entityIds: [...edgeNames],
        ...(Number.isFinite(radiusMM) ? { measured: radiusMM } : {}),
        unit: 'mm',
        recoveryHint: 'Provide a finite positive fillet radius in millimetres.',
      },
    );
  }
  if (edgeNames.length === 0) {
    throw new BrepError('INPUT', 'SELECTION: select at least one edge to fillet');
  }

  const opId = options.id ?? 'resilient_fillet';
  const allowOverflow = options.allowOverflow ?? true;
  const allowFaceConsumption = options.allowFaceConsumption ?? allowOverflow;
  const allowChainedWaves = options.allowChainedWaves ?? true;
  const volBefore = rolloverSafeVolume(body);
  const warnings: string[] = [];

  const heal = healPostBooleanFilletChains(body, edgeNames, options.healOptions);
  if (heal.unresolvedInputs.length > 0) {
    throw new BrepError(
      'INPUT',
      `SELECTION: no edge named ${heal.unresolvedInputs.join(', ')}`,
      undefined,
      undefined,
      {
        diagnosticCode: 'SELECTION_NOT_FOUND',
        entityIds: heal.unresolvedInputs,
        recoveryHint: 'Check the available edge names on the solid before filleting.',
      },
    );
  }
  if (heal.resolvedEdgeNames.length === 0) {
    if (heal.droppedTangentEdges.length > 0) {
      throw new BrepError(
        'GEOMETRY',
        `TANGENT_FACES: all selected edges (${heal.droppedTangentEdges.join(', ')}) meet tangentially`,
        undefined,
        undefined,
        {
          diagnosticCode: 'TANGENT_FACES',
          entityIds: heal.droppedTangentEdges,
          recoveryHint: 'Select sharp non-tangent edges to fillet.',
        },
      );
    }
    throw new BrepError('INPUT', 'SELECTION: no filletable edges remain after post-boolean chain healing');
  }

  const analysis = analyzeFilletOverflow(body, heal.resolvedEdgeNames, radiusMM, options.healOptions);
  const targetNames = heal.resolvedEdgeNames;
  let lastError: unknown = null;

  // Strategy 1: Direct exact fillet (when no overflow is detected)
  if (analysis.recommendedStrategy === 'direct' || !allowOverflow) {
    try {
      const directBrep = finishBrepEdges(body, targetNames, radiusMM, 'fillet', opId);
      const val = validateFilletSolid(directBrep, body.bodies.length);
      if (val.ok) {
        const finalBrep = attachOperationLineage(directBrep, [body], opId, 'fillet', { generatedSourceEdges: targetNames });
        return {
          brep: finalBrep,
          strategy: 'direct',
          radiusMM,
          appliedEdgeNames: targetNames,
          healedChains: heal.chains,
          consumedFaceNames: [],
          bridgedSliverEdges: heal.bridgedSliverEdges,
          droppedTangentEdges: heal.droppedTangentEdges,
          analysis,
          volumeBeforeMM3: volBefore,
          volumeAfterMM3: val.volume,
          volumeDeltaMM3: val.volume - volBefore,
          check: val.check,
          warnings,
        };
      }
    } catch (err) {
      lastError = err;
    }
  }

  // Strategy 2: Smooth overflow / cliff roll-over fillet
  if (allowOverflow) {
    try {
      const overflowBrep = finishBrepEdges(body, targetNames, radiusMM, 'fillet', opId, {
        overflow: 'auto',
        rollOver: true,
        keepTopEdge: true,
      });
      const val = validateFilletSolid(overflowBrep, body.bodies.length);
      if (val.ok) {
        const strat: Exclude<FilletOverflowStrategy, 'tangent-skip' | 'unfeasible'> =
          analysis.recommendedStrategy === 'smooth-overflow'
            ? 'smooth-overflow'
            : analysis.recommendedStrategy === 'cliff-rollover'
              ? 'cliff-rollover'
              : analysis.consumedFaceNames.length > 0
                ? 'smooth-overflow'
                : 'direct';
        const finalBrep = attachOperationLineage(overflowBrep, [body], opId, 'fillet', { generatedSourceEdges: targetNames });
        return {
          brep: finalBrep,
          strategy: strat,
          radiusMM,
          appliedEdgeNames: targetNames,
          healedChains: heal.chains,
          consumedFaceNames: analysis.consumedFaceNames,
          bridgedSliverEdges: heal.bridgedSliverEdges,
          droppedTangentEdges: heal.droppedTangentEdges,
          analysis,
          volumeBeforeMM3: volBefore,
          volumeAfterMM3: val.volume,
          volumeDeltaMM3: val.volume - volBefore,
          check: val.check,
          warnings,
        };
      }
    } catch (err) {
      lastError = err;
    }
  }

  // Strategy 3: Consume overtaken narrow prior bevel / fillet face(s) via deleteFacesAndHeal, then re-fillet
  if (allowFaceConsumption && analysis.consumedFaceNames.length > 0) {
    const consumed = tryConsumeNarrowFacesAndRefillet(
      body,
      analysis.consumedFaceNames,
      targetNames,
      radiusMM,
      allowOverflow,
      opId,
    );
    if (consumed) {
      warnings.push(`Consumed narrow overtaken face(s): ${analysis.consumedFaceNames.join(', ')}`);
      const finalBrep = attachOperationLineage(consumed.brep, [body], opId, 'fillet', { generatedSourceEdges: consumed.appliedEdges });
      return {
        brep: finalBrep,
        strategy: 'consume-narrow-face',
        radiusMM,
        appliedEdgeNames: consumed.appliedEdges,
        healedChains: heal.chains,
        consumedFaceNames: analysis.consumedFaceNames,
        bridgedSliverEdges: heal.bridgedSliverEdges,
        droppedTangentEdges: heal.droppedTangentEdges,
        analysis,
        volumeBeforeMM3: volBefore,
        volumeAfterMM3: consumed.volume,
        volumeDeltaMM3: consumed.volume - volBefore,
        check: consumed.check,
        warnings,
      };
    }
  }

  // Strategy 4: Multi-wave sequential execution across healed post-boolean chains
  if (allowChainedWaves && heal.chains.length > 1) {
    let cur = body;
    const appliedWaveEdges: string[] = [];
    let wavesOk = true;
    for (let wi = 0; wi < heal.chains.length; wi++) {
      const chain = heal.chains[wi];
      const waveTargets = wi === 0 ? [...chain.edgeNames] : resolveWaveEdgesOnBody(cur, chain.edgeNames);
      if (waveTargets.length === 0) {
        lastError = new BrepError(
          'GEOMETRY',
          `CHAIN_WAVE_UNRESOLVED: chained fillet wave ${wi + 1}/${heal.chains.length} lost all target edges (${chain.edgeNames.join(', ')}) after earlier waves`,
          undefined,
          undefined,
          {
            diagnosticCode: 'CHAIN_WAVE_UNRESOLVED',
            entityIds: [...chain.edgeNames],
            measured: wi + 1,
            limit: heal.chains.length,
            unit: 'count',
            recoveryHint: 'Reduce fillet radius or apply the interacting edge chains in separate sequential fillet features.',
          },
        );
        wavesOk = false;
        break;
      }
      try {
        cur = finishBrepEdges(cur, waveTargets, radiusMM, 'fillet', `${opId}_w${wi}`, {
          overflow: allowOverflow ? 'auto' : 'none',
          rollOver: allowOverflow,
          keepTopEdge: allowOverflow,
        });
        for (let k = 0; k < waveTargets.length; k++) appliedWaveEdges.push(waveTargets[k]);
      } catch (err) {
        lastError = err;
        wavesOk = false;
        break;
      }
    }
    if (wavesOk && appliedWaveEdges.length > 0) {
      const val = validateFilletSolid(cur, body.bodies.length);
      if (val.ok) {
        const finalBrep = attachOperationLineage(cur, [body], opId, 'fillet', { generatedSourceEdges: appliedWaveEdges });
        return {
          brep: finalBrep,
          strategy: 'chained-wave',
          radiusMM,
          appliedEdgeNames: appliedWaveEdges,
          healedChains: heal.chains,
          consumedFaceNames: analysis.consumedFaceNames,
          bridgedSliverEdges: heal.bridgedSliverEdges,
          droppedTangentEdges: heal.droppedTangentEdges,
          analysis,
          volumeBeforeMM3: volBefore,
          volumeAfterMM3: val.volume,
          volumeDeltaMM3: val.volume - volBefore,
          check: val.check,
          warnings,
        };
      }
    }
  }

  if (lastError instanceof BrepError) {
    throw lastError;
  }
  const firstDiag = analysis.diagnostics[0];
  throw new BrepError(
    'GEOMETRY',
    `RADIUS_EXCEEDS_FACE: resilient fillet of ${+radiusMM.toFixed(6)} mm failed on [${targetNames.join(', ')}]`,
    undefined,
    undefined,
    firstDiag ?? {
      diagnosticCode: 'RADIUS_EXCEEDS_FACE',
      entityIds: targetNames,
      measured: radiusMM,
      ...(Number.isFinite(analysis.maxDirectRadiusMM) ? { limit: analysis.maxDirectRadiusMM } : {}),
      unit: 'mm',
      recoveryHint: 'Reduce the fillet radius or split the selection into separate fillet features.',
    },
  );
}
