// #1558: Direct Modeling — Feature Recognition, Unblend / Defeature (Delete Face & Heal),
// Cylindrical Hole/Boss Direct Resize, and History-Free Face Move/Offset.
import { booleanAnalytic, faceGeometry, type FaceGeometry } from '../brep/analytic-boolean.js';
import { analyticCylinder, planeDescriptorFromBilinear } from '../brep/analytic-descriptor.js';
import { transformBrep } from '../brep/brep-transform.js';
import { revolutionOf } from '../nurbs/surfaces/surface-revolution.js';
import { revolveProfile } from './revolve.js';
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
import { curveDomain, evaluateCurve, evaluateSurface, surfaceD1Into, surfaceDomain } from '../core/math.js';
import { add, cross, dot, len, scale, sub, unit } from '../core/vec3.js';
import { linearToleranceMM } from '../numeric-policy.js';
import type { Curve, Point, Surface } from '../types.js';
import { finishBrepEdges } from '../blend/edge-finish.js';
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

export interface ReblendBlendRecord {
  readonly featureId: string;
  readonly kind: 'fillet' | 'chamfer';
  readonly continuity: 'G1' | 'G2';
  readonly sizeMM: number;
  readonly supportFaceNames: readonly [string, string];
  readonly supportNormals: readonly [Point, Point];
  readonly faceNames: readonly string[];
  readonly convexity?: 'convex' | 'concave';
}

export interface DirectAutoReblendOptions {
  readonly id?: string;
  /** Override continuity when restoring fillets ('G1' circular vs 'G2' curvature-continuous). */
  readonly continuityOverride?: 'G1' | 'G2';
  /** Tension in (0, 1) for G2 rolling-ball fillet restoration (default: 0.5). */
  readonly g2Tension?: number;
  /** Optional explicit recognized blend IDs to unblend/reblend; defaults to all blends touching moved faces. */
  readonly blendFeatureIds?: readonly string[];
}

export interface DirectAutoReblendResult {
  readonly brep: Brep;
  readonly operation: 'move-face-auto-reblend';
  readonly unblendedBlends: readonly ReblendBlendRecord[];
  readonly reblendedEdgeNames: readonly string[];
  readonly restoredContinuities: readonly ('G1' | 'G2' | 'chamfer')[];
  readonly sharpIntermediateCheck: BrepCheckReport;
  readonly movedSharpCheck: BrepCheckReport;
  readonly volumeBeforeMM3: number;
  readonly volumeAfterMM3: number;
  readonly volumeDeltaMM3: number;
  readonly check: BrepCheckReport;
}

export type EdgeDragIntent = 'fillet' | 'chamfer' | 'slide-face' | 'tilt-face';

export interface ClassifyEdgeDragOptions {
  /** When dragging along the inward bisector, classify as 'chamfer' instead of 'fillet' (e.g. Shift-drag toggle). */
  readonly preferChamfer?: boolean;
  /** Normalized curve sample fraction in (0, 1) along the edge (default: 0.5). */
  readonly sampleFraction?: number;
}

export interface EdgeDragClassification {
  readonly intent: EdgeDragIntent;
  /** Adjacent face directly translated/tilted for 'slide-face' or 'tilt-face'; null for 'fillet' or 'chamfer'. */
  readonly targetFace: string | null;
  /** Stationary host face along which the edge slides for 'slide-face'; null otherwise. */
  readonly hostFace: string | null;
  /** Both incident face names on the classified edge. */
  readonly adjacentFaces: readonly [string, string];
  /** Unit world axis of the classified action (slide axis, bisector, or tilt normal). */
  readonly slideAxis: Point;
  /** Conservative positive distance bound in mm before face collapse, hole encroachment, or cone apex pinch. */
  readonly maxSafeDistance: number;
  /** Interior dihedral angle in degrees: (0, 180) convex, 180 smooth, (180, 360) concave. */
  readonly dihedralDeg: number;
  /** Local convexity at the sampled edge point. */
  readonly convexity: 'convex' | 'concave' | 'smooth';
  /** Sampled point on the edge in world mm. */
  readonly midpoint: Point;
  /** Unit tangent along the edge at the sampled point. */
  readonly edgeTangent: Point;
}

export type EdgeSelectionPropagation = 'none' | 'tangent-chain' | 'face-loop';

export type DirectMoveEdgeSpec =
  | {
      readonly edges: readonly string[];
      readonly mode: 'translate';
      /** World-space displacement vector [dx, dy, dz] in mm. */
      readonly offset: Point;
      /** Optional explicit adjacent face name to translate; when omitted, affected faces are inferred from offset. */
      readonly targetFace?: string;
      /** Optional seed propagation: 'none' (default), 'tangent-chain', or 'face-loop'. */
      readonly propagation?: EdgeSelectionPropagation;
      /** Automatically unblend and reblend adjacent G1/G2 fillets & chamfers touching moved faces (default: false). */
      readonly autoReblend?: boolean;
      readonly autoReblendOptions?: DirectAutoReblendOptions;
    }
  | {
      readonly edges: readonly string[];
      readonly mode: 'slide';
      /** Signed slide distance along the resolved host face in mm. */
      readonly distanceMM: number;
      /** Optional explicit adjacent face to move; inferred from `along` or first movable adjacent face if omitted. */
      readonly targetFace?: string;
      /** Optional world direction hint selecting the host face and slide orientation. */
      readonly along?: Point;
      readonly propagation?: EdgeSelectionPropagation;
      readonly autoReblend?: boolean;
      readonly autoReblendOptions?: DirectAutoReblendOptions;
    }
  | {
      readonly edges: readonly string[];
      readonly mode: 'tilt';
      /** Signed tilt angle in degrees around the hinge axis. */
      readonly angleDeg: number;
      /** Optional explicit adjacent planar face to tilt; defaults to the first planar incident face. */
      readonly targetFace?: string;
      /** Optional explicit pivot point; defaults to the opposing boundary of `targetFace` farthest from the edge(s). */
      readonly pivot?: Point;
      /** Optional explicit rotation axis; defaults to the edge tangent oriented by right-hand rule. */
      readonly axis?: Point;
      readonly propagation?: EdgeSelectionPropagation;
      readonly autoReblend?: boolean;
      readonly autoReblendOptions?: DirectAutoReblendOptions;
    }
  | {
      readonly edges: readonly string[];
      readonly mode: 'fillet';
      /** Fillet radius in mm. */
      readonly radiusMM: number;
      readonly propagation?: EdgeSelectionPropagation;
      readonly shape?: { readonly kind: 'g2'; readonly tension?: number };
    }
  | {
      readonly edges: readonly string[];
      readonly mode: 'chamfer';
      /** Chamfer leg distance in mm. */
      readonly distanceMM: number;
      readonly distance2MM?: number;
      readonly propagation?: EdgeSelectionPropagation;
    };

export interface DirectMoveEdgeResult {
  readonly brep: Brep;
  readonly operation: 'move-edge' | 'move-edge-auto-reblend' | 'edge-fillet' | 'edge-chamfer';
  readonly resolvedEdgeNames: readonly string[];
  readonly movedFaceNames: readonly string[];
  readonly volumeBeforeMM3: number;
  readonly volumeAfterMM3: number;
  readonly volumeDeltaMM3: number;
  readonly check: BrepCheckReport;
  readonly unblendedBlends?: readonly ReblendBlendRecord[];
  readonly reblendedEdgeNames?: readonly string[];
  readonly restoredContinuities?: readonly ('G1' | 'G2' | 'chamfer')[];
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

function isStraightLineCurve(curve: Curve, tol = 1e-3): { readonly p0: Point; readonly p1: Point; readonly dir: Point; readonly length: number } | null {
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

function surfaceNormalNearPoint(face: BrepFace, target: Point): Point | null {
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

function stableFaceName(f: BrepFace): string {
  return f.name ?? (f.id.split('/').pop() ?? f.id);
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

  // Strategy 2: Edge unblend / unchamfer (single-face G1/chamfer, multi-patch G2 NURBS strip, or multiple independent blend strips)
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

function projectAlongAxisOntoPlane(pt: Point, axis: Point, planeOrigin: Point, planeNormal: Point): Point {
  const denom = dot(axis, planeNormal);
  const t = dot(sub(planeOrigin, pt), planeNormal) / denom;
  return add(pt, scale(axis, t));
}

function extendCylinderSurfaceAxially(surf: Surface, origin: Point, axis: Point, targetZMin: number, targetZMax: number): Surface {
  const rows = surf.controlPoints.length;
  const cols = surf.controlPoints[0]?.length ?? 0;
  const extendPair = (p0: Point, p1: Point): [Point, Point] => {
    const h0 = dot(sub(p0, origin), axis);
    const h1 = dot(sub(p1, origin), axis);
    if (h0 <= h1) {
      return [
        h0 > targetZMin ? add(p0, scale(axis, targetZMin - h0)) : p0,
        h1 < targetZMax ? add(p1, scale(axis, targetZMax - h1)) : p1,
      ];
    }
    return [
      h0 < targetZMax ? add(p0, scale(axis, targetZMax - h0)) : p0,
      h1 > targetZMin ? add(p1, scale(axis, targetZMin - h1)) : p1,
    ];
  };
  if (surf.degreeV === 1 && cols === 2) {
    return {
      ...surf,
      controlPoints: surf.controlPoints.map(row => extendPair(row[0], row[1])),
    };
  }
  if (surf.degreeU === 1 && rows === 2) {
    const r0: Point[] = [];
    const r1: Point[] = [];
    for (let j = 0; j < cols; j++) {
      const [p0, p1] = extendPair(surf.controlPoints[0][j], surf.controlPoints[1][j]);
      r0.push(p0);
      r1.push(p1);
    }
    return { ...surf, controlPoints: [r0, r1] };
  }
  return surf;
}

function placeLocalYOnAxis(localBrep: Brep, origin: Point, axis: Point): Brep {
  const a = unit(axis);
  const e1 = unit(Math.abs(a[0]) < 0.9 ? cross([1, 0, 0], a) : cross([0, 1, 0], a));
  const e2 = cross(e1, a);
  return transformBrep(localBrep, {
    matrix: [e1[0], a[0], e2[0], e1[1], a[1], e2[1], e1[2], a[2], e2[2]],
    offset: [origin[0], origin[1], origin[2]],
  });
}

function makeAxialCylinderSolid(
  origin: Point,
  axis: Point,
  rOuter: number,
  z0: number,
  z1: number,
  cid: string,
  rInner = 0,
): Brep {
  const profile: { kind: 'line'; start: XY }[] = rInner > 0
    ? [
        { kind: 'line', start: [rInner, z0] },
        { kind: 'line', start: [rOuter, z0] },
        { kind: 'line', start: [rOuter, z1] },
        { kind: 'line', start: [rInner, z1] },
      ]
    : [
        { kind: 'line', start: [0, z0] },
        { kind: 'line', start: [rOuter, z0] },
        { kind: 'line', start: [rOuter, z1] },
        { kind: 'line', start: [0, z1] },
      ];
  return placeLocalYOnAxis(
    revolveProfile({ id: cid, profile, axis: { origin: [0, 0], direction: [0, 1] }, angle: 360 }),
    origin,
    axis,
  );
}

function makeHostCarrierSolid(
  face: BrepFace,
  geo: FaceGeometry | undefined,
  brep: Brep,
  scaleMM: number,
  hid: string,
): { readonly solid: Brep; readonly key: string; readonly hostRadius?: number } | null {
  if (geo?.kind === 'cylinder' && geo.out > 0) {
    const a = unit(geo.a);
    let hz0 = Infinity, hz1 = -Infinity;
    for (const v of brep.vertices) {
      const h = dot(sub(v.point, geo.c), a);
      if (h < hz0) hz0 = h;
      if (h > hz1) hz1 = h;
    }
    const pad = Math.max(10, 0.5 * scaleMM);
    const key = `cyl:${geo.r.toFixed(6)}:${a.map(x => Math.abs(x).toFixed(5)).join(',')}`;
    return {
      solid: makeAxialCylinderSolid(geo.c, a, geo.r, hz0 - pad, hz1 + pad, hid),
      key,
      hostRadius: geo.r,
    };
  }
  if (face.surface.kind === 'surface') {
    const rev = revolutionOf(face.surface, scaleMM);
    if (rev && rev.profile.kind === 'arc' && Math.abs(rev.profile.c[0]) < 1e-5 * scaleMM) {
      const sc = add(rev.c, scale(rev.a, rev.profile.c[1]));
      const sr = rev.profile.r;
      const sphere = transformBrep(
        revolveProfile({
          id: hid,
          profile: [
            { kind: 'arc', start: [0, -sr], center: [0, 0], direction: 'ccw' },
            { kind: 'line', start: [0, sr] },
          ],
          axis: { origin: [0, 0], direction: [0, 1] },
          angle: 360,
        }),
        { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [sc[0], sc[1], sc[2]] },
      );
      return {
        solid: sphere,
        key: `sph:${sr.toFixed(6)}:${sc.map(x => x.toFixed(5)).join(',')}`,
        hostRadius: sr,
      };
    }
  }
  return null;
}

function resizeCylindricalFeatureBoolean(
  brep: Brep,
  idx: BrepAdjacencyIndex,
  cylFaceIds: ReadonlySet<string>,
  cylEdgeIds: ReadonlySet<string>,
  cylVertexIds: ReadonlySet<string>,
  firstGeo: Extract<FaceGeometry, { kind: 'cylinder' }>,
  newRadiusMM: number,
  id: string,
  volBefore: number,
): DirectModelingResult {
  const safeId = id.replace(/[^a-zA-Z0-9_-]/g, '_');
  const a = unit(firstGeo.a);
  let zLo = Infinity, zHi = -Infinity;
  for (const vid of cylVertexIds) {
    const v = idx.vertexById.get(vid);
    if (!v) continue;
    const h = dot(sub(v.point, firstGeo.c), a);
    if (h < zLo) zLo = h;
    if (h > zHi) zHi = h;
  }
  if (!(zHi > zLo + idx.tol)) {
    throw new BrepError('GEOMETRY', 'GEOMETRY: cylindrical feature has degenerate axial extent');
  }

  // Detect orthogonal planar end caps belonging exclusively to this cylinder (e.g. boss top or blind-hole floor).
  let capLo: number | null = null;
  let capHi: number | null = null;
  const hostSolids = new Map<string, { readonly solid: Brep; readonly hostRadius?: number }>();
  for (const fid of cylFaceIds) {
    for (const nbId of idx.faceNeighbors.get(fid) ?? []) {
      if (cylFaceIds.has(nbId)) continue;
      const nbFace = idx.faceById.get(nbId)!;
      const ng = idx.faceGeo.get(nbId);
      if (ng?.kind === 'plane' && Math.abs(dot(ng.n, a)) >= 0.99) {
        const nbEdges = idx.faceEdges.get(nbId) ?? [];
        const isExclusiveCap = nbEdges.length > 0 && nbEdges.every(ed => cylEdgeIds.has(ed.id));
        if (isExclusiveCap) {
          const zPlane = dot(sub(ng.o, firstGeo.c), a);
          if (Math.abs(zPlane - zLo) <= Math.abs(zPlane - zHi)) capLo = zPlane;
          else capHi = zPlane;
          continue;
        }
      }
      const host = makeHostCarrierSolid(nbFace, ng, brep, idx.scaleMM, `${safeId}_host_${hostSolids.size}`);
      if (host && !hostSolids.has(host.key)) hostSolids.set(host.key, { solid: host.solid, hostRadius: host.hostRadius });
    }
  }

  const dr = Math.abs(newRadiusMM - firstGeo.r);
  const minHostR = [...hostSolids.values()].reduce((m, h) => h.hostRadius ? Math.min(m, h.hostRadius) : m, Infinity);
  const growPad = Math.max(2, 2 * dr + 2);
  const bossEmbed = Number.isFinite(minHostR) ? Math.min(0.6 * minHostR, growPad) : growPad;
  const sleeveOuter = firstGeo.r + Math.max(0.5, 0.1 * firstGeo.r);

  let rebuilt: Brep;
  if (firstGeo.out < 0) {
    // Cylindrical hole / bore
    const tLo = capLo !== null ? capLo : zLo - growPad;
    const tHi = capHi !== null ? capHi : zHi + growPad;
    if (newRadiusMM > firstGeo.r) {
      const tool = makeAxialCylinderSolid(firstGeo.c, a, newRadiusMM, tLo, tHi, `${safeId}_cyl`);
      rebuilt = booleanAnalytic(brep, tool, 'difference', { id: safeId });
    } else {
      if (hostSolids.size === 0) {
        throw new BrepError('GEOMETRY', 'CAPABILITY: shrinking cylinder meeting unsupported curved face is not supported yet');
      }
      let plug = makeAxialCylinderSolid(firstGeo.c, a, sleeveOuter, tLo, tHi, `${safeId}_sleeve`, newRadiusMM);
      let step = 0;
      for (const h of hostSolids.values()) {
        plug = booleanAnalytic(plug, h.solid, 'intersection', { id: `${safeId}_plug_${step++}` });
      }
      rebuilt = booleanAnalytic(brep, plug, 'union', { id: safeId });
    }
  } else {
    // Cylindrical boss
    if (newRadiusMM > firstGeo.r) {
      const tLo = capLo !== null ? capLo : zLo - bossEmbed;
      const tHi = capHi !== null ? capHi : zHi + bossEmbed;
      const tool = makeAxialCylinderSolid(firstGeo.c, a, newRadiusMM, tLo, tHi, `${safeId}_cyl`);
      rebuilt = booleanAnalytic(brep, tool, 'union', { id: safeId });
    } else {
      if (hostSolids.size === 0) {
        throw new BrepError('GEOMETRY', 'CAPABILITY: shrinking boss meeting unsupported curved face is not supported yet');
      }
      const tLo = capLo !== null ? capLo - 1 : zLo - bossEmbed;
      const tHi = capHi !== null ? capHi + 1 : zHi + bossEmbed;
      let cutTool = makeAxialCylinderSolid(firstGeo.c, a, sleeveOuter, tLo, tHi, `${safeId}_sleeve`, newRadiusMM);
      let step = 0;
      for (const h of hostSolids.values()) {
        cutTool = booleanAnalytic(cutTool, h.solid, 'difference', { id: `${safeId}_cut_${step++}` });
      }
      rebuilt = booleanAnalytic(brep, cutTool, 'difference', { id: safeId });
    }
  }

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
 * Directly resizes the radius of a cylindrical hole or boss in-place on a history-free B-rep
 * without requiring the original parametric sketch or feature tree.
 * Supports orthogonal planar neighbors, oblique (sloped) planar neighbors via exact axial-plane projection,
 * and curved adjacent host faces (cylinders, spheres) via analytic Boolean reconstruction.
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

  // Collect all edges and vertices belonging to the cylindrical face(s), and classify adjacent faces.
  const cylEdgeIds = new Set<string>();
  const cylVertexIds = new Set<string>();
  const adjPlanarFaceIds = new Set<string>();
  const adjNonPlanarFaceIds = new Set<string>();
  let hasObliquePlane = false;

  for (const fid of cylFaceIds) {
    for (const ed of idx.faceEdges.get(fid) ?? []) {
      cylEdgeIds.add(ed.id);
      cylVertexIds.add(ed.vertices[0]);
      cylVertexIds.add(ed.vertices[1]);
    }
    for (const nbId of idx.faceNeighbors.get(fid) ?? []) {
      if (cylFaceIds.has(nbId)) continue;
      const ng = idx.faceGeo.get(nbId);
      if (ng && ng.kind === 'plane' && Math.abs(dot(ng.n, firstGeo.a)) > 1e-4) {
        adjPlanarFaceIds.add(nbId);
        if (Math.abs(dot(ng.n, firstGeo.a)) < 0.99) hasObliquePlane = true;
      } else {
        adjNonPlanarFaceIds.add(nbId);
      }
    }
  }

  if (Math.abs(newRadiusMM - firstGeo.r) <= idx.tol) {
    const check = checkBrep(brep, { strict: true });
    return {
      brep,
      operation: 'resize-cylinder',
      removedFaceNames: [],
      modifiedFaceNames: [...cylFaceIds].map(fid => idx.faceById.get(fid)!.name ?? fid),
      volumeBeforeMM3: volBefore,
      volumeAfterMM3: volBefore,
      volumeDeltaMM3: 0,
      check,
    };
  }

  if (adjNonPlanarFaceIds.size > 0) {
    return resizeCylindricalFeatureBoolean(
      brep, idx, cylFaceIds, cylEdgeIds, cylVertexIds, firstGeo, newRadiusMM, id, volBefore,
    );
  }

  const scalePt = (p: Point): Point => scalePointRadially(p, firstGeo.c, firstGeo.a, ratio);

  if (!hasObliquePlane) {
    // Fast exact path: all adjacent faces are orthogonal planes.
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

    const rebuiltAdjPlanes = new Map<string, Surface>();
    const newFaces = brep.faces.map(f => {
      if (cylFaceIds.has(f.id)) {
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
      }
      if (adjPlanarFaceIds.has(f.id)) {
        const pg = idx.faceGeo.get(f.id);
        if (pg?.kind === 'plane') {
          const raw = f.surface as Surface;
          const pts: Point[] = [];
          let needsExpand = false;
          for (const lid of f.loops) {
            const lp = idx.loopById.get(lid)!;
            for (const cid of lp.coedges) {
              const co = idx.coedgeById.get(cid)!;
              const ed = newEdgeMap.get(co.edge)!;
              for (const cp of ed.curve.controlPoints) pts.push(cp);
              if (!needsExpand && cylEdgeIds.has(co.edge) && raw.degreeU === 1 && raw.degreeV === 1) {
                const pc = affinePcurveOnBilinearPlane(ed.curve, raw, 'tmp');
                for (const uv of pc.controlPoints) {
                  if (uv[0] < 1e-4 || uv[0] > 1 - 1e-4 || uv[1] < 1e-4 || uv[1] > 1 - 1e-4) {
                    needsExpand = true;
                    break;
                  }
                }
              }
            }
          }
          if (needsExpand) {
            const xHint = f.analytic?.kind === 'plane' ? f.analytic.xAxis : undefined;
            const expandedSurf = rebuildBilinearPlaneSurface(raw.id, pts, pg.o, pg.n, xHint);
            rebuiltAdjPlanes.set(f.id, expandedSurf);
            return {
              ...f,
              surface: expandedSurf,
              sense: 'forward' as const,
              analytic: planeDescriptorFromBilinear(expandedSurf, 'forward'),
            };
          }
        }
      }
      return f;
    });

    const newCoedges = brep.coedges.map(co => {
      const lp = idx.loopById.get(co.loop)!;
      if (cylFaceIds.has(lp.face)) {
        return co.pcurve ? { ...co, pcurve: null } : co;
      }
      const rebuiltSurf = rebuiltAdjPlanes.get(lp.face);
      if (rebuiltSurf) {
        const ed = newEdgeMap.get(co.edge)!;
        return co.pcurve
          ? { ...co, pcurve: affinePcurveOnBilinearPlane(ed.curve, rebuiltSurf, co.pcurve.id) }
          : co;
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

  // Exact affine axial-plane projection path for oblique (sloped) planar adjacent faces:
  // Each intersection ellipse on plane P maps via T_P(q) = proj_P(scalePointRadially(q, c, a, ratio)),
  // which is an affine map of R^3 preserving exact rational NURBS geometry on both the resized cylinder and plane P.
  type PlaneGeo = Extract<FaceGeometry, { kind: 'plane' }>;
  const edgePlane = new Map<string, PlaneGeo>();
  const vertexPlanes = new Map<string, PlaneGeo[]>();
  const axis = unit(firstGeo.a);

  for (const eid of cylEdgeIds) {
    const cos = idx.edgeCoedges.get(eid) ?? [];
    for (const co of cos) {
      const lp = idx.loopById.get(co.loop);
      if (!lp || !adjPlanarFaceIds.has(lp.face)) continue;
      const ng = idx.faceGeo.get(lp.face);
      if (ng?.kind !== 'plane') continue;
      edgePlane.set(eid, ng);
      const ed = idx.edgeById.get(eid)!;
      for (const vid of ed.vertices) {
        let list = vertexPlanes.get(vid);
        if (!list) { list = []; vertexPlanes.set(vid, list); }
        list.push(ng);
      }
      break;
    }
  }

  const newVertexPos = new Map<string, Point>();
  for (const vid of cylVertexIds) {
    const v = idx.vertexById.get(vid)!;
    const scaled = scalePt(v.point);
    const pls = vertexPlanes.get(vid);
    if (!pls || pls.length === 0) {
      newVertexPos.set(vid, scaled);
      continue;
    }
    const mapped = projectAlongAxisOntoPlane(scaled, axis, pls[0].o, pls[0].n);
    // Verify consistency if a vertex touches multiple adjacent planes (e.g. dihedral crease).
    const consistent = pls.every(pl => Math.abs(dot(sub(mapped, pl.o), pl.n)) <= 1e-6 * idx.scaleMM);
    if (!consistent) {
      return resizeCylindricalFeatureBoolean(
        brep, idx, cylFaceIds, cylEdgeIds, cylVertexIds, firstGeo, newRadiusMM, id, volBefore,
      );
    }
    newVertexPos.set(vid, mapped);
  }

  let newZMin = Infinity, newZMax = -Infinity;
  const trackZ = (pt: Point) => {
    const h = dot(sub(pt, firstGeo.c), axis);
    if (h < newZMin) newZMin = h;
    if (h > newZMax) newZMax = h;
  };
  for (const pt of newVertexPos.values()) trackZ(pt);

  const newVertices = brep.vertices.map(v =>
    newVertexPos.has(v.id) ? { ...v, point: newVertexPos.get(v.id)! } : v,
  );

  const newEdgeMap = new Map<string, BrepEdge>();
  const newEdges = brep.edges.map(e => {
    if (!cylEdgeIds.has(e.id)) {
      newEdgeMap.set(e.id, e);
      return e;
    }
    const pl = edgePlane.get(e.id);
    let newPts: Point[];
    if (pl) {
      newPts = e.curve.controlPoints.map(q => projectAlongAxisOntoPlane(scalePt(q), axis, pl.o, pl.n));
    } else {
      // Seam / ruling edge between two halves of the cylinder: interpolate linearly between updated endpoints.
      const p0 = newVertexPos.get(e.vertices[0]) ?? scalePt(e.curve.controlPoints[0]);
      const p1 = newVertexPos.get(e.vertices[1]) ?? scalePt(e.curve.controlPoints[e.curve.controlPoints.length - 1]);
      const n = e.curve.controlPoints.length;
      newPts = n <= 2
        ? [p0, p1]
        : Array.from({ length: n }, (_, k) => add(scale(p0, 1 - k / (n - 1)), scale(p1, k / (n - 1))));
    }
    for (const pt of newPts) trackZ(pt);
    const updated: BrepEdge = {
      ...e,
      curve: { ...e.curve, controlPoints: newPts },
    };
    newEdgeMap.set(e.id, updated);
    return updated;
  });

  const zMargin = Math.max(0.5, 0.1 * Math.max(1, newZMax - newZMin));
  const newFaces = brep.faces.map(f => {
    if (!cylFaceIds.has(f.id)) return f;
    const raw = f.surface as Surface;
    const scaledSurf: Surface = {
      ...raw,
      controlPoints: raw.controlPoints.map(row => row.map(scalePt)),
    };
    const extendedSurf = extendCylinderSurfaceAxially(
      scaledSurf,
      firstGeo.c,
      axis,
      newZMin - zMargin,
      newZMax + zMargin,
    );
    return {
      ...f,
      surface: extendedSurf,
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

  const check = checkDirectPlanarTrim(rebuilt);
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

// ---- 5. Unblend -> Move/Offset -> Auto-Reblend Pipeline ----

function ensureNamedFacesAndEdges(brep: Brep): Brep {
  const needsFaceNames = brep.faces.some(f => !f.name);
  const needsEdgeNames = brep.edges.some(e => !e.name);
  if (!needsFaceNames && !needsEdgeNames) return brep;
  return {
    ...brep,
    faces: needsFaceNames
      ? brep.faces.map((f, i) => (f.name ? f : { ...f, name: f.id.split('/').pop() ?? `face_${i}` }))
      : brep.faces,
    edges: needsEdgeNames
      ? brep.edges.map((e, i) => (e.name ? e : { ...e, name: e.id.split('/').pop() ?? `edge_${i}` }))
      : brep.edges,
  };
}

function findSharedSharpEdgeBetweenSupports(
  brep: Brep,
  supportFaceNames: readonly [string, string],
  supportNormals: readonly [Point, Point],
): string | null {
  const idx = buildAdjacencyIndex(brep);
  const findFaceByNameOrNormal = (targetName: string, targetNormal: Point, excludeId?: string): BrepFace | null => {
    const byName = brep.faces.find(
      f => f.id !== excludeId && (f.name === targetName || f.id === targetName || stableFaceName(f) === targetName),
    );
    if (byName) return byName;
    // Geometric normal fallback for history-free solids after topological rebuilds
    let best: BrepFace | null = null;
    let bestDot = 0.995;
    for (const f of brep.faces) {
      if (f.id === excludeId) continue;
      const g = idx.faceGeo.get(f.id);
      if (g?.kind === 'plane') {
        const d = dot(g.n, targetNormal);
        if (d > bestDot) {
          bestDot = d;
          best = f;
        }
      }
    }
    return best;
  };

  const faceA = findFaceByNameOrNormal(supportFaceNames[0], supportNormals[0]);
  if (!faceA) return null;
  const faceB = findFaceByNameOrNormal(supportFaceNames[1], supportNormals[1], faceA.id);
  if (!faceB) return null;

  const faceAEdges = new Set((idx.faceEdges.get(faceA.id) ?? []).map(e => e.id));
  for (const ed of idx.faceEdges.get(faceB.id) ?? []) {
    if (faceAEdges.has(ed.id)) {
      return ed.name ?? ed.id;
    }
  }
  return null;
}

/**
 * Full history-free direct-modeling loop:
 * 1. Recognizes adjacent G1/G2 edge fillets and chamfers touching the moved face(s) via AAG.
 * 2. Records each blend's radius/width, support faces, normals, and G1/G2 continuity.
 * 3. Unblends all affected fillets/chamfers back to a valid sharp manifold (`checkBrep().valid === true`).
 * 4. Applies the direct face offset/translate/rotate edit on the sharp solid.
 * 5. Automatically reblends the moved sharp edge(s) with the recorded G1/G2 continuity and size.
 */
export function directMoveFacesWithAutoReblend(
  brep: Brep,
  spec: DirectMoveFaceSpec,
  options: DirectAutoReblendOptions = {},
): DirectAutoReblendResult {
  const opId = options.id ?? 'direct_auto_reblend';
  const g2Tension = options.g2Tension ?? 0.5;
  if (!(Number.isFinite(g2Tension) && g2Tension > 0 && g2Tension < 1)) {
    throw new BrepError('INPUT', `PARAMETER: g2Tension must lie in (0, 1) (got ${g2Tension})`);
  }

  const working = ensureNamedFacesAndEdges(brep);
  const volBefore = safeVolume(working);
  const idx0 = buildAdjacencyIndex(working);
  const movedIds0 = resolveFaceSelection(working, spec.faces, true, idx0);
  const movedNames0 = new Set([...movedIds0].map(fid => stableFaceName(idx0.faceById.get(fid)!)));

  const rec = recognizeDirectFeatures(working);
  const explicitSet = options.blendFeatureIds ? new Set(options.blendFeatureIds) : null;

  const affectedBlends: ReblendBlendRecord[] = [];
  for (const feat of rec.features) {
    if (feat.kind !== 'fillet' && feat.kind !== 'chamfer') continue;
    if (feat.supportFaceNames.length !== 2) continue;
    // Check if blend touches any moved face (either as a support face or as an end-cap face)
    const neighborFaceNames = new Set<string>(feat.supportFaceNames);
    for (const fid of feat.faceIds) {
      for (const nbId of idx0.faceNeighbors.get(fid) ?? []) {
        neighborFaceNames.add(stableFaceName(idx0.faceById.get(nbId)!));
      }
    }
    const touchesMoved = [...movedNames0].some(mn => neighborFaceNames.has(mn));
    if (explicitSet ? !explicitSet.has(feat.id) : !touchesMoved) continue;

    const supFace0 = working.faces.find(f => stableFaceName(f) === feat.supportFaceNames[0] || f.id === feat.supportFaceNames[0]);
    const supFace1 = working.faces.find(f => stableFaceName(f) === feat.supportFaceNames[1] || f.id === feat.supportFaceNames[1]);
    const g0 = supFace0 ? idx0.faceGeo.get(supFace0.id) : undefined;
    const g1 = supFace1 ? idx0.faceGeo.get(supFace1.id) : undefined;
    if (!g0 || g0.kind !== 'plane' || !g1 || g1.kind !== 'plane') continue;

    const sizeMM = feat.kind === 'fillet' ? (feat.radiusMM ?? 0) : (feat.widthMM ?? 0);
    if (!(sizeMM > 1e-4)) continue;

    affectedBlends.push({
      featureId: feat.id,
      kind: feat.kind,
      continuity: feat.kind === 'fillet' ? (options.continuityOverride ?? feat.continuity ?? 'G1') : 'G1',
      sizeMM,
      supportFaceNames: [feat.supportFaceNames[0], feat.supportFaceNames[1]],
      supportNormals: [g0.n, g1.n],
      faceNames: [...feat.faceNames],
      ...(feat.convexity ? { convexity: feat.convexity } : {}),
    });
  }

  // Step 1: Sequentially unblend all affected blends to recover a sharp closed manifold
  let sharpBrep = working;
  for (let i = 0; i < affectedBlends.length; i++) {
    const b = affectedBlends[i];
    const unb = deleteFacesAndHeal(sharpBrep, b.faceNames, {
      id: `${opId}_unblend_${i}`,
      expandCoaxial: false,
    });
    sharpBrep = ensureNamedFacesAndEdges(unb.brep);
  }
  const sharpIntermediateCheck = checkBrep(sharpBrep, { strict: true });
  if (!sharpIntermediateCheck.valid) {
    throw new BrepError('GEOMETRY', `Direct auto-reblend sharp intermediate failed strict check: ${sharpIntermediateCheck.issues[0] ?? 'unknown'}`);
  }

  // Step 2: Move / offset / rotate the target face(s) on the sharp healed B-rep
  const movedSpec: DirectMoveFaceSpec = {
    ...spec,
    faces: [...movedNames0],
  };
  const movedRes = directMoveFaces(sharpBrep, movedSpec, `${opId}_move`);
  const movedSharpCheck = movedRes.check;
  let currentBrep = ensureNamedFacesAndEdges(movedRes.brep);

  // Step 3: Auto-reblend every recorded blend onto the moved sharp intersection edge(s)
  const reblendedEdgeNames: string[] = [];
  const restoredContinuities: ('G1' | 'G2' | 'chamfer')[] = [];

  for (let i = 0; i < affectedBlends.length; i++) {
    const b = affectedBlends[i];
    const edgeName = findSharedSharpEdgeBetweenSupports(currentBrep, b.supportFaceNames, b.supportNormals);
    if (!edgeName) {
      throw new BrepError(
        'GEOMETRY',
        `AUTO_REBLEND: support faces [${b.supportFaceNames.join(', ')}] no longer share a sharp edge after face move`,
      );
    }
    const finishOpts = b.kind === 'fillet' && b.continuity === 'G2'
      ? { shape: { kind: 'g2' as const, tension: g2Tension } }
      : {};
    currentBrep = ensureNamedFacesAndEdges(
      finishBrepEdges(currentBrep, [edgeName], b.sizeMM, b.kind, `${opId}_reblend_${i}`, finishOpts),
    );
    reblendedEdgeNames.push(edgeName);
    restoredContinuities.push(b.kind === 'chamfer' ? 'chamfer' : b.continuity);
  }

  const finalCheck = checkBrep(currentBrep, { strict: true });
  if (!finalCheck.valid) {
    throw new BrepError('GEOMETRY', `Direct auto-reblend final solid failed strict check: ${finalCheck.issues[0] ?? 'unknown'}`);
  }
  const finalBrep = attachOperationLineage(currentBrep, [brep], opId, 'move-face-auto-reblend');
  const volAfter = safeVolume(finalBrep);

  return {
    brep: finalBrep,
    operation: 'move-face-auto-reblend',
    unblendedBlends: affectedBlends,
    reblendedEdgeNames,
    restoredContinuities,
    sharpIntermediateCheck,
    movedSharpCheck,
    volumeBeforeMM3: volBefore,
    volumeAfterMM3: volAfter,
    volumeDeltaMM3: volAfter - volBefore,
    check: finalCheck,
  };
}

// ---- 6. Direct Edge Drag Classification & Direct Edge Manipulation ----

interface DirectConeGeometry {
  readonly apex: Point;
  readonly a: Point;
  readonly slope: number;
  readonly halfAngle: number;
  readonly out: 1 | -1;
}

const SLIDE_CONE_MAX_RAD = (18 * Math.PI) / 180;
const TANGENT_CHAIN_COS_MIN = Math.cos((2 * Math.PI) / 180);
const REACH_SAMPLE_FRACTIONS: readonly number[] = Object.freeze([0.1, 0.5, 0.9]);
const _directConeD1 = new Float64Array(9);

function readDirectConeGeometry(face: BrepFace, scaleMM: number): DirectConeGeometry | null {
  if (face.analytic?.kind === 'cone') {
    const d = face.analytic;
    const slope = Math.tan(d.halfAngle);
    if (slope > 1e-9 && Number.isFinite(slope)) {
      const a = unit(d.axis);
      const apex = sub(d.origin, scale(a, d.radius / slope));
      return { apex, a, slope, halfAngle: d.halfAngle, out: d.outward };
    }
  }
  if (face.surface.kind !== 'surface') return null;
  const rev = revolutionOf(face.surface, scaleMM);
  if (!rev || rev.profile.kind !== 'line') return null;
  const { p: pA, q: pB } = rev.profile;
  const dr = pB[0] - pA[0];
  const dh = pB[1] - pA[1];
  if (Math.abs(dr) <= 1e-9 * scaleMM || Math.abs(dh) <= 1e-9 * scaleMM) return null;
  const rawSlope = dr / dh;
  const sign = rawSlope > 0 ? 1 : -1;
  const a = scale(unit(rev.a), sign);
  const slope = Math.abs(rawSlope);
  const halfAngle = Math.atan(slope);
  const hApex = pA[1] - pA[0] / rawSlope;
  const apex = add(rev.c, scale(unit(rev.a), hApex));
  const dom = surfaceDomain(face.surface);
  const d1 = surfaceD1Into(face.surface);
  let out: 1 | -1 = 1;
  if (d1(0.5 * (dom.u[0] + dom.u[1]), 0.5 * (dom.v[0] + dom.v[1]), _directConeD1)) {
    const pt: Point = [_directConeD1[0], _directConeD1[1], _directConeD1[2]];
    const su: Point = [_directConeD1[3], _directConeD1[4], _directConeD1[5]];
    const sv: Point = [_directConeD1[6], _directConeD1[7], _directConeD1[8]];
    const rawN = cross(su, sv);
    const nLen = len(rawN);
    if (nLen > 1e-12) {
      const sgn = face.sense === 'forward' ? 1 : -1;
      const n = scale(rawN, sgn / nLen);
      const d = sub(pt, apex);
      const rad = sub(d, scale(a, dot(d, a)));
      if (len(rad) > 1e-12) out = dot(n, rad) >= 0 ? 1 : -1;
    }
  }
  return { apex, a, slope, halfAngle, out };
}

function sameConeCarrier(a: DirectConeGeometry, b: DirectConeGeometry, tol: number): boolean {
  return a.out === b.out
    && len(cross(a.a, b.a)) < 1e-5
    && dot(a.a, b.a) > 0
    && Math.abs(a.slope - b.slope) < 1e-5
    && len(sub(a.apex, b.apex)) <= Math.max(1e-4, 10 * tol);
}

function faceOutwardNormalEx(face: BrepFace, g: FaceGeometry, cone: DirectConeGeometry | null, pt: Point): Point | null {
  const analytic = faceOutwardNormalAt(g, pt);
  if (analytic) return analytic;
  if (cone) {
    const d = sub(pt, cone.apex);
    const rad = sub(d, scale(cone.a, dot(d, cone.a)));
    const rl = len(rad);
    if (rl > 1e-12) {
      const er = scale(rad, 1 / rl);
      const n = sub(scale(er, Math.cos(cone.halfAngle)), scale(cone.a, Math.sin(cone.halfAngle)));
      return scale(unit(n), cone.out);
    }
  }
  return surfaceNormalNearPoint(face, pt);
}

function stableEdgeName(e: BrepEdge): string {
  return e.name ?? (e.id.split('/').pop() ?? e.id);
}

function resolveEdgeByName(brep: Brep, edgeName: string): BrepEdge {
  if (typeof edgeName !== 'string' || !edgeName.trim()) {
    throw new BrepError('INPUT', 'SELECTION: [DIRECT_EDGE_INPUT] edgeName must be a non-empty string');
  }
  const exact = brep.edges.filter(e => e.name === edgeName || e.id === edgeName);
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) {
    throw new BrepError('INPUT', `SELECTION: [DIRECT_EDGE_AMBIGUOUS] edge name "${edgeName}" matched ${exact.length} edges`);
  }
  const bySuffix = brep.edges.filter(e => (e.id.split('/').pop() ?? e.id) === edgeName);
  if (bySuffix.length === 1) return bySuffix[0];
  const byBase = brep.edges.filter(e => (e.name ?? '').split('#')[0] === edgeName);
  if (byBase.length === 1) return byBase[0];
  throw new BrepError('INPUT', `SELECTION: [DIRECT_EDGE_NOT_FOUND] no unique edge named "${edgeName}"`);
}

function sampleEdgePointAndTangent(edge: BrepEdge, frac = 0.5): { readonly point: Point; readonly tangent: Point } {
  const [t0, t1] = curveDomain(edge.curve);
  const clamped = Math.min(0.99, Math.max(0.01, frac));
  const t = t0 + (t1 - t0) * clamped;
  const point = evaluateCurve(edge.curve, t);
  if (edge.curve.degree === 1 && edge.curve.controlPoints.length === 2) {
    const chord = sub(edge.curve.controlPoints[1], edge.curve.controlPoints[0]);
    const l = len(chord);
    if (l > 1e-12) return { point, tangent: scale(chord, 1 / l) };
  }
  const h = Math.max(1e-6 * (t1 - t0), 1e-7);
  const ta = Math.max(t0, t - h);
  const tb = Math.min(t1, t + h);
  const diff = sub(evaluateCurve(edge.curve, tb), evaluateCurve(edge.curve, ta));
  const dLen = len(diff);
  if (!(dLen > 1e-12)) {
    throw new BrepError('GEOMETRY', `GEOMETRY: [DIRECT_EDGE_DEGENERATE] edge "${stableEdgeName(edge)}" has zero tangent length`);
  }
  return { point, tangent: scale(diff, 1 / dLen) };
}

function edgeEndpointTangentOutward(edge: BrepEdge, vertexId: string): Point | null {
  const [t0, t1] = curveDomain(edge.curve);
  const h = Math.max(1e-5 * (t1 - t0), 1e-6);
  if (edge.vertices[0] === vertexId) {
    const d = sub(evaluateCurve(edge.curve, Math.min(t1, t0 + h)), evaluateCurve(edge.curve, t0));
    return len(d) > 1e-12 ? unit(d) : null;
  }
  if (edge.vertices[1] === vertexId) {
    const d = sub(evaluateCurve(edge.curve, Math.max(t0, t1 - h)), evaluateCurve(edge.curve, t1));
    return len(d) > 1e-12 ? unit(d) : null;
  }
  return null;
}

interface IncidentEdgeFaceInfo {
  readonly face: BrepFace;
  readonly name: string;
  readonly geo: FaceGeometry;
  readonly cone: DirectConeGeometry | null;
  readonly normal: Point;
  /** Unit tangent lying in `face`, perpendicular to edge tangent, pointing into the interior of `face`. */
  readonly inward: Point;
  readonly coedge: BrepCoedge;
}

function incidentFacesOnEdge(
  edge: BrepEdge,
  point: Point,
  tangent: Point,
  idx: BrepAdjacencyIndex,
): readonly [IncidentEdgeFaceInfo, IncidentEdgeFaceInfo] {
  const coedges = idx.edgeCoedges.get(edge.id) ?? [];
  const infos: IncidentEdgeFaceInfo[] = [];
  const seenFaceIds = new Set<string>();
  for (const co of coedges) {
    const lp = idx.loopById.get(co.loop);
    if (!lp || seenFaceIds.has(lp.face)) continue;
    const face = idx.faceById.get(lp.face);
    if (!face) continue;
    seenFaceIds.add(face.id);
    const geo = idx.faceGeo.get(face.id) ?? { kind: 'other' };
    const cone = geo.kind === 'other' ? readDirectConeGeometry(face, idx.scaleMM) : null;
    const normal = faceOutwardNormalEx(face, geo, cone, point);
    if (!normal) {
      throw new BrepError('GEOMETRY', `GEOMETRY: [DIRECT_EDGE_NORMAL] unable to evaluate outward normal on face "${stableFaceName(face)}"`);
    }
    const tCo = co.sense === 'forward' ? tangent : scale(tangent, -1);
    const rawW = cross(normal, tCo);
    const wLen = len(rawW);
    if (!(wLen > 1e-9)) {
      throw new BrepError('GEOMETRY', `GEOMETRY: [DIRECT_EDGE_DEGENERATE] degenerate coedge frame on face "${stableFaceName(face)}"`);
    }
    infos.push({
      face,
      name: stableFaceName(face),
      geo,
      cone,
      normal,
      inward: scale(rawW, 1 / wLen),
      coedge: co,
    });
  }
  if (infos.length !== 2) {
    throw new BrepError(
      'GEOMETRY',
      `SELECTION: [DIRECT_EDGE_NONMANIFOLD] edge "${stableEdgeName(edge)}" has ${infos.length} distinct incident faces (expected 2)`,
    );
  }
  return [infos[0], infos[1]];
}

/**
 * Estimate how far `edge` can advance across `face` along unit direction `dir` (pointing into `face`)
 * before colliding with an opposing boundary edge, inner hole loop, or curved surface limit.
 */
function estimateEdgeFaceReach(
  face: BrepFace,
  geo: FaceGeometry,
  cone: DirectConeGeometry | null,
  edge: BrepEdge,
  midpoint: Point,
  edgeTangent: Point,
  dir: Point,
  idx: BrepAdjacencyIndex,
): number {
  const ownVerts = new Set(edge.vertices);
  const tol = Math.max(1e-5, 10 * idx.tol);

  if (geo.kind === 'cylinder') {
    if (Math.abs(dot(dir, geo.a)) > 0.7) {
      let maxAxial = 0;
      for (const ed of idx.faceEdges.get(face.id) ?? []) {
        if (ed.id === edge.id) continue;
        const [t0, t1] = curveDomain(ed.curve);
        for (const f of REACH_SAMPLE_FRACTIONS) {
          const d = dot(sub(evaluateCurve(ed.curve, t0 + (t1 - t0) * f), midpoint), dir);
          if (d > maxAxial) maxAxial = d;
        }
      }
      return maxAxial > tol ? maxAxial : geo.r;
    }
    return geo.r;
  }

  if (cone) {
    let minReach = Infinity;
    const axialDir = dot(dir, cone.a);
    const curZ = dot(sub(midpoint, cone.apex), cone.a);
    if (axialDir < -1e-6 && curZ > tol) {
      // Moving toward the cone apex along the ruling: distance until apex pinch.
      minReach = Math.min(minReach, curZ / (-axialDir));
    }
    for (const ed of idx.faceEdges.get(face.id) ?? []) {
      if (ed.id === edge.id || ed.vertices.some(v => ownVerts.has(v))) continue;
      const [t0, t1] = curveDomain(ed.curve);
      for (const f of REACH_SAMPLE_FRACTIONS) {
        const d = dot(sub(evaluateCurve(ed.curve, t0 + (t1 - t0) * f), midpoint), dir);
        if (d > tol) minReach = Math.min(minReach, d);
      }
    }
    return Number.isFinite(minReach) ? minReach : Math.max(1, curZ);
  }

  // Planar or general face: measure minimum positive distance along `dir` to opposing outer & inner loop edges.
  const straight = isStraightLineCurve(edge.curve, Math.max(1e-3, 10 * idx.tol));
  const tMin = straight ? Math.min(dot(sub(straight.p0, midpoint), edgeTangent), dot(sub(straight.p1, midpoint), edgeTangent)) : -Infinity;
  const tMax = straight ? Math.max(dot(sub(straight.p0, midpoint), edgeTangent), dot(sub(straight.p1, midpoint), edgeTangent)) : Infinity;

  let minDist = Infinity;
  let maxDist = 0;
  for (const lid of face.loops) {
    const lp = idx.loopById.get(lid);
    if (!lp) continue;
    const isInner = lp.kind === 'inner';
    for (const cid of lp.coedges) {
      const co = idx.coedgeById.get(cid);
      if (!co) continue;
      const other = idx.edgeById.get(co.edge);
      if (!other || other.id === edge.id) continue;
      const sharesEndpoint = !isInner && other.vertices.some(v => ownVerts.has(v));
      const [t0, t1] = curveDomain(other.curve);
      const steps = other.curve.degree === 1 && other.curve.controlPoints.length === 2 ? 4 : 16;
      for (let s = 0; s <= steps; s++) {
        const pt = evaluateCurve(other.curve, t0 + ((t1 - t0) * s) / steps);
        const rel = sub(pt, midpoint);
        const along = dot(rel, dir);
        if (along <= tol) continue;
        if (along > maxDist) maxDist = along;
        if (sharesEndpoint) continue;
        if (straight) {
          const lateral = dot(rel, edgeTangent);
          if (lateral < tMin - tol || lateral > tMax + tol) continue;
        }
        if (along < minDist) minDist = along;
      }
    }
  }
  if (Number.isFinite(minDist)) return minDist;
  if (maxDist > tol) return maxDist;
  return Math.max(1, idx.scaleMM);
}

/** Check whether sliding `targetFace` in direction `slideAxis` converges onto an adjacent cone's apex. */
function coneApexPinchLimit(
  targetFaceId: string,
  slideAxis: Point,
  midpoint: Point,
  idx: BrepAdjacencyIndex,
): number {
  let limit = Infinity;
  const tol = Math.max(1e-5, 10 * idx.tol);
  const candidates = new Set<string>([targetFaceId, ...(idx.faceNeighbors.get(targetFaceId) ?? [])]);
  for (const fid of candidates) {
    const face = idx.faceById.get(fid);
    if (!face) continue;
    const g = idx.faceGeo.get(fid);
    if (g && g.kind !== 'other') continue;
    const cone = readDirectConeGeometry(face, idx.scaleMM);
    if (!cone) continue;
    const axialStep = dot(slideAxis, cone.a);
    const curZ = dot(sub(midpoint, cone.apex), cone.a);
    if (axialStep < -1e-6 && curZ > tol) {
      limit = Math.min(limit, curZ / (-axialStep));
    }
  }
  return limit;
}

/**
 * Pure geometric classifier for interactive 3D edge dragging:
 * maps `(brep, edgeName, dragVec)` to `'fillet'` (inward bisector), `'chamfer'` (outward/bevel bisector),
 * `'slide-face'` (parallel translation of opposing adjacent face along host face), or `'tilt-face'`
 * (pivoted planar/angled face move), returning `{ intent, targetFace, slideAxis, maxSafeDistance, dihedralDeg }`
 * plus local frame metadata.
 */
export function classifyEdgeDrag(
  brep: Brep,
  edgeName: string,
  dragVec: Point,
  options: ClassifyEdgeDragOptions = {},
): EdgeDragClassification {
  if (!Array.isArray(dragVec) || dragVec.length !== 3 || dragVec.some(v => !Number.isFinite(v))) {
    throw new BrepError('INPUT', 'PARAMETER: [DIRECT_EDGE_INPUT] dragVec must be a finite 3D vector [dx, dy, dz]');
  }
  const dragLen = len(dragVec);
  if (!(dragLen > 1e-12)) {
    throw new BrepError('INPUT', 'PARAMETER: [DIRECT_EDGE_INPUT] dragVec must be nonzero');
  }

  const idx = buildAdjacencyIndex(brep);
  const edge = resolveEdgeByName(brep, edgeName);
  const { point: midpoint, tangent: edgeTangent } = sampleEdgePointAndTangent(edge, options.sampleFraction ?? 0.5);
  const [infoA, infoB] = incidentFacesOnEdge(edge, midpoint, edgeTangent, idx);
  const adjacentFaces: readonly [string, string] = [infoA.name, infoB.name];

  // Interior dihedral angle & convexity
  const cosNormal = Math.max(-1, Math.min(1, dot(infoA.normal, infoB.normal)));
  const normalAngleDeg = (Math.acos(cosNormal) * 180) / Math.PI;
  const convexityScore = 0.5 * (dot(infoA.inward, infoB.normal) + dot(infoB.inward, infoA.normal));
  let convexity: 'convex' | 'concave' | 'smooth';
  let dihedralDeg: number;
  if (normalAngleDeg < 0.5 || Math.abs(convexityScore) < 1e-4) {
    convexity = 'smooth';
    dihedralDeg = 180;
  } else if (convexityScore < 0) {
    convexity = 'convex';
    dihedralDeg = 180 - normalAngleDeg;
  } else {
    convexity = 'concave';
    dihedralDeg = 180 + normalAngleDeg;
  }

  // Project drag vector into the plane perpendicular to the edge tangent.
  const dPerp = sub(dragVec, scale(edgeTangent, dot(dragVec, edgeTangent)));
  const perpLen = len(dPerp);
  const reachA = estimateEdgeFaceReach(infoA.face, infoA.geo, infoA.cone, edge, midpoint, edgeTangent, infoA.inward, idx);
  const reachB = estimateEdgeFaceReach(infoB.face, infoB.geo, infoB.cone, edge, midpoint, edgeTangent, infoB.inward, idx);
  const outwardBound = Math.max(100, 10 * idx.scaleMM);

  // Degenerate drag nearly parallel to edge tangent -> fall back to sliding along the first host face.
  if (perpLen <= 1e-6 * dragLen) {
    const slideAxis = infoA.inward;
    const maxSafe = Math.min(reachA, coneApexPinchLimit(infoB.face.id, slideAxis, midpoint, idx));
    return {
      intent: 'slide-face',
      targetFace: infoB.name,
      hostFace: infoA.name,
      adjacentFaces,
      slideAxis,
      maxSafeDistance: Math.max(1e-4, maxSafe),
      dihedralDeg,
      convexity,
      midpoint,
      edgeTangent,
    };
  }

  const uDrag = scale(dPerp, 1 / perpLen);

  // Smooth tangent edge: cannot fillet/chamfer; classify into slide-face vs tilt-face.
  if (convexity === 'smooth') {
    const alignW = Math.abs(dot(uDrag, infoA.inward));
    if (alignW >= Math.cos((30 * Math.PI) / 180)) {
      const sign = dot(uDrag, infoA.inward) >= 0 ? 1 : -1;
      const slideAxis = scale(infoA.inward, sign);
      const target = infoB;
      const host = infoA;
      const baseMax = sign > 0 ? reachA : outwardBound;
      const maxSafe = Math.min(baseMax, coneApexPinchLimit(target.face.id, slideAxis, midpoint, idx));
      return {
        intent: 'slide-face',
        targetFace: target.name,
        hostFace: host.name,
        adjacentFaces,
        slideAxis,
        maxSafeDistance: Math.max(1e-4, maxSafe),
        dihedralDeg,
        convexity,
        midpoint,
        edgeTangent,
      };
    }
    const target = infoA.geo.kind === 'plane' ? infoA : infoB;
    const other = target === infoA ? infoB : infoA;
    const maxSafe = Math.min(
      target === infoA ? reachA : reachB,
      other === infoA ? reachA : reachB,
    );
    return {
      intent: 'tilt-face',
      targetFace: target.name,
      hostFace: null,
      adjacentFaces,
      slideAxis: uDrag,
      maxSafeDistance: Math.max(1e-4, maxSafe),
      dihedralDeg,
      convexity,
      midpoint,
      edgeTangent,
    };
  }

  // Non-smooth edge: wA and wB span the 2D cross-section plane perpendicular to edgeTangent.
  const wA = infoA.inward;
  const wB = infoB.inward;
  const wedgeAngleRad = Math.acos(Math.max(-1, Math.min(1, dot(wA, wB))));
  const slideConeRad = Math.min(SLIDE_CONE_MAX_RAD, 0.35 * Math.min(wedgeAngleRad, Math.PI - wedgeAngleRad));
  const cosSlideCone = Math.cos(slideConeRad);

  const absDotA = Math.abs(dot(uDrag, wA));
  const absDotB = Math.abs(dot(uDrag, wB));
  if (absDotA >= cosSlideCone || absDotB >= cosSlideCone) {
    const alongA = absDotA >= absDotB;
    const host = alongA ? infoA : infoB;
    const target = alongA ? infoB : infoA;
    const hostW = host.inward;
    const sign = dot(uDrag, hostW) >= 0 ? 1 : -1;
    const slideAxis = scale(hostW, sign);
    const hostReach = alongA ? reachA : reachB;
    let maxSafe = sign > 0 ? hostReach : outwardBound;
    // If target is a cylinder and we slide radially inward toward its axis, cap by its radius.
    if (target.geo.kind === 'cylinder' && Math.abs(dot(slideAxis, target.geo.a)) < 0.3) {
      const radialToAxis = sub(target.geo.c, midpoint);
      const radialPerp = sub(radialToAxis, scale(target.geo.a, dot(radialToAxis, target.geo.a)));
      if (len(radialPerp) > 1e-9 && dot(slideAxis, unit(radialPerp)) > 0.5) {
        maxSafe = Math.min(maxSafe, target.geo.r * 0.95);
      }
    }
    maxSafe = Math.min(maxSafe, coneApexPinchLimit(target.face.id, slideAxis, midpoint, idx));
    return {
      intent: 'slide-face',
      targetFace: target.name,
      hostFace: host.name,
      adjacentFaces,
      slideAxis,
      maxSafeDistance: Math.max(1e-4, maxSafe),
      dihedralDeg,
      convexity,
      midpoint,
      edgeTangent,
    };
  }

  const bSum = add(wA, wB);
  const inwardBisector = len(bSum) > 1e-9 ? unit(bSum) : unit(add(infoA.normal, infoB.normal));

  // On non-orthogonal edges (e.g. conical frustum rim or drafted prism), dragging straight along a planar face's
  // outward normal slides that planar face axially along the adjacent sloped/conical wall.
  if (Math.abs(dot(infoA.normal, infoB.normal)) > 0.05) {
    const cosNormalCone = Math.cos((12 * Math.PI) / 180);
    const bisectorAlign = Math.abs(dot(uDrag, inwardBisector));
    const planarCandidates = ([
      { target: infoA, host: infoB, hostReach: reachB },
      { target: infoB, host: infoA, hostReach: reachA },
    ] as const).filter(c => c.target.geo.kind === 'plane');
    let bestNormalMatch: (typeof planarCandidates)[number] | null = null;
    let bestNormalDot = cosNormalCone;
    for (const cand of planarCandidates) {
      const nd = Math.abs(dot(uDrag, cand.target.normal));
      if (nd >= bestNormalDot && nd > bisectorAlign + 1e-3) {
        bestNormalDot = nd;
        bestNormalMatch = cand;
      }
    }
    if (bestNormalMatch) {
      const sign = dot(uDrag, bestNormalMatch.target.normal) >= 0 ? 1 : -1;
      const slideAxis = scale(bestNormalMatch.target.normal, sign);
      const inwardAlongHost = dot(slideAxis, bestNormalMatch.host.inward) > 0;
      let maxSafe = inwardAlongHost
        ? bestNormalMatch.hostReach / Math.max(0.1, dot(slideAxis, bestNormalMatch.host.inward))
        : outwardBound;
      maxSafe = Math.min(maxSafe, coneApexPinchLimit(bestNormalMatch.target.face.id, slideAxis, midpoint, idx));
      return {
        intent: 'slide-face',
        targetFace: bestNormalMatch.target.name,
        hostFace: bestNormalMatch.host.name,
        adjacentFaces,
        slideAxis,
        maxSafeDistance: Math.max(1e-4, maxSafe),
        dihedralDeg,
        convexity,
        midpoint,
        edgeTangent,
      };
    }
  }

  // Solve uDrag = alpha * wA + beta * wB in the cross-section plane.
  const gAB = dot(wA, wB);
  const det = 1 - gAB * gAB;
  const rA = dot(uDrag, wA);
  const rB = dot(uDrag, wB);
  const alpha = det > 1e-12 ? (rA - gAB * rB) / det : rA;
  const beta = det > 1e-12 ? (rB - gAB * rA) / det : rB;

  const minLeg = Math.min(reachA, reachB);

  // Inward bisector quadrant (alpha > 0 && beta > 0) -> fillet (or chamfer when preferChamfer is set).
  if (alpha > 0 && beta > 0) {
    const intent: EdgeDragIntent = options.preferChamfer ? 'chamfer' : 'fillet';
    const halfInteriorRad = (Math.min(dihedralDeg, 360 - dihedralDeg) * Math.PI) / 360;
    let maxSafe = intent === 'fillet' ? minLeg * Math.tan(halfInteriorRad) : minLeg;
    for (const info of [infoA, infoB]) {
      if (info.geo.kind === 'cylinder') {
        maxSafe = Math.min(maxSafe, info.geo.r * 0.95);
      } else if (info.cone) {
        const rHere = info.cone.slope * Math.max(0, dot(sub(midpoint, info.cone.apex), info.cone.a));
        if (rHere > 1e-4) maxSafe = Math.min(maxSafe, rHere * 0.95);
      }
    }
    return {
      intent,
      targetFace: null,
      hostFace: null,
      adjacentFaces,
      slideAxis: inwardBisector,
      maxSafeDistance: Math.max(1e-4, maxSafe),
      dihedralDeg,
      convexity,
      midpoint,
      edgeTangent,
    };
  }

  // Outward/bevel bisector quadrant (alpha < 0 && beta < 0) -> chamfer.
  if (alpha < 0 && beta < 0) {
    return {
      intent: 'chamfer',
      targetFace: null,
      hostFace: null,
      adjacentFaces,
      slideAxis: scale(inwardBisector, -1),
      maxSafeDistance: Math.max(1e-4, minLeg),
      dihedralDeg,
      convexity,
      midpoint,
      edgeTangent,
    };
  }

  // Cross-quadrants (alpha * beta < 0): oblique drag pivoting/tilting one adjacent face.
  const aPlanar = infoA.geo.kind === 'plane';
  const bPlanar = infoB.geo.kind === 'plane';
  let target: IncidentEdgeFaceInfo;
  if (aPlanar !== bPlanar) {
    target = aPlanar ? infoA : infoB;
  } else {
    const nScoreA = Math.abs(dot(uDrag, infoA.normal));
    const nScoreB = Math.abs(dot(uDrag, infoB.normal));
    if (Math.abs(nScoreA - nScoreB) > 1e-6) {
      target = nScoreA >= nScoreB ? infoA : infoB;
    } else {
      target = infoA.name <= infoB.name ? infoA : infoB;
    }
  }
  const maxSafe = Math.min(reachA, reachB, coneApexPinchLimit(target.face.id, uDrag, midpoint, idx));
  return {
    intent: 'tilt-face',
    targetFace: target.name,
    hostFace: null,
    adjacentFaces,
    slideAxis: uDrag,
    maxSafeDistance: Math.max(1e-4, maxSafe),
    dihedralDeg,
    convexity,
    midpoint,
    edgeTangent,
  };
}

function expandEdgeSelection(
  brep: Brep,
  seedEdges: readonly BrepEdge[],
  propagation: EdgeSelectionPropagation,
  idx: BrepAdjacencyIndex,
  hints: { readonly targetFace?: string; readonly directionHint?: Point },
): readonly BrepEdge[] {
  if (propagation === 'none') return seedEdges;

  if (propagation === 'face-loop') {
    const seedIds = new Set(seedEdges.map(e => e.id));
    // Collect loops containing at least one seed edge.
    interface CandidateLoop {
      readonly face: BrepFace;
      readonly loop: BrepLoop;
      readonly matchCount: number;
      readonly normalAlign: number;
      readonly perimeter: number;
    }
    const candidates: CandidateLoop[] = [];
    const targetFaceIds = hints.targetFace ? resolveFaceSelection(brep, [hints.targetFace], false, idx) : null;
    const hintUnit = hints.directionHint && len(hints.directionHint) > 1e-12 ? unit(hints.directionHint) : null;

    for (const f of brep.faces) {
      if (targetFaceIds && !targetFaceIds.has(f.id)) continue;
      const g = idx.faceGeo.get(f.id);
      const normalAlign = hintUnit && g?.kind === 'plane' ? Math.abs(dot(hintUnit, g.n)) : 0;
      for (const lid of f.loops) {
        const lp = idx.loopById.get(lid);
        if (!lp) continue;
        let matchCount = 0;
        let perimeter = 0;
        for (const cid of lp.coedges) {
          const co = idx.coedgeById.get(cid);
          if (!co) continue;
          const ed = idx.edgeById.get(co.edge);
          if (!ed) continue;
          if (seedIds.has(ed.id)) matchCount++;
          const [t0, t1] = curveDomain(ed.curve);
          perimeter += len(sub(evaluateCurve(ed.curve, t1), evaluateCurve(ed.curve, t0)));
        }
        if (matchCount > 0) {
          candidates.push({ face: f, loop: lp, matchCount, normalAlign, perimeter });
        }
      }
    }
    if (!candidates.length) return seedEdges;
    candidates.sort((a, b) => {
      if (b.matchCount !== a.matchCount) return b.matchCount - a.matchCount;
      if (Math.abs(b.normalAlign - a.normalAlign) > 1e-4) return b.normalAlign - a.normalAlign;
      const aPlanar = idx.faceGeo.get(a.face.id)?.kind === 'plane' ? 1 : 0;
      const bPlanar = idx.faceGeo.get(b.face.id)?.kind === 'plane' ? 1 : 0;
      if (bPlanar !== aPlanar) return bPlanar - aPlanar;
      return a.perimeter - b.perimeter;
    });
    const bestLoop = candidates[0].loop;
    const result: BrepEdge[] = [];
    const seen = new Set<string>();
    for (const cid of bestLoop.coedges) {
      const co = idx.coedgeById.get(cid);
      if (!co) continue;
      const ed = idx.edgeById.get(co.edge);
      if (ed && !seen.has(ed.id)) {
        seen.add(ed.id);
        result.push(ed);
      }
    }
    return result.length > 0 ? result : seedEdges;
  }

  // propagation === 'tangent-chain'
  const vertexEdges = new Map<string, BrepEdge[]>();
  const edgeFaceSet = new Map<string, Set<string>>();
  for (const e of brep.edges) {
    for (const vid of e.vertices) {
      let list = vertexEdges.get(vid);
      if (!list) { list = []; vertexEdges.set(vid, list); }
      if (!list.includes(e)) list.push(e);
    }
    const fSet = new Set<string>();
    for (const co of idx.edgeCoedges.get(e.id) ?? []) {
      const lp = idx.loopById.get(co.loop);
      if (lp) fSet.add(lp.face);
    }
    edgeFaceSet.set(e.id, fSet);
  }

  const visited = new Set<string>(seedEdges.map(e => e.id));
  const ordered: BrepEdge[] = [...seedEdges];
  const queue: BrepEdge[] = [...seedEdges];

  while (queue.length > 0) {
    const cur = queue.shift()!;
    const curFaces = edgeFaceSet.get(cur.id) ?? new Set<string>();
    for (const vid of cur.vertices) {
      const tCurOut = edgeEndpointTangentOutward(cur, vid);
      if (!tCurOut) continue;
      // Incoming tangent into `vid` along `cur` is `-tCurOut`.
      const tCurIn = scale(tCurOut, -1);
      for (const nb of vertexEdges.get(vid) ?? []) {
        if (visited.has(nb.id)) continue;
        const nbFaces = edgeFaceSet.get(nb.id) ?? new Set<string>();
        let sharesFace = false;
        for (const fid of curFaces) {
          if (nbFaces.has(fid)) { sharesFace = true; break; }
        }
        if (!sharesFace) continue;
        const tNbOut = edgeEndpointTangentOutward(nb, vid);
        if (!tNbOut) continue;
        if (dot(tCurIn, tNbOut) >= TANGENT_CHAIN_COS_MIN) {
          visited.add(nb.id);
          ordered.push(nb);
          queue.push(nb);
        }
      }
    }
  }
  return ordered;
}

function expandCoplanarAndCoaxialSiblings(brep: Brep, faceIds: ReadonlySet<string>, idx: BrepAdjacencyIndex): Set<string> {
  const expanded = new Set<string>(faceIds);
  const planeTol = Math.max(1e-4, 10 * idx.tol);
  const queue = [...faceIds];
  while (queue.length > 0) {
    const fid = queue.shift()!;
    const f = idx.faceById.get(fid);
    if (!f) continue;
    const g = idx.faceGeo.get(fid);
    if (g?.kind === 'plane') {
      for (const nbId of idx.faceNeighbors.get(fid) ?? []) {
        if (expanded.has(nbId)) continue;
        const ng = idx.faceGeo.get(nbId);
        if (ng?.kind === 'plane' && dot(g.n, ng.n) > 0.99999 && Math.abs(dot(g.n, sub(ng.o, g.o))) <= planeTol) {
          expanded.add(nbId);
          queue.push(nbId);
        }
      }
    } else if (g?.kind === 'cylinder') {
      for (const other of brep.faces) {
        if (expanded.has(other.id)) continue;
        const og = idx.faceGeo.get(other.id);
        if (og?.kind === 'cylinder' && sameCylinderCarrier(g, og, idx.tol)) {
          expanded.add(other.id);
          queue.push(other.id);
        }
      }
    } else if (g?.kind === 'other') {
      const cn = readDirectConeGeometry(f, idx.scaleMM);
      if (cn) {
        for (const other of brep.faces) {
          if (expanded.has(other.id)) continue;
          const og = idx.faceGeo.get(other.id);
          if (og?.kind === 'other') {
            const ocn = readDirectConeGeometry(other, idx.scaleMM);
            if (ocn && sameConeCarrier(cn, ocn, idx.tol)) {
              expanded.add(other.id);
              queue.push(other.id);
            }
          }
        }
      }
    }
  }
  return expanded;
}

function executeFaceMoveForEdges(
  brep: Brep,
  faceSpec: DirectMoveFaceSpec,
  resolvedEdgeNames: readonly string[],
  autoReblend: boolean,
  autoReblendOptions: DirectAutoReblendOptions | undefined,
  id: string,
): DirectMoveEdgeResult {
  if (autoReblend) {
    const res = directMoveFacesWithAutoReblend(brep, faceSpec, { ...autoReblendOptions, id });
    return {
      brep: res.brep,
      operation: 'move-edge-auto-reblend',
      resolvedEdgeNames,
      movedFaceNames: [...faceSpec.faces],
      volumeBeforeMM3: res.volumeBeforeMM3,
      volumeAfterMM3: res.volumeAfterMM3,
      volumeDeltaMM3: res.volumeDeltaMM3,
      check: res.check,
      unblendedBlends: res.unblendedBlends,
      reblendedEdgeNames: res.reblendedEdgeNames,
      restoredContinuities: res.restoredContinuities,
    };
  }

  const moved = directMoveFaces(brep, faceSpec, id);
  const tagged = attachOperationLineage(moved.brep, [brep], id, 'move-edge');
  return {
    brep: tagged,
    operation: 'move-edge',
    resolvedEdgeNames,
    movedFaceNames: moved.modifiedFaceNames,
    volumeBeforeMM3: moved.volumeBeforeMM3,
    volumeAfterMM3: moved.volumeAfterMM3,
    volumeDeltaMM3: moved.volumeDeltaMM3,
    check: moved.check,
  };
}

/**
 * Exact B-Rep direct edge manipulation translating, sliding, tilting, filleting, or chamfering
 * single edges, tangent chains, or multi-edge loops via `directMoveFaces` / `transformFaceBrep`
 * (supporting planar, cylindrical, and conical adjacent faces plus optional auto-reblend).
 */
export function directMoveEdges(
  brep: Brep,
  spec: DirectMoveEdgeSpec,
  id = 'direct_move_edge',
): DirectMoveEdgeResult {
  if (!Array.isArray(spec.edges) || spec.edges.length === 0) {
    throw new BrepError('INPUT', 'SELECTION: [DIRECT_EDGE_INPUT] directMoveEdges requires at least one edge name');
  }
  const working = ensureNamedFacesAndEdges(brep);
  const idx = buildAdjacencyIndex(working);
  const volBefore = safeVolume(working);

  // Resolve unique seed edges preserving caller order.
  const seedEdges: BrepEdge[] = [];
  const seenSeed = new Set<string>();
  for (const name of spec.edges) {
    const ed = resolveEdgeByName(working, name);
    if (!seenSeed.has(ed.id)) {
      seenSeed.add(ed.id);
      seedEdges.push(ed);
    }
  }

  const propagation: EdgeSelectionPropagation = spec.propagation ?? 'none';
  const directionHint: Point | undefined = spec.mode === 'translate'
    ? spec.offset
    : spec.mode === 'slide'
      ? spec.along
      : undefined;
  const targetFaceHint = spec.mode === 'translate' || spec.mode === 'slide' || spec.mode === 'tilt'
    ? spec.targetFace
    : undefined;

  const resolvedEdges = expandEdgeSelection(working, seedEdges, propagation, idx, {
    targetFace: targetFaceHint,
    directionHint,
  });
  const resolvedEdgeNames = resolvedEdges.map(stableEdgeName);

  // Modes 'fillet' and 'chamfer': delegate cleanly to exact B-Rep edge finisher.
  if (spec.mode === 'fillet' || spec.mode === 'chamfer') {
    const size = spec.mode === 'fillet' ? spec.radiusMM : spec.distanceMM;
    if (!Number.isFinite(size) || !(size > 0)) {
      throw new BrepError('INPUT', `PARAMETER: [DIRECT_EDGE_INPUT] ${spec.mode} size must be a finite positive number`);
    }
    const opts = spec.mode === 'fillet'
      ? (spec.shape ? { shape: { kind: 'g2' as const, tension: spec.shape.tension ?? 0.5 } } : {})
      : (spec.distance2MM !== undefined ? { distance2: spec.distance2MM } : {});
    const out = attachOperationLineage(
      finishBrepEdges(working, resolvedEdgeNames, size, spec.mode, id, opts),
      [brep],
      id,
      spec.mode === 'fillet' ? 'edge-fillet' : 'edge-chamfer',
    );
    const check = checkDirectPlanarTrim(out);
    const volAfter = safeVolume(out);
    const affectedFaces = new Set<string>();
    for (const ed of resolvedEdges) {
      for (const co of idx.edgeCoedges.get(ed.id) ?? []) {
        const lp = idx.loopById.get(co.loop);
        if (lp) affectedFaces.add(stableFaceName(idx.faceById.get(lp.face)!));
      }
    }
    return {
      brep: out,
      operation: spec.mode === 'fillet' ? 'edge-fillet' : 'edge-chamfer',
      resolvedEdgeNames,
      movedFaceNames: [...affectedFaces],
      volumeBeforeMM3: volBefore,
      volumeAfterMM3: volAfter,
      volumeDeltaMM3: volAfter - volBefore,
      check,
    };
  }

  // Mode 'slide': resolve host face & opposing target face and translate target face (or radially resize cylinder).
  if (spec.mode === 'slide') {
    if (!Number.isFinite(spec.distanceMM) || spec.distanceMM === 0) {
      throw new BrepError('INPUT', 'PARAMETER: [DIRECT_EDGE_INPUT] slide distanceMM must be a finite nonzero number');
    }
    const primary = resolvedEdges[0];
    const { point: mid, tangent: tang } = sampleEdgePointAndTangent(primary, 0.5);
    const [infoA, infoB] = incidentFacesOnEdge(primary, mid, tang, idx);

    let host: IncidentEdgeFaceInfo;
    let target: IncidentEdgeFaceInfo;
    let slideAxis: Point;

    if (spec.targetFace) {
      const targetIds = resolveFaceSelection(working, [spec.targetFace], true, idx);
      if (targetIds.has(infoA.face.id) && !targetIds.has(infoB.face.id)) {
        target = infoA;
        host = infoB;
      } else if (targetIds.has(infoB.face.id) && !targetIds.has(infoA.face.id)) {
        target = infoB;
        host = infoA;
      } else {
        throw new BrepError('INPUT', `SELECTION: [DIRECT_EDGE_INPUT] targetFace "${spec.targetFace}" is not uniquely incident to edge "${resolvedEdgeNames[0]}"`);
      }
      const sign = spec.along && len(spec.along) > 1e-12 && dot(spec.along, host.inward) < 0 ? -1 : 1;
      slideAxis = scale(host.inward, sign);
    } else if (spec.along && len(spec.along) > 1e-12) {
      const alongUnit = unit(spec.along);
      const aScore = Math.abs(dot(alongUnit, infoA.inward));
      const bScore = Math.abs(dot(alongUnit, infoB.inward));
      host = aScore >= bScore ? infoA : infoB;
      target = aScore >= bScore ? infoB : infoA;
      const sign = dot(alongUnit, host.inward) >= 0 ? 1 : -1;
      slideAxis = scale(host.inward, sign);
    } else {
      // Default: slide the first movable adjacent face along the other host face's inward direction.
      host = infoA.geo.kind === 'plane' ? infoA : infoB;
      target = host === infoA ? infoB : infoA;
      slideAxis = host.inward;
    }

    const offset = scale(slideAxis, spec.distanceMM);
    // If sliding a cylindrical wall radially along its planar cap, route to exact radial resize.
    if (target.geo.kind === 'cylinder' && Math.abs(dot(slideAxis, target.geo.a)) < 0.3 && resolvedEdges.length === 1) {
      const radVec = sub(mid, target.geo.c);
      const radPerp = sub(radVec, scale(target.geo.a, dot(radVec, target.geo.a)));
      if (len(radPerp) > 1e-9) {
        const dr = dot(offset, unit(radPerp));
        const newR = target.geo.r + dr;
        const resized = resizeCylindricalFeature(working, [target.name], newR, id);
        return {
          brep: attachOperationLineage(resized.brep, [brep], id, 'move-edge'),
          operation: 'move-edge',
          resolvedEdgeNames,
          movedFaceNames: resized.modifiedFaceNames,
          volumeBeforeMM3: resized.volumeBeforeMM3,
          volumeAfterMM3: resized.volumeAfterMM3,
          volumeDeltaMM3: resized.volumeDeltaMM3,
          check: resized.check,
        };
      }
    }

    // Collect all faces across the resolved edge chain that move with `target` (e.g. tangent chain walls).
    const faceIdsToMove = new Set<string>([target.face.id]);
    const hostPlane = host.geo.kind === 'plane' ? host.geo : null;
    for (const ed of resolvedEdges) {
      for (const co of idx.edgeCoedges.get(ed.id) ?? []) {
        const lp = idx.loopById.get(co.loop);
        if (!lp || lp.face === host.face.id) continue;
        const g = idx.faceGeo.get(lp.face);
        if (hostPlane && g?.kind === 'plane' && Math.abs(dot(offset, g.n)) <= 1e-7 * len(offset)) continue;
        if (g?.kind === 'cylinder' && len(cross(offset, g.a)) <= 1e-7 * len(offset)) continue;
        faceIdsToMove.add(lp.face);
      }
    }
    const expanded = expandCoplanarAndCoaxialSiblings(working, faceIdsToMove, idx);
    const movedFaceNames = [...expanded].map(fid => stableFaceName(idx.faceById.get(fid)!));
    return executeFaceMoveForEdges(
      working,
      { faces: movedFaceNames, mode: 'translate', offset, expandCoaxial: true },
      resolvedEdgeNames,
      spec.autoReblend ?? false,
      spec.autoReblendOptions,
      id,
    );
  }

  // Mode 'tilt': rotate the target planar face about the hinge axis (defaulting to its far opposing boundary).
  if (spec.mode === 'tilt') {
    if (!Number.isFinite(spec.angleDeg) || spec.angleDeg === 0) {
      throw new BrepError('INPUT', 'PARAMETER: [DIRECT_EDGE_INPUT] tilt angleDeg must be a finite nonzero number');
    }
    const primary = resolvedEdges[0];
    const { point: mid, tangent: tang } = sampleEdgePointAndTangent(primary, 0.5);
    const [infoA, infoB] = incidentFacesOnEdge(primary, mid, tang, idx);

    let target: IncidentEdgeFaceInfo;
    if (spec.targetFace) {
      const targetIds = resolveFaceSelection(working, [spec.targetFace], false, idx);
      if (targetIds.has(infoA.face.id)) target = infoA;
      else if (targetIds.has(infoB.face.id)) target = infoB;
      else {
        throw new BrepError('INPUT', `SELECTION: [DIRECT_EDGE_INPUT] targetFace "${spec.targetFace}" is not incident to edge "${resolvedEdgeNames[0]}"`);
      }
    } else if (infoA.geo.kind === 'plane') {
      target = infoA;
    } else if (infoB.geo.kind === 'plane') {
      target = infoB;
    } else {
      throw new BrepError('GEOMETRY', 'CAPABILITY: [DIRECT_EDGE_UNSUPPORTED] tilt requires an incident planar face');
    }

    if (target.geo.kind !== 'plane') {
      throw new BrepError('GEOMETRY', `CAPABILITY: [DIRECT_EDGE_UNSUPPORTED] tilt targetFace "${target.name}" must be planar`);
    }

    // Hinge axis: oriented so positive angleDeg raises the dragged edge along target.normal.
    const defaultAxisRaw = cross(target.normal, target.inward);
    const axis = spec.axis
      ? unit(spec.axis)
      : (len(defaultAxisRaw) > 1e-9 ? unit(defaultAxisRaw) : tang);

    // Hinge pivot: farthest point on targetFace in direction `target.inward` from `mid` (opposite edge).
    let pivot: Point;
    if (spec.pivot) {
      pivot = spec.pivot;
    } else {
      let bestPt: Point = mid;
      let bestProj = -Infinity;
      for (const ed of idx.faceEdges.get(target.face.id) ?? []) {
        const [t0, t1] = curveDomain(ed.curve);
        const steps = ed.curve.degree === 1 && ed.curve.controlPoints.length === 2 ? 2 : 8;
        for (let s = 0; s <= steps; s++) {
          const pt = evaluateCurve(ed.curve, t0 + ((t1 - t0) * s) / steps);
          const proj = dot(sub(pt, mid), target.inward);
          if (proj > bestProj) {
            bestProj = proj;
            bestPt = pt;
          }
        }
      }
      // If `target` is a circular cap (closed rim edge), pivot across the cap center along axis.
      if (resolvedEdges.length === 1 && primary.vertices[0] === primary.vertices[1]) {
        pivot = add(mid, scale(target.inward, 0.5 * Math.max(0, bestProj)));
      } else {
        pivot = bestPt;
      }
    }

    const tiltExpanded = expandCoplanarAndCoaxialSiblings(working, new Set([target.face.id]), idx);
    const tiltFaceNames = [...tiltExpanded].map(fid => stableFaceName(idx.faceById.get(fid)!));
    return executeFaceMoveForEdges(
      working,
      {
        faces: tiltFaceNames,
        mode: 'rotate',
        pivot,
        axis,
        angleDeg: spec.angleDeg,
        expandCoaxial: false,
      },
      resolvedEdgeNames,
      spec.autoReblend ?? false,
      spec.autoReblendOptions,
      id,
    );
  }

  // Mode 'translate': infer all incident faces with nonzero motion along `offset` (or use explicit `targetFace`).
  const offset = spec.offset;
  if (!Array.isArray(offset) || offset.length !== 3 || offset.some(v => !Number.isFinite(v))) {
    throw new BrepError('INPUT', 'PARAMETER: [DIRECT_EDGE_INPUT] translate offset must be a finite 3D vector [dx, dy, dz]');
  }
  const offsetLen = len(offset);
  if (!(offsetLen > 1e-12)) {
    throw new BrepError('INPUT', 'PARAMETER: [DIRECT_EDGE_INPUT] translate offset must be nonzero');
  }

  let faceIdsToMove: Set<string>;
  if (spec.targetFace) {
    faceIdsToMove = resolveFaceSelection(working, [spec.targetFace], true, idx);
  } else {
    const incidentIds = new Set<string>();
    for (const ed of resolvedEdges) {
      for (const co of idx.edgeCoedges.get(ed.id) ?? []) {
        const lp = idx.loopById.get(co.loop);
        if (lp) incidentIds.add(lp.face);
      }
    }

    const movingPlanes = new Set<string>();
    const movingCyls = new Set<string>();
    const axialCones = new Set<string>();
    const transverseCones = new Set<string>();

    for (const fid of incidentIds) {
      const face = idx.faceById.get(fid)!;
      const g = idx.faceGeo.get(fid) ?? { kind: 'other' };
      if (g.kind === 'plane') {
        if (Math.abs(dot(offset, g.n)) > 1e-7 * offsetLen) {
          movingPlanes.add(fid);
        }
      } else if (g.kind === 'cylinder') {
        if (len(cross(offset, g.a)) > 1e-7 * offsetLen) {
          movingCyls.add(fid);
        }
      } else {
        const cn = readDirectConeGeometry(face, idx.scaleMM);
        if (cn) {
          if (len(cross(offset, cn.a)) > 1e-7 * offsetLen) {
            transverseCones.add(fid);
          } else {
            axialCones.add(fid);
          }
        }
      }
    }

    faceIdsToMove = new Set<string>([...movingPlanes, ...movingCyls, ...transverseCones]);
    if (faceIdsToMove.size === 0 && axialCones.size > 0) {
      for (const fid of axialCones) faceIdsToMove.add(fid);
    }
  }

  if (faceIdsToMove.size === 0) {
    throw new BrepError(
      'INPUT',
      'PARAMETER: [DIRECT_EDGE_PARALLEL] translate offset is parallel to all faces incident to the selected edge(s)',
    );
  }

  const expandedIds = expandCoplanarAndCoaxialSiblings(working, faceIdsToMove, idx);
  const movedFaceNames = [...expandedIds].map(fid => stableFaceName(idx.faceById.get(fid)!));

  return executeFaceMoveForEdges(
    working,
    { faces: movedFaceNames, mode: 'translate', offset, expandCoaxial: true },
    resolvedEdgeNames,
    spec.autoReblend ?? false,
    spec.autoReblendOptions,
    id,
  );
}
