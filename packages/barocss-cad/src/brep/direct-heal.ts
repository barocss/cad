// Layer 0 B-Rep Feature Recognition & Face Deletion / Unblend Healing (#1558, #3599).
import { faceGeometry, type FaceGeometry } from './analytic-boolean.js';
import { planeDescriptorFromBilinear } from './analytic-descriptor.js';
import {
  BrepError,
  buildBrep,
  checkBrep,
  lineCurve,
  type Brep,
  type BrepCheckReport,
  type BrepCoedge,
  type BrepEdge,
  type BrepFace,
  type BrepFaceInput,
  type BrepLoop,
  type BrepLoopInput,
  type BrepVertex,
} from './brep-core.js';
import { attachOperationLineage } from './brep-lineage.js';
import { buildHealRefusalError, tryHealByAnalyticExtension } from './direct-heal-analytic.js';
import { brepMassProperties } from './solid-mass.js';
import { curveDomain, evaluateCurve, evaluateSurface, surfaceD1Into, surfaceDomain } from '../core/math.js';
import { add, cross, dot, len, scale, sub, unit } from '../core/vec3.js';
import { linearToleranceMM } from '../numeric-policy.js';
import type { Curve, Point, Surface } from '../types.js';

export type DirectFeatureKind =
  | 'through-hole'
  | 'blind-hole'
  | 'boss'
  | 'fillet'
  | 'chamfer'
  | 'pocket';

export interface RecognizedDirectFeature {
  readonly id: string;
  readonly kind: DirectFeatureKind;
  readonly faceIds: readonly string[];
  readonly faceNames: readonly string[];
  /** Adjacent host/support face names (e.g. top/bottom faces for holes, support faces for fillets/chamfers). */
  readonly supportFaceNames: readonly string[];
  readonly axis?: Point;
  readonly origin?: Point;
  readonly radiusMM?: number;
  readonly diameterMM?: number;
  readonly depthMM?: number;
  readonly widthMM?: number;
  readonly angleDeg?: number;
  readonly convexity?: 'convex' | 'concave';
  /** Surface continuity class for recognized blends ('G1' circular cylinder vs 'G2' curvature-continuous NURBS). */
  readonly continuity?: 'G1' | 'G2';
}

export interface DirectFeatureRecognitionResult {
  readonly features: readonly RecognizedDirectFeature[];
  readonly counts: {
    readonly throughHoles: number;
    readonly blindHoles: number;
    readonly bosses: number;
    readonly fillets: number;
    readonly chamfers: number;
    readonly pockets: number;
  };
}

export interface DeleteFaceHealOptions {
  readonly id?: string;
  /** Automatically include coaxial cylinder pieces belonging to the same hole/boss/fillet (default: true). */
  readonly expandCoaxial?: boolean;
}

export interface DirectModelingResult {
  readonly brep: Brep;
  readonly operation: 'delete-face-heal' | 'unblend' | 'resize-cylinder' | 'move-face';
  readonly removedFaceNames: readonly string[];
  readonly modifiedFaceNames: readonly string[];
  readonly volumeBeforeMM3: number;
  readonly volumeAfterMM3: number;
  readonly volumeDeltaMM3: number;
  readonly check: BrepCheckReport;
}

// ---- Geometry & Topology Helpers ----

function bodyScaleMM(brep: Brep): number {
  let maxC = 1;
  for (const v of brep.vertices) {
    for (let k = 0; k < 3; k++) maxC = Math.max(maxC, Math.abs(v.point[k]));
  }
  return maxC;
}

export function safeVolume(brep: Brep): number {
  try {
    return brepMassProperties(brep, 1).volume;
  } catch {
    return 0;
  }
}

export function solve3(rows: readonly [Point, Point, Point], b: readonly [number, number, number]): Point | null {
  const c0 = cross(rows[1], rows[2]);
  const det = dot(rows[0], c0);
  if (Math.abs(det) < 1e-12) return null;
  const c1 = cross(rows[2], rows[0]);
  const c2 = cross(rows[0], rows[1]);
  return scale(add(add(scale(c0, b[0]), scale(c1, b[1])), scale(c2, b[2])), 1 / det);
}

export function signedArea2D(pts: readonly (readonly [number, number])[]): number {
  if (pts.length < 3) return 0;
  const x0 = pts[0][0], y0 = pts[0][1];
  let area2 = 0;
  for (let i = 1; i + 1 < pts.length; i++) {
    area2 += (pts[i][0] - x0) * (pts[i + 1][1] - y0) - (pts[i + 1][0] - x0) * (pts[i][1] - y0);
  }
  return area2 / 2;
}

function intersectThreePlanes(
  p0: { readonly o: Point; readonly n: Point },
  p1: { readonly o: Point; readonly n: Point },
  p2: { readonly o: Point; readonly n: Point },
): Point | null {
  return solve3(
    [p0.n, p1.n, p2.n],
    [dot(p0.n, p0.o), dot(p1.n, p1.o), dot(p2.n, p2.o)],
  );
}

export function rebuildBilinearPlaneSurface(
  id: string,
  points: readonly Point[],
  origin: Point,
  normal: Point,
  xHint?: Point,
): Surface {
  const n = unit(normal);
  let uAxis: Point;
  if (xHint) {
    const proj = sub(xHint, scale(n, dot(xHint, n)));
    uAxis = len(proj) > 1e-9 ? unit(proj) : unit(Math.abs(n[0]) < 0.9 ? cross([1, 0, 0], n) : cross([0, 1, 0], n));
  } else {
    uAxis = unit(Math.abs(n[0]) < 0.9 ? cross([1, 0, 0], n) : cross([0, 1, 0], n));
  }
  const vAxis = unit(cross(n, uAxis));

  const localOrigin = points.length > 0
    ? sub(points[0], scale(n, dot(sub(points[0], origin), n)))
    : origin;

  let uMin = Infinity, uMax = -Infinity, vMin = Infinity, vMax = -Infinity;
  for (const pt of points) {
    const d = sub(pt, localOrigin);
    const u = dot(d, uAxis);
    const v = dot(d, vAxis);
    if (u < uMin) uMin = u;
    if (u > uMax) uMax = u;
    if (v < vMin) vMin = v;
    if (v > vMax) vMax = v;
  }
  if (!Number.isFinite(uMin)) { uMin = -1; uMax = 1; vMin = -1; vMax = 1; }
  const pad = Math.max(0.5, 0.25 * Math.max(uMax - uMin, vMax - vMin, 1));
  const at = (u: number, v: number): Point => add(localOrigin, add(scale(uAxis, u), scale(vAxis, v)));
  return {
    kind: 'surface',
    id,
    degreeU: 1,
    degreeV: 1,
    knotsU: [0, 0, 1, 1],
    knotsV: [0, 0, 1, 1],
    controlPoints: [
      [at(uMin - pad, vMin - pad), at(uMin - pad, vMax + pad)],
      [at(uMax + pad, vMin - pad), at(uMax + pad, vMax + pad)],
    ],
    weights: [[1, 1], [1, 1]],
  };
}

export function affinePcurveOnBilinearPlane(edgeCurve: Curve, surface: Surface, id: string): Curve {
  const S00 = surface.controlPoints[0][0];
  const dU = sub(surface.controlPoints[1][0], S00);
  const dV = sub(surface.controlPoints[0][1], S00);
  const uLen2 = dot(dU, dU);
  const vLen2 = dot(dV, dV);
  const controlPoints = edgeCurve.controlPoints.map(pt => {
    const d = sub(pt, S00);
    return [dot(d, dU) / uLen2, dot(d, dV) / vLen2, 0] as Point;
  });
  return {
    kind: 'curve',
    id,
    degree: edgeCurve.degree,
    knots: [...edgeCurve.knots],
    controlPoints,
    weights: [...edgeCurve.weights],
  };
}

export interface BrepAdjacencyIndex {
  readonly scaleMM: number;
  readonly tol: number;
  readonly faceById: ReadonlyMap<string, BrepFace>;
  readonly loopById: ReadonlyMap<string, BrepLoop>;
  readonly coedgeById: ReadonlyMap<string, BrepCoedge>;
  readonly edgeById: ReadonlyMap<string, BrepEdge>;
  readonly vertexById: ReadonlyMap<string, BrepVertex>;
  readonly faceGeo: ReadonlyMap<string, FaceGeometry>;
  readonly edgeCoedges: ReadonlyMap<string, readonly BrepCoedge[]>;
  readonly faceNeighbors: ReadonlyMap<string, ReadonlySet<string>>;
  readonly faceEdges: ReadonlyMap<string, readonly BrepEdge[]>;
}

export function buildAdjacencyIndex(brep: Brep): BrepAdjacencyIndex {
  const scaleMM = bodyScaleMM(brep);
  const tol = linearToleranceMM(scaleMM);
  const faceById = new Map(brep.faces.map(f => [f.id, f]));
  const loopById = new Map(brep.loops.map(l => [l.id, l]));
  const coedgeById = new Map(brep.coedges.map(c => [c.id, c]));
  const edgeById = new Map(brep.edges.map(e => [e.id, e]));
  const vertexById = new Map(brep.vertices.map(v => [v.id, v]));

  const faceGeo = new Map<string, FaceGeometry>();
  for (const f of brep.faces) {
    try {
      faceGeo.set(f.id, faceGeometry(f, scaleMM));
    } catch {
      faceGeo.set(f.id, { kind: 'other' });
    }
  }

  const edgeCoedges = new Map<string, BrepCoedge[]>();
  for (const c of brep.coedges) {
    let list = edgeCoedges.get(c.edge);
    if (!list) { list = []; edgeCoedges.set(c.edge, list); }
    list.push(c);
  }

  const faceNeighbors = new Map<string, Set<string>>();
  const faceEdges = new Map<string, BrepEdge[]>();
  for (const f of brep.faces) {
    const nSet = new Set<string>();
    const eList: BrepEdge[] = [];
    const seenE = new Set<string>();
    for (const lid of f.loops) {
      const lp = loopById.get(lid);
      if (!lp) continue;
      for (const cid of lp.coedges) {
        const co = coedgeById.get(cid);
        if (!co) continue;
        const ed = edgeById.get(co.edge);
        if (ed && !seenE.has(ed.id)) {
          seenE.add(ed.id);
          eList.push(ed);
        }
        if (co.twin) {
          const tw = coedgeById.get(co.twin);
          if (tw) {
            const otherLoop = loopById.get(tw.loop);
            if (otherLoop && otherLoop.face !== f.id) nSet.add(otherLoop.face);
          }
        }
      }
    }
    faceNeighbors.set(f.id, nSet);
    faceEdges.set(f.id, eList);
  }

  return {
    scaleMM, tol, faceById, loopById, coedgeById, edgeById, vertexById,
    faceGeo, edgeCoedges, faceNeighbors, faceEdges,
  };
}

export function faceOutwardNormalAt(g: FaceGeometry, pt: Point): Point | null {
  if (g.kind === 'plane') return g.n;
  if (g.kind === 'cylinder') {
    const d = sub(pt, g.c);
    const rad = sub(d, scale(g.a, dot(d, g.a)));
    const rl = len(rad);
    if (rl < 1e-12) return null;
    return scale(rad, g.out / rl);
  }
  return null;
}

function cylinderAxialExtent(faceIds: readonly string[], idx: BrepAdjacencyIndex, c: Point, a: Point): { minZ: number; maxZ: number; span: number } {
  let minZ = Infinity, maxZ = -Infinity;
  for (const fid of faceIds) {
    for (const ed of idx.faceEdges.get(fid) ?? []) {
      for (const cp of ed.curve.controlPoints) {
        const z = dot(sub(cp, c), a);
        if (z < minZ) minZ = z;
        if (z > maxZ) maxZ = z;
      }
    }
  }
  if (!Number.isFinite(minZ)) return { minZ: 0, maxZ: 0, span: 0 };
  return { minZ, maxZ, span: Math.max(0, maxZ - minZ) };
}

function cylinderAngularSweepRad(faceIds: readonly string[], idx: BrepAdjacencyIndex, c: Point, a: Point): number {
  const ref: Point = Math.abs(a[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const e1 = unit(cross(a, ref));
  const e2 = unit(cross(a, e1));
  const angles: number[] = [];

  for (const fid of faceIds) {
    for (const ed of idx.faceEdges.get(fid) ?? []) {
      const [t0, t1] = curveDomain(ed.curve);
      const steps = ed.curve.degree === 1 && ed.curve.controlPoints.length === 2 ? 2 : 12;
      for (let s = 0; s <= steps; s++) {
        const pt = evaluateCurve(ed.curve, t0 + ((t1 - t0) * s) / steps);
        const d = sub(pt, c);
        const rx = dot(d, e1), ry = dot(d, e2);
        if (Math.hypot(rx, ry) > 1e-6) {
          angles.push(Math.atan2(ry, rx));
        }
      }
    }
  }
  if (angles.length < 2) return 0;
  angles.sort((x, y) => x - y);
  let maxGap = 0;
  for (let i = 0; i < angles.length; i++) {
    const next = i + 1 < angles.length ? angles[i + 1] : angles[0] + 2 * Math.PI;
    const gap = next - angles[i];
    if (gap > maxGap) maxGap = gap;
  }
  return Math.max(0, 2 * Math.PI - maxGap);
}

export function sameCylinderCarrier(
  a: { readonly c: Point; readonly a: Point; readonly r: number; readonly out: 1 | -1 },
  b: { readonly c: Point; readonly a: Point; readonly r: number; readonly out: 1 | -1 },
  tol: number,
): boolean {
  if (a.out !== b.out) return false;
  if (Math.abs(a.r - b.r) > Math.max(1e-4, 10 * tol)) return false;
  if (len(cross(a.a, b.a)) > 1e-5) return false;
  const distToAxis = len(cross(sub(b.c, a.c), a.a));
  return distToAxis <= Math.max(1e-4, 10 * tol);
}

export function isStraightLineCurve(curve: Curve, tol = 1e-3): { readonly p0: Point; readonly p1: Point; readonly dir: Point; readonly length: number } | null {
  const cps = curve.controlPoints;
  if (cps.length < 2) return null;
  const p0 = cps[0];
  const p1 = cps[cps.length - 1];
  const chord = sub(p1, p0);
  const length = len(chord);
  if (length < 1e-6) return null;
  const dir = scale(chord, 1 / length);
  for (let i = 1; i < cps.length - 1; i++) {
    const v = sub(cps[i], p0);
    const perp = len(cross(v, dir));
    if (perp > tol) return null;
  }
  return { p0, p1, dir, length };
}

export function surfaceNormalNearPoint(face: BrepFace, target: Point): Point | null {
  if (face.surface.kind !== 'surface') return null;
  const surf = face.surface;
  const dom = surfaceDomain(surf);
  const uMid = 0.5 * (dom.u[0] + dom.u[1]);
  const vMid = 0.5 * (dom.v[0] + dom.v[1]);
  const epsU = 1e-3 * (dom.u[1] - dom.u[0]);
  const epsV = 1e-3 * (dom.v[1] - dom.v[0]);
  const candidates: readonly [number, number][] = [
    [dom.u[0] + epsU, vMid],
    [dom.u[1] - epsU, vMid],
    [uMid, dom.v[0] + epsV],
    [uMid, dom.v[1] - epsV],
    [uMid, vMid],
  ];
  let best: readonly [number, number] = candidates[0];
  let bestDist = Infinity;
  for (const [u, v] of candidates) {
    const pt = evaluateSurface(surf, u, v);
    const d = len(sub(pt, target));
    if (d < bestDist) {
      bestDist = d;
      best = [u, v];
    }
  }
  const d1 = surfaceD1Into(surf);
  const out = new Float64Array(9);
  if (!d1(best[0], best[1], out)) return null;
  const du: Point = [out[3], out[4], out[5]];
  const dv: Point = [out[6], out[7], out[8]];
  const nRaw = cross(du, dv);
  const nLen = len(nRaw);
  if (nLen < 1e-12) return null;
  const n = scale(nRaw, 1 / nLen);
  return face.sense === 'reversed' ? scale(n, -1) : n;
}

export function stableFaceName(f: BrepFace): string {
  return f.name ?? (f.id.split('/').pop() ?? f.id);
}

export function resolveFaceSelection(
  brep: Brep,
  faceNames: readonly string[],
  expandCoaxial: boolean,
  idx: BrepAdjacencyIndex,
): Set<string> {
  const selected = new Set<string>();
  for (const name of faceNames) {
    const exact = brep.faces.filter(f => f.name === name || f.id === name);
    if (exact.length > 0) {
      for (const f of exact) selected.add(f.id);
      continue;
    }
    const suffix = name.split('/').pop() ?? name;
    const bySuffix = brep.faces.filter(f => (f.id.split('/').pop() ?? f.id) === suffix);
    if (bySuffix.length > 0) {
      for (const f of bySuffix) selected.add(f.id);
      continue;
    }
    const base = brep.faces.filter(f => (f.name ?? '').split('#')[0] === name);
    if (base.length === 0) {
      throw new BrepError('INPUT', `SELECTION: no face named '${name}'`);
    }
    for (const f of base) selected.add(f.id);
  }
  if (expandCoaxial) {
    // Expand coaxial cylindrical halves strictly via shared-edge BFS (`idx.faceNeighbors`) so
    // disconnected coaxial holes (e.g. opposite ears of a clevis across an air gap) are NEVER
    // cascade-deleted (#3647).
    const queue = [...selected];
    while (queue.length > 0) {
      const fid = queue.shift()!;
      const g = idx.faceGeo.get(fid);
      if (!g || g.kind !== 'cylinder') continue;
      const neighbors = idx.faceNeighbors.get(fid);
      if (!neighbors) continue;
      for (const nbId of neighbors) {
        if (selected.has(nbId)) continue;
        const og = idx.faceGeo.get(nbId);
        if (og && og.kind === 'cylinder' && sameCylinderCarrier(g, og, idx.tol)) {
          selected.add(nbId);
          queue.push(nbId);
        }
      }
    }
  }
  return selected;
}

// ---- 1. Direct Modeling Feature Recognition ----

/**
 * Automatically recognizes manufacturing and direct-modeling features on a history-free B-rep solid:
 * through-holes, blind-holes, cylindrical bosses, tangent edge fillets, oblique edge chamfers,
 * and planar pockets.
 */
export function recognizeDirectFeatures(brep: Brep): DirectFeatureRecognitionResult {
  const idx = buildAdjacencyIndex(brep);
  const features: RecognizedDirectFeature[] = [];
  const claimedFaces = new Set<string>();

  // A. Group coaxial cylindrical faces
  const cylFaceIds = brep.faces
    .filter(f => idx.faceGeo.get(f.id)?.kind === 'cylinder')
    .map(f => f.id);

  const visitedCyl = new Set<string>();
  let holeIdx = 1, bossIdx = 1, filletIdx = 1, chamferIdx = 1, pocketIdx = 1;

  for (const startId of cylFaceIds) {
    if (visitedCyl.has(startId)) continue;
    const g0 = idx.faceGeo.get(startId)!;
    if (g0.kind !== 'cylinder') continue;

    // Collect topologically connected coaxial faces via shared-edge BFS so disconnected coaxial
    // holes across an air gap (e.g. clevis ears) remain separate recognized features (#3647).
    const group: string[] = [startId];
    visitedCyl.add(startId);
    const bfsQueue: string[] = [startId];
    while (bfsQueue.length > 0) {
      const curId = bfsQueue.shift()!;
      const neighbors = idx.faceNeighbors.get(curId);
      if (!neighbors) continue;
      for (const nbId of neighbors) {
        if (visitedCyl.has(nbId)) continue;
        const og = idx.faceGeo.get(nbId);
        if (og && og.kind === 'cylinder' && sameCylinderCarrier(g0, og, idx.tol)) {
          group.push(nbId);
          visitedCyl.add(nbId);
          bfsQueue.push(nbId);
        }
      }
    }

    const groupSet = new Set(group);
    const sweepRad = cylinderAngularSweepRad(group, idx, g0.c, g0.a);
    const extent = cylinderAxialExtent(group, idx, g0.c, g0.a);

    // Check adjacent faces & tangent contacts along longitudinal edges
    const tangentSupports = new Set<string>();
    const endPlanarNeighbors = new Map<string, { readonly face: BrepFace; readonly isInnerLoopOnNeighbor: boolean; readonly zCoord: number }>();

    for (const fid of group) {
      const f = idx.faceById.get(fid)!;
      for (const lid of f.loops) {
        const lp = idx.loopById.get(lid)!;
        for (const cid of lp.coedges) {
          const co = idx.coedgeById.get(cid)!;
          if (!co.twin) continue;
          const tw = idx.coedgeById.get(co.twin)!;
          const nbLoop = idx.loopById.get(tw.loop)!;
          const nbFace = idx.faceById.get(nbLoop.face)!;
          if (groupSet.has(nbFace.id)) continue;

          const ed = idx.edgeById.get(co.edge)!;
          const [t0, t1] = curveDomain(ed.curve);
          const midPt = evaluateCurve(ed.curve, 0.5 * (t0 + t1));
          const p0 = evaluateCurve(ed.curve, t0);
          const p1 = evaluateCurve(ed.curve, t1);
          const chord = sub(p1, p0);
          const isAxialEdge = ed.curve.degree === 1 && len(chord) > 1e-6 && Math.abs(dot(unit(chord), g0.a)) > 0.95;

          const nbGeo = idx.faceGeo.get(nbFace.id);
          if (isAxialEdge && nbGeo) {
            const nCyl = faceOutwardNormalAt(g0, midPt);
            const nNb = faceOutwardNormalAt(nbGeo, midPt);
            if (nCyl && nNb && dot(nCyl, nNb) > 0.94) {
              tangentSupports.add(nbFace.id);
            }
          } else if (nbGeo && nbGeo.kind === 'plane' && Math.abs(dot(nbGeo.n, g0.a)) > 0.95) {
            endPlanarNeighbors.set(nbFace.id, {
              face: nbFace,
              isInnerLoopOnNeighbor: nbLoop.kind === 'inner',
              zCoord: dot(sub(midPt, g0.c), g0.a),
            });
          }
        }
      }
    }

    // Classify: Fillet vs Hole vs Boss
    if (tangentSupports.size >= 2 && sweepRad < Math.PI * 1.05) {
      const supportNames = [...tangentSupports].map(id => stableFaceName(idx.faceById.get(id)!));
      features.push({
        id: `fillet_${filletIdx++}`,
        kind: 'fillet',
        faceIds: group,
        faceNames: group.map(id => stableFaceName(idx.faceById.get(id)!)),
        supportFaceNames: supportNames,
        axis: g0.a,
        origin: add(g0.c, scale(g0.a, 0.5 * (extent.minZ + extent.maxZ))),
        radiusMM: g0.r,
        diameterMM: 2 * g0.r,
        depthMM: extent.span,
        convexity: g0.out === 1 ? 'convex' : 'concave',
        continuity: 'G1',
      });
      for (const id of group) claimedFaces.add(id);
      continue;
    }

    if (g0.out === -1 && sweepRad > Math.PI * 1.5) {
      // Concave full/nearly-full cylinder -> Through-Hole or Blind-Hole
      const endList = [...endPlanarNeighbors.values()];
      // Check if one end is a floor cap (outer loop of that plane is bounded solely by this hole)
      const capFaces = endList.filter(e => !e.isInnerLoopOnNeighbor && e.face.loops.length === 1);
      const hostFaces = endList.filter(e => e.isInnerLoopOnNeighbor);

      const isBlind = capFaces.length === 1 && hostFaces.length >= 1;
      const holeFaces = isBlind ? [...group, capFaces[0].face.id] : group;
      for (const id of holeFaces) claimedFaces.add(id);

      features.push({
        id: `hole_${holeIdx++}`,
        kind: isBlind ? 'blind-hole' : 'through-hole',
        faceIds: holeFaces,
        faceNames: holeFaces.map(id => stableFaceName(idx.faceById.get(id)!)),
        supportFaceNames: hostFaces.map(h => stableFaceName(h.face)),
        axis: g0.a,
        origin: add(g0.c, scale(g0.a, 0.5 * (extent.minZ + extent.maxZ))),
        radiusMM: g0.r,
        diameterMM: 2 * g0.r,
        depthMM: extent.span,
        convexity: 'concave',
      });
      continue;
    }

    if (g0.out === 1 && sweepRad > Math.PI * 1.5) {
      // Convex full cylinder -> Boss / Pin if it sits on a host plane (inner loop on host)
      const endList = [...endPlanarNeighbors.values()];
      const hostFaces = endList.filter(e => e.isInnerLoopOnNeighbor);
      const topCaps = endList.filter(e => !e.isInnerLoopOnNeighbor && e.face.loops.length === 1);
      if (hostFaces.length >= 1) {
        const bossFaces = topCaps.length === 1 ? [...group, topCaps[0].face.id] : group;
        for (const id of bossFaces) claimedFaces.add(id);
        features.push({
          id: `boss_${bossIdx++}`,
          kind: 'boss',
          faceIds: bossFaces,
          faceNames: bossFaces.map(id => stableFaceName(idx.faceById.get(id)!)),
          supportFaceNames: hostFaces.map(h => stableFaceName(h.face)),
          axis: g0.a,
          origin: add(g0.c, scale(g0.a, 0.5 * (extent.minZ + extent.maxZ))),
          radiusMM: g0.r,
          diameterMM: 2 * g0.r,
          depthMM: extent.span,
          convexity: 'convex',
        });
      }
    }
  }

  // A2. Recognize G2 / General NURBS Edge Fillet Strips (1..N connected 4-sided NURBS blend patches
  //     bridging two non-parallel planar support faces with tangent straight longitudinal edges).
  interface NurbsBlendPatch {
    readonly faceId: string;
    readonly supPairKey: string;
    readonly supAId: string;
    readonly supBId: string;
    readonly lineDir: Point;
    readonly midA: Point;
    readonly midB: Point;
    readonly spanLength: number;
    readonly convexity: 'convex' | 'concave';
  }
  const nurbsPatchByFace = new Map<string, NurbsBlendPatch>();
  for (const f of brep.faces) {
    if (claimedFaces.has(f.id) || f.loops.length !== 1) continue;
    const g = idx.faceGeo.get(f.id);
    if (g && g.kind !== 'other') continue;
    const outer = idx.loopById.get(f.loops[0])!;
    if (outer.coedges.length !== 4) continue;

    const adj = outer.coedges.map(cid => {
      const co = idx.coedgeById.get(cid)!;
      if (!co.twin) return null;
      const tw = idx.coedgeById.get(co.twin)!;
      const nbFace = idx.faceById.get(idx.loopById.get(tw.loop)!.face)!;
      const ed = idx.edgeById.get(co.edge)!;
      return { co, nbFace, ed, nbGeo: idx.faceGeo.get(nbFace.id) };
    });
    if (adj.some(a => !a)) continue;

    for (const [s0, s1] of [[0, 2], [1, 3]] as const) {
      const a0 = adj[s0]!;
      const a1 = adj[s1]!;
      if (a0.nbFace.id === a1.nbFace.id) continue;
      if (a0.nbGeo?.kind !== 'plane' || a1.nbGeo?.kind !== 'plane') continue;
      const crossN = cross(a0.nbGeo.n, a1.nbGeo.n);
      if (len(crossN) < 1e-4) continue;
      const lineDir = unit(crossN);

      const st0 = isStraightLineCurve(a0.ed.curve, Math.max(1e-3, 10 * idx.tol));
      const st1 = isStraightLineCurve(a1.ed.curve, Math.max(1e-3, 10 * idx.tol));
      if (!st0 || !st1) continue;
      if (Math.abs(dot(st0.dir, lineDir)) < 0.98 || Math.abs(dot(st1.dir, lineDir)) < 0.98) continue;

      const mid0 = scale(add(st0.p0, st0.p1), 0.5);
      const mid1 = scale(add(st1.p0, st1.p1), 0.5);
      const nBlend0 = surfaceNormalNearPoint(f, mid0);
      const nBlend1 = surfaceNormalNearPoint(f, mid1);
      if (!nBlend0 || !nBlend1) continue;
      if (dot(nBlend0, a0.nbGeo.n) < 0.90 || dot(nBlend1, a1.nbGeo.n) < 0.90) continue;

      const sortedSups = [a0.nbFace.id, a1.nbFace.id].sort();
      const supPairKey = `${sortedSups[0]}::${sortedSups[1]}`;
      // Determine convexity: compare blend center vs sharp intersection line along (nA + nB)
      const sharpPt = intersectThreePlanes(a0.nbGeo, a1.nbGeo, { o: mid0, n: lineDir });
      if (!sharpPt) continue;
      const midChord = scale(add(mid0, mid1), 0.5);
      const toMid = sub(midChord, sharpPt);
      const avgN = add(a0.nbGeo.n, a1.nbGeo.n);
      const convexity: 'convex' | 'concave' = dot(toMid, avgN) < 0 ? 'convex' : 'concave';

      nurbsPatchByFace.set(f.id, {
        faceId: f.id,
        supPairKey,
        supAId: sortedSups[0],
        supBId: sortedSups[1],
        lineDir,
        midA: sortedSups[0] === a0.nbFace.id ? mid0 : mid1,
        midB: sortedSups[0] === a0.nbFace.id ? mid1 : mid0,
        spanLength: 0.5 * (st0.length + st1.length),
        convexity,
      });
      break;
    }
  }

  const visitedNurbs = new Set<string>();
  for (const [startId, startPatch] of nurbsPatchByFace) {
    if (visitedNurbs.has(startId)) continue;
    const component: NurbsBlendPatch[] = [];
    const queue = [startId];
    visitedNurbs.add(startId);
    while (queue.length > 0) {
      const curId = queue.shift()!;
      const curPatch = nurbsPatchByFace.get(curId)!;
      component.push(curPatch);
      for (const nbId of idx.faceNeighbors.get(curId) ?? []) {
        if (visitedNurbs.has(nbId)) continue;
        const nbPatch = nurbsPatchByFace.get(nbId);
        if (nbPatch && nbPatch.supPairKey === startPatch.supPairKey) {
          visitedNurbs.add(nbId);
          queue.push(nbId);
        }
      }
    }

    const pA = idx.faceGeo.get(startPatch.supAId) as Extract<FaceGeometry, { kind: 'plane' }>;
    const pB = idx.faceGeo.get(startPatch.supBId) as Extract<FaceGeometry, { kind: 'plane' }>;
    const sharpPt = intersectThreePlanes(pA, pB, { o: startPatch.midA, n: startPatch.lineDir });
    const dA = sharpPt ? len(sub(startPatch.midA, sharpPt)) : 0;
    const dB = sharpPt ? len(sub(startPatch.midB, sharpPt)) : 0;
    const dihedralNormalRad = Math.acos(Math.max(-1, Math.min(1, dot(pA.n, pB.n))));
    const tanHalf = Math.tan(0.5 * dihedralNormalRad);
    const estRadiusMM = tanHalf > 1e-4 ? (0.5 * (dA + dB)) / tanHalf : 0.5 * (dA + dB);
    const totalLengthMM = component.reduce((s, p) => s + p.spanLength, 0);
    const avgOrigin: Point = [
      component.reduce((s, p) => s + 0.5 * (p.midA[0] + p.midB[0]), 0) / component.length,
      component.reduce((s, p) => s + 0.5 * (p.midA[1] + p.midB[1]), 0) / component.length,
      component.reduce((s, p) => s + 0.5 * (p.midA[2] + p.midB[2]), 0) / component.length,
    ];
    const compIds = component.map(p => p.faceId);
    for (const id of compIds) claimedFaces.add(id);

    features.push({
      id: `fillet_${filletIdx++}`,
      kind: 'fillet',
      faceIds: compIds,
      faceNames: compIds.map(id => stableFaceName(idx.faceById.get(id)!)),
      supportFaceNames: [
        stableFaceName(idx.faceById.get(startPatch.supAId)!),
        stableFaceName(idx.faceById.get(startPatch.supBId)!),
      ],
      axis: startPatch.lineDir,
      origin: avgOrigin,
      radiusMM: estRadiusMM,
      diameterMM: 2 * estRadiusMM,
      depthMM: totalLengthMM,
      convexity: startPatch.convexity,
      continuity: 'G2',
    });
  }

  // B. Recognize Edge Chamfers (narrow planar bevels bridging two non-parallel planar supports)
  for (const f of brep.faces) {
    if (claimedFaces.has(f.id) || f.loops.length !== 1) continue;
    const g = idx.faceGeo.get(f.id);
    if (!g || g.kind !== 'plane') continue;
    const outer = idx.loopById.get(f.loops[0])!;
    if (outer.coedges.length !== 4) continue;

    // Collect the 4 adjacent faces in loop order
    const adjFaces: { readonly face: BrepFace; readonly edge: BrepEdge; readonly edgeLen: number; readonly normal: Point | null }[] = [];
    let validQuad = true;
    for (const cid of outer.coedges) {
      const co = idx.coedgeById.get(cid)!;
      if (!co.twin) { validQuad = false; break; }
      const tw = idx.coedgeById.get(co.twin)!;
      const nbFace = idx.faceById.get(idx.loopById.get(tw.loop)!.face)!;
      const ed = idx.edgeById.get(co.edge)!;
      if (ed.curve.degree !== 1) { validQuad = false; break; }
      const edgeLen = len(sub(ed.curve.controlPoints[ed.curve.controlPoints.length - 1], ed.curve.controlPoints[0]));
      const nbG = idx.faceGeo.get(nbFace.id);
      adjFaces.push({ face: nbFace, edge: ed, edgeLen, normal: nbG?.kind === 'plane' ? nbG.n : null });
    }
    if (!validQuad) continue;

    // Check opposite pairs (0,2) and (1,3): one pair are the oblique support faces, the other are
    // perpendicular end caps OR mitered adjacent chamfer strips (e.g. 2-edge/4-edge chamfer loops).
    for (const [s0, s1, c0, c1] of [[0, 2, 1, 3], [1, 3, 0, 2]] as const) {
      const nA = adjFaces[s0].normal;
      const nB = adjFaces[s1].normal;
      const nC0 = adjFaces[c0].normal;
      const nC1 = adjFaces[c1].normal;
      if (!nA || !nB || !nC0 || !nC1) continue;
      // Support faces must be non-parallel and oblique to chamfer normal (15°..75°)
      const dotAB = dot(nA, nB);
      if (Math.abs(dotAB) > 0.96) continue;
      const axisRaw = cross(nA, nB);
      const axisLen = len(axisRaw);
      if (axisLen < 1e-6) continue;
      const creaseDir = scale(axisRaw, 1 / axisLen);
      // Chamfer plane normal must be perpendicular to the crease between support faces A and B
      if (Math.abs(dot(g.n, creaseDir)) > 0.08) continue;
      const angA = Math.acos(Math.max(-1, Math.min(1, Math.abs(dot(g.n, nA))))) * (180 / Math.PI);
      const angB = Math.acos(Math.max(-1, Math.min(1, Math.abs(dot(g.n, nB))))) * (180 / Math.PI);
      if (angA < 15 || angA > 75 || angB < 15 || angB > 75) continue;

      // Support edges must run parallel to the crease between support faces A and B
      const cp0 = adjFaces[s0].edge.curve.controlPoints;
      const cp1 = adjFaces[s1].edge.curve.controlPoints;
      const dir0 = unit(sub(cp0[cp0.length - 1], cp0[0]));
      const dir1 = unit(sub(cp1[cp1.length - 1], cp1[0]));
      if (Math.abs(dot(dir0, creaseDir)) < 0.99 || Math.abs(dot(dir1, creaseDir)) < 0.99) continue;

      // End boundaries must be either nearly perpendicular caps (|dot| <= 0.15) OR mitered oblique
      // neighbor chamfers (|dot| <= 0.85, strictly non-coplanar with this chamfer face).
      const isValidEnd = (nC: Point): boolean => {
        const d = Math.abs(dot(g.n, nC));
        if (d <= 0.15) return true;
        // Mitered adjacent chamfer: oblique to g.n and also oblique to the crease direction
        return d <= 0.85 && Math.abs(dot(nC, creaseDir)) >= 0.25;
      };
      if (!isValidEnd(nC0) || !isValidEnd(nC1)) continue;

      // Exact perpendicular strip width between the two parallel support edges
      const diffS = sub(cp1[0], cp0[0]);
      const alongCrease = dot(diffS, creaseDir);
      const widthMM = len(sub(diffS, scale(creaseDir, alongCrease)));
      const lengthMM = 0.5 * (adjFaces[s0].edgeLen + adjFaces[s1].edgeLen);
      if (widthMM <= 0 || widthMM > lengthMM * 0.85) continue;

      claimedFaces.add(f.id);
      features.push({
        id: `chamfer_${chamferIdx++}`,
        kind: 'chamfer',
        faceIds: [f.id],
        faceNames: [stableFaceName(f)],
        supportFaceNames: [stableFaceName(adjFaces[s0].face), stableFaceName(adjFaces[s1].face)],
        widthMM,
        depthMM: lengthMM,
        angleDeg: angA,
        convexity: dot(g.n, add(nA, nB)) > 0 ? 'convex' : 'concave',
      });
      break;
    }
  }

  // C. Recognize Planar Pockets (floor face bounded by concave vertical walls — directly or via concave floor fillets —
  //    meeting an inner loop on a host plane)
  const filletByFaceId = new Map<string, RecognizedDirectFeature>();
  for (const feat of features) {
    if (feat.kind === 'fillet' && feat.convexity === 'concave') {
      for (const fid of feat.faceIds) filletByFaceId.set(fid, feat);
    }
  }

  for (const f of brep.faces) {
    if (claimedFaces.has(f.id) || f.loops.length !== 1) continue;
    const g = idx.faceGeo.get(f.id);
    if (!g || g.kind !== 'plane') continue;
    const outer = idx.loopById.get(f.loops[0])!;
    if (outer.coedges.length < 3) continue;

    const wallIds: string[] = [];
    const wallSeen = new Set<string>();
    const hostIds = new Set<string>();
    let allWallsConcavePerp = true;
    let avgDepth = 0;

    for (const cid of outer.coedges) {
      const co = idx.coedgeById.get(cid)!;
      if (!co.twin) { allWallsConcavePerp = false; break; }
      const tw = idx.coedgeById.get(co.twin)!;
      let wallFace = idx.faceById.get(idx.loopById.get(tw.loop)!.face)!;
      let viaConcaveFillet = false;

      // If floor meets a concave floor fillet, trace across the fillet to its vertical wall support face
      const floorFillet = filletByFaceId.get(wallFace.id);
      if (floorFillet) {
        const floorName = stableFaceName(f);
        const otherSupName = floorFillet.supportFaceNames.find(n => n !== floorName && n !== f.id);
        const resolvedWall = otherSupName
          ? brep.faces.find(cand => cand.name === otherSupName || cand.id === otherSupName || stableFaceName(cand) === otherSupName)
          : undefined;
        if (!resolvedWall) { allWallsConcavePerp = false; break; }
        wallFace = resolvedWall;
        viaConcaveFillet = true;
      }

      if (claimedFaces.has(wallFace.id)) { allWallsConcavePerp = false; break; }
      const wg = idx.faceGeo.get(wallFace.id);
      if (!wg || wg.kind !== 'plane' || Math.abs(dot(g.n, wg.n)) > 0.1) { allWallsConcavePerp = false; break; }

      // Verify concave dihedral edge (when meeting directly; fillets already verified concave)
      if (!viaConcaveFillet) {
        const ed = idx.edgeById.get(co.edge)!;
        const [t0, t1] = curveDomain(ed.curve);
        const p0 = evaluateCurve(ed.curve, t0);
        const p1 = evaluateCurve(ed.curve, t1);
        const tan = unit(co.sense === 'forward' ? sub(p1, p0) : sub(p0, p1));
        if (dot(cross(g.n, tan), wg.n) <= 0.1) { allWallsConcavePerp = false; break; }
      }

      if (!wallSeen.has(wallFace.id)) {
        wallSeen.add(wallFace.id);
        wallIds.push(wallFace.id);
        // Find top host face sharing an inner loop with this wall
        let wallDepth = 0;
        for (const wlid of wallFace.loops) {
          for (const wcid of idx.loopById.get(wlid)!.coedges) {
            const wco = idx.coedgeById.get(wcid)!;
            if (!wco.twin) continue;
            const wtw = idx.coedgeById.get(wco.twin)!;
            const nbLoop = idx.loopById.get(wtw.loop)!;
            if (nbLoop.kind === 'inner') {
              hostIds.add(nbLoop.face);
              const hGeo = idx.faceGeo.get(nbLoop.face);
              if (hGeo && hGeo.kind === 'plane') {
                wallDepth = Math.abs(dot(sub(hGeo.o, g.o), g.n));
              }
            }
          }
        }
        avgDepth += wallDepth;
      }
    }

    if (allWallsConcavePerp && wallIds.length >= 3 && hostIds.size === 1) {
      const pocketFaces = [f.id, ...wallIds];
      for (const id of pocketFaces) claimedFaces.add(id);
      features.push({
        id: `pocket_${pocketIdx++}`,
        kind: 'pocket',
        faceIds: pocketFaces,
        faceNames: pocketFaces.map(id => stableFaceName(idx.faceById.get(id)!)),
        supportFaceNames: [...hostIds].map(id => stableFaceName(idx.faceById.get(id)!)),
        depthMM: avgDepth / wallIds.length,
        convexity: 'concave',
      });
    }
  }

  return {
    features,
    counts: {
      throughHoles: features.filter(f => f.kind === 'through-hole').length,
      blindHoles: features.filter(f => f.kind === 'blind-hole').length,
      bosses: features.filter(f => f.kind === 'boss').length,
      fillets: features.filter(f => f.kind === 'fillet').length,
      chamfers: features.filter(f => f.kind === 'chamfer').length,
      pockets: features.filter(f => f.kind === 'pocket').length,
    },
  };
}

// ---- 2. Delete Face & Heal (Inner-Loop Defeature + Edge Unblend / Unchamfer) ----

/**
 * Removes an internal hole / blind-hole / pocket whose boundary meets surviving faces
 * exclusively via inner loops, healing each host face by dropping those inner loops.
 */
function tryHealByInnerLoopRemoval(
  brep: Brep,
  deleteIds: ReadonlySet<string>,
  idx: BrepAdjacencyIndex,
  opId: string,
): Brep | null {
  const dropLoops = new Set<string>();
  const touchedBoundaryEdges = new Set<string>();

  for (const fid of deleteIds) {
    const f = idx.faceById.get(fid)!;
    for (const lid of f.loops) {
      const lp = idx.loopById.get(lid)!;
      for (const cid of lp.coedges) {
        const co = idx.coedgeById.get(cid)!;
        if (!co.twin) return null;
        const tw = idx.coedgeById.get(co.twin)!;
        const otherLoop = idx.loopById.get(tw.loop)!;
        if (deleteIds.has(otherLoop.face)) continue;
        // Boundary with surviving face MUST be an inner loop on the surviving face
        if (otherLoop.kind !== 'inner') return null;
        dropLoops.add(otherLoop.id);
        touchedBoundaryEdges.add(co.edge);
      }
    }
  }

  if (dropLoops.size === 0) return null;

  // Verify every coedge of every dropped inner loop connects only to deleted faces
  for (const lid of dropLoops) {
    const lp = idx.loopById.get(lid)!;
    for (const cid of lp.coedges) {
      const co = idx.coedgeById.get(cid)!;
      if (!co.twin) return null;
      const tw = idx.coedgeById.get(co.twin)!;
      const otherFace = idx.loopById.get(tw.loop)!.face;
      if (!deleteIds.has(otherFace)) return null;
    }
  }

  // Rebuild surviving solid without deleted faces & dropped inner loops
  const keptFaces = brep.faces.filter(f => !deleteIds.has(f.id));
  const usedEdgeIds = new Set<string>();
  const usedVertexIds = new Set<string>();

  const faceInputs: BrepFaceInput[] = [];
  for (const f of keptFaces) {
    const loops: BrepLoopInput[] = [];
    for (const lid of f.loops) {
      if (dropLoops.has(lid)) continue;
      const lp = idx.loopById.get(lid)!;
      const uses = lp.coedges.map(cid => {
        const co = idx.coedgeById.get(cid)!;
        usedEdgeIds.add(co.edge);
        const ed = idx.edgeById.get(co.edge)!;
        usedVertexIds.add(ed.vertices[0]);
        usedVertexIds.add(ed.vertices[1]);
        return { edge: co.edge, sense: co.sense, pcurve: co.pcurve };
      });
      loops.push({ kind: lp.kind, uses });
    }
    faceInputs.push({
      ...(f.color ? { color: f.color } : {}),
      id: f.id.split('/').pop() ?? f.id,
      surface: f.surface,
      sense: f.sense,
      loops,
      ...(f.name !== undefined ? { name: f.name } : {}),
      ...(f.analytic !== undefined ? { analytic: f.analytic } : {}),
    });
  }

  const rebuilt = buildBrep({
    source: { family: 'direct-modeling', id: opId },
    vertices: brep.vertices.filter(v => usedVertexIds.has(v.id)),
    edges: brep.edges.filter(e => usedEdgeIds.has(e.id)),
    bodies: [{
      id: opId,
      kind: 'solid',
      shells: [{ id: 's0', closed: true, faces: faceInputs }],
    }],
  });

  const check = checkBrep(rebuilt, { strict: true });
  if (!check.valid) return null;
  return attachOperationLineage(rebuilt, [brep], opId, 'delete-face-heal');
}

/**
 * Unblends / unchamfers a 1..N face edge blend strip (single-face G1 cylinder fillet, planar chamfer,
 * or multi-patch G2 NURBS fillet strip) bridging two non-parallel planar support faces between two
 * planar end-cap faces by extending the support planes to their exact sharp intersection edge and
 * trimming the end caps cleanly.
 */
function tryUnblendBlendStrip(
  brep: Brep,
  stripFaceIds: ReadonlySet<string>,
  idx: BrepAdjacencyIndex,
  opId: string,
): Brep | null {
  if (stripFaceIds.size === 0) return null;

  interface ExtBoundaryCo {
    readonly stripCo: BrepCoedge;
    readonly nbCo: BrepCoedge;
    readonly nbFace: BrepFace;
    readonly nbGeo: Extract<FaceGeometry, { kind: 'plane' }>;
    readonly edge: BrepEdge;
  }

  const extBoundary: ExtBoundaryCo[] = [];
  const deletedEdges = new Set<string>();
  const stripVerts = new Set<string>();

  for (const fid of stripFaceIds) {
    const f = idx.faceById.get(fid);
    if (!f || f.loops.length !== 1) return null;
    const lp = idx.loopById.get(f.loops[0])!;
    for (const cid of lp.coedges) {
      const co = idx.coedgeById.get(cid)!;
      if (!co.twin) return null;
      const ed = idx.edgeById.get(co.edge)!;
      deletedEdges.add(ed.id);
      stripVerts.add(ed.vertices[0]);
      stripVerts.add(ed.vertices[1]);
      const tw = idx.coedgeById.get(co.twin)!;
      const nbFaceId = idx.loopById.get(tw.loop)!.face;
      if (stripFaceIds.has(nbFaceId)) continue;
      const nbFace = idx.faceById.get(nbFaceId)!;
      const nbGeo = idx.faceGeo.get(nbFaceId);
      if (!nbGeo || nbGeo.kind !== 'plane') return null;
      extBoundary.push({ stripCo: co, nbCo: tw, nbFace, nbGeo, edge: ed });
    }
  }

  // Group external boundary coedges by neighbor face; a valid edge blend strip touches exactly 4 planar faces.
  const byNeighbor = new Map<string, ExtBoundaryCo[]>();
  for (const b of extBoundary) {
    let list = byNeighbor.get(b.nbFace.id);
    if (!list) { list = []; byNeighbor.set(b.nbFace.id, list); }
    list.push(b);
  }
  const nbEntries = [...byNeighbor.entries()];
  if (nbEntries.length !== 4) return null;

  // Identify the pair of non-parallel support faces (longitudinal straight edges along cross(nA, nB))
  // vs the two end-cap faces (transverse to cross(nA, nB)).
  let supAEntry: readonly [string, ExtBoundaryCo[]] | null = null;
  let supBEntry: readonly [string, ExtBoundaryCo[]] | null = null;
  let cap0Entry: readonly [string, ExtBoundaryCo[]] | null = null;
  let cap1Entry: readonly [string, ExtBoundaryCo[]] | null = null;

  const pairIndices: readonly (readonly [number, number, number, number])[] = [
    [0, 1, 2, 3], [0, 2, 1, 3], [0, 3, 1, 2],
    [1, 2, 0, 3], [1, 3, 0, 2], [2, 3, 0, 1],
  ];
  const straightTol = Math.max(1e-3, 10 * idx.tol);

  for (const [iA, iB, iC0, iC1] of pairIndices) {
    const gA = nbEntries[iA][1][0].nbGeo;
    const gB = nbEntries[iB][1][0].nbGeo;
    const gC0 = nbEntries[iC0][1][0].nbGeo;
    const gC1 = nbEntries[iC1][1][0].nbGeo;
    const lineDirRaw = cross(gA.n, gB.n);
    if (len(lineDirRaw) < 1e-4) continue;
    const lineDir = unit(lineDirRaw);
    if (Math.abs(dot(gC0.n, lineDir)) <= 0.2 || Math.abs(dot(gC1.n, lineDir)) <= 0.2) continue;

    const allStraightAlong = (list: readonly ExtBoundaryCo[]): boolean => list.every(item => {
      const st = isStraightLineCurve(item.edge.curve, straightTol);
      return st !== null && Math.abs(dot(st.dir, lineDir)) > 0.98;
    });
    if (allStraightAlong(nbEntries[iA][1]) && allStraightAlong(nbEntries[iB][1])) {
      supAEntry = nbEntries[iA];
      supBEntry = nbEntries[iB];
      cap0Entry = nbEntries[iC0];
      cap1Entry = nbEntries[iC1];
      break;
    }
  }
  if (!supAEntry || !supBEntry || !cap0Entry || !cap1Entry) return null;

  const supAFace = supAEntry[1][0].nbFace;
  const supBFace = supBEntry[1][0].nbFace;
  const cap0Face = cap0Entry[1][0].nbFace;
  const cap1Face = cap1Entry[1][0].nbFace;
  const pA = supAEntry[1][0].nbGeo;
  const pB = supBEntry[1][0].nbGeo;
  const pC0 = cap0Entry[1][0].nbGeo;
  const pC1 = cap1Entry[1][0].nbGeo;

  const sharpPt0 = intersectThreePlanes(pA, pB, pC0);
  const sharpPt1 = intersectThreePlanes(pA, pB, pC1);
  if (!sharpPt0 || !sharpPt1 || len(sub(sharpPt1, sharpPt0)) < 1e-5) return null;

  const cap0Verts = new Set<string>();
  for (const item of cap0Entry[1]) {
    cap0Verts.add(item.edge.vertices[0]);
    cap0Verts.add(item.edge.vertices[1]);
  }
  const cap1Verts = new Set<string>();
  for (const item of cap1Entry[1]) {
    cap1Verts.add(item.edge.vertices[0]);
    cap1Verts.add(item.edge.vertices[1]);
  }

  // Vertices strictly inside the deleted strip (between multi-patch G2 segments) are dropped.
  const survivingEdgeVerts = new Set<string>();
  for (const e of brep.edges) {
    if (deletedEdges.has(e.id)) continue;
    survivingEdgeVerts.add(e.vertices[0]);
    survivingEdgeVerts.add(e.vertices[1]);
  }

  const vSharp0Id = `${opId}_vsharp0`;
  const vSharp1Id = `${opId}_vsharp1`;
  const eSharpId = `${opId}_esharp`;

  const remapVertex = (vid: string): string => {
    if (cap0Verts.has(vid)) return vSharp0Id;
    if (cap1Verts.has(vid)) return vSharp1Id;
    return vid;
  };

  const vertexMap = new Map<string, { readonly id: string; readonly point: Point; readonly tolerance?: number }>();
  for (const v of brep.vertices) {
    if (cap0Verts.has(v.id) || cap1Verts.has(v.id)) continue;
    if (stripVerts.has(v.id) && !survivingEdgeVerts.has(v.id)) continue;
    vertexMap.set(v.id, { id: v.id, point: v.point, tolerance: v.tolerance });
  }
  vertexMap.set(vSharp0Id, { id: vSharp0Id, point: sharpPt0, tolerance: idx.tol });
  vertexMap.set(vSharp1Id, { id: vSharp1Id, point: sharpPt1, tolerance: idx.tol });

  const coStartEnd = (co: BrepCoedge): [string, string] => {
    const ed = idx.edgeById.get(co.edge)!;
    return co.sense === 'forward' ? [ed.vertices[0], ed.vertices[1]] : [ed.vertices[1], ed.vertices[0]];
  };

  const resolveSupportChainSense = (items: readonly ExtBoundaryCo[]): 'forward' | 'reversed' | null => {
    let startMapped: string | null = null;
    let endMapped: string | null = null;
    for (const item of items) {
      const [u, v] = coStartEnd(item.nbCo);
      const ru = remapVertex(u);
      const rv = remapVertex(v);
      if (ru === vSharp0Id || ru === vSharp1Id) startMapped = ru;
      if (rv === vSharp0Id || rv === vSharp1Id) endMapped = rv;
    }
    if (startMapped === vSharp0Id && endMapped === vSharp1Id) return 'forward';
    if (startMapped === vSharp1Id && endMapped === vSharp0Id) return 'reversed';
    return null;
  };

  const supASense = resolveSupportChainSense(supAEntry[1]);
  const supBSense = resolveSupportChainSense(supBEntry[1]);
  if (!supASense || !supBSense || supASense === supBSense) return null;

  const supATwinIds = new Set(supAEntry[1].map(item => item.nbCo.id));
  const supBTwinIds = new Set(supBEntry[1].map(item => item.nbCo.id));
  const capTwinIds = new Set([
    ...cap0Entry[1].map(item => item.nbCo.id),
    ...cap1Entry[1].map(item => item.nbCo.id),
  ]);

  // Rebuild surviving edges (updating endpoints that remapped to vSharp0 / vSharp1)
  const edgeMap = new Map<string, { readonly id: string; readonly curve: Curve; readonly vertices: readonly [string, string]; readonly name?: string; readonly tolerance?: number }>();
  for (const e of brep.edges) {
    if (deletedEdges.has(e.id)) continue;
    const v0 = remapVertex(e.vertices[0]);
    const v1 = remapVertex(e.vertices[1]);
    const changed = v0 !== e.vertices[0] || v1 !== e.vertices[1];
    if (!changed) {
      edgeMap.set(e.id, { id: e.id, curve: e.curve, vertices: e.vertices, ...(e.name ? { name: e.name } : {}), tolerance: e.tolerance });
    } else {
      if (!isStraightLineCurve(e.curve, straightTol)) return null;
      const p0 = vertexMap.get(v0)!.point;
      const p1 = vertexMap.get(v1)!.point;
      if (len(sub(p1, p0)) < 1e-6) return null;
      edgeMap.set(e.id, {
        id: e.id,
        curve: lineCurve(e.curve.id, p0, p1),
        vertices: [v0, v1],
        ...(e.name ? { name: e.name } : {}),
        tolerance: e.tolerance,
      });
    }
  }
  edgeMap.set(eSharpId, {
    id: eSharpId,
    curve: lineCurve(`${eSharpId}_c`, sharpPt0, sharpPt1),
    vertices: [vSharp0Id, vSharp1Id],
    name: `${stableFaceName(supAFace)}|${stableFaceName(supBFace)}`,
    tolerance: idx.tol,
  });

  // Affected faces need their planar bilinear surface and pcurves rebuilt
  const affectedFaceIds = new Set<string>([supAFace.id, supBFace.id, cap0Face.id, cap1Face.id]);
  const faceInputs: BrepFaceInput[] = [];

  for (const f of brep.faces) {
    if (stripFaceIds.has(f.id)) continue;

    const rawLoops: { readonly kind: 'outer' | 'inner'; readonly uses: { readonly edge: string; readonly sense: 'forward' | 'reversed'; readonly pcurve?: Curve | null }[] }[] = [];
    for (const lid of f.loops) {
      const lp = idx.loopById.get(lid)!;
      const uses: { readonly edge: string; readonly sense: 'forward' | 'reversed'; readonly pcurve?: Curve | null }[] = [];
      let emittedSupA = false;
      let emittedSupB = false;
      for (const cid of lp.coedges) {
        const co = idx.coedgeById.get(cid)!;
        if (supATwinIds.has(co.id)) {
          if (!emittedSupA) {
            uses.push({ edge: eSharpId, sense: supASense });
            emittedSupA = true;
          }
        } else if (supBTwinIds.has(co.id)) {
          if (!emittedSupB) {
            uses.push({ edge: eSharpId, sense: supBSense });
            emittedSupB = true;
          }
        } else if (capTwinIds.has(co.id)) {
          // Dropped! Its two adjacent edges in the cap loop now meet directly at vSharp0 / vSharp1!
          continue;
        } else {
          uses.push({ edge: co.edge, sense: co.sense, pcurve: affectedFaceIds.has(f.id) ? null : co.pcurve });
        }
      }
      rawLoops.push({ kind: lp.kind, uses });
    }

    const faceName = stableFaceName(f);
    if (affectedFaceIds.has(f.id)) {
      const g = idx.faceGeo.get(f.id) as Extract<FaceGeometry, { kind: 'plane' }>;
      const pts: Point[] = [];
      for (const rl of rawLoops) {
        for (const u of rl.uses) {
          const ed = edgeMap.get(u.edge)!;
          for (const cp of ed.curve.controlPoints) pts.push(cp);
        }
      }
      const xHint = f.analytic?.kind === 'plane' ? f.analytic.xAxis : undefined;
      const surf = rebuildBilinearPlaneSurface((f.surface as Surface).id, pts, g.o, g.n, xHint);
      const analytic = planeDescriptorFromBilinear(surf, 'forward');
      const rebuiltLoops: BrepLoopInput[] = rawLoops.map((rl, li) => ({
        kind: rl.kind,
        uses: rl.uses.map((u, ui) => ({
          edge: u.edge,
          sense: u.sense,
          pcurve: affinePcurveOnBilinearPlane(edgeMap.get(u.edge)!.curve, surf, `${opId}_${f.id.split('/').pop()}_l${li}_pc${ui}`),
        })),
      }));
      faceInputs.push({
        ...(f.color ? { color: f.color } : {}),
        id: f.id.split('/').pop() ?? f.id,
        surface: surf,
        sense: 'forward',
        loops: rebuiltLoops,
        name: faceName,
        ...(analytic ? { analytic } : {}),
      });
    } else {
      faceInputs.push({
        ...(f.color ? { color: f.color } : {}),
        id: f.id.split('/').pop() ?? f.id,
        surface: f.surface,
        sense: f.sense,
        loops: rawLoops,
        name: faceName,
        ...(f.analytic !== undefined ? { analytic: f.analytic } : {}),
      });
    }
  }

  const rebuilt = buildBrep({
    source: { family: 'direct-modeling', id: opId },
    vertices: [...vertexMap.values()],
    edges: [...edgeMap.values()],
    bodies: [{
      id: opId,
      kind: 'solid',
      shells: [{ id: 's0', closed: true, faces: faceInputs }],
    }],
  });

  const check = checkBrep(rebuilt, { strict: true });
  if (!check.valid) return null;
  return attachOperationLineage(rebuilt, [brep], opId, 'unblend');
}

/**
 * Deletes one or more faces from a solid B-rep and heals the resulting opening into a strictly
 * valid closed solid:
 * - Removes through-holes, blind-holes, and planar pockets bounded by inner loops on host faces.
 * - Unblends / unchamfers edge fillets and chamfers by extending adjacent planar support faces
 *   back to their exact sharp intersection edge.
 */
export function deleteFacesAndHeal(
  brep: Brep,
  faceNames: readonly string[],
  options: DeleteFaceHealOptions = {},
): DirectModelingResult {
  if (
    brep.bodies.length !== 1
    || brep.bodies[0].kind !== 'solid'
    || brep.shells.length === 0
    || !brep.shells.every(s => s.closed)
  ) {
    throw buildHealRefusalError({
      diagnosticCode: 'HEAL_NON_SOLID_BODY',
      reasonCategory: 'non-solid-body',
      reason: 'deleteFacesAndHeal requires a single closed solid body',
      recoveryHint: 'Stitch or solidify open surface bodies before applying Delete Face & Heal.',
      removedFaceNames: [...faceNames],
      neighborFaceNames: [],
      survivingFaceCount: brep.faces.length,
      attemptedStrategies: [],
    });
  }
  if (faceNames.length === 0) {
    throw new BrepError('INPUT', 'SELECTION: select at least one face to delete');
  }

  const idx = buildAdjacencyIndex(brep);
  const expandCoaxial = options.expandCoaxial ?? true;
  const deleteIds = resolveFaceSelection(brep, faceNames, expandCoaxial, idx);
  const opId = options.id ?? 'direct_heal';
  const volBefore = safeVolume(brep);
  const removedNames = [...deleteIds].map(id => idx.faceById.get(id)!.name ?? id);
  const attemptedStrategies: string[] = [];

  // Strategy 1 (fast path): Inner-loop removal (through-hole, blind-hole, pocket, boss)
  attemptedStrategies.push('inner-loop-removal');
  const healedInner = tryHealByInnerLoopRemoval(brep, deleteIds, idx, opId);
  if (healedInner) {
    const volAfter = safeVolume(healedInner);
    return {
      brep: healedInner,
      operation: 'delete-face-heal',
      removedFaceNames: removedNames,
      modifiedFaceNames: [],
      volumeBeforeMM3: volBefore,
      volumeAfterMM3: volAfter,
      volumeDeltaMM3: volAfter - volBefore,
      check: checkBrep(healedInner, { strict: true }),
    };
  }

  // Strategy 2 (fast path): Edge unblend / unchamfer (single-face G1/chamfer, multi-patch G2 NURBS strip, or multiple independent blend strips)
  attemptedStrategies.push('planar-blend-strip-unblend');
  const unblendedSingleStrip = tryUnblendBlendStrip(brep, deleteIds, idx, opId);
  if (unblendedSingleStrip) {
    const volAfter = safeVolume(unblendedSingleStrip);
    return {
      brep: unblendedSingleStrip,
      operation: 'unblend',
      removedFaceNames: removedNames,
      modifiedFaceNames: [],
      volumeBeforeMM3: volBefore,
      volumeAfterMM3: volAfter,
      volumeDeltaMM3: volAfter - volBefore,
      check: checkBrep(unblendedSingleStrip, { strict: true }),
    };
  }

  if (deleteIds.size > 1) {
    // Partition selected faces into connected components and unblend sequentially
    const visited = new Set<string>();
    const componentNameSets: string[][] = [];
    for (const fid of deleteIds) {
      if (visited.has(fid)) continue;
      const compNames: string[] = [];
      const queue = [fid];
      visited.add(fid);
      while (queue.length > 0) {
        const cur = queue.shift()!;
        compNames.push(stableFaceName(idx.faceById.get(cur)!));
        for (const nb of idx.faceNeighbors.get(cur) ?? []) {
          if (deleteIds.has(nb) && !visited.has(nb)) {
            visited.add(nb);
            queue.push(nb);
          }
        }
      }
      componentNameSets.push(compNames);
    }

    if (componentNameSets.length > 1) {
      attemptedStrategies.push('multi-component-strip-unblend');
      let current = brep;
      let allSucceeded = true;
      for (let i = 0; i < componentNameSets.length; i++) {
        const curIdx = buildAdjacencyIndex(current);
        let compIds: Set<string>;
        try {
          compIds = resolveFaceSelection(current, componentNameSets[i], false, curIdx);
        } catch {
          allSucceeded = false;
          break;
        }
        const next = tryUnblendBlendStrip(current, compIds, curIdx, `${opId}_${i}`);
        if (!next) {
          allSucceeded = false;
          break;
        }
        current = next;
      }
      if (allSucceeded) {
        const volAfter = safeVolume(current);
        return {
          brep: current,
          operation: 'unblend',
          removedFaceNames: removedNames,
          modifiedFaceNames: [],
          volumeBeforeMM3: volBefore,
          volumeAfterMM3: volAfter,
          volumeDeltaMM3: volAfter - volBefore,
          check: checkBrep(current, { strict: true }),
        };
      }
    }
  }

  // Strategy 3 (generalized analytic extension): local half-space plane extension & Boolean healing (#3597)
  // Covers arbitrary bounded local removals beyond case-gated patterns: corner bevels/truncations,
  // L-bracket notches, open-side U-slots, protruding side tabs/lugs, curved side grooves, and multi-edge corner blends.
  const analyticAttempt = tryHealByAnalyticExtension(brep, deleteIds, idx, opId, volBefore, {
    rebuildBilinearPlaneSurface,
    affinePcurveOnBilinearPlane,
    stableFaceName,
  });
  attemptedStrategies.push(...analyticAttempt.attemptedStrategies);
  if (analyticAttempt.brep) {
    const volAfter = safeVolume(analyticAttempt.brep);
    return {
      brep: analyticAttempt.brep,
      operation: 'delete-face-heal',
      removedFaceNames: removedNames,
      modifiedFaceNames: [],
      volumeBeforeMM3: volBefore,
      volumeAfterMM3: volAfter,
      volumeDeltaMM3: volAfter - volBefore,
      check: checkBrep(analyticAttempt.brep, { strict: true }),
    };
  }

  // Strategy 4 (connected fillet/blend chain expansion, #5292):
  // When a single curved fillet face (e.g. one side of a 4-edge box top fillet loop) cannot heal alone
  // because its ends meet sibling fillet/corner faces, expand via shared-edge BFS across adjacent
  // non-planar blend faces of the same fillet chain and heal the full loop.
  if (expandCoaxial && deleteIds.size > 0) {
    const allCurvedSeed = [...deleteIds].every(fid => {
      const g = idx.faceGeo.get(fid);
      return g !== undefined && g.kind !== 'plane';
    });
    if (allCurvedSeed) {
      const featurePrefixOf = (f: BrepFace): string | null => {
        const nm = f.name ?? '';
        const dotIdx = nm.indexOf('.');
        return dotIdx > 0 ? nm.slice(0, dotIdx) : null;
      };
      const blendRadiusOf = (fid: string): number | undefined => {
        const g = idx.faceGeo.get(fid);
        if (g?.kind === 'cylinder') return g.r;
        const a = idx.faceById.get(fid)?.analytic;
        if (a?.kind === 'cylinder' || a?.kind === 'sphere') return a.radius;
        if (a?.kind === 'torus') return a.minorRadius;
        return undefined;
      };
      const seedPrefixes = new Set<string>();
      const seedRadii: number[] = [];
      for (const fid of deleteIds) {
        const f = idx.faceById.get(fid);
        if (f) {
          const pfx = featurePrefixOf(f);
          if (pfx) seedPrefixes.add(pfx);
        }
        const r = blendRadiusOf(fid);
        if (r !== undefined) seedRadii.push(r);
      }
      const matchesBlendChain = (candId: string): boolean => {
        const cg = idx.faceGeo.get(candId);
        if (!cg || cg.kind === 'plane') return false;
        const cf = idx.faceById.get(candId);
        const cpfx = cf ? featurePrefixOf(cf) : null;
        if (seedPrefixes.size > 0) {
          // Never cross from a named fillet/blend feature into a DIFFERENT named feature
          // (e.g. a cylinder boss, bore wall, or separate fillet) that happens to share the same radius.
          return cpfx !== null && seedPrefixes.has(cpfx);
        }
        if (cpfx !== null) return false;
        if (seedRadii.length > 0) {
          const r = blendRadiusOf(candId);
          if (r !== undefined && seedRadii.some(sr => Math.abs(sr - r) <= Math.max(1e-3, 1e-3 * sr))) {
            return true;
          }
        }
        return false;
      };
      const expandedIds = new Set<string>(deleteIds);
      const queue = [...deleteIds];
      while (queue.length > 0) {
        const cur = queue.shift()!;
        for (const nbId of idx.faceNeighbors.get(cur) ?? []) {
          if (expandedIds.has(nbId)) continue;
          if (matchesBlendChain(nbId)) {
            expandedIds.add(nbId);
            queue.push(nbId);
          }
        }
      }
      if (expandedIds.size > deleteIds.size && expandedIds.size < brep.faces.length) {
        attemptedStrategies.push('connected-blend-chain-expansion');
        const expandedRemovedNames = [...expandedIds].map(id => idx.faceById.get(id)!.name ?? id);
        const chainUnblend = tryUnblendBlendStrip(brep, expandedIds, idx, opId);
        if (chainUnblend) {
          const volAfter = safeVolume(chainUnblend);
          return {
            brep: chainUnblend,
            operation: 'unblend',
            removedFaceNames: expandedRemovedNames,
            modifiedFaceNames: [],
            volumeBeforeMM3: volBefore,
            volumeAfterMM3: volAfter,
            volumeDeltaMM3: volAfter - volBefore,
            check: checkBrep(chainUnblend, { strict: true }),
          };
        }
        const chainAnalytic = tryHealByAnalyticExtension(brep, expandedIds, idx, opId, volBefore, {
          rebuildBilinearPlaneSurface,
          affinePcurveOnBilinearPlane,
          stableFaceName,
        });
        if (chainAnalytic.brep) {
          const volAfter = safeVolume(chainAnalytic.brep);
          return {
            brep: chainAnalytic.brep,
            operation: 'delete-face-heal',
            removedFaceNames: expandedRemovedNames,
            modifiedFaceNames: [],
            volumeBeforeMM3: volBefore,
            volumeAfterMM3: volAfter,
            volumeDeltaMM3: volAfter - volBefore,
            check: checkBrep(chainAnalytic.brep, { strict: true }),
          };
        }
      }
    }
  }

  const neighborFaceNames = new Set<string>();
  for (const fid of deleteIds) {
    for (const nbId of idx.faceNeighbors.get(fid) ?? []) {
      if (!deleteIds.has(nbId)) {
        const nb = idx.faceById.get(nbId);
        if (nb) neighborFaceNames.add(stableFaceName(nb));
      }
    }
  }

  const hint = analyticAttempt.diagnosticHint ?? {
    code: 'HEAL_EXTENSION_INVALID_SOLID' as const,
    category: 'extension-invalid-solid',
    reason: 'adjacent faces could not be analytically extended to close the deleted opening into a valid manifold solid',
    recoveryHint: 'Select a bounded local feature (hole, blend, corner bevel, notch, slot, or tab) rather than an unbounded outer wall.',
  };

  throw buildHealRefusalError({
    diagnosticCode: hint.code,
    reasonCategory: hint.category,
    reason: hint.reason,
    recoveryHint: hint.recoveryHint,
    removedFaceNames: removedNames,
    neighborFaceNames: [...neighborFaceNames].sort(),
    survivingFaceCount: brep.faces.length - deleteIds.size,
    attemptedStrategies,
  });
}
