import type { Brep, BrepEdge, BrepFace } from '../../brep/brep-core.js';
import { appendToMapArray, incMapCount } from '../../core/kernel-ssot-utils.js';
import { sameAnalyticCarrier } from '../../brep/analytic-descriptor.js';
import { brepSignedVolumeFast } from '../../brep/solid-mass.js';
import { curveDomain, evaluateCurve } from '../../core/math.js';
import { cross, dot, len, sub, unit, dist, subScaled, dotSub, clamp, neg } from '../../core/vec3.js';
import { linearToleranceMM } from '../../numeric-policy.js';
import type { Point } from '../../types.js';
import { convexAt, geoOf, isStraightCurve, normalOf, type Geo, type Use } from '../edge-finish-reach.js';
import type { FilletSeamKind, RolloverTopology, EdgeEndpointFrame } from './types.js';

export function rolloverBodyScaleMM(body: Brep): number {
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

export function rolloverSafeVolume(body: Brep): number {
  try {
    const vol = brepSignedVolumeFast(body);
    return Number.isFinite(vol) ? vol : 0;
  } catch {
    return 0;
  }
}

export function stripNumericPieceSuffix(name: string): string {
  return name.replace(/#\d+$/, '');
}

export function canonicalFacePairKey(name: string): string {
  const parts = name.split('|');
  if (parts.length !== 2) return stripNumericPieceSuffix(name);
  const a = stripNumericPieceSuffix(parts[0]);
  const b = stripNumericPieceSuffix(parts[1]);
  return a <= b ? `${a}|${b}` : `${b}|${a}`;
}

export function resolveCachedFaceGeo(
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

export function buildRolloverTopology(body: Brep): RolloverTopology {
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
    appendToMapArray(atVertex, v0, edge);
    if (v1 !== v0) {
      appendToMapArray(atVertex, v1, edge);
    }
  }
  return { scaleMM, tol, faceById, edgeById, usesOf, atVertex, geomOf };
}

export function measureEdgeArcLengthMM(edge: BrepEdge): number {
  if (isStraightCurve(edge.curve)) {
    const cps = edge.curve.controlPoints;
    return dist(cps[cps.length - 1], cps[0]);
  }
  const [t0, t1] = curveDomain(edge.curve);
  const steps = 16;
  let total = 0;
  let prev = evaluateCurve(edge.curve, t0);
  for (let i = 1; i <= steps; i++) {
    const t = t0 + ((t1 - t0) * i) / steps;
    const cur = evaluateCurve(edge.curve, t);
    total += dist(cur, prev);
    prev = cur;
  }
  return total;
}

export function computeEdgeEndpointFrames(edge: BrepEdge): readonly [EdgeEndpointFrame, EdgeEndpointFrame] {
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

export function classifySeamKind(uses: readonly Use[]): FilletSeamKind {
  if (uses.length !== 2) return 'planar-planar';
  const k0 = uses[0].geometry.kind === 'plane';
  const k1 = uses[1].geometry.kind === 'plane';
  if (k0 && k1) return 'planar-planar';
  if (k0 || k1) return 'curved-planar';
  return 'curved-curved';
}

export function evaluateEdgeDihedral(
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
  const dir0 = uses[0].sense === 'forward' ? tangent : neg(tangent);
  const dir1 = uses[1].sense === 'forward' ? tangent : neg(tangent);
  const c0 = cross(n0, dir0);
  const c1 = cross(n1, dir1);
  if (len(c0) <= 1e-12 || len(c1) <= 1e-12) return { convexity: 'unknown', dihedralDeg: 180 };
  const w0 = unit(c0);
  const w1 = unit(c1);
  const dotW = clamp(dot(w0, w1), -1, 1);
  const alphaDeg = (Math.acos(dotW) * 180) / Math.PI;
  if (dot(n0, n1) > 1 - 1e-6 && dotW < -1 + 1e-6) {
    return { convexity: 'tangent', dihedralDeg: 180 };
  }
  const isConvex = convexAt([{ n: n0, w: w0 }, { n: n1, w: w1 }]);
  return { convexity: isConvex ? 'convex' : 'concave', dihedralDeg: alphaDeg };
}

export function edgesShareFaceOrNormals(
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
  const matchDirect = dist(na0, nb0) < 1e-4 && dist(na1, nb1) < 1e-4;
  const matchSwap = dist(na0, nb1) < 1e-4 && dist(na1, nb0) < 1e-4;
  return matchDirect || matchSwap;
}

export function areEdgesTangentAtSharedVertex(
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

export function sameFaceSupport(
  topo: RolloverTopology,
  fA: BrepFace,
  fB: BrepFace,
): boolean {
  if (fA.id === fB.id) return true;
  const tol = Math.max(1e-4, 1e-3 * topo.scaleMM);
  if (fA.analytic && fB.analytic) {
    return sameAnalyticCarrier(fA.analytic, fB.analytic, tol, { checkOrientation: true });
  }
  const gA = topo.geomOf(fA.id);
  const gB = topo.geomOf(fB.id);
  if (gA.kind !== gB.kind) return false;
  if (gA.kind === 'plane' && gB.kind === 'plane') {
    return dot(gA.n, gB.n) >= 1 - 1e-4 && Math.abs(dotSub(gB.o, gA.o, gA.n)) <= tol;
  }
  if (gA.kind === 'cylinder' && gB.kind === 'cylinder') {
    if (gA.out !== gB.out) return false;
    if (Math.abs(dot(gA.a, gB.a)) < 1 - 1e-4) return false;
    if (Math.abs(gA.r - gB.r) > tol) return false;
    const diff = sub(gB.c, gA.c);
    const perp = subScaled(diff, gA.a, dot(diff, gA.a));
    return len(perp) <= tol;
  }
  if (gA.kind === 'revolution' && gB.kind === 'revolution') {
    if (gA.sign !== gB.sign) return false;
    if (Math.abs(dot(gA.R.a, gB.R.a)) < 1 - 1e-4) return false;
    const diff = sub(gB.R.c, gA.R.c);
    const perp = subScaled(diff, gA.R.a, dot(diff, gA.R.a));
    return len(perp) <= tol;
  }
  return false;
}

export function sameEdgeFacePairSupport(
  topo: RolloverTopology,
  a: BrepEdge,
  b: BrepEdge,
): boolean {
  if (a.id === b.id) return true;
  const uA = topo.usesOf.get(a.id);
  const uB = topo.usesOf.get(b.id);
  if (!uA || !uB || uA.length !== 2 || uB.length !== 2) return false;
  const matchDirect =
    sameFaceSupport(topo, uA[0].face, uB[0].face) && sameFaceSupport(topo, uA[1].face, uB[1].face);
  const matchSwap =
    !matchDirect &&
    sameFaceSupport(topo, uA[0].face, uB[1].face) &&
    sameFaceSupport(topo, uA[1].face, uB[0].face);
  if (!matchDirect && !matchSwap) return false;
  const cA = evaluateEdgeDihedral(a, uA).convexity;
  const cB = evaluateEdgeDihedral(b, uB).convexity;
  return cA === cB;
}

export function hasFaceDisambiguationSuffix(name: string): boolean {
  const parts = name.split('|');
  if (parts.length !== 2) return false;
  return /#\d+$/.test(parts[0]) || /#\d+$/.test(parts[1]);
}

export function resolveCandidateEdges(
  body: Brep,
  edgeNames: readonly string[],
  expandSplitPieces: boolean,
  topo: RolloverTopology,
): { readonly edges: BrepEdge[]; readonly unresolved: string[]; readonly splitGroups: string[][] } {
  const byExact = new Map<string, BrepEdge>();
  const byBase = new Map<string, BrepEdge[]>();
  const byPairKey = new Map<string, BrepEdge[]>();

  for (let i = 0; i < body.edges.length; i++) {
    const e = body.edges[i];
    if (e.name) {
      byExact.set(e.name, e);
      const base = stripNumericPieceSuffix(e.name);
      appendToMapArray(byBase, base, e);
      const pk = canonicalFacePairKey(e.name);
      appendToMapArray(byPairKey, pk, e);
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
        const siblings = (byPairKey.get(pk) ?? []).filter(sib => sameEdgeFacePairSupport(topo, exact, sib));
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
    if (expandSplitPieces && !hasFaceDisambiguationSuffix(query)) {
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

export function findRoot(parent: number[], x: number): number {
  let cur = x;
  while (parent[cur] !== cur) {
    parent[cur] = parent[parent[cur]];
    cur = parent[cur];
  }
  return cur;
}

export function isChainClosedLoop(edges: readonly BrepEdge[]): boolean {
  if (edges.length === 0) return false;
  if (edges.length === 1 && edges[0].vertices[0] === edges[0].vertices[1]) return true;
  const degree = new Map<string, number>();
  for (let i = 0; i < edges.length; i++) {
    const v0 = edges[i].vertices[0];
    const v1 = edges[i].vertices[1];
    incMapCount(degree, v0);
    incMapCount(degree, v1);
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
