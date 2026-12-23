import { cross, dist, dot, len, sub, unit } from '../core/vec3.js';
import { curveDomain, evaluateCurve, evaluateSurface, surfaceDomain } from '../core/math.js';
import type { KernelDiagnostic } from '../core/barocss-error.js';
import type { Point } from '../types.js';
import { analyticOfFace, type AnalyticSurfaceDescriptor } from './analytic-descriptor.js';
import type { Brep, BrepCoedge, BrepEdge, BrepFace, BrepLoop } from './brep-core.js';
import { tessellateBrepWithParameters } from './brep-tessellate.js';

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
  /** Boundary edge IDs bounding a face (`edge ∈ ∂face`), enabling coupled face-edge incidence verification in batch healing. */
  readonly boundaryEdgeIds?: readonly string[];
  /** Optional world-space user pick anchor on the entity for co-surface Boolean split island disambiguation. */
  readonly pickPoint?: Point;
  /** Optional normalized `[0, 1]^3` pick anchor inside the B-Rep AABB for co-surface split island containment. */
  readonly relativePickPoint?: Point;
  readonly bounds?: { readonly min: Point; readonly max: Point };
  /** Normalized `[0, 1]^3` trimmed entity bounding box inside the B-Rep AABB. */
  readonly relativeBounds?: { readonly min: Point; readonly max: Point };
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
  readonly brep: Brep;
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
    brep,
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
  desc?: AnalyticSurfaceDescriptor | null,
): {
  readonly centroid: Point;
  readonly areaMM2: number;
  readonly bounds: { readonly min: Point; readonly max: Point };
  readonly boundaryEdgeIds: readonly string[];
} {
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

  const loopPolys: { readonly kind: 'outer' | 'inner'; readonly poly: Point[] }[] = [];
  const boundaryEdgeSet = new Set<string>();
  for (let li = 0; li < face.loops.length; li++) {
    const lp = index.loopById.get(face.loops[li]);
    if (!lp) continue;
    const poly: Point[] = [];
    for (let ci = 0; ci < lp.coedges.length; ci++) {
      const coedge = index.coedgeById.get(lp.coedges[ci]);
      if (!coedge) continue;
      const edge = index.edgeById.get(coedge.edge);
      if (!edge) continue;
      boundaryEdgeSet.add(edge.id);
      const [t0, t1] = curveDomain(edge.curve);
      const steps = edge.curve.degree === 1 && edge.curve.controlPoints.length === 2 ? 2 : 8;
      for (let s = 0; s < steps; s++) {
        const frac = coedge.sense === 'forward' ? s / steps : 1 - s / steps;
        const p = evaluateCurve(edge.curve, t0 + (t1 - t0) * frac);
        grow(p);
        poly.push(p);
      }
      const pEnd = evaluateCurve(edge.curve, coedge.sense === 'forward' ? t1 : t0);
      grow(pEnd);
    }
    if (poly.length >= 3) {
      loopPolys.push({ kind: lp.kind, poly });
    }
  }
  const boundaryEdgeIds = Array.from(boundaryEdgeSet);

  if (face.surface.kind === 'facets') {
    const pos = face.surface.positions;
    const idx = face.surface.indices;
    const count = Math.floor(pos.length / 3);
    let centroid: Point = [0, 0, 0];
    let areaMM2 = 0;
    if (count > 0) {
      let sx = 0, sy = 0, sz = 0;
      for (let i = 0; i < count; i++) {
        const p: Point = [pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]];
        grow(p);
        sx += p[0]; sy += p[1]; sz += p[2];
      }
      centroid = [sx / count, sy / count, sz / count];
    }
    // Exact mesh triangle area sum (and area-weighted centroid) so concavity and inner holes are exact (#5011).
    let ax = 0, ay = 0, az = 0;
    for (let t = 0; t + 2 < idx.length; t += 3) {
      const ia = idx[t] * 3, ib = idx[t + 1] * 3, ic = idx[t + 2] * 3;
      if (ia + 2 >= pos.length || ib + 2 >= pos.length || ic + 2 >= pos.length) continue;
      const ux = pos[ib] - pos[ia], uy = pos[ib + 1] - pos[ia + 1], uz = pos[ib + 2] - pos[ia + 2];
      const vx = pos[ic] - pos[ia], vy = pos[ic + 1] - pos[ia + 1], vz = pos[ic + 2] - pos[ia + 2];
      const triArea = 0.5 * Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
      areaMM2 += triArea;
      ax += ((pos[ia] + pos[ib] + pos[ic]) / 3) * triArea;
      ay += ((pos[ia + 1] + pos[ib + 1] + pos[ic + 1]) / 3) * triArea;
      az += ((pos[ia + 2] + pos[ib + 2] + pos[ic + 2]) / 3) * triArea;
    }
    if (areaMM2 > 1e-12) {
      centroid = [ax / areaMM2, ay / areaMM2, az / areaMM2];
    } else if (loopPolys.length > 0) {
      const outer = loopPolys[0].poly;
      const anchor = outer[0];
      for (let i = 1; i < outer.length - 1; i++) {
        areaMM2 += 0.5 * len(cross(sub(outer[i], anchor), sub(outer[i + 1], anchor)));
      }
    }
    const bounds = Number.isFinite(minX)
      ? { min: [minX, minY, minZ] as Point, max: [maxX, maxY, maxZ] as Point }
      : { min: centroid, max: centroid };
    return { centroid, areaMM2, bounds, boundaryEdgeIds };
  }

  // Planar faces: exact Signed Green's Theorem over trimmed outer (+) and inner hole (-) loops!
  // Eliminates untrimmed NURBS `evaluateSurface(0.5, 0.5)` aliasing when Boolean cuts split a face into co-surface islands.
  let planeNormal: Point | undefined = desc?.kind === 'plane' ? safeUnitPoint(desc.normal) : undefined;
  if (!planeNormal && !desc && face.surface.kind === 'surface' && face.surface.degreeU === 1 && face.surface.degreeV === 1 && loopPolys.length > 0) {
    // Newell's polygon normal for degree-(1,1) bilinear planar faces without explicit analytic descriptor
    const outer = loopPolys[0].poly;
    let nx = 0, ny = 0, nz = 0;
    for (let i = 0; i < outer.length; i++) {
      const c = outer[i], n = outer[(i + 1) % outer.length];
      nx += (c[1] - n[1]) * (c[2] + n[2]);
      ny += (c[2] - n[2]) * (c[0] + n[0]);
      nz += (c[0] - n[0]) * (c[1] + n[1]);
    }
    planeNormal = safeUnitPoint([nx, ny, nz]);
  }

  if (planeNormal && loopPolys.length > 0) {
    const refOrigin = loopPolys[0].poly[0];
    const seed: Point = Math.abs(planeNormal[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
    const uAx = safeUnitPoint(cross(seed, planeNormal)) ?? [1, 0, 0];
    const vAx = cross(planeNormal, uAx);

    let totalSignedA = 0;
    let cx2 = 0;
    let cy2 = 0;
    for (let li = 0; li < loopPolys.length; li++) {
      const lp = loopPolys[li];
      const nPts = lp.poly.length;
      let a2 = 0, mx = 0, my = 0;
      for (let i = 0; i < nPts; i++) {
        const d0 = sub(lp.poly[i], refOrigin);
        const d1 = sub(lp.poly[(i + 1) % nPts], refOrigin);
        const x0 = dot(d0, uAx), y0 = dot(d0, vAx);
        const x1 = dot(d1, uAx), y1 = dot(d1, vAx);
        const cr = x0 * y1 - x1 * y0;
        a2 += cr;
        mx += (x0 + x1) * cr;
        my += (y0 + y1) * cr;
      }
      const sgn = lp.kind === 'inner' ? -Math.sign(a2 || 1) : Math.sign(a2 || 1);
      totalSignedA += 0.5 * a2 * sgn;
      cx2 += (mx / 6) * sgn;
      cy2 += (my / 6) * sgn;
    }

    if (Math.abs(totalSignedA) > 1e-9) {
      const areaMM2 = Math.abs(totalSignedA);
      const uc = cx2 / totalSignedA;
      const vc = cy2 / totalSignedA;
      const centroid: Point = [
        refOrigin[0] + uAx[0] * uc + vAx[0] * vc,
        refOrigin[1] + uAx[1] * uc + vAx[1] * vc,
        refOrigin[2] + uAx[2] * uc + vAx[2] * vc,
      ];
      const bounds = Number.isFinite(minX)
        ? { min: [minX, minY, minZ] as Point, max: [maxX, maxY, maxZ] as Point }
        : { min: centroid, max: centroid };
      return { centroid, areaMM2, bounds, boundaryEdgeIds };
    }
  }

  // Curved surfaces: compute area from single-face tessellation (respecting surface curvature and inner holes, #5011)
  // and arc-length-weighted trimmed boundary centroid when non-degenerate loops exist.
  let areaMM2 = 0;
  try {
    const { mesh } = tessellateBrepWithParameters(index.brep, { segmentsPerQuarter: 16 }, new Set([face.id]));
    const mf = mesh.faces.find(f => f.faceId === face.id);
    if (mf && mf.indexCount >= 3) {
      const pos = mesh.positions, ix = mesh.indices;
      const end = mf.indexOffset + mf.indexCount;
      for (let t = mf.indexOffset; t + 2 < end; t += 3) {
        const ia = ix[t] * 3, ib = ix[t + 1] * 3, ic = ix[t + 2] * 3;
        const ux = pos[ib] - pos[ia], uy = pos[ib + 1] - pos[ia + 1], uz = pos[ib + 2] - pos[ia + 2];
        const vx = pos[ic] - pos[ia], vy = pos[ic + 1] - pos[ia + 1], vz = pos[ic + 2] - pos[ia + 2];
        areaMM2 += 0.5 * Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
      }
    }
  } catch {
    // Fallback to chord fan only when a malformed/un-tessellatable face cannot be meshed.
    if (loopPolys.length > 0) {
      const outer = loopPolys[0].poly;
      const anchor = outer[0];
      for (let i = 1; i < outer.length - 1; i++) {
        areaMM2 += 0.5 * len(cross(sub(outer[i], anchor), sub(outer[i + 1], anchor)));
      }
    }
  }
  let centroid: Point;
  if (loopPolys.length > 0 && boundaryEdgeIds.length >= 2) {
    let sx = 0, sy = 0, sz = 0, wSum = 0;
    for (let li = 0; li < loopPolys.length; li++) {
      const poly = loopPolys[li].poly;
      for (let i = 0; i < poly.length; i++) {
        const a = poly[i], b = poly[(i + 1) % poly.length];
        const segLen = dist(a, b);
        sx += 0.5 * (a[0] + b[0]) * segLen;
        sy += 0.5 * (a[1] + b[1]) * segLen;
        sz += 0.5 * (a[2] + b[2]) * segLen;
        wSum += segLen;
      }
    }
    if (wSum > 1e-9) {
      centroid = [sx / wSum, sy / wSum, sz / wSum];
    } else {
      const dom = surfaceDomain(face.surface);
      centroid = evaluateSurface(face.surface, 0.5 * (dom.u[0] + dom.u[1]), 0.5 * (dom.v[0] + dom.v[1]));
      grow(centroid);
    }
  } else {
    const dom = surfaceDomain(face.surface);
    centroid = evaluateSurface(face.surface, 0.5 * (dom.u[0] + dom.u[1]), 0.5 * (dom.v[0] + dom.v[1]));
    grow(centroid);
  }
  const bounds = Number.isFinite(minX)
    ? { min: [minX, minY, minZ] as Point, max: [maxX, maxY, maxZ] as Point }
    : { min: centroid, max: centroid };
  return { centroid, areaMM2, bounds, boundaryEdgeIds };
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

function captureFaceSignatureFromIndex(
  face: BrepFace,
  index: BrepTopologyIndex,
  pickPoint?: Point,
): SemanticEntityInvariantSignature {
  const desc = analyticOfFace(face);
  const { centroid, areaMM2, bounds, boundaryEdgeIds } = estimateFaceAreaAndCentroid(face, index, desc);
  const relativeCentroid = normalizePointToBox(centroid, index.min, index.max);
  const relativeBounds = {
    min: normalizePointToBox(bounds.min, index.min, index.max),
    max: normalizePointToBox(bounds.max, index.min, index.max),
  };
  const relativePickPoint = pickPoint ? normalizePointToBox(pickPoint, index.min, index.max) : undefined;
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
    boundaryEdgeIds,
    ...(pickPoint ? { pickPoint } : {}),
    ...(relativePickPoint ? { relativePickPoint } : {}),
    bounds,
    relativeBounds,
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
  options?: { readonly pickPoint?: Point; readonly relativePickPoint?: Point },
): SemanticEntityInvariantSignature | null {
  const index = buildBrepTopologyIndex(brep);
  if (kind === 'face') {
    for (let i = 0; i < brep.faces.length; i++) {
      const f = brep.faces[i];
      if (f.id === entityRef || f.name === entityRef) {
        const sig = captureFaceSignatureFromIndex(f, index, options?.pickPoint);
        if (options?.relativePickPoint && !sig.relativePickPoint) {
          return { ...sig, relativePickPoint: options.relativePickPoint };
        }
        return sig;
      }
    }
    return null;
  }
  for (let i = 0; i < brep.edges.length; i++) {
    const e = brep.edges[i];
    if (e.id === entityRef || e.name === entityRef) {
      const sig = captureEdgeSignatureFromIndex(e, index);
      if (options?.pickPoint || options?.relativePickPoint) {
        const relativePickPoint = options.relativePickPoint
          ?? (options.pickPoint ? normalizePointToBox(options.pickPoint, index.min, index.max) : undefined);
        return {
          ...sig,
          ...(options.pickPoint ? { pickPoint: options.pickPoint } : {}),
          ...(relativePickPoint ? { relativePickPoint } : {}),
        };
      }
      return sig;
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
  const draftLimit = Math.max(tiltLimit + 17, 32);
  const pairAlign = (u: Point, v: Point): number => {
    const d = Math.max(-1, Math.min(1, dot(u, v)));
    const deg = (Math.acos(d) * 180) / Math.PI;
    if (deg <= tiltLimit) return 0.90 + 0.10 * (1 - deg / tiltLimit);
    if (deg <= draftLimit) return 0.90 - 0.22 * ((deg - tiltLimit) / (draftLimit - tiltLimit));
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
  let centroidProximity = 0.80 * relProx + 0.20 * metricProx;

  // When a normalized user pick anchor is captured (`relativePickPoint`) and the candidate carries trimmed
  // `relativeBounds`, blend trimmed-island containment so co-surface Boolean splits select the island under the pick!
  if (expected.relativePickPoint && candidate.relativeBounds) {
    let gap2 = 0;
    for (let k = 0; k < 3; k++) {
      const v = expected.relativePickPoint[k];
      const lo = candidate.relativeBounds.min[k] - 0.02;
      const hi = candidate.relativeBounds.max[k] + 0.02;
      if (v < lo) gap2 += (lo - v) * (lo - v);
      else if (v > hi) gap2 += (v - hi) * (v - hi);
    }
    const pickContainment = Math.exp(-6.0 * Math.sqrt(gap2));
    centroidProximity = 0.55 * centroidProximity + 0.45 * pickContainment;
  }

  let normalAxisAlignment = 0.5;
  if (expected.normalOrAxis && candidate.normalOrAxis) {
    const rawDot = dot(expected.normalOrAxis, candidate.normalOrAxis);
    // Planes carry signed outward normals; edges & cylinder axes are orientation-invariant on sign.
    const signedAlign = expected.kind === 'face' && expected.surfaceKind === 'plane'
      ? Math.max(-1, Math.min(1, rawDot))
      : Math.min(1, Math.abs(rawDot));
    const angleDeg = (Math.acos(signedAlign) * 180) / Math.PI;
    const tiltLimit = Math.max(1, maxTiltDeg);
    const draftLimit = Math.max(tiltLimit + 17, 32);
    if (angleDeg <= tiltLimit) {
      normalAxisAlignment = 0.90 + 0.10 * (1 - angleDeg / tiltLimit);
    } else if (angleDeg <= draftLimit) {
      // Smooth C0 draft ramp (15° -> 32°) so upstream 20°–26° draft insertions survive TNP healing without a 15° cliff.
      normalAxisAlignment = 0.90 - 0.22 * ((angleDeg - tiltLimit) / (draftLimit - tiltLimit));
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

const LOCALIZED_ANALYTIC_SURFACES = new Set(['cylinder', 'cone', 'torus', 'sphere', 'circle', 'arc']);

function aabbsDisjoint(
  a: { readonly min: Point; readonly max: Point } | undefined,
  b: { readonly min: Point; readonly max: Point } | undefined,
  eps: number = 1e-6,
): boolean {
  if (!a || !b) return false;
  for (let k = 0; k < 3; k++) {
    if (a.max[k] < b.min[k] - eps || b.max[k] < a.min[k] - eps) return true;
  }
  return false;
}

function aabbMaxExtent(bounds: { readonly min: Point; readonly max: Point } | undefined): number {
  if (!bounds) return 0;
  return Math.max(
    Math.abs(bounds.max[0] - bounds.min[0]),
    Math.abs(bounds.max[1] - bounds.min[1]),
    Math.abs(bounds.max[2] - bounds.min[2]),
  );
}

function aabbDiag(bounds: { readonly min: Point; readonly max: Point } | undefined): number {
  if (!bounds) return 0;
  return Math.hypot(
    bounds.max[0] - bounds.min[0],
    bounds.max[1] - bounds.min[1],
    bounds.max[2] - bounds.min[2],
  );
}

/**
 * Feature-local displacement gate (#5170): prevents a deleted localized feature (e.g. a hole or boss)
 * from silently auto-healing onto an unrelated neighboring feature on a large body when their
 * normalized bounding boxes have zero overlap and lateral/centroid displacement exceeds feature size.
 * Preserves auto-healing under whole-body translation, uniform/non-uniform resize (where relativeBounds
 * still overlap), and small local parametric shifts within feature span.
 */
function exceedsLocalizedFeatureDisplacementGate(
  expected: SemanticEntityInvariantSignature,
  candidate: SemanticEntityInvariantSignature,
  centroidDistanceMM: number,
  scaleMM: number,
): boolean {
  const relDisjoint = aabbsDisjoint(expected.relativeBounds, candidate.relativeBounds, 1e-6);
  if (!relDisjoint) return false;
  const worldDisjoint = aabbsDisjoint(expected.bounds, candidate.bounds, 1e-6);
  if (!worldDisjoint) return false;
  const bodyDiagApprox = Math.max(scaleMM * 4.0, 1e-3);
  const expDiag = aabbDiag(expected.bounds);
  // Gate applies to localized features whose AABB diagonal is small relative to the host body (< 15% of body diagonal)
  // so legitimate parametric moves of major features on compact parts remain auto-healed, while deleted small
  // holes/bosses on large plates cannot silently hijack an unrelated neighboring feature.
  const isSmallLocalEntity = expected.bounds !== undefined && expDiag > 0 && expDiag < 0.15 * bodyDiagApprox;
  if (!isSmallLocalEntity) return false;

  const localSpanMM = Math.max(aabbMaxExtent(expected.bounds), 1e-3);
  if (
    LOCALIZED_ANALYTIC_SURFACES.has(expected.surfaceKind)
    && expected.radiusMM !== undefined
    && Number.isFinite(expected.radiusMM)
    && expected.radiusMM > 0
  ) {
    let lateralDistanceMM = centroidDistanceMM;
    if (
      (expected.surfaceKind === 'cylinder' || expected.surfaceKind === 'cone')
      && expected.normalOrAxis
      && expected.axisOrigin
      && candidate.axisOrigin
    ) {
      const dVec = sub(candidate.axisOrigin, expected.axisOrigin);
      const axial = dot(dVec, expected.normalOrAxis);
      const perpSq = Math.max(0, dot(dVec, dVec) - axial * axial);
      lateralDistanceMM = Math.sqrt(perpSq);
    }
    const shiftThresholdMM = Math.max(3 * expected.radiusMM, localSpanMM);
    if (lateralDistanceMM > shiftThresholdMM) {
      return true;
    }
  }

  return centroidDistanceMM > 1.5 * localSpanMM;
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
  if (!signature || typeof signature !== 'object' || typeof signature.kind !== 'string') {
    throw new RangeError('healSemanticSignatureAgainstCandidates: signature must be a valid SemanticEntityInvariantSignature');
  }
  if (!Array.isArray(candidateSignatures)) {
    throw new RangeError('healSemanticSignatureAgainstCandidates: candidateSignatures must be an array');
  }
  const opts = options && typeof options === 'object' ? options : {};
  const autoAcceptConfidence = opts.autoAcceptConfidence ?? TOPOKEY_V2_HEAL_DEFAULTS.autoAcceptConfidence;
  const reviewConfidence = opts.reviewConfidence ?? TOPOKEY_V2_HEAL_DEFAULTS.reviewConfidence;
  const minMargin = opts.minMargin ?? TOPOKEY_V2_HEAL_DEFAULTS.minMargin;
  const minAutoAcceptProximity = opts.minAutoAcceptProximity ?? TOPOKEY_V2_HEAL_DEFAULTS.minAutoAcceptProximity;
  const maxCandidates = opts.maxCandidates ?? 3;
  const maxTiltDeg = opts.maxTiltDeg ?? TOPOKEY_V2_HEAL_DEFAULTS.maxTiltDeg;
  const coaxialEquiv = opts.coaxialSeamEquivalence ?? TOPOKEY_V2_HEAL_DEFAULTS.coaxialSeamEquivalence;
  const scaleMM = opts.scaleMM ?? 10.0;
  const originalRef = signature.entityName ?? signature.entityId;

  // 1. Score all geometric candidates first (eliminates blind name-collision hijack when an upstream sketch
  //    vertex insertion shifts an interior step riser onto `extrude1.side1` while the true outer wall moves to `side3`).
  const isExactIdOrName = (candSig: SemanticEntityInvariantSignature): boolean =>
    candSig.entityId === signature.entityId || Boolean(signature.entityName && candSig.entityName === signature.entityName);

  const scoredPairs: { readonly scored: SemanticTnpRebindCandidate; readonly sig: SemanticEntityInvariantSignature; readonly exactIdOrName: boolean }[] = [];
  for (let i = 0; i < candidateSignatures.length; i++) {
    const candSig = candidateSignatures[i];
    if (candSig.kind !== signature.kind) continue;
    if (reservedIds?.has(candSig.entityId)) continue;
    const exact = isExactIdOrName(candSig);
    let scored = scoreSemanticCandidate(signature, candSig, scaleMM, maxTiltDeg);
    // Soft lineage prior (+0.02) ONLY when geometric position & area already strongly agree, breaking exact geometric
    // ties in favor of persistent names without letting a shifted interior riser hijack an outer wall.
    if (exact && scored.breakdown.centroidProximity >= 0.75 && scored.breakdown.areaRadiusRatio >= 0.50) {
      const boosted = clamp01(scored.score + 0.02);
      scored = {
        ...scored,
        score: boosted,
        breakdown: { ...scored.breakdown, totalScore: boosted },
      };
    }
    scoredPairs.push({ scored, sig: candSig, exactIdOrName: exact });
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

  // 2. Exact ID/name match succeeds ONLY when the matching entity is also the #1 geometric winner
  //    (no competing face/edge outscored it) and satisfies auto-accept confidence + positional proximity (#3600).
  if (
    bestPair
    && bestPair.exactIdOrName
    && bestPair.scored.score >= autoAcceptConfidence
    && bestPair.scored.breakdown.centroidProximity >= minAutoAcceptProximity
  ) {
    const exactMargin = competitor ? bestPair.scored.score - competitor.score : 1.0;
    const diagnostic = buildHealingDiagnostic(
      originalRef,
      signature.kind,
      'exact-match',
      bestPair.sig.entityId,
      bestPair.sig.entityName ?? null,
      bestPair.scored.score,
      exactMargin,
      autoAcceptConfidence,
      bestPair.sig.centroid,
      topCandidates,
    );
    return {
      originalRef,
      kind: signature.kind,
      status: 'exact-match',
      reboundEntityId: bestPair.sig.entityId,
      reboundEntityName: bestPair.sig.entityName ?? null,
      confidence: bestPair.scored.score,
      margin: exactMargin,
      topCandidates,
      diagnostic,
    };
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
  const displacedBeyondLocalGate = bestPair !== null
    && exceedsLocalizedFeatureDisplacementGate(signature, bestPair.sig, bestPair.scored.centroidDistanceMM, scaleMM);
  const hasPositionalSupport =
    best !== null
    && best.breakdown.centroidProximity >= minAutoAcceptProximity
    && !displacedBeyondLocalGate;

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
  if (!targetBrep || typeof targetBrep !== 'object' || !Array.isArray(targetBrep.faces) || !Array.isArray(targetBrep.edges)) {
    throw new RangeError('healBrokenSemanticReference: targetBrep must be a valid B-Rep object');
  }
  if (!signature || typeof signature !== 'object' || typeof signature.kind !== 'string') {
    throw new RangeError('healBrokenSemanticReference: signature must be a valid SemanticEntityInvariantSignature');
  }
  const opts = options && typeof options === 'object' ? options : {};
  const index = buildBrepTopologyIndex(targetBrep);
  return healSingleReferenceWithIndex(targetBrep, index, signature, opts);
}

function signaturesAreIncident(
  a: SemanticEntityInvariantSignature,
  b: SemanticEntityInvariantSignature,
): 'face-adj-face' | 'face-bounds-edge' | 'edge-bounds-face' | null {
  if (a.kind === 'face' && b.kind === 'face') {
    if (a.adjacentEntityIds.includes(b.entityId) || b.adjacentEntityIds.includes(a.entityId)) {
      return 'face-adj-face';
    }
    return null;
  }
  if (a.kind === 'face' && b.kind === 'edge') {
    if (b.adjacentEntityIds.includes(a.entityId) || (a.boundaryEdgeIds?.includes(b.entityId) ?? false)) {
      return 'face-bounds-edge';
    }
    return null;
  }
  if (a.kind === 'edge' && b.kind === 'face') {
    if (a.adjacentEntityIds.includes(b.entityId) || (b.boundaryEdgeIds?.includes(a.entityId) ?? false)) {
      return 'edge-bounds-face';
    }
    return null;
  }
  return null;
}

/**
 * Batch-heals multiple broken downstream face/edge references onto `targetBrep` using coupled topological
 * incidence consistency (`face-adj-face` and `edge ∈ ∂face`) and highest-margin-first conflict-free assignment,
 * preventing duplicate bindings while returning all receipts in input order.
 */
export function healBrokenSemanticReferencesBatch(
  targetBrep: Brep,
  signatures: readonly SemanticEntityInvariantSignature[],
  options: SemanticTnpHealOptions = {},
): SemanticTnpBatchHealResult {
  if (!targetBrep || typeof targetBrep !== 'object' || !Array.isArray(targetBrep.faces) || !Array.isArray(targetBrep.edges)) {
    throw new RangeError('healBrokenSemanticReferencesBatch: targetBrep must be a valid B-Rep object');
  }
  if (!Array.isArray(signatures)) {
    throw new RangeError('healBrokenSemanticReferencesBatch: signatures must be an array');
  }
  const opts = options && typeof options === 'object' ? options : {};
  if (signatures.length === 0) {
    return {
      receipts: [],
      diagnostics: [],
      summary: { total: 0, exactMatch: 0, autoHealed: 0, needsReview: 0, unrecoverable: 0 },
    };
  }
  const index = buildBrepTopologyIndex(targetBrep);
  const scaleMM = opts.scaleMM ?? Math.max(index.diagonalMM * 0.25, 1.0);
  const maxTiltDeg = opts.maxTiltDeg ?? TOPOKEY_V2_HEAL_DEFAULTS.maxTiltDeg;
  const reviewConfidence = opts.reviewConfidence ?? TOPOKEY_V2_HEAL_DEFAULTS.reviewConfidence;
  const autoAcceptConfidence = opts.autoAcceptConfidence ?? TOPOKEY_V2_HEAL_DEFAULTS.autoAcceptConfidence;
  const minMargin = opts.minMargin ?? TOPOKEY_V2_HEAL_DEFAULTS.minMargin;
  const minAutoAcceptProximity = opts.minAutoAcceptProximity ?? TOPOKEY_V2_HEAL_DEFAULTS.minAutoAcceptProximity;
  const maxCandidates = opts.maxCandidates ?? 3;
  const coaxialEquiv = opts.coaxialSeamEquivalence ?? TOPOKEY_V2_HEAL_DEFAULTS.coaxialSeamEquivalence;

  const faceCandidates: SemanticEntityInvariantSignature[] = [];
  for (let i = 0; i < targetBrep.faces.length; i++) {
    faceCandidates.push(captureFaceSignatureFromIndex(targetBrep.faces[i], index));
  }
  const edgeCandidates: SemanticEntityInvariantSignature[] = [];
  for (let i = 0; i < targetBrep.edges.length; i++) {
    edgeCandidates.push(captureEdgeSignatureFromIndex(targetBrep.edges[i], index));
  }

  // Detect topological incidence constraints among requested batch signatures
  const relations: { readonly i: number; readonly j: number }[] = [];
  for (let i = 0; i < signatures.length; i++) {
    for (let j = i + 1; j < signatures.length; j++) {
      if (signaturesAreIncident(signatures[i], signatures[j]) !== null) {
        relations.push({ i, j });
      }
    }
  }

  // Pre-score unary candidates for every signature
  const perSigPool = signatures.map(sig => (sig.kind === 'face' ? faceCandidates : edgeCandidates));
  let beliefs = signatures.map((sig, sIdx) => {
    const pool = perSigPool[sIdx];
    return pool.map(candSig => {
      const exact = candSig.entityId === sig.entityId || Boolean(sig.entityName && candSig.entityName === sig.entityName);
      let scored = scoreSemanticCandidate(sig, candSig, scaleMM, maxTiltDeg);
      if (exact && scored.breakdown.centroidProximity >= 0.75 && scored.breakdown.areaRadiusRatio >= 0.50) {
        const boosted = clamp01(scored.score + 0.02);
        scored = { ...scored, score: boosted, breakdown: { ...scored.breakdown, totalScore: boosted } };
      }
      return { scored, sig: candSig, exactIdOrName: exact };
    });
  });

  // 2-round bounded belief propagation over coupled incidence constraints (`face-adj-face`, `edge ∈ ∂face`)
  if (relations.length > 0) {
    for (let iter = 0; iter < 2; iter++) {
      const deltas = beliefs.map(row => new Float64Array(row.length));
      const degCounts = new Int32Array(signatures.length);
      for (let r = 0; r < relations.length; r++) {
        const { i, j } = relations[r];
        degCounts[i]++;
        degCounts[j]++;
        const rowA = beliefs[i];
        const rowB = beliefs[j];
        for (let bIdx = 0; bIdx < rowB.length; bIdx++) {
          const candB = rowB[bIdx].sig;
          let bestCompatible = 0;
          for (let aIdx = 0; aIdx < rowA.length; aIdx++) {
            if (rowA[aIdx].scored.score < reviewConfidence) continue;
            if (signaturesAreIncident(rowA[aIdx].sig, candB) !== null && rowA[aIdx].scored.score > bestCompatible) {
              bestCompatible = rowA[aIdx].scored.score;
            }
          }
          if (bestCompatible >= reviewConfidence) deltas[j][bIdx] += 0.06 * bestCompatible;
        }
        for (let aIdx = 0; aIdx < rowA.length; aIdx++) {
          const candA = rowA[aIdx].sig;
          let bestCompatible = 0;
          for (let bIdx = 0; bIdx < rowB.length; bIdx++) {
            if (rowB[bIdx].scored.score < reviewConfidence) continue;
            if (signaturesAreIncident(candA, rowB[bIdx].sig) !== null && rowB[bIdx].scored.score > bestCompatible) {
              bestCompatible = rowB[bIdx].scored.score;
            }
          }
          if (bestCompatible >= reviewConfidence) deltas[i][aIdx] += 0.06 * bestCompatible;
        }
      }
      beliefs = beliefs.map((row, sIdx) => {
        const dCount = Math.max(1, degCounts[sIdx]);
        return row.map((entry, cIdx) => {
          const inc = deltas[sIdx][cIdx] / dCount;
          if (inc <= 0) return entry;
          const nextScore = clamp01(entry.scored.score + inc);
          return {
            ...entry,
            scored: {
              ...entry.scored,
              score: nextScore,
              breakdown: { ...entry.scored.breakdown, totalScore: nextScore },
            },
          };
        });
      });
    }
  }

  // Order batch resolution from highest non-coaxial margin to lowest so unambiguous anchors lock first
  const order = signatures.map((_, idx) => idx);
  if (relations.length > 0 && order.length > 1) {
    const initMargins = beliefs.map(row => {
      const sorted = row.slice().sort((a, b) => b.scored.score - a.scored.score);
      if (sorted.length === 0) return 0;
      const top = sorted[0];
      for (let k = 1; k < sorted.length; k++) {
        if (coaxialEquiv && areCoaxialSeamTwins(top.sig, sorted[k].sig, scaleMM, maxTiltDeg)) continue;
        return top.scored.score - sorted[k].scored.score;
      }
      return top.scored.score >= 0.99 ? 1.0 : 0;
    });
    order.sort((a, b) => initMargins[b] - initMargins[a] || a - b);
  }

  const reservedFaceIds = new Set<string>();
  const reservedEdgeIds = new Set<string>();
  const receipts = new Array<SemanticTnpHealReceipt>(signatures.length);

  for (let oi = 0; oi < order.length; oi++) {
    const sIdx = order[oi];
    const sig = signatures[sIdx];
    const originalRef = sig.entityName ?? sig.entityId;
    const reserved = sig.kind === 'face' ? reservedFaceIds : reservedEdgeIds;
    const scoredPairs = beliefs[sIdx]
      .filter(p => !reserved.has(p.sig.entityId))
      .sort((a, b) =>
        b.scored.score - a.scored.score
        || a.scored.centroidDistanceMM - b.scored.centroidDistanceMM
        || (a.scored.entityName ?? a.scored.entityId).localeCompare(b.scored.entityName ?? b.scored.entityId),
      );

    const topCandidates = scoredPairs.slice(0, maxCandidates).map(p => p.scored);
    const bestPair = scoredPairs[0] ?? null;
    const best = bestPair?.scored ?? null;
    let competitor: SemanticTnpRebindCandidate | null = null;
    if (bestPair) {
      for (let k = 1; k < scoredPairs.length; k++) {
        if (coaxialEquiv && areCoaxialSeamTwins(bestPair.sig, scoredPairs[k].sig, scaleMM, maxTiltDeg)) continue;
        competitor = scoredPairs[k].scored;
        break;
      }
    }

    let receipt: SemanticTnpHealReceipt;
    if (
      bestPair
      && bestPair.exactIdOrName
      && bestPair.scored.score >= autoAcceptConfidence
      && bestPair.scored.breakdown.centroidProximity >= minAutoAcceptProximity
    ) {
      const exactMargin = competitor ? bestPair.scored.score - competitor.score : 1.0;
      const diagnostic = buildHealingDiagnostic(
        originalRef, sig.kind, 'exact-match', bestPair.sig.entityId, bestPair.sig.entityName ?? null,
        bestPair.scored.score, exactMargin, autoAcceptConfidence, bestPair.sig.centroid, topCandidates,
      );
      receipt = {
        originalRef, kind: sig.kind, status: 'exact-match',
        reboundEntityId: bestPair.sig.entityId, reboundEntityName: bestPair.sig.entityName ?? null,
        confidence: bestPair.scored.score, margin: exactMargin, topCandidates, diagnostic,
      };
    } else {
      const confidence = best ? best.score : 0;
      const isExactLoneMatch =
        best !== null
        && competitor === null
        && confidence >= 0.99
        && best.breakdown.centroidProximity >= 0.99
        && best.centroidDistanceMM <= Math.max(1e-3, scaleMM * 1e-4);
      const margin = best && competitor ? best.score - competitor.score : isExactLoneMatch ? 1.0 : 0;
      const displacedBeyondLocalGate = bestPair !== null
        && exceedsLocalizedFeatureDisplacementGate(sig, bestPair.sig, bestPair.scored.centroidDistanceMM, scaleMM);
      const hasPositionalSupport =
        best !== null
        && best.breakdown.centroidProximity >= minAutoAcceptProximity
        && !displacedBeyondLocalGate;
      let status: SemanticTnpHealStatus = 'unrecoverable';
      if (best && (competitor || isExactLoneMatch) && confidence >= autoAcceptConfidence && margin >= minMargin && hasPositionalSupport) {
        status = 'auto-healed';
      } else if (best && confidence >= reviewConfidence) {
        status = 'needs-review';
      }
      const reboundEntityId = status === 'unrecoverable' ? null : best?.entityId ?? null;
      const reboundEntityName = status === 'unrecoverable' ? null : best?.entityName ?? null;
      const diagnostic = buildHealingDiagnostic(
        originalRef, sig.kind, status, reboundEntityId, reboundEntityName,
        confidence, margin, autoAcceptConfidence, sig.centroid, topCandidates,
      );
      receipt = {
        originalRef, kind: sig.kind, status, reboundEntityId, reboundEntityName,
        confidence, margin, topCandidates, diagnostic,
      };
    }

    if (receipt.reboundEntityId && (receipt.status === 'exact-match' || receipt.status === 'auto-healed')) {
      reserved.add(receipt.reboundEntityId);
    }
    receipts[sIdx] = receipt;
  }

  let exactMatch = 0;
  let autoHealed = 0;
  let needsReview = 0;
  let unrecoverable = 0;
  const diagnostics: KernelDiagnostic[] = [];
  for (let i = 0; i < receipts.length; i++) {
    const r = receipts[i];
    diagnostics.push(r.diagnostic);
    if (r.status === 'exact-match') exactMatch++;
    else if (r.status === 'auto-healed') autoHealed++;
    else if (r.status === 'needs-review') needsReview++;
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
