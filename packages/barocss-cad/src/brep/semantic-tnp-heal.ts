import { cross, dist, dot, len, sub, unit } from '../core/vec3.js';
import { curveDomain, evaluateCurve, evaluateSurface, surfaceDomain } from '../core/math.js';
import type { KernelDiagnostic } from '../core/barocss-error.js';
import type { Point } from '../types.js';
import { analyticOfFace, type AnalyticSurfaceDescriptor } from './analytic-descriptor.js';
import type { Brep, BrepCoedge, BrepEdge, BrepFace, BrepLoop } from './brep-core.js';

export type SemanticTnpEntityKind = 'face' | 'edge';

export type SemanticTnpHealStatus =
  | 'exact-match'
  | 'auto-healed'
  | 'needs-review'
  | 'unrecoverable';

export interface SemanticEntityInvariantSignature {
  readonly kind: SemanticTnpEntityKind;
  readonly entityId: string;
  readonly entityName?: string;
  readonly centroid: Point;
  readonly relativeCentroid: Point;
  readonly normalOrAxis?: Point;
  /** Exact axis-line center point for analytic revolved surfaces (cylinder/cone/torus) used for coaxial seam-split equivalence. */
  readonly axisOrigin?: Point;
  /** Normalized axis-line center in body bounding box `[0, 1]^3` for resize/translation invariance on seam-split cylinders. */
  readonly relativeAxisOrigin?: Point;
  readonly surfaceKind: string;
  readonly areaOrLengthMM: number;
  readonly radiusMM?: number;
  readonly outward?: 1 | -1;
  readonly neighborKinds: readonly string[];
  readonly neighborNormals: readonly Point[];
  readonly adjacentEntityIds: readonly string[];
  readonly bounds?: { readonly min: Point; readonly max: Point };
}

export interface SemanticTnpScoreBreakdown {
  readonly centroidProximity: number;
  readonly normalAxisAlignment: number;
  readonly surfaceTypeMatch: number;
  readonly areaRadiusRatio: number;
  readonly neighborSignature: number;
  readonly totalScore: number;
}

export interface SemanticTnpRebindCandidate {
  readonly entityId: string;
  readonly entityName?: string;
  readonly score: number;
  readonly breakdown: SemanticTnpScoreBreakdown;
  readonly centroidDistanceMM: number;
  readonly centroid: Point;
  readonly normal: Point | null;
  readonly bounds: { readonly min: Point; readonly max: Point };
}

export interface SemanticTnpHealOptions {
  readonly autoAcceptConfidence?: number;
  readonly reviewConfidence?: number;
  readonly minMargin?: number;
  /** Minimum positional `centroidProximity` (0..1) required for `'auto-healed'` or `'exact-match'` (#3600, default: 0.40). */
  readonly minAutoAcceptProximity?: number;
  readonly maxCandidates?: number;
  readonly scaleMM?: number;
  /** Maximum angular tilt (degrees) treated as compatible orientation (default: 15°). */
  readonly maxTiltDeg?: number;
  /** Treat coaxial seam-split half-cylinders as one equivalence class when computing candidate margin (default: true). */
  readonly coaxialSeamEquivalence?: boolean;
}

/** Calibrated TopoKey v2 semantic TNP healing thresholds (#3576, #3600). */
export const TOPOKEY_V2_HEAL_DEFAULTS = Object.freeze({
  autoAcceptConfidence: 0.72,
  reviewConfidence: 0.50,
  minMargin: 0.04,
  minAutoAcceptProximity: 0.40,
  maxTiltDeg: 15,
  coaxialSeamEquivalence: true,
});

export interface SemanticTnpHealReceipt {
  readonly originalRef: string;
  readonly kind: SemanticTnpEntityKind;
  readonly status: SemanticTnpHealStatus;
  readonly reboundEntityId: string | null;
  readonly reboundEntityName: string | null;
  readonly confidence: number;
  readonly margin: number;
  readonly topCandidates: readonly SemanticTnpRebindCandidate[];
  readonly diagnostic: KernelDiagnostic;
}

export interface SemanticTnpBatchHealResult {
  readonly receipts: readonly SemanticTnpHealReceipt[];
  readonly diagnostics: readonly KernelDiagnostic[];
  readonly summary: {
    readonly total: number;
    readonly exactMatch: number;
    readonly autoHealed: number;
    readonly needsReview: number;
    readonly unrecoverable: number;
  };
}

interface BrepTopologyIndex {
  readonly min: Point;
  readonly max: Point;
  readonly diagonalMM: number;
  readonly loopById: ReadonlyMap<string, BrepLoop>;
  readonly coedgeById: ReadonlyMap<string, BrepCoedge>;
  readonly edgeById: ReadonlyMap<string, BrepEdge>;
  readonly faceById: ReadonlyMap<string, BrepFace>;
  readonly edgeToFaceIds: ReadonlyMap<string, readonly string[]>;
  readonly faceAdjacency: ReadonlyMap<string, readonly string[]>;
}

function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

function safeUnitPoint(v: Point): Point | undefined {
  const length = len(v);
  if (!Number.isFinite(length) || length <= 1e-12) return undefined;
  return unit(v);
}

function buildBrepTopologyIndex(brep: Brep): BrepTopologyIndex {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;

  for (let i = 0; i < brep.vertices.length; i++) {
    const p = brep.vertices[i].point;
    if (p[0] < minX) minX = p[0];
    if (p[1] < minY) minY = p[1];
    if (p[2] < minZ) minZ = p[2];
    if (p[0] > maxX) maxX = p[0];
    if (p[1] > maxY) maxY = p[1];
    if (p[2] > maxZ) maxZ = p[2];
  }
  const min: Point = Number.isFinite(minX) ? [minX, minY, minZ] : [0, 0, 0];
  const max: Point = Number.isFinite(maxX) ? [maxX, maxY, maxZ] : [1, 1, 1];
  const diagonalMM = Math.max(dist(min, max), 1e-3);

  const loopById = new Map<string, BrepLoop>();
  for (let i = 0; i < brep.loops.length; i++) loopById.set(brep.loops[i].id, brep.loops[i]);
  const coedgeById = new Map<string, BrepCoedge>();
  for (let i = 0; i < brep.coedges.length; i++) coedgeById.set(brep.coedges[i].id, brep.coedges[i]);
  const edgeById = new Map<string, BrepEdge>();
  for (let i = 0; i < brep.edges.length; i++) edgeById.set(brep.edges[i].id, brep.edges[i]);
  const faceById = new Map<string, BrepFace>();
  for (let i = 0; i < brep.faces.length; i++) faceById.set(brep.faces[i].id, brep.faces[i]);

  const edgeToFaceSet = new Map<string, Set<string>>();
  for (let i = 0; i < brep.coedges.length; i++) {
    const coedge = brep.coedges[i];
    const loop = loopById.get(coedge.loop);
    if (!loop) continue;
    let set = edgeToFaceSet.get(coedge.edge);
    if (!set) {
      set = new Set<string>();
      edgeToFaceSet.set(coedge.edge, set);
    }
    set.add(loop.face);
  }

  const edgeToFaceIds = new Map<string, readonly string[]>();
  const faceAdjSets = new Map<string, Set<string>>();
  for (let i = 0; i < brep.faces.length; i++) faceAdjSets.set(brep.faces[i].id, new Set<string>());

  for (const [edgeId, faceSet] of edgeToFaceSet.entries()) {
    const list = Array.from(faceSet);
    edgeToFaceIds.set(edgeId, list);
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        faceAdjSets.get(list[i])?.add(list[j]);
        faceAdjSets.get(list[j])?.add(list[i]);
      }
    }
  }

  const faceAdjacency = new Map<string, readonly string[]>();
  for (const [fid, adjSet] of faceAdjSets.entries()) {
    faceAdjacency.set(fid, Array.from(adjSet));
  }

  return {
    min,
    max,
    diagonalMM,
    loopById,
    coedgeById,
    edgeById,
    faceById,
    edgeToFaceIds,
    faceAdjacency,
  };
}

function normalizePointToBox(p: Point, min: Point, max: Point): Point {
  const dx = Math.max(max[0] - min[0], 1e-6);
  const dy = Math.max(max[1] - min[1], 1e-6);
  const dz = Math.max(max[2] - min[2], 1e-6);
  return [(p[0] - min[0]) / dx, (p[1] - min[1]) / dy, (p[2] - min[2]) / dz];
}

function estimateEdgeLengthMM(edge: BrepEdge): number {
  const [t0, t1] = curveDomain(edge.curve);
  const steps = 8;
  let total = 0;
  let prev = evaluateCurve(edge.curve, t0);
  for (let i = 1; i <= steps; i++) {
    const t = t0 + ((t1 - t0) * i) / steps;
    const curr = evaluateCurve(edge.curve, t);
    total += dist(prev, curr);
    prev = curr;
  }
  return total;
}

function estimateFaceAreaAndCentroid(
  face: BrepFace,
  index: BrepTopologyIndex,
): { readonly centroid: Point; readonly areaMM2: number; readonly bounds: { readonly min: Point; readonly max: Point } } {
  const polygon: Point[] = [];
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  const grow = (p: Point) => {
    if (p[0] < minX) minX = p[0];
    if (p[1] < minY) minY = p[1];
    if (p[2] < minZ) minZ = p[2];
    if (p[0] > maxX) maxX = p[0];
    if (p[1] > maxY) maxY = p[1];
    if (p[2] > maxZ) maxZ = p[2];
  };
  for (let li = 0; li < face.loops.length; li++) {
    const lp = index.loopById.get(face.loops[li]);
    if (!lp) continue;
    for (let ci = 0; ci < lp.coedges.length; ci++) {
      const coedge = index.coedgeById.get(lp.coedges[ci]);
      if (!coedge) continue;
      const edge = index.edgeById.get(coedge.edge);
      if (!edge) continue;
      const [t0, t1] = curveDomain(edge.curve);
      const startT = coedge.sense === 'forward' ? t0 : t1;
      const midT = 0.5 * (t0 + t1);
      const p0 = evaluateCurve(edge.curve, startT);
      const pm = evaluateCurve(edge.curve, midT);
      grow(p0);
      grow(pm);
      if (li === 0) {
        polygon.push(p0, pm);
      }
    }
  }
  let areaMM2 = 0;
  if (polygon.length >= 3) {
    const anchor = polygon[0];
    for (let i = 1; i < polygon.length - 1; i++) {
      areaMM2 += 0.5 * len(cross(sub(polygon[i], anchor), sub(polygon[i + 1], anchor)));
    }
  }

  let centroid: Point;
  if (face.surface.kind === 'facets') {
    const pos = face.surface.positions;
    const count = Math.floor(pos.length / 3);
    if (count > 0) {
      let sx = 0;
      let sy = 0;
      let sz = 0;
      for (let i = 0; i < count; i++) {
        const p: Point = [pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]];
        grow(p);
        sx += p[0];
        sy += p[1];
        sz += p[2];
      }
      centroid = [sx / count, sy / count, sz / count];
    } else {
      centroid = [0, 0, 0];
    }
  } else {
    const dom = surfaceDomain(face.surface);
    centroid = evaluateSurface(face.surface, 0.5 * (dom.u[0] + dom.u[1]), 0.5 * (dom.v[0] + dom.v[1]));
    grow(centroid);
  }
  const bounds = Number.isFinite(minX)
    ? { min: [minX, minY, minZ] as Point, max: [maxX, maxY, maxZ] as Point }
    : { min: centroid, max: centroid };
  return { centroid, areaMM2, bounds };
}

function descriptorNormalOrAxis(desc: AnalyticSurfaceDescriptor | null | undefined): Point | undefined {
  if (!desc) return undefined;
  if (desc.kind === 'plane') return desc.normal;
  if (desc.kind === 'cylinder' || desc.kind === 'cone' || desc.kind === 'torus') return desc.axis;
  return undefined;
}

function descriptorRadius(desc: AnalyticSurfaceDescriptor | null | undefined): number | undefined {
  if (!desc) return undefined;
  if (desc.kind === 'cylinder' || desc.kind === 'cone' || desc.kind === 'sphere') return desc.radius;
  if (desc.kind === 'torus') return desc.minorRadius;
  return undefined;
}

function descriptorOutward(desc: AnalyticSurfaceDescriptor | null | undefined): (1 | -1) | undefined {
  if (!desc || desc.kind === 'plane') return undefined;
  return desc.outward;
}

function descriptorAxisOrigin(
  desc: AnalyticSurfaceDescriptor | null | undefined,
  centroid: Point,
): Point | undefined {
  if (!desc) return undefined;
  if (desc.kind === 'cylinder' || desc.kind === 'cone' || desc.kind === 'torus') {
    const ax = safeUnitPoint(desc.axis);
    if (!ax) return undefined;
    const baseOrigin = desc.kind === 'torus' ? desc.center : desc.origin;
    const t = dot(sub(centroid, baseOrigin), ax);
    return [
      baseOrigin[0] + ax[0] * t,
      baseOrigin[1] + ax[1] * t,
      baseOrigin[2] + ax[2] * t,
    ];
  }
  return undefined;
}

/**
 * Returns true when two cylindrical face signatures belong to coaxial seam-split halves of the
 * same physical bore/boss (same axis line, radius, outward orientation, and overlapping axial span).
 */
export function areCoaxialSeamTwins(
  a: SemanticEntityInvariantSignature,
  b: SemanticEntityInvariantSignature,
  scaleMM: number,
  maxTiltDeg: number = TOPOKEY_V2_HEAL_DEFAULTS.maxTiltDeg,
): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'face') {
    if (a.surfaceKind !== 'cylinder' || b.surfaceKind !== 'cylinder') return false;
    if (a.outward !== undefined && b.outward !== undefined && a.outward !== b.outward) return false;
  } else {
    // Coaxial seam-split circular/curved rim edges (e.g. two half-circle arcs of the same hole/boss rim) (#3588).
    if (a.surfaceKind !== 'curve' || b.surfaceKind !== 'curve') return false;
  }
  if (!a.normalOrAxis || !b.normalOrAxis || !a.axisOrigin || !b.axisOrigin) return false;
  if (a.radiusMM === undefined || b.radiusMM === undefined) return false;
  const rTol = 1e-3 * Math.max(1, a.radiusMM, b.radiusMM);
  if (Math.abs(a.radiusMM - b.radiusMM) > rTol) return false;
  const cosLimit = Math.cos((Math.max(1, maxTiltDeg) * Math.PI) / 180);
  if (Math.abs(dot(a.normalOrAxis, b.normalOrAxis)) < cosLimit) return false;
  const delta = sub(b.axisOrigin, a.axisOrigin);
  const axial = dot(delta, a.normalOrAxis);
  const perpSq = Math.max(0, dot(delta, delta) - axial * axial);
  if (Math.sqrt(perpSq) > rTol) return false;
  return a.kind === 'edge'
    ? Math.abs(axial) <= Math.max(rTol, 1e-2)
    : Math.abs(axial) <= Math.max(scaleMM * 0.5, 1e-2);
}

function captureFaceSignatureFromIndex(face: BrepFace, index: BrepTopologyIndex): SemanticEntityInvariantSignature {
  const desc = analyticOfFace(face);
  const { centroid, areaMM2, bounds } = estimateFaceAreaAndCentroid(face, index);
  const relativeCentroid = normalizePointToBox(centroid, index.min, index.max);
  const surfaceKind = desc ? desc.kind : (face.surface.kind === 'facets' ? 'facet' : 'nurbs');
  const normalOrAxis = descriptorNormalOrAxis(desc);
  const axisOrigin = descriptorAxisOrigin(desc, centroid);
  const relativeAxisOrigin = axisOrigin ? normalizePointToBox(axisOrigin, index.min, index.max) : undefined;
  const radiusMM = descriptorRadius(desc);
  const outward = descriptorOutward(desc);

  const adjIds = index.faceAdjacency.get(face.id) ?? [];
  const neighborKinds: string[] = [];
  const neighborNormals: Point[] = [];
  for (let i = 0; i < adjIds.length; i++) {
    const neighbor = index.faceById.get(adjIds[i]);
    if (!neighbor) continue;
    const nd = analyticOfFace(neighbor);
    neighborKinds.push(nd ? nd.kind : (neighbor.surface.kind === 'facets' ? 'facet' : 'nurbs'));
    const nn = descriptorNormalOrAxis(nd);
    if (nn) neighborNormals.push(nn);
  }
  neighborKinds.sort();

  return {
    kind: 'face',
    entityId: face.id,
    entityName: face.name,
    centroid,
    relativeCentroid,
    normalOrAxis,
    ...(axisOrigin ? { axisOrigin } : {}),
    ...(relativeAxisOrigin ? { relativeAxisOrigin } : {}),
    surfaceKind,
    areaOrLengthMM: areaMM2,
    radiusMM,
    outward,
    neighborKinds,
    neighborNormals,
    adjacentEntityIds: adjIds,
    bounds,
  };
}

function captureEdgeSignatureFromIndex(edge: BrepEdge, index: BrepTopologyIndex): SemanticEntityInvariantSignature {
  const [t0, t1] = curveDomain(edge.curve);
  const p0 = evaluateCurve(edge.curve, t0);
  const pMid = evaluateCurve(edge.curve, 0.5 * (t0 + t1));
  const p1 = evaluateCurve(edge.curve, t1);
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let s = 0; s <= 4; s++) {
    const pt = evaluateCurve(edge.curve, t0 + ((t1 - t0) * s) / 4);
    if (pt[0] < minX) minX = pt[0];
    if (pt[1] < minY) minY = pt[1];
    if (pt[2] < minZ) minZ = pt[2];
    if (pt[0] > maxX) maxX = pt[0];
    if (pt[1] > maxY) maxY = pt[1];
    if (pt[2] > maxZ) maxZ = pt[2];
  }
  const bounds = { min: [minX, minY, minZ] as Point, max: [maxX, maxY, maxZ] as Point };
  const lengthMM = estimateEdgeLengthMM(edge);
  const chordDir = safeUnitPoint(sub(p1, p0));
  const surfaceKind = edge.curve.degree === 1 ? 'line' : 'curve';

  const adjFaceIds = index.edgeToFaceIds.get(edge.id) ?? [];
  const neighborKinds: string[] = [];
  const neighborNormals: Point[] = [];
  let curveAxis: Point | undefined;
  let curveAxisOrigin: Point | undefined;
  let curveRadiusMM: number | undefined;
  for (let i = 0; i < adjFaceIds.length; i++) {
    const nf = index.faceById.get(adjFaceIds[i]);
    if (!nf) continue;
    const nd = analyticOfFace(nf);
    neighborKinds.push(nd ? nd.kind : (nf.surface.kind === 'facets' ? 'facet' : 'nurbs'));
    const nn = descriptorNormalOrAxis(nd);
    if (nn) neighborNormals.push(nn);
    if (surfaceKind === 'curve' && nd && (nd.kind === 'cylinder' || nd.kind === 'cone' || nd.kind === 'torus') && !curveAxisOrigin) {
      curveAxis = nn;
      curveAxisOrigin = descriptorAxisOrigin(nd, pMid);
      curveRadiusMM = descriptorRadius(nd);
    }
  }
  neighborKinds.sort();
  const relativeAxisOrigin = curveAxisOrigin ? normalizePointToBox(curveAxisOrigin, index.min, index.max) : undefined;

  return {
    kind: 'edge',
    entityId: edge.id,
    entityName: edge.name,
    centroid: pMid,
    relativeCentroid: normalizePointToBox(pMid, index.min, index.max),
    normalOrAxis: surfaceKind === 'curve' && curveAxis ? curveAxis : chordDir,
    ...(curveAxisOrigin ? { axisOrigin: curveAxisOrigin } : {}),
    ...(relativeAxisOrigin ? { relativeAxisOrigin } : {}),
    surfaceKind,
    areaOrLengthMM: lengthMM,
    ...(curveRadiusMM !== undefined ? { radiusMM: curveRadiusMM } : {}),
    neighborKinds,
    neighborNormals,
    adjacentEntityIds: adjFaceIds,
    bounds,
  };
}

/**
 * Captures a geometric-invariant signature for a B-Rep face or edge (centroid, normalized centroid,
 * normal/axis, analytic surface kind, area/length, radius, and neighbor surface/normal multiset).
 */
export function captureSemanticEntitySignature(
  brep: Brep,
  kind: SemanticTnpEntityKind,
  entityRef: string,
): SemanticEntityInvariantSignature | null {
  const index = buildBrepTopologyIndex(brep);
  if (kind === 'face') {
    for (let i = 0; i < brep.faces.length; i++) {
      const f = brep.faces[i];
      if (f.id === entityRef || f.name === entityRef) {
        return captureFaceSignatureFromIndex(f, index);
      }
    }
    return null;
  }
  for (let i = 0; i < brep.edges.length; i++) {
    const e = brep.edges[i];
    if (e.id === entityRef || e.name === entityRef) {
      return captureEdgeSignatureFromIndex(e, index);
    }
  }
  return null;
}

function multisetJaccard(a: readonly string[], b: readonly string[]): number {
  if (a.length === 0 && b.length === 0) return 1;
  if (a.length === 0 || b.length === 0) return 0;
  const countsA = new Map<string, number>();
  for (let i = 0; i < a.length; i++) countsA.set(a[i], (countsA.get(a[i]) ?? 0) + 1);
  const countsB = new Map<string, number>();
  for (let i = 0; i < b.length; i++) countsB.set(b[i], (countsB.get(b[i]) ?? 0) + 1);

  const keys = new Set<string>([...countsA.keys(), ...countsB.keys()]);
  let intersection = 0;
  let union = 0;
  for (const k of keys) {
    const ca = countsA.get(k) ?? 0;
    const cb = countsB.get(k) ?? 0;
    intersection += Math.min(ca, cb);
    union += Math.max(ca, cb);
  }
  return union > 0 ? intersection / union : 1;
}

function neighborNormalSimilarity(a: readonly Point[], b: readonly Point[]): number {
  if (a.length === 0 && b.length === 0) return 1;
  if (a.length === 0 || b.length === 0) return 0.5;
  let sumA = 0;
  for (let i = 0; i < a.length; i++) {
    let best = 0;
    for (let j = 0; j < b.length; j++) {
      const sim = 0.5 * (dot(a[i], b[j]) + 1);
      if (sim > best) best = sim;
    }
    sumA += best;
  }
  return sumA / a.length;
}

function ratioSimilarity(a: number, b: number): number {
  const maxVal = Math.max(a, b);
  if (maxVal <= 1e-9) return 1;
  return clamp01(Math.min(a, b) / maxVal);
}

function edgeNeighborNormalSimilarity(a: readonly Point[], b: readonly Point[], maxTiltDeg: number): number {
  if (a.length === 0 && b.length === 0) return 1;
  if (a.length === 0 || b.length === 0) return 0.5;
  const tiltLimit = Math.max(1, maxTiltDeg);
  const pairAlign = (u: Point, v: Point): number => {
    const d = Math.max(-1, Math.min(1, dot(u, v)));
    const deg = (Math.acos(d) * 180) / Math.PI;
    if (deg <= tiltLimit) return 0.90 + 0.10 * (1 - deg / tiltLimit);
    const s = clamp01(0.5 * (d + 1));
    return 0.6 * s * s;
  };
  if (a.length === 2 && b.length === 2) {
    const direct = 0.5 * (pairAlign(a[0], b[0]) + pairAlign(a[1], b[1]));
    const swapped = 0.5 * (pairAlign(a[0], b[1]) + pairAlign(a[1], b[0]));
    return Math.max(direct, swapped);
  }
  let sumA = 0;
  for (let i = 0; i < a.length; i++) {
    let best = 0;
    for (let j = 0; j < b.length; j++) {
      const sim = pairAlign(a[i], b[j]);
      if (sim > best) best = sim;
    }
    sumA += best;
  }
  return sumA / a.length;
}

function scoreSemanticCandidate(
  expected: SemanticEntityInvariantSignature,
  candidate: SemanticEntityInvariantSignature,
  scaleMM: number,
  maxTiltDeg: number = TOPOKEY_V2_HEAL_DEFAULTS.maxTiltDeg,
): SemanticTnpRebindCandidate {
  const useAxisCenter =
    expected.kind === candidate.kind
    && expected.axisOrigin !== undefined
    && candidate.axisOrigin !== undefined;
  const expPt = useAxisCenter ? expected.axisOrigin! : expected.centroid;
  const candPt = useAxisCenter ? candidate.axisOrigin! : candidate.centroid;
  const expRel = useAxisCenter && expected.relativeAxisOrigin ? expected.relativeAxisOrigin : expected.relativeCentroid;
  const candRel = useAxisCenter && candidate.relativeAxisOrigin ? candidate.relativeAxisOrigin : candidate.relativeCentroid;

  const centroidDistanceMM = dist(expPt, candPt);
  const metricProx = Math.exp(-centroidDistanceMM / Math.max(scaleMM, 1e-3));
  const relDist = dist(expRel, candRel);
  const relProx = Math.exp(-relDist * 3.0);
  // Calibrated relative-BBox weighting (#3576/#3588): survives uniform resize, non-uniform stretch, and large translation shifts.
  const centroidProximity = 0.80 * relProx + 0.20 * metricProx;

  let normalAxisAlignment = 0.5;
  if (expected.normalOrAxis && candidate.normalOrAxis) {
    const rawDot = dot(expected.normalOrAxis, candidate.normalOrAxis);
    // Planes carry signed outward normals; edges & cylinder axes are orientation-invariant on sign.
    const signedAlign = expected.kind === 'face' && expected.surfaceKind === 'plane'
      ? Math.max(-1, Math.min(1, rawDot))
      : Math.min(1, Math.abs(rawDot));
    const angleDeg = (Math.acos(signedAlign) * 180) / Math.PI;
    const tiltLimit = Math.max(1, maxTiltDeg);
    if (angleDeg <= tiltLimit) {
      normalAxisAlignment = 0.90 + 0.10 * (1 - angleDeg / tiltLimit);
    } else {
      const cosFactor = expected.kind === 'face' && expected.surfaceKind === 'plane'
        ? clamp01(0.5 * (signedAlign + 1))
        : clamp01(signedAlign);
      normalAxisAlignment = 0.5 * cosFactor * cosFactor;
    }
  }

  let surfaceTypeMatch = expected.surfaceKind === candidate.surfaceKind ? 1.0 : 0.0;
  if (surfaceTypeMatch === 1.0 && expected.outward !== undefined && candidate.outward !== undefined && expected.outward !== candidate.outward) {
    surfaceTypeMatch = 0.25;
  }

  const areaLenSim = ratioSimilarity(expected.areaOrLengthMM, candidate.areaOrLengthMM);
  let areaRadiusRatio = areaLenSim;
  if (expected.radiusMM !== undefined && candidate.radiusMM !== undefined) {
    const radSim = ratioSimilarity(expected.radiusMM, candidate.radiusMM);
    areaRadiusRatio = 0.35 * areaLenSim + 0.65 * radSim;
  } else if (expected.radiusMM !== undefined || candidate.radiusMM !== undefined) {
    areaRadiusRatio = 0.4 * areaLenSim;
  }

  const kindJaccard = multisetJaccard(expected.neighborKinds, candidate.neighborKinds);
  const normSim = expected.kind === 'edge'
    ? edgeNeighborNormalSimilarity(expected.neighborNormals, candidate.neighborNormals, maxTiltDeg)
    : neighborNormalSimilarity(expected.neighborNormals, candidate.neighborNormals);
  const neighborSignature = expected.kind === 'edge'
    ? 0.35 * kindJaccard + 0.65 * normSim
    : 0.5 * kindJaccard + 0.5 * normSim;

  const totalScore = expected.kind === 'edge'
    ? clamp01(
        0.26 * centroidProximity +
        0.22 * normalAxisAlignment +
        0.18 * surfaceTypeMatch +
        0.08 * areaRadiusRatio +
        0.26 * neighborSignature,
      )
    : clamp01(
        0.28 * centroidProximity +
        0.28 * normalAxisAlignment +
        0.20 * surfaceTypeMatch +
        0.10 * areaRadiusRatio +
        0.14 * neighborSignature,
      );

  return {
    entityId: candidate.entityId,
    entityName: candidate.entityName,
    score: totalScore,
    breakdown: {
      centroidProximity,
      normalAxisAlignment,
      surfaceTypeMatch,
      areaRadiusRatio,
      neighborSignature,
      totalScore,
    },
    centroidDistanceMM,
    centroid: candidate.centroid,
    normal: candidate.normalOrAxis ?? null,
    bounds: candidate.bounds ?? { min: candidate.centroid, max: candidate.centroid },
  };
}

function buildHealingDiagnostic(
  originalRef: string,
  kind: SemanticTnpEntityKind,
  status: SemanticTnpHealStatus,
  reboundEntityId: string | null,
  reboundEntityName: string | null,
  confidence: number,
  margin: number,
  autoAcceptConfidence: number,
  location: Point,
  topCandidates: readonly SemanticTnpRebindCandidate[],
): KernelDiagnostic {
  const diagnosticCode =
    status === 'exact-match'
      ? 'TNP_REF_EXACT'
      : status === 'auto-healed'
        ? 'TNP_REF_AUTO_HEALED'
        : status === 'needs-review'
          ? 'TNP_REF_NEEDS_REVIEW'
          : 'TNP_REF_UNRECOVERABLE';

  const recoveryHint =
    status === 'exact-match'
      ? `Reference '${originalRef}' matched existing ${kind} directly.`
      : status === 'auto-healed'
        ? `Auto-healed broken ${kind} reference '${originalRef}' to '${reboundEntityName ?? reboundEntityId}' (confidence ${(confidence * 100).toFixed(1)}%). Review or accept in 1 click.`
        : status === 'needs-review'
          ? `Broken ${kind} reference '${originalRef}' has candidate '${reboundEntityName ?? reboundEntityId}' (confidence ${(confidence * 100).toFixed(1)}%, margin ${(margin * 100).toFixed(1)}%). Confirm or re-pick in Studio.`
          : `Could not recover broken ${kind} reference '${originalRef}' above minimum geometric confidence. Re-select target ${kind} manually.`;

  const entityIds = reboundEntityId ? [originalRef, reboundEntityId] : [originalRef];
  return {
    diagnosticCode,
    entityIds,
    measured: Number(confidence.toFixed(6)),
    limit: autoAcceptConfidence,
    unit: 'ratio',
    location: [location[0], location[1], location[2]],
    recoveryHint,
    context: {
      tnpHeal: {
        originalRef,
        kind,
        status,
        reboundEntityId,
        reboundEntityName,
        confidence,
        margin,
        candidateCount: topCandidates.length,
        topBreakdown: topCandidates[0]?.breakdown ?? null,
        candidates: topCandidates.map(c => ({
          id: c.entityName ?? c.entityId,
          entityId: c.entityId,
          ...(c.entityName !== undefined ? { name: c.entityName } : {}),
          score: Number(c.score.toFixed(6)),
          centroid: c.centroid,
          normal: c.normal,
          bounds: c.bounds,
        })),
      },
      brokenReference: {
        missingTargetId: originalRef,
        expectedKind: kind,
        candidates: topCandidates.map(c => ({
          id: c.entityName ?? c.entityId,
          entityId: c.entityId,
          ...(c.entityName !== undefined ? { name: c.entityName } : {}),
          score: Number(c.score.toFixed(6)),
          centroid: c.centroid,
          normal: c.normal,
          bounds: c.bounds,
        })),
      },
    },
  };
}

/**
 * Rebinds a single expected semantic entity signature against pre-extracted candidate signatures
 * (shared single source of truth for both B-Rep healing and `@barocss/cad-model` live `rematch.ts`).
 */
export function healSemanticSignatureAgainstCandidates(
  signature: SemanticEntityInvariantSignature,
  candidateSignatures: readonly SemanticEntityInvariantSignature[],
  options: SemanticTnpHealOptions = {},
  reservedIds?: ReadonlySet<string>,
): SemanticTnpHealReceipt {
  const autoAcceptConfidence = options.autoAcceptConfidence ?? TOPOKEY_V2_HEAL_DEFAULTS.autoAcceptConfidence;
  const reviewConfidence = options.reviewConfidence ?? TOPOKEY_V2_HEAL_DEFAULTS.reviewConfidence;
  const minMargin = options.minMargin ?? TOPOKEY_V2_HEAL_DEFAULTS.minMargin;
  const minAutoAcceptProximity = options.minAutoAcceptProximity ?? TOPOKEY_V2_HEAL_DEFAULTS.minAutoAcceptProximity;
  const maxCandidates = options.maxCandidates ?? 3;
  const maxTiltDeg = options.maxTiltDeg ?? TOPOKEY_V2_HEAL_DEFAULTS.maxTiltDeg;
  const coaxialEquiv = options.coaxialSeamEquivalence ?? TOPOKEY_V2_HEAL_DEFAULTS.coaxialSeamEquivalence;
  const scaleMM = options.scaleMM ?? 10.0;
  const originalRef = signature.entityName ?? signature.entityId;

  // 1. Check exact ID/name match first, guarded by both auto-accept score and positional proximity (#3600)
  // so a reused ID/name on a distant sibling face/edge cannot silently pass as an exact match.
  for (let i = 0; i < candidateSignatures.length; i++) {
    const candSig = candidateSignatures[i];
    if (candSig.kind !== signature.kind) continue;
    if (candSig.entityId === signature.entityId || (signature.entityName && candSig.entityName === signature.entityName)) {
      const scored = scoreSemanticCandidate(signature, candSig, scaleMM, maxTiltDeg);
      if (scored.score >= autoAcceptConfidence && scored.breakdown.centroidProximity >= minAutoAcceptProximity) {
        const diagnostic = buildHealingDiagnostic(
          originalRef,
          signature.kind,
          'exact-match',
          candSig.entityId,
          candSig.entityName ?? null,
          scored.score,
          1.0,
          autoAcceptConfidence,
          candSig.centroid,
          [scored],
        );
        return {
          originalRef,
          kind: signature.kind,
          status: 'exact-match',
          reboundEntityId: candSig.entityId,
          reboundEntityName: candSig.entityName ?? null,
          confidence: scored.score,
          margin: 1.0,
          topCandidates: [scored],
          diagnostic,
        };
      }
    }
  }

  // 2. Score all geometric candidates
  const scoredPairs: { readonly scored: SemanticTnpRebindCandidate; readonly sig: SemanticEntityInvariantSignature }[] = [];
  for (let i = 0; i < candidateSignatures.length; i++) {
    const candSig = candidateSignatures[i];
    if (candSig.kind !== signature.kind) continue;
    if (reservedIds?.has(candSig.entityId)) continue;
    scoredPairs.push({
      scored: scoreSemanticCandidate(signature, candSig, scaleMM, maxTiltDeg),
      sig: candSig,
    });
  }

  scoredPairs.sort((a, b) =>
    b.scored.score - a.scored.score
    || a.scored.centroidDistanceMM - b.scored.centroidDistanceMM
    || (a.scored.entityName ?? a.scored.entityId).localeCompare(b.scored.entityName ?? b.scored.entityId),
  );

  const topCandidates = scoredPairs.slice(0, maxCandidates).map(p => p.scored);
  const bestPair = scoredPairs[0] ?? null;
  const best = bestPair?.scored ?? null;

  // Compute margin against the highest-scoring NON-COAXIAL competing candidate so seam-split halves
  // of the same physical cylinder do not falsely trigger ambiguity against each other (#3576).
  let competitor: SemanticTnpRebindCandidate | null = null;
  if (bestPair) {
    for (let i = 1; i < scoredPairs.length; i++) {
      const other = scoredPairs[i];
      if (coaxialEquiv && areCoaxialSeamTwins(bestPair.sig, other.sig, scaleMM, maxTiltDeg)) {
        continue;
      }
      competitor = other.scored;
      break;
    }
  }

  const confidence = best ? best.score : 0;
  // Never fabricate a positive margin from `best.score` when only a single non-coaxial candidate exists (#3600):
  // without a competing candidate to separate against, geometric fallback defaults to `needs-review`,
  // except when a single-entity solid (e.g. a full 360-deg sphere) matches identically at 0.0 mm / >= 0.99 (#3621).
  const isExactLoneMatch =
    best !== null
    && competitor === null
    && confidence >= 0.99
    && best.breakdown.centroidProximity >= 0.99
    && best.centroidDistanceMM <= Math.max(1e-3, scaleMM * 1e-4);
  const margin = best && competitor ? best.score - competitor.score : isExactLoneMatch ? 1.0 : 0;
  const hasPositionalSupport = best !== null && best.breakdown.centroidProximity >= minAutoAcceptProximity;

  let status: SemanticTnpHealStatus = 'unrecoverable';
  if (best && (competitor || isExactLoneMatch) && confidence >= autoAcceptConfidence && margin >= minMargin && hasPositionalSupport) {
    status = 'auto-healed';
  } else if (best && confidence >= reviewConfidence) {
    status = 'needs-review';
  }

  const reboundEntityId = status === 'unrecoverable' ? null : best?.entityId ?? null;
  const reboundEntityName = status === 'unrecoverable' ? null : best?.entityName ?? null;
  const diagnostic = buildHealingDiagnostic(
    originalRef,
    signature.kind,
    status,
    reboundEntityId,
    reboundEntityName,
    confidence,
    margin,
    autoAcceptConfidence,
    signature.centroid,
    topCandidates,
  );

  return {
    originalRef,
    kind: signature.kind,
    status,
    reboundEntityId,
    reboundEntityName,
    confidence,
    margin,
    topCandidates,
    diagnostic,
  };
}

function healSingleReferenceWithIndex(
  brep: Brep,
  index: BrepTopologyIndex,
  signature: SemanticEntityInvariantSignature,
  options: SemanticTnpHealOptions,
  reservedIds?: ReadonlySet<string>,
): SemanticTnpHealReceipt {
  const scaleMM = options.scaleMM ?? Math.max(index.diagonalMM * 0.25, 1.0);
  const candidateSigs: SemanticEntityInvariantSignature[] = [];
  if (signature.kind === 'face') {
    for (let i = 0; i < brep.faces.length; i++) {
      candidateSigs.push(captureFaceSignatureFromIndex(brep.faces[i], index));
    }
  } else {
    for (let i = 0; i < brep.edges.length; i++) {
      candidateSigs.push(captureEdgeSignatureFromIndex(brep.edges[i], index));
    }
  }
  return healSemanticSignatureAgainstCandidates(
    signature,
    candidateSigs,
    { ...options, scaleMM },
    reservedIds,
  );
}

/**
 * Rebinds a single broken downstream face/edge reference onto `targetBrep` using geometric-invariant
 * scoring (centroid proximity, normal/axis alignment, surface type, area/radius ratio, neighbor signature)
 * and emits a structured `KernelDiagnostic` healing receipt.
 */
export function healBrokenSemanticReference(
  targetBrep: Brep,
  signature: SemanticEntityInvariantSignature,
  options: SemanticTnpHealOptions = {},
): SemanticTnpHealReceipt {
  const index = buildBrepTopologyIndex(targetBrep);
  return healSingleReferenceWithIndex(targetBrep, index, signature, options);
}

/**
 * Batch-heals multiple broken downstream face/edge references onto `targetBrep` while preventing
 * duplicate bindings across distinct references, returning all receipts and `KernelDiagnostic` entries.
 */
export function healBrokenSemanticReferencesBatch(
  targetBrep: Brep,
  signatures: readonly SemanticEntityInvariantSignature[],
  options: SemanticTnpHealOptions = {},
): SemanticTnpBatchHealResult {
  const index = buildBrepTopologyIndex(targetBrep);
  const reservedFaceIds = new Set<string>();
  const reservedEdgeIds = new Set<string>();
  const receipts: SemanticTnpHealReceipt[] = [];
  const diagnostics: KernelDiagnostic[] = [];

  let exactMatch = 0;
  let autoHealed = 0;
  let needsReview = 0;
  let unrecoverable = 0;

  for (let i = 0; i < signatures.length; i++) {
    const sig = signatures[i];
    const reserved = sig.kind === 'face' ? reservedFaceIds : reservedEdgeIds;
    const receipt = healSingleReferenceWithIndex(targetBrep, index, sig, options, reserved);
    if (receipt.reboundEntityId && (receipt.status === 'exact-match' || receipt.status === 'auto-healed')) {
      reserved.add(receipt.reboundEntityId);
    }
    receipts.push(receipt);
    diagnostics.push(receipt.diagnostic);
    if (receipt.status === 'exact-match') exactMatch++;
    else if (receipt.status === 'auto-healed') autoHealed++;
    else if (receipt.status === 'needs-review') needsReview++;
    else unrecoverable++;
  }

  return {
    receipts,
    diagnostics,
    summary: {
      total: signatures.length,
      exactMatch,
      autoHealed,
      needsReview,
      unrecoverable,
    },
  };
}
