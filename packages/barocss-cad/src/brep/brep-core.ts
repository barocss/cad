import { faceBoundaryContradiction } from './brep-boundary-binding-internal.js';
import { indexOpenBodyGenus, openBodyGenus } from './brep-open-genus-internal.js';
// One shared boundary representation (B-rep) for every modeling body family — step 1 of the
// brep-core plan: the data structure, one checker, and adapters from the existing result types.
//
//   Body → Shell → Face (surface, sense) → Loop (outer / inner) → Coedge (next, prev, twin, pcurve)
//        → Edge (3D curve, tolerance) → Vertex (point, tolerance)
//
// Records live in flat id-keyed arrays so a B-rep is plain JSON. Tolerances are per entity
// (CadNumericPolicy.linearTolerance of the body's scale by default), not one global constant.
import { curveDomain, surfaceDomain, validateCurve, validateSurface, curveEvaluator, surfaceEvaluator, surfaceEvaluatorInto } from '../core/math.js';
import { CadNumericPolicy } from '../numeric-policy.js';
import type { Curve, FacetPatch, Point, Surface } from '../types.js';
import { cross, dist as distance, dot } from '../core/vec3.js';
import { strictGeometry } from './brep-check-geometry.js';
import {
  brepSurfaceDigest,
  curveDigest,
  edgeEndpointKey,
  faceWindingKey,
  getCachedEdgeEndpointGap,
  getCachedPcurveGap,
  hasCachedFaceWinding,
  pcurveSampleKey,
  setCachedEdgeEndpointGap,
  setCachedFaceWinding,
  setCachedPcurveGap,
} from './brep-check-cache.js';
import { facetPatchProblem, facetVectorArea } from '../mesh/facet-patch.js';
import { closestPointOnSurface, surfaceSeedGrid, type SurfaceSeedGrid } from '../nurbs/surfaces/surface-closest.js';
import { KernelError, MESH_FACE_CONVERT_DIAGNOSTIC, type KernelDiagnostic } from '../core/barocss-error.js';
import { validateAnalyticDescriptor, type AnalyticSurfaceDescriptor } from './analytic-descriptor.js';
import { mergeLineageTables, validateLineageTable, type BrepLineageTable } from './brep-lineage.js';
import type { ToleranceGrowthRecord, ToleranceLedger } from '../exact-proof/certified-predicates.js';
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
export type BrepErrorReason = 'NOT_PLANAR_WITHIN_FLOAT';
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
const _bcP0 = new Float64Array(3);
const _bcP1 = new Float64Array(3);
const _bcP2 = new Float64Array(3);
const _bcP3 = new Float64Array(3);
/** ∂S/∂u × ∂S/∂v at the middle of the surface domain (central differences). */
export function surfaceNormalAtCentre(surface: Surface): Point {
  return surfaceNormalAtCentreWith(surface, surfaceEvaluatorInto(surface));
}
function surfaceNormalAtCentreWith(surface: Surface, evInto: (u: number, v: number, out: Float64Array | number[]) => void): Point {
  const u0 = surface.knotsU[surface.degreeU], u1 = surface.knotsU[surface.controlPoints.length];
  const v0 = surface.knotsV[surface.degreeV], v1 = surface.knotsV[surface.controlPoints[0].length];
  const um = (u0 + u1) / 2, vm = (v0 + v1) / 2, hu = (u1 - u0) * 1e-4, hv = (v1 - v0) * 1e-4;
  evInto(um + hu, vm, _bcP0); evInto(um - hu, vm, _bcP1);
  evInto(um, vm + hv, _bcP2); evInto(um, vm - hv, _bcP3);
  const ux = _bcP0[0] - _bcP1[0], uy = _bcP0[1] - _bcP1[1], uz = _bcP0[2] - _bcP1[2];
  const vx = _bcP2[0] - _bcP3[0], vy = _bcP2[1] - _bcP3[1], vz = _bcP2[2] - _bcP3[2];
  return [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
}
function bilinearPlaneNormal(s: Surface): Point | null {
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
/** Vector area (½∮ p × dp) of a loop of directed curve uses: straight and polyline uses by their corners, others sampled 16 times. */
export function loopVectorArea(uses: readonly { readonly curve: Curve; readonly sense: 'forward' | 'reversed' }[]): Point {
  return loopVectorAreaWith(uses);
}
function loopVectorAreaWith(uses: readonly { readonly curve: Curve; readonly sense: 'forward' | 'reversed' }[], evCache?: Map<Curve, (t: number) => Point>): Point {
  let first: Point | null = null, prev: Point | null = null;
  let ax = 0, ay = 0, az = 0;
  for (let ui = 0; ui < uses.length; ui++) {
    const u = uses[ui];
    // (A straight or polyline edge: its own corners, exactly; a curve sampled 16 times.)
    if (u.curve.degree === 1) {
      const p = u.curve.controlPoints, n = p.length, fwd = u.sense === 'forward';
      for (let k = 0; k + 1 < n; k++) {
        const q = p[fwd ? k : n - 1 - k] as Point;
        if (prev === null) { first = q; prev = q; }
        else {
          ax += (prev[1] * q[2] - prev[2] * q[1]) / 2;
          ay += (prev[2] * q[0] - prev[0] * q[2]) / 2;
          az += (prev[0] * q[1] - prev[1] * q[0]) / 2;
          prev = q;
        }
      }
      continue;
    }
    let ev = evCache?.get(u.curve);
    if (!ev) { ev = curveEvaluator(u.curve); evCache?.set(u.curve, ev); }
    const t0 = u.curve.knots[u.curve.degree], t1 = u.curve.knots[u.curve.controlPoints.length], fwd = u.sense === 'forward';
    for (let k = 0; k < 16; k++) {
      const f = k / 16, q = ev(fwd ? t0 + (t1 - t0) * f : t1 - (t1 - t0) * f);
      if (prev === null) { first = q; prev = q; }
      else {
        ax += (prev[1] * q[2] - prev[2] * q[1]) / 2;
        ay += (prev[2] * q[0] - prev[0] * q[2]) / 2;
        az += (prev[0] * q[1] - prev[1] * q[0]) / 2;
        prev = q;
      }
    }
  }
  if (prev !== null && first !== null) {
    ax += (prev[1] * first[2] - prev[2] * first[1]) / 2;
    ay += (prev[2] * first[0] - prev[0] * first[2]) / 2;
    az += (prev[0] * first[1] - prev[1] * first[0]) / 2;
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
function wrapsWithoutPolesWith(surface: Surface, reach: number, evInto: (u: number, v: number, out: Float64Array | number[]) => void): boolean {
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
    if (Math.hypot(_bcP0[0] - _bcP1[0], _bcP0[1] - _bcP1[1], _bcP0[2] - _bcP1[2]) <= reach
      && Math.hypot(_bcP0[0] - _bcP2[0], _bcP0[1] - _bcP2[1], _bcP0[2] - _bcP2[2]) <= reach) return false;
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
const planarSurface = (s: Surface) => s.degreeU === 1 && s.degreeV === 1 && s.controlPoints.length === 2 && s.controlPoints[0].length === 2;
const index = <T extends { id: string }>(items: readonly T[], kind: string, issues: string[]) => {
  const map = new Map<string, T>();
  for (const item of items) { if (map.has(item.id)) issues.push(`${kind}: duplicate id ${item.id}`); map.set(item.id, item); }
  return map;
};
/** Coedge start / end vertex ids. */
export function coedgeVertices(brep: Brep, coedge: BrepCoedge, edges = new Map(brep.edges.map(e => [e.id, e]))): [string, string] {
  const edge = edges.get(coedge.edge)!; return coedge.sense === 'forward' ? [edge.vertices[0], edge.vertices[1]] : [edge.vertices[1], edge.vertices[0]];
}

/**
 * Checks topology (references, loop cycles, twins, manifold edges and vertex links, Euler–Poincaré)
 * and geometry (edge ends on their vertices, pcurves on their surfaces) within entity tolerances.
 * `strict` adds the L0 geometric checks (brep-check-geometry.ts): edges on their faces' surfaces, loops
 * not crossing in a face's parameters, no sliver faces, tolerances under a cap of the model's size.
 */
export function checkBrep(brep: Brep, options: { readonly pcurveSamples?: number; readonly strict?: boolean; readonly requireGrowthReasonAboveMM?: number; readonly allowNonManifold?: boolean } = {}): BrepCheckReport {
  const issues: string[] = [], add = (kind: string, detail: string) => { if (issues.length < 32) issues.push(`${kind}: ${detail}`); };
  const bodies = index(brep.bodies, 'body', issues), shells = index(brep.shells, 'shell', issues), faces = index(brep.faces, 'face', issues);
  const loops = index(brep.loops, 'loop', issues), coedges = index(brep.coedges, 'coedge', issues), edges = index(brep.edges, 'edge', issues), vertices = index(brep.vertices, 'vertex', issues);
  const need = <T>(map: Map<string, T>, id: string | null, what: string): T | undefined => { const v = id === null ? undefined : map.get(id); if (!v) add('reference', `${what} → missing ${id}`); return v; };
  let maximumVertexGap = 0, maximumPcurveGap = 0;

  // #8: Validate per-entity recorded tolerance growth entries whenever present, and enforce recorded reasons above threshold if requested.
  const checkEntityToleranceGrowth = (kind: 'vertex' | 'edge', id: string, tol: number, growth?: readonly ToleranceGrowthRecord[]) => {
    if (!Number.isFinite(tol) || tol <= 0) { add('geometry', `${kind} ${id} has non-positive tolerance ${tol}`); return; }
    let maxRecorded = 0;
    if (growth !== undefined) {
      for (let gi = 0; gi < growth.length; gi++) {
        const rec = growth[gi];
        if (!rec.reason || rec.reason.trim().length === 0) add('geometry', `${kind} ${id} tolerance growth #${gi} is missing a recorded reason`);
        if (!Number.isFinite(rec.previousTolMM) || rec.previousTolMM < 0 || !Number.isFinite(rec.newTolMM) || rec.newTolMM < rec.previousTolMM) {
          add('geometry', `${kind} ${id} tolerance growth #${gi} is not monotonic (${rec.previousTolMM} -> ${rec.newTolMM})`);
        }
        if (rec.newTolMM > tol + 1e-15) add('geometry', `${kind} ${id} tolerance growth #${gi} (${rec.newTolMM} mm) exceeds entity tolerance (${tol} mm)`);
        if (rec.newTolMM > maxRecorded) maxRecorded = rec.newTolMM;
      }
    }
    if (options.requireGrowthReasonAboveMM !== undefined && tol > options.requireGrowthReasonAboveMM + 1e-15) {
      if (!growth || growth.length === 0 || maxRecorded + 1e-15 < tol) {
        add('geometry', `${kind} ${id} tolerance ${tol} mm exceeds ${options.requireGrowthReasonAboveMM} mm without a recorded growth reason`);
      }
    }
  };
  for (let vi = 0; vi < brep.vertices.length; vi++) {
    const v = brep.vertices[vi];
    if (v.toleranceGrowth !== undefined || options.requireGrowthReasonAboveMM !== undefined) {
      checkEntityToleranceGrowth('vertex', v.id, v.tolerance, v.toleranceGrowth);
    }
  }
  for (let ei = 0; ei < brep.edges.length; ei++) {
    const e = brep.edges[ei];
    if (e.toleranceGrowth !== undefined || options.requireGrowthReasonAboveMM !== undefined) {
      checkEntityToleranceGrowth('edge', e.id, e.tolerance, e.toleranceGrowth);
    }
  }

  // D417: exact bounded proof of an edge/surface contradiction, including faces without pcurves.
  for (const face of brep.faces) { const contradiction = faceBoundaryContradiction(brep, face); if (contradiction) add('geometry', contradiction); }
  if (brep.lineage !== undefined) { const why = validateLineageTable(brep.lineage); if (why) add('topology', `lineage: ${why}`); }

  // Persistent names, where present, are unique among faces and among edges.
  for (const list of [brep.faces, brep.edges] as const) {
    const seen = new Set<string>();
    for (const x of list) if (x.name !== undefined) { if (seen.has(x.name)) add('naming', `name ${x.name} is used twice`); seen.add(x.name); }
  }
  for (const b of brep.bodies) for (const s of b.shells) { const shell = need(shells, s, `body ${b.id}`); if (shell && shell.body !== b.id) add('reference', `shell ${s} does not point back to body ${b.id}`); }
  for (const s of brep.shells) {
    need(bodies, s.body, `shell ${s.id}`);
    for (const f of s.faces) { const face = need(faces, f, `shell ${s.id}`); if (face && face.shell !== s.id) add('reference', `face ${f} does not point back to shell ${s.id}`); }
  }
  const surfEvCache = new Map<Surface, (u: number, v: number, out: Float64Array | number[]) => void>();
  const getSurfEv = (S: Surface) => {
    let ev = surfEvCache.get(S);
    if (!ev) { ev = surfaceEvaluatorInto(S); surfEvCache.set(S, ev); }
    return ev;
  };
  const curveEvCache = new Map<Curve, (t: number) => Point>();
  const getCurveEv = (C: Curve) => {
    let ev = curveEvCache.get(C);
    if (!ev) { ev = curveEvaluator(C); curveEvCache.set(C, ev); }
    return ev;
  };
  const validSurfaces = new Set<Surface>();
  const outerLoopByFace = new Map<string, BrepLoop>(), ownedLoops = new Set<string>();
  const surfaceHashCache = new Map<Surface | FacetPatch, string>();
  const curveHashCache = new Map<Curve, string>();
  const getSurfaceHash = (s: Surface | FacetPatch): string => {
    let h = surfaceHashCache.get(s);
    if (h === undefined) { h = brepSurfaceDigest(s); surfaceHashCache.set(s, h); }
    return h;
  };
  const getCurveHash = (c: Curve): string => {
    let h = curveHashCache.get(c);
    if (h === undefined) { h = curveDigest(c); curveHashCache.set(c, h); }
    return h;
  };
  for (let fi = 0; fi < brep.faces.length; fi++) {
    const f = brep.faces[fi];
    need(shells, f.shell, `face ${f.id}`);
    if (f.surface.kind === 'facets') { const why = facetPatchProblem(f.surface); if (why) add('geometry', `face ${f.id} facets: ${why}`); }
    else if (!validSurfaces.has(f.surface)) {
      try { validateSurface(f.surface); validSurfaces.add(f.surface); } catch (e) { add('geometry', `face ${f.id} surface: ${(e as Error).message}`); }
    }
    if (f.analytic !== undefined) { const why = validateAnalyticDescriptor(f.analytic); if (why) add('geometry', `face ${f.id} analytic: ${why}`); }
    let outerCount = 0;
    let firstOuter: BrepLoop | undefined;
    for (let li = 0; li < f.loops.length; li++) {
      const l = f.loops[li];
      const loop = need(loops, l, `face ${f.id}`);
      if (loop) {
        if (loop.kind === 'outer') { outerCount++; if (!firstOuter) firstOuter = loop; }
        if (loop.face !== f.id) add('reference', `loop ${l} does not point back to face ${f.id}`);
        else ownedLoops.add(l);
      }
    }
    if (outerCount !== 1) add('topology', `face ${f.id} needs exactly one outer loop`);
    if (firstOuter) outerLoopByFace.set(f.id, firstOuter);
  }
  for (let ei = 0; ei < brep.edges.length; ei++) {
    const e = brep.edges[ei];
    const pv0 = vertices.get(e.vertices[0]), pv1 = vertices.get(e.vertices[1]);
    // Fast path for clamped unit-weight 2-point straight edges: direct O(1) validation avoids curve hashing + map lookup.
    if (pv0 && pv1) {
      const c = e.curve;
      if (c.kind === 'curve' && c.degree === 1 && c.controlPoints.length === 2 && c.weights.length === 2 && c.knots.length === 4
        && c.weights[0] === 1 && c.weights[1] === 1
        && c.knots[0] === c.knots[1] && c.knots[2] === c.knots[3] && Number.isFinite(c.knots[0]) && Number.isFinite(c.knots[2]) && c.knots[1] < c.knots[2]) {
        const p0 = c.controlPoints[0], p1 = c.controlPoints[1];
        if (p0.length === 3 && p1.length === 3
          && Number.isFinite(p0[0]) && Number.isFinite(p0[1]) && Number.isFinite(p0[2])
          && Number.isFinite(p1[0]) && Number.isFinite(p1[1]) && Number.isFinite(p1[2])) {
          const g0 = Math.hypot(p0[0] - pv0.point[0], p0[1] - pv0.point[1], p0[2] - pv0.point[2]);
          if (g0 > maximumVertexGap) maximumVertexGap = g0;
          if (g0 > Math.max(pv0.tolerance, e.tolerance)) add('geometry', `edge ${e.id} end is ${g0} mm from vertex ${pv0.id}`);
          const g1 = Math.hypot(p1[0] - pv1.point[0], p1[1] - pv1.point[1], p1[2] - pv1.point[2]);
          if (g1 > maximumVertexGap) maximumVertexGap = g1;
          if (g1 > Math.max(pv1.tolerance, e.tolerance)) add('geometry', `edge ${e.id} end is ${g1} mm from vertex ${pv1.id}`);
          continue;
        }
      }
    }
    let eCacheKey: string | undefined;
    if (pv0 && pv1) {
      eCacheKey = edgeEndpointKey(getCurveHash(e.curve), pv0.point, pv1.point);
      const cached = getCachedEdgeEndpointGap(eCacheKey);
      if (cached !== undefined && cached.g0 <= Math.max(pv0.tolerance, e.tolerance) && cached.g1 <= Math.max(pv1.tolerance, e.tolerance)) {
        if (cached.g0 > maximumVertexGap) maximumVertexGap = cached.g0;
        if (cached.g1 > maximumVertexGap) maximumVertexGap = cached.g1;
        continue;
      }
    }
    try { validateCurve(e.curve); } catch (err) { add('geometry', `edge ${e.id} curve: ${(err as Error).message}`); continue; }
    const v0 = need(vertices, e.vertices[0], `edge ${e.id}`), v1 = need(vertices, e.vertices[1], `edge ${e.id}`);
    const cp = e.curve.controlPoints, w = e.curve.weights, last = cp.length - 1;
    const t0 = e.curve.knots[e.curve.degree], t1 = e.curve.knots[cp.length];
    let g0 = 0, g1 = 0, edgeValid = true;
    if (v0) {
      const p0 = w[0] === 1 ? cp[0] : getCurveEv(e.curve)(t0);
      g0 = distance(p0, v0.point); if (g0 > maximumVertexGap) maximumVertexGap = g0;
      if (g0 > Math.max(v0.tolerance, e.tolerance)) { add('geometry', `edge ${e.id} end is ${g0} mm from vertex ${v0.id}`); edgeValid = false; }
    } else edgeValid = false;
    if (v1) {
      const p1 = w[last] === 1 ? cp[last] : getCurveEv(e.curve)(t1);
      g1 = distance(p1, v1.point); if (g1 > maximumVertexGap) maximumVertexGap = g1;
      if (g1 > Math.max(v1.tolerance, e.tolerance)) { add('geometry', `edge ${e.id} end is ${g1} mm from vertex ${v1.id}`); edgeValid = false; }
    } else edgeValid = false;
    if (edgeValid && eCacheKey !== undefined) setCachedEdgeEndpointGap(eCacheKey, g0, g1);
  }

  // Loops: coedges form one next/prev cycle in listed order, and consecutive coedges share a vertex.
  for (let li = 0; li < brep.loops.length; li++) {
    const l = brep.loops[li];
    // Existence alone is insufficient: face consumers omit trims absent from the owner's list.
    if (need(faces, l.face, `loop ${l.id}`) && !ownedLoops.has(l.id)) add('reference', `face ${l.face} does not list its loop ${l.id}`);
    const lc = l.coedges, n = lc.length;
    if (n === 0) { add('topology', `loop ${l.id} is empty`); continue; }
    for (let i = 0; i < n; i++) {
      const c = lc[i], ce = need(coedges, c, `loop ${l.id}`), following = lc[i + 1 < n ? i + 1 : 0];
      if (!ce) continue;
      const e = edges.get(ce.edge);
      if (!e) continue;
      if (ce.loop !== l.id) add('reference', `coedge ${c} does not point back to loop ${l.id}`);
      const nextCoedge = coedges.get(following);
      if (ce.next !== following || nextCoedge?.prev !== c) add('topology', `loop ${l.id}: next/prev of ${c} disagree with the loop order`);
      if (nextCoedge) {
        const nextEdge = edges.get(nextCoedge.edge);
        if (nextEdge) {
          const ceEnd = ce.sense === 'forward' ? e.vertices[1] : e.vertices[0];
          const nextStart = nextCoedge.sense === 'forward' ? nextEdge.vertices[0] : nextEdge.vertices[1];
          if (ceEnd !== nextStart) add('topology', `loop ${l.id}: ${c} does not end where ${following} starts`);
        }
      }
    }
  }

  // Twins and manifold edges: in a closed shell every edge has exactly two coedges, mutual twins, opposite senses.
  const usesOfEdge = new Map<string, BrepCoedge[]>();
  for (let ci = 0; ci < brep.coedges.length; ci++) {
    const c = brep.coedges[ci];
    if (!need(edges, c.edge, `coedge ${c.id}`)) continue;
    need(loops, c.loop, `coedge ${c.id}`);
    let list = usesOfEdge.get(c.edge);
    if (!list) usesOfEdge.set(c.edge, list = []);
    list.push(c);
    if (c.twin !== null) {
      const t = need(coedges, c.twin, `coedge ${c.id} twin`);
      if (t && (t.twin !== c.id || t.edge !== c.edge || t.sense === c.sense)) add('topology', `coedge ${c.id} and its twin ${c.twin} are not opposite uses of one edge`);
    }
  }
  const shellOfCoedge = (c: BrepCoedge) => faces.get(loops.get(c.loop)?.face ?? '')?.shell;
  const generalBodyIds = new Set(brep.bodies.filter(b => b.kind === 'general').map(b => b.id));
  const nonManifoldAware = options.allowNonManifold === true || generalBodyIds.size > 0;
  const isGeneralCoedge = (c: BrepCoedge) => {
    if (options.allowNonManifold === true) return true;
    const sh = shells.get(shellOfCoedge(c) ?? '');
    return sh !== undefined && generalBodyIds.has(sh.body);
  };
  let nonManifoldEdgeCount = 0;
  let maxEdgeUses = 0;
  for (let ei = 0; ei < brep.edges.length; ei++) {
    const e = brep.edges[ei];
    const uses = usesOfEdge.get(e.id), len = uses ? uses.length : 0;
    if (len > maxEdgeUses) maxEdgeUses = len;
    const closed = len > 0 && shells.get(shellOfCoedge(uses![0]) ?? '')?.closed;
    if (closed) {
      const allowNM = uses!.every(isGeneralCoedge);
      if (allowNM) {
        let fwd = 0, rev = 0;
        for (let ui = 0; ui < len; ui++) { if (uses![ui].sense === 'forward') fwd++; else rev++; }
        if (len < 2 || len % 2 !== 0 || fwd !== rev) {
          add('topology', `edge ${e.id} has unbalanced ${len} uses (fwd ${fwd}, rev ${rev}) in a general closed shell`);
        } else if (len > 2) {
          nonManifoldEdgeCount++;
        }
      } else if (len !== 2) {
        add('topology', `edge ${e.id} has ${len} uses in a closed shell (needs 2)`);
      }
    }
    if (len === 0) add('topology', `edge ${e.id} is unused`);
  }

  // Vertex links: around every vertex of a closed shell, twin(next(c)) walks one single cycle (or disjoint disc cycles for general bodies).
  const endingAt = new Map<string, BrepCoedge[]>();
  for (let ci = 0; ci < brep.coedges.length; ci++) {
    const c = brep.coedges[ci], e = edges.get(c.edge);
    if (!e) continue;
    const end = c.sense === 'forward' ? e.vertices[1] : e.vertices[0];
    let list = endingAt.get(end);
    if (!list) endingAt.set(end, list = []);
    list.push(c);
  }
  const seenLink = new Set<string>();
  let multiDiscVertexCount = 0;
  let maxVertexDiscs = 0;
  for (const [v, list] of endingAt) {
    if (!shells.get(shellOfCoedge(list[0]) ?? '')?.closed) continue;
    const allowNM = list.every(isGeneralCoedge);
    if (!allowNM) {
      seenLink.clear();
      let c: BrepCoedge | undefined = list[0];
      while (c && !seenLink.has(c.id) && seenLink.size <= list.length) { seenLink.add(c.id); const out = coedges.get(c.next); c = out?.twin ? coedges.get(out.twin) : undefined; }
      if (seenLink.size !== list.length) {
        let count = 0;
        for (let i = 0; i < list.length; i++) if (seenLink.has(list[i].id)) count++;
        add('topology', `vertex ${v} is not manifold (${count} of ${list.length} incoming coedges in one cycle)`);
      }
    } else {
      // Partition incoming coedges around vertex v into disjoint closed discs via twin(next(c)).
      const listSet = new Set(list.map(c => c.id));
      const visited = new Set<string>();
      let discs = 0;
      let broken = false;
      for (let i = 0; i < list.length; i++) {
        const start = list[i];
        if (visited.has(start.id)) continue;
        let c: BrepCoedge | undefined = start;
        let steps = 0;
        const cycle = new Set<string>();
        while (c && !cycle.has(c.id) && steps <= list.length) {
          cycle.add(c.id);
          steps++;
          const out = coedges.get(c.next);
          c = out?.twin ? coedges.get(out.twin) : undefined;
        }
        if (c?.id !== start.id) {
          broken = true;
          break;
        }
        for (const cid of cycle) if (listSet.has(cid)) visited.add(cid);
        discs++;
      }
      if (broken || visited.size !== list.length) {
        add('topology', `vertex ${v} in general body does not partition into closed face discs (${visited.size} of ${list.length} incoming coedges closed)`);
      } else {
        if (discs > maxVertexDiscs) maxVertexDiscs = discs;
        if (discs > 1) multiDiscVertexCount++;
      }
    }
  }

  // Pcurves: S(pcurve(t)) lies on the edge curve at the same parameter.
  const samples = Math.max(2, options.pcurveSamples ?? 5);
  for (const c of brep.coedges) {
    if (!c.pcurve) continue;
    const edge = edges.get(c.edge), face = faces.get(loops.get(c.loop)?.face ?? '');
    if (!edge || !face || face.surface.kind === 'facets') continue;
    // A pcurve stores only native U/V. A warm lift cache ignores the dummy Z coordinate,
    // so reject malformed chart storage before looking up a physical edge/surface gap.
    if (c.pcurve.controlPoints.some(point => point?.[2] !== 0)) {
      add('geometry', `coedge ${c.id} pcurve must use z = 0 in the surface chart`);
      continue;
    }
    const t0 = edge.curve.knots[edge.curve.degree], t1 = edge.curve.knots[edge.curve.controlPoints.length];
    const p0 = c.pcurve.knots[c.pcurve.degree], p1 = c.pcurve.knots[c.pcurve.controlPoints.length];
    if (p0 !== t0 || p1 !== t1) { add('geometry', `coedge ${c.id} pcurve domain differs from its edge`); continue; }
    const S = face.surface;
    const pcKey = pcurveSampleKey(getSurfaceHash(S), c, getCurveHash(edge.curve), samples);
    const cachedGap = getCachedPcurveGap(pcKey);
    if (cachedGap !== undefined && cachedGap <= edge.tolerance) {
      if (cachedGap > maximumPcurveGap) maximumPcurveGap = cachedGap;
      continue;
    }
    const edgeEv = getCurveEv(edge.curve), pcurveEv = curveEvaluator(c.pcurve);
    const surfEv = getSurfEv(S);
    const u0 = S.knotsU[S.degreeU], u1 = S.knotsU[S.controlPoints.length];
    const v0 = S.knotsV[S.degreeV], v1 = S.knotsV[S.controlPoints[0].length];
    let localMaxGap = 0, pcurveOk = true;
    // A unit-weight linear pcurve may turn at an interior knot between uniform stations.
    // On an affine chart and affine edge the lift residual is affine on each such span;
    // the endpoints bound it. This remains only an added witness for other chart/edge families.
    const polylineCorners = c.pcurve.degree === 1 && c.pcurve.controlPoints.length > 2 && c.pcurve.weights.every(w => w === 1)
      ? c.pcurve.controlPoints.length - 2 : 0;
    const uniformCount = Math.ceil(samples);
    for (let k = 0; k < uniformCount + polylineCorners; k++) {
      const t = k < uniformCount ? t0 + (t1 - t0) * k / (samples - 1) : c.pcurve.knots[2 + k - uniformCount];
      const uv = pcurveEv(t);
      if (uv[0] < u0 - 1e-9 || uv[0] > u1 + 1e-9 || uv[1] < v0 - 1e-9 || uv[1] > v1 + 1e-9) { add('geometry', `coedge ${c.id} pcurve leaves the surface domain`); pcurveOk = false; break; }
      surfEv(Math.min(u1, Math.max(u0, uv[0])), Math.min(v1, Math.max(v0, uv[1])), _bcP0);
      const ep = edgeEv(t);
      const gap = Math.hypot(_bcP0[0] - ep[0], _bcP0[1] - ep[1], _bcP0[2] - ep[2]);
      if (gap > localMaxGap) localMaxGap = gap;
      maximumPcurveGap = Math.max(maximumPcurveGap, gap);
      if (gap > edge.tolerance) { add('geometry', `coedge ${c.id} pcurve is ${gap} mm off its edge`); pcurveOk = false; break; }
    }
    if (pcurveOk && validSurfaces.has(S)) setCachedPcurveGap(pcKey, localMaxGap);
  }

  // Connectivity: the faces of a shell form one component through twin coedges.
  for (const sh of brep.shells) {
    const n = sh.faces.length;
    if (n <= 1) continue;
    const faceIdx = new Map<string, number>();
    let unique = 0;
    for (let i = 0; i < n; i++) if (!faceIdx.has(sh.faces[i])) faceIdx.set(sh.faces[i], unique++);
    if (unique <= 1) continue;
    const parent = new Int32Array(unique);
    const size = new Int32Array(unique);
    for (let i = 0; i < unique; i++) { parent[i] = i; size[i] = 1; }
    const find = (r: number): number => {
      while (parent[r] !== r) { parent[r] = parent[parent[r]]; r = parent[r]; }
      return r;
    };
    let components = unique;
    for (let fi = 0; fi < n; fi++) {
      const f = sh.faces[fi], aIdx = faceIdx.get(f)!;
      const face = faces.get(f);
      if (!face) continue;
      for (const l of face.loops) {
        const loop = loops.get(l);
        if (!loop) continue;
        for (const c of loop.coedges) {
          const co = coedges.get(c);
          if (!co || co.twin === null) continue;
          const twin = coedges.get(co.twin);
          if (!twin) continue;
          const other = loops.get(twin.loop)?.face;
          if (other === undefined) continue;
          const bIdx = faceIdx.get(other);
          if (bIdx === undefined) continue;
          let ra = find(bIdx), rb = find(aIdx);
          if (ra !== rb) {
            if (size[ra] < size[rb]) { const tmp = ra; ra = rb; rb = tmp; }
            parent[rb] = ra;
            size[ra] += size[rb];
            components--;
          }
        }
      }
    }
    if (components > 1) add('topology', `shell ${sh.id} is not connected (${components} components)`);
  }

  // Face sense: the outer loop runs counter-clockwise about the outward normal. Faces whose loop
  // encloses no net vector area (a full-turn wall between two rings) cannot be judged this way.
  for (const f of brep.faces) {
    // A facet face: its boundary's vector area (all loops, exactly along the polylines) is the triangles' vector area.
    if (f.surface.kind === 'facets') {
      const A = facetVectorArea(f.surface), B: Point = [0, 0, 0];
      for (const l of f.loops) for (const c of loops.get(l)?.coedges ?? []) {
        const ce = coedges.get(c), e = ce && edges.get(ce.edge); if (!ce || !e) continue;
        const p = ce.sense === 'forward' ? e.curve.controlPoints : [...e.curve.controlPoints].reverse();
        for (let i = 0; i + 1 < p.length; i++) { const x = cross(p[i], p[i + 1]); B[0] += x[0] / 2; B[1] += x[1] / 2; B[2] += x[2] / 2; }
      }
      const s = f.sense === 'forward' ? 1 : -1, b = f.surface.bounds, size = Math.max(1, ...Array.from(b, Math.abs));
      if (Math.hypot(B[0] - s * A[0], B[1] - s * A[1], B[2] - s * A[2]) > 1e-9 * size * size * Math.max(1, f.surface.indices.length / 3) ** 0.5) add('orientation', `face ${f.id}: its boundary does not run round its facets`);
      continue;
    }
    const outer = outerLoopByFace.get(f.id);
    if (!outer) continue;
    const surf = f.surface as Surface;
    if (!validSurfaces.has(surf)) continue;
    const oc = outer.coedges;
    const isPlanar = planarSurface(surf);
    let maxTol = 0, extent = 0, validUses = true, allStraight = true;
    for (let ci = 0; ci < oc.length; ci++) {
      const ce = coedges.get(oc[ci]);
      const e = ce ? edges.get(ce.edge) : undefined;
      if (!ce || !e) { validUses = false; break; }
      if (e.tolerance > maxTol) maxTol = e.tolerance;
      if (e.curve.degree !== 1) allStraight = false;
      const pts = e.curve.controlPoints;
      for (let pi = 0; pi < pts.length; pi++) {
        const p = pts[pi];
        const ax = Math.abs(p[0]), ay = Math.abs(p[1]), az = Math.abs(p[2]);
        if (ax > extent) extent = ax;
        if (ay > extent) extent = ay;
        if (az > extent) extent = az;
      }
    }
    if (!validUses) continue;
    let wKey: string | undefined;
    if (!(isPlanar && allStraight)) {
      const reachForKey = isPlanar ? 0 : Math.max(100 * maxTol, 1e-6 * Math.max(1, extent));
      wKey = faceWindingKey(f, getSurfaceHash(surf), outer, coedges, edges, reachForKey, getCurveHash);
      if (hasCachedFaceWinding(wKey)) continue;
    }
    const uses: { readonly curve: Curve; readonly sense: 'forward' | 'reversed' }[] = [];
    for (let ci = 0; ci < oc.length; ci++) {
      const ce = coedges.get(oc[ci])!;
      uses.push({ curve: edges.get(ce.edge)!.curve, sense: ce.sense });
    }
    const area = loopVectorAreaWith(uses, curveEvCache), size = Math.hypot(area[0], area[1], area[2]);
    const normal = bilinearPlaneNormal(surf) ?? surfaceNormalAtCentreWith(surf, getSurfEv(surf));
    if (size <= 1e-6 * Math.max(1, extent) ** 2 || Math.hypot(normal[0], normal[1], normal[2]) === 0) continue;
    const disagree = dot(area, normal) * (f.sense === 'forward' ? 1 : -1) < 0;
    const reach = (disagree || !isPlanar) ? Math.max(100 * maxTol, 1e-6 * Math.max(1, extent)) : 0;
    const winds = disagree || (!isPlanar && wrapsWithoutPolesWith(surf, reach, getSurfEv(surf))) ? loopWindsInDomain(surf, uses, reach) : undefined;
    const windingMismatch = winds === undefined ? disagree : winds !== (f.sense === 'forward');
    if (windingMismatch) add('orientation', `face ${f.id} sense disagrees with its outer loop`);
    else if (wKey !== undefined) setCachedFaceWinding(wKey);
  }

  // Euler–Poincaré per body.
  let openGenusIndex: ReturnType<typeof indexOpenBodyGenus> | undefined;
  const topology: BrepBodyTopology[] = new Array(brep.bodies.length);
  for (let bi = 0; bi < brep.bodies.length; bi++) {
    const b = brep.bodies[bi];
    let F = 0, L = 0, S = 0, closed = true;
    const bodyEdges = new Set<string>(), bodyVertices = new Set<string>();
    for (let si = 0; si < b.shells.length; si++) {
      const sh = shells.get(b.shells[si]);
      if (!sh) continue;
      S++;
      if (!sh.closed) closed = false;
      for (let fi = 0; fi < sh.faces.length; fi++) {
        const f = faces.get(sh.faces[fi]);
        if (!f) continue;
        F++;
        L += f.loops.length;
        for (let li = 0; li < f.loops.length; li++) {
          const lp = loops.get(f.loops[li]);
          if (!lp) continue;
          const lc = lp.coedges;
          for (let ci = 0; ci < lc.length; ci++) {
            const ce = coedges.get(lc[ci]);
            if (!ce) continue;
            if (!bodyEdges.has(ce.edge)) {
              bodyEdges.add(ce.edge);
              const e = edges.get(ce.edge);
              if (e) { bodyVertices.add(e.vertices[0]); bodyVertices.add(e.vertices[1]); }
            }
          }
        }
      }
    }
    const V = bodyVertices.size, E = bodyEdges.size;
    const closedGenus = S - (V - E + F - (L - F)) / 2;
    if (b.kind === 'solid' && closed && !(Number.isInteger(closedGenus) && closedGenus >= 0)) add('topology', `body ${b.id} fails Euler–Poincaré (V ${V}, E ${E}, F ${F}, L ${L}, S ${S})`);
    const genus = closed ? closedGenus : openBodyGenus(b, openGenusIndex ??= indexOpenBodyGenus(brep, { shells, faces, loops, coedges, edges, vertices, usesOfEdge, endingAt }));
    topology[bi] = { body: b.id, vertices: V, edges: E, faces: F, loops: L, shells: S, genus };
  }

  let maximumEdgeSurfaceGapMM = 0;
  if (options.strict) {
    if (brep.faces.length === 0) {
      add('topology', 'B-rep has no faces (empty result)');
    }
    let size = 1; for (const v of brep.vertices) for (const x of v.point) size = Math.max(size, Math.abs(x));
    maximumEdgeSurfaceGapMM = strictGeometry(brep, { loops, coedges, edges }, size, add, {
      vertices,
      issueCount: () => issues.length,
      getSurfaceHash,
      getCurveHash,
    }).maximumEdgeSurfaceGapMM;
  }

  return {
    valid: issues.length === 0, issues,
    counts: { bodies: brep.bodies.length, shells: brep.shells.length, faces: brep.faces.length, loops: brep.loops.length, coedges: brep.coedges.length, edges: brep.edges.length, vertices: brep.vertices.length },
    topology, maximumVertexGap: maximumVertexGap, maximumPcurveGap: maximumPcurveGap, maximumEdgeSurfaceGap: maximumEdgeSurfaceGapMM,
    ...(nonManifoldAware ? {
      nonManifold: {
        nonManifoldEdgeCount,
        maxEdgeUses,
        multiDiscVertexCount,
        maxVertexDiscs,
        generalBodyCount: generalBodyIds.size,
      },
    } : {}),
  };
}

/** Throws a BrepError carrying the report when the B-rep is not valid. */
export function assertValidBrep(brep: Brep): BrepCheckReport {
  const report = checkBrep(brep);
  if (!report.valid) throw new BrepError(report.issues[0].startsWith('geometry') ? 'GEOMETRY' : 'TOPOLOGY', report.issues[0], report);
  return report;
}

// ---- Builder ---------------------------------------------------------------------------------
// Adapters describe faces as loops of directed edge uses; the builder assigns ids, links next/prev,
// pairs twins by edge and fills tolerances.

export interface BrepLoopInput { readonly kind: 'outer' | 'inner'; readonly uses: readonly { readonly edge: string; readonly sense: 'forward' | 'reversed'; readonly pcurve?: Curve | null }[] }
export interface BrepFaceInput { readonly color?: string; readonly id: string; readonly surface: Surface | FacetPatch; readonly sense: 'forward' | 'reversed'; readonly loops: readonly BrepLoopInput[]; readonly name?: string; readonly analytic?: AnalyticSurfaceDescriptor }
export interface BrepShellInput { readonly id: string; readonly faces: readonly BrepFaceInput[]; readonly closed: boolean }
export interface BrepBuildInput {
  readonly source: Brep['source'];
  /** (`tolerance` on a vertex or an edge: its own, for one that is tolerant — a fitted offset's, D110; else the B-rep's.) */
  readonly vertices: readonly { readonly id: string; readonly point: Point; readonly tolerance?: number; readonly toleranceGrowth?: readonly ToleranceGrowthRecord[] }[];
  readonly edges: readonly { readonly id: string; readonly curve: Curve; readonly vertices: readonly [string, string]; readonly name?: string; readonly tolerance?: number; readonly toleranceGrowth?: readonly ToleranceGrowthRecord[] }[];
  readonly bodies: readonly { readonly id: string; readonly color?: string; readonly kind: 'solid' | 'sheet' | 'general'; readonly shells: readonly BrepShellInput[] }[];
  /** Entity tolerance; defaults to CadNumericPolicy.linearTolerance at the geometry's scale. */
  readonly tolerance?: number;
  readonly lineage?: BrepLineageTable;
  readonly toleranceLedger?: readonly ToleranceGrowthRecord[];
}

export function buildBrep(input: BrepBuildInput): Brep {
  let scale = 0;
  for (const v of input.vertices) for (const x of v.point) scale = Math.max(scale, Math.abs(x));
  // (A facet body has few vertices: its patches' extent counts too.)
  for (const b of input.bodies) for (const s of b.shells) for (const f of s.faces) if (f.surface.kind === 'facets') for (const x of f.surface.bounds) scale = Math.max(scale, Math.abs(x));
  const tol = input.tolerance ?? Math.max(CadNumericPolicy.linearTolerance, CadNumericPolicy.relativeLinearTolerance * scale);
  const bodies: BrepBody[] = [], shells: BrepShell[] = [], faces: BrepFace[] = [], loops: BrepLoop[] = [], coedges: BrepCoedge[] = [];
  const mutable: { -readonly [K in keyof BrepCoedge]: BrepCoedge[K] }[] = [];
  for (const b of input.bodies) {
    const shellIds: string[] = [];
    for (const s of b.shells) {
      const shellId = `${b.id}/${s.id}`; shellIds.push(shellId); const faceIds: string[] = [];
      for (const f of s.faces) {
        const faceId = `${shellId}/${f.id}`; faceIds.push(faceId); const loopIds: string[] = [];
        f.loops.forEach((l, li) => {
          const loopId = `${faceId}/l${li}`; loopIds.push(loopId);
          const ids = l.uses.map((_, ci) => `${loopId}/c${ci}`);
          l.uses.forEach((u, ci) => mutable.push({ id: ids[ci], edge: u.edge, sense: u.sense, loop: loopId, next: ids[(ci + 1) % ids.length], prev: ids[(ci - 1 + ids.length) % ids.length], twin: null, pcurve: u.pcurve ?? null }));
          loops.push({ id: loopId, face: faceId, kind: l.kind, coedges: ids });
        });
        faces.push({ ...(f.color ? { color: f.color } : {}), id: faceId, shell: shellId, surface: f.surface, sense: f.sense, loops: loopIds, ...(f.name === undefined ? {} : { name: f.name }), ...(f.analytic === undefined ? {} : { analytic: f.analytic }) });
      }
      shells.push({ id: shellId, body: b.id, faces: faceIds, closed: s.closed });
    }
    bodies.push({ ...(b.color ? { color: b.color } : {}), id: b.id, kind: b.kind, shells: shellIds });
  }
  // Twins: the two uses of each edge (or per-shell opposite-sense pairs for 2k-use edges in general bodies).
  const loopToShell = new Map<string, string>();
  const faceToShell = new Map(faces.map(f => [f.id, f.shell]));
  for (const lp of loops) loopToShell.set(lp.id, faceToShell.get(lp.face) ?? '');
  const byEdge = new Map<string, typeof mutable>();
  for (const c of mutable) { const list = byEdge.get(c.edge); if (list) list.push(c); else byEdge.set(c.edge, [c]); }
  for (const uses of byEdge.values()) {
    if (uses.length === 2 && uses[0].sense !== uses[1].sense) {
      uses[0].twin = uses[1].id; uses[1].twin = uses[0].id;
    } else if (uses.length >= 4 && uses.length % 2 === 0) {
      const byShell = new Map<string, typeof mutable>();
      for (const u of uses) {
        const sh = loopToShell.get(u.loop) ?? '';
        const list = byShell.get(sh);
        if (list) list.push(u); else byShell.set(sh, [u]);
      }
      for (const shUses of byShell.values()) {
        if (shUses.length === 2 && shUses[0].sense !== shUses[1].sense) {
          shUses[0].twin = shUses[1].id; shUses[1].twin = shUses[0].id;
        }
      }
    }
  }
  // (One at a time: a spread of a large solid's coedges overflows a worker's call stack.)
  for (const c of mutable) coedges.push(c);
  return {
    format: 'barocss-brep', version: 0, lengthUnit: 'mm', source: input.source, bodies, shells, faces, loops, coedges,
    edges: input.edges.map(e => ({ id: e.id, curve: e.curve, vertices: [e.vertices[0], e.vertices[1]] as const, tolerance: Math.max(tol, e.tolerance ?? 0), ...(e.name === undefined ? {} : { name: e.name }), ...(e.toleranceGrowth === undefined ? {} : { toleranceGrowth: e.toleranceGrowth }) })),
    vertices: input.vertices.map(v => ({ id: v.id, point: [v.point[0], v.point[1], v.point[2]] as Point, tolerance: Math.max(tol, v.tolerance ?? 0), ...(v.toleranceGrowth === undefined ? {} : { toleranceGrowth: v.toleranceGrowth }) })),
    ...(input.lineage === undefined ? {} : { lineage: input.lineage }),
    ...(input.toleranceLedger === undefined ? {} : { toleranceLedger: input.toleranceLedger }),
  };
}

/**
 * Grow a B-rep vertex's tolerance ONLY with a recorded reason (#8).
 * Throws BrepError('INPUT', ...) if the reason is empty or the growth is non-monotonic.
 */
export function growVertexTolerance(
  vertex: BrepVertex,
  newTolMM: number,
  info: { readonly measuredGapMM: number; readonly reason: string; readonly dRecord?: string; readonly fuzzCase?: string; readonly predicate?: string },
  ledger?: ToleranceLedger,
): BrepVertex {
  if (!Number.isFinite(newTolMM) || newTolMM < vertex.tolerance) {
    throw new BrepError('INPUT', `growVertexTolerance(${vertex.id}): newTolMM (${newTolMM}) must be >= current tolerance (${vertex.tolerance})`);
  }
  if (!info.reason || info.reason.trim().length === 0) {
    throw new BrepError('INPUT', `growVertexTolerance(${vertex.id}): tolerance growth requires a non-empty recorded reason`);
  }
  const rec: ToleranceGrowthRecord = Object.freeze({
    entityKind: 'vertex',
    entityId: vertex.id,
    previousTolMM: vertex.tolerance,
    newTolMM,
    measuredGapMM: info.measuredGapMM,
    multiplier: vertex.tolerance > 0 ? newTolMM / vertex.tolerance : 1,
    reason: info.reason,
    dRecord: info.dRecord,
    fuzzCase: info.fuzzCase,
    predicate: info.predicate,
  });
  if (ledger) ledger.record(rec);
  return {
    ...vertex,
    tolerance: newTolMM,
    toleranceGrowth: [...(vertex.toleranceGrowth ?? []), rec],
  };
}

/**
 * Grow a B-rep edge's tolerance ONLY with a recorded reason (#8).
 * Throws BrepError('INPUT', ...) if the reason is empty or the growth is non-monotonic.
 */
export function growEdgeTolerance(
  edge: BrepEdge,
  newTolMM: number,
  info: { readonly measuredGapMM: number; readonly reason: string; readonly dRecord?: string; readonly fuzzCase?: string; readonly predicate?: string },
  ledger?: ToleranceLedger,
): BrepEdge {
  if (!Number.isFinite(newTolMM) || newTolMM < edge.tolerance) {
    throw new BrepError('INPUT', `growEdgeTolerance(${edge.id}): newTolMM (${newTolMM}) must be >= current tolerance (${edge.tolerance})`);
  }
  if (!info.reason || info.reason.trim().length === 0) {
    throw new BrepError('INPUT', `growEdgeTolerance(${edge.id}): tolerance growth requires a non-empty recorded reason`);
  }
  const rec: ToleranceGrowthRecord = Object.freeze({
    entityKind: 'edge',
    entityId: edge.id,
    previousTolMM: edge.tolerance,
    newTolMM,
    measuredGapMM: info.measuredGapMM,
    multiplier: edge.tolerance > 0 ? newTolMM / edge.tolerance : 1,
    reason: info.reason,
    dRecord: info.dRecord,
    fuzzCase: info.fuzzCase,
    predicate: info.predicate,
  });
  if (ledger) ledger.record(rec);
  return {
    ...edge,
    tolerance: newTolMM,
    toleranceGrowth: [...(edge.toleranceGrowth ?? []), rec],
  };
}

/** A straight edge curve between two points, domain [0, 1]. */
export const lineCurve = (id: string, a: Point, b: Point): Curve => ({ kind: 'curve', id, degree: 1, knots: [0, 0, 1, 1], controlPoints: [[...a] as Point, [...b] as Point], weights: [1, 1] });

/** Several B-reps (with disjoint ids) as one B-rep holding all of their bodies. */
export function mergeBreps(breps: readonly Brep[], source: Brep['source']): Brep {
  const lineage = mergeLineageTables(...breps.map(b => b.lineage));
  return { format: 'barocss-brep', version: 0, lengthUnit: 'mm', source,
    bodies: breps.flatMap(b => b.bodies), shells: breps.flatMap(b => b.shells), faces: breps.flatMap(b => b.faces), loops: breps.flatMap(b => b.loops),
    coedges: breps.flatMap(b => b.coedges), edges: breps.flatMap(b => b.edges), vertices: breps.flatMap(b => b.vertices),
    ...(lineage ? { lineage } : {}) };
}
