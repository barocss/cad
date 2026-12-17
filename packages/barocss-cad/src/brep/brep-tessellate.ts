import { assertBoundaryBindings } from './brep-boundary-binding-internal.js';
import { circleFromCommonWeightGauge } from './brep-circle-gauge.js';
// Display tessellation of a shared B-rep (brep-core step 2). Every edge is sampled once and both of
// its faces use those exact points, so the mesh is watertight by construction (no welding). The B-rep
// edges come out as polylines too, so viewers can draw real model edges instead of guessing creases.
//
//   planar faces       boundary loops (outer + holes) projected to the plane, holes bridged, ear-clipped
//   ruled faces        two rails joined by straight sides, each side one line or a chain of collinear
//                      lines (extruded sides, cylinder walls with a seam, walls spanning several
//                      levels): triangle strip between the rails, fans over the side chains
//   trimmed cylinders  any other face on a circular cylinder (holes, notches, ellipse and quartic
//                      trims): its loops triangulated in (r·θ, height) from the shared edge samples,
//                      then interior edges wider than one angular step bisected conformingly
//   other surfaces     any smooth patch without poles (tori, cones, general NURBS): its loops
//                      triangulated in its arc-length scaled (u, v) domain, grid points one angular
//                      step apart inserted Delaunay-wise, then interior edges across which the normal
//                      turns by more than 1.5 steps bisected conformingly
//   other faces        refused (BrepError GEOMETRY): poles, seams inside one face, edges off the surface
import { BrepError, type Brep, type BrepCoedge, type BrepEdge } from './brep-core.js';
import { curveEvaluator, evaluateCurve, curveDomain, surfaceDomain, surfaceEvaluator, surfaceEvaluatorInto, surfaceD1Into } from '../core/math.js';
import type { Curve, FacetPatch, Point, Surface, XY } from '../types.js';
import { add as add3, cross, dot, scale as scale3, sub, unit } from '../core/vec3.js';
import { surfaceD1Evaluator } from '../core/derivatives.js';
import { rationalEdgeStations } from './compressed-edge-stations.js';
import { matchesPolygonBoundary, requestCrossingChordSplits, requestMultiRingCrossingChordSplits, turn, type Triangle } from './brep-planar-boundary.js';
import { hasDisjointSimpleRings, triangulatePolygon, type EarCost } from './polygon-triangulate.js';

export interface BrepMeshFace { readonly faceId: string; readonly kind: 'planar' | 'ruled' | 'trimmed' | 'facet'; readonly vertexOffset: number; readonly vertexCount: number; readonly indexOffset: number; readonly indexCount: number }
export interface BrepMeshEdge { readonly edgeId: string; readonly points: Float64Array }
export interface BrepMesh { readonly positions: Float64Array; readonly normals: Float64Array; readonly indices: Uint32Array; readonly faces: readonly BrepMeshFace[]; readonly edges: readonly BrepMeshEdge[] }
export interface BrepTessellationOptions { readonly segmentsPerQuarter?: number }
/** Internal optional preparation only. It must not mutate source or choose geometry. */
export type NativeMeshPreparationKind = 'source-records' | 'edge-stations' | 'boundary' | 'face-points' | 'face-triangles' | 'adjacency' | 'unfold-entries' | 'diagonals' | 'segment-entries' | 'seed-records' | 'local-seeds' | 'turning-axis' | 'turning-pairs' | 'legalize-depth' | 'joined-vertices' | 'joined-triangles';
export interface NativeMeshPreparationGuard { check(kind: NativeMeshPreparationKind, owner: string, nextCount: number): void }


const isLine = (c: Curve) => c.degree === 1 && c.controlPoints.length === 2;

/**
 * A rational quadratic circular arc (spans of control points P2s, P2s+1, P2s+2 with one common positive endpoint weight):
 * centre, radius, and a frame fixed by the plane alone (canonical normal; first axis from world X),
 * so every circle in one plane shares it.
 */
export function circleOf(curve: Curve): { c: Point; r: number; e1: Point; e2: Point; spans: { k0: number; k1: number; phi: number }[]; a0: number; sign: number } | null {
  return unitCircleOf(curve) ?? circleFromCommonWeightGauge(curve, unitCircleOf);
}

/** Original unit-weight recognition, including its arithmetic and admission order. */
function unitCircleOf(curve: Curve): ReturnType<typeof circleOf> {
  const p = curve.controlPoints, w = curve.weights, n = (p.length - 1) / 2;
  if (curve.degree !== 2 || !Number.isInteger(n) || n < 1 || curve.knots.length !== 2 * n + 4) return null;
  const spans: { k0: number; k1: number; phi: number }[] = [];
  for (let s = 0; s < n; s++) {
    if (Math.abs(w[2 * s] - 1) > 1e-12 || Math.abs(w[2 * s + 2] - 1) > 1e-12 || !(w[2 * s + 1] > 0 && w[2 * s + 1] < 1)) return null;
    spans.push({ k0: curve.knots[2 + 2 * s], k1: curve.knots[3 + 2 * s], phi: 2 * Math.acos(w[2 * s + 1]) });
  }
  // Centre: P0 + (M − P0) scaled, where M is the chord midpoint and P1 the tangent intersection.
  const P0 = p[0], P1 = p[1], P2 = p[2], M: Point = [(P0[0] + P2[0]) / 2, (P0[1] + P2[1]) / 2, (P0[2] + P2[2]) / 2];
  const half = spans[0].phi / 2, h = Math.hypot(...sub(M, P1)); if (h === 0) return null;
  const r = Math.hypot(...sub(P0, M)) / Math.sin(half), toward = unit(sub(M, P1)), d = r / Math.cos(half);
  const c: Point = [P1[0] + toward[0] * d, P1[1] + toward[1] * d, P1[2] + toward[2] * d];
  for (let s = 0; s <= n; s++) if (Math.abs(Math.hypot(...sub(p[2 * s], c)) - r) > 1e-9 * Math.max(1, r)) return null;
  let nrm = unit(cross(sub(P0, c), sub(P2, c)));
  const big = [0, 1, 2].reduce((m, i) => Math.abs(nrm[i]) > Math.abs(nrm[m]) ? i : m, 0), sign = nrm[big] > 0 ? 1 : -1;
  nrm = [nrm[0] * sign, nrm[1] * sign, nrm[2] * sign];
  let e1: Point = [1 - nrm[0] * nrm[0], -nrm[0] * nrm[1], -nrm[0] * nrm[2]];
  if (Math.hypot(...e1) < 0.5) e1 = [-nrm[1] * nrm[0], 1 - nrm[1] * nrm[1], -nrm[1] * nrm[2]];
  e1 = unit(e1); const e2 = cross(nrm, e1), q = sub(P0, c);
  return { c, r, e1, e2, spans, a0: Math.atan2(dot(q, e2), dot(q, e1)), sign };
}

/**
 * Parameters along an edge: its ends for a line; for a circular arc, the points of one angular grid
 * (shared by all circles of a plane) — internally tangent circles then sample as scaled copies of each
 * other about the tangent point, so their polylines never cross; otherwise by the control polygon's
 * turning angle.
 */
function edgeParameters(curve: Curve, perQuarter: number, capacity?: NativeMeshPreparationGuard, owner = '', brepScale = 0): number[] {
  const [t0, t1] = curveDomain(curve);
  if (isLine(curve)) { capacity?.check('edge-stations', owner, 2); return [t0, t1]; }
  // A polyline (a facet face's edge): exactly its corners, the mesh vertices both faces share — any other
  // sample would leave a crack or a T-junction against the facets.
  if (curve.degree === 1) { const out: number[] = []; for (const k of curve.knots) if (out[out.length - 1] !== k) { capacity?.check('edge-stations', owner, out.length + 1); out.push(k); } return out; }
  const circle = circleOf(curve);
  if (circle) {
    const step = Math.PI / 2 / perQuarter, total = circle.spans.reduce((a, s) => a + s.phi, 0), out = [t0];
    // Angles measured from the start along the curve; grid angles are absolute (sign: frame orientation).
    const dir = circle.sign, from = circle.a0;
    const first = dir > 0 ? Math.ceil(from / step) : Math.floor(from / step);
    for (let k = first; ; k += dir) {
      const beta = (k * step - from) * dir; if (beta >= total - step / 4) break;
      if (beta <= step / 4) continue;
      let acc = 0, s = 0; while (s < circle.spans.length - 1 && acc + circle.spans[s].phi < beta) acc += circle.spans[s++].phi;
      const sp = circle.spans[s], tau = (Math.tan((beta - acc - sp.phi / 2) / 2) / Math.tan(sp.phi / 4) + 1) / 2;
      capacity?.check('edge-stations', owner, out.length + 1);
      out.push(sp.k0 + (sp.k1 - sp.k0) * Math.min(1, Math.max(0, tau)));
    }
    capacity?.check('edge-stations', owner, out.length + 1); out.push(t1); return out;
  }
  let turning = 0; const p = curve.controlPoints;
  for (let i = 1; i + 1 < p.length; i++) {
    const a = unit(sub(p[i], p[i - 1])), b = unit(sub(p[i + 1], p[i]));
    turning += Math.acos(Math.max(-1, Math.min(1, dot(a, b))));
  }
  // Fitted high-CP NURBS curves on tiny segments (e.g. near-tangent cylinder intersections) can exhibit
  // control-polygon Gibbs oscillation whose raw leg-to-leg turning exceeds the actual evaluated curve's
  // turning by orders of magnitude (#4386, #4389). By B-spline variation-diminishing, the curve turns no
  // more than its control polygon; when a multi-span curve reports > π turning or is a short micro-edge
  // relative to the B-rep scale, measure true evaluated chord deviation and turning so micro-edges are
  // never over-subdivided into sub-1e-12 mm² degenerate boundary triangles (whose chord-triangle area
  // scales as chordLen * maxDev / (2 * n³)).
  const endChordLen = p.length >= 2 ? Math.hypot(p[p.length - 1][0] - p[0][0], p[p.length - 1][1] - p[0][1], p[p.length - 1][2] - p[0][2]) : 0;
  const isShortMultiSpan = p.length > curve.degree + 4 && brepScale > 0 && endChordLen > 0 && endChordLen <= 1e-3 * brepScale;
  let areaCapN = Infinity;
  let shortGuard: { ev: (t: number) => Point; minTriArea: number; canCollapseToChord: boolean } | null = null;
  if (p.length > curve.degree + 4 && (turning > Math.PI || isShortMultiSpan)) {
    const ev = curveEvaluator(curve);
    const sampleCount = Math.min(Math.max(16, p.length), 256);
    const pts: Point[] = new Array(sampleCount + 1);
    let chordScale = brepScale;
    for (let k = 0; k <= sampleCount; k++) {
      const pt = ev(k === sampleCount ? t1 : t0 + (t1 - t0) * k / sampleCount);
      pts[k] = pt;
      if (brepScale <= 0) {
        chordScale = Math.max(chordScale, Math.abs(pt[0]), Math.abs(pt[1]), Math.abs(pt[2]));
      }
    }
    const pStart = pts[0], pEnd = pts[sampleCount];
    const chordVec = sub(pEnd, pStart);
    const chordLen = Math.hypot(chordVec[0], chordVec[1], chordVec[2]);
    let maxDev = 0;
    if (chordLen > 0) {
      const invLen2 = 1 / (chordLen * chordLen);
      for (let k = 1; k < sampleCount; k++) {
        const rel = sub(pts[k], pStart);
        const proj = Math.max(0, Math.min(1, dot(rel, chordVec) * invLen2));
        const dx = rel[0] - chordVec[0] * proj;
        const dy = rel[1] - chordVec[1] * proj;
        const dz = rel[2] - chordVec[2] * proj;
        const dev = Math.hypot(dx, dy, dz);
        if (dev > maxDev) maxDev = dev;
      }
      const refScale = brepScale > 0 ? brepScale : Math.max(1, chordScale);
      const chordDevTol = 1e-6 * refScale;
      const minTriArea = 4e-12 * Math.min(1, refScale * refScale);
      const singleMidArea = 0.5 * chordLen * maxDev;
      // For a smooth arc of chord L and sagitta h subdivided into n segments, the triangle formed
      // by three consecutive stations has area ≈ 4 L h / n³ = 8 * singleMidArea / n³ (exact at n = 2).
      // If even n = 2 falls below minTriArea AND the curve lies within chordDevTol of its chord,
      // emit [t0, t1]; otherwise cap n so boundary chord triangles stay above minTriArea (#4389).
      if (maxDev <= chordDevTol && singleMidArea < minTriArea) {
        capacity?.check('edge-stations', owner, 2);
        return [t0, t1];
      }
      if (isShortMultiSpan || maxDev <= chordDevTol) {
        areaCapN = Math.max(2, Math.floor(2 * Math.cbrt(singleMidArea / minTriArea)));
        shortGuard = { ev, minTriArea, canCollapseToChord: maxDev <= chordDevTol };
      }
    }
    if (turning > Math.PI) {
      const minSeg = 1e-12 * Math.max(1, chordScale);
      let evalTurning = 0;
      let prevDir: Point | null = null;
      let prevPt = pts[0];
      for (let k = 1; k <= sampleCount; k++) {
        const d = sub(pts[k], prevPt);
        const len = Math.hypot(d[0], d[1], d[2]);
        if (len <= minSeg) continue;
        const dir: Point = [d[0] / len, d[1] / len, d[2] / len];
        if (prevDir) evalTurning += Math.acos(Math.max(-1, Math.min(1, dot(prevDir, dir))));
        prevDir = dir;
        prevPt = pts[k];
      }
      turning = Math.min(turning, evalTurning);
    }
  }
  let n = Math.min(areaCapN, Math.max(2, Math.ceil(turning / (Math.PI / 2) * perQuarter)));
  const buildStations = (segCount: number): number[] => {
    capacity?.check('edge-stations', owner, segCount + 1);
    return rationalEdgeStations(curve, segCount + 1, capacity ? next => capacity.check('edge-stations', owner, next) : undefined)
      ?? Array.from({ length: segCount + 1 }, (_, k) => k === segCount ? t1 : t0 + (t1 - t0) * k / segCount);
  };
  let stations = buildStations(n);
  // Exact consecutive-station triangle-area guard for micro-edges (#4595): the asymptotic circular-arc
  // bound above can overestimate the smallest actual chord triangle when curvature varies along a
  // micro-edge (e.g. 45° near-tangent cylinder intersections). Coarsen n until every consecutive
  // station triple stays safely above minTriArea (collapsing to [t0, t1] when within chordDevTol).
  if (shortGuard && stations.length >= 3) {
    const { ev, minTriArea, canCollapseToChord } = shortGuard;
    const hasTinyTriple = (ts: readonly number[]): boolean => {
      const qs = ts.map(ev);
      for (let k = 1; k + 1 < qs.length; k++) {
        const a = qs[k - 1], b = qs[k], c = qs[k + 1];
        const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
        const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
        const area = 0.5 * Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
        if (area < minTriArea) return true;
      }
      return false;
    };
    while (n > 2 && hasTinyTriple(stations)) {
      n = Math.max(2, Math.floor(n / 2));
      stations = buildStations(n);
    }
    if (canCollapseToChord && stations.length >= 3 && hasTinyTriple(stations)) {
      capacity?.check('edge-stations', owner, 2);
      return [t0, t1];
    }
  }
  return stations;
}

/**
 * Triangulates a polygon with holes (outer counter-clockwise, holes clockwise); returns index triples.
 * Weakly simple input is accepted: rings may touch at shared points (a hole touching the boundary is
 * bridged there with no new edge), and zero-width spikes (curves tangent at a point, sampled as
 * overlapping chords) are cut off as degenerate triangles, so every boundary segment stays in the
 * mesh. Orientation tests use a tolerance relative to the polygon's size.
 */
export function triangulatePolygonWithHoles(outer: readonly XY[], holes: readonly (readonly XY[])[], earCost?: EarCost, capacity?: NativeMeshPreparationGuard, owner = ''): Triangle[] {
  const triangles = triangulatePolygon(outer, holes, earCost, false, capacity, owner);
  if (!triangles) throw new BrepError('GEOMETRY', 'Planar face could not be triangulated');
  return triangles;
}

/** A flat bilinear patch's frame (its normal along ∂S/∂u × ∂S/∂v), or null when the surface is not one. */
export function planar(surface: Surface): { origin: Point; normal: Point; e1: Point; e2: Point } | null {
  if (surface.degreeU !== 1 || surface.degreeV !== 1 || surface.controlPoints.length !== 2 || surface.controlPoints[0].length !== 2) return null;
  const [[p00, p01], [p10, p11]] = surface.controlPoints, u = sub(p10, p00), v = sub(p01, p00), n = cross(u, v);
  const corner = sub(p11, [p10[0] + v[0], p10[1] + v[1], p10[2] + v[2]]);
  if (Math.hypot(...corner) > 1e-9 * Math.max(1, Math.hypot(...u), Math.hypot(...v)) || Math.hypot(...n) === 0) return null;
  const e1 = unit(u), normal = unit(n); return { origin: p00, normal, e1, e2: cross(normal, e1) };
}

interface CachedFullTessellation {
  readonly facesRef: Brep['faces'];
  readonly edgesRef: Brep['edges'];
  readonly verticesRef: Brep['vertices'];
  readonly mesh: BrepMesh;
  readonly parameters: Map<string, FaceParameters>;
  readonly segments: Map<string, EdgeSegment>;
  readonly edgeParameters: Map<BrepEdge, readonly number[]>;
}
const fullTessellations = new WeakMap<Brep, Map<number, CachedFullTessellation>>();

function clampPerQuarter(options: BrepTessellationOptions = {}): number {
  return Math.max(1, Math.min(64, Math.floor(options.segmentsPerQuarter ?? 8)));
}

function getOrBuildFullTessellation(brep: Brep, options: BrepTessellationOptions = {}): CachedFullTessellation {
  const perQuarter = clampPerQuarter(options);
  let byQ = fullTessellations.get(brep);
  const existing = byQ?.get(perQuarter);
  if (
    existing
    && existing.facesRef === brep.faces
    && existing.edgesRef === brep.edges
    && existing.verticesRef === brep.vertices
  ) {
    return existing;
  }
  const parameters = new Map<string, FaceParameters>();
  const segments = new Map<string, EdgeSegment>();
  const edgeParameters = new Map<BrepEdge, readonly number[]>();
  const mesh = tessellate(brep, options, parameters, null, segments, undefined, edgeParameters);
  const entry: CachedFullTessellation = {
    facesRef: brep.faces,
    edgesRef: brep.edges,
    verticesRef: brep.vertices,
    mesh,
    parameters,
    segments,
    edgeParameters,
  };
  if (!byQ) {
    byQ = new Map();
    fullTessellations.set(brep, byQ);
  }
  byQ.set(perQuarter, entry);
  return entry;
}

export function tessellateBrep(brep: Brep, options: BrepTessellationOptions = {}): BrepMesh {
  return getOrBuildFullTessellation(brep, options).mesh;
}

/** Retain the final native stations of the same mesh, including any shared-edge refinement. */
export function tessellateBrepWithEdgeParameters(brep: Brep, options: BrepTessellationOptions = {}) {
  const cached = getOrBuildFullTessellation(brep, options);
  return { mesh: cached.mesh, edgeParameters: cached.edgeParameters };
}

/** Internal HLR preparation: retain face UV parameters (and optional loft edge stations) in one pass. */
export function tessellateBrepForHiddenLine(brep: Brep, options: BrepTessellationOptions = {}, trackEdges = false) {
  const cached = getOrBuildFullTessellation(brep, options);
  return {
    mesh: cached.mesh,
    edgeParameters: trackEdges ? cached.edgeParameters : undefined,
    parameters: cached.parameters,
  };
}

/** A face's vertices in a parameter domain of its surface, and the exact surface there (mass quadrature). */
export interface FaceParameters {
  readonly uv: readonly XY[]; readonly at: (u: number, v: number) => Point;
  /** Exact cylinder-frame differential and projection, all in the same arc-length/height coordinates. */
  readonly analytic?: {
    partials(u: number, v: number): readonly [Point, Point];
    project(point: Point, seed: readonly [number, number]): XY;
    projectDerivative(point: Point, derivative: Point): XY;
  };
  /** The triangles covering the domain (local indices) when they differ from the mesh's: on a pole side, those collapsed in space. */
  readonly domain?: readonly (readonly [number, number, number])[];
  /** `uv` is the surface's own (u, v), `at` its own evaluator: its knots and domain apply (FRk8b, D167). Else a frame's (a ruled wall's) parameters. */
  readonly own?: true;
}
/** The mesh with, for the faces triangulated in a parameter domain, each vertex's (u, v) there; `only`: just those faces (their edges sampled as for the whole B-rep). */
/** An edge's stretch between two of its samples: its curve, and the parameters at `from` (a sample point) and at the other end. */
export interface EdgeSegment { readonly curve: Curve; readonly from: Point; readonly tFrom: number; readonly tTo: number }
export function tessellateBrepWithParameters(brep: Brep, options: BrepTessellationOptions = {}, only: ReadonlySet<string> | null = null, capacity?: NativeMeshPreparationGuard): { mesh: BrepMesh; parameters: Map<string, FaceParameters>; segments: Map<string, EdgeSegment> } {
  if (!capacity) {
    if (only === null) {
      const cached = getOrBuildFullTessellation(brep, options);
      return { mesh: cached.mesh, parameters: cached.parameters, segments: cached.segments };
    }
    const perQuarter = clampPerQuarter(options);
    const cached = fullTessellations.get(brep)?.get(perQuarter);
    if (
      cached
      && cached.facesRef === brep.faces
      && cached.edgesRef === brep.edges
      && cached.verticesRef === brep.vertices
    ) {
      const faces: BrepMeshFace[] = [];
      for (let i = 0; i < cached.mesh.faces.length; i++) {
        const f = cached.mesh.faces[i];
        if (only.has(f.faceId)) faces.push(f);
      }
      return {
        mesh: { ...cached.mesh, faces },
        parameters: cached.parameters,
        segments: cached.segments,
      };
    }
  }
  const parameters = new Map<string, FaceParameters>(), segments = new Map<string, EdgeSegment>();
  return { mesh: tessellate(brep, options, parameters, only, segments, capacity), parameters, segments };
}
/** The key of a mesh segment between two sample points, the same either way round (for `segments`). */
export function segmentKey(a: ArrayLike<number>, b: ArrayLike<number>): string {
  const p = `${a[0]},${a[1]},${a[2]}`, q = `${b[0]},${b[1]},${b[2]}`;
  return p < q ? `${p}|${q}` : `${q}|${p}`;
}

function tessellate(brep: Brep, options: BrepTessellationOptions, parameters: Map<string, FaceParameters> | null, only: ReadonlySet<string> | null = null, segments: Map<string, EdgeSegment> | null = null, capacity?: NativeMeshPreparationGuard, retainedEdgeParameters?: Map<BrepEdge, readonly number[]>): BrepMesh {
  capacity?.check('source-records', '', brep.bodies.length + brep.shells.length + brep.faces.length + brep.loops.length + brep.coedges.length + brep.edges.length + brep.vertices.length);
  assertBoundaryBindings(brep);
  const perQuarter = Math.max(1, Math.min(64, Math.floor(options.segmentsPerQuarter ?? 8)));
  const edges = new Map(brep.edges.map(e => [e.id, e])), loops = new Map(brep.loops.map(l => [l.id, l])), coedges = new Map(brep.coedges.map(c => [c.id, c]));
  for (const l of brep.loops) for (const id of l.coedges) { const c = coedges.get(id); if (!c || !edges.has(c.edge)) throw new BrepError('TOPOLOGY', `loop ${l.id}: coedge ${id} or its edge is missing`); }
  const edgesOf = new Map(brep.faces.map(f => [f.id, new Set(f.loops.flatMap(l => loops.get(l)!.coedges.map(c => coedges.get(c)!.edge)))]));
  const subsetOnly = only !== null && !retainedEdgeParameters && !capacity;
  let activeEdges: Set<string> | null = null;
  let refiningFaces: Set<string> | null = null;
  let neededEdges: Set<string> | null = null;
  if (subsetOnly) {
    activeEdges = new Set<string>();
    for (const f of brep.faces) {
      if (!only.has(f.id)) continue;
      for (const eid of edgesOf.get(f.id)!) activeEdges.add(eid);
    }
    refiningFaces = new Set<string>();
    neededEdges = new Set<string>(activeEdges);
    for (const f of brep.faces) {
      const fe = edgesOf.get(f.id)!;
      let touch = only.has(f.id);
      if (!touch) for (const eid of fe) if (activeEdges.has(eid)) { touch = true; break; }
      if (touch) {
        refiningFaces.add(f.id);
        for (const eid of fe) neededEdges.add(eid);
      }
    }
  }
  // Faces on a cylinder that are not two rails with straight sides: triangulated in their (r·θ, height) domain.
  const trimmed = new Map<string, CylinderFrame>(), ruledCylinders = new Map<string, CylinderFrame>();
  let bMinX = Infinity, bMinY = Infinity, bMinZ = Infinity;
  let bMaxX = -Infinity, bMaxY = -Infinity, bMaxZ = -Infinity;
  for (const v of brep.vertices) {
    const pt = v.point;
    if (pt[0] < bMinX) bMinX = pt[0]; if (pt[0] > bMaxX) bMaxX = pt[0];
    if (pt[1] < bMinY) bMinY = pt[1]; if (pt[1] > bMaxY) bMaxY = pt[1];
    if (pt[2] < bMinZ) bMinZ = pt[2]; if (pt[2] > bMaxZ) bMaxZ = pt[2];
  }
  const brepScale = bMinX <= bMaxX ? Math.hypot(bMaxX - bMinX, bMaxY - bMinY, bMaxZ - bMinZ) : 0;
  const params = new Map<string, number[]>();
  const vertPairEdgeCounts = new Map<string, number>();
  for (const e of brep.edges) {
    if (neededEdges && !neededEdges.has(e.id)) continue;
    params.set(e.id, edgeParameters(e.curve, perQuarter, capacity, e.id, brepScale));
    if (e.vertices.length >= 2 && e.vertices[0] !== e.vertices[1]) {
      const va = e.vertices[0], vb = e.vertices[1];
      const pk = va < vb ? `${va}|${vb}` : `${vb}|${va}`;
      vertPairEdgeCounts.set(pk, (vertPairEdgeCounts.get(pk) ?? 0) + 1);
    }
  }
  // Multi-edge lune guard (#4376): when 2+ distinct B-rep edges share the same endpoint pair
  // (e.g. opposite seams of a thin sphere-sphere intersection lens), ensure each edge has >= 1
  // interior sample point so distinct curved edges never collapse onto one shared mesh edge.
  for (const e of brep.edges) {
    if (neededEdges && !neededEdges.has(e.id)) continue;
    if (e.vertices.length < 2 || e.vertices[0] === e.vertices[1]) continue;
    const va = e.vertices[0], vb = e.vertices[1];
    const pk = va < vb ? `${va}|${vb}` : `${vb}|${va}`;
    if ((vertPairEdgeCounts.get(pk) ?? 0) < 2) continue;
    const ts = params.get(e.id);
    if (ts && ts.length === 2) {
      params.set(e.id, [ts[0], 0.5 * (ts[0] + ts[1]), ts[1]]);
    }
  }
  const curveEvs = new Map<string, (t: number) => Point>();
  const curveEvOf = (e: BrepEdge): (t: number) => Point => {
    let ev = curveEvs.get(e.id);
    if (!ev) { ev = curveEvaluator(e.curve); curveEvs.set(e.id, ev); }
    return ev;
  };
  for (const face of brep.faces) {
    if (refiningFaces && !refiningFaces.has(face.id)) continue;
    if (face.surface.kind === 'facets' || planar(face.surface)) continue;
    const frame = cylinderFrame(face.surface); if (!frame) continue;
    if (railsOf(face, loops, coedges, edges) === undefined) trimmed.set(face.id, frame);
    else if (hasCircularBase(face.surface, frame)) ruledCylinders.set(face.id, frame);
  }
  const refined = new Set<string>(), gridded = new Map<string, number>(), rows = 2 * perQuarter;
  // Straight rails of a curved ruled face (a loft's side): sampled as finely as its other rail, or a
  // quarter turn's worth when both are straight (a twisted side), so the strip can follow the surface.
  for (const face of brep.faces) {
    if (refiningFaces && !refiningFaces.has(face.id)) continue;
    if (face.surface.kind === 'facets' || planar(face.surface) || trimmed.has(face.id) || flat(face.surface)) continue;
    const rails = railsOf(face, loops, coedges, edges); if (rails === undefined) continue;
    const ids = rails.map(r => coedges.get(loops.get(face.loops.find(l => loops.get(l)!.kind === 'outer')!)!.coedges[r])!.edge);
    const frame = ruledFrame(face.surface), outer = loops.get(face.loops.find(l => loops.get(l)!.kind === 'outer')!)!.coedges.map(c => coedges.get(c)!.edge);
    // A twisted side (its normal turns along its rulings) is also cut into rows, one per quarter
    // turn's step of that twist (at least two, at most a quarter turn's worth): its two straight
    // sides sampled at the rows, so its neighbours share those points.
    const sideIds = outer.filter((_, i) => i !== rails[0] && i !== rails[1]), twist = outer.length === 4 ? frame.twist() : 0;
    const across = Math.max(2, Math.min(rows, Math.ceil(twist / (Math.PI / 2 / perQuarter))));
    if (twist > 0 && sideIds.every(id => isLine(edges.get(id)!.curve) && (!refined.has(id) || params.get(id)!.length === across + 1))) {
      for (const id of sideIds) { const [t0, t1] = curveDomain(edges.get(id)!.curve); capacity?.check('edge-stations', id, across + 1); params.set(id, Array.from({ length: across + 1 }, (_, j) => j === across ? t1 : t0 + (t1 - t0) * j / across)); refined.add(id); }
      gridded.set(face.id, across);
    }
    ids.forEach((id, k) => {
      const e = edges.get(id)!, o = edges.get(ids[1 - k])!; if (!isLine(e.curve) || refined.has(id)) return;
      const [t0, t1] = curveDomain(e.curve), a = e.curve.controlPoints[0] as Point, d = sub(e.curve.controlPoints[1] as Point, a), dd = dot(d, d);
      refined.add(id);
      if (!isLine(o.curve)) {
        // At the other rail's samples' parameters across, so that both rails pair point for point.
        capacity?.check('edge-stations', id, params.get(o.id)!.length);
        const oEv = curveEvOf(o);
        const there = params.get(o.id)!.map(t => oEv(t)), io = frame.isoOf(there), ie = frame.isoOf([a, add3(a, d)]);
        if (io >= 0 && ie >= 0 && (io >> 1) === (ie >> 1) && io !== ie) {
          const ts = there.map(p => frame.project(io, p)[0]).map(u => frame.point(ie, u)).map(p => t0 + (t1 - t0) * dot(sub(p, a), d) / dd).sort((x, y) => x - y);
          ts[0] = t0; ts[ts.length - 1] = t1; params.set(id, ts); return;
        }
      }
      const n = Math.max(params.get(id)!.length - 1, isLine(o.curve) ? 2 * perQuarter : params.get(o.id)!.length - 1);
      capacity?.check('edge-stations', id, n + 1); params.set(id, Array.from({ length: n + 1 }, (_, j) => j === n ? t1 : t0 + (t1 - t0) * j / n));
    });
  }
  // An edge's end samples are its vertices' points: every face meeting at a corner then has the very same
  // position there (two curves evaluated at their ends differ in the last bits, which cracks the mesh).
  const vertexPoint = new Map(brep.vertices.map(v => [v.id, v.point as Point]));
  // Up to two curved-face refinements: an edge chord a curved face's triangles tilt from (the chord off the surface by its sagitta,
  // the face's points near it — a dent where the faces meet, darkened by depth-based ambient occlusion, D79) has its
  // midpoint added to its edge, which both faces share, and those faces are tessellated again (PERF3 A5: only those;
  // a face's mesh reads its own loops' samples only, so the others' stand, and the mesh is the same).
  // (Not an edge of a facet face: its points are the mesh's own, which it triangulates as they are.)
  const facetEdges = new Set(brep.faces.filter(f => f.surface.kind === 'facets').flatMap(f => f.loops.flatMap(l => loops.get(l)!.coedges.map(c => coedges.get(c)!.edge))));
  const sampled = (e: BrepEdge): Point[] => {
    const ts = params.get(e.id)!;
    capacity?.check('edge-stations', e.id, ts.length);
    const ev = curveEvOf(e);
    const s = new Array<Point>(ts.length);
    for (let i = 0; i < ts.length; i++) s[i] = ev(ts[i]);
    const a = vertexPoint.get(e.vertices[0]), b = vertexPoint.get(e.vertices[1]);
    if (a && s.length) s[0] = [a[0], a[1], a[2]];
    if (b && s.length > 1) s[s.length - 1] = [b[0], b[1], b[2]];
    return s;
  };
  const samples = new Map<string, Point[]>(), segIndex = new Map<string, [string, number]>(), edgeKeys = new Map<string, string[]>();
  const targetEdges = activeEdges ? brep.edges.filter(e => activeEdges!.has(e.id)) : brep.edges;
  for (const e of targetEdges) samples.set(e.id, sampled(e));
  const index = (id: string, add: boolean) => {
    const sm = samples.get(id)!;
    if (add) {
      const keys = new Array<string>(Math.max(0, sm.length - 1));
      for (let j = 0; j + 1 < sm.length; j++) {
        capacity?.check('segment-entries', '', segIndex.size + 1);
        const k = segmentKey(sm[j], sm[j + 1]);
        keys[j] = k;
        segIndex.set(k, [id, j]);
      }
      edgeKeys.set(id, keys);
    } else {
      const keys = edgeKeys.get(id);
      if (keys) {
        for (let j = 0; j < keys.length; j++) {
          const k = keys[j];
          if (segIndex.get(k)?.[0] === id) segIndex.delete(k);
        }
        edgeKeys.delete(id);
      }
    }
  };
  for (const e of targetEdges) if (!facetEdges.has(e.id)) index(e.id, true);
  // Each face's mesh, kept from round to round (local indices), joined in the faces' order at the end.
  interface FaceMesh { positions: number[]; normals: number[]; indices: number[]; faces: BrepMeshFace[] }
  const meshes = new Map<string, FaceMesh>();
  // (The curved faces' diagonals between boundary points, for `splitTakenDiagonals`, by face: kept over the rounds, a face
  // tessellated again dropping its own.)
  const diagonals = new Map<string, string>();
  let dirty: Set<string> | null = null;
  const repairedPlanar = new Set<string>();
  let curvedRounds = 0, planarRounds = 0, remainingCrossingChecks = 262144;
  for (;;) {
    const splits = new Map<string, Set<number>>();
    let curvedSplit = false, planarSplit = false;
    const along = (c: BrepCoedge) => { const s = samples.get(c.edge)!; return c.sense === 'forward' ? s : [...s].reverse(); };
    const boundary = (loopId: string) => { const loop = loops.get(loopId)!; if (capacity) { let count = 0; for (const id of loop.coedges) count += samples.get(coedges.get(id)!.edge)!.length - 1; capacity.check('boundary', loop.face, count); } return withoutSpurs(loop.coedges, coedges).map(id => coedges.get(id)!); };
    /** A loop as one ring of points (each coedge without its last point). */
    const ring = (loopId: string) => boundary(loopId).flatMap(c => along(c).slice(0, -1));

    let positions: number[] = [], normals: number[] = [], indices: number[] = [], faces: BrepMeshFace[] = [];
    // (`exact`: the surface's own normal at each point (along Su × Sv), where known: the shading then matches across
    // a smooth edge between faces — an average of each face's own triangles differs on either side of it, D79.)
    const emit = (faceId: string, kind: BrepMeshFace['kind'], pts: Point[], tris: [number, number, number][], flat: Point | null, exact: (Point | null)[] | null = null, sense = 1) => {
      const nPts = pts.length, nTris = tris.length;
      capacity?.check('face-points', faceId, nPts); capacity?.check('face-triangles', faceId, nTris);
      const base = positions.length / 3, indexOffset = indices.length;
      for (let i = 0; i < nPts; i++) {
        const p = pts[i];
        positions.push(p[0], p[1], p[2]);
      }
      let needSmooth = false;
      if (!flat) {
        if (!exact) needSmooth = true;
        else {
          for (let i = 0; i < nPts; i++) if (!exact[i]) { needSmooth = true; break; }
        }
      }
      if (!needSmooth) {
        for (let t = 0; t < nTris; t++) {
          const tri = tris[t];
          indices.push(base + tri[0], base + tri[1], base + tri[2]);
        }
        if (flat) {
          const fx = flat[0], fy = flat[1], fz = flat[2];
          for (let i = 0; i < nPts; i++) normals.push(fx, fy, fz);
        } else {
          for (let i = 0; i < nPts; i++) {
            const e = exact![i]!;
            normals.push(sense * e[0], sense * e[1], sense * e[2]);
          }
        }
        faces.push({ faceId, kind, vertexOffset: base, vertexCount: nPts, indexOffset, indexCount: indices.length - indexOffset });
        return;
      }
      const acc = new Float64Array(nPts * 3);
      for (let t = 0; t < nTris; t++) {
        const tri = tris[t], a = tri[0], b = tri[1], c = tri[2];
        indices.push(base + a, base + b, base + c);
        const pa = pts[a], pb = pts[b], pc = pts[c];
        const ux = pb[0] - pa[0], uy = pb[1] - pa[1], uz = pb[2] - pa[2];
        const vx = pc[0] - pa[0], vy = pc[1] - pa[1], vz = pc[2] - pa[2];
        const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
        const oa = a * 3, ob = b * 3, oc = c * 3;
        acc[oa] += nx; acc[oa + 1] += ny; acc[oa + 2] += nz;
        acc[ob] += nx; acc[ob + 1] += ny; acc[ob + 2] += nz;
        acc[oc] += nx; acc[oc + 1] += ny; acc[oc + 2] += nz;
      }
      // Smooth within the face: points at one position (a seam) share one normal (wanted only where there is no
      // exact one).
      const key = (p: Point) => `${p[0]},${p[1]},${p[2]}`, byPos = new Map<string, Point>();
      for (let i = 0; i < nPts; i++) {
        const k = key(pts[i]), s = byPos.get(k), o = i * 3;
        if (s) { s[0] += acc[o]; s[1] += acc[o + 1]; s[2] += acc[o + 2]; }
        else byPos.set(k, [acc[o], acc[o + 1], acc[o + 2]]);
      }
      for (let i = 0; i < nPts; i++) {
        // (Su × Sv is outward for a forward face, inward for a reversed one.)
        const e = exact?.[i];
        if (e) normals.push(sense * e[0], sense * e[1], sense * e[2]);
        else {
          const n = unit(byPos.get(key(pts[i]))!);
          normals.push(n[0], n[1], n[2]);
        }
      }
      faces.push({ faceId, kind, vertexOffset: base, vertexCount: nPts, indexOffset, indexCount: indices.length - indexOffset });
    };

    for (const face of brep.faces) {
      if (only && !only.has(face.id)) continue;
      if (dirty && !dirty.has(face.id)) continue;
      const mine: FaceMesh = { positions: [], normals: [], indices: [], faces: [] };
      meshes.set(face.id, mine); ({ positions, normals, indices, faces } = mine);
      // A facet face: its own triangles (the mesh's exact points, which its polyline edges pass through), smooth
      // within the face, turned over when its sense is reversed.
      if (face.surface.kind === 'facets') { emitFacets(face.id, face.surface, face.sense === 'forward', positions, normals, indices, faces, capacity); continue; }
      const surface: Surface = face.surface, sign = face.sense === 'forward' ? 1 : -1, plane = planar(surface);
      const outerId = face.loops.find(l => loops.get(l)!.kind === 'outer')!, innerIds = face.loops.filter(l => l !== outerId);
      if (plane) {
        const normal: Point = [plane.normal[0] * sign, plane.normal[1] * sign, plane.normal[2] * sign], e2 = cross(normal, plane.e1);
        const to2 = (p: Point): XY => { const d = sub(p, plane.origin); return [dot(d, plane.e1), dot(d, e2)]; };
        const outline = boundary(outerId), outer = outline.flatMap(c => along(c).slice(0, -1)), holes = innerIds.map(ring);
        const flatOuter = outer.map(to2);
        const tris = triangulatePolygon(flatOuter, holes.map(h => h.map(to2)), undefined, false, capacity, face.id);
        if (!holes.length && (!tris || repairedPlanar.has(face.id))) {
          // Independently sampled curves can cross as chords on a narrow planar trim. Only retry
          // single-ring failures and propagate added stations through the existing shared-edge pass.
          remainingCrossingChecks -= Math.max(0, flatOuter.length * (flatOuter.length - 3) / 2);
          const retry = remainingCrossingChecks >= 0
            ? requestCrossingChordSplits(flatOuter, outline, edges, params, facetEdges, splits) : 'blocked';
          if (retry === 'split' && planarRounds < 6) {
            repairedPlanar.add(face.id);
            planarSplit = true;
            continue;
          }
          if (retry !== 'clear' || !tris || !matchesPolygonBoundary(flatOuter, [], tris)) {
            throw new BrepError('GEOMETRY', 'Planar face could not be triangulated');
          }
        }
        if (!tris) throw new BrepError('GEOMETRY', 'Planar face could not be triangulated');
        const flatAll = [...flatOuter, ...holes.flatMap(h => h.map(to2))];
        eliminatePlanarCollinearSlivers(flatAll, tris);
        emit(face.id, 'planar', [...outer, ...holes.flat()], tris, normal);
        continue;
      }
      const frame = trimmed.get(face.id);
      if (frame) {
        // Per coedge, so a full-turn wall's seam (an edge used twice) can be told apart.
        const ids = [outerId, ...innerIds], kept = ids.map(l => withoutSpurs(loops.get(l)!.coedges, coedges)), used = kept.flatMap(cs => cs.map(c => coedges.get(c)!.edge));
        const seam = new Set(used.filter((e, i) => used.indexOf(e) !== i));
        const parts = kept.map(cs => cs.map(c => { const co = coedges.get(c)!; return { points: along(co).slice(0, -1), seam: seam.has(co.edge) }; }));
        const cylRes = cylinderTriangles(face, frame, parts, Math.PI / 2 / perQuarter, capacity);
        if ('crossingRings' in cylRes) {
          const totalRingPts = cylRes.crossingRings.reduce((sum, r) => sum + r.length, 0);
          remainingCrossingChecks -= Math.max(0, totalRingPts * (totalRingPts - 3) / 2);
          const boundaries = kept.map(cs => cs.map(c => coedges.get(c)!));
          const retry = remainingCrossingChecks >= 0
            ? requestMultiRingCrossingChordSplits(cylRes.crossingRings, boundaries, edges, params, facetEdges, splits) : 'blocked';
          if (retry === 'split' && curvedRounds < 6) {
            curvedSplit = true;
            continue;
          }
          throw new BrepError('GEOMETRY', 'Planar face could not be triangulated');
        }
        const { pts, tris, uv } = cylRes;
        splitTakenDiagonals(face.id, pts, uv, tris, null, parts.reduce((n, r) => n + r.reduce((m, c) => m + c.points.length, 0), 0), frame.at, segIndex, diagonals, capacity);
        emit(face.id, 'trimmed', pts, tris, null);
        parameters?.set(face.id, { uv, at: frame.at, analytic: cylinderDifferential(frame) }); continue;
      }
      const sides = loops.get(outerId)!.coedges.map(id => coedges.get(id)!), count = sides.length;
      const rails = railsOf(face, loops, coedges, edges);
      if (rails === undefined) {
        // Any other parametric surface without a seam: triangulated in its (u, v) domain.
        if (ring(outerId).length < 3 || !isSmoothPatch(face.surface)) throw new BrepError('GEOMETRY', `face ${face.id}: a singular surface or a degenerate loop cannot be tessellated`);
        // (Its edges' own tolerance: a fitted offset's edges lie within theirs of its cells, D112.)
        const near = Math.max(0, ...[outerId, ...innerIds].flatMap(l => loops.get(l)!.coedges.map(c => edges.get(coedges.get(c)!.edge)!.tolerance)));
        const rings = [ring(outerId), ...innerIds.map(ring)], { pts, tris, uv, domain, normals: exact } = surfaceTriangles(face, rings, Math.PI / 2 / perQuarter, near, capacity);
        // (A boundary point at a pole stands twice, its normal null at both: the boundary's points come before the interior's.)
        const poleTwice = exact.reduce((n, x) => x ? n : n + 1, 0) / 2, boundary = rings.reduce((n, r) => n + r.length, 0) + poleTwice;
        // (A point added there takes the surface's own normal, along Su × Sv, as the others have.)
        let D1: ReturnType<typeof surfaceD1Evaluator> | undefined;
        for (let i = exact.length, n = splitTakenDiagonals(face.id, pts, uv, tris, domain, boundary, surfaceEvaluator(face.surface), segIndex, diagonals, capacity); n && i < pts.length; i++) {
          const d = (D1 ??= surfaceD1Evaluator(face.surface))(uv[i][0], uv[i][1]), c = cross(d.du, d.dv);
          exact.push(Math.hypot(c[0], c[1], c[2]) > 0 ? unit(c) : null);
        }
        emit(face.id, 'trimmed', pts, tris, null, exact, sign);
        parameters?.set(face.id, { uv, at: surfaceEvaluator(face.surface), domain, own: true });
        if (curvedRounds >= 2) continue;
        // (Its triangles on a boundary chord, tilted from the surface's normals at their corners by more than one step.)
        const cosTilt = Math.cos(Math.PI / 2 / perQuarter);
        for (let t = 0; t < tris.length; t++) {
          const tri = tris[t], a = tri[0], b = tri[1], c = tri[2];
          // Only triangles with at least two boundary vertices can have an edge in `segIndex`.
          if ((a >= boundary ? 1 : 0) + (b >= boundary ? 1 : 0) + (c >= boundary ? 1 : 0) > 1) continue;
          const na = exact[a], nb = exact[b], nc = exact[c]; if (!na || !nb || !nc) continue;
          const pa = pts[a], pb = pts[b], pc = pts[c];
          const ux = pb[0] - pa[0], uy = pb[1] - pa[1], uz = pb[2] - pa[2];
          const vx = pc[0] - pa[0], vy = pc[1] - pa[1], vz = pc[2] - pa[2];
          const gx = uy * vz - uz * vy, gy = uz * vx - ux * vz, gz = ux * vy - uy * vx;
          const l = Math.hypot(gx, gy, gz);
          const mx = na[0] + nb[0] + nc[0], my = na[1] + nb[1] + nc[1], mz = na[2] + nb[2] + nc[2];
          const lm = Math.hypot(mx, my, mz);
          if (!(l > 0) || Math.abs(gx * mx + gy * my + gz * mz) / (l * lm) >= cosTilt) continue;
          for (let e = 0; e < 3; e++) {
            const x = e === 0 ? a : e === 1 ? b : c;
            const y = e === 0 ? b : e === 1 ? c : a;
            if (x >= boundary || y >= boundary) continue;
            const hit = segIndex.get(segmentKey(pts[x], pts[y]));
            if (!hit) continue;
            (splits.get(hit[0]) ?? splits.set(hit[0], new Set()).get(hit[0])!).add(hit[1]);
            curvedSplit = true;
          }
        }
        continue;
      }
      const [r1, r2] = rails, A = along(sides[r1]), B = [...along(sides[r2])].reverse();
      const chain = (from: number, to: number) => { const out: Point[] = []; for (let i = (from + 1) % count; i !== to; i = (i + 1) % count) out.push(...along(sides[i]).slice(0, -1)); return out.slice(1); };
      const right = chain(r1, r2), left = chain(r2, r1);
      const pts = [...A, ...B, ...right, ...left], tris: [number, number, number][] = [];
      const cylinder = ruledCylinders.get(face.id);
      // Adjacent cylinder halves use the same radial normal at their shared seam. Their triangle
      // normals follow different endpoint chords, so averaging triangles per face breaks the shading there.
      const ruledNormals = (points: readonly Point[]) => cylinder ? points.map(p => {
        const offset = sub(p, cylinder.c);
        const radial = sub(offset, scale3(cylinder.a, dot(offset, cylinder.a)));
        return scale3(unit(radial), cylinder.outwardRadial ? 1 : -1);
      }) : null;
      // Zipper the two sides (A runs with the loop; B was reversed to run the same way), pairing the
      // points by their parameter across the rails when the face is a ruled patch between two of its
      // iso-lines (so the strip follows its rulings), else by their share of each side.
      let i = 0, j = 0; const n = A.length - 1, m = B.length - 1, b0 = A.length;
      const ruled = ruledFrame(face.surface), across = ruled.across(A, B), fa = (k: number) => across ? across.a[k] : k / n, fb = (k: number) => across ? across.b[k] : k / m;
      const gridRows = gridded.get(face.id) ?? 0;
      if (gridRows && across && n === m && right.length === gridRows - 1 && left.length === gridRows - 1 && across.a.every((x: number, k: number) => Math.abs(x - across.b[k]) <= 1e-9)) {
        // A twisted side with its rails paired point for point: rows between them on the surface (its
        // straight sides were sampled at the rows), so it is followed across as well as along.
        const r0 = b0 + B.length, l0 = r0 + right.length, base = l0 + left.length;
        const index = (k: number, r: number) => r === 0 ? k : r === gridRows ? b0 + k : k === n ? r0 + r - 1 : k === 0 ? l0 + gridRows - 1 - r : base + (r - 1) * (n - 1) + k - 1;
        const inner: Point[] = [];
        capacity?.check('face-points', face.id, pts.length + (gridRows - 1) * (n - 1)); capacity?.check('face-triangles', face.id, 2 * gridRows * n);
        for (let r = 1; r < gridRows; r++) for (let k = 1; k < n; k++) inner.push(ruled.between(across, k, r / gridRows));
        const all = [...A, ...B, ...right, ...left, ...inner], cells: [number, number, number][] = [];
        for (let r = 0; r < gridRows; r++) for (let k = 0; k < n; k++) cells.push([index(k, r), index(k + 1, r), index(k, r + 1)], [index(k + 1, r), index(k + 1, r + 1), index(k, r + 1)]);
        emit(face.id, 'ruled', all, cells, null, ruledNormals(all), sign); continue;
      }
      capacity?.check('face-points', face.id, pts.length); capacity?.check('face-triangles', face.id, n + m + right.length + left.length);
      while (i < n || j < m) {
        const advanceA = j >= m || (i < n && fa(i + 1) <= fb(j + 1));
        if (advanceA) { tris.push([i, i + 1, b0 + j]); i++; } else { tris.push([i, b0 + j + 1, b0 + j]); j++; }
      }
      // Side chains: the end triangle on each straight side becomes a fan over the chain's points.
      const fan = (t: number, from: number, to: number, interior: number[]) => {
        const x = tris[t].find(v => v !== from && v !== to)!, c = [from, ...interior, to];
        tris.splice(t, 1, ...c.slice(0, -1).map((v, k): [number, number, number] => [v, c[k + 1], x]));
      };
      const r0 = b0 + B.length, l0 = r0 + right.length;
      if (right.length) fan(tris.length - 1, n, b0 + m, right.map((_, k) => r0 + k));
      if (left.length) fan(0, b0, 0, left.map((_, k) => l0 + k));
      emit(face.id, 'ruled', pts, tris, null, ruledNormals(pts), sign);
    }
    if (!splits.size) {
      // (For mass quadrature: each segment between an edge's samples with its curve and parameters, so the curved
      // strip between the chord and the edge can be integrated too.)
      if (segments) for (const e of targetEdges) {
        const ts = params.get(e.id)!, s = samples.get(e.id)!, keys = edgeKeys.get(e.id);
        for (let j = 0; j + 1 < s.length; j++) {
          capacity?.check('segment-entries', '', segments.size + 1);
          segments.set(keys ? keys[j] : segmentKey(s[j], s[j + 1]), { curve: e.curve, from: s[j], tFrom: ts[j], tTo: ts[j + 1] });
        }
      }
      if (retainedEdgeParameters) for (const edge of brep.edges) retainedEdgeParameters.set(edge, params.get(edge.id)!);
      return { ...joined(brep.faces.flatMap(f => meshes.get(f.id) ?? []), capacity), edges: targetEdges.map(e => ({ edgeId: e.id, points: new Float64Array(samples.get(e.id)!.flat()) })) };
    }
    if (curvedSplit) curvedRounds++;
    if (planarSplit) planarRounds++;
    dirty = new Set();
    for (const [id, js] of splits) {
      const ts = params.get(id)!;
      if (capacity) {
        let additionalStations = 0;
        for (const j of js) if (j + 1 < ts.length) additionalStations++;
        capacity.check('edge-stations', id, ts.length + additionalStations);
      }
      const out: number[] = []; ts.forEach((t, j) => { out.push(t); if (js.has(j) && j + 1 < ts.length) out.push((t + ts[j + 1]) / 2); }); params.set(id, out);
      index(id, false); samples.set(id, sampled(edges.get(id)!)); index(id, true);
    }
    for (const [face, ids] of edgesOf) for (const id of splits.keys()) if (ids.has(id)) { dirty.add(face); break; }
    for (const [key, face] of diagonals) if (dirty.has(face)) diagonals.delete(key);
  }
}
/** The faces' meshes as one (each face's local indices offset by the vertices before it). */
function joined(parts: readonly { positions: number[]; normals: number[]; indices: number[]; faces: BrepMeshFace[] }[], capacity?: NativeMeshPreparationGuard): Pick<BrepMesh, 'positions' | 'normals' | 'indices' | 'faces'> {
  let nv = 0, ni = 0;
  for (const p of parts) { nv += p.positions.length; ni += p.indices.length; }
  capacity?.check('joined-vertices', '', nv / 3); capacity?.check('joined-triangles', '', ni / 3);
  const positions = new Float64Array(nv), normals = new Float64Array(nv), indices = new Uint32Array(ni), faces: BrepMeshFace[] = [];
  let v = 0, i = 0;
  for (const p of parts) {
    positions.set(p.positions, v); normals.set(p.normals, v);
    const base = v / 3; for (let k = 0; k < p.indices.length; k++) indices[i + k] = p.indices[k] + base;
    for (const f of p.faces) faces.push({ ...f, vertexOffset: f.vertexOffset + base, indexOffset: f.indexOffset + i });
    v += p.positions.length; i += p.indices.length;
  }
  return { positions: positions, normals, indices, faces };
}

/** All control points in one plane. */
function flat(S: Surface): boolean {
  const P = S.controlPoints.flat(), o = P[0], size = Math.max(1, ...P.map(p => Math.hypot(...sub(p, o))));
  let n: Point = [0, 0, 0];
  for (let i = 1; i < P.length && Math.hypot(...n) < 1e-9 * size * size; i++) for (let j = i + 1; j < P.length; j++) { const c = cross(sub(P[i], o), sub(P[j], o)); if (Math.hypot(...c) > Math.hypot(...n)) n = c; }
  const l = Math.hypot(...n);
  return l > 0 && P.every(p => Math.abs(dot(sub(p, o), n)) / l <= 1e-9 * size);
}

/**
 * A surface's four boundary iso-lines (v = v0, v = v1, u = u0, u = u1), points projected onto them, and
 * for rails on opposite ones (a ruled patch's) each rail point's share of the way along them, with the
 * surface between paired points.
 */
// A surface's ruled frame, made once per surface object (a face's tessellation asks for it more than once).
const ruledFrames = new WeakMap<Surface, ReturnType<typeof makeRuledFrame>>();
function ruledFrame(S: Surface) {
  let f = ruledFrames.get(S); if (!f) ruledFrames.set(S, f = makeRuledFrame(S));
  return f;
}
const INV_PHI = (Math.sqrt(5) - 1) / 2;
const INV_PHI2 = 1 - INV_PHI;
// Reusable module-private scratch buffers for non-reentrant hot loops (newtonUV, invert, normalAt, ruledFrame).
const _p0 = new Float64Array(3);
const _pa = new Float64Array(3);
const _pb = new Float64Array(3);
const _n0 = new Float64Array(3);
const _n1 = new Float64Array(3);
const _uvTmp = new Float64Array(2);
const _rfTmp = new Float64Array(3);

const edgeKey = (a: number, b: number) => a < b ? a * 1e7 + b : b * 1e7 + a;

/**
 * Open-addressed 2-slot edge-to-triangle adjacency keyed directly by integer vertex pairs (lo, hi).
 * Eliminates HeapNumber boxing from `edgeKey` + V8 Map overhead while preserving exact insertion order,
 * duplicate suppression, and `capacity.check('adjacency', ...)` semantics, with a lazy overflow map
 * only if a degenerate non-manifold edge ever has > 2 incident triangles.
 */
function createEdgeAdjacency(initialEdges: number, faceId: string, capacity?: NativeMeshPreparationGuard) {
  let cap = 64;
  const target = Math.max(64, initialEdges * 2);
  while (cap < target) cap <<= 1;
  let mask = cap - 1;
  let eLo = new Int32Array(cap).fill(-1);
  let eHi = new Int32Array(cap);
  let s0 = new Int32Array(cap).fill(-1);
  let s1 = new Int32Array(cap).fill(-1);
  let count = 0;
  let extra: Map<number, number[]> | null = null;
  const grow = () => {
    const oldCap = cap;
    const oldLo = eLo, oldHi = eHi, old0 = s0, old1 = s1;
    const oldExtra = extra;
    cap = oldCap << 1;
    mask = cap - 1;
    eLo = new Int32Array(cap).fill(-1);
    eHi = new Int32Array(cap);
    s0 = new Int32Array(cap).fill(-1);
    s1 = new Int32Array(cap).fill(-1);
    extra = oldExtra ? new Map<number, number[]>() : null;
    for (let i = 0; i < oldCap; i++) {
      const lo = oldLo[i];
      if (lo === -1) continue;
      const hi = oldHi[i];
      let h = (Math.imul(lo, 2654435761) ^ Math.imul(hi, 2246822519)) & mask;
      while (eLo[h] !== -1) h = (h + 1) & mask;
      eLo[h] = lo;
      eHi[h] = hi;
      s0[h] = old0[i];
      s1[h] = old1[i];
      if (oldExtra) {
        const ex = oldExtra.get(i);
        if (ex) extra!.set(h, ex);
      }
    }
  };
  const findSlot = (a: number, b: number): number => {
    const lo = a < b ? a : b, hi = a < b ? b : a;
    let h = (Math.imul(lo, 2654435761) ^ Math.imul(hi, 2246822519)) & mask;
    while (true) {
      const k = eLo[h];
      if (k === lo && eHi[h] === hi) return h;
      if (k === -1) return -1;
      h = (h + 1) & mask;
    }
  };
  const linkEdge = (a: number, b: number, t: number) => {
    const lo = a < b ? a : b, hi = a < b ? b : a;
    let h = (Math.imul(lo, 2654435761) ^ Math.imul(hi, 2246822519)) & mask;
    while (true) {
      const k = eLo[h];
      if (k === lo && eHi[h] === hi) break;
      if (k === -1) {
        capacity?.check('adjacency', faceId, count + 1);
        if ((count + 1) * 2 > cap) {
          grow();
          h = (Math.imul(lo, 2654435761) ^ Math.imul(hi, 2246822519)) & mask;
          while (eLo[h] !== -1) h = (h + 1) & mask;
        }
        count++;
        eLo[h] = lo;
        eHi[h] = hi;
        s0[h] = t;
        return;
      }
      h = (h + 1) & mask;
    }
    const v0 = s0[h];
    if (v0 === -1) { s0[h] = t; return; }
    if (v0 === t) return;
    const v1 = s1[h];
    if (v1 === -1) { s1[h] = t; return; }
    if (v1 === t) return;
    let ex = extra?.get(h);
    if (!ex) {
      if (!extra) extra = new Map();
      ex = [];
      extra.set(h, ex);
    }
    if (!ex.includes(t)) ex.push(t);
  };
  const unlinkEdge = (a: number, b: number, t: number) => {
    const slot = findSlot(a, b);
    if (slot === -1) return;
    if (s0[slot] === t) {
      s0[slot] = s1[slot];
      const ex = extra?.get(slot);
      if (ex && ex.length > 0) {
        s1[slot] = ex.shift()!;
        if (ex.length === 0) extra!.delete(slot);
      } else {
        s1[slot] = -1;
      }
      return;
    }
    if (s1[slot] === t) {
      const ex = extra?.get(slot);
      if (ex && ex.length > 0) {
        s1[slot] = ex.shift()!;
        if (ex.length === 0) extra!.delete(slot);
      } else {
        s1[slot] = -1;
      }
      return;
    }
    const ex = extra?.get(slot);
    if (ex) {
      const idx = ex.indexOf(t);
      if (idx >= 0) {
        ex.splice(idx, 1);
        if (ex.length === 0) extra!.delete(slot);
      }
    }
  };
  const link = (a: number, b: number, c: number, t: number) => {
    linkEdge(a, b, t);
    linkEdge(b, c, t);
    linkEdge(c, a, t);
  };
  const unlink = (a: number, b: number, c: number, t: number) => {
    unlinkEdge(a, b, t);
    unlinkEdge(b, c, t);
    unlinkEdge(c, a, t);
  };
  const replaceEdge = (a: number, b: number, fromT: number, toT: number) => {
    const slot = findSlot(a, b);
    if (slot === -1) { linkEdge(a, b, toT); return; }
    if (extra !== null && extra.has(slot)) {
      unlinkEdge(a, b, fromT);
      linkEdge(a, b, toT);
      return;
    }
    const v0 = s0[slot], v1 = s1[slot];
    if (v0 === fromT) {
      if (v1 === -1) { s0[slot] = toT; }
      else if (v1 === toT) { s0[slot] = toT; s1[slot] = -1; }
      else { s0[slot] = v1; s1[slot] = toT; }
    } else if (v1 === fromT) {
      s1[slot] = v0 === toT ? -1 : toT;
    } else {
      linkEdge(a, b, toT);
    }
  };
  const linkBoth = (a: number, b: number, t0: number, t1: number) => {
    const lo = a < b ? a : b, hi = a < b ? b : a;
    let h = (Math.imul(lo, 2654435761) ^ Math.imul(hi, 2246822519)) & mask;
    while (true) {
      const k = eLo[h];
      if (k === lo && eHi[h] === hi) {
        if (s0[h] === -1 && (extra === null || !extra.has(h))) {
          s0[h] = t0;
          s1[h] = t1;
          return;
        }
        linkEdge(a, b, t0);
        linkEdge(a, b, t1);
        return;
      }
      if (k === -1) {
        capacity?.check('adjacency', faceId, count + 1);
        if ((count + 1) * 2 > cap) {
          grow();
          h = (Math.imul(lo, 2654435761) ^ Math.imul(hi, 2246822519)) & mask;
          while (eLo[h] !== -1) h = (h + 1) & mask;
        }
        count++;
        eLo[h] = lo;
        eHi[h] = hi;
        s0[h] = t0;
        s1[h] = t1;
        return;
      }
      h = (h + 1) & mask;
    }
  };
  /** Updates only the 4 edges modified by flipping shared diagonal (x, y) of (x, y, c) & (y, x, d) to (c, x, d) & (d, y, c). */
  const flipQuad = (t: number, o: number, x: number, y: number, c: number, d: number) => {
    const slotXY = findSlot(x, y);
    if (slotXY !== -1 && (extra === null || !extra.has(slotXY))
      && ((s0[slotXY] === t && s1[slotXY] === o) || (s0[slotXY] === o && s1[slotXY] === t))) {
      s0[slotXY] = -1;
      s1[slotXY] = -1;
    } else {
      unlinkEdge(x, y, t);
      unlinkEdge(x, y, o);
    }
    replaceEdge(y, c, t, o);
    replaceEdge(x, d, o, t);
    linkBoth(c, d, t, o);
  };
  /** Updates edges for splitting triangle t=(x, y, c) at midpoint m into t=(x, m, c) and nt=(m, y, c). Edge (c, x) stays on t. */
  const splitTri = (t: number, nt: number, x: number, y: number, c: number, m: number) => {
    unlinkEdge(x, y, t);
    replaceEdge(y, c, t, nt);
    linkEdge(x, m, t);
    linkEdge(m, y, nt);
    linkBoth(m, c, t, nt);
  };
  const across = (t: number, a: number, b: number): number | undefined => {
    const slot = findSlot(a, b);
    if (slot === -1) return undefined;
    const t0 = s0[slot];
    if (t0 === -1) return undefined;
    if (t0 !== t) return t0;
    const t1 = s1[slot];
    return t1 !== -1 ? t1 : undefined;
  };
  const isInterior = (a: number, b: number): boolean => {
    const slot = findSlot(a, b);
    return slot !== -1 && s1[slot] !== -1 && (extra === null || !extra.has(slot));
  };
  const forEachIncident = (a: number, b: number, fn: (t: number) => void) => {
    const slot = findSlot(a, b);
    if (slot === -1) return;
    const t0 = s0[slot];
    if (t0 === -1) return;
    const t1 = s1[slot];
    const ex = extra?.get(slot);
    if (!ex) {
      fn(t0);
      if (t1 !== -1) fn(t1);
      return;
    }
    const snapshot = [t0, t1, ...ex];
    for (let i = 0; i < snapshot.length; i++) fn(snapshot[i]);
  };
  return { link, unlink, flipQuad, splitTri, across, isInterior, forEachIncident };
}

function makeRuledFrame(S: Surface) {
  const atInto = surfaceEvaluatorInto(S), d = surfaceDomain(S);
  let size = 1;
  for (const row of S.controlPoints) for (const p of row) { const l = Math.hypot(p[0], p[1], p[2]); if (l > size) size = l; }
  const tol = 1e-7 * size;
  const isos = [{ along: d.u, fix: d.v[0] }, { along: d.u, fix: d.v[1] }, { along: d.v, fix: d.u[0] }, { along: d.v, fix: d.u[1] }];
  const point = (i: number, t: number): Point => {
    if (i < 2) atInto(t, isos[i].fix, _rfTmp); else atInto(isos[i].fix, t, _rfTmp);
    return [_rfTmp[0], _rfTmp[1], _rfTmp[2]];
  };
  const dist2 = (i: number, t: number, px: number, py: number, pz: number): number => {
    if (i < 2) atInto(t, isos[i].fix, _rfTmp); else atInto(isos[i].fix, t, _rfTmp);
    const dx = _rfTmp[0] - px, dy = _rfTmp[1] - py, dz = _rfTmp[2] - pz;
    return dx * dx + dy * dy + dz * dz;
  };
  // Exact straight-segment fast path for degree-1 non-rational boundary isos (e.g., cylinder/cone/thread rulings).
  const nu = S.controlPoints.length, nv = S.controlPoints[0].length;
  const linearIso: ({ t0: number; dt: number; ax: number; ay: number; az: number; abx: number; aby: number; abz: number; ab2: number } | null)[] = [null, null, null, null];
  const makeLinear = (t0: number, t1: number, A: Point, B: Point) => {
    const abx = B[0] - A[0], aby = B[1] - A[1], abz = B[2] - A[2];
    return { t0, dt: t1 - t0, ax: A[0], ay: A[1], az: A[2], abx, aby, abz, ab2: abx * abx + aby * aby + abz * abz };
  };
  if (S.degreeU === 1 && nu === 2) {
    if (S.weights[0][0] === S.weights[1][0]) linearIso[0] = makeLinear(d.u[0], d.u[1], S.controlPoints[0][0], S.controlPoints[1][0]);
    if (S.weights[0][nv - 1] === S.weights[1][nv - 1]) linearIso[1] = makeLinear(d.u[0], d.u[1], S.controlPoints[0][nv - 1], S.controlPoints[1][nv - 1]);
  }
  if (S.degreeV === 1 && nv === 2) {
    if (S.weights[0][0] === S.weights[0][1]) linearIso[2] = makeLinear(d.v[0], d.v[1], S.controlPoints[0][0], S.controlPoints[0][1]);
    if (S.weights[nu - 1][0] === S.weights[nu - 1][1]) linearIso[3] = makeLinear(d.v[0], d.v[1], S.controlPoints[nu - 1][0], S.controlPoints[nu - 1][1]);
  }
  // Each curved iso-line's coarse samples (and max chord step), worked out once per iso-line.
  const N = 64, coarse: (Float64Array | null)[] = [null, null, null, null], maxSteps = [0, 0, 0, 0];
  const samplesOf = (i: number) => {
    let c = coarse[i];
    if (!c) {
      const [t0, t1] = isos[i].along, fix = isos[i].fix;
      c = new Float64Array((N + 1) * 4);
      let ms = 0;
      for (let k = 0; k <= N; k++) {
        const t = t0 + (t1 - t0) * k / N;
        if (i < 2) atInto(t, fix, _rfTmp); else atInto(fix, t, _rfTmp);
        const o = k * 4;
        c[o] = t; c[o + 1] = _rfTmp[0]; c[o + 2] = _rfTmp[1]; c[o + 3] = _rfTmp[2];
        if (k > 0) {
          const step = Math.hypot(_rfTmp[0] - c[o - 3], _rfTmp[1] - c[o - 2], _rfTmp[2] - c[o - 1]);
          if (step > ms) ms = step;
        }
      }
      coarse[i] = c;
      maxSteps[i] = ms;
    }
    return c;
  };
  const project = (i: number, p: Point, rejectDist?: number): [number, number] => {
    const px = p[0], py = p[1], pz = p[2];
    const lin = linearIso[i];
    if (lin) {
      const rx = px - lin.ax, ry = py - lin.ay, rz = pz - lin.az;
      const s = lin.ab2 > 0 ? Math.max(0, Math.min(1, (rx * lin.abx + ry * lin.aby + rz * lin.abz) / lin.ab2)) : 0;
      const dx = rx - s * lin.abx, dy = ry - s * lin.aby, dz = rz - s * lin.abz;
      return [lin.t0 + lin.dt * s, Math.sqrt(dx * dx + dy * dy + dz * dz)];
    }
    const [t0, t1] = isos[i].along;
    const c = samplesOf(i);
    let bestO = 0, bestD2 = Infinity;
    for (let o = 0; o < c.length; o += 4) {
      const dx = c[o + 1] - px, dy = c[o + 2] - py, dz = c[o + 3] - pz;
      const e2 = dx * dx + dy * dy + dz * dz;
      if (e2 < bestD2) { bestD2 = e2; bestO = o; }
    }
    const best = c[bestO];
    if (bestD2 === 0) return [best, 0];
    if (rejectDist !== undefined) {
      const bound = rejectDist + maxSteps[i] * 2;
      if (bestD2 > bound * bound) return [best, Math.sqrt(bestD2)];
    }
    // Guarded Brent's method seeded from adjacent-chord projection over [lo, hi].
    const dt = (t1 - t0) / N;
    let a = Math.max(t0, best - dt), b = Math.min(t1, best + dt);
    let x = best, fx = bestD2;
    const tryChord = (o0: number, o1: number) => {
      const ax = c[o0 + 1], ay = c[o0 + 2], az = c[o0 + 3];
      const bx = c[o1 + 1] - ax, by = c[o1 + 2] - ay, bz = c[o1 + 3] - az;
      const l2 = bx * bx + by * by + bz * bz;
      if (!(l2 > 0)) return;
      const s = Math.max(0, Math.min(1, ((px - ax) * bx + (py - ay) * by + (pz - az) * bz) / l2));
      const tc = c[o0] + (c[o1] - c[o0]) * s;
      if (tc > a && tc < b && tc !== x) {
        const fc = dist2(i, tc, px, py, pz);
        if (fc < fx) { x = tc; fx = fc; }
      }
    };
    if (bestO > 0) tryChord(bestO - 4, bestO);
    if (bestO + 4 < c.length) tryChord(bestO, bestO + 4);
    let w = x, v = x, fw = fx, fv = fx;
    let dStep = 0, eStep = 0;
    const absTol = 1e-13 * (t1 - t0);
    for (let it = 0; it < 60; it++) {
      const xm = 0.5 * (a + b);
      const tol1 = 1e-12 * Math.abs(x) + absTol;
      const tol2 = 2 * tol1;
      if (Math.abs(x - xm) <= tol2 - 0.5 * (b - a)) break;
      let u = 0, useGolden = true;
      if (Math.abs(eStep) > tol1) {
        const r = (x - w) * (fx - fv);
        let q = (x - v) * (fx - fw);
        let pNum = (x - v) * q - (x - w) * r;
        q = 2 * (q - r);
        if (q > 0) pNum = -pNum; else q = -q;
        const etemp = eStep;
        eStep = dStep;
        if (Math.abs(pNum) < Math.abs(0.5 * q * etemp) && pNum > q * (a - x) && pNum < q * (b - x)) {
          dStep = pNum / q;
          u = x + dStep;
          if (u - a < tol2 || b - u < tol2) dStep = x < xm ? tol1 : -tol1;
          useGolden = false;
        }
      }
      if (useGolden) {
        eStep = x >= xm ? a - x : b - x;
        dStep = INV_PHI2 * eStep;
      }
      u = Math.abs(dStep) >= tol1 ? x + dStep : x + (dStep >= 0 ? tol1 : -tol1);
      const fu = dist2(i, u, px, py, pz);
      if (fu <= fx) {
        if (u >= x) a = x; else b = x;
        v = w; fv = fw; w = x; fw = fx; x = u; fx = fu;
      } else {
        if (u < x) a = u; else b = u;
        if (fu <= fw || w === x) { v = w; fv = fw; w = u; fw = fu; }
        else if (fu <= fv || v === x || v === w) { v = u; fv = fu; }
      }
    }
    return [x, Math.sqrt(fx)];
  };
  const isoOf = (R: readonly Point[]) => isos.findIndex((_, i) => [R[0], R[R.length >> 1], R[R.length - 1]].every(p => project(i, p, tol)[1] <= tol));
  const across = (A: readonly Point[], B: readonly Point[]) => {
    const ia = isoOf(A), ib = isoOf(B);
    if (ia < 0 || ib < 0 || (ia >> 1) !== (ib >> 1) || ia === ib) return null;
    const ta = A.map(p => project(ia, p)[0]), tb = B.map(p => project(ib, p)[0]), sa = ta[ta.length - 1] - ta[0], sb = tb[tb.length - 1] - tb[0];
    if (sa === 0 || sb === 0) return null;
    return { ia, ib, ta, a: ta.map(x => (x - ta[0]) / sa), b: tb.map(x => (x - tb[0]) / sb) };
  };
  /** The surface a share `f` of the way from rail A's k-th point to rail B's (paired at one parameter). */
  const between = (x: NonNullable<ReturnType<typeof across>>, k: number, f: number): Point => {
    const fix = isos[x.ia].fix + (isos[x.ib].fix - isos[x.ia].fix) * f;
    if (x.ia < 2) atInto(x.ta[k], fix, _rfTmp); else atInto(fix, x.ta[k], _rfTmp);
    return [_rfTmp[0], _rfTmp[1], _rfTmp[2]];
  };
  /** The normal turns along the rulings (the v-lines): not a plane, cylinder or cone (not developable). */
  /** How far (radians) the normal turns along a ruling, the most over nine of them (0: not twisted). */
  const twist = () => {
    const hu = 1e-6 * (d.u[1] - d.u[0]), vSpan = d.v[1] - d.v[0], vMid = (d.v[0] + d.v[1]) / 2;
    const normalInto = (u: number, v: number, out: Float64Array) => {
      const hv = 1e-6 * vSpan * (v > vMid ? -1 : 1);
      atInto(u + hu, v, _pa);
      atInto(u, v, _p0);
      atInto(u, v + hv, _pb);
      const ux = _pa[0] - _p0[0], uy = _pa[1] - _p0[1], uz = _pa[2] - _p0[2];
      const vx = _pb[0] - _p0[0], vy = _pb[1] - _p0[1], vz = _pb[2] - _p0[2];
      const s = hv < 0 ? -1 : 1;
      const nx = (uy * vz - uz * vy) * s, ny = (uz * vx - ux * vz) * s, nz = (ux * vy - uy * vx) * s;
      const l = Math.hypot(nx, ny, nz) || 1;
      out[0] = nx / l; out[1] = ny / l; out[2] = nz / l;
    };
    let most = 0;
    for (let k = 0; k <= 8; k++) {
      const u = d.u[0] + (d.u[1] - d.u[0]) * (0.05 + 0.9 * k / 8);
      normalInto(u, d.v[0], _n0);
      normalInto(u, d.v[1], _n1);
      const gap = Math.hypot(_n0[0] - _n1[0], _n0[1] - _n1[1], _n0[2] - _n1[2]);
      if (gap > most) most = gap;
    }
    return most > 1e-4 ? 2 * Math.asin(Math.min(1, most / 2)) : 0;
  };
  return { isoOf, project, point, across, between, twist };
}

/** Two rails facing each other with straight sides between them (each one line or a chain of lines). */
function railsOf(face: Brep['faces'][number], loops: Map<string, Brep['loops'][number]>, coedges: Map<string, BrepCoedge>, edges: Map<string, Brep['edges'][number]>): [number, number] | undefined {
  const outerId = face.loops.find(l => loops.get(l)!.kind === 'outer')!, inner = face.loops.length - 1;
  const sides = loops.get(outerId)!.coedges.map(id => coedges.get(id)!), count = sides.length, straight = sides.map(c => isLine(edges.get(c.edge)!.curve));
  if (inner === 0 && count === 4) { const i = [0, 1].find(i => straight[i + 1] && straight[(i + 3) % 4]); if (i !== undefined) return [i, i + 2]; }
  else if (inner === 0 && count > 4) { const curved = sides.flatMap((_, i) => straight[i] ? [] : [i]); if (curved.length === 2) return [curved[0], curved[1]]; }
  return undefined;
}

/** sameU: one tolerance for "the same θ column" in the sample pre-pass and in the cells. */
interface CylinderFrame { c: Point; a: Point; e1: Point; e2: Point; r: number; ref: number; outwardRadial: boolean; sameU: number; uv(p: Point): XY; at(u: number, v: number): Point }

/** Check all base span coefficients before using radial normals on a ruled face. */
function hasCircularBase(surface: Surface, { c, a, r }: CylinderFrame): boolean {
  const points = surface.controlPoints.map(row => sub(row[0], c)), knots = surface.knotsU;
  const tolerance = 1e-9 * Math.max(1, r);
  for (let i = 0; i + 2 < points.length; i += 2) {
    // Consecutive clamped quadratic spans meet at a doubled knot. Their end poles are on the
    // circle; each middle pole is the intersection of the tangents with weight cos(half angle).
    if (i > 0 && knots[i + 1] !== knots[i + 2]) return false;
    const [start, middle, end] = [points[i], points[i + 1], points[i + 2]];
    if (![start, end].every(p => Math.abs(dot(p, a)) <= tolerance && Math.abs(Math.hypot(...p) - r) <= tolerance)) return false;
    const sum = add3(start, end), weight = surface.weights[i + 1][0];
    if (Math.abs(Math.hypot(...sum) - 2 * r * weight) > tolerance) return false;
    if (Math.hypot(...sub(middle, scale3(sum, 0.5 / (weight * weight)))) > tolerance) return false;
  }
  return true;
}

function cylinderDifferential(frame: CylinderFrame): NonNullable<FaceParameters['analytic']> {
  const radial = (p: Point) => { const q = sub(p, frame.c), x = dot(q, frame.e1), y = dot(q, frame.e2), r2 = x * x + y * y; if (!(r2 > 0 && Number.isFinite(r2))) throw new RangeError('Cylinder projection is singular'); return { x, y, r2 }; };
  const finite = (q: XY): XY => { if (!q.every(Number.isFinite)) throw new RangeError('Cylinder projection is not finite'); return q; };
  return {
    partials: u => { const t = u / frame.r; return [[-Math.sin(t) * frame.e1[0] + Math.cos(t) * frame.e2[0], -Math.sin(t) * frame.e1[1] + Math.cos(t) * frame.e2[1], -Math.sin(t) * frame.e1[2] + Math.cos(t) * frame.e2[2]], frame.a]; },
    project: (p, seed) => { radial(p); const q = frame.uv(p), turn = 2 * Math.PI * frame.r; return finite([q[0] + turn * Math.round((seed[0] - q[0]) / turn), q[1]]); },
    projectDerivative: (p, d) => { const { x, y, r2 } = radial(p); return finite([frame.r * (x * dot(d, frame.e2) - y * dot(d, frame.e1)) / r2, dot(d, frame.a)]); },
  };
}
/** A surface that extrudes a circular arc along its axis, with (U, V) = (r·θ unwrapped about the face centre, height). */
function cylinderFrame(S: Surface): CylinderFrame | null {
  if (S.degreeV !== 1 || S.controlPoints[0]?.length !== 2) return null;
  const base: Curve = { kind: 'curve', id: 'base', degree: S.degreeU, knots: S.knotsU, controlPoints: S.controlPoints.map(r => r[0]), weights: S.weights.map(w => w[0]) };
  const circle = circleOf(base); if (!circle) return null;
  const axis = sub(S.controlPoints[0][1], S.controlPoints[0][0]), size = Math.max(1, circle.r, Math.hypot(...axis));
  // An extrusion only when every row moves by the same vector (a loft between circles is not one).
  if (!S.controlPoints.every((r, i) => Math.hypot(...sub(sub(r[1], r[0]), axis)) <= 1e-9 * size && S.weights[i][0] === S.weights[i][1])) return null;
  const big = [0, 1, 2].reduce((m, i) => Math.abs(axis[i]) > Math.abs(axis[m]) ? i : m, 0), a = unit(axis[big] > 0 ? axis : [-axis[0], -axis[1], -axis[2]]);
  if (Math.abs(Math.abs(dot(cross(circle.e1, circle.e2), a)) - 1) > 1e-9) return null;
  // θ counter-clockwise about a (e1 × e2 = a): then (U, V) is right-handed about the radial, which the winding
  // relies on. (The arc may turn either way about a, and a's sign follows its largest component, which flips
  // with rounding for an axis at 45°.)
  const e1 = circle.e1, e2: Point = dot(cross(circle.e1, circle.e2), a) > 0 ? circle.e2 : [-circle.e2[0], -circle.e2[1], -circle.e2[2]], c = circle.c, r = circle.r;
  const u0 = S.knotsU[0], u1 = S.knotsU[S.knotsU.length - 1];
  const mid = evaluateSurfaceLocal(S, (u0 + u1) / 2, 0.5), d = sub(mid, c), ref = Math.atan2(dot(d, e2), dot(d, e1));
  const radial = unit(sub(d, [a[0] * dot(d, a), a[1] * dot(d, a), a[2] * dot(d, a)]));
  const du = evaluateSurfaceLocal(S, (u0 + u1) / 2 + 1e-6 * (u1 - u0), 0.5), dv = evaluateSurfaceLocal(S, (u0 + u1) / 2, 0.5 + 1e-6);
  const nParam = cross(sub(du, mid), sub(dv, mid));
  const wrap = (x: number) => ((x + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI;
  return { c, a, e1, e2, r, ref, outwardRadial: dot(nParam, radial) > 0, sameU: 1e-11 * Math.max(1, r),
    uv: p => { const q = sub(p, c); return [r * (ref + wrap(Math.atan2(dot(q, e2), dot(q, e1)) - ref)), dot(q, a)]; },
    at: (u, v) => { const t = u / r; return [c[0] + a[0] * v + r * (Math.cos(t) * e1[0] + Math.sin(t) * e2[0]), c[1] + a[1] * v + r * (Math.cos(t) * e1[1] + Math.sin(t) * e2[1]), c[2] + a[2] * v + r * (Math.cos(t) * e1[2] + Math.sin(t) * e2[2])]; } };
}
function evaluateSurfaceLocal(S: Surface, u: number, v: number): Point {
  // Linear in v over [0, 1] knots: blend the two rows of the u-curve.
  const row = (k: 0 | 1): Curve => ({ kind: 'curve', id: 'row', degree: S.degreeU, knots: S.knotsU, controlPoints: S.controlPoints.map(r => r[k]), weights: S.weights.map(w => w[k]) });
  const p = evaluateCurve(row(0), u), q = evaluateCurve(row(1), u), [v0, v1] = [S.knotsV[0], S.knotsV[S.knotsV.length - 1]], t = (v - v0) / (v1 - v0);
  return [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t, p[2] + (q[2] - p[2]) * t];
}
/**
 * A trimmed cylinder face: its loops (the shared edge samples) triangulated in (r·θ, height), then
 * every interior edge spanning more than one angular step is bisected (with both triangles beside
 * it, so the mesh stays conforming). Boundary edges are never split: the face meets its neighbours
 * exactly at the shared edge samples.
 */
/** Whether the boundary a → m → b turns by less than 45° at m (in space). */
function smoothAt(a: Point, m: Point, b: Point): boolean {
  const ux = m[0] - a[0], uy = m[1] - a[1], uz = m[2] - a[2], vx = b[0] - m[0], vy = b[1] - m[1], vz = b[2] - m[2];
  const d = ux * vx + uy * vy + uz * vz;
  return d > 0 && d * d > 0.5 * (ux * ux + uy * uy + uz * uz) * (vx * vx + vy * vy + vz * vz);
}
/** Whether a triangle's three corners lie on one smooth run of the boundary (`runs`: each point's runs, two at most). */
function onOneRun(runs: readonly (readonly number[])[], a: number, b: number, c: number): boolean {
  const ra = runs[a], rb = runs[b], rc = runs[c];
  if (!ra || !rb || !rc) return false;
  for (const r of ra) if (rb.includes(r) && rc.includes(r)) return true;
  return false;
}
/**
 * Triangles of a curved face whose corners all lie on one smooth run of its boundary, turned over with their neighbours
 * while that leaves fewer of them (each flip a convex quadrilateral in `uv`, the triangles' counter-clockwise domain).
 */
function unfoldRunTriangles(tris: [number, number, number][], uv: readonly XY[], runs: readonly (readonly number[])[], capacity?: NativeMeshPreparationGuard, faceId = ''): void {
  const owner = new Map<number, number>();
  for (let t = 0; t < tris.length; t++) for (let e = 0; e < 3; e++) { capacity?.check('unfold-entries', faceId, owner.size + 1); owner.set(tris[t][e] * 1e7 + tris[t][(e + 1) % 3], t); }
  for (let pass = 0, flipped = true; flipped && pass < 50; pass++) {
    flipped = false;
    for (let t = 0; t < tris.length; t++) {
      if (!onOneRun(runs, tris[t][0], tris[t][1], tris[t][2])) continue;
      for (let e = 0; e < 3; e++) {
        const tri = tris[t], a = tri[e], b = tri[(e + 1) % 3], c = tri[(e + 2) % 3], s = owner.get(b * 1e7 + a);
        if (s === undefined || s === t) continue;
        const o = tris[s], w = o[0] !== a && o[0] !== b ? o[0] : o[1] !== a && o[1] !== b ? o[1] : o[2];
        if (!(turn(uv[a], uv[w], uv[c]) > 0 && turn(uv[w], uv[b], uv[c]) > 0)) continue;
        const before = 1 + (onOneRun(runs, o[0], o[1], o[2]) ? 1 : 0), after = (onOneRun(runs, a, w, c) ? 1 : 0) + (onOneRun(runs, w, b, c) ? 1 : 0);
        if (after >= before) continue;
        for (const q of [tri, o]) for (let f = 0; f < 3; f++) owner.delete(q[f] * 1e7 + q[(f + 1) % 3]);
        tris[t] = [a, w, c]; tris[s] = [w, b, c];
        for (let f = 0; f < 3; f++) { capacity?.check('unfold-entries', faceId, owner.size + 2); owner.set(tris[t][f] * 1e7 + tris[t][(f + 1) % 3], t); owner.set(tris[s][f] * 1e7 + tris[s][(f + 1) % 3], s); }
        flipped = true; break;
      }
    }
  }
}
function cylinderTriangles(face: Brep['faces'][number], frame0: CylinderFrame, parts: { points: Point[]; seam: boolean }[][], step: number, capacity?: NativeMeshPreparationGuard): { pts: Point[]; tris: [number, number, number][]; uv: XY[] } | { crossingRings: XY[][] } {
  if (capacity) { let count = 0; for (const r of parts) for (const c of r) count += c.points.length; capacity.check('boundary', face.id, count); capacity.check('face-points', face.id, count); }
  const rings = parts.map(r => r.flatMap(c => c.points)), pts: Point[] = rings.flat(), outward = frame0.outwardRadial === (face.sense === 'forward');
  // A full-turn wall: its domain is centred opposite the seam; the seam going up lies on the right
  // when loops run counter-clockwise in (U, V) (outward radial), and points on the domain's edges take
  // the side of their neighbours along their coedge.
  let frame = frame0, uv: XY[];
  if (parts.some(r => r.some(c => c.seam))) {
    const p0 = parts.flat().find(c => c.seam)!.points[0], d = sub(p0, frame0.c), ref = Math.atan2(dot(d, frame0.e2), dot(d, frame0.e1)) + Math.PI, r = frame0.r;
    const wrap = (x: number) => ((x + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI;
    frame = { ...frame0, ref, uv: p => { const q = sub(p, frame0.c); return [r * (ref + wrap(Math.atan2(dot(q, frame0.e2), dot(q, frame0.e1)) - ref)), dot(q, frame0.a)]; } };
    const lo = r * (ref - Math.PI), hi = r * (ref + Math.PI), edge = (u: number) => Math.abs(u - lo) < 1e-9 * r || Math.abs(u - hi) < 1e-9 * r;
    uv = parts.flatMap(ring => ring.flatMap((c, ci) => {
      const local = c.points.map(p => frame.uv(p));
      if (c.seam) {
        const next = ring[(ci + 1) % ring.length].points[0], up = frame.uv(next)[1] > local[0][1], right = up === outward;
        return local.map(([, v]) => [right ? hi : lo, v] as XY);
      }
      return local.map((q, i) => {
        if (!edge(q[0])) return q;
        const n = local.find((x, j) => j !== i && !edge(x[0])) ?? frame.uv(ring[(ci + 1) % ring.length].points[0]);
        return [Math.abs(n[0] - lo) < Math.abs(n[0] - hi) ? lo : hi, q[1]] as XY;
      });
    }));
  } else {
    // Lift each seam-free loop continuously onto the cylinder's universal cover (r·θ, v) so loops
    // spanning up to 359.999° (e.g. near-tangent unequal cylinders) never get sliced by a ±π branch cut (#4386).
    const TAU_C = 2 * Math.PI;
    const wrapPi = (x: number) => ((x + Math.PI) % TAU_C + TAU_C) % TAU_C - Math.PI;
    const rawTheta = (p: Point): number => {
      const q = sub(p, frame0.c);
      return Math.atan2(dot(q, frame0.e2), dot(q, frame0.e1));
    };
    const r = frame0.r;
    const unwrappedRings: XY[][] = [];
    let outerCenterTheta = frame0.ref;
    for (let ri = 0; ri < rings.length; ri++) {
      const ring = rings[ri];
      if (ring.length === 0) { unwrappedRings.push([]); continue; }
      const thetas: number[] = new Array(ring.length);
      let th = rawTheta(ring[0]);
      if (ri > 0) {
        th = outerCenterTheta + wrapPi(th - outerCenterTheta);
      }
      thetas[0] = th;
      let sumTh = th;
      for (let i = 1; i < ring.length; i++) {
        const raw = rawTheta(ring[i]);
        // Snap by an exact integer turn instead of accumulating (th + wrapPi(raw - th)),
        // so revisiting a shared 3D vertex (e.g. a figure-8 pinch) yields bit-identical U.
        th = raw + TAU_C * Math.round((th - raw) / TAU_C);
        thetas[i] = th;
        sumTh += th;
      }
      const closeStep = wrapPi(rawTheta(ring[0]) - th);
      const netTurn = (th + closeStep) - thetas[0];
      if (Math.abs(netTurn) < Math.PI) {
        if (ri === 0) outerCenterTheta = sumTh / ring.length;
        else {
          const ringMean = sumTh / ring.length;
          const shift = TAU_C * Math.round((outerCenterTheta - ringMean) / TAU_C);
          if (shift !== 0) for (let i = 0; i < thetas.length; i++) thetas[i] += shift;
        }
        unwrappedRings.push(ring.map((p, i) => [r * thetas[i], dot(sub(p, frame0.c), frame0.a)] as XY));
      } else {
        // Non-zero winding loop without explicit seam: fall back to default chart.
        unwrappedRings.push(ring.map(p => frame0.uv(p)));
      }
    }
    uv = unwrappedRings.flat();
  }
  // Rings run counter-clockwise about the outward normal; in (U, V) that is counter-clockwise when the
  // outward normal is radial. Otherwise mirror U for the triangulation.
  let area = 0; const outerN = rings[0].length;
  for (let i = 0; i < outerN; i++) { const a = uv[i], b = uv[(i + 1) % outerN]; area += a[0] * b[1] - b[0] * a[1]; }
  const flip = area < 0, flat = (q: XY): XY => flip ? [-q[0], q[1]] : q;
  // Ears narrowest in U first: a zipper of strips across the face, not slivers spanning its width (and
  // samples along a straight run are never convex ears, so no zero-area triangles).
  let off = 0; const ringsUV = rings.map(r => { const out = uv.slice(off, off + r.length).map(flat); off += r.length; return out; });
  const uWidth = (a: XY, b: XY, c: XY) => Math.max(a[0], b[0], c[0]) - Math.min(a[0], b[0], c[0]);
  const rawTris = triangulatePolygon(ringsUV[0], ringsUV.slice(1), uWidth, false, capacity, face.id);
  if (!rawTris) {
    return { crossingRings: ringsUV };
  }
  const tris = rawTris.map(t => [...t] as [number, number, number]);
  // (A triangle whose corners all lie on one smooth run of the boundary (turning under 45° at each point, in space) has
  // no point off it: where the run is planar — a plane's cut, in one edge or several — the triangle lies in that plane,
  // and the planar neighbour, whose own triangles they are, takes the same ones: the mesh has them twice, their chords
  // four times. They are turned over towards the face's own points: L4 fuzz 5, the notch tees, D193. A corner's ear
  // stays.)
  const runs: number[][] = [];
  let run = 0;
  for (const r of rings) {
    const n = r.length, corner = r.map((p, i) => !smoothAt(r[(i + n - 1) % n], p, r[(i + 1) % n])), first = corner.indexOf(true), seg: number[] = new Array(n);
    for (let k = 0, i = first < 0 ? 0 : first; k < n; k++, i = (i + 1) % n) { if (k > 0 && corner[i]) run++; seg[i] = run; }
    run++;
    for (let i = 0; i < n; i++) { const a = seg[(i + n - 1) % n], b = seg[i]; runs.push(a === b ? [a] : [a, b]); }
  }
  const flatUv = ringsUV.flat();
  unfoldRunTriangles(tris, flatUv, runs, capacity, face.id);
  eliminatePlanarCollinearSlivers(flatUv, tris);
  // Lawson Delaunay edge flips in the arc-length scaled (r·θ, height) domain eliminate needle-fan
  // slivers clipped along densely sampled curved intersection boundaries (#4526).
  if (tris.length > 1) {
    const orientUv = (a: number, b: number, c: number) => {
      const pa = flatUv[a], pb = flatUv[b], pc = flatUv[c];
      return (pb[0] - pa[0]) * (pc[1] - pa[1]) - (pb[1] - pa[1]) * (pc[0] - pa[0]);
    };
    const incircleUv = (a: number, b: number, c: number, d: number) => {
      const pd = flatUv[d];
      const r0x = flatUv[a][0] - pd[0], r0y = flatUv[a][1] - pd[1];
      const r1x = flatUv[b][0] - pd[0], r1y = flatUv[b][1] - pd[1];
      const r2x = flatUv[c][0] - pd[0], r2y = flatUv[c][1] - pd[1];
      return (r0x * r0x + r0y * r0y) * (r1x * r2y - r1y * r2x)
        + (r1x * r1x + r1y * r1y) * (r2x * r0y - r2y * r0x)
        + (r2x * r2x + r2y * r2y) * (r0x * r1y - r0y * r1x);
    };
    const dAdj = createEdgeAdjacency(tris.length * 3, face.id, capacity);
    for (let t = 0; t < tris.length; t++) dAdj.link(tris[t][0], tris[t][1], tris[t][2], t);
    const maxPasses = Math.min(tris.length * 2, 128);
    for (let pass = 0, flipped = true; flipped && pass < maxPasses; pass++) {
      flipped = false;
      for (let t = 0; t < tris.length; t++) {
        const tri = tris[t];
        for (let e = 0; e < 3; e++) {
          const x = tri[e], y = tri[(e + 1) % 3], c = tri[(e + 2) % 3];
          const o = dAdj.across(t, x, y);
          if (o === undefined || o <= t) continue;
          const ot = tris[o];
          const d = ot[0] !== x && ot[0] !== y ? ot[0] : ot[1] !== x && ot[1] !== y ? ot[1] : ot[2];
          if (d === c) continue;
          const lxy2 = (flatUv[y][0] - flatUv[x][0]) ** 2 + (flatUv[y][1] - flatUv[x][1]) ** 2;
          const lcd2 = (flatUv[d][0] - flatUv[c][0]) ** 2 + (flatUv[d][1] - flatUv[c][1]) ** 2;
          if (!(lxy2 > 1e-24 && lcd2 > 1e-24)) continue;
          const oT = orientUv(x, y, c);
          if (oT <= 0) continue;
          const oNew1 = orientUv(c, x, d);
          const oNew2 = orientUv(d, y, c);
          if (oNew1 <= 1e-12 * lcd2 || oNew2 <= 1e-12 * lcd2) continue;
          if (incircleUv(x, y, c, d) <= 1e-9 * lxy2 * lxy2) continue;
          dAdj.unlink(tri[0], tri[1], tri[2], t);
          dAdj.unlink(ot[0], ot[1], ot[2], o);
          tris[t] = [c, x, d];
          tris[o] = [d, y, c];
          dAdj.link(c, x, d, t);
          dAdj.link(d, y, c, o);
          flipped = true;
          break;
        }
      }
    }
  }
  const adj = createEdgeAdjacency(tris.length * 3, face.id, capacity);
  const link = (t: number) => { const tri = tris[t]; adj.link(tri[0], tri[1], tri[2], t); };
  const unlink = (t: number) => { const tri = tris[t]; adj.unlink(tri[0], tri[1], tri[2], t); };
  for (let t = 0; t < tris.length; t++) link(t);
  // Rivara's longest-edge bisection (LEPP): to refine a triangle wider (in U) than one angular step,
  // follow neighbours across widest edges until two triangles share their widest edge, bisect it in
  // both, and repeat. Terminates; boundary chords (at most one step) are never the edge split.
  // Lengths in (U, V/20): the surface is straight along V, so triangles may be long that way (an
  // affine metric keeps Rivara's termination); ties are broken by index.
  const span = frame.r * step, width = (a: number, b: number) => Math.hypot(uv[a][0] - uv[b][0], (uv[a][1] - uv[b][1]) / 20) + 1e-15 * (a + b) / (a * b + 1);
  // (The first of the longest, a–b, b–c, c–a in turn, as the reduce had it.)
  const widest = (t: number): [number, number] => {
    const tri = tris[t], a = tri[0], b = tri[1], c = tri[2];
    let x = a, y = b;
    if (width(b, c) > width(x, y)) { x = b; y = c; }
    if (width(c, a) > width(x, y)) { x = c; y = a; }
    return [x, y];
  };
  const across = adj.across;
  const bisect = (a: number, b: number) => {
    const m = pts.length, mid: XY = [(uv[a][0] + uv[b][0]) / 2, (uv[a][1] + uv[b][1]) / 2];
    capacity?.check('face-points', face.id, pts.length + 1);
    pts.push(frame.at(mid[0], mid[1])); uv.push(mid);
    adj.forEachIncident(a, b, t => {
      const tri = tris[t], i = tri.indexOf(a), j = tri.indexOf(b), c = tri[3 - i - j];
      unlink(t);
      // Keep the winding: (x, y, c) with (x, y) in the triangle's own order.
      const x = j === (i + 1) % 3 ? a : b;
      const y = j === (i + 1) % 3 ? b : a;
      capacity?.check('face-triangles', face.id, tris.length + 1);
      tri[0] = x; tri[1] = m; tri[2] = c;
      link(t);
      const nt = tris.length;
      tris.push([m, y, c]);
      link(nt);
    });
  };
  const initialTris = Math.max(1, tris.length);
  const maxBisections = Math.min(100_000, Math.max(4_000, initialTris * 32));
  const minBisectWidth = 1e-6 * span;
  for (let t = 0, guard = 0; t < tris.length && guard < maxBisections; guard++) {
    const [a, b] = widest(t), [p0, p1, p2] = tris[t];
    if (Math.max(uv[p0][0], uv[p1][0], uv[p2][0]) - Math.min(uv[p0][0], uv[p1][0], uv[p2][0]) <= span) { t++; continue; }
    // The longest-edge propagation path from t (with cycle & degenerate-edge guards so near-tangent
    // cylinder-cylinder loops can never trigger infinite bisection / OOM, #4386).
    let cur = t, [x, y] = [a, b];
    const visited = new Set<number>([cur]);
    let cycled = false;
    for (let depth = 0; depth < 1000; depth++) {
      const next = across(cur, x, y);
      if (next === undefined) break; // a boundary edge (cannot happen when wider than a step)
      const [p, q] = widest(next);
      if (edgeKey(p, q) === edgeKey(x, y)) break;
      if (visited.has(next)) { cycled = true; break; }
      visited.add(next);
      cur = next; [x, y] = [p, q];
    }
    if (cycled || across(cur, x, y) === undefined || width(x, y) <= minBisectWidth) { t++; continue; }
    // Prevent sliver-fan bisection cascades along near-tangent cylinder-cylinder intersections (#4234).
    {
      const px = pts[x][0], py = pts[x][1], pz = pts[x][2];
      const dx = px - pts[y][0], dy = py - pts[y][1], dz = pz - pts[y][2];
      const maxC = Math.max(1, Math.abs(px), Math.abs(py), Math.abs(pz), Math.abs(pts[y][0]), Math.abs(pts[y][1]), Math.abs(pts[y][2]));
      const minAlt = Math.max(2e-5, 2e-6 * maxC);
      let safe = true;
      adj.forEachIncident(x, y, ti => {
        if (!safe) return;
        const tri = tris[ti], c = tri[0] !== x && tri[0] !== y ? tri[0] : tri[1] !== x && tri[1] !== y ? tri[1] : tri[2];
        const vx = pts[c][0] - px, vy = pts[c][1] - py, vz = pts[c][2] - pz;
        const wx = pts[c][0] - pts[y][0], wy = pts[c][1] - pts[y][1], wz = pts[c][2] - pts[y][2];
        const area2 = Math.hypot(-dy * vz + dz * vy, -dz * vx + dx * vz, -dx * vy + dy * vx);
        const maxOpp = Math.max(Math.hypot(vx, vy, vz), Math.hypot(wx, wy, wz));
        if (area2 <= 2 * minAlt * maxOpp) safe = false;
      });
      if (!safe) { t++; continue; }
    }
    bisect(x, y);
  }
  // Wound for the outward normal.
  return { pts, uv, tris: tris.map(([a, b, c]) => (outward !== flip) ? [a, b, c] : [a, c, b]) };
}

/**
 * A loop's coedges without its spurs: an edge run out into the face and straight back (a coedge followed by the same edge
 * the other way, its ends too) bounds nothing, and in the ring its points stack triangles of no area there, each chord
 * used once. A Boolean leaves one where an edge's two sides came to lie on one surface (L4 fuzz 20261025 case 120: two
 * equal balls meeting in a wall's plane, D247). A loop that is spurs alone stays as it is.
 */
function withoutSpurs(ids: readonly string[], coedges: ReadonlyMap<string, BrepCoedge>): readonly string[] {
  const out: string[] = [];
  for (const id of ids) {
    const c = coedges.get(id)!, l = out.length ? coedges.get(out[out.length - 1])! : null;
    if (l && l.edge === c.edge && l.sense !== c.sense) out.pop(); else out.push(id);
  }
  let i = 0, j = out.length - 1;
  for (; i < j; i++, j--) { const a = coedges.get(out[i])!, b = coedges.get(out[j])!; if (a.edge !== b.edge || a.sense === b.sense) break; }
  return j - i + 1 >= 2 ? (i === 0 ? out : out.slice(i, j + 1)) : ids;
}
/**
 * A curved face's diagonals between two boundary points (of the first `boundary` points) that another face's mesh has too
 * — an edge's chord (a box's edge inside a cylinder, between two points where it leaves the wall: L4 fuzz 20261025 case
 * 184), or another face's diagonal (a lens two faces bound between the same trims: cases 99 and 126; D246) — bisected on the
 * surface at their (u, v) middle, with the triangles beside them (in `tris`, and in `domain` when given): the mesh would
 * use such a chord four times. `taken`: the edges' chords by key; `diagonals`: the other faces' so far (key → face),
 * this one's added. How many were bisected (their points appended to `pts` and `uv`).
 */
function splitTakenDiagonals(faceId: string, pts: Point[], uv: XY[], tris: [number, number, number][], domain: [number, number, number][] | null, boundary: number, at: (u: number, v: number) => Point, taken: ReadonlyMap<string, unknown>, diagonals: Map<string, string>, capacity?: NativeMeshPreparationGuard): number {
  const uses = new Map<number, number>();
  for (const t of tris) for (let e = 0; e < 3; e++) {
    const a = t[e], b = t[(e + 1) % 3]; if (a >= boundary || b >= boundary) continue;
    const k = a < b ? a * 1e7 + b : b * 1e7 + a; capacity?.check('adjacency', faceId, uses.size + (uses.has(k) ? 0 : 1)); uses.set(k, (uses.get(k) ?? 0) + 1);
  }
  const mine: string[] = [];
  let split = 0;
  for (const [k, n] of uses) {
    if (n !== 2) continue;
    const a = Math.floor(k / 1e7), b = k - a * 1e7, A = pts[a], B = pts[b];
    if (A[0] === B[0] && A[1] === B[1] && A[2] === B[2]) continue;
    capacity?.check('diagonals', '', mine.length + diagonals.size + 1);
    const key = segmentKey(A, B);
    const owner = diagonals.get(key);
    if (!taken.has(key) && (owner === undefined || owner === faceId)) { mine.push(key); continue; }
    const m = pts.length, mid: XY = [(uv[a][0] + uv[b][0]) / 2, (uv[a][1] + uv[b][1]) / 2];
    capacity?.check('face-points', faceId, pts.length + 1); pts.push(at(mid[0], mid[1])); uv.push(mid);
    bisectAt(tris, a, b, m, capacity, faceId);
    if (domain) bisectAt(domain, a, b, m, capacity, faceId);
    split++;
  }
  for (const key of mine) diagonals.set(key, faceId);
  return split;
}
/** Each triangle of `tris` with the edge a–b split at point m, its winding kept. */
function bisectAt(tris: [number, number, number][], a: number, b: number, m: number, capacity?: NativeMeshPreparationGuard, faceId = ''): void {
  for (let t = 0, n = tris.length; t < n; t++) {
    const tri = tris[t], i = tri.indexOf(a), j = tri.indexOf(b); if (i < 0 || j < 0) continue;
    const c = tri[3 - i - j], [x, y] = j === (i + 1) % 3 ? [a, b] : [b, a];
    capacity?.check('face-triangles', faceId, tris.length + 1); tris[t] = [x, m, c]; tris.push([m, y, c]);
  }
}
/** Sides of a patch's domain that collapse to one point (poles): `along` is the coordinate that varies. */
export function polesOf(S: Surface): { along: 0 | 1; at: number; point: Point }[] {
  const { u, v } = surfaceDomain(S), atInto = surfaceEvaluatorInto(S), out: { along: 0 | 1; at: number; point: Point }[] = [];
  let size = 0; for (const row of S.controlPoints) for (const p of row) size = Math.max(size, Math.abs(p[0]), Math.abs(p[1]), Math.abs(p[2]));
  const tol = 1e-12 * Math.max(1, size), fracs = [0, 0.3, 0.7, 1];
  for (const b of v) {
    atInto(u[0], b, _pa);
    const x0 = _pa[0], y0 = _pa[1], z0 = _pa[2];
    let ok = true;
    for (let k = 1; k < 4; k++) {
      atInto(u[0] + (u[1] - u[0]) * fracs[k], b, _p0);
      if (Math.hypot(_p0[0] - x0, _p0[1] - y0, _p0[2] - z0) > tol) { ok = false; break; }
    }
    if (ok) out.push({ along: 0, at: b, point: [x0, y0, z0] });
  }
  for (const a of u) {
    atInto(a, v[0], _pa);
    const x0 = _pa[0], y0 = _pa[1], z0 = _pa[2];
    let ok = true;
    for (let k = 1; k < 4; k++) {
      atInto(a, v[0] + (v[1] - v[0]) * fracs[k], _p0);
      if (Math.hypot(_p0[0] - x0, _p0[1] - y0, _p0[2] - z0) > tol) { ok = false; break; }
    }
    if (ok) out.push({ along: 1, at: a, point: [x0, y0, z0] });
  }
  return out;
}

/** A surface whose (u, v) → point map is usable for trimmed triangulation (regular but at its poles). */
function isSmoothPatch(S: Surface): boolean {
  const { u, v } = surfaceDomain(S), poles = polesOf(S), atInto = surfaceEvaluatorInto(S);
  for (let i = 0; i <= 4; i++) for (let j = 0; j <= 4; j++) {
    if (poles.some(q => q.along === 0 ? j === (q.at === v[0] ? 0 : 4) : i === (q.at === u[0] ? 0 : 4))) continue;
    const a = u[0] + (u[1] - u[0]) * i / 4, b = v[0] + (v[1] - v[0]) * j / 4, h = 1e-6;
    atInto(inward(a, u, h), b, _pa);
    atInto(a, b, _p0);
    atInto(a, inward(b, v, h), _pb);
    const dux = _pa[0] - _p0[0], duy = _pa[1] - _p0[1], duz = _pa[2] - _p0[2];
    const dvx = _pb[0] - _p0[0], dvy = _pb[1] - _p0[1], dvz = _pb[2] - _p0[2];
    const cx = duy * dvz - duz * dvy, cy = duz * dvx - dux * dvz, cz = dux * dvy - duy * dvx;
    const scale = Math.hypot(dux, duy, duz) + Math.hypot(dvx, dvy, dvz);
    if (Math.hypot(cx, cy, cz) <= 1e-14 * scale * scale) return false;
  }
  return true;
}

/**
 * A trimmed face on any smooth parametric surface: boundary samples (the shared edge samples) are
 * inverted to (u, v) by Newton's method, ear-clipped there (narrowest first, in a domain scaled to
 * arc length), and refined by longest-edge bisection until the surface normals across every interior
 * edge differ by at most one angular step. Boundary edges are never split.
 */
interface Inversion {
  readonly atInto: (u: number, v: number, out: Float64Array) => void;
  readonly d1Into: (u: number, v: number, out: Float64Array) => boolean;
  readonly U: readonly [number, number];
  readonly V: readonly [number, number];
  readonly seedCount: number;
  readonly seedU: Float64Array;
  readonly seedV: Float64Array;
  readonly seedP: Float64Array;
  readonly done: number;
}
/** Computes an exact Sterbenz-safe local origin for inverse evaluation, or null when no axis qualifies. */
function localOriginOf(S: Surface, rings: readonly (readonly Point[])[]): Point | null {
  let lx = Infinity, ly = Infinity, lz = Infinity, hx = -Infinity, hy = -Infinity, hz = -Infinity;
  for (const row of S.controlPoints) {
    for (const p of row) {
      if (p[0] < lx) lx = p[0]; if (p[0] > hx) hx = p[0];
      if (p[1] < ly) ly = p[1]; if (p[1] > hy) hy = p[1];
      if (p[2] < lz) lz = p[2]; if (p[2] > hz) hz = p[2];
    }
  }
  for (const ring of rings) {
    for (const p of ring) {
      if (p[0] < lx) lx = p[0]; if (p[0] > hx) hx = p[0];
      if (p[1] < ly) ly = p[1]; if (p[1] > hy) hy = p[1];
      if (p[2] < lz) lz = p[2]; if (p[2] > hz) hz = p[2];
    }
  }
  // Every coordinate and the midpoint are same-sign and within a factor two (Sterbenz).
  // Wide/cross-zero axes stay untouched; shifted native control points cannot grow in magnitude.
  const ox = (lx > 0 && hx <= 2 * lx) || (hx < 0 && -lx <= -2 * hx) ? lx + (hx - lx) / 2 : 0;
  const oy = (ly > 0 && hy <= 2 * ly) || (hy < 0 && -ly <= -2 * hy) ? ly + (hy - ly) / 2 : 0;
  const oz = (lz > 0 && hz <= 2 * lz) || (hz < 0 && -lz <= -2 * hz) ? lz + (hz - lz) / 2 : 0;
  return (ox === 0 && oy === 0 && oz === 0) ? null : [ox, oy, oz];
}
/** Newton steps from a seed (a, b) to the surface point nearest (px, py, pz), using zero-alloc inward finite differences. */
function newtonUV(x: Inversion, startA: number, startB: number, px: number, py: number, pz: number, outUV: Float64Array): void {
  const { atInto, U, V } = x;
  const u0 = U[0], u1 = U[1], v0 = V[0], v1 = V[1];
  const tolU = 1e-14 * (u1 - u0), tolV = 1e-14 * (v1 - v0);
  let a = startA, b = startB;
  for (let it = 0; it < 40; it++) {
    const h = 1e-7, ia = inward(a, U, h), ib = inward(b, V, h);
    const da = ia - a, db = ib - b;
    atInto(ia, b, _pa);
    atInto(a, b, _p0);
    atInto(a, ib, _pb);
    const qx = _p0[0], qy = _p0[1], qz = _p0[2];
    const invDa = 1 / da, invDb = 1 / db;
    const sux = (_pa[0] - qx) * invDa, suy = (_pa[1] - qy) * invDa, suz = (_pa[2] - qz) * invDa;
    const svx = (_pb[0] - qx) * invDb, svy = (_pb[1] - qy) * invDb, svz = (_pb[2] - qz) * invDb;
    const g11 = sux * sux + suy * suy + suz * suz;
    const g12 = sux * svx + suy * svy + suz * svz;
    const g22 = svx * svx + svy * svy + svz * svz;
    const det = g11 * g22 - g12 * g12;
    if (Math.abs(det) < 1e-300) break;
    const rx = px - qx, ry = py - qy, rz = pz - qz;
    const r1 = rx * sux + ry * suy + rz * suz;
    const r2 = rx * svx + ry * svy + rz * svz;
    const stepA = (r1 * g22 - r2 * g12) / det, stepB = (g11 * r2 - g12 * r1) / det;
    a = Math.min(u1, Math.max(u0, a + stepA)); b = Math.min(v1, Math.max(v0, b + stepB));
    if (Math.abs(stepA) < tolU && Math.abs(stepB) < tolV) break;
  }
  outUV[0] = a; outUV[1] = b;
}
/** A boundary point's (u, v): Newton from the four nearest seeds (nearest first, ties in grid order). */
function invert(x: Inversion, px: number, py: number, pz: number): XY {
  const { seedCount, seedU, seedV, seedP, atInto, done } = x;
  let i0 = -1, i1 = -1, i2 = -1, i3 = -1;
  let d0 = Infinity, d1 = Infinity, d2 = Infinity, d3 = Infinity;
  for (let i = 0, o = 0; i < seedCount; i++, o += 3) {
    const dx = seedP[o] - px, dy = seedP[o + 1] - py, dz = seedP[o + 2] - pz;
    const d = dx * dx + dy * dy + dz * dz;
    if (d >= d3) continue;
    if (d < d0) { d3 = d2; i3 = i2; d2 = d1; i2 = i1; d1 = d0; i1 = i0; d0 = d; i0 = i; }
    else if (d < d1) { d3 = d2; i3 = i2; d2 = d1; i2 = i1; d1 = d; i1 = i; }
    else if (d < d2) { d3 = d2; i3 = i2; d2 = d; i2 = i; }
    else { d3 = d; i3 = i; }
  }
  let bestU = seedU[i0], bestV = seedV[i0], bd = Infinity;
  for (let k = 0; k < 4; k++) {
    const idx = k === 0 ? i0 : k === 1 ? i1 : k === 2 ? i2 : i3;
    if (idx < 0) break;
    newtonUV(x, seedU[idx], seedV[idx], px, py, pz, _uvTmp);
    const qu = _uvTmp[0], qv = _uvTmp[1];
    atInto(qu, qv, _p0);
    const d = Math.hypot(_p0[0] - px, _p0[1] - py, _p0[2] - pz);
    if (d < bd) { bd = d; bestU = qu; bestV = qv; }
    if (d <= done) break;
  }
  return [bestU, bestV];
}
/**
 * A boundary ring's (u, v) with each run of three or more consecutive points along one parameter line (the coordinate
 * the same to 1e-7 of its span — a trim along an iso-line: a revolved face cut at a circle) set to one value. Inverted
 * one by one they wobble about the line (by rounding, and by a Boolean's fitted pieces of the trim, 1e-8 off it), and
 * the ear-clipping then stacks zero-area triangles on both sides of it, which in space are chords across the face's
 * opening (D91). (For the triangulation only: the points stay where they are, and their (u, v) are put back after.)
 */
function unwrapPeriodicSeamRuns(ring: XY[], U: readonly number[], V: readonly number[], closedU: boolean, closedV: boolean): XY[] {
  if (!closedU && !closedV) return ring;
  const out = ring.map(q => [q[0], q[1]] as [number, number]);
  const n = out.length;
  for (const k of [0, 1] as const) {
    if (k === 0 ? !closedU : !closedV) continue;
    const D = k === 0 ? U : V;
    const span = D[1] - D[0];
    const mid = 0.5 * (D[0] + D[1]);
    const eps = 1e-4 * span;
    const onSeam = new Uint8Array(n);
    let anyInterior = false;
    for (let i = 0; i < n; i++) {
      const v = out[i][k];
      if (Math.abs(v - D[0]) <= eps || Math.abs(v - D[1]) <= eps) onSeam[i] = 1;
      else anyInterior = true;
    }
    if (!anyInterior) continue;
    // Start scanning from a non-seam vertex so every contiguous seam run wraps cleanly.
    let start = 0;
    while (start < n && onSeam[start]) start++;
    let i = 0;
    while (i < n) {
      const idx = (start + i) % n;
      if (!onSeam[idx]) { i++; continue; }
      let j = i;
      while (j < n && onSeam[(start + j) % n]) j++;
      const prevCoord = out[(start + i - 1 + n) % n][k];
      const nextCoord = out[(start + j) % n][k];
      const prevHigh = prevCoord > mid;
      const nextHigh = nextCoord > mid;
      if (prevHigh === nextHigh) {
        const target = prevHigh ? D[1] : D[0];
        for (let q = i; q < j; q++) out[(start + q) % n][k] = target;
      } else {
        // Rare single-point seam crossing: align with whichever neighbor is closer to a seam end.
        const distPrev = Math.min(Math.abs(prevCoord - D[0]), Math.abs(prevCoord - D[1]));
        const distNext = Math.min(Math.abs(nextCoord - D[0]), Math.abs(nextCoord - D[1]));
        const target = (distPrev <= distNext ? prevHigh : nextHigh) ? D[1] : D[0];
        for (let q = i; q < j; q++) out[(start + q) % n][k] = target;
      }
      i = j;
    }
  }
  return out;
}
function snapIsoRuns(ring: XY[], U: readonly number[], V: readonly number[]): XY[] {
  const out = ring.map(q => [q[0], q[1]] as [number, number]), n = out.length;
  for (const k of [0, 1] as const) {
    const eps = 1e-7 * Math.abs(k === 0 ? U[1] - U[0] : V[1] - V[0]);
    // (Runs start where the previous point is off the line: a ring that is one run is left as it is.)
    let start = 0; while (start < n && Math.abs(out[start][k] - out[(start + n - 1) % n][k]) <= eps) start++;
    if (start === n) continue;
    for (let i = 0; i < n;) {
      const a = (start + i) % n; let j = i + 1;
      while (j < n && Math.abs(out[(start + j) % n][k] - out[a][k]) <= eps) j++;
      // (The mean kept within the run's own values: (x + x + x) / 3 can round past x, at the domain's end outside it.)
      if (j - i >= 3) { let m = 0, lo = Infinity, hi = -Infinity; for (let q = i; q < j; q++) { const x = out[(start + q) % n][k]; m += x; lo = Math.min(lo, x); hi = Math.max(hi, x); } m = Math.min(hi, Math.max(lo, m / (j - i))); for (let q = i; q < j; q++) out[(start + q) % n][k] = m; }
      i = j;
    }
  }
  return out;
}
/** The i-th of n steps across [D0, D1], the last D1 itself (D0 + (D1 − D0)·n/n can round past it, out of the domain). */
const spaced = (D: readonly number[], i: number, n: number): number => i >= n ? D[1] : D[0] + (D[1] - D[0]) * i / n;
/** A normal-only local net; every shifted subtraction is exact, and native coordinate limits stay valid. */
function localNormalSurface(S: Surface): Surface | null {
  const lo: Point = [Infinity, Infinity, Infinity], hi: Point = [-Infinity, -Infinity, -Infinity], origin: Point = [0, 0, 0];
  for (const row of S.controlPoints) for (const p of row) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], p[k]); hi[k] = Math.max(hi[k], p[k]); }
  for (let k = 0; k < 3; k++) {
    // Same-sign values and midpoint are within a factor two: Sterbenz subtraction is exact.
    // Wide/cross-zero axes stay untouched, avoiding a new rounding loss or a doubled native range.
    if (lo[k] > 0 && hi[k] <= 2 * lo[k] || hi[k] < 0 && -lo[k] <= -2 * hi[k]) origin[k] = (lo[k] + hi[k]) / 2;
  }
  if (origin[0] === 0 && origin[1] === 0 && origin[2] === 0) return null;
  const controlPoints: Point[][] = [];
  for (const row of S.controlPoints) {
    const local: Point[] = [];
    for (const p of row) local.push(sub(p, origin));
    controlPoints.push(local);
  }
  return { ...S, controlPoints };
}
function surfaceTriangles(face: Brep['faces'][number], rings: Point[][], step: number, near = 0, capacity?: NativeMeshPreparationGuard): { pts: Point[]; tris: [number, number, number][]; uv: XY[]; domain: [number, number, number][]; normals: (Point | null)[] } {
  if (capacity) { let count = 0; for (const r of rings) count += r.length; capacity.check('boundary', face.id, count); capacity.check('face-points', face.id, count); }
  const S = face.surface as Surface, { u: U, v: V } = surfaceDomain(S), atInto = surfaceEvaluatorInto(S);
  let worldD1Into: ReturnType<typeof surfaceD1Into> | null = null;
  const getWorldD1Into = () => (worldD1Into ??= surfaceD1Into(S));
  // Arc-length scale of each direction (preserve exact 1-chord scale for open faces; use 4-segment polyline only when closed/periodic).
  let Lu = 0, Lv = 0;
  for (let i = 0; i < 8; i++) {
    const a = U[0] + (U[1] - U[0]) * (i + 0.5) / 8, b = V[0] + (V[1] - V[0]) * (i + 0.5) / 8;
    atInto(U[1], b, _pa); atInto(U[0], b, _p0);
    Lu += Math.hypot(_pa[0] - _p0[0], _pa[1] - _p0[1], _pa[2] - _p0[2]) / 8;
    atInto(a, V[1], _pa); atInto(a, V[0], _p0);
    Lv += Math.hypot(_pa[0] - _p0[0], _pa[1] - _p0[1], _pa[2] - _p0[2]) / 8;
  }
  const seamCloseTol = Math.max(1e-6 * (Lu + Lv + 1), near);
  let closedU = true;
  for (let i = 0; i <= 4; i++) {
    const b = V[0] + (V[1] - V[0]) * i / 4;
    atInto(U[0], b, _p0); atInto(U[1], b, _pa);
    if (Math.hypot(_pa[0] - _p0[0], _pa[1] - _p0[1], _pa[2] - _p0[2]) > seamCloseTol) { closedU = false; break; }
  }
  let closedV = true;
  for (let i = 0; i <= 4; i++) {
    const a = U[0] + (U[1] - U[0]) * i / 4;
    atInto(a, V[0], _p0); atInto(a, V[1], _pa);
    if (Math.hypot(_pa[0] - _p0[0], _pa[1] - _p0[1], _pa[2] - _p0[2]) > seamCloseTol) { closedV = false; break; }
  }
  if (closedU) {
    Lu = 0;
    for (let i = 0; i < 8; i++) {
      const b = V[0] + (V[1] - V[0]) * (i + 0.5) / 8;
      let segU = 0;
      atInto(U[0], b, _p0);
      for (let s = 1; s <= 4; s++) {
        atInto(U[0] + (U[1] - U[0]) * s / 4, b, _pa);
        segU += Math.hypot(_pa[0] - _p0[0], _pa[1] - _p0[1], _pa[2] - _p0[2]);
        _p0[0] = _pa[0]; _p0[1] = _pa[1]; _p0[2] = _pa[2];
      }
      Lu += segU / 8;
    }
  }
  if (closedV) {
    Lv = 0;
    for (let i = 0; i < 8; i++) {
      const a = U[0] + (U[1] - U[0]) * (i + 0.5) / 8;
      let segV = 0;
      atInto(a, V[0], _p0);
      for (let s = 1; s <= 4; s++) {
        atInto(a, V[0] + (V[1] - V[0]) * s / 4, _pa);
        segV += Math.hypot(_pa[0] - _p0[0], _pa[1] - _p0[1], _pa[2] - _p0[2]);
        _p0[0] = _pa[0]; _p0[1] = _pa[1]; _p0[2] = _pa[2];
      }
      Lv += segV / 8;
    }
  }
  const ku = (Lu || 1) / (U[1] - U[0]), kv = (Lv || 1) / (V[1] - V[0]);
  // Adapt UV seed density per direction: exact linear directions (degree 1, 2 poles) converge from 4 intervals,
  // while curved/multi-span directions retain full 24-interval seed density for twisted/helical faces.
  const dirSeeds = (degree: number, poleCount: number): number => (degree <= 1 && poleCount <= 2 ? 4 : 24);
  const Nu = dirSeeds(S.degreeU, S.controlPoints.length);
  const Nv = dirSeeds(S.degreeV, S.controlPoints[0].length);
  const maxSeeds = (Nu + 1) * (Nv + 1), poles = polesOf(S);
  capacity?.check('seed-records', face.id, maxSeeds);
  // Compute exact Sterbenz-safe local frame before building the seed grid so off-origin faces evaluate seeds once.
  const localOrigin = localOriginOf(S, rings);
  let invAtInto = atInto;
  let invD1Into: ReturnType<typeof surfaceD1Into>;
  if (localOrigin) {
    const controlPoints: Point[][] = [];
    for (const row of S.controlPoints) {
      const localRow: Point[] = [];
      for (const p of row) localRow.push(sub(p, localOrigin));
      controlPoints.push(localRow);
    }
    const localSurface = { ...S, controlPoints };
    invAtInto = surfaceEvaluatorInto(localSurface);
    invD1Into = surfaceD1Into(localSurface);
  } else {
    invD1Into = getWorldD1Into();
  }
  const seedU = new Float64Array(maxSeeds), seedV = new Float64Array(maxSeeds), seedP = new Float64Array(maxSeeds * 3);
  let seedCount = 0;
  for (let i = 0; i <= Nu; i++) {
    const a = spaced(U, i, Nu);
    if (poles.length && poles.some(q => q.along === 1 && a === q.at)) continue;
    for (let j = 0; j <= Nv; j++) {
      const b = spaced(V, j, Nv);
      if (poles.length && poles.some(q => q.along === 0 && b === q.at)) continue;
      invAtInto(a, b, _p0);
      const o = seedCount * 3;
      seedU[seedCount] = a; seedV[seedCount] = b;
      seedP[o] = _p0[0]; seedP[o + 1] = _p0[1]; seedP[o + 2] = _p0[2];
      seedCount++;
    }
  }
  if (localOrigin) capacity?.check('local-seeds', face.id, seedCount);
  const inv: Inversion = {
    atInto: invAtInto,
    d1Into: invD1Into,
    U, V, seedCount, seedU, seedV, seedP, done: 1e-12 * (Lu + Lv + 1),
  };
  // A boundary point at a pole stands for a whole side of the domain: it becomes that side's two ends
  // (at its neighbours' free coordinate), so the domain polygon stays a polygon; the triangles on that
  // side collapse in space and are dropped at the end.
  const atPole = (p: Point) => poles.find(q => Math.hypot(p[0] - q.point[0], p[1] - q.point[1], p[2] - q.point[2]) <= 1e-9 * (Lu + Lv + 1));
  const pts: Point[] = [], uv: XY[] = [], ringSizes: number[] = [], inverted: (XY | null)[] = [], polar3 = new Set<Point>();
  const ox = localOrigin ? localOrigin[0] : 0, oy = localOrigin ? localOrigin[1] : 0, oz = localOrigin ? localOrigin[2] : 0;
  for (const r of rings) {
    const rawExact = r.map(p => invert(inv, p[0] - ox, p[1] - oy, p[2] - oz));
    const exact = closedU || closedV ? unwrapPeriodicSeamRuns(rawExact, U, V, closedU, closedV) : rawExact;
    const base = snapIsoRuns(exact, U, V), before = pts.length;
    r.forEach((p, i) => {
      const q = atPole(p);
      if (!q) { capacity?.check('face-points', face.id, pts.length + 1); pts.push(p); uv.push(base[i]); inverted.push(exact[i]); return; }
      capacity?.check('face-points', face.id, pts.length + 2); inverted.push(null, null);
      const free = (k: number) => base[(k + r.length) % r.length][q.along];
      const end = (f: number): XY => q.along === 0 ? [f, q.at] : [q.at, f];
      // (The boundary's own point — the vertex's, which every face meeting there shares — not the surface's evaluation of
      // its pole, a rounding apart: the faces round a horn torus's apex would crack there, D92.)
      pts.push(p, p); uv.push(end(free(i - 1)), end(free(i + 1))); polar3.add(p);
    });
    ringSizes.push(pts.length - before);
  }
  rings = []; { let o = 0; for (const n of ringSizes) { rings.push(pts.slice(o, o + n)); o += n; } }
  // (One boundary point met twice — a cut's loop touching the domain's side there, each run snapped to its iso line on its
  // own — takes one parameter pair: a few ulps apart, ear clipping found no ear at the near-pinch, where an exact one
  // passes. A seam's two sides lie a period apart and stay as they are. L4 fuzz 20261023 #110, D270.)
  { const first = new Map<string, number>(), close = 1e-9 * (U[1] - U[0] + V[1] - V[0]);
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i]; if (polar3.has(p)) continue;
      const k = `${p[0]},${p[1]},${p[2]}`, j = first.get(k);
      if (j === undefined) first.set(k, i); else if (Math.abs(uv[i][0] - uv[j][0]) <= close && Math.abs(uv[i][1] - uv[j][1]) <= close) uv[i] = uv[j];
    } }
  const flat = (q: XY): XY => [q[0] * ku, q[1] * kv];
  // The boundary must lie on the surface (a curve off it would be projected, not tessellated): within 1e-5 of the face's
  // size, or its edges' own tolerance where that is more.
  const off3 = Math.max(1e-5 * (Lu + Lv) + 1e-6, near);
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    atInto(uv[i][0], uv[i][1], _p0);
    if (Math.hypot(_p0[0] - p[0], _p0[1] - p[1], _p0[2] - p[2]) > off3) throw new BrepError('GEOMETRY', `tessellation: an edge of face ${face.id} does not lie on its surface`);
  }
  let area = 0; const outerN = rings[0].length;
  for (let i = 0; i < outerN; i++) { const a = flat(uv[i]), b = flat(uv[(i + 1) % outerN]); area += a[0] * b[1] - b[0] * a[1]; }
  const flip = area < 0, mirror = (q: XY): XY => flip ? [-q[0], q[1]] : q;
  let off = 0; const ringsUV = rings.map(r => { const out = uv.slice(off, off + r.length).map(q => mirror(flat(q))); off += r.length; return out; });
  const size = (a: XY, b: XY, c: XY) => Math.max(Math.hypot(a[0] - b[0], a[1] - b[1]), Math.hypot(b[0] - c[0], b[1] - c[1]), Math.hypot(c[0] - a[0], c[1] - a[1]));
  const outer = ringsUV[0], holes = ringsUV.slice(1);
  let tris = triangulatePolygon(outer, holes, size, false, capacity, face.id);
  // A nearest bridge can turn back along a genuine hole boundary and leave no ear.
  // Retry from the rightmost hole vertex toward a visible vertex to its right.
  if (!tris && holes.length === 1 && hasDisjointSimpleRings(outer, holes[0])) {
    const retry = triangulatePolygon(outer, holes, size, true, capacity, face.id);
    if (retry && matchesPolygonBoundary(outer, holes[0], retry)) tris = retry;
  }
  if (!tris) throw new BrepError('GEOMETRY', 'Planar face could not be triangulated');
  // Analytical Su × Sv via zero-alloc surfaceD1Into, with inward finite-difference fallback on C0 interior knots
  // or degenerate derivatives, and inward pole limit matching the established scale threshold.
  const normalSurface = localNormalSurface(S);
  const normalAtInto = normalSurface ? surfaceEvaluatorInto(normalSurface) : atInto;
  const scaleSq = (Lu + Lv + 1) ** 2;
  const minFdNormal = 1e-20 * scaleSq;
  const normalAtFd = (u: number, v: number, out: Float64Array): number => {
    const h = 1e-6, a = inward(u, U, h), b = inward(v, V, h);
    normalAtInto(a, v, _pa);
    normalAtInto(u, v, _p0);
    normalAtInto(u, b, _pb);
    const ux = _pa[0] - _p0[0], uy = _pa[1] - _p0[1], uz = _pa[2] - _p0[2];
    const vx = _pb[0] - _p0[0], vy = _pb[1] - _p0[1], vz = _pb[2] - _p0[2];
    const s = Math.sign(a - u) * Math.sign(b - v);
    const nx = (uy * vz - uz * vy) * s, ny = (uz * vx - ux * vz) * s, nz = (ux * vy - uy * vx) * s;
    out[0] = nx; out[1] = ny; out[2] = nz;
    return Math.hypot(nx, ny, nz);
  };
  const normalUnitAt = (u: number, v: number, out: Float64Array): boolean => {
    const l = normalAtFd(u, v, out);
    if (l > minFdNormal) {
      out[0] /= l; out[1] /= l; out[2] /= l;
      return true;
    }
    return false;
  };
  // At a pole the normal is the limit from inside the domain.
  const normalInto = (u: number, v: number, out: Float64Array): void => {
    if (normalUnitAt(u, v, out)) return;
    const u2 = inward(u, U, 1e-5), v2 = inward(v, V, 1e-5);
    if (normalUnitAt(u2, v2, out)) return;
    const l = normalAtFd(u2, v2, out);
    if (l > 0) { out[0] /= l; out[1] /= l; out[2] /= l; } else { out[0] = 0; out[1] = 0; out[2] = 0; }
  };
  const cosStep = Math.cos(1.5 * step);
  let nTris = tris.length;
  let triCap = Math.max(64, nTris * 2);
  let triV = new Int32Array(triCap * 3);
  for (let t = 0; t < nTris; t++) {
    const tri = tris[t], o = t * 3;
    triV[o] = tri[0]; triV[o + 1] = tri[1]; triV[o + 2] = tri[2];
  }
  const pushTri = (a: number, b: number, c: number): number => {
    if (nTris >= triCap) {
      triCap <<= 1;
      const next = new Int32Array(triCap * 3);
      next.set(triV);
      triV = next;
    }
    const t = nTris++, o = t * 3;
    triV[o] = a; triV[o + 1] = b; triV[o + 2] = c;
    return t;
  };
  const adj = createEdgeAdjacency(nTris * 3, face.id, capacity);
  const link = (t: number) => { const o = t * 3; adj.link(triV[o], triV[o + 1], triV[o + 2], t); };
  const unlink = (t: number) => { const o = t * 3; adj.unlink(triV[o], triV[o + 1], triV[o + 2], t); };
  for (let t = 0; t < nTris; t++) link(t);
  // Flat growable vertex arrays (domain uv, scaled domain sx/sy, 3D positions, surface unit normals).
  let sCap = Math.max(64, uv.length * 2);
  let uu = new Float64Array(sCap);
  let vv = new Float64Array(sCap);
  let sx = new Float64Array(sCap);
  let sy = new Float64Array(sCap);
  let posX = new Float64Array(sCap);
  let posY = new Float64Array(sCap);
  let posZ = new Float64Array(sCap);
  let nrmX = new Float64Array(sCap);
  let nrmY = new Float64Array(sCap);
  let nrmZ = new Float64Array(sCap);
  for (let i = 0; i < uv.length; i++) {
    const u0 = uv[i][0], v0 = uv[i][1], p = pts[i];
    uu[i] = u0; vv[i] = v0;
    sx[i] = flip ? -(u0 * ku) : u0 * ku;
    sy[i] = v0 * kv;
    posX[i] = p[0]; posY[i] = p[1]; posZ[i] = p[2];
    normalInto(u0, v0, _n0);
    nrmX[i] = _n0[0]; nrmY[i] = _n0[1]; nrmZ[i] = _n0[2];
  }
  const pushVert = (idx: number, px: number, py: number, pz: number, u: number, v: number) => {
    if (idx >= sCap) {
      sCap <<= 1;
      const growF64 = (a: Float64Array) => { const n = new Float64Array(sCap); n.set(a); return n; };
      uu = growF64(uu); vv = growF64(vv); sx = growF64(sx); sy = growF64(sy);
      posX = growF64(posX); posY = growF64(posY); posZ = growF64(posZ);
      nrmX = growF64(nrmX); nrmY = growF64(nrmY); nrmZ = growF64(nrmZ);
    }
    uu[idx] = u; vv[idx] = v;
    sx[idx] = flip ? -(u * ku) : u * ku;
    sy[idx] = v * kv;
    posX[idx] = px; posY[idx] = py; posZ[idx] = pz;
    normalInto(u, v, _n0);
    nrmX[idx] = _n0[0]; nrmY[idx] = _n0[1]; nrmZ[idx] = _n0[2];
  };
  const len2 = (a: number, b: number) => {
    const du = (uu[a] - uu[b]) * ku, dv = (vv[a] - vv[b]) * kv;
    return Math.sqrt(du * du + dv * dv) + 1e-15 * (a + b) / (a * b + 1);
  };
  // (The first of the longest, a–b, b–c, c–a in turn, as the reduce had it.)
  let wX = 0, wY = 0;
  const setWidest = (t: number) => {
    const o = t * 3, a = triV[o], b = triV[o + 1], c = triV[o + 2];
    let x = a, y = b, best = len2(a, b);
    const lbc = len2(b, c);
    if (lbc > best) { x = b; y = c; best = lbc; }
    if (len2(c, a) > best) { x = c; y = a; }
    wX = x; wY = y;
  };
  // Bent: an interior edge across which the normal turns by more than 1.5 steps (boundary chords are
  // already one step long and cannot be split), bounded by a Float32-safe minimum spatial and parametric
  // step so inverted/folded or pinched surfaces never hang or emit sub-ULP Float32 sliver triangles.
  const interior = adj.isInterior;
  let coordScale = 1;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], ax = Math.abs(p[0]), ay = Math.abs(p[1]), az = Math.abs(p[2]);
    if (ax > coordScale) coordScale = ax;
    if (ay > coordScale) coordScale = ay;
    if (az > coordScale) coordScale = az;
  }
  const minUv = Math.max(1e-4 * (Lu + Lv), 1e-6);
  const min3d = Math.max(1e-4 * (Lu + Lv), 8e-6 * coordScale, 1e-5);
  const min3dSq = min3d * min3d;
  // Edges at a pole are left out: its normal depends on the direction it is approached from (a cone tip).
  const hasPoles = polar3.size > 0;
  const poleCount = hasPoles ? pts.length : 0;
  const poleMask = hasPoles ? new Uint8Array(poleCount) : null;
  if (poleMask) for (let i = 0; i < poleCount; i++) if (polar3.has(pts[i])) poleMask[i] = 1;
  const atPoleIdx = (i: number) => hasPoles && i < poleCount && poleMask![i] === 1;
  const canBisect = (x: number, y: number): boolean => {
    if (!interior(x, y) || atPoleIdx(x) || atPoleIdx(y)) return false;
    if (len2(x, y) <= minUv) return false;
    const dx = posX[x] - posX[y], dy = posY[x] - posY[y], dz = posZ[x] - posZ[y];
    if (dx * dx + dy * dy + dz * dz <= min3dSq) return false;
    const nx = nrmX[x], ny = nrmY[x], nz = nrmZ[x];
    const mx = nrmX[y], my = nrmY[y], mz = nrmZ[y];
    if (!(nx * nx + ny * ny + nz * nz > 0.5 && mx * mx + my * my + mz * mz > 0.5)) return false;
    // Prevent sub-tolerance sliver cascades that push bisected midpoints within tJuncTol (1e-5 mm) of an adjacent edge (#4470).
    const minSliverAlt = Math.max(2e-5, 1e-6 * coordScale);
    let safeAltitude = true;
    adj.forEachIncident(x, y, t => {
      if (!safeAltitude) return;
      const o = t * 3, v0 = triV[o], v1 = triV[o + 1], v2 = triV[o + 2];
      const c = v0 !== x && v0 !== y ? v0 : v1 !== x && v1 !== y ? v1 : v2;
      const vx = posX[c] - posX[x], vy = posY[c] - posY[x], vz = posZ[c] - posZ[x];
      const wx = posX[c] - posX[y], wy = posY[c] - posY[y], wz = posZ[c] - posZ[y];
      const cx = -dy * vz + dz * vy, cy = -dz * vx + dx * vz, cz = -dx * vy + dy * vx;
      const area2 = Math.hypot(cx, cy, cz);
      const maxOppLen = Math.max(Math.hypot(vx, vy, vz), Math.hypot(wx, wy, wz));
      if (area2 <= 2 * minSliverAlt * maxOppLen) safeAltitude = false;
    });
    return safeAltitude;
  };
  // (A flat triangle is left too: bisecting it only makes flat triangles.)
  const bentEdge = (x: number, y: number) =>
    canBisect(x, y) && (nrmX[x] * nrmX[y] + nrmY[x] * nrmY[y] + nrmZ[x] * nrmZ[y]) < cosStep;
  const bent = (t: number) => { const o = t * 3, a = triV[o], b = triV[o + 1], c = triV[o + 2]; return !flatOf(a, b, c) && (bentEdge(a, b) || bentEdge(b, c) || bentEdge(c, a)); };
  const across = adj.across;
  const bisect = (a: number, b: number) => {
    const m = pts.length, mu = (uu[a] + uu[b]) / 2, mv = (vv[a] + vv[b]) / 2, mid: XY = [mu, mv];
    capacity?.check('face-points', face.id, pts.length + 1);
    atInto(mu, mv, _p0);
    pts.push([_p0[0], _p0[1], _p0[2]]); uv.push(mid); pushVert(m, _p0[0], _p0[1], _p0[2], mu, mv);
    adj.forEachIncident(a, b, t => {
      const o = t * 3, v0 = triV[o], v1 = triV[o + 1], v2 = triV[o + 2];
      const i = v0 === a ? 0 : v1 === a ? 1 : 2;
      const j = v0 === b ? 0 : v1 === b ? 1 : 2;
      const c = i + j === 1 ? v2 : i + j === 2 ? v1 : v0;
      const abFwd = j === (i === 2 ? 0 : i + 1);
      const x = abFwd ? a : b;
      const y = abFwd ? b : a;
      capacity?.check('face-triangles', face.id, nTris + 1);
      triV[o] = x; triV[o + 1] = m; triV[o + 2] = c;
      const nt = pushTri(m, y, c);
      adj.splitTri(t, nt, x, y, c, m);
    });
  };
  // Lawson flips to the Delaunay triangulation (in the arc-length scaled domain) of the ear-clipped
  // polygon: ears along a nearly straight boundary are slivers spanning long chords, which no
  // bisection of interior edges would otherwise remove.
  const orient = (a: number, b: number, c: number) => { const ax = sx[a], ay = sy[a]; return (sx[b] - ax) * (sy[c] - ay) - (sy[b] - ay) * (sx[c] - ax); };
  const incircle = (a: number, b: number, c: number, d: number) => {
    const dx = sx[d], dy = sy[d], r0x = sx[a] - dx, r0y = sy[a] - dy, r1x = sx[b] - dx, r1y = sy[b] - dy, r2x = sx[c] - dx, r2y = sy[c] - dy;
    return (0 + (r0x * r0x + r0y * r0y) * (r1x * r2y - r1y * r2x) + (r1x * r1x + r1y * r1y) * (r2x * r0y - r2y * r0x) + (r2x * r2x + r2y * r2y) * (r0x * r1y - r0y * r1x)) / 3;
  };
  const flatOf = (a: number, b: number, c: number) => { const l = Math.max(len2(a, b), len2(b, c), len2(c, a)); return Math.abs(orient(a, b, c)) <= 1e-9 * l * l; };
  const flipAll = () => {
    const count = nTris;
    if (count <= 1) return;
    let dirtyCur = new Uint8Array(count);
    let dirtyNext = new Uint8Array(count);
    dirtyCur.fill(1);
    let curMin = 0, curMax = count - 1, nextMin = count, nextMax = -1;
    const mark = (u: number | undefined, afterT: number) => {
      if (u === undefined) return;
      dirtyNext[u] = 1;
      if (u < nextMin) nextMin = u;
      if (u > nextMax) nextMax = u;
      if (u > afterT) {
        dirtyCur[u] = 1;
        if (u > curMax) curMax = u;
      }
    };
    const maxPass = 50 + count;
    for (let pass = 0, changed = true; changed && pass < maxPass; pass++) {
      changed = false;
      nextMin = count; nextMax = -1;
      for (let t = curMin; t <= curMax; t++) {
        if (dirtyCur[t] === 0) continue;
        dirtyCur[t] = 0;
        // (t's flatness, worked out once for its three edges: it changes only when t flips, which ends them.)
        let isFlat: boolean | undefined;
        const ot = t * 3, t0 = triV[ot], t1 = triV[ot + 1], t2 = triV[ot + 2];
        for (let e = 0; e < 3; e++) {
          const x = e === 0 ? t0 : e === 1 ? t1 : t2;
          const y = e === 0 ? t1 : e === 1 ? t2 : t0;
          const c = e === 0 ? t2 : e === 1 ? t0 : t1;
          const o = across(t, x, y);
          if (o === undefined) continue;
          const oo = o * 3, o0 = triV[oo], o1 = triV[oo + 1], o2 = triV[oo + 2];
          const d = o0 !== x && o0 !== y ? o0 : o1 !== x && o1 !== y ? o1 : o2;
          const lxy = len2(x, y), lxy2 = lxy * lxy, scale2 = lxy2 * lxy2;
          // A flat triangle (three boundary points in a line) has no circumcircle: flip it whenever it can be.
          isFlat ??= flatOf(t0, t1, t2);
          if (!isFlat && incircle(x, y, c, d) <= 1e-9 * scale2) continue;
          const lcd = len2(c, d), lcd2 = lcd * lcd;
          if (orient(c, x, d) <= 1e-12 * lcd2 || orient(d, y, c) <= 1e-12 * lcd2) continue;
          // (A flat triangle is flipped only if that leaves fewer flat ones: among points on one line — a long straight
          // boundary sampled finely, a SubD face's — flat triangles flip into flat triangles for ever, and every pass
          // up to the cap went round that cycle: a ~2k-face cage's tessellation 1 → 7 s.)
          if (isFlat && (+flatOf(c, x, d) + +flatOf(d, y, c)) >= 1 + +flatOf(o0, o1, o2)) continue;
          triV[ot] = c; triV[ot + 1] = x; triV[ot + 2] = d;
          triV[oo] = d; triV[oo + 1] = y; triV[oo + 2] = c;
          adj.flipQuad(t, o, x, y, c, d);
          changed = true;
          mark(t, t);
          mark(o, t);
          mark(across(t, c, x), t);
          mark(across(t, x, d), t);
          mark(across(o, d, y), t);
          mark(across(o, y, c), t);
          break;
        }
      }
      if (!changed) break;
      const tmp = dirtyCur; dirtyCur = dirtyNext; dirtyNext = tmp;
      curMin = nextMin; curMax = nextMax;
    }
  };
  const refine = () => {
    const maxBisects = Math.min(2e5, Math.max(8192, nTris * 64));
    for (let t = 0, bisects = 0; t < nTris && bisects < maxBisects;) {
      if (!bent(t)) { t++; continue; }
      let cur = t;
      setWidest(t);
      let x = wX, y = wY;
      for (let depth = 0; depth < 128; depth++) {
        const next = across(cur, x, y);
        if (next === undefined) break;
        setWidest(next);
        if ((wX === x && wY === y) || (wX === y && wY === x)) break;
        cur = next; x = wX; y = wY;
      }
      if (across(cur, x, y) === undefined || !canBisect(x, y)) {
        // The longest-edge path ends on the boundary or a minimal edge: split the most bent bisect-able interior edge of t itself.
        const o = t * 3, a = triV[o], b = triV[o + 1], c = triV[o + 2];
        let bestDot = cosStep, bx = -1, by = -1;
        if (bentEdge(a, b)) { const d = nrmX[a] * nrmX[b] + nrmY[a] * nrmY[b] + nrmZ[a] * nrmZ[b]; if (d < bestDot) { bestDot = d; bx = a; by = b; } }
        if (bentEdge(b, c)) { const d = nrmX[b] * nrmX[c] + nrmY[b] * nrmY[c] + nrmZ[b] * nrmZ[c]; if (d < bestDot) { bestDot = d; bx = b; by = c; } }
        if (bentEdge(c, a)) { const d = nrmX[c] * nrmX[a] + nrmY[c] * nrmY[a] + nrmZ[c] * nrmZ[a]; if (d < bestDot) { bestDot = d; bx = c; by = a; } }
        if (bx < 0) { t++; continue; }
        x = bx; y = by;
      }
      bisect(x, y);
      bisects++;
    }
  };
  // Interior points on a grid about one angular step apart (by the surface's turning along each
  // direction), inserted Delaunay-wise: a regular mesh, which bisection alone would over-refine.
  const turning = (along: 0 | 1) => {
    let worst = 0;
    for (let j = 0; j <= 8; j++) {
      let acc = 0;
      const fixed = along === 0 ? spaced(V, j, 8) : spaced(U, j, 8);
      if (along === 0) normalInto(spaced(U, 0, 8), fixed, _n0);
      else normalInto(fixed, spaced(V, 0, 8), _n0);
      let px = _n0[0], py = _n0[1], pz = _n0[2];
      for (let i = 1; i <= 8; i++) {
        if (along === 0) normalInto(spaced(U, i, 8), fixed, _n1);
        else normalInto(fixed, spaced(V, i, 8), _n1);
        const cx = _n1[0], cy = _n1[1], cz = _n1[2];
        acc += Math.acos(Math.min(1, Math.max(-1, px * cx + py * cy + pz * cz)));
        px = cx; py = cy; pz = cz;
      }
      if (acc > worst) worst = acc;
    }
    return worst;
  };
  const maxTurnAxis = Math.min(256, Math.max(64, Math.round(Math.PI / 2 / step) * 8));
  const nu = Math.min(maxTurnAxis, Math.ceil(turning(0) / step)), nv = Math.min(maxTurnAxis, Math.ceil(turning(1) / step));
  capacity?.check('turning-axis', face.id, nu); capacity?.check('turning-axis', face.id, nv); capacity?.check('turning-pairs', face.id, Math.max(0, nu - 1) * Math.max(0, nv - 1));
  let boundaryEdges = 0;
  for (const r of ringsUV) boundaryEdges += r.length;
  const bSeg = new Float64Array(boundaryEdges * 7);
  {
    let o = 0;
    for (const r of ringsUV) {
      const rn = r.length;
      for (let i = 0; i < rn; i++) {
        const A = r[i], B = r[(i + 1) % rn];
        const dx = B[0] - A[0], dy = B[1] - A[1], d2 = dx * dx + dy * dy;
        bSeg[o] = A[0]; bSeg[o + 1] = A[1]; bSeg[o + 2] = B[0]; bSeg[o + 3] = B[1];
        bSeg[o + 4] = dx; bSeg[o + 5] = dy; bSeg[o + 6] = d2 || 1;
        o += 7;
      }
    }
  }
  const cell = Math.min(Math.abs((U[1] - U[0]) * ku) / Math.max(nu, 1), Math.abs((V[1] - V[0]) * kv) / Math.max(nv, 1));
  const halfCell = 0.5 * cell;
  const minCell2 = halfCell * halfCell;
  const orientP = (a: number, b: number, px: number, py: number) => { const ax = sx[a], ay = sy[a]; return (sx[b] - ax) * (py - ay) - (sy[b] - ay) * (px - ax); };
  const thirdAt = (o: number, x: number, y: number) => { const v0 = triV[o], v1 = triV[o + 1]; return v0 !== x && v0 !== y ? v0 : v1 !== x && v1 !== y ? v1 : triV[o + 2]; };
  const legalize = (t: number, x: number, y: number, preparationDepth = 1): void => {
    capacity?.check('legalize-depth', face.id, preparationDepth);
    if (preparationDepth > 512) return;
    const o = across(t, x, y); if (o === undefined) return;
    const ot = t * 3, oo = o * 3;
    const m = thirdAt(ot, x, y), d = thirdAt(oo, x, y);
    const lxy = len2(x, y), lxy2 = lxy * lxy;
    if (incircle(x, y, m, d) <= 1e-9 * lxy2 * lxy2) return;
    triV[ot] = m; triV[ot + 1] = x; triV[ot + 2] = d;
    triV[oo] = d; triV[oo + 1] = y; triV[oo + 2] = m;
    adj.flipQuad(t, o, x, y, m, d);
    legalize(t, x, d, preparationDepth + 1); legalize(o, d, y, preparationDepth + 1);
  };
  let last = 0, locT = 0, locEdge = -1;
  const locate = (px: number, py: number): boolean => {
    const test = (t: number) => {
      const ot = t * 3, v0 = triV[ot], v1 = triV[ot + 1], v2 = triV[ot + 2];
      let edge = -1;
      for (let e = 0; e < 3; e++) {
        const a = e === 0 ? v0 : e === 1 ? v1 : v2;
        const b = e === 0 ? v1 : e === 1 ? v2 : v0;
        const o = orientP(a, b, px, py), scale = len2(a, b), eps = 1e-9 * scale * scale;
        if (o < -eps) return -2;
        if (o <= eps) edge = e;
      }
      return edge;
    };
    // Walk from the last triangle; fall back to a scan (the region need not be convex).
    let t = last;
    for (let k = 0; k < 4 * nTris; k++) {
      const r = test(t); if (r !== -2) { locT = t; locEdge = r; return true; }
      const ot = t * 3, v0 = triV[ot], v1 = triV[ot + 1], v2 = triV[ot + 2];
      let moved = false;
      for (let e = 0; e < 3 && !moved; e++) {
        const a = e === 0 ? v0 : e === 1 ? v1 : v2;
        const b = e === 0 ? v1 : e === 1 ? v2 : v0;
        if (orientP(a, b, px, py) < 0) { const o = across(t, a, b); if (o !== undefined) { t = o; moved = true; } }
      }
      if (!moved) break;
    }
    for (let k = 0; k < nTris; k++) { const r = test(k); if (r !== -2) { locT = k; locEdge = r; return true; } }
    return false;
  };
  if (nu > 1 || nv > 1) for (let i = 1; i < nu; i++) {
    const qu = spaced(U, i, nu), px = flip ? -(qu * ku) : qu * ku;
    for (let j = 1; j < nv; j++) {
      const qv = spaced(V, j, nv), py = qv * kv;
      let inside = false, tooClose = false;
      for (let o = 0; o < bSeg.length; o += 7) {
        const ax = bSeg[o], ay = bSeg[o + 1], bx = bSeg[o + 2], by = bSeg[o + 3], dx = bSeg[o + 4], dy = bSeg[o + 5];
        if ((ay > py) !== (by > py) && px < ax + dx * (py - ay) / dy) inside = !inside;
        const minX = ax < bx ? ax : bx, maxX = ax > bx ? ax : bx;
        if (px < minX - halfCell || px > maxX + halfCell) continue;
        const minY = ay < by ? ay : by, maxY = ay > by ? ay : by;
        if (py < minY - halfCell || py > maxY + halfCell) continue;
        const f = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / bSeg[o + 6]));
        const ex = ax + dx * f - px, ey = ay + dy * f - py;
        if (ex * ex + ey * ey < minCell2) { tooClose = true; break; }
      }
      if (!inside || tooClose) continue;
      if (!locate(px, py)) continue;
      const q: XY = [qu, qv];
      capacity?.check('face-points', face.id, pts.length + 1); const m = pts.length; atInto(qu, qv, _p0); pts.push([_p0[0], _p0[1], _p0[2]]); uv.push(q); pushVert(m, _p0[0], _p0[1], _p0[2], qu, qv);
      const t = locT, ot = t * 3, a = triV[ot], b = triV[ot + 1], c = triV[ot + 2]; last = t;
      if (locEdge < 0) {
        capacity?.check('face-triangles', face.id, nTris + 2);
        unlink(t); triV[ot] = a; triV[ot + 1] = b; triV[ot + 2] = m; link(t);
        const t1 = pushTri(b, c, m); link(t1);
        const t2 = pushTri(c, a, m); link(t2);
        legalize(t, a, b); legalize(t1, b, c); legalize(t2, c, a);
      } else {
        const x = locEdge === 0 ? a : locEdge === 1 ? b : c;
        const y = locEdge === 0 ? b : locEdge === 1 ? c : a;
        const c2 = locEdge === 0 ? c : locEdge === 1 ? a : b;
        const o = across(t, x, y);
        if (o === undefined) { pts.pop(); uv.pop(); continue; }
        const oo = o * 3, d = thirdAt(oo, x, y);
        unlink(t); unlink(o);
        triV[ot] = x; triV[ot + 1] = m; triV[ot + 2] = c2;
        triV[oo] = y; triV[oo + 1] = m; triV[oo + 2] = d;
        link(t); link(o);
        capacity?.check('face-triangles', face.id, nTris + 2);
        const t1 = pushTri(m, y, c2); link(t1);
        const t2 = pushTri(m, x, d); link(t2);
        legalize(t, c2, x); legalize(t1, y, c2); legalize(o, d, y); legalize(t2, x, d);
      }
    }
  }
  refine(); flipAll(); refine();
  // Folds (FRk7, D180): Delaunay in the scaled (u, v) is not good in space where the surface's parameters crowd
  // unevenly (a SubD patch by an extraordinary vertex): a sliver there can lie across the surface, its facet's normal
  // far from the surface's at its corners (the pipe clamp's 88.6° fold). An interior edge whose two triangles' worse
  // facet is off the surface's normal by more than 1.5 steps is flipped when the flip is a triangulation (convex in
  // (u, v)) and its worse facet is nearer the surface: the display's folds go, the domain stays a triangulation.
  // (Facets wound counter-clockwise in the mirrored domain face along Su × Sv, or against it when mirrored.)
  {
    const sgn = flip ? -1 : 1;
    const count = nTris;
    const agree = new Float64Array(count);
    for (let t = 0; t < count; t++) {
      const o = t * 3;
      agree[t] = facetAgreementFlat(posX, posY, posZ, nrmX, nrmY, nrmZ, sgn, triV[o], triV[o + 1], triV[o + 2]);
    }
    const cosGuard = cosStep + 1e-12;
    let dirtyCur = new Uint8Array(count);
    let dirtyNext = new Uint8Array(count);
    dirtyCur.fill(1);
    let curMin = 0, curMax = count - 1, nextMin = count, nextMax = -1;
    const mark = (u: number | undefined, afterT: number) => {
      if (u === undefined) return;
      dirtyNext[u] = 1;
      if (u < nextMin) nextMin = u;
      if (u > nextMax) nextMax = u;
      if (u > afterT) {
        dirtyCur[u] = 1;
        if (u > curMax) curMax = u;
      }
    };
    for (let pass = 0, changed = true; changed && pass < 8; pass++) {
      changed = false;
      nextMin = count; nextMax = -1;
      for (let t = curMin; t <= curMax; t++) {
        if (dirtyCur[t] === 0) continue;
        dirtyCur[t] = 0;
        const ot = t * 3, t0 = triV[ot], t1 = triV[ot + 1], t2 = triV[ot + 2];
        const agT = agree[t];
        for (let e = 0; e < 3; e++) {
          const x = e === 0 ? t0 : e === 1 ? t1 : t2;
          const y = e === 0 ? t1 : e === 1 ? t2 : t0;
          const c = e === 0 ? t2 : e === 1 ? t0 : t1;
          const o = across(t, x, y);
          if (o === undefined || atPoleIdx(x) || atPoleIdx(y) || atPoleIdx(c)) continue;
          if (agT > cosGuard && agree[o] > cosGuard) continue;
          const oo = o * 3, o0 = triV[oo], o1 = triV[oo + 1], o2 = triV[oo + 2];
          const d = o0 !== x && o0 !== y ? o0 : o1 !== x && o1 !== y ? o1 : o2;
          if (atPoleIdx(d)) continue;
          const before = Math.min(
            facetAgreementFlat(posX, posY, posZ, nrmX, nrmY, nrmZ, sgn, x, y, c),
            facetAgreementFlat(posX, posY, posZ, nrmX, nrmY, nrmZ, sgn, y, x, d),
          );
          if (before >= cosStep) continue;
          const lcd = len2(c, d), lcd2 = lcd * lcd;
          if (orient(c, x, d) <= 1e-12 * lcd2 || orient(d, y, c) <= 1e-12 * lcd2) continue;
          const agNewT = facetAgreementFlat(posX, posY, posZ, nrmX, nrmY, nrmZ, sgn, c, x, d);
          const agNewO = facetAgreementFlat(posX, posY, posZ, nrmX, nrmY, nrmZ, sgn, d, y, c);
          if (!(Math.min(agNewT, agNewO) > before)) continue;
          triV[ot] = c; triV[ot + 1] = x; triV[ot + 2] = d;
          triV[oo] = d; triV[oo + 1] = y; triV[oo + 2] = c;
          adj.flipQuad(t, o, x, y, c, d);
          agree[t] = agNewT;
          agree[o] = agNewO;
          changed = true;
          mark(t, t);
          mark(o, t);
          mark(across(t, c, x), t);
          mark(across(t, x, d), t);
          mark(across(o, d, y), t);
          mark(across(o, y, c), t);
          break;
        }
      }
      if (!changed) break;
      const tmp = dirtyCur; dirtyCur = dirtyNext; dirtyNext = tmp;
      curMin = nextMin; curMax = nextMax;
    }
  }
  // (The boundary's own (u, v) back: the triangles were made on the snapped ring, and stay a triangulation of the ring
  // as inverted — their signed areas still sum to its area — so the quadrature's domain is the face's, not the snap's.)
  inverted.forEach((q, i) => { if (q) uv[i] = q; });
  // Counter-clockwise in (u, v) is along Su × Sv; wound for the outward normal.
  const keep = (face.sense === 'forward') !== flip;
  const wound = new Array<[number, number, number]>(nTris);
  const outTris: [number, number, number][] = [];
  for (let t = 0; t < nTris; t++) {
    const o = t * 3, a = triV[o], b = keep ? triV[o + 1] : triV[o + 2], c = keep ? triV[o + 2] : triV[o + 1];
    const tri: [number, number, number] = [a, b, c];
    wound[t] = tri;
    if (pts[a] !== pts[b] && pts[b] !== pts[c] && pts[c] !== pts[a]) outTris.push(tri);
  }
  const nPts = pts.length;
  const normals = new Array<Point | null>(nPts);
  for (let i = 0; i < nPts; i++) normals[i] = atPoleIdx(i) ? null : [nrmX[i], nrmY[i], nrmZ[i]];
  // (The surface's own normal at each point, along Su × Sv — none at a pole, whose normal depends on the way in.)
  return { pts, uv, domain: wound, tris: outTris, normals };
}
/** A facet's agreement with its surface (FRk7, D180): its unit normal, signed by the winding, against its corners' mean normal. */
function facetAgreementFlat(
  posX: Float64Array, posY: Float64Array, posZ: Float64Array,
  nrmX: Float64Array, nrmY: Float64Array, nrmZ: Float64Array,
  sgn: number, a: number, b: number, c: number,
): number {
  const ax = posX[a], ay = posY[a], az = posZ[a];
  const ux = posX[b] - ax, uy = posY[b] - ay, uz = posZ[b] - az;
  const vx = posX[c] - ax, vy = posY[c] - ay, vz = posZ[c] - az;
  const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, l = Math.hypot(nx, ny, nz);
  const mx = nrmX[a] + nrmX[b] + nrmX[c], my = nrmY[a] + nrmY[b] + nrmY[c], mz = nrmZ[a] + nrmZ[b] + nrmZ[c], m = Math.hypot(mx, my, mz);
  return l > 0 && m > 0 ? sgn * (nx * mx + ny * my + nz * mz) / (l * m) : -1;
}
/** x + h·(span) inside [lo, hi], or x − h·(span) at the upper end. */
const inward = (x: number, [lo, hi]: readonly [number, number], h: number) => x + h * (hi - lo) <= hi ? x + h * (hi - lo) : x - h * (hi - lo);

/**
 * A facet face's triangles into the mesh: positions as they are, each vertex's normal the area-weighted sum of
 * its triangles' (smooth within the face, so a curved mesh region shades smooth and its creases stay at region
 * edges), winding and normals turned over for a reversed face. Typed-array loops, no per-vertex objects.
 */
function emitFacets(faceId: string, f: FacetPatch, forward: boolean, positions: number[], normals: number[], indices: number[], faces: BrepMeshFace[], capacity?: NativeMeshPreparationGuard): void {
  capacity?.check('face-points', faceId, f.positions.length / 3); capacity?.check('face-triangles', faceId, f.indices.length / 3);
  const P = f.positions, X = f.indices, nv = P.length / 3, base = positions.length / 3, indexOffset = indices.length, acc = new Float64Array(P.length);
  for (let i = 0; i < P.length; i++) positions.push(P[i]);
  for (let t = 0; t < X.length; t += 3) {
    const a = X[t], b = forward ? X[t + 1] : X[t + 2], c = forward ? X[t + 2] : X[t + 1];
    indices.push(base + a, base + b, base + c);
    const ux = P[3 * b] - P[3 * a], uy = P[3 * b + 1] - P[3 * a + 1], uz = P[3 * b + 2] - P[3 * a + 2], vx = P[3 * c] - P[3 * a], vy = P[3 * c + 1] - P[3 * a + 1], vz = P[3 * c + 2] - P[3 * a + 2];
    const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
    acc[3 * a] += x; acc[3 * a + 1] += y; acc[3 * a + 2] += z; acc[3 * b] += x; acc[3 * b + 1] += y; acc[3 * b + 2] += z; acc[3 * c] += x; acc[3 * c + 1] += y; acc[3 * c + 2] += z;
  }
  for (let v = 0; v < nv; v++) { const x = acc[3 * v], y = acc[3 * v + 1], z = acc[3 * v + 2], l = Math.hypot(x, y, z) || 1; normals.push(x / l, y / l, z / l); }
  faces.push({ faceId, kind: 'facet', vertexOffset: base, vertexCount: nv, indexOffset, indexCount: indices.length - indexOffset });
}

/**
 * Eliminates near-zero-area collinear boundary sliver triangles `(u, mid, v)` produced by ear clipping
 * on subdivided straight edges (e.g. at large coordinate offsets like `[9900, 9900, 9900]`) by flipping
 * the shared interior diagonal `(v -> u)` with the adjacent triangle `(u, v, d)` into `(u, mid, d)` and
 * `(mid, v, d)`, preserving exact CCW winding and every boundary edge (#4432).
 */
function eliminatePlanarCollinearSlivers(pts: readonly XY[], tris: [number, number, number][]): void {
  if (tris.length < 2) return;
  const orient = (a: number, b: number, c: number): number => {
    const pa = pts[a], pb = pts[b], pc = pts[c];
    return (pb[0] - pa[0]) * (pc[1] - pa[1]) - (pb[1] - pa[1]) * (pc[0] - pa[0]);
  };
  const dist2 = (a: number, b: number): number => {
    const dx = pts[b][0] - pts[a][0], dy = pts[b][1] - pts[a][1];
    return dx * dx + dy * dy;
  };

  const maxPasses = Math.min(tris.length, 64);
  for (let pass = 0; pass < maxPasses; pass++) {
    // Map directed edge `u->v` -> triangle index
    const dirEdgeToTri = new Map<string, number>();
    for (let t = 0; t < tris.length; t++) {
      const [a, b, c] = tris[t];
      dirEdgeToTri.set(`${a}>${b}`, t);
      dirEdgeToTri.set(`${b}>${c}`, t);
      dirEdgeToTri.set(`${c}>${a}`, t);
    }

    let flipped = false;
    for (let t = 0; t < tris.length; t++) {
      const tri = tris[t];
      const [a, b, c] = tri;
      const dAB = dist2(a, b), dBC = dist2(b, c), dCA = dist2(c, a);
      const maxD2 = Math.max(dAB, dBC, dCA);
      if (!(maxD2 > 1e-24)) continue;
      const a2 = Math.abs(orient(a, b, c));
      // Altitude / base < 1e-5 => collinear boundary sliver
      if (a2 > 1e-5 * maxD2) continue;

      // Rotate so the longest edge is `v -> u` and `mid` is the collinear vertex between `u` and `v`.
      let u: number, mid: number, v: number;
      if (dCA >= dAB && dCA >= dBC) { u = a; mid = b; v = c; }
      else if (dAB >= dBC) { u = b; mid = c; v = a; }
      else { u = c; mid = a; v = b; }

      // Look for adjacent triangle sharing opposite directed edge `u -> v` (i.e. `[u, v, d]`).
      const adjIdx = dirEdgeToTri.get(`${u}>${v}`);
      if (adjIdx === undefined || adjIdx === t) continue;
      const adj = tris[adjIdx];
      let d = -1;
      if (adj[0] === u && adj[1] === v) d = adj[2];
      else if (adj[1] === u && adj[2] === v) d = adj[0];
      else if (adj[2] === u && adj[0] === v) d = adj[1];
      if (d < 0 || d === mid) continue;

      const o1 = orient(u, mid, d);
      const o2 = orient(mid, v, d);
      const oAdj = orient(u, v, d);
      // Preserve sign of the non-degenerate neighbor and ensure both new triangles are strictly non-degenerate.
      if (oAdj > 0 && o1 > a2 && o2 > a2 && o1 > 1e-5 * Math.max(dist2(u, mid), dist2(mid, d), dist2(d, u)) * 0.01 && o2 > 1e-5 * Math.max(dist2(mid, v), dist2(v, d), dist2(d, mid)) * 0.01) {
        tris[t] = [u, mid, d];
        tris[adjIdx] = [mid, v, d];
        flipped = true;
        break;
      }
      if (oAdj < 0 && -o1 > a2 && -o2 > a2 && -o1 > 1e-7 * maxD2 && -o2 > 1e-7 * maxD2) {
        tris[t] = [u, mid, d];
        tris[adjIdx] = [mid, v, d];
        flipped = true;
        break;
      }
    }
    if (!flipped) break;
  }
}
