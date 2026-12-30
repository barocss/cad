import { assertBoundaryBindings } from './brep-boundary-binding-internal.js';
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
import { BrepError, type Brep, type BrepCoedge, type BrepEdge, brepEdgeMaps, brepInput, brepGeometry, senseSign, isForward } from './brep-core.js';
import { curveEvaluator, curveDomain, surfaceEvaluator } from '../core/math.js';
import { surfaceD1Evaluator } from '../core/derivatives.js';
import type { Point, Surface, XY } from '../types.js';
import { add as add3, cross, dot, scale as scale3, sub, unit, dotSub, clamp, len, scale, lenSq, clone3 } from '../core/vec3.js';
import { matchesMultiRingPolygonBoundary, requestCrossingChordSplits, requestMultiRingCrossingChordSplits } from './brep-planar-boundary.js';
import { triangulatePolygon } from './polygon-triangulate.js';
import {
  circleOf,
  edgeParameters,
  emitFacets,
  isLine,
  joined,
  segmentKey,
  shallowArcSagittaTol,
  splitTakenDiagonals,
  withoutSpurs,
  type BrepMesh,
  type BrepMeshEdge,
  type BrepMeshFace,
  type BrepTessellationOptions,
  type EdgeSegment,
  type FaceParameters,
  type NativeMeshPreparationGuard,
  type NativeMeshPreparationKind,
} from './tessellate-edges.js';
import {
  delaunayFlipPlanar,
  flat,
  flatPlaneNormal,
  orientFlatNormal,
  planar,
  railsOf,
  ruledFrame,
  triangulatePolygonWithHoles,
} from './tessellate-planar-ruled.js';
import {
  cylinderDifferential,
  cylinderFrame,
  cylinderTriangles,
  hasCircularBase,
  type CylinderFrame,
} from './tessellate-cylinder.js';
import {
  isSmoothPatch,
  polesOf,
  surfaceTriangles,
} from './tessellate-surface.js';
import { incMapCount } from '../core/kernel-ssot-utils.js';

export {
  circleOf,
  planar,
  polesOf,
  segmentKey,
  triangulatePolygonWithHoles,
  type BrepMesh,
  type BrepMeshEdge,
  type BrepMeshFace,
  type BrepTessellationOptions,
  type EdgeSegment,
  type FaceParameters,
  type NativeMeshPreparationGuard,
  type NativeMeshPreparationKind,
};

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

function isDetachedBuffer(buf: ArrayBufferLike): boolean {
  return (buf as { readonly detached?: boolean }).detached === true;
}

function hasLiveMeshBuffers(mesh: BrepMesh): boolean {
  return !isDetachedBuffer(mesh.positions.buffer)
    && !isDetachedBuffer(mesh.normals.buffer)
    && !isDetachedBuffer(mesh.indices.buffer);
}

function assertValidBrepForTessellation(brep: Brep): void {
  if (
    !brep
    || typeof brep !== 'object'
    || !Array.isArray(brep.faces)
    || !Array.isArray(brep.edges)
    || !Array.isArray(brep.loops)
    || !Array.isArray(brep.coedges)
    || !Array.isArray(brep.vertices)
  ) {
    brepInput('tessellateBrep: expected a valid B-rep object');
  }
}

function clampPerQuarter(options: BrepTessellationOptions = {}): number {
  const raw = options.segmentsPerQuarter;
  if (raw === undefined) return 8;
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 1 || raw > 256) {
    brepInput(`tessellateBrep: segmentsPerQuarter must be an integer between 1 and 256 (received ${String(raw)})`);
  }
  return Math.min(64, raw);
}

function getOrBuildFullTessellation(brep: Brep, options: BrepTessellationOptions = {}): CachedFullTessellation {
  assertValidBrepForTessellation(brep);
  const perQuarter = clampPerQuarter(options);
  let byQ = fullTessellations.get(brep);
  const existing = byQ?.get(perQuarter);
  if (
    existing
    && existing.facesRef === brep.faces
    && existing.edgesRef === brep.edges
    && existing.verticesRef === brep.vertices
    && hasLiveMeshBuffers(existing.mesh)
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

/**
 * Produce a `BrepMesh` whose `positions`, `normals`, and `indices` `ArrayBuffer`s are freshly owned
 * and safe to transfer zero-copy across a Worker / `MessagePort` `postMessage(..., transfer)` boundary
 * without detaching cached entries in `fullTessellations`.
 */
export function tessellateBrepForTransfer(brep: Brep, options: BrepTessellationOptions = {}): BrepMesh {
  assertValidBrepForTessellation(brep);
  const perQuarter = clampPerQuarter(options);
  const existing = fullTessellations.get(brep)?.get(perQuarter);
  if (
    existing
    && existing.facesRef === brep.faces
    && existing.edgesRef === brep.edges
    && existing.verticesRef === brep.vertices
    && hasLiveMeshBuffers(existing.mesh)
  ) {
    return {
      positions: existing.mesh.positions.slice(),
      normals: existing.mesh.normals.slice(),
      indices: existing.mesh.indices.slice(),
      faces: existing.mesh.faces,
      edges: existing.mesh.edges,
    };
  }
  return tessellate(brep, options, null, null, null);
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
      && hasLiveMeshBuffers(cached.mesh)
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

function tessellate(brep: Brep, options: BrepTessellationOptions, parameters: Map<string, FaceParameters> | null, only: ReadonlySet<string> | null = null, segments: Map<string, EdgeSegment> | null = null, capacity?: NativeMeshPreparationGuard, retainedEdgeParameters?: Map<BrepEdge, readonly number[]>): BrepMesh {
  assertValidBrepForTessellation(brep);
  capacity?.check('source-records', '', brep.bodies.length + brep.shells.length + brep.faces.length + brep.loops.length + brep.coedges.length + brep.edges.length + brep.vertices.length);
  assertBoundaryBindings(brep);
  let perQuarter = clampPerQuarter(options);
  const { loops, coedges, edges } = brepEdgeMaps(brep);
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
  const sagittaRefinedEdges = new Set<string>();
  const facetEdges = new Set<string>();
  for (const f of brep.faces) if (f.surface.kind === 'facets') for (const eid of edgesOf.get(f.id)!) facetEdges.add(eid);
  // Refine curved-meridian smooth revolved/shelled NURBS bodies (e.g. spline/bezier glass tubes,
  // vases, bottles) at default display quality so silhouettes stay smooth without polygonal faceting (#5841).
  if (perQuarter >= 8 && perQuarter < 16 && facetEdges.size === 0 && brep.faces.length <= 64
    && (brep.source.family === 'revolve' || brep.source.family === 'shell')
    && brep.faces.some(f => f.surface.kind === 'surface' && f.surface.degreeU >= 2 && f.surface.degreeV >= 2 && (f.surface.degreeU >= 3 || f.surface.degreeV >= 3))) {
    perQuarter = Math.min(16, perQuarter * 2);
  }
  const vertPairEdgeCounts = new Map<string, number>(), multiPtPairs = new Set<string>();
  const sweepCurve = brep.source.family === 'sweep-curve';
  const sweepPathPerQuarter = Math.min(64, perQuarter * 3);
  for (const e of brep.edges) {
    if (neededEdges && !neededEdges.has(e.id)) continue;
    // Tighten angular sampling 3x along curved sweep-path edges (cubic/higher-degree NURBS or large-radius
    // swept path arcs) so 180-deg arches (e.g. headbands/yokes) tessellate smoothly without polygonal faceting (#6002).
    const isSweepPathEdge = sweepCurve && !isLine(e.curve)
      && (e.curve.degree >= 3 || (brepScale > 0 && (circleOf(e.curve)?.r ?? 0) >= 0.25 * brepScale));
    const ts = edgeParameters(e.curve, isSweepPathEdge ? sweepPathPerQuarter : perQuarter, capacity, e.id, brepScale, () => sagittaRefinedEdges.add(e.id));
    params.set(e.id, ts);
    if (e.vertices.length >= 2 && e.vertices[0] !== e.vertices[1]) {
      const va = e.vertices[0], vb = e.vertices[1], pk = va < vb ? `${va}|${vb}` : `${vb}|${va}`;
      incMapCount(vertPairEdgeCounts, pk);
      if (ts.length > 2) multiPtPairs.add(pk);
    }
  }
  // Multi-edge lune guard (#4376): skip straight 2-point planar facet edges with a >2-sample sibling (#5429).
  for (const e of brep.edges) {
    if (neededEdges && !neededEdges.has(e.id)) continue;
    if (e.vertices.length < 2 || e.vertices[0] === e.vertices[1]) continue;
    const va = e.vertices[0], vb = e.vertices[1], pk = va < vb ? `${va}|${vb}` : `${vb}|${va}`;
    if ((vertPairEdgeCounts.get(pk) ?? 0) < 2) continue;
    if (facetEdges.has(e.id) && e.curve.degree === 1 && e.curve.controlPoints.length === 2 && multiPtPairs.has(pk) && !brep.faces.some(f => f.surface.kind !== 'facets' && !planar(f.surface) && edgesOf.get(f.id)!.has(e.id))) continue;
    const ts = params.get(e.id);
    if (ts && ts.length === 2) params.set(e.id, [ts[0], 0.5 * (ts[0] + ts[1]), ts[1]]);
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
    const across = clamp(Math.ceil(twist / (Math.PI / 2 / perQuarter)), 2, rows);
    if (twist > 0 && sideIds.every(id => isLine(edges.get(id)!.curve) && (!refined.has(id) || params.get(id)!.length === across + 1))) {
      for (const id of sideIds) { const [t0, t1] = curveDomain(edges.get(id)!.curve); capacity?.check('edge-stations', id, across + 1); params.set(id, Array.from({ length: across + 1 }, (_, j) => j === across ? t1 : t0 + (t1 - t0) * j / across)); refined.add(id); }
      gridded.set(face.id, across);
    }
    ids.forEach((id, k) => {
      const e = edges.get(id)!, o = edges.get(ids[1 - k])!; if (!isLine(e.curve) || refined.has(id)) return;
      const [t0, t1] = curveDomain(e.curve), a = e.curve.controlPoints[0] as Point, d = sub(e.curve.controlPoints[1] as Point, a), dd = lenSq(d);
      refined.add(id);
      if (!isLine(o.curve)) {
        // At the other rail's samples' parameters across, so that both rails pair point for point.
        capacity?.check('edge-stations', id, params.get(o.id)!.length);
        const oEv = curveEvOf(o);
        const there = params.get(o.id)!.map(t => oEv(t)), io = frame.isoOf(there), ie = frame.isoOf([a, add3(a, d)]);
        if (io >= 0 && ie >= 0 && (io >> 1) === (ie >> 1) && io !== ie) {
          const ts = there.map(p => frame.project(io, p)[0]).map(u => frame.point(ie, u)).map(p => t0 + (t1 - t0) * dotSub(p, a, d) / dd).sort((x, y) => x - y);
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
  // (Not an edge of a facet face: its points are the mesh's own, which it triangulates as they are; `facetEdges` built above.)
  const sampled = (e: BrepEdge): Point[] => {
    const ts = params.get(e.id)!;
    capacity?.check('edge-stations', e.id, ts.length);
    const ev = curveEvOf(e);
    const s = new Array<Point>(ts.length);
    for (let i = 0; i < ts.length; i++) s[i] = ev(ts[i]);
    const a = vertexPoint.get(e.vertices[0]), b = vertexPoint.get(e.vertices[1]);
    if (a && s.length) s[0] = clone3(a);
    if (b && s.length > 1) s[s.length - 1] = clone3(b);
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
  let curvedRounds = 0, planarRounds = 0;
  const crossingBudget = { remaining: 262144 };
  for (;;) {
    const splits = new Map<string, Set<number>>();
    let curvedSplit = false, planarSplit = false;
    const along = (c: BrepCoedge) => { const s = samples.get(c.edge)!; return isForward(c) ? s : [...s].reverse(); };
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
      if (face.surface.kind === 'facets') { emitFacets(face.id, face.surface, isForward(face), positions, normals, indices, faces, capacity); continue; }
      const surface: Surface = face.surface, sign = senseSign(face.sense), plane = planar(surface);
      const outerId = face.loops.find(l => loops.get(l)!.kind === 'outer')!, innerIds = face.loops.filter(l => l !== outerId);
      if (plane) {
        const normal: Point = scale(plane.normal, sign), e2 = cross(normal, plane.e1);
        const to2 = (p: Point): XY => { const d = sub(p, plane.origin); return [dot(d, plane.e1), dot(d, e2)]; };
        const outline = boundary(outerId), outer = outline.flatMap(c => along(c).slice(0, -1));
        const holeOutlines = innerIds.map(boundary);
        const holes = holeOutlines.map(cs => cs.flatMap(c => along(c).slice(0, -1)));
        const flatOuter = outer.map(to2);
        const flatHoles = holes.map(h => h.map(to2));
        let tris: ReturnType<typeof triangulatePolygon> = null;
        let holeError: BrepError | null = null;
        try {
          tris = triangulatePolygon(flatOuter, flatHoles, undefined, false, capacity, face.id);
        } catch (e) {
          if (holes.length > 0 && planarRounds < 14 && e instanceof BrepError && e.message === 'B-rep: A hole is not inside its face boundary') {
            holeError = e;
          } else {
            throw e;
          }
        }
        if (!tris || repairedPlanar.has(face.id)) {
          // Independently sampled curves can cross as chords on a narrow planar trim (with or without holes).
          // Propagate added stations through the existing shared-edge pass and retry up to planarRounds < 14.
          const allRings = holes.length ? [flatOuter, ...flatHoles] : [flatOuter];
          const retry = holes.length
            ? requestMultiRingCrossingChordSplits(allRings, [outline, ...holeOutlines], edges, params, facetEdges, splits, crossingBudget)
            : requestCrossingChordSplits(flatOuter, outline, edges, params, facetEdges, splits, crossingBudget);
          if (retry === 'split' && planarRounds < 14) {
            repairedPlanar.add(face.id);
            planarSplit = true;
            continue;
          }
          if (holeError) throw holeError;
          if (retry !== 'clear' || !tris || !matchesMultiRingPolygonBoundary(flatOuter, flatHoles, tris)) {
            brepGeometry('Planar face could not be triangulated');
          }
        }
        if (!tris) brepGeometry('Planar face could not be triangulated');
        const flatAll = [...flatOuter, ...flatHoles.flat()];
        delaunayFlipPlanar(flatAll, tris, [flatOuter.length, ...flatHoles.map(h => h.length)], capacity, face.id);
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
          const boundaries = kept.map(cs => cs.map(c => coedges.get(c)!));
          const retry = requestMultiRingCrossingChordSplits(cylRes.crossingRings, boundaries, edges, params, facetEdges, splits, crossingBudget);
          if (retry === 'split' && curvedRounds < 6) {
            curvedSplit = true;
            continue;
          }
          brepGeometry('Cylindrical face could not be triangulated');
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
        if (ring(outerId).length < 3 || !isSmoothPatch(face.surface)) brepGeometry(`face ${face.id}: a singular surface or a degenerate loop cannot be tessellated`);
        // (Its edges' own tolerance: a fitted offset's edges lie within theirs of its cells, D112.)
        const near = Math.max(0, ...[outerId, ...innerIds].flatMap(l => loops.get(l)!.coedges.map(c => edges.get(coedges.get(c)!.edge)!.tolerance)));
        const rings = [ring(outerId), ...innerIds.map(ring)];
        const surfPerQuarter = sweepCurve && (face.surface.degreeU >= 3 || face.surface.degreeV >= 3)
          ? Math.min(64, perQuarter * 2)
          : perQuarter;
        let hasShallowSagEdge = false;
        for (const eid of edgesOf.get(face.id)!) {
          if (sagittaRefinedEdges.has(eid)) { hasShallowSagEdge = true; break; }
        }
        const faceShallowSagTol = hasShallowSagEdge || (brepScale > 0 && polesOf(face.surface).length > 0)
          ? shallowArcSagittaTol(brepScale, surfPerQuarter)
          : 0;
        const surfRes = surfaceTriangles(face, rings, Math.PI / 2 / surfPerQuarter, near, capacity, faceShallowSagTol);
        if ('crossingRings' in surfRes) {
          const boundaries = [outerId, ...innerIds].map(lid => loops.get(lid)!.coedges.map(cid => coedges.get(cid)!));
          const retry = innerIds.length > 0
            ? requestMultiRingCrossingChordSplits(surfRes.crossingRings, boundaries, edges, params, facetEdges, splits, crossingBudget)
            : requestCrossingChordSplits(surfRes.crossingRings[0], boundaries[0], edges, params, facetEdges, splits, crossingBudget);
          if (retry === 'split' && curvedRounds < 6) {
            curvedSplit = true;
            continue;
          }
          brepGeometry(`Curved surface face ${face.id} could not be triangulated in UV domain (holes=${innerIds.length}, ringVertices=[${surfRes.crossingRings.map(r => r.length).join(',')}])`,
          );
        }
        const { pts, tris, uv, domain, normals: exact, boundaryCount: boundary } = surfRes;
        // (A point added there takes the surface's own normal, along Su × Sv, as the others have.)
        let D1: ReturnType<typeof surfaceD1Evaluator> | undefined;
        let domUV: { readonly u: readonly [number, number]; readonly v: readonly [number, number] } | undefined;
        for (let i = exact.length, n = splitTakenDiagonals(face.id, pts, uv, tris, domain, boundary, surfaceEvaluator(face.surface), segIndex, diagonals, capacity); n && i < pts.length; i++) {
          const evD1 = (D1 ??= surfaceD1Evaluator(face.surface));
          let d: ReturnType<typeof evD1>;
          try {
            d = evD1(uv[i][0], uv[i][1]);
          } catch {
            // One-sided limit at exact C0 interior surface knots (#6028).
            const dom = (domUV ??= {
              u: [face.surface.knotsU[face.surface.degreeU], face.surface.knotsU[face.surface.controlPoints.length]],
              v: [face.surface.knotsV[face.surface.degreeV], face.surface.knotsV[face.surface.controlPoints[0].length]],
            });
            const eu = 1e-9 * Math.max(1e-12, dom.u[1] - dom.u[0]);
            const ev = 1e-9 * Math.max(1e-12, dom.v[1] - dom.v[0]);
            const nu = uv[i][0] + eu < dom.u[1] ? uv[i][0] + eu : Math.max(dom.u[0], uv[i][0] - eu);
            const nv = uv[i][1] + ev < dom.v[1] ? uv[i][1] + ev : Math.max(dom.v[0], uv[i][1] - ev);
            d = evD1(nu, nv);
          }
          const c = cross(d.du, d.dv);
          exact.push(len(c) > 0 ? unit(c) : null);
        }
        const flatSurfNrm = flatPlaneNormal(face.surface);
        emit(face.id, 'trimmed', pts, tris, flatSurfNrm ? orientFlatNormal(flatSurfNrm, pts, tris) : null, flatSurfNrm ? null : exact, sign);
        parameters?.set(face.id, { uv, at: surfaceEvaluator(face.surface), domain, own: true });
        if (curvedRounds >= 2) continue;
        // (Its triangles on a boundary chord, tilted from the surface's normals at their corners by more than one step.)
        const cosTilt = Math.cos(Math.PI / 2 / perQuarter);
        const cosBoundaryTwist = Math.cos(1.5 * Math.PI / 2 / perQuarter);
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
          const facetTilted = l > 0 && Math.abs(gx * mx + gy * my + gz * mz) / (l * lm) < cosTilt;
          // Also split straight boundary chords where the smooth surface normal twists beyond 1.5 steps
          // (curved edges are already sampled by edgeParameters; un-split collinear straight loft edges —
          // including degree > 1 NURBS straight segments — trigger 13-deep interior sliver cascades, #5628).
          const isCollinearEdge = (id: string): boolean => {
            const cps = edges.get(id)?.curve.controlPoints;
            if (!cps || cps.length < 2) return false;
            const p0 = cps[0], p1 = cps[cps.length - 1];
            const dx = p1[0] - p0[0], dy = p1[1] - p0[1], dz = p1[2] - p0[2];
            const l2 = dx * dx + dy * dy + dz * dz;
            if (!(l2 > 1e-18)) return false;
            const tolSq = 1e-10 * l2;
            for (let k = 1; k < cps.length - 1; k++) {
              const vx = cps[k][0] - p0[0], vy = cps[k][1] - p0[1], vz = cps[k][2] - p0[2];
              const cx = vy * dz - vz * dy, cy = vz * dx - vx * dz, cz = vx * dy - vy * dx;
              if (cx * cx + cy * cy + cz * cz > tolSq * l2) return false;
            }
            return true;
          };
          const edgeTwisted = (x: number, y: number): boolean => {
            if (x >= boundary || y >= boundary) return false;
            const nx = exact[x], ny = exact[y];
            if (!nx || !ny || (nx[0] * ny[0] + nx[1] * ny[1] + nx[2] * ny[2]) >= cosBoundaryTwist) return false;
            const hit = segIndex.get(segmentKey(pts[x], pts[y]));
            return !!hit && isCollinearEdge(hit[0]);
          };
          if (!facetTilted && !edgeTwisted(a, b) && !edgeTwisted(b, c) && !edgeTwisted(c, a)) continue;
          for (let e = 0; e < 3; e++) {
            const x = e === 0 ? a : e === 1 ? b : c;
            const y = e === 0 ? b : e === 1 ? c : a;
            if (x >= boundary || y >= boundary) continue;
            if (!facetTilted && !edgeTwisted(x, y)) continue;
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
      const evalRuledSurfNormal = (u: number, v: number, evD1: ReturnType<typeof surfaceD1Evaluator>, domU: readonly [number, number], domV: readonly [number, number]): Point | null => {
        let d: ReturnType<typeof evD1>;
        try {
          d = evD1(u, v);
        } catch {
          const eu = 1e-9 * Math.max(1e-12, domU[1] - domU[0]), ev = 1e-9 * Math.max(1e-12, domV[1] - domV[0]);
          const nu = u + eu < domU[1] ? u + eu : Math.max(domU[0], u - eu);
          const nv = v + ev < domV[1] ? v + ev : Math.max(domV[0], v - ev);
          d = evD1(nu, nv);
        }
        const c = cross(d.du, d.dv);
        return len(c) > 0 ? unit(c) : null;
      };
      // Emit exact analytical Su x Sv normals on curved degree>=3 ruled NURBS surfaces (e.g. closed spline/Bezier extrusions)
      // and right circular conical bevels/frustums (degree-2 rational co-axial circular rails, #6289) so smooth G1 seam
      // edges preserve exact 0-degree normal continuity across adjacent faces (#6053, #6289).
      const isCircularRuledCone = (): boolean => {
        if (face.surface.kind !== 'surface' || (face.surface.degreeU < 2 && face.surface.degreeV < 2) || !across) return false;
        const cA = circleOf(edges.get(sides[r1].edge)!.curve);
        const cB = circleOf(edges.get(sides[r2].edge)!.curve);
        if (!cA || !cB || Math.abs(cA.r - cB.r) <= 1e-9) return false;
        const nA = cross(cA.e1, cA.e2);
        const nB = cross(cB.e1, cB.e2);
        if (Math.abs(dot(nA, nB)) < 1 - 1e-6) return false;
        const dc = sub(cB.c, cA.c);
        const tol = 1e-6 * Math.max(1, cA.r, cB.r, len(dc));
        return len(cross(dc, nA)) <= tol;
      };
      const smoothRuledNormals = (gridRowCount: number): (Point | null)[] | null => {
        if (cylinder || face.surface.kind !== 'surface' || flat(face.surface) || !across) return null;
        if (face.surface.degreeU < 3 && face.surface.degreeV < 3 && !isCircularRuledCone()) return null;
        const evD1 = surfaceD1Evaluator(face.surface);
        const domU: readonly [number, number] = [face.surface.knotsU[face.surface.degreeU], face.surface.knotsU[face.surface.controlPoints.length]];
        const domV: readonly [number, number] = [face.surface.knotsV[face.surface.degreeV], face.surface.knotsV[face.surface.controlPoints[0].length]];
        const uvAt = (along: number, fix: number): Point | null =>
          across.ia < 2 ? evalRuledSurfNormal(along, fix, evD1, domU, domV) : evalRuledSurfNormal(fix, along, evD1, domU, domV);
        const out: (Point | null)[] = [];
        for (let k = 0; k < A.length; k++) out.push(uvAt(across.ta[k], across.fixA));
        for (let k = 0; k < B.length; k++) out.push(uvAt(across.tb[k], across.fixB));
        const rightLen = right.length ? len(sub(B[m], A[n])) : 0;
        for (let k = 0; k < right.length; k++) {
          const frac = rightLen > 1e-12 ? clamp(len(sub(right[k], A[n])) / rightLen, 0, 1) : (k + 1) / (right.length + 1);
          out.push(uvAt(across.ta[n] + (across.tb[m] - across.ta[n]) * frac, across.fixA + (across.fixB - across.fixA) * frac));
        }
        const leftLen = left.length ? len(sub(A[0], B[0])) : 0;
        for (let k = 0; k < left.length; k++) {
          const frac = leftLen > 1e-12 ? clamp(len(sub(left[k], B[0])) / leftLen, 0, 1) : (k + 1) / (left.length + 1);
          out.push(uvAt(across.tb[0] + (across.ta[0] - across.tb[0]) * frac, across.fixB + (across.fixA - across.fixB) * frac));
        }
        for (let r = 1; r < gridRowCount; r++) {
          const fix = across.fixA + (across.fixB - across.fixA) * (r / gridRowCount);
          for (let k = 1; k < n; k++) out.push(uvAt(across.ta[k], fix));
        }
        return out;
      };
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
        emit(face.id, 'ruled', all, cells, null, ruledNormals(all) ?? smoothRuledNormals(gridRows), sign); continue;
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
      const flatRuledNrm = !cylinder ? flatPlaneNormal(face.surface) : null;
      emit(face.id, 'ruled', pts, tris, flatRuledNrm ? orientFlatNormal(flatRuledNrm, pts, tris) : null, flatRuledNrm ? null : (ruledNormals(pts) ?? smoothRuledNormals(0)), sign);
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
