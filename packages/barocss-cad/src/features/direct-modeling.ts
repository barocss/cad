// #1558: Direct Modeling — Feature Recognition, Unblend / Defeature (Delete Face & Heal),
// Cylindrical Hole/Boss Direct Resize, and History-Free Face Move/Offset.
import { faceGeometry, type FaceGeometry } from '../brep/analytic-boolean.js';
import { analyticCylinder, planeDescriptorFromBilinear } from '../brep/analytic-descriptor.js';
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
} from '../brep/brep-core.js';
import { pointInPolygon, type XY } from '../brep/curved-arrangement.js';
import { attachOperationLineage } from '../brep/brep-lineage.js';
import { brepMassProperties } from '../brep/solid-mass.js';
import { curveDomain, evaluateCurve } from '../core/math.js';
import { add, cross, dot, len, scale, sub, unit } from '../core/vec3.js';
import { linearToleranceMM } from '../numeric-policy.js';
import type { Curve, Point, Surface } from '../types.js';
import { transformFaceBrep } from './transform-face.js';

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

export type DirectMoveFaceSpec =
  | {
      readonly faces: readonly string[];
      readonly mode: 'offset';
      /** Signed offset distance along outward face normal in mm. */
      readonly distanceMM: number;
    }
  | {
      readonly faces: readonly string[];
      readonly mode: 'translate';
      readonly offset: Point;
      readonly expandCoaxial?: boolean;
    }
  | {
      readonly faces: readonly string[];
      readonly mode: 'rotate';
      readonly pivot: Point;
      readonly axis: Point;
      readonly angleDeg: number;
      readonly expandCoaxial?: boolean;
    };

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

function safeVolume(brep: Brep): number {
  try {
    return brepMassProperties(brep, 1).volume;
  } catch {
    return 0;
  }
}

function solve3(rows: readonly [Point, Point, Point], b: readonly [number, number, number]): Point | null {
  const c0 = cross(rows[1], rows[2]);
  const det = dot(rows[0], c0);
  if (Math.abs(det) < 1e-12) return null;
  const c1 = cross(rows[2], rows[0]);
  const c2 = cross(rows[0], rows[1]);
  return scale(add(add(scale(c0, b[0]), scale(c1, b[1])), scale(c2, b[2])), 1 / det);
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

function rebuildBilinearPlaneSurface(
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

function affinePcurveOnBilinearPlane(edgeCurve: Curve, surface: Surface, id: string): Curve {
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

interface BrepAdjacencyIndex {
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

function buildAdjacencyIndex(brep: Brep): BrepAdjacencyIndex {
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

function faceOutwardNormalAt(g: FaceGeometry, pt: Point): Point | null {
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

function sameCylinderCarrier(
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

function resolveFaceSelection(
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
    const base = brep.faces.filter(f => (f.name ?? '').split('#')[0] === name);
    if (base.length === 0) {
      throw new BrepError('INPUT', `SELECTION: no face named '${name}'`);
    }
    for (const f of base) selected.add(f.id);
  }
  if (expandCoaxial) {
    const initial = [...selected];
    for (const fid of initial) {
      const g = idx.faceGeo.get(fid);
      if (!g || g.kind !== 'cylinder') continue;
      for (const other of brep.faces) {
        if (selected.has(other.id)) continue;
        const og = idx.faceGeo.get(other.id);
        if (og && og.kind === 'cylinder' && sameCylinderCarrier(g, og, idx.tol)) {
          selected.add(other.id);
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

    // Collect connected/coaxial faces with identical cylinder carrier
    const group: string[] = [startId];
    visitedCyl.add(startId);
    for (const otherId of cylFaceIds) {
      if (visitedCyl.has(otherId)) continue;
      const og = idx.faceGeo.get(otherId)!;
      if (og.kind === 'cylinder' && sameCylinderCarrier(g0, og, idx.tol)) {
        group.push(otherId);
        visitedCyl.add(otherId);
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
      const supportNames = [...tangentSupports].map(id => idx.faceById.get(id)!.name ?? id);
      features.push({
        id: `fillet_${filletIdx++}`,
        kind: 'fillet',
        faceIds: group,
        faceNames: group.map(id => idx.faceById.get(id)!.name ?? id),
        supportFaceNames: supportNames,
        axis: g0.a,
        origin: add(g0.c, scale(g0.a, 0.5 * (extent.minZ + extent.maxZ))),
        radiusMM: g0.r,
        diameterMM: 2 * g0.r,
        depthMM: extent.span,
        convexity: g0.out === 1 ? 'convex' : 'concave',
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
        faceNames: holeFaces.map(id => idx.faceById.get(id)!.name ?? id),
        supportFaceNames: hostFaces.map(h => h.face.name ?? h.face.id),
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
          faceNames: bossFaces.map(id => idx.faceById.get(id)!.name ?? id),
          supportFaceNames: hostFaces.map(h => h.face.name ?? h.face.id),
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

    // Check opposite pairs (0,2) and (1,3): one pair are the oblique support faces, the other are perpendicular end caps.
    for (const [s0, s1, c0, c1] of [[0, 2, 1, 3], [1, 3, 0, 2]] as const) {
      const nA = adjFaces[s0].normal;
      const nB = adjFaces[s1].normal;
      const nC0 = adjFaces[c0].normal;
      const nC1 = adjFaces[c1].normal;
      if (!nA || !nB || !nC0 || !nC1) continue;
      // End caps must be nearly perpendicular to chamfer plane
      if (Math.abs(dot(g.n, nC0)) > 0.15 || Math.abs(dot(g.n, nC1)) > 0.15) continue;
      // Support faces must be non-parallel and oblique to chamfer normal (15°..75°)
      const dotAB = dot(nA, nB);
      if (Math.abs(dotAB) > 0.96) continue;
      const angA = Math.acos(Math.max(-1, Math.min(1, Math.abs(dot(g.n, nA))))) * (180 / Math.PI);
      const angB = Math.acos(Math.max(-1, Math.min(1, Math.abs(dot(g.n, nB))))) * (180 / Math.PI);
      if (angA < 15 || angA > 75 || angB < 15 || angB > 75) continue;
      // Chamfer strip width (cap edges) should be strictly smaller than or comparable to support faces
      const widthMM = 0.5 * (adjFaces[c0].edgeLen + adjFaces[c1].edgeLen);
      const lengthMM = 0.5 * (adjFaces[s0].edgeLen + adjFaces[s1].edgeLen);
      if (widthMM <= 0 || widthMM > lengthMM * 0.85) continue;

      claimedFaces.add(f.id);
      features.push({
        id: `chamfer_${chamferIdx++}`,
        kind: 'chamfer',
        faceIds: [f.id],
        faceNames: [f.name ?? f.id],
        supportFaceNames: [adjFaces[s0].face.name ?? adjFaces[s0].face.id, adjFaces[s1].face.name ?? adjFaces[s1].face.id],
        widthMM,
        depthMM: lengthMM,
        angleDeg: angA,
        convexity: dot(g.n, add(nA, nB)) > 0 ? 'convex' : 'concave',
      });
      break;
    }
  }

  // C. Recognize Planar Pockets (floor face bounded by concave vertical walls meeting an inner loop on a host plane)
  for (const f of brep.faces) {
    if (claimedFaces.has(f.id) || f.loops.length !== 1) continue;
    const g = idx.faceGeo.get(f.id);
    if (!g || g.kind !== 'plane') continue;
    const outer = idx.loopById.get(f.loops[0])!;
    if (outer.coedges.length < 3) continue;

    const wallIds: string[] = [];
    const hostIds = new Set<string>();
    let allWallsConcavePerp = true;
    let avgDepth = 0;

    for (const cid of outer.coedges) {
      const co = idx.coedgeById.get(cid)!;
      if (!co.twin) { allWallsConcavePerp = false; break; }
      const tw = idx.coedgeById.get(co.twin)!;
      const wallFace = idx.faceById.get(idx.loopById.get(tw.loop)!.face)!;
      if (claimedFaces.has(wallFace.id)) { allWallsConcavePerp = false; break; }
      const wg = idx.faceGeo.get(wallFace.id);
      if (!wg || wg.kind !== 'plane' || Math.abs(dot(g.n, wg.n)) > 0.1) { allWallsConcavePerp = false; break; }

      // Verify concave dihedral edge: dot(cross(n_floor, tangent), n_wall) > 0
      const ed = idx.edgeById.get(co.edge)!;
      const [t0, t1] = curveDomain(ed.curve);
      const p0 = evaluateCurve(ed.curve, t0);
      const p1 = evaluateCurve(ed.curve, t1);
      const tan = unit(co.sense === 'forward' ? sub(p1, p0) : sub(p0, p1));
      if (dot(cross(g.n, tan), wg.n) <= 0.1) { allWallsConcavePerp = false; break; }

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

    if (allWallsConcavePerp && wallIds.length >= 3 && hostIds.size === 1) {
      const pocketFaces = [f.id, ...wallIds];
      for (const id of pocketFaces) claimedFaces.add(id);
      features.push({
        id: `pocket_${pocketIdx++}`,
        kind: 'pocket',
        faceIds: pocketFaces,
        faceNames: pocketFaces.map(id => idx.faceById.get(id)!.name ?? id),
        supportFaceNames: [...hostIds].map(id => idx.faceById.get(id)!.name ?? id),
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
 * Unblends / unchamfers a single edge fillet or chamfer face bridging two non-parallel planar
 * support faces between two planar end-cap faces by extending the support planes to their exact
 * sharp intersection edge and trimming the end caps cleanly.
 */
function tryUnblendSingleEdgeFace(
  brep: Brep,
  deleteFaceId: string,
  idx: BrepAdjacencyIndex,
  opId: string,
): Brep | null {
  const delFace = idx.faceById.get(deleteFaceId);
  if (!delFace || delFace.loops.length !== 1) return null;
  const delLoop = idx.loopById.get(delFace.loops[0])!;
  if (delLoop.coedges.length !== 4) return null;

  const coedges = delLoop.coedges.map(cid => idx.coedgeById.get(cid)!);
  const neighbors = coedges.map(co => {
    if (!co.twin) return null;
    const tw = idx.coedgeById.get(co.twin)!;
    const lp = idx.loopById.get(tw.loop)!;
    const face = idx.faceById.get(lp.face)!;
    const geo = idx.faceGeo.get(face.id);
    return { co, tw, loop: lp, face, geo };
  });
  if (neighbors.some(n => !n || !n.geo || n.geo.kind !== 'plane')) return null;

  // Identify which opposite pair (0,2) or (1,3) are the two non-parallel support faces vs the two end caps.
  // For a fillet/chamfer: the two longitudinal edges (support edges) are straight lines parallel to P_a ∩ P_b.
  let supPair: readonly [number, number] | null = null;
  let capPair: readonly [number, number] | null = null;

  for (const [a, b, c, d] of [[0, 2, 1, 3], [1, 3, 0, 2]] as const) {
    const gA = neighbors[a]!.geo!;
    const gB = neighbors[b]!.geo!;
    const gC = neighbors[c]!.geo!;
    const gD = neighbors[d]!.geo!;
    if (gA.kind !== 'plane' || gB.kind !== 'plane' || gC.kind !== 'plane' || gD.kind !== 'plane') continue;
    const lineDirRaw = cross(gA.n, gB.n);
    if (len(lineDirRaw) < 1e-4) continue;
    const lineDir = unit(lineDirRaw);
    // Support edges should be straight and parallel to lineDir; end caps should intersect lineDir transversely.
    const eA = idx.edgeById.get(neighbors[a]!.co.edge)!;
    const eB = idx.edgeById.get(neighbors[b]!.co.edge)!;
    if (eA.curve.degree !== 1 || eB.curve.degree !== 1) continue;
    const dA = unit(sub(eA.curve.controlPoints[eA.curve.controlPoints.length - 1], eA.curve.controlPoints[0]));
    const dB = unit(sub(eB.curve.controlPoints[eB.curve.controlPoints.length - 1], eB.curve.controlPoints[0]));
    if (Math.abs(dot(dA, lineDir)) > 0.99 && Math.abs(dot(dB, lineDir)) > 0.99
      && Math.abs(dot(gC.n, lineDir)) > 0.2 && Math.abs(dot(gD.n, lineDir)) > 0.2) {
      supPair = [a, b];
      capPair = [c, d];
      break;
    }
  }
  if (!supPair || !capPair) return null;

  const supA = neighbors[supPair[0]]!;
  const supB = neighbors[supPair[1]]!;
  const cap0 = neighbors[capPair[0]]!;
  const cap1 = neighbors[capPair[1]]!;
  const pA = supA.geo as Extract<FaceGeometry, { kind: 'plane' }>;
  const pB = supB.geo as Extract<FaceGeometry, { kind: 'plane' }>;
  const pC0 = cap0.geo as Extract<FaceGeometry, { kind: 'plane' }>;
  const pC1 = cap1.geo as Extract<FaceGeometry, { kind: 'plane' }>;

  const sharpPt0 = intersectThreePlanes(pA, pB, pC0);
  const sharpPt1 = intersectThreePlanes(pA, pB, pC1);
  if (!sharpPt0 || !sharpPt1 || len(sub(sharpPt1, sharpPt0)) < 1e-5) return null;

  // Map the 4 original corner vertices of delFace to sharpPt0 or sharpPt1 based on which cap edge they belong to.
  const cap0Edge = idx.edgeById.get(cap0.co.edge)!;
  const cap1Edge = idx.edgeById.get(cap1.co.edge)!;
  const cap0Verts = new Set(cap0Edge.vertices);
  const cap1Verts = new Set(cap1Edge.vertices);

  const vSharp0Id = `${opId}_vsharp0`;
  const vSharp1Id = `${opId}_vsharp1`;
  const eSharpId = `${opId}_esharp`;

  const remapVertex = (vid: string): string => {
    if (cap0Verts.has(vid)) return vSharp0Id;
    if (cap1Verts.has(vid)) return vSharp1Id;
    return vid;
  };

  // Build updated vertex map
  const vertexMap = new Map<string, { readonly id: string; readonly point: Point; readonly tolerance?: number }>();
  for (const v of brep.vertices) {
    if (cap0Verts.has(v.id) || cap1Verts.has(v.id)) continue;
    vertexMap.set(v.id, { id: v.id, point: v.point, tolerance: v.tolerance });
  }
  vertexMap.set(vSharp0Id, { id: vSharp0Id, point: sharpPt0, tolerance: idx.tol });
  vertexMap.set(vSharp1Id, { id: vSharp1Id, point: sharpPt1, tolerance: idx.tol });

  const deletedEdges = new Set<string>([supA.co.edge, supB.co.edge, cap0.co.edge, cap1.co.edge]);

  // Determine orientation of eSharp (from vSharp0Id -> vSharp1Id) on supA and supB.
  // On supA, its twin coedge `supA.tw` ran from start(supA.tw) -> end(supA.tw).
  const coStartEnd = (co: BrepCoedge): [string, string] => {
    const ed = idx.edgeById.get(co.edge)!;
    return co.sense === 'forward' ? [ed.vertices[0], ed.vertices[1]] : [ed.vertices[1], ed.vertices[0]];
  };
  const [supAStart, supAEnd] = coStartEnd(supA.tw);
  const [supBStart, supBEnd] = coStartEnd(supB.tw);
  const supASense: 'forward' | 'reversed' = remapVertex(supAStart) === vSharp0Id && remapVertex(supAEnd) === vSharp1Id ? 'forward' : 'reversed';
  const supBSense: 'forward' | 'reversed' = remapVertex(supBStart) === vSharp0Id && remapVertex(supBEnd) === vSharp1Id ? 'forward' : 'reversed';
  if (supASense === supBSense) return null;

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
      if (e.curve.degree !== 1) return null;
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
    name: `${supA.face.name ?? supA.face.id}|${supB.face.name ?? supB.face.id}`,
    tolerance: idx.tol,
  });

  // Affected faces need their planar bilinear surface and pcurves rebuilt
  const affectedFaceIds = new Set<string>([supA.face.id, supB.face.id, cap0.face.id, cap1.face.id]);
  const faceInputs: BrepFaceInput[] = [];

  for (const f of brep.faces) {
    if (f.id === deleteFaceId) continue;

    const rawLoops: { readonly kind: 'outer' | 'inner'; readonly uses: { readonly edge: string; readonly sense: 'forward' | 'reversed'; readonly pcurve?: Curve | null }[] }[] = [];
    for (const lid of f.loops) {
      const lp = idx.loopById.get(lid)!;
      const uses: { readonly edge: string; readonly sense: 'forward' | 'reversed'; readonly pcurve?: Curve | null }[] = [];
      for (const cid of lp.coedges) {
        const co = idx.coedgeById.get(cid)!;
        if (co.id === supA.tw.id) {
          uses.push({ edge: eSharpId, sense: supASense });
        } else if (co.id === supB.tw.id) {
          uses.push({ edge: eSharpId, sense: supBSense });
        } else if (co.id === cap0.tw.id || co.id === cap1.tw.id) {
          // Dropped! Its two adjacent edges in the cap loop now meet directly at vSharp0 / vSharp1!
          continue;
        } else {
          uses.push({ edge: co.edge, sense: co.sense, pcurve: affectedFaceIds.has(f.id) ? null : co.pcurve });
        }
      }
      rawLoops.push({ kind: lp.kind, uses });
    }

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
        ...(f.name !== undefined ? { name: f.name } : {}),
        ...(analytic ? { analytic } : {}),
      });
    } else {
      faceInputs.push({
        ...(f.color ? { color: f.color } : {}),
        id: f.id.split('/').pop() ?? f.id,
        surface: f.surface,
        sense: f.sense,
        loops: rawLoops,
        ...(f.name !== undefined ? { name: f.name } : {}),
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
  if (brep.bodies.length !== 1 || brep.bodies[0].kind !== 'solid' || brep.shells.length !== 1 || !brep.shells[0].closed) {
    throw new BrepError('GEOMETRY', 'CAPABILITY: deleteFacesAndHeal requires a single closed solid body');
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

  // Strategy 1: Inner-loop removal (through-hole, blind-hole, pocket, boss)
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

  // Strategy 2: Single-face (or sequential) edge unblend / unchamfer
  if (deleteIds.size === 1) {
    const targetId = [...deleteIds][0];
    const unblended = tryUnblendSingleEdgeFace(brep, targetId, idx, opId);
    if (unblended) {
      const volAfter = safeVolume(unblended);
      return {
        brep: unblended,
        operation: 'unblend',
        removedFaceNames: removedNames,
        modifiedFaceNames: [],
        volumeBeforeMM3: volBefore,
        volumeAfterMM3: volAfter,
        volumeDeltaMM3: volAfter - volBefore,
        check: checkBrep(unblended, { strict: true }),
      };
    }
  }

  throw new BrepError(
    'GEOMETRY',
    `CAPABILITY: cannot heal deletion of [${removedNames.join(', ')}] (supported: inner-loop holes/pockets/bosses and planar-bounded edge fillets/chamfers)`,
  );
}

// ---- 3. Direct Cylindrical Feature Resize (Hole / Boss Radius Edit) ----

function scalePointRadially(pt: Point, origin: Point, axis: Point, ratio: number): Point {
  const d = sub(pt, origin);
  const axial = scale(axis, dot(d, axis));
  const radial = sub(d, axial);
  return add(origin, add(axial, scale(radial, ratio)));
}

/**
 * Directly resizes the radius of a cylindrical hole or boss in-place on a history-free B-rep
 * without requiring the original parametric sketch or feature tree.
 */
export function resizeCylindricalFeature(
  brep: Brep,
  faceNames: readonly string[],
  newRadiusMM: number,
  id = 'direct_resize_cyl',
): DirectModelingResult {
  if (!(Number.isFinite(newRadiusMM) && newRadiusMM > 1e-4)) {
    throw new BrepError('INPUT', `PARAMETER: newRadiusMM must be a positive finite number (got ${newRadiusMM})`);
  }
  if (brep.bodies.length !== 1 || brep.bodies[0].kind !== 'solid' || brep.shells.length !== 1 || !brep.shells[0].closed) {
    throw new BrepError('GEOMETRY', 'CAPABILITY: resizeCylindricalFeature requires a single closed solid body');
  }

  const idx = buildAdjacencyIndex(brep);
  const cylFaceIds = resolveFaceSelection(brep, faceNames, true, idx);
  if (cylFaceIds.size === 0) {
    throw new BrepError('INPUT', 'SELECTION: no matching cylindrical face found');
  }

  const firstGeo = idx.faceGeo.get([...cylFaceIds][0]);
  if (!firstGeo || firstGeo.kind !== 'cylinder') {
    throw new BrepError('GEOMETRY', 'CAPABILITY: resizeCylindricalFeature requires a cylindrical face');
  }
  for (const fid of cylFaceIds) {
    const g = idx.faceGeo.get(fid);
    if (!g || g.kind !== 'cylinder' || !sameCylinderCarrier(firstGeo, g, idx.tol)) {
      throw new BrepError('GEOMETRY', 'CAPABILITY: all selected faces must share the same cylindrical carrier');
    }
  }

  const ratio = newRadiusMM / firstGeo.r;
  const volBefore = safeVolume(brep);

  // Collect all edges and vertices belonging to the cylindrical face(s), plus adjacent planar faces
  const cylEdgeIds = new Set<string>();
  const cylVertexIds = new Set<string>();
  const adjPlanarFaceIds = new Set<string>();

  for (const fid of cylFaceIds) {
    for (const ed of idx.faceEdges.get(fid) ?? []) {
      cylEdgeIds.add(ed.id);
      cylVertexIds.add(ed.vertices[0]);
      cylVertexIds.add(ed.vertices[1]);
    }
    for (const nbId of idx.faceNeighbors.get(fid) ?? []) {
      if (cylFaceIds.has(nbId)) continue;
      const ng = idx.faceGeo.get(nbId);
      if (!ng || ng.kind !== 'plane' || Math.abs(dot(ng.n, firstGeo.a)) < 0.99) {
        throw new BrepError('GEOMETRY', 'CAPABILITY: resizing cylinder meeting non-orthogonal adjacent face is not supported yet');
      }
      adjPlanarFaceIds.add(nbId);
    }
  }

  const scalePt = (p: Point): Point => scalePointRadially(p, firstGeo.c, firstGeo.a, ratio);

  const newVertices = brep.vertices.map(v =>
    cylVertexIds.has(v.id) ? { ...v, point: scalePt(v.point) } : v,
  );

  const newEdgeMap = new Map<string, BrepEdge>();
  const newEdges = brep.edges.map(e => {
    if (!cylEdgeIds.has(e.id)) {
      newEdgeMap.set(e.id, e);
      return e;
    }
    const updated: BrepEdge = {
      ...e,
      curve: { ...e.curve, controlPoints: e.curve.controlPoints.map(scalePt) },
    };
    newEdgeMap.set(e.id, updated);
    return updated;
  });

  const newFaces = brep.faces.map(f => {
    if (!cylFaceIds.has(f.id)) return f;
    const raw = f.surface as Surface;
    const scaledSurf: Surface = {
      ...raw,
      controlPoints: raw.controlPoints.map(row => row.map(scalePt)),
    };
    return {
      ...f,
      surface: scaledSurf,
      analytic: analyticCylinder(firstGeo.c, firstGeo.a, newRadiusMM, firstGeo.out),
    };
  });

  const newCoedges = brep.coedges.map(co => {
    const lp = idx.loopById.get(co.loop)!;
    if (cylFaceIds.has(lp.face)) {
      return co.pcurve ? { ...co, pcurve: null } : co;
    }
    if (adjPlanarFaceIds.has(lp.face) && cylEdgeIds.has(co.edge)) {
      const face = idx.faceById.get(lp.face)!;
      const surf = face.surface as Surface;
      const ed = newEdgeMap.get(co.edge)!;
      return co.pcurve
        ? { ...co, pcurve: affinePcurveOnBilinearPlane(ed.curve, surf, co.pcurve.id) }
        : co;
    }
    return co;
  });

  const rebuilt: Brep = {
    ...brep,
    vertices: newVertices,
    edges: newEdges,
    faces: newFaces,
    coedges: newCoedges,
  };

  const check = checkBrep(rebuilt, { strict: true });
  if (!check.valid) {
    throw new BrepError('GEOMETRY', `GEOMETRY: resized cylinder failed strict validation: ${check.issues[0] ?? 'unknown issue'}`);
  }
  const volAfter = safeVolume(rebuilt);
  if (!(volAfter > 1e-12)) {
    throw new BrepError('GEOMETRY', 'GEOMETRY: resized cylinder resulted in invalid or negative solid volume');
  }

  const withLineage = attachOperationLineage(rebuilt, [brep], id, 'resize-cylinder');
  return {
    brep: withLineage,
    operation: 'resize-cylinder',
    removedFaceNames: [],
    modifiedFaceNames: [...cylFaceIds].map(fid => idx.faceById.get(fid)!.name ?? fid),
    volumeBeforeMM3: volBefore,
    volumeAfterMM3: volAfter,
    volumeDeltaMM3: volAfter - volBefore,
    check,
  };
}

/**
 * Loop crossing alone misses a disconnected ring that has jumped entirely past its host.
 * For planar hosts, require an interior witness from every inner rim on the final trimmed
 * face. A rim may touch the boundary at a qualified pinch; do not require every point inside.
 */
function checkDirectPlanarTrim(brep: Brep): BrepCheckReport {
  const check = checkBrep(brep, { strict: true });
  if (!check.valid) throw new BrepError('GEOMETRY', `Direct edit failed strict validation: ${check.issues[0] ?? 'unknown issue'}`);
  const loops = new Map(brep.loops.map(l => [l.id, l]));
  const coedges = new Map(brep.coedges.map(c => [c.id, c]));
  const edges = new Map(brep.edges.map(e => [e.id, e]));
  for (const face of brep.faces) {
    if (face.loops.length < 2) continue;
    const geo = faceGeometry(face);
    if (geo?.kind !== 'plane') continue;
    const u = unit(cross(geo.n, Math.abs(geo.n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]));
    const v = cross(geo.n, u);
    const rings = face.loops.map(id => loops.get(id)!);
    const outline = rings.find(r => r.kind === 'outer')!;
    const samples = (ring: BrepLoop): XY[] => ring.coedges.flatMap(cid => {
      const co = coedges.get(cid)!, { curve } = edges.get(co.edge)!;
      const [a, b] = curveDomain(curve);
      const steps = curve.degree === 1 && curve.controlPoints.length === 2 ? 2 : 64;
      return Array.from({ length: steps }, (_, k): XY => {
        const f = k / steps;
        const p = sub(evaluateCurve(curve, co.sense === 'forward' ? a + (b - a) * f : b - (b - a) * f), geo.o);
        return [dot(p, u), dot(p, v)];
      });
    });
    const outer = samples(outline);
    for (const rim of rings.filter(r => r.kind === 'inner')) {
      if (!samples(rim).some(p => pointInPolygon(p, outer))) {
        throw new BrepError('GEOMETRY', `Direct edit left inner loop ${rim.id} outside its supporting face ${face.name ?? face.id}`);
      }
    }
  }
  return check;
}

// ---- 4. Unified Direct Move / Offset / Rotate Faces ----

/**
 * Direct-modeling face manipulation entry point supporting:
 * - `'offset'`: outward normal offset on planar faces or radial offset on cylindrical holes/bosses.
 * - `'translate'`: direct translation of planar faces or full cylindrical features (with optional coaxial expansion).
 * - `'rotate'`: direct rotation of selected faces around a pivot and axis.
 */
export function directMoveFaces(
  brep: Brep,
  spec: DirectMoveFaceSpec,
  id = 'direct_move_face',
): DirectModelingResult {
  const idx = buildAdjacencyIndex(brep);
  const volBefore = safeVolume(brep);

  if (spec.mode === 'offset') {
    const selectedIds = resolveFaceSelection(brep, spec.faces, true, idx);
    if (selectedIds.size === 0) {
      throw new BrepError('INPUT', 'SELECTION: select at least one face to offset');
    }
    const geos = [...selectedIds].map(fid => idx.faceGeo.get(fid));
    if (geos.every(g => g?.kind === 'cylinder')) {
      const c0 = geos[0] as Extract<FaceGeometry, { kind: 'cylinder' }>;
      // Outward normal offset: for boss (out=+1), positive offset increases radius; for hole (out=-1), positive outward normal shrinks bore radius.
      const targetR = c0.r + c0.out * spec.distanceMM;
      return resizeCylindricalFeature(brep, spec.faces, targetR, id);
    }
    if (geos.every(g => g?.kind === 'plane')) {
      const p0 = geos[0] as Extract<FaceGeometry, { kind: 'plane' }>;
      const allCoplanar = geos.every(g => g?.kind === 'plane' && dot(g.n, p0.n) > 0.999);
      const moved = allCoplanar
        ? transformFaceBrep(brep, { faces: spec.faces, mode: 'translate', offset: scale(p0.n, spec.distanceMM) }, id)
        : transformFaceBrep(brep, { faces: spec.faces, mode: 'normal-offset', distance: spec.distanceMM }, id);
      const volAfter = safeVolume(moved);
      return {
        brep: moved,
        operation: 'move-face',
        removedFaceNames: [],
        modifiedFaceNames: [...selectedIds].map(fid => idx.faceById.get(fid)!.name ?? fid),
        volumeBeforeMM3: volBefore,
        volumeAfterMM3: volAfter,
        volumeDeltaMM3: volAfter - volBefore,
        check: checkDirectPlanarTrim(moved),
      };
    }
    throw new BrepError('GEOMETRY', 'CAPABILITY: offset requires uniformly planar or cylindrical faces');
  }

  const expand = spec.expandCoaxial ?? true;
  const selectedIds = resolveFaceSelection(brep, spec.faces, expand, idx);
  const resolvedNames = [...selectedIds].map(fid => idx.faceById.get(fid)!.name ?? fid);

  const moved = spec.mode === 'translate'
    ? transformFaceBrep(brep, { faces: resolvedNames, mode: 'translate', offset: spec.offset }, id)
    : transformFaceBrep(brep, { faces: resolvedNames, mode: 'rotate', pivot: spec.pivot, axis: spec.axis, angle: spec.angleDeg }, id);

  const volAfter = safeVolume(moved);
  return {
    brep: moved,
    operation: 'move-face',
    removedFaceNames: [],
    modifiedFaceNames: resolvedNames,
    volumeBeforeMM3: volBefore,
    volumeAfterMM3: volAfter,
    volumeDeltaMM3: volAfter - volBefore,
    check: checkDirectPlanarTrim(moved),
  };
}
