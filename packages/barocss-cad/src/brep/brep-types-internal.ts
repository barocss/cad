// One shared boundary representation (B-rep) for every modeling body family — step 1 of the
// brep-core plan: the data structure, error types, and shared geometry/domain helpers.
//
//   Body → Shell → Face (surface, sense) → Loop (outer / inner) → Coedge (next, prev, twin, pcurve)
//        → Edge (3D curve, tolerance) → Vertex (point, tolerance)
//
// Records live in flat id-keyed arrays so a B-rep is plain JSON. Tolerances are per entity
// (CadNumericPolicy.linearTolerance of the body's scale by default), not one global constant.
import { curveDomain, surfaceDomain, curveEvaluator, surfaceEvaluator, surfaceEvaluatorInto } from '../core/math.js';
import { curveD1Evaluator } from '../core/derivatives.js';
import type { Curve, FacetPatch, Point, Surface } from '../types.js';
import { dist, dist as distance, dot, neg } from '../core/vec3.js';
import { closestPointOnSurface, surfaceSeedGrid, type SurfaceSeedGrid } from '../nurbs/surfaces/surface-closest.js';
import { KernelError, MESH_FACE_CONVERT_DIAGNOSTIC, type KernelDiagnostic } from '../core/barocss-error.js';
import type { AnalyticSurfaceDescriptor } from './analytic-descriptor.js';
import type { BrepLineageTable } from './brep-lineage.js';
import type { ToleranceGrowthRecord } from '../exact-proof/certified-predicates.js';
import { indexById } from '../core/kernel-ssot-utils.js';
export type { AnalyticSurfaceDescriptor, AnalyticPlaneDescriptor, AnalyticCylinderDescriptor, AnalyticConeDescriptor, AnalyticSphereDescriptor, AnalyticTorusDescriptor, AnalyticSurfaceKind } from './analytic-descriptor.js';
export type { BrepLineageTable, BrepLineageEntry, BrepLineageRelation, BrepLineageEntityKind, LineageTraceResult, CrossEditLineageResolution, RemapCandidate, CrossEditRecoveryContext } from './brep-lineage.js';

export interface BrepVertex { readonly id: string; readonly point: Point; readonly tolerance: number; readonly toleranceGrowth?: readonly ToleranceGrowthRecord[] }
/** An edge runs along `curve` over its whole domain, from vertices[0] (domain start) to vertices[1] (domain end). */
export interface BrepEdge { readonly id: string; readonly curve: Curve; readonly vertices: readonly [string, string]; readonly tolerance: number; readonly name?: string; readonly toleranceGrowth?: readonly ToleranceGrowthRecord[] }
/**
 * One use of an edge by a loop. `forward` traverses the edge from vertices[0] to vertices[1].
 * `pcurve` (optional) is the edge in the face's (u, v) parameter space, as a curve with z = 0 and the
 * edge curve's domain.
 */
export interface BrepCoedge {
  readonly id: string; readonly edge: string; readonly sense: 'forward' | 'reversed'; readonly loop: string;
  readonly next: string; readonly prev: string; readonly twin: string | null; readonly pcurve: Curve | null;
}
export interface BrepLoop { readonly id: string; readonly face: string; readonly kind: 'outer' | 'inner'; readonly coedges: readonly string[] }
/** `sense: 'forward'` means the outward normal is ∂S/∂u × ∂S/∂v. */
/** `name` (optional) is a persistent name: it follows the authored feature that made the face, not its id. */
export interface BrepFace { readonly color?: string; readonly id: string; readonly shell: string; readonly surface: Surface | FacetPatch; readonly sense: 'forward' | 'reversed'; readonly loops: readonly string[]; readonly name?: string; readonly analytic?: AnalyticSurfaceDescriptor }
export interface BrepShell { readonly id: string; readonly body: string; readonly faces: readonly string[]; readonly closed: boolean }
export interface BrepBody { readonly color?: string; readonly id: string; readonly kind: 'solid' | 'sheet' | 'general'; readonly shells: readonly string[] }
export interface Brep {
  readonly format: 'barocss-brep'; readonly version: 0; readonly lengthUnit: 'mm';
  /** Which body family and native result this B-rep was converted from (provenance only). */
  readonly source: { readonly family: string; readonly id: string };
  readonly bodies: readonly BrepBody[]; readonly shells: readonly BrepShell[]; readonly faces: readonly BrepFace[];
  readonly loops: readonly BrepLoop[]; readonly coedges: readonly BrepCoedge[]; readonly edges: readonly BrepEdge[]; readonly vertices: readonly BrepVertex[];
  /** Optional serializable topology evolution table (TNP v2) recording operation-level face/edge lineage. */
  readonly lineage?: BrepLineageTable;
  /** Optional recorded entity tolerance growth ledger (#8). */
  readonly toleranceLedger?: readonly ToleranceGrowthRecord[];
}

export interface BrepBodyTopology {
  readonly body: string; readonly vertices: number; readonly edges: number; readonly faces: number; readonly loops: number; readonly shells: number;
  /** Sum of shell genera. Null when an open body's incidence does not certify connected orientable manifold shells. Closed bodies retain their numerical Euler diagnostic. */
  readonly genus: number | null;
}
export interface BrepNonManifoldSummary {
  readonly nonManifoldEdgeCount: number;
  readonly maxEdgeUses: number;
  readonly multiDiscVertexCount: number;
  readonly maxVertexDiscs: number;
  readonly generalBodyCount: number;
}
export interface BrepCheckReport {
  readonly valid: boolean;
  /** First problems found (at most 32), as `kind: detail`. Empty when valid. */
  readonly issues: readonly string[];
  readonly counts: { readonly bodies: number; readonly shells: number; readonly faces: number; readonly loops: number; readonly coedges: number; readonly edges: number; readonly vertices: number };
  /** Euler–Poincaré per body: V − E + F − (L − F) = 2(S − G) − B, with B the boundary cycle count of certified manifold shells. */
  readonly topology: readonly BrepBodyTopology[];
  readonly maximumVertexGap: number; readonly maximumPcurveGap: number;
  /** With `strict`: the largest distance of an edge's sample from a surface of a face using it (else 0). */
  readonly maximumEdgeSurfaceGap: number;
  /** Present when the B-rep has `general` bodies or `allowNonManifold` is enabled (#9). */
  readonly nonManifold?: BrepNonManifoldSummary;
}

/**
 * A B-rep refusal: its code, and for a refusal a caller acts on, a typed `reason` (never the message's wording):
 * `NOT_PLANAR_WITHIN_FLOAT` — the polyhedral Boolean's face whose vertices are coplanar only to binary64 (FR3b, D126).
 */
export type BrepErrorReason = 'NOT_PLANAR_WITHIN_FLOAT' | 'EMPTY_RESULT';
export class BrepError extends KernelError {
  constructor(readonly code: 'INPUT' | 'TOPOLOGY' | 'GEOMETRY', detail: string, readonly report?: BrepCheckReport, readonly reason?: BrepErrorReason, diagnostic?: KernelDiagnostic) {
    super(('B-rep: ' + detail).slice(0, 1024), diagnostic ? { details: { diagnostic } } : undefined);
    this.name = 'BrepError';
  }
}

/**
 * A face's surface where only a parametric one will do: a facet face (F0) is refused with a typed GEOMETRY error
 * saying the operation does not take mesh faces yet (part-model maps "not supported yet" to CAPABILITY).
 */
export function nurbsOf(face: { readonly id: string; readonly surface: Surface | FacetPatch }, what = 'this operation'): Surface {
  if (face.surface.kind === 'facets') throw new BrepError('GEOMETRY', `${what}: faceted (mesh) faces are not supported yet (face ${face.id})`, undefined, undefined, MESH_FACE_CONVERT_DIAGNOSTIC);
  return face.surface;
}
export const isFacetFace = (face: { readonly surface: Surface | FacetPatch }) => face.surface.kind === 'facets';
export const _bcP0 = new Float64Array(3);
export const _bcP1 = new Float64Array(3);
export const _bcP2 = new Float64Array(3);
export const _bcP3 = new Float64Array(3);
/** ∂S/∂u × ∂S/∂v at the middle of the surface domain (central differences). */
export function surfaceNormalAtCentre(surface: Surface): Point {
  return surfaceNormalAtCentreWith(surface, surfaceEvaluatorInto(surface));
}
export function surfaceNormalAtCentreWith(surface: Surface, evInto: (u: number, v: number, out: Float64Array | number[]) => void): Point {
  const u0 = surface.knotsU[surface.degreeU], u1 = surface.knotsU[surface.controlPoints.length];
  const v0 = surface.knotsV[surface.degreeV], v1 = surface.knotsV[surface.controlPoints[0].length];
  const um = (u0 + u1) / 2, vm = (v0 + v1) / 2, hu = (u1 - u0) * 1e-4, hv = (v1 - v0) * 1e-4;
  evInto(um + hu, vm, _bcP0); evInto(um - hu, vm, _bcP1);
  evInto(um, vm + hv, _bcP2); evInto(um, vm - hv, _bcP3);
  const ux = _bcP0[0] - _bcP1[0], uy = _bcP0[1] - _bcP1[1], uz = _bcP0[2] - _bcP1[2];
  const vx = _bcP2[0] - _bcP3[0], vy = _bcP2[1] - _bcP3[1], vz = _bcP2[2] - _bcP3[2];
  return [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
}
export function bilinearPlaneNormal(s: Surface): Point | null {
  if (s.degreeU !== 1 || s.degreeV !== 1) return null;
  const cp = s.controlPoints;
  if (cp.length !== 2 || cp[0].length !== 2) return null;
  const w = s.weights;
  if (w[0][0] !== 1 || w[0][1] !== 1 || w[1][0] !== 1 || w[1][1] !== 1) return null;
  const p00 = cp[0][0], p01 = cp[0][1], p10 = cp[1][0], p11 = cp[1][1];
  const ux = (p10[0] - p00[0]) + (p11[0] - p01[0]);
  const uy = (p10[1] - p00[1]) + (p11[1] - p01[1]);
  const uz = (p10[2] - p00[2]) + (p11[2] - p01[2]);
  const vx = (p01[0] - p00[0]) + (p11[0] - p10[0]);
  const vy = (p01[1] - p00[1]) + (p11[1] - p10[1]);
  const vz = (p01[2] - p00[2]) + (p11[2] - p10[2]);
  const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
  if (!(Number.isFinite(nx) && Number.isFinite(ny) && Number.isFinite(nz))) return null;
  return [nx, ny, nz];
}
// 6-point Gauss–Legendre nodes & weights on [-1, 1] (symmetric positive pairs).
const _GL6_X = [0.2386191860831969, 0.6612093864662645, 0.932469514203152];
const _GL6_W = [0.46791393457269104, 0.3607615730481386, 0.17132449237917036];
/** Vector area (½∮ p × dp) of a loop of directed curve uses: straight/polyline exact by corners, curved exact per knot span via 6-pt Gauss–Legendre. */
export function loopVectorArea(uses: readonly { readonly curve: Curve; readonly sense: 'forward' | 'reversed' }[]): Point {
  return loopVectorAreaWith(uses);
}
export function loopVectorAreaWith(uses: readonly { readonly curve: Curve; readonly sense: 'forward' | 'reversed' }[], evCache?: Map<Curve, (t: number) => Point>): Point {
  let ox = 0, oy = 0, oz = 0, px = 0, py = 0, pz = 0, hasFirst = false;
  let ax = 0, ay = 0, az = 0;
  for (let ui = 0; ui < uses.length; ui++) {
    const u = uses[ui], c = u.curve, fwd = u.sense === 'forward';
    if (c.degree === 1) {
      const p = c.controlPoints, n = p.length;
      for (let k = 0; k + 1 < n; k++) {
        const q = p[fwd ? k : n - 1 - k] as Point;
        if (!hasFirst) { ox = q[0]; oy = q[1]; oz = q[2]; hasFirst = true; px = py = pz = 0; }
        else {
          const qx = q[0] - ox, qy = q[1] - oy, qz = q[2] - oz;
          ax += (py * qz - pz * qy) * 0.5;
          ay += (pz * qx - px * qz) * 0.5;
          az += (px * qy - py * qx) * 0.5;
          px = qx; py = qy; pz = qz;
        }
      }
      continue;
    }
    const K = c.knots, deg = c.degree, cpLen = c.controlPoints.length;
    const t0 = K[deg], t1 = K[cpLen];
    let ev = evCache?.get(c);
    if (!ev) { ev = curveEvaluator(c); evCache?.set(c, ev); }
    const pStart = ev(fwd ? t0 : t1), pEnd = ev(fwd ? t1 : t0);
    if (!hasFirst) { ox = pStart[0]; oy = pStart[1]; oz = pStart[2]; hasFirst = true; px = py = pz = 0; }
    else {
      const sx = pStart[0] - ox, sy = pStart[1] - oy, sz = pStart[2] - oz;
      ax += (py * sz - pz * sy) * 0.5;
      ay += (pz * sx - px * sz) * 0.5;
      az += (px * sy - py * sx) * 0.5;
    }
    const d1 = curveD1Evaluator(c);
    const sgn = fwd ? 1 : -1;
    // Integrate ½ ∫ (p(t) − o) × p'(t) dt over each non-empty knot span to avoid chord-sagitta sign flips on thin crescents.
    const spanEps = 1e-14 * Math.max(1, Math.abs(t0), Math.abs(t1));
    for (let si = deg; si < cpLen; si++) {
      const ka = K[si], kb = K[si + 1];
      if (!(kb - ka > spanEps)) continue;
      const mid = 0.5 * (ka + kb), half = 0.5 * (kb - ka);
      const wt = 0.5 * sgn * half;
      for (let gi = 0; gi < 3; gi++) {
        const dx = _GL6_X[gi] * half, w = _GL6_W[gi] * wt;
        for (const t of [mid - dx, mid + dx]) {
          if (!(t > ka && t < kb)) continue;
          const r = d1(t), rx = r.point[0] - ox, ry = r.point[1] - oy, rz = r.point[2] - oz;
          const vx = r.derivative[0], vy = r.derivative[1], vz = r.derivative[2];
          ax += (ry * vz - rz * vy) * w;
          ay += (rz * vx - rx * vz) * w;
          az += (rx * vy - ry * vx) * w;
        }
      }
    }
    px = pEnd[0] - ox; py = pEnd[1] - oy; pz = pEnd[2] - oz;
  }
  return [ax, ay, az];
}
/**
 * Whether a loop of directed curve uses on `surface` runs counter-clockwise in its (u, v) domain (`true`) or clockwise
 * (`false`); `undefined` where that cannot be told: a sample more than `reach` off the surface, a ring that does not
 * close in the domain (it winds round a closed direction), or one enclosing no area. A direction in which the surface
 * closes on itself is unwrapped along the ring. Each use is sampled as `loopVectorArea` samples it.
 */
export function loopWindsInDomain(surface: Surface, uses: readonly { readonly curve: Curve; readonly sense: 'forward' | 'reversed' }[], reach: number): boolean | undefined {
  const { u: U, v: V } = surfaceDomain(surface), W = U[1] - U[0], H = V[1] - V[0];
  const S = surfaceEvaluator(surface), closedU = closesAlong(S, U, V, 0, reach), closedV = closesAlong(S, U, V, 1, reach);
  let area = 0, u0 = 0, v0 = 0, pu = 0, pv = 0, n = 0, uMin = Infinity, uMax = -Infinity, vMin = Infinity, vMax = -Infinity;
  let grid: SurfaceSeedGrid | undefined;
  for (const use of uses) {
    const c = use.curve, [t0, t1] = curveDomain(c), corners = c.degree === 1, m = corners ? c.controlPoints.length - 1 : 16, ev = corners ? null : curveEvaluator(c);
    for (let k = 0; k < m; k++) {
      const x = corners ? c.controlPoints[use.sense === 'forward' ? k : m - k] : ev!(use.sense === 'forward' ? t0 + (t1 - t0) * k / m : t1 - (t1 - t0) * k / m);
      // (Each sample from the one before; past a seam, or at the first, from the seed grid, made once.)
      let q = n > 0 ? closestPointOnSurface(surface, x, { seed: [pu - (closedU ? W * Math.floor((pu - U[0]) / W) : 0), pv - (closedV ? H * Math.floor((pv - V[0]) / H) : 0)] }) : undefined;
      if (!q || !(q.distance <= reach)) q = closestPointOnSurface(surface, x, { grid: grid ??= surfaceSeedGrid(surface, 24) });
      if (!(q.distance <= reach)) return undefined;
      let u = q.u, v = q.v;
      if (n > 0) {
        if (closedU) u += W * Math.round((pu - u) / W);
        if (closedV) v += H * Math.round((pv - v) / H);
        area += pu * v - u * pv;
      } else { u0 = u; v0 = v; }
      pu = u; pv = v; n++;
      if (u < uMin) uMin = u; if (u > uMax) uMax = u; if (v < vMin) vMin = v; if (v > vMax) vMax = v;
    }
  }
  if (n < 3) return undefined;
  // (Closed: the ring's last point back to its first without a turn's jump.)
  if ((closedU && Math.abs(Math.round((pu - u0) / W)) > 0) || (closedV && Math.abs(Math.round((pv - v0) / H)) > 0)) return undefined;
  area += pu * v0 - u0 * pv;
  if (!(Math.abs(area) > 1e-6 * (uMax - uMin) * (vMax - vMin))) return undefined;
  return area > 0;
}
/**
 * Whether `surface` turns by more than a half turn along u or v (its normal at a domain end more than 90° from the
 * middle's, along the domain's middle line), with no domain side collapsed to a point (no pole: a ball's and a cone's
 * sense stay with the vector area). Only there can a face's normals lie more than 90° from the middle's: a face over most
 * of a turn — a cylinder's 354°, its gap anywhere in the domain — is judged by its outer loop's vector area neither way,
 * and its winding in the domain does (D257, D263).
 */
export function wrapsWithoutPoles(surface: Surface, reach: number): boolean {
  return wrapsWithoutPolesWith(surface, reach, surfaceEvaluatorInto(surface));
}
export function wrapsWithoutPolesWith(surface: Surface, reach: number, evInto: (u: number, v: number, out: Float64Array | number[]) => void): boolean {
  const U0 = surface.knotsU[surface.degreeU], U1 = surface.knotsU[surface.controlPoints.length];
  const V0 = surface.knotsV[surface.degreeV], V1 = surface.knotsV[surface.controlPoints[0].length];
  const um = (U0 + U1) / 2, vm = (V0 + V1) / 2;
  const c = normalAtInto(evInto, U0, U1, V0, V1, um, vm);
  const nU0 = normalAtInto(evInto, U0, U1, V0, V1, U0, vm);
  const nU1 = normalAtInto(evInto, U0, U1, V0, V1, U1, vm);
  const nV0 = normalAtInto(evInto, U0, U1, V0, V1, um, V0);
  const nV1 = normalAtInto(evInto, U0, U1, V0, V1, um, V1);
  if (!(dot(c, nU0) < 0 || dot(c, nU1) < 0 || dot(c, nV0) < 0 || dot(c, nV1) < 0)) return false;
  for (let side = 0; side < 4; side++) {
    const along = side < 2 ? 0 : 1, at = side === 0 ? V0 : side === 1 ? V1 : side === 2 ? U0 : U1;
    if (along === 0) { evInto(U0, at, _bcP0); evInto(um, at, _bcP1); evInto(U1, at, _bcP2); }
    else { evInto(at, V0, _bcP0); evInto(at, vm, _bcP1); evInto(at, V1, _bcP2); }
    if (dist(_bcP0, _bcP1) <= reach
      && dist(_bcP0, _bcP2) <= reach) return false;
  }
  return true;
}
/** ∂S/∂u × ∂S/∂v at (u, v) by differences taken inside the domain (unnormalized). */
function normalAtInto(evInto: (u: number, v: number, out: Float64Array | number[]) => void, U0: number, U1: number, V0: number, V1: number, u: number, v: number): Point {
  const hu = (U1 - U0) * 1e-4, hv = (V1 - V0) * 1e-4, u0 = Math.max(U0, u - hu), u1 = Math.min(U1, u + hu), v0 = Math.max(V0, v - hv), v1 = Math.min(V1, v + hv);
  evInto(u1, v, _bcP0); evInto(u0, v, _bcP1); evInto(u, v1, _bcP2); evInto(u, v0, _bcP3);
  const ux = _bcP0[0] - _bcP1[0], uy = _bcP0[1] - _bcP1[1], uz = _bcP0[2] - _bcP1[2];
  const vx = _bcP2[0] - _bcP3[0], vy = _bcP2[1] - _bcP3[1], vz = _bcP2[2] - _bcP3[2];
  return [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
}
/** Whether `surface` closes on itself along u (`along` 0) or v (1): its two opposite domain edges meet at three points. */
function closesAlong(S: (u: number, v: number) => Point, U: readonly [number, number], V: readonly [number, number], along: 0 | 1, reach: number): boolean {
  for (let k = 0; k <= 2; k++) {
    const t = along === 0 ? V[0] + (V[1] - V[0]) * k / 2 : U[0] + (U[1] - U[0]) * k / 2;
    const a = along === 0 ? S(U[0], t) : S(t, V[0]), b = along === 0 ? S(U[1], t) : S(t, V[1]);
    if (distance(a, b) > reach) return false;
  }
  return true;
}
/** A bilinear patch with straight rows: a plane's (it cannot close on itself). */
export const planarSurface = (s: Surface) => s.degreeU === 1 && s.degreeV === 1 && s.controlPoints.length === 2 && s.controlPoints[0].length === 2;
export const index = <T extends { id: string }>(items: readonly T[], kind: string, issues: string[]) => {
  const map = new Map<string, T>();
  for (const item of items) { if (map.has(item.id)) issues.push(`${kind}: duplicate id ${item.id}`); map.set(item.id, item); }
  return map;
};
/** Coedge start / end vertex ids. */
export function coedgeVertices(brep: Brep, coedge: BrepCoedge, edges = indexById(brep.edges)): [string, string] {
  const edge = edges.get(coedge.edge)!; return coedge.sense === 'forward' ? [edge.vertices[0], edge.vertices[1]] : [edge.vertices[1], edge.vertices[0]];
}

/** True when `c` is a degree-1 2-pole straight line segment curve. */
export const isLineCurve = (c: Curve): boolean => c.degree === 1 && c.controlPoints.length === 2;

function indexPosOnly<T extends { readonly id: string }>(items: readonly T[]): Map<string, number> {
  const idxById = new Map<string, number>();
  for (let i = 0; i < items.length; i++) idxById.set(items[i].id, i);
  return idxById;
}

/** Reference identity snapshot of all 7 entity arrays of a `Brep` (#5148). */
export interface BrepEntityArrayRefs {
  readonly bodiesRef: readonly BrepBody[];
  readonly shellsRef: readonly BrepShell[];
  readonly facesRef: readonly BrepFace[];
  readonly loopsRef: readonly BrepLoop[];
  readonly coedgesRef: readonly BrepCoedge[];
  readonly edgesRef: readonly BrepEdge[];
  readonly verticesRef: readonly BrepVertex[];
}

function matchesAllBrepEntityArrays(refs: BrepEntityArrayRefs, brep: Brep): boolean {
  return (
    refs.bodiesRef === brep.bodies &&
    refs.shellsRef === brep.shells &&
    refs.facesRef === brep.faces &&
    refs.loopsRef === brep.loops &&
    refs.coedgesRef === brep.coedges &&
    refs.edgesRef === brep.edges &&
    refs.verticesRef === brep.vertices
  );
}

/** Cached id lookup maps for immutable B-rep entity arrays (#5148). */
export interface CachedBrepEntityMaps extends BrepEntityArrayRefs {
  readonly bodies: Map<string, BrepBody>;
  readonly shells: Map<string, BrepShell>;
  readonly faces: Map<string, BrepFace>;
  readonly loops: Map<string, BrepLoop>;
  readonly coedges: Map<string, BrepCoedge>;
  readonly edges: Map<string, BrepEdge>;
  readonly vertices: Map<string, BrepVertex>;
  readonly faceIdx: Map<string, number>;
  readonly loopIdx: Map<string, number>;
  readonly coedgeIdx: Map<string, number>;
  readonly edgeIdx: Map<string, number>;
  readonly vertIdx: Map<string, number>;
}

const _brepEntityMapsCache = new WeakMap<readonly BrepCoedge[], CachedBrepEntityMaps>();

export function cachedBrepEntityMaps(brep: Brep): CachedBrepEntityMaps {
  const hit = _brepEntityMapsCache.get(brep.coedges);
  if (hit && matchesAllBrepEntityArrays(hit, brep)) {
    return hit;
  }
  let _bodies: Map<string, BrepBody> | undefined;
  let _shells: Map<string, BrepShell> | undefined;
  let _faces: Map<string, BrepFace> | undefined;
  let _loops: Map<string, BrepLoop> | undefined;
  let _coedges: Map<string, BrepCoedge> | undefined;
  let _edges: Map<string, BrepEdge> | undefined;
  let _vertices: Map<string, BrepVertex> | undefined;
  let _fIdx: Map<string, number> | undefined;
  let _lIdx: Map<string, number> | undefined;
  let _cIdx: Map<string, number> | undefined;
  let _eIdx: Map<string, number> | undefined;
  let _vIdx: Map<string, number> | undefined;
  const entry: CachedBrepEntityMaps = {
    bodiesRef: brep.bodies,
    shellsRef: brep.shells,
    facesRef: brep.faces,
    loopsRef: brep.loops,
    coedgesRef: brep.coedges,
    edgesRef: brep.edges,
    verticesRef: brep.vertices,
    get bodies() { return (_bodies ??= indexById(brep.bodies)); },
    get shells() { return (_shells ??= indexById(brep.shells)); },
    get faces() { return (_faces ??= indexById(brep.faces)); },
    get loops() { return (_loops ??= indexById(brep.loops)); },
    get coedges() { return (_coedges ??= indexById(brep.coedges)); },
    get edges() { return (_edges ??= indexById(brep.edges)); },
    get vertices() { return (_vertices ??= indexById(brep.vertices)); },
    get faceIdx() { return (_fIdx ??= indexPosOnly(brep.faces)); },
    get loopIdx() { return (_lIdx ??= indexPosOnly(brep.loops)); },
    get coedgeIdx() { return (_cIdx ??= indexPosOnly(brep.coedges)); },
    get edgeIdx() { return (_eIdx ??= indexPosOnly(brep.edges)); },
    get vertIdx() { return (_vIdx ??= indexPosOnly(brep.vertices)); },
  };
  _brepEntityMapsCache.set(brep.coedges, entry);
  return entry;
}

/** Build `{ loops, coedges, edges }` id lookup maps for a B-rep. */
export const brepEdgeMaps = (brep: Brep) => {
  const m = cachedBrepEntityMaps(brep);
  return { loops: m.loops, coedges: m.coedges, edges: m.edges };
};

/** Orient vector `v` according to topological sense (`v` when `'forward'`, `-v` when `'reversed'`). */
export const orientSense = (v: Point, s: 'forward' | 'reversed'): Point => (s === 'forward' ? v : neg(v));

/** Start vertex id of a directed coedge on `edge`. */
export const coedgeStartVertex = (ce: { readonly sense: 'forward' | 'reversed' }, edge: { readonly vertices: readonly [string, string] }): string =>
  ce.sense === 'forward' ? edge.vertices[0] : edge.vertices[1];

/** End vertex id of a directed coedge on `edge`. */
export const coedgeEndVertex = (ce: { readonly sense: 'forward' | 'reversed' }, edge: { readonly vertices: readonly [string, string] }): string =>
  ce.sense === 'forward' ? edge.vertices[1] : edge.vertices[0];

/** Type guard: true when `face` carries a parametric NURBS `Surface` (not a `FacetPatch`). */
export const isNurbsFace = <T extends { readonly surface: Surface | FacetPatch }>(face: T): face is T & { readonly surface: Surface } =>
  face.surface.kind === 'surface';

/** True when a topological entity has `'forward'` sense. */
export const isForward = (entity: { readonly sense: string }): boolean =>
  entity.sense === 'forward';

/**
 * Sound dirty/frozen scope for an `analytic-boolean` stitched output whose input operand(s) were
 * already certified valid manifold solids (#5148). Public `checkBrep` never uses this scope; only
 * internal `stitchWith` and `touchChecked` skip `(frozenFromSameOperand × frozenFromSameOperand)`
 * pairs while validating 100% of global topology and `(dirty ∪ cross-operand) × (all AABB-overlapping)`.
 */
export interface BooleanCertifiedFrozenScope {
  /** Per-output-face index origin: `0` = certified frozen from operand A, `1` = certified frozen from operand B, `-1` = dirty/modified/new. */
  readonly frozenFaceOrigin: Int8Array;
  /**
   * Per-output-face subset origin: `0` or `1` when the output face is either certified frozen from that operand OR an
   * unflipped trimmed subset of a single certified face of that operand (`Interior(F_out) ⊆ Interior(F_in)`), else `-1`.
   */
  readonly subsetFaceOrigin?: Int8Array;
  /** Per-output-edge index origin: `0` = preserved verbatim from operand A, `1` = preserved verbatim from operand B, `-1` = dirty/modified/new. */
  readonly preservedEdgeOrigin: Int8Array;
  readonly hasFrozenA: boolean;
  readonly hasFrozenB: boolean;
  readonly dirtyFaceIndices: readonly number[];
  readonly dirtyEdgeIndices: readonly number[];
  readonly inheritedMaxVertexGap?: number;
  readonly activeFacesA?: readonly BrepFace[];
  readonly activeFaceIndicesA?: readonly number[];
  readonly activeFacesB?: readonly BrepFace[];
  readonly activeFaceIndicesB?: readonly number[];
  readonly activeEdgesA?: readonly BrepEdge[];
  readonly activeEdgeIndicesA?: readonly number[];
  readonly activeEdgesB?: readonly BrepEdge[];
  readonly activeEdgeIndicesB?: readonly number[];
  /** Parallel to `dirtyFaceIndices`: complete face-source entries for each dirty output face, or `null` when unknown. */
  readonly dirtyFaceSources?: readonly (readonly { readonly operand: 0 | 1; readonly faceId: string }[] | null)[];
  /** True when every output vertex came from a unique `PointSet3(vertexMergeTol)` index with `vertexMergeTol > brepVertexTol`. */
  readonly distinctPointVerticesCertified?: boolean;
}

export interface CertifiedBrepMetrics {
  readonly scaleMM: number;
  readonly maxEntityTol: number;
  readonly maxVertexGap: number;
  readonly hasFacetFace: boolean;
}

interface CertifiedBrepStamp extends CertifiedBrepMetrics, BrepEntityArrayRefs {
  readonly bodyCount: number;
  readonly shellCount: number;
  readonly faceCount: number;
  readonly loopCount: number;
  readonly coedgeCount: number;
  readonly edgeCount: number;
  readonly vertexCount: number;
}

interface BooleanFrozenScopeStamp extends BrepEntityArrayRefs {
  readonly bodyCount: number;
  readonly shellCount: number;
  readonly faceCount: number;
  readonly loopCount: number;
  readonly coedgeCount: number;
  readonly edgeCount: number;
  readonly vertexCount: number;
  readonly scope: BooleanCertifiedFrozenScope;
}

interface CertifiedVertexSeparationStamp extends BrepEntityArrayRefs {
  readonly vertexCount: number;
  readonly minPairwiseDistMM: number;
}

const certifiedBooleanShells = new WeakMap<readonly BrepCoedge[], CertifiedBrepStamp>();
const booleanFrozenScopes = new WeakMap<readonly BrepCoedge[], BooleanFrozenScopeStamp>();
const certifiedVertexSeparations = new WeakMap<readonly BrepVertex[], CertifiedVertexSeparationStamp>();

export function setCertifiedVertexSeparation(brep: Brep, minPairwiseDistMM: number): void {
  if (brep && Array.isArray(brep.vertices) && minPairwiseDistMM > 0) {
    certifiedVertexSeparations.set(brep.vertices, {
      bodiesRef: brep.bodies,
      shellsRef: brep.shells,
      facesRef: brep.faces,
      loopsRef: brep.loops,
      coedgesRef: brep.coedges,
      edgesRef: brep.edges,
      verticesRef: brep.vertices,
      vertexCount: brep.vertices.length,
      minPairwiseDistMM,
    });
  }
}

export function getCertifiedVertexSeparation(brep: Brep): number {
  if (!brep || !Array.isArray(brep.vertices)) return 0;
  const hit = certifiedVertexSeparations.get(brep.vertices);
  if (
    hit !== undefined &&
    matchesAllBrepEntityArrays(hit, brep) &&
    hit.vertexCount === brep.vertices.length
  ) {
    return hit.minPairwiseDistMM;
  }
  return 0;
}

export function markCertifiedBooleanBrep(
  brep: Brep,
  priorA?: CertifiedBrepMetrics,
  priorB?: CertifiedBrepMetrics,
  maxVertexGap = 0,
): void {
  if (!brep || !Array.isArray(brep.coedges) || !Array.isArray(brep.shells)) return;
  const scope = getBooleanCertifiedFrozenScope(brep);
  const pre = getPreindexedBrepTopology(brep);
  let hasFacetFace = false;
  let scaleMM = pre?.maxVertexCoordAbs ?? 0;
  let maxEntityTol = 0;
  if (
    scope &&
    pre &&
    pre.maxVertexCoordAbs !== undefined &&
    (!scope.hasFrozenA || priorA !== undefined) &&
    (!scope.hasFrozenB || priorB !== undefined)
  ) {
    if (scope.hasFrozenA && priorA) {
      if (priorA.hasFacetFace) hasFacetFace = true;
      if (priorA.maxEntityTol > maxEntityTol) maxEntityTol = priorA.maxEntityTol;
    }
    if (scope.hasFrozenB && priorB) {
      if (priorB.hasFacetFace) hasFacetFace = true;
      if (priorB.maxEntityTol > maxEntityTol) maxEntityTol = priorB.maxEntityTol;
    }
    for (let i = 0; i < scope.dirtyFaceIndices.length && !hasFacetFace; i++) {
      if (brep.faces[scope.dirtyFaceIndices[i]].surface.kind === 'facets') hasFacetFace = true;
    }
    for (let i = 0; i < scope.dirtyEdgeIndices.length; i++) {
      const e = brep.edges[scope.dirtyEdgeIndices[i]];
      if (e.tolerance > maxEntityTol) maxEntityTol = e.tolerance;
      const t0 = brep.vertices[pre.eV0Idx[scope.dirtyEdgeIndices[i]]].tolerance;
      const t1 = brep.vertices[pre.eV1Idx[scope.dirtyEdgeIndices[i]]].tolerance;
      if (t0 > maxEntityTol) maxEntityTol = t0;
      if (t1 > maxEntityTol) maxEntityTol = t1;
    }
    if (brep.vertices.length > 0 && brep.vertices[0].tolerance > maxEntityTol) {
      maxEntityTol = brep.vertices[0].tolerance;
    }
  } else {
    for (let i = 0; i < brep.faces.length; i++) {
      if (brep.faces[i].surface.kind === 'facets') { hasFacetFace = true; break; }
    }
    scaleMM = 0;
    for (let i = 0; i < brep.vertices.length; i++) {
      const v = brep.vertices[i], p = v.point;
      if (Math.abs(p[0]) > scaleMM) scaleMM = Math.abs(p[0]);
      if (Math.abs(p[1]) > scaleMM) scaleMM = Math.abs(p[1]);
      if (Math.abs(p[2]) > scaleMM) scaleMM = Math.abs(p[2]);
      if (v.tolerance > maxEntityTol) maxEntityTol = v.tolerance;
    }
    for (let i = 0; i < brep.edges.length; i++) {
      const t = brep.edges[i].tolerance;
      if (t > maxEntityTol) maxEntityTol = t;
    }
  }
  certifiedBooleanShells.set(brep.coedges, {
    bodiesRef: brep.bodies,
    shellsRef: brep.shells,
    facesRef: brep.faces,
    loopsRef: brep.loops,
    coedgesRef: brep.coedges,
    edgesRef: brep.edges,
    verticesRef: brep.vertices,
    bodyCount: brep.bodies.length,
    shellCount: brep.shells.length,
    faceCount: brep.faces.length,
    loopCount: brep.loops.length,
    coedgeCount: brep.coedges.length,
    edgeCount: brep.edges.length,
    vertexCount: brep.vertices.length,
    scaleMM,
    maxEntityTol,
    maxVertexGap,
    hasFacetFace,
  });
}

export function getCertifiedBooleanBrepMetrics(brep: Brep): CertifiedBrepMetrics | undefined {
  if (!brep || !Array.isArray(brep.coedges)) return undefined;
  const stamp = certifiedBooleanShells.get(brep.coedges);
  if (
    stamp !== undefined &&
    matchesAllBrepEntityArrays(stamp, brep) &&
    stamp.bodyCount === brep.bodies.length &&
    stamp.shellCount === brep.shells.length &&
    stamp.faceCount === brep.faces.length &&
    stamp.loopCount === brep.loops.length &&
    stamp.coedgeCount === brep.coedges.length &&
    stamp.edgeCount === brep.edges.length &&
    stamp.vertexCount === brep.vertices.length
  ) {
    return stamp;
  }
  return undefined;
}

export function isCertifiedBooleanBrep(brep: Brep): boolean {
  return getCertifiedBooleanBrepMetrics(brep) !== undefined;
}

export function setBooleanCertifiedFrozenScope(brep: Brep, scope: BooleanCertifiedFrozenScope): void {
  if (!brep || !Array.isArray(brep.coedges)) return;
  booleanFrozenScopes.set(brep.coedges, {
    bodiesRef: brep.bodies,
    shellsRef: brep.shells,
    facesRef: brep.faces,
    loopsRef: brep.loops,
    coedgesRef: brep.coedges,
    edgesRef: brep.edges,
    verticesRef: brep.vertices,
    bodyCount: brep.bodies.length,
    shellCount: brep.shells.length,
    faceCount: brep.faces.length,
    loopCount: brep.loops.length,
    coedgeCount: brep.coedges.length,
    edgeCount: brep.edges.length,
    vertexCount: brep.vertices.length,
    scope,
  });
}

export function getBooleanCertifiedFrozenScope(brep: Brep): BooleanCertifiedFrozenScope | undefined {
  if (!brep || !Array.isArray(brep.coedges)) return undefined;
  const hit = booleanFrozenScopes.get(brep.coedges);
  if (
    hit !== undefined &&
    matchesAllBrepEntityArrays(hit, brep) &&
    hit.bodyCount === brep.bodies.length &&
    hit.shellCount === brep.shells.length &&
    hit.faceCount === brep.faces.length &&
    hit.loopCount === brep.loops.length &&
    hit.coedgeCount === brep.coedges.length &&
    hit.edgeCount === brep.edges.length &&
    hit.vertexCount === brep.vertices.length &&
    hit.scope.frozenFaceOrigin.length === brep.faces.length &&
    hit.scope.preservedEdgeOrigin.length === brep.edges.length
  ) {
    return hit.scope;
  }
  return undefined;
}

/** Dense integer incidence arrays recorded during `buildBrep` for zero-Map manifold validation (#5148). */
export interface PreindexedBrepTopology extends BrepEntityArrayRefs {
  readonly bodiesCount?: number;
  readonly shellsCount?: number;
  readonly verticesCount?: number;
  readonly fLoopStart: Int32Array;
  readonly fLoopLen: Int32Array;
  readonly lCoedgeStart: Int32Array;
  readonly lCoedgeLen: Int32Array;
  readonly cEdgeIdx: Int32Array;
  readonly cLoopIdx: Int32Array;
  readonly cFaceIdx: Int32Array;
  readonly cNextIdx: Int32Array;
  readonly cPrevIdx: Int32Array;
  readonly cTwinIdx: Int32Array;
  readonly eV0Idx: Int32Array;
  readonly eV1Idx: Int32Array;
  readonly allBackpointersAndLoopsValid: boolean;
  readonly hasCoedgePcurve?: boolean;
  readonly hasTolGrowthOrInvalidTol?: boolean;
  readonly maxVertexCoordAbs?: number;
}

const preindexedTopologies = new WeakMap<readonly BrepCoedge[], PreindexedBrepTopology>();

export function setPreindexedBrepTopology(brep: Brep, topo: PreindexedBrepTopology): void {
  if (!brep || !Array.isArray(brep.coedges)) return;
  preindexedTopologies.set(brep.coedges, topo);
}

export function getPreindexedBrepTopology(brep: Brep): PreindexedBrepTopology | undefined {
  if (!brep || !Array.isArray(brep.coedges)) return undefined;
  const hit = preindexedTopologies.get(brep.coedges);
  if (!hit) return undefined;
  if (
    !matchesAllBrepEntityArrays(hit, brep) ||
    (hit.bodiesCount !== undefined && hit.bodiesCount !== brep.bodies.length) ||
    (hit.shellsCount !== undefined && hit.shellsCount !== brep.shells.length) ||
    hit.fLoopStart.length !== brep.faces.length ||
    hit.lCoedgeStart.length !== brep.loops.length ||
    hit.cEdgeIdx.length !== brep.coedges.length ||
    hit.eV0Idx.length !== brep.edges.length ||
    (hit.verticesCount !== undefined && hit.verticesCount !== brep.vertices.length)
  ) {
    return undefined;
  }
  return hit;
}
