// Topology-graph smart selection tools (B-rep / display mesh):
// - Select Edge Loop (`L`): closed rim, open-sheet boundary loop, tangent chain, valence-4 loop, or face boundary loop.
// - Select Boundary Edges (`Shift B`): perimeter edges of selected face(s) or open boundary edges of open sheets.
// - Select Sharp Edges: edges whose adjacent faces meet above a dihedral angle threshold (default 30°).
// - Invert Selection (`Shift I`): invert faces/edges within owning body(ies), visible bodies, or visible placed instances.
import type { DisplayEdge, DisplayMesh, Vec3 } from '../engine/mesh';
import { dot, len, sub, unit } from '../engine/vec3';
import { selectedBodies } from './bodyRef';
import type { Command, Ctx, EdgeSel, FaceSel, Selection } from './commands';
import { edgeChain } from './edgeChain';

const ok = { ok: true as const };
const NO_EDGE_FOR_LOOP = { ok: false as const, reason: 'Pick an edge to select its edge loop.' };
const NO_BOUNDARY_TARGET = { ok: false as const, reason: 'Pick one or more faces, or select an open sheet body to select its boundary edges.' };
const NO_SHARP_EDGE_TARGET = { ok: false as const, reason: 'Pick a face or body (or show a body) to select its sharp edges.' };
const NO_VISIBLE_TO_INVERT = { ok: false as const, reason: 'There are no visible bodies or parts to invert.' };
const EMPTY_SEL: Selection = { faces: [], edges: [], bodies: [] };

interface EndpointRef {
  edge: number;
  slot: 0 | 1;
  out: Vec3;
}

interface VertexCluster {
  id: number;
  pt: Vec3;
  edges: EndpointRef[];
}

interface MeshEdgeGraph {
  tol: number;
  clusters: VertexCluster[];
  edgeEnds: Map<number, { start: number; end: number; outStart: Vec3; outEnd: Vec3; closed: boolean; length: number }>;
}

function edgePolylineSegments(mesh: DisplayMesh): Map<number, [Vec3, Vec3][]> {
  const segs = new Map<number, [Vec3, Vec3][]>();
  const L = mesh.edgeLines;
  for (let s = 0; s * 6 < L.length; s++) {
    const edge = mesh.edgeOfSegment[2 * s];
    const list = segs.get(edge) ?? [];
    list.push([[L[6 * s], L[6 * s + 1], L[6 * s + 2]], [L[6 * s + 3], L[6 * s + 4], L[6 * s + 5]]]);
    segs.set(edge, list);
  }
  return segs;
}

function orderedEdgePolyline(edge: DisplayEdge, rawSegs: readonly [Vec3, Vec3][] | undefined): Vec3[] {
  if (!rawSegs?.length) return [[...edge.a], [...edge.b]];
  const remaining = [...rawSegs];
  const near = (p: Vec3, q: Vec3) => len(sub(p, q)) < 1e-6;
  let start = remaining.findIndex(([p, q]) => near(p, edge.a) || near(q, edge.a));
  if (start < 0) start = 0;
  let [p, q] = remaining.splice(start, 1)[0];
  if (!near(p, edge.a) && near(q, edge.a)) [p, q] = [q, p];
  const pts: Vec3[] = [p, q];
  while (remaining.length) {
    const tail = pts[pts.length - 1];
    const k = remaining.findIndex(([x, y]) => near(x, tail) || near(y, tail));
    if (k < 0) break;
    const [x, y] = remaining.splice(k, 1)[0];
    pts.push(near(x, tail) ? y : x);
  }
  return pts;
}

function buildEdgeGraph(mesh: DisplayMesh): MeshEdgeGraph {
  const tol = 1e-4 * Math.max(1, ...mesh.bounds.max.map(Math.abs), ...mesh.bounds.min.map(Math.abs));
  const segs = edgePolylineSegments(mesh);
  const clusters: VertexCluster[] = [];
  const edgeEnds = new Map<number, { start: number; end: number; outStart: Vec3; outEnd: Vec3; closed: boolean; length: number }>();

  const clusterFor = (pt: Vec3): VertexCluster => {
    for (const c of clusters) {
      if (len(sub(c.pt, pt)) <= tol) return c;
    }
    const created: VertexCluster = { id: clusters.length, pt: [...pt], edges: [] };
    clusters.push(created);
    return created;
  };

  for (const edge of mesh.edges) {
    const pts = orderedEdgePolyline(edge, segs.get(edge.index));
    const p0 = pts[0], p1 = pts[pts.length - 1];
    let length = 0;
    for (let i = 0; i + 1 < pts.length; i++) length += len(sub(pts[i + 1], pts[i]));
    const closed = pts.length >= 2 && len(sub(p0, p1)) <= tol;
    const d0 = pts.length >= 2 ? sub(pts[1], pts[0]) : sub(edge.b, edge.a);
    const d1 = pts.length >= 2 ? sub(pts[pts.length - 2], pts[pts.length - 1]) : sub(edge.a, edge.b);
    const outStart: Vec3 = len(d0) > 1e-12 ? unit(d0) : [1, 0, 0];
    const outEnd: Vec3 = len(d1) > 1e-12 ? unit(d1) : [-1, 0, 0];
    const cStart = clusterFor(p0);
    const cEnd = clusterFor(p1);
    if (!closed) {
      cStart.edges.push({ edge: edge.index, slot: 0, out: outStart });
      cEnd.edges.push({ edge: edge.index, slot: 1, out: outEnd });
    }
    edgeEnds.set(edge.index, { start: cStart.id, end: cEnd.id, outStart, outEnd, closed, length });
  }
  return { tol, clusters, edgeEnds };
}

function walkFromEnds(
  seedEdge: number,
  graph: MeshEdgeGraph,
  nextAtVertex: (currentEdge: number, outAtVertex: Vec3, cluster: VertexCluster) => number | null,
): number[] {
  const info0 = graph.edgeEnds.get(seedEdge);
  if (!info0 || info0.closed) return [seedEdge];
  const seen = new Set<number>([seedEdge]);

  const march = (startEdge: number, startClusterId: number, startOut: Vec3) => {
    let cur = startEdge;
    let vertexId = startClusterId;
    let outVec = startOut;
    for (let guard = 0; guard <= graph.edgeEnds.size; guard++) {
      const cluster = graph.clusters[vertexId];
      if (!cluster) break;
      const next = nextAtVertex(cur, outVec, cluster);
      if (next === null || seen.has(next)) break;
      seen.add(next);
      const nextInfo = graph.edgeEnds.get(next);
      if (!nextInfo || nextInfo.closed) break;
      if (nextInfo.start === vertexId) {
        vertexId = nextInfo.end;
        outVec = nextInfo.outEnd;
      } else if (nextInfo.end === vertexId) {
        vertexId = nextInfo.start;
        outVec = nextInfo.outStart;
      } else {
        break;
      }
      cur = next;
    }
  };

  march(seedEdge, info0.end, info0.outEnd);
  march(seedEdge, info0.start, info0.outStart);
  return [...seen].sort((a, b) => a - b);
}

function edgeBordersFace(edge: DisplayEdge, faceIndex: number): boolean {
  return edge.faces[0] === faceIndex || edge.faces[1] === faceIndex;
}

function faceBoundaryLoopFrom(mesh: DisplayMesh, seedEdge: number, faceIndex: number, graph: MeshEdgeGraph): { edges: number[]; closed: boolean; totalLength: number } {
  const walked = walkFromEnds(seedEdge, graph, (cur, outAtVertex, cluster) => {
    const candidates = cluster.edges.filter(ref => ref.edge !== cur && edgeBordersFace(mesh.edges[ref.edge], faceIndex));
    if (candidates.length === 1) return candidates[0].edge;
    if (candidates.length > 1) {
      // At a shared junction vertex, follow the candidate continuing straightest past the joint.
      let best = candidates[0], bestDot = dot(candidates[0].out, outAtVertex);
      for (const c of candidates.slice(1)) {
        const d = dot(c.out, outAtVertex);
        if (d < bestDot) { bestDot = d; best = c; }
      }
      return best.edge;
    }
    return null;
  });
  // Verify loop closure: start/end of walked chain connect or have degree 2 on this face.
  const walkedSet = new Set(walked);
  let closed = walked.length >= 2;
  if (walked.length === 2) {
    const [e0, e1] = walked.map(i => graph.edgeEnds.get(i)!);
    closed = (e0.start === e1.start && e0.end === e1.end) || (e0.start === e1.end && e0.end === e1.start);
  } else if (walked.length > 2) {
    for (const edgeIdx of walked) {
      const info = graph.edgeEnds.get(edgeIdx)!;
      const startDeg = graph.clusters[info.start].edges.filter(r => walkedSet.has(r.edge)).length;
      const endDeg = graph.clusters[info.end].edges.filter(r => walkedSet.has(r.edge)).length;
      if (startDeg < 2 || endDeg < 2) { closed = false; break; }
    }
  }
  const totalLength = walked.reduce((sum, idx) => sum + (graph.edgeEnds.get(idx)?.length ?? 0), 0);
  return { edges: walked, closed, totalLength };
}

/**
 * Topology-aware Edge Loop for a B-rep / display mesh:
 * 1. Closed rim edge -> `[seedEdge]`
 * 2. Open-sheet boundary edge -> connected boundary loop
 * 3. Smooth tangent chain (`edgeChain` within 10°) when > 1 edges
 * 4. Valence-4 B-rep quad/opposite-face edge loop
 * 5. Sharp face-perimeter boundary loop around one adjacent face
 */
export function edgeLoop(mesh: DisplayMesh, seedEdge: number): number[] {
  const seed = mesh.edges[seedEdge];
  if (!seed) return [];
  const graph = buildEdgeGraph(mesh);
  const seedInfo = graph.edgeEnds.get(seedEdge);
  if (!seedInfo || seedInfo.closed) return [seedEdge];

  if (seed.boundary) {
    return walkFromEnds(seedEdge, graph, (cur, outAtVertex, cluster) => {
      const candidates = cluster.edges.filter(ref => ref.edge !== cur && mesh.edges[ref.edge]?.boundary);
      if (candidates.length === 1) return candidates[0].edge;
      if (candidates.length > 1) {
        let best = candidates[0], bestDot = dot(candidates[0].out, outAtVertex);
        for (const c of candidates.slice(1)) {
          const d = dot(c.out, outAtVertex);
          if (d < bestDot) { bestDot = d; best = c; }
        }
        return best.edge;
      }
      return null;
    });
  }

  const tangentChain = edgeChain(mesh, seedEdge, 10);
  if (tangentChain.length > 1) return [...tangentChain].sort((a, b) => a - b);

  // Topological opposite-edge loop across valence-4 (or valence-2) B-rep vertices.
  const quadLoop = walkFromEnds(seedEdge, graph, (cur, outAtVertex, cluster) => {
    if (cluster.edges.length === 2) {
      const other = cluster.edges.find(ref => ref.edge !== cur);
      return other ? other.edge : null;
    }
    if (cluster.edges.length === 4) {
      const curEdge = mesh.edges[cur];
      const opp = cluster.edges.filter(ref => {
        if (ref.edge === cur) return false;
        const cand = mesh.edges[ref.edge];
        return !edgeBordersFace(cand, curEdge.faces[0]) && !edgeBordersFace(cand, curEdge.faces[1]);
      });
      if (opp.length === 1) return opp[0].edge;
      if (opp.length > 1) {
        let best = opp[0], bestDot = dot(opp[0].out, outAtVertex);
        for (const c of opp.slice(1)) {
          const d = dot(c.out, outAtVertex);
          if (d < bestDot) { bestDot = d; best = c; }
        }
        return best.edge;
      }
    }
    return null;
  });
  if (quadLoop.length > 1) return quadLoop;

  // Fallback on sharp valence-3 solids: select the cleaner closed face-perimeter loop adjacent to seedEdge.
  const loops = [seed.faces[0], seed.faces[1]]
    .filter((f, idx, arr) => f >= 0 && arr.indexOf(f) === idx)
    .map(faceIdx => faceBoundaryLoopFrom(mesh, seedEdge, faceIdx, graph))
    .filter(loop => loop.edges.length > 1);
  if (!loops.length) return [seedEdge];
  loops.sort((a, b) => {
    if (a.closed !== b.closed) return a.closed ? -1 : 1;
    if (a.edges.length !== b.edges.length) return a.edges.length - b.edges.length;
    return a.totalLength - b.totalLength;
  });
  return loops[0].edges;
}

/**
 * Boundary edges of selected face(s) on `mesh` (`faceIndices`), or open boundary edges of an open sheet
 * when `faceIndices` is omitted / empty.
 */
export function boundaryEdgesOf(mesh: DisplayMesh, faceIndices?: readonly number[]): number[] {
  if (faceIndices && faceIndices.length > 0) {
    const faceSet = new Set(faceIndices.filter(f => Number.isInteger(f) && f >= 0 && f < mesh.faces.length));
    if (!faceSet.size) return [];
    const out: number[] = [];
    for (const edge of mesh.edges) {
      if (edge.boundary) {
        if (faceSet.has(edge.faces[0])) out.push(edge.index);
      } else if (faceSet.has(edge.faces[0]) !== faceSet.has(edge.faces[1])) {
        out.push(edge.index);
      }
    }
    return out;
  }
  return mesh.edges.filter(edge => edge.boundary === true).map(edge => edge.index);
}

/** Resolve Edge Loop selection from `ctx.selection.edges`. */
export function selectEdgeLoop(ctx: Ctx): Selection | null {
  if (!ctx.selection.edges.length) return null;
  const byBody = new Map<number, Set<number>>();
  for (const sel of ctx.selection.edges) {
    const body = ctx.bodies[sel.body];
    if (!body || !body.mesh.edges[sel.edge]) continue;
    const set = byBody.get(sel.body) ?? new Set<number>();
    for (const idx of edgeLoop(body.mesh, sel.edge)) set.add(idx);
    byBody.set(sel.body, set);
  }
  const edges: EdgeSel[] = [];
  for (const [body, set] of [...byBody.entries()].sort((a, b) => a[0] - b[0])) {
    for (const edge of [...set].sort((a, b) => a - b)) edges.push({ body, edge });
  }
  return edges.length ? { faces: [], edges, bodies: [] } : null;
}

/** Resolve Boundary Edges selection from picked faces or open sheet bodies. */
export function selectBoundaryEdges(ctx: Ctx): Selection | null {
  const byBody = new Map<number, Set<number>>();
  if (ctx.selection.faces.length > 0) {
    const facesByBody = new Map<number, number[]>();
    for (const sel of ctx.selection.faces) {
      const list = facesByBody.get(sel.body) ?? [];
      list.push(sel.face);
      facesByBody.set(sel.body, list);
    }
    for (const [bodyIdx, faceIndices] of facesByBody) {
      const body = ctx.bodies[bodyIdx];
      if (!body) continue;
      const boundary = boundaryEdgesOf(body.mesh, faceIndices);
      if (boundary.length) byBody.set(bodyIdx, new Set(boundary));
    }
  } else {
    const candidateBodies = selectedBodies(ctx.selection).length > 0
      ? selectedBodies(ctx.selection)
      : ctx.selection.edges.length > 0
        ? [...new Set(ctx.selection.edges.map(e => e.body))]
        : ctx.bodies.flatMap((b, i) => (ctx.doc.bodies?.[b.key]?.hidden ? [] : [i]));
    for (const bodyIdx of candidateBodies) {
      const body = ctx.bodies[bodyIdx];
      if (!body) continue;
      const boundary = boundaryEdgesOf(body.mesh);
      if (boundary.length) byBody.set(bodyIdx, new Set(boundary));
    }
  }
  const edges: EdgeSel[] = [];
  for (const [body, set] of [...byBody.entries()].sort((a, b) => a[0] - b[0])) {
    for (const edge of [...set].sort((a, b) => a - b)) edges.push({ body, edge });
  }
  return edges.length ? { faces: [], edges, bodies: [] } : null;
}

function visibleBodyIndices(ctx: Ctx): number[] {
  return ctx.bodies.flatMap((b, i) => (ctx.doc.bodies?.[b.key]?.hidden ? [] : [i]));
}

function visibleInstanceIds(ctx: Ctx): string[] {
  return (ctx.doc.instances ?? []).filter(i => !i.hidden).map(i => i.id);
}

/** Invert the active selection: faces, edges, bodies, or placed assembly instances. */
export function invertSelection(ctx: Ctx): { selection: Selection; instanceSelection?: string[] } {
  const pickedInstances = ctx.instanceSelection ?? [];
  if (pickedInstances.length > 0) {
    const picked = new Set(pickedInstances);
    return {
      selection: { ...EMPTY_SEL },
      instanceSelection: visibleInstanceIds(ctx).filter(id => !picked.has(id)),
    };
  }

  if (ctx.selection.faces.length > 0) {
    const byBody = new Map<number, Set<number>>();
    for (const sel of ctx.selection.faces) {
      const set = byBody.get(sel.body) ?? new Set<number>();
      set.add(sel.face);
      byBody.set(sel.body, set);
    }
    const faces: FaceSel[] = [];
    for (const [bodyIdx, picked] of [...byBody.entries()].sort((a, b) => a[0] - b[0])) {
      const body = ctx.bodies[bodyIdx];
      if (!body) continue;
      for (let f = 0; f < body.mesh.faces.length; f++) {
        if (!picked.has(f)) faces.push({ body: bodyIdx, face: f });
      }
    }
    return { selection: { faces, edges: [], bodies: [] } };
  }

  if (ctx.selection.edges.length > 0) {
    const byBody = new Map<number, Set<number>>();
    for (const sel of ctx.selection.edges) {
      const set = byBody.get(sel.body) ?? new Set<number>();
      set.add(sel.edge);
      byBody.set(sel.body, set);
    }
    const edges: EdgeSel[] = [];
    for (const [bodyIdx, picked] of [...byBody.entries()].sort((a, b) => a[0] - b[0])) {
      const body = ctx.bodies[bodyIdx];
      if (!body) continue;
      for (let e = 0; e < body.mesh.edges.length; e++) {
        if (!picked.has(e)) edges.push({ body: bodyIdx, edge: e });
      }
    }
    return { selection: { faces: [], edges, bodies: [] } };
  }

  const visibleBodies = visibleBodyIndices(ctx);
  const pickedBodies = selectedBodies(ctx.selection);
  if (pickedBodies.length > 0) {
    const picked = new Set(pickedBodies);
    return {
      selection: { faces: [], edges: [], bodies: visibleBodies.filter(i => !picked.has(i)) },
    };
  }

  if (visibleBodies.length > 0) {
    return { selection: { faces: [], edges: [], bodies: visibleBodies } };
  }

  const visibleInsts = visibleInstanceIds(ctx);
  if (visibleInsts.length > 0) {
    return { selection: { ...EMPTY_SEL }, instanceSelection: visibleInsts };
  }

  return { selection: { ...EMPTY_SEL } };
}

export const DEFAULT_SHARP_EDGE_ANGLE_DEG = 30;

function safeUnit(v: Vec3): Vec3 | null {
  const l = len(v);
  return l > 1e-9 ? [v[0] / l, v[1] / l, v[2] / l] : null;
}

function buildFaceVertexMap(mesh: DisplayMesh): Map<number, number[]> {
  const map = new Map<number, number[]>();
  const vertCount = Math.floor(mesh.positions.length / 3);
  const limit = Math.min(vertCount, mesh.faceOfVertex.length);
  for (let v = 0; v < limit; v++) {
    const f = mesh.faceOfVertex[v];
    if (f < 0 || f >= mesh.faces.length) continue;
    let list = map.get(f);
    if (!list) {
      list = [];
      map.set(f, list);
    }
    list.push(v);
  }
  return map;
}

function faceNormalAtPoint(mesh: DisplayMesh, faceVerts: Map<number, number[]>, faceIdx: number, p: Vec3): Vec3 | null {
  const face = mesh.faces[faceIdx];
  if (!face) return null;
  if (face.kind === 'plane') {
    const planar = safeUnit(face.normal);
    if (planar) return planar;
  }
  const verts = faceVerts.get(faceIdx);
  if (verts?.length) {
    let bestSq = Infinity;
    let bestNormal: Vec3 | null = null;
    for (const v of verts) {
      const i3 = v * 3;
      const nx = mesh.normals[i3];
      const ny = mesh.normals[i3 + 1];
      const nz = mesh.normals[i3 + 2];
      const nLenSq = nx * nx + ny * ny + nz * nz;
      if (!(nLenSq > 1e-12)) continue;
      const dx = mesh.positions[i3] - p[0];
      const dy = mesh.positions[i3 + 1] - p[1];
      const dz = mesh.positions[i3 + 2] - p[2];
      const dSq = dx * dx + dy * dy + dz * dz;
      if (dSq < bestSq) {
        bestSq = dSq;
        const inv = 1 / Math.sqrt(nLenSq);
        bestNormal = [nx * inv, ny * inv, nz * inv];
      }
    }
    if (bestNormal) return bestNormal;
  }
  return safeUnit(face.normal);
}

function sampleEdgePoints(edge: DisplayEdge, rawSegs: readonly [Vec3, Vec3][] | undefined): Vec3[] {
  const pts = orderedEdgePolyline(edge, rawSegs);
  if (pts.length <= 2) {
    const a = pts[0] ?? edge.a;
    const b = pts[pts.length - 1] ?? edge.b;
    return [a, [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5, (a[2] + b[2]) * 0.5], b];
  }
  if (pts.length <= 16) return pts;
  const out: Vec3[] = [];
  for (let i = 0; i < 16; i++) {
    const idx = Math.min(pts.length - 1, Math.round((i * (pts.length - 1)) / 15));
    out.push(pts[idx]);
  }
  return out;
}

function computeEdgeDihedralAngleDeg(
  mesh: DisplayMesh,
  edge: DisplayEdge,
  segsByEdge: Map<number, [Vec3, Vec3][]>,
  faceVerts: Map<number, number[]>,
): number | null {
  if (edge.boundary || edge.faces.length < 2) return null;
  const [fa, fb] = edge.faces;
  if (fa < 0 || fb < 0 || fa === fb || !mesh.faces[fa] || !mesh.faces[fb]) return null;

  const faceA = mesh.faces[fa];
  const faceB = mesh.faces[fb];
  if (faceA.kind === 'plane' && faceB.kind === 'plane') {
    const na = safeUnit(faceA.normal);
    const nb = safeUnit(faceB.normal);
    if (na && nb) {
      const c = Math.max(-1, Math.min(1, dot(na, nb)));
      return Math.acos(c) * (180 / Math.PI);
    }
  }

  let maxDeg = -1;
  for (const p of sampleEdgePoints(edge, segsByEdge.get(edge.index))) {
    const na = faceNormalAtPoint(mesh, faceVerts, fa, p);
    const nb = faceNormalAtPoint(mesh, faceVerts, fb, p);
    if (!na || !nb) continue;
    const c = Math.max(-1, Math.min(1, dot(na, nb)));
    const deg = Math.acos(c) * (180 / Math.PI);
    if (deg > maxDeg) maxDeg = deg;
  }
  return maxDeg >= 0 ? maxDeg : null;
}

/** Dihedral angle in degrees between the two faces meeting at `edgeIndex`, or `null` for boundary/seam edges. */
export function edgeDihedralAngleDeg(mesh: DisplayMesh, edgeIndex: number): number | null {
  const edge = mesh.edges[edgeIndex];
  if (!edge) return null;
  return computeEdgeDihedralAngleDeg(mesh, edge, edgePolylineSegments(mesh), buildFaceVertexMap(mesh));
}

/**
 * Sharp edges of `mesh` whose adjacent faces meet above `thresholdDeg` (default `30°`),
 * optionally filtered to edges incident to `faceIndices`.
 */
export function sharpEdgesOf(
  mesh: DisplayMesh,
  thresholdDeg = DEFAULT_SHARP_EDGE_ANGLE_DEG,
  faceIndices?: readonly number[],
): number[] {
  const cutoff = Number.isFinite(thresholdDeg) ? Math.max(0, Math.min(180, thresholdDeg)) : DEFAULT_SHARP_EDGE_ANGLE_DEG;
  const faceSet = faceIndices && faceIndices.length > 0
    ? new Set(faceIndices.filter(f => Number.isInteger(f) && f >= 0 && f < mesh.faces.length))
    : null;
  if (faceIndices && faceIndices.length > 0 && (!faceSet || faceSet.size === 0)) return [];

  const segsByEdge = edgePolylineSegments(mesh);
  const faceVerts = buildFaceVertexMap(mesh);
  const out: number[] = [];
  for (const edge of mesh.edges) {
    if (edge.boundary || edge.faces.length < 2) continue;
    if (faceSet && !faceSet.has(edge.faces[0]) && !faceSet.has(edge.faces[1])) continue;
    const deg = computeEdgeDihedralAngleDeg(mesh, edge, segsByEdge, faceVerts);
    if (deg !== null && deg > cutoff + 1e-6) out.push(edge.index);
  }
  return out;
}

/** Resolve Sharp Edges selection on selected face(s), selected/owning body(ies), or all visible bodies. */
export function selectSharpEdges(ctx: Ctx, thresholdDeg = DEFAULT_SHARP_EDGE_ANGLE_DEG): Selection | null {
  const byBody = new Map<number, Set<number>>();
  let hasTarget = false;
  if (ctx.selection.faces.length > 0) {
    const facesByBody = new Map<number, number[]>();
    for (const sel of ctx.selection.faces) {
      const list = facesByBody.get(sel.body) ?? [];
      list.push(sel.face);
      facesByBody.set(sel.body, list);
    }
    for (const [bodyIdx, faceIndices] of facesByBody) {
      const body = ctx.bodies[bodyIdx];
      if (!body) continue;
      hasTarget = true;
      const sharp = sharpEdgesOf(body.mesh, thresholdDeg, faceIndices);
      if (sharp.length) byBody.set(bodyIdx, new Set(sharp));
    }
  } else {
    const pickedBodies = selectedBodies(ctx.selection);
    const candidateBodies = pickedBodies.length > 0
      ? pickedBodies
      : ctx.selection.edges.length > 0
        ? [...new Set(ctx.selection.edges.map(e => e.body))]
        : visibleBodyIndices(ctx);
    for (const bodyIdx of candidateBodies) {
      const body = ctx.bodies[bodyIdx];
      if (!body) continue;
      hasTarget = true;
      const sharp = sharpEdgesOf(body.mesh, thresholdDeg);
      if (sharp.length) byBody.set(bodyIdx, new Set(sharp));
    }
  }
  if (!hasTarget) return null;
  const edges: EdgeSel[] = [];
  for (const [body, set] of [...byBody.entries()].sort((a, b) => a[0] - b[0])) {
    for (const edge of [...set].sort((a, b) => a - b)) edges.push({ body, edge });
  }
  return { faces: [], edges, bodies: [] };
}

export interface SelectCommandOptions {
  /** Dihedral angle threshold in degrees used by `select-sharp-edges` (default `30`). */
  sharpEdgeAngleDeg?: number;
}

/** Execute a built-in `'select'` action command against `ctx`. */
export function applySelectCommand(
  commandId: string,
  ctx: Ctx,
  options?: SelectCommandOptions,
): { selection: Selection; instanceSelection?: string[] } | null {
  switch (commandId) {
    case 'select-edge-loop': {
      const next = selectEdgeLoop(ctx);
      return next ? { selection: next } : null;
    }
    case 'select-boundary-edges': {
      const next = selectBoundaryEdges(ctx);
      return next ? { selection: next } : null;
    }
    case 'select-sharp-edges': {
      const next = selectSharpEdges(ctx, options?.sharpEdgeAngleDeg);
      return next ? { selection: next } : null;
    }
    case 'invert-selection':
      return invertSelection(ctx);
    default:
      return null;
  }
}

export const selectEdgeLoopCommand: Command = {
  id: 'select-edge-loop',
  label: 'Select Edge Loop',
  icon: 'cad-edge-loop',
  shortcut: 'L',
  group: 'inspect',
  keywords: 'select edge loop chain tangent continuous perimeter contour',
  hint: 'Select the connected tangent, quad, boundary, or face loop of edges containing the picked edge',
  action: 'select',
  available: ctx => ctx.selection.edges.some(e => !!ctx.bodies[e.body]?.mesh.edges[e.edge])
    ? ok
    : NO_EDGE_FOR_LOOP,
};

export const selectBoundaryEdgesCommand: Command = {
  id: 'select-boundary-edges',
  label: 'Select Boundary Edges',
  icon: 'cad-boundary-edges',
  shortcut: 'Shift B',
  group: 'inspect',
  keywords: 'select boundary perimeter border open sheet outline edge loop',
  hint: 'Select outer and inner perimeter edges of picked faces, or open boundary edges of an open sheet',
  action: 'select',
  available: ctx => selectBoundaryEdges(ctx)
    ? ok
    : NO_BOUNDARY_TARGET,
};

export const selectSharpEdgesCommand: Command = {
  id: 'select-sharp-edges',
  label: 'Select Sharp Edges',
  icon: 'cad-sharp-edges',
  shortcut: 'Shift S',
  group: 'inspect',
  keywords: 'select sharp crease dihedral angle bevel chamfer edge threshold',
  hint: 'Select all sharp edges whose adjacent faces meet above the dihedral angle threshold (30° default)',
  action: 'select',
  available: ctx => (
    visibleBodyIndices(ctx).length > 0
    || ctx.selection.faces.length > 0
    || selectedBodies(ctx.selection).length > 0
    || ctx.selection.edges.length > 0
  )
    ? ok
    : NO_SHARP_EDGE_TARGET,
};

export const invertSelectionCommand: Command = {
  id: 'invert-selection',
  label: 'Invert Selection',
  icon: 'cad-invert-selection',
  shortcut: 'Shift I',
  group: 'inspect',
  keywords: 'invert toggle reverse selection faces edges bodies parts',
  hint: 'Invert the active face, edge, or body selection (empty selection selects all visible bodies)',
  action: 'select',
  available: ctx => (visibleBodyIndices(ctx).length > 0 || visibleInstanceIds(ctx).length > 0)
    ? ok
    : NO_VISIBLE_TO_INVERT,
};
