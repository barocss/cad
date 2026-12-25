// Siemens NX Synchronous Technology-style Live Rules (#2192).
// Scans a B-rep in real time relative to selected seed face(s) to discover implicit geometric design intent:
// coplanar, parallel-offset (wall thickness), coaxial, equal-radius, symmetry-plane pairs, and G1 tangent chains.
import type { Point, Surface } from '../types.js';
import { faceGeometry, type FaceGeometry } from '../brep/analytic-boolean.js';
import type { Brep, BrepEdge, BrepFace } from '../brep/brep-core.js';
import { surfaceD1Evaluator } from '../core/derivatives.js';
import { curveDomain, evaluateCurve, surfaceDomain } from '../core/math.js';
import { cross, dot, len, scale, sub, dist, addScaled, subScaled, dotSub, clamp, neg } from '../core/vec3.js';
import { indexById, indexFieldById } from '../core/kernel-ssot-utils.js';

export type LiveRuleKind =
  | 'coplanar'
  | 'parallel-offset'
  | 'coaxial'
  | 'equal-radius'
  | 'symmetric'
  | 'tangent-chain';

export interface LiveRuleRelation {
  readonly kind: LiveRuleKind;
  readonly seedFace: string;
  readonly relatedFace: string;
  /** Wall thickness / offset distance for parallel-offset, radius for equal-radius, or symmetry axis. */
  readonly thicknessMM?: number;
  readonly radiusMM?: number;
  readonly symmetryAxis?: 'x' | 'y' | 'z';
  readonly symmetryPlaneOffset?: number;
}

export interface LiveRulesReport {
  readonly seedFaces: readonly string[];
  readonly relations: readonly LiveRuleRelation[];
  readonly byKind: {
    readonly coplanar: readonly string[];
    readonly parallelOffset: readonly string[];
    readonly coaxial: readonly string[];
    readonly equalRadius: readonly string[];
    readonly symmetric: readonly string[];
    readonly tangentChain: readonly string[];
  };
}

export interface LiveRuleFilter {
  readonly coplanar?: boolean;
  readonly parallelOffset?: boolean;
  readonly coaxial?: boolean;
  readonly equalRadius?: boolean;
  readonly symmetric?: boolean;
  readonly tangentChain?: boolean;
  /** Maximum wall thickness (mm) to classify opposite parallel planes as an offset pair (default: Infinity). */
  readonly maxThicknessMM?: number;
  /** Linear geometric tolerance (mm, default: 1e-4). */
  readonly toleranceMM?: number;
}

function baseName(name: string): string {
  const h = name.lastIndexOf('#');
  return h >= 0 && /^\d+$/.test(name.slice(h + 1)) ? name.slice(0, h) : name;
}

function faceName(f: BrepFace): string {
  return f.name ?? f.id;
}

function faceCentroid(brep: Brep, face: BrepFace, edgeMap: ReadonlyMap<string, BrepEdge>): Point {
  const loopSet = new Set(face.loops);
  const pts: Point[] = [];
  for (const co of brep.coedges) {
    if (!loopSet.has(co.loop)) continue;
    const e = edgeMap.get(co.edge)!;
    const [t0, t1] = curveDomain(e.curve);
    pts.push(evaluateCurve(e.curve, (t0 + t1) / 2));
  }
  if (!pts.length) return [0, 0, 0];
  return [
    pts.reduce((s, p) => s + p[0], 0) / pts.length,
    pts.reduce((s, p) => s + p[1], 0) / pts.length,
    pts.reduce((s, p) => s + p[2], 0) / pts.length,
  ];
}

const SYMMETRY_AXES = ['x', 'y', 'z'] as const;

function projOnAxis(p: Point, origin: Point, axis: Point): Point {
  return addScaled(origin, axis, dotSub(p, origin, axis));
}

function normalAtNurbsSurface(surface: Surface, sense: 'forward' | 'reversed', p: Point): Point | null {
  const dom = surfaceDomain(surface);
  const [u0, u1] = dom.u;
  const [v0, v1] = dom.v;
  const uSpan = u1 - u0;
  const vSpan = v1 - v0;
  if (!(uSpan > 0 && vSpan > 0)) return null;

  const evalD1 = surfaceD1Evaluator(surface);
  const gridN = 6;
  let bestU = 0.5 * (u0 + u1);
  let bestV = 0.5 * (v0 + v1);
  let bestDistSq = Infinity;
  for (let i = 0; i <= gridN; i++) {
    const u = u0 + (uSpan * i) / gridN;
    for (let j = 0; j <= gridN; j++) {
      const v = v0 + (vSpan * j) / gridN;
      const pt = evalD1(u, v).point;
      const dx = pt[0] - p[0];
      const dy = pt[1] - p[1];
      const dz = pt[2] - p[2];
      const dSq = dx * dx + dy * dy + dz * dz;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        bestU = u;
        bestV = v;
      }
    }
  }

  // Damped Gauss-Newton closest-point (u, v) projection clamped to surface domain
  let u = bestU;
  let v = bestV;
  for (let iter = 0; iter < 10; iter++) {
    const { point, du, dv } = evalD1(u, v);
    const r = sub(point, p);
    const dSq = dot(r, r);
    if (dSq <= 1e-18) break;
    const g11 = dot(du, du);
    const g12 = dot(du, dv);
    const g22 = dot(dv, dv);
    const b1 = -dot(r, du);
    const b2 = -dot(r, dv);
    const det = g11 * g22 - g12 * g12;
    let stepU = 0;
    let stepV = 0;
    if (Math.abs(det) > 1e-16) {
      stepU = (g22 * b1 - g12 * b2) / det;
      stepV = (g11 * b2 - g12 * b1) / det;
    } else if (g11 > 1e-16 || g22 > 1e-16) {
      stepU = g11 > 1e-16 ? b1 / g11 : 0;
      stepV = g22 > 1e-16 ? b2 / g22 : 0;
    } else {
      break;
    }

    let improved = false;
    let alpha = 1;
    for (let ls = 0; ls < 6; ls++) {
      const nu = clamp(u + alpha * stepU, u0, u1);
      const nv = clamp(v + alpha * stepV, v0, v1);
      const np = evalD1(nu, nv).point;
      const nr = sub(np, p);
      if (dot(nr, nr) < dSq) {
        u = nu;
        v = nv;
        improved = true;
        break;
      }
      alpha *= 0.5;
    }
    if (!improved) break;
  }

  let { du, dv } = evalD1(u, v);
  let nRaw = cross(du, dv);
  let nLen = len(nRaw);
  if (nLen <= 1e-10) {
    // Degenerate pole / collapsed boundary edge (e.g. triangular 3-edge corner patch): nudge inward
    const uMid = 0.5 * (u0 + u1);
    const vMid = 0.5 * (v0 + v1);
    const uNudged = u + (uMid - u) * 1e-3;
    const vNudged = v + (vMid - v) * 1e-3;
    ({ du, dv } = evalD1(uNudged, vNudged));
    nRaw = cross(du, dv);
    nLen = len(nRaw);
    if (nLen <= 1e-10) return null;
  }
  const n = scale(nRaw, 1 / nLen);
  return sense === 'reversed' ? neg(n) : n;
}

function normalAtGeo(face: BrepFace, g: FaceGeometry, p: Point): Point | null {
  if (g.kind === 'plane') return g.n;
  if (g.kind === 'cylinder') {
    const d = sub(p, g.c);
    const rad = subScaled(d, g.a, dot(d, g.a));
    const l = len(rad);
    return l > 1e-12 ? scale(rad, g.out / l) : null;
  }
  const analytic = face.analytic;
  if (analytic?.kind === 'sphere') {
    const d = sub(p, analytic.center);
    const l = len(d);
    return l > 1e-12 ? scale(d, analytic.outward / l) : null;
  }
  if (analytic?.kind === 'cone') {
    const d = sub(p, analytic.origin);
    const rad = subScaled(d, analytic.axis, dot(d, analytic.axis));
    const rLen = len(rad);
    if (rLen <= 1e-12) return null;
    const rHat = scale(rad, 1 / rLen);
    const nAway = subScaled(scale(rHat, Math.cos(analytic.halfAngle)), analytic.axis, Math.sin(analytic.halfAngle));
    const nLen = len(nAway);
    return nLen > 1e-12 ? scale(nAway, analytic.outward / nLen) : null;
  }
  if (analytic?.kind === 'torus') {
    const d = sub(p, analytic.center);
    const rad = subScaled(d, analytic.axis, dot(d, analytic.axis));
    const rLen = len(rad);
    if (rLen <= 1e-12) return null;
    const tubeCenter = addScaled(analytic.center, rad, analytic.majorRadius / rLen);
    const v = sub(p, tubeCenter);
    const vLen = len(v);
    return vLen > 1e-12 ? scale(v, analytic.outward / vLen) : null;
  }
  if (face.surface.kind === 'surface') {
    return normalAtNurbsSurface(face.surface, face.sense, p);
  }
  return null;
}

function bodyMidpoint(brep: Brep): Point {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const v of brep.vertices) {
    if (v.point[0] < minX) minX = v.point[0];
    if (v.point[1] < minY) minY = v.point[1];
    if (v.point[2] < minZ) minZ = v.point[2];
    if (v.point[0] > maxX) maxX = v.point[0];
    if (v.point[1] > maxY) maxY = v.point[1];
    if (v.point[2] > maxZ) maxZ = v.point[2];
  }
  if (!Number.isFinite(minX)) return [0, 0, 0];
  return [(minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2];
}

/**
 * Scan a B-rep relative to `seedFaces` and detect Siemens NX Synchronous Live Rules:
 * coplanar, parallel-offset, coaxial, equal-radius, symmetry-plane pairs, and G1 tangent chains.
 */
export function recognizeLiveRules(
  brep: Brep,
  seedFaces: readonly string[],
  options: { readonly maxThicknessMM?: number; readonly toleranceMM?: number } = {},
): LiveRulesReport {
  const tol = options.toleranceMM ?? 1e-4;
  const maxThick = options.maxThicknessMM ?? Infinity;
  const angTol = 1e-5;

  const edgeMap = indexById(brep.edges);
  const loopFace = indexFieldById(brep.loops, 'face');
  const geoMap = new Map<string, FaceGeometry>();
  const centroidMap = new Map<string, Point>();
  for (const f of brep.faces) {
    geoMap.set(f.id, faceGeometry(f));
    centroidMap.set(f.id, faceCentroid(brep, f, edgeMap));
  }

  // Build edge adjacency for G1 tangent propagation
  const edgeFaces = new Map<string, string[]>();
  for (const co of brep.coedges) {
    const fid = loopFace.get(co.loop)!;
    const list = edgeFaces.get(co.edge);
    if (list) list.push(fid);
    else edgeFaces.set(co.edge, [fid]);
  }
  const faceById = indexById(brep.faces);
  const smoothAdj = new Map<string, Set<string>>();
  for (const [eid, fids] of edgeFaces) {
    if (fids.length !== 2 || fids[0] === fids[1]) continue;
    const e = edgeMap.get(eid)!;
    const [t0, t1] = curveDomain(e.curve);
    const mid = evaluateCurve(e.curve, (t0 + t1) / 2);
    const nA = normalAtGeo(faceById.get(fids[0])!, geoMap.get(fids[0])!, mid);
    const nB = normalAtGeo(faceById.get(fids[1])!, geoMap.get(fids[1])!, mid);
    if (nA && nB && dot(nA, nB) >= 1 - 1e-4) {
      if (!smoothAdj.has(fids[0])) smoothAdj.set(fids[0], new Set());
      if (!smoothAdj.has(fids[1])) smoothAdj.set(fids[1], new Set());
      smoothAdj.get(fids[0])!.add(fids[1]);
      smoothAdj.get(fids[1])!.add(fids[0]);
    }
  }

  const seedExact = new Set(seedFaces);
  const seedBase = new Set(seedFaces.map(baseName));
  const seeds = brep.faces.filter(f => seedExact.has(faceName(f)) || seedExact.has(f.id) || seedBase.has(baseName(faceName(f))));
  const seedIdSet = new Set(seeds.map(s => s.id));
  const mid = bodyMidpoint(brep);

  const relations: LiveRuleRelation[] = [];
  const coplanar = new Set<string>();
  const parallelOffset = new Set<string>();
  const coaxial = new Set<string>();
  const equalRadius = new Set<string>();
  const symmetric = new Set<string>();
  const tangentChain = new Set<string>();

  for (const seed of seeds) {
    const sName = faceName(seed);
    const sGeo = geoMap.get(seed.id)!;
    const sC = centroidMap.get(seed.id)!;

    // 1. G1 Tangent-connected chain via BFS
    const visited = new Set<string>([seed.id]);
    const queue = [seed.id];
    while (queue.length) {
      const cur = queue.shift()!;
      for (const nbId of smoothAdj.get(cur) ?? []) {
        if (visited.has(nbId)) continue;
        visited.add(nbId);
        queue.push(nbId);
        if (!seedIdSet.has(nbId)) {
          const nbFace = faceById.get(nbId);
          if (!nbFace) continue;
          const nbName = faceName(nbFace);
          tangentChain.add(nbName);
          relations.push({ kind: 'tangent-chain', seedFace: sName, relatedFace: nbName });
        }
      }
    }

    // 2. Pairwise analytic geometric Live Rules
    for (const cand of brep.faces) {
      if (seedIdSet.has(cand.id)) continue;
      const cName = faceName(cand);
      const cGeo = geoMap.get(cand.id)!;
      const cC = centroidMap.get(cand.id)!;

      if (sGeo.kind === 'plane' && cGeo.kind === 'plane') {
        const nd = dot(sGeo.n, cGeo.n);
        const signedDist = dotSub(cGeo.o, sGeo.o, sGeo.n);
        if (nd >= 1 - angTol && Math.abs(signedDist) <= tol) {
          coplanar.add(cName);
          relations.push({ kind: 'coplanar', seedFace: sName, relatedFace: cName });
        } else if (nd <= -1 + angTol && signedDist < -tol) {
          // Opposite parallel faces separated through solid material (behind sGeo.n, not across an open air gap)
          const thick = -signedDist;
          if (thick <= maxThick) {
            parallelOffset.add(cName);
            relations.push({ kind: 'parallel-offset', seedFace: sName, relatedFace: cName, thicknessMM: thick });
          }
        }
        // Symmetry across body midplanes X=mid[0], Y=mid[1], Z=mid[2]
        for (let ax = 0; ax < 3; ax++) {
          const mirrorN: Point = [sGeo.n[0], sGeo.n[1], sGeo.n[2]];
          mirrorN[ax] = -mirrorN[ax];
          const mirrorC: Point = [sC[0], sC[1], sC[2]];
          mirrorC[ax] = 2 * mid[ax] - mirrorC[ax];
          if (Math.abs(sC[ax] - mid[ax]) > tol && dot(mirrorN, cGeo.n) >= 1 - angTol && dist(mirrorC, cC) <= tol * 10) {
            symmetric.add(cName);
            relations.push({
              kind: 'symmetric',
              seedFace: sName,
              relatedFace: cName,
              symmetryAxis: SYMMETRY_AXES[ax],
              symmetryPlaneOffset: mid[ax],
            });
          }
        }
      }

      if (sGeo.kind === 'cylinder' && cGeo.kind === 'cylinder') {
        const align = Math.abs(dot(sGeo.a, cGeo.a));
        const axisDist = len(cross(sub(cGeo.c, sGeo.c), sGeo.a));
        if (align >= 1 - angTol && axisDist <= tol) {
          coaxial.add(cName);
          relations.push({ kind: 'coaxial', seedFace: sName, relatedFace: cName, radiusMM: cGeo.r });
        }
        if (Math.abs(sGeo.r - cGeo.r) <= tol && sGeo.out === cGeo.out) {
          equalRadius.add(cName);
          relations.push({ kind: 'equal-radius', seedFace: sName, relatedFace: cName, radiusMM: cGeo.r });
        }
        // Cylindrical hole/boss symmetry across body midplanes:
        // require matching out sign (hole vs boss), reflected axis alignment, and seam-independent axis projection
        if (Math.abs(sGeo.r - cGeo.r) <= tol && sGeo.out === cGeo.out) {
          const sAxisC = projOnAxis(sC, sGeo.c, sGeo.a);
          const cAxisC = projOnAxis(cC, cGeo.c, cGeo.a);
          for (let ax = 0; ax < 3; ax++) {
            const mirrorA: Point = [sGeo.a[0], sGeo.a[1], sGeo.a[2]];
            mirrorA[ax] = -mirrorA[ax];
            const mirrorC: Point = [sAxisC[0], sAxisC[1], sAxisC[2]];
            mirrorC[ax] = 2 * mid[ax] - mirrorC[ax];
            if (
              Math.abs(sAxisC[ax] - mid[ax]) > tol
              && Math.abs(dot(mirrorA, cGeo.a)) >= 1 - angTol
              && dist(mirrorC, cAxisC) <= tol * 10
            ) {
              symmetric.add(cName);
              relations.push({
                kind: 'symmetric',
                seedFace: sName,
                relatedFace: cName,
                symmetryAxis: SYMMETRY_AXES[ax],
                symmetryPlaneOffset: mid[ax],
              });
            }
          }
        }
      }

      if (
        seed.analytic?.kind === 'sphere' && cand.analytic?.kind === 'sphere'
        && Math.abs(seed.analytic.radius - cand.analytic.radius) <= tol
        && seed.analytic.outward === cand.analytic.outward
      ) {
        equalRadius.add(cName);
        relations.push({ kind: 'equal-radius', seedFace: sName, relatedFace: cName, radiusMM: cand.analytic.radius });
      }
    }
  }

  return {
    seedFaces: seeds.map(faceName),
    relations,
    byKind: {
      coplanar: [...coplanar],
      parallelOffset: [...parallelOffset],
      coaxial: [...coaxial],
      equalRadius: [...equalRadius],
      symmetric: [...symmetric],
      tangentChain: [...tangentChain],
    },
  };
}

/**
 * Expand a direct-edit face selection according to active Siemens NX Live Rules.
 * Returns deduplicated list containing all original `seedFaces` plus any faces matched by enabled rules.
 */
export function expandFaceSelectionByLiveRules(
  brep: Brep,
  seedFaces: readonly string[],
  rules: LiveRuleFilter,
): readonly string[] {
  const report = recognizeLiveRules(brep, seedFaces, {
    maxThicknessMM: rules.maxThicknessMM,
    toleranceMM: rules.toleranceMM,
  });
  const out = new Set<string>(report.seedFaces);
  if (rules.coplanar) for (const f of report.byKind.coplanar) out.add(f);
  if (rules.parallelOffset) for (const f of report.byKind.parallelOffset) out.add(f);
  if (rules.coaxial) for (const f of report.byKind.coaxial) out.add(f);
  if (rules.equalRadius) for (const f of report.byKind.equalRadius) out.add(f);
  if (rules.symmetric) for (const f of report.byKind.symmetric) out.add(f);
  if (rules.tangentChain) for (const f of report.byKind.tangentChain) out.add(f);
  return [...out];
}
