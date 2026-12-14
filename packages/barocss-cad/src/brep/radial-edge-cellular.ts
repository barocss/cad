// Non-Manifold & Cellular B-Rep Topology — Weiler Radial-Edge Data Structure (#3500):
// - Allows any edge to own a circularly ordered ring of 0, 1, 2, or 3+ face-uses (coedges)
//   while preserving O(1) manifold fast-paths for standard 2-face solid edges.
// - Extracts & classifies 3D volumetric cells separated by internal shared faces or internal
//   baffles, with explicit material/domain IDs.
// - Supports non-manifold multi-body arrangements and conformal multi-domain FEA / CFD mesh export
//   with shared nodes across every internal interface and non-manifold radial edge.

import { curveDomain, evaluateCurve, evaluateSurface, surfaceDomain } from '../core/math.js';
import { SpatialVertexIndex27 } from '../core/spatial-vertex-welder.js';
import { add, cross, dist, dot, len, scale, sub } from '../core/vec3.js';
import { BrepError, type Brep } from './brep-core.js';
import type { Curve, Point, Surface } from '../types.js';

export type RadialEdgeKind = 'wire' | 'boundary' | 'manifold' | 'non-manifold';
export type RadialFaceSide = 'front' | 'back';
export type CellularRegionKind = 'interior' | 'void' | 'exterior' | 'sheet';

export interface RadialVertex {
  readonly id: string;
  readonly point: Point;
  readonly incidentEdgeIds: readonly string[];
}

export interface RadialEdgeUse {
  readonly id: string;
  readonly edgeId: string;
  readonly faceId: string;
  readonly sense: 'forward' | 'reversed';
  /** Dihedral angle (radians in [0, 2*pi)) around edge tangent in circular radial order. */
  readonly radialAngleRad: number;
  /** 0-based position in the edge's circular radial ring. */
  readonly radialIndex: number;
  /** Next edge-use CCW around the edge. */
  readonly radialNextId: string;
  /** Previous edge-use CW around the edge. */
  readonly radialPrevId: string;
}

export interface RadialEdge {
  readonly id: string;
  readonly curve: Curve;
  readonly vertices: readonly [string, string];
  readonly kind: RadialEdgeKind;
  /** O(1) fast-path flag: true iff the edge has exactly 2 incident face-uses. */
  readonly isManifold: boolean;
  /** O(1) fast-path mate pointers for standard 2-face solid edges (null if non-manifold/boundary/wire). */
  readonly manifoldMateIds: readonly [string, string] | null;
  /** Circularly ordered (CCW around edge tangent) edge-use IDs. */
  readonly radialUseIds: readonly string[];
  readonly tangentAtMidpoint: Point;
}

export interface RadialFaceUse {
  readonly id: string;
  readonly faceId: string;
  readonly side: RadialFaceSide;
  /** Oriented outward normal of this face-use (+N for front, -N for back). */
  readonly sampleNormal: Point;
  /** Assigned cellular region ID (populated after region classification). */
  readonly cellId: string | null;
}

export interface RadialFace {
  readonly id: string;
  readonly name?: string;
  readonly surface: Surface;
  readonly outerEdgeUses: readonly { readonly edgeId: string; readonly sense: 'forward' | 'reversed' }[];
  readonly frontUseId: string;
  readonly backUseId: string;
  readonly areaMM2: number;
  readonly centroid: Point;
  readonly normalAtCentroid: Point;
  readonly isInternalShared: boolean;
  readonly isBaffle: boolean;
  readonly sourceBodyId?: string;
}

export interface CellularRegion {
  readonly id: string;
  readonly kind: CellularRegionKind;
  readonly domainId: string;
  readonly materialId: string;
  readonly faceUseIds: readonly string[];
  readonly boundingFaceIds: readonly string[];
  readonly signedVolumeMM3: number;
  readonly centroid: Point;
}

export interface RadialEdgeComplex {
  readonly id: string;
  readonly tolerance: number;
  readonly vertices: readonly RadialVertex[];
  readonly edges: readonly RadialEdge[];
  readonly edgeUses: readonly RadialEdgeUse[];
  readonly faces: readonly RadialFace[];
  readonly faceUses: readonly RadialFaceUse[];
  readonly cells: readonly CellularRegion[];
  readonly nonManifoldEdgeIds: readonly string[];
  readonly manifoldEdgeIds: readonly string[];
  readonly boundaryEdgeIds: readonly string[];
  readonly sharedInternalFaceIds: readonly string[];
  readonly baffleFaceIds: readonly string[];
}

export interface RadialFacePolygonInput {
  readonly id: string;
  readonly name?: string;
  readonly vertices: readonly Point[];
  readonly sourceBodyId?: string;
}

export interface BuildRadialEdgeComplexOptions {
  readonly id?: string;
  /** Optional array of existing B-Rep solids/sheets to merge into a single non-manifold complex. */
  readonly breps?: readonly Brep[];
  /** Optional explicit planar/polygonal faces (e.g. baffles, T-junction fins, cellular walls). */
  readonly polygonFaces?: readonly RadialFacePolygonInput[];
  /** Vertex & edge welding tolerance in mm (default: 1e-4). */
  readonly tolerance?: number;
  /** Optional default material ID assigned to interior volumetric cells (default: 'default'). */
  readonly defaultMaterialId?: string;
}

export interface CellMaterialAssignment {
  /** Match by cell ID, or by a 3D probe point lying inside the cell. */
  readonly cellId?: string;
  readonly probePoint?: Point;
  readonly domainId?: string;
  readonly materialId: string;
}

export interface ConformalCellularTriangle {
  readonly vertices: readonly [number, number, number];
  readonly faceId: string;
  readonly frontCellId: string | null;
  readonly backCellId: string | null;
  readonly frontDomainId: string | null;
  readonly backDomainId: string | null;
  readonly frontMaterialId: string | null;
  readonly backMaterialId: string | null;
  readonly isInternalInterface: boolean;
  readonly isBaffle: boolean;
}

export interface ConformalDomainSummary {
  readonly cellId: string;
  readonly domainId: string;
  readonly materialId: string;
  readonly kind: CellularRegionKind;
  readonly triangleCount: number;
  readonly surfaceAreaMM2: number;
  readonly signedVolumeMM3: number;
}

export interface ConformalCellularMeshResult {
  readonly nodes: readonly Point[];
  readonly triangles: readonly ConformalCellularTriangle[];
  readonly domainSummaries: readonly ConformalDomainSummary[];
  readonly nonManifoldEdgeCount: number;
  readonly conformalInterfaceTriangleCount: number;
  readonly baffleTriangleCount: number;
  /** Guaranteed 0 for shared-node conformal interfaces. */
  readonly maxInterfaceGapMM: number;
}

export interface RadialEdgeVerificationReport {
  readonly valid: boolean;
  readonly issues: readonly string[];
  readonly vertexCount: number;
  readonly edgeCount: number;
  readonly manifoldEdgeCount: number;
  readonly nonManifoldEdgeCount: number;
  readonly boundaryEdgeCount: number;
  readonly faceCount: number;
  readonly cellCount: number;
}

interface ReRawFaceSpec {
  readonly id: string;
  readonly name?: string;
  readonly surface: Surface;
  readonly boundaryCurves: readonly { readonly curve: Curve; readonly sense: 'forward' | 'reversed' }[];
  readonly sourceBodyId?: string;
}

interface ReTempEdge {
  readonly id: string;
  readonly curve: Curve;
  readonly vertices: readonly [string, string];
  readonly tangentAtMidpoint: Point;
  readonly midpoint: Point;
}

function reInputError(detail: string): BrepError {
  return new BrepError('INPUT', `[INVALID_INPUT] Radial-edge cellular topology: ${detail}`);
}

function reUnitSafe(v: Point, fallback: Point = [0, 0, 1]): Point {
  const m = len(v);
  if (!Number.isFinite(m) || m <= 1e-12) return fallback;
  return [v[0] / m, v[1] / m, v[2] / m];
}

function reOrthoBasis(axis: Point): readonly [Point, Point] {
  const t = reUnitSafe(axis, [1, 0, 0]);
  const ref: Point = Math.abs(t[0]) < 0.85 ? [1, 0, 0] : [0, 1, 0];
  const u = reUnitSafe(cross(t, ref), [0, 1, 0]);
  const v = reUnitSafe(cross(t, u), [0, 0, 1]);
  return [u, v];
}

function reMakeLineCurve(id: string, a: Point, b: Point): Curve {
  return {
    kind: 'curve',
    id,
    degree: 1,
    knots: [0, 0, 1, 1],
    controlPoints: [
      [a[0], a[1], a[2]],
      [b[0], b[1], b[2]],
    ],
    weights: [1, 1],
  };
}

function reMakePlanarSurfaceFromPolygon(id: string, pts: readonly Point[]): Surface {
  const p0 = pts[0];
  const e1 = sub(pts[1], p0);
  let normal: Point = [0, 0, 1];
  for (let i = 2; i < pts.length; i++) {
    const c = cross(e1, sub(pts[i], p0));
    if (len(c) > 1e-9) {
      normal = reUnitSafe(c);
      break;
    }
  }
  const uAxis = reUnitSafe(e1, [1, 0, 0]);
  const vAxis = reUnitSafe(cross(normal, uAxis), [0, 1, 0]);

  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  for (let i = 0; i < pts.length; i++) {
    const rel = sub(pts[i], p0);
    const u = dot(rel, uAxis);
    const v = dot(rel, vAxis);
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
  }
  const corner = (u: number, v: number): Point =>
    add(add(p0, scale(uAxis, u)), scale(vAxis, v));

  return {
    kind: 'surface',
    id,
    degreeU: 1,
    degreeV: 1,
    knotsU: [0, 0, 1, 1],
    knotsV: [0, 0, 1, 1],
    controlPoints: [
      [corner(minU, minV), corner(minU, maxV)],
      [corner(maxU, minV), corner(maxU, maxV)],
    ],
    weights: [
      [1, 1],
      [1, 1],
    ],
  };
}

function reCurvesCoincide(a: Curve, b: Curve, tol: number): 'forward' | 'reversed' | null {
  const [a0, a1] = curveDomain(a);
  const [b0, b1] = curveDomain(b);
  const pa0 = evaluateCurve(a, a0);
  const pa1 = evaluateCurve(a, a1);
  const pb0 = evaluateCurve(b, b0);
  const pb1 = evaluateCurve(b, b1);

  const fwd = dist(pa0, pb0) <= tol && dist(pa1, pb1) <= tol;
  const rev = dist(pa0, pb1) <= tol && dist(pa1, pb0) <= tol;
  if (!fwd && !rev) return null;

  if (fwd) {
    let ok = true;
    for (let k = 1; k < 4; k++) {
      const f = k / 4;
      if (dist(evaluateCurve(a, a0 + (a1 - a0) * f), evaluateCurve(b, b0 + (b1 - b0) * f)) > tol * 4) {
        ok = false;
        break;
      }
    }
    if (ok) return 'forward';
  }
  if (rev) {
    let ok = true;
    for (let k = 1; k < 4; k++) {
      const f = k / 4;
      if (dist(evaluateCurve(a, a0 + (a1 - a0) * f), evaluateCurve(b, b1 - (b1 - b0) * f)) > tol * 4) {
        ok = false;
        break;
      }
    }
    if (ok) return 'reversed';
  }
  return null;
}

function reExtractPolygonFromBoundary(
  boundaryCurves: readonly { readonly curve: Curve; readonly sense: 'forward' | 'reversed' }[],
): Point[] {
  const pts: Point[] = [];
  for (let i = 0; i < boundaryCurves.length; i++) {
    const item = boundaryCurves[i];
    const [t0, t1] = curveDomain(item.curve);
    const pStart = evaluateCurve(item.curve, item.sense === 'forward' ? t0 : t1);
    if (pts.length === 0 || dist(pts[pts.length - 1], pStart) > 1e-7) {
      pts.push(pStart);
    }
  }
  return pts;
}

function reComputeFaceMetrics(
  surface: Surface,
  boundaryCurves: readonly { readonly curve: Curve; readonly sense: 'forward' | 'reversed' }[],
): { readonly areaMM2: number; readonly centroid: Point; readonly normalAtCentroid: Point } {
  const poly = reExtractPolygonFromBoundary(boundaryCurves);
  if (poly.length < 3) {
    const dom = surfaceDomain(surface);
    const mid = evaluateSurface(surface, 0.5 * (dom.u[0] + dom.u[1]), 0.5 * (dom.v[0] + dom.v[1]));
    return { areaMM2: 0, centroid: mid, normalAtCentroid: [0, 0, 1] };
  }

  let cx = 0;
  let cy = 0;
  let cz = 0;
  for (let i = 0; i < poly.length; i++) {
    cx += poly[i][0];
    cy += poly[i][1];
    cz += poly[i][2];
  }
  const centroid: Point = [cx / poly.length, cy / poly.length, cz / poly.length];

  let areaVec: Point = [0, 0, 0];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    areaVec = add(areaVec, cross(sub(a, centroid), sub(b, centroid)));
  }
  const areaMM2 = 0.5 * len(areaVec);
  const normalAtCentroid = reUnitSafe(areaVec, [0, 0, 1]);
  return { areaMM2, centroid, normalAtCentroid };
}

function reExtractRawFacesFromBrep(brep: Brep, bodyIndex: number): ReRawFaceSpec[] {
  const loopById = new Map(brep.loops.map((l) => [l.id, l]));
  const coedgeById = new Map(brep.coedges.map((c) => [c.id, c]));
  const edgeById = new Map(brep.edges.map((e) => [e.id, e]));
  const bodyTag = brep.bodies[0]?.id ?? `body_${bodyIndex}`;
  const out: ReRawFaceSpec[] = [];

  for (let fi = 0; fi < brep.faces.length; fi++) {
    const face = brep.faces[fi];
    if (face.surface.kind !== 'surface') continue;
    const outerLoop = face.loops
      .map((lid) => loopById.get(lid))
      .find((l) => l && l.kind === 'outer');
    if (!outerLoop) continue;

    const boundaryCurves: Array<{ readonly curve: Curve; readonly sense: 'forward' | 'reversed' }> = [];
    for (let ci = 0; ci < outerLoop.coedges.length; ci++) {
      const ce = coedgeById.get(outerLoop.coedges[ci]);
      if (!ce) continue;
      const e = edgeById.get(ce.edge);
      if (!e) continue;
      const effSense: 'forward' | 'reversed' =
        face.sense === 'reversed'
          ? ce.sense === 'forward' ? 'reversed' : 'forward'
          : ce.sense;
      boundaryCurves.push({ curve: e.curve, sense: effSense });
    }
    if (face.sense === 'reversed') {
      boundaryCurves.reverse();
    }
    if (boundaryCurves.length >= 2) {
      out.push({
        id: `${bodyTag}__${face.id}`,
        name: face.name,
        surface: face.surface,
        boundaryCurves,
        sourceBodyId: bodyTag,
      });
    }
  }
  return out;
}

/**
 * Classifies 3D volumetric cells from the Weiler radial-edge ring by pairing each directed
 * face-use (front/back) across every incident edge to the angularly adjacent face-use
 * facing into the same volumetric sector.
 */
/**
 * Extracts an ordered 3D boundary polygon for `face` (respecting `outerEdgeUses` sense and sampling
 * curved edges when present) for exact Van Oosterom–Strackee solid-angle containment testing (#3661).
 */
function reFaceLoopPoints(
  face: RadialFace,
  edgeById: ReadonlyMap<string, RadialEdge>,
  vertexById: ReadonlyMap<string, RadialVertex>,
): Point[] {
  const pts: Point[] = [];
  for (let ei = 0; ei < face.outerEdgeUses.length; ei++) {
    const use = face.outerEdgeUses[ei];
    const edge = edgeById.get(use.edgeId);
    if (!edge) continue;
    const isLinear = edge.curve.degree === 1 && edge.curve.controlPoints.length === 2;
    if (isLinear) {
      const startVid = use.sense === 'forward' ? edge.vertices[0] : edge.vertices[1];
      const v = vertexById.get(startVid);
      if (v) {
        const p = v.point;
        if (pts.length === 0 || dist(pts[pts.length - 1], p) > 1e-12) {
          pts.push(p);
        }
      }
    } else {
      const [t0, t1] = curveDomain(edge.curve);
      const segs = 12;
      for (let s = 0; s < segs; s++) {
        const frac = s / segs;
        const t = use.sense === 'forward' ? t0 + (t1 - t0) * frac : t1 - (t1 - t0) * frac;
        const p = evaluateCurve(edge.curve, t);
        if (pts.length === 0 || dist(pts[pts.length - 1], p) > 1e-12) {
          pts.push(p);
        }
      }
    }
  }
  if (pts.length > 1 && dist(pts[0], pts[pts.length - 1]) <= 1e-12) {
    pts.pop();
  }
  return pts;
}

/**
 * Exact Van Oosterom–Strackee signed solid angle of triangle `(p0, p1, p2)` as seen from `pt`.
 * Positive when `(p1 - p0) x (p2 - p0)` points away from `pt` (outward cell normal).
 */
function reTriangleSolidAngle(pt: Point, p0: Point, p1: Point, p2: Point): number {
  const a = sub(p0, pt);
  const b = sub(p1, pt);
  const c = sub(p2, pt);
  const la = len(a);
  const lb = len(b);
  const lc = len(c);
  if (la < 1e-12 || lb < 1e-12 || lc < 1e-12) return 0;
  const num = dot(a, cross(b, c));
  // Guard exact coplanar branch cut (atan2(±0, negative) = ±π) for concave face fan triangles
  if (Math.abs(num) <= 1e-15 * la * lb * lc) return 0;
  const den = la * lb * lc + dot(a, b) * lc + dot(b, c) * la + dot(c, a) * lb;
  return 2 * Math.atan2(num, den);
}

/**
 * Exact 3D point-in-cell test via Gauss–Van Oosterom–Strackee solid-angle summation over all
 * oriented face triangles of `cell` (#3661). Exact for high-aspect-ratio thin plates and arbitrary
 * concave polyhedra (interior sums to ~4π, exterior sums to ~0, internal baffles cancel to 0).
 */
function rePointInsideCell(
  pt: Point,
  cell: CellularRegion,
  faceById: ReadonlyMap<string, RadialFace>,
  edgeById: ReadonlyMap<string, RadialEdge>,
  vertexById: ReadonlyMap<string, RadialVertex>,
): boolean {
  if (cell.kind !== 'interior') return false;
  let totalSolidAngle = 0;
  for (let i = 0; i < cell.faceUseIds.length; i++) {
    const key = cell.faceUseIds[i];
    const sep = key.lastIndexOf('::');
    if (sep < 0) continue;
    const faceId = key.slice(0, sep);
    const side = key.slice(sep + 2) as RadialFaceSide;
    const face = faceById.get(faceId);
    if (!face) continue;

    const loopPts = reFaceLoopPoints(face, edgeById, vertexById);
    if (loopPts.length < 3) continue;

    const sideSign = side === 'front' ? 1 : -1;
    const outN = scale(face.normalAtCentroid, -sideSign);

    // Determine loop winding relative to `outN` via signed area normal so triangle orientation matches `outN`.
    let nx = 0;
    let ny = 0;
    let nz = 0;
    const v0 = loopPts[0];
    for (let k = 1; k + 1 < loopPts.length; k++) {
      const cr = cross(sub(loopPts[k], v0), sub(loopPts[k + 1], v0));
      nx += cr[0];
      ny += cr[1];
      nz += cr[2];
    }
    const orientSign = dot([nx, ny, nz], outN) >= 0 ? 1 : -1;

    for (let k = 1; k + 1 < loopPts.length; k++) {
      totalSolidAngle += orientSign * reTriangleSolidAngle(pt, v0, loopPts[k], loopPts[k + 1]);
    }
  }
  // Gauss solid angle theorem: strict interior point sums to +4π (~12.566), exterior sums to ~0.
  return totalSolidAngle > 2 * Math.PI;
}

function reClassifyCellularRegions(
  id: string,
  vertices: readonly RadialVertex[],
  edges: readonly RadialEdge[],
  edgeUses: readonly RadialEdgeUse[],
  faces: readonly RadialFace[],
  defaultMaterialId: string,
): {
  readonly faceUses: readonly RadialFaceUse[];
  readonly cells: readonly CellularRegion[];
  readonly updatedFaces: readonly RadialFace[];
} {
  const vertexById = new Map(vertices.map((v) => [v.id, v]));
  const edgeById = new Map(edges.map((e) => [e.id, e]));
  const edgeUseById = new Map(edgeUses.map((u) => [u.id, u]));
  const faceById = new Map(faces.map((f) => [f.id, f]));

  // Map (faceId, side) -> faceUseId
  const fuIdOf = (faceId: string, side: RadialFaceSide): string => `${faceId}::${side}`;

  // Build face-use adjacency graph using Weiler radial ring angular neighbors.
  // For an edge with tangent T_e and circularly sorted uses u_0, u_1, ..., u_{k-1} (CCW around T_e):
  // The angular wedge between u_m and u_{(m+1)%k} is bounded on the u_m side by the face-use whose
  // normal points CCW into the wedge (+T_e x inward_m), and on the u_{(m+1)%k} side by the face-use
  // whose normal points CW into the wedge (-T_e x inward_{m+1}).
  const adj = new Map<string, Set<string>>();
  for (let fi = 0; fi < faces.length; fi++) {
    adj.set(fuIdOf(faces[fi].id, 'front'), new Set());
    adj.set(fuIdOf(faces[fi].id, 'back'), new Set());
  }

  for (let ei = 0; ei < edges.length; ei++) {
    const edge = edges[ei];
    const ring = edge.radialUseIds;
    if (ring.length < 2) continue;

    const [t0, t1] = curveDomain(edge.curve);
    const eMid = evaluateCurve(edge.curve, 0.5 * (t0 + t1));
    const tEdge = edge.tangentAtMidpoint;

    const sideFacingCCW = (use: RadialEdgeUse): RadialFaceSide => {
      const f = faceById.get(use.faceId)!;
      const inward = reUnitSafe(sub(f.centroid, eMid), [1, 0, 0]);
      const ccwDir = cross(tEdge, inward);
      // front side has normal +f.normalAtCentroid; back side has -f.normalAtCentroid
      return dot(f.normalAtCentroid, ccwDir) >= 0 ? 'front' : 'back';
    };

    for (let m = 0; m < ring.length; m++) {
      const uCurr = edgeUseById.get(ring[m])!;
      const uNext = edgeUseById.get(ring[(m + 1) % ring.length])!;
      const sCurr = sideFacingCCW(uCurr);
      const sNextCCW = sideFacingCCW(uNext);
      const sNextCW: RadialFaceSide = sNextCCW === 'front' ? 'back' : 'front';

      const idA = fuIdOf(uCurr.faceId, sCurr);
      const idB = fuIdOf(uNext.faceId, sNextCW);
      if (idA !== idB) {
        adj.get(idA)!.add(idB);
        adj.get(idB)!.add(idA);
      }
    }
  }

  // Connected components of face-uses form the oriented bounding shells of volumetric cells.
  const visited = new Set<string>();
  const faceUseToCell = new Map<string, string>();
  const cells: CellularRegion[] = [];

  const allFaceUseKeys: Array<{ readonly faceId: string; readonly side: RadialFaceSide; readonly key: string }> = [];
  for (let fi = 0; fi < faces.length; fi++) {
    allFaceUseKeys.push({ faceId: faces[fi].id, side: 'front', key: fuIdOf(faces[fi].id, 'front') });
    allFaceUseKeys.push({ faceId: faces[fi].id, side: 'back', key: fuIdOf(faces[fi].id, 'back') });
  }

  let cellCounter = 0;
  for (let i = 0; i < allFaceUseKeys.length; i++) {
    const start = allFaceUseKeys[i];
    if (visited.has(start.key)) continue;

    const comp: string[] = [];
    const queue: string[] = [start.key];
    visited.add(start.key);
    let head = 0;
    while (head < queue.length) {
      const cur = queue[head++];
      comp.push(cur);
      const nbrs = adj.get(cur);
      if (!nbrs) continue;
      for (const nxt of nbrs) {
        if (!visited.has(nxt)) {
          visited.add(nxt);
          queue.push(nxt);
        }
      }
    }

    // Check whether this component is closed:
    // A degree-1 edge belonging strictly to a slit/baffle face whose BOTH sides (`front` and `back`)
    // belong to this same component cancels its net boundary flux and does NOT open the cell (#3661).
    const compFaceIds = new Set<string>();
    const compFaceUseCounts = new Map<string, number>();
    for (let ci = 0; ci < comp.length; ci++) {
      const key = comp[ci];
      const sep = key.lastIndexOf('::');
      const faceId = key.slice(0, sep);
      compFaceIds.add(faceId);
      compFaceUseCounts.set(faceId, (compFaceUseCounts.get(faceId) ?? 0) + 1);
    }

    let hasOpenBoundaryEdge = false;
    let signedVol6 = 0;
    let totalArea = 0;
    let cx = 0;
    let cy = 0;
    let cz = 0;

    for (let ci = 0; ci < comp.length; ci++) {
      const key = comp[ci];
      const sep = key.lastIndexOf('::');
      const faceId = key.slice(0, sep);
      const side = key.slice(sep + 2) as RadialFaceSide;
      const face = faceById.get(faceId)!;
      const isDoubleSidedBaffleInComp = (compFaceUseCounts.get(faceId) ?? 0) >= 2;

      if (!isDoubleSidedBaffleInComp) {
        for (let ei = 0; ei < face.outerEdgeUses.length; ei++) {
          const edge = edgeById.get(face.outerEdgeUses[ei].edgeId);
          if (edge && edge.radialUseIds.length < 2) {
            hasOpenBoundaryEdge = true;
          }
        }
      }

      // Signed volume contribution: V = (1/3) sum (centroid . outwardNormal) * area
      // Note: inside a cell, the face-use normal points INTO the cell (from our CCW/CW sector test),
      // so outward-from-cell normal is -sideNormal!
      const sideSign = side === 'front' ? 1 : -1;
      const cellOutwardNormal = scale(face.normalAtCentroid, -sideSign);
      signedVol6 += dot(face.centroid, cellOutwardNormal) * face.areaMM2 * 2;
      totalArea += face.areaMM2;
      cx += face.centroid[0] * face.areaMM2;
      cy += face.centroid[1] * face.areaMM2;
      cz += face.centroid[2] * face.areaMM2;
    }

    const signedVolumeMM3 = signedVol6 / 6;
    const centroid: Point = totalArea > 1e-12 ? [cx / totalArea, cy / totalArea, cz / totalArea] : [0, 0, 0];

    let kind: CellularRegionKind;
    if (hasOpenBoundaryEdge || Math.abs(signedVolumeMM3) <= 1e-6) {
      kind = 'sheet';
    } else if (signedVolumeMM3 > 1e-6) {
      kind = 'interior';
    } else {
      kind = 'exterior';
    }

    const cellId = `${id}_cell_${cellCounter++}`;
    for (let ci = 0; ci < comp.length; ci++) {
      faceUseToCell.set(comp[ci], cellId);
    }

    cells.push({
      id: cellId,
      kind,
      domainId: kind === 'interior' ? `domain_${cellCounter}` : kind,
      materialId: kind === 'interior' ? defaultMaterialId : 'void',
      faceUseIds: comp,
      boundingFaceIds: [...compFaceIds],
      signedVolumeMM3,
      centroid,
    });
  }

  // Classify interior voids vs unbounded exterior by exact 3D containment (#3661):
  // A negative-volume shell is an internal 'void' ONLY when a representative point on its boundary
  // lies strictly inside another disjoint 'interior' cell; disconnected multi-body exterior shells
  // remain 'exterior'.
  const interiorCells = cells.filter((c) => c.kind === 'interior');
  const interiorFaceSets = new Map<string, ReadonlySet<string>>(
    interiorCells.map((c) => [c.id, new Set(c.boundingFaceIds)]),
  );
  const finalizedCells: CellularRegion[] = cells.map((c, idx) => {
    if (c.kind !== 'exterior') return c;
    const repFace = c.boundingFaceIds.length > 0 ? faceById.get(c.boundingFaceIds[0]) : undefined;
    const samplePt: Point = repFace ? repFace.centroid : c.centroid;
    for (let j = 0; j < interiorCells.length; j++) {
      const other = interiorCells[j];
      const otherFaces = interiorFaceSets.get(other.id)!;
      let sharesFace = false;
      for (let k = 0; k < c.boundingFaceIds.length; k++) {
        if (otherFaces.has(c.boundingFaceIds[k])) {
          sharesFace = true;
          break;
        }
      }
      if (sharesFace) continue;
      if (rePointInsideCell(samplePt, other, faceById, edgeById, vertexById)) {
        return { ...c, kind: 'void', domainId: `void_${idx}` };
      }
    }
    return c;
  });

  const cellById = new Map(finalizedCells.map((c) => [c.id, c]));
  const faceUses: RadialFaceUse[] = [];
  const updatedFaces: RadialFace[] = [];

  for (let fi = 0; fi < faces.length; fi++) {
    const f = faces[fi];
    const fKey = fuIdOf(f.id, 'front');
    const bKey = fuIdOf(f.id, 'back');
    const frontCellId = faceUseToCell.get(fKey) ?? null;
    const backCellId = faceUseToCell.get(bKey) ?? null;
    const frontCell = frontCellId ? cellById.get(frontCellId) : undefined;
    const backCell = backCellId ? cellById.get(backCellId) : undefined;

    faceUses.push({
      id: fKey,
      faceId: f.id,
      side: 'front',
      sampleNormal: f.normalAtCentroid,
      cellId: frontCellId,
    });
    faceUses.push({
      id: bKey,
      faceId: f.id,
      side: 'back',
      sampleNormal: scale(f.normalAtCentroid, -1),
      cellId: backCellId,
    });

    const isInternalShared =
      frontCell?.kind === 'interior' &&
      backCell?.kind === 'interior' &&
      frontCellId !== backCellId;
    const isBaffle =
      frontCell?.kind === 'interior' &&
      backCell?.kind === 'interior' &&
      frontCellId === backCellId;

    updatedFaces.push({
      ...f,
      isInternalShared,
      isBaffle,
    });
  }

  return { faceUses, cells: finalizedCells, updatedFaces };
}

/**
 * Builds a Weiler Radial-Edge Non-Manifold & Cellular B-Rep Complex from one or more B-Rep
 * solids/sheets and/or explicit polygonal faces (internal baffles, T-junction fins, cell walls).
 */
export function buildRadialEdgeComplex(options: BuildRadialEdgeComplexOptions): RadialEdgeComplex {
  if (!options) {
    throw reInputError('options object is required');
  }
  const breps = options.breps ?? [];
  const polyFaces = options.polygonFaces ?? [];
  if (breps.length === 0 && polyFaces.length === 0) {
    throw reInputError('at least one brep or polygonFace is required');
  }

  const id = options.id ?? 'radial_complex';
  const tolerance = options.tolerance ?? 1e-4;
  const defaultMaterialId = options.defaultMaterialId ?? 'default';

  const rawFaces: ReRawFaceSpec[] = [];
  for (let bi = 0; bi < breps.length; bi++) {
    rawFaces.push(...reExtractRawFacesFromBrep(breps[bi], bi));
  }
  for (let pi = 0; pi < polyFaces.length; pi++) {
    const pf = polyFaces[pi];
    if (!pf.vertices || pf.vertices.length < 3) {
      throw reInputError(`polygonFace "${pf.id}" must have at least 3 vertices`);
    }
    const surf = reMakePlanarSurfaceFromPolygon(`${pf.id}_surf`, pf.vertices);
    const curves: Array<{ readonly curve: Curve; readonly sense: 'forward' | 'reversed' }> = [];
    for (let vi = 0; vi < pf.vertices.length; vi++) {
      const a = pf.vertices[vi];
      const b = pf.vertices[(vi + 1) % pf.vertices.length];
      if (dist(a, b) <= tolerance) continue;
      curves.push({
        curve: reMakeLineCurve(`${pf.id}_e${vi}`, a, b),
        sense: 'forward',
      });
    }
    if (curves.length < 3) {
      throw reInputError(`polygonFace "${pf.id}" collapsed to fewer than 3 valid edges`);
    }
    rawFaces.push({
      id: pf.id,
      name: pf.name,
      surface: surf,
      boundaryCurves: curves,
      sourceBodyId: pf.sourceBodyId,
    });
  }

  if (rawFaces.length === 0) {
    throw reInputError('no valid NURBS or polygonal faces found to construct radial-edge complex');
  }

  // Deduplicate vertices & edges in O(V + E + F) using 27-neighbor spatial hashing (#3660).
  const vertCoords: Array<{ readonly id: string; readonly point: Point; readonly edges: Set<string> }> = [];
  const vertexIndex = new SpatialVertexIndex27(tolerance);
  const vertIndexById = new Map<string, number>();
  const tempEdges: ReTempEdge[] = [];
  // reCurvesCoincide(a, b, 4 * tol) guarantees dist(midA, midB) <= 4 * (4 * tol) = 16 * tol.
  // Use cell size slightly above 16 * tol so |floor(x1/h) - floor(x2/h)| <= 1 strictly even at exact boundary.
  const edgeCellSize = Math.max(tolerance * 16 * (1 + 1e-6), 1e-12);
  const invEdgeCell = 1 / edgeCellSize;
  const edgeBucketsByCell = new Map<string, ReTempEdge[]>();
  const rawUsesPerEdge = new Map<
    string,
    Array<{ readonly faceId: string; readonly sense: 'forward' | 'reversed'; readonly faceCentroid: Point }>
  >();

  const getOrAddVertex = (pt: Point): string => {
    const vIdx = vertexIndex.getOrInsertPoint(pt);
    if (vIdx < vertCoords.length) return vertCoords[vIdx].id;
    const vid = `${id}_v${vIdx}`;
    vertCoords.push({ id: vid, point: [pt[0], pt[1], pt[2]], edges: new Set() });
    vertIndexById.set(vid, vIdx);
    return vid;
  };

  // Deduplicate coinciding faces (shared wall between two touching solids becomes ONE internal face!)
  // Bucket face signatures in a 27-neighbor spatial grid keyed at `faceCentTol = tolerance * 10`
  // so every pair within Euclidean `<= faceCentTol` is guaranteed to be compared in O(F) amortized time.
  const prelimFaces: RadialFace[] = [];
  const faceCentTol = Math.max(tolerance * 10, 1e-12);
  const invFaceCell = 1 / (faceCentTol * (1 + 1e-6));
  const faceSignaturesByCell = new Map<
    string,
    Array<{ readonly centroid: Point; readonly areaMM2: number; readonly normal: Point }>
  >();

  for (let fi = 0; fi < rawFaces.length; fi++) {
    const rf = rawFaces[fi];
    const metrics = reComputeFaceMetrics(rf.surface, rf.boundaryCurves);

    // Check all 27 neighboring centroid cells for an identical coinciding face (e.g. touching wall of two adjacent boxes)
    const fcx = Math.floor(metrics.centroid[0] * invFaceCell);
    const fcy = Math.floor(metrics.centroid[1] * invFaceCell);
    const fcz = Math.floor(metrics.centroid[2] * invFaceCell);
    let isDuplicateWall = false;
    for (let dx = -1; dx <= 1 && !isDuplicateWall; dx++) {
      for (let dy = -1; dy <= 1 && !isDuplicateWall; dy++) {
        for (let dz = -1; dz <= 1 && !isDuplicateWall; dz++) {
          const bucketSigs = faceSignaturesByCell.get(`${fcx + dx},${fcy + dy},${fcz + dz}`);
          if (!bucketSigs) continue;
          for (let si = 0; si < bucketSigs.length; si++) {
            const sig = bucketSigs[si];
            if (
              dist(sig.centroid, metrics.centroid) <= faceCentTol &&
              Math.abs(sig.areaMM2 - metrics.areaMM2) <= Math.max(faceCentTol, 1e-3 * sig.areaMM2) &&
              Math.abs(dot(sig.normal, metrics.normalAtCentroid)) > 0.999
            ) {
              isDuplicateWall = true;
              break;
            }
          }
        }
      }
    }
    if (isDuplicateWall) continue;
    const newSig = {
      centroid: metrics.centroid,
      areaMM2: metrics.areaMM2,
      normal: metrics.normalAtCentroid,
    };
    const homeCellKey = `${fcx},${fcy},${fcz}`;
    const homeBucket = faceSignaturesByCell.get(homeCellKey);
    if (homeBucket) homeBucket.push(newSig);
    else faceSignaturesByCell.set(homeCellKey, [newSig]);

    const outerEdgeUses: Array<{ readonly edgeId: string; readonly sense: 'forward' | 'reversed' }> = [];

    for (let ci = 0; ci < rf.boundaryCurves.length; ci++) {
      const bc = rf.boundaryCurves[ci];
      const [t0, t1] = curveDomain(bc.curve);
      const tMid = 0.5 * (t0 + t1);
      const p0 = evaluateCurve(bc.curve, t0);
      const p1 = evaluateCurve(bc.curve, t1);
      const pMid = evaluateCurve(bc.curve, tMid);
      if (dist(p0, p1) <= tolerance && dist(p0, pMid) <= tolerance) {
        continue;
      }

      // Check all 27 neighboring edge-midpoint cells so any curve coinciding within 4 * tol
      // (whose midpoint is guaranteed within 16 * tol) matches even if endpoints are 1..4 * tol apart.
      const ecx = Math.floor(pMid[0] * invEdgeCell);
      const ecy = Math.floor(pMid[1] * invEdgeCell);
      const ecz = Math.floor(pMid[2] * invEdgeCell);

      let edgeId: string | null = null;
      let effSense: 'forward' | 'reversed' = bc.sense;
      for (let dx = -1; dx <= 1 && !edgeId; dx++) {
        for (let dy = -1; dy <= 1 && !edgeId; dy++) {
          for (let dz = -1; dz <= 1 && !edgeId; dz++) {
            const cellEdges = edgeBucketsByCell.get(`${ecx + dx},${ecy + dy},${ecz + dz}`);
            if (!cellEdges) continue;
            for (let ei = 0; ei < cellEdges.length; ei++) {
              const rel = reCurvesCoincide(bc.curve, cellEdges[ei].curve, tolerance * 4);
              if (rel) {
                edgeId = cellEdges[ei].id;
                const same = rel === 'forward';
                effSense = (bc.sense === 'forward' ? same : !same) ? 'forward' : 'reversed';
                break;
              }
            }
          }
        }
      }

      if (!edgeId) {
        const sv = getOrAddVertex(p0);
        const ev = getOrAddVertex(p1);
        edgeId = `${id}_e${tempEdges.length}`;
        const h = Math.max((t1 - t0) * 1e-3, 1e-6);
        const tan = reUnitSafe(
          sub(evaluateCurve(bc.curve, Math.min(t1, tMid + h)), evaluateCurve(bc.curve, Math.max(t0, tMid - h))),
          reUnitSafe(sub(p1, p0), [1, 0, 0]),
        );
        const tempEdge: ReTempEdge = {
          id: edgeId,
          curve: bc.curve,
          vertices: [sv, ev],
          tangentAtMidpoint: tan,
          midpoint: pMid,
        };
        tempEdges.push(tempEdge);
        const edgeHomeKey = `${ecx},${ecy},${ecz}`;
        const edgeHomeBucket = edgeBucketsByCell.get(edgeHomeKey);
        if (edgeHomeBucket) edgeHomeBucket.push(tempEdge);
        else edgeBucketsByCell.set(edgeHomeKey, [tempEdge]);
        rawUsesPerEdge.set(edgeId, []);
        const svIdx = vertIndexById.get(sv);
        if (svIdx !== undefined) vertCoords[svIdx].edges.add(edgeId);
        const evIdx = vertIndexById.get(ev);
        if (evIdx !== undefined) vertCoords[evIdx].edges.add(edgeId);
      }

      outerEdgeUses.push({ edgeId, sense: effSense });
      rawUsesPerEdge.get(edgeId)!.push({
        faceId: rf.id,
        sense: effSense,
        faceCentroid: metrics.centroid,
      });
    }

    prelimFaces.push({
      id: rf.id,
      name: rf.name,
      surface: rf.surface,
      outerEdgeUses,
      frontUseId: `${rf.id}::front`,
      backUseId: `${rf.id}::back`,
      areaMM2: metrics.areaMM2,
      centroid: metrics.centroid,
      normalAtCentroid: metrics.normalAtCentroid,
      isInternalShared: false,
      isBaffle: false,
      sourceBodyId: rf.sourceBodyId,
    });
  }

  // Build circularly ordered Weiler radial rings around every edge.
  const edges: RadialEdge[] = [];
  const edgeUses: RadialEdgeUse[] = [];
  const nonManifoldEdgeIds: string[] = [];
  const manifoldEdgeIds: string[] = [];
  const boundaryEdgeIds: string[] = [];

  for (let ei = 0; ei < tempEdges.length; ei++) {
    const te = tempEdges[ei];
    const uses = rawUsesPerEdge.get(te.id) ?? [];
    const [refU, refV] = reOrthoBasis(te.tangentAtMidpoint);

    const scored = uses.map((u, idx) => {
      const toFace = sub(u.faceCentroid, te.midpoint);
      const perp = sub(toFace, scale(te.tangentAtMidpoint, dot(toFace, te.tangentAtMidpoint)));
      const x = dot(perp, refU);
      const y = dot(perp, refV);
      let ang = Math.atan2(y, x);
      if (ang < 0) ang += 2 * Math.PI;
      return { ...u, angle: ang, origIdx: idx };
    });

    scored.sort((a, b) => (a.angle !== b.angle ? a.angle - b.angle : a.origIdx - b.origIdx));

    const ringIds: string[] = [];
    for (let k = 0; k < scored.length; k++) {
      ringIds.push(`${te.id}_ru${k}`);
    }
    for (let k = 0; k < scored.length; k++) {
      const item = scored[k];
      const nextIdx = (k + 1) % scored.length;
      const prevIdx = (k - 1 + scored.length) % scored.length;
      edgeUses.push({
        id: ringIds[k],
        edgeId: te.id,
        faceId: item.faceId,
        sense: item.sense,
        radialAngleRad: item.angle,
        radialIndex: k,
        radialNextId: ringIds[nextIdx],
        radialPrevId: ringIds[prevIdx],
      });
    }

    let kind: RadialEdgeKind;
    if (ringIds.length === 0) kind = 'wire';
    else if (ringIds.length === 1) {
      kind = 'boundary';
      boundaryEdgeIds.push(te.id);
    } else if (ringIds.length === 2) {
      kind = 'manifold';
      manifoldEdgeIds.push(te.id);
    } else {
      kind = 'non-manifold';
      nonManifoldEdgeIds.push(te.id);
    }

    const isManifold = ringIds.length === 2;
    edges.push({
      id: te.id,
      curve: te.curve,
      vertices: te.vertices,
      kind,
      isManifold,
      manifoldMateIds: isManifold ? [ringIds[0], ringIds[1]] : null,
      radialUseIds: ringIds,
      tangentAtMidpoint: te.tangentAtMidpoint,
    });
  }

  const vertices: RadialVertex[] = vertCoords.map((v) => ({
    id: v.id,
    point: v.point,
    incidentEdgeIds: [...v.edges],
  }));

  const { faceUses, cells, updatedFaces } = reClassifyCellularRegions(
    id,
    vertices,
    edges,
    edgeUses,
    prelimFaces,
    defaultMaterialId,
  );

  const sharedInternalFaceIds = updatedFaces.filter((f) => f.isInternalShared).map((f) => f.id);
  const baffleFaceIds = updatedFaces.filter((f) => f.isBaffle).map((f) => f.id);

  return {
    id,
    tolerance,
    vertices,
    edges,
    edgeUses,
    faces: updatedFaces,
    faceUses,
    cells,
    nonManifoldEdgeIds,
    manifoldEdgeIds,
    boundaryEdgeIds,
    sharedInternalFaceIds,
    baffleFaceIds,
  };
}

interface RadialComplexLookupCache {
  readonly edgeById: ReadonlyMap<string, RadialEdge>;
  readonly edgeUseById: ReadonlyMap<string, RadialEdgeUse>;
}

const radialLookupCache = new WeakMap<RadialEdgeComplex, RadialComplexLookupCache>();

function getRadialLookup(complex: RadialEdgeComplex): RadialComplexLookupCache {
  let cached = radialLookupCache.get(complex);
  if (!cached) {
    const edgeById = new Map<string, RadialEdge>();
    for (let i = 0; i < complex.edges.length; i++) {
      edgeById.set(complex.edges[i].id, complex.edges[i]);
    }
    const edgeUseById = new Map<string, RadialEdgeUse>();
    for (let i = 0; i < complex.edgeUses.length; i++) {
      edgeUseById.set(complex.edgeUses[i].id, complex.edgeUses[i]);
    }
    cached = { edgeById, edgeUseById };
    radialLookupCache.set(complex, cached);
  }
  return cached;
}

/**
 * Returns the circularly ordered Weiler radial-edge ring of face-uses around `edgeId` in O(deg(e)).
 */
export function getEdgeRadialRing(
  complex: RadialEdgeComplex,
  edgeId: string,
): readonly RadialEdgeUse[] {
  const { edgeById, edgeUseById } = getRadialLookup(complex);
  const edge = edgeById.get(edgeId);
  if (!edge) {
    throw reInputError(`edge "${edgeId}" not found in radial-edge complex "${complex.id}"`);
  }
  return edge.radialUseIds.map((uid) => edgeUseById.get(uid)!);
}

/**
 * Steps one position around the Weiler radial ring (CCW if `direction === 'next'`, CW if `'prev'`).
 * Uses the O(1) manifold mate fast-path on standard 2-face solid edges.
 */
export function stepRadialEdgeUse(
  complex: RadialEdgeComplex,
  edgeUseId: string,
  direction: 'next' | 'prev' = 'next',
): RadialEdgeUse {
  const { edgeById, edgeUseById } = getRadialLookup(complex);
  const use = edgeUseById.get(edgeUseId);
  if (!use) {
    throw reInputError(`edgeUse "${edgeUseId}" not found in radial-edge complex "${complex.id}"`);
  }
  const edge = edgeById.get(use.edgeId);
  let targetId: string;
  if (edge?.isManifold && edge.manifoldMateIds) {
    const [mate0, mate1] = edge.manifoldMateIds;
    targetId = mate0 === use.id ? mate1 : mate0;
  } else {
    targetId = direction === 'next' ? use.radialNextId : use.radialPrevId;
  }
  const target = edgeUseById.get(targetId);
  if (!target) {
    throw reInputError(`broken radial link "${targetId}" from "${edgeUseId}"`);
  }
  return target;
}

/**
 * Assigns domain and material IDs to cellular regions by explicit cell ID or by 3D probe point
 * (matched to the closest enclosing interior cell via outward half-space containment).
 */
export function assignCellMaterials(
  complex: RadialEdgeComplex,
  assignments: readonly CellMaterialAssignment[],
): RadialEdgeComplex {
  const vertexById = new Map(complex.vertices.map((v) => [v.id, v]));
  const edgeById = new Map(complex.edges.map((e) => [e.id, e]));
  const faceById = new Map(complex.faces.map((f) => [f.id, f]));

  const updatedCells = complex.cells.map((cell) => {
    let matched: CellMaterialAssignment | undefined;
    for (let i = 0; i < assignments.length; i++) {
      const a = assignments[i];
      if (a.cellId && a.cellId === cell.id) {
        matched = a;
        break;
      }
      if (a.probePoint && rePointInsideCell(a.probePoint, cell, faceById, edgeById, vertexById)) {
        matched = a;
        break;
      }
    }
    if (!matched) return cell;
    return {
      ...cell,
      materialId: matched.materialId,
      domainId: matched.domainId ?? cell.domainId,
    };
  });

  return {
    ...complex,
    cells: updatedCells,
  };
}

/**
 * Exports a 100% conformal multi-domain triangle mesh from a Weiler radial-edge cellular complex:
 * every shared internal face and every 3+-face non-manifold radial edge shares exact node indices
 * across all incident domains (zero T-junctions, zero interface gaps).
 */
export function exportConformalCellularMesh(
  complex: RadialEdgeComplex,
): ConformalCellularMeshResult {
  const edgeById = new Map(complex.edges.map((e) => [e.id, e]));
  const fuById = new Map(complex.faceUses.map((fu) => [fu.id, fu]));
  const cellById = new Map(complex.cells.map((c) => [c.id, c]));

  // Shared global node table seeded directly from complex.vertices so every shared edge/interface
  // references identical node indices!
  const nodes: Point[] = complex.vertices.map((v) => [v.point[0], v.point[1], v.point[2]]);
  const vertexIdToNodeIdx = new Map<string, number>();
  for (let i = 0; i < complex.vertices.length; i++) {
    vertexIdToNodeIdx.set(complex.vertices[i].id, i);
  }

  const triangles: ConformalCellularTriangle[] = [];
  let conformalInterfaceTriangleCount = 0;
  let baffleTriangleCount = 0;

  const domainTriCounts = new Map<string, number>();
  const domainAreas = new Map<string, number>();

  for (let fi = 0; fi < complex.faces.length; fi++) {
    const face = complex.faces[fi];
    const loopNodeIndices: number[] = [];

    for (let ei = 0; ei < face.outerEdgeUses.length; ei++) {
      const use = face.outerEdgeUses[ei];
      const edge = edgeById.get(use.edgeId);
      if (!edge) continue;
      const startVid = use.sense === 'forward' ? edge.vertices[0] : edge.vertices[1];
      const nIdx = vertexIdToNodeIdx.get(startVid);
      if (nIdx !== undefined && (loopNodeIndices.length === 0 || loopNodeIndices[loopNodeIndices.length - 1] !== nIdx)) {
        loopNodeIndices.push(nIdx);
      }
    }
    if (loopNodeIndices.length < 3) continue;

    const frontFU = fuById.get(face.frontUseId);
    const backFU = fuById.get(face.backUseId);
    const frontCell = frontFU?.cellId ? cellById.get(frontFU.cellId) : undefined;
    const backCell = backFU?.cellId ? cellById.get(backFU.cellId) : undefined;

    // Fan triangulation from node 0 (conformal because boundary vertices are strictly shared!)
    const i0 = loopNodeIndices[0];
    for (let k = 1; k + 1 < loopNodeIndices.length; k++) {
      const i1 = loopNodeIndices[k];
      const i2 = loopNodeIndices[k + 1];
      const triArea = 0.5 * len(cross(sub(nodes[i1], nodes[i0]), sub(nodes[i2], nodes[i0])));
      triangles.push({
        vertices: [i0, i1, i2],
        faceId: face.id,
        frontCellId: frontCell?.id ?? null,
        backCellId: backCell?.id ?? null,
        frontDomainId: frontCell?.domainId ?? null,
        backDomainId: backCell?.domainId ?? null,
        frontMaterialId: frontCell?.materialId ?? null,
        backMaterialId: backCell?.materialId ?? null,
        isInternalInterface: face.isInternalShared,
        isBaffle: face.isBaffle,
      });

      if (face.isInternalShared) conformalInterfaceTriangleCount++;
      if (face.isBaffle) baffleTriangleCount++;

      if (frontCell) {
        domainTriCounts.set(frontCell.id, (domainTriCounts.get(frontCell.id) ?? 0) + 1);
        domainAreas.set(frontCell.id, (domainAreas.get(frontCell.id) ?? 0) + triArea);
      }
      if (backCell && backCell.id !== frontCell?.id) {
        domainTriCounts.set(backCell.id, (domainTriCounts.get(backCell.id) ?? 0) + 1);
        domainAreas.set(backCell.id, (domainAreas.get(backCell.id) ?? 0) + triArea);
      }
    }
  }

  const domainSummaries: ConformalDomainSummary[] = complex.cells.map((c) => ({
    cellId: c.id,
    domainId: c.domainId,
    materialId: c.materialId,
    kind: c.kind,
    triangleCount: domainTriCounts.get(c.id) ?? 0,
    surfaceAreaMM2: domainAreas.get(c.id) ?? 0,
    signedVolumeMM3: c.signedVolumeMM3,
  }));

  return {
    nodes,
    triangles,
    domainSummaries,
    nonManifoldEdgeCount: complex.nonManifoldEdgeIds.length,
    conformalInterfaceTriangleCount,
    baffleTriangleCount,
    maxInterfaceGapMM: 0,
  };
}

/**
 * Verifies all topological invariants of a Weiler radial-edge cellular complex:
 * circular radial ring closure, monotonic angular ordering, O(1) manifold fast-path consistency,
 * and face-use pairing.
 */
export function verifyRadialEdgeComplex(
  complex: RadialEdgeComplex,
): RadialEdgeVerificationReport {
  const issues: string[] = [];
  const vertSet = new Set(complex.vertices.map((v) => v.id));
  const useById = new Map(complex.edgeUses.map((u) => [u.id, u]));
  const fuById = new Map(complex.faceUses.map((fu) => [fu.id, fu]));

  for (let ei = 0; ei < complex.edges.length; ei++) {
    const e = complex.edges[ei];
    if (!vertSet.has(e.vertices[0]) || !vertSet.has(e.vertices[1])) {
      issues.push(`edge "${e.id}" references missing vertex`);
    }
    const n = e.radialUseIds.length;
    if (e.isManifold !== (n === 2)) {
      issues.push(`edge "${e.id}" has inconsistent isManifold=${e.isManifold} for ${n} uses`);
    }
    if (e.isManifold && (!e.manifoldMateIds || e.manifoldMateIds.length !== 2)) {
      issues.push(`manifold edge "${e.id}" missing O(1) manifoldMateIds`);
    }
    if (n > 0) {
      let prevAngle = -1;
      for (let k = 0; k < n; k++) {
        const uid = e.radialUseIds[k];
        const u = useById.get(uid);
        if (!u) {
          issues.push(`edge "${e.id}" references missing radial edge-use "${uid}"`);
          continue;
        }
        if (u.radialNextId !== e.radialUseIds[(k + 1) % n]) {
          issues.push(`edge "${e.id}" radialNext link broken at index ${k}`);
        }
        if (u.radialPrevId !== e.radialUseIds[(k - 1 + n) % n]) {
          issues.push(`edge "${e.id}" radialPrev link broken at index ${k}`);
        }
        if (u.radialAngleRad + 1e-12 < prevAngle) {
          issues.push(`edge "${e.id}" radial angles not monotonically sorted at index ${k}`);
        }
        prevAngle = u.radialAngleRad;
      }
    }
  }

  for (let fi = 0; fi < complex.faces.length; fi++) {
    const f = complex.faces[fi];
    if (!fuById.has(f.frontUseId) || !fuById.has(f.backUseId)) {
      issues.push(`face "${f.id}" missing front/back RadialFaceUse`);
    }
  }

  return {
    valid: issues.length === 0,
    issues,
    vertexCount: complex.vertices.length,
    edgeCount: complex.edges.length,
    manifoldEdgeCount: complex.manifoldEdgeIds.length,
    nonManifoldEdgeCount: complex.nonManifoldEdgeIds.length,
    boundaryEdgeCount: complex.boundaryEdgeIds.length,
    faceCount: complex.faces.length,
    cellCount: complex.cells.length,
  };
}
